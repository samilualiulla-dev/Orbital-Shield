"""Conjunctions, orbital events, population, re-entry, constellations."""
from __future__ import annotations

from datetime import timedelta

import numpy as np
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..analysis import conjunction, constellations, population
from ..analysis.pc import max_pc, pc_from_states, ric_cov_to_inertial
from ..analysis.quality import assess
from ..core.sgp4_adapter import build_satrec
from ..core.timeutil import jd_grid, jd_to_datetime, utcnow
from ..db import get_session
from ..ingestion.parsers import parse_cdm_kvn
from ..models import (ConjunctionEvent, ConjunctionRun, ElementSet, GroupMembership, OrbitalEvent, ReentryEstimate,
                      SpaceObject)
from ..services import jobs, settings_store
from ..services.catalog import elset_to_mean, memberships_for, object_summary, population_filter
from .security import require_admin, require_api_key, require_partner
from .util import nanlist

router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_key)])


def _names(s: Session, ids):
    ids = list({i for i in ids if i is not None})
    out = {}
    for i in range(0, len(ids), 800):
        out.update({n: (name, synth) for n, name, synth in s.execute(
            select(SpaceObject.norad_id, SpaceObject.name, SpaceObject.is_synthetic)
            .where(SpaceObject.norad_id.in_(ids[i:i + 800])))})
    return out


def _event_row(e: ConjunctionEvent, names) -> dict:
    missing = set((e.details or {}).get("unavailable") or [])
    return {
        "id": e.id, "run_id": e.run_id, "origin": e.origin,
        "primary": {"norad_id": e.primary_id, "name": names.get(e.primary_id, (None,))[0]},
        "secondary": {"norad_id": e.secondary_id, "name": names.get(e.secondary_id, (None,))[0]},
        "tca": e.tca.isoformat(), "miss_distance_km": e.miss_distance_km,
        "relative_speed_km_s": None if "relative_speed" in missing else e.relative_speed_km_s,
        "ric_km": ({"radial": None, "in_track": None, "cross_track": None} if "ric" in missing else
                   {"radial": e.radial_km, "in_track": e.in_track_km, "cross_track": e.cross_track_km}),
        "screening_tier": e.screening_tier, "tier_reason": e.tier_reason, "data_confidence": e.data_confidence,
        "pc": e.pc, "pc_status": e.pc_status, "pc_method": e.pc_method, "pc_note": e.pc_note,
        "element_epochs": {"primary": e.primary_epoch.isoformat() if e.primary_epoch else None,
                           "secondary": e.secondary_epoch.isoformat() if e.secondary_epoch else None},
        "analysis_time": e.created_at.isoformat(),
        "partner_risk": None if e.risk_class is None else {
            "risk_score": e.risk_score, "risk_class": e.risk_class, "explanation": e.explanation,
            **{k: (e.details or {}).get("partner", {}).get(k) for k in ("model", "assessed_at")}},
    }


# ---------------------------------------------------------------- conjunctions

@router.get("/conjunctions/runs", tags=["conjunctions"])
def conjunction_runs(limit: int = Query(20, le=100), s: Session = Depends(get_session)):
    rows = s.scalars(select(ConjunctionRun).order_by(ConjunctionRun.id.desc()).limit(limit))
    return [{"id": r.id, "status": r.status, "started_at": r.started_at.isoformat(),
             "finished_at": r.finished_at.isoformat() if r.finished_at else None,
             "window": [r.window_start.isoformat(), r.window_end.isoformat()], "params": r.params,
             "objects": r.object_count, "candidate_pairs": r.candidate_pairs, "events": r.events_found,
             "method": r.method} for r in rows]


