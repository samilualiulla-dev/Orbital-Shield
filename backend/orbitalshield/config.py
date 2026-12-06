"""Runtime configuration, read from environment variables / a .env file.

Nothing secret is ever hard-coded: Space-Track credentials, the AI provider key
and the admin token all come from the environment (see .env.example).
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", env_prefix="OS_", extra="ignore")

    database_url: str = f"sqlite:///{(BACKEND_DIR / 'data' / 'orbitalshield.db').as_posix()}"
    data_dir: Path = BACKEND_DIR / "data"

    # --- CelesTrak -----------------------------------------------------
    celestrak_base: str = "https://celestrak.org"
    # GP datasets fetched by "Update from CelesTrak". Each entry is QUERY=VALUE.
    celestrak_datasets: list[str] = Field(default_factory=lambda: [
        "GROUP=active", "GROUP=starlink", "GROUP=oneweb", "GROUP=gps-ops", "GROUP=galileo",
        "GROUP=glo-ops", "GROUP=beidou", "GROUP=stations", "GROUP=last-30-days",
        "GROUP=cosmos-1408-debris", "GROUP=fengyun-1c-debris", "GROUP=iridium-33-debris",
        "GROUP=cosmos-2251-debris", "SPECIAL=DECAYING", "SPECIAL=GPZ",
    ])
    celestrak_satcat_url: str = "https://celestrak.org/pub/satcat.csv"
    celestrak_eop_url: str = "https://celestrak.org/SpaceData/EOP-Last5Y.csv"
    # CelesTrak publishes new GP data every 2 h and answers repeat downloads
    # with HTTP 403. Never lower these below the source's own update period.
    celestrak_min_interval_s: int = 2 * 3600 + 300
    celestrak_satcat_min_interval_s: int = 24 * 3600
    # CelesTrak firewalls IPs after 50 HTTP errors in 2 h. We stop far earlier.
    celestrak_max_errors_per_2h: int = 8
    celestrak_request_pause_s: float = 2.0
    http_user_agent: str = "OrbitalShield/0.1 (research SSA platform; contact: set OS_CONTACT_EMAIL)"
    contact_email: str | None = None

    # --- Space-Track (optional, requires a free account) ----------------
    spacetrack_identity: str | None = None
    spacetrack_password: str | None = None

    # --- ESA DISCOS (optional, physical characteristics) -----------------
    # Personal access token from https://discosweb.esoc.esa.int (account → tokens).
    # Backend only: never sent to the browser.
    discos_token: str | None = None
    discos_url: str = "https://discosweb.esoc.esa.int/api"
    discos_api_version: str = "2"
    discos_page_size: int = 100            # API maximum per page
    discos_min_interval_s: float = 3.0     # client-side pacing: at most 20 requests per minute
    discos_max_wait_s: float = 60.0        # longest Retry-After we wait for before stopping a sync
    discos_max_requests_per_sync: int = 250
    discos_refresh_days: int = 30          # records older than this are refreshed by a "stale" sync

    # --- AI analyst (optional) -------------------------------------------
    anthropic_api_key: str | None = None
    ai_model: str = "claude-sonnet-5-5"
    ai_max_tool_rounds: int = 6

    # --- Platform ----------------------------------------------------------
    auto_update: bool = False            # periodic ingestion + analysis
    admin_token: str | None = None       # required for write endpoints if set
    partner_token: str | None = None     # enables the partner risk-model endpoint (X-Partner-Token)
    public_api_keys: list[str] = Field(default_factory=list)
    require_api_key: bool = False
    rate_limit_per_minute: int = 240
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:5173", "http://127.0.0.1:5173"])


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.data_dir.mkdir(parents=True, exist_ok=True)
    (s.data_dir / "reports").mkdir(exist_ok=True)
    return s
