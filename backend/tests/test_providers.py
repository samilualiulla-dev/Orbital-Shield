"""ESA DISCOS connector, source reconciliation, provider status and Space-Track messages.

DISCOS cannot be reached from the test environment, so the HTTP layer is
replaced by httpx.MockTransport serving JSON:API documents shaped like the
DISCOSweb API (v2) responses.
"""
import json
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient

from orbitalshield.config import get_settings
from orbitalshield.db import session_scope
from orbitalshield.ingestion import discos, pipeline
from orbitalshield.ingestion.spacetrack_messages import TIP_METHOD, store_cdm_public, store_tip
from orbitalshield.models import ProviderRecord, ProviderSync, ReentryEstimate, SpaceObject
from orbitalshield.services import discos_sync, reconcile

from .test_parsers import ISS_L1, ISS_L2

# A second, clearly artificial test object (not a real satellite) sharing the ISS orbit shape.
TEST_OBJ = ("TEST-OBJECT", "1 77777U 98067Z   20194.88612269 -.00002218  00000-0 -31515-4 0  9997",
            "2 77777  51.6461 221.9784 0001413  89.1723 290.4612 15.49507896236001")


def iss_resource(cospar="1998-067A"):
    return {
        "type": "object", "id": "17712",
        "attributes": {"name": "International Space Station", "cosparId": cospar, "satno": 25544,
                       "objectClass": "Payload", "mission": "Human spaceflight", "mass": 450000.0, "shape": "Truss + modules",
                       "width": 109.0, "height": 20.0, "depth": 73.0, "diameter": None, "span": None,
                       "xSectMax": 2499.9, "xSectMin": 300.0, "xSectAvg": 1500.5, "active": True},
        "relationships": {"launch": {"data": {"type": "launch", "id": "L1"}},
                          "reentry": {"data": None},
                          "operators": {"data": [{"type": "organisation", "id": "O1"}]}},
    }


INCLUDED = [
    {"type": "launch", "id": "L1", "attributes": {"epoch": "1998-11-20T06:40:00", "flightNo": "Proton-K/Zarya",
                                                  "cosparLaunchNo": "1998-067", "failure": False},
     "relationships": {"site": {"data": {"type": "launchSite", "id": "S1"}},
                       "vehicle": {"data": {"type": "launchVehicle", "id": "V1"}}}},
    {"type": "launchSite", "id": "S1", "attributes": {"name": "Baikonur Cosmodrome"}},
    {"type": "launchVehicle", "id": "V1", "attributes": {"name": "Proton-K"}},
    {"type": "organisation", "id": "O1", "attributes": {"name": "International partners"}},
]


