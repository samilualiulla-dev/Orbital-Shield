"""Data sources, jobs, settings, notifications, reports, AI analyst, Simulation Lab."""
from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..ai.analyst import ask
from ..ai.glossary import GLOSSARY
from ..analysis import simulation
from ..analysis.reports import to_csv, to_pdf
from ..config import get_settings
from ..core.timeutil import ensure_utc, utcnow
from ..db import get_session
from ..ingestion.pipeline import infer_memberships_by_name, ingest_text, take_population_snapshot
from ..ingestion.sources import celestrak_gp_url, spacetrack_configured
from ..models import IngestionRun, Job, Notification, Report, SpaceObject
from ..services import jobs, settings_store
from ..services.catalog import data_mode, elset_to_mean, latest_elset
from .security import require_admin, require_api_key

router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_key)])


def _job(j: Job) -> dict:
    live = jobs.live_progress(j.id) if j.status == "running" else None
    return {"id": j.id, "kind": j.kind, "status": j.status, "progress": live if live is not None else j.progress,
            "message": j.message,
            "created_at": j.created_at.isoformat(), "started_at": j.started_at.isoformat() if j.started_at else None,
            "finished_at": j.finished_at.isoformat() if j.finished_at else None, "params": j.params,
            "result": {k: v for k, v in (j.result or {}).items() if k != "traceback"}}


# --------------------------------------------------------------------- sources

@router.get("/sources", tags=["data sources"], summary="Configured sources, policy state and ingestion log")
def sources(s: Session = Depends(get_session)):
    cfg = get_settings()
    now = utcnow()
    datasets = []
    for ds in cfg.celestrak_datasets:
        url = celestrak_gp_url(ds)
        last = s.scalar(select(IngestionRun).where(IngestionRun.url == url).order_by(IngestionRun.started_at.desc()).limit(1))
        last_req = s.scalar(select(IngestionRun).where(IngestionRun.url == url, IngestionRun.http_status.is_not(None))
                            .order_by(IngestionRun.started_at.desc()).limit(1))
        nxt = (last_req.started_at + timedelta(seconds=cfg.celestrak_min_interval_s)) if last_req else None
        datasets.append({"dataset": ds, "url": url,
                         "last_status": last.status if last else None,
                         "last_time": last.started_at.isoformat() if last else None,
                         "last_message": last.message if last else None,
                         "next_allowed": nxt.isoformat() if nxt and nxt > now else None})
    runs = list(s.scalars(select(IngestionRun).order_by(IngestionRun.started_at.desc()).limit(60)))
    return {
        "data_mode": data_mode(s),
        "celestrak": {"datasets": datasets, "satcat_url": cfg.celestrak_satcat_url, "eop_url": cfg.celestrak_eop_url,
                      "policy": {"min_interval_minutes": cfg.celestrak_min_interval_s // 60,
                                 "max_errors_per_2h": cfg.celestrak_max_errors_per_2h,
                                 "note": "CelesTrak updates GP data every 2 hours and answers repeated downloads "
                                         "with HTTP 403; >50 errors in 2 h leads to an IP block. OrbitalShield "
                                         "never exceeds these limits."}},
        "spacetrack": {"configured": spacetrack_configured(),
                       "note": "Free account required. Set OS_SPACETRACK_IDENTITY and OS_SPACETRACK_PASSWORD."},
        "log": [{"id": r.id, "source": r.source, "dataset": r.dataset, "status": r.status,
                 "started_at": r.started_at.isoformat(), "http_status": r.http_status, "received": r.received,
                 "valid": r.valid, "invalid": r.invalid, "new_objects": r.new_objects,
                 "new_element_sets": r.new_element_sets, "message": r.message} for r in runs],
    }


class UpdateRequest(BaseModel):
    datasets: list[str] | None = None
    satcat: bool = True
    eop: bool = True
    analyze: bool = True


