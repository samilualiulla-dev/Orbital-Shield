"""Ingestion pipeline: fetch → validate → parse → identify → store → track.

Element sets are appended (never overwritten). An element set is new when no
row exists for the same (NORAD ID, epoch, source). Each object row keeps a
denormalised copy of its newest element set for fast catalogue queries.
"""
from __future__ import annotations

import re
from collections import Counter
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..core.elements import classify_regime
from ..core.sgp4_adapter import build_satrec, derived_from_satrec
from ..core.timeutil import utcnow
from ..models import (EOPRecord, ElementSet, GroupMembership, IngestionRun, PopulationSnapshot,
                      SpaceObject)
from .spacetrack_messages import store_cdm_public, store_tip
from .parsers import OMMRecord, parse_eop_csv, parse_omm_json, parse_satcat, sniff_and_parse
from .sources import (PolicyBlocked, SourceUnavailable, celestrak_gp_url, describe_http_status, http_get,
                      policy_check, spacetrack_fetch)

# CelesTrak GP groups that define constellations. Membership taken from these
# groups is traceable to the source list at fetch time.
GROUP_KEYS = {
    "starlink": "STARLINK", "oneweb": "ONEWEB", "gps-ops": "GPS", "galileo": "GALILEO",
    "glo-ops": "GLONASS", "beidou": "BEIDOU", "stations": "STATIONS", "iridium-next": "IRIDIUM",
    "cosmos-1408-debris": "COSMOS-1408-DEB", "fengyun-1c-debris": "FENGYUN-1C-DEB",
    "iridium-33-debris": "IRIDIUM-33-DEB", "cosmos-2251-debris": "COSMOS-2251-DEB",
}

# Fallback name patterns. Assignments made this way are flagged as inferred.
NAME_PATTERNS = {
    "STARLINK": re.compile(r"^STARLINK"),
    "ONEWEB": re.compile(r"^ONEWEB"),
    "GPS": re.compile(r"^(NAVSTAR|GPS B)"),
    "GALILEO": re.compile(r"^(GALILEO|GSAT0)"),
    "GLONASS": re.compile(r"GLONASS"),
    "BEIDOU": re.compile(r"^BEIDOU"),
    "IRIDIUM": re.compile(r"^IRIDIUM \d+$"),
}


def store_omm_records(session: Session, records: list[OMMRecord], source: str, run: IngestionRun | None,
                      synthetic: bool = False) -> tuple[int, int, list[int]]:
    """Insert new element sets / objects. Returns (new_objects, new_elsets, norad_ids)."""
    if not records:
        return 0, 0, []
    norads = sorted({r.elements.norad_id for r in records})
    existing_objs: dict[int, SpaceObject] = {}
    existing_keys: set[tuple[int, datetime]] = set()
    for i in range(0, len(norads), 800):
        chunk = norads[i:i + 800]
        for o in session.scalars(select(SpaceObject).where(SpaceObject.norad_id.in_(chunk))):
            existing_objs[o.norad_id] = o
        for nid, ep in session.execute(select(ElementSet.norad_id, ElementSet.epoch)
                                       .where(ElementSet.norad_id.in_(chunk), ElementSet.source == source)):
            existing_keys.add((nid, ep.replace(microsecond=ep.microsecond)))

    new_objs = new_sets = 0
    now = utcnow()
    batch: list[ElementSet] = []
    for rec in records:
        el = rec.elements
        key = (el.norad_id, el.epoch)
        obj = existing_objs.get(el.norad_id)
        if obj is None:
            obj = SpaceObject(norad_id=el.norad_id, name=rec.name, intl_designator=rec.object_id,
                              is_synthetic=synthetic, first_seen=now, elset_count=0)
            session.add(obj)
            existing_objs[el.norad_id] = obj
            new_objs += 1
        else:
            if rec.name and not obj.name:
                obj.name = rec.name
            if rec.object_id and not obj.intl_designator:
                obj.intl_designator = rec.object_id
        if key in existing_keys:
            continue
        try:
            d = derived_from_satrec(build_satrec(el))
        except ValueError:
            continue
        es = ElementSet(
            norad_id=el.norad_id, epoch=el.epoch, source=source, fetched_at=now,
            ingestion_run_id=run.id if run else None,
            mean_motion=el.mean_motion, eccentricity=el.eccentricity, inclination=el.inclination,
            raan=el.raan, arg_of_pericenter=el.arg_of_pericenter, mean_anomaly=el.mean_anomaly,
            bstar=el.bstar, mean_motion_dot=el.mean_motion_dot, mean_motion_ddot=el.mean_motion_ddot,
            element_set_no=rec.element_set_no, rev_at_epoch=rec.rev_at_epoch,
            classification=rec.classification, ephemeris_type=rec.ephemeris_type,
            semi_major_axis_km=d.semi_major_axis_km, period_min=d.period_min,
            apogee_km=d.apogee_alt_km, perigee_km=d.perigee_alt_km,
        )
        session.add(es)
        batch.append(es)
        existing_keys.add(key)
        new_sets += 1
        obj.elset_count = (obj.elset_count or 0) + 1
        if obj.latest_epoch is None or el.epoch > obj.latest_epoch:
            obj.latest_epoch = el.epoch
            obj.regime = classify_regime(el.mean_motion, el.eccentricity, d.apogee_alt_km, d.perigee_alt_km)
            obj.apogee_km, obj.perigee_km = d.apogee_alt_km, d.perigee_alt_km
            obj.period_min, obj.inclination = d.period_min, el.inclination
            obj._pending_latest = es  # resolved after flush
    session.flush()
    for obj in existing_objs.values():
        pending = obj.__dict__.pop("_pending_latest", None)
        if pending is not None:
            obj.latest_elset_id = pending.id
    return new_objs, new_sets, norads


