import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, qs } from '@/api/client';
import { useApi, useJob } from '@/api/hooks';
import type { ConjunctionEvent, ScreeningRun, Tier } from '@/api/types';
import { PcStatus, TierBadge } from '@/components/ui/Badges';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Icon } from '@/components/ui/Icon';
import { Modal } from '@/components/ui/Modal';
import { PageHead, Panel, Provenance } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { useToast } from '@/components/ui/Toast';
import { TIER, TIER_ORDER } from '@/lib/colors';
import { fmtInt, fmtKm, fmtRelative, fmtUTC, fmtSpeed } from '@/lib/format';

interface ListResp { run: ScreeningRun | null; total: number; tier_counts: Record<string, number>; items: ConjunctionEvent[] }

function ScreenModal({ onClose, onStart }: { onClose: () => void; onStart: (b: Record<string, unknown>) => void }) {
  const [hours, setHours] = useState(24);
  const [thr, setThr] = useState(10);
  const [step, setStep] = useState(10);
  const [prim, setPrim] = useState('');
  const ids = prim.split(/[\s,]+/).filter(Boolean).map(Number);
  const bad = ids.some((n) => !Number.isInteger(n) || n <= 0);
  return (
    <Modal title="Run conjunction screening" onClose={onClose} foot={<>
      <button className="btn btn--ghost" onClick={onClose}>Cancel</button>
      <button className="btn btn--primary" disabled={bad} onClick={() => onStart({ hours, threshold_km: thr, step_s: step, primaries: ids.length ? ids : undefined })}>Start screening</button>
    </>}>
      <p className="muted">Every object is propagated with SGP4 over the window; pairs closer than the threshold are refined to their exact Time of Closest Approach. Runs in the background.</p>
      <div className="form-row">
        <div className="field"><label htmlFor="sh">Window (hours from now)</label><input id="sh" className="input" type="number" min={0.5} max={168} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></div>
        <div className="field"><label htmlFor="st">Threshold (km)</label><input id="st" className="input" type="number" min={0.1} max={100} step={0.5} value={thr} onChange={(e) => setThr(Number(e.target.value))} /></div>
        <div className="field"><label htmlFor="ss">Grid step (s)</label><input id="ss" className="input" type="number" min={1} max={120} value={step} onChange={(e) => setStep(Number(e.target.value))} />
          <span className="field__hint">Smaller is slower; detection is guaranteed for any step.</span></div>
      </div>
      <div className="field">
        <label htmlFor="sp">Primary objects (optional NORAD IDs)</label>
        <input id="sp" className="input" value={prim} onChange={(e) => setPrim(e.target.value)} placeholder="Empty = all-vs-all; e.g. 25544, 48274" />
        {bad && <span className="field__error">Use whole NORAD numbers separated by commas.</span>}
      </div>
    </Modal>
  );
}

