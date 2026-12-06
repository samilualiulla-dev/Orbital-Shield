import { useMemo, useState } from 'react';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import { ScatterPlot, TimeSeriesChart } from '@/components/charts/Charts';
import { Panel } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { fmtNum, fmtUTC } from '@/lib/format';
import { CAT, UI } from '@/lib/colors';

interface Trend {
  label: string; slope_per_day: number; slope_ci95: [number, number]; noise_sigma: number; span_days: number;
  net_change: number; observed_change: number; significant: boolean; step_change: boolean; nonlinear?: boolean; assessment: string;
}
interface History {
  count: number; series: Record<string, (number | string)[]>; trends: Record<string, Trend>; quantities: Record<string, string>;
  events: { id: number; kind: string; time: string; label: string; status: string }[]; method: string; note: string;
}
interface Residuals {
  residuals: { epoch_from: string; epoch_to: string; dt_days: number; ric_km: [number, number, number]; total_km: number }[];
  growth_model: { k_km_per_day: number[]; sigma0_km: number[]; samples: number; method: string } | null; note: string; min_samples: number;
}
interface Elsets { items: { id: number; epoch: string }[] }
interface Cmp { comparison: Record<string, { a: number; b: number; delta: number }> & { dt_days: number } }

const fmtTrend = (v: number) => (v === 0 ? '0' : Math.abs(v) < 1e-3 ? v.toExponential(2) : fmtNum(v, 4));

function Assessment({ t }: { t: Trend }) {
  if (t.step_change) return <span className="badge badge--warning">step change</span>;
  if (t.nonlinear) return <span className="badge badge--accent">rate change</span>;
  if (t.significant) return <span className="badge badge--accent">gradual trend</span>;
  return <span className="faint">within fitting noise</span>;
}

/** Drop residual samples far above the bulk (propagation across a manoeuvre) so the scale stays readable. */
function residualScale(values: number[]) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (sorted.length < 4) return Infinity;
  const med = sorted[Math.floor(sorted.length / 2)];
  return Math.max(1, 20 * med);
}

