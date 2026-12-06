import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '@/api/hooks';
import { RangeTimeline, TimeSeriesChart } from '@/components/charts/Charts';
import { PageHead, Panel, Provenance } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { fmtDate, fmtInt, fmtNum, fmtRelative, fmtUTC } from '@/lib/format';

interface Est {
  norad_id: number; name: string | null; computed_at: string; basis_epoch: string; perigee_km: number; apogee_km: number;
  nominal: string | null; window_start: string | null; window_end: string | null; method: string; status: string;
  mean_altitude_km: number; decay_rate_km_per_day: number; scale_height_km: number; lifetime_days: number; uncertainty_note: string;
}
interface Resp { estimates: Est[]; recent_decays: { norad_id: number; name: string; decay_date: string; object_type: string | null }[]; official_predictions: string; method_note: string }

export default function Reentry() {
  const q = useApi<Resp>(['reentry'], '/reentry');
  const [sel, setSel] = useState<number | null>(null);
  const est = q.data?.estimates ?? [];
  const cur = est.find((e) => e.norad_id === sel) ?? est[0];
  const alt = useApi<{ t: string[]; perigee_km: number[]; apogee_km: number[] }>(['reentry-alt', cur?.norad_id], cur ? `/reentry/${cur.norad_id}/altitude` : null);
  if (q.isLoading) return <div className="page"><Loading /></div>;
  if (q.isError) return <div className="page"><ErrorState error={q.error} /></div>;
  const altRows = alt.data ? alt.data.t.map((t, i) => ({ t, perigee: alt.data!.perigee_km[i], apogee: alt.data!.apogee_km[i] })) : [];
  return (
    <div className="page">
      <PageHead title="Re-entry Monitoring" desc="Objects whose orbits are decaying measurably, with approximate re-entry windows. Atmospheric density depends strongly on solar activity, so these windows are wide by design." />
      <div className="callout callout--warning" style={{ marginBottom: 16 }}>
        <strong>Approximate estimates, not predictions of an exact time or place.</strong> {q.data?.method_note} Official Space-Track TIP predictions supersede them ({q.data?.official_predictions.toLowerCase()}).
      </div>
      {!est.length ? <Panel><Empty title="No measurable decays">No monitored object (perigee below the watch altitude, or listed as decaying by the source) is losing altitude fast enough for an estimate.</Empty></Panel> : (
        <div className="grid grid-2">
          <Panel title="Estimated re-entry windows" sub="Next 180 days. Bar: window from t/1.5 to 1.5·t; tick: nominal estimate. Later estimates are listed in the table." className="span-2">
            <RangeTimeline selected={cur?.norad_id} onRow={setSel}
              rows={est.filter((e) => e.nominal && new Date(e.window_end!).getTime() < Date.now() + 180 * 86400000).slice(0, 25).map((e) => ({ key: e.norad_id, label: (e.name ?? String(e.norad_id)).slice(0, 22), start: e.window_start!, end: e.window_end!, nominal: e.nominal! }))} />
          </Panel>
          <Panel title="Estimates" flush>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Object</th><th className="r">Perigee</th><th className="r">Decay rate</th><th>Nominal</th><th>Window</th></tr></thead>
                <tbody>{est.map((e) => (
                  <tr key={e.norad_id} className={`clickable ${cur?.norad_id === e.norad_id ? 'selected' : ''}`} onClick={() => setSel(e.norad_id)}>
                    <td><Link to={`/objects/${e.norad_id}`} onClick={(ev) => ev.stopPropagation()}>{e.name ?? e.norad_id}</Link></td>
                    <td className="r">{fmtInt(e.perigee_km)} km</td>
                    <td className="r">{fmtNum(e.decay_rate_km_per_day, 2)} km/d</td>
                    <td className="nowrap">{fmtDate(e.nominal)} {e.status !== 'predicted' && <span className="badge badge--warning">{e.status.split(' ')[0]}</span>}
                      {e.nominal && new Date(e.nominal).getTime() < Date.now() && (
                        <span className="badge badge--warning" title="No decay has been reported yet. The object may already have re-entered, or the estimate was early.">nominal passed</span>
                      )}</td>
                    <td className="nowrap faint">{fmtDate(e.window_start)} – {fmtDate(e.window_end)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          </Panel>
          {cur && (
            <Panel title={`${cur.name ?? cur.norad_id}: altitude trend`}>
              {altRows.length > 1 ? <TimeSeriesChart data={altRows} series={[{ key: 'perigee', label: 'Perigee' }, { key: 'apogee', label: 'Apogee' }]} unit="km" digits={1} height={220} /> : <p className="muted">One element set only.</p>}
              <dl className="kv" style={{ marginTop: 10 }}>
                <dt>Mean altitude</dt><dd>{fmtNum(cur.mean_altitude_km, 1)} km (scale height {fmtNum(cur.scale_height_km, 1)} km)</dd>
                <dt>Decay rate</dt><dd>{fmtNum(cur.decay_rate_km_per_day, 3)} km/day</dd>
                <dt>Remaining lifetime</dt><dd>≈ {fmtNum(cur.lifetime_days, 1)} days — window {fmtUTC(cur.window_start)} to {fmtUTC(cur.window_end)} UTC ({fmtRelative(cur.nominal)})</dd>
                <dt>Method</dt><dd>{cur.method}</dd>
              </dl>
              <div style={{ marginTop: 8 }}><Provenance items={[['Basis epoch', `${fmtUTC(cur.basis_epoch)} UTC`], ['Computed', `${fmtUTC(cur.computed_at)} UTC`]]} /></div>
              <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>{cur.uncertainty_note}</p>
            </Panel>
          )}
        </div>
      )}
      <div style={{ height: 16 }} />
      <Panel title="Recent re-entries (SATCAT)" sub="Decay dates published in the satellite catalogue, last 90 days">
        {q.data?.recent_decays.length ? (
          <table className="table"><thead><tr><th>Object</th><th>Type</th><th>Decay date</th></tr></thead>
            <tbody>{q.data.recent_decays.map((d) => <tr key={d.norad_id}><td>{d.name ?? d.norad_id} <span className="faint">{d.norad_id}</span></td><td>{d.object_type?.toLowerCase() ?? '—'}</td><td>{d.decay_date}</td></tr>)}</tbody></table>
        ) : <p className="muted">No re-entry records available — they come from SATCAT, which is loaded with a CelesTrak update.</p>}
      </Panel>
    </div>
  );
}
