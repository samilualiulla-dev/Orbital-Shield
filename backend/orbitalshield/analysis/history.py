"""Historical orbit analysis on stored element sets.

Every element set is a *fit*, so element-to-element differences contain
fitting noise. To separate real evolution from noise we report:
* the series of mean elements and derived quantities;
* a robust linear trend (Theil–Sen) per quantity with its 95% slope interval;
* the scatter of residuals around that trend (MAD-based σ) — changes smaller
  than ~3σ are not distinguishable from fitting differences.
"""
from __future__ import annotations

import numpy as np
from scipy.stats import theilslopes

QUANTITIES = {
    "perigee_km": "Perigee altitude (km)",
    "apogee_km": "Apogee altitude (km)",
    "semi_major_axis_km": "Semi-major axis (km)",
    "period_min": "Period (min)",
    "inclination": "Inclination (deg)",
    "eccentricity": "Eccentricity",
    "raan": "RAAN (deg)",
    "mean_motion": "Mean motion (rev/day)",
    "bstar": "B* drag term (1/ER)",
}


def robust_sigma(x: np.ndarray) -> float:
    med = np.median(x)
    return float(1.4826 * np.median(np.abs(x - med)))


def series(elsets) -> dict:
    """elsets: ORM ElementSet rows sorted by epoch."""
    t = [e.epoch.isoformat() for e in elsets]
    out = {"t": t}
    for q in QUANTITIES:
        out[q] = [getattr(e, q) for e in elsets]
    return out


def trends(elsets) -> dict:
    if len(elsets) < 3:
        return {}
    t0 = elsets[0].epoch
    days = np.array([(e.epoch - t0).total_seconds() / 86400.0 for e in elsets])
    out = {}
    for q, label in QUANTITIES.items():
        if q == "raan":
            continue  # nodal precession is secular and dominates; trend is not informative
        y = np.array([getattr(e, q) for e in elsets], dtype=float)
        if not np.isfinite(y).all() or np.ptp(days) <= 0:
            continue
        slope, intercept, lo, hi = theilslopes(y, days)
        resid = y - (intercept + slope * days)
        sig = robust_sigma(resid)
        out[q] = {
            "label": label, "slope_per_day": float(slope), "slope_ci95": [float(lo), float(hi)],
            "noise_sigma": sig, "span_days": float(np.ptp(days)),
            "net_change": float(slope * np.ptp(days)),
            "significant": bool(abs(slope * np.ptp(days)) > 3 * sig and not (lo <= 0 <= hi)),
        }
    return out


def compare_states(a, b) -> dict:
    """Element-wise comparison of two element sets."""
    keys = ["mean_motion", "eccentricity", "inclination", "raan", "arg_of_pericenter", "semi_major_axis_km",
            "period_min", "apogee_km", "perigee_km", "bstar"]
    return {k: {"a": getattr(a, k), "b": getattr(b, k), "delta": (getattr(b, k) or 0) - (getattr(a, k) or 0)}
            for k in keys} | {"dt_days": (b.epoch - a.epoch).total_seconds() / 86400.0}
