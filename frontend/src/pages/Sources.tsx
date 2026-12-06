import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { useApi, useJob, useStatus } from '@/api/hooks';
import type { Job } from '@/api/types';
import { Icon } from '@/components/ui/Icon';
import { PageHead, Panel } from '@/components/ui/Panel';
import { ErrorState, Loading } from '@/components/ui/States';
import { useToast } from '@/components/ui/Toast';
import { fmtInt, fmtRelative, fmtUTC } from '@/lib/format';

interface Sources {
  data_mode: { mode: string; real_objects: number; synthetic_objects: number };
  celestrak: { datasets: { dataset: string; url: string; last_status: string | null; last_time: string | null; last_message: string | null; next_allowed: string | null }[];
    satcat_url: string; eop_url: string; policy: { min_interval_minutes: number; max_errors_per_2h: number; note: string } };
  spacetrack: { configured: boolean; note: string };
  log: { id: number; source: string; dataset: string; status: string; started_at: string; http_status: number | null; received: number; valid: number; invalid: number; new_objects: number; new_element_sets: number; message: string | null }[];
}

const statusBadge = (s: string | null) => <span className={`badge ${s === 'ok' ? 'badge--good' : s === 'failed' ? 'badge--critical' : s === 'skipped' ? 'badge--warning' : ''}`}>{s ?? 'never'}</span>;

