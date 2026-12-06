"""Simulation Lab — controlled experiments, clearly separated from operations.

Every result returned here carries ``"nature": "simulation"`` and states the
model, its assumptions and the input object (real element set or synthetic).

Experiments:
* model comparison — SGP4 versus numerical two-body / J2 / J2+drag starting
  from the same initial state; shows how model assumptions change results.
* impulsive manoeuvre — apply Δv (radial, in-track, cross-track) at a chosen
  time and compare with the unperturbed trajectory (numerical J2 model).
* relative motion — distance between two objects over time (SGP4).
"""
from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np

from ..core.frames import ecef_to_geodetic, ric_basis, teme_to_ecef
from ..core.numerical import osculating_elements, propagate_numerical
from ..core.sgp4_adapter import MeanElements, build_satrec
from ..core.timeutil import ensure_utc, jd_grid, jd_to_datetime

MODEL_INFO = {
    "sgp4": "SGP4/SDP4 analytical theory (the model TLE elements are fitted for)",
    "kepler": "two-body point-mass Earth — no perturbations",
    "j2": "two-body + J2 oblateness (numerical, DOP853)",
    "j2drag": "two-body + J2 + cannonball drag, static exponential atmosphere (numerical)",
}


def _series_from_states(r_teme, v_teme, jd, fr):
    r_ecef, _ = teme_to_ecef(r_teme, None, jd, fr)
    _, _, h = ecef_to_geodetic(r_ecef)
    osc = [osculating_elements(r, v) if np.isfinite(r).all() else None for r, v in zip(r_teme, v_teme)]
    return {
        "altitude_km": [None if not np.isfinite(x) else round(float(x), 4) for x in h],
        "osc_semi_major_axis_km": [None if o is None else round(o["a_km"], 4) for o in osc],
        "osc_period_min": [None if o is None else round(o["period_min"], 5) for o in osc],
        "osc_eccentricity": [None if o is None else round(o["e"], 7) for o in osc],
    }


def compare_models(el: MeanElements, start: datetime, hours: float, step_s: float, models: list[str],
                   bc_m2_kg: float = 0.01) -> dict:
    start = ensure_utc(start)
    sat = build_satrec(el)
    total = hours * 3600.0
    jd, fr = jd_grid(start, total, step_s)
    e, r, v = sat.sgp4_array(jd, fr)
    r = np.where((e != 0)[:, None], np.nan, r)
    v = np.where((e != 0)[:, None], np.nan, v)
    times = [jd_to_datetime(a, b).isoformat() for a, b in zip(jd, fr)]
    t_s = np.arange(len(jd)) * step_s
    out = {"t": times, "nature": "simulation", "models": {}, "input_epoch": el.epoch.isoformat(),
           "propagation_start": start.isoformat()}
    out["models"]["sgp4"] = {**_series_from_states(r, v, jd, fr), "description": MODEL_INFO["sgp4"]}
    if not np.isfinite(r[0]).all():
        out["error"] = "SGP4 could not propagate the object at the start time"
        return out
    for m in models:
        if m == "sgp4":
            continue
        rn, vn, stopped = propagate_numerical(r[0], v[0], t_s, m, bc_m2_kg if m == "j2drag" else 0.0)
        ser = _series_from_states(rn, vn, jd, fr)
        diff = np.linalg.norm(rn - r, axis=1)
        ser["position_difference_vs_sgp4_km"] = [None if not np.isfinite(x) else round(float(x), 4) for x in diff]
        ser["description"] = MODEL_INFO[m]
        ser["terminated_early"] = bool(stopped)
        out["models"][m] = ser
    out["assumptions"] = [
        "Numerical models start from the SGP4 state at the start time (osculating), so differences include the "
        "mean-to-osculating mismatch, not only physics.",
        "Drag model uses a static exponential atmosphere; real density varies with solar activity by large factors.",
        f"Ballistic coefficient Cd·A/m = {bc_m2_kg} m²/kg (j2drag only).",
    ]
    return out


