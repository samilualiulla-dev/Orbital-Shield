"""Space debris & population statistics, environment map.

* Counts by object type (SATCAT), operational status and orbital regime.
* Altitude distribution of *time spent*: each orbit contributes to the
  altitude bins in proportion to the fraction of its period spent there
  (sampled uniformly in mean anomaly, solving Kepler's equation), so an
  eccentric orbit is not counted only at its mean altitude.
* Spatial density per altitude shell (objects / km³) = time-weighted count
  divided by shell volume — the quantity used in debris-environment studies.
* Environment map: 2-D histogram of time-weighted altitude × inclination.
* Historical on-orbit population per year from SATCAT launch/decay dates
  (only when SATCAT is loaded; otherwise reported unavailable).
"""
from __future__ import annotations

from collections import Counter

import numpy as np

from ..core.constants import WGS72_RE_KM

TYPES = ("PAYLOAD", "ROCKET BODY", "DEBRIS", "UNKNOWN")


def _kepler_E(M: np.ndarray, e: np.ndarray) -> np.ndarray:
    E = M.copy()
    for _ in range(8):
        E = E - (E - e * np.sin(E) - M) / (1 - e * np.cos(E))
    return E


def time_weighted_altitudes(a_km: np.ndarray, e: np.ndarray, samples: int = 48) -> np.ndarray:
    """(n, samples) altitudes above the WGS-72 sphere, uniform in mean anomaly."""
    M = np.linspace(0, 2 * np.pi, samples, endpoint=False)[None, :] * np.ones((len(a_km), 1))
    E = _kepler_E(M, e[:, None] * np.ones_like(M))
    r = a_km[:, None] * (1 - e[:, None] * np.cos(E))
    return r - WGS72_RE_KM


def altitude_density(a_km, e, groups, edges_km: np.ndarray) -> dict:
    alts = time_weighted_altitudes(np.asarray(a_km), np.asarray(e))
    w = 1.0 / alts.shape[1]
    centers = 0.5 * (edges_km[1:] + edges_km[:-1])
    r_in = WGS72_RE_KM + edges_km[:-1]
    r_out = WGS72_RE_KM + edges_km[1:]
    vol = 4.0 / 3.0 * np.pi * (r_out**3 - r_in**3)
    out = {"bin_center_km": centers.tolist(), "bin_edges_km": edges_km.tolist(), "series": {}}
    groups = np.asarray(groups)
    for g in sorted(set(groups.tolist())):
        sel = groups == g
        counts, _ = np.histogram(alts[sel].ravel(), bins=edges_km, weights=np.full(alts[sel].size, w))
        out["series"][g] = {"objects": counts.round(3).tolist(), "density_per_km3": (counts / vol).tolist()}
    return out


def environment_map(a_km, e, inc_deg, alt_edges: np.ndarray, inc_edges: np.ndarray) -> dict:
    alts = time_weighted_altitudes(np.asarray(a_km), np.asarray(e), samples=24)
    inc = np.repeat(np.asarray(inc_deg)[:, None], alts.shape[1], axis=1)
    H, _, _ = np.histogram2d(alts.ravel(), inc.ravel(), bins=[alt_edges, inc_edges],
                             weights=np.full(alts.size, 1.0 / alts.shape[1]))
    return {"alt_edges_km": alt_edges.tolist(), "inc_edges_deg": inc_edges.tolist(), "counts": H.round(3).tolist()}


def summarize(objects) -> dict:
    """objects: SpaceObject rows currently on orbit (have elements, not decayed)."""
    by_type = Counter((o.object_type or "UNSPECIFIED") for o in objects)
    by_regime = Counter((o.regime or "UNKNOWN") for o in objects)
    by_type_regime: dict[str, Counter] = {}
    for o in objects:
        by_type_regime.setdefault(o.regime or "UNKNOWN", Counter())[o.object_type or "UNSPECIFIED"] += 1
    payloads = [o for o in objects if o.object_type == "PAYLOAD"]
    status_known = [o for o in payloads if o.ops_status]
    active = sum(1 for o in status_known if o.ops_status in ("+", "P", "B", "S", "X"))
    rcs_known = [o for o in objects if o.rcs_size or o.rcs_m2 is not None]
    size = Counter()
    for o in rcs_known:
        if o.rcs_size:
            size[o.rcs_size.upper()] += 1
        elif o.rcs_m2 is not None:
            # Space-Track RCS_SIZE convention: SMALL < 0.1 m², MEDIUM 0.1–1 m², LARGE > 1 m²
            size["SMALL" if o.rcs_m2 < 0.1 else "MEDIUM" if o.rcs_m2 <= 1.0 else "LARGE"] += 1
    return {
        "tracked_on_orbit": len(objects),
        "by_type": dict(by_type),
        "by_regime": dict(by_regime),
        "by_regime_and_type": {k: dict(v) for k, v in by_type_regime.items()},
        "payload_status": {
            "known": len(status_known), "active": active, "inactive": len(status_known) - active,
            "unknown": len(payloads) - len(status_known),
        },
        "size_categories": {
            "available_for": len(rcs_known), "counts": dict(size),
            "note": ("Radar cross-section categories from SATCAT where published; objects without RCS data are "
                     "not assigned a size."),
        },
        "type_source": "SATCAT" if any(o.object_type for o in objects) else None,
    }


def history_from_satcat(objects, start_year: int = 1957, end_year: int | None = None) -> dict | None:
    """On-orbit counts per year (31 Dec) by type, from launch/decay dates."""
    rows = [o for o in objects if o.launch_date]
    if not rows:
        return None
    end_year = end_year or max(int(o.launch_date[:4]) for o in rows)
    years = list(range(start_year, end_year + 1))
    out = {t: [0] * len(years) for t in TYPES}
    for o in rows:
        t = o.object_type if o.object_type in TYPES else "UNKNOWN"
        ly = int(o.launch_date[:4])
        dy = int(o.decay_date[:4]) if o.decay_date else 10**6
        for k, y in enumerate(years):
            if ly <= y < dy:
                out[t][k] += 1
    return {"years": years, "by_type": out,
            "note": "Objects counted on orbit at year end from SATCAT launch/decay dates. Objects catalogued later "
                    "than their launch (e.g. debris) are counted from launch year, which is how SATCAT dates them."}
