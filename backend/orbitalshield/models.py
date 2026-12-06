"""Database schema.

Design principles:
* Element sets are append-only history: one row per (object, epoch, source).
  Nothing is overwritten, so historical analysis improves with every update.
* Every analytical row stores its provenance: the element sets it used, the
  method name/version, and the time it was computed.
* Synthetic (demo / simulation) data is flagged at the object level and can
  never be mistaken for catalog data.
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (JSON, Boolean, DateTime, Float, ForeignKey, Index, Integer, String, Text,
                        TypeDecorator, UniqueConstraint)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


class UTCDateTime(TypeDecorator):
    """Stores naive UTC, always returns timezone-aware UTC datetimes."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is not None:
            value = value.astimezone(timezone.utc).replace(tzinfo=None)
        return value

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _now() -> datetime:
    return datetime.now(timezone.utc)


class SpaceObject(Base):
    __tablename__ = "space_objects"

    norad_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str | None] = mapped_column(String(64))
    intl_designator: Mapped[str | None] = mapped_column(String(16), index=True)
    # From SATCAT when available: PAYLOAD / ROCKET BODY / DEBRIS / UNKNOWN; NULL = not loaded.
    object_type: Mapped[str | None] = mapped_column(String(16), index=True)
    ops_status: Mapped[str | None] = mapped_column(String(2))
    owner: Mapped[str | None] = mapped_column(String(16))
    launch_date: Mapped[str | None] = mapped_column(String(10))
    launch_site: Mapped[str | None] = mapped_column(String(16))
    decay_date: Mapped[str | None] = mapped_column(String(10))
    rcs_m2: Mapped[float | None] = mapped_column(Float)
    rcs_size: Mapped[str | None] = mapped_column(String(8))
    satcat_source: Mapped[str | None] = mapped_column(String(64))
    satcat_updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime)

    is_synthetic: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    first_seen: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, onupdate=_now)

    # Denormalised from the latest element set for fast catalogue queries.
    latest_elset_id: Mapped[int | None] = mapped_column(Integer)
    latest_epoch: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)
    regime: Mapped[str | None] = mapped_column(String(8), index=True)
    apogee_km: Mapped[float | None] = mapped_column(Float)
    perigee_km: Mapped[float | None] = mapped_column(Float)
    period_min: Mapped[float | None] = mapped_column(Float)
    inclination: Mapped[float | None] = mapped_column(Float)
    elset_count: Mapped[int] = mapped_column(Integer, default=0)

    element_sets: Mapped[list["ElementSet"]] = relationship(back_populates="obj", cascade="all, delete-orphan")


