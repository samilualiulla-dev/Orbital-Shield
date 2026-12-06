import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { ObjectDetail } from '@/api/types';
import { TimeSeriesChart } from '@/components/charts/Charts';
import { Icon } from '@/components/ui/Icon';
import { ObjectPicker } from '@/components/ui/ObjectPicker';
import { PageHead, Panel } from '@/components/ui/Panel';
import { ErrorState, Loading } from '@/components/ui/States';
import { fmtNum } from '@/lib/format';
import { CAT, UI } from '@/lib/colors';

type Exp = 'compare' | 'maneuver' | 'relative';
interface ObjSpec { mode: 'catalogue' | 'synthetic'; norad: number | null; synth: Record<string, number> }
const DEFAULT_SYNTH = { altitude_km: 450, inclination: 51.6, eccentricity: 0.0005, raan: 0, arg_of_pericenter: 0, mean_anomaly: 0, bstar: 0.0002 };
const MODEL_LABEL: Record<string, string> = { sgp4: 'SGP4', kepler: 'Two-body', j2: 'Two-body + J2', j2drag: 'J2 + drag' };
const MODEL_COLOR: Record<string, string> = { sgp4: CAT.blue, kepler: CAT.copper, j2: CAT.teal, j2drag: CAT.mauve };

const PARAM_LABEL: Record<string, string> = {
  altitude_km: 'Altitude (km)', inclination: 'Inclination (°)', eccentricity: 'Eccentricity', raan: 'RAAN (°)',
  arg_of_pericenter: 'Arg. of perigee (°)', mean_anomaly: 'Mean anomaly (°)', bstar: 'B* (1/ER)',
};

function ObjectInput({ label, spec, set }: { label: string; spec: ObjSpec; set: (s: ObjSpec) => void }) {
  const det = useApi<ObjectDetail>(['object', spec.norad], spec.mode === 'catalogue' && spec.norad ? `/objects/${spec.norad}` : null);
  return (
    <fieldset className="param-group">
      <legend>{label}</legend>
      <div className="chips" style={{ marginBottom: 10 }}>
        <button className="chip" aria-pressed={spec.mode === 'catalogue'} onClick={() => set({ ...spec, mode: 'catalogue' })}>Catalogue object</button>
        <button className="chip" aria-pressed={spec.mode === 'synthetic'} onClick={() => set({ ...spec, mode: 'synthetic' })}>Synthetic test object</button>
      </div>
      {spec.mode === 'catalogue' ? (
        <>
          <ObjectPicker onPick={(o) => set({ ...spec, norad: o.norad_id })} />
          {spec.norad && <div className="muted" style={{ marginTop: 6 }}>Selected: <b style={{ color: 'var(--text-1)' }}>{det.data?.name ?? spec.norad}</b> ({spec.norad}){det.data?.is_synthetic ? ' — demo object' : ''}</div>}
        </>
      ) : (
        <div className="form-grid">
          {Object.entries(spec.synth).map(([k, v]) => (
            <div className="field" key={k}>
              <label htmlFor={`${label}-${k}`}>{PARAM_LABEL[k] ?? k.replace(/_/g, ' ')}</label>
              <input id={`${label}-${k}`} className="input" type="number" step="any" value={v} onChange={(e) => set({ ...spec, synth: { ...spec.synth, [k]: Number(e.target.value) } })} />
            </div>
          ))}
        </div>
      )}
    </fieldset>
  );
}

const body = (s: ObjSpec) => (s.mode === 'catalogue' ? { norad_id: s.norad } : { synthetic: s.synth });

