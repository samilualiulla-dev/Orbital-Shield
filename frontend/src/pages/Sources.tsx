import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { useApi, useJob, useStatus } from '@/api/hooks';
import type { Job, ProviderStatus } from '@/api/types';
import { useModelManifest } from '@/components/models/useModels';
import { Icon } from '@/components/ui/Icon';
import { PageHead, Panel } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { useToast } from '@/components/ui/Toast';
import { fmtInt, fmtRelative, fmtUTC } from '@/lib/format';

interface DiscosSync { id: number; scope: string; status: string; started_at: string; finished_at: string | null; requests: number;
  successful_requests: number; requested_objects: number; found: number; not_found: number; http_status: number | null; rate_limited: boolean; message: string | null }

const STATE: Record<ProviderStatus['state'], { icon: string; cls: string }> = {
  connected: { icon: 'check', cls: 'prov-state--ok' },
  configured: { icon: 'info', cls: 'prov-state--pending' },
  available: { icon: 'info', cls: 'prov-state--idle' },
  'not-configured': { icon: 'x', cls: 'prov-state--off' },
  error: { icon: 'alert', cls: 'prov-state--error' },
};

function ProviderCard({ p, children }: { p: ProviderStatus; children?: ReactNode }) {
  const st = STATE[p.state] ?? STATE.available;
  return (
    <section className="provider" aria-labelledby={`prov-${p.key}`}>
      <div className="provider__head">
        <h3 id={`prov-${p.key}`}>{p.name}</h3>
        <span className={`prov-state ${st.cls}`}><Icon name={st.icon} size={13} />{p.label.replace(`${p.name} — `, '').replace(/^[^—]+— /, '')}</span>
      </div>
      <dl className="kv provider__kv">
        <dt>Access</dt><dd>{p.auth}</dd>
        <dt>Last successful sync</dt><dd>{p.last_success ? <>{fmtRelative(p.last_success)} <span className="faint mono">{fmtUTC(p.last_success)}</span></> : 'never'}</dd>
        {p.last_dataset && <><dt>Last dataset</dt><dd>{p.last_dataset}</dd></>}
        <dt>Provides</dt><dd>{p.categories.join(', ')}</dd>
        {p.policy && <><dt>Request policy</dt><dd>{p.policy}</dd></>}
        {p.next_allowed && <><dt>Next request allowed</dt><dd className="mono">{fmtUTC(p.next_allowed)} UTC</dd></>}
        {p.last_error && <><dt>Latest error</dt><dd className="provider__error">{p.last_error}</dd></>}
      </dl>
      {children && <div className="provider__actions">{children}</div>}
    </section>
  );
}