@router.post("/sources/celestrak/update", tags=["data sources"], dependencies=[Depends(require_admin)])
def update_celestrak(req: UpdateRequest = Body(default_factory=UpdateRequest)):
    if req.datasets:
        for d in req.datasets:
            try:
                celestrak_gp_url(d)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
    return {"job_id": jobs.submit("update_celestrak", req.model_dump(exclude_none=True))}


class SpaceTrackRequest(BaseModel):
    what: list[str] = Field(default_factory=lambda: ["gp", "satcat", "tip"],
                            description="any of gp, satcat, tip, cdm_public")


@router.post("/sources/spacetrack/update", tags=["data sources"], dependencies=[Depends(require_admin)])
def update_spacetrack(req: SpaceTrackRequest = Body(default_factory=SpaceTrackRequest)):
    if not spacetrack_configured():
        raise HTTPException(409, "Space-Track credentials are not configured")
    bad = [w for w in req.what if w not in ("gp", "satcat", "tip", "cdm_public")]
    if bad or not req.what:
        raise HTTPException(422, f"unknown Space-Track dataset(s): {bad}")
    return {"job_id": jobs.submit("update_spacetrack", {"what": req.what})}


@router.post("/sources/demo", tags=["data sources"], dependencies=[Depends(require_admin)],
             summary="Generate the synthetic demonstration catalogue")
def load_demo():
    return {"job_id": jobs.submit("load_demo", {})}


@router.delete("/sources/demo", tags=["data sources"], dependencies=[Depends(require_admin)],
               summary="Remove all synthetic demonstration data")
def delete_demo(s: Session = Depends(get_session)):
    from ..models import ConjunctionEvent, ElementSet, GroupMembership, OrbitalEvent, ReentryEstimate
    ids = [r for (r,) in s.execute(select(SpaceObject.norad_id).where(SpaceObject.is_synthetic.is_(True)))]
    for model, col in ((ConjunctionEvent, ConjunctionEvent.primary_id), (OrbitalEvent, OrbitalEvent.norad_id),
                       (ReentryEstimate, ReentryEstimate.norad_id), (GroupMembership, GroupMembership.norad_id),
                       (ElementSet, ElementSet.norad_id)):
        for i in range(0, len(ids), 800):
            s.execute(delete(model).where(col.in_(ids[i:i + 800])))
    s.execute(delete(SpaceObject).where(SpaceObject.is_synthetic.is_(True)))
    return {"removed_objects": len(ids)}


@router.post("/sources/upload", tags=["data sources"], dependencies=[Depends(require_admin)],
             summary="Import a TLE / OMM (JSON or CSV) file")
async def upload(file: UploadFile = File(...), s: Session = Depends(get_session)):
    raw = await file.read()
    if len(raw) > 50_000_000:
        raise HTTPException(413, "file too large (max 50 MB)")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(422, "file must be UTF-8 text") from exc
    run = ingest_text(s, text, file.filename or "upload")
    infer_memberships_by_name(s)
    take_population_snapshot(s, f"file import {file.filename}")
    return {"run_id": run.id, "status": run.status, "valid": run.valid, "invalid": run.invalid,
            "new_objects": run.new_objects, "new_element_sets": run.new_element_sets, "message": run.message}


# ------------------------------------------------------------------------ jobs

@router.get("/jobs", tags=["system"])
def list_jobs(limit: int = Query(30, le=200), s: Session = Depends(get_session)):
    return [_job(j) for j in s.scalars(select(Job).order_by(Job.id.desc()).limit(limit))]


@router.get("/jobs/{job_id}", tags=["system"])
def get_job(job_id: int, s: Session = Depends(get_session)):
    j = s.get(Job, job_id)
    if j is None:
        raise HTTPException(404, "job not found")
    return _job(j)


@router.post("/analysis/run", tags=["intelligence"], dependencies=[Depends(require_admin)],
             summary="Run manoeuvre/anomaly/re-entry analytics (background job)")
