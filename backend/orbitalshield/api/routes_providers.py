"""External data providers, object characteristics with provenance, 3D model assignments."""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..core.timeutil import utcnow
from ..db import get_session
from ..ingestion import discos
from ..ingestion.sources import celestrak_gp_url, spacetrack_configured
from ..models import IngestionRun, ModelAssignment, ProviderSync, SpaceObject
from ..services import discos_sync, jobs
from ..services.catalog import data_mode
from ..services.reconcile import characteristics
from .security import require_admin, require_api_key

router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_key)])


def _iso(t):
    return t.isoformat() if t else None


def _last(s: Session, *conds):
    return s.scalar(select(IngestionRun).where(*conds).order_by(IngestionRun.started_at.desc()).limit(1))


def _celestrak(s: Session) -> dict:
    cfg = get_settings()
    now = utcnow()
    ok = _last(s, IngestionRun.source == "celestrak", IngestionRun.status == "ok", IngestionRun.http_status == 200)
    last = _last(s, IngestionRun.source == "celestrak")
    nexts = []
    for ds in cfg.celestrak_datasets:
        url = celestrak_gp_url(ds)
        req = _last(s, IngestionRun.url == url, IngestionRun.http_status.is_not(None))
        if req:
            t = req.started_at + timedelta(seconds=cfg.celestrak_min_interval_s)
            if t > now:
                nexts.append(t)
    if ok:
        state, label = "connected", "CelesTrak — Connected"
    elif last and last.status == "failed":
        state, label = "error", "CelesTrak — Error"
    else:
        state, label = "available", "CelesTrak — Not used yet"
    return {"key": "celestrak", "name": "CelesTrak", "state": state, "label": label,
            "auth": "no account required",
            "last_success": _iso(ok.finished_at or ok.started_at) if ok else None,
            "last_dataset": f"{ok.dataset}: {ok.new_element_sets} new element sets" if ok else None,
            "last_error": last.message if last and last.status == "failed" else None,
            "next_allowed": _iso(max(nexts)) if nexts else None,
            "categories": ["GP orbital elements (OMM JSON)", "SATCAT metadata", "Earth orientation parameters"],
            "policy": f"one download per dataset every {cfg.celestrak_min_interval_s // 60} min, SATCAT daily"}


def _spacetrack(s: Session) -> dict:
    configured = spacetrack_configured()
    ok = _last(s, IngestionRun.source == "spacetrack", IngestionRun.status == "ok")
    last = _last(s, IngestionRun.source == "spacetrack")
    if not configured:
        state, label = "not-configured", "Space-Track — Not configured"
    elif last and last.status == "failed" and not ok:
        state, label = "error", "Space-Track — Error"
    elif ok:
        state, label = "connected", "Space-Track — Connected"
    else:
        state, label = "configured", "Space-Track — Configured, not yet verified"
    return {"key": "spacetrack", "name": "Space-Track", "state": state, "label": label,
            "auth": "account configured" if configured else "OS_SPACETRACK_IDENTITY / OS_SPACETRACK_PASSWORD not set",
            "last_success": _iso(ok.finished_at or ok.started_at) if ok else None,
            "last_dataset": ok.dataset if ok else None,
            "last_error": last.message if last and last.status == "failed" else None,
            "next_allowed": None,
            "categories": ["GP elements and history", "SATCAT", "TIP re-entry predictions", "Public CDMs"],
            "policy": "Space-Track query limits (30/min, 300/h) enforced by the spacetrack client; GP hourly"}


def _files(s: Session) -> dict:
    last = _last(s, IngestionRun.source == "file")
    return {"key": "files", "name": "Local file imports", "state": "connected" if last and last.status == "ok" else "available",
            "label": "Local files — " + ("last import " + last.dataset if last else "no imports yet"),
            "auth": "not required", "last_success": _iso(last.finished_at) if last and last.status == "ok" else None,
            "last_dataset": last.dataset if last else None,
            "last_error": last.message if last and last.status == "failed" else None, "next_allowed": None,
            "categories": ["TLE", "OMM JSON / CSV", "CCSDS CDM (KVN)"], "policy": None}


def _eop(s: Session) -> dict:
    last = _last(s, IngestionRun.source == "celestrak", IngestionRun.dataset == "EOP")
    return {"key": "eop", "name": "Earth orientation (CelesTrak EOP)",
            "state": "connected" if last and last.status == "ok" else "available",
            "label": "EOP — " + ("loaded" if last and last.status == "ok" else "not loaded (UT1 ≈ UTC)"),
            "auth": "not required", "last_success": _iso(last.finished_at) if last and last.status == "ok" else None,
            "last_dataset": last.message if last else None,
            "last_error": last.message if last and last.status == "failed" else None, "next_allowed": None,
            "categories": ["UT1−UTC", "Polar motion"], "policy": None}


def _ai() -> dict:
    on = bool(get_settings().anthropic_api_key)
    return {"key": "ai", "name": "AI analyst provider", "state": "configured" if on else "not-configured",
            "label": "AI provider — " + ("configured" if on else "not configured (offline analyst)"),
            "auth": "API key set" if on else "OS_ANTHROPIC_API_KEY not set", "last_success": None,
            "last_dataset": None, "last_error": None, "next_allowed": None,
            "categories": ["Language model for the AI Analyst"], "policy": None}


