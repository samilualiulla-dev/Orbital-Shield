"""Orbital anomaly detection (statistical, explainable).

Per object (needs ≥ 6 element sets):
* inclination step   — |Δi| robust z ≥ threshold and |Δi| ≥ 0.005°.
  Inclination changes cost a lot of Δv, so steps are rare and meaningful.
* eccentricity step  — |Δe| robust z ≥ threshold and |Δe| ≥ 1e-4.
* decay-rate change  — the drag term implied by consecutive mean-motion
  changes (dn/dt) jumps; can indicate attitude change, a deployment, or a
  geomagnetic storm (which affects many objects at once — reported as such
  when ≥ 20% of LEO objects flag in the same 24 h).
* tracking gap       — an object whose element sets usually arrive every few
  days has not been updated for > 5× its median interval.

Catalogue level:
* fragmentation candidate — ≥ N new DEBRIS/UNKNOWN objects sharing a launch
  designator (YYYY-NNN) first seen in our database within 7 days, where the
  launch is older than 60 days. Requires a baseline ingestion first (objects
  seen in the very first load are not "new").

Machine learning is deliberately not used here: these signals are
low-dimensional, labelled data does not exist, and robust statistics give
explanations a person can check.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta

import numpy as np

METHOD = "robust z-score (median/MAD) on consecutive element-set differences"


def _z(x: np.ndarray) -> np.ndarray:
    med = np.median(x)
    mad = max(1.4826 * np.median(np.abs(x - med)), 1e-12)
    return (x - med) / mad


def _thin(elsets, min_gap_days: float = 0.25):
    """Keep element sets at least ``min_gap_days`` apart: rates computed over very short intervals
    amplify fitting noise (several TLEs per day are common for well-tracked objects)."""
    out = []
    for e in elsets:
        if not out or (e.epoch - out[-1].epoch).total_seconds() >= min_gap_days * 86400:
            out.append(e)
    return out


def detect_object(norad_id: int, elsets, now: datetime, z_threshold: float = 8.0,
                  exclude_epochs: set | None = None) -> list[dict]:
    """exclude_epochs: epochs already explained by a manoeuvre candidate (not re-reported as anomalies)."""
    out: list[dict] = []
    all_sets = elsets
    elsets = _thin(elsets)
    n = len(elsets)
    if n >= 6:
        inc = np.array([e.inclination for e in elsets])
        ecc = np.array([e.eccentricity for e in elsets])
        mm = np.array([e.mean_motion for e in elsets])
        t = np.array([e.epoch.timestamp() for e in elsets]) / 86400.0
        dt = np.maximum(np.diff(t), 1e-3)
        checks = [
            ("inclination_step", np.diff(inc), 0.005, "inclination changed {d:+.4f}° (z={z:.1f})"),
            ("eccentricity_step", np.diff(ecc), 1e-4, "eccentricity changed {d:+.6f} (z={z:.1f})"),
            ("decay_rate_change", np.diff(np.diff(mm) / dt) if n > 2 else np.array([]), 1e-4,
             "mean-motion rate changed by {d:+.2e} rev/day² (z={z:.1f})"),
        ]
        for kind, d, floor, fmt in checks:
            if d.size < 5:
                continue
            z = _z(d)
            for k in np.where((np.abs(z) >= z_threshold) & (np.abs(d) >= floor))[0]:
                idx = k + 1 if kind != "decay_rate_change" else k + 2
                idx = min(idx, n - 1)
                e = elsets[idx]
                if exclude_epochs and any(abs((e.epoch - x).total_seconds()) < 3 * 86400 for x in exclude_epochs):
                    continue
                out.append({
                    "kind": "anomaly", "norad_id": norad_id, "event_time": e.epoch,
                    "label": f"Unusual {kind.replace('_', ' ')} — requires verification",
                    "method": METHOD, "score": float(abs(z[k])),
                    "evidence": {"type": kind, "triggers": [fmt.format(d=float(d[k]), z=float(z[k]))],
                                 "epoch": e.epoch.isoformat(), "z_threshold": z_threshold,
                                 "series_length": n},
                    "fingerprint": f"anom:{kind}:{norad_id}:{e.epoch.isoformat()}",
                })
    elsets = all_sets
    if len(elsets) >= 4:
        t = np.array([e.epoch.timestamp() for e in elsets]) / 86400.0
        med_int = float(np.median(np.diff(t)))
        gap = (now.timestamp() / 86400.0) - t[-1]
        if med_int > 0 and gap > max(5 * med_int, 3.0):
            out.append({
                "kind": "anomaly", "norad_id": norad_id, "event_time": elsets[-1].epoch,
                "label": "Tracking gap — no new element sets", "method": "update interval vs. object history",
                "score": float(gap / med_int),
                "evidence": {"type": "tracking_gap",
                             "triggers": [f"no update for {gap:.1f} days; typical interval {med_int:.2f} days"],
                             "last_epoch": elsets[-1].epoch.isoformat()},
                "fingerprint": f"anom:gap:{norad_id}:{elsets[-1].epoch.isoformat()}",
            })
    return out


def detect_fragmentations(new_objects, now: datetime, min_count: int = 5) -> list[dict]:
    """new_objects: SpaceObject rows first seen after the baseline load."""
    groups = defaultdict(list)
    for o in new_objects:
        if not o.intl_designator or o.object_type not in ("DEBRIS", "UNKNOWN", None):
            continue
        base = o.intl_designator[:8]  # YYYY-NNN
        groups[base].append(o)
    out = []
    for base, objs in groups.items():
        if len(objs) < min_count:
            continue
        try:
            launch_year = int(base[:4])
        except ValueError:
            continue
        launch = next((o.launch_date for o in objs if o.launch_date), None)
        launch_dt = datetime.fromisoformat(launch).replace(tzinfo=now.tzinfo) if launch else None
        if launch_dt and now - launch_dt < timedelta(days=60):
            continue  # new launch, not a breakup
        if not launch_dt and launch_year >= now.year:
            continue
        first = min(o.first_seen for o in objs)
        out.append({
            "kind": "fragmentation_candidate", "norad_id": None, "event_time": first,
            "label": f"Possible fragmentation of {base} — requires verification",
            "method": "≥N newly catalogued debris sharing an old launch designator",
            "score": float(len(objs)),
            "evidence": {"launch_designator": base, "new_objects": len(objs),
                         "norad_ids": sorted(o.norad_id for o in objs)[:50],
                         "launch_date": launch, "triggers": [f"{len(objs)} new pieces catalogued for {base}"]},
            "fingerprint": f"frag:{base}:{first.date().isoformat()}",
        })
    return out
