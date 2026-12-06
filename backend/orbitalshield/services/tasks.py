"""Job implementations, registered by name."""
from __future__ import annotations

from datetime import datetime

from ..analysis.reports import build_report
from ..core.timeutil import ensure_utc
from ..ingestion import pipeline
from ..models import Report
from . import eop as eop_service
from . import runners
from .jobs import register


@register("load_demo")
def _demo(session, params, progress):
    res = runners.load_demo(session, progress)
    session.commit()
    res["analytics"] = runners.run_object_analytics(session)
    session.commit()
    run = runners.run_screening(session)
    res["screening"] = {"run_id": run.id, "events": run.events_found}
    res["message"] = f"Demo catalogue: {res['objects']} objects; {run.events_found} close approaches found"
    return res


@register("update_celestrak")
def _update(session, params, progress):
    runs = pipeline.run_full_update(session, params.get("datasets"), params.get("satcat", True),
                                    params.get("eop", True))
    eop_service.invalidate()
    summary = [{"dataset": r.dataset, "status": r.status, "new_element_sets": r.new_element_sets,
                "message": r.message} for r in runs]
    ok = [r for r in runs if r.status == "ok"]
    msg = f"{len(ok)}/{len(runs)} datasets downloaded; {sum(r.new_element_sets for r in runs)} new element sets"
    if params.get("analyze", True) and any(r.new_element_sets for r in runs):
        session.commit()
        runners.run_object_analytics(session)
        session.commit()
        runners.run_screening(session)
    return {"runs": summary, "message": msg}


@register("update_spacetrack")
def _st(session, params, progress):
    runs = [pipeline.ingest_spacetrack(session, w) for w in params.get("what", ["gp", "satcat"])]
    return {"runs": [{"dataset": r.dataset, "status": r.status, "message": r.message} for r in runs],
            "message": "; ".join(f"{r.dataset}: {r.status}" for r in runs)}


@register("screen")
def _screen(session, params, progress):
    start = ensure_utc(datetime.fromisoformat(params["start"])) if params.get("start") else None
    run = runners.run_screening(session, params.get("hours"), params.get("threshold_km"), params.get("step_s"),
                                params.get("primaries"), start, progress)
    return {"run_id": run.id, "events": run.events_found,
            "message": f"{run.events_found} approaches found among {run.object_count} objects"}


@register("analyze")
def _analyze(session, params, progress):
    res = runners.run_object_analytics(session, progress)
    res["message"] = (f"{res['objects_analysed']} objects: {res['maneuver_candidates']} manoeuvre candidates, "
                      f"{res['anomalies']} anomalies, {res['reentry_estimates']} re-entry estimates")
    return res


@register("report")
def _report(session, params, progress):
    start = ensure_utc(datetime.fromisoformat(params["start"]))
    end = ensure_utc(datetime.fromisoformat(params["end"]))
    content = build_report(session, start, end)
    rep = Report(kind=params.get("kind", "custom"), period_start=start, period_end=end, content=content)
    session.add(rep)
    session.flush()
    return {"report_id": rep.id, "message": f"Report #{rep.id} generated"}


@register("discos_sync")
def _discos(session, params, progress):
    from . import discos_sync
    run = discos_sync.sync(session, params.get("scope", "missing"), params.get("norad_ids"), params.get("limit"),
                           progress=progress)
    return {"sync_id": run.id, "status": run.status, "found": run.found, "not_found": run.not_found,
            "message": f"ESA DISCOS: {run.status} — {run.message}"}
