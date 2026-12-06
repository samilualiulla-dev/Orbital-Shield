"""Background jobs.

Long operations (ingestion, screening, analytics, demo generation, reports)
run in a single worker thread so SQLite never sees two writers and the API
stays responsive. Job state is persisted, so the UI polls /jobs/{id}.
"""
from __future__ import annotations

import logging
import threading
import traceback
from concurrent.futures import ThreadPoolExecutor
from typing import Callable

from sqlalchemy import select

from ..core.timeutil import utcnow
from ..db import session_scope
from ..models import Job
from .notifications import notify

log = logging.getLogger("orbitalshield.jobs")
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="os-job")
_registry: dict[str, Callable] = {}
_lock = threading.Lock()
# Progress of the running job is kept in memory: the job's own session holds
# the SQLite write lock while it works, so a second writer would deadlock.
_live_progress: dict[int, float] = {}


def live_progress(job_id: int) -> float | None:
    return _live_progress.get(job_id)


def register(kind: str):
    def deco(fn):
        _registry[kind] = fn
        return fn
    return deco


def submit(kind: str, params: dict | None = None) -> int:
    if kind not in _registry:
        raise KeyError(kind)
    with session_scope() as s:
        running = s.scalar(select(Job).where(Job.kind == kind, Job.status.in_(["queued", "running"])))
        if running:
            return running.id
        job = Job(kind=kind, params=params or {}, status="queued")
        s.add(job)
        s.flush()
        job_id = job.id
    _executor.submit(_run, job_id)
    return job_id


def _set(job_id: int, **fields):
    with session_scope() as s:
        job = s.get(Job, job_id)
        for k, v in fields.items():
            setattr(job, k, v)


def _run(job_id: int):
    with session_scope() as s:
        job = s.get(Job, job_id)
        kind, params = job.kind, dict(job.params or {})
        job.status, job.started_at = "running", utcnow()

    def progress(p: float):
        _live_progress[job_id] = float(max(0.0, min(1.0, p)))

    try:
        with session_scope() as s:
            result = _registry[kind](s, params, progress) or {}
        _set(job_id, status="done", progress=1.0, finished_at=utcnow(), result=result,
             message=result.get("message") if isinstance(result, dict) else None)
    except Exception as exc:  # noqa: BLE001 — job failures are reported, not raised
        log.exception("job %s failed", kind)
        _set(job_id, status="failed", finished_at=utcnow(), message=f"{exc.__class__.__name__}: {exc}",
             result={"traceback": traceback.format_exc()[-2000:]})
        with session_scope() as s:
            notify(s, "warning", "job", f"Job '{kind}' failed", str(exc)[:500], "/sources")
    finally:
        _live_progress.pop(job_id, None)


def run_inline(kind: str, params: dict | None = None) -> dict:
    """Synchronous execution (CLI, tests)."""
    with session_scope() as s:
        return _registry[kind](s, params or {}, lambda p: None) or {}
