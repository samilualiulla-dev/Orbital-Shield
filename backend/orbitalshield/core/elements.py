"""Orbit regime classification and helpers on mean elements.

Rules (documented so they are auditable and configurable later):

* LEO  — apogee altitude ≤ 2000 km.
* GEO  — near-geosynchronous: 0.99 ≤ n ≤ 1.01 rev/day and e < 0.01
         (inclined geosynchronous objects are still placed in GEO).
* HEO  — highly elliptical: e ≥ 0.25 (Molniya, GTO, Tundra…), unless LEO.
* MEO  — perigee altitude > 2000 km and apogee altitude < 35 586 km
         (below the GEO protected region, which starts at GEO − 200 km).
* OTHER — anything else (super-GEO graveyard, transfer orbits, etc.).

Region shells used by the 3D view follow the same numbers.
"""
from __future__ import annotations

from .constants import GEO_ALTITUDE_KM, LEO_MAX_APOGEE_KM

REGIMES = ("LEO", "MEO", "GEO", "HEO", "OTHER")


def classify_regime(mean_motion: float, eccentricity: float, apogee_km: float, perigee_km: float) -> str:
    if apogee_km <= LEO_MAX_APOGEE_KM:
        return "LEO"
    if 0.99 <= mean_motion <= 1.01 and eccentricity < 0.01:
        return "GEO"
    if eccentricity >= 0.25:
        return "HEO"
    if perigee_km > LEO_MAX_APOGEE_KM and apogee_km < GEO_ALTITUDE_KM - 200.0:
        return "MEO"
    return "OTHER"


REGIME_INFO = {
    "LEO": {"name": "Low Earth Orbit", "range_km": [0, 2000],
            "rule": "apogee altitude ≤ 2000 km"},
    "MEO": {"name": "Medium Earth Orbit", "range_km": [2000, 35586],
            "rule": "perigee > 2000 km and apogee < 35 586 km"},
    "GEO": {"name": "Geosynchronous", "range_km": [35586, 35986],
            "rule": "0.99 ≤ n ≤ 1.01 rev/day and e < 0.01"},
    "HEO": {"name": "Highly Elliptical Orbit", "range_km": None,
            "rule": "e ≥ 0.25 and not LEO"},
    "OTHER": {"name": "Other", "range_km": None, "rule": "none of the above"},
}
