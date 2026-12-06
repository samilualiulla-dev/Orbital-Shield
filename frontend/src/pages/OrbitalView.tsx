import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { ObjectDetail } from '@/api/types';
import { EarthScene, usePropagator } from '@/components/earth/EarthScene';
import { useVisualCatalog } from '@/components/earth/useVisualCatalog';
import { CategoryDot, QualityBadges } from '@/components/ui/Badges';
import { Icon } from '@/components/ui/Icon';
import { Provenance } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { CATEGORY, CATEGORY_ORDER, REGIME_ORDER, UI } from '@/lib/colors';
import { fmtInt, fmtNum, fmtRelative, fmtUTC } from '@/lib/format';

const SPEEDS = [1, 10, 60, 300, 1800];
const RANGE_BEFORE_H = 72;
const RANGE_AFTER_H = 168;
/** Orbit lines of compared objects: light tints so they read over the point cloud. */
const COMPARE_COLORS = [UI.text1, '#D3A6CB', '#A9C9B9'];

interface Track { t: string[]; teme_km: ([number, number, number] | [null, null, null])[]; element_epoch: string }
interface State {
  available: boolean; reason?: string; time: string; nature: string;
  geodetic: { lat_deg: number; lon_deg: number; alt_km: number }; speed_km_s: number;
  element_set: { epoch: string; source: string }; confidence: { level: string; propagation_span_days: number; note: string };
  frames: { eop: string; note?: string };
}

function useSimClock() {
  const anchor = useRef(Date.now());
  const timeRef = useRef(Date.now());
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [display, setDisplay] = useState(Date.now());
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      if (playing) {
        timeRef.current = Math.min(anchor.current + RANGE_AFTER_H * 3.6e6, timeRef.current + dt * speed);
      }
      if (now - lastUi > 250) { setDisplay(timeRef.current); lastUi = now; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);
  const setTime = (t: number) => { timeRef.current = t; setDisplay(t); };
  return { anchor: anchor.current, timeRef, playing, setPlaying, speed, setSpeed, display, setTime };
}

function toScene(track: Track | undefined): [number, number, number][] {
  if (!track) return [];
  return track.teme_km.filter((p): p is [number, number, number] => p[0] !== null).map(([x, y, z]) => [x / 1000, z / 1000, -y / 1000]);
}

function useOrbit(norad: number | null, periodMin: number | null | undefined, simTime: number) {
  // refetch the orbit only when simulated time drifts by more than a quarter orbit
  const period = Math.min(Math.max(periodMin ?? 100, 60), 1440);
  const bucket = Math.floor(simTime / (period * 15000));
  const start = new Date(bucket * period * 15000 - (period * 60000) / 2).toISOString();
  return useApi<Track>(['track', norad, bucket], norad ? `/objects/${norad}/track${qs({ start, minutes: period * 1.02, step_s: Math.max(10, (period * 60) / 240) })}` : null, { keepPrevious: true });
}

