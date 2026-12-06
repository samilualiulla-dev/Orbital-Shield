import { useState } from 'react';
import { useApi, useJob } from '@/api/hooks';
import { BarList } from '@/components/charts/Charts';
import { TierBadge } from '@/components/ui/Badges';
import { Icon } from '@/components/ui/Icon';
import { PageHead, Panel, Provenance } from '@/components/ui/Panel';
import { Empty, Loading } from '@/components/ui/States';
import { TYPE_COLOR, TYPE_ORDER } from '@/lib/colors';
import { fmtInt, fmtKm, fmtUTC } from '@/lib/format';

interface ReportMeta { id: number; kind: string; created_at: string; period: [string, string]; data_mode: string }

function ReportView({ id }: { id: number }) {
  const r = useApi<{ id: number; kind: string; content: any }>(['report', id], `/reports/${id}`);
  if (r.isLoading) return <Loading />;
  const c = r.data!.content;
  const env = c.environment;
  return (
    <div className="stack">
      <Panel title={c.title} sub={`${r.data!.kind} report, period ${fmtUTC(c.period.start)} – ${fmtUTC(c.period.end)} UTC`}
        actions={<>
          <a className="btn btn--sm" href={`/api/v1/reports/${id}/pdf`}><Icon name="download" /> PDF</a>
          <a className="btn btn--sm" href={`/api/v1/reports/${id}/csv`}><Icon name="download" /> CSV</a>
        </>}>
        <Provenance items={[['Generated', `${fmtUTC(c.generated_at)} UTC`], ['Data mode', c.data_mode.mode]]} />
      </Panel>
      <div className="grid grid-2">
        <Panel title="1. Orbital environment">
          <div className="stat__value">{fmtInt(env.tracked_on_orbit)}<small>tracked on orbit</small></div>
          <div style={{ marginTop: 10 }}><BarList total={env.tracked_on_orbit} items={TYPE_ORDER.filter((t) => env.by_type[t]).map((t) => ({ key: t, label: t.toLowerCase(), value: env.by_type[t], color: TYPE_COLOR[t] }))} /></div>
        </Panel>
        <Panel title="2. Catalogue activity">
          <dl className="kv"><dt>New objects</dt><dd>{fmtInt(c.catalog_activity.new_objects)}</dd><dt>New element sets</dt><dd>{fmtInt(c.catalog_activity.new_element_sets)}</dd></dl>
        </Panel>
        <Panel title="3. Conjunction assessment" className="span-2" flush>
          {c.conjunctions.events.length ? (
            <table className="table"><thead><tr><th>Tier</th><th>Objects</th><th>TCA</th><th className="r">Miss</th><th>Pc</th></tr></thead>
              <tbody>{c.conjunctions.events.slice(0, 15).map((e: any) => (
                <tr key={e.id}><td><TierBadge tier={e.tier} /></td><td>{e.primary_name ?? e.primary} × {e.secondary_name ?? e.secondary}</td><td className="mono nowrap">{fmtUTC(e.tca)}</td>
                  <td className="r">{fmtKm(e.miss_km)}</td><td>{e.pc !== null ? `${e.pc.toExponential(1)} (${e.pc_status})` : 'unavailable'}</td></tr>))}</tbody></table>
          ) : <p className="muted" style={{ padding: 14 }}>No close approaches in this period.</p>}
        </Panel>
        <Panel title="4. Orbital anomalies and manoeuvre candidates">
          {c.orbital_events.length ? c.orbital_events.slice(0, 10).map((e: any) => <div key={e.id} style={{ marginBottom: 6 }}><b>{e.name ?? e.norad_id ?? ''}</b> {e.label} <span className="faint">{fmtUTC(e.time)}</span></div>) : <p className="muted">None.</p>}
        </Panel>
        <Panel title="5–7. Debris, re-entry, data quality">
          <dl className="kv">
            <dt>Debris / rocket bodies</dt><dd>{fmtInt(env.by_type.DEBRIS ?? 0)} / {fmtInt(env.by_type['ROCKET BODY'] ?? 0)}</dd>
            <dt>Re-entry estimates</dt><dd>{c.reentry.length}</dd>
            <dt>Freshness</dt><dd>{Object.entries(c.data_quality.freshness).map(([k, v]) => `${k} ${v}`).join(', ')}</dd>
          </dl>
        </Panel>
        <Panel title="Limitations" className="span-2"><ul className="muted" style={{ margin: 0, paddingLeft: 18 }}>{c.limitations.map((l: string) => <li key={l}>{l}</li>)}</ul></Panel>
      </div>
    </div>
  );
}

export default function Reports() {
  const list = useApi<ReportMeta[]>(['reports'], '/reports');
  const job = useJob('Report');
  const [sel, setSel] = useState<number | null>(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const active = sel ?? list.data?.[0]?.id ?? null;
  return (
    <div className="page">
      <PageHead title="Reports" desc="Snapshots of the orbital environment for a period, with data sources, timestamps and limitations. Export as PDF or CSV."
        actions={<>
          <button className="btn" disabled={job.running} onClick={() => job.start('/reports', { kind: 'daily' })}><Icon name="report" /> Daily report</button>
          <button className="btn" disabled={job.running} onClick={() => job.start('/reports', { kind: 'weekly' })}><Icon name="report" /> Weekly report</button>
        </>} />
      <div className="grid grid-3">
        <div className="stack">
          <Panel title="Custom period">
            <div className="stack" style={{ gap: 8 }}>
              <div className="field"><label htmlFor="rs">Start (UTC)</label><input id="rs" className="input" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></div>
              <div className="field"><label htmlFor="re">End (UTC)</label><input id="re" className="input" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
              <button className="btn btn--primary" disabled={!start || !end || job.running} onClick={() => job.start('/reports', { kind: 'custom', start: `${start}:00Z`, end: `${end}:00Z` })}>Generate</button>
            </div>
          </Panel>
          <Panel title="Generated reports" flush>
            {list.isLoading ? <Loading /> : !list.data?.length ? <Empty title="No reports yet">Generate a daily report to start.</Empty> : (
              <table className="table"><tbody>{list.data.map((r) => (
                <tr key={r.id} className={`clickable ${active === r.id ? 'selected' : ''}`} onClick={() => setSel(r.id)}>
                  <td>#{r.id} {r.kind}</td><td className="faint mono nowrap">{fmtUTC(r.created_at)}</td><td>{r.data_mode === 'demo' && <span className="badge badge--synthetic">demo</span>}</td></tr>))}</tbody></table>
            )}
          </Panel>
        </div>
        <div className="span-2">{active ? <ReportView id={active} /> : <Panel><p className="muted">Select or generate a report.</p></Panel>}</div>
      </div>
    </div>
  );
}
