"""Status, catalogue, objects, visualisation feed."""
from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..analysis import history as hist
from ..analysis import uncertainty
from ..analysis.quality import assess
from ..config import get_settings
from ..core.elements import REGIME_INFO
from ..core.frames import ecef_to_geodetic, teme_to_ecef
from ..core.sgp4_adapter import SGP4_ERRORS, build_satrec, propagate, propagation_confidence
from ..core.sun import sun_direction
from ..core.timeutil import ensure_utc, jd_grid, jd_to_datetime, to_jd, utcnow
from ..db import get_session
from ..ingestion.sources import spacetrack_configured
from ..models import (ConjunctionEvent, ConjunctionRun, ElementSet, GroupMembership, IngestionRun, Job,
                      ModelAssignment, Notification, OrbitalEvent, ProviderRecord, SpaceObject)
from ..services import eop as eop_service
from ..services.catalog import (category, data_mode, elset_dict, elset_to_mean, latest_elset, memberships_for,
                                object_summary, population_filter, search_objects)
from .security import require_api_key
from .util import nanlist

router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_key)])


def _obj_or_404(s: Session, norad_id: int) -> SpaceObject:
    o = s.get(SpaceObject, norad_id)
    if o is None:
        raise HTTPException(404, f"NORAD {norad_id} not found")
    return o


@router.get("/health", tags=["system"])
def health():
    return {"status": "ok", "time": utcnow().isoformat()}


@router.get("/status", tags=["system"], summary="Platform & data status")
def status(s: Session = Depends(get_session)):
    cfg = get_settings()
    mode = data_mode(s)
    pop = population_filter(s)
    newest = s.scalar(select(func.max(SpaceObject.latest_epoch)).where(pop))
    median_q = list(s.scalars(select(SpaceObject.latest_epoch).where(pop, SpaceObject.latest_epoch.is_not(None))
                              .order_by(SpaceObject.latest_epoch)))
    median = median_q[len(median_q) // 2] if median_q else None
    elsets = s.scalar(select(func.count(ElementSet.id))) or 0
    last_runs = {}
    for r in s.scalars(select(IngestionRun).order_by(IngestionRun.started_at.desc()).limit(80)):
        last_runs.setdefault(r.source, r)
    last_conj = s.scalar(select(ConjunctionRun).where(ConjunctionRun.status == "done")
                         .order_by(ConjunctionRun.id.desc()).limit(1))
    jobs_running = [{"id": j.id, "kind": j.kind, "progress": j.progress} for j in
                    s.scalars(select(Job).where(Job.status.in_(["queued", "running"])))]
    unread = s.scalar(select(func.count(Notification.id)).where(Notification.read.is_(False))) or 0
    eop = eop_service.lookup(s, utcnow())
    return {
        "time": utcnow().isoformat(),
        "data_mode": mode,
        "element_sets": elsets,
        "newest_epoch": newest.isoformat() if newest else None,
        "median_epoch": median.isoformat() if median else None,
        "last_ingestion": {k: {"dataset": v.dataset, "status": v.status, "time": (v.finished_at or v.started_at).isoformat(),
                               "message": v.message} for k, v in last_runs.items()},
        "last_screening": None if not last_conj else {
            "id": last_conj.id, "time": last_conj.started_at.isoformat(), "events": last_conj.events_found,
            "window_end": last_conj.window_end.isoformat()},
        "jobs": jobs_running,
        "unread_notifications": unread,
        "integrations": {"spacetrack": spacetrack_configured(), "ai_provider": bool(cfg.anthropic_api_key),
                         "auto_update": cfg.auto_update, "eop": eop_service.describe(eop)["eop"]},
    }


@router.get("/meta/regimes", tags=["system"])
def regimes():
    return REGIME_INFO


@router.get("/objects", tags=["catalog"], summary="Search the object catalogue")
def list_objects(q: str | None = Query(None, max_length=64), object_type: str | None = None,
                 regime: str | None = None, constellation: str | None = None, category_filter: str | None = Query(None, alias="category"),
                 freshness: str | None = None, include_decayed: bool = False,
                 sort: str = Query("norad_id", pattern="^(norad_id|name|perigee_km|apogee_km|inclination|latest_epoch|period_min)$"),
                 order: str = Query("asc", pattern="^(asc|desc)$"),
                 limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0),
                 s: Session = Depends(get_session)):
    total, rows = search_objects(s, q, object_type, regime, constellation, category_filter, freshness,
                                 include_decayed, None, sort, order, limit, offset)
    mem = memberships_for(s, [o.norad_id for o in rows])
    now = utcnow()
    return {"total": total, "limit": limit, "offset": offset,
            "items": [object_summary(o, now, mem.get(o.norad_id)) for o in rows]}


