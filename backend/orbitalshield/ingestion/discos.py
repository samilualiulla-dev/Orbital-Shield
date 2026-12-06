"""ESA DISCOS connector (physical characteristics of catalogued objects).

DISCOSweb API (https://discosweb.esoc.esa.int/api), JSON:API format:

* authentication: ``Authorization: Bearer <personal access token>``;
* API version:    ``DiscosWeb-Api-Version: 2``;
* objects are selected with ``filter=in(satno,(25544,20580,...))``;
* pagination:     ``page[size]`` (max 100) and ``page[number]``, ``links.next``;
* too many requests are answered with HTTP 429 (+ ``Retry-After``).

The connector is deliberately conservative: one request at a time, a fixed
pause between requests, at most one wait for a short ``Retry-After`` and a
hard request budget per synchronisation. Results are cached in the database
(``provider_records``); page views never trigger requests.

Units as published by DISCOS: mass in kg, dimensions in m, cross-sections in m².
Nothing is derived or filled in: a value DISCOS does not provide stays None.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Iterable

import httpx

from ..config import get_settings

PROVIDER = "esa-discos"
PROVIDER_LABEL = "ESA DISCOS"
ATTRIBUTION = ("Data source: ESA DISCOS (Database and Information System Characterising Objects in Space), "
               "ESA Space Debris Office, https://discosweb.esoc.esa.int")

# DISCOS attribute -> (normalised key, label, unit). Only these are interpreted;
# everything else received is kept verbatim in ProviderRecord.raw.
PHYSICAL_FIELDS: list[tuple[str, str, str, str | None]] = [
    ("mass", "mass_kg", "Mass", "kg"),
    ("shape", "shape", "Shape", None),
    ("width", "width_m", "Width", "m"),
    ("height", "height_m", "Height", "m"),
    ("depth", "depth_m", "Depth", "m"),
    ("length", "length_m", "Length", "m"),
    ("diameter", "diameter_m", "Diameter", "m"),
    ("span", "span_m", "Span", "m"),
    ("xSectMax", "xsect_max_m2", "Max. cross-section", "m²"),
    ("xSectMin", "xsect_min_m2", "Min. cross-section", "m²"),
    ("xSectAvg", "xsect_avg_m2", "Avg. cross-section", "m²"),
]
DESCRIPTIVE_FIELDS: list[tuple[str, str]] = [
    ("name", "name"), ("cosparId", "cospar_id"), ("satno", "satno"), ("vimpelId", "vimpel_id"),
    ("objectClass", "object_class"), ("mission", "mission"), ("active", "active"),
    ("firstEpoch", "first_epoch"), ("predDecayDate", "predicted_decay_date"),
    ("cataloguedFragments", "catalogued_fragments"), ("onOrbitCataloguedFragments", "on_orbit_fragments"),
]
INCLUDE = "launch,launch.site,launch.vehicle,reentry,operators"


class DiscosError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class DiscosNotConfigured(DiscosError):
    pass


class DiscosAuthError(DiscosError):
    pass


class DiscosRateLimited(DiscosError):
    def __init__(self, message: str, retry_after: float | None):
        super().__init__(message, 429)
        self.retry_after = retry_after


def discos_configured() -> bool:
    return bool(get_settings().discos_token)


def _retry_after(resp: httpx.Response) -> float | None:
    for h in ("Retry-After", "X-Ratelimit-Retry-After", "X-RateLimit-Reset"):
        v = resp.headers.get(h)
        if not v:
            continue
        try:
            x = float(v)
        except ValueError:
            continue
        # X-RateLimit-Reset is sometimes an epoch timestamp
        if x > 10 ** 9:
            x = x - time.time()
        return max(0.0, x)
    return None


@dataclass
class DiscosClient:
    token: str
    base_url: str = "https://discosweb.esoc.esa.int/api"
    api_version: str = "2"
    min_interval_s: float = 3.0
    max_wait_s: float = 60.0
    timeout_s: float = 40.0
    transport: httpx.BaseTransport | None = None
    sleep: Callable[[float], None] = time.sleep
    requests_made: int = 0
    successful_requests: int = 0
    last_status: int | None = None
    _last_at: float = field(default=0.0, repr=False)

    @classmethod
    def from_settings(cls, **overrides) -> "DiscosClient":
        s = get_settings()
        if not s.discos_token:
            raise DiscosNotConfigured("ESA DISCOS — Not configured: set OS_DISCOS_TOKEN in backend/.env")
        return cls(token=s.discos_token, base_url=s.discos_url.rstrip("/"), api_version=s.discos_api_version,
                   min_interval_s=s.discos_min_interval_s, max_wait_s=s.discos_max_wait_s, **overrides)

    def _headers(self) -> dict:
        s = get_settings()
        return {"Authorization": f"Bearer {self.token}", "DiscosWeb-Api-Version": self.api_version,
                "Accept": "application/vnd.api+json, application/json", "User-Agent": s.http_user_agent}

    def _pace(self):
        wait = self.min_interval_s - (time.monotonic() - self._last_at)
        if self._last_at and wait > 0:
            self.sleep(wait)

    def get(self, url: str, params: dict | None = None) -> dict:
        """One GET with pacing, a single wait on a short Retry-After, and typed errors."""
        for attempt in (1, 2):
            self._pace()
            self.requests_made += 1
            try:
                with httpx.Client(timeout=self.timeout_s, transport=self.transport, follow_redirects=False) as c:
                    resp = c.get(url, params=params, headers=self._headers())
            except httpx.HTTPError as exc:
                self.last_status = None
                raise DiscosError(f"Could not reach ESA DISCOS: {exc.__class__.__name__}: {exc}") from exc
            finally:
                self._last_at = time.monotonic()
            self.last_status = resp.status_code
            if resp.status_code == 200:
                self.successful_requests += 1
                try:
                    return resp.json()
                except ValueError as exc:
                    raise DiscosError("ESA DISCOS returned a response that is not JSON", 200) from exc
            if resp.status_code in (401, 403):
                raise DiscosAuthError(f"ESA DISCOS rejected the token (HTTP {resp.status_code}). Check OS_DISCOS_TOKEN.",
                                      resp.status_code)
            if resp.status_code == 429:
                ra = _retry_after(resp)
                if attempt == 1 and ra is not None and ra <= self.max_wait_s:
                    self.sleep(ra + 0.5)
                    continue
                raise DiscosRateLimited("ESA DISCOS rate limit reached" + (f"; retry after {ra:.0f} s" if ra else ""), ra)
            detail = ""
            try:
                errs = resp.json().get("errors") or []
                detail = "; ".join(str(e.get("detail") or e.get("title")) for e in errs[:3])
            except ValueError:
                pass
            raise DiscosError(f"ESA DISCOS request failed: HTTP {resp.status_code}" + (f" — {detail}" if detail else ""),
                              resp.status_code)
        raise DiscosError("ESA DISCOS request failed after retry")  # pragma: no cover

    def objects_by_satno(self, satnos: Iterable[int], include: str | None = INCLUDE,
                         page_size: int = 100, max_pages: int = 20) -> tuple[list[dict], list[dict], bool]:
        """Objects for up to ~100 NORAD numbers per call. Returns (data, included, include_used)."""
        nums = sorted({int(n) for n in satnos})
        if not nums:
            return [], [], bool(include)
        params = {"filter": f"in(satno,({','.join(str(n) for n in nums)}))", "page[size]": min(100, page_size),
                  "page[number]": 1}
        if include:
            params["include"] = include
        url = f"{self.base_url}/objects"
        data: list[dict] = []
        included: list[dict] = []
        try:
            doc = self.get(url, params)
        except DiscosError as exc:
            # An unsupported include path is a 400; retry once without relationships.
            if include and exc.status == 400:
                return self.objects_by_satno(nums, include=None, page_size=page_size, max_pages=max_pages)
            raise
        pages = 1
        while True:
            data.extend(doc.get("data") or [])
            included.extend(doc.get("included") or [])
            nxt = (doc.get("links") or {}).get("next")
            if not nxt or pages >= max_pages:
                break
            pages += 1
            doc = self.get(nxt if nxt.startswith("http") else f"{self.base_url.rsplit('/api', 1)[0]}{nxt}")
        return data, included, bool(include)


# ----------------------------------------------------------------- normalisation

def _num(v):
    if v is None or v == "":
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x == x else None  # NaN -> None


def _date(v) -> str | None:
    if not v:
        return None
    return str(v)[:10]


def _index(included: list[dict]) -> dict[tuple[str, str], dict]:
    return {(str(r.get("type")), str(r.get("id"))): r for r in included or []}


def _related(resource: dict, rel: str, idx: dict) -> list[dict]:
    d = ((resource.get("relationships") or {}).get(rel) or {}).get("data")
    if d is None:
        return []
    items = d if isinstance(d, list) else [d]
    return [idx[(str(i.get("type")), str(i.get("id")))] for i in items if (str(i.get("type")), str(i.get("id"))) in idx]


def normalise_object(resource: dict, included: list[dict] | None = None) -> dict:
    """DISCOS JSON:API object resource -> normalised dict (values exactly as provided)."""
    a = resource.get("attributes") or {}
    idx = _index(included or [])
    out: dict = {"external_id": str(resource.get("id")) if resource.get("id") is not None else None}
    for src, key in DESCRIPTIVE_FIELDS:
        out[key] = a.get(src)
    if out.get("satno") is not None:
        try:
            out["satno"] = int(out["satno"])
        except (TypeError, ValueError):
            out["satno"] = None
    phys = {}
    for src, key, _label, _unit in PHYSICAL_FIELDS:
        v = a.get(src)
        phys[key] = v.strip() if (key == "shape" and isinstance(v, str) and v.strip()) else (None if key == "shape" else _num(v))
    out["physical"] = phys

    launch = _related(resource, "launch", idx)
    if launch:
        la = launch[0].get("attributes") or {}
        site = _related(launch[0], "site", idx)
        vehicle = _related(launch[0], "vehicle", idx)
        out["launch"] = {
            "epoch": la.get("epoch"), "date": _date(la.get("epoch")), "flight_no": la.get("flightNo"),
            "cospar_launch_no": la.get("cosparLaunchNo"), "failure": la.get("failure"),
            "site": (site[0].get("attributes") or {}).get("name") if site else None,
            "vehicle": (vehicle[0].get("attributes") or {}).get("name") if vehicle else None,
        }
    reentry = _related(resource, "reentry", idx)
    if reentry:
        ra = reentry[0].get("attributes") or {}
        out["reentry"] = {"epoch": ra.get("epoch"), "date": _date(ra.get("epoch"))}
    ops = _related(resource, "operators", idx)
    if ops:
        out["operators"] = [{"name": (o.get("attributes") or {}).get("name"), "type": o.get("type")} for o in ops]
    upd = (resource.get("meta") or {}).get("updatedAt") or a.get("updatedAt")
    out["source_updated_at"] = upd
    return out


def parse_time(v) -> datetime | None:
    if not v:
        return None
    try:
        t = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)
