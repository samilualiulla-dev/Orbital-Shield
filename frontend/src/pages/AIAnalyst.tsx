import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '@/api/client';
import { useStatus } from '@/api/hooks';
import { fmtRelative } from '@/lib/format';
import { Icon } from '@/components/ui/Icon';
import { PageHead } from '@/components/ui/Panel';

interface ToolCall { tool: string; input: Record<string, unknown>; summary: string; result: unknown }
interface Answer { mode: 'llm' | 'offline'; model?: string; answer: string; tool_calls: ToolCall[]; notice?: string }
interface Msg { role: 'user' | 'assistant'; content: string; meta?: Answer; error?: boolean }

/** The analyst's data tools (backend ai/tools.py). Every number in an answer comes from one of these. */
const TOOLS: [string, string][] = [
  ['search_objects', 'Catalogue search'],
  ['get_object', 'Object record and quality'],
  ['compare_objects', 'Side-by-side orbits'],
  ['list_conjunctions', 'Screening results'],
  ['get_conjunction', 'Close-approach detail'],
  ['list_orbital_events', 'Manoeuvre and anomaly candidates'],
  ['environment_summary', 'Population by regime and type'],
  ['stale_objects', 'Outdated element sets'],
  ['reentry_candidates', 'Re-entry estimates'],
  ['data_status', 'Sources and data mode'],
  ['explain_term', 'Glossary'],
];

const SUGGESTIONS = [
  'Which objects have the closest predicted approaches?',
  'Summarize the current LEO environment.',
  'Show unusual orbital changes.',
  'Which data records are outdated?',
  'Which objects may re-enter soon?',
  'What does TCA mean?',
];

export default function AIAnalyst() {
  const [params] = useSearchParams();
  const st = useStatus();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const eventId = params.get('event');
  const objectId = params.get('object');
  const context = { ...(eventId ? { event_id: Number(eventId) } : {}), ...(objectId ? { norad_id: Number(objectId) } : {}) };

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' }); }, [msgs, busy]);
  useEffect(() => {
    if (eventId && msgs.length === 0) ask(`Explain close approach event ${eventId}.`);
    else if (objectId && msgs.length === 0) setInput(`Tell me about object ${objectId}.`);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function ask(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    const history = msgs.map((m) => ({ role: m.role, content: m.content }));
    setMsgs((m) => [...m, { role: 'user', content: question }]);
    setInput('');
    setBusy(true);
    try {
      const r = await api.post<Answer>('/ai/ask', { question, history, context });
      setMsgs((m) => [...m, { role: 'assistant', content: r.answer, meta: r }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: 'assistant', content: (e as Error).message, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  const llm = st.data?.integrations.ai_provider;
  return (
    <div className="page">
      <PageHead title="AI Analyst" desc="Ask about the data in OrbitalShield. The analyst can only use values returned by the platform's own tools — catalogue records, SGP4 predictions, screening results and statistical estimates — and says when information is unavailable." />
      <div className="workspace">
      <div className="chat">
        <div className="chat__log" ref={log} aria-live="polite">
          {msgs.length === 0 && (
            <div className="state" style={{ maxWidth: 620 }}>
              <h3>Start an analysis</h3>
              <p>Ask about objects, close approaches, orbital changes or terminology. Each answer lists the tool calls and the data it used, so every figure can be traced.</p>
            </div>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={`msg msg--${m.role}`}>
              {m.role === 'user' ? m.content : m.error ? <div className="field__error">{m.content}</div> : (
                <>
                  <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown></div>
                  {m.meta && (
                    <>
                      {m.meta.notice && <div className="msg__meta">{m.meta.notice}</div>}
                      <details className="tools">
                        <summary>Data used: {m.meta.tool_calls.map((c) => c.tool).join(', ') || 'none'} {m.meta.mode === 'llm' ? `(model ${m.meta.model})` : '(offline analyst)'}</summary>
                        {m.meta.tool_calls.map((c, k) => (
                          <div key={k} style={{ marginTop: 6 }}>
                            <div><b>{c.tool}</b>({JSON.stringify(c.input)})</div>
                            <pre>{JSON.stringify(c.result, null, 2).slice(0, 6000)}</pre>
                          </div>
                        ))}
                      </details>
                    </>
                  )}
                </>
              )}
            </div>
          ))}
          {busy && <div className="msg msg--assistant row"><span className="spinner" /> Querying OrbitalShield data…</div>}
        </div>
        <form className="chat__form" onSubmit={(e) => { e.preventDefault(); ask(input); }}>
          <textarea className="textarea" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about objects, close approaches, anomalies or terminology…"
            aria-label="Question" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input); } }} />
          <button className="btn btn--primary" disabled={busy || !input.trim()} type="submit"><Icon name="arrow" /> Ask</button>
        </form>
      </div>
      <aside className="workspace__rail" aria-label="Analyst context">
        <section>
          <div className="section-label">Analyst</div>
          {llm ? <p className="muted">Language model connected. Answers are written from tool results; every number comes from a tool call listed under the answer.</p>
            : <p className="muted">Offline analyst: questions are matched to the data tools and answered with fixed templates. Set <code>OS_ANTHROPIC_API_KEY</code> for free-form analysis.</p>}
          <dl className="kv" style={{ marginTop: 10 }}>
            <dt>Data mode</dt><dd>{st.data?.data_mode.mode ?? '—'}</dd>
            <dt>Newest elements</dt><dd>{st.data?.newest_epoch ? fmtRelative(st.data.newest_epoch) : '—'}</dd>
            {eventId && <><dt>Context</dt><dd>close approach #{eventId}</dd></>}
            {objectId && <><dt>Context</dt><dd className="mono">NORAD {objectId}</dd></>}
          </dl>
        </section>
        <section>
          <div className="section-label">Suggested questions</div>
          <div className="suggestions">
            {SUGGESTIONS.map((s) => <button key={s} className="btn btn--ghost btn--sm" disabled={busy} onClick={() => ask(s)}>{s}</button>)}
          </div>
        </section>
        <section>
          <div className="section-label">Data tools</div>
          <ul className="tool-list">
            {TOOLS.map(([k, d]) => <li key={k}><span className="mono">{k}</span><span className="faint">{d}</span></li>)}
          </ul>
        </section>
      </aside>
      </div>
    </div>
  );
}