function SelectedPanel({ norad, simTime, follow, setFollow, showOrbit, setShowOrbit, onCompare, onClose, compared }: {
  norad: number; simTime: number; follow: boolean; setFollow: (v: boolean) => void; showOrbit: boolean;
  setShowOrbit: (v: boolean) => void; onCompare: () => void; onClose: () => void; compared: boolean;
}) {
  const det = useApi<ObjectDetail>(['object', norad], `/objects/${norad}`);
  const tBucket = Math.floor(simTime / 2000) * 2000;
  const st = useApi<State>(['state', norad, tBucket], `/objects/${norad}/state${qs({ t: new Date(tBucket).toISOString() })}`, { keepPrevious: true });
  const conj = useApi<{ total: number }>(['obj-conj', norad], `/conjunctions${qs({ norad_id: norad, limit: 1 })}`);
  if (det.isLoading) return <Loading />;
  if (det.isError) return <ErrorState error={det.error} />;
  const o = det.data!;
  const s = st.data;
  const future = simTime > Date.now() + 60000;
  return (
    <div style={{ padding: 14 }} className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h2 style={{ fontSize: 'var(--fs-20)' }}>{o.name ?? `NORAD ${o.norad_id}`}</h2>
          <div className="muted">NORAD {o.norad_id}{o.intl_designator ? `, ${o.intl_designator}` : ''}</div>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Clear selection"><Icon name="close" /></button>
      </div>
      <div className="row"><CategoryDot category={o.category} /><span className="badge">{o.regime}</span>
        {o.constellations.map((c) => <span key={c} className="badge badge--accent">{c}</span>)}</div>
      <QualityBadges labels={o.quality_detail.labels} reasons={o.quality_detail.reasons} />
      <div className="row">
        <button className="btn btn--sm" aria-pressed={follow} onClick={() => setFollow(!follow)}><Icon name="target" />{follow ? 'Following' : 'Follow'}</button>
        <button className="btn btn--sm" aria-pressed={showOrbit} onClick={() => setShowOrbit(!showOrbit)}>{showOrbit ? 'Hide orbit' : 'Show orbit'}</button>
        <button className="btn btn--sm" onClick={onCompare} disabled={compared}>{compared ? 'In comparison' : 'Compare'}</button>
        <Link className="btn btn--sm" to={`/objects/${o.norad_id}`}>Profile</Link>
      </div>

      <div>
        <div className="side-title">{future ? 'Predicted state (model output)' : 'Propagated state'} at {fmtUTC(new Date(simTime).toISOString(), true)}</div>
        {s?.available ? (
          <dl className="kv kv--data">
            <dt>Altitude</dt><dd>{fmtNum(s.geodetic.alt_km, 1)} km</dd>
            <dt>Latitude / longitude</dt><dd>{fmtNum(s.geodetic.lat_deg, 2)}°, {fmtNum(s.geodetic.lon_deg, 2)}°</dd>
            <dt>Speed</dt><dd>{fmtNum(s.speed_km_s, 3)} km/s</dd>
            <dt>Prediction span</dt><dd>{fmtNum(s.confidence.propagation_span_days, 2)} days from epoch <span className="badge">{s.confidence.level}</span></dd>
          </dl>
        ) : s ? <p className="muted">{s.reason}</p> : <Loading />}
        {s?.frames.eop === 'not loaded' && <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>{s.frames.note}</p>}
      </div>

      <div>
        <div className="side-title">Mean elements (catalogue)</div>
        {o.latest_elements ? (
          <dl className="kv kv--data">
            <dt>Perigee × apogee</dt><dd>{fmtInt(o.perigee_km)} × {fmtInt(o.apogee_km)} km</dd>
            <dt>Inclination</dt><dd>{fmtNum(o.inclination, 3)}°</dd>
            <dt>Eccentricity</dt><dd>{o.latest_elements.eccentricity.toFixed(6)}</dd>
            <dt>Period</dt><dd>{fmtNum(o.period_min, 2)} min</dd>
            <dt>Mean motion</dt><dd>{o.latest_elements.mean_motion.toFixed(6)} rev/day</dd>
            <dt>B*</dt><dd>{o.latest_elements.bstar.toExponential(3)}</dd>
          </dl>
        ) : <p className="muted">No element sets.</p>}
        {o.latest_elements && (
          <div style={{ marginTop: 8 }}>
            <Provenance items={[['Epoch', `${fmtUTC(o.latest_elements.epoch)} UTC`], ['Source', o.latest_elements.source], ['Model', 'SGP4']]} />
          </div>
        )}
      </div>
      <div className="row">
        <Link className="btn btn--sm" to={`/conjunctions?norad=${o.norad_id}`}>{conj.data ? `${conj.data.total} close approach${conj.data.total === 1 ? '' : 'es'}` : 'Close approaches'}</Link>
        <Link className="btn btn--sm" to={`/intelligence?norad=${o.norad_id}`}>History</Link>
        <Link className="btn btn--sm" to={`/ai?object=${o.norad_id}`}><Icon name="ai" />Ask analyst</Link>
      </div>
    </div>
  );
}

function CompareTable({ ids, onRemove }: { ids: number[]; onRemove: (n: number) => void }) {
  const rows = ids.map((n) => ({ n, q: n }));
  return (
    <div style={{ padding: '0 14px 14px' }}>
      <div className="side-title">Comparison</div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Object</th><th className="r">Perigee</th><th className="r">Apogee</th><th className="r">Incl.</th><th /></tr></thead>
          <tbody>{rows.map(({ n }, k) => <CompareRow key={n} norad={n} color={COMPARE_COLORS[k]} onRemove={() => onRemove(n)} />)}</tbody>
        </table>
      </div>
    </div>
  );
}

function CompareRow({ norad, color, onRemove }: { norad: number; color: string; onRemove: () => void }) {
  const d = useApi<ObjectDetail>(['object', norad], `/objects/${norad}`);
  const o = d.data;
  return (
    <tr>
      <td><span className="row" style={{ gap: 6 }}><span className="swatch" style={{ background: color }} /><Link to={`/objects/${norad}`}>{o?.name ?? norad}</Link></span></td>
      <td className="r">{fmtInt(o?.perigee_km)}</td><td className="r">{fmtInt(o?.apogee_km)}</td><td className="r">{fmtNum(o?.inclination, 2)}°</td>
      <td><button className="btn btn--ghost btn--sm" onClick={onRemove} aria-label="Remove from comparison"><Icon name="x" /></button></td>
    </tr>
  );
}

