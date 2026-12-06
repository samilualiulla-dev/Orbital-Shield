"""Analysis settings stored in the database (editable from the Settings page)."""
from __future__ import annotations

import copy

from sqlalchemy.orm import Session

from ..analysis.conjunction import DEFAULT_TIERS
from ..analysis.quality import DEFAULT_FRESHNESS
from ..models import SettingRow

DEFAULTS: dict = {
    "screening": {"threshold_km": 10.0, "step_s": 10.0, "hours": 24.0, "max_element_age_days": 30.0,
                  **DEFAULT_TIERS},
    "freshness": DEFAULT_FRESHNESS,
    "maneuver": {"z_threshold": 6.0, "min_da_km": 0.2, "min_resid_km": 2.0, "min_resid_ratio": 5.0},
    "anomaly": {"z_threshold": 8.0},
    "reentry": {"watch_perigee_km": 350.0, "min_rate_km_day": 0.01},
    "pc": {"hbr_m": 20.0, "experimental_tle_covariance": True},
    "fragmentation": {"min_count": 5},
    "analysis": {"history_window_days": 45},
}

DESCRIPTIONS = {
    "screening": "Conjunction screening window, grid step and distance tiers (km). Tiers are screening "
                 "classifications, not risk.",
    "freshness": "Element-set age thresholds (days) for data freshness labels.",
    "maneuver": "Robust z-score threshold and absolute floors for manoeuvre candidates.",
    "anomaly": "Robust z-score threshold for orbital-element step anomalies.",
    "reentry": "Objects with perigee below this altitude are monitored for decay.",
    "pc": "Combined hard-body radius for collision probability; whether to compute the experimental "
          "TLE-consistency Pc.",
    "fragmentation": "Minimum number of new pieces sharing a launch designator to flag a possible breakup.",
    "analysis": "How far back element sets are used for history-based analytics.",
}


def get_all(session: Session) -> dict:
    out = copy.deepcopy(DEFAULTS)
    for row in session.query(SettingRow).all():
        if row.key in out and isinstance(row.value, dict):
            out[row.key] = {**out[row.key], **row.value}
    return out


def get(session: Session, key: str) -> dict:
    return get_all(session)[key]


def put(session: Session, key: str, value: dict) -> dict:
    if key not in DEFAULTS:
        raise KeyError(key)
    allowed = set(DEFAULTS[key].keys())
    clean = {}
    for k, v in value.items():
        if k not in allowed:
            raise ValueError(f"unknown setting {key}.{k}")
        default = DEFAULTS[key][k]
        if isinstance(default, bool):
            clean[k] = bool(v)
        elif isinstance(default, (int, float)):
            fv = float(v)
            if fv < 0:
                raise ValueError(f"{key}.{k} must be ≥ 0")
            clean[k] = fv
        else:
            clean[k] = v
    if key == "screening":
        merged = {**get(session, key), **clean}
        if not merged["critical_km"] < merged["high_km"] < merged["moderate_km"] <= merged["threshold_km"]:
            raise ValueError("tiers must satisfy critical < high < moderate ≤ screening threshold")
        if not (1.0 <= merged["step_s"] <= 120.0):
            raise ValueError("step_s must be within 1–120 s")
        if not (0.5 <= merged["hours"] <= 168.0):
            raise ValueError("screening window must be within 0.5–168 h")
    row = session.get(SettingRow, key) or SettingRow(key=key, value={})
    row.value = {**(row.value or {}), **clean}
    session.add(row)
    return get(session, key)
