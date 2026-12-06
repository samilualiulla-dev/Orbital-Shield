import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { Characteristics, ElementSet, ObjectDetail } from '@/api/types';
import { ObjectHistory } from '@/components/ObjectHistory';
import { DISCOS_STATE_TEXT, fieldOf, firstValue, fmtValue, ProvList } from '@/components/ProvFields';
import { ModelAccuracy } from '@/components/models/ModelAccuracy';
import { ModelPreview } from '@/components/models/ModelPreview';
import { useResolvedModel } from '@/components/models/useModels';
import type { ObjectMeta } from '@/components/earth/models/types';
import { CategoryDot, QualityBadges, TierBadge } from '@/components/ui/Badges';
import { Icon } from '@/components/ui/Icon';
import { Panel, Provenance } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { useToast } from '@/components/ui/Toast';
import { fmtDate, fmtInt, fmtKm, fmtNum, fmtRelative, fmtUTC, UNAVAILABLE } from '@/lib/format';

interface State { available: boolean; reason?: string; time: string; geodetic: { lat_deg: number; lon_deg: number; alt_km: number }; speed_km_s: number;
  teme: { r_km: number[] }; confidence: { level: string; propagation_span_days: number; note: string }; frames: { eop: string; note?: string } }
interface Events { orbital_events: { id: number; kind: string; time: string; label: string; status: string }[];
  conjunctions: { id: number; other: number; tca: string; miss_km: number; tier: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL'; run_id: number }[] }

const TABS = [
  ['overview', 'Overview'], ['physical', 'Physical characteristics'], ['orbit', 'Orbit'], ['history', 'History'],
  ['conjunctions', 'Conjunctions'], ['events', 'Events'], ['sources', 'Sources'],
] as const;
type Tab = typeof TABS[number][0];

const DIM_KEYS = ['width_m', 'height_m', 'depth_m', 'length_m', 'diameter_m', 'span_m'];

/** Largest dimension reported by ESA DISCOS (used only to scale the 3D model). */
function discosSize(ch: Characteristics | undefined): number | null {
  const dims = DIM_KEYS.map((k) => fieldOf(ch, 'physical', k)?.values.find((v) => v.provider === 'ESA DISCOS')?.value)
    .filter((v): v is number => typeof v === 'number' && v > 0);
  return dims.length ? Math.max(...dims) : null;
}

function Availability({ ch, d }: { ch: Characteristics | undefined; d: ObjectDetail }) {
  if (!ch) return null;
  const a = ch.availability;
  const discos = { found: 'record found', 'not-found': 'no record', 'not-synced': 'not requested yet', 'not-configured': 'not configured', synthetic: 'not applicable' }[a.discos];
  const items: [string, boolean, string][] = [
    ['Orbit', a.orbit, a.orbit ? `${fmtInt(a.element_sets)} element sets` : 'no elements'],
    ['SATCAT', a.satcat, a.satcat ? (d.satcat_source ?? 'loaded') : 'not loaded'],
    ['ESA DISCOS', a.discos === 'found', discos],
    ['Physical data', a.physical, a.physical ? 'available' : UNAVAILABLE],
  ];
  return (
    <ul className="avail" aria-label="Data availability">
      {items.map(([k, ok, note]) => (
        <li key={k} className={ok ? 'avail--yes' : 'avail--no'}>
          <Icon name={ok ? 'check' : 'x'} size={13} />
          <span>{k}</span><span className="faint">{note}</span>
        </li>
      ))}
    </ul>
  );
}

function ModelCard({ meta, compact }: { meta: ObjectMeta | null; compact?: boolean }) {
  const { resolved } = useResolvedModel(meta);
  if (!resolved) return <div className="model-preview" style={{ height: compact ? 210 : 300 }}><div className="model-preview__state"><span className="spinner" /> Loading model…</div></div>;
  const m = resolved.model;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <ModelPreview url={m.asset} height={compact ? 210 : 300} label={`3D model: ${m.name}`} />
      <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
        <Link to={`/sources/models?model=${m.id}`} className="muted" style={{ fontSize: 'var(--fs-13)' }}>{m.name}</Link>
        <ModelAccuracy accuracy={resolved.accuracy} />
      </div>
      {!compact && (
        <dl className="kv">
          <dt>Why this model</dt><dd>{resolved.reason}</dd>
          <dt>Model source</dt><dd>{m.source.name}, {m.source.license.split(';')[0]}</dd>
          {m.generation && <><dt>Generation</dt><dd>{m.generation}</dd></>}
          <dt>Size for scientific scale</dt>
          <dd>{resolved.sizeM ? <>{fmtValue(resolved.sizeM, 'm')} <span className="faint">({resolved.sizeSource})</span></> : <>Unknown <span className="faint">(a nominal size is used and marked as such)</span></>}</dd>
          <dt>Attitude</dt><dd>Nominal (Earth-pointing, arrays toward the Sun); actual attitude is not known.</dd>
        </dl>
      )}
      {!compact && m.note && <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>{m.note}</p>}
    </div>
  );
}

export default function ObjectProfile() {
  const { id } = useParams();
  const norad = Number(id);
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'overview') as Tab;
  const setTab = (t: Tab) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const o = useApi<ObjectDetail>(['object', norad], `/objects/${norad}`);
  const chq = useApi<Characteristics>(['characteristics', norad], `/objects/${norad}/characteristics`);
  const st = useApi<State>(['state-now', norad], tab === 'overview' || tab === 'orbit' ? `/objects/${norad}/state` : null, { refetch: 10000 });
  const ev = useApi<Events>(['object-events', norad], ['overview', 'events', 'conjunctions'].includes(tab) ? `/objects/${norad}/events` : null);
  const els = useApi<{ items: ElementSet[] }>(['elsets-full', norad], tab === 'orbit' ? `/objects/${norad}/elements${qs({ limit: 500 })}` : null);
  const d = o.data;
  const ch = chq.data;