def run_analysis():
    return {"job_id": jobs.submit("analyze", {})}


# -------------------------------------------------------------------- settings

@router.get("/settings", tags=["system"])
def get_settings_all(s: Session = Depends(get_session)):
    return {"values": settings_store.get_all(s), "defaults": settings_store.DEFAULTS,
            "descriptions": settings_store.DESCRIPTIONS}


@router.put("/settings/{key}", tags=["system"], dependencies=[Depends(require_admin)])
def put_setting(key: str, value: dict = Body(...), s: Session = Depends(get_session)):
    try:
        return settings_store.put(s, key, value)
    except KeyError as exc:
        raise HTTPException(404, f"unknown settings group {key}") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# --------------------------------------------------------------- notifications

@router.get("/notifications", tags=["system"])
def notifications(limit: int = Query(30, le=200), s: Session = Depends(get_session)):
    return [{"id": n.id, "time": n.created_at.isoformat(), "level": n.level, "kind": n.kind, "title": n.title,
             "body": n.body, "link": n.link, "read": n.read}
            for n in s.scalars(select(Notification).order_by(Notification.id.desc()).limit(limit))]


@router.post("/notifications/read-all", tags=["system"])
def read_all(s: Session = Depends(get_session)):
    for n in s.scalars(select(Notification).where(Notification.read.is_(False))):
        n.read = True
    return {"ok": True}


# --------------------------------------------------------------------- reports

class ReportRequest(BaseModel):
    kind: str = Field("daily", pattern="^(daily|weekly|custom)$")
    start: datetime | None = None
    end: datetime | None = None


@router.post("/reports", tags=["reports"], summary="Generate a report (background job)")
def create_report(req: ReportRequest):
    end = ensure_utc(req.end) if req.end else utcnow()
    if req.kind == "daily":
        start = end - timedelta(days=1)
    elif req.kind == "weekly":
        start = end - timedelta(days=7)
    else:
        if not req.start:
            raise HTTPException(422, "custom reports need start and end")
        start = ensure_utc(req.start)
    if start >= end:
        raise HTTPException(422, "start must be before end")
    return {"job_id": jobs.submit("report", {"kind": req.kind, "start": start.isoformat(), "end": end.isoformat()})}


@router.get("/reports", tags=["reports"])
def list_reports(s: Session = Depends(get_session)):
    return [{"id": r.id, "kind": r.kind, "created_at": r.created_at.isoformat(),
             "period": [r.period_start.isoformat(), r.period_end.isoformat()],
             "data_mode": (r.content or {}).get("data_mode", {}).get("mode")}
            for r in s.scalars(select(Report).order_by(Report.id.desc()).limit(100))]


def _report(s, rid) -> Report:
    r = s.get(Report, rid)
    if r is None:
        raise HTTPException(404, "report not found")
    return r


@router.get("/reports/{rid}", tags=["reports"])
def get_report(rid: int, s: Session = Depends(get_session)):
    r = _report(s, rid)
    return {"id": r.id, "kind": r.kind, "content": r.content}


