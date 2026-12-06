"""Controlled tools for the AI analyst.

Each tool reads from the database / calculation modules and returns
structured data with provenance: what kind of information it is
(catalog | propagated | estimate | prediction | unavailable), its source and
its timestamp. The model is instructed to use only these numbers.
"""
from __future__ import annotations

from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..analysis import population
from ..analysis.quality import freshness
from ..core.frames import ecef_to_geodetic, teme_to_ecef
from ..core.sgp4_adapter import build_satrec, propagate, propagation_confidence
from ..core.timeutil import to_jd, utcnow
from ..models import ConjunctionEvent, ConjunctionRun, IngestionRun, OrbitalEvent, ReentryEstimate, SpaceObject
from ..services import eop as eop_service
from ..services.catalog import (data_mode, elset_dict, elset_to_mean, latest_elset, memberships_for, object_summary,
                                population_filter, search_objects)
from .glossary import lookup

TIER_ORDER = {"LOW": 0, "MODERATE": 1, "HIGH": 2, "CRITICAL": 3}



def _missing(e) -> set:
    return set((e.details or {}).get("unavailable") or [])


def _speed(e):
    """Relative speed, or None when the source (e.g. a CDM) did not provide it."""
    return None if "relative_speed" in _missing(e) else round(e.relative_speed_km_s, 3)


def _ric(e):
    return None if "ric" in _missing(e) else [round(e.radial_km, 4), round(e.in_track_km, 4), round(e.cross_track_km, 4)]

def _names(session: Session, ids) -> dict[int, str | None]:
    ids = list({i for i in ids if i is not None})
    if not ids:
        return {}
    return {n: name for n, name in session.execute(select(SpaceObject.norad_id, SpaceObject.name)
                                                   .where(SpaceObject.norad_id.in_(ids)))}


def t_search_objects(s: Session, query: str = "", regime: str | None = None, object_type: str | None = None,
                     limit: int = 10) -> dict:
    total, rows = search_objects(s, q=query or None, regime=regime, object_type=object_type, limit=min(limit, 25))
    mem = memberships_for(s, [o.norad_id for o in rows])
    return {"total_matches": total, "objects": [object_summary(o, memberships=mem.get(o.norad_id)) for o in rows],
            "provenance": {"kind": "catalog", "source": "OrbitalShield catalogue database"}}


def t_get_object(s: Session, norad_id: int) -> dict:
    o = s.get(SpaceObject, int(norad_id))
    if o is None:
        return {"error": f"NORAD {norad_id} is not in the database", "kind": "unavailable"}
    mem = memberships_for(s, [o.norad_id]).get(o.norad_id, [])
    out = {"object": object_summary(o, memberships=mem), "memberships": mem,
           "launch_date": o.launch_date, "decay_date": o.decay_date, "owner": o.owner}
    e = latest_elset(s, o)
    if e:
        now = utcnow()
        out["latest_elements"] = {**elset_dict(e), "provenance": {"kind": "catalog", "source": e.source,
                                                                  "epoch": e.epoch.isoformat()}}
        try:
            err, r, v = propagate(build_satrec(elset_to_mean(e)), now)
            if err == 0:
                jd, fr = to_jd(now)
                eop = eop_service.lookup(s, now)
                r_ecef, _ = teme_to_ecef(r, v, jd, fr, eop)
                lat, lon, h = ecef_to_geodetic(r_ecef)
                out["current_state"] = {
                    "time": now.isoformat(), "lat_deg": round(float(lat), 3), "lon_deg": round(float(lon), 3),
                    "altitude_km": round(float(h), 2), "speed_km_s": round(float((v @ v) ** 0.5), 4),
                    "provenance": {"kind": "propagated", "model": "SGP4", "from_epoch": e.epoch.isoformat(),
                                   **propagation_confidence((now - e.epoch).total_seconds() / 86400, o.regime)}}
        except ValueError:
            out["current_state"] = {"kind": "unavailable", "reason": "SGP4 could not propagate this element set"}
    else:
        out["latest_elements"] = {"kind": "unavailable", "reason": "no element sets stored"}
    return out


def t_compare_objects(s: Session, norad_ids: list[int]) -> dict:
    return {"objects": [t_get_object(s, n) for n in norad_ids[:4]]}


