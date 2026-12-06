"""AI Space Analyst.

Two modes, same tools:

* LLM mode (OS_ANTHROPIC_API_KEY set): Claude is given the tool definitions
  and a strict system prompt; it calls tools to fetch data and writes the
  answer. The tool calls and their sources are returned to the UI.
* Offline mode (no key): a deterministic intent router calls the same tools
  and renders templated answers. Less flexible, fully reproducible.

In both modes every number shown comes from a tool result.
"""
from __future__ import annotations

import json
import re

import httpx
from sqlalchemy.orm import Session

from ..config import get_settings
from .glossary import GLOSSARY
from .tools import call_tool, tool_specs

SYSTEM_PROMPT = """You are the OrbitalShield Space Analyst, an assistant inside a space situational awareness platform.

Rules — follow them exactly:
1. Every number, position, date, probability or measurement in your answer must come from a tool result in this
   conversation. Never estimate, recall or invent orbital values. If a needed value is not in a tool result, say it
   is unavailable.
2. Label the nature of information: catalog-provided (element sets, SATCAT), propagated (SGP4 predictions),
   estimate (statistical / model estimates such as manoeuvre candidates, re-entry windows), prediction (future
   positions, conjunctions), or unavailable.
3. A close approach is not a collision. Screening tiers (LOW/MODERATE/HIGH/CRITICAL) are distance-based screening
   classes, not risk. Collision probability is only meaningful when the tool reports it, with its status
   ('experimental' means TLE-derived covariance, not suitable for operational decisions). If pc_status is
   'unavailable', say: "Probability of Collision unavailable — insufficient uncertainty data."
4. Manoeuvre and anomaly events are candidates that require verification.
5. Cite sources and timestamps (element-set epochs, screening run time) for analytical statements.
6. State relevant limitations briefly (TLE accuracy, propagation span, demo data if data_mode is 'demo').
7. Be concise and structured. Use the user's language. Use Markdown with short sections and tables where useful.
If the data mode is 'demo', clearly say the objects are synthetic demonstration objects."""


def _summarise_result(name: str, result: dict) -> str:
    keys = list(result.keys())[:6]
    return f"{name} → {', '.join(keys)}"