@router.get("/objects/{norad_id}", tags=["catalog"], summary="Object profile")
def get_object(norad_id: int, s: Session = Depends(get_session)):
    o = _obj_or_404(s, norad_id)
    mem = memberships_for(s, [norad_id]).get(norad_id, [])
    e = latest_elset(s, o)
    now = utcnow()
    out = object_summary(o, now, mem)
    out.update({
        "launch_date": o.launch_date, "launch_site": o.launch_site, "decay_date": o.decay_date,
        "rcs_m2": o.rcs_m2, "rcs_size": o.rcs_size, "satcat_source": o.satcat_source,
        "satcat_updated_at": o.satcat_updated_at.isoformat() if o.satcat_updated_at else None,
        "first_seen": o.first_seen.isoformat(), "memberships": mem,
        "latest_elements": elset_dict(e) if e else None,
        "quality_detail": assess(o, now, {m["method"] for m in mem}),
    })
    if e:
        out["quality_detail"]["source"] = e.source
    return out


@router.get("/objects/{norad_id}/elements", tags=["catalog"], summary="Element-set history")
def object_elements(norad_id: int, limit: int = Query(200, ge=1, le=5000), s: Session = Depends(get_session)):
    _obj_or_404(s, norad_id)
    rows = list(s.scalars(select(ElementSet).where(ElementSet.norad_id == norad_id)
                          .order_by(ElementSet.epoch.desc()).limit(limit)))
    return {"norad_id": norad_id, "count": len(rows), "items": [elset_dict(e) for e in rows]}


@router.get("/objects/{norad_id}/history", tags=["intelligence"], summary="Historical orbit analysis")
def object_history(norad_id: int, days: float = Query(90, ge=1, le=3650), s: Session = Depends(get_session)):
    _obj_or_404(s, norad_id)
    rows = list(s.scalars(select(ElementSet).where(ElementSet.norad_id == norad_id,
                                                   ElementSet.epoch >= utcnow() - timedelta(days=days))
                          .order_by(ElementSet.epoch)))
    events = list(s.scalars(select(OrbitalEvent).where(OrbitalEvent.norad_id == norad_id)
                            .order_by(OrbitalEvent.event_time)))
    return {"norad_id": norad_id, "count": len(rows), "series": hist.series(rows), "trends": hist.trends(rows),
            "quantities": hist.QUANTITIES,
            "events": [{"id": e.id, "kind": e.kind, "time": e.event_time.isoformat(), "label": e.label,
                        "status": e.status} for e in events],
            "method": "Observed change: median of the last three element sets minus the first three. Trend: "
                      "Theil–Sen slope, a gradual trend when it exceeds 3× the fitting noise and its 95% interval "
                      "excludes zero. A step change is change the trend does not explain (> 5× noise) concentrated in one "
                      "interval; a rate change means the two halves of the period have clearly different slopes "
                      "(e.g. accelerating decay). Noise is estimated from consecutive differences.",
            "note": "Differences between element sets include TLE fitting noise; see noise_sigma per quantity."}


@router.get("/objects/{norad_id}/compare-epochs", tags=["intelligence"], summary="Compare two element sets")
def compare_epochs(norad_id: int, a: int, b: int, s: Session = Depends(get_session)):
    ea, eb = s.get(ElementSet, a), s.get(ElementSet, b)
    if not ea or not eb or ea.norad_id != norad_id or eb.norad_id != norad_id:
        raise HTTPException(404, "element sets not found for this object")
    return {"a": elset_dict(ea), "b": elset_dict(eb), "comparison": hist.compare_states(ea, eb)}