@router.get("/conjunctions", tags=["conjunctions"], summary="Close-approach events")
def list_conjunctions(run_id: int | None = None, tier: str | None = None, norad_id: int | None = None,
                      origin: str | None = None,
                      sort: str = Query("miss", pattern="^(miss|tca|speed)$"),
                      limit: int = Query(100, le=1000), offset: int = 0, s: Session = Depends(get_session)):
    run = s.get(ConjunctionRun, run_id) if run_id else s.scalar(
        select(ConjunctionRun).where(ConjunctionRun.status == "done").order_by(ConjunctionRun.id.desc()).limit(1))
    stmt = select(ConjunctionEvent)
    if origin == "cdm-upload":
        stmt = stmt.where(ConjunctionEvent.origin == "cdm-upload")
    elif run:
        stmt = stmt.where(ConjunctionEvent.run_id == run.id)
    else:
        return {"run": None, "total": 0, "items": [], "tier_counts": {}}
    if norad_id:
        stmt = stmt.where((ConjunctionEvent.primary_id == norad_id) | (ConjunctionEvent.secondary_id == norad_id))
    tier_counts = dict(s.execute(select(ConjunctionEvent.screening_tier, func.count())
                                 .where(stmt.whereclause).group_by(ConjunctionEvent.screening_tier)).all())
    if tier:
        stmt = stmt.where(ConjunctionEvent.screening_tier.in_(tier.upper().split(",")))
    total = s.scalar(select(func.count()).select_from(stmt.subquery()))
    order = {"miss": ConjunctionEvent.miss_distance_km, "tca": ConjunctionEvent.tca,
             "speed": ConjunctionEvent.relative_speed_km_s.desc()}[sort]
    rows = list(s.scalars(stmt.order_by(order).limit(limit).offset(offset)))
    names = _names(s, [x for e in rows for x in (e.primary_id, e.secondary_id)])
    run_info = None
    if run:
        run_info = {"id": run.id, "started_at": run.started_at.isoformat(),
                    "window": [run.window_start.isoformat(), run.window_end.isoformat()],
                    "params": run.params, "objects": run.object_count, "method": run.method}
    return {"run": run_info, "total": total, "tier_counts": tier_counts, "items": [_event_row(e, names) for e in rows]}


@router.get("/conjunctions/{event_id}", tags=["conjunctions"], summary="Event detail with geometry")
def conjunction_detail(event_id: int, s: Session = Depends(get_session)):
    e = s.get(ConjunctionEvent, event_id)
    if e is None:
        raise HTTPException(404, "event not found")
    names = _names(s, [e.primary_id, e.secondary_id])
    out = _event_row(e, names)
    out["details"] = e.details
    pc_cfg = settings_store.get(s, "pc")
    out["pc_context"] = {"hbr_m": pc_cfg["hbr_m"], **max_pc(e.miss_distance_km, pc_cfg["hbr_m"] / 1000.0)}
    objs = {}
    now = utcnow()
    mem = memberships_for(s, [e.primary_id, e.secondary_id])
    for role, nid, es_id in (("primary", e.primary_id, e.primary_elset_id), ("secondary", e.secondary_id, e.secondary_elset_id)):
        o = s.get(SpaceObject, nid)
        objs[role] = {"summary": object_summary(o, now, mem.get(nid)) if o else None,
                      "quality": assess(o, now) if o else None, "elset_id": es_id}
    out["objects"] = objs
    ea = s.get(ElementSet, e.primary_elset_id) if e.primary_elset_id else None
    eb = s.get(ElementSet, e.secondary_elset_id) if e.secondary_elset_id else None
    if ea and eb:
        a, b = build_satrec(elset_to_mean(ea)), build_satrec(elset_to_mean(eb))
        out["relative_distance"] = conjunction.relative_distance_series(a, b, e.tca, 20.0, 5.0)
        # trajectories ±half an orbit around TCA (TEME), for the geometry view
        period = max(60.0, min(ea.period_min or 90, 240.0))
        start = e.tca - timedelta(minutes=period / 2)
        jd, fr = jd_grid(start, period * 60, 30.0)
        _, ra, _ = a.sgp4_array(jd, fr)
        _, rb, _ = b.sgp4_array(jd, fr)
        out["trajectories"] = {"t": [jd_to_datetime(x, y).isoformat() for x, y in zip(jd, fr)],
                               "primary_teme_km": nanlist(ra, 2), "secondary_teme_km": nanlist(rb, 2),
                               "frame": "TEME"}
    return out


