"""Synthetic demonstration catalogue.

Used when real data is unavailable (offline, first run, tests). Everything
created here is flagged ``is_synthetic=True``, named ``DEMO-…``, has owner
``DEMO`` and source ``synthetic-demo``, and the UI shows a persistent
DEMONSTRATION banner while synthetic data is in use.

How histories are generated (so analytics behave realistically):
* Each object gets a *final* element set near "now".
* Earlier element sets are SGP4's own mean elements of that orbit evaluated
  at earlier epochs (``Satrec.am/em/im/Om/om/mm/nm``), converted back to
  Kozai mean motion — i.e. what a perfect re-fit would give — plus Gaussian
  fit noise. Drag, J2 precession and decay are therefore SGP4-consistent.
* Manoeuvring objects use a different pre-manoeuvre orbit before the
  manoeuvre epoch (a Δa step), which the detectors should find.
* Engineered close approaches: secondaries are solved numerically so their
  SGP4 trajectory passes a chosen offset from the primary at a chosen time.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import numpy as np
from scipy.optimize import minimize
from sgp4.api import WGS72, Satrec

from ..core.constants import WGS72_RE_KM
from ..core.sgp4_adapter import MeanElements, build_satrec
from ..core.timeutil import to_jd

XKE = 60.0 / math.sqrt(WGS72_RE_KM**3 / 398600.8)  # sqrt(mu) in ER^1.5/min
RNG_SEED = 20261206


@dataclass
class SynthObject:
    norad_id: int
    name: str
    intl: str
    object_type: str
    ops_status: str | None
    launch_date: str
    final: MeanElements
    history: list[MeanElements] = field(default_factory=list)
    groups: list[str] = field(default_factory=list)
    first_seen_days_ago: float = 30.0
    rcs_size: str | None = None


def n_from_alt(alt_km: float) -> float:
    """Kozai mean motion (rev/day) for a circular orbit at alt_km (good to <0.1%)."""
    a = (WGS72_RE_KM + alt_km) / WGS72_RE_KM
    n_rad_min = XKE / a**1.5
    return n_rad_min * 1440.0 / (2 * math.pi)


def unkozai_to_kozai(nm_rad_min: float, el: MeanElements) -> float:
    """Find the Kozai mean motion whose SGP4 un-Kozai'd value equals nm."""
    n = nm_rad_min * 1440.0 / (2 * math.pi)
    for _ in range(4):
        trial = MeanElements(el.norad_id, el.epoch, n, el.eccentricity, el.inclination, el.raan,
                             el.arg_of_pericenter, el.mean_anomaly, el.bstar)
        sat = build_satrec(trial)
        n *= nm_rad_min / (sat.xke / sat.a ** 1.5)  # compare un-Kozai'd mean motions
    return n


def mean_elements_at(sat: Satrec, template: MeanElements, when: datetime) -> MeanElements | None:
    jd, fr = to_jd(when)
    e, _, _ = sat.sgp4(jd, fr)
    if e != 0:
        return None
    deg = 180.0 / math.pi
    ecc = min(max(sat.em, 1e-7), 0.99)
    inc, raan, argp = sat.im * deg, sat.Om * deg, sat.om * deg
    if inc < 0:  # same orbit: i → −i, Ω → Ω+180°, ω → ω+180°
        inc, raan, argp = -inc, raan + 180.0, argp + 180.0
    el = MeanElements(template.norad_id, when, 0.0, ecc, inc, raan % 360.0,
                      argp % 360.0, (sat.mm * deg) % 360.0, template.bstar,
                      template.mean_motion_dot, 0.0)
    try:
        n = unkozai_to_kozai(sat.nm, el)
    except ValueError:
        return None
    return MeanElements(el.norad_id, when, n, el.eccentricity, el.inclination, el.raan,
                        el.arg_of_pericenter, el.mean_anomaly, el.bstar, el.mean_motion_dot, 0.0)


