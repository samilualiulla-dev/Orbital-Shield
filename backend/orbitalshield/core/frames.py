"""Coordinate frames.

SGP4 outputs position/velocity in TEME (True Equator, Mean Equinox) — a
quasi-inertial frame. Earth-fixed analysis (latitude/longitude, ground tracks,
maps) needs ITRF. The chain used here is the one documented by Vallado et al.
(2006), "Revisiting Spacetrack Report #3", AIAA 2006-6753:

    TEME --(rotate by GMST82 about z)--> PEF --(polar motion W^T)--> ITRF

GMST is the IAU-1982 expression evaluated at UT1. Polar motion (xp, yp) and
dUT1 come from Earth Orientation Parameters if loaded, otherwise zero. The
velocity transform includes the ω × r term for Earth rotation.

Also provided: WGS-84 geodetic conversion and the RIC (radial / in-track /
cross-track) local orbital frame used for conjunction geometry.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .constants import ARCSEC_TO_RAD, OMEGA_EARTH_RAD_S, SEC_PER_DAY, WGS84_A_KM, WGS84_E2


@dataclass(frozen=True)
class EOP:
    """Earth orientation parameters for one instant. Zero = not available."""

    dut1_s: float = 0.0
    xp_arcsec: float = 0.0
    yp_arcsec: float = 0.0
    lod_s: float = 0.0
    available: bool = False


NO_EOP = EOP()


def gmst82(jd_ut1: np.ndarray | float, fr_ut1: np.ndarray | float = 0.0) -> np.ndarray:
    """Greenwich Mean Sidereal Time, IAU-1982 model (radians, 0..2π)."""
    jd_ut1 = np.asarray(jd_ut1, dtype=float)
    fr_ut1 = np.asarray(fr_ut1, dtype=float)
    t = ((jd_ut1 - 2451545.0) + fr_ut1) / 36525.0
    gmst_s = (67310.54841 + (876600.0 * 3600.0 + 8640184.812866) * t
              + 0.093104 * t * t - 6.2e-6 * t * t * t)
    gmst = (gmst_s % SEC_PER_DAY) / SEC_PER_DAY * 2.0 * np.pi
    return np.mod(gmst, 2.0 * np.pi)


def _rot3(theta: np.ndarray) -> np.ndarray:
    """Frame rotation about z by theta: shape (..., 3, 3)."""
    c, s = np.cos(theta), np.sin(theta)
    z, o = np.zeros_like(c), np.ones_like(c)
    return np.stack([np.stack([c, s, z], -1), np.stack([-s, c, z], -1), np.stack([z, z, o], -1)], -2)


def _polar_motion_W(xp: float, yp: float) -> np.ndarray:
    """ITRF → PEF matrix W (Vallado's polarm, IAU-76/FK5 form)."""
    cx, sx = np.cos(xp), np.sin(xp)
    cy, sy = np.cos(yp), np.sin(yp)
    return np.array([[cx, 0.0, -sx],
                     [sx * sy, cy, cx * sy],
                     [sx * cy, -sy, cx * cy]])


def teme_to_ecef(r_teme: np.ndarray, v_teme: np.ndarray | None, jd_utc, fr_utc, eop: EOP = NO_EOP):
    """Transform TEME → ITRF (ECEF).

    r_teme: (..., 3) km, v_teme: (..., 3) km/s or None.
    jd_utc/fr_utc: Julian date parts in UTC broadcastable to r_teme[..., 0].
    Returns (r_ecef, v_ecef or None).
    """
    r_teme = np.asarray(r_teme, dtype=float)
    fr_ut1 = np.asarray(fr_utc, dtype=float) + eop.dut1_s / SEC_PER_DAY
    theta = gmst82(jd_utc, fr_ut1)
    R = _rot3(theta)  # TEME -> PEF
    r_pef = np.einsum("...ij,...j->...i", R, r_teme)
    W = _polar_motion_W(eop.xp_arcsec * ARCSEC_TO_RAD, eop.yp_arcsec * ARCSEC_TO_RAD)
    r_ecef = np.einsum("ij,...j->...i", W.T, r_pef)
    if v_teme is None:
        return r_ecef, None
    omega = OMEGA_EARTH_RAD_S * (1.0 - eop.lod_s / SEC_PER_DAY)
    v_pef = np.einsum("...ij,...j->...i", R, np.asarray(v_teme, dtype=float))
    w = np.array([0.0, 0.0, omega])
    v_pef = v_pef - np.cross(w, r_pef)
    v_ecef = np.einsum("ij,...j->...i", W.T, v_pef)
    return r_ecef, v_ecef


def ecef_to_geodetic(r_ecef: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """ECEF (km) → WGS-84 geodetic latitude (deg), longitude (deg), height (km).

    Iterative solution (converges to < 1 mm in 5 iterations for orbital radii).
    """
    r = np.asarray(r_ecef, dtype=float)
    x, y, z = r[..., 0], r[..., 1], r[..., 2]
    lon = np.arctan2(y, x)
    p = np.hypot(x, y)
    lat = np.arctan2(z, p * (1.0 - WGS84_E2))
    h = np.zeros_like(p)
    for _ in range(6):
        sin_lat = np.sin(lat)
        n = WGS84_A_KM / np.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
        h = p / np.maximum(np.cos(lat), 1e-12) - n
        lat = np.arctan2(z, p * (1.0 - WGS84_E2 * n / (n + h)))
    return np.degrees(lat), np.degrees(lon), h


def geodetic_to_ecef(lat_deg, lon_deg, h_km) -> np.ndarray:
    lat, lon = np.radians(lat_deg), np.radians(lon_deg)
    n = WGS84_A_KM / np.sqrt(1.0 - WGS84_E2 * np.sin(lat) ** 2)
    return np.stack([(n + h_km) * np.cos(lat) * np.cos(lon),
                     (n + h_km) * np.cos(lat) * np.sin(lon),
                     (n * (1.0 - WGS84_E2) + h_km) * np.sin(lat)], -1)


def ric_basis(r: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Rows are unit vectors R (radial), I (in-track), C (cross-track)."""
    r = np.asarray(r, float)
    v = np.asarray(v, float)
    rhat = r / np.linalg.norm(r)
    h = np.cross(r, v)
    chat = h / np.linalg.norm(h)
    ihat = np.cross(chat, rhat)
    return np.vstack([rhat, ihat, chat])


def to_ric(delta: np.ndarray, r_ref: np.ndarray, v_ref: np.ndarray) -> np.ndarray:
    """Express an inertial vector in the RIC frame of the reference orbit."""
    return ric_basis(r_ref, v_ref) @ np.asarray(delta, float)
