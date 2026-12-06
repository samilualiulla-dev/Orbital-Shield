"""Conjunction screening, Pc, uncertainty, manoeuvre detection, re-entry, quality."""
from datetime import timedelta
from types import SimpleNamespace

import numpy as np
import pytest

from orbitalshield.analysis import conjunction, maneuvers, reentry
from orbitalshield.analysis.pc import encounter_plane, max_pc, pc_2d, pc_from_states
from orbitalshield.analysis.quality import freshness
from orbitalshield.analysis.uncertainty import fit_growth, tle_residuals
from orbitalshield.core.sgp4_adapter import build_satrec, derived_from_satrec
from orbitalshield.core.timeutil import to_jd, utcnow
from orbitalshield.ingestion.synthetic import SynthObject, _final, build_history, engineer_secondary


@pytest.fixture(scope="module")
def encounter():
    now = utcnow().replace(microsecond=0)
    prim = _final(900001, now - timedelta(hours=6), 550, 53, 40, 0, 120, bstar=1e-4)
    sec = engineer_secondary(prim, 900002, now - timedelta(hours=4), now + timedelta(hours=3), 97.5,
                             (0.05, 0.3, 0.2))
    return now, prim, sec


def _brute_force_min(a, b, start, hours):
    """Two-stage brute force: 0.5 s scan, then 1 ms scan around the best sample."""
    from orbitalshield.core.timeutil import jd_grid

    def scan(t0, seconds, step):
        jd, fr = jd_grid(t0, seconds, step)
        _, ra, _ = a.sgp4_array(jd, fr)
        _, rb, _ = b.sgp4_array(jd, fr)
        d = np.linalg.norm(ra - rb, axis=1)
        return d.min(), int(d.argmin()) * step

    _, t_coarse = scan(start, hours * 3600, 0.5)
    t1 = start + timedelta(seconds=t_coarse - 1.0)
    dmin, toff = scan(t1, 2.0, 0.001)
    return dmin, t_coarse - 1.0 + toff


def test_screening_finds_engineered_encounter(encounter):
    now, prim, sec = encounter
    a, b = build_satrec(prim), build_satrec(sec)
    objs = [conjunction.ScreenObject(900001, a, prim.epoch), conjunction.ScreenObject(900002, b, sec.epoch)]
    start = now + timedelta(hours=2, minutes=50)
    encs, stats = conjunction.screen(objs, start, 0.5, threshold_km=5.0, step_s=10.0)
    assert encs, stats
    best = min(encs, key=lambda e: e.miss_km)
    dmin, toff = _brute_force_min(a, b, start, 0.5)
    assert abs(best.miss_km - dmin) < 1e-3  # refined miss agrees with 50 ms brute force to 1 m
    assert abs((best.tca - start).total_seconds() - toff) < 0.01
    assert best.rel_speed_km_s > 5
    ric = np.array(best.ric_km)
    assert abs(np.linalg.norm(ric) - best.miss_km) < 1e-9  # RIC is a rotation


def test_screening_cannot_miss_due_to_step(encounter):
    """Even with a coarse 60 s grid the query radius guarantees detection."""
    now, prim, sec = encounter
    objs = [conjunction.ScreenObject(1, build_satrec(prim), prim.epoch),
            conjunction.ScreenObject(2, build_satrec(sec), sec.epoch)]
    encs, _ = conjunction.screen(objs, now + timedelta(hours=2, minutes=40), 1.0, threshold_km=5.0, step_s=60.0)
    assert encs and min(e.miss_km for e in encs) < 1.0


def test_tier_classification_and_escalation():
    assert conjunction.classify(0.5, 3.0)[0] == "CRITICAL"
    assert conjunction.classify(4.0, 3.0)[0] == "MODERATE"
    tier, reason = conjunction.classify(4.0, 0.1)
    assert tier == "HIGH" and "escalated" in reason
    assert conjunction.classify(8.0, 2.0)[0] == "LOW"


