"""Curated glossary used by the AI analyst (static, reviewed text — not generated)."""

GLOSSARY = {
    "TCA": "Time of Closest Approach — the instant at which the distance between two objects reaches a local "
           "minimum during an encounter. OrbitalShield finds it by minimising the SGP4-predicted distance.",
    "MISS DISTANCE": "The separation between two objects at TCA. A small miss distance alone does not mean a "
                     "collision is likely: the uncertainty of both orbits matters, which is what collision "
                     "probability captures.",
    "PC": "Probability of Collision — the probability that two objects' hard bodies overlap during an encounter, "
          "computed from both orbits' covariance (uncertainty) and their combined size. It cannot be derived from "
          "miss distance alone.",
    "COVARIANCE": "A matrix describing the uncertainty of an orbit estimate (variances and correlations of position "
                  "and velocity). Public TLEs do not include it.",
    "TLE": "Two-Line Element set — a compact format for SGP4 mean orbital elements fitted to tracking data. It is "
           "a model product, not an observation; its accuracy degrades with age.",
    "OMM": "Orbit Mean-elements Message (CCSDS) — the modern, extensible representation of the same mean elements "
           "as a TLE, supporting 6-digit catalogue numbers.",
    "SGP4": "Simplified General Perturbations 4 — the analytical propagator that TLE/OMM elements are fitted for. "
            "It models Earth's oblateness, atmospheric drag (via B*) and, as SDP4, lunar/solar effects for deep-space orbits.",
    "TEME": "True Equator, Mean Equinox — the quasi-inertial frame SGP4 outputs. It must be rotated by Greenwich "
            "sidereal time (and polar motion) to obtain Earth-fixed coordinates.",
    "RIC": "Radial / In-track / Cross-track — a local frame attached to an orbit. In-track errors usually dominate "
           "TLE prediction errors; radial is typically best determined.",
    "LEO": "Low Earth Orbit — here, apogee altitude ≤ 2000 km. Densest and fastest-changing regime.",
    "MEO": "Medium Earth Orbit — between LEO and GEO; home of navigation constellations (GPS, Galileo, GLONASS, BeiDou).",
    "GEO": "Geosynchronous orbit — period ≈ one sidereal day; geostationary when also near-circular and equatorial.",
    "BSTAR": "B* — the SGP4 drag term (1/Earth radii). It absorbs drag modelling errors and is fitted, so it can "
             "even be negative; it is not a physical ballistic coefficient.",
    "MANEUVER": "A deliberate change of orbit by a spacecraft's propulsion. From TLEs alone a manoeuvre can only be "
                "inferred as a candidate — fitting changes and drag spikes look similar.",
    "RE-ENTRY": "Atmospheric re-entry of an object whose orbit has decayed. Predictions are uncertain by tens of "
                "percent of the remaining lifetime because atmospheric density varies with solar activity.",
    "HBR": "Hard-Body Radius — the radius of a sphere enclosing both objects, used in collision probability.",
    "SCREENING TIER": "OrbitalShield's distance-based classification of close approaches (LOW/MODERATE/HIGH/CRITICAL). "
                      "It indicates how much further analysis an approach warrants — it is not a risk estimate.",
}


def lookup(term: str) -> dict:
    key = term.strip().upper().replace("_", " ")
    aliases = {"PROBABILITY OF COLLISION": "PC", "COLLISION PROBABILITY": "PC", "TIME OF CLOSEST APPROACH": "TCA",
               "B*": "BSTAR", "MANOEUVRE": "MANEUVER", "REENTRY": "RE-ENTRY", "TIER": "SCREENING TIER"}
    key = aliases.get(key, key)
    if key in GLOSSARY:
        return {"term": key, "definition": GLOSSARY[key], "source": "OrbitalShield glossary"}
    return {"term": term, "definition": None, "available_terms": sorted(GLOSSARY)}
