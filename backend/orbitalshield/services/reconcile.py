"""Multi-source identity resolution and field-level provenance.

Identity: records from different providers are joined on the NORAD catalogue
number and then checked against the international (COSPAR) designator. Names
are compared for information only and never used to match.

Provenance: each characteristic is returned with every value any source holds
for it (provider, external id, source time, retrieval time). When sources
disagree the field is marked as a conflict; no value is picked silently and no
missing value is filled in.
"""
from __future__ import annotations

import re
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..ingestion import discos
from ..ingestion.parsers import OPS_STATUS
from ..models import ElementSet, GroupMembership, ProviderRecord, SpaceObject
from ..core.timeutil import utcnow

SOURCE_LABEL = {
    "celestrak-satcat": "CelesTrak SATCAT",
    "spacetrack-satcat": "Space-Track SATCAT",
    "synthetic-demo": "Synthetic demonstration data",
    discos.PROVIDER: discos.PROVIDER_LABEL,
}


def source_label(key: str | None) -> str:
    if not key:
        return "unknown source"
    if key in SOURCE_LABEL:
        return SOURCE_LABEL[key]
    if key.startswith("celestrak"):
        return "CelesTrak GP"
    if key.startswith("spacetrack"):
        return "Space-Track GP"
    if key.startswith("file"):
        return "Imported file"
    if key.startswith("synthetic"):
        return "Synthetic demonstration data"
    return key


_COSPAR_FULL = re.compile(r"^\s*(\d{4})-?(\d{3})([A-Z]{1,3})\s*$")
_COSPAR_SHORT = re.compile(r"^\s*(\d{2})(\d{3})([A-Z]{1,3})\s*$")


def normalize_cospar(value: str | None) -> str | None:
    """'1998-067A', '1998067A', '98067A' -> '1998-067A'. Unparseable -> None."""
    if not value:
        return None
    v = str(value).strip().upper()
    m = _COSPAR_FULL.match(v)
    if m:
        return f"{m.group(1)}-{m.group(2)}{m.group(3)}"
    m = _COSPAR_SHORT.match(v)
    if m:
        yy = int(m.group(1))
        year = 1900 + yy if yy >= 57 else 2000 + yy
        return f"{year}-{m.group(2)}{m.group(3)}"
    return None


def normalize_name(value: str | None) -> str:
    return re.sub(r"[^A-Z0-9]", "", (value or "").upper())


# DISCOS object classes -> SATCAT object types (mission-related objects are DEB in SATCAT).
DISCOS_CLASS_TO_TYPE = {
    "Payload": "PAYLOAD",
    "Rocket Body": "ROCKET BODY",
    "Payload Debris": "DEBRIS", "Payload Fragmentation Debris": "DEBRIS", "Payload Mission Related Object": "DEBRIS",
    "Rocket Debris": "DEBRIS", "Rocket Fragmentation Debris": "DEBRIS", "Rocket Mission Related Object": "DEBRIS",
    "Other Debris": "DEBRIS", "Other Mission Related Object": "DEBRIS",
    "Unknown": "UNKNOWN",
}


def check_identity(o: SpaceObject, norm: dict) -> dict:
    """How a provider record relates to the catalogue object it was joined to."""
    ours = normalize_cospar(o.intl_designator)
    theirs = normalize_cospar(norm.get("cospar_id"))
    if ours and theirs:
        cospar = "match" if ours == theirs else "mismatch"
    else:
        cospar = "unavailable"
    names = None
    if o.name and norm.get("name"):
        names = "similar" if normalize_name(o.name) == normalize_name(norm["name"]) else "different"
    status = "conflict" if cospar == "mismatch" else ("verified" if cospar == "match" else "norad-only")
    return {"joined_on": "NORAD catalogue number", "cospar_check": cospar, "catalogue_cospar": ours,
            "provider_cospar": theirs, "name_check": names, "status": status}