  const meta = useMemo<ObjectMeta | null>(() => (d ? {
    norad: d.norad_id, name: d.name, objectType: d.object_type, category: d.category, regime: d.regime,
    groups: d.constellations, sizeM: discosSize(ch), shape: (firstValue(ch, 'physical', 'shape') as string | null) ?? null,
    assigned: ch?.model_assignment ? `${ch.model_assignment.model_id}|${ch.model_assignment.accuracy}` : null,
    synthetic: d.is_synthetic,
  } : null), [d, ch]);

  if (o.isLoading) return <div className="page"><Loading /></div>;
  if (o.isError || !d) return <div className="page"><ErrorState error={o.error} /></div>;
  const e = d.latest_elements;

  const refreshDiscos = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ sync: { status: string; message: string | null; found: number } }>(`/objects/${norad}/discos/refresh`);
      toast(r.sync.found ? 'ESA DISCOS record retrieved' : `ESA DISCOS: ${r.sync.message ?? 'no record found'}`, r.sync.status === 'failed' ? 'error' : 'success');
      qc.invalidateQueries({ queryKey: ['characteristics', norad] });
    } catch (err) {
      toast(`ESA DISCOS request failed: ${(err as Error).message}`, 'error');
    } finally { setBusy(false); }
  };
  const discosState = ch?.availability.discos;

  return (
    <div className="page">
      <header className="profile-head">
        <div className="profile-head__main">
          <h1 className="profile-head__title">{d.name ?? `NORAD ${d.norad_id}`}</h1>
          <dl className="profile-ids">
            <div><dt>NORAD</dt><dd className="mono">{d.norad_id}</dd></div>
            <div><dt>COSPAR</dt><dd className="mono">{d.intl_designator ?? UNAVAILABLE}</dd></div>
            <div><dt>Orbit regime</dt><dd>{d.regime ?? UNAVAILABLE}</dd></div>
            <div><dt>Status</dt><dd>{d.ops_status_text ?? UNAVAILABLE}</dd></div>
          </dl>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <CategoryDot category={d.category} />
            {d.is_synthetic && <span className="badge badge--synthetic" title="Generated for demonstration; not a real object">Synthetic</span>}
            {d.constellations.map((c) => <Link key={c} to={`/constellations/${c}`} className="badge badge--accent">{c}</Link>)}
          </div>
          <Availability ch={ch} d={d} />
          <div className="profile-head__actions">
            <Link className="btn" to={`/orbital-view?select=${d.norad_id}`}><Icon name="globe" /> Show in 3D</Link>
            <Link className="btn" to={`/simulation?norad=${d.norad_id}`}><Icon name="sim" /> Simulate</Link>
            <Link className="btn" to={`/ai?object=${d.norad_id}`}><Icon name="ai" /> Ask analyst</Link>
          </div>
        </div>
        <div className="profile-head__model"><ModelCard meta={meta} compact /></div>
      </header>

      <div className="tabs" role="tablist" aria-label="Object sections">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {k === 'orbit' ? `${label} (${fmtInt(d.element_sets)})` : label}
            {k === 'sources' && ch && ch.conflicts.length > 0 && <span className="tab__count" title="Providers disagree on some values">{ch.conflicts.length}</span>}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid grid-3">
          <Panel title="Identity and status" sub={d.satcat_source ? `Catalogue metadata: ${d.satcat_source}` : 'No SATCAT record loaded'}>
            {ch ? <ProvList fields={[...(ch.groups.find((g) => g.key === 'classification')?.fields ?? []).filter((f) => f.key !== 'active'),
              ...(ch.groups.find((g) => g.key === 'mission')?.fields ?? []).filter((f) => ['owner', 'launch_date', 'decay_date'].includes(f.key))]} /> : <Loading />}
          </Panel>
          <div className="stack">
            <Panel title="Physical summary" sub="Values as reported; nothing is estimated" actions={<button className="btn btn--sm btn--ghost" onClick={() => setTab('physical')}>Details</button>}>
              {ch ? <ProvList fields={(ch.groups.find((g) => g.key === 'physical')?.fields ?? []).filter((f) => ['mass_kg', 'shape', 'span_m', 'xsect_avg_m2', 'rcs'].includes(f.key))} /> : <Loading />}
              {discosState && discosState !== 'found' && <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 8 }}>{DISCOS_STATE_TEXT[discosState]}</p>}
            </Panel>
            <Panel title="Current position" sub="SGP4 prediction from the latest element set, refreshed every 10 s">
              {st.data?.available ? (
                <dl className="kv kv--data">
                  <dt>Latitude, longitude</dt><dd>{fmtNum(st.data.geodetic.lat_deg, 3)}°, {fmtNum(st.data.geodetic.lon_deg, 3)}°</dd>
                  <dt>Altitude</dt><dd>{fmtNum(st.data.geodetic.alt_km, 2)} km</dd>
                  <dt>Speed</dt><dd>{fmtNum(st.data.speed_km_s, 3)} km/s</dd>
                  <dt>Prediction span</dt><dd>{fmtNum(st.data.confidence.propagation_span_days, 2)} days <span className="badge">{st.data.confidence.level}</span></dd>
                </dl>
              ) : st.data ? <p className="muted">{st.data.reason}</p> : <Loading />}
            </Panel>
          </div>
          <div className="stack">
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
                  {ev.data.orbital_events.slice(0, 3).map((x) => <div key={x.id} className="muted">{fmtDate(x.time)}: {x.label}</div>)}
                  {!ev.data.conjunctions.length && !ev.data.orbital_events.length && <span className="muted">No close approaches or orbital events recorded.</span>}
                </div>
              ) : <Loading />}
            </Panel>
          </div>
        </div>
      )}

      {tab === 'physical' && (
        <div className="grid grid-2">
          <Panel title="Physical characteristics" sub="ESA DISCOS dimensions and mass; radar cross-section from the catalogue"
            actions={discosState && discosState !== 'synthetic' && discosState !== 'not-configured'
              ? <button className="btn btn--sm" disabled={busy} onClick={refreshDiscos}><Icon name="refresh" /> {busy ? 'Requesting…' : 'Fetch from ESA DISCOS'}</button> : undefined}>
            {chq.isLoading ? <Loading /> : chq.isError ? <ErrorState error={chq.error} /> : ch && (
              <>
                {discosState && <div className={`callout ${discosState === 'found' ? 'callout--info' : ''}`} style={{ marginBottom: 12 }}>
                  {DISCOS_STATE_TEXT[discosState]}
                  {ch.discos?.retrieved_at && <> Last request {fmtUTC(ch.discos.retrieved_at)} UTC.</>}
                </div>}
                <ProvList fields={ch.groups.find((g) => g.key === 'physical')?.fields ?? []} />
                <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 10 }}>
                  Missing values are shown as Unavailable. Dimensions, mass and cross-sections are never derived from the 3D model.
                </p>
              </>
            )}
          </Panel>
          <Panel title="3D model" sub="How this object is drawn in Orbital View"><ModelCard meta={meta} /></Panel>
        </div>
      )}

      {tab === 'orbit' && (
        <div className="stack">
          <div className="grid grid-2">
            <Panel title="Orbital elements" sub="Catalogue mean elements (SGP4 theory)">
              {e ? (
                <>
                  <dl className="kv kv--data">
                    <dt>Epoch</dt><dd>{fmtUTC(e.epoch, true)} UTC<div className="faint">{fmtRelative(e.epoch)}</div></dd>
                    <dt>Inclination</dt><dd>{e.inclination.toFixed(4)}°</dd>
                    <dt>Eccentricity</dt><dd>{e.eccentricity.toFixed(7)}</dd>
                    <dt>Mean motion</dt><dd>{e.mean_motion.toFixed(8)} rev/day</dd>
                    <dt>RAAN</dt><dd>{e.raan.toFixed(4)}°</dd>
                    <dt>Argument of perigee</dt><dd>{e.arg_of_pericenter.toFixed(4)}°</dd>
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
            <Panel title="Current position" sub="SGP4 prediction, refreshed every 10 s">
              {st.data?.available ? (
                <dl className="kv kv--data">
                  <dt>Time</dt><dd>{fmtUTC(st.data.time, true)} UTC</dd>
                  <dt>Latitude, longitude</dt><dd>{fmtNum(st.data.geodetic.lat_deg, 3)}°, {fmtNum(st.data.geodetic.lon_deg, 3)}°</dd>
                  <dt>Altitude</dt><dd>{fmtNum(st.data.geodetic.alt_km, 2)} km</dd>
                  <dt>Speed</dt><dd>{fmtNum(st.data.speed_km_s, 3)} km/s</dd>
                  <dt>Prediction span</dt><dd>{fmtNum(st.data.confidence.propagation_span_days, 2)} days <span className="badge">{st.data.confidence.level}</span></dd>
                </dl>
              ) : st.data ? <p className="muted">{st.data.reason}</p> : <Loading />}
              {st.data?.frames.eop === 'not loaded' && <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>{st.data.frames.note}</p>}
            </Panel>
          </div>
          <Panel title="Element-set history" sub="Every stored element set, newest first" flush>
            {els.isLoading ? <Loading /> : !els.data?.items.length ? <Empty title="No element sets stored" /> : (
              <div className="table-wrap" style={{ maxHeight: 560 }}>
                <table className="table table--nowrap">
                  <thead><tr><th>Epoch (UTC)</th><th>Source</th><th className="r">n (rev/d)</th><th className="r">e</th><th className="r">i (°)</th><th className="r">RAAN (°)</th><th className="r">B*</th><th className="r">Perigee (km)</th><th className="r">Apogee (km)</th></tr></thead>
                  <tbody>{els.data.items.map((x) => (
                    <tr key={x.id}><td className="mono">{fmtUTC(x.epoch, true)}</td><td className="faint">{x.source}</td><td className="r">{x.mean_motion.toFixed(6)}</td>
                      <td className="r">{x.eccentricity.toFixed(6)}</td><td className="r">{x.inclination.toFixed(4)}</td><td className="r">{x.raan.toFixed(3)}</td>
                      <td className="r">{x.bstar.toExponential(2)}</td><td className="r">{fmtInt(x.perigee_km)}</td><td className="r">{fmtInt(x.apogee_km)}</td></tr>))}</tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {tab === 'history' && <ObjectHistory norad={norad} />}

      {tab === 'conjunctions' && (
        <Panel title="Close approaches" sub="Screening results involving this object. Miss distance is not a collision probability." flush>
          {!ev.data ? <Loading /> : !ev.data.conjunctions.length ? <Empty title="No close approaches recorded" /> : (
            <div className="table-wrap">
              <table className="table table--nowrap">
                <thead><tr><th>Tier</th><th>Other object</th><th>TCA (UTC)</th><th className="r">Miss distance</th><th /></tr></thead>
                <tbody>{ev.data.conjunctions.map((c) => (
                  <tr key={c.id}><td><TierBadge tier={c.tier} /></td><td><Link to={`/objects/${c.other}`} className="mono">{c.other}</Link></td>
                    <td><Link className="mono" to={`/conjunctions/${c.id}`}>{fmtUTC(c.tca)}</Link></td><td className="r">{fmtKm(c.miss_km)}</td>
                    <td className="r"><Link to={`/orbital-view?conjunction=${c.id}`} className="muted">Show in 3D</Link></td></tr>))}</tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === 'events' && (
        <Panel title="Orbital events" sub="Detected from the element-set history">
          {!ev.data ? <Loading /> : !ev.data.orbital_events.length ? <p className="muted">No events detected.</p> : ev.data.orbital_events.map((x) => (
            <div key={x.id} style={{ marginBottom: 10 }}><div>{x.label}</div><div className="faint">{fmtUTC(x.time)} UTC, {x.status}</div></div>
          ))}
        </Panel>
      )}

      {tab === 'sources' && (chq.isLoading ? <Loading /> : !ch ? <ErrorState error={chq.error} /> : (
        <div className="stack">
          {ch.conflicts.length > 0 && (
            <div className="callout callout--warning">
              <strong>Providers disagree on {ch.conflicts.length} {ch.conflicts.length === 1 ? 'value' : 'values'}.</strong> Both values are kept and shown; neither is preferred automatically.
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {ch.conflicts.map((c) => <li key={c.field}>{c.label}: {c.values.map((v) => `${fmtValue(v.value, null)} (${v.provider})`).join(' vs ')}</li>)}
              </ul>
            </div>
          )}
          <div className="grid grid-2">
            {ch.groups.map((g) => (
              <Panel key={g.key} title={g.label}><ProvList fields={g.fields} /></Panel>
            ))}
            <Panel title="ESA DISCOS record">
              <p className="muted" style={{ marginBottom: 8 }}>{discosState ? DISCOS_STATE_TEXT[discosState] : ''}</p>
              {ch.discos ? (
                <dl className="kv">
                  <dt>DISCOS object ID</dt><dd className="mono">{ch.discos.external_id ?? UNAVAILABLE}</dd>
                  <dt>Matched on</dt><dd>NORAD catalogue number</dd>
                  <dt>COSPAR check</dt><dd>{ch.discos.identity.cospar_check ?? 'not checked'}{ch.discos.identity.provider_cospar && <span className="faint"> (DISCOS {ch.discos.identity.provider_cospar}, catalogue {ch.discos.identity.catalogue_cospar ?? 'none'})</span>}</dd>
                  <dt>Name comparison</dt><dd>{ch.discos.identity.name_check ?? 'not compared'} <span className="faint">(information only)</span></dd>
                  <dt>Record updated</dt><dd>{ch.discos.source_updated_at ? `${fmtUTC(ch.discos.source_updated_at)} UTC` : UNAVAILABLE}</dd>
                  <dt>Retrieved</dt><dd>{ch.discos.retrieved_at ? `${fmtUTC(ch.discos.retrieved_at)} UTC` : UNAVAILABLE}</dd>
                </dl>
              ) : <p className="faint">No request has been made for this object.</p>}
            </Panel>
          </div>
          <Panel title="Attribution">
            {ch.attribution.length ? ch.attribution.map((a) => <p key={a} className="muted">{a}</p>)
              : <p className="muted">Orbital data: {e?.source ?? 'none'}{d.satcat_source ? `; catalogue metadata: ${d.satcat_source}` : ''}.</p>}
          </Panel>
        </div>
      ))}
    </div>
  );
}