class PartnerAssessment(BaseModel):
    risk_score: float = Field(..., description="Score produced by the partner model (scale defined by the model)")
    risk_class: str = Field(..., min_length=1, max_length=16)
    explanation: str = Field(..., min_length=1, max_length=4000)
    model: str | None = Field(None, max_length=64, description="Model name and version")


@router.put("/conjunctions/{event_id}/partner-assessment", tags=["partner"],
            dependencies=[Depends(require_partner)],
            summary="Store the partner AI model's risk assessment for an event")
def put_partner_assessment(event_id: int, body: PartnerAssessment, s: Session = Depends(get_session)):
    """OrbitalShield Core never generates risk_score, risk_class or explanation;
    this endpoint is the only way they are written. Requires X-Partner-Token."""
    e = s.get(ConjunctionEvent, event_id)
    if e is None:
        raise HTTPException(404, "event not found")
    e.risk_score, e.risk_class, e.explanation = body.risk_score, body.risk_class, body.explanation
    e.details = {**(e.details or {}), "partner": {"model": body.model, "assessed_at": utcnow().isoformat()}}
    return _event_row(e, _names(s, [e.primary_id, e.secondary_id]))["partner_risk"]


@router.delete("/conjunctions/{event_id}/partner-assessment", tags=["partner"],
               dependencies=[Depends(require_partner)], summary="Remove the partner assessment")
def delete_partner_assessment(event_id: int, s: Session = Depends(get_session)):
    e = s.get(ConjunctionEvent, event_id)
    if e is None:
        raise HTTPException(404, "event not found")
    e.risk_score = e.risk_class = e.explanation = None
    e.details = {k: v for k, v in (e.details or {}).items() if k != "partner"}
    return {"ok": True}


class ScreenRequest(BaseModel):
    hours: float | None = Field(None, ge=0.5, le=168)
    threshold_km: float | None = Field(None, gt=0, le=100)
    step_s: float | None = Field(None, ge=1, le=120)
    primaries: list[int] | None = None


@router.post("/conjunctions/screen", tags=["conjunctions"], dependencies=[Depends(require_admin)],
             summary="Start a screening run (background job)")
def start_screening(req: ScreenRequest):
    return {"job_id": jobs.submit("screen", req.model_dump(exclude_none=True))}


@router.post("/conjunctions/cdm", tags=["conjunctions"], dependencies=[Depends(require_admin)],
             summary="Import a CCSDS CDM (KVN) and compute Pc from its covariance")