export default function SourcesPage() {
  const q = useApi<Sources>(['sources'], '/sources', { refetch: 10000 });
  const st = useStatus();
  const jobs = useApi<Job[]>(['jobs'], '/jobs?limit=10', { refetch: 3000 });
  const upd = useJob('CelesTrak update');
  const demo = useJob('Demo catalogue');
  const stj = useJob('Space-Track update');
  const qc = useQueryClient();
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const upload = async (f: File) => {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', f);
      const r = await api.post<{ status: string; message: string; new_element_sets: number }>('/sources/upload', fd);
      toast(`${f.name}: ${r.message}`, r.status === 'ok' ? 'success' : 'error');
      qc.invalidateQueries();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setUploading(false);
    }
  };
  const removeDemo = async () => {
    if (!window.confirm('Remove all synthetic demonstration objects and their analyses?')) return;
    await api.del('/sources/demo');
    toast('Demonstration data removed', 'success');
    qc.invalidateQueries();
  };

  if (q.isLoading) return <div className="page"><Loading /></div>;
  if (q.isError) return <div className="page"><ErrorState error={q.error} /></div>;
  const s = q.data!;
  return (
    <div className="page">
      <PageHead title="Data Sources" desc="Where OrbitalShield's data comes from, when it was last updated, and what the source usage policies allow." />
      <div className="grid grid-3">
        <Panel title="Data in use">
          <div className="stat__value" style={{ fontSize: 'var(--fs-28)' }}>{s.data_mode.mode === 'real' ? 'Catalogue data' : s.data_mode.mode === 'demo' ? 'Demonstration data' : 'No data'}</div>
          <dl className="kv" style={{ marginTop: 10 }}>
            <dt>Catalogue objects</dt><dd>{fmtInt(s.data_mode.real_objects)}</dd>
            <dt>Synthetic objects</dt><dd>{fmtInt(s.data_mode.synthetic_objects)}</dd>
            <dt>Element sets stored</dt><dd>{fmtInt(st.data?.element_sets)}</dd>
          </dl>
          <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 8 }}>When catalogue data exists, all analyses use it and synthetic objects are ignored.</p>
        </Panel>
        <Panel title="CelesTrak" sub="GP element sets (OMM), SATCAT, Earth orientation">
          <p className="muted" style={{ fontSize: 'var(--fs-13)' }}>{s.celestrak.policy.note}</p>
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn btn--primary" disabled={upd.running} onClick={() => upd.start('/sources/celestrak/update', {})}>
              {upd.running ? <><span className="spinner" style={{ width: 14, height: 14 }} /> Updating {Math.round((upd.job?.progress ?? 0) * 100)}%</> : <><Icon name="download" /> Update now</>}
            </button>
          </div>
          <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 8 }}>Each dataset is requested at most once every {s.celestrak.policy.min_interval_minutes} minutes; requests stop after {s.celestrak.policy.max_errors_per_2h} errors in 2 h.</p>
        </Panel>
        <div className="stack">
          <Panel title="Space-Track" sub="Full catalogue, GP history, decay predictions">
            {s.spacetrack.configured ? (
              <button className="btn" disabled={stj.running} onClick={() => stj.start('/sources/spacetrack/update')}><Icon name="download" /> Update from Space-Track</button>
            ) : <p className="muted" style={{ fontSize: 'var(--fs-13)' }}>Not configured. {s.spacetrack.note}</p>}
          </Panel>
          <Panel title="Other inputs">
            <div className="row">
              <button className="btn" disabled={uploading} onClick={() => file.current?.click()}><Icon name="upload" /> {uploading ? 'Importing…' : 'Import TLE / OMM file'}</button>
              <input ref={file} type="file" hidden accept=".txt,.tle,.json,.csv,.3le" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
              <button className="btn" disabled={demo.running} onClick={() => demo.start('/sources/demo')}>
                {demo.running ? <><span className="spinner" style={{ width: 14, height: 14 }} /> Generating</> : <><Icon name="diamond" /> Load demo</>}
              </button>
              {s.data_mode.synthetic_objects > 0 && <button className="btn btn--ghost btn--danger" onClick={removeDemo}>Remove demo</button>}
            </div>
          </Panel>
        </div>
      </div>
      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <Panel title="CelesTrak datasets" flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Dataset</th><th>Last status</th><th>Last request</th><th>Next allowed</th></tr></thead>
              <tbody>{s.celestrak.datasets.map((d) => (
                <tr key={d.dataset} title={d.last_message ?? ''}><td>{d.dataset}</td><td>{statusBadge(d.last_status)}</td>
                  <td className="faint">{d.last_time ? fmtRelative(d.last_time) : '—'}</td><td className="faint mono">{d.next_allowed ? fmtUTC(d.next_allowed) : 'now'}</td></tr>))}</tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Background jobs" flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Job</th><th>Status</th><th>Started</th><th>Result</th></tr></thead>
              <tbody>{jobs.data?.map((j) => (
                <tr key={j.id}><td>{j.kind.replace('_', ' ')}</td>
                  <td>{j.status === 'running' ? <div style={{ width: 80 }} className="progress"><div style={{ width: `${j.progress * 100}%` }} /></div> : statusBadge(j.status === 'done' ? 'ok' : j.status)}</td>
                  <td className="faint">{fmtRelative((j as any).started_at ?? (j as any).created_at)}</td><td className="muted" style={{ fontSize: 'var(--fs-12)' }}>{j.message}</td></tr>))}</tbody>
            </table>
          </div>
        </Panel>
      </div>
      <div style={{ height: 16 }} />
      <Panel title="Ingestion log" sub="Every request with its outcome, record counts and messages" flush>
        <div className="table-wrap" style={{ maxHeight: 460 }}>
          <table className="table">
            <thead><tr><th>Time (UTC)</th><th>Source</th><th>Dataset</th><th>Status</th><th className="r">HTTP</th><th className="r">Valid</th><th className="r">Rejected</th><th className="r">New objects</th><th className="r">New element sets</th><th>Message</th></tr></thead>
            <tbody>{s.log.map((r) => (
              <tr key={r.id}><td className="nowrap mono">{fmtUTC(r.started_at)}</td><td>{r.source}</td><td>{r.dataset}</td><td>{statusBadge(r.status)}</td>
                <td className="r faint">{r.http_status ?? '—'}</td><td className="r">{fmtInt(r.valid)}</td><td className="r">{fmtInt(r.invalid)}</td>
                <td className="r">{fmtInt(r.new_objects)}</td><td className="r">{fmtInt(r.new_element_sets)}</td>
                <td className="muted" style={{ fontSize: 'var(--fs-12)', maxWidth: 420 }}>{r.message}</td></tr>))}</tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