@router.get("/reports/{rid}/csv", tags=["reports"], response_class=PlainTextResponse)
def report_csv(rid: int, s: Session = Depends(get_session)):
    r = _report(s, rid)
    return PlainTextResponse(to_csv(r.content), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="orbitalshield-report-{rid}.csv"'})


@router.get("/reports/{rid}/pdf", tags=["reports"])
def report_pdf(rid: int, s: Session = Depends(get_session)):
    r = _report(s, rid)
    return Response(to_pdf(r.content), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="orbitalshield-report-{rid}.pdf"'})


# ------------------------------------------------------------------------- AI

class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    history: list[dict] | None = None
    context: dict | None = None


@router.post("/ai/ask", tags=["ai"], summary="Ask the AI Space Analyst")
def ai_ask(req: AskRequest, s: Session = Depends(get_session)):
    return ask(s, req.question, req.history, req.context)


@router.get("/meta/glossary", tags=["ai"])
def glossary():
    return GLOSSARY


# --------------------------------------------------------------- Simulation Lab

class SimObject(BaseModel):
    norad_id: int | None = None
    synthetic: dict | None = None  # altitude_km, eccentricity, inclination, raan, arg_of_pericenter, mean_anomaly, bstar


class CompareRequest(BaseModel):
    object: SimObject
    hours: float = Field(24, gt=0, le=240)
    step_s: float = Field(60, ge=5, le=3600)
    models: list[str] = ["sgp4", "kepler", "j2", "j2drag"]
    bc_m2_kg: float = Field(0.01, ge=0, le=1)
    start: datetime | None = None


class ManeuverRequest(BaseModel):
    object: SimObject
    hours: float = Field(12, gt=0, le=120)
    step_s: float = Field(30, ge=5, le=600)
    burn_after_min: float = Field(30, ge=0)
    dv_ric_m_s: list[float] = Field(default_factory=lambda: [0.0, 1.0, 0.0], min_length=3, max_length=3)
    start: datetime | None = None


class RelativeRequest(BaseModel):
    a: SimObject
    b: SimObject
    hours: float = Field(24, gt=0, le=240)
    step_s: float = Field(30, ge=5, le=600)
    start: datetime | None = None


def _sim_elements(s: Session, obj: SimObject, start: datetime):
    if obj.norad_id:
        o = s.get(SpaceObject, obj.norad_id)
        if o is None:
            raise HTTPException(404, f"NORAD {obj.norad_id} not found")
        e = latest_elset(s, o)
        if e is None:
            raise HTTPException(409, "object has no element sets")
        return elset_to_mean(e), {"type": "catalogue" if not o.is_synthetic else "synthetic-demo",
                                  "norad_id": o.norad_id, "name": o.name, "epoch": e.epoch.isoformat()}
    if obj.synthetic is not None:
        try:
            el = simulation.synthetic_elements(obj.synthetic, start)
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, f"invalid synthetic object: {exc}") from exc
        return el, {"type": "synthetic (user-defined)", "name": "SYNTHETIC TEST OBJECT", "spec": obj.synthetic}
    raise HTTPException(422, "object needs norad_id or synthetic elements")


@router.post("/sim/compare", tags=["simulation"], summary="Compare propagation models")
def sim_compare(req: CompareRequest, s: Session = Depends(get_session)):
    start = ensure_utc(req.start) if req.start else utcnow()
    bad = [m for m in req.models if m not in simulation.MODEL_INFO]
    if bad:
        raise HTTPException(422, f"unknown model(s): {bad}")
    el, info = _sim_elements(s, req.object, start)
    try:
        res = simulation.compare_models(el, start, req.hours, req.step_s, req.models, req.bc_m2_kg)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {**res, "object": info}


@router.post("/sim/maneuver", tags=["simulation"], summary="Hypothetical impulsive manoeuvre")
def sim_maneuver(req: ManeuverRequest, s: Session = Depends(get_session)):
    start = ensure_utc(req.start) if req.start else utcnow()
    el, info = _sim_elements(s, req.object, start)
    if req.burn_after_min >= req.hours * 60:
        raise HTTPException(422, "burn must happen inside the simulated interval")
    res = simulation.maneuver_scenario(el, start, req.hours, req.step_s, req.burn_after_min, tuple(req.dv_ric_m_s))
    return {**res, "object": info}


@router.post("/sim/relative", tags=["simulation"], summary="Relative distance between two objects")
def sim_relative(req: RelativeRequest, s: Session = Depends(get_session)):
    start = ensure_utc(req.start) if req.start else utcnow()
    ea, ia = _sim_elements(s, req.a, start)
    eb, ib = _sim_elements(s, req.b, start)
    return {**simulation.relative_motion(ea, eb, start, req.hours, req.step_s), "objects": [ia, ib]}
