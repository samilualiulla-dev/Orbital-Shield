"""Catalogue queries and serialisation shared by the API, reports and the AI tools."""
from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..analysis.quality import assess
from ..core.sgp4_adapter import MeanElements, build_satrec
from ..core.timeutil import utcnow
from ..ingestion.parsers import ACTIVE_STATUS, OPS_STATUS
from ..models import ElementSet, GroupMembership, IngestionRun, SpaceObject


def elset_to_mean(e: ElementSet) -> MeanElements:
    return MeanElements(e.norad_id, e.epoch, e.mean_motion, e.eccentricity, e.inclination, e.raan,
                        e.arg_of_pericenter, e.mean_anomaly, e.bstar or 0.0, e.mean_motion_dot or 0.0,
                        e.mean_motion_ddot or 0.0)


def category(o: SpaceObject) -> str:
    """Display category used by the 3D view and filters."""
    if o.object_type == "PAYLOAD":
        if o.ops_status in ACTIVE_STATUS:
            return "payload-active"
        if o.ops_status in ("-", "D"):
            return "payload-inactive"
        return "payload-unknown-status"
    if o.object_type == "ROCKET BODY":
        return "rocket-body"
    if o.object_type == "DEBRIS":
        return "debris"
    return "unknown"


def data_mode(session: Session) -> dict:
    real = session.scalar(select(func.count(SpaceObject.norad_id)).where(
        SpaceObject.is_synthetic.is_(False), SpaceObject.latest_epoch.is_not(None))) or 0
    synth = session.scalar(select(func.count(SpaceObject.norad_id)).where(
        SpaceObject.is_synthetic.is_(True), SpaceObject.latest_epoch.is_not(None))) or 0
    mode = "real" if real else ("demo" if synth else "empty")
    return {"mode": mode, "real_objects": real, "synthetic_objects": synth}


def active_population(session: Session) -> bool:
    """True → real catalogue in use; False → synthetic demo in use."""
    return data_mode(session)["mode"] != "demo"


def population_filter(session: Session, include: str | None = None):
    """SQL filter selecting the population currently in use ('real' or 'synthetic')."""
    mode = include or ("real" if active_population(session) else "synthetic")
    return SpaceObject.is_synthetic.is_(mode == "synthetic")


def memberships_for(session: Session, norad_ids: list[int]) -> dict[int, list[dict]]:
    out: dict[int, list[dict]] = {}
    if not norad_ids:
        return out
    for i in range(0, len(norad_ids), 800):
        for m in session.scalars(select(GroupMembership).where(GroupMembership.norad_id.in_(norad_ids[i:i + 800]))):
            out.setdefault(m.norad_id, []).append({"group": m.group_key, "method": m.method, "evidence": m.evidence,
                                                   "first_seen": m.first_seen.isoformat(),
                                                   "last_seen": m.last_seen.isoformat()})
    return out


def object_summary(o: SpaceObject, now: datetime | None = None, memberships: list[dict] | None = None) -> dict:
    now = now or utcnow()
    q = assess(o, now, {m["method"] for m in (memberships or [])})
    return {
        "norad_id": o.norad_id,
        "name": o.name,
        "intl_designator": o.intl_designator,
        "object_type": o.object_type,
        "category": category(o),
        "ops_status": o.ops_status,
        "ops_status_text": OPS_STATUS.get(o.ops_status) if o.ops_status else None,
        "owner": o.owner,
        "regime": o.regime,
        "apogee_km": o.apogee_km,
        "perigee_km": o.perigee_km,
        "period_min": o.period_min,
        "inclination": o.inclination,
        "latest_epoch": o.latest_epoch.isoformat() if o.latest_epoch else None,
        "data_age_days": q["data_age_days"],
        "quality": q["labels"],
        "element_sets": o.elset_count,
        "is_synthetic": o.is_synthetic,
        "constellations": sorted({m["group"] for m in (memberships or [])}),
    }


def latest_elset(session: Session, o: SpaceObject) -> ElementSet | None:
    if o.latest_elset_id:
        es = session.get(ElementSet, o.latest_elset_id)
        if es:
            return es
    return session.scalar(select(ElementSet).where(ElementSet.norad_id == o.norad_id)
                          .order_by(ElementSet.epoch.desc()).limit(1))


def elset_dict(e: ElementSet) -> dict:
    return {
        "id": e.id, "epoch": e.epoch.isoformat(), "source": e.source, "fetched_at": e.fetched_at.isoformat(),
        "mean_motion": e.mean_motion, "eccentricity": e.eccentricity, "inclination": e.inclination,
        "raan": e.raan, "arg_of_pericenter": e.arg_of_pericenter, "mean_anomaly": e.mean_anomaly,
        "bstar": e.bstar, "mean_motion_dot": e.mean_motion_dot, "mean_motion_ddot": e.mean_motion_ddot,
        "element_set_no": e.element_set_no, "rev_at_epoch": e.rev_at_epoch,
        "semi_major_axis_km": e.semi_major_axis_km, "period_min": e.period_min,
        "apogee_km": e.apogee_km, "perigee_km": e.perigee_km,
    }


