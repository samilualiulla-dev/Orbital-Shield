"""Ingestion pipeline: storage, de-duplication, policy guard, failure handling."""
import json

import pytest
from sqlalchemy import func, select

from orbitalshield.db import session_scope
from orbitalshield.ingestion import pipeline, sources
from orbitalshield.models import ElementSet, IngestionRun, SpaceObject

from .test_parsers import ISS_L1, ISS_L2, OMM


def test_ingest_text_and_deduplicate(db):
    with session_scope() as s:
        r1 = pipeline.ingest_text(s, f"ISS (ZARYA)\n{ISS_L1}\n{ISS_L2}\n", "iss.txt")
        assert r1.status == "ok" and r1.new_objects == 1 and r1.new_element_sets == 1
    with session_scope() as s:
        r2 = pipeline.ingest_text(s, f"ISS (ZARYA)\n{ISS_L1}\n{ISS_L2}\n", "iss.txt")
        assert r2.new_element_sets == 0
        o = s.get(SpaceObject, 25544)
        assert o.regime == "LEO" and o.latest_elset_id and o.elset_count == 1
        assert 410 < o.perigee_km < 425


def test_newer_epoch_updates_latest(db):
    newer = dict(OMM, EPOCH="2020-07-14T00:00:00.000000", MEAN_ANOMALY=10.0)
    with session_scope() as s:
        pipeline.ingest_text(s, json.dumps([OMM]), "a.json")
        pipeline.ingest_text(s, json.dumps([newer]), "b.json")
    with session_scope() as s:
        o = s.get(SpaceObject, 25544)
        assert o.latest_epoch.isoformat().startswith("2020-07-14")
        assert s.scalar(select(func.count(ElementSet.id))) == 2


def test_invalid_rows_counted(db):
    bad = dict(OMM, NORAD_CAT_ID=1, ECCENTRICITY=2.0)
    with session_scope() as s:
        run = pipeline.ingest_text(s, json.dumps([OMM, bad]), "mixed.json")
        assert run.valid == 1 and run.invalid == 1 and "ECCENTRICITY" in run.message


def test_celestrak_unreachable_is_reported(db, monkeypatch):
    def boom(url, timeout=90):
        raise sources.SourceUnavailable("Could not reach celestrak.org: ConnectError")
    monkeypatch.setattr(pipeline, "http_get", boom)
    with session_scope() as s:
        runs = pipeline.run_full_update(s, ["GROUP=stations", "GROUP=active"], include_satcat=False, include_eop=False)
    assert runs[0].status == "failed" and "Could not reach" in runs[0].message
    assert len(runs) == 1  # stops after the source proved unreachable


def test_policy_guard_blocks_repeat_download(db, monkeypatch):
    calls = []

    def fake(url, timeout=90):
        calls.append(url)
        return sources.FetchResult(url, 200, json.dumps([OMM]))
    monkeypatch.setattr(pipeline, "http_get", fake)
    with session_scope() as s:
        r1 = pipeline.ingest_celestrak_dataset(s, "GROUP=stations")
    with session_scope() as s:
        r2 = pipeline.ingest_celestrak_dataset(s, "GROUP=stations")
    assert r1.status == "ok" and r2.status == "skipped" and "next request allowed" in r2.message
    assert len(calls) == 1  # the second request never left the machine


def test_403_recorded_and_error_budget_stops_requests(db, monkeypatch):
    monkeypatch.setattr(pipeline, "http_get", lambda url, timeout=90: sources.FetchResult(url, 403, "Forbidden"))
    from orbitalshield.config import get_settings
    budget = get_settings().celestrak_max_errors_per_2h
    with session_scope() as s:
        for k in range(budget):
            r = pipeline.ingest_celestrak_dataset(s, f"GROUP=g{k}")
            assert r.status == "skipped" and "403" in r.message
            s.commit()
        blocked = pipeline.ingest_celestrak_dataset(s, "GROUP=another")
        assert blocked.status == "skipped" and "paused" in blocked.message
        assert s.scalar(select(func.count(IngestionRun.id)).where(IngestionRun.http_status == 403)) == budget


def test_bad_dataset_name_rejected():
    with pytest.raises(ValueError):
        sources.celestrak_gp_url("FOO=bar")


def test_source_group_membership_recorded(db, monkeypatch):
    starlink = dict(OMM, NORAD_CAT_ID=44713, OBJECT_NAME="STARLINK-1007")
    monkeypatch.setattr(pipeline, "http_get", lambda url, timeout=90: sources.FetchResult(url, 200, json.dumps([starlink])))
    from orbitalshield.models import GroupMembership
    with session_scope() as s:
        pipeline.ingest_celestrak_dataset(s, "GROUP=starlink")
        m = s.scalar(select(GroupMembership).where(GroupMembership.norad_id == 44713))
        assert m.group_key == "STARLINK" and m.method == "source-group" and "CelesTrak" in m.evidence
