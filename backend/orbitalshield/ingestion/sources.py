"""External data sources with usage-policy guards.

CelesTrak (no account):
  * GP data is regenerated every 2 hours. Since 2026 a repeat download of the
    same query before the next update returns HTTP 403, and more than 50 HTTP
    errors (301/403/404) in 2 hours puts the client IP on a firewall.
  * The guard below therefore (1) refuses to call a URL again before
    ``celestrak_min_interval_s`` has passed since its last attempt, (2) stops
    all CelesTrak traffic once ``celestrak_max_errors_per_2h`` errors were
    recorded, (3) never follows redirects or retries automatically, and
    (4) pauses between consecutive requests. The policy is checked against the
    ingestion log in the database, so it survives restarts.

Space-Track (free account, optional): full catalogue, GP history, SATCAT,
decay/TIP and public CDMs, via the ``spacetrack`` package which enforces
Space-Track's own request-rate limits.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import timedelta
from urllib.parse import quote

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..core.timeutil import utcnow
from ..models import IngestionRun


class SourceUnavailable(Exception):
    """The source could not be reached or refused the request."""


class PolicyBlocked(Exception):
    """OrbitalShield's own guard refused the request to respect usage policy."""


@dataclass
class FetchResult:
    url: str
    status: int
    text: str


def celestrak_gp_url(dataset: str) -> str:
    """dataset is 'GROUP=active', 'SPECIAL=DECAYING', 'CATNR=25544', …"""
    s = get_settings()
    key, _, value = dataset.partition("=")
    key = key.strip().upper()
    if key not in ("GROUP", "SPECIAL", "CATNR", "INTDES", "NAME"):
        raise ValueError(f"unsupported CelesTrak query {dataset!r}")
    return f"{s.celestrak_base}/NORAD/elements/gp.php?{key}={quote(value.strip())}&FORMAT=JSON"


def policy_check(session: Session, source: str, url: str, min_interval_s: int) -> None:
    """Raise PolicyBlocked if contacting ``url`` now would break the source's policy."""
    s = get_settings()
    now = utcnow()
    last = session.scalar(
        select(IngestionRun).where(IngestionRun.source == source, IngestionRun.url == url,
                                   IngestionRun.http_status.is_not(None))
        .order_by(IngestionRun.started_at.desc()).limit(1))
    if last is not None:
        next_ok = last.started_at + timedelta(seconds=min_interval_s)
        if now < next_ok:
            raise PolicyBlocked(
                f"Last request to this dataset was at {last.started_at:%Y-%m-%d %H:%M} UTC. "
                f"{source} updates at most every {min_interval_s // 60} min; next request allowed after "
                f"{next_ok:%Y-%m-%d %H:%M} UTC.")
    if source == "celestrak":
        errors = session.scalar(
            select(func.count(IngestionRun.id)).where(
                IngestionRun.source == "celestrak",
                IngestionRun.started_at >= now - timedelta(hours=2),
                IngestionRun.http_status >= 300))
        if errors and errors >= s.celestrak_max_errors_per_2h:
            raise PolicyBlocked(
                f"{errors} CelesTrak HTTP errors in the last 2 h. All CelesTrak requests are paused to stay far "
                "below the 50-error firewall threshold. They resume automatically when the window clears.")


_last_request_at = 0.0


def http_get(url: str, timeout: float = 90.0) -> FetchResult:
    global _last_request_at
    s = get_settings()
    pause = s.celestrak_request_pause_s - (time.monotonic() - _last_request_at)
    if pause > 0:
        time.sleep(pause)
    headers = {"User-Agent": s.http_user_agent + (f" {s.contact_email}" if s.contact_email else "")}
    try:
        with httpx.Client(timeout=timeout, follow_redirects=False, headers=headers) as client:
            resp = client.get(url)
    except httpx.HTTPError as exc:
        raise SourceUnavailable(f"Could not reach {httpx.URL(url).host}: {exc.__class__.__name__}: {exc}") from exc
    finally:
        _last_request_at = time.monotonic()
    return FetchResult(url=url, status=resp.status_code, text=resp.text)


def describe_http_status(status: int, source: str) -> str:
    if status == 403 and source == "celestrak":
        return ("HTTP 403 — CelesTrak's one-download-per-update policy: this dataset was already downloaded "
                "since its last update. Data in the database is still the latest available.")
    if status in (301, 302, 307, 308):
        return f"HTTP {status} redirect — the configured URL is outdated. Check OS_CELESTRAK_BASE."
    if status == 404:
        return "HTTP 404 — dataset name not found at the source."
    if status == 429:
        return "HTTP 429 — rate limited by the source."
    if status >= 500:
        return f"HTTP {status} — the source reported a server error."
    return f"HTTP {status}"


# ------------------------------------------------------------- Space-Track

def spacetrack_configured() -> bool:
    s = get_settings()
    return bool(s.spacetrack_identity and s.spacetrack_password)


def spacetrack_client():
    if not spacetrack_configured():
        raise SourceUnavailable("Space-Track credentials are not configured (OS_SPACETRACK_IDENTITY / "
                                "OS_SPACETRACK_PASSWORD).")
    try:
        from spacetrack import SpaceTrackClient
    except ImportError as exc:  # pragma: no cover
        raise SourceUnavailable("The 'spacetrack' package is not installed.") from exc
    s = get_settings()
    return SpaceTrackClient(identity=s.spacetrack_identity, password=s.spacetrack_password)


SPACETRACK_QUERIES = {
    # On-orbit catalogue, element sets newer than 30 days (Space-Track's recommended full-catalogue query).
    "gp": dict(cls="gp", kwargs=dict(decay_date="null-val", epoch=">now-30", orderby="norad_cat_id", format="json")),
    "satcat": dict(cls="satcat", kwargs=dict(current="Y", orderby="norad_cat_id", format="json")),
    # Tracking and Impact Prediction messages (official re-entry predictions), newest first.
    "tip": dict(cls="tip", kwargs=dict(orderby="msg_epoch desc", limit=300, format="json")),
    # Public conjunction data messages (summary: TCA, minimum range, Pc as reported by 18th/19th SDS).
    "cdm_public": dict(cls="cdm_public", kwargs=dict(tca=">now", orderby="tca asc", limit=1000, format="json")),
}


def spacetrack_fetch(query_key: str, **overrides) -> str:
    spec = SPACETRACK_QUERIES[query_key]
    kwargs = {**spec["kwargs"], **overrides}
    try:
        client = spacetrack_client()
        fn = getattr(client, spec["cls"])
        data = fn(**kwargs)
    except SourceUnavailable:
        raise
    except Exception as exc:  # network, auth, HTTP status
        raise SourceUnavailable(f"Space-Track request failed: {exc.__class__.__name__}: {exc}") from exc
    return data if isinstance(data, str) else "\n".join(data)


def spacetrack_gp_history(norad_id: int, days: int = 90) -> str:
    try:
        client = spacetrack_client()
        return client.gp_history(norad_cat_id=norad_id, epoch=f">now-{int(days)}", orderby="epoch asc", format="json")
    except SourceUnavailable:
        raise
    except Exception as exc:
        raise SourceUnavailable(f"Space-Track request failed: {exc.__class__.__name__}: {exc}") from exc
