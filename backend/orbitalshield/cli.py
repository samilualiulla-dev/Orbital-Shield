"""Command line interface.

    python -m orbitalshield.cli init            create database tables
    python -m orbitalshield.cli demo            load synthetic demonstration catalogue (+ analytics + screening)
    python -m orbitalshield.cli update          download from CelesTrak (respecting usage policy) + analyse
    python -m orbitalshield.cli import FILE     import a TLE/OMM file
    python -m orbitalshield.cli analyze         manoeuvre / anomaly / re-entry analytics
    python -m orbitalshield.cli screen [--hours H] [--threshold KM] [--step S]
    python -m orbitalshield.cli serve [--port 8000] [--reload]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .db import init_db, session_scope


def main(argv=None):
    p = argparse.ArgumentParser(prog="orbitalshield")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init")
    sub.add_parser("demo")
    u = sub.add_parser("update")
    u.add_argument("--datasets", nargs="*")
    u.add_argument("--no-satcat", action="store_true")
    u.add_argument("--no-analyze", action="store_true")
    i = sub.add_parser("import")
    i.add_argument("file")
    sub.add_parser("analyze")
    sc = sub.add_parser("screen")
    sc.add_argument("--hours", type=float)
    sc.add_argument("--threshold", type=float)
    sc.add_argument("--step", type=float)
    dt = sub.add_parser("discos-test", help="one real request to ESA DISCOS to verify OS_DISCOS_TOKEN")
    dt.add_argument("--norad", type=int, default=25544, help="NORAD number to look up (default: ISS)")
    ds = sub.add_parser("discos-sync", help="fetch physical characteristics from ESA DISCOS")
    ds.add_argument("--scope", default="missing", choices=["missing", "stale", "payloads"])
    ds.add_argument("--limit", type=int, default=None)
    sv = sub.add_parser("serve")
    sv.add_argument("--host", default="127.0.0.1")
    sv.add_argument("--port", type=int, default=8000)
    sv.add_argument("--reload", action="store_true")
    a = p.parse_args(argv)

    init_db()
    from .services import jobs, tasks  # noqa: F401

    if a.cmd == "init":
        print("database ready")
    elif a.cmd == "demo":
        print(json.dumps(jobs.run_inline("load_demo"), indent=2, default=str))
    elif a.cmd == "update":
        print(json.dumps(jobs.run_inline("update_celestrak", {"datasets": a.datasets, "satcat": not a.no_satcat,
                                                               "analyze": not a.no_analyze}), indent=2, default=str))
    elif a.cmd == "import":
        from .ingestion.pipeline import infer_memberships_by_name, ingest_text
        with session_scope() as s:
            run = ingest_text(s, Path(a.file).read_text(encoding="utf-8"), Path(a.file).name)
            infer_memberships_by_name(s)
            print(run.status, run.message)
    elif a.cmd == "analyze":
        print(json.dumps(jobs.run_inline("analyze"), indent=2, default=str))
    elif a.cmd == "screen":
        print(json.dumps(jobs.run_inline("screen", {"hours": a.hours, "threshold_km": a.threshold,
                                                     "step_s": a.step}), indent=2, default=str))
    elif a.cmd == "discos-test":
        from .ingestion import discos
        try:
            client = discos.DiscosClient.from_settings()
            data, included, used = client.objects_by_satno([a.norad])
        except discos.DiscosError as exc:
            print(f"FAILED: {exc}")
            return 1
        if not data:
            print(f"Connected (HTTP {client.last_status}), but DISCOS has no object with satno {a.norad}.")
            return 0
        norm = discos.normalise_object(data[0], included)
        print(f"Connected to ESA DISCOS (HTTP {client.last_status}, API version {client.api_version}).")
        print(json.dumps({k: norm.get(k) for k in ("name", "cospar_id", "satno", "object_class", "mission",
                                                   "physical", "launch", "reentry", "operators")},
                         indent=2, default=str))
        print(discos.ATTRIBUTION)
    elif a.cmd == "discos-sync":
        print(json.dumps(jobs.run_inline("discos_sync", {"scope": a.scope, "limit": a.limit}), indent=2, default=str))
    elif a.cmd == "serve":
        import uvicorn
        uvicorn.run("orbitalshield.api.app:app", host=a.host, port=a.port, reload=a.reload)
    return 0


if __name__ == "__main__":
    sys.exit(main())