class ElementSet(Base):
    __tablename__ = "element_sets"
    __table_args__ = (
        UniqueConstraint("norad_id", "epoch", "source", name="uq_elset"),
        Index("ix_elset_norad_epoch", "norad_id", "epoch"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    norad_id: Mapped[int] = mapped_column(ForeignKey("space_objects.norad_id", ondelete="CASCADE"))
    epoch: Mapped[datetime] = mapped_column(UTCDateTime)
    source: Mapped[str] = mapped_column(String(64))
    fetched_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    ingestion_run_id: Mapped[int | None] = mapped_column(Integer)

    mean_motion: Mapped[float] = mapped_column(Float)          # rev/day
    eccentricity: Mapped[float] = mapped_column(Float)
    inclination: Mapped[float] = mapped_column(Float)          # deg
    raan: Mapped[float] = mapped_column(Float)                 # deg
    arg_of_pericenter: Mapped[float] = mapped_column(Float)    # deg
    mean_anomaly: Mapped[float] = mapped_column(Float)         # deg
    bstar: Mapped[float] = mapped_column(Float, default=0.0)
    mean_motion_dot: Mapped[float] = mapped_column(Float, default=0.0)
    mean_motion_ddot: Mapped[float] = mapped_column(Float, default=0.0)
    element_set_no: Mapped[int | None] = mapped_column(Integer)
    rev_at_epoch: Mapped[int | None] = mapped_column(Integer)
    classification: Mapped[str | None] = mapped_column(String(1))
    ephemeris_type: Mapped[int | None] = mapped_column(Integer)

    # Derived at ingestion (WGS-72, SGP4 un-Kozai'd mean motion)
    semi_major_axis_km: Mapped[float | None] = mapped_column(Float)
    period_min: Mapped[float | None] = mapped_column(Float)
    apogee_km: Mapped[float | None] = mapped_column(Float)
    perigee_km: Mapped[float | None] = mapped_column(Float)

    obj: Mapped[SpaceObject] = relationship(back_populates="element_sets")


class GroupMembership(Base):
    """Constellation / group assignment with traceable origin."""

    __tablename__ = "group_memberships"
    __table_args__ = (UniqueConstraint("group_key", "norad_id", "method", name="uq_membership"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_key: Mapped[str] = mapped_column(String(32), index=True)
    norad_id: Mapped[int] = mapped_column(ForeignKey("space_objects.norad_id", ondelete="CASCADE"), index=True)
    method: Mapped[str] = mapped_column(String(32))     # 'source-group' | 'name-pattern' | 'synthetic'
    evidence: Mapped[str | None] = mapped_column(String(128))
    first_seen: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    last_seen: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)


class IngestionRun(Base):
    __tablename__ = "ingestion_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    source: Mapped[str] = mapped_column(String(32), index=True)      # celestrak | spacetrack | file | synthetic
    dataset: Mapped[str] = mapped_column(String(128), index=True)
    url: Mapped[str | None] = mapped_column(String(512))
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    status: Mapped[str] = mapped_column(String(16), default="running")  # ok | skipped | failed | running
    http_status: Mapped[int | None] = mapped_column(Integer)
    received: Mapped[int] = mapped_column(Integer, default=0)
    valid: Mapped[int] = mapped_column(Integer, default=0)
    invalid: Mapped[int] = mapped_column(Integer, default=0)
    new_objects: Mapped[int] = mapped_column(Integer, default=0)
    new_element_sets: Mapped[int] = mapped_column(Integer, default=0)
    message: Mapped[str | None] = mapped_column(Text)


class ConjunctionRun(Base):
    __tablename__ = "conjunction_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    status: Mapped[str] = mapped_column(String(16), default="running")
    window_start: Mapped[datetime] = mapped_column(UTCDateTime)
    window_end: Mapped[datetime] = mapped_column(UTCDateTime)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    object_count: Mapped[int] = mapped_column(Integer, default=0)
    candidate_pairs: Mapped[int] = mapped_column(Integer, default=0)
    events_found: Mapped[int] = mapped_column(Integer, default=0)
    method: Mapped[str] = mapped_column(String(128), default="")
    message: Mapped[str | None] = mapped_column(Text)


class ConjunctionEvent(Base):
    __tablename__ = "conjunction_events"
    __table_args__ = (Index("ix_conj_tca", "tca"), Index("ix_conj_pair", "primary_id", "secondary_id"))

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    run_id: Mapped[int | None] = mapped_column(ForeignKey("conjunction_runs.id", ondelete="CASCADE"), index=True)
    origin: Mapped[str] = mapped_column(String(32), default="screening")  # screening | cdm-upload
    primary_id: Mapped[int] = mapped_column(Integer)
    secondary_id: Mapped[int] = mapped_column(Integer)
    tca: Mapped[datetime] = mapped_column(UTCDateTime)
    miss_distance_km: Mapped[float] = mapped_column(Float)
    relative_speed_km_s: Mapped[float] = mapped_column(Float)
    radial_km: Mapped[float] = mapped_column(Float)
    in_track_km: Mapped[float] = mapped_column(Float)
    cross_track_km: Mapped[float] = mapped_column(Float)
    primary_elset_id: Mapped[int | None] = mapped_column(Integer)
    secondary_elset_id: Mapped[int | None] = mapped_column(Integer)
    primary_epoch: Mapped[datetime | None] = mapped_column(UTCDateTime)
    secondary_epoch: Mapped[datetime | None] = mapped_column(UTCDateTime)
    screening_tier: Mapped[str] = mapped_column(String(12), index=True)   # LOW|MODERATE|HIGH|CRITICAL
    tier_reason: Mapped[str | None] = mapped_column(Text)
    data_confidence: Mapped[str | None] = mapped_column(String(16))
    pc: Mapped[float | None] = mapped_column(Float)
    pc_method: Mapped[str | None] = mapped_column(String(64))
    pc_status: Mapped[str] = mapped_column(String(24), default="unavailable")  # unavailable|computed|experimental|reported
    pc_note: Mapped[str | None] = mapped_column(Text)
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    # Reserved for the partner AI risk model. Core never writes these.
    risk_score: Mapped[float | None] = mapped_column(Float)
    risk_class: Mapped[str | None] = mapped_column(String(16))
    explanation: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)


class OrbitalEvent(Base):
    """Maneuver candidates, anomalies, fragmentation candidates, decay watch."""

    __tablename__ = "orbital_events"
    __table_args__ = (Index("ix_oev_kind_time", "kind", "event_time"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kind: Mapped[str] = mapped_column(String(32))
    norad_id: Mapped[int | None] = mapped_column(Integer, index=True)
    event_time: Mapped[datetime] = mapped_column(UTCDateTime)
    detected_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    label: Mapped[str] = mapped_column(String(160))
    method: Mapped[str] = mapped_column(String(128))
    score: Mapped[float | None] = mapped_column(Float)
    evidence: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(16), default="unverified")  # unverified|confirmed|dismissed
    fingerprint: Mapped[str] = mapped_column(String(128), unique=True)


class ReentryEstimate(Base):
    __tablename__ = "reentry_estimates"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    norad_id: Mapped[int] = mapped_column(Integer, index=True)
    computed_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    method: Mapped[str] = mapped_column(String(64))
    basis_epoch: Mapped[datetime] = mapped_column(UTCDateTime)
    perigee_km: Mapped[float] = mapped_column(Float)
    apogee_km: Mapped[float] = mapped_column(Float)
    nominal: Mapped[datetime | None] = mapped_column(UTCDateTime)
    window_start: Mapped[datetime | None] = mapped_column(UTCDateTime)
    window_end: Mapped[datetime | None] = mapped_column(UTCDateTime)
    details: Mapped[dict] = mapped_column(JSON, default=dict)


class PopulationSnapshot(Base):
    __tablename__ = "population_snapshots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    taken_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, index=True)
    counts: Mapped[dict] = mapped_column(JSON, default=dict)
    note: Mapped[str | None] = mapped_column(String(128))


class EOPRecord(Base):
    __tablename__ = "eop"

    mjd: Mapped[int] = mapped_column(Integer, primary_key=True)
    xp_arcsec: Mapped[float] = mapped_column(Float)
    yp_arcsec: Mapped[float] = mapped_column(Float)
    dut1_s: Mapped[float] = mapped_column(Float)
    lod_s: Mapped[float] = mapped_column(Float, default=0.0)
    data_type: Mapped[str | None] = mapped_column(String(2))  # O observed / P predicted


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, index=True)
    level: Mapped[str] = mapped_column(String(12))   # info|warning|critical
    kind: Mapped[str] = mapped_column(String(32))
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str | None] = mapped_column(Text)
    link: Mapped[str | None] = mapped_column(String(200))
    read: Mapped[bool] = mapped_column(Boolean, default=False)


class SettingRow(Base):
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON)