def maneuver_scenario(el: MeanElements, start: datetime, hours: float, step_s: float, burn_after_min: float,
                      dv_ric_m_s: tuple[float, float, float]) -> dict:
    start = ensure_utc(start)
    sat = build_satrec(el)
    jd, fr = jd_grid(start, hours * 3600.0, step_s)
    e, r, v = sat.sgp4_array(jd, fr)
    if e[0] != 0:
        return {"error": "SGP4 could not propagate the object at the start time", "nature": "simulation"}
    t_s = np.arange(len(jd)) * step_s
    base_r, base_v, _ = propagate_numerical(r[0], v[0], t_s, "j2")
    k = int(np.clip(round(burn_after_min * 60 / step_s), 1, len(t_s) - 2))
    rb, vb = base_r[k], base_v[k]
    dv = ric_basis(rb, vb).T @ (np.array(dv_ric_m_s) / 1000.0)
    after_r, after_v, _ = propagate_numerical(rb, vb + dv, t_s[k:] - t_s[k], "j2")
    man_r = np.vstack([base_r[:k], after_r])
    man_v = np.vstack([base_v[:k], after_v])
    base = _series_from_states(base_r, base_v, jd, fr)
    man = _series_from_states(man_r, man_v, jd, fr)
    sep = np.linalg.norm(man_r - base_r, axis=1)
    rel_ric = np.array([ric_basis(b, bv) @ (m - b) for b, bv, m in zip(base_r, base_v, man_r)])
    return {
        "nature": "simulation", "model": MODEL_INFO["j2"],
        "t": [jd_to_datetime(a, b).isoformat() for a, b in zip(jd, fr)],
        "burn_time": jd_to_datetime(jd[k], fr[k]).isoformat(), "dv_ric_m_s": list(dv_ric_m_s),
        "dv_magnitude_m_s": float(np.linalg.norm(dv_ric_m_s)),
        "baseline": base, "maneuvered": man,
        "separation_km": [round(float(x), 4) for x in sep],
        "relative_ric_km": rel_ric.round(4).tolist(),
        "assumptions": ["Impulsive burn (instantaneous Δv).", "Numerical two-body + J2 model, no drag.",
                        "Hypothetical scenario — not a prediction of any real spacecraft's behaviour."],
    }


def relative_motion(el_a: MeanElements, el_b: MeanElements, start: datetime, hours: float, step_s: float) -> dict:
    start = ensure_utc(start)
    a, b = build_satrec(el_a), build_satrec(el_b)
    jd, fr = jd_grid(start, hours * 3600.0, step_s)
    ea, ra, va = a.sgp4_array(jd, fr)
    eb, rb, vb = b.sgp4_array(jd, fr)
    bad = (ea != 0) | (eb != 0)
    d = np.linalg.norm(rb - ra, axis=1)
    d[bad] = np.nan
    i_min = int(np.nanargmin(d)) if np.isfinite(d).any() else None
    return {
        "nature": "simulation", "model": MODEL_INFO["sgp4"],
        "t": [jd_to_datetime(x, y).isoformat() for x, y in zip(jd, fr)],
        "distance_km": [None if not np.isfinite(x) else round(float(x), 3) for x in d],
        "min_distance_km": None if i_min is None else float(d[i_min]),
        "min_time": None if i_min is None else jd_to_datetime(jd[i_min], fr[i_min]).isoformat(),
        "note": "Sampled distance; the true minimum between samples can be smaller. Use Conjunction Analysis for "
                "refined TCA.",
    }


def synthetic_elements(spec: dict, epoch: datetime) -> MeanElements:
    """Build mean elements for a user-defined synthetic object (labelled SYNTHETIC)."""
    from ..ingestion.synthetic import n_from_alt
    alt = float(spec.get("altitude_km", 500.0))
    n = float(spec["mean_motion"]) if spec.get("mean_motion") else n_from_alt(alt)
    return MeanElements(0, ensure_utc(epoch), n, float(spec.get("eccentricity", 0.0005)),
                        float(spec.get("inclination", 51.6)), float(spec.get("raan", 0.0)),
                        float(spec.get("arg_of_pericenter", 0.0)), float(spec.get("mean_anomaly", 0.0)),
                        float(spec.get("bstar", 1e-4)), 0.0, 0.0)


__all__ = ["compare_models", "maneuver_scenario", "relative_motion", "synthetic_elements", "MODEL_INFO",
           "timedelta"]
