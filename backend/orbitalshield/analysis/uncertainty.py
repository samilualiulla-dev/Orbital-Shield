"""TLE-consistency residuals and an *experimental* covariance estimate.

Public TLEs come without covariance. A widely used way to characterise their
error (e.g. Flohrer et al. 2008; Osweiler 2006) is to propagate an element
set forward to the epoch of the next one and compare: the difference is a
lower-bound sample of the prediction error after Δt.

This module:
1. computes those residuals in the RIC frame of the newer element set,
2. fits a simple per-object growth model per axis, σ(Δt) = sqrt(σ0² + (k·Δt)²),
   where σ0 is a floor and k the RMS residual growth per day,
3. exposes it as a diagonal RIC covariance at a requested propagation span.

Limitations, stated wherever the estimate is used:
* residuals mix prediction error with the newer TLE's own fit error;
* manoeuvres inflate residuals (detected ones are excluded);
* a diagonal RIC model ignores correlations; growth is not linear in reality.
Pc computed from this covariance is labelled "experimental" and must not be
used for operational decisions.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from ..core.frames import to_ric
from ..core.sgp4_adapter import MeanElements, build_satrec
from ..core.timeutil import to_jd

FLOOR_KM = np.array([0.1, 0.5, 0.1])  # radial, in-track, cross-track
MIN_SAMPLES = 5
METHOD = "TLE-to-TLE consistency residuals, σ(Δt)=√(σ0²+(kΔt)²) per RIC axis"


@dataclass
class Residual:
    epoch_from: str
    epoch_to: str
    dt_days: float
    ric_km: tuple[float, float, float]
    total_km: float


def tle_residuals(elsets: list[MeanElements], min_dt_days: float = 0.1, max_dt_days: float = 10.0) -> list[Residual]:
    """elsets must be sorted by epoch (oldest first)."""
    out: list[Residual] = []
    for a, b in zip(elsets[:-1], elsets[1:]):
        dt = (b.epoch - a.epoch).total_seconds() / 86400.0
        if not (min_dt_days <= dt <= max_dt_days):
            continue
        try:
            sa, sb = build_satrec(a), build_satrec(b)
        except ValueError:
            continue
        jd, fr = to_jd(b.epoch)
        ea, ra, _ = sa.sgp4(jd, fr)
        eb, rb, vb = sb.sgp4(jd, fr)
        if ea or eb:
            continue
        ra, rb, vb = np.array(ra), np.array(rb), np.array(vb)
        ric = to_ric(ra - rb, rb, vb)
        out.append(Residual(a.epoch.isoformat(), b.epoch.isoformat(), dt, tuple(float(x) for x in ric),
                            float(np.linalg.norm(ra - rb))))
    return out


@dataclass
class GrowthModel:
    k_km_per_day: np.ndarray   # per RIC axis
    sigma0_km: np.ndarray
    samples: int

    def sigma(self, span_days: float) -> np.ndarray:
        return np.sqrt(self.sigma0_km**2 + (self.k_km_per_day * abs(span_days)) ** 2)

    def cov_ric_km2(self, span_days: float) -> np.ndarray:
        return np.diag(self.sigma(span_days) ** 2)

    def as_dict(self) -> dict:
        return {"k_km_per_day": self.k_km_per_day.round(4).tolist(), "sigma0_km": self.sigma0_km.tolist(),
                "samples": self.samples, "method": METHOD}


def fit_growth(residuals: list[Residual], exclude_epochs: set[str] | None = None) -> GrowthModel | None:
    rs = [r for r in residuals if not exclude_epochs or r.epoch_to not in exclude_epochs]
    if len(rs) < MIN_SAMPLES:
        return None
    rates = np.array([np.abs(r.ric_km) / max(r.dt_days, 1e-3) for r in rs])
    # robust RMS: drop the top 10% before RMS to limit undetected manoeuvres
    cut = np.quantile(np.linalg.norm(rates, axis=1), 0.9)
    keep = np.linalg.norm(rates, axis=1) <= cut
    k = np.sqrt(np.mean(rates[keep] ** 2, axis=0))
    return GrowthModel(k_km_per_day=k, sigma0_km=FLOOR_KM.copy(), samples=len(rs))
