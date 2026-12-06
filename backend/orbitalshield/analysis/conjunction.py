"""Conjunction screening and close-approach refinement.

Method (all-vs-all or primaries-vs-catalogue):

1. Propagate every object with SGP4 on a uniform grid (step Δt), vectorised in
   time blocks.
2. At each grid time build a KD-tree of positions and query pairs closer than
   the *query radius*  r_q = d_thr + m + v_max·Δt/2,  where d_thr is the
   reporting threshold, m a margin for curvature, and v_max = 16 km/s the
   largest possible relative speed in Earth orbit. Any pair whose true
   closest approach inside [t−Δt/2, t+Δt/2] is below d_thr must be inside
   r_q at t, so the grid cannot miss it.
3. For those pairs, estimate the in-step minimum with linear relative motion
   (Δr + Δv·τ). Pairs whose estimate is below d_thr + m are candidates.
4. Candidates are grouped per pair into encounters (gaps > 10 min split them)
   and refined with Brent's method on the exact SGP4 distance function to get
   the Time of Closest Approach (TCA), miss distance, relative velocity and
   the relative position in the primary's RIC frame.

The screening tier is a *distance-based screening classification*, not a
risk or collision probability: see ``classify``. Collision probability needs
covariance (see analysis/pc.py) and is reported separately.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

import numpy as np
from scipy.optimize import minimize_scalar
from scipy.spatial import cKDTree
from sgp4.api import Satrec

from ..core.frames import to_ric
from ..core.sgp4_adapter import propagate_many
from ..core.timeutil import ensure_utc, jd_grid, jd_to_datetime, to_jd

V_MAX_KM_S = 16.0
METHOD = "grid+KD-tree screening, linear in-step minimum, Brent TCA refinement (SGP4/WGS-72, TEME)"

DEFAULT_TIERS = {
    # Thresholds on miss distance (km); radial threshold escalates by one tier.
    "critical_km": 1.0,
    "high_km": 2.5,
    "moderate_km": 5.0,
    "radial_escalation_km": 0.25,
}


@dataclass
class ScreenObject:
    norad_id: int
    satrec: Satrec
    epoch: datetime
    elset_id: int | None = None
    regime: str | None = None


@dataclass
class Encounter:
    primary: int
    secondary: int
    tca: datetime
    miss_km: float
    rel_speed_km_s: float
    ric_km: tuple[float, float, float]
    r1: list[float]
    v1: list[float]
    r2: list[float]
    v2: list[float]
    coarse_min_km: float
    extra: dict = field(default_factory=dict)


def _state(sat: Satrec, t: datetime):
    jd, fr = to_jd(t)
    e, r, v = sat.sgp4(jd, fr)
    return e, np.array(r), np.array(v)


def refine_tca(a: Satrec, b: Satrec, t_guess: datetime, half_window_s: float) -> tuple[datetime, float] | None:
    """Brent minimisation of |r_a − r_b| around t_guess. Returns (tca, miss_km)."""
    t0 = ensure_utc(t_guess)

    def dist(dt_s: float) -> float:
        t = t0 + timedelta(seconds=float(dt_s))
        ea, ra, _ = _state(a, t)
        eb, rb, _ = _state(b, t)
        if ea or eb:
            return 1e12
        return float(np.linalg.norm(ra - rb))

    res = minimize_scalar(dist, bounds=(-half_window_s, half_window_s), method="bounded",
                          options={"xatol": 1e-3, "maxiter": 200})
    if not res.success or res.fun >= 1e11:
        return None
    return t0 + timedelta(seconds=float(res.x)), float(res.fun)


def encounter_geometry(a: Satrec, b: Satrec, tca: datetime, primary: int, secondary: int,
                       coarse_min: float) -> Encounter | None:
    ea, r1, v1 = _state(a, tca)
    eb, r2, v2 = _state(b, tca)
    if ea or eb:
        return None
    dr, dv = r2 - r1, v2 - v1
    ric = to_ric(dr, r1, v1)
    return Encounter(primary=primary, secondary=secondary, tca=tca, miss_km=float(np.linalg.norm(dr)),
                     rel_speed_km_s=float(np.linalg.norm(dv)), ric_km=tuple(float(x) for x in ric),
                     r1=r1.tolist(), v1=v1.tolist(), r2=r2.tolist(), v2=v2.tolist(), coarse_min_km=coarse_min)


def screen(objects: list[ScreenObject], start: datetime, hours: float, threshold_km: float = 10.0,
           step_s: float = 10.0, primaries: list[int] | None = None, block: int = 60,
           progress=None) -> tuple[list[Encounter], dict]:
    """Screen ``objects`` for approaches closer than ``threshold_km``.

    primaries: if given, only pairs involving at least one primary are kept.
    Returns (encounters, stats).
    """
    start = ensure_utc(start)
    n = len(objects)
    stats = {"objects": n, "steps": 0, "candidate_samples": 0, "candidate_pairs": 0,
             "refined": 0, "propagation_failures": 0, "method": METHOD,
             "query_radius_km": None}
    if n < 2:
        return [], stats
    margin = 2.0
    r_q = threshold_km + margin + V_MAX_KM_S * step_s / 2.0
    stats["query_radius_km"] = r_q
    sats = [o.satrec for o in objects]
    total_s = hours * 3600.0
    jd_all, fr_all = jd_grid(start, total_s, step_s)
    n_steps = len(jd_all)
    stats["steps"] = n_steps
    prim_mask = None
    if primaries:
        pset = set(primaries)
        prim_mask = np.array([o.norad_id in pset for o in objects])

    cand_i: list[np.ndarray] = []
    cand_j: list[np.ndarray] = []
    cand_t: list[np.ndarray] = []
    cand_d: list[np.ndarray] = []
    failed = np.zeros(n, dtype=bool)
    far = (np.arange(n, dtype=float)[:, None] * 1e4 + 1e8) * np.ones((1, 3))  # parking spots for failed objects

    for b0 in range(0, n_steps, block):
        jd = jd_all[b0:b0 + block]
        fr = fr_all[b0:b0 + block]
        e, r, v = propagate_many(sats, jd, fr)
        bad = (e != 0) | ~np.isfinite(r).all(axis=2)
        failed |= bad.any(axis=1)
        for k in range(len(jd)):
            pos = r[:, k, :].copy()
            badk = bad[:, k]
            if badk.any():
                pos[badk] = far[badk]
            tree = cKDTree(pos)
            pairs = tree.query_pairs(r_q, output_type="ndarray")
            if pairs.size == 0:
                continue
            i, j = pairs[:, 0], pairs[:, 1]
            if prim_mask is not None:
                keep = prim_mask[i] | prim_mask[j]
                i, j = i[keep], j[keep]
                if i.size == 0:
                    continue
            dr = r[j, k, :] - r[i, k, :]
            dv = v[j, k, :] - v[i, k, :]
            dv2 = np.einsum("ij,ij->i", dv, dv)
            tau = np.clip(-np.einsum("ij,ij->i", dr, dv) / np.maximum(dv2, 1e-12), -step_s / 2, step_s / 2)
            dmin = np.linalg.norm(dr + dv * tau[:, None], axis=1)
            sel = dmin < threshold_km + margin
            if sel.any():
                cand_i.append(i[sel])
                cand_j.append(j[sel])
                cand_t.append((b0 + k) * step_s + tau[sel])
                cand_d.append(dmin[sel])
        if progress:
            progress(min(1.0, (b0 + block) / n_steps) * 0.8)

    stats["propagation_failures"] = int(failed.sum())
    if not cand_i:
        return [], stats
    ci = np.concatenate(cand_i)
    cj = np.concatenate(cand_j)
    ct = np.concatenate(cand_t)
    cd = np.concatenate(cand_d)
    stats["candidate_samples"] = int(ci.size)

    # group per pair, split into encounters separated by >10 min, keep minimum sample
    order = np.lexsort((ct, cj, ci))
    ci, cj, ct, cd = ci[order], cj[order], ct[order], cd[order]
    groups: list[tuple[int, int, float, float]] = []
    s_idx = 0
    for k in range(1, ci.size + 1):
        if k == ci.size or ci[k] != ci[s_idx] or cj[k] != cj[s_idx] or ct[k] - ct[k - 1] > 600:
            seg = slice(s_idx, k)
            m = s_idx + int(np.argmin(cd[seg]))
            groups.append((int(ci[m]), int(cj[m]), float(ct[m]), float(cd[m])))
            s_idx = k
    stats["candidate_pairs"] = len({(g[0], g[1]) for g in groups})

    encounters: list[Encounter] = []
    for idx, (i, j, t_off, dcoarse) in enumerate(groups):
        a, b = objects[i], objects[j]
        # Primary = the object of interest if screening primaries, else lower NORAD id
        if prim_mask is not None and not prim_mask[i] and prim_mask[j]:
            a, b = b, a
        elif prim_mask is None and a.norad_id > b.norad_id:
            a, b = b, a
        guess = start + timedelta(seconds=t_off)
        ref = refine_tca(a.satrec, b.satrec, guess, half_window_s=max(step_s, 30.0))
        stats["refined"] += 1
        if ref is None:
            continue
        tca, miss = ref
        if miss > threshold_km:
            continue
        if not (start <= tca <= start + timedelta(hours=hours)):
            continue
        enc = encounter_geometry(a.satrec, b.satrec, tca, a.norad_id, b.norad_id, dcoarse)
        if enc:
            encounters.append(enc)
        if progress and idx % 20 == 0:
            progress(0.8 + 0.2 * idx / max(1, len(groups)))
    encounters.sort(key=lambda e: e.miss_km)
    return encounters, stats


def classify(miss_km: float, radial_km: float, tiers: dict | None = None) -> tuple[str, str]:
    """Distance-based screening tier with an explicit reason.

    CRITICAL / HIGH / MODERATE / LOW reflect *how much additional analysis an
    approach warrants*, given only the geometry. They are not collision
    probabilities: without covariance, a 500 m approach between well-tracked
    objects may be less concerning than a 3 km one between poorly tracked
    ones. A small radial separation escalates the tier by one step because
    radial position is the best-determined component of a TLE orbit and
    in-track errors dominate.
    """
    t = {**DEFAULT_TIERS, **(tiers or {})}
    levels = ["LOW", "MODERATE", "HIGH", "CRITICAL"]
    if miss_km < t["critical_km"]:
        lvl = 3
        reason = f"miss distance {miss_km:.3f} km < {t['critical_km']} km"
    elif miss_km < t["high_km"]:
        lvl = 2
        reason = f"miss distance {miss_km:.3f} km < {t['high_km']} km"
    elif miss_km < t["moderate_km"]:
        lvl = 1
        reason = f"miss distance {miss_km:.3f} km < {t['moderate_km']} km"
    else:
        lvl = 0
        reason = f"miss distance {miss_km:.3f} km within screening threshold"
    if abs(radial_km) < t["radial_escalation_km"] and lvl < 3:
        lvl += 1
        reason += f"; radial separation {abs(radial_km) * 1000:.0f} m < {t['radial_escalation_km'] * 1000:.0f} m (escalated)"
    return levels[lvl], reason


def data_confidence(span_a_days: float, span_b_days: float) -> str:
    worst = max(abs(span_a_days), abs(span_b_days))
    if worst <= 1.5:
        return "nominal"
    if worst <= 3.0:
        return "degrading"
    if worst <= 7.0:
        return "low"
    return "very-low"


def relative_distance_series(a: Satrec, b: Satrec, center: datetime, half_window_min: float = 30.0,
                             step_s: float = 10.0) -> dict:
    start = ensure_utc(center) - timedelta(minutes=half_window_min)
    jd, fr = jd_grid(start, 2 * half_window_min * 60, step_s)
    ea, ra, va = a.sgp4_array(jd, fr)
    eb, rb, vb = b.sgp4_array(jd, fr)
    d = np.linalg.norm(rb - ra, axis=1)
    d[(ea != 0) | (eb != 0)] = np.nan
    times = [jd_to_datetime(j, f).isoformat() for j, f in zip(jd, fr)]
    return {"t": times, "distance_km": [None if not np.isfinite(x) else round(float(x), 4) for x in d],
            "step_s": step_s}
