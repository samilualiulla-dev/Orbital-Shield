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
        # Fitting noise from consecutive differences: insensitive to slow curvature
        # (accelerating decay) and, through the MAD, to isolated steps.
        d = np.diff(resid)
        sig = robust_sigma(d) / np.sqrt(2.0) if len(d) >= 4 else robust_sigma(resid)
        trend_net = float(slope * np.ptp(days))
        # Theil-Sen ignores isolated steps, so the end-to-end change is reported
        # separately (median of the first/last three sets, robust to single outliers).
        k = min(3, len(y) // 3) or 1
        observed = float(np.median(y[-k:]) - np.median(y[:k]))
        departure = observed - trend_net
        max_jump = float(np.max(np.abs(d))) if len(d) else 0.0
        significant = bool(abs(trend_net) > 3 * sig and not (lo <= 0 <= hi))
        # A step: one interval carries most of what the linear trend does not explain.
        step = bool(abs(departure) > 5 * sig and max_jump > 6 * sig and max_jump > 0.5 * abs(departure))
        # Rate change: Theil-Sen slopes of the two halves differ beyond their
        # confidence intervals and by more than half (e.g. accelerating decay).
        nonlinear = False
        m = len(y) // 2
        if not step and m >= 4 and abs(observed) > 5 * sig:
            s1, _, l1, h1 = theilslopes(y[:m], days[:m])
            s2, _, l2, h2 = theilslopes(y[m:], days[m:])
            ci = (h1 - l1) / 2 + (h2 - l2) / 2
            nonlinear = bool(abs(s2 - s1) > ci and abs(s2 - s1) > 0.5 * max(abs(s1), abs(s2)))
        assessment = ("step change" if step else "rate change" if nonlinear
                      else "gradual trend" if significant else "within fitting noise")
        out[q] = {
            "label": label, "slope_per_day": float(slope), "slope_ci95": [float(lo), float(hi)],
            "noise_sigma": float(sig), "span_days": float(np.ptp(days)),
            "net_change": trend_net, "observed_change": observed,
            "significant": significant, "step_change": step, "nonlinear": nonlinear,
            "assessment": assessment,
        }
    return out


def compare_states(a, b) -> dict:
    """Element-wise comparison of two element sets."""
    keys = ["mean_motion", "eccentricity", "inclination", "raan", "arg_of_pericenter", "semi_major_axis_km",
            "period_min", "apogee_km", "perigee_km", "bstar"]
    return {k: {"a": getattr(a, k), "b": getattr(b, k), "delta": (getattr(b, k) or 0) - (getattr(a, k) or 0)}
            for k in keys} | {"dt_days": (b.epoch - a.epoch).total_seconds() / 86400.0}
