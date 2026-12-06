"""Parsers and validators for external orbital data formats.

Every parser returns (valid_records, problems). Invalid rows are never
silently dropped: each problem says which record failed and why, and the
ingestion run stores the counts.

Formats:
* OMM — CCSDS Orbit Mean-elements Message keywords, JSON or CSV
        (CelesTrak GP, Space-Track gp / gp_history).
* TLE — classic 2-line / 3-line element sets, with checksum validation.
* SATCAT — CelesTrak CSV/JSON and Space-Track satcat.
* EOP — CelesTrak Earth Orientation Parameters CSV.
* CDM — CCSDS Conjunction Data Message, KVN form.
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
from dataclasses import dataclass, field
from datetime import datetime

from sgp4.api import Satrec

from ..core.sgp4_adapter import MeanElements
from ..core.timeutil import parse_epoch

REQUIRED_OMM = ("NORAD_CAT_ID", "EPOCH", "MEAN_MOTION", "ECCENTRICITY", "INCLINATION",
                "RA_OF_ASC_NODE", "ARG_OF_PERICENTER", "MEAN_ANOMALY")


@dataclass
class OMMRecord:
    elements: MeanElements
    name: str | None = None
    object_id: str | None = None          # international designator, e.g. 1998-067A
    classification: str | None = None
    ephemeris_type: int | None = None
    element_set_no: int | None = None
    rev_at_epoch: int | None = None
    extra: dict = field(default_factory=dict)


def _f(rec: dict, key: str, default: float | None = None) -> float | None:
    v = rec.get(key)
    if v is None or (isinstance(v, str) and v.strip() == ""):
        return default
    return float(v)


def _i(rec: dict, key: str) -> int | None:
    v = rec.get(key)
    if v is None or (isinstance(v, str) and v.strip() == ""):
        return None
    return int(float(v))


def validate_omm(rec: dict) -> OMMRecord:
    """Validate a single OMM dict (keys are upper-case CCSDS keywords)."""
    rec = {str(k).upper(): v for k, v in rec.items()}
    missing = [k for k in REQUIRED_OMM if rec.get(k) in (None, "")]
    if missing:
        raise ValueError(f"missing required field(s): {', '.join(missing)}")
    theory = (rec.get("MEAN_ELEMENT_THEORY") or "SGP4").upper()
    if theory not in ("SGP4", "SGP/SGP4", "SDP4"):
        # SGP4-XP elements need the XP propagator and must not be fed to SGP4.
        raise ValueError(f"unsupported mean element theory {theory!r} (only SGP4 is supported)")
    norad = int(float(rec["NORAD_CAT_ID"]))
    if not (0 < norad < 10**9):
        raise ValueError(f"NORAD_CAT_ID out of range: {norad}")
    el = MeanElements(
        norad_id=norad,
        epoch=parse_epoch(str(rec["EPOCH"])),
        mean_motion=_f(rec, "MEAN_MOTION"),
        eccentricity=_f(rec, "ECCENTRICITY"),
        inclination=_f(rec, "INCLINATION"),
        raan=_f(rec, "RA_OF_ASC_NODE"),
        arg_of_pericenter=_f(rec, "ARG_OF_PERICENTER"),
        mean_anomaly=_f(rec, "MEAN_ANOMALY"),
        bstar=_f(rec, "BSTAR", 0.0),
        mean_motion_dot=_f(rec, "MEAN_MOTION_DOT", 0.0),
        mean_motion_ddot=_f(rec, "MEAN_MOTION_DDOT", 0.0),
    )
    checks = [
        (0.0 < el.mean_motion < 20.0, f"MEAN_MOTION {el.mean_motion} rev/day out of range (0, 20)"),
        (0.0 <= el.eccentricity < 1.0, f"ECCENTRICITY {el.eccentricity} out of range [0, 1)"),
        (0.0 <= el.inclination <= 180.0, f"INCLINATION {el.inclination} out of range [0, 180]"),
        (all(math.isfinite(x) for x in (el.raan, el.arg_of_pericenter, el.mean_anomaly, el.bstar)),
         "non-finite angle or BSTAR"),
    ]
    for ok, msg in checks:
        if not ok:
            raise ValueError(msg)
    name = rec.get("OBJECT_NAME")
    return OMMRecord(
        elements=el,
        name=str(name).strip() if name not in (None, "") else None,
        object_id=(str(rec.get("OBJECT_ID")).strip() or None) if rec.get("OBJECT_ID") else None,
        classification=(rec.get("CLASSIFICATION_TYPE") or None),
        ephemeris_type=_i(rec, "EPHEMERIS_TYPE"),
        element_set_no=_i(rec, "ELEMENT_SET_NO"),
        rev_at_epoch=_i(rec, "REV_AT_EPOCH"),
    )


def _collect(rows, problems: list[str]) -> list[OMMRecord]:
    out = []
    for idx, row in enumerate(rows):
        try:
            out.append(validate_omm(row))
        except (ValueError, TypeError, KeyError) as exc:
            ident = row.get("NORAD_CAT_ID") or row.get("norad_cat_id") or f"row {idx}"
            problems.append(f"{ident}: {exc}")
    return out


def parse_omm_json(text: str) -> tuple[list[OMMRecord], list[str]]:
    problems: list[str] = []
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        return [], [f"invalid JSON: {exc}"]
    if isinstance(data, dict):
        data = [data]
    if not isinstance(data, list):
        return [], ["expected a JSON array of OMM records"]
    return _collect(data, problems), problems


def parse_omm_csv(text: str) -> tuple[list[OMMRecord], list[str]]:
    problems: list[str] = []
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames or "NORAD_CAT_ID" not in [f.upper() for f in reader.fieldnames]:
        return [], ["CSV header does not contain OMM keywords (NORAD_CAT_ID missing)"]
    return _collect(list(reader), problems), problems


def satrec_to_omm(sat: Satrec, name: str | None) -> dict:
    """OMM keywords from a TLE-initialised Satrec (handles blank international designators)."""
    from math import degrees, pi

    from ..core.timeutil import jd_to_datetime
    intl = (sat.intldesg or "").strip()
    object_id = None
    if len(intl) >= 5 and intl[:2].isdigit():
        yy = int(intl[:2])
        object_id = f"{1900 + yy if yy >= 57 else 2000 + yy}-{intl[2:5]}{intl[5:]}"
    epoch = jd_to_datetime(sat.jdsatepoch, sat.jdsatepochF)
    return {
        "OBJECT_NAME": name or None, "OBJECT_ID": object_id, "NORAD_CAT_ID": sat.satnum,
        "EPOCH": epoch.strftime("%Y-%m-%dT%H:%M:%S.%f"),
        "MEAN_MOTION": sat.no_kozai * 720.0 / pi, "ECCENTRICITY": sat.ecco,
        "INCLINATION": degrees(sat.inclo), "RA_OF_ASC_NODE": degrees(sat.nodeo),
        "ARG_OF_PERICENTER": degrees(sat.argpo), "MEAN_ANOMALY": degrees(sat.mo), "BSTAR": sat.bstar,
        "MEAN_MOTION_DOT": sat.ndot * (1036800.0 / pi), "MEAN_MOTION_DDOT": sat.nddot * (2985984000.0 / 2.0 / pi),
        "EPHEMERIS_TYPE": sat.ephtype, "CLASSIFICATION_TYPE": sat.classification, "ELEMENT_SET_NO": sat.elnum,
        "REV_AT_EPOCH": sat.revnum,
    }


def tle_checksum(line: str) -> int:
    total = 0
    for ch in line[:68]:
        if ch.isdigit():
            total += int(ch)
        elif ch == "-":
            total += 1
    return total % 10


def parse_tle(text: str) -> tuple[list[OMMRecord], list[str]]:
    """Parse 2LE or 3LE text. Lines 1/2 must pass the modulo-10 checksum."""
    problems: list[str] = []
    records: list[OMMRecord] = []
    lines = [ln.rstrip() for ln in text.splitlines() if ln.strip()]
    i = 0
    while i < len(lines):
        name = None
        if not lines[i].startswith("1 "):
            if i + 1 < len(lines) and lines[i + 1].startswith("1 "):
                name = lines[i][2:].strip() if lines[i].startswith("0 ") else lines[i].strip()
                i += 1
            else:
                problems.append(f"line {i + 1}: unexpected content {lines[i][:24]!r}")
                i += 1
                continue
        if i + 1 >= len(lines):
            problems.append(f"line {i + 1}: incomplete element set")
            break
        l1, l2 = lines[i], lines[i + 1]
        i += 2
        try:
            if not (l1.startswith("1 ") and l2.startswith("2 ")):
                raise ValueError("expected line 1 / line 2 pair")
            if len(l1) < 69 or len(l2) < 69:
                raise ValueError("line shorter than 69 characters")
            for ln in (l1, l2):
                if not ln[68].isdigit() or int(ln[68]) != tle_checksum(ln):
                    raise ValueError(f"checksum mismatch on line {ln[0]}")
            sat = Satrec.twoline2rv(l1, l2)
            if sat.error:
                raise ValueError(f"SGP4 rejected element set (error {sat.error})")
            omm = satrec_to_omm(sat, name)
            rec = validate_omm(omm)
            if name:
                rec.name = name
            records.append(rec)
        except (ValueError, IndexError) as exc:
            problems.append(f"{l1[2:7].strip() or '?'}: {exc}")
    return records, problems


def sniff_and_parse(text: str) -> tuple[list[OMMRecord], list[str], str]:
    """Detect format of uploaded/fetched text. Returns (records, problems, format)."""
    t = text.lstrip()
    if t.startswith("[") or t.startswith("{"):
        recs, probs = parse_omm_json(text)
        return recs, probs, "omm-json"
    first = t.splitlines()[0] if t else ""
    if "NORAD_CAT_ID" in first.upper():
        recs, probs = parse_omm_csv(text)
        return recs, probs, "omm-csv"
    recs, probs = parse_tle(text)
    return recs, probs, "tle"


# ------------------------------------------------------------------ SATCAT

TYPE_MAP = {"PAY": "PAYLOAD", "PAYLOAD": "PAYLOAD", "R/B": "ROCKET BODY", "ROCKET BODY": "ROCKET BODY",
            "DEB": "DEBRIS", "DEBRIS": "DEBRIS", "UNK": "UNKNOWN", "UNKNOWN": "UNKNOWN", "TBA": "UNKNOWN"}

# CelesTrak SATCAT operational status codes
OPS_STATUS = {
    "+": "Operational", "-": "Nonoperational", "P": "Partially operational", "B": "Backup/standby",
    "S": "Spare", "X": "Extended mission", "D": "Decayed", "?": "Unknown",
}
ACTIVE_STATUS = {"+", "P", "B", "S", "X"}


@dataclass
class SatcatRecord:
    norad_id: int
    name: str | None
    intl_designator: str | None
    object_type: str | None
    ops_status: str | None
    owner: str | None
    launch_date: str | None
    launch_site: str | None
    decay_date: str | None
    rcs_m2: float | None
    rcs_size: str | None


def _clean(v):
    if v is None:
        return None
    v = str(v).strip()
    return v or None


def parse_satcat(text: str) -> tuple[list[SatcatRecord], list[str]]:
    problems: list[str] = []
    t = text.lstrip()
    rows = json.loads(text) if t.startswith("[") else list(csv.DictReader(io.StringIO(text)))
    out = []
    for idx, raw in enumerate(rows):
        r = {str(k).upper(): v for k, v in raw.items()}
        try:
            norad = int(float(r["NORAD_CAT_ID"]))
            rcs = _clean(r.get("RCS"))
            rcs_val = None
            try:
                rcs_val = float(rcs) if rcs is not None else None
            except ValueError:
                rcs_val = None
            otype = _clean(r.get("OBJECT_TYPE"))
            out.append(SatcatRecord(
                norad_id=norad,
                name=_clean(r.get("OBJECT_NAME") or r.get("SATNAME")),
                intl_designator=_clean(r.get("OBJECT_ID") or r.get("INTLDES")),
                object_type=TYPE_MAP.get(otype.upper(), None) if otype else None,
                ops_status=_clean(r.get("OPS_STATUS_CODE")),
                owner=_clean(r.get("OWNER") or r.get("COUNTRY")),
                launch_date=_clean(r.get("LAUNCH_DATE") or r.get("LAUNCH")),
                launch_site=_clean(r.get("LAUNCH_SITE") or r.get("SITE")),
                decay_date=_clean(r.get("DECAY_DATE") or r.get("DECAY")),
                rcs_m2=rcs_val,
                rcs_size=_clean(r.get("RCS_SIZE")),
            ))
        except (KeyError, ValueError, TypeError) as exc:
            problems.append(f"row {idx}: {exc}")
    return out, problems


# --------------------------------------------------------------------- EOP

@dataclass
class EOPRow:
    mjd: int
    xp: float
    yp: float
    dut1: float
    lod: float
    data_type: str | None


def parse_eop_csv(text: str) -> tuple[list[EOPRow], list[str]]:
    problems: list[str] = []
    reader = csv.DictReader(io.StringIO(text))
    out = []
    for idx, raw in enumerate(reader):
        r = {str(k).strip().upper(): v for k, v in raw.items()}
        try:
            out.append(EOPRow(
                mjd=int(float(r["MJD"])), xp=float(r["X"]), yp=float(r["Y"]),
                dut1=float(r["UT1-UTC"]), lod=float(r.get("LOD") or 0.0),
                data_type=_clean(r.get("DATA_TYPE")),
            ))
        except (KeyError, ValueError, TypeError) as exc:
            problems.append(f"row {idx}: {exc}")
    return out, problems


# --------------------------------------------------------------------- CDM

_KVN = re.compile(r"^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(\[[^\]]*\])?\s*$")


@dataclass
class CDMObject:
    designator: str | None = None
    name: str | None = None
    ref_frame: str | None = None
    state_km: list[float] | None = None
    vel_km_s: list[float] | None = None
    cov_rtn_m2: list[list[float]] | None = None   # 3x3 position covariance in RTN, m^2


@dataclass
class CDM:
    tca: datetime
    miss_distance_m: float | None
    relative_speed_m_s: float | None
    collision_probability: float | None
    pc_method: str | None
    originator: str | None
    message_id: str | None
    hbr_m: float | None
    objects: list[CDMObject]
    raw: dict


def parse_cdm_kvn(text: str) -> CDM:
    header: dict = {}
    objs: list[CDMObject] = []
    cur: dict | None = None
    sections: list[dict] = []
    for line in text.splitlines():
        if not line.strip() or line.strip().startswith("COMMENT"):
            m = re.search(r"HBR\s*[=:]\s*([0-9.]+)", line, re.I)
            if m:
                header.setdefault("HBR_FROM_COMMENT", m.group(1))
            continue
        m = _KVN.match(line)
        if not m:
            continue
        key, value = m.group(1), m.group(2)
        if key == "OBJECT":
            cur = {"OBJECT": value}
            sections.append(cur)
            continue
        (cur if cur is not None else header)[key] = value
    if "TCA" not in header:
        raise ValueError("CDM has no TCA")
    if len(sections) != 2:
        raise ValueError("CDM must contain OBJECT1 and OBJECT2 sections")

    def fnum(d, k):
        try:
            return float(d[k]) if d.get(k) not in (None, "") else None
        except ValueError:
            return None

    for sec in sections:
        o = CDMObject(designator=sec.get("OBJECT_DESIGNATOR"), name=sec.get("OBJECT_NAME"),
                      ref_frame=sec.get("REF_FRAME"))
        if all(sec.get(k) for k in ("X", "Y", "Z", "X_DOT", "Y_DOT", "Z_DOT")):
            o.state_km = [float(sec["X"]), float(sec["Y"]), float(sec["Z"])]
            o.vel_km_s = [float(sec["X_DOT"]), float(sec["Y_DOT"]), float(sec["Z_DOT"])]
        keys = ("CR_R", "CT_R", "CT_T", "CN_R", "CN_T", "CN_N")
        if all(sec.get(k) for k in keys):
            rr, tr, tt, nr, nt, nn = (float(sec[k]) for k in keys)
            o.cov_rtn_m2 = [[rr, tr, nr], [tr, tt, nt], [nr, nt, nn]]
        objs.append(o)
    hbr = fnum(header, "HBR") or fnum(header, "HBR_FROM_COMMENT")
    return CDM(
        tca=parse_epoch(header["TCA"]),
        miss_distance_m=fnum(header, "MISS_DISTANCE"),
        relative_speed_m_s=fnum(header, "RELATIVE_SPEED"),
        collision_probability=fnum(header, "COLLISION_PROBABILITY"),
        pc_method=header.get("COLLISION_PROBABILITY_METHOD"),
        originator=header.get("ORIGINATOR"),
        message_id=header.get("MESSAGE_ID"),
        hbr_m=hbr,
        objects=objs,
        raw={"header": header, "objects": sections},
    )
