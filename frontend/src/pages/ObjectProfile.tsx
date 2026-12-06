import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { ElementSet, ObjectDetail } from '@/api/types';
import { ObjectHistory } from '@/components/ObjectHistory';
import { CategoryDot, QualityBadges, TierBadge } from '@/components/ui/Badges';
import { Icon } from '@/components/ui/Icon';
import { PageHead, Panel, Provenance } from '@/components/ui/Panel';
import { ErrorState, Loading } from '@/components/ui/States';
import { fmtDate, fmtInt, fmtKm, fmtNum, fmtRelative, fmtUTC } from '@/lib/format';

interface State { available: boolean; reason?: string; time: string; geodetic: { lat_deg: number; lon_deg: number; alt_km: number }; speed_km_s: number;
  teme: { r_km: number[] }; confidence: { level: string; propagation_span_days: number; note: string }; frames: { eop: string; note?: string } }
interface Events { orbital_events: { id: number; kind: string; time: string; label: string; status: string }[];
  conjunctions: { id: number; other: number; tca: string; miss_km: number; tier: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL'; run_id: number }[] }

export default function ObjectProfile() {
  const { id } = useParams();
  const norad = Number(id);
  const [tab, setTab] = useState<'overview' | 'history' | 'events' | 'elements'>('overview');
  const o = useApi<ObjectDetail>(['object', norad], `/objects/${norad}`);
  const st = useApi<State>(['state-now', norad], `/objects/${norad}/state`, { refetch: 10000 });
  const ev = useApi<Events>(['object-events', norad], tab === 'events' || tab === 'overview' ? `/objects/${norad}/events` : null);
  const els = useApi<{ items: ElementSet[] }>(['elsets-full', norad], tab === 'elements' ? `/objects/${norad}/elements${qs({ limit: 500 })}` : null);
  if (o.isLoading) return <div className="page"><Loading /></div>;
  if (o.isError) return <div className="page"><ErrorState error={o.error} /></div>;
  const d = o.data!;
  const e = d.latest_elements;
  return (
    <div className="page">
      <PageHead title={d.name ?? `NORAD ${d.norad_id}`}
        desc={<span className="row" style={{ gap: 8 }}>NORAD {d.norad_id}{d.intl_designator && <>, {d.intl_designator}</>}<CategoryDot category={d.category} /><span className="badge">{d.regime}</span>
          {d.constellations.map((c) => <Link key={c} to={`/constellations/${c}`} className="badge badge--accent">{c}</Link>)}</span>}
        actions={<>
          <Link className="btn" to={`/orbital-view?select=${d.norad_id}`}><Icon name="globe" /> Show in 3D</Link>
          <Link className="btn" to={`/simulation?norad=${d.norad_id}`}><Icon name="sim" /> Simulate</Link>
          <Link className="btn" to={`/ai?object=${d.norad_id}`}><Icon name="ai" /> Ask analyst</Link>
        </>} />
      <div className="tabs" role="tablist">
        {(['overview', 'history', 'events', 'elements'] as const).map((t) => (
          <button key={t} role="tab" className="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {{ overview: 'Overview', history: 'Orbital history', events: 'Events', elements: `Element sets (${d.element_sets})` }[t]}
          </button>
        ))}
      </div>
      {tab === 'overview' && (
        <div className="grid grid-3">
          <Panel title="Identity" sub={d.satcat_source ? `Catalogue metadata: ${d.satcat_source}` : 'No SATCAT record loaded'}>
            <dl className="kv">
              <dt>Object type</dt><dd>{d.object_type?.toLowerCase() ?? 'not available'}</dd>
              <dt>Operational status</dt><dd>{d.ops_status_text ?? 'not available'}</dd>
              <dt>Owner / country</dt><dd>{d.owner ?? 'not available'}</dd>
              <dt>Launch</dt><dd>{d.launch_date ?? 'not available'}{d.launch_site ? ` from ${d.launch_site}` : ''}</dd>
              <dt>Radar cross-section</dt><dd>{d.rcs_m2 !== null ? `${d.rcs_m2} m²` : d.rcs_size ?? 'not available'}</dd>
              <dt>Decay</dt><dd>{d.decay_date ?? 'on orbit'}</dd>
              <dt>First seen here</dt><dd>{fmtDate(d.first_seen)}</dd>
            </dl>
            {d.memberships.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div className="side-title">Group membership</div>
                {d.memberships.map((m) => <div key={m.group + m.method} className="muted" style={{ fontSize: 'var(--fs-13)' }}><b style={{ color: 'var(--text-1)' }}>{m.group}</b>: {m.evidence}</div>)}
              </div>
            )}
          </Panel>
          <Panel title="Orbital elements" sub="Catalogue mean elements (SGP4 theory)">
            {e ? (
              <>
                <dl className="kv kv--data">
                  <dt>Epoch</dt><dd>{fmtUTC(e.epoch, true)} UTC<div className="faint" style={{ fontFamily: 'var(--font-ui)' }}>{fmtRelative(e.epoch)}</div></dd>
                  <dt>Inclination</dt><dd>{e.inclination.toFixed(4)}°</dd>
                  <dt>Eccentricity</dt><dd>{e.eccentricity.toFixed(7)}</dd>
                  <dt>Mean motion</dt><dd>{e.mean_motion.toFixed(8)} rev/day</dd>
                  <dt>RAAN / arg. of perigee</dt><dd>{e.raan.toFixed(4)}° / {e.arg_of_pericenter.toFixed(4)}°</dd>
                  <dt>Mean anomaly</dt><dd>{e.mean_anomaly.toFixed(4)}°</dd>
                  <dt>B*</dt><dd>{e.bstar.toExponential(4)}</dd>
                  <dt>Period</dt><dd>{fmtNum(e.period_min, 3)} min</dd>
                  <dt>Semi-major axis</dt><dd>{fmtNum(e.semi_major_axis_km, 2)} km</dd>
                  <dt>Perigee × apogee altitude</dt><dd>{fmtNum(e.perigee_km, 1)} × {fmtNum(e.apogee_km, 1)} km</dd>
                </dl>
                <div style={{ marginTop: 8 }}><Provenance items={[['Source', e.source], ['Fetched', fmtUTC(e.fetched_at)]]} /></div>
                <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>Altitudes are mean-element values above a spherical Earth; instantaneous altitude differs by up to ~20 km.</p>
              </>
            ) : <p className="muted">No element sets stored for this object.</p>}
          </Panel>
          <div className="stack">
            <Panel title="Current position" sub="SGP4 prediction, refreshed every 10 s">
              {st.data?.available ? (
                <dl className="kv kv--data">
                  <dt>Latitude / longitude</dt><dd>{fmtNum(st.data.geodetic.lat_deg, 3)}°, {fmtNum(st.data.geodetic.lon_deg, 3)}°</dd>
                  <dt>Altitude</dt><dd>{fmtNum(st.data.geodetic.alt_km, 2)} km</dd>
                  <dt>Speed</dt><dd>{fmtNum(st.data.speed_km_s, 3)} km/s</dd>
                  <dt>Prediction span</dt><dd>{fmtNum(st.data.confidence.propagation_span_days, 2)} days <span className="badge">{st.data.confidence.level}</span></dd>
                </dl>
              ) : st.data ? <p className="muted">{st.data.reason}</p> : <Loading />}
              {st.data?.frames.eop === 'not loaded' && <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>{st.data.frames.note}</p>}
            </Panel>
            <Panel title="Data quality">
              <QualityBadges labels={d.quality_detail.labels} reasons={d.quality_detail.reasons} />
              <ul className="muted" style={{ fontSize: 'var(--fs-13)', paddingLeft: 18, margin: '8px 0' }}>
                {Object.entries(d.quality_detail.reasons).map(([k, v]) => <li key={k}>{v}</li>)}
              </ul>
              <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>{d.quality_detail.caveat}</p>
            </Panel>
            <Panel title="Recent activity">
              {ev.data ? (
                <div className="stack" style={{ gap: 6 }}>
                  {ev.data.conjunctions.slice(0, 3).map((c) => (
                    <Link key={c.id} to={`/conjunctions/${c.id}`} className="row" style={{ justifyContent: 'space-between' }}>
                      <span>Approach with {c.other}, {fmtKm(c.miss_km)}</span><TierBadge tier={c.tier} />
                    </Link>
                  ))}
                  {ev.data.orbital_events.slice(0, 3).map((x) => <div key={x.id} className="muted">{fmtDate(x.time)} — {x.label}</div>)}
                  {!ev.data.conjunctions.length && !ev.data.orbital_events.length && <span className="muted">No close approaches or orbital events recorded.</span>}
                </div>
              ) : <Loading />}
            </Panel>
          </div>
        </div>
      )}
      {tab === 'history' && <ObjectHistory norad={norad} />}
      {tab === 'events' && (
        <div className="grid grid-2">
          <Panel title="Close approaches" flush>
            {!ev.data?.conjunctions.length ? <p className="muted" style={{ padding: 14 }}>None recorded.</p> : (
              <table className="table"><thead><tr><th>Tier</th><th>With</th><th>TCA</th><th className="r">Miss</th></tr></thead>
                <tbody>{ev.data.conjunctions.map((c) => (
                  <tr key={c.id}><td><TierBadge tier={c.tier} /></td><td><Link to={`/objects/${c.other}`}>{c.other}</Link></td>
                    <td><Link className="mono" to={`/conjunctions/${c.id}`}>{fmtUTC(c.tca)}</Link></td><td className="r">{fmtKm(c.miss_km)}</td></tr>))}</tbody></table>
            )}
          </Panel>
          <Panel title="Orbital events">
            {!ev.data?.orbital_events.length ? <p className="muted">None detected.</p> : ev.data.orbital_events.map((x) => (
              <div key={x.id} style={{ marginBottom: 8 }}><div>{x.label}</div><div className="faint">{fmtUTC(x.time)} UTC, {x.status}</div></div>
            ))}
          </Panel>
        </div>
      )}
      {tab === 'elements' && (
        <Panel flush>
          {els.isLoading ? <Loading /> : (
            <div className="table-wrap" style={{ maxHeight: 640 }}>
              <table className="table">
                <thead><tr><th>Epoch (UTC)</th><th>Source</th><th className="r">n (rev/d)</th><th className="r">e</th><th className="r">i (°)</th><th className="r">RAAN (°)</th><th className="r">B*</th><th className="r">Perigee</th><th className="r">Apogee</th></tr></thead>
                <tbody>{els.data?.items.map((x) => (
                  <tr key={x.id}><td className="nowrap mono">{fmtUTC(x.epoch, true)}</td><td className="faint">{x.source}</td><td className="r">{x.mean_motion.toFixed(6)}</td>
                    <td className="r">{x.eccentricity.toFixed(6)}</td><td className="r">{x.inclination.toFixed(4)}</td><td className="r">{x.raan.toFixed(3)}</td>
                    <td className="r">{x.bstar.toExponential(2)}</td><td className="r">{fmtInt(x.perigee_km)}</td><td className="r">{fmtInt(x.apogee_km)}</td></tr>))}</tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