def import_cdm(text: str = Body(..., media_type="text/plain"), s: Session = Depends(get_session)):
    try:
        cdm = parse_cdm_kvn(text)
    except (ValueError, KeyError) as exc:
        raise HTTPException(422, f"CDM could not be parsed: {exc}") from exc
    o1, o2 = cdm.objects
    pc_cfg = settings_store.get(s, "pc")
    hbr_km = (cdm.hbr_m or pc_cfg["hbr_m"]) / 1000.0
    res = None
    if o1.state_km and o2.state_km and o1.cov_rtn_m2 and o2.cov_rtn_m2:
        r1, v1, r2, v2 = map(np.array, (o1.state_km, o1.vel_km_s, o2.state_km, o2.vel_km_s))
        C1 = ric_cov_to_inertial(np.array(o1.cov_rtn_m2) / 1e6, r1, v1)
        C2 = ric_cov_to_inertial(np.array(o2.cov_rtn_m2) / 1e6, r2, v2)
        res = pc_from_states(r1, v1, C1, r2, v2, C2, hbr_km)
    def nid(o):
        try:
            return int(o.designator)
        except (TypeError, ValueError):
            return 0
    r1 = np.array(o1.state_km) if o1.state_km else None
    have_states = bool(o1.state_km and o2.state_km and o1.vel_km_s and o2.vel_km_s)
    if cdm.miss_distance_m is not None:
        miss = cdm.miss_distance_m / 1000.0
    elif have_states:
        miss = float(np.linalg.norm(np.array(o2.state_km) - np.array(o1.state_km)))
    else:
        raise HTTPException(422, "CDM has neither MISS_DISTANCE nor state vectors")
    if cdm.relative_speed_m_s is not None:
        speed = cdm.relative_speed_m_s / 1000.0
    elif have_states:
        speed = float(np.linalg.norm(np.array(o2.vel_km_s) - np.array(o1.vel_km_s)))
    else:
        speed = None
    # Quantities the CDM does not provide are flagged, never shown as zero.
    unavailable = ([] if speed is not None else ["relative_speed"]) + ([] if have_states else ["ric"])
    ev = ConjunctionEvent(
        origin="cdm-upload", primary_id=nid(o1), secondary_id=nid(o2), tca=cdm.tca, miss_distance_km=miss,
        relative_speed_km_s=speed if speed is not None else 0.0, radial_km=0.0, in_track_km=0.0,
        cross_track_km=0.0, screening_tier=conjunction.classify(miss, 1e9)[0], tier_reason="from CDM miss distance",
        pc=res["pc"] if res else None, pc_status="computed" if res else ("reported" if cdm.collision_probability else "unavailable"),
        pc_method=res["method"] if res else cdm.pc_method,
        pc_note=("Computed by OrbitalShield from CDM covariance." if res else
                 "Probability of Collision unavailable — insufficient uncertainty data." if not cdm.collision_probability
                 else "Pc as reported by the CDM originator (covariance not included)."),
        details={"cdm": {"originator": cdm.originator, "message_id": cdm.message_id,
                         "reported_pc": cdm.collision_probability, "reported_method": cdm.pc_method,
                         "hbr_m": hbr_km * 1000, "object_names": [o1.name, o2.name]}, "pc": res,
                 "unavailable": unavailable},
    )
    if not res and cdm.collision_probability is not None:
        ev.pc = cdm.collision_probability
    if r1 is not None and o2.state_km:
        from ..core.frames import to_ric
        ric = to_ric(np.array(o2.state_km) - r1, r1, np.array(o1.vel_km_s))
        ev.radial_km, ev.in_track_km, ev.cross_track_km = map(float, ric)
        ev.screening_tier, ev.tier_reason = conjunction.classify(miss, ev.radial_km)
    s.add(ev)
    s.flush()
    return {"event_id": ev.id, "pc": ev.pc, "pc_status": ev.pc_status, "reported_pc": cdm.collision_probability,
            "computation": res}


# ------------------------------------------------------------- orbital events

@router.get("/events", tags=["intelligence"], summary="Manoeuvre candidates, anomalies, fragmentation candidates")
def list_events(kind: str | None = None, status: str | None = None, norad_id: int | None = None,
                limit: int = Query(100, le=1000), offset: int = 0, s: Session = Depends(get_session)):
    stmt = select(OrbitalEvent)
    if kind:
        stmt = stmt.where(OrbitalEvent.kind.in_(kind.split(",")))
    if status:
        stmt = stmt.where(OrbitalEvent.status == status)
    if norad_id:
        stmt = stmt.where(OrbitalEvent.norad_id == norad_id)
    total = s.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = list(s.scalars(stmt.order_by(OrbitalEvent.event_time.desc()).limit(limit).offset(offset)))
    names = _names(s, [e.norad_id for e in rows])
    return {"total": total, "items": [{
        "id": e.id, "kind": e.kind, "norad_id": e.norad_id, "name": names.get(e.norad_id, (None,))[0],
        "event_time": e.event_time.isoformat(), "detected_at": e.detected_at.isoformat(), "label": e.label,
        "method": e.method, "score": e.score, "status": e.status, "evidence": e.evidence} for e in rows]}


class EventStatus(BaseModel):
    status: str = Field(pattern="^(unverified|confirmed|dismissed)$")


@router.patch("/events/{event_id}", tags=["intelligence"], dependencies=[Depends(require_admin)])
def set_event_status(event_id: int, body: EventStatus, s: Session = Depends(get_session)):
    e = s.get(OrbitalEvent, event_id)
    if e is None:
        raise HTTPException(404, "event not found")
    e.status = body.status
    return {"id": e.id, "status": e.status}


# ------------------------------------------------------------------ population

