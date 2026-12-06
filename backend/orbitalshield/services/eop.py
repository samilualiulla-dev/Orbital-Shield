"""Earth Orientation Parameter lookup (linear interpolation in MJD)."""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.frames import EOP, NO_EOP
from ..core.timeutil import ensure_utc
from ..models import EOPRecord

_cache: dict[int, EOPRecord] | None = None


def invalidate():
    global _cache
    _cache = None


def lookup(session: Session, when: datetime) -> EOP:
    global _cache
    if _cache is None:
        _cache = {r.mjd: r for r in session.scalars(select(EOPRecord))}
    if not _cache:
        return NO_EOP
    when = ensure_utc(when)
    mjd = (when.timestamp() / 86400.0) + 40587.0
    m0 = int(mjd)
    a, b = _cache.get(m0), _cache.get(m0 + 1)
    if a is None:
        return NO_EOP
    if b is None:
        b = a
    f = mjd - m0
    return EOP(dut1_s=a.dut1_s + f * (b.dut1_s - a.dut1_s), xp_arcsec=a.xp_arcsec + f * (b.xp_arcsec - a.xp_arcsec),
               yp_arcsec=a.yp_arcsec + f * (b.yp_arcsec - a.yp_arcsec), lod_s=a.lod_s, available=True)


def describe(e: EOP) -> dict:
    if e.available:
        return {"eop": "applied", "dut1_s": round(e.dut1_s, 5), "xp_arcsec": round(e.xp_arcsec, 6),
                "yp_arcsec": round(e.yp_arcsec, 6)}
    return {"eop": "not loaded",
            "note": "UT1≈UTC and no polar motion: Earth-fixed positions may be off by up to ~0.4 km."}