def ask_llm(session: Session, question: str, history: list[dict] | None, context: dict | None) -> dict:
    s = get_settings()
    msgs: list[dict] = []
    for h in (history or [])[-8:]:
        if h.get("role") in ("user", "assistant") and isinstance(h.get("content"), str):
            msgs.append({"role": h["role"], "content": h["content"]})
    ctx = ""
    if context:
        ctx = "\n\n[UI context: " + json.dumps(context) + "]"
    msgs.append({"role": "user", "content": question + ctx})
    calls = []
    headers = {"x-api-key": s.anthropic_api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    with httpx.Client(timeout=120) as client:
        for _ in range(s.ai_max_tool_rounds + 1):
            resp = client.post("https://api.anthropic.com/v1/messages", headers=headers, json={
                "model": s.ai_model, "max_tokens": 2000, "system": SYSTEM_PROMPT, "tools": tool_specs(),
                "messages": msgs})
            if resp.status_code != 200:
                raise RuntimeError(f"AI provider returned HTTP {resp.status_code}: {resp.text[:300]}")
            data = resp.json()
            content = data.get("content", [])
            msgs.append({"role": "assistant", "content": content})
            tool_uses = [b for b in content if b.get("type") == "tool_use"]
            if data.get("stop_reason") != "tool_use" or not tool_uses:
                text = "\n".join(b.get("text", "") for b in content if b.get("type") == "text").strip()
                return {"mode": "llm", "model": s.ai_model, "answer": text, "tool_calls": calls}
            results = []
            for tu in tool_uses:
                res = call_tool(session, tu["name"], tu.get("input") or {})
                calls.append({"tool": tu["name"], "input": tu.get("input"), "summary": _summarise_result(tu["name"], res),
                              "result": res})
                results.append({"type": "tool_result", "tool_use_id": tu["id"],
                                "content": json.dumps(res, default=str)[:30000]})
            msgs.append({"role": "user", "content": results})
    return {"mode": "llm", "model": s.ai_model, "answer": "The analysis needed more tool steps than allowed.",
            "tool_calls": calls}


# ------------------------------------------------------------- offline mode

def _fmt_km(x):
    return "—" if x is None else f"{x:.3f} km"


def _events_table(events: list[dict]) -> str:
    rows = ["| # | Objects | TCA (UTC) | Miss | v_rel | Tier | Pc |", "|---|---|---|---|---|---|---|"]
    for e in events:
        pc = f"{e['pc']:.1e} ({e['pc_status']})" if e.get("pc") is not None else "unavailable"
        rows.append(f"| {e['event_id']} | {e['primary']} {e.get('primary_name') or ''} × {e['secondary']} "
                    f"{e.get('secondary_name') or ''} | {e['tca'][:19].replace('T', ' ')} | {_fmt_km(e['miss_distance_km'])} | "
                    f"{e['relative_speed_km_s']:.2f} km/s | {e['screening_tier']} | {pc} |")
    return "\n".join(rows)


def ask_offline(session: Session, question: str, context: dict | None) -> dict:
    q = question.lower()
    calls: list[dict] = []

    def use(name, **args):
        res = call_tool(session, name, args)
        calls.append({"tool": name, "input": args, "summary": _summarise_result(name, res), "result": res})
        return res

    status = use("data_status")
    demo_note = ("\n\n> Data mode: **demo** — these are synthetic demonstration objects, not real satellites."
                 if status["data_mode"]["mode"] == "demo" else "")
    ids = [int(x) for x in re.findall(r"\b(\d{4,9})\b", question)]
    ctx = context or {}

    # explain a term
    for term in sorted(GLOSSARY, key=len, reverse=True):
        if re.search(rf"\b{re.escape(term.lower())}\b", q) and re.search(r"(what|explain|mean|что|объясн|значит)", q) \
                and not re.search(r"(event|событ|conjunction #)", q):
            res = use("explain_term", term=term)
            return {"mode": "offline", "answer": f"**{res['term']}** — {res['definition']}\n\n_Source: {res['source']}._",
                    "tool_calls": calls}

    event_id = ctx.get("event_id") or (int(m.group(1)) if (m := re.search(r"(?:event|событи\w*|#)\s*(\d+)", q)) else None)
    if event_id and re.search(r"(explain|объясн|detail|подробн|event|событ)", q):
        e = use("get_conjunction", event_id=event_id)
        if e.get("kind") == "unavailable":
            return {"mode": "offline", "answer": e["reason"], "tool_calls": calls}
        ric = e["relative_position_ric_km"]
        pc_line = (f"Collision probability: **{e['pc']:.2e}** ({e['pc_status']}; {e['pc_note']})"
                   if e["pc"] is not None else "Probability of Collision unavailable — insufficient uncertainty data.")
        spans = e.get("propagation_span_days") or {}
        ans = (f"### Close approach #{e['event_id']}\n"
               f"**{e['primary']} {e['primary_name'] or ''}** and **{e['secondary']} {e['secondary_name'] or ''}**\n\n"
               f"| Quantity | Value | Nature |\n|---|---|---|\n"
               f"| TCA | {e['tca'][:23].replace('T', ' ')} UTC | prediction (SGP4) |\n"
               f"| Miss distance | {e['miss_distance_km']:.3f} km | prediction |\n"
               f"| Relative speed | {e['relative_speed_km_s']:.2f} km/s | prediction |\n"
               f"| Radial / in-track / cross-track | {ric['radial']:+.3f} / {ric['in_track']:+.3f} / {ric['cross_track']:+.3f} km | prediction |\n"
               f"| Screening tier | {e['screening_tier']} | classification |\n\n"
               f"Why this tier: {e['tier_reason']}.\n\n{pc_line}\n\n"
               f"**Data basis:** element sets with epochs {e['element_epochs']['primary']} (primary) and "
               f"{e['element_epochs']['secondary']} (secondary); propagation span "
               f"{spans.get('primary', 0):.2f} / {spans.get('secondary', 0):.2f} days; data confidence "
               f"**{e['data_confidence']}**.\n\n"
               "**Limitations:** TLE-based predictions carry no formal uncertainty; along-track errors of several "
               "kilometres per day of propagation are typical in LEO. A close approach is not a collision.")
        return {"mode": "offline", "answer": ans + demo_note, "tool_calls": calls}

    if re.search(r"(closest|close approach|conjunction|сближен|ближайш)", q):
        res = use("list_conjunctions", limit=8, norad_id=ids[0] if ids else None)
        if res.get("kind") == "unavailable":
            return {"mode": "offline", "answer": res["reason"] + demo_note, "tool_calls": calls}
        run = res["screening_run"]
        ans = (f"### Closest predicted approaches\nScreening run #{run['id']} computed {run['computed_at'][:16]} UTC, "
               f"window {run['window'][0][:16]} → {run['window'][1][:16]} UTC, threshold {run['threshold_km']} km, "
               f"{run['objects_screened']} objects.\n\n" + (_events_table(res["events"]) if res["events"] else
                                                            "No approaches below the threshold.") +
               "\n\nTiers are distance-based screening classes, not collision probabilities.")
        return {"mode": "offline", "answer": ans + demo_note, "tool_calls": calls}

    if re.search(r"(compare|сравн)", q) and len(ids) >= 2:
        res = use("compare_objects", norad_ids=ids[:2])
        rows = ["| Quantity | " + " | ".join(str(i) for i in ids[:2]) + " |", "|---|---|---|"]
        objs = [o.get("object") or {} for o in res["objects"]]
        for key, lab in [("name", "Name"), ("object_type", "Type"), ("regime", "Regime"), ("perigee_km", "Perigee km"),
                         ("apogee_km", "Apogee km"), ("inclination", "Inclination °"), ("period_min", "Period min"),
                         ("latest_epoch", "Element epoch"), ("quality", "Data quality")]:
            vals = []
            for o in objs:
                v = o.get(key)
                vals.append(f"{v:.2f}" if isinstance(v, float) else ", ".join(v) if isinstance(v, list) else str(v))
            rows.append(f"| {lab} | " + " | ".join(vals) + " |")
        return {"mode": "offline", "answer": "### Object comparison (catalogue data)\n" + "\n".join(rows) + demo_note,
                "tool_calls": calls}

    if ids and re.search(r"(object|satellite|спутник|объект|about|о |info|инфо|where|где)", q) or (ids and len(q) < 20):
        res = use("get_object", norad_id=ids[0])
        if "error" in res:
            return {"mode": "offline", "answer": res["error"], "tool_calls": calls}
        o = res["object"]
        cs = res.get("current_state", {})
        ans = (f"### {o['norad_id']} {o['name'] or ''}\n"
               f"Type: {o['object_type'] or 'not available'} · Regime: {o['regime']} · Constellations: "
               f"{', '.join(o['constellations']) or 'none recorded'}\n\n"
               f"Perigee {o['perigee_km']:.1f} km, apogee {o['apogee_km']:.1f} km, inclination {o['inclination']:.3f}°, "
               f"period {o['period_min']:.2f} min — catalog-provided mean elements, epoch {o['latest_epoch']}.\n\n")
        if cs.get("lat_deg") is not None:
            ans += (f"Propagated position at {cs['time'][:19]} UTC: lat {cs['lat_deg']}°, lon {cs['lon_deg']}°, "
                    f"altitude {cs['altitude_km']} km (SGP4, {cs['provenance']['propagation_span_days']} days from "
                    f"epoch; confidence {cs['provenance']['level']}).\n\n")
        ans += f"Data quality: {', '.join(o['quality'])}."
        return {"mode": "offline", "answer": ans + demo_note, "tool_calls": calls}

    if re.search(r"(unusual|anomal|maneuv|manoeuv|манёвр|маневр|аномал|необычн)", q):
        res = use("list_orbital_events", limit=10)
        lines = [f"- **{e['norad_id']} {e['name'] or ''}** — {e['label']} at {e['event_time'][:16]} UTC; "
                 f"{'; '.join(e['triggers'] or [])}" for e in res["events"]]
        ans = "### Recent orbital events (statistical candidates)\n" + ("\n".join(lines) or "No events detected.") + \
              "\n\nThese are candidates detected from element-set history and require verification."
        return {"mode": "offline", "answer": ans + demo_note, "tool_calls": calls}

    if re.search(r"(outdated|stale|old data|устар)", q):
        res = use("stale_objects", limit=10)
        lines = [f"| {o['norad_id']} | {o['name']} | {o['latest_epoch'][:16]} | {o['data_age_days']:.1f} d |"
                 for o in res["oldest_element_sets"]]
        ans = "### Oldest element sets\n| NORAD | Name | Epoch | Age |\n|---|---|---|---|\n" + "\n".join(lines) + \
              "\n\nData age is not positional accuracy, but SGP4 predictions from old elements degrade quickly."
        return {"mode": "offline", "answer": ans + demo_note, "tool_calls": calls}

    if re.search(r"(re-?entry|decay|вход в атмосфер|сход)", q):
        res = use("reentry_candidates", limit=10)
        lines = [f"| {r['norad_id']} | {r['name']} | {r['perigee_km']:.0f} | {(r['nominal'] or '')[:10]} | "
                 f"{(r['window'][0] or '')[:10]} – {(r['window'][1] or '')[:10]} |" for r in res["estimates"]]
        ans = ("### Re-entry watch (approximate estimates)\n| NORAD | Name | Perigee km | Nominal | Window |\n"
               "|---|---|---|---|---|\n" + "\n".join(lines) +
               "\n\nWindows come from an exponential-atmosphere model; real uncertainty is large.")
        return {"mode": "offline", "answer": ans + demo_note, "tool_calls": calls}

    regime = next((r for r in ("LEO", "MEO", "GEO", "HEO") if r.lower() in q), None)
    res = use("environment_summary", regime=regime)
    sm = res["summary"]
    ans = (f"### {'%s environment' % regime if regime else 'Orbital environment'} summary\n"
           f"Tracked on orbit: **{sm['tracked_on_orbit']}** objects (catalogue, as of {res['provenance']['as_of']}).\n\n"
           "| Type | Count |\n|---|---|\n" + "\n".join(f"| {k} | {v} |" for k, v in sorted(sm["by_type"].items())) +
           "\n\nFreshness: " + ", ".join(f"{k} {v}" for k, v in res["freshness"].items()) + ".")
    conj = use("list_conjunctions", limit=3)
    if conj.get("events"):
        ans += "\n\nClosest predicted approaches:\n\n" + _events_table(conj["events"])
    return {"mode": "offline", "answer": ans + demo_note, "tool_calls": calls}


def ask(session: Session, question: str, history: list[dict] | None = None, context: dict | None = None) -> dict:
    s = get_settings()
    if s.anthropic_api_key:
        try:
            return ask_llm(session, question, history, context)
        except Exception as exc:  # fall back but say so
            res = ask_offline(session, question, context)
            res["notice"] = f"AI provider unavailable ({exc.__class__.__name__}); answered by the offline analyst."
            return res
    res = ask_offline(session, question, context)
    res["notice"] = ("Offline analyst (no AI provider configured). Set OS_ANTHROPIC_API_KEY to enable "
                     "free-form analysis with the same data tools.")
    return res