function CdmModal({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ event_id: number; pc: number | null; pc_status: string }>('/conjunctions/cdm', text);
      qc.invalidateQueries();
      toast(`CDM imported — Pc ${r.pc_status}`, 'success');
      nav(`/conjunctions/${r.event_id}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Import a Conjunction Data Message" onClose={onClose} foot={<>
      <button className="btn btn--ghost" onClick={onClose}>Cancel</button>
      <button className="btn btn--primary" disabled={!text.trim() || busy} onClick={submit}>{busy ? 'Importing…' : 'Import CDM'}</button>
    </>}>
      <p className="muted">Paste a CCSDS CDM in KVN form. When both objects carry position covariance (CR_R … CN_N), OrbitalShield computes the 2-D collision probability itself and shows it next to the originator's value.</p>
      <input type="file" accept=".txt,.kvn,.cdm" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} />
      <textarea className="textarea" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="CCSDS_CDM_VERS = 1.0 …" aria-label="CDM text" />
      {err && <div className="field__error">{err}</div>}
    </Modal>
  );
}

export default function Conjunctions() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const tierParam = params.get('tier');
  const norad = params.get('norad');
  const origin = params.get('origin') ?? 'screening';
  const sort = params.get('sort') ?? 'miss';
  const page = Number(params.get('page') ?? 0);
  const [modal, setModal] = useState<'screen' | 'cdm' | null>(null);
  const job = useJob('Conjunction screening');
  const limit = 50;
  const q = useApi<ListResp>(['conjunctions', tierParam, norad, origin, sort, page],
    `/conjunctions${qs({ tier: tierParam, norad_id: norad, origin: origin === 'cdm' ? 'cdm-upload' : null, sort, limit, offset: page * limit })}`, { keepPrevious: true });

  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v === null || v === '') p.delete(k); else p.set(k, v);
    if (k !== 'page') p.delete('page');
    setParams(p, { replace: true });
  };
  const tiers = new Set(tierParam ? tierParam.split(',') : []);
  const toggleTier = (t: Tier) => {
    const n = new Set(tiers);
    if (n.has(t)) n.delete(t); else n.add(t);
    set('tier', [...n].join(','));
  };

  const cols: Column<ConjunctionEvent>[] = [
    { key: 'tier', header: 'Tier', render: (e) => <TierBadge tier={e.screening_tier} /> },
    { key: 'a', header: 'Object A', render: (e) => <Link to={`/objects/${e.primary.norad_id}`} onClick={(ev) => ev.stopPropagation()}>{e.primary.name ?? e.primary.norad_id}</Link> },
    { key: 'b', header: 'Object B', render: (e) => <Link to={`/objects/${e.secondary.norad_id}`} onClick={(ev) => ev.stopPropagation()}>{e.secondary.name ?? e.secondary.norad_id}</Link> },
    { key: 'tca', header: 'TCA (UTC)', sortable: true, render: (e) => <span className="nowrap"><span className="mono">{fmtUTC(e.tca, true)}</span> <span className="faint">{fmtRelative(e.tca)}</span></span> },
    { key: 'miss', header: 'Min. separation', align: 'right', sortable: true, render: (e) => fmtKm(e.miss_distance_km) },
    { key: 'radial', header: 'Radial', align: 'right', render: (e) => (e.ric_km.radial === null ? 'Unavailable' : fmtKm(Math.abs(e.ric_km.radial))) },
    { key: 'speed', header: 'Rel. velocity', align: 'right', sortable: true, render: (e) => fmtSpeed(e.relative_speed_km_s) },
    { key: 'pc', header: 'Pc', render: (e) => <PcStatus pc={e.pc} status={e.pc_status} note={e.pc_note} /> },
    { key: 'conf', header: 'Data confidence', render: (e) => <span className={`badge ${e.data_confidence === 'nominal' ? 'badge--good' : e.data_confidence === 'degrading' ? 'badge--warning' : 'badge--serious'}`}>{e.data_confidence}</span> },
    { key: 'src', header: 'Source', render: (e) => <span className="faint">{e.origin === 'cdm-upload' ? 'CDM import' : e.origin === 'cdm-public' ? 'Space-Track CDM' : `run #${e.run_id}`}</span> },
  ];
  const run = q.data?.run;
  return (
    <div className="page">
      <PageHead title="Conjunction Analysis"
        desc="Predicted close approaches between tracked objects: Time of Closest Approach, miss distance, relative velocity and geometry. A close approach is not a collision."
        actions={<>
          <button className="btn" onClick={() => setModal('cdm')}><Icon name="upload" /> Import CDM</button>
          <button className="btn btn--primary" disabled={job.running} onClick={() => setModal('screen')}>
            {job.running ? <><span className="spinner" style={{ width: 14, height: 14 }} /> Screening {Math.round((job.job?.progress ?? 0) * 100)}%</> : <><Icon name="refresh" /> Run screening</>}
          </button>
        </>} />
      {modal === 'screen' && <ScreenModal onClose={() => setModal(null)} onStart={(b) => { job.start('/conjunctions/screen', b); setModal(null); }} />}
      {modal === 'cdm' && <CdmModal onClose={() => setModal(null)} />}

      <div className="stack">
        {run && origin === 'screening' && (
          <Panel>
            <div className="row" style={{ justifyContent: 'space-between', paddingTop: 10 }}>
              <Provenance items={[
                ['Screening run', `#${run.id}`],
                ['Computed', `${fmtUTC(run.started_at)} UTC`],
                ['Window', `${fmtUTC(run.window[0])} → ${fmtUTC(run.window[1])} UTC`],
                ['Objects', fmtInt(run.objects)],
                ['Threshold', `${run.params.threshold_km} km`],
                ['Grid', `${run.params.step_s} s`],
                ['Excluded (elements > 30 d old)', run.params.excluded_stale_elements ? fmtInt(run.params.excluded_stale_elements) : null],
                ['Population', run.params.population === 'synthetic' ? 'synthetic demo' : 'catalogue'],
              ]} />
            </div>
            <div className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>Method: {run.method}</div>
          </Panel>
        )}
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="chips" role="group" aria-label="Filter by tier">
            {TIER_ORDER.map((t) => (
              <button key={t} className="chip" aria-pressed={tiers.has(t)} onClick={() => toggleTier(t)} title={TIER[t].desc}>
                <span className="swatch" style={{ background: TIER[t].color }} />{t} <span className="n">{q.data?.tier_counts[t] ?? 0}</span>
              </button>
            ))}
            {norad && <button className="chip" aria-pressed onClick={() => set('norad', null)}>NORAD {norad} <Icon name="x" size={12} /></button>}
          </div>
          <div className="row">
            <div className="chips" role="group" aria-label="Event source">
              <button className="chip" aria-pressed={origin === 'screening'} onClick={() => set('origin', null)}>Screening</button>
              <button className="chip" aria-pressed={origin === 'cdm'} onClick={() => set('origin', 'cdm')}>CDM imports</button>
            </div>
          </div>
        </div>
        <Panel flush>
          {q.isLoading ? <Loading /> : q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !q.data?.items.length ? (
            <Empty title={run || origin === 'cdm' ? 'No events match these filters' : 'No screening has been run yet'}>
              {run ? 'Clear the tier filter or widen the screening threshold.' : 'Run a screening to find close approaches in the next 24 hours.'}
            </Empty>
          ) : (
            <>
              <DataTable columns={cols} rows={q.data.items} rowKey={(e) => e.id} onRowClick={(e) => nav(`/conjunctions/${e.id}`)}
                card={(e) => (
                  <Link to={`/conjunctions/${e.id}`} className="m-card">
                    <div className="m-card__top"><TierBadge tier={e.screening_tier} /><span className="mono faint">{fmtUTC(e.tca)}</span></div>
                    <div className="m-card__title">{e.primary.name ?? e.primary.norad_id} <span className="faint">×</span> {e.secondary.name ?? e.secondary.norad_id}</div>
                    <div className="m-card__meta">
                      <span className="nowrap">Miss {fmtKm(e.miss_distance_km)}</span><span className="nowrap">{fmtSpeed(e.relative_speed_km_s)}</span>
                      <span className="faint nowrap">{fmtRelative(e.tca)}</span>
                    </div>
                    <PcStatus pc={e.pc} status={e.pc_status} note={e.pc_note} />
                  </Link>
                )}
                sort={{ key: sort, dir: sort === 'speed' ? 'desc' : 'asc' }} onSort={(k) => set('sort', k)} caption="Close approaches" />
              <div className="pager">
                <span>{fmtInt(q.data.total)} events</span>
                <span className="row">
                  <button className="btn btn--sm" disabled={page === 0} onClick={() => set('page', String(page - 1))}>Previous</button>
                  <span>Page {page + 1} of {Math.max(1, Math.ceil(q.data.total / limit))}</span>
                  <button className="btn btn--sm" disabled={(page + 1) * limit >= q.data.total} onClick={() => set('page', String(page + 1))}>Next</button>
                </span>
              </div>
            </>
          )}
        </Panel>
        <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>
          Tiers classify geometry only (miss distance, with escalation when the radial separation is small). They are configurable in Settings and are not collision probabilities.
          Pc is shown only where covariance exists: “exp.” marks the experimental TLE-consistency estimate.
        </p>
      </div>
    </div>
  );
}