def record_memberships(session: Session, group_key: str, norad_ids: list[int], method: str, evidence: str):
    now = utcnow()
    existing = {m.norad_id: m for m in session.scalars(
        select(GroupMembership).where(GroupMembership.group_key == group_key, GroupMembership.method == method))}
    for nid in norad_ids:
        m = existing.get(nid)
        if m:
            m.last_seen = now
            m.evidence = evidence
        else:
            session.add(GroupMembership(group_key=group_key, norad_id=nid, method=method, evidence=evidence,
                                        first_seen=now, last_seen=now))


def infer_memberships_by_name(session: Session) -> int:
    """Name-pattern assignments, used only where no source-group assignment exists."""
    sourced = {(m.group_key, m.norad_id) for m in session.scalars(
        select(GroupMembership).where(GroupMembership.method == "source-group"))}
    added = 0
    by_group: dict[str, list[int]] = {}
    for nid, name in session.execute(select(SpaceObject.norad_id, SpaceObject.name)
                                     .where(SpaceObject.is_synthetic.is_(False), SpaceObject.name.is_not(None),
                                            SpaceObject.latest_epoch.is_not(None))):
        for key, pat in NAME_PATTERNS.items():
            if pat.search(name.upper()) and (key, nid) not in sourced:
                by_group.setdefault(key, []).append(nid)
    for key, ids in by_group.items():
        record_memberships(session, key, ids, "name-pattern", f"name matches /{NAME_PATTERNS[key].pattern}/")
        added += len(ids)
    return added


def store_satcat(session: Session, text: str, source: str) -> tuple[int, int, list[str]]:
    rows, problems = parse_satcat(text)
    now = utcnow()
    existing = {o.norad_id: o for o in session.scalars(select(SpaceObject))}
    created = updated = 0
    for r in rows:
        o = existing.get(r.norad_id)
        if o is None:
            o = SpaceObject(norad_id=r.norad_id, first_seen=now, elset_count=0)
            session.add(o)
            existing[r.norad_id] = o
            created += 1
        else:
            updated += 1
        if o.is_synthetic:
            continue
        # A newer record updates a field only when it carries a value: an empty field in one
        # download never erases a value another download provided.
        o.name = r.name or o.name
        o.intl_designator = r.intl_designator or o.intl_designator
        o.object_type = r.object_type or o.object_type
        o.ops_status = r.ops_status or o.ops_status
        o.owner = r.owner or o.owner
        o.launch_date = r.launch_date or o.launch_date
        o.launch_site = r.launch_site or o.launch_site
        o.decay_date = r.decay_date or o.decay_date
        o.rcs_m2 = r.rcs_m2 if r.rcs_m2 is not None else o.rcs_m2
        o.rcs_size = r.rcs_size or o.rcs_size
        o.satcat_source = source
        o.satcat_updated_at = now
    return created, updated, problems


