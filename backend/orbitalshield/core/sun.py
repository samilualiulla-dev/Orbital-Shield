"""Low-precision solar position (Astronomical Almanac, ~0.01° accuracy 1950–2050).

Used for lighting the 3D Earth and for a simple eclipse check (cylindrical
shadow). Returns a unit vector in the mean-of-date equatorial frame, which is
within ~0.01° of TEME — negligible for these purposes.
"""
from __future__ import annotations

import numpy as np


def sun_direction(jd: float, fr: float = 0.0) -> np.ndarray:
    n = (jd - 2451545.0) + fr
    L = np.radians((280.460 + 0.9856474 * n) % 360.0)
    g = np.radians((357.528 + 0.9856003 * n) % 360.0)
    lam = L + np.radians(1.915) * np.sin(g) + np.radians(0.020) * np.sin(2 * g)
    eps = np.radians(23.439 - 4.0e-7 * n)
    v = np.array([np.cos(lam), np.cos(eps) * np.sin(lam), np.sin(eps) * np.sin(lam)])
    return v / np.linalg.norm(v)


def in_earth_shadow(r_km: np.ndarray, sun_dir: np.ndarray, re_km: float = 6378.137) -> np.ndarray:
    """Cylindrical shadow model: True when the object is behind Earth."""
    r = np.atleast_2d(r_km)
    along = r @ sun_dir
    perp = np.linalg.norm(r - np.outer(along, sun_dir), axis=1)
    return (along < 0) & (perp < re_km)