def t_list_conjunctions(s: Session, min_tier: str = "LOW", norad_id: int | None = None, limit: int = 10) -> dict:
    run = s.scalar(select(ConjunctionRun).where(ConjunctionRun.status == "done").order_by(ConjunctionRun.id.desc()).limit(1))
    if run is None:
        return {"kind": "unavailable", "reason": "no conjunction screening has been run yet"}
    stmt = select(ConjunctionEvent).where(ConjunctionEvent.run_id == run.id)
    if norad_id:
        stmt = stmt.where((ConjunctionEvent.primary_id == norad_id) | (ConjunctionEvent.secondary_id == norad_id))
    rows = [e for e in s.scalars(stmt.order_by(ConjunctionEvent.miss_distance_km))
            if TIER_ORDER.get(e.screening_tier, 0) >= TIER_ORDER.get(min_tier.upper(), 0)][:min(limit, 25)]
    names = _names(s, [x for e in rows for x in (e.primary_id, e.secondary_id)])
    return {
        "screening_run": {"id": run.id, "computed_at": run.started_at.isoformat(),
                          "window": [run.window_start.isoformat(), run.window_end.isoformat()],
                          "threshold_km": run.params.get("threshold_km"), "method": run.method,
                          "objects_screened": run.object_count},
        "events": [{"event_id": e.id, "primary": e.primary_id, "primary_name": names.get(e.primary_id),
                    "secondary": e.secondary_id, "secondary_name": names.get(e.secondary_id),
                    "tca": e.tca.isoformat(), "miss_distance_km": round(e.miss_distance_km, 4),
                    "relative_speed_km_s": _speed(e),
                    "ric_km": _ric(e),
                    "screening_tier": e.screening_tier, "tier_reason": e.tier_reason,
                    "data_confidence": e.data_confidence, "pc": e.pc, "pc_status": e.pc_status,
                    "pc_note": e.pc_note} for e in rows],
        "provenance": {"kind": "prediction", "model": "SGP4 propagation of catalogue element sets"},
    }


def t_get_conjunction(s: Session, event_id: int) -> dict:
    e = s.get(ConjunctionEvent, int(event_id))
    if e is None:
        return {"kind": "unavailable", "reason": f"conjunction event {event_id} not found"}
    names = _names(s, [e.primary_id, e.secondary_id])
    return {
        "event_id": e.id, "origin": e.origin, "primary": e.primary_id, "primary_name": names.get(e.primary_id),
        "secondary": e.secondary_id, "secondary_name": names.get(e.secondary_id), "tca": e.tca.isoformat(),
        "miss_distance_km": e.miss_distance_km, "relative_speed_km_s": _speed(e),
        "relative_position_ric_km": (None if _ric(e) is None else
                                     {"radial": e.radial_km, "in_track": e.in_track_km, "cross_track": e.cross_track_km}),
        "element_epochs": {"primary": e.primary_epoch.isoformat() if e.primary_epoch else None,
                           "secondary": e.secondary_epoch.isoformat() if e.secondary_epoch else None},
        "propagation_span_days": (e.details or {}).get("propagation_span_days"),
        "screening_tier": e.screening_tier, "tier_reason": e.tier_reason, "data_confidence": e.data_confidence,
        "pc": e.pc, "pc_status": e.pc_status, "pc_method": e.pc_method, "pc_note": e.pc_note,
        "partner_risk_assessment": {"risk_score": e.risk_score, "risk_class": e.risk_class,
                                    "explanation": e.explanation} if e.risk_class else "not available",
        "analysis_time": e.created_at.isoformat(),
        "provenance": {"kind": "prediction", "model": "SGP4 + Brent TCA refinement"},
    }


def t_list_orbital_events(s: Session, kind: str | None = None, norad_id: int | None = None, limit: int = 15) -> dict:
    stmt = select(OrbitalEvent).order_by(OrbitalEvent.event_time.desc())
    if kind:
        stmt = stmt.where(OrbitalEvent.kind == kind)
    if norad_id:
        stmt = stmt.where(OrbitalEvent.norad_id == norad_id)
    rows = list(s.scalars(stmt.limit(min(limit, 30))))
    names = _names(s, [e.norad_id for e in rows])
    return {"events": [{"id": e.id, "kind": e.kind, "norad_id": e.norad_id, "name": names.get(e.norad_id),
                        "event_time": e.event_time.isoformat(), "label": e.label, "status": e.status,
                        "score": e.score, "triggers": (e.evidence or {}).get("triggers"), "method": e.method}
                       for e in rows],
            "provenance": {"kind": "estimate", "note": "statistical candidates from element-set history; "
                                                       "require verification"}}


def t_environment_summary(s: Session, regime: str | None = None) -> dict:
    pop = population_filter(s)
    stmt = select(SpaceObject).where(pop, SpaceObject.latest_epoch.is_not(None), SpaceObject.decay_date.is_(None))
    if regime:
        stmt = stmt.where(SpaceObject.regime == regime)
    objs = list(s.scalars(stmt))
    now = utcnow()
    fresh: dict[str, int] = {}
    for o in objs:
        lab, _ = freshness(o.latest_epoch, o.regime, now)
        fresh[lab] = fresh.get(lab, 0) + 1
    newest = max((o.latest_epoch for o in objs), default=None)
    return {"regime_filter": regime, "summary": population.summarize(objs), "freshness": fresh,
            "data_mode": data_mode(s),
            "provenance": {"kind": "catalog", "as_of": newest.isoformat() if newest else None}}