def _noisy(el: MeanElements, rng, along_km: float, cross_km: float) -> MeanElements:
    a_km = WGS72_RE_KM * (XKE / (el.mean_motion * 2 * math.pi / 1440.0)) ** (2 / 3)
    dm = math.degrees(rng.normal(0, along_km / a_km))
    di = math.degrees(rng.normal(0, cross_km / a_km))
    dn = el.mean_motion * rng.normal(0, 2e-7)
    inc = el.inclination + di
    raan = el.raan + rng.normal(0, 1e-4)
    argp = el.arg_of_pericenter
    if inc < 0:  # same orbit: i → −i, Ω → Ω+180°, ω → ω+180°
        inc, raan, argp = -inc, raan + 180.0, argp + 180.0
    return MeanElements(el.norad_id, el.epoch, el.mean_motion + dn,
                        max(1e-7, el.eccentricity + rng.normal(0, 2e-6)),
                        inc, raan % 360.0, argp % 360.0, (el.mean_anomaly + dm) % 360.0, el.bstar,
                        el.mean_motion_dot, 0.0)


def build_history(obj: SynthObject, now: datetime, rng, days: float = 30.0,
                  maneuvers: list[tuple[float, float]] | None = None, forward: bool = False) -> None:
    """Fill obj.history. maneuvers: (days_before_final, delta_a_km).

    forward=False: earlier sets are the final orbit's SGP4 mean elements evaluated backwards in time.
    forward=True:  the given elements describe the orbit ``days`` before the final epoch and later sets
                   are evaluated forwards — needed for strongly decaying objects, because SGP4's drag
                   polynomials are not physical when run far backwards.
    """
    final = obj.final
    period_min = 1440.0 / final.mean_motion
    interval = 0.35 if period_min < 130 else 1.2
    t = final.epoch - timedelta(days=days)
    epochs = []
    while t < final.epoch:
        epochs.append(t)
        t += timedelta(days=interval * rng.uniform(0.6, 1.6))
    along = 0.25 if period_min < 130 else 1.5
    if forward:
        start_el = MeanElements(final.norad_id, final.epoch - timedelta(days=days), *[
            getattr(final, f) for f in ("mean_motion", "eccentricity", "inclination", "raan", "arg_of_pericenter",
                                        "mean_anomaly", "bstar", "mean_motion_dot", "mean_motion_ddot")])
        sat0 = build_satrec(start_el)
        hist = []
        for ep in epochs[1:] + [final.epoch]:
            el = mean_elements_at(sat0, start_el, ep)
            if el is None or el.mean_motion > 16.3:  # mean altitude below ~150 km: treat as re-entered
                break
            hist.append(el)
        hist = [start_el] + hist
        obj.final = hist[-1]
        obj.history = _with_ndot([_noisy(h, rng, along, along / 4) for h in hist[:-1]] + [hist[-1]])
        return
    sat_final = build_satrec(final)
    segs = [(final.epoch - timedelta(days=d), da) for d, da in sorted(maneuvers or [], key=lambda x: -x[0])]
    pre_sats: list[tuple[datetime, Satrec]] = []
    cum = 0.0
    # walking backwards from the final orbit: before each manoeuvre the orbit had a − Δa
    for when, da in reversed(segs):
        cum += da
        a_fin = WGS72_RE_KM * (XKE / (final.mean_motion * 2 * math.pi / 1440)) ** (2 / 3)
        n_pre = final.mean_motion * (a_fin / (a_fin - cum)) ** 1.5
        pre = MeanElements(final.norad_id, final.epoch, n_pre, final.eccentricity, final.inclination, final.raan,
                           final.arg_of_pericenter, final.mean_anomaly, final.bstar, final.mean_motion_dot, 0.0)
        pre_sats.append((when, build_satrec(pre)))
    hist = []
    for ep in epochs:
        sat = sat_final
        for when, s in pre_sats:  # pre_sats ordered latest manoeuvre first
            if ep < when:
                sat = s
        el = mean_elements_at(sat, final, ep)
        if el is None or abs(el.mean_motion / final.mean_motion - 1.0) > 0.08 or el.eccentricity > 0.95:
            continue  # unphysical sample — drop
        hist.append(_noisy(el, rng, along, along / 4))
    obj.history = _with_ndot(hist + [final])


def _with_ndot(hist: list[MeanElements]) -> list[MeanElements]:
    """Fill MEAN_MOTION_DOT (ṅ/2, rev/day², TLE convention) from neighbouring sets."""
    out = []
    for k, el in enumerate(hist):
        a, b = (hist[k - 1], el) if k > 0 else (el, hist[k + 1] if len(hist) > 1 else el)
        dt = (b.epoch - a.epoch).total_seconds() / 86400.0
        ndot2 = (b.mean_motion - a.mean_motion) / (2 * dt) if dt > 0.05 else el.mean_motion_dot
        out.append(MeanElements(el.norad_id, el.epoch, el.mean_motion, el.eccentricity, el.inclination, el.raan,
                                el.arg_of_pericenter, el.mean_anomaly, el.bstar, float(ndot2), 0.0))
    return out