def store_discos_results(session: Session, requested: list[int], data: list[dict], included: list[dict],
                         objects: dict[int, SpaceObject], include_used: bool = True) -> dict:
    """Upsert one ProviderRecord per requested object (found / not-found)."""
    now = utcnow()
    seen: set[int] = set()
    conflicts = 0
    existing = {r.norad_id: r for r in session.scalars(select(ProviderRecord).where(
        ProviderRecord.provider == discos.PROVIDER, ProviderRecord.norad_id.in_(requested)))}
    for res in data:
        norm = discos.normalise_object(res, included)
        sat = norm.get("satno")
        if sat is None or sat not in objects or sat in seen:
            continue
        seen.add(sat)
        ident = check_identity(objects[sat], norm)
        ident["relationships_requested"] = include_used
        conflicts += ident["status"] == "conflict"
        rec = existing.get(sat) or ProviderRecord(provider=discos.PROVIDER, norad_id=sat)
        rec.status = "found"
        rec.external_id = norm.get("external_id")
        rec.cospar_id = norm.get("cospar_id")
        rec.name = norm.get("name")
        rec.attributes = norm
        rec.raw = res.get("attributes") or {}
        rec.identity = ident
        rec.source_updated_at = discos.parse_time(norm.get("source_updated_at"))
        rec.retrieved_at = now
        session.add(rec)
    missing = [n for n in requested if n not in seen]
    for n in missing:
        rec = existing.get(n) or ProviderRecord(provider=discos.PROVIDER, norad_id=n)
        rec.status, rec.attributes, rec.raw, rec.identity = "not-found", {}, {}, {"joined_on": "NORAD catalogue number"}
        rec.external_id = rec.cospar_id = rec.name = None
        rec.source_updated_at, rec.retrieved_at = None, now
        session.add(rec)
    return {"found": len(seen), "not_found": len(missing), "identity_conflicts": conflicts}


# ------------------------------------------------------------ field provenance

def _iso(t: datetime | None) -> str | None:
    return t.isoformat() if t else None


def _val(value, provider: str, *, external_id=None, source_time=None, retrieved_at=None, note=None) -> dict | None:
    if value is None or value == "" or value == []:
        return None
    return {"value": value, "provider": provider, "external_id": external_id, "source_time": source_time,
            "retrieved_at": retrieved_at, "note": note}


def _field(key: str, label: str, unit: str | None, values: list, compare: str | None = None,
           normalise=None) -> dict:
    vals = [v for v in values if v]
    status = "available" if vals else "unavailable"
    if compare and len(vals) > 1:
        f = normalise or (lambda x: x)
        distinct = {f(v["value"]) for v in vals if f(v["value"]) is not None}
        if len(distinct) > 1:
            status = "conflict"
    return {"key": key, "label": label, "unit": unit, "values": vals, "status": status}