def test_pc_isotropic_zero_miss_matches_closed_form():
    for sigma, hbr in ((0.1, 0.02), (1.0, 0.05), (0.05, 0.01)):
        pc = pc_2d(np.zeros(2), np.eye(2) * sigma**2, hbr)
        assert abs(pc - (1 - np.exp(-hbr**2 / (2 * sigma**2)))) < 1e-9


def test_pc_offset_matches_fine_grid():
    m = np.array([0.08, -0.03])
    C = np.array([[0.04, 0.005], [0.005, 0.0025]])
    hbr = 0.02
    xs = np.linspace(-hbr, hbr, 1601)
    X, Y = np.meshgrid(xs, xs)
    inside = X**2 + Y**2 <= hbr**2
    inv = np.linalg.inv(C)
    dx, dy = X - m[0], Y - m[1]
    f = np.exp(-0.5 * (inv[0, 0] * dx * dx + 2 * inv[0, 1] * dx * dy + inv[1, 1] * dy * dy)) / (2 * np.pi * np.sqrt(np.linalg.det(C)))
    grid = (f * inside).sum() * (xs[1] - xs[0]) ** 2
    assert abs(pc_2d(m, C, hbr) - grid) / grid < 2e-3


def test_pc_from_states_is_frame_invariant():
    rng = np.random.default_rng(1)
    r1, v1 = np.array([7000.0, 0, 0]), np.array([0, 7.5, 0.0])
    r2, v2 = r1 + np.array([0.1, 0, 0.05]), np.array([0, 0, 7.5])
    C1 = np.diag([0.01, 0.25, 0.01])
    C2 = np.diag([0.02, 0.5, 0.02])
    p = pc_from_states(r1, v1, C1, r2, v2, C2, 0.02)["pc"]
    Q, _ = np.linalg.qr(rng.normal(size=(3, 3)))
    q = pc_from_states(Q @ r1, Q @ v1, Q @ C1 @ Q.T, Q @ r2, Q @ v2, Q @ C2 @ Q.T, 0.02)["pc"]
    assert abs(p - q) < 1e-12
    B = encounter_plane(r2 - r1, v2 - v1)
    assert np.allclose(B @ B.T, np.eye(2))


def test_max_pc_bound():
    assert max_pc(0.01, 0.02)["pc_max"] == 1.0
    assert max_pc(1.0, 0.02)["pc_max"] == pytest.approx(0.0004 / np.e)


def _orm_like(history):
    rows = []
    for el in history:
        d = derived_from_satrec(build_satrec(el))
        rows.append(SimpleNamespace(epoch=el.epoch, mean_motion=el.mean_motion, eccentricity=el.eccentricity,
                                    inclination=el.inclination, raan=el.raan, arg_of_pericenter=el.arg_of_pericenter,
                                    mean_anomaly=el.mean_anomaly, bstar=el.bstar, mean_motion_dot=el.mean_motion_dot,
                                    mean_motion_ddot=0.0, semi_major_axis_km=d.semi_major_axis_km,
                                    perigee_km=d.perigee_alt_km, apogee_km=d.apogee_alt_km, period_min=d.period_min))
    return rows


def test_maneuver_detected_and_quiet_orbit_not_flagged():
    now = utcnow()
    rng = np.random.default_rng(5)
    quiet = SynthObject(1, "Q", "x", "PAYLOAD", "+", "2020-01-01", _final(1, now, 600, 97.8, 10, 0, 30, bstar=5e-5))
    build_history(quiet, now, rng)
    assert maneuvers.detect(1, _orm_like(quiet.history)) == []
    moved = SynthObject(2, "M", "x", "PAYLOAD", "+", "2020-01-01", _final(2, now, 600, 97.8, 10, 0, 30, bstar=5e-5))
    build_history(moved, now, rng, maneuvers=[(12.0, 2.5)])
    cands = maneuvers.detect(2, _orm_like(moved.history))
    assert len(cands) == 1
    c = cands[0]
    assert abs((c["event_time"] - (now - timedelta(days=12))).total_seconds()) < 2 * 86400
    assert c["label"].startswith("Possible maneuver detected")
    assert c["evidence"]["delta_a_km"] == pytest.approx(2.5, abs=0.3)