export default function Simulation() {
  const [params] = useSearchParams();
  const pre = params.get('norad') ? Number(params.get('norad')) : null;
  const [exp, setExp] = useState<Exp>('compare');
  const [a, setA] = useState<ObjSpec>({ mode: pre ? 'catalogue' : 'synthetic', norad: pre, synth: DEFAULT_SYNTH });
  const [b, setB] = useState<ObjSpec>({ mode: 'synthetic', norad: null, synth: { ...DEFAULT_SYNTH, inclination: 97.4, raan: 30 } });
  const [hours, setHours] = useState(24);
  const [step, setStep] = useState(60);
  const [bc, setBc] = useState(0.01);
  const [burn, setBurn] = useState(30);
  const [dv, setDv] = useState([0, 1, 0]);
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const ready = (s: ObjSpec) => s.mode === 'synthetic' || !!s.norad;

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (exp === 'compare') setRes({ exp, data: await api.post('/sim/compare', { object: body(a), hours, step_s: step, bc_m2_kg: bc, models: ['sgp4', 'kepler', 'j2', 'j2drag'] }) });
      if (exp === 'maneuver') setRes({ exp, data: await api.post('/sim/maneuver', { object: body(a), hours, step_s: Math.min(step, 120), burn_after_min: burn, dv_ric_m_s: dv }) });
      if (exp === 'relative') setRes({ exp, data: await api.post('/sim/relative', { a: body(a), b: body(b), hours, step_s: Math.min(step, 120) }) });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const d = res?.data;
  return (
    <div className="page">
      <PageHead title="Simulation Lab" desc="Controlled experiments: how model assumptions change a prediction, what a hypothetical manoeuvre does, how two orbits move relative to each other. Results are simulations — never observations." />
      <div className="callout callout--warning" style={{ marginBottom: 16 }}><strong>Simulation environment.</strong> Nothing here is stored as catalogue data or used by monitoring. Synthetic test objects are labelled as such in every result.</div>
      <div className="tabs" role="tablist">
        {([['compare', 'Model comparison'], ['maneuver', 'Hypothetical manoeuvre'], ['relative', 'Relative motion']] as [Exp, string][]).map(([k, l]) => (
          <button key={k} role="tab" className="tab" aria-selected={exp === k} onClick={() => { setExp(k); setRes(null); }}>{l}</button>
        ))}
      </div>
      <div className="grid grid-3">
        <Panel title="Experiment set-up" sub="Inputs are not stored" className="span-1 panel--inset">
          <div className="stack">
            <ObjectInput label={exp === 'relative' ? 'Object A' : 'Object'} spec={a} set={setA} />
            {exp === 'relative' && <ObjectInput label="Object B" spec={b} set={setB} />}
            <div className="form-grid">
              <div className="field"><label htmlFor="h">Duration (h)</label><input id="h" className="input" type="number" min={1} max={240} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="s">Step (s)</label><input id="s" className="input" type="number" min={5} max={3600} value={step} onChange={(e) => setStep(Number(e.target.value))} /></div>
              {exp === 'compare' && <div className="field"><label htmlFor="bc">Cd·A/m (m²/kg)</label><input id="bc" className="input" type="number" step="0.001" min={0} max={1} value={bc} onChange={(e) => setBc(Number(e.target.value))} /></div>}
              {exp === 'maneuver' && <div className="field"><label htmlFor="bt">Burn after (min)</label><input id="bt" className="input" type="number" min={0} value={burn} onChange={(e) => setBurn(Number(e.target.value))} /></div>}
            </div>
            {exp === 'maneuver' && (
              <div className="form-grid form-grid--3">
                {['Radial', 'In-track', 'Cross-track'].map((l, i) => (
                  <div className="field" key={l}><label htmlFor={`dv${i}`}>Δv {l} (m/s)</label>
                    <input id={`dv${i}`} className="input" type="number" step="0.1" value={dv[i]} onChange={(e) => setDv(dv.map((x, k) => (k === i ? Number(e.target.value) : x)))} /></div>
                ))}
              </div>
            )}
            <button className="btn btn--primary" disabled={busy || !ready(a) || (exp === 'relative' && !ready(b))} onClick={run}>
              {busy ? <><span className="spinner" style={{ width: 14, height: 14 }} /> Running</> : <><Icon name="play" /> Run simulation</>}
            </button>
          </div>
        </Panel>
        <div className="span-2 stack">
          {busy && <Loading label="Propagating…" />}
          {err ? <ErrorState error={err} /> : null}
          {!res && !busy && <Panel><p className="muted">Configure the experiment and run it. Model comparison is a good start: it shows how far simple models drift from SGP4 within hours.</p></Panel>}
          {res?.exp === 'compare' && d && (
            <>
              <Panel title="Position difference from SGP4" sub={`Object: ${d.object.name ?? d.object.norad_id} (${d.object.type})`}>
                <TimeSeriesChart height={260} unit="km" digits={2} data={d.t.map((t: string, i: number) => {
                  const r: any = { t };
                  for (const m of ['kepler', 'j2', 'j2drag']) r[m] = d.models[m]?.position_difference_vs_sgp4_km[i];
                  return r;
                })} series={['kepler', 'j2', 'j2drag'].map((m) => ({ key: m, label: MODEL_LABEL[m], color: MODEL_COLOR[m] }))} />
              </Panel>
              <div className="grid grid-2">
                <Panel title="Altitude">
                  <TimeSeriesChart height={220} unit="km" digits={2} data={d.t.map((t: string, i: number) => {
                    const r: any = { t };
                    for (const m of Object.keys(d.models)) r[m] = d.models[m].altitude_km[i];
                    return r;
                  })} series={Object.keys(d.models).map((m) => ({ key: m, label: MODEL_LABEL[m], color: MODEL_COLOR[m] }))} />
                </Panel>
                <Panel title="Osculating period">
                  <TimeSeriesChart height={220} unit="min" digits={4} data={d.t.map((t: string, i: number) => {
                    const r: any = { t };
                    for (const m of Object.keys(d.models)) r[m] = d.models[m].osc_period_min[i];
                    return r;
                  })} series={Object.keys(d.models).map((m) => ({ key: m, label: MODEL_LABEL[m], color: MODEL_COLOR[m] }))} />
                </Panel>
              </div>
              <Panel title="Assumptions"><ul className="muted" style={{ margin: 0, paddingLeft: 18 }}>{d.assumptions.map((x: string) => <li key={x}>{x}</li>)}
                {Object.entries(d.models).map(([m, v]: any) => <li key={m}><b style={{ color: 'var(--text-1)' }}>{MODEL_LABEL[m]}</b>: {v.description}</li>)}</ul></Panel>
            </>
          )}
          {res?.exp === 'maneuver' && d && !d.error && (
            <>
              <Panel title="Separation from the unperturbed trajectory" sub={`Δv ${fmtNum(d.dv_magnitude_m_s, 2)} m/s at ${d.burn_time.slice(0, 16).replace('T', ' ')} UTC`}>
                <TimeSeriesChart height={240} unit="km" digits={2} data={d.t.map((t: string, i: number) => ({ t, sep: d.separation_km[i], r: d.relative_ric_km[i][0], it: d.relative_ric_km[i][1], c: d.relative_ric_km[i][2] }))}
                  series={[{ key: 'sep', label: 'Total' }, { key: 'r', label: 'Radial' }, { key: 'it', label: 'In-track' }, { key: 'c', label: 'Cross-track' }]} markers={[{ t: d.burn_time, label: 'burn', color: UI.accent }]} />
              </Panel>
              <Panel title="Altitude: baseline and after the burn">
                <TimeSeriesChart height={220} unit="km" digits={2} data={d.t.map((t: string, i: number) => ({ t, base: d.baseline.altitude_km[i], man: d.maneuvered.altitude_km[i] }))}
                  series={[{ key: 'base', label: 'Baseline' }, { key: 'man', label: 'After burn' }]} markers={[{ t: d.burn_time, label: 'burn', color: UI.accent }]} />
              </Panel>
              <Panel title="Assumptions"><ul className="muted" style={{ margin: 0, paddingLeft: 18 }}>{d.assumptions.map((x: string) => <li key={x}>{x}</li>)}</ul></Panel>
            </>
          )}
          {res?.exp === 'maneuver' && d?.error && <ErrorState error={d.error} />}
          {res?.exp === 'relative' && d && (
            <Panel title="Distance between the two objects" sub={`Minimum sampled distance ${fmtNum(d.min_distance_km, 2)} km at ${d.min_time?.slice(0, 16).replace('T', ' ')} UTC`}>
              <TimeSeriesChart height={280} unit="km" digits={1} data={d.t.map((t: string, i: number) => ({ t, d: d.distance_km[i] }))} series={[{ key: 'd', label: 'Distance' }]} />
              <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>{d.note} Objects: {d.objects.map((o: any) => `${o.name ?? o.norad_id} (${o.type})`).join(' and ')}.</p>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
