"""API behaviour on a small synthetic dataset."""
from datetime import timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient

from orbitalshield.db import session_scope
from orbitalshield.ingestion.synthetic import SynthObject, _final, build_history, engineer_secondary
from orbitalshield.services import runners

from .test_parsers import CDM, ISS_L1, ISS_L2


@pytest.fixture()
def client(db):
    from orbitalshield.api.app import create_app
    from orbitalshield.core.timeutil import utcnow
    now = utcnow()
    rng = np.random.default_rng(11)
    prim = SynthObject(900001, "DEMO-PRIM", "2020-901A", "PAYLOAD", "+", "2020-01-01",
                       _final(900001, now - timedelta(hours=5), 550, 53, 30, 0, 50, bstar=1e-4), groups=["DEMO-SHELL-A"])
    sec_el = engineer_secondary(prim.final, 900002, now - timedelta(hours=3), now + timedelta(hours=2), 97.5,
                                (0.05, 0.2, 0.1))
    sec = SynthObject(900002, "DEMO-SEC", "2019-901A", "DEBRIS", None, "2019-01-01", sec_el)
    man = SynthObject(900003, "DEMO-MAN", "2018-901A", "PAYLOAD", "+", "2018-01-01",
                      _final(900003, now - timedelta(hours=8), 700, 98, 10, 0, 0, bstar=5e-5))
    dec = SynthObject(900004, "DEMO-DECAY-X", "2017-901A", "ROCKET BODY", None, "2017-01-01",
                      _final(900004, now - timedelta(hours=8), 300, 51.6, 10, 0, 0, bstar=3e-4))
    for o, kw in ((prim, {}), (sec, {}), (man, {"maneuvers": [(10.0, 3.0)]}), (dec, {"days": 8, "forward": True})):
        build_history(o, now, rng, **kw)
    with session_scope() as s:
        runners.load_demo(s, objects=[prim, sec, man, dec])
        runners.run_object_analytics(s)
        runners.run_screening(s, hours=4, threshold_km=10, step_s=10)
    with TestClient(create_app()) as c:
        yield c


def test_status_reports_demo_mode(client):
    r = client.get("/api/v1/status").json()
    assert r["data_mode"]["mode"] == "demo" and r["data_mode"]["synthetic_objects"] == 4
    assert r["last_screening"]["events"] >= 1


def test_catalog_search_and_profile(client):
    r = client.get("/api/v1/objects", params={"q": "DEMO-SEC"}).json()
    assert r["total"] == 1 and r["items"][0]["norad_id"] == 900002
    assert "synthetic" in r["items"][0]["quality"]
    assert client.get("/api/v1/objects", params={"q": "900001"}).json()["total"] == 1
    p = client.get("/api/v1/objects/900001").json()
    assert p["is_synthetic"] and p["latest_elements"]["eccentricity"] >= 0
    assert "freshness is not positional accuracy" in p["quality_detail"]["caveat"].lower() or \
           "not positional accuracy" in p["quality_detail"]["caveat"]
    assert client.get("/api/v1/objects/12345").status_code == 404


def test_state_and_track(client):
    st = client.get("/api/v1/objects/900001/state").json()
    assert st["available"] and 500 < st["geodetic"]["alt_km"] < 600
    assert st["frames"]["eop"] == "not loaded" and "0.4 km" in st["frames"]["note"]
    tr = client.get("/api/v1/objects/900001/track", params={"minutes": 30, "step_s": 60}).json()
    assert len(tr["t"]) == 31 and len(tr["teme_km"][0]) == 3


def test_conjunctions_and_detail(client):
    r = client.get("/api/v1/conjunctions").json()
    assert r["total"] >= 1
    ev = r["items"][0]
    assert ev["miss_distance_km"] < 1.0 and ev["screening_tier"] in ("CRITICAL", "HIGH")
    assert ev["pc_status"] in ("unavailable", "experimental")
    if ev["pc_status"] == "unavailable":
        assert ev["pc"] is None and "insufficient uncertainty data" in ev["pc_note"]
    d = client.get(f"/api/v1/conjunctions/{ev['id']}").json()
    assert min(x for x in d["relative_distance"]["distance_km"] if x is not None) <= ev["miss_distance_km"] + 0.05
    assert d["trajectories"]["frame"] == "TEME" and d["partner_risk"] is None


def test_maneuver_candidate_listed_with_verification_label(client):
    r = client.get("/api/v1/events", params={"kind": "maneuver_candidate"}).json()
    assert any(e["norad_id"] == 900003 for e in r["items"])
    e = next(e for e in r["items"] if e["norad_id"] == 900003)
    assert "requires verification" in e["label"] and e["evidence"]["triggers"]
    upd = client.patch(f"/api/v1/events/{e['id']}", json={"status": "confirmed"})
    assert upd.json()["status"] == "confirmed"
    assert client.patch(f"/api/v1/events/{e['id']}", json={"status": "bogus"}).status_code == 422


def test_reentry_and_population(client):
    r = client.get("/api/v1/reentry").json()
    assert any(x["norad_id"] == 900004 for x in r["estimates"])
    pop = client.get("/api/v1/population/summary").json()
    assert pop["tracked_on_orbit"] == 4 and pop["by_type"]["DEBRIS"] == 1
    dens = client.get("/api/v1/population/density", params={"max_alt_km": 1000, "bin_km": 50}).json()
    total = sum(sum(v["objects"]) for v in dens["series"].values())
    assert total == pytest.approx(4, abs=0.05)


def test_constellations(client):
    lst = client.get("/api/v1/constellations").json()
    assert lst[0]["key"] == "DEMO-SHELL-A" and lst[0]["by_method"] == {"synthetic": 1}
    d = client.get("/api/v1/constellations/DEMO-SHELL-A").json()
    assert d["stats"]["members"] == 1


