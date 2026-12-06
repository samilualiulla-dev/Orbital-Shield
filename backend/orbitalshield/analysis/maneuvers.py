"""Maneuver Detection System — candidate detection from element-set history.

Two independent indicators per consecutive element-set pair (k → k+1):

1. Semi-major-axis jump: Δa_k minus the object's typical Δa rate × Δt
   (drag decay is a slow, nearly steady trend). Its robust z-score
   z = (x − median) / (1.4826·MAD) against the object's own history.
2. Propagation residual: element set k propagated with SGP4 to the epoch of
   k+1 and compared with k+1. Large radial or in-track residuals relative to
   the object's typical residual indicate the orbit changed between fits.

An event is flagged when an indicator exceeds ``z_threshold`` (default 6)
AND a floor — 0.2 km for Δa; for residuals the larger of 2 km and 5× the
object's median residual (residual scales differ greatly between LEO, GEO
and HEO objects).
Every event carries the numbers that triggered it.

Interpretation: "Possible maneuver detected — requires verification."
Other causes include TLE fitting changes, cross-tagging, solar-storm drag
spikes, and data-processing artefacts.
"""
from __future__ import annotations

import numpy as np

from ..core.sgp4_adapter import MeanElements
from .uncertainty import tle_residuals

LABEL = "Possible maneuver detected — requires verification"
METHOD = "robust z-score on Δa (drag-detrended) and SGP4 propagation residuals between consecutive element sets"


def _robust_z(x: np.ndarray) -> np.ndarray:
    med = np.median(x)
    mad = 1.4826 * np.median(np.abs(x - med))
    mad = max(mad, 1e-9)
    return (x - med) / mad


def detect(norad_id: int, elsets_orm, z_threshold: float = 6.0, min_da_km: float = 0.2,
           min_resid_km: float = 2.0, min_resid_ratio: float = 5.0) -> list[dict]:
    """elsets_orm: ElementSet rows sorted by epoch. Returns candidate dicts."""
    if len(elsets_orm) < 5:
        return []
    a = np.array([e.semi_major_axis_km for e in elsets_orm])
    t = np.array([e.epoch.timestamp() for e in elsets_orm]) / 86400.0
    dt = np.diff(t)
    ok = dt > 1e-3
    da = np.diff(a)
    rate = np.where(ok, da / np.where(ok, dt, 1), 0.0)
    typical_rate = np.median(rate[ok]) if ok.any() else 0.0
    da_detr = da - typical_rate * dt
    z_da = _robust_z(da_detr)

    mels = [MeanElements(norad_id, e.epoch, e.mean_motion, e.eccentricity, e.inclination, e.raan,
                         e.arg_of_pericenter, e.mean_anomaly, e.bstar, e.mean_motion_dot, e.mean_motion_ddot)
            for e in elsets_orm]
    res = tle_residuals(mels, min_dt_days=0.01, max_dt_days=30.0)
    res_by_to = {r.epoch_to: r for r in res}
    tot = np.array([r.total_km for r in res]) if res else np.array([])
    z_res_map = {}
    resid_floor = max(min_resid_km, min_resid_ratio * float(np.median(tot))) if tot.size else min_resid_km
    if tot.size >= 4:
        zr = _robust_z(np.log1p(tot))
        z_res_map = {r.epoch_to: float(z) for r, z in zip(res, zr)}

    out = []
    for k in range(len(da)):
        e_to = elsets_orm[k + 1]
        key = e_to.epoch.isoformat()
        r = res_by_to.get(key)
        zr = z_res_map.get(key)
        trig = []
        if abs(z_da[k]) >= z_threshold and abs(da_detr[k]) >= min_da_km:
            trig.append(f"semi-major axis changed {da[k]:+.3f} km (drag-detrended {da_detr[k]:+.3f} km, z={z_da[k]:.1f})")
        if r is not None and zr is not None and zr >= z_threshold and r.total_km >= resid_floor:
            trig.append(f"propagation residual {r.total_km:.2f} km "
                        f"(R {r.ric_km[0]:+.2f}, I {r.ric_km[1]:+.2f}, C {r.ric_km[2]:+.2f} km; z={zr:.1f})")
        if not trig:
            continue
        di = e_to.inclination - elsets_orm[k].inclination
        out.append({
            "kind": "maneuver_candidate",
            "norad_id": norad_id,
            "event_time": e_to.epoch,
            "label": LABEL,
            "method": METHOD,
            "score": float(max(abs(z_da[k]), zr or 0.0)),
            "evidence": {
                "triggers": trig,
                "epoch_before": elsets_orm[k].epoch.isoformat(),
                "epoch_after": key,
                "delta_a_km": float(da[k]), "delta_a_detrended_km": float(da_detr[k]),
                "typical_da_rate_km_per_day": float(typical_rate),
                "delta_inclination_deg": float(di),
                "delta_eccentricity": float(e_to.eccentricity - elsets_orm[k].eccentricity),
                "residual_ric_km": list(r.ric_km) if r else None,
                "z_threshold": z_threshold, "residual_floor_km": resid_floor,
                "alternative_explanations": [
                    "TLE fit change or data-processing artefact",
                    "atmospheric drag spike during a geomagnetic storm",
                    "cross-tagging with a nearby object",
                ],
            },
            "fingerprint": f"mnv:{norad_id}:{key}",
        })
    return out