class FakeDiscos:
    """Records requests; answers with prepared responses in order."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        status, body, headers = self.responses.pop(0)
        return httpx.Response(status, json=body, headers=headers or {})


def make_client(fake, sleeps=None):
    return discos.DiscosClient(token="t0k3n", base_url="https://discos.test/api", transport=httpx.MockTransport(fake),
                               min_interval_s=0, sleep=(sleeps.append if sleeps is not None else (lambda s: None)))


def test_request_headers_filter_and_pagination():
    page2 = {"data": [], "links": {}}
    fake = FakeDiscos([(200, {"data": [iss_resource()], "included": INCLUDED,
                              "links": {"next": "https://discos.test/api/objects?page[number]=2"}}, None),
                       (200, page2, None)])
    data, included, used = make_client(fake).objects_by_satno([25544, 77777, 25544])
    r = fake.requests[0]
    assert r.headers["authorization"] == "Bearer t0k3n"
    assert r.headers["discosweb-api-version"] == "2"
    q = parse_qs(urlparse(str(r.url)).query)
    assert q["filter"] == ["in(satno,(25544,77777))"] and q["page[size]"] == ["100"]
    assert "launch" in q["include"][0]
    assert len(fake.requests) == 2 and len(data) == 1 and used


def test_normalisation_keeps_units_and_missing_values():
    n = discos.normalise_object(iss_resource(), INCLUDED)
    assert n["satno"] == 25544 and n["cospar_id"] == "1998-067A" and n["object_class"] == "Payload"
    p = n["physical"]
    assert p["mass_kg"] == 450000.0 and p["width_m"] == 109.0 and p["xsect_avg_m2"] == 1500.5
    assert p["diameter_m"] is None and p["span_m"] is None and p["length_m"] is None   # never invented
    assert n["launch"] == {"epoch": "1998-11-20T06:40:00", "date": "1998-11-20", "flight_no": "Proton-K/Zarya",
                           "cospar_launch_no": "1998-067", "failure": False, "site": "Baikonur Cosmodrome",
                           "vehicle": "Proton-K"}
    assert "reentry" not in n and n["operators"][0]["name"] == "International partners"


def test_rate_limit_waits_once_then_gives_up():
    sleeps = []
    fake = FakeDiscos([(429, {}, {"Retry-After": "2"}), (200, {"data": []}, None)])
    make_client(fake, sleeps).objects_by_satno([25544])
    assert 2.0 <= sleeps[-1] <= 3.0 and len(fake.requests) == 2
    fake = FakeDiscos([(429, {}, {"Retry-After": "900"})])
    with pytest.raises(discos.DiscosRateLimited) as e:
        make_client(fake).objects_by_satno([25544])
    assert e.value.retry_after == 900


def test_auth_error_and_include_fallback():
    with pytest.raises(discos.DiscosAuthError):
        make_client(FakeDiscos([(401, {"errors": [{"detail": "invalid token"}]}, None)])).objects_by_satno([1])
    fake = FakeDiscos([(400, {"errors": [{"detail": "bad include"}]}, None), (200, {"data": [iss_resource()]}, None)])
    data, _, used = make_client(fake).objects_by_satno([25544])
    assert len(data) == 1 and used is False and "include" not in str(fake.requests[1].url)


def test_cospar_normalisation():
    assert reconcile.normalize_cospar("98067A") == "1998-067A"
    assert reconcile.normalize_cospar("1998-067A") == "1998-067A"
    assert reconcile.normalize_cospar("2019074AB") == "2019-074AB"
    assert reconcile.normalize_cospar("05001C") == "2005-001C"
    assert reconcile.normalize_cospar("junk") is None


@pytest.fixture()
def catalogue(db):
    with session_scope() as s:
        pipeline.ingest_text(s, f"ISS (ZARYA)\n{ISS_L1}\n{ISS_L2}\n{TEST_OBJ[0]}\n{TEST_OBJ[1]}\n{TEST_OBJ[2]}\n", "test.tle")
        o = s.get(SpaceObject, 25544)
        o.object_type, o.launch_date, o.satcat_source = "PAYLOAD", "1998-11-21", "celestrak-satcat"
        s.add(SpaceObject(norad_id=900500, name="DEMO-SAT", is_synthetic=True))


def test_sync_stores_found_not_found_and_never_sends_synthetic(catalogue):
    fake = FakeDiscos([(200, {"data": [iss_resource()], "included": INCLUDED}, None)])
    with session_scope() as s:
        run = discos_sync.sync(s, "object", [25544, 77777, 900500], client=make_client(fake))
        assert run.status == "ok" and run.found == 1 and run.not_found == 1 and run.requests == 1
        assert "900500" not in str(fake.requests[0].url)
        assert "synthetic" in run.message
        recs = {r.norad_id: r for r in s.query(ProviderRecord)}
        assert recs[25544].status == "found" and recs[25544].identity["status"] == "verified"
        assert recs[77777].status == "not-found" and recs[77777].attributes == {}
        assert 900500 not in recs


def test_identity_conflict_and_field_conflicts_are_reported(catalogue, monkeypatch):
    monkeypatch.setattr(get_settings(), "discos_token", "x")
    fake = FakeDiscos([(200, {"data": [iss_resource(cospar="1998-099A")], "included": INCLUDED}, None)])
    with session_scope() as s:
        discos_sync.sync(s, "object", [25544], client=make_client(fake))
        c = reconcile.characteristics(s, s.get(SpaceObject, 25544), True)
    assert c["discos"]["identity"]["status"] == "conflict"
    conflicts = {x["field"] for x in c["conflicts"]}
    assert {"cospar_id", "launch_date"} <= conflicts            # 1998-11-21 (SATCAT) vs 1998-11-20 (DISCOS)
    phys = {f["key"]: f for f in c["groups"][2]["fields"]}
    assert phys["mass_kg"]["values"][0]["value"] == 450000.0
    assert phys["mass_kg"]["values"][0]["provider"] == "ESA DISCOS"
    assert phys["diameter_m"]["status"] == "unavailable" and phys["diameter_m"]["values"] == []
    assert c["attribution"] and "ESA DISCOS" in c["attribution"][0]


def test_provider_status_states(catalogue, monkeypatch):
    with session_scope() as s:
        assert discos_sync.status(s)["label"] == "ESA DISCOS — Not configured"
    monkeypatch.setattr(get_settings(), "discos_token", "x")
    with session_scope() as s:
        assert discos_sync.status(s)["state"] == "configured"           # not "connected" before a real request
        discos_sync.sync(s, "object", [25544], client=make_client(FakeDiscos([(401, {}, None)])))
        assert discos_sync.status(s)["state"] == "error"
        discos_sync.sync(s, "object", [25544], client=make_client(FakeDiscos([(200, {"data": []}, None)])))
        st = discos_sync.status(s)
        assert st["state"] == "connected" and st["label"] == "ESA DISCOS — Connected"


def test_api_without_token(catalogue):
    from orbitalshield.api.app import create_app
    with TestClient(create_app()) as c:
        provs = {p["key"]: p for p in c.get("/api/v1/providers").json()["providers"]}
        assert provs["esa-discos"]["label"] == "ESA DISCOS — Not configured"
        assert provs["spacetrack"]["state"] == "not-configured"
        assert c.post("/api/v1/sources/discos/sync", json={"scope": "missing"}).status_code == 409
        assert c.post("/api/v1/objects/900500/discos/refresh").status_code == 409
        ch = c.get("/api/v1/objects/25544/characteristics").json()
        assert ch["availability"]["discos"] == "not-configured" and ch["availability"]["physical"] is False
        assert c.get("/api/v1/objects/900500/characteristics").json()["availability"]["discos"] == "synthetic"
        vis = c.get("/api/v1/visual/catalog").json()
        assert {"groups", "size_m", "model", "synthetic"} <= set(vis["fields"])
        r = c.put("/api/v1/objects/25544/model-assignment", json={"model_id": "iss", "accuracy": "exact"})
        assert r.status_code == 200
        vis = c.get("/api/v1/visual/catalog").json()
        row = next(x for x in vis["rows"] if x[0] == 25544)
        assert row[vis["fields"].index("model")] == "iss|exact"


def test_tip_messages_are_kept_by_analytics(catalogue):
    tip = [{"NORAD_CAT_ID": "25544", "MSG_EPOCH": "2026-12-05 10:00:00", "DECAY_EPOCH": "2026-12-09 12:00:00",
            "WINDOW": "180", "REV": "1000", "DIRECTION": "ascending", "LAT": "10.0", "LON": "20.0", "ID": "777",
            "HIGH_INTEREST": "N"},
           {"NORAD_CAT_ID": "25544", "MSG_EPOCH": "2026-12-04 10:00:00", "DECAY_EPOCH": "2026-12-10 12:00:00",
            "WINDOW": "600", "ID": "776"},
           {"NORAD_CAT_ID": "99999", "MSG_EPOCH": "2026-12-05 10:00:00", "DECAY_EPOCH": "2026-12-09 12:00:00"}]
    with session_scope() as s:
        stored, problems = store_tip(s, json.dumps(tip))
    assert stored == 1 and any("99999" in p for p in problems)
    from orbitalshield.services import runners
    with session_scope() as s:
        runners.run_object_analytics(s)
    with session_scope() as s:
        est = s.query(ReentryEstimate).filter(ReentryEstimate.method == TIP_METHOD).one()
        assert est.details["tip_id"] == "777" and (est.window_end - est.window_start).total_seconds() == 360 * 60


def test_cdm_public_geometry_is_labelled(catalogue):
    from orbitalshield.models import ConjunctionEvent
    rows = [{"CDM_ID": "123", "CREATED": "2020-07-12 00:00:00", "TCA": "2020-07-13 00:00:00", "MIN_RNG": "850",
             "PC": "0.00012", "SAT_1_ID": "25544", "SAT_1_NAME": "ISS", "SAT_2_ID": "77777", "SAT_2_NAME": "TEST-OBJECT"},
            {"CDM_ID": "124", "TCA": "2020-07-13 00:00:00", "MIN_RNG": "100", "SAT_1_ID": "25544", "SAT_2_ID": "1"}]
    with session_scope() as s:
        stored, problems = store_cdm_public(s, json.dumps(rows))
        assert stored == 1 and "not in the catalogue" in problems[0]
        stored, _ = store_cdm_public(s, json.dumps(rows[:1]))          # idempotent upsert
        ev = s.query(ConjunctionEvent).one()
        assert ev.miss_distance_km == pytest.approx(0.85) and ev.pc == pytest.approx(1.2e-4)
        assert ev.pc_status == "reported" and "SGP4" in ev.details["geometry_source"]
        assert ev.risk_class is None and ev.risk_score is None and ev.explanation is None


def test_identity_conflict_flags_physical_values(catalogue, monkeypatch):
    monkeypatch.setattr(get_settings(), "discos_token", "x")
    fake = FakeDiscos([(200, {"data": [iss_resource(cospar="1998-099A")], "included": INCLUDED}, None)])
    with session_scope() as s:
        discos_sync.sync(s, "object", [25544], client=make_client(fake))
        c = reconcile.characteristics(s, s.get(SpaceObject, 25544), True)
    mass = {f["key"]: f for f in c["groups"][2]["fields"]}["mass_kg"]["values"][0]
    assert "identity check failed" in (mass["note"] or "")


def test_satcat_update_never_erases_values_with_empty_fields(db):
    first = "NORAD_CAT_ID,OBJECT_NAME,OBJECT_ID,OBJECT_TYPE,OWNER,LAUNCH_DATE,RCS\n25544,ISS (ZARYA),1998-067A,PAY,ISS,1998-11-20,399.05\n"
    later = "NORAD_CAT_ID,OBJECT_NAME,OBJECT_ID,OBJECT_TYPE,OWNER,LAUNCH_DATE,RCS\n25544,ISS (ZARYA),1998-067A,PAY,,,\n"
    with session_scope() as s:
        pipeline.store_satcat(s, first, "celestrak-satcat")
    with session_scope() as s:
        pipeline.store_satcat(s, later, "spacetrack-satcat")
    with session_scope() as s:
        o = s.get(SpaceObject, 25544)
        assert o.owner == "ISS" and o.launch_date == "1998-11-20" and o.rcs_m2 == pytest.approx(399.05)
        assert o.satcat_source == "spacetrack-satcat"