def test_ai_offline_answers_from_tools(client):
    r = client.post("/api/v1/ai/ask", json={"question": "Which objects have the closest approaches?"}).json()
    assert r["mode"] == "offline" and "DEMO-PRIM" in r["answer"] or "900001" in r["answer"]
    assert any(c["tool"] == "list_conjunctions" for c in r["tool_calls"])
    assert "synthetic" in r["answer"]
    t = client.post("/api/v1/ai/ask", json={"question": "What does TCA mean?"}).json()
    assert "Time of Closest Approach" in t["answer"]


def test_reports_csv_pdf(client):
    from orbitalshield.services import jobs, tasks  # noqa: F401
    from orbitalshield.core.timeutil import utcnow
    res = jobs.run_inline("report", {"kind": "daily", "start": (utcnow() - timedelta(days=1)).isoformat(),
                                     "end": (utcnow() + timedelta(hours=6)).isoformat()})
    rid = res["report_id"]
    content = client.get(f"/api/v1/reports/{rid}").json()["content"]
    assert any("SYNTHETIC" in lim for lim in content["limitations"])
    csv = client.get(f"/api/v1/reports/{rid}/csv").text
    assert csv.startswith("# OrbitalShield report") and "conjunction" in csv
    pdf = client.get(f"/api/v1/reports/{rid}/pdf")
    assert pdf.headers["content-type"] == "application/pdf" and pdf.content[:4] == b"%PDF"


def test_simulation_compare_and_maneuver(client):
    r = client.post("/api/v1/sim/compare", json={"object": {"norad_id": 900003}, "hours": 3, "step_s": 120,
                                                  "models": ["sgp4", "kepler", "j2"]}).json()
    assert r["nature"] == "simulation" and set(r["models"]) == {"sgp4", "kepler", "j2"}
    diff_j2 = [x for x in r["models"]["j2"]["position_difference_vs_sgp4_km"] if x is not None]
    diff_k = [x for x in r["models"]["kepler"]["position_difference_vs_sgp4_km"] if x is not None]
    assert diff_j2[-1] < diff_k[-1]  # J2 tracks SGP4 better than two-body
    m = client.post("/api/v1/sim/maneuver", json={"object": {"synthetic": {"altitude_km": 500, "inclination": 51.6}},
                                                   "hours": 3, "step_s": 60, "burn_after_min": 30,
                                                   "dv_ric_m_s": [0, 1.0, 0]}).json()
    assert m["object"]["type"].startswith("synthetic") and m["separation_km"][0] == 0
    assert m["separation_km"][-1] > 1.0


def test_upload_tle_and_settings_validation(client):
    r = client.post("/api/v1/sources/upload", files={"file": ("iss.tle", f"ISS (ZARYA)\n{ISS_L1}\n{ISS_L2}\n")}).json()
    assert r["status"] == "ok" and r["new_objects"] == 1
    bad = client.put("/api/v1/settings/screening", json={"critical_km": 9, "high_km": 2})
    assert bad.status_code == 422
    ok = client.put("/api/v1/settings/screening", json={"critical_km": 0.8})
    assert ok.status_code == 200 and ok.json()["critical_km"] == 0.8


def test_cdm_import_computes_pc(client):
    r = client.post("/api/v1/conjunctions/cdm", content=CDM, headers={"content-type": "text/plain"}).json()
    assert r["pc_status"] == "computed" and 0 < r["pc"] < 1 and r["reported_pc"] == 1.2e-5


def test_admin_token_enforced(client, monkeypatch):
    from orbitalshield.config import get_settings
    monkeypatch.setattr(get_settings(), "admin_token", "secret")
    assert client.post("/api/v1/analysis/run").status_code == 403
    assert client.get("/api/v1/status").status_code == 200


def test_rate_limit(client, monkeypatch):
    from orbitalshield.config import get_settings
    monkeypatch.setattr(get_settings(), "rate_limit_per_minute", 5)
    codes = [client.get("/api/v1/health", headers={"x-api-key": "rl-test"}).status_code for _ in range(8)]
    assert 429 in codes


def test_partner_assessment_requires_token_and_is_stored(client, monkeypatch):
    from orbitalshield.config import get_settings
    eid = client.get("/api/v1/conjunctions").json()["items"][0]["id"]
    body = {"risk_score": 0.82, "risk_class": "HIGH", "explanation": "test", "model": "partner-v1"}
    assert client.put(f"/api/v1/conjunctions/{eid}/partner-assessment", json=body).status_code == 503
    monkeypatch.setattr(get_settings(), "partner_token", "p-secret")
    assert client.put(f"/api/v1/conjunctions/{eid}/partner-assessment", json=body,
                      headers={"X-Partner-Token": "wrong"}).status_code == 403
    r = client.put(f"/api/v1/conjunctions/{eid}/partner-assessment", json=body, headers={"X-Partner-Token": "p-secret"})
    assert r.status_code == 200 and r.json()["risk_class"] == "HIGH" and r.json()["model"] == "partner-v1"
    d = client.get(f"/api/v1/conjunctions/{eid}").json()
    assert d["partner_risk"]["explanation"] == "test"
    assert client.delete(f"/api/v1/conjunctions/{eid}/partner-assessment",
                         headers={"X-Partner-Token": "p-secret"}).status_code == 200
    assert client.get(f"/api/v1/conjunctions/{eid}").json()["partner_risk"] is None


def test_core_never_writes_partner_fields(client):
    for ev in client.get("/api/v1/conjunctions", params={"limit": 200}).json()["items"]:
        assert ev["partner_risk"] is None
