"""FastAPI application factory."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .. import __version__
from ..config import BACKEND_DIR, get_settings
from ..db import init_db
from ..services import scheduler, tasks  # noqa: F401  (registers job kinds)
from . import routes_analysis, routes_catalog, routes_ops, routes_providers
from .security import RateLimitMiddleware, SecurityHeadersMiddleware

DESCRIPTION = """
OrbitalShield — orbital intelligence platform API.

All orbital positions are **SGP4 predictions** from publicly released mean element sets (TLE/OMM). They are not
observations. Close-approach tiers are distance-based screening classes, not collision probabilities. Collision
probability is reported only when covariance is available.

Write operations require `X-Admin-Token` when `OS_ADMIN_TOKEN` is set. Read endpoints require `X-API-Key` when
`OS_REQUIRE_API_KEY=true`. Requests are rate limited per client.
"""


@asynccontextmanager
async def lifespan(app: FastAPI):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    init_db()
    scheduler.start()
    yield
    scheduler.stop()


def create_app() -> FastAPI:
    s = get_settings()
    app = FastAPI(title="OrbitalShield API", version=__version__, description=DESCRIPTION, lifespan=lifespan,
                  docs_url="/api/docs", redoc_url="/api/redoc", openapi_url="/api/openapi.json")
    app.add_middleware(GZipMiddleware, minimum_size=2048)
    app.add_middleware(RateLimitMiddleware)
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(CORSMiddleware, allow_origins=s.cors_origins, allow_methods=["*"], allow_headers=["*"])
    app.include_router(routes_catalog.router)
    app.include_router(routes_analysis.router)
    app.include_router(routes_ops.router)
    app.include_router(routes_providers.router)

    dist = (BACKEND_DIR.parent / "frontend" / "dist")
    if dist.exists():  # serve the built web app from the same process (production mode)
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            f = dist / path
            if path and f.is_file() and Path(f).resolve().is_relative_to(dist.resolve()):
                return FileResponse(f)
            return FileResponse(dist / "index.html")
    return app


app = create_app()