def _on_orbit(s: Session):
    return list(s.scalars(select(SpaceObject).where(population_filter(s), SpaceObject.latest_epoch.is_not(None),
                                                    SpaceObject.decay_date.is_(None))))


@router.get("/population/summary", tags=["debris"])
def population_summary(s: Session = Depends(get_session)):
    objs = _on_orbit(s)
    return {**population.summarize(objs), "generated_at": utcnow().isoformat()}


@router.get("/population/density", tags=["debris"], summary="Time-weighted altitude distribution & spatial density")
def population_density(max_alt_km: float = Query(2000, ge=200, le=40000), bin_km: float = Query(25, ge=5, le=2000),
                       group_by: str = Query("type", pattern="^(type|regime)$"), s: Session = Depends(get_session)):
    objs = _on_orbit(s)
    ids = [o.latest_elset_id for o in objs if o.latest_elset_id]
    es = {}
    for i in range(0, len(ids), 800):
        for e in s.scalars(select(ElementSet).where(ElementSet.id.in_(ids[i:i + 800]))):
            es[e.id] = e
    a, ecc, grp = [], [], []
    for o in objs:
        e = es.get(o.latest_elset_id)
        if not e:
            continue
        a.append(e.semi_major_axis_km)
        ecc.append(e.eccentricity)
        grp.append((o.object_type or "UNSPECIFIED") if group_by == "type" else (o.regime or "UNKNOWN"))
    if not a:
        return {"bin_center_km": [], "series": {}}
    edges = np.arange(0, max_alt_km + bin_km, bin_km)
    out = population.altitude_density(np.array(a), np.array(ecc), grp, edges)
    out["method"] = "time-weighted altitude sampling (48 points per orbit, uniform in mean anomaly)"
    return out


@router.get("/population/map", tags=["debris"], summary="Environment map: altitude × inclination")
def population_map(max_alt_km: float = Query(2000, ge=200, le=40000), alt_bin_km: float = Query(50, ge=10),
                   inc_bin_deg: float = Query(2, ge=0.5, le=30), object_type: str | None = None,
                   s: Session = Depends(get_session)):
    objs = [o for o in _on_orbit(s) if not object_type or o.object_type == object_type]
    rows = [(o.apogee_km, o.perigee_km, o.inclination) for o in objs if o.apogee_km is not None]
    if not rows:
        return {"counts": []}
    ap, pe, inc = map(np.array, zip(*rows))
    from ..core.constants import WGS72_RE_KM
    a = WGS72_RE_KM + (ap + pe) / 2
    e = (ap - pe) / (2 * a)
    return population.environment_map(a, e, inc, np.arange(0, max_alt_km + alt_bin_km, alt_bin_km),
                                      np.arange(0, 180 + inc_bin_deg, inc_bin_deg))


@router.get("/population/history", tags=["debris"], summary="Historical population")
def population_history(s: Session = Depends(get_session)):
    from ..models import PopulationSnapshot
    allobj = list(s.scalars(select(SpaceObject).where(population_filter(s))))
    sat_hist = population.history_from_satcat(allobj)
    snaps = list(s.scalars(select(PopulationSnapshot).order_by(PopulationSnapshot.taken_at)))
    return {"satcat_history": sat_hist,
            "satcat_note": None if sat_hist else "SATCAT launch/decay dates not loaded — historical population "
                                                 "unavailable. Run a CelesTrak update to load SATCAT.",
            "snapshots": [{"time": x.taken_at.isoformat(), "counts": x.counts, "note": x.note} for x in snaps]}


# --------------------------------------------------------------------- re-entry