def store_eop(session: Session, text: str) -> tuple[int, list[str]]:
    rows, problems = parse_eop_csv(text)
    existing = {e.mjd: e for e in session.scalars(select(EOPRecord))}
    for r in rows:
        e = existing.get(r.mjd) or EOPRecord(mjd=r.mjd)
        e.xp_arcsec, e.yp_arcsec, e.dut1_s, e.lod_s, e.data_type = r.xp, r.yp, r.dut1, r.lod, r.data_type
        session.add(e)
    return len(rows), problems


def take_population_snapshot(session: Session, note: str) -> PopulationSnapshot:
    objs = session.execute(select(SpaceObject.object_type, SpaceObject.regime, SpaceObject.is_synthetic)
                           .where(SpaceObject.latest_epoch.is_not(None), SpaceObject.decay_date.is_(None))).all()
    by_type = Counter((t or "UNSPECIFIED") for t, _, _ in objs)
    by_regime = Counter((r or "UNKNOWN") for _, r, _ in objs)
    snap = PopulationSnapshot(taken_at=utcnow(), note=note, counts={
        "total": len(objs), "synthetic": sum(1 for *_, s in objs if s),
        "by_type": dict(by_type), "by_regime": dict(by_regime)})
    session.add(snap)
    return snap


# ------------------------------------------------------------ orchestration

def _new_run(session: Session, source: str, dataset: str, url: str | None) -> IngestionRun:
    run = IngestionRun(source=source, dataset=dataset, url=url, started_at=utcnow(), status="running")
    session.add(run)
    session.flush()
    return run


def ingest_celestrak_dataset(session: Session, dataset: str) -> IngestionRun:
    s = get_settings()
    url = celestrak_gp_url(dataset)
    try:
        policy_check(session, "celestrak", url, s.celestrak_min_interval_s)
    except PolicyBlocked as exc:
        run = _new_run(session, "celestrak", dataset, url)
        run.status, run.message, run.finished_at = "skipped", str(exc), utcnow()
        return run
    run = _new_run(session, "celestrak", dataset, url)
    try:
        res = http_get(url)
    except SourceUnavailable as exc:
        run.status, run.message, run.finished_at = "failed", str(exc), utcnow()
        return run
    run.http_status = res.status
    if res.status != 200:
        run.status = "skipped" if res.status == 403 else "failed"
        run.message, run.finished_at = describe_http_status(res.status, "celestrak"), utcnow()
        return run
    if res.text.strip().lower().startswith("no gp data found"):
        run.status, run.message, run.finished_at = "ok", "Source returned no records for this query.", utcnow()
        return run
    records, problems = parse_omm_json(res.text)
    run.received = len(records) + len(problems)
    run.valid, run.invalid = len(records), len(problems)
    run.new_objects, run.new_element_sets, norads = store_omm_records(session, records, "celestrak-gp", run)
    key, _, value = dataset.partition("=")
    group = GROUP_KEYS.get(value.lower()) if key.upper() == "GROUP" else None
    if key.upper() == "SPECIAL" and value.upper() == "DECAYING":
        group = "DECAYING"
    if group:
        record_memberships(session, group, norads, "source-group",
                           f"CelesTrak {dataset} as of {utcnow():%Y-%m-%d %H:%M} UTC")
    run.status = "ok"
    run.message = f"{run.valid} valid, {run.invalid} rejected" + (f"; first problems: {problems[:3]}" if problems else "")
    run.finished_at = utcnow()
    return run


def ingest_celestrak_satcat(session: Session) -> IngestionRun:
    s = get_settings()
    url = s.celestrak_satcat_url
    try:
        policy_check(session, "celestrak", url, s.celestrak_satcat_min_interval_s)
    except PolicyBlocked as exc:
        run = _new_run(session, "celestrak", "SATCAT", url)
        run.status, run.message, run.finished_at = "skipped", str(exc), utcnow()
        return run
    run = _new_run(session, "celestrak", "SATCAT", url)
    try:
        res = http_get(url, timeout=180)
    except SourceUnavailable as exc:
        run.status, run.message, run.finished_at = "failed", str(exc), utcnow()
        return run
    run.http_status = res.status
    if res.status != 200:
        run.status, run.message, run.finished_at = "failed", describe_http_status(res.status, "celestrak"), utcnow()
        return run
    created, updated, problems = store_satcat(session, res.text, "celestrak-satcat")
    run.received, run.valid, run.invalid = created + updated + len(problems), created + updated, len(problems)
    run.new_objects = created
    run.status, run.finished_at = "ok", utcnow()
    run.message = f"SATCAT: {updated} objects updated, {created} added (incl. decayed objects without elements)"
    return run


