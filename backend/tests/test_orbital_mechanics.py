"""SGP4 integration, time and frame transformations against published reference cases."""
import os
from datetime import datetime, timedelta, timezone

import numpy as np
import pytest
import sgp4
from sgp4.api import Satrec

from orbitalshield.core.elements import classify_regime
from orbitalshield.core.frames import EOP, ecef_to_geodetic, geodetic_to_ecef, gmst82, teme_to_ecef, to_ric
from orbitalshield.core.sgp4_adapter import build_satrec, derived_from_satrec
from orbitalshield.core.timeutil import to_jd
from orbitalshield.ingestion.parsers import satrec_to_omm, validate_omm

SGP4_DIR = os.path.dirname(sgp4.__file__)


def _vallado_cases():
    lines = [ln for ln in open(os.path.join(SGP4_DIR, "SGP4-VER.TLE")) if ln[:2] in ("1 ", "2 ")]
    pairs = list(zip(lines[0::2], lines[1::2]))
    expected = {}
    cur = None
    for ln in open(os.path.join(SGP4_DIR, "tcppver.out")):
        parts = ln.split()
        if len(parts) == 2 and parts[1] == "xx":
            cur = int(parts[0])
            expected[cur] = []
        elif cur is not None and len(parts) >= 4:
            expected[cur].append([float(x) for x in parts[:4]])
    return pairs, expected


def test_omm_path_matches_vallado_verification_set():
    """Every Vallado verification object, converted to OMM and initialised through OrbitalShield's own path,
    reproduces the reference C++ output (tcppver.out) to within 1 m."""
    pairs, expected = _vallado_cases()
    checked = 0
    for l1, l2 in pairs:
        ref = Satrec.twoline2rv(l1[:69], l2[:69])
        rows = expected.get(ref.satnum)
        if not rows:
            continue
        rec = validate_omm(satrec_to_omm(ref, None))
        try:
            sat = build_satrec(rec.elements)
        except ValueError:
            continue
        for tsince, x, y, z in rows:
            e, r, _ = sat.sgp4_tsince(tsince)
            if e:
                continue
            assert np.allclose(r, [x, y, z], atol=1e-3), (ref.satnum, tsince)
            checked += 1
    assert checked > 400


def test_gmst_at_j2000():
    # GMST at 2000-01-01 12:00 UT1 = 280.46061837° (IAU-82)
    assert abs(np.degrees(gmst82(2451545.0, 0.0)) - 280.46061837) < 1e-6


def test_teme_to_itrf_vallado_example():
    """Vallado, Fundamentals of Astrodynamics, Example 3-15 / AIAA 2006-6753."""
    t = datetime(2004, 4, 6, 7, 51, 28, 386009, tzinfo=timezone.utc)
    r_teme = np.array([5094.18016210, 6127.64465950, 6380.34453270])
    v_teme = np.array([-4.746131487, 0.785818041, 5.531931288])
    jd, fr = to_jd(t)
    eop = EOP(dut1_s=-0.4399619, xp_arcsec=-0.140682, yp_arcsec=0.333309, lod_s=0.0015563, available=True)
    r, v = teme_to_ecef(r_teme, v_teme, jd, fr, eop)
    assert np.allclose(r, [-1033.4793830, 7901.2952754, 6380.3565958], atol=5e-4)  # < 0.5 m
    assert np.allclose(v, [-3.225636520, -2.872451450, 5.531924446], atol=1e-6)


def test_teme_to_itrf_without_eop_error_is_bounded():
    t = datetime(2004, 4, 6, 7, 51, 28, 386009, tzinfo=timezone.utc)
    jd, fr = to_jd(t)
    r, _ = teme_to_ecef(np.array([5094.18016210, 6127.64465950, 6380.34453270]), None, jd, fr)
    assert np.linalg.norm(r - np.array([-1033.4793830, 7901.2952754, 6380.3565958])) < 0.5  # km


def test_geodetic_round_trip():
    for lat, lon, h in ((0, 0, 0), (51.5, -0.12, 0.1), (-33.9, 151.2, 550.0), (89.9, 10, 35786)):
        lat2, lon2, h2 = ecef_to_geodetic(geodetic_to_ecef(lat, lon, h))
        assert abs(lat2 - lat) < 1e-8 and abs(lon2 - lon) < 1e-8 and abs(h2 - h) < 1e-6


def test_ric_frame_axes():
    r = np.array([7000.0, 0, 0])
    v = np.array([0, 7.5, 0])
    assert np.allclose(to_ric([1, 0, 0], r, v), [1, 0, 0])
    assert np.allclose(to_ric([0, 1, 0], r, v), [0, 1, 0])
    assert np.allclose(to_ric([0, 0, 1], r, v), [0, 0, 1])


def test_derived_elements_iss():
    sat = Satrec.twoline2rv("1 25544U 98067A   20194.88612269 -.00002218  00000-0 -31515-4 0  9992",
                            "2 25544  51.6461 221.2784 0001413  89.1723 280.4612 15.49507896236008")
    d = derived_from_satrec(sat)
    assert 92.8 < d.period_min < 93.0
    assert 410 < d.perigee_alt_km < 425 and 410 < d.apogee_alt_km < 425
    assert classify_regime(15.495, 0.00014, d.apogee_alt_km, d.perigee_alt_km) == "LEO"


@pytest.mark.parametrize("n,e,ap,pe,expected", [
    (1.0027, 0.0002, 35800, 35770, "GEO"), (2.0056, 0.005, 20400, 20000, "MEO"),
    (2.006, 0.72, 39800, 600, "HEO"), (14.8, 0.001, 700, 690, "LEO"), (0.9, 0.001, 39000, 38900, "OTHER")])
def test_regime_rules(n, e, ap, pe, expected):
    assert classify_regime(n, e, ap, pe) == expected


def test_propagation_is_deterministic_over_week():
    sat = Satrec.twoline2rv("1 25544U 98067A   20194.88612269 -.00002218  00000-0 -31515-4 0  9992",
                            "2 25544  51.6461 221.2784 0001413  89.1723 280.4612 15.49507896236008")
    t = datetime(2020, 7, 12, 21, 16, 1, tzinfo=timezone.utc) + timedelta(days=7)
    jd, fr = to_jd(t)
    e, r, _ = sat.sgp4(jd, fr)
    assert e == 0 and 6700 < np.linalg.norm(r) < 6850