def t_stale_objects(s: Session, limit: int = 15) -> dict:
    pop = population_filter(s)
    rows = list(s.scalars(select(SpaceObject).where(pop, SpaceObject.latest_epoch.is_not(None),
                                                    SpaceObject.decay_date.is_(None))
                          .order_by(SpaceObject.latest_epoch.asc()).limit(min(limit, 30))))
    return {"oldest_element_sets": [object_summary(o) for o in rows],
            "provenance": {"kind": "catalog", "note": "ordered by element-set epoch, oldest first"}}


def t_reentry_candidates(s: Session, limit: int = 15) -> dict:
    rows = list(s.scalars(select(ReentryEstimate).order_by(ReentryEstimate.nominal).limit(min(limit, 30))))
    names = _names(s, [r.norad_id for r in rows])
    return {"estimates": [{"norad_id": r.norad_id, "name": names.get(r.norad_id), "perigee_km": r.perigee_km,
                           "nominal": r.nominal.isoformat() if r.nominal else None,
                           "window": [r.window_start.isoformat() if r.window_start else None,
                                      r.window_end.isoformat() if r.window_end else None],
                           "method": r.method, "basis_epoch": r.basis_epoch.isoformat(),
                           "uncertainty_note": (r.details or {}).get("uncertainty_note")} for r in rows],
            "provenance": {"kind": "estimate", "note": "approximate decay windows; official TIP supersedes"}}


def t_data_status(s: Session) -> dict:
    runs = list(s.scalars(select(IngestionRun).order_by(IngestionRun.started_at.desc()).limit(10)))
    newest = s.scalar(select(func.max(SpaceObject.latest_epoch)))
    return {"data_mode": data_mode(s), "newest_epoch": newest.isoformat() if newest else None,
            "recent_ingestion_runs": [{"source": r.source, "dataset": r.dataset, "status": r.status,
                                       "time": r.started_at.isoformat(), "message": r.message} for r in runs]}


def t_explain_term(s: Session, term: str) -> dict:
    return lookup(term)


TOOLS = {
    "search_objects": (t_search_objects, "Search the catalogue by name, NORAD ID or international designator.",
                       {"query": {"type": "string"}, "regime": {"type": "string", "enum": ["LEO", "MEO", "GEO", "HEO", "OTHER"]},
                        "object_type": {"type": "string", "enum": ["PAYLOAD", "ROCKET BODY", "DEBRIS", "UNKNOWN"]},
                        "limit": {"type": "integer"}}, []),
    "get_object": (t_get_object, "Full profile of one object: identity, latest elements, data quality, "
                                 "current SGP4-propagated position.", {"norad_id": {"type": "integer"}}, ["norad_id"]),
    "compare_objects": (t_compare_objects, "Profiles of 2–4 objects for comparison.",
                        {"norad_ids": {"type": "array", "items": {"type": "integer"}}}, ["norad_ids"]),
    "list_conjunctions": (t_list_conjunctions, "Close approaches from the latest screening run, closest first.",
                          {"min_tier": {"type": "string", "enum": ["LOW", "MODERATE", "HIGH", "CRITICAL"]},
                           "norad_id": {"type": "integer"}, "limit": {"type": "integer"}}, []),
    "get_conjunction": (t_get_conjunction, "Full details of one conjunction event.",
                        {"event_id": {"type": "integer"}}, ["event_id"]),
    "list_orbital_events": (t_list_orbital_events, "Manoeuvre candidates, anomalies and fragmentation candidates.",
                            {"kind": {"type": "string", "enum": ["maneuver_candidate", "anomaly", "fragmentation_candidate"]},
                             "norad_id": {"type": "integer"}, "limit": {"type": "integer"}}, []),
    "environment_summary": (t_environment_summary, "Population statistics and data freshness, optionally per regime.",
                            {"regime": {"type": "string", "enum": ["LEO", "MEO", "GEO", "HEO", "OTHER"]}}, []),
    "stale_objects": (t_stale_objects, "Objects with the oldest element sets.", {"limit": {"type": "integer"}}, []),
    "reentry_candidates": (t_reentry_candidates, "Objects with approximate re-entry windows.",
                           {"limit": {"type": "integer"}}, []),
    "data_status": (t_data_status, "Data mode and recent ingestion runs.", {}, []),
    "explain_term": (t_explain_term, "Definition of an SSA term from the curated glossary.",
                     {"term": {"type": "string"}}, ["term"]),
}


def tool_specs() -> list[dict]:
    return [{"name": n, "description": d, "input_schema": {"type": "object", "properties": p, "required": r}}
            for n, (_, d, p, r) in TOOLS.items()]


def call_tool(session: Session, name: str, args: dict) -> dict:
    if name not in TOOLS:
        return {"error": f"unknown tool {name}"}
    fn = TOOLS[name][0]
    try:
        return fn(session, **(args or {}))
    except TypeError as exc:
        return {"error": f"bad arguments for {name}: {exc}"}
