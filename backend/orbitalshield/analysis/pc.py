"""Probability of collision (Pc) — 2-D short-encounter model.

Implements the standard short-term encounter formulation (Foster & Estes 1992;
Chan 2008; Alfano 2005): at TCA the relative motion is assumed rectilinear,
position uncertainties of both objects are Gaussian and uncorrelated, so the
combined covariance C = C1 + C2 is projected onto the encounter (B-) plane
perpendicular to the relative velocity, and Pc is the integral of the 2-D
normal density over a disk of radius HBR (combined hard-body radius) centred
on the origin, with the density centred at the miss vector.

    Pc = ∬_{|x| ≤ HBR} N(x; μ, Σ_2D) dx

Integration: polar Gauss–Legendre quadrature (radial × angular), accurate to
<1e-6 relative for the regimes of interest. Validated against the closed form
for zero miss and isotropic covariance: Pc = 1 − exp(−HBR² / 2σ²).

*Pc is only computed when covariance is supplied* — from a CCSDS CDM, or the
explicitly labelled experimental TLE-consistency estimate (analysis/uncertainty.py).
"""
from __future__ import annotations

import numpy as np

_GL_R = np.polynomial.legendre.leggauss(48)
_GL_T = np.polynomial.legendre.leggauss(96)


def encounter_plane(r_rel: np.ndarray, v_rel: np.ndarray) -> np.ndarray:
    """Rows: x̂ (in-plane, along miss), ẑ (in-plane, normal to orbit pair)."""
    y = v_rel / np.linalg.norm(v_rel)
    z = np.cross(r_rel, v_rel)
    zn = np.linalg.norm(z)
    if zn < 1e-12:  # degenerate: miss vector parallel to velocity
        z = np.cross(y, [1.0, 0.0, 0.0])
        if np.linalg.norm(z) < 1e-6:
            z = np.cross(y, [0.0, 1.0, 0.0])
        zn = np.linalg.norm(z)
    z = z / zn
    x = np.cross(y, z)
    return np.vstack([x, z])


def pc_2d(miss_2d: np.ndarray, cov_2d: np.ndarray, hbr: float) -> float:
    """Integrate N(μ=miss_2d, Σ=cov_2d) over a disk of radius hbr at the origin."""
    cov_2d = np.asarray(cov_2d, float)
    det = np.linalg.det(cov_2d)
    if det <= 0:
        raise ValueError("2-D covariance is not positive definite")
    inv = np.linalg.inv(cov_2d)
    norm = 1.0 / (2 * np.pi * np.sqrt(det))
    xr, wr = _GL_R
    xt, wt = _GL_T
    rho = (xr + 1) * hbr / 2
    th = (xt + 1) * np.pi
    R, T = np.meshgrid(rho, th, indexing="ij")
    px = R * np.cos(T) - miss_2d[0]
    pz = R * np.sin(T) - miss_2d[1]
    q = inv[0, 0] * px * px + 2 * inv[0, 1] * px * pz + inv[1, 1] * pz * pz
    f = norm * np.exp(-0.5 * q) * R
    return float(np.einsum("i,j,ij->", wr * hbr / 2, wt * np.pi, f))


def pc_from_states(r1, v1, C1, r2, v2, C2, hbr_km: float) -> dict:
    """Pc from TCA states (km, km/s) and 3x3 position covariances (km²) in the
    same inertial frame."""
    r_rel = np.asarray(r2, float) - np.asarray(r1, float)
    v_rel = np.asarray(v2, float) - np.asarray(v1, float)
    B = encounter_plane(r_rel, v_rel)
    C = np.asarray(C1, float) + np.asarray(C2, float)
    C2d = B @ C @ B.T
    miss2d = B @ r_rel
    pc = pc_2d(miss2d, C2d, hbr_km)
    sig = np.sqrt(np.linalg.eigvalsh(C2d))
    return {
        "pc": pc,
        "miss_2d_km": miss2d.tolist(),
        "cov_2d_km2": C2d.tolist(),
        "sigma_major_km": float(sig.max()),
        "sigma_minor_km": float(sig.min()),
        "hbr_km": hbr_km,
        "method": "2-D short-encounter (Foster/Chan), polar Gauss–Legendre quadrature",
        "assumptions": [
            "rectilinear relative motion during the encounter",
            "Gaussian, uncorrelated position errors; velocity uncertainty neglected",
            "spherical combined hard body",
        ],
    }


def ric_cov_to_inertial(cov_ric: np.ndarray, r: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Rotate a 3x3 covariance expressed in RIC/RTN of (r, v) into the inertial frame."""
    from ..core.frames import ric_basis
    M = ric_basis(r, v).T  # columns are R, I, C unit vectors
    return M @ np.asarray(cov_ric, float) @ M.T


def max_pc(miss_km: float, hbr_km: float) -> dict:
    """Upper bound of Pc over all covariance *sizes* for a given miss distance
    (Alfano 2005, isotropic 2-D case): Pc_max ≈ HBR²/(e·miss²) for miss ≫ HBR.
    Reported only as context — it is a worst case, not an estimate."""
    if miss_km <= hbr_km:
        return {"pc_max": 1.0, "note": "miss distance within the hard-body radius"}
    return {"pc_max": float(hbr_km**2 / (np.e * miss_km**2)),
            "note": "Worst-case Pc over all isotropic covariance sizes (Alfano 2005); not a probability estimate."}