def ingest_celestrak_eop(session: Session) -> IngestionRun:
    s = get_settings()
    url = s.celestrak_eop_url
    try:
        policy_check(session, "celestrak", url, 24 * 3600)
    except PolicyBlocked as exc:
        run = _new_run(session, "celestrak", "EOP", url)
        run.status, run.message, run.finished_at = "skipped", str(exc), utcnow()
        return run
    run = _new_run(session, "celestrak", "EOP", url)
    try:
        res = http_get(url)
    except SourceUnavailable as exc:
        run.status, run.message, run.finished_at = "failed", str(exc), utcnow()
        return run
    run.http_status = res.status
    if res.status != 200:
        run.status, run.message, run.finished_at = "failed", describe_http_status(res.status, "celestrak"), utcnow()
        return run
    n, problems = store_eop(session, res.text)
    run.received, run.valid, run.invalid = n + len(problems), n, len(problems)
    run.status, run.message, run.finished_at = "ok", f"{n} EOP rows stored", utcnow()
    return run


def ingest_spacetrack(session: Session, what: str = "gp") -> IngestionRun:
    url = f"spacetrack:{what}"
    # Space-Track guidance: GP at most hourly, SATCAT daily; TIP and public CDMs a few times a day.
    min_interval = {"gp": 3600, "tip": 3 * 3600, "cdm_public": 3 * 3600}.get(what, 24 * 3600)
    try:
        policy_check(session, "spacetrack", url, min_interval)
    except PolicyBlocked as exc:
        run = _new_run(session, "spacetrack", what, url)
        run.status, run.message, run.finished_at = "skipped", str(exc), utcnow()
        return run
    run = _new_run(session, "spacetrack", what, url)
    try:
        text = spacetrack_fetch(what)
        run.http_status = 200
    except SourceUnavailable as exc:
        run.status, run.message, run.finished_at = "failed", str(exc), utcnow()
        return run
    if what == "gp":
        records, problems = parse_omm_json(text)
        run.received, run.valid, run.invalid = len(records) + len(problems), len(records), len(problems)
        run.new_objects, run.new_element_sets, _ = store_omm_records(session, records, "spacetrack-gp", run)
    elif what == "satcat":
        created, updated, problems = store_satcat(session, text, "spacetrack-satcat")
        run.received, run.valid, run.new_objects = created + updated, created + updated, created
    elif what == "tip":
        stored, problems = store_tip(session, text)
        run.received, run.valid, run.invalid = stored + len(problems), stored, len(problems)
        run.message = f"{stored} official re-entry prediction(s) stored" + (f"; {problems[:3]}" if problems else "")
    elif what == "cdm_public":
        stored, problems = store_cdm_public(session, text)
        run.received, run.valid, run.invalid = stored + len(problems), stored, len(problems)
        run.message = f"{stored} public CDM(s) stored" + (f"; {problems[:3]}" if problems else "")
    run.status, run.finished_at = "ok", utcnow()
    return run


def ingest_text(session: Session, text: str, label: str) -> IngestionRun:
    """User-supplied TLE/OMM file (offline fallback)."""
    run = _new_run(session, "file", label, None)
    records, problems, fmt = sniff_and_parse(text)
    run.received, run.valid, run.invalid = len(records) + len(problems), len(records), len(problems)
    run.new_objects, run.new_element_sets, _ = store_omm_records(session, records, f"file:{fmt}", run)
    run.status = "ok" if records else "failed"
    run.message = f"format {fmt}; {len(records)} valid, {len(problems)} rejected" + (
        f"; first problems: {problems[:5]}" if problems else "")
    run.finished_at = utcnow()
    return run


def run_full_update(session: Session, datasets: list[str] | None = None, include_satcat: bool = True,
                    include_eop: bool = True) -> list[IngestionRun]:
    s = get_settings()
    runs: list[IngestionRun] = []
    for ds in datasets or s.celestrak_datasets:
        runs.append(ingest_celestrak_dataset(session, ds))
        session.commit()
        if runs[-1].status == "failed" and runs[-1].http_status is None:
            break  # source unreachable — don't hammer it with the remaining datasets
    if include_satcat:
        runs.append(ingest_celestrak_satcat(session))
        session.commit()
    if include_eop:
        runs.append(ingest_celestrak_eop(session))
        session.commit()
    infer_memberships_by_name(session)
    take_population_snapshot(session, "after CelesTrak update")
    return runs