@router.get("/providers", tags=["data sources"], summary="Connection state of every data provider")
def providers(s: Session = Depends(get_session)):
    return {"data_mode": data_mode(s),
            "providers": [_celestrak(s), discos_sync.status(s), _spacetrack(s), _files(s), _eop(s), _ai()]}


# --------------------------------------------------------------- ESA DISCOS

class DiscosSyncRequest(BaseModel):
    scope: str = Field("missing", description="missing | stale | payloads | object")
    norad_ids: list[int] | None = None
    limit: int | None = Field(None, ge=1, le=50000)


@router.post("/sources/discos/sync", tags=["data sources"], dependencies=[Depends(require_admin)],
             summary="Fetch physical characteristics from ESA DISCOS (background job)")
def discos_sync_start(req: DiscosSyncRequest = Body(default_factory=DiscosSyncRequest)):
    if not discos.discos_configured():
        raise HTTPException(409, "ESA DISCOS — Not configured: set OS_DISCOS_TOKEN in backend/.env and restart.")
    if req.scope not in discos_sync.SCOPES:
        raise HTTPException(422, f"scope must be one of {discos_sync.SCOPES}")
    if req.scope == "object" and not req.norad_ids:
        raise HTTPException(422, "norad_ids required for scope 'object'")
    return {"job_id": jobs.submit("discos_sync", req.model_dump(exclude_none=True))}


@router.get("/sources/discos/syncs", tags=["data sources"], summary="ESA DISCOS synchronisation log")
def discos_syncs(s: Session = Depends(get_session)):
    rows = s.scalars(select(ProviderSync).where(ProviderSync.provider == discos.PROVIDER)
                     .order_by(ProviderSync.started_at.desc()).limit(30))
    return {"status": discos_sync.status(s), "syncs": [{
        "id": r.id, "scope": r.scope, "status": r.status, "started_at": _iso(r.started_at),
        "finished_at": _iso(r.finished_at), "requests": r.requests, "successful_requests": r.successful_requests,
        "requested_objects": r.requested_objects, "found": r.found, "not_found": r.not_found,
        "http_status": r.http_status, "rate_limited": r.rate_limited, "message": r.message} for r in rows]}


@router.post("/objects/{norad_id}/discos/refresh", tags=["catalog"], dependencies=[Depends(require_admin)],
             summary="Fetch this object's ESA DISCOS record now (one request)")
def discos_refresh(norad_id: int, s: Session = Depends(get_session)):
    o = s.get(SpaceObject, norad_id)
    if o is None:
        raise HTTPException(404, "object not found")
    if o.is_synthetic:
        raise HTTPException(409, "Synthetic demonstration object: no external data exists for it.")
    try:
        run = discos_sync.sync(s, "object", [norad_id])
    except discos.DiscosNotConfigured as exc:
        raise HTTPException(409, str(exc)) from exc
    s.refresh(o)
    return {"sync": {"status": run.status, "message": run.message, "found": run.found},
            "characteristics": characteristics(s, o, discos.discos_configured())}


@router.get("/objects/{norad_id}/characteristics", tags=["catalog"],
            summary="Identity, classification, physical, mission and orbital data with per-value provenance")
def object_characteristics(norad_id: int, s: Session = Depends(get_session)):
    o = s.get(SpaceObject, norad_id)
    if o is None:
        raise HTTPException(404, "object not found")
    out = characteristics(s, o, discos.discos_configured())
    a = s.get(ModelAssignment, norad_id)
    out["model_assignment"] = None if a is None else {"model_id": a.model_id, "accuracy": a.accuracy, "note": a.note,
                                                       "assigned_at": _iso(a.assigned_at)}
    return out


# ------------------------------------------------------------ model assignments

class ModelAssignmentBody(BaseModel):
    model_id: str = Field(..., min_length=1, max_length=64)
    accuracy: str = Field(..., pattern="^(exact|representative|generic)$")
    note: str | None = Field(None, max_length=1000)


@router.put("/objects/{norad_id}/model-assignment", tags=["visualisation"], dependencies=[Depends(require_admin)],
            summary="Assign a verified 3D model to an object (overrides automatic matching)")
def put_model_assignment(norad_id: int, body: ModelAssignmentBody, s: Session = Depends(get_session)):
    if s.get(SpaceObject, norad_id) is None:
        raise HTTPException(404, "object not found")
    a = s.get(ModelAssignment, norad_id) or ModelAssignment(norad_id=norad_id)
    a.model_id, a.accuracy, a.note, a.assigned_at = body.model_id, body.accuracy, body.note, utcnow()
    s.add(a)
    return {"norad_id": norad_id, "model_id": a.model_id, "accuracy": a.accuracy, "note": a.note}


@router.delete("/objects/{norad_id}/model-assignment", tags=["visualisation"], dependencies=[Depends(require_admin)])
def delete_model_assignment(norad_id: int, s: Session = Depends(get_session)):
    a = s.get(ModelAssignment, norad_id)
    if a:
        s.delete(a)
    return {"ok": True}
