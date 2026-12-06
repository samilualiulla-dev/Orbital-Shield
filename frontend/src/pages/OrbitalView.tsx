import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { Characteristics, ConjunctionEvent, ObjectDetail, Tier } from '@/api/types';
import { EarthScene, usePropagator, type ColorMode, type DetailLevel, type ScaleInfo, type ScaleMode } from '@/components/earth/EarthScene';
import { useVisualCatalog } from '@/components/earth/useVisualCatalog';
import type { ObjectMeta } from '@/components/earth/models/types';
import { fieldOf, fmtValue } from '@/components/ProvFields';
import { ModelAccuracy } from '@/components/models/ModelAccuracy';
import { useResolvedModel } from '@/components/models/useModels';
import { CategoryDot, QualityBadges, TierBadge } from '@/components/ui/Badges';
import { Icon } from '@/components/ui/Icon';
import { Provenance } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { CATEGORY, CATEGORY_ORDER, PAIR, REGIME_ORDER, UI } from '@/lib/colors';
import { fmtInt, fmtKm, fmtNum, fmtRelative, fmtUTC, UNAVAILABLE } from '@/lib/format';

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

const GROUP_LABEL: Record<string, string> = {
  starlink: 'Starlink', oneweb: 'OneWeb', 'gps-ops': 'GPS', galileo: 'Galileo', 'glo-ops': 'GLONASS', beidou: 'BeiDou',
  stations: 'Space stations', 'last-30-days': 'Launched in last 30 days',
};
const groupLabel = (g: string) => GROUP_LABEL[g] ?? g;

function largestDiscos(ch: Characteristics | undefined): number | null {
  const v = ['width_m', 'height_m', 'depth_m', 'length_m', 'diameter_m', 'span_m']
    .map((k) => fieldOf(ch, 'physical', k)?.values.find((x) => x.provider === 'ESA DISCOS')?.value)
    .filter((x): x is number => typeof x === 'number' && x > 0);
  return v.length ? Math.max(...v) : null;
}

function ModelInfo({ o, ch, scale, scaleMode }: { o: ObjectDetail; ch: Characteristics | undefined; scale: ScaleInfo | null; scaleMode: ScaleMode }) {
  const meta = useMemo<ObjectMeta>(() => ({
    norad: o.norad_id, name: o.name, objectType: o.object_type, category: o.category, regime: o.regime, groups: o.constellations,
    sizeM: largestDiscos(ch), shape: null, synthetic: o.is_synthetic,
    assigned: ch?.model_assignment ? `${ch.model_assignment.model_id}|${ch.model_assignment.accuracy}` : null,
  }), [o, ch]);
  const { resolved } = useResolvedModel(meta);
  if (!resolved) return null;
  const factor = scale ? scale.drawnM / scale.trueM : 1;
  return (
    <div>
      <div className="side-title">3D model</div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <Link to={`/sources/models?model=${resolved.model.id}`}>{resolved.model.name}</Link>
        <ModelAccuracy accuracy={resolved.accuracy} />
      </div>
      <p className="faint" style={{ fontSize: 'var(--fs-12)', margin: '4px 0 0' }}>{resolved.reason}.</p>
      {scale && (
        <p className="muted" style={{ fontSize: 'var(--fs-13)', margin: '6px 0 0' }}>
          {scaleMode === 'scientific' || factor < 1.05
            ? <>Drawn at true size: {fmtValue(scale.trueM, 'm')}{scale.sizeKind === 'nominal' ? ' (nominal; true size unknown)' : ` (${scale.sizeKind})`}.</>
            : <>Drawn {factor >= 100 ? fmtInt(factor) : fmtNum(factor, 1)}× larger than {scale.sizeKind === 'nominal' ? 'a nominal' : 'its'} size of {fmtValue(scale.trueM, 'm')}{scale.sizeKind === 'nominal' ? ' (true size unknown)' : ''}. Position is exact.</>}
          {' '}{scale.sunlit ? 'Sunlit.' : 'In Earth\'s shadow.'}
        </p>
      )}
    </div>
  );
}

