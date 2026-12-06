"""Synchronise physical characteristics from ESA DISCOS into provider_records.

Scopes
  object    one or more NORAD numbers (profile "Fetch from ESA DISCOS")
  missing   catalogue objects that have no DISCOS record yet
  stale     records older than OS_DISCOS_REFRESH_DAYS
  payloads  payloads currently on orbit

Synthetic (demonstration) objects are never sent to ESA. Requests are batched
(up to 100 NORAD numbers per request), paced, and capped per run; the run is
logged in provider_syncs whatever its outcome.
"""
from __future__ import annotations

from datetime import timedelta
from typing import Callable

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..core.timeutil import utcnow
from ..ingestion import discos
from ..models import ProviderRecord, ProviderSync, SpaceObject
from .reconcile import store_discos_results

SCOPES = ("object", "missing", "stale", "payloads")


def select_objects(session: Session, scope: str, norad_ids: list[int] | None = None,
                   limit: int | None = None) -> tuple[list[int], int]:
    """(NORAD numbers to request, number of synthetic objects excluded)."""
    s = get_settings()
    real = SpaceObject.is_synthetic.is_(False)
    if scope == "object":
        ids = sorted(set(norad_ids or []))
        rows = list(session.scalars(select(SpaceObject).where(SpaceObject.norad_id.in_(ids))))
        synthetic = sum(1 for o in rows if o.is_synthetic)
        return [o.norad_id for o in rows if not o.is_synthetic], synthetic
    have = select(ProviderRecord.norad_id).where(ProviderRecord.provider == discos.PROVIDER)
    if scope == "missing":
        stmt = select(SpaceObject.norad_id).where(real, SpaceObject.norad_id.not_in(have))
    elif scope == "stale":
        cutoff = utcnow() - timedelta(days=s.discos_refresh_days)
        old = select(ProviderRecord.norad_id).where(ProviderRecord.provider == discos.PROVIDER,
                                                    ProviderRecord.retrieved_at < cutoff)
        stmt = select(SpaceObject.norad_id).where(real, or_(SpaceObject.norad_id.in_(old),
                                                            SpaceObject.norad_id.not_in(have)))
    elif scope == "payloads":
        stmt = select(SpaceObject.norad_id).where(real, SpaceObject.object_type == "PAYLOAD",
                                                  SpaceObject.decay_date.is_(None))
    else:
        raise ValueError(f"unknown scope {scope!r}; use one of {SCOPES}")
    ids = list(session.scalars(stmt.order_by(SpaceObject.norad_id)))
    return (ids[:limit] if limit else ids), 0


def sync(session: Session, scope: str = "missing", norad_ids: list[int] | None = None, limit: int | None = None,
         progress: Callable[[float], None] | None = None, client: discos.DiscosClient | None = None) -> ProviderSync:
    s = get_settings()
    if client is None:
        client = discos.DiscosClient.from_settings()     # raises DiscosNotConfigured
    ids, synthetic = select_objects(session, scope, norad_ids, limit)
    label = scope if scope != "object" else f"object {','.join(map(str, (norad_ids or [])[:5]))}"
    run = ProviderSync(provider=discos.PROVIDER, scope=label, started_at=utcnow(), status="running",
                       requested_objects=len(ids))
    session.add(run)
    session.commit()
    notes = []
    if synthetic:
        notes.append(f"{synthetic} synthetic object(s) not sent to ESA")
    if not ids:
        run.status, run.finished_at = "ok", utcnow()
        run.message = "; ".join(notes + ["nothing to request"])
        session.commit()
        return run

    objects = {o.norad_id: o for o in session.scalars(select(SpaceObject).where(SpaceObject.norad_id.in_(ids)))}
    size = max(1, min(100, s.discos_page_size))
    batches = [ids[i:i + size] for i in range(0, len(ids), size)]
    budget = s.discos_max_requests_per_sync
    done = 0
    status = "ok"
    without_relationships = False
    try:
        for k, batch in enumerate(batches):
            if client.requests_made >= budget:
                status = "partial"
                notes.append(f"request budget of {budget} reached; {len(ids) - done} objects left for the next run")
                break
            data, included, include_used = client.objects_by_satno(batch, page_size=size)
            without_relationships |= not include_used
            res = store_discos_results(session, batch, data, included, objects, include_used)
            run.found += res["found"]
            run.not_found += res["not_found"]
            done += len(batch)
            run.requests, run.successful_requests, run.http_status = (client.requests_made, client.successful_requests,
                                                                      client.last_status)
            session.commit()
            if progress:
                progress((k + 1) / len(batches))
    except discos.DiscosAuthError as exc:
        status = "failed"
        notes.append(str(exc))
    except discos.DiscosRateLimited as exc:
        status = "partial" if done else "failed"
        run.rate_limited = True
        notes.append(str(exc) + "; the remaining objects are requested on the next run")
    except discos.DiscosError as exc:
        status = "partial" if done else "failed"
        notes.append(str(exc))
    if without_relationships:
        notes.append("launch/re-entry/operator relationships were not accepted by the API and were skipped")
    run.requests, run.successful_requests, run.http_status = (client.requests_made, client.successful_requests,
                                                              client.last_status)
    run.status, run.finished_at = status, utcnow()
    run.message = "; ".join(notes + [f"{run.found} found, {run.not_found} not in DISCOS"])
    session.commit()
    return run


def status(session: Session) -> dict:
    """Connection state shown on the Data Sources page. 'Connected' only after a real successful request."""
    configured = discos.discos_configured()
    last = session.scalar(select(ProviderSync).where(ProviderSync.provider == discos.PROVIDER)
                          .order_by(ProviderSync.started_at.desc()).limit(1))
    last_ok = session.scalar(select(ProviderSync).where(ProviderSync.provider == discos.PROVIDER,
                                                        ProviderSync.successful_requests > 0)
                             .order_by(ProviderSync.started_at.desc()).limit(1))
    records = session.scalar(select(ProviderRecord.id).where(ProviderRecord.provider == discos.PROVIDER).limit(1))
    if not configured:
        state, label = "not-configured", "ESA DISCOS — Not configured"
    elif last and last.successful_requests == 0 and last.status in ("failed", "partial"):
        state, label = "error", "ESA DISCOS — Error"
    elif last_ok:
        state, label = "connected", "ESA DISCOS — Connected"
    else:
        state, label = "configured", "ESA DISCOS — Configured, not yet verified"
    return {
        "key": discos.PROVIDER, "name": discos.PROVIDER_LABEL, "state": state, "label": label,
        "auth": "token configured" if configured else "OS_DISCOS_TOKEN not set",
        "last_success": last_ok.finished_at.isoformat() if last_ok and last_ok.finished_at else None,
        "last_dataset": f"objects ({last_ok.scope}): {last_ok.found} found" if last_ok else None,
        "last_error": last.message if last and last.status in ("failed", "partial") else None,
        "next_allowed": None,
        "has_records": bool(records),
        "categories": ["Mass", "Dimensions and shape", "Cross-sections", "Mission", "Operators",
                       "Launch (site, vehicle)", "Re-entry"],
        "attribution": discos.ATTRIBUTION,
    }
