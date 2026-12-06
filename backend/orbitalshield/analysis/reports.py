"""Automated report generation (JSON content → CSV / PDF renderers).

A report is a frozen snapshot of what the database contained for a period:
it records the period, generation time, data sources with their timestamps,
the methods used, and the limitations that apply. Numbers are taken from the
same query functions the UI uses — nothing is recomputed differently.
"""
from __future__ import annotations

import csv
import io
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..core.timeutil import utcnow
from ..models import (ConjunctionEvent, ConjunctionRun, ElementSet, IngestionRun, OrbitalEvent, ReentryEstimate,
                      SpaceObject)
from . import population

LIMITATIONS = [
    "Orbital data are publicly released TLE/OMM mean elements. They are fitted products, not observations, and "
    "carry no formal uncertainty.",
    "Positions are SGP4 predictions; their error grows with propagation time from the element-set epoch.",
    "Close-approach tiers are distance-based screening classifications, not collision probabilities.",
    "Collision probability is reported only where covariance exists; TLE-derived (experimental) values are "
    "labelled and are not suitable for operational decisions.",
    "Manoeuvre and anomaly events are statistical candidates that require verification.",
    "Re-entry windows use a simplified exponential-atmosphere model; official TIP predictions supersede them.",
]


def build_report(session: Session, start: datetime, end: datetime) -> dict:
    from ..services.catalog import data_mode, population_filter
    mode = data_mode(session)
    pop = population_filter(session)
    objs = list(session.scalars(select(SpaceObject).where(pop, SpaceObject.latest_epoch.is_not(None),
                                                          SpaceObject.decay_date.is_(None))))
    new_objects = [o for o in objs if start <= o.first_seen <= end]
    new_sets = session.scalar(select(func.count(ElementSet.id)).where(ElementSet.fetched_at.between(start, end))) or 0
    runs = list(session.scalars(select(IngestionRun).where(IngestionRun.started_at.between(start, end))
                                .order_by(IngestionRun.started_at)))
    conj = list(session.scalars(select(ConjunctionEvent).where(ConjunctionEvent.tca.between(start, end))
                                .order_by(ConjunctionEvent.miss_distance_km).limit(200)))
    if not conj:  # reports on "now" periods include upcoming events from the latest run
        last_run = session.scalar(select(ConjunctionRun).order_by(ConjunctionRun.id.desc()).limit(1))
        if last_run and last_run.started_at <= end:
            conj = list(session.scalars(select(ConjunctionEvent).where(ConjunctionEvent.run_id == last_run.id)
                                        .order_by(ConjunctionEvent.miss_distance_km).limit(200)))
    names = {o.norad_id: o.name for o in objs}
    events = list(session.scalars(select(OrbitalEvent).where(OrbitalEvent.detected_at.between(start, end))
                                  .order_by(OrbitalEvent.event_time.desc()).limit(300)))
    if not events:
        events = list(session.scalars(select(OrbitalEvent).where(OrbitalEvent.event_time.between(start, end))
                                      .order_by(OrbitalEvent.event_time.desc()).limit(300)))
    reentries = list(session.scalars(select(ReentryEstimate).order_by(ReentryEstimate.nominal).limit(100)))
    now = utcnow()
    ages = [(now - o.latest_epoch).total_seconds() / 86400 for o in objs]
    from .quality import freshness
    fresh_counts: dict[str, int] = {}
    for o in objs:
        lab, _ = freshness(o.latest_epoch, o.regime, now)
        fresh_counts[lab] = fresh_counts.get(lab, 0) + 1
    tiers: dict[str, int] = {}
    for e in conj:
        tiers[e.screening_tier] = tiers.get(e.screening_tier, 0) + 1
    return {
        "title": "OrbitalShield orbital environment report",
        "period": {"start": start.isoformat(), "end": end.isoformat()},
        "generated_at": now.isoformat(),
        "data_mode": mode,
        "sources": [{"source": r.source, "dataset": r.dataset, "status": r.status, "time": r.started_at.isoformat(),
                     "new_element_sets": r.new_element_sets} for r in runs[-40:]],
        "environment": population.summarize(objs),
        "catalog_activity": {"new_objects": len(new_objects), "new_element_sets": new_sets,
                             "new_object_examples": [{"norad_id": o.norad_id, "name": o.name} for o in new_objects[:25]]},
        "conjunctions": {
            "count": len(conj), "by_tier": tiers,
            "events": [{"id": e.id, "primary": e.primary_id, "primary_name": names.get(e.primary_id),
                        "secondary": e.secondary_id, "secondary_name": names.get(e.secondary_id),
                        "tca": e.tca.isoformat(), "miss_km": round(e.miss_distance_km, 4),
                        "rel_speed_km_s": (None if "relative_speed" in ((e.details or {}).get("unavailable") or [])
                                           else round(e.relative_speed_km_s, 3)), "tier": e.screening_tier,
                        "pc": e.pc, "pc_status": e.pc_status} for e in conj[:60]],
        },
        "orbital_events": [{"id": e.id, "kind": e.kind, "norad_id": e.norad_id, "name": names.get(e.norad_id),
                            "time": e.event_time.isoformat(), "label": e.label, "status": e.status,
                            "triggers": (e.evidence or {}).get("triggers", [])} for e in events[:80]],
        "reentry": [{"norad_id": r.norad_id, "name": names.get(r.norad_id), "nominal": r.nominal.isoformat() if r.nominal else None,
                     "window_start": r.window_start.isoformat() if r.window_start else None,
                     "window_end": r.window_end.isoformat() if r.window_end else None,
                     "perigee_km": round(r.perigee_km, 1), "method": r.method} for r in reentries[:40]],
        "data_quality": {"objects": len(objs), "freshness": fresh_counts,
                         "median_age_days": (sorted(ages)[len(ages) // 2] if ages else None)},
        "limitations": LIMITATIONS + (["THIS REPORT USES SYNTHETIC DEMONSTRATION DATA — NOT REAL SPACE OBJECTS."]
                                      if mode["mode"] == "demo" else []),
        "attribution": attribution(session),
    }


def attribution(session: Session) -> list[str]:
    """Credit lines for every external provider whose data is in the database."""
    from ..ingestion import discos
    from ..models import ProviderRecord
    used = {r for (r,) in session.execute(select(IngestionRun.source).where(IngestionRun.status == "ok").distinct())}
    lines = []
    if "celestrak" in used:
        lines.append("Orbital elements, SATCAT and EOP: CelesTrak (https://celestrak.org).")
    if "spacetrack" in used:
        lines.append("Orbital elements and messages: Space-Track.org (18th/19th Space Defense Squadron).")
    n = session.scalar(select(func.count(ProviderRecord.id)).where(ProviderRecord.provider == discos.PROVIDER,
                                                                   ProviderRecord.status == "found")) or 0
    if n:
        lines.append(f"{discos.ATTRIBUTION} Physical characteristics for {n} object(s).")
    return lines


def to_csv(content: dict) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["# OrbitalShield report", content["period"]["start"], content["period"]["end"],
                "generated", content["generated_at"], "data mode", content["data_mode"]["mode"]])
    w.writerow([])
    w.writerow(["section", "id", "object_a", "object_a_name", "object_b", "object_b_name", "time", "miss_km",
                "rel_speed_km_s", "tier_or_label", "pc", "pc_status"])
    for e in content["conjunctions"]["events"]:
        w.writerow(["conjunction", e["id"], e["primary"], e["primary_name"], e["secondary"], e["secondary_name"],
                    e["tca"], e["miss_km"], e["rel_speed_km_s"], e["tier"], e["pc"] if e["pc"] is not None else "",
                    e["pc_status"]])
    for e in content["orbital_events"]:
        w.writerow([e["kind"], e["id"], e["norad_id"], e["name"], "", "", e["time"], "", "", e["label"], "", e["status"]])
    for r in content["reentry"]:
        w.writerow(["reentry_estimate", "", r["norad_id"], r["name"], "", "", r["nominal"], "", "",
                    f"window {r['window_start']} – {r['window_end']}", "", r["method"]])
    w.writerow([])
    for lim in content["limitations"]:
        w.writerow(["# limitation", lim])
    for a in content.get("attribution") or []:
        w.writerow(["# attribution", a])
    return buf.getvalue()


def to_pdf(content: dict) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=16 * mm, rightMargin=16 * mm, topMargin=16 * mm,
                            bottomMargin=16 * mm, title=content["title"])
    ss = getSampleStyleSheet()
    body = ss["BodyText"]
    body.fontSize = 9
    body.leading = 12
    h2 = ss["Heading2"]
    h2.fontSize = 12
    story = [Paragraph(content["title"], ss["Title"]),
             Paragraph(f"Period: {content['period']['start'][:16]} – {content['period']['end'][:16]} UTC. "
                       f"Generated {content['generated_at'][:19]} UTC. Data mode: {content['data_mode']['mode']}.", body)]
    if content["data_mode"]["mode"] == "demo":
        story.append(Paragraph("<b>SYNTHETIC DEMONSTRATION DATA — NOT REAL SPACE OBJECTS.</b>", body))
    env = content["environment"]

    def table(rows, widths=None):
        t = Table(rows, colWidths=widths, repeatRows=1)
        t.setStyle(TableStyle([("FONT", (0, 0), (-1, -1), "Helvetica", 8),
                               ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8),
                               ("LINEBELOW", (0, 0), (-1, 0), 0.5, colors.black),
                               ("LINEBELOW", (0, 1), (-1, -1), 0.25, colors.lightgrey),
                               ("VALIGN", (0, 0), (-1, -1), "TOP")]))
        return t

    story += [Spacer(1, 8), Paragraph("1. Orbital environment overview", h2),
              Paragraph(f"Tracked on orbit: {env['tracked_on_orbit']}.", body),
              table([["Type", "Count"]] + [[k, v] for k, v in sorted(env["by_type"].items())]),
              Spacer(1, 4),
              table([["Regime", "Count"]] + [[k, v] for k, v in sorted(env["by_regime"].items())])]
    act = content["catalog_activity"]
    story += [Paragraph("2. Catalogue activity", h2),
              Paragraph(f"New objects in period: {act['new_objects']}. New element sets: {act['new_element_sets']}.", body)]
    c = content["conjunctions"]
    story += [Paragraph("3. Conjunction assessment", h2),
              Paragraph(f"{c['count']} close approaches. Tiers: " +
                        ", ".join(f"{k} {v}" for k, v in c["by_tier"].items()) +
                        ". Tiers are distance-based screening classes, not collision probabilities.", body)]
    if c["events"]:
        story.append(table([["TCA (UTC)", "Object A", "Object B", "Miss km", "v_rel km/s", "Tier", "Pc"]] +
                           [[e["tca"][:19].replace("T", " "), f"{e['primary']} {e['primary_name'] or ''}"[:28],
                             f"{e['secondary']} {e['secondary_name'] or ''}"[:28], f"{e['miss_km']:.3f}",
                             f"{e['rel_speed_km_s']:.2f}", e["tier"],
                             (f"{e['pc']:.1e} (exp.)" if e["pc"] is not None else "unavailable")]
                            for e in c["events"][:30]]))
    story += [Paragraph("4. Orbital anomalies and manoeuvre candidates", h2)]
    if content["orbital_events"]:
        story.append(table([["Time", "Object", "Event", "Status"]] +
                           [[e["time"][:16].replace("T", " "), f"{e['norad_id'] or ''} {e['name'] or ''}"[:30],
                             Paragraph(e["label"], body), e["status"]] for e in content["orbital_events"][:30]],
                           widths=[30 * mm, 50 * mm, 80 * mm, 18 * mm]))
    else:
        story.append(Paragraph("No events in this period.", body))
    story += [Paragraph("5. Debris statistics", h2),
              Paragraph(f"Debris objects: {env['by_type'].get('DEBRIS', 0)}; rocket bodies: "
                        f"{env['by_type'].get('ROCKET BODY', 0)}; payloads: {env['by_type'].get('PAYLOAD', 0)}.", body)]
    story += [Paragraph("6. Re-entry monitoring", h2)]
    if content["reentry"]:
        story.append(table([["Object", "Perigee km", "Nominal", "Window"]] +
                           [[f"{r['norad_id']} {r['name'] or ''}"[:30], r["perigee_km"], (r["nominal"] or "")[:10],
                             f"{(r['window_start'] or '')[:10]} – {(r['window_end'] or '')[:10]}"] for r in content["reentry"][:25]]))
    else:
        story.append(Paragraph("No objects currently estimated to be decaying measurably.", body))
    q = content["data_quality"]
    story += [Paragraph("7. Data quality overview", h2),
              Paragraph(f"Objects: {q['objects']}. Freshness: " + ", ".join(f"{k} {v}" for k, v in q["freshness"].items()) +
                        f". Median element age: {q['median_age_days']:.1f} days." if q["median_age_days"] is not None else
                        "No objects.", body),
              Paragraph("Data sources", h2)]
    if content["sources"]:
        story.append(table([["Time", "Source", "Dataset", "Status"]] +
                           [[s["time"][:16].replace("T", " "), s["source"], s["dataset"], s["status"]]
                            for s in content["sources"][-20:]]))
    story += [Paragraph("Limitations", h2)] + [Paragraph(f"• {lim}", body) for lim in content["limitations"]]
    if content.get("attribution"):
        story += [Paragraph("Data attribution", h2)] + [Paragraph(a, body) for a in content["attribution"]]
    doc.build(story)
    return buf.getvalue()
