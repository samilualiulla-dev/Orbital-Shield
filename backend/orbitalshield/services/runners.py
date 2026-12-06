"""Orchestration of long-running analyses (called from jobs, CLI and scheduler)."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta
from itertools import groupby

import numpy as np
from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session

from ..analysis import anomalies, conjunction, maneuvers, reentry, uncertainty
from ..analysis.pc import pc_from_states, ric_cov_to_inertial
from ..core.sgp4_adapter import build_satrec, derived_from_satrec, propagation_span_days
from ..core.elements import classify_regime
from ..core.timeutil import utcnow
from ..ingestion.pipeline import record_memberships, take_population_snapshot
from ..ingestion.synthetic import generate
from ..ingestion.spacetrack_messages import TIP_METHOD
from ..models import (ConjunctionEvent, ConjunctionRun, ElementSet, GroupMembership, IngestionRun, OrbitalEvent,
                      ReentryEstimate, SpaceObject)
from . import settings_store
from .catalog import elset_to_mean, population_filter, satrecs_for
from .notifications import notify


# ------------------------------------------------------------------ helpers

def elsets_by_object(session: Session, norad_ids: list[int] | None, since: datetime) -> dict[int, list[ElementSet]]:
    stmt = select(ElementSet).where(ElementSet.epoch >= since).order_by(ElementSet.norad_id, ElementSet.epoch)
    if norad_ids is not None:
        out: dict[int, list[ElementSet]] = {}
        for i in range(0, len(norad_ids), 800):
            rows = session.scalars(stmt.where(ElementSet.norad_id.in_(norad_ids[i:i + 800])))
            for k, g in groupby(rows, key=lambda e: e.norad_id):
                out[k] = list(g)
        return out
    return {k: list(g) for k, g in groupby(session.scalars(stmt), key=lambda e: e.norad_id)}


def growth_models(session: Session, norad_ids: list[int], window_days: float = 45.0) -> dict[int, uncertainty.GrowthModel]:
    since = utcnow() - timedelta(days=window_days)
    hist = elsets_by_object(session, norad_ids, since)
    excluded = defaultdict(set)
    for ev in session.scalars(select(OrbitalEvent).where(OrbitalEvent.kind == "maneuver_candidate",
                                                         OrbitalEvent.norad_id.in_(norad_ids))):
        excluded[ev.norad_id].add(ev.evidence.get("epoch_after"))
    out = {}
    for nid, rows in hist.items():
        res = uncertainty.tle_residuals([elset_to_mean(e) for e in rows])
        model = uncertainty.fit_growth(res, excluded.get(nid))
        if model:
            out[nid] = model
    return out


def _upsert_event(session: Session, ev: dict) -> bool:
    if session.scalar(select(OrbitalEvent.id).where(OrbitalEvent.fingerprint == ev["fingerprint"])):
        return False
    session.add(OrbitalEvent(**ev))
    return True


# --------------------------------------------------------------- screening

def run_screening(session: Session, hours: float | None = None, threshold_km: float | None = None,
                  step_s: float | None = None, primaries: list[int] | None = None, start: datetime | None = None,
                  progress=None) -> ConjunctionRun:
    cfg = settings_store.get(session, "screening")
    pc_cfg = settings_store.get(session, "pc")
    hours = hours or cfg["hours"]
    threshold_km = threshold_km or cfg["threshold_km"]
    step_s = step_s or cfg["step_s"]
    start = start or utcnow()
    max_age = cfg["max_element_age_days"]
    pop_filter = population_filter(session)
    objs = list(session.scalars(select(SpaceObject).where(pop_filter, SpaceObject.latest_epoch.is_not(None),
                                                          SpaceObject.decay_date.is_(None))))
    usable, stale = [], 0
    for o, e, sat in satrecs_for(session, objs):
        if abs(propagation_span_days(e.epoch, start)) > max_age:
            stale += 1
            continue
        usable.append((o, e, sat))
    started = utcnow()
    screen_objs = [conjunction.ScreenObject(o.norad_id, sat, e.epoch, e.id, o.regime) for o, e, sat in usable]
    # Compute first, write afterwards: keeps the SQLite write lock short.
    encounters, stats = conjunction.screen(screen_objs, start, hours, threshold_km, step_s, primaries,
                                           progress=progress)
    run = ConjunctionRun(started_at=started, window_start=start, window_end=start + timedelta(hours=hours),
                         params={"hours": hours, "threshold_km": threshold_km, "step_s": step_s,
                                 "primaries": primaries, "excluded_stale_elements": stale,
                                 "max_element_age_days": max_age,
                                 "population": "synthetic" if usable and usable[0][0].is_synthetic else "real"},
                         method=conjunction.METHOD, status="running")
    session.add(run)
    session.flush()
    by_id = {s.norad_id: s for s in screen_objs}
    models = {}
    if pc_cfg.get("experimental_tle_covariance") and encounters:
        ids = sorted({e.primary for e in encounters} | {e.secondary for e in encounters})
        models = growth_models(session, ids)
    hbr_km = pc_cfg["hbr_m"] / 1000.0
    n_crit = 0
    for enc in encounters:
        a, b = by_id[enc.primary], by_id[enc.secondary]
        span_a = propagation_span_days(a.epoch, enc.tca)
        span_b = propagation_span_days(b.epoch, enc.tca)
        tier, reason = conjunction.classify(enc.miss_km, enc.ric_km[0], cfg)
        ev = ConjunctionEvent(
            run_id=run.id, origin="screening", primary_id=enc.primary, secondary_id=enc.secondary, tca=enc.tca,
            miss_distance_km=enc.miss_km, relative_speed_km_s=enc.rel_speed_km_s, radial_km=enc.ric_km[0],
            in_track_km=enc.ric_km[1], cross_track_km=enc.ric_km[2], primary_elset_id=a.elset_id,
            secondary_elset_id=b.elset_id, primary_epoch=a.epoch, secondary_epoch=b.epoch,
            screening_tier=tier, tier_reason=reason,
            data_confidence=conjunction.data_confidence(span_a, span_b),
            pc_status="unavailable",
            pc_note="Probability of Collision unavailable — insufficient uncertainty data.",
            details={"state_teme": {"r1": enc.r1, "v1": enc.v1, "r2": enc.r2, "v2": enc.v2},
                     "propagation_span_days": {"primary": span_a, "secondary": span_b},
                     "coarse_min_km": enc.coarse_min_km},
        )
        ma, mb = models.get(enc.primary), models.get(enc.secondary)
        if ma and mb:
            Ca = ric_cov_to_inertial(ma.cov_ric_km2(span_a), np.array(enc.r1), np.array(enc.v1))
            Cb = ric_cov_to_inertial(mb.cov_ric_km2(span_b), np.array(enc.r2), np.array(enc.v2))
            res = pc_from_states(enc.r1, enc.v1, Ca, enc.r2, enc.v2, Cb, hbr_km)
            ev.pc = res["pc"]
            ev.pc_status = "experimental"
            ev.pc_method = "2-D Pc with TLE-consistency covariance (experimental)"
            ev.pc_note = ("Experimental: covariance estimated from TLE-to-TLE residuals, not from orbit "
                          "determination. Not suitable for operational decisions.")
            ev.details["pc"] = {**res, "covariance_primary": ma.as_dict(), "covariance_secondary": mb.as_dict()}
        session.add(ev)
        if tier in ("CRITICAL", "HIGH"):
            n_crit += 1
    run.events_found = len(encounters)
    run.object_count = len(usable)
    run.candidate_pairs = stats["candidate_pairs"]
    run.params = {**run.params, "stats": stats}
    run.status = "done"
    run.finished_at = utcnow()
    if n_crit:
        notify(session, "warning", "conjunction", f"{n_crit} close approach(es) rated HIGH or CRITICAL",
               f"Screening run #{run.id}: {len(encounters)} approaches below {threshold_km} km in the next {hours:g} h.",
               "/conjunctions")
    return run


# ----------------------------------------------------------- object analytics

def run_object_analytics(session: Session, progress=None) -> dict:
    cfg = settings_store.get_all(session)
    now = utcnow()
    since = now - timedelta(days=cfg["analysis"]["history_window_days"])
    pop = population_filter(session)
    ids = [r for (r,) in session.execute(select(SpaceObject.norad_id).where(pop, SpaceObject.latest_epoch.is_not(None),
                                                                           SpaceObject.decay_date.is_(None)))]
    counts = {"maneuver_candidates": 0, "anomalies": 0, "reentry_estimates": 0, "fragmentation_candidates": 0,
              "objects_analysed": 0}
    hist = elsets_by_object(session, ids, since)
    decaying_group = {m for (m,) in session.execute(select(GroupMembership.norad_id)
                                                    .where(GroupMembership.group_key == "DECAYING"))}
    total = max(1, len(hist))
    for k, (nid, rows) in enumerate(hist.items()):
        counts["objects_analysed"] += 1
        mnv = maneuvers.detect(nid, rows, **cfg["maneuver"])
        for ev in mnv:
            counts["maneuver_candidates"] += _upsert_event(session, ev)
        for ev in anomalies.detect_object(nid, rows, now, cfg["anomaly"]["z_threshold"],
                                          {m["event_time"] for m in mnv}):
            counts["anomalies"] += _upsert_event(session, ev)
        last = rows[-1]
        if last.perigee_km < cfg["reentry"]["watch_perigee_km"] or nid in decaying_group:
            est = reentry.estimate(rows, now, cfg["reentry"]["min_rate_km_day"])
            # keep official predictions (Space-Track TIP); replace only our own estimate
            session.execute(delete(ReentryEstimate).where(ReentryEstimate.norad_id == nid,
                                                          ReentryEstimate.method != TIP_METHOD))
            if est:
                session.add(ReentryEstimate(
                    norad_id=nid, computed_at=now, method=est["method"], basis_epoch=est["basis_epoch"],
                    perigee_km=est["perigee_km"], apogee_km=est["apogee_km"], nominal=est["nominal"],
                    window_start=est["window_start"], window_end=est["window_end"],
                    details={k: v for k, v in est.items() if k not in ("basis_epoch", "nominal", "window_start",
                                                                        "window_end")}))
                counts["reentry_estimates"] += 1
        if progress and k % 200 == 0:
            progress(0.9 * k / total)
    # fragmentation: objects first seen after the baseline load
    first_run = session.scalar(select(func.min(IngestionRun.started_at)).where(IngestionRun.status == "ok"))
    if first_run:
        baseline = first_run + timedelta(hours=1)
        new_objs = list(session.scalars(select(SpaceObject).where(pop, SpaceObject.first_seen > baseline)))
        for ev in anomalies.detect_fragmentations(new_objs, now, int(cfg["fragmentation"]["min_count"])):
            if _upsert_event(session, ev):
                counts["fragmentation_candidates"] += 1
                notify(session, "warning", "fragmentation", ev["label"],
                       f"{ev['evidence']['new_objects']} new pieces", "/intelligence/events")
    if counts["maneuver_candidates"]:
        notify(session, "info", "maneuver", f"{counts['maneuver_candidates']} new possible manoeuvre(s) detected",
               "Candidates require verification.", "/intelligence/maneuvers")
    soon = session.scalar(select(func.count(ReentryEstimate.id)).where(
        ReentryEstimate.nominal <= now + timedelta(days=7), ReentryEstimate.nominal >= now - timedelta(days=1)))
    if soon:
        notify(session, "info", "reentry", f"{soon} object(s) with estimated re-entry within 7 days",
               "Approximate windows — see Re-entry Monitoring.", "/reentry")
    if progress:
        progress(1.0)
    return counts


# ------------------------------------------------------------ demo dataset

def load_demo(session: Session, progress=None, objects=None) -> dict:
    """Generate and store the synthetic demonstration catalogue (replaces any previous demo data)."""
    now = utcnow()
    # remove previous synthetic data (cascade removes element sets)
    old_ids = [r for (r,) in session.execute(select(SpaceObject.norad_id).where(SpaceObject.is_synthetic.is_(True)))]
    if old_ids:
        session.execute(delete(ConjunctionEvent).where(ConjunctionEvent.primary_id.in_(old_ids)))
        session.execute(delete(OrbitalEvent).where(OrbitalEvent.norad_id.in_(old_ids)))
        session.execute(delete(OrbitalEvent).where(OrbitalEvent.kind == "fragmentation_candidate",
                                                   OrbitalEvent.method.like("%launch designator%")))
        session.execute(delete(ReentryEstimate).where(ReentryEstimate.norad_id.in_(old_ids)))
        session.execute(delete(GroupMembership).where(GroupMembership.norad_id.in_(old_ids)))
        session.execute(delete(ElementSet).where(ElementSet.norad_id.in_(old_ids)))
        session.execute(delete(SpaceObject).where(SpaceObject.is_synthetic.is_(True)))
        session.flush()
    objs = objects if objects is not None else generate(now)
    if progress:
        progress(0.4)
    run = IngestionRun(source="synthetic", dataset="demo catalogue", started_at=now - timedelta(days=31),
                       status="ok", received=len(objs), valid=len(objs), new_objects=len(objs),
                       message="Synthetic demonstration data generated by OrbitalShield", finished_at=now)
    session.add(run)
    session.flush()
    obj_rows, es_rows = [], []
    for o in objs:
        es_list = []
        for el in o.history:
            try:
                d = derived_from_satrec(build_satrec(el))
            except ValueError:
                continue
            es_list.append((el, d))
        if not es_list:
            continue
        el_last, d_last = es_list[-1]
        obj_rows.append(dict(
            norad_id=o.norad_id, name=o.name, intl_designator=o.intl, object_type=o.object_type,
            ops_status=o.ops_status, owner="DEMO", launch_date=o.launch_date, rcs_size=o.rcs_size,
            satcat_source="synthetic-demo", satcat_updated_at=now, is_synthetic=True,
            first_seen=now - timedelta(days=o.first_seen_days_ago), updated_at=now,
            latest_epoch=el_last.epoch, regime=classify_regime(el_last.mean_motion, el_last.eccentricity,
                                                               d_last.apogee_alt_km, d_last.perigee_alt_km),
            apogee_km=d_last.apogee_alt_km, perigee_km=d_last.perigee_alt_km, period_min=d_last.period_min,
            inclination=el_last.inclination, elset_count=len(es_list)))
        for el, d in es_list:
            es_rows.append(dict(
                norad_id=o.norad_id, epoch=el.epoch, source="synthetic-demo", fetched_at=el.epoch,
                ingestion_run_id=run.id, mean_motion=el.mean_motion, eccentricity=el.eccentricity,
                inclination=el.inclination, raan=el.raan, arg_of_pericenter=el.arg_of_pericenter,
                mean_anomaly=el.mean_anomaly, bstar=el.bstar, mean_motion_dot=el.mean_motion_dot,
                mean_motion_ddot=0.0, element_set_no=999, classification="U", ephemeris_type=0,
                semi_major_axis_km=d.semi_major_axis_km, period_min=d.period_min,
                apogee_km=d.apogee_alt_km, perigee_km=d.perigee_alt_km))
    session.execute(insert(SpaceObject), obj_rows)
    for i in range(0, len(es_rows), 5000):
        session.execute(insert(ElementSet), es_rows[i:i + 5000])
    session.flush()
    # latest element-set pointers
    for nid, max_id in session.execute(select(ElementSet.norad_id, func.max(ElementSet.id))
                                       .where(ElementSet.source == "synthetic-demo").group_by(ElementSet.norad_id)):
        session.execute(SpaceObject.__table__.update().where(SpaceObject.norad_id == nid).values(latest_elset_id=max_id))
    groups = defaultdict(list)
    for o in objs:
        for g in o.groups:
            groups[g].append(o.norad_id)
    for g, ids in groups.items():
        record_memberships(session, g, ids, "synthetic", "synthetic demo constellation")
    take_population_snapshot(session, "synthetic demo loaded")
    notify(session, "info", "data", "Demonstration catalogue loaded",
           f"{len(obj_rows)} synthetic objects, {len(es_rows)} element sets. Not real space objects.", "/sources")
    if progress:
        progress(1.0)
    return {"objects": len(obj_rows), "element_sets": len(es_rows),
            "engineered_conjunctions": 6, "injected_maneuvers": sum(1 for o in objs if getattr(o, "maneuvers", None))}