function SelectedPanel({ norad, simTime, follow, setFollow, showOrbit, setShowOrbit, onCompare, onClose, compared, onZoom, scale, scaleMode }: {
  norad: number; simTime: number; follow: boolean; setFollow: (v: boolean) => void; showOrbit: boolean;
  setShowOrbit: (v: boolean) => void; onCompare: () => void; onClose: () => void; compared: boolean;
  onZoom: () => void; scale: ScaleInfo | null; scaleMode: ScaleMode;
}) {
  const det = useApi<ObjectDetail>(['object', norad], `/objects/${norad}`);
  const chq = useApi<Characteristics>(['characteristics', norad], `/objects/${norad}/characteristics`);
  const tBucket = Math.floor(simTime / 2000) * 2000;
  const st = useApi<State>(['state', norad, tBucket], `/objects/${norad}/state${qs({ t: new Date(tBucket).toISOString() })}`, { keepPrevious: true });
  const conj = useApi<{ total: number }>(['obj-conj', norad], `/conjunctions${qs({ norad_id: norad, limit: 1 })}`);
  if (det.isLoading) return <Loading />;
  if (det.isError) return <ErrorState error={det.error} />;
  const o = det.data!;
  const s = st.data;
  const ch = chq.data;
  const future = simTime > Date.now() + 60000;
  const pv = (group: string, key: string) => {
    const f = fieldOf(ch, group, key);
    if (!f || f.status === 'unavailable') return <span className="faint">{UNAVAILABLE}</span>;
    return <>{f.values.map((v) => fmtValue(v.value, f.unit)).join(' / ')}{f.status === 'conflict' && <span className="badge badge--warning" style={{ marginLeft: 6 }}>sources differ</span>}</>;
  };
  const dims = ['length_m', 'width_m', 'height_m', 'diameter_m', 'span_m'].map((k) => fieldOf(ch, 'physical', k))
    .filter((f) => f && f.status !== 'unavailable').map((f) => `${f!.label.toLowerCase()} ${fmtValue(f!.values[0].value, f!.unit)}`);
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
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn btn--sm" aria-pressed={follow} onClick={() => setFollow(!follow)}><Icon name="target" />{follow ? 'Following' : 'Follow'}</button>
        <button className="btn btn--sm" onClick={onZoom} title="Follow the object and fly the camera to its model">Zoom to model</button>
        <button className="btn btn--sm" aria-pressed={showOrbit} onClick={() => setShowOrbit(!showOrbit)}>{showOrbit ? 'Hide orbit' : 'Show orbit'}</button>
        <button className="btn btn--sm" onClick={onCompare} disabled={compared}>{compared ? 'In comparison' : 'Compare'}</button>
        <Link className="btn btn--sm" to={`/objects/${o.norad_id}`}>Profile</Link>
      </div>

      <ModelInfo o={o} ch={ch} scale={scale} scaleMode={scaleMode} />

      <div>
        <div className="side-title">Physical and mission data</div>
        <dl className="kv">
          <dt>Classification</dt><dd>{o.object_type?.toLowerCase() ?? UNAVAILABLE}{o.ops_status_text ? `, ${o.ops_status_text.toLowerCase()}` : ''}</dd>
          <dt>Mass</dt><dd>{pv('physical', 'mass_kg')}</dd>
          <dt>Dimensions</dt><dd>{dims.length ? dims.join(', ') : <span className="faint">{UNAVAILABLE}</span>}</dd>
          <dt>Owner</dt><dd>{pv('mission', 'owner')}</dd>
          <dt>Mission</dt><dd>{pv('mission', 'mission')}</dd>
          <dt>Physical data source</dt><dd>{ch?.availability.discos === 'found' ? 'ESA DISCOS' : ch?.availability.discos === 'not-configured' ? 'ESA DISCOS not configured' : ch?.availability.discos === 'synthetic' ? 'none (synthetic object)' : 'none yet'}</dd>
        </dl>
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

interface ConjDetail extends ConjunctionEvent {
  details: { state_teme?: { r1: number[]; v1: number[]; r2: number[]; v2: number[] } };
  trajectories?: { t: string[]; primary_teme_km: (number[] | null[])[]; secondary_teme_km: (number[] | null[])[] };
}
const temeToScene = (pts: (number[] | null[])[] | undefined): [number, number, number][] =>
  (pts ?? []).filter((p): p is number[] => p[0] !== null).map(([x, y, z]) => [x / 1000, z / 1000, -y / 1000]);

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg-field">
      <div className="seg-field__label">{label}</div>
      <div className="seg" role="radiogroup" aria-label={label}>
        {options.map(([k, l]) => (
          <button key={k} role="radio" aria-checked={value === k} className="seg__opt" onClick={() => onChange(k)}>{l}</button>
        ))}
      </div>
    </div>
  );
}

