"""Optional automatic updates (OS_AUTO_UPDATE=true).

Every 10 minutes the scheduler checks when CelesTrak was last downloaded and,
once the source's 2-hour update period has passed, queues an update job
(ingestion → analytics → screening). The ingestion guard still applies, so the
scheduler can never break the usage policy.
"""
from __future__ import annotations

import logging
import threading
from datetime import timedelta

from sqlalchemy import func, select

from ..config import get_settings
from ..core.timeutil import utcnow
from ..db import session_scope
from ..models import IngestionRun
from . import jobs

log = logging.getLogger("orbitalshield.scheduler")
_stop = threading.Event()


def _loop():
    s = get_settings()
    while not _stop.wait(600):
        try:
            with session_scope() as db:
                last = db.scalar(select(func.max(IngestionRun.started_at)).where(IngestionRun.source == "celestrak",
                                                                                 IngestionRun.http_status.is_not(None)))
            if last is None or utcnow() - last > timedelta(seconds=s.celestrak_min_interval_s):
                jobs.submit("update_celestrak", {"satcat": True, "eop": True, "analyze": True})
        except Exception:  # noqa: BLE001
            log.exception("scheduler tick failed")


def start():
    if get_settings().auto_update:
        threading.Thread(target=_loop, name="os-scheduler", daemon=True).start()


def stop():
    _stop.set()