def search_objects(session: Session, q: str | None = None, object_type: str | None = None,
                   regime: str | None = None, constellation: str | None = None, category_filter: str | None = None,
                   freshness: str | None = None, include_decayed: bool = False, population: str | None = None,
                   sort: str = "norad_id", order: str = "asc", limit: int = 50, offset: int = 0) -> tuple[int, list]:
    stmt = select(SpaceObject).where(population_filter(session, population))
    if not include_decayed:
        stmt = stmt.where(SpaceObject.latest_epoch.is_not(None), SpaceObject.decay_date.is_(None))
    if q:
        qs = q.strip()
        conds = [SpaceObject.name.ilike(f"%{qs}%"), SpaceObject.intl_designator.ilike(f"%{qs}%")]
        if qs.isdigit():
            conds.append(SpaceObject.norad_id == int(qs))
        stmt = stmt.where(or_(*conds))
    if object_type:
        stmt = (stmt.where(SpaceObject.object_type.is_(None)) if object_type == "UNSPECIFIED"
                else stmt.where(SpaceObject.object_type == object_type))
    if regime:
        stmt = stmt.where(SpaceObject.regime == regime)
    if constellation:
        sub = select(GroupMembership.norad_id).where(GroupMembership.group_key == constellation)
        stmt = stmt.where(SpaceObject.norad_id.in_(sub))
    if category_filter:
        if category_filter == "payload-active":
            stmt = stmt.where(SpaceObject.object_type == "PAYLOAD", SpaceObject.ops_status.in_(ACTIVE_STATUS))
        elif category_filter == "payload-inactive":
            stmt = stmt.where(SpaceObject.object_type == "PAYLOAD", SpaceObject.ops_status.in_(["-", "D"]))
        elif category_filter == "rocket-body":
            stmt = stmt.where(SpaceObject.object_type == "ROCKET BODY")
        elif category_filter == "debris":
            stmt = stmt.where(SpaceObject.object_type == "DEBRIS")
        elif category_filter == "unknown":
            stmt = stmt.where(or_(SpaceObject.object_type == "UNKNOWN", SpaceObject.object_type.is_(None)))
    if freshness in ("fresh", "aging", "outdated"):
        now = utcnow()
        # LEO thresholds 3/7 d, others 7/21 d (see analysis/quality.py)
        leo = SpaceObject.regime == "LEO"
        nonleo = or_(SpaceObject.regime != "LEO", SpaceObject.regime.is_(None))
        if freshness == "fresh":
            stmt = stmt.where(or_(leo & (SpaceObject.latest_epoch >= now - timedelta(days=3)),
                                  nonleo & (SpaceObject.latest_epoch >= now - timedelta(days=7))))
        elif freshness == "aging":
            stmt = stmt.where(or_(leo & SpaceObject.latest_epoch.between(now - timedelta(days=7), now - timedelta(days=3)),
                                  nonleo & SpaceObject.latest_epoch.between(now - timedelta(days=21), now - timedelta(days=7))))
        else:
            stmt = stmt.where(or_(leo & (SpaceObject.latest_epoch < now - timedelta(days=7)),
                                  nonleo & (SpaceObject.latest_epoch < now - timedelta(days=21))))
    total = session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    col = {"norad_id": SpaceObject.norad_id, "name": SpaceObject.name, "perigee_km": SpaceObject.perigee_km,
           "apogee_km": SpaceObject.apogee_km, "inclination": SpaceObject.inclination,
           "latest_epoch": SpaceObject.latest_epoch, "period_min": SpaceObject.period_min}.get(sort, SpaceObject.norad_id)
    stmt = stmt.order_by(col.desc().nulls_last() if order == "desc" else col.asc().nulls_last())
    rows = list(session.scalars(stmt.limit(limit).offset(offset)))
    return total, rows


def latest_runs(session: Session, limit: int = 30) -> list[IngestionRun]:
    return list(session.scalars(select(IngestionRun).order_by(IngestionRun.started_at.desc()).limit(limit)))


def satrecs_for(session: Session, objects: list[SpaceObject]):
    """Yield (object, elset, satrec) for objects with a usable latest element set."""
    ids = [o.latest_elset_id for o in objects if o.latest_elset_id]
    es_map = {}
    for i in range(0, len(ids), 800):
        for e in session.scalars(select(ElementSet).where(ElementSet.id.in_(ids[i:i + 800]))):
            es_map[e.id] = e
    for o in objects:
        e = es_map.get(o.latest_elset_id)
        if e is None:
            continue
        try:
            yield o, e, build_satrec(elset_to_mean(e))
        except ValueError:
            continue