const OUTLINE_LEGEND: Record<'category' | 'status', [string, string][]> = {
  category: CATEGORY_ORDER.map((k) => [CATEGORY[k].color, CATEGORY[k].label]),
  status: [[UI.success, 'Operational payload'], [UI.neutral, 'Non-operational, rocket body, debris'], ['#6E7A86', 'Status unknown']],
};

export default function OrbitalView() {
  const vc = useVisualCatalog();
  const prop = usePropagator(vc.data);
  const clock = useSimClock();
  const [params, setParams] = useSearchParams();
  const [hiddenCats, setHiddenCats] = useState<Set<string>>(new Set());
  const [regimes, setRegimes] = useState<Set<string>>(new Set(REGIME_ORDER));
  const [groupSel, setGroupSel] = useState<Set<string>>(new Set());
  const [shells, setShells] = useState(true);
  const [follow, setFollow] = useState(false);
  const [showOrbit, setShowOrbit] = useState(true);
  const [filter, setFilter] = useState('');
  const [compare, setCompare] = useState<number[]>([]);
  const [compareOrbits, setCompareOrbits] = useState<Record<number, [number, number, number][]>>({});
  const [renderMode, setRenderMode] = useState<'models' | 'points'>('models');
  const [scaleMode, setScaleMode] = useState<ScaleMode>('visibility');
  const [colorMode, setColorMode] = useState<ColorMode>('category');
  const [detail, setDetail] = useState<DetailLevel>('standard');
  const [zoomReq, setZoomReq] = useState(0);
  const [scale, setScale] = useState<ScaleInfo | null>(null);
  const selected = params.get('select') ? Number(params.get('select')) : null;
  const conjId = params.get('conjunction') ? Number(params.get('conjunction')) : null;
  const selIndex = selected !== null ? vc.indexOf.get(selected) ?? -1 : -1;
  const selDet = useApi<ObjectDetail>(['object', selected], selected ? `/objects/${selected}` : null);
  const orbit = useOrbit(showOrbit && !conjId ? selected : null, selDet.data?.period_min, clock.display);
  const conj = useApi<ConjDetail>(['conjunction', conjId], conjId ? `/conjunctions/${conjId}` : null);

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
  const groupCounts = useMemo(() => {
    const c: Record<string, number> = {};
    objs?.groups.forEach((gs) => gs.forEach((g) => { c[g] = (c[g] ?? 0) + 1; }));
    return Object.entries(c).sort((a, b) => b[1] - a[1]);
  }, [objs]);
  const term = filter.trim().toUpperCase();
  const visible = useCallback((i: number) => {
    if (!objs) return false;
    if (hiddenCats.has(objs.category[i])) return false;
    if (!regimes.has(objs.regime[i] ?? 'OTHER')) return false;
    if (groupSel.size && !objs.groups[i].some((g) => groupSel.has(g))) return false;
    if (term && !objs.name[i].toUpperCase().includes(term) && String(objs.norad[i]) !== term) return false;
    return true;
  }, [objs, hiddenCats, regimes, groupSel, term]);
  const nVisible = useMemo(() => (objs ? Array.from({ length: objs.norad.length }, (_, i) => i).filter(visible).length : 0), [objs, visible]);

  // Conjunction mode: both objects emphasised in the event colours, the rest dimmed, trajectories and TCA shown.
  const cd = conj.data;
  const emphasis = useMemo(() => {
    if (!cd || !vc.indexOf.size) return null;
    const ids = [cd.primary.norad_id, cd.secondary.norad_id].map((n) => vc.indexOf.get(n) ?? -1);
    const keep = ids.map((i, k) => [i, [PAIR.a, PAIR.b][k]] as const).filter(([i]) => i >= 0);
    return { indices: keep.map(([i]) => i), colors: keep.map(([, c]) => c) };
  }, [cd, vc.indexOf]);
  const tcaPoint = useMemo<[number, number, number] | undefined>(() => {
    const st = cd?.details.state_teme;
    if (!st) return undefined;
    const [a, b] = temeToScene([st.r1, st.r2]);
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  }, [cd]);
  const conjOrbits = useMemo(() => (cd ? [
    { points: temeToScene(cd.trajectories?.primary_teme_km), color: PAIR.a },
    { points: temeToScene(cd.trajectories?.secondary_teme_km), color: PAIR.b },
  ] : []), [cd]);
  const conjTimeSet = useRef<number | null>(null);
  useEffect(() => {
    if (cd && conjTimeSet.current !== cd.id) {
      conjTimeSet.current = cd.id;
      clock.setTime(new Date(cd.tca).getTime() - 40_000);
      clock.setSpeed(1);
    }
  }, [cd]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (i: number | null) => {
    const p = new URLSearchParams(params);
    if (i === null) { p.delete('select'); setFollow(false); } else p.set('select', String(objs!.norad[i]));
    setParams(p, { replace: true });
  };
  const exitConjunction = () => { const p = new URLSearchParams(params); p.delete('conjunction'); setParams(p, { replace: true }); };
  const toggle = (set: Set<string>, k: string, fn: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(k)) n.delete(k); else n.add(k);
    fn(n);
  };
  const onComparePoints = useCallback((n: number, p: [number, number, number][]) => setCompareOrbits((o) => ({ ...o, [n]: p })), []);
  const zoomToSelected = () => { setFollow(true); setZoomReq((z) => z + 1); };
  // inspection distance: a few times the drawn size (true size in scientific scale)
  const zoomDistance = scale ? Math.max(6e-6, Math.min(0.05, scale.trueM * 1e-6 * 3.2)) : 2e-4;

  const t = clock.display;
  const offsetH = (t - clock.anchor) / 3.6e6;
  const future = t > Date.now() + 60000;

  if (vc.isError) return <div className="page"><ErrorState error={vc.error} retry={() => vc.refetch()} /></div>;
  if (vc.data && vc.data.rows.length === 0) {
    return <div className="page"><Empty title="No objects to display" center action={<Link className="btn btn--primary" to="/sources">Load data</Link>}>Load catalogue or demonstration data first.</Empty></div>;
  }
  const legend = colorMode === 'none' ? null : OUTLINE_LEGEND[colorMode];

  return (
    <div className="page page--flush">
      <div className={`orbital ${selected ? '' : 'orbital--no-detail'}`}>
        <aside className="orbital__left" aria-label="Display, layers and filters">
          <div className="stack" style={{ gap: 10 }}>
            <div className="side-title">Display</div>
            <Segmented label="Objects" value={renderMode} onChange={setRenderMode} options={[['models', '3D models'], ['points', 'Points']]} />
            <Segmented label="Size" value={scaleMode} onChange={setScaleMode} options={[['visibility', 'Visibility'], ['scientific', 'Scientific']]} />
            <p className="faint" style={{ fontSize: 'var(--fs-12)', margin: 0 }}>
              {scaleMode === 'visibility'
                ? 'Objects are enlarged to stay visible; their positions are not changed.'
                : 'True physical size. At global zoom objects are far smaller than a pixel, so markers show where they are.'}
            </p>
            {renderMode === 'models' && <Segmented label="Outline" value={colorMode} onChange={setColorMode} options={[['category', 'Category'], ['status', 'Status'], ['none', 'None']]} />}
            {renderMode === 'models' && <Segmented label="Model detail" value={detail} onChange={setDetail} options={[['high', 'High'], ['standard', 'Standard'], ['low', 'Low']]} />}
          </div>
          <div>
            <div className="side-title">Object categories</div>
            <div className="layer-list">
              {CATEGORY_ORDER.filter((k) => counts[k]).map((k) => (
                <button key={k} className="layer" aria-pressed={!hiddenCats.has(k)} onClick={() => toggle(hiddenCats, k, setHiddenCats)}>
                  <span className="swatch" style={{ background: CATEGORY[k].color }} />
                  {CATEGORY[k].label}<span className="n">{fmtInt(counts[k])}</span>
                </button>
              ))}
            </div>
            {legend && renderMode === 'models' && colorMode === 'status' && (
              <ul className="legend-list">{legend.map(([c, l]) => <li key={l}><span className="swatch swatch--ring" style={{ borderColor: c }} />{l}</li>)}</ul>
            )}
            <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>
              {renderMode === 'models' ? 'The coloured outline marks the category; models keep their real surface colours.' : 'Point size also encodes category (payloads largest, debris smallest).'}
            </p>
          </div>
          {groupCounts.length > 0 && (
            <div>
              <div className="side-title">Constellations and groups</div>
              <div className="chips">
                {groupCounts.slice(0, 12).map(([g, n]) => (
                  <button key={g} className="chip" aria-pressed={groupSel.has(g)} onClick={() => toggle(groupSel, g, setGroupSel)}>{groupLabel(g)} <span className="n">{fmtInt(n)}</span></button>
                ))}
              </div>
              <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>{groupSel.size ? 'Showing members of the selected groups only.' : 'Select a group to show only its members.'}</p>
            </div>
          )}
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
            <input id="ov-filter" className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="e.g. STARLINK or 25544" />
          </div>
          <div className="faint" style={{ fontSize: 'var(--fs-12)' }}>
            Inertial (TEME) view: Earth rotates beneath the orbits. Positions are SGP4 predictions from each object's latest element set,
            computed in your browser for animation; analysis values come from the server. Attitude is nominal (Earth-pointing, arrays toward the Sun).
          </div>
        </aside>

        <div className="orbital__canvas">
          {objs ? (
            <EarthScene objs={objs} prop={prop} timeRef={clock.timeRef} visible={visible} selectedIndex={selIndex}
              onSelect={select} showShells={shells && !conjId} follow={follow}
              orbit={showOrbit && !conjId ? toScene(orbit.data) : undefined}
              orbits={conjId ? conjOrbits : compare.filter((n) => n !== selected).map((n, k) => ({ points: compareOrbits[n] ?? [], color: COMPARE_COLORS[(k + 1) % 3] }))}
              ringMarker={tcaPoint ? { pos: tcaPoint, label: 'TCA' } : undefined}
              focus={tcaPoint} focusDistance={1.25}
              renderMode={renderMode} scaleMode={scaleMode} colorMode={colorMode} detail={detail} emphasis={emphasis}
              onScale={setScale} zoomRequest={zoomReq} zoomDistance={zoomDistance} />
          ) : <Loading label="Loading catalogue…" />}
          <div className="canvas-overlay">
            <div className="overlay-card">
              <div><b style={{ color: 'var(--text-1)' }}>{fmtInt(nVisible)}</b> of {fmtInt(objs?.norad.length)} objects shown</div>
              <div>{vc.data?.data_mode === 'demo' ? 'Synthetic demonstration objects (generic models only)' : 'Catalogue element sets'}{prop.ready ? '' : ', preparing propagation…'}</div>
              {renderMode === 'models' && <div>{scaleMode === 'visibility' ? 'Visibility scale: sizes enlarged, positions exact' : 'Scientific scale: true sizes'}</div>}
            </div>
            {future && <div className="overlay-card" style={{ color: UI.warning }}>Future time: positions are model predictions, not observations.</div>}
            {cd && (
              <div className="overlay-card conj-card">
                <div className="row" style={{ justifyContent: 'space-between', gap: 10 }}>
                  <b style={{ color: 'var(--text-1)' }}>Close approach</b><TierBadge tier={cd.screening_tier as Tier} />
                </div>
                <div className="row" style={{ gap: 6 }}><span className="swatch" style={{ background: PAIR.a }} />{cd.primary.name ?? cd.primary.norad_id}</div>
                <div className="row" style={{ gap: 6 }}><span className="swatch" style={{ background: PAIR.b }} />{cd.secondary.name ?? cd.secondary.norad_id}</div>
                <div>TCA <span className="mono">{fmtUTC(cd.tca, true)}</span> UTC</div>
                <div>Miss distance <span className="mono">{fmtKm(cd.miss_distance_km)}</span> <span className="faint">(not a collision probability)</span></div>
                {emphasis && emphasis.indices.length < 2 && <div className="faint">One object is not in the displayed catalogue.</div>}
                <div className="row" style={{ gap: 8, marginTop: 4 }}>
                  <button className="btn btn--sm" onClick={() => { clock.setTime(new Date(cd.tca).getTime() - 40_000); clock.setPlaying(true); }}>Replay approach</button>
                  <Link className="btn btn--sm" to={`/conjunctions/${cd.id}`}>Event details</Link>
                  <button className="btn btn--sm btn--ghost" onClick={exitConjunction}>Exit</button>
                </div>
              </div>
            )}
          </div>
          {!conjId && compare.map((n) => <ComparedOrbit key={n} norad={n} simTime={clock.display} onPoints={onComparePoints} />)}
        </div>

        {selected && (
          <aside className="orbital__right" aria-label="Selected object">
            <SelectedPanel norad={selected} simTime={clock.display} follow={follow} setFollow={setFollow} showOrbit={showOrbit}
              setShowOrbit={setShowOrbit} compared={compare.includes(selected)}
              onCompare={() => setCompare((c) => (c.includes(selected) || c.length >= 3 ? c : [...c, selected]))}
              onClose={() => select(null)} onZoom={zoomToSelected} scale={scale && scale.index === selIndex ? scale : null} scaleMode={scaleMode} />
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
