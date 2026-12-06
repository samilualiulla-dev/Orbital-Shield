"""Simple numerical propagators for the Simulation Lab.

These exist to *compare model assumptions* against SGP4 — they are not used
for any operational output:

* ``kepler``  — two-body only (point-mass Earth).
* ``j2``      — two-body + J2 oblateness.
* ``j2drag``  — two-body + J2 + cannonball drag in an exponential atmosphere
                (piecewise scale heights, Vallado Table 8-4, static, no
                solar activity). Ballistic coefficient Cd·A/m is a user input.

They integrate osculating Cartesian state with RK45 (scipy) in an inertial
frame. Starting from an SGP4 state means starting from an osculating vector
derived from mean elements — so even the 'j2' curve will drift away from SGP4
over time; that drift is itself an instructive result.
"""
from __future__ import annotations

import numpy as np
from scipy.integrate import solve_ivp

from .constants import J2, MU_EARTH_KM3_S2, OMEGA_EARTH_RAD_S, WGS84_A_KM

# (base altitude km, base density kg/m^3, scale height km) — Vallado (2013) Table 8-4
_ATMOS = [
    (0, 1.225, 7.249), (25, 3.899e-2, 6.349), (30, 1.774e-2, 6.682), (40, 3.972e-3, 7.554),
    (50, 1.057e-3, 8.382), (60, 3.206e-4, 7.714), (70, 8.770e-5, 6.549), (80, 1.905e-5, 5.799),
    (90, 3.396e-6, 5.382), (100, 5.297e-7, 5.877), (110, 9.661e-8, 7.263), (120, 2.438e-8, 9.473),
    (130, 8.484e-9, 12.636), (140, 3.845e-9, 16.149), (150, 2.070e-9, 22.523), (180, 5.464e-10, 29.740),
    (200, 2.789e-10, 37.105), (250, 7.248e-11, 45.546), (300, 2.418e-11, 53.628), (350, 9.518e-12, 53.298),
    (400, 3.725e-12, 58.515), (450, 1.585e-12, 60.828), (500, 6.967e-13, 63.822), (600, 1.454e-13, 71.835),
    (700, 3.614e-14, 88.667), (800, 1.170e-14, 124.64), (900, 5.245e-15, 181.05), (1000, 3.019e-15, 268.00),
]


def density_kg_m3(alt_km: float) -> float:
    if alt_km < 0:
        alt_km = 0.0
    base = _ATMOS[0]
    for row in _ATMOS:
        if alt_km >= row[0]:
            base = row
        else:
            break
    h0, rho0, H = base
    return rho0 * np.exp(-(alt_km - h0) / H)


def scale_height_km(alt_km: float) -> float:
    base = _ATMOS[0]
    for row in _ATMOS:
        if alt_km >= row[0]:
            base = row
    return base[2]


def _accel(t, y, model: str, bc_m2_kg: float):
    r = y[:3]
    v = y[3:]
    rn = np.linalg.norm(r)
    a = -MU_EARTH_KM3_S2 * r / rn**3
    if model in ("j2", "j2drag"):
        z2 = (r[2] / rn) ** 2
        k = 1.5 * J2 * MU_EARTH_KM3_S2 * WGS84_A_KM**2 / rn**5
        a = a + k * np.array([r[0] * (5 * z2 - 1), r[1] * (5 * z2 - 1), r[2] * (5 * z2 - 3)])
    if model == "j2drag" and bc_m2_kg > 0:
        alt = rn - WGS84_A_KM
        rho = density_kg_m3(alt)  # kg/m^3
        v_rel = v - np.cross([0.0, 0.0, OMEGA_EARTH_RAD_S], r)  # km/s
        vr = np.linalg.norm(v_rel)
        # a = -1/2 rho (CdA/m) |v| v ; convert km/s -> m/s and back to km/s^2
        a = a - 0.5 * rho * bc_m2_kg * (vr * 1000.0) * (v_rel * 1000.0) / 1000.0
    return np.concatenate([v, a])


def propagate_numerical(r0, v0, times_s: np.ndarray, model: str = "j2", bc_m2_kg: float = 0.0):
    """Integrate from (r0, v0) [km, km/s] at t=0 to each time in seconds.

    Returns r (n,3), v (n,3), and a flag for early termination (re-entry below 100 km).
    """
    if model not in ("kepler", "j2", "j2drag"):
        raise ValueError(f"unknown model {model}")

    def hit_ground(t, y, *_):
        return np.linalg.norm(y[:3]) - (WGS84_A_KM + 100.0)

    hit_ground.terminal = True
    sol = solve_ivp(_accel, (0.0, float(times_s[-1])), np.concatenate([r0, v0]),
                    t_eval=times_s, args=(model, bc_m2_kg), rtol=1e-10, atol=1e-9,
                    method="DOP853", events=hit_ground)
    n = len(times_s)
    r = np.full((n, 3), np.nan)
    v = np.full((n, 3), np.nan)
    m = sol.y.shape[1]
    r[:m] = sol.y[:3].T
    v[:m] = sol.y[3:].T
    return r, v, m < n


def osculating_elements(r, v) -> dict:
    """Classical osculating elements from an inertial state (two-body)."""
    r = np.asarray(r, float)
    v = np.asarray(v, float)
    mu = MU_EARTH_KM3_S2
    rn, vn = np.linalg.norm(r), np.linalg.norm(v)
    h = np.cross(r, v)
    hn = np.linalg.norm(h)
    e_vec = np.cross(v, h) / mu - r / rn
    e = np.linalg.norm(e_vec)
    energy = vn**2 / 2 - mu / rn
    a = -mu / (2 * energy) if abs(energy) > 1e-12 else np.inf
    inc = np.degrees(np.arccos(np.clip(h[2] / hn, -1, 1)))
    period_min = 2 * np.pi * np.sqrt(a**3 / mu) / 60.0 if a > 0 else np.nan
    return {
        "a_km": a, "e": e, "i_deg": inc, "period_min": period_min,
        "apogee_alt_km": a * (1 + e) - WGS84_A_KM if a > 0 else np.nan,
        "perigee_alt_km": a * (1 - e) - WGS84_A_KM if a > 0 else np.nan,
    }


def elements_to_state(a_km, e, i_deg, raan_deg, argp_deg, nu_deg):
    """Classical elements (true anomaly) → inertial state vector."""
    mu = MU_EARTH_KM3_S2
    i, O, w, nu = map(np.radians, (i_deg, raan_deg, argp_deg, nu_deg))
    p = a_km * (1 - e**2)
    r_pf = np.array([p * np.cos(nu) / (1 + e * np.cos(nu)), p * np.sin(nu) / (1 + e * np.cos(nu)), 0.0])
    v_pf = np.array([-np.sqrt(mu / p) * np.sin(nu), np.sqrt(mu / p) * (e + np.cos(nu)), 0.0])
    cO, sO, ci, si, cw, sw = np.cos(O), np.sin(O), np.cos(i), np.sin(i), np.cos(w), np.sin(w)
    Q = np.array([
        [cO * cw - sO * sw * ci, -cO * sw - sO * cw * ci, sO * si],
        [sO * cw + cO * sw * ci, -sO * sw + cO * cw * ci, -cO * si],
        [sw * si, cw * si, ci],
    ])
    return Q @ r_pf, Q @ v_pf
