import { useState } from 'react';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import { BarList, Heatmap, NumericLineChart, TimeSeriesChart } from '@/components/charts/Charts';
import { PageHead, Panel, Provenance } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { REGIME_COLOR, REGIME_ORDER, TYPE_COLOR, TYPE_ORDER } from '@/lib/colors';
import { fmtInt, fmtUTC } from '@/lib/format';

interface Summary {
  tracked_on_orbit: number; by_type: Record<string, number>; by_regime: Record<string, number>;
  by_regime_and_type: Record<string, Record<string, number>>;
  payload_status: { known: number; active: number; inactive: number; unknown: number };
  size_categories: { available_for: number; counts: Record<string, number>; note: string }; generated_at: string; type_source: string | null;
}
interface Density { bin_center_km: number[]; series: Record<string, { objects: number[]; density_per_km3: number[] }>; method: string }
interface MapResp { alt_edges_km: number[]; inc_edges_deg: number[]; counts: number[][] }
interface Hist { satcat_history: { years: number[]; by_type: Record<string, number[]>; note: string } | null; satcat_note: string | null;
  snapshots: { time: string; counts: { total: number; by_type: Record<string, number> } }[] }

export default function Debris() {
  const [maxAlt, setMaxAlt] = useState(2000);
  const [mapType, setMapType] = useState('');
  const sum = useApi<Summary>(['pop-summary'], '/population/summary');
  const dens = useApi<Density>(['density', maxAlt], `/population/density${qs({ max_alt_km: maxAlt, bin_km: maxAlt > 5000 ? 250 : 25 })}`);
  const map = useApi<MapResp>(['map', maxAlt, mapType], `/population/map${qs({ max_alt_km: maxAlt, alt_bin_km: maxAlt > 5000 ? 500 : 50, inc_bin_deg: 3, object_type: mapType })}`);
  const hist = useApi<Hist>(['pop-history'], '/population/history');

  if (sum.isLoading) return <div className="page"><Loading /></div>;
  if (sum.isError) return <div className="page"><ErrorState error={sum.error} /></div>;
  const s = sum.data!;
  const types = TYPE_ORDER.filter((t) => s.by_type[t]);
  const densRows = dens.data ? dens.data.bin_center_km.map((h, i) => {
    const r: Record<string, number> = { h };
    for (const [k, v] of Object.entries(dens.data!.series)) r[k] = v.density_per_km3[i] * 1e9;
    return r;
  }) : [];
  const yearRows = hist.data?.satcat_history ? hist.data.satcat_history.years.map((y, i) => {
    const r: Record<string, any> = { t: `${y}-12-31T00:00:00Z` };
    for (const [k, v] of Object.entries(hist.data!.satcat_history!.by_type)) r[k] = v[i];
    return r;
  }) : [];
  const snapRows = (hist.data?.snapshots ?? []).map((x) => ({ t: x.time, total: x.counts.total, ...x.counts.by_type }));
  return (
    <div className="page">
      <PageHead title="Debris Analysis" desc="Population of the tracked environment by object type and orbital regime, where objects spend their time, and how the population changed."
        actions={<Provenance items={[['As of', `${fmtUTC(s.generated_at)} UTC`], ['Object types', s.type_source ?? 'not loaded']]} />} />
      <div className="grid grid-4">
        <Panel title="Tracked on orbit"><div className="stat__value">{fmtInt(s.tracked_on_orbit)}</div></Panel>
        <Panel title="Catalogued debris"><div className="stat__value">{fmtInt(s.by_type.DEBRIS ?? 0)}</div>
          <div className="stat__label">{s.tracked_on_orbit ? Math.round(((s.by_type.DEBRIS ?? 0) / s.tracked_on_orbit) * 100) : 0}% of tracked objects</div></Panel>
        <Panel title="Rocket bodies"><div className="stat__value">{fmtInt(s.by_type['ROCKET BODY'] ?? 0)}</div></Panel>
        <Panel title="Payloads, active / inactive">
          <div className="stat__value">{fmtInt(s.payload_status.active)}<small>/ {fmtInt(s.payload_status.inactive)}</small></div>
          <div className="stat__label">{s.payload_status.unknown ? `${fmtInt(s.payload_status.unknown)} with unknown status` : 'from SATCAT status codes'}</div>
        </Panel>
      </div>
      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <Panel title="Objects by type">
          {types.length ? <BarList total={s.tracked_on_orbit} items={types.map((t) => ({ key: t, label: t.toLowerCase(), value: s.by_type[t], color: TYPE_COLOR[t] }))} />
            : <Empty title="Object types unavailable">Load SATCAT to classify objects.</Empty>}
          {s.by_type.UNSPECIFIED ? <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 8 }}>“Unspecified” objects have no SATCAT record loaded; their type is not guessed.</p> : null}
        </Panel>
        <Panel title="Objects by orbital regime">
          <BarList total={s.tracked_on_orbit} items={REGIME_ORDER.filter((r) => s.by_regime[r]).map((r) => ({ key: r, label: r, value: s.by_regime[r], color: REGIME_COLOR[r] }))} />
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table">
              <thead><tr><th>Regime</th>{types.map((t) => <th key={t} className="r">{t.toLowerCase()}</th>)}</tr></thead>
              <tbody>{REGIME_ORDER.filter((r) => s.by_regime_and_type[r]).map((r) => (
                <tr key={r}><td>{r}</td>{types.map((t) => <td key={t} className="r">{fmtInt(s.by_regime_and_type[r][t] ?? 0)}</td>)}</tr>))}</tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Spatial density by altitude" sub="Objects per 10⁹ km³, time-weighted over each orbit"
          actions={<div className="chips">{[2000, 40000].map((a) => <button key={a} className="chip" aria-pressed={maxAlt === a} onClick={() => setMaxAlt(a)}>{a === 2000 ? 'LEO' : 'All regimes'}</button>)}</div>}>
          {dens.isLoading ? <Loading /> : (
            <NumericLineChart data={densRows} x="h" xLabel="Altitude (km)" yLabel="objects / 10⁹ km³"
              series={Object.keys(dens.data?.series ?? {}).sort((a, b) => TYPE_ORDER.indexOf(a) - TYPE_ORDER.indexOf(b)).map((k) => ({ key: k, label: k.toLowerCase(), color: TYPE_COLOR[k] }))} height={260} digits={2} />
          )}
          <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>{dens.data?.method}. An eccentric orbit contributes to every altitude it passes through, weighted by time spent there.</p>
        </Panel>
        <Panel title="Environment map: altitude × inclination"
          actions={<select className="select" value={mapType} onChange={(e) => setMapType(e.target.value)} aria-label="Object type">
            <option value="">All types</option>{TYPE_ORDER.slice(0, 4).map((t) => <option key={t} value={t}>{t.toLowerCase()}</option>)}</select>}>
          {map.isLoading ? <Loading /> : map.data?.counts?.length ? (
            <Heatmap counts={transpose(map.data.counts)}
              xEdges={map.data.alt_edges_km} yEdges={map.data.inc_edges_deg} xLabel="Altitude (km)" yLabel="Inclination (°)" height={300} />
          ) : <Empty title="No objects" />}
        </Panel>
        <Panel title="Size categories" sub="Radar cross-section classes where published">
          {s.size_categories.available_for ? (
            <BarList total={s.size_categories.available_for} items={['LARGE', 'MEDIUM', 'SMALL'].filter((k) => s.size_categories.counts[k]).map((k, i) => ({ key: k, label: k.toLowerCase(), value: s.size_categories.counts[k], color: ['#338ced', '#e76624', '#00a888'][i] }))} />
          ) : <Empty title="No size information">The loaded sources publish no radar cross-section data for these objects, so no size classes are shown.</Empty>}
          <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 8 }}>{s.size_categories.note} Known for {fmtInt(s.size_categories.available_for)} of {fmtInt(s.tracked_on_orbit)} objects.</p>
        </Panel>
        <Panel title="Historical population">
          {hist.isLoading ? <Loading /> : yearRows.length ? (
            <>
              <TimeSeriesChart data={yearRows} series={Object.keys(hist.data!.satcat_history!.by_type).map((k) => ({ key: k, label: k.toLowerCase(), color: TYPE_COLOR[k] }))} digits={0} height={240} />
              <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>{hist.data!.satcat_history!.note}</p>
            </>
          ) : snapRows.length > 1 ? (
            <>
              <TimeSeriesChart data={snapRows} series={[{ key: 'total', label: 'Tracked objects' }]} digits={0} height={220} />
              <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>{hist.data?.satcat_note} Shown instead: OrbitalShield's own population snapshots after each update.</p>
            </>
          ) : <Empty title="No history yet">{hist.data?.satcat_note ?? 'Population snapshots accumulate with each update.'}</Empty>}
        </Panel>
      </div>
    </div>
  );
}

function transpose(m: number[][]): number[][] {
  // API returns counts[alt][inc]; the heatmap wants rows = inclination, columns = altitude
  return m[0].map((_, j) => m.map((row) => row[j]));
}