def characteristics(session: Session, o: SpaceObject, discos_configured: bool) -> dict:
    """Everything known about an object, grouped, with per-value provenance."""
    rec = session.scalar(select(ProviderRecord).where(ProviderRecord.provider == discos.PROVIDER,
                                                      ProviderRecord.norad_id == o.norad_id))
    es = session.get(ElementSet, o.latest_elset_id) if o.latest_elset_id else None
    groups_rows = list(session.scalars(select(GroupMembership).where(GroupMembership.norad_id == o.norad_id)))

    satcat = source_label(o.satcat_source) if o.satcat_source else None
    satcat_t = _iso(o.satcat_updated_at)
    gp = source_label(es.source) if es else None
    d = rec.attributes if rec and rec.status == "found" else {}
    dprov = discos.PROVIDER_LABEL
    dmeta = dict(external_id=rec.external_id if rec else None, source_time=_iso(rec.source_updated_at) if rec else None,
                 retrieved_at=_iso(rec.retrieved_at) if rec else None)

    id_conflict = bool(rec and (rec.identity or {}).get("status") == "conflict")

    def dv(value, note=None):
        if id_conflict:
            note = "; ".join(x for x in (note, "identity check failed: COSPAR differs from the catalogue") if x)
        return _val(value, dprov, note=note, **dmeta) if d else None

    def sv(value, note=None):
        return _val(value, satcat, retrieved_at=satcat_t, note=note) if satcat else None

    phys = d.get("physical", {}) if d else {}
    launch = d.get("launch") or {}
    reentry = d.get("reentry") or {}
    ops = d.get("operators") or []

    identity = [
        _field("name", "Name", None, [
            _val(o.name, gp or satcat or "catalogue", source_time=_iso(es.epoch) if es else None,
                 retrieved_at=_iso(es.fetched_at) if es else satcat_t),
            dv(d.get("name"))]),
        _field("cospar_id", "International designator (COSPAR)", None, [
            _val(o.intl_designator, satcat or gp or "catalogue", retrieved_at=satcat_t),
            dv(d.get("cospar_id"))], compare="exact", normalise=normalize_cospar),
        _field("vimpel_id", "Vimpel ID", None, [dv(d.get("vimpel_id"))]),
    ]
    classification = [
        _field("object_type", "Object type", None, [
            sv(o.object_type), dv(d.get("object_class"))], compare="category",
            normalise=lambda x: DISCOS_CLASS_TO_TYPE.get(x, x)),
        _field("ops_status", "Operational status", None, [
            sv(f"{OPS_STATUS.get(o.ops_status, o.ops_status)} ({o.ops_status})" if o.ops_status else None)]),
        _field("active", "Active (DISCOS)", None, [dv(None if d.get("active") is None else ("yes" if d.get("active") else "no"))]),
        _field("constellations", "Constellation / group", None, [
            _val(sorted({g.group_key for g in groups_rows}) or None, "OrbitalShield grouping",
                 note=", ".join(sorted({f"{g.group_key}: {g.method}" for g in groups_rows})) or None)]),
    ]
    physical = [
        _field(key, label, unit, [dv(phys.get(key))]) for _src, key, label, unit in discos.PHYSICAL_FIELDS
    ]
    rcs_note = None
    if o.rcs_m2 is None and o.rcs_size:
        rcs_note = "size class only"
    physical.append(_field("rcs", "Radar cross-section", "m²" if o.rcs_m2 is not None else None,
                           [sv(o.rcs_m2 if o.rcs_m2 is not None else o.rcs_size, note=rcs_note)]))
    mission = [
        _field("mission", "Mission", None, [dv(d.get("mission"))]),
        _field("owner", "Owner / source code", None, [sv(o.owner, note="SATCAT owner code")]),
        _field("operators", "Operators", None, [dv(", ".join(x["name"] for x in ops if x.get("name")) or None)]),
        _field("launch_date", "Launch date", None, [sv(o.launch_date), dv(launch.get("date"))], compare="exact"),
        _field("launch_site", "Launch site", None, [sv(o.launch_site, note="SATCAT site code"), dv(launch.get("site"))]),
        _field("launch_vehicle", "Launch vehicle", None, [dv(launch.get("vehicle"))]),
        _field("decay_date", "Decay / re-entry date", None, [sv(o.decay_date), dv(reentry.get("date"))], compare="exact"),
        _field("predicted_decay", "Predicted decay (DISCOS)", None, [dv(d.get("predicted_decay_date"))]),
    ]
    orbit = [
        _field("elements", "Orbital elements", None, [
            _val(f"epoch {es.epoch.strftime('%Y-%m-%d %H:%M:%S')} UTC", gp, external_id=str(es.id),
                 source_time=_iso(es.epoch), retrieved_at=_iso(es.fetched_at)) if es else None]),
        _field("element_history", "Stored element sets", None, [
            _val(o.elset_count, "OrbitalShield archive") if o.elset_count else None]),
    ]
    groups = [
        {"key": "identity", "label": "Identity", "fields": identity},
        {"key": "classification", "label": "Classification and status", "fields": classification},
        {"key": "physical", "label": "Physical characteristics", "fields": physical},
        {"key": "mission", "label": "Mission and ownership", "fields": mission},
        {"key": "orbit", "label": "Orbital data", "fields": orbit},
    ]
    conflicts = [{"group": g["key"], "field": f["key"], "label": f["label"],
                  "values": [{"value": v["value"], "provider": v["provider"]} for v in f["values"]]}
                 for g in groups for f in g["fields"] if f["status"] == "conflict"]

    if o.is_synthetic:
        dstate = "synthetic"
    elif not discos_configured and not rec:
        dstate = "not-configured"
    elif not rec:
        dstate = "not-synced"
    else:
        dstate = rec.status
    return {
        "norad_id": o.norad_id,
        "availability": {
            "orbit": es is not None,
            "satcat": bool(o.satcat_source and not o.is_synthetic),
            "discos": dstate,
            "element_sets": o.elset_count,
            "physical": any(f["status"] != "unavailable" for f in physical),
        },
        "discos": None if not rec else {
            "status": rec.status, "external_id": rec.external_id, "retrieved_at": _iso(rec.retrieved_at),
            "source_updated_at": _iso(rec.source_updated_at), "identity": rec.identity,
        },
        "groups": groups,
        "conflicts": conflicts,
        "attribution": [discos.ATTRIBUTION] if d else [],
        "generated_at": utcnow().isoformat(),
    }