def test_tle_residual_growth_model():
    now = utcnow()
    rng = np.random.default_rng(7)
    o = SynthObject(3, "R", "x", "PAYLOAD", "+", "2020-01-01", _final(3, now, 700, 98, 0, 0, 0, bstar=3e-5))
    build_history(o, now, rng)
    res = tle_residuals(o.history)
    model = fit_growth(res)
    assert model is not None and model.samples >= 5
    s1, s3 = model.sigma(1.0), model.sigma(3.0)
    assert np.all(s3 >= s1) and s1[1] >= s1[0]  # in-track ≥ radial


def test_reentry_lifetime_behaviour():
    assert reentry.lifetime_days(115, 1.0) == 0.0
    a = reentry.lifetime_days(250, 2.0)
    b = reentry.lifetime_days(250, 4.0)
    assert a > b > 0 and a == pytest.approx(2 * b)


def test_reentry_estimate_from_synthetic_decay():
    now = utcnow()
    rng = np.random.default_rng(3)
    o = SynthObject(4, "D", "x", "DEBRIS", None, "2020-01-01", _final(4, now, 300, 51.6, 0, 0, 0, bstar=3e-4))
    build_history(o, now, rng, days=8, forward=True)
    est = reentry.estimate(_orm_like(o.history), now)
    assert est is not None and est["window_start"] < est["nominal"] < est["window_end"]
    assert 0.5 < est["lifetime_days"] < 200


def test_freshness_labels():
    now = utcnow()
    assert freshness(now - timedelta(days=1), "LEO", now)[0] == "fresh"
    assert freshness(now - timedelta(days=5), "LEO", now)[0] == "aging"
    assert freshness(now - timedelta(days=5), "GEO", now)[0] == "fresh"
    assert freshness(now - timedelta(days=30), "GEO", now)[0] == "outdated"
    assert freshness(None, "LEO", now)[0] == "no-elements"


def test_relative_series_has_minimum_near_tca(encounter):
    now, prim, sec = encounter
    a, b = build_satrec(prim), build_satrec(sec)
    ref = conjunction.refine_tca(a, b, now + timedelta(hours=3), 120)
    ser = conjunction.relative_distance_series(a, b, ref[0], 5, 1.0)
    d = np.array([x for x in ser["distance_km"]])
    assert d.min() >= ref[1] - 1e-4 and d.min() < ref[1] + 0.02  # series is rounded to 0.1 m


def _fake_elsets(values, step_days=0.5):
    t0 = utcnow()
    keys = ["perigee_km", "apogee_km", "semi_major_axis_km", "period_min", "inclination", "eccentricity",
            "raan", "mean_motion", "bstar"]
    return [SimpleNamespace(epoch=t0 + timedelta(days=step_days * k), **{q: v for q in keys})
            for k, v in enumerate(values)]


def test_trend_assessment_distinguishes_step_trend_and_noise():
    from orbitalshield.analysis.history import trends
    rng = np.random.default_rng(3)
    n = 40
    noise = rng.normal(0, 0.01, n)
    quiet = trends(_fake_elsets(7000 + noise))["semi_major_axis_km"]
    assert quiet["assessment"] == "within fitting noise"
    drift = trends(_fake_elsets(7000 - 0.05 * np.arange(n) + noise))["semi_major_axis_km"]
    assert drift["assessment"] == "gradual trend"
    step = trends(_fake_elsets(7000 + noise - 2.0 * (np.arange(n) >= 25)))["semi_major_axis_km"]
    assert step["assessment"] == "step change"
    assert step["observed_change"] == pytest.approx(-2.0, abs=0.05)
    accel = trends(_fake_elsets(7000 - 0.002 * np.arange(n) ** 2 + noise))["semi_major_axis_km"]
    assert accel["assessment"] == "rate change"