def _final(norad, epoch, alt_km, inc, raan, argp, ma, ecc=0.0005, bstar=2e-5, ndot=0.0, n=None) -> MeanElements:
    return MeanElements(norad, epoch, n if n else n_from_alt(alt_km), ecc, inc, raan % 360, argp % 360, ma % 360,
                        bstar, ndot, 0.0)


def engineer_secondary(primary: MeanElements, norad: int, epoch: datetime, tca: datetime, inc: float,
                       miss_ric_km: tuple[float, float, float], bstar: float = 3e-5) -> MeanElements:
    """Solve for a secondary orbit that passes the primary at ``tca`` with a
    given relative offset (R, I, C in the primary's frame)."""
    from ..core.frames import ric_basis
    sp = build_satrec(primary)
    jd, fr = to_jd(tca)
    _, rp, vp = sp.sgp4(jd, fr)
    rp, vp = np.array(rp), np.array(vp)
    target = rp + ric_basis(rp, vp).T @ np.array(miss_ric_km)
    # initial guess: circular orbit through target with the requested inclination
    rhat = target / np.linalg.norm(target)
    lat = math.asin(rhat[2])
    lon = math.atan2(rhat[1], rhat[0])
    i = math.radians(inc)
    u0 = math.asin(max(-1.0, min(1.0, math.sin(lat) / math.sin(i))))  # argument of latitude at target
    alt = np.linalg.norm(target) - WGS72_RE_KM
    n = n_from_alt(alt)
    dt_min = (tca - epoch).total_seconds() / 60.0

    def build(x, u, raan):
        m_at_epoch = math.degrees(u) - n * 360.0 / 1440.0 * dt_min
        return MeanElements(norad, epoch, n * (1 + x[2] * 1e-4), 0.0005, inc, math.degrees(raan) + x[1],
                            0.0, (m_at_epoch + x[0]) % 360, bstar, 0.0, 0.0)

    best = None
    for u in (u0, math.pi - u0):  # ascending or descending pass through the target latitude
        raan = lon - math.atan2(math.cos(i) * math.sin(u), math.cos(u))

        def cost(x, u=u, raan=raan):
            try:
                s = build_satrec(build(x, u, raan))
            except ValueError:
                return 1e9
            e, r, _ = s.sgp4(jd, fr)
            if e:
                return 1e9
            return float(np.sum((np.array(r) - target) ** 2))

        res = minimize(cost, [0.0, 0.0, 0.0], method="Nelder-Mead",
                       options={"xatol": 1e-8, "fatol": 1e-10, "maxiter": 6000, "maxfev": 9000})
        if best is None or res.fun < best[0].fun:
            best = (res, u, raan)
    res, u, raan = best
    return build(res.x, u, raan)