export function ObjectHistory({ norad }: { norad: number }) {
  const [days, setDays] = useState(60);
  const h = useApi<History>(['history', norad, days], `/objects/${norad}/history${qs({ days })}`);
  const res = useApi<Residuals>(['residuals', norad], `/objects/${norad}/residuals${qs({ days: 60 })}`);
  const els = useApi<Elsets>(['elsets', norad], `/objects/${norad}/elements?limit=400`);
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  const cmp = useApi<Cmp>(['cmp', norad, a, b], a && b ? `/objects/${norad}/compare-epochs${qs({ a, b })}` : null);

  const rows = useMemo(() => {
    if (!h.data) return [];
    const s = h.data.series;
    return (s.t as string[]).map((t, i) => {
      const r: Record<string, any> = { t };
      for (const k of Object.keys(h.data!.quantities)) r[k] = s[k][i];
      return r;
    });
  }, [h.data]);
  const markers = (h.data?.events ?? []).map((e) => ({ t: e.time, label: e.kind === 'maneuver_candidate' ? 'manoeuvre?' : 'anomaly', color: e.kind === 'maneuver_candidate' ? UI.serious : UI.warning }));

  if (h.isLoading) return <Loading />;
  if (h.isError) return <ErrorState error={h.error} />;
  if (!h.data || h.data.count < 2) {
    return <Empty title="Not enough history yet">Historical analysis needs at least two archived element sets. OrbitalShield keeps every element set it downloads, so history accumulates with each update.</Empty>;
  }
  const t = h.data.trends;
  const chart = (title: string, keys: [string, string][], unit: string, digits = 3) => (
    <Panel title={title}>
      <TimeSeriesChart data={rows} series={keys.map(([key, label]) => ({ key, label }))} unit={unit} digits={digits} markers={markers} height={200} />
    </Panel>
  );
  const residAll = res.data?.residuals ?? [];
  const cap = residualScale(residAll.map((r) => r.total_km));
  const resid = residAll.filter((r) => r.total_km <= cap);
  const offScale = residAll.length - resid.length;
  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="muted">{h.data.count} element sets in the last {days} days</span>
        <div className="chips">{[14, 30, 60, 180].map((d) => <button key={d} className="chip" aria-pressed={days === d} onClick={() => setDays(d)}>{d} d</button>)}</div>
      </div>
      <Panel title="Trend summary" sub={h.data.method} flush>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Quantity</th><th className="r">Observed change</th><th className="r">Trend per day</th><th className="r">95% interval</th><th className="r">Fit noise σ</th><th>Assessment</th></tr></thead>
            <tbody>
              {Object.entries(t).map(([k, v]) => (
                <tr key={k}>
                  <td>{v.label}</td><td className="r">{fmtTrend(v.observed_change ?? v.net_change)}</td><td className="r">{fmtTrend(v.slope_per_day)}</td>
                  <td className="r">{fmtTrend(v.slope_ci95[0])} … {fmtTrend(v.slope_ci95[1])}</td><td className="r">{fmtTrend(v.noise_sigma)}</td>
                  <td><Assessment t={v} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="panel__foot faint" style={{ fontSize: 'var(--fs-12)' }}>{h.data.note}</div>
      </Panel>
      <div className="grid grid-2">
        {chart('Perigee and apogee altitude', [['perigee_km', 'Perigee'], ['apogee_km', 'Apogee']], 'km', 2)}
        {chart('Semi-major axis', [['semi_major_axis_km', 'Semi-major axis']], 'km', 3)}
        {chart('Inclination', [['inclination', 'Inclination']], '°', 4)}
        {chart('Eccentricity', [['eccentricity', 'Eccentricity']], '', 6)}
        {chart('Orbital period', [['period_min', 'Period']], 'min', 4)}
        {chart('B* drag term', [['bstar', 'B*']], '1/ER', 6)}
      </div>
      <Panel title="TLE consistency residuals" sub="Each older element set propagated to the next epoch and compared — a lower bound of prediction error">
        {res.isLoading ? <Loading /> : residAll.length < 2 ? <p className="muted">Not enough consecutive element sets.</p> : (
          <div className="grid grid-2">
            <ScatterPlot height={240} x="dt" y="r" xLabel="Propagation span (days)" yLabel="Residual (km)" groups={[
              { label: 'In-track', color: CAT.blue, points: resid.map((r) => ({ x: r.dt_days, y: Math.abs(r.ric_km[1]), name: fmtUTC(r.epoch_to) })) },
              { label: 'Radial', color: CAT.copper, points: resid.map((r) => ({ x: r.dt_days, y: Math.abs(r.ric_km[0]), name: fmtUTC(r.epoch_to) })) },
              { label: 'Cross-track', color: CAT.teal, points: resid.map((r) => ({ x: r.dt_days, y: Math.abs(r.ric_km[2]), name: fmtUTC(r.epoch_to) })) },
            ]} />
            <div className="stack" style={{ gap: 8 }}>
              {res.data?.growth_model ? (
                <dl className="kv">
                  <dt>Samples</dt><dd>{res.data.growth_model.samples}</dd>
                  <dt>Growth (R / I / C)</dt><dd>{res.data.growth_model.k_km_per_day.map((v) => fmtNum(v, 3)).join(' / ')} km per day</dd>
                  <dt>Floor σ₀</dt><dd>{res.data.growth_model.sigma0_km.join(' / ')} km</dd>
                  <dt>Model</dt><dd>{res.data.growth_model.method}</dd>
                </dl>
              ) : <p className="muted">At least {res.data?.min_samples} residual samples are needed for a growth model.</p>}
              {offScale > 0 && (
                <p className="muted" style={{ fontSize: 'var(--fs-12)' }}>
                  {offScale} sample{offScale === 1 ? '' : 's'} above {fmtNum(cap, 0)} km not plotted — usually a propagation across a manoeuvre or a catalogue correction.
                </p>
              )}
              <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>{res.data?.note} This model feeds the experimental collision-probability estimate.</p>
            </div>
          </div>
        )}
      </Panel>
      <Panel title="Compare orbital state at two epochs">
        <div className="row">
          {[['Earlier', a, setA], ['Later', b, setB]].map(([lab, val, set]: any) => (
            <div className="field" key={lab}><label>{lab} element set</label>
              <select className="select" value={val ?? ''} onChange={(e) => set(Number(e.target.value) || null)}>
                <option value="">Choose…</option>
                {els.data?.items.map((e) => <option key={e.id} value={e.id}>{fmtUTC(e.epoch)} UTC</option>)}
              </select></div>
          ))}
        </div>
        {cmp.data && (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table">
              <thead><tr><th>Element</th><th className="r">Earlier</th><th className="r">Later</th><th className="r">Change</th></tr></thead>
              <tbody>{Object.entries(cmp.data.comparison).filter(([k]) => k !== 'dt_days').map(([k, v]: any) => (
                <tr key={k}><td>{k.replace(/_/g, ' ')}</td><td className="r">{fmtTrend(v.a)}</td><td className="r">{fmtTrend(v.b)}</td><td className="r">{fmtTrend(v.delta)}</td></tr>))}</tbody>
            </table>
            <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>{fmtNum(cmp.data.comparison.dt_days, 2)} days apart. Element changes mix real evolution (drag, precession, manoeuvres) with fitting differences.</p>
          </div>
        )}
      </Panel>
    </div>
  );
}