@router.get("/objects/{norad_id}/residuals", tags=["intelligence"], summary="TLE consistency residuals")
def object_residuals(norad_id: int, days: float = Query(60, ge=1, le=365), s: Session = Depends(get_session)):
    _obj_or_404(s, norad_id)
    rows = list(s.scalars(select(ElementSet).where(ElementSet.norad_id == norad_id,
                                                   ElementSet.epoch >= utcnow() - timedelta(days=days))
                          .order_by(ElementSet.epoch)))
    res = uncertainty.tle_residuals([elset_to_mean(e) for e in rows])
    model = uncertainty.fit_growth(res)
    return {"norad_id": norad_id, "residuals": [r.__dict__ for r in res],
            "growth_model": model.as_dict() if model else None, "method": uncertainty.METHOD,
            "min_samples": uncertainty.MIN_SAMPLES,
            "note": "Residual = older element set propagated to the newer epoch minus the newer set, in the newer "
                    "set's RIC frame. A lower-bound sample of prediction error."}


@router.get("/objects/{norad_id}/state", tags=["catalog"], summary="Propagated state at a time")
def object_state(norad_id: int, t: datetime | None = None, s: Session = Depends(get_session)):
    o = _obj_or_404(s, norad_id)
    e = latest_elset(s, o)
    if e is None:
        raise HTTPException(409, "no element sets stored for this object")
    when = ensure_utc(t) if t else utcnow()
    err, r, v = propagate(build_satrec(elset_to_mean(e)), when)
    if err:
        return {"available": False, "reason": f"SGP4 error {err}: {SGP4_ERRORS.get(err)}"}
    jd, fr = to_jd(when)
    eop = eop_service.lookup(s, when)
    r_ecef, v_ecef = teme_to_ecef(r, v, jd, fr, eop)
    lat, lon, h = ecef_to_geodetic(r_ecef)
    span = (when - e.epoch).total_seconds() / 86400.0
    return {
        "available": True, "time": when.isoformat(), "nature": "propagated (SGP4 prediction)" if span > 0 else
        "propagated (SGP4, before element epoch)",
        "teme": {"r_km": r.tolist(), "v_km_s": v.tolist()},
        "itrf": {"r_km": r_ecef.tolist(), "v_km_s": v_ecef.tolist()},
        "geodetic": {"lat_deg": float(lat), "lon_deg": float(lon), "alt_km": float(h)},
        "speed_km_s": float(np.linalg.norm(v)),
        "element_set": {"id": e.id, "epoch": e.epoch.isoformat(), "source": e.source},
        "confidence": propagation_confidence(span, o.regime),
        "frames": eop_service.describe(eop),
    }


@router.get("/objects/{norad_id}/track", tags=["catalog"], summary="Trajectory samples")
def object_track(norad_id: int, start: datetime | None = None, minutes: float = Query(100, gt=0, le=2880),
                 step_s: float = Query(30, ge=1, le=600), s: Session = Depends(get_session)):
    o = _obj_or_404(s, norad_id)
    e = latest_elset(s, o)
    if e is None:
        raise HTTPException(409, "no element sets stored for this object")
    t0 = ensure_utc(start) if start else utcnow()
    sat = build_satrec(elset_to_mean(e))
    jd, fr = jd_grid(t0, minutes * 60, step_s)
    err, r, v = sat.sgp4_array(jd, fr)
    ok = err == 0
    r_ecef, _ = teme_to_ecef(r, None, jd, fr, eop_service.lookup(s, t0))
    lat, lon, h = ecef_to_geodetic(r_ecef)
    return {
        "norad_id": norad_id, "start": t0.isoformat(), "step_s": step_s,
        "t": [jd_to_datetime(a, b).isoformat() for a, b in zip(jd, fr)],
        "teme_km": nanlist(np.where(ok[:, None], r, np.nan), 3),
        "lat": nanlist(np.where(ok, lat, np.nan), 4), "lon": nanlist(np.where(ok, lon, np.nan), 4),
        "alt_km": nanlist(np.where(ok, h, np.nan), 3),
        "element_epoch": e.epoch.isoformat(), "nature": "SGP4 prediction from catalogue elements",
    }


