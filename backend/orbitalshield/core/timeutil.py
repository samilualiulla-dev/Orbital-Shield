"""Time handling.

All timestamps inside OrbitalShield are timezone-aware UTC ``datetime``s.
SGP4 takes a Julian date split into a whole part and a fraction (to keep
double precision); Earth rotation (GMST) strictly needs UT1. When Earth
Orientation Parameters (EOP) are loaded, UT1 = UTC + dUT1; otherwise
UT1 ≈ UTC, which displaces Earth-fixed positions by up to ~0.4 km
(|dUT1| ≤ 0.9 s × 465 m/s at the equator). That approximation is reported
by every API response that depends on it.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import numpy as np
from sgp4.api import jday

UTC = timezone.utc


def ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def utcnow() -> datetime:
    return datetime.now(UTC)


def parse_epoch(value: str) -> datetime:
    """Parse OMM/CCSDS epochs: '2026-12-01T12:34:56.123456', optional 'Z',
    with or without fractional seconds, or day-of-year form '2026-335T…'."""
    s = value.strip().rstrip("Z")
    for fmt in ("%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S.%f",
                "%Y-%m-%d %H:%M:%S", "%Y-%jT%H:%M:%S.%f", "%Y-%jT%H:%M:%S"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=UTC)
        except ValueError:
            continue
    raise ValueError(f"Unrecognised epoch format: {value!r}")


def to_jd(dt: datetime) -> tuple[float, float]:
    dt = ensure_utc(dt)
    sec = dt.second + dt.microsecond * 1e-6
    return jday(dt.year, dt.month, dt.day, dt.hour, dt.minute, sec)


def to_jd_array(times: list[datetime]) -> tuple[np.ndarray, np.ndarray]:
    pairs = [to_jd(t) for t in times]
    jd = np.array([p[0] for p in pairs])
    fr = np.array([p[1] for p in pairs])
    return jd, fr


def time_grid(start: datetime, minutes: float, step_s: float) -> list[datetime]:
    n = int(minutes * 60 // step_s) + 1
    start = ensure_utc(start)
    return [start + timedelta(seconds=i * step_s) for i in range(n)]


def jd_grid(start: datetime, total_s: float, step_s: float) -> tuple[np.ndarray, np.ndarray]:
    """Vectorised Julian dates (whole, fraction) for a uniform grid."""
    jd0, fr0 = to_jd(start)
    offs = np.arange(0.0, total_s + 1e-9, step_s) / 86400.0
    fr = fr0 + offs
    whole = np.floor(fr)
    return jd0 + whole, fr - whole


def jd_to_datetime(jd: float, fr: float = 0.0) -> datetime:
    # JD 2440587.5 == 1970-01-01T00:00:00Z
    days = (jd - 2440587.5) + fr
    return datetime(1970, 1, 1, tzinfo=UTC) + timedelta(days=days)


def days_between(a: datetime, b: datetime) -> float:
    return (ensure_utc(b) - ensure_utc(a)).total_seconds() / 86400.0