function ComparedOrbit({ norad, simTime, onPoints }: { norad: number; simTime: number; onPoints: (n: number, p: [number, number, number][]) => void }) {
  const d = useApi<ObjectDetail>(['object', norad], `/objects/${norad}`);
  const tr = useOrbit(norad, d.data?.period_min, simTime);
  useEffect(() => { if (tr.data) onPoints(norad, toScene(tr.data)); }, [tr.data, norad, onPoints]);
  return null;
}

export default function OrbitalView() {
  const vc = useVisualCatalog();
  const prop = usePropagator(vc.data);
  const clock = useSimClock();
  const [params, setParams] = useSearchParams();
  const [hiddenCats, setHiddenCats] = useState<Set<string>>(new Set());
  const [regimes, setRegimes] = useState<Set<string>>(new Set(REGIME_ORDER));
  const [shells, setShells] = useState(true);
  const [follow, setFollow] = useState(false);
  const [showOrbit, setShowOrbit] = useState(true);
  const [filter, setFilter] = useState('');
  const [compare, setCompare] = useState<number[]>([]);
  const [compareOrbits, setCompareOrbits] = useState<Record<number, [number, number, number][]>>({});
  const selected = params.get('select') ? Number(params.get('select')) : null;
  const selIndex = selected !== null ? vc.indexOf.get(selected) ?? -1 : -1;
  const selDet = useApi<ObjectDetail>(['object', selected], selected ? `/objects/${selected}` : null);
  const orbit = useOrbit(showOrbit ? selected : null, selDet.data?.period_min, clock.display);

  const objs = vc.objs;
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    objs?.category.forEach((k) => { c[k] = (c[k] ?? 0) + 1; });
    return c;
  }, [objs]);
  const regimeCounts = useMemo(() => {
    const c: Record<string, number> = {};
    objs?.regime.forEach((k) => { c[k] = (c[k] ?? 0) + 1; });
    return c;
  }, [objs]);
  const term = filter.trim().toUpperCase();
  const visible = useCallback((i: number) => {
    if (!objs) return false;
    if (hiddenCats.has(objs.category[i])) return false;
    if (!regimes.has(objs.regime[i] ?? 'OTHER')) return false;
    if (term && !objs.name[i].toUpperCase().includes(term) && String(objs.norad[i]) !== term) return false;
    return true;
  }, [objs, hiddenCats, regimes, term]);
  const nVisible = useMemo(() => (objs ? Array.from({ length: objs.norad.length }, (_, i) => i).filter(visible).length : 0), [objs, visible]);

  const select = (i: number | null) => {
    const p = new URLSearchParams(params);
    if (i === null) { p.delete('select'); setFollow(false); } else p.set('select', String(objs!.norad[i]));
    setParams(p, { replace: true });
  };
  const toggle = (set: Set<string>, k: string, fn: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(k)) n.delete(k); else n.add(k);
    fn(n);
  };
  const onComparePoints = useCallback((n: number, p: [number, number, number][]) => setCompareOrbits((o) => ({ ...o, [n]: p })), []);

  const t = clock.display;
  const offsetH = (t - clock.anchor) / 3.6e6;
  const future = t > Date.now() + 60000;

  if (vc.isError) return <div className="page"><ErrorState error={vc.error} retry={() => vc.refetch()} /></div>;
  if (vc.data && vc.data.rows.length === 0) {
    return <div className="page"><Empty title="No objects to display" center action={<Link className="btn btn--primary" to="/sources">Load data</Link>}>Load catalogue or demonstration data first.</Empty></div>;
  }

  return (
    <div className="page page--flush">
      <div className={`orbital ${selected ? '' : 'orbital--no-detail'}`}>
        <aside className="orbital__left" aria-label="Layers and filters">
          <div>
            <div className="side-title">Object categories</div>
            <div className="layer-list">
              {CATEGORY_ORDER.filter((k) => counts[k]).map((k) => (
                <button key={k} className="layer" aria-pressed={!hiddenCats.has(k)} onClick={() => toggle(hiddenCats, k, setHiddenCats)}>
                  <span className="swatch" style={{ background: CATEGORY[k].color, width: 6 + 6 * CATEGORY[k].size, height: 6 + 6 * CATEGORY[k].size }} />
                  {CATEGORY[k].label}<span className="n">{fmtInt(counts[k])}</span>
                </button>
              ))}
            </div>
            <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>Point size also encodes category (payloads largest, debris smallest).</p>
          </div>
          <div>
            <div className="side-title">Orbital regions</div>
            <div className="chips">
              {REGIME_ORDER.filter((r) => regimeCounts[r]).map((r) => (
                <button key={r} className="chip" aria-pressed={regimes.has(r)} onClick={() => toggle(regimes, r, setRegimes)}>{r} <span className="n">{fmtInt(regimeCounts[r])}</span></button>
              ))}
            </div>
            <label className="row" style={{ marginTop: 10, fontSize: 'var(--fs-13)' }}>
              <input type="checkbox" checked={shells} onChange={(e) => setShells(e.target.checked)} /> Show region boundaries
            </label>
          </div>
          <div className="field">
            <label htmlFor="ov-filter">Filter by name or NORAD ID</label>
            <input id="ov-filter" className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="e.g. DEMO-SHELL or 25544" />
          </div>
          <div className="faint" style={{ fontSize: 'var(--fs-12)' }}>
            Inertial (TEME) view: Earth rotates beneath the orbits. Positions are SGP4 predictions from each object's latest element set,
            computed in your browser for animation; analysis values come from the server.
          </div>
        </aside>

        <div className="orbital__canvas">
          {objs ? (
            <EarthScene objs={objs} prop={prop} timeRef={clock.timeRef} visible={visible} selectedIndex={selIndex}
              onSelect={select} showShells={shells} follow={follow} orbit={showOrbit ? toScene(orbit.data) : undefined}
              orbits={compare.filter((n) => n !== selected).map((n, k) => ({ points: compareOrbits[n] ?? [], color: COMPARE_COLORS[(k + 1) % 3] }))} />
          ) : <Loading label="Loading catalogue…" />}
          <div className="canvas-overlay">
            <div className="overlay-card">
              <div><b style={{ color: 'var(--text-1)' }}>{fmtInt(nVisible)}</b> of {fmtInt(objs?.norad.length)} objects shown</div>
              <div>{vc.data?.data_mode === 'demo' ? 'Synthetic demonstration objects' : 'Catalogue element sets'}{prop.ready ? '' : ', preparing propagation…'}</div>
            </div>
            {future && <div className="overlay-card" style={{ color: UI.warning }}>Future time: positions are model predictions, not observations.</div>}
          </div>
          {compare.map((n) => <ComparedOrbit key={n} norad={n} simTime={clock.display} onPoints={onComparePoints} />)}
        </div>

        {selected && (
          <aside className="orbital__right" aria-label="Selected object">
            <SelectedPanel norad={selected} simTime={clock.display} follow={follow} setFollow={setFollow} showOrbit={showOrbit}
              setShowOrbit={setShowOrbit} compared={compare.includes(selected)}
              onCompare={() => setCompare((c) => (c.includes(selected) || c.length >= 3 ? c : [...c, selected]))}
              onClose={() => select(null)} />
            {compare.length > 0 && <CompareTable ids={compare} onRemove={(n) => setCompare((c) => c.filter((x) => x !== n))} />}
          </aside>
        )}

        <div className="orbital__timeline">
          <div className="timeline">
            <div className="row">
              <button className="btn btn--sm" onClick={() => clock.setPlaying(!clock.playing)} aria-label={clock.playing ? 'Pause' : 'Play'}>
                <Icon name={clock.playing ? 'pause' : 'play'} />
              </button>
              <select className="select" style={{ height: 26 }} value={clock.speed} onChange={(e) => clock.setSpeed(Number(e.target.value))} aria-label="Playback speed">
                {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
              </select>
              <button className="btn btn--sm" onClick={() => { clock.setTime(Date.now()); clock.setSpeed(1); }}>Now</button>
            </div>
            <div className="timeline__time">{fmtUTC(new Date(t).toISOString(), true)} UTC</div>
            <input type="range" min={-RANGE_BEFORE_H} max={RANGE_AFTER_H} step={0.05} value={offsetH}
              aria-label="Simulation time, hours relative to page load"
              onChange={(e) => clock.setTime(clock.anchor + Number(e.target.value) * 3.6e6)} />
            <div className={`timeline__mode badge ${future ? 'badge--warning' : ''}`}>{future ? `Prediction ${fmtRelative(new Date(t).toISOString())}` : Math.abs(t - Date.now()) < 120000 ? 'Now' : `Past ${fmtRelative(new Date(t).toISOString())}`}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
