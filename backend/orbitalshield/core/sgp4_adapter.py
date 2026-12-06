"""SGP4 propagation from OMM mean elements.

TLE/OMM elements are *mean* elements fitted by the 18th/19th Space Defense
Squadron for use with SGP4/SDP4 — they are not observations, and propagating
them with any other model gives wrong results. This module builds the
``sgp4`` library's Satrec (Vallado's reference C++ implementation, WGS-72,
improved mode 'i') directly from OMM fields, so 6-digit catalog numbers
(issued since July 2026, not representable in TLE) work too.

Propagation returns TEME positions (km) and velocities (km/s) and the SGP4
error code per sample (0 = ok; 1–6 = model failure such as decay).
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from math import pi

import numpy as np
from sgp4.api import WGS72, Satrec, SatrecArray

from .constants import MIN_PER_DAY, WGS72_RE_KM
from .timeutil import ensure_utc, jd_grid, to_jd

_EPOCH0 = datetime(1949, 12, 31, tzinfo=timezone.utc)
_NDOT_UNITS = 1036800.0 / pi       # rev/day^2 -> rad/min^2 (matches sgp4.omm)
_NDDOT_UNITS = 2985984000.0 / 2.0 / pi
_DEG = pi / 180.0

SGP4_ERRORS = {
    1: "mean eccentricity out of range",
    2: "mean motion below zero",
    3: "perturbed eccentricity out of range",
    4: "semi-latus rectum below zero",
    5: "epoch elements are sub-orbital",
    6: "satellite has decayed",
}


@dataclass(frozen=True)
class MeanElements:
    """OMM mean elements (CCSDS OMM keywords, SGP4 theory)."""

    norad_id: int
    epoch: datetime
    mean_motion: float          # rev/day (Kozai)
    eccentricity: float
    inclination: float          # deg
    raan: float                 # deg
    arg_of_pericenter: float    # deg
    mean_anomaly: float         # deg
    bstar: float = 0.0          # 1/earth radii
    mean_motion_dot: float = 0.0   # rev/day^2 (already divided by 2, as in TLE)
    mean_motion_ddot: float = 0.0  # rev/day^3 (already divided by 6)


def build_satrec(el: MeanElements) -> Satrec:
    sat = Satrec()
    epoch_days = (ensure_utc(el.epoch) - _EPOCH0).total_seconds() / 86400.0
    # The catalog number is only a label inside SGP4; values beyond the
    # Alpha-5 range (339999) are replaced with 0 so initialisation never fails.
    satnum = el.norad_id if el.norad_id <= 339999 else 0
    sat.sgp4init(
        WGS72, "i", satnum, epoch_days,
        el.bstar, el.mean_motion_dot / _NDOT_UNITS, el.mean_motion_ddot / _NDDOT_UNITS,
        el.eccentricity, el.arg_of_pericenter * _DEG, el.inclination * _DEG,
        el.mean_anomaly * _DEG, el.mean_motion / 720.0 * pi, el.raan * _DEG,
    )
    if sat.error:
        raise ValueError(f"SGP4 initialisation failed: {SGP4_ERRORS.get(sat.error, sat.error)}")
    return sat


def propagate(sat: Satrec, when: datetime):
    """Single instant. Returns (error_code, r_teme[3], v_teme[3])."""
    jd, fr = to_jd(when)
    e, r, v = sat.sgp4(jd, fr)
    return e, np.array(r), np.array(v)


def propagate_grid(sat: Satrec, start: datetime, total_s: float, step_s: float):
    """Uniform time grid for one object. Returns jd, fr, e, r (n,3), v (n,3)."""
    jd, fr = jd_grid(start, total_s, step_s)
    e, r, v = sat.sgp4_array(jd, fr)
    return jd, fr, e, r, v


def propagate_many(sats: list[Satrec], jd: np.ndarray, fr: np.ndarray):
    """Vectorised catalogue propagation: e (n_sat, n_t), r/v (n_sat, n_t, 3)."""
    arr = SatrecArray(sats)
    return arr.sgp4(np.asarray(jd), np.asarray(fr))


@dataclass(frozen=True)
class DerivedElements:
    semi_major_axis_km: float
    period_min: float
    apogee_alt_km: float
    perigee_alt_km: float


def derived_from_satrec(sat: Satrec) -> DerivedElements:
    """Quantities from SGP4's un-Kozai'd mean motion (WGS-72 spherical Earth).

    Altitudes are mean-element apogee/perigee heights above a 6378.135 km
    sphere — an approximation; the instantaneous geodetic altitude differs by
    up to ~20 km because of Earth's oblateness and short-period terms.
    """
    # The C++ wrapper's ``sat.no`` is the Kozai mean motion (as in the TLE); the
    # un-Kozai'd ("Brouwer") value SGP4 actually uses is xke / a^1.5.
    n_unkozai = sat.xke / sat.a ** 1.5  # rad/min
    period = 2.0 * pi / n_unkozai  # minutes
    return DerivedElements(
        semi_major_axis_km=sat.a * WGS72_RE_KM,
        period_min=period,
        apogee_alt_km=sat.alta * WGS72_RE_KM,
        perigee_alt_km=sat.altp * WGS72_RE_KM,
    )


def propagation_span_days(epoch: datetime, when: datetime) -> float:
    return (ensure_utc(when) - ensure_utc(epoch)).total_seconds() / 86400.0


def propagation_confidence(span_days: float, regime: str | None = None) -> dict:
    """Qualitative validity of an SGP4 prediction from element age.

    Typical TLE accuracy is ~1 km at epoch for LEO, growing by roughly
    1–3 km/day (Vallado & Cefola 2012; Flohrer et al. 2008). These bands are a
    communication aid, *not* an error estimate.
    """
    a = abs(span_days)
    leo = regime in (None, "LEO")
    bands = (1.0, 3.0, 7.0) if leo else (3.0, 10.0, 30.0)
    if a <= bands[0]:
        level = "nominal"
    elif a <= bands[1]:
        level = "degrading"
    elif a <= bands[2]:
        level = "low"
    else:
        level = "very-low"
    return {
        "propagation_span_days": round(span_days, 3),
        "level": level,
        "note": "Qualitative band from element age; SGP4 does not provide a formal uncertainty.",
    }


__all__ = [
    "MeanElements", "build_satrec", "propagate", "propagate_grid", "propagate_many",
    "derived_from_satrec", "DerivedElements", "SGP4_ERRORS", "propagation_confidence",
    "propagation_span_days", "MIN_PER_DAY",
]