@router.get("/reentry", tags=["reentry"], summary="Decay monitoring and approximate re-entry windows")
def reentry_list(s: Session = Depends(get_session)):
    rows = list(s.scalars(select(ReentryEstimate).order_by(ReentryEstimate.nominal)))
    names = _names(s, [r.norad_id for r in rows])
    since = (utcnow() - timedelta(days=90)).date().isoformat()
    decayed = list(s.scalars(select(SpaceObject).where(SpaceObject.decay_date >= since)
                             .order_by(SpaceObject.decay_date.desc()).limit(100)))
    return {
        "estimates": [{"norad_id": r.norad_id, "name": names.get(r.norad_id, (None,))[0],
                       "computed_at": r.computed_at.isoformat(), "basis_epoch": r.basis_epoch.isoformat(),
                       "perigee_km": r.perigee_km, "apogee_km": r.apogee_km,
                       "nominal": r.nominal.isoformat() if r.nominal else None,
                       "window_start": r.window_start.isoformat() if r.window_start else None,
                       "window_end": r.window_end.isoformat() if r.window_end else None,
                       "method": r.method, **(r.details or {})} for r in rows],
        "recent_decays": [{"norad_id": o.norad_id, "name": o.name, "decay_date": o.decay_date,
                           "object_type": o.object_type, "source": o.satcat_source} for o in decayed],
        "official_predictions": "Space-Track TIP messages are not loaded" ,
        "method_note": "Exponential-atmosphere lifetime model; window [t/1.5, 1.5·t] is a heuristic band.",
    }


@router.get("/reentry/{norad_id}/altitude", tags=["reentry"])
def reentry_altitude(norad_id: int, days: float = 60, s: Session = Depends(get_session)):
    rows = list(s.scalars(select(ElementSet).where(ElementSet.norad_id == norad_id,
                                                   ElementSet.epoch >= utcnow() - timedelta(days=days))
                          .order_by(ElementSet.epoch)))
    return {"t": [e.epoch.isoformat() for e in rows], "perigee_km": [e.perigee_km for e in rows],
            "apogee_km": [e.apogee_km for e in rows]}


# --------------------------------------------------------------- constellations

@router.get("/constellations", tags=["constellations"])
def constellation_list(s: Session = Depends(get_session)):
    pop_ids = select(SpaceObject.norad_id).where(population_filter(s), SpaceObject.latest_epoch.is_not(None))
    rows = s.execute(select(GroupMembership.group_key, GroupMembership.method, func.count())
                     .where(GroupMembership.norad_id.in_(pop_ids))
                     .group_by(GroupMembership.group_key, GroupMembership.method)).all()
    out: dict[str, dict] = {}
    for key, method, n in rows:
        if key not in constellations.CONSTELLATIONS:
            continue
        d = out.setdefault(key, {"key": key, **constellations.CONSTELLATIONS[key], "members": 0, "by_method": {}})
        d["by_method"][method] = n
        d["members"] += n
    return sorted(out.values(), key=lambda d: -d["members"])


@router.get("/constellations/{key}", tags=["constellations"])
def constellation_detail(key: str, s: Session = Depends(get_session)):
    key = key.upper()
    mems = list(s.scalars(select(GroupMembership).where(GroupMembership.group_key == key)))
    if not mems:
        raise HTTPException(404, "no members recorded for this group")
    ids = list({m.norad_id for m in mems})
    objs = []
    for i in range(0, len(ids), 800):
        objs += list(s.scalars(select(SpaceObject).where(SpaceObject.norad_id.in_(ids[i:i + 800]),
                                                         SpaceObject.latest_epoch.is_not(None))))
    latest_seen = max(m.last_seen for m in mems)
    joins: dict[str, int] = {}
    for m in mems:
        d = m.first_seen.date().isoformat()
        joins[d] = joins.get(d, 0) + 1
    departed = [m.norad_id for m in mems if m.method == "source-group" and m.last_seen < latest_seen - timedelta(hours=1)]
    mem_map = memberships_for(s, [o.norad_id for o in objs])
    now = utcnow()
    return {
        "key": key, "info": constellations.CONSTELLATIONS.get(key, {"name": key}),
        "stats": constellations.stats(objs, mems),
        "membership_history": {"first_seen_by_day": dict(sorted(joins.items())), "no_longer_listed": departed[:200],
                               "note": "Built from OrbitalShield's own ingestion log — history starts with the first "
                                       "download of this group."},
        "members": [object_summary(o, now, mem_map.get(o.norad_id)) for o in
                    sorted(objs, key=lambda o: o.norad_id)[:2000]],
    }