const HIERARCHY: [string, string, string][] = [
  ['Orbital elements', 'Space-Track GP and CelesTrak GP', 'Every element set is stored with its source; the newest epoch is used for propagation. Nothing is overwritten.'],
  ['Catalogue metadata', 'SATCAT from Space-Track or CelesTrak', 'A newer record updates a field only when it has a value; the source and time are recorded per object.'],
  ['Physical characteristics', 'ESA DISCOS', 'Mass, dimensions, shape and cross-sections exist only when DISCOS provides them. Radar cross-section comes from SATCAT.'],
  ['Identity matching', 'NORAD catalogue number', 'COSPAR designators are compared to verify the match; names are compared for information only. Disagreements are shown, not resolved.'],
  ['Re-entry predictions', 'Space-Track TIP messages', 'Official predictions are kept separate from OrbitalShield\'s own approximate decay estimates.'],
  ['Close approaches', 'OrbitalShield screening; Space-Track public CDMs', 'Reported collision probabilities are labelled as reported; miss distance is never presented as a probability.'],
  ['3D models', 'NASA 3D Resources; OrbitalShield procedural models', 'Each model is labelled exact, representative or generic. Model geometry is never used as a physical measurement.'],
];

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
  const dsync = useJob('ESA DISCOS sync');
  const prov = useApi<{ providers: ProviderStatus[] }>(['providers'], '/providers', { refetch: 15000 });
  const dlog = useApi<{ syncs: DiscosSync[] }>(['discos-syncs'], '/sources/discos/syncs', { refetch: 30000 });
  const manifest = useModelManifest();
  const [stWhat, setStWhat] = useState<string[]>(['gp', 'satcat', 'tip']);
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
      <div className="sources-summary">
        <div>
          <div className="sources-summary__label">Data in use</div>
          <div className="sources-summary__value">{s.data_mode.mode === 'real' ? 'Catalogue data' : s.data_mode.mode === 'demo' ? 'Demonstration data' : 'No data'}</div>
        </div>
        <dl className="kv">
          <dt>Catalogue objects</dt><dd className="mono">{fmtInt(s.data_mode.real_objects)}</dd>
          <dt>Synthetic objects</dt><dd className="mono">{fmtInt(s.data_mode.synthetic_objects)}</dd>
          <dt>Element sets stored</dt><dd className="mono">{fmtInt(st.data?.element_sets)}</dd>
        </dl>
        <p className="faint" style={{ fontSize: 'var(--fs-12)', maxWidth: 360 }}>When catalogue data exists, all analyses use it and synthetic objects are ignored.</p>
      </div>

      <h2 className="sources-h">Providers</h2>
      {!prov.data ? <Loading /> : (
        <div className="providers">
          {prov.data.providers.map((p) => (
            <ProviderCard key={p.key} p={p}>
              {p.key === 'celestrak' && (
                <button className="btn btn--primary" disabled={upd.running} onClick={() => upd.start('/sources/celestrak/update', {})}>
                  {upd.running ? <><span className="spinner" style={{ width: 14, height: 14 }} /> Updating {Math.round((upd.job?.progress ?? 0) * 100)}%</> : <><Icon name="download" /> Update now</>}
                </button>
              )}
              {p.key === 'esa-discos' && (p.state === 'not-configured' ? (
                <p className="faint" style={{ fontSize: 'var(--fs-12)', margin: 0 }}>
                  Set <code>OS_DISCOS_TOKEN</code> in <code>backend/.env</code>, restart the backend and run <code>python -m orbitalshield.cli discos-test</code>. The token stays on the server.
                </p>
              ) : (
                <>
                  <button className="btn" disabled={dsync.running || s.data_mode.mode !== 'real'} onClick={() => dsync.start('/sources/discos/sync', { scope: 'missing' })}
                    title={s.data_mode.mode !== 'real' ? 'Load catalogue data first: synthetic objects have no DISCOS records' : 'Request objects without a DISCOS record'}>
                    <Icon name="download" /> {dsync.running ? `Syncing ${Math.round((dsync.job?.progress ?? 0) * 100)}%` : 'Sync missing objects'}
                  </button>
                  <button className="btn btn--ghost" disabled={dsync.running || s.data_mode.mode !== 'real'} onClick={() => dsync.start('/sources/discos/sync', { scope: 'stale' })}>Refresh old records</button>
                </>
              ))}
              {p.key === 'spacetrack' && (p.state === 'not-configured' ? (
                <p className="faint" style={{ fontSize: 'var(--fs-12)', margin: 0 }}>{s.spacetrack.note}</p>
              ) : (
                <>
                  <button className="btn" disabled={stj.running} onClick={() => stj.start('/sources/spacetrack/update', { what: stWhat })}><Icon name="download" /> Update from Space-Track</button>
                  <div className="row" style={{ gap: 10, fontSize: 'var(--fs-12)' }}>
                    {(['gp', 'satcat', 'tip', 'cdm_public'] as const).map((w) => (
                      <label key={w} className="row" style={{ gap: 4 }}>
                        <input type="checkbox" checked={stWhat.includes(w)} onChange={(e) => setStWhat((x) => e.target.checked ? [...x, w] : x.filter((y) => y !== w))} />
                        {{ gp: 'GP', satcat: 'SATCAT', tip: 'TIP', cdm_public: 'Public CDM' }[w]}
                      </label>
                    ))}
                  </div>
                </>
              ))}
              {p.key === 'files' && (
                <>
                  <button className="btn" disabled={uploading} onClick={() => file.current?.click()}><Icon name="upload" /> {uploading ? 'Importing…' : 'Import TLE / OMM / CDM'}</button>
                  <input ref={file} type="file" hidden accept=".txt,.tle,.json,.csv,.3le,.kvn,.cdm" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
                  <button className="btn btn--ghost" disabled={demo.running} onClick={() => demo.start('/sources/demo')}>
                    {demo.running ? <><span className="spinner" style={{ width: 14, height: 14 }} /> Generating</> : <><Icon name="diamond" /> Load demo</>}
                  </button>
                  {s.data_mode.synthetic_objects > 0 && <button className="btn btn--ghost btn--danger" onClick={removeDemo}>Remove demo</button>}
                </>
              )}
            </ProviderCard>
          ))}
          <section className="provider" aria-labelledby="prov-models">
            <div className="provider__head">
              <h3 id="prov-models">3D model library</h3>
              <span className="prov-state prov-state--idle"><Icon name="info" size={13} />{manifest.data ? `${manifest.data.models.length} models` : 'loading'}</span>
            </div>
            {manifest.data && (
              <dl className="kv provider__kv">
                <dt>Exact</dt><dd>{manifest.data.models.filter((m) => m.accuracy === 'exact').length}</dd>
                <dt>Representative</dt><dd>{manifest.data.models.filter((m) => m.accuracy === 'representative').length}</dd>
                <dt>Generic</dt><dd>{manifest.data.models.filter((m) => m.accuracy === 'generic').length}</dd>
                <dt>Sources</dt><dd>NASA 3D Resources, OrbitalShield procedural models</dd>
              </dl>
            )}
            <div className="provider__actions"><Link className="btn" to="/sources/models">Open model library</Link></div>
          </section>
        </div>
      )}

      <h2 className="sources-h">Provenance and source hierarchy</h2>
      <Panel flush>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Data</th><th>Source</th><th>How sources are combined</th></tr></thead>
            <tbody>{HIERARCHY.map(([a, b, c]) => <tr key={a}><td className="nowrap">{a}</td><td>{b}</td><td className="muted">{c}</td></tr>)}</tbody>
          </table>
        </div>
        {prov.data?.providers.find((p) => p.key === 'esa-discos')?.has_records && (
          <p className="faint" style={{ fontSize: 'var(--fs-12)', padding: '10px 16px 14px', margin: 0 }}>{prov.data.providers.find((p) => p.key === 'esa-discos')?.attribution}</p>
        )}
      </Panel>

      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <Panel title="ESA DISCOS synchronisation log" sub="Each run with its request count and outcome" flush>
          {!dlog.data?.syncs.length ? <Empty title="No DISCOS requests yet">Requests appear here once a token is configured and a sync has run.</Empty> : (
            <div className="table-wrap" style={{ maxHeight: 320 }}>
              <table className="table table--nowrap">
                <thead><tr><th>Started (UTC)</th><th>Scope</th><th>Status</th><th className="r">Requests</th><th className="r">Found</th><th className="r">Not found</th><th>Message</th></tr></thead>
                <tbody>{dlog.data.syncs.map((r) => (
                  <tr key={r.id}><td className="mono">{fmtUTC(r.started_at)}</td><td>{r.scope}</td><td>{statusBadge(r.status)}</td>
                    <td className="r">{r.successful_requests}/{r.requests}</td><td className="r">{fmtInt(r.found)}</td><td className="r">{fmtInt(r.not_found)}</td>
                    <td className="muted" style={{ fontSize: 'var(--fs-12)', whiteSpace: 'normal', minWidth: 200 }}>{r.rate_limited ? 'Rate limited. ' : ''}{r.message}</td></tr>))}</tbody>
              </table>
            </div>
          )}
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
      <Panel title="CelesTrak datasets" sub="Each dataset is requested at most once per allowed interval" flush>
        <div className="table-wrap">
          <table className="table table--nowrap">
            <thead><tr><th>Dataset</th><th>Last status</th><th>Last request</th><th>Next allowed (UTC)</th></tr></thead>
            <tbody>{s.celestrak.datasets.map((d) => (
              <tr key={d.dataset} title={d.last_message ?? ''}><td>{d.dataset}</td><td>{statusBadge(d.last_status)}</td>
                <td className="faint">{d.last_time ? fmtRelative(d.last_time) : 'never'}</td><td className="faint mono">{d.next_allowed ? fmtUTC(d.next_allowed) : 'now'}</td></tr>))}</tbody>
          </table>
        </div>
      </Panel>
      <div style={{ height: 16 }} />
      <Panel title="Ingestion log" sub="Every request with its outcome, record counts and messages" flush>
        <div className="table-wrap" style={{ maxHeight: 460 }}>
          <table className="table table--nowrap">
            <thead><tr><th>Time (UTC)</th><th>Source</th><th>Dataset</th><th>Status</th><th className="r">HTTP</th><th className="r">Valid</th><th className="r">Rejected</th><th className="r">New objects</th><th className="r">New element sets</th><th>Message</th></tr></thead>
            <tbody>{s.log.map((r) => (
              <tr key={r.id}><td className="nowrap mono">{fmtUTC(r.started_at)}</td><td>{r.source}</td><td>{r.dataset}</td><td>{statusBadge(r.status)}</td>
                <td className="r faint">{r.http_status ?? '—'}</td><td className="r">{fmtInt(r.valid)}</td><td className="r">{fmtInt(r.invalid)}</td>
                <td className="r">{fmtInt(r.new_objects)}</td><td className="r">{fmtInt(r.new_element_sets)}</td>
                <td className="muted" style={{ fontSize: 'var(--fs-12)', whiteSpace: 'normal', minWidth: 260, maxWidth: 420 }}>{r.message}</td></tr>))}</tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
