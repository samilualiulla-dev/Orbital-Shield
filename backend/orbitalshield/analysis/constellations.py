"""Constellation monitoring.

Membership is never guessed silently. Each assignment records how it was
made: 'source-group' (object appears in a source's curated group list, e.g.
CelesTrak GROUP=starlink, at a given fetch time) or 'name-pattern'
(inferred from the object name, flagged as unverified), or 'synthetic'.
"""
from __future__ import annotations

from collections import Counter

import numpy as np

CONSTELLATIONS = {
    "STARLINK": {"name": "Starlink", "operator": "SpaceX", "service": "Broadband"},
    "ONEWEB": {"name": "OneWeb", "operator": "Eutelsat OneWeb", "service": "Broadband"},
    "GPS": {"name": "GPS", "operator": "U.S. Space Force", "service": "Navigation"},
    "GALILEO": {"name": "Galileo", "operator": "EU / ESA", "service": "Navigation"},
    "GLONASS": {"name": "GLONASS", "operator": "Roscosmos", "service": "Navigation"},
    "BEIDOU": {"name": "BeiDou", "operator": "CNSA", "service": "Navigation"},
    "IRIDIUM": {"name": "Iridium NEXT", "operator": "Iridium", "service": "Communications"},
    "DEMO-SHELL-A": {"name": "Demo shell A (synthetic)", "operator": "—", "service": "Demonstration"},
    "DEMO-NAV": {"name": "Demo navigation (synthetic)", "operator": "—", "service": "Demonstration"},
}


def shell_summary(objects) -> list[dict]:
    """Group members into orbital shells by rounded (inclination, mean altitude)."""
    shells: dict[tuple, list] = {}
    for o in objects:
        if o.apogee_km is None or o.inclination is None:
            continue
        h = 0.5 * (o.apogee_km + o.perigee_km)
        key = (round(o.inclination, 0), int(round(h / 10.0) * 10))
        shells.setdefault(key, []).append(o)
    out = [{"inclination_deg": k[0], "altitude_km": k[1], "count": len(v)} for k, v in shells.items()]
    out.sort(key=lambda s: -s["count"])
    return out


def stats(objects, memberships) -> dict:
    methods = Counter(m.method for m in memberships)
    alts = np.array([0.5 * (o.apogee_km + o.perigee_km) for o in objects if o.apogee_km is not None])
    return {
        "members": len(objects),
        "assignment_methods": dict(methods),
        "by_regime": dict(Counter(o.regime or "UNKNOWN" for o in objects)),
        "altitude_km": None if alts.size == 0 else {
            "min": float(alts.min()), "median": float(np.median(alts)), "max": float(alts.max())},
        "shells": shell_summary(objects)[:12],
    }
