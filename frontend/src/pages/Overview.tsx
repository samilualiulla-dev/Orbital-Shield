import { useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { qs } from '@/api/client';
import { useApi, useJob, useStatus } from '@/api/hooks';
import type { ConjunctionEvent, ObjectSummary, OrbitalEvent, ProviderStatus, ScreeningRun } from '@/api/types';
import { BarList, StackBar } from '@/components/charts/Charts';
import { EarthScene, usePropagator } from '@/components/earth/EarthScene';
import { useVisualCatalog } from '@/components/earth/useVisualCatalog';
import { PcStatus, TierBadge } from '@/components/ui/Badges';
import { Icon } from '@/components/ui/Icon';
import { PageHead, Panel, Provenance, Readout } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { CATEGORY, CATEGORY_ORDER, TYPE_COLOR, TYPE_ORDER } from '@/lib/colors';
import { fmtDate, fmtInt, fmtKm, fmtRelative, fmtUTC, fmtSpeed } from '@/lib/format';
import { useEffect } from 'react';

interface PopSummary {
  tracked_on_orbit: number; by_type: Record<string, number>; by_regime: Record<string, number>;
  payload_status: { known: number; active: number; inactive: number; unknown: number };
}

function MiniEarth() {
  const vc = useVisualCatalog();
  const prop = usePropagator(vc.data);
  const timeRef = useRef(Date.now());
  const nav = useNavigate();
  useEffect(() => {
    let raf = 0;
    const tick = () => { timeRef.current = Date.now(); raf = requestAnimationFrame(tick); };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    vc.objs?.category.forEach((k) => { c[k] = (c[k] ?? 0) + 1; });
    return c;
  }, [vc.objs]);
  return (
    <section className="ov__globe" aria-label="Orbital environment now">
      {vc.isError ? <ErrorState error={vc.error} /> : vc.objs ? (
        <EarthScene objs={vc.objs} prop={prop} timeRef={timeRef} visible={() => true} selectedIndex={-1} compact autoRotate minPx={5}
          detail="low" onSelect={(i) => i !== null && nav(`/orbital-view?select=${vc.objs!.norad[i]}`)} />
      ) : <Loading label="Loading catalogue for the 3D view…" />}
      <div className="canvas-overlay">
        <div className="overlay-card" style={{ padding: '10px 12px' }}>
          <div style={{ color: 'var(--text-1)', fontWeight: 500, marginBottom: 2 }}>Orbital environment now</div>
          <div className="faint" style={{ marginBottom: 8, maxWidth: 260 }}>SGP4 positions in the inertial frame. Objects are enlarged for visibility; the outline marks the category. Click an object to open it.</div>
          {CATEGORY_ORDER.filter((k) => counts[k]).map((k) => (
            <div key={k} className="row" style={{ gap: 7, justifyContent: 'space-between', flexWrap: 'nowrap' }}>
              <span className="row" style={{ gap: 7, flexWrap: 'nowrap' }}><span className="swatch" style={{ background: CATEGORY[k].color }} />{CATEGORY[k].label}</span>
              <span className="faint mono">{fmtInt(counts[k])}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="ov__globe-bar">
        <Link className="btn btn--sm" to="/orbital-view">Open Orbital View <Icon name="arrow" /></Link>
      </div>
    </section>
  );
}

function Freshness() {
  const f = useApi<{ total: number }>(['fresh', 'fresh'], `/objects${qs({ freshness: 'fresh', limit: 1 })}`);
  const a = useApi<{ total: number }>(['fresh', 'aging'], `/objects${qs({ freshness: 'aging', limit: 1 })}`);
  const o = useApi<{ total: number }>(['fresh', 'outdated'], `/objects${qs({ freshness: 'outdated', limit: 1 })}`);
  if (!f.data || !a.data || !o.data) return <Loading />;
  return (
    <>
      <StackBar parts={[
        { key: 'f', label: 'Fresh', value: f.data.total, color: 'var(--success)' },
        { key: 'a', label: 'Aging', value: a.data.total, color: 'var(--warning)' },
        { key: 'o', label: 'Outdated', value: o.data.total, color: 'var(--serious)' },
      ]} />
      <p className="muted" style={{ fontSize: 'var(--fs-12)', marginTop: 10, lineHeight: 1.5 }}>
        Age of each object's newest element set. LEO: fresh up to 3 days, outdated after 7; higher orbits 7 and 21 days.
        Freshness describes the data, not positional accuracy.
      </p>
    </>
  );
}

const PROVIDER_ICON: Record<ProviderStatus['state'], [string, string]> = {
  connected: ['check', 'var(--success)'], configured: ['info', 'var(--warning)'], available: ['info', 'var(--text-2)'],
  'not-configured': ['x', 'var(--text-3)'], error: ['alert', 'var(--critical)'],
};

function SourceStatus() {
  const q = useApi<{ providers: ProviderStatus[] }>(['providers'], '/providers', { refetch: 30000 });
  if (!q.data) return <Loading />;
  return (
    <ul className="source-status">
      {q.data.providers.map((p) => {
        const [icon, color] = PROVIDER_ICON[p.state] ?? PROVIDER_ICON.available;
        return (
          <li key={p.key}>
            <span className="source-status__name"><span style={{ color, display: 'inline-flex' }}><Icon name={icon} size={13} /></span>{p.name}</span>
            <span className="source-status__state">{p.label.split('— ').slice(1).join('— ') || p.state}</span>
            <span className="faint source-status__time">{p.last_success ? fmtRelative(p.last_success) : 'never synced'}</span>
          </li>
        );
      })}
    </ul>
  );
}

function EmptyOnboarding() {
  const demo = useJob('Demo catalogue');
  const upd = useJob('CelesTrak update');
  return (
    <div className="page">
      <PageHead title="Welcome to OrbitalShield" desc="No orbital data is loaded yet. Choose where to start." />
      <div className="grid grid-2">
        <Panel title="Real catalogue data (recommended)">
          <p className="muted">Download current element sets, SATCAT metadata and Earth orientation parameters from CelesTrak. Takes about a minute; CelesTrak's usage policy is respected automatically.</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn--primary" disabled={upd.running} onClick={() => upd.start('/sources/celestrak/update', {})}>
              <Icon name="download" /> Update from CelesTrak
            </button>
            {upd.running && <span className="muted">{Math.round((upd.job?.progress ?? 0) * 100)}%</span>}
          </div>
        </Panel>
        <Panel title="Demonstration data">
          <p className="muted">Generate a clearly labelled synthetic catalogue (≈1 500 objects with 30 days of history, engineered close approaches, manoeuvres and decays) to explore every module offline.</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn" disabled={demo.running} onClick={() => demo.start('/sources/demo')}><Icon name="diamond" /> Load demo catalogue</button>
            {demo.running && <span className="muted">{Math.round((demo.job?.progress ?? 0) * 100)}% — generating histories and running analyses</span>}
          </div>
        </Panel>
      </div>
    </div>
  );
}

export default function Overview() {
  const st = useStatus();
  const nav = useNavigate();
  const pop = useApi<PopSummary>(['pop-summary'], '/population/summary');
  const conj = useApi<{ run: ScreeningRun | null; total: number; tier_counts: Record<string, number>; items: ConjunctionEvent[] }>(['conj-top'], '/conjunctions?limit=6');
  const events = useApi<{ total: number; items: OrbitalEvent[] }>(['events-top'], '/events?limit=6');
  const re = useApi<{ estimates: any[] }>(['reentry'], '/reentry');
  const recent = useApi<{ items: ObjectSummary[] }>(['recent'], `/objects${qs({ sort: 'latest_epoch', order: 'desc', limit: 6 })}`);

  if (st.isLoading) return <div className="page"><Loading /></div>;
  if (st.isError) return <div className="page"><ErrorState error={st.error} retry={() => st.refetch()} /></div>;
  if (st.data?.data_mode.mode === 'empty') return <EmptyOnboarding />;

  const total = pop.data?.tracked_on_orbit ?? 0;
  const tiers = conj.data?.tier_counts ?? {};
  const debris = pop.data?.by_type.DEBRIS;
  const upcoming = (re.data?.estimates ?? []).filter((r) => r.nominal && new Date(r.nominal).getTime() > Date.now() - 86400000).slice(0, 5);
  const hasTypes = !!pop.data && Object.keys(pop.data.by_type).length > 0 && !pop.data.by_type.UNSPECIFIED;
  const conjPanel = (
    <Panel title="Closest predicted approaches"
      sub={conj.data?.run ? `Window ${fmtUTC(conj.data.run.window[0])} to ${fmtUTC(conj.data.run.window[1])} UTC, ${fmtInt(conj.data.run.objects)} objects, threshold ${conj.data.run.params.threshold_km} km` : undefined}
      actions={<Link className="btn btn--sm" to="/conjunctions">All {conj.data?.total ?? ''} events <Icon name="arrow" /></Link>} flush>
      {conj.isLoading ? <Loading /> : !conj.data?.items.length ? (
        <Empty title="No screening results yet">Run a conjunction screening from Conjunction Analysis.</Empty>
      ) : (
        <>
          <div className="table-wrap hide-mobile">
            <table className="table table--nowrap">
              <thead><tr><th>Tier</th><th>Objects</th><th>TCA (UTC)</th><th className="r">Miss distance</th><th className="r">Rel. speed</th><th>Pc</th></tr></thead>
              <tbody>
                {conj.data.items.map((e) => (
                  <tr key={e.id} className="clickable" onClick={() => nav(`/conjunctions/${e.id}`)}>
                    <td><TierBadge tier={e.screening_tier} /></td>
                    <td><Link to={`/conjunctions/${e.id}`}>{e.primary.name ?? e.primary.norad_id}</Link> <span className="faint">×</span> {e.secondary.name ?? e.secondary.norad_id}</td>
                    <td><span className="mono">{fmtUTC(e.tca)}</span> <span className="faint">{fmtRelative(e.tca)}</span></td>
                    <td className="r">{fmtKm(e.miss_distance_km)}</td>
                    <td className="r">{fmtSpeed(e.relative_speed_km_s)}</td>
                    <td><PcStatus pc={e.pc} status={e.pc_status} note={e.pc_note} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="m-cards show-mobile">
            {conj.data.items.map((e) => (
              <li key={e.id}>
                <Link to={`/conjunctions/${e.id}`} className="m-card">
                  <div className="m-card__top"><TierBadge tier={e.screening_tier} /><span className="mono faint">{fmtUTC(e.tca)}</span></div>
                  <div className="m-card__title">{e.primary.name ?? e.primary.norad_id} <span className="faint">×</span> {e.secondary.name ?? e.secondary.norad_id}</div>
                  <div className="m-card__meta"><span>Miss {fmtKm(e.miss_distance_km)}</span><span>{fmtSpeed(e.relative_speed_km_s)}</span><span className="faint">{fmtRelative(e.tca)}</span></div>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );

  return (
    <div className="page">
      <PageHead title="Overview" desc="State of the tracked orbital environment, upcoming close approaches and recent changes."
        actions={<Provenance items={[['Newest element set', st.data?.newest_epoch ? fmtRelative(st.data.newest_epoch) : null],
          ['Last screening', st.data?.last_screening ? fmtRelative(st.data.last_screening.time) : 'not run']]} />} />

      <div className="ov" style={{ marginBottom: 'var(--sp-4)' }}>
        <MiniEarth />
        <div className="ov__side">
          <section aria-label="Key figures">
            <div className="readout readout--grid">
              <Readout label="Tracked on orbit" value={pop.data ? fmtInt(total) : '—'} note={hasTypes ? 'objects with element sets' : 'object types need SATCAT'} />
              <Readout label="Active payloads" value={pop.data ? fmtInt(pop.data.payload_status.active) : '—'}
                note={pop.data ? `${fmtInt(pop.data.payload_status.inactive)} inactive, ${fmtInt(pop.data.payload_status.unknown)} unknown` : undefined} />
              <Readout label="Debris" value={debris !== undefined ? fmtInt(debris) : '—'} note={debris !== undefined && total ? `${Math.round((100 * debris) / total)}% of tracked objects` : undefined} />
              <Readout label="Close approaches" value={conj.data ? fmtInt(conj.data.total) : '—'}
                note={conj.data?.run ? `${tiers.CRITICAL ?? 0} critical, ${tiers.HIGH ?? 0} high` : 'no screening yet'} />
              <Readout label="Event candidates" value={events.data ? fmtInt(events.data.total) : '—'} note="require verification" />
              <Readout label="Re-entry estimates" value={re.data ? fmtInt(re.data.estimates.length) : '—'} note="approximate windows" />
            </div>
          </section>
          <section>
            <div className="section-label">Data freshness</div>
            <Freshness />
          </section>
          <section>
            <div className="section-label">Tracked by object type <span>{hasTypes ? 'SATCAT' : 'needs SATCAT'}</span></div>
            {pop.data ? (
              <BarList total={total} items={TYPE_ORDER.filter((t) => pop.data!.by_type[t]).map((t) => ({ key: t, label: t.charAt(0) + t.slice(1).toLowerCase(), value: pop.data!.by_type[t], color: TYPE_COLOR[t] }))} />
            ) : <Loading />}
          </section>
        </div>
      </div>

      <div className="ov__lower" style={{ marginBottom: 'var(--sp-4)' }}>
        {conjPanel}
        <div className="stack">
          <Panel title="Recent orbital events" sub="Statistical candidates, not confirmed events"
            actions={<Link className="btn btn--sm" to="/intelligence/maneuvers">Review <Icon name="arrow" /></Link>}>
            {events.isLoading ? <Loading /> : !events.data?.items.length ? <Empty title="No events detected" /> : (
              <div className="event-list">
                {events.data.items.map((e) => (
                  <div key={e.id}>
                    <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                      {e.norad_id ? <Link to={`/objects/${e.norad_id}`}>{e.name ?? e.norad_id}</Link> : <span>{e.evidence?.launch_designator}</span>}
                      <span className="faint mono nowrap" style={{ fontSize: 'var(--fs-12)' }}>{fmtDate(e.event_time)}</span>
                    </div>
                    <div className="muted" style={{ fontSize: 'var(--fs-12)' }}>{e.label}</div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
          <Panel title="Re-entry watch" sub="Approximate windows from an exponential-atmosphere model"
            actions={<Link className="btn btn--sm" to="/reentry">Details <Icon name="arrow" /></Link>}>
            {re.isLoading ? <Loading /> : !upcoming.length ? <p className="muted">No monitored object is decaying fast enough for a window estimate.</p> : (
              <div className="event-list">
                {upcoming.map((r) => (
                  <div key={r.norad_id}>
                    <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                      <Link to={`/objects/${r.norad_id}`}>{r.name ?? r.norad_id}</Link>
                      <span className="faint nowrap" style={{ fontSize: 'var(--fs-12)' }}>perigee {fmtInt(r.perigee_km)} km</span>
                    </div>
                    <div className="muted mono nowrap" style={{ fontSize: 'var(--fs-12)' }}>{fmtDate(r.window_start)} – {fmtDate(r.window_end)}</div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>

      <div className="grid grid-2">
        <Panel title="Data source status" actions={<Link className="btn btn--sm" to="/sources">Data Sources <Icon name="arrow" /></Link>}>
          <SourceStatus />
        </Panel>
        <Panel title="Recently updated objects" actions={<Link className="btn btn--sm" to="/catalog">Catalogue <Icon name="arrow" /></Link>} flush>
          {recent.isLoading ? <Loading /> : (
            <div className="table-wrap"><table className="table table--nowrap">
              <thead><tr><th>Object</th><th>NORAD</th><th>Regime</th><th>Element epoch</th></tr></thead>
              <tbody>{recent.data?.items.map((o) => (
                <tr key={o.norad_id}><td><Link to={`/objects/${o.norad_id}`}>{o.name ?? o.norad_id}</Link></td>
                  <td className="mono faint">{o.norad_id}</td><td>{o.regime}</td>
                  <td>{fmtRelative(o.latest_epoch)}</td></tr>))}</tbody>
            </table></div>
          )}
        </Panel>
      </div>
    </div>
  );
}
