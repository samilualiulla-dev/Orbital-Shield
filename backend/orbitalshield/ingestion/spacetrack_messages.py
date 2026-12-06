"""Space-Track message classes beyond element sets.

* TIP  (Tracking and Impact Prediction): official re-entry predictions issued
  by the 18th/19th Space Defense Squadron. Stored as ReentryEstimate rows with
  method TIP_METHOD; OrbitalShield's own decay model never overwrites them.
* cdm_public: public conjunction summaries (TCA, minimum range, reported Pc).
  They carry no state vectors or covariance, so relative speed and RIC
  components are derived by OrbitalShield's SGP4 at the reported TCA when both
  objects are in the catalogue, and labelled as such.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..analysis import conjunction
from ..core.sgp4_adapter import build_satrec
from ..core.timeutil import utcnow
from ..models import ConjunctionEvent, ElementSet, ReentryEstimate, SpaceObject

TIP_METHOD = "Space-Track TIP (18th/19th SDS)"
CDM_PUBLIC_ORIGIN = "cdm-public"


def _time(v) -> datetime | None:
    if not v:
        return None
    s = str(v).strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def _float(v) -> float | None:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x == x else None


def _rows(text: str) -> list[dict]:
    data = json.loads(text) if text and text.strip() else []
    return data if isinstance(data, list) else []


def store_tip(session: Session, text: str) -> tuple[int, list[str]]:
    """Keep the newest TIP message per object. Returns (stored, problems)."""
    problems: list[str] = []
    newest: dict[int, dict] = {}
    for r in _rows(text):
        try:
            nid = int(r.get("NORAD_CAT_ID") or r.get("OBJECT_NUMBER"))
        except (TypeError, ValueError):
            problems.append(f"TIP {r.get('ID')}: no NORAD number")
            continue
        msg = _time(r.get("MSG_EPOCH"))
        if msg is None or _time(r.get("DECAY_EPOCH")) is None:
            problems.append(f"TIP {r.get('ID')}: missing message or decay epoch")
            continue
        if nid not in newest or msg > _time(newest[nid].get("MSG_EPOCH")):
            newest[nid] = r
    stored = 0
    now = utcnow()
    for nid, r in newest.items():
        o = session.get(SpaceObject, nid)
        if o is None or o.perigee_km is None or o.apogee_km is None:
            problems.append(f"TIP for {nid}: object or its element set not in the catalogue")
            continue
        decay = _time(r["DECAY_EPOCH"])
        window_min = _float(r.get("WINDOW"))
        session.execute(delete(ReentryEstimate).where(ReentryEstimate.norad_id == nid,
                                                      ReentryEstimate.method == TIP_METHOD))
        session.add(ReentryEstimate(
            norad_id=nid, computed_at=now, method=TIP_METHOD, basis_epoch=_time(r["MSG_EPOCH"]),
            perigee_km=o.perigee_km, apogee_km=o.apogee_km,
            nominal=decay,
            window_start=decay - timedelta(minutes=window_min) if window_min is not None else None,
            window_end=decay + timedelta(minutes=window_min) if window_min is not None else None,
            details={"source": "space-track-tip", "official": True, "tip_id": r.get("ID"),
                     "window_minutes": window_min, "rev": r.get("REV"), "direction": r.get("DIRECTION"),
                     "lat": _float(r.get("LAT")), "lon": _float(r.get("LON")), "incl": _float(r.get("INCL")),
                     "next_report_hours": _float(r.get("NEXT_REPORT")),
                     "high_interest": str(r.get("HIGH_INTEREST") or "").upper() == "Y",
                     "insert_epoch": r.get("INSERT_EPOCH"), "msg_epoch": r.get("MSG_EPOCH")}))
        stored += 1
    return stored, problems


def _latest_sat(session: Session, nid: int):
    o = session.get(SpaceObject, nid)
    if not o or not o.latest_elset_id:
        return None, None
    e = session.get(ElementSet, o.latest_elset_id)
    if not e:
        return None, None
    from ..services.catalog import elset_to_mean
    try:
        return build_satrec(elset_to_mean(e)), e
    except Exception:  # noqa: BLE001 — unusable elements
        return None, None


def store_cdm_public(session: Session, text: str) -> tuple[int, list[str]]:
    """Upsert public CDM summaries as conjunction events (origin 'cdm-public')."""
    problems: list[str] = []
    stored = 0
    for r in _rows(text):
        cdm_id = str(r.get("CDM_ID") or "")
        tca = _time(r.get("TCA"))
        try:
            a, b = int(r.get("SAT_1_ID")), int(r.get("SAT_2_ID"))
        except (TypeError, ValueError):
            problems.append(f"CDM {cdm_id}: object numbers missing")
            continue
        rng_m = _float(r.get("MIN_RNG"))
        if not cdm_id or tca is None or rng_m is None:
            problems.append(f"CDM {cdm_id or '?'}: TCA or minimum range missing")
            continue
        sa, ea = _latest_sat(session, a)
        sb, eb = _latest_sat(session, b)
        if sa is None or sb is None:
            problems.append(f"CDM {cdm_id}: object {a if sa is None else b} not in the catalogue")
            continue
        geo = conjunction.encounter_geometry(sa, sb, tca, a, b, float("nan"))
        if geo is None:
            problems.append(f"CDM {cdm_id}: SGP4 could not propagate both objects to TCA")
            continue
        miss = rng_m / 1000.0
        pc = _float(r.get("PC"))
        tier, reason = conjunction.classify(miss, abs(geo.ric_km[0]))
        existing = session.scalar(select(ConjunctionEvent).where(ConjunctionEvent.origin == CDM_PUBLIC_ORIGIN,
                                                                 ConjunctionEvent.details["cdm_id"].as_string() == cdm_id))
        ev = existing or ConjunctionEvent(origin=CDM_PUBLIC_ORIGIN)
        ev.primary_id, ev.secondary_id, ev.tca, ev.miss_distance_km = a, b, tca, miss
        ev.relative_speed_km_s = geo.rel_speed_km_s
        ev.radial_km, ev.in_track_km, ev.cross_track_km = geo.ric_km
        ev.primary_elset_id, ev.secondary_elset_id = ea.id, eb.id
        ev.primary_epoch, ev.secondary_epoch = ea.epoch, eb.epoch
        ev.screening_tier, ev.tier_reason = tier, reason + " (minimum range reported in the CDM)"
        ev.data_confidence = conjunction.data_confidence(abs((tca - ea.epoch).total_seconds()) / 86400,
                                                         abs((tca - eb.epoch).total_seconds()) / 86400)
        ev.pc = pc
        ev.pc_status = "reported" if pc is not None else "unavailable"
        ev.pc_method = "reported by 18th/19th SDS (cdm_public)" if pc is not None else None
        ev.pc_note = None if pc is not None else "Probability of Collision unavailable — insufficient uncertainty data."
        ev.details = {"cdm_id": cdm_id, "source": "space-track cdm_public", "created": r.get("CREATED"),
                      "emergency_reportable": str(r.get("EMERGENCY_REPORTABLE") or "").upper() == "Y",
                      "geometry_source": "OrbitalShield SGP4 at the reported TCA (cdm_public has no state vectors)",
                      "sgp4_miss_km_at_reported_tca": geo.miss_km,
                      "state_teme": {"r1": geo.r1, "v1": geo.v1, "r2": geo.r2, "v2": geo.v2},
                      "sat1": {"name": r.get("SAT_1_NAME"), "type": r.get("SAT1_OBJECT_TYPE"), "rcs": r.get("SAT1_RCS")},
                      "sat2": {"name": r.get("SAT_2_NAME"), "type": r.get("SAT2_OBJECT_TYPE"), "rcs": r.get("SAT2_RCS")}}
        session.add(ev)
        stored += 1
    return stored, problems

