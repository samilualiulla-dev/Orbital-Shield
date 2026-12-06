import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, qs } from '@/api/client';
import { useApi, useJob } from '@/api/hooks';
import type { OrbitalEvent } from '@/api/types';
import { Icon } from '@/components/ui/Icon';
import { PageHead, Panel, Provenance } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { useToast } from '@/components/ui/Toast';
import { fmtInt, fmtKm, fmtNum, fmtUTC } from '@/lib/format';

const TABS = [
  { key: 'maneuver_candidate', label: 'Manoeuvre candidates', desc: 'Possible orbit changes found by comparing consecutive element sets: drag-detrended semi-major-axis jumps and SGP4 propagation residuals, each scored against the object\'s own history.' },
  { key: 'anomaly', label: 'Anomalies', desc: 'Statistically unusual changes — inclination or eccentricity steps, decay-rate changes, tracking gaps — flagged with robust z-scores.' },
  { key: 'fragmentation_candidate', label: 'Fragmentation', desc: 'Several newly catalogued debris pieces sharing an older launch designator — a possible breakup.' },
];

function EventCard({ e }: { e: OrbitalEvent }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const setStatus = async (status: string) => {
    setBusy(true);
    try {
      await api.patch(`/events/${e.id}`, { status });
      qc.invalidateQueries({ queryKey: ['events'] });
      toast(`Event marked ${status}`, 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const ev = e.evidence ?? {};
  return (
    <article className="panel" style={{ padding: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <div className="row">
            {e.norad_id ? <Link to={`/intelligence?norad=${e.norad_id}`} style={{ fontSize: 'var(--fs-16)' }}>{e.name ?? e.norad_id}</Link>
              : <span style={{ fontSize: 'var(--fs-16)' }}>{ev.launch_designator}</span>}
            {e.norad_id && <span className="faint">NORAD {e.norad_id}</span>}
            <span className={`badge ${e.status === 'confirmed' ? 'badge--good' : e.status === 'dismissed' ? '' : 'badge--warning'}`}>{e.status}</span>
          </div>
          <div style={{ marginTop: 2 }}>{e.label}</div>
        </div>
        <div className="row">
          <button className="btn btn--sm" disabled={busy || e.status === 'confirmed'} onClick={() => setStatus('confirmed')}><Icon name="check" /> Confirm</button>
          <button className="btn btn--sm" disabled={busy || e.status === 'dismissed'} onClick={() => setStatus('dismissed')}>Dismiss</button>
          {e.status !== 'unverified' && <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setStatus('unverified')}>Reset</button>}
        </div>
      </div>
      <ul style={{ margin: '10px 0', paddingLeft: 18 }}>
        {(ev.triggers ?? []).map((t: string) => <li key={t}>{t}</li>)}
      </ul>
      {e.kind === 'maneuver_candidate' && (
        <dl className="kv" style={{ marginBottom: 8 }}>
          <dt>Between element sets</dt><dd>{fmtUTC(ev.epoch_before)} → {fmtUTC(ev.epoch_after)} UTC</dd>
          <dt>Δ semi-major axis</dt><dd>{fmtNum(ev.delta_a_km, 3)} km (drag-detrended {fmtNum(ev.delta_a_detrended_km, 3)} km; typical drift {fmtNum(ev.typical_da_rate_km_per_day, 4)} km/day)</dd>
          <dt>Δ inclination / Δ eccentricity</dt><dd>{fmtNum(ev.delta_inclination_deg, 5)}° / {ev.delta_eccentricity?.toExponential(2)}</dd>
          {ev.residual_ric_km && <><dt>Propagation residual (R / I / C)</dt><dd>{ev.residual_ric_km.map((v: number) => fmtKm(v)).join(' / ')}</dd></>}
          <dt>Other possible causes</dt><dd className="muted">{(ev.alternative_explanations ?? []).join('; ')}</dd>
        </dl>
      )}
      {e.kind === 'fragmentation_candidate' && <p className="muted">{fmtInt(ev.new_objects)} new pieces; launch {ev.launch_date ?? 'date unknown'}. First NORAD IDs: {(ev.norad_ids ?? []).slice(0, 12).join(', ')}…</p>}
      <Provenance items={[['Event time', `${fmtUTC(e.event_time)} UTC`], ['Detected', `${fmtUTC(e.detected_at)} UTC`], ['Score', e.score !== null ? fmtNum(e.score, 1) : null], ['Method', e.method]]} />
    </article>
  );
}

export default function Maneuvers() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'maneuver_candidate';
  const status = params.get('status') ?? '';
  const q = useApi<{ total: number; items: OrbitalEvent[] }>(['events', tab, status], `/events${qs({ kind: tab, status, limit: 200 })}`);
  const job = useJob('Orbital analytics');
  const meta = TABS.find((t) => t.key === tab)!;
  return (
    <div className="page">
      <PageHead title="Maneuver Detection" desc="Every detection is a candidate: TLE fitting changes, drag spikes and cross-tagging can look like manoeuvres. Confirm or dismiss after checking the evidence."
        actions={<button className="btn" disabled={job.running} onClick={() => job.start('/analysis/run')}>
          {job.running ? <><span className="spinner" style={{ width: 14, height: 14 }} /> Analysing</> : <><Icon name="refresh" /> Re-run analytics</>}</button>} />
      <div className="tabs" role="tablist">
        {TABS.map((t) => <button key={t.key} role="tab" className="tab" aria-selected={tab === t.key} onClick={() => setParams({ tab: t.key })}>{t.label}</button>)}
      </div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <p className="muted" style={{ maxWidth: '80ch' }}>{meta.desc}</p>
        <div className="chips">
          {['', 'unverified', 'confirmed', 'dismissed'].map((s) => (
            <button key={s} className="chip" aria-pressed={status === s} onClick={() => setParams({ tab, ...(s ? { status: s } : {}) })}>{s || 'All'}</button>
          ))}
        </div>
      </div>
      {q.isLoading ? <Loading /> : q.isError ? <ErrorState error={q.error} /> : !q.data?.items.length ? (
        <Panel><Empty title="No events">Nothing matches. Analytics run automatically after each data update, or use “Re-run analytics”.</Empty></Panel>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          <span className="muted">{fmtInt(q.data.total)} events</span>
          {q.data.items.map((e) => <EventCard key={e.id} e={e} />)}
        </div>
      )}
    </div>
  );
}
