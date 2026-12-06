"""Re-entry monitoring — approximate decay windows.

Model: circular-orbit decay through an exponential atmosphere,
    dh/dt = −r₀ · exp(−(h − h₀)/H),
integrated from the current mean altitude h₀ down to h_e = 120 km
(the conventional re-entry interface):
    t_life ≈ (H / r₀) · (1 − exp(−(h₀ − h_e)/H)),
with H the local density scale height (Vallado Table 8-4) and r₀ the current
decay rate of mean altitude, estimated two ways:

* trend  — robust (Theil–Sen) slope of mean altitude over recent element sets
           (preferred; needs ≥3 sets spanning ≥1.5 days);
* ndot   — from the TLE first derivative of mean motion of the latest set:
           da/dt = −(2/3)·a·ṅ/n, with ṅ = 2·MEAN_MOTION_DOT.

Uncertainty: atmospheric density at these altitudes is uncertain by roughly
±30–60 % (solar and geomagnetic activity), and the ballistic coefficient
changes with attitude, so the window is reported as [t/1.5, 1.5·t] around
the nominal — a heuristic band, not a confidence interval. Official
predictions (Space-Track TIP) supersede these estimates when available.
"""
from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np
from scipy.stats import theilslopes

from ..core.constants import WGS72_RE_KM
from ..core.numerical import scale_height_km

H_REENTRY_KM = 120.0
WINDOW_FACTOR = 1.5
METHOD_TREND = "exponential-atmosphere lifetime, decay rate from Theil–Sen trend of mean altitude"
METHOD_NDOT = "exponential-atmosphere lifetime, decay rate from TLE mean-motion derivative"


def lifetime_days(h0_km: float, rate_km_per_day: float) -> float | None:
    if rate_km_per_day <= 0 or h0_km <= H_REENTRY_KM:
        return 0.0 if h0_km <= H_REENTRY_KM else None
    H = scale_height_km(h0_km)
    return (H / rate_km_per_day) * (1.0 - np.exp(-(h0_km - H_REENTRY_KM) / H))


def estimate(elsets, now: datetime, min_rate_km_day: float = 0.01) -> dict | None:
    """elsets: ORM ElementSet rows sorted by epoch. Returns estimate dict or None."""
    if not elsets:
        return None
    last = elsets[-1]
    h_mean = last.semi_major_axis_km - WGS72_RE_KM
    rate = None
    method = None
    basis = {}
    recent = [e for e in elsets if (last.epoch - e.epoch).total_seconds() <= 10 * 86400]
    if len(recent) >= 3:
        days = np.array([(e.epoch - recent[0].epoch).total_seconds() / 86400 for e in recent])
        h = np.array([e.semi_major_axis_km - WGS72_RE_KM for e in recent])
        if np.ptp(days) >= 1.5:
            slope, _, lo, hi = theilslopes(h, days)
            if slope < 0:
                rate, method = -slope, METHOD_TREND
                basis = {"sets_used": len(recent), "span_days": float(np.ptp(days)),
                         "slope_km_per_day": float(slope), "slope_ci95": [float(lo), float(hi)]}
    if rate is None:
        n = last.mean_motion
        ndot = 2.0 * (last.mean_motion_dot or 0.0)  # rev/day²
        if n > 0 and ndot > 0:
            rate = (2.0 / 3.0) * last.semi_major_axis_km * ndot / n
            method = METHOD_NDOT
            basis = {"mean_motion_dot_field": last.mean_motion_dot, "ndot_rev_day2": ndot}
    if rate is None or rate < min_rate_km_day:
        return None
    t = lifetime_days(h_mean, rate)
    if t is None:
        return None
    base = last.epoch
    nominal = base + timedelta(days=t)
    if nominal < now - timedelta(days=1):
        # estimate already in the past: the object has probably re-entered; flag rather than predict
        status = "overdue — likely decayed; check SATCAT/TIP"
    else:
        status = "predicted"
    return {
        "basis_epoch": base,
        "mean_altitude_km": float(h_mean),
        "perigee_km": float(last.perigee_km),
        "apogee_km": float(last.apogee_km),
        "decay_rate_km_per_day": float(rate),
        "scale_height_km": float(scale_height_km(h_mean)),
        "lifetime_days": float(t),
        "nominal": nominal,
        "window_start": base + timedelta(days=t / WINDOW_FACTOR),
        "window_end": base + timedelta(days=t * WINDOW_FACTOR),
        "method": method,
        "status": status,
        "basis": basis,
        "uncertainty_note": ("Window [t/1.5, 1.5·t] reflects typical atmospheric-density and ballistic-coefficient "
                             "uncertainty; it is not a statistical confidence interval."),
    }