class Job(Base):
    __tablename__ = "jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kind: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default="queued")  # queued|running|done|failed
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    message: Mapped[str | None] = mapped_column(Text)
    result: Mapped[dict] = mapped_column(JSON, default=dict)


class Report(Base):
    __tablename__ = "reports"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    kind: Mapped[str] = mapped_column(String(16))
    period_start: Mapped[datetime] = mapped_column(UTCDateTime)
    period_end: Mapped[datetime] = mapped_column(UTCDateTime)
    content: Mapped[dict] = mapped_column(JSON, default=dict)


class ProviderRecord(Base):
    """What one external provider says about one catalogued object (e.g. ESA DISCOS).

    Kept separate from SpaceObject so that no provider can overwrite another's
    values: the object profile shows every source side by side with its
    provenance and flags disagreements instead of silently picking one.
    """
    __tablename__ = "provider_records"
    __table_args__ = (UniqueConstraint("provider", "norad_id", name="uq_provider_norad"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    provider: Mapped[str] = mapped_column(String(32), index=True)          # esa-discos
    norad_id: Mapped[int] = mapped_column(Integer, index=True)
    status: Mapped[str] = mapped_column(String(16), default="found")       # found | not-found
    external_id: Mapped[str | None] = mapped_column(String(64))           # provider's own record id
    cospar_id: Mapped[str | None] = mapped_column(String(16))
    name: Mapped[str | None] = mapped_column(String(128))
    attributes: Mapped[dict] = mapped_column(JSON, default=dict)           # normalised values + units
    raw: Mapped[dict] = mapped_column(JSON, default=dict)                  # provider attributes as received
    identity: Mapped[dict] = mapped_column(JSON, default=dict)             # how the record was matched
    source_updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    retrieved_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)


class ProviderSync(Base):
    """One synchronisation attempt with an external provider (request log)."""
    __tablename__ = "provider_syncs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    provider: Mapped[str] = mapped_column(String(32), index=True)
    scope: Mapped[str] = mapped_column(String(64))
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    status: Mapped[str] = mapped_column(String(16), default="running")     # ok | partial | failed | skipped | running
    requests: Mapped[int] = mapped_column(Integer, default=0)
    successful_requests: Mapped[int] = mapped_column(Integer, default=0)
    requested_objects: Mapped[int] = mapped_column(Integer, default=0)
    found: Mapped[int] = mapped_column(Integer, default=0)
    not_found: Mapped[int] = mapped_column(Integer, default=0)
    http_status: Mapped[int | None] = mapped_column(Integer)
    rate_limited: Mapped[bool] = mapped_column(Boolean, default=False)
    message: Mapped[str | None] = mapped_column(Text)


class ModelAssignment(Base):
    """Analyst-verified mapping of an object to a 3D model (overrides automatic matching)."""
    __tablename__ = "model_assignments"

    norad_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    model_id: Mapped[str] = mapped_column(String(64))
    accuracy: Mapped[str] = mapped_column(String(16))                      # exact | representative | generic
    note: Mapped[str | None] = mapped_column(Text)
    assigned_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now)
