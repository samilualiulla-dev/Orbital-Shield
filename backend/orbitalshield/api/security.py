"""API security: rate limiting, optional API keys, admin token, security headers."""
from __future__ import annotations

import hmac
import threading
import time

from fastapi import Header, HTTPException, Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from ..config import get_settings


class RateLimitMiddleware(BaseHTTPMiddleware):
    """Token bucket per client (API key if given, else IP). In-memory: fine for a
    single process; use a shared store (Redis) when running several workers."""

    def __init__(self, app):
        super().__init__(app)
        self.buckets: dict[str, tuple[float, float]] = {}
        self.lock = threading.Lock()

    async def dispatch(self, request: Request, call_next):
        if not request.url.path.startswith("/api/"):
            return await call_next(request)
        s = get_settings()
        rate = s.rate_limit_per_minute / 60.0
        cap = float(s.rate_limit_per_minute)
        key = request.headers.get("x-api-key") or (request.client.host if request.client else "anon")
        now = time.monotonic()
        with self.lock:
            tokens, last = self.buckets.get(key, (cap, now))
            tokens = min(cap, tokens + (now - last) * rate)
            if tokens < 1.0:
                retry = (1.0 - tokens) / rate
                self.buckets[key] = (tokens, now)
                return JSONResponse({"detail": "Rate limit exceeded"}, status_code=429,
                                    headers={"Retry-After": f"{retry:.0f}"})
            self.buckets[key] = (tokens - 1.0, now)
        return await call_next(request)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        resp = await call_next(request)
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "no-referrer")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        return resp


def require_api_key(x_api_key: str | None = Header(default=None)):
    s = get_settings()
    if not s.require_api_key:
        return
    if not x_api_key or not any(hmac.compare_digest(x_api_key, k) for k in s.public_api_keys):
        raise HTTPException(401, "Valid X-API-Key header required")


def require_admin(x_admin_token: str | None = Header(default=None)):
    s = get_settings()
    if not s.admin_token:
        return  # local single-user mode: documented in README
    if not x_admin_token or not hmac.compare_digest(x_admin_token, s.admin_token):
        raise HTTPException(403, "Admin token required for this operation (X-Admin-Token)")


def require_partner(x_partner_token: str | None = Header(default=None)):
    """The partner AI risk model writes risk_score / risk_class / explanation.
    Disabled unless OS_PARTNER_TOKEN is set; never open by default."""
    s = get_settings()
    if not s.partner_token:
        raise HTTPException(503, "Partner integration is disabled: set OS_PARTNER_TOKEN on the server")
    if not x_partner_token or not hmac.compare_digest(x_partner_token, s.partner_token):
        raise HTTPException(403, "Valid X-Partner-Token header required")