def generate(now: datetime, seed: int = RNG_SEED) -> list[SynthObject]:
    rng = np.random.default_rng(seed)
    objs: list[SynthObject] = []
    nid = 900001

    def add(name, intl, otype, status, el, groups=(), first_seen=45.0, launch="2015-01-01", rcs=None):
        nonlocal nid
        o = SynthObject(nid, name, intl, otype, status, launch, el, groups=list(groups),
                        first_seen_days_ago=first_seen, rcs_size=rcs)
        objs.append(o)
        nid += 1
        return o

    def recent_epoch():
        return now - timedelta(days=float(rng.uniform(0.05, 1.2)))

    # 1. Demo broadband shell: 22 planes × 20 satellites, 550 km, 53° (Walker 440/22/5, common epoch so
    #    the phasing that keeps satellites ≥200 km apart is preserved)
    shell_epoch = now - timedelta(days=0.4)
    for p in range(22):
        for s in range(20):
            el = _final(nid, shell_epoch, 550 + rng.normal(0, 0.05), 53.0, p * 360 / 22, 0,
                        s * 18 + p * 5 * 360 / 440, bstar=rng.uniform(1e-4, 4e-4))  # Walker 440/22/5
            add(f"DEMO-SHELL-A-{p:02d}{s:02d}", f"2021-9{p:02d}{chr(65 + s % 26)}", "PAYLOAD", "+", el,
                ["DEMO-SHELL-A"], launch="2021-05-01", rcs="LARGE")
    # 2. Assorted LEO payloads (sun-synchronous and mid-inclination)
    for k in range(320):
        sso = rng.random() < 0.55
        alt = rng.uniform(480, 820) if sso else rng.uniform(400, 1300)
        inc = 97.4 + (alt - 500) / 1000 if sso else rng.choice([45.0, 51.6, 65.0, 74.0, 82.0, 86.4]) + rng.normal(0, 0.3)
        el = _final(nid, recent_epoch(), alt, inc, rng.uniform(0, 360), rng.uniform(0, 360), rng.uniform(0, 360),
                    ecc=rng.uniform(1e-4, 3e-3), bstar=rng.uniform(1e-5, 3e-4))
        status = rng.choice(["+", "+", "+", "-", "P"])
        add(f"DEMO-SAT-{k:04d}", f"20{rng.integers(5, 25):02d}-9{rng.integers(0, 99):02d}A", "PAYLOAD", status, el,
            launch=f"20{rng.integers(5, 25):02d}-06-01", rcs=rng.choice(["SMALL", "MEDIUM", "LARGE"]))
    # 3. Rocket bodies: LEO and GTO
    for k in range(110):
        alt = rng.uniform(550, 1100)
        el = _final(nid, recent_epoch(), alt, rng.choice([71.0, 74.0, 82.9, 98.5]) + rng.normal(0, 0.4),
                    rng.uniform(0, 360), rng.uniform(0, 360), rng.uniform(0, 360), ecc=rng.uniform(1e-3, 0.02),
                    bstar=rng.uniform(1e-5, 1e-4))
        add(f"DEMO-RB-{k:04d}", f"19{rng.integers(80, 99):02d}-9{rng.integers(0, 99):02d}B", "ROCKET BODY", None, el,
            launch="1990-01-01", rcs="LARGE")
    for k in range(30):
        a = (WGS72_RE_KM + 250 + WGS72_RE_KM + 35786) / 2
        n = XKE / (a / WGS72_RE_KM) ** 1.5 * 1440 / (2 * math.pi)
        el = _final(nid, recent_epoch(), 0, rng.uniform(5, 28), rng.uniform(0, 360), 180, rng.uniform(0, 360),
                    ecc=(35786 - 250) / (2 * a) * 0.98, bstar=1e-4, n=n)
        add(f"DEMO-GTO-RB-{k:03d}", f"20{rng.integers(0, 24):02d}-9{rng.integers(0, 99):02d}B", "ROCKET BODY", None, el,
            launch="2012-01-01", rcs="LARGE")
    # 4. Navigation constellation (MEO)
    for p in range(6):
        for s in range(4):
            el = _final(nid, shell_epoch, 20180, 55.0, p * 60, 0, s * 90 + p * 15, ecc=0.005, bstar=0.0)
            add(f"DEMO-NAV-{p}{s}", f"2016-9{p}{s}A", "PAYLOAD", "+", el, ["DEMO-NAV"], launch="2016-01-01",
                rcs="LARGE")
    # 5. Geostationary belt (some drifting / inclined)
    for k in range(110):
        inc = rng.uniform(0, 0.08) if rng.random() < 0.7 else rng.uniform(0.5, 14)
        el = _final(nid, recent_epoch(), 35786, inc, rng.uniform(0, 360), rng.uniform(0, 360), rng.uniform(0, 360),
                    ecc=rng.uniform(1e-5, 4e-4), bstar=0.0,
                    n=1.0027 + (rng.normal(0, 0.003) if inc > 0.4 else rng.normal(0, 1e-5)))
        add(f"DEMO-GEO-{k:03d}", f"20{rng.integers(0, 25):02d}-9{rng.integers(0, 99):02d}A", "PAYLOAD",
            "+" if inc < 0.4 else "-", el, launch="2010-01-01", rcs="LARGE")
    # 6. Debris field from an old synthetic breakup (≈800 km SSO) + recently catalogued pieces
    parent = dict(alt=845, inc=98.7, raan=rng.uniform(0, 360))
    for k in range(420):
        recent = k >= 360
        alt = parent["alt"] + rng.normal(0, 60 if not recent else 25)
        ecc = abs(rng.normal(0.006, 0.006))
        el = _final(nid, recent_epoch(), alt, parent["inc"] + rng.normal(0, 0.5),
                    parent["raan"] + rng.normal(0, 25 if not recent else 2), rng.uniform(0, 360), rng.uniform(0, 360),
                    ecc=ecc, bstar=rng.uniform(1e-4, 2e-3))
        intl = f"2007-901{chr(65 + (k // 26) % 26)}{chr(65 + k % 26)}"
        add(f"DEMO-DEB-{k:04d}", intl, "DEBRIS", None, el, first_seen=float(rng.uniform(1, 4)) if recent else 45.0,
            launch="2007-01-11", rcs="SMALL")
    # 7. Unknown objects
    for k in range(40):
        el = _final(nid, recent_epoch(), rng.uniform(600, 1500), rng.uniform(30, 100), rng.uniform(0, 360),
                    rng.uniform(0, 360), rng.uniform(0, 360), ecc=rng.uniform(1e-3, 0.05), bstar=rng.uniform(1e-5, 5e-4))
        add(f"DEMO-UNK-{k:03d}", f"20{rng.integers(0, 25):02d}-9{rng.integers(0, 99):02d}C", "UNKNOWN", None, el)
    # 8. Decaying objects (low perigee, high drag)
    decaying = []
    for k in range(14):
        alt = rng.uniform(250, 330)
        el = _final(nid, recent_epoch(), alt, rng.uniform(40, 98), rng.uniform(0, 360), rng.uniform(0, 360),
                    rng.uniform(0, 360), ecc=rng.uniform(2e-4, 4e-3), bstar=rng.uniform(1.5e-4, 8e-4))
        decaying.append(add(f"DEMO-DECAY-{k:02d}", f"20{rng.integers(15, 25):02d}-9{rng.integers(0, 99):02d}D",
                            rng.choice(["ROCKET BODY", "DEBRIS", "PAYLOAD"]), None, el, rcs="MEDIUM"))
    # stale objects for data-quality demonstrations
    for o in rng.choice(objs[460:700], size=30, replace=False):
        o.final = MeanElements(o.final.norad_id, now - timedelta(days=float(rng.uniform(9, 45))),
                               *[getattr(o.final, f) for f in ("mean_motion", "eccentricity", "inclination", "raan",
                                                              "arg_of_pericenter", "mean_anomaly", "bstar",
                                                              "mean_motion_dot", "mean_motion_ddot")])

    # 9. Engineered close approaches over the next 24 h
    plan = [(2.5, (0.05, 0.25, 0.15), 97.6), (5.2, (0.15, -0.6, 0.45), 82.0), (8.9, (-0.8, 1.2, 0.9), 70.0),
            (13.4, (0.6, 2.4, -2.0), 97.9), (17.8, (1.8, -4.0, 3.0), 45.0), (21.6, (-2.5, 5.5, 4.5), 86.4)]
    shell = [o for o in objs if o.groups == ["DEMO-SHELL-A"]]
    for k, (h, ric, inc) in enumerate(plan):
        prim = shell[37 * k + 11]
        ep = now - timedelta(hours=float(rng.uniform(3, 10)))
        sec = engineer_secondary(prim.final, nid, ep, now + timedelta(hours=h), inc, ric)
        add(f"DEMO-XING-{k:02d}", f"2019-98{k}A", rng.choice(["DEBRIS", "PAYLOAD", "ROCKET BODY"]),
            None, sec, rcs="MEDIUM")

    # histories
    man_idx = set(int(i) for i in rng.choice(range(460, 780), size=12, replace=False))
    for idx, o in enumerate(objs):
        mans = None
        if idx in man_idx:
            mans = [(float(rng.uniform(3, 20)), float(rng.choice([-1, 1]) * rng.uniform(1.5, 6.0)))]
        if o.groups == ["DEMO-SHELL-A"] and rng.random() < 0.03:
            mans = [(float(rng.uniform(2, 25)), float(rng.uniform(0.3, 1.2)))]  # station-keeping raise
        decaying = o.name.startswith("DEMO-DECAY")
        build_history(o, now, rng, days=12.0 if decaying else 30.0, maneuvers=mans, forward=decaying)
        o.maneuvers = mans
    return objs