@router.get("/objects/{norad_id}/events", tags=["intelligence"])
def object_events(norad_id: int, s: Session = Depends(get_session)):
    _obj_or_404(s, norad_id)
    ev = list(s.scalars(select(OrbitalEvent).where(OrbitalEvent.norad_id == norad_id).order_by(OrbitalEvent.event_time.desc())))
    conj = list(s.scalars(select(ConjunctionEvent).where((ConjunctionEvent.primary_id == norad_id) |
                                                         (ConjunctionEvent.secondary_id == norad_id))
                          .order_by(ConjunctionEvent.tca.desc()).limit(50)))
    return {"orbital_events": [{"id": x.id, "kind": x.kind, "time": x.event_time.isoformat(), "label": x.label,
                                "status": x.status, "score": x.score} for x in ev],
            "conjunctions": [{"id": c.id, "other": c.secondary_id if c.primary_id == norad_id else c.primary_id,
                              "tca": c.tca.isoformat(), "miss_km": c.miss_distance_km, "tier": c.screening_tier,
                              "run_id": c.run_id} for c in conj]}


@router.get("/visual/catalog", tags=["visualisation"],
            summary="Compact element sets for client-side SGP4 animation")
def visual_catalog(s: Session = Depends(get_session)):
    """The 3D view propagates these OMM elements in the browser (satellite.js, a port of the same Vallado
    SGP4 code) purely for animation. All analytics run on the server."""
    pop = population_filter(s)
    objs = list(s.scalars(select(SpaceObject).where(pop, SpaceObject.latest_epoch.is_not(None),
                                                    SpaceObject.decay_date.is_(None))))
    ids = [o.latest_elset_id for o in objs if o.latest_elset_id]
    es = {}
    for i in range(0, len(ids), 800):
        for e in s.scalars(select(ElementSet).where(ElementSet.id.in_(ids[i:i + 800]))):
            es[e.id] = e
    # Metadata for the 3D model resolver: verified groups, DISCOS size/shape, analyst model assignments.
    nids = [o.norad_id for o in objs]
    groups: dict[int, set[str]] = {}
    phys: dict[int, tuple[float | None, str | None]] = {}
    for i in range(0, len(nids), 800):
        chunk = nids[i:i + 800]
        for g in s.scalars(select(GroupMembership).where(GroupMembership.norad_id.in_(chunk))):
            groups.setdefault(g.norad_id, set()).add(g.group_key)
        for r in s.scalars(select(ProviderRecord).where(ProviderRecord.provider == "esa-discos",
                                                         ProviderRecord.status == "found",
                                                         ProviderRecord.norad_id.in_(chunk))):
            if (r.identity or {}).get("status") == "conflict":
                continue  # COSPAR mismatch: do not scale a model with data that may describe another object
            p = (r.attributes or {}).get("physical") or {}
            dims = [p.get(k) for k in ("width_m", "height_m", "depth_m", "length_m", "diameter_m", "span_m")]
            dims = [d for d in dims if isinstance(d, (int, float)) and d > 0]
            phys[r.norad_id] = (max(dims) if dims else None, p.get("shape"))
    assigned = {a.norad_id: f"{a.model_id}|{a.accuracy}" for a in s.scalars(select(ModelAssignment))}
    fields = ["norad", "name", "category", "regime", "epoch", "mean_motion", "eccentricity", "inclination", "raan",
              "arg_of_pericenter", "mean_anomaly", "bstar", "mean_motion_dot", "mean_motion_ddot",
              "object_type", "groups", "size_m", "shape", "model", "synthetic", "cospar"]
    rows = []
    for o in objs:
        e = es.get(o.latest_elset_id)
        if not e:
            continue
        size, shape = phys.get(o.norad_id, (None, None))
        rows.append([o.norad_id, o.name, category(o), o.regime, e.epoch.strftime("%Y-%m-%dT%H:%M:%S.%f"),
                     e.mean_motion, e.eccentricity, e.inclination, e.raan, e.arg_of_pericenter, e.mean_anomaly,
                     e.bstar, e.mean_motion_dot, e.mean_motion_ddot,
                     o.object_type, "|".join(sorted(groups.get(o.norad_id, ()))), size, shape,
                     assigned.get(o.norad_id), bool(o.is_synthetic), o.intl_designator])
    now = utcnow()
    jd, fr = to_jd(now)
    return {"fields": fields, "rows": rows, "generated_at": now.isoformat(), "data_mode": data_mode(s)["mode"],
            "sun_teme_at_generation": sun_direction(jd, fr).tolist()}
