import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Area, CartesianGrid, ComposedChart, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Scatter,
  ScatterChart, Tooltip, XAxis, YAxis, ZAxis,
} from 'recharts';
import { fmtUTC } from '@/lib/format';
import { CHART, SERIES, UI } from '@/lib/colors';

/** Sequential single-hue ramp (steel blue): low values recede toward the surface. */
const HEAT_STOPS = [[30, 46, 61], [44, 72, 98], [70, 108, 140], [112, 152, 184], [186, 207, 224]];
const AXIS = { stroke: UI.border, tick: { fill: CHART.axis, fontSize: 11, fontFamily: 'IBM Plex Mono, monospace' }, tickLine: false };
const GRID = { stroke: CHART.grid, strokeDasharray: '0', vertical: false };

export interface Series { key: string; label: string; color?: string; dashed?: boolean }

function Legend({ series, hidden, toggle }: { series: Series[]; hidden: Set<string>; toggle: (k: string) => void }) {
  if (series.length < 2) return null;
  return (
    <div className="legend">
      {series.map((s, i) => (
        <button key={s.key} aria-pressed={!hidden.has(s.key)} onClick={() => toggle(s.key)}>
          <span className="swatch" style={{ background: s.color ?? SERIES[i], borderRadius: 2, height: 3, width: 14 }} />
          {s.label}
        </button>
      ))}
    </div>
  );
}

function useHidden() {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setHidden((h) => {
    const n = new Set(h);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });
  return { hidden, toggle };
}

const timeTick = (v: number) => {
  const s = fmtUTC(new Date(v).toISOString());
  return s.slice(5, 16);
};

function TimeTooltip({ active, payload, label, unit, digits = 3 }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="tooltip">
      <div className="tooltip__title">{fmtUTC(new Date(label).toISOString(), true)} UTC</div>
      {payload.filter((p: any) => p.value !== null && p.value !== undefined).map((p: any) => (
        <div key={p.dataKey} className="tooltip__row">
          <span className="row" style={{ gap: 6 }}><span className="swatch" style={{ background: p.color }} />{p.name}</span>
          <b>{typeof p.value === 'number' ? p.value.toFixed(digits) : p.value}{unit ? ` ${unit}` : ''}</b>
        </div>
      ))}
    </div>
  );
}

/** Tick labels with just enough decimals to keep neighbouring ticks distinct. */
export function tickFormatterFor(values: number[]) {
  if (!values.length) return (v: number) => String(v);
  const lo = Math.min(...values), hi = Math.max(...values);
  const step = (hi - lo) / 4 || Math.abs(hi) / 10 || 1;
  const decimals = Math.min(8, Math.max(0, 1 - Math.floor(Math.log10(step))));
  return (v: number) => (Math.abs(v) >= 1e5 ? v.toExponential(2) : String(Number(v.toFixed(decimals))));
}

/** Line chart over UTC time. data: rows with `t` (ISO) and series keys. */
export function TimeSeriesChart({ data, series, height = 220, unit, digits = 3, markers, shadeFrom, yDomain, xRefLabel }: {
  data: Record<string, any>[]; series: Series[]; height?: number; unit?: string; digits?: number;
  markers?: { t: string; label: string; color?: string }[]; shadeFrom?: string; yDomain?: [any, any]; xRefLabel?: string;
}) {
  const { hidden, toggle } = useHidden();
  const rows = useMemo(() => data.map((d) => ({ ...d, _x: new Date(d.t).getTime() })), [data]);
  const last = rows.length ? rows[rows.length - 1]._x : 0;
  const yTick = useMemo(() => {
    const vals = rows.flatMap((r) => series.map((s) => (r as Record<string, unknown>)[s.key])).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return tickFormatterFor(vals);
  }, [rows, series]);
  return (
    <div className="chart">
      <Legend series={series} hidden={hidden} toggle={toggle} />
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={rows} margin={{ top: 6, right: 24, bottom: 0, left: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="_x" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={timeTick} {...AXIS} minTickGap={40} />
          <YAxis {...AXIS} width={64} domain={yDomain ?? ['auto', 'auto']} tickFormatter={yTick} />
          <Tooltip content={<TimeTooltip unit={unit} digits={digits} />} cursor={{ stroke: CHART.cursor, strokeWidth: 1, strokeDasharray: '2 3' }} isAnimationActive={false} />
          {shadeFrom && <ReferenceArea x1={new Date(shadeFrom).getTime()} x2={last} fill={CHART.band} fillOpacity={0.06} />}
          {markers?.map((m) => (
            <ReferenceLine key={m.t + m.label} x={new Date(m.t).getTime()} stroke={m.color ?? CHART.marker} strokeDasharray="3 3"
              label={{ value: m.label, fill: m.color ?? CHART.marker, fontSize: 11, position: 'insideTopRight' }} />
          ))}
          {xRefLabel && null}
          {series.map((s, i) => !hidden.has(s.key) && (
            <Line key={s.key} dataKey={s.key} name={s.label} stroke={s.color ?? SERIES[i]} strokeWidth={1.6} dot={false}
              strokeDasharray={s.dashed ? '5 4' : undefined} connectNulls={false} isAnimationActive={false} activeDot={{ r: 3.5, strokeWidth: 2, stroke: CHART.pointStroke }} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Line chart over a numeric x axis (e.g. altitude). */
export function NumericLineChart({ data, x, series, height = 240, xLabel, yLabel, logY, digits = 3 }: {
  data: Record<string, any>[]; x: string; series: Series[]; height?: number; xLabel?: string; yLabel?: string; logY?: boolean; digits?: number;
}) {
  const { hidden, toggle } = useHidden();
  return (
    <div className="chart">
      <Legend series={series} hidden={hidden} toggle={toggle} />
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={data} margin={{ top: 6, right: 12, bottom: xLabel ? 14 : 0, left: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey={x} type="number" domain={['dataMin', 'dataMax']} {...AXIS}
            label={xLabel ? { value: xLabel, position: 'insideBottom', offset: -8, fill: CHART.axis, fontSize: 11 } : undefined} />
          <YAxis {...AXIS} width={70} scale={logY ? 'log' : 'auto'} domain={logY ? ['auto', 'auto'] : [0, 'auto']} allowDataOverflow={logY}
            tickFormatter={(v) => (v === 0 ? '0' : Math.abs(v) < 0.01 ? v.toExponential(0) : Number(v.toPrecision(3)).toString())}
            label={yLabel ? { value: yLabel, angle: -90, position: 'insideLeft', fill: CHART.axis, fontSize: 11, dy: 40 } : undefined} />
          <Tooltip isAnimationActive={false} cursor={{ stroke: CHART.cursor, strokeDasharray: '2 3' }} content={({ active, payload, label }: any) => active && payload?.length ? (
            <div className="tooltip">
              <div className="tooltip__title">{xLabel ?? x}: {Number(label).toFixed(0)}</div>
              {payload.map((p: any) => (
                <div key={p.dataKey} className="tooltip__row"><span className="row" style={{ gap: 6 }}><span className="swatch" style={{ background: p.color }} />{p.name}</span>
                  <b>{typeof p.value === 'number' ? (Math.abs(p.value) < 0.01 && p.value !== 0 ? p.value.toExponential(2) : p.value.toFixed(digits)) : '—'}</b></div>
              ))}
            </div>) : null} />
          {series.map((s, i) => !hidden.has(s.key) && (
            <Line key={s.key} dataKey={s.key} name={s.label} stroke={s.color ?? SERIES[i]} strokeWidth={1.6} dot={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Time series with a translucent band (e.g. trend ± noise). */
export function BandChart({ data, height = 200, unit, color = SERIES[0] }: { data: { t: string; v: number | null; lo?: number; hi?: number }[]; height?: number; unit?: string; color?: string }) {
  const rows = data.map((d) => ({ ...d, _x: new Date(d.t).getTime(), band: d.lo !== undefined ? [d.lo, d.hi] : undefined }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={rows} margin={{ top: 6, right: 24, bottom: 0, left: 0 }}>
        <CartesianGrid {...GRID} />
        <XAxis dataKey="_x" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={timeTick} {...AXIS} minTickGap={40} />
        <YAxis {...AXIS} width={64} domain={['auto', 'auto']} />
        <Tooltip content={<TimeTooltip unit={unit} />} isAnimationActive={false} />
        <Area dataKey="band" stroke="none" fill={color} fillOpacity={0.12} isAnimationActive={false} />
        <Line dataKey="v" stroke={color} strokeWidth={1.6} dot={{ r: 2.5, fill: color, strokeWidth: 0 }} isAnimationActive={false} name="value" />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function ScatterPlot({ groups, x, y, xLabel, yLabel, height = 280 }: {
  groups: { label: string; color: string; points: { x: number; y: number; name?: string; id?: number }[] }[];
  x: string; y: string; xLabel: string; yLabel: string; height?: number;
}) {
  return (
    <div className="chart">
      {groups.length > 1 && (
        <div className="legend">{groups.map((g) => <span key={g.label}><span className="swatch" style={{ background: g.color }} />{g.label}</span>)}</div>
      )}
      <ResponsiveContainer width="100%" height={height}>
        <ScatterChart margin={{ top: 6, right: 12, bottom: 16, left: 0 }}>
          <CartesianGrid {...GRID} vertical />
          <XAxis dataKey="x" type="number" name={x} {...AXIS} domain={['auto', 'auto']}
            label={{ value: xLabel, position: 'insideBottom', offset: -10, fill: CHART.axis, fontSize: 11 }} />
          <YAxis dataKey="y" type="number" name={y} {...AXIS} width={64} domain={['auto', 'auto']}
            label={{ value: yLabel, angle: -90, position: 'insideLeft', fill: CHART.axis, fontSize: 11, dy: 40 }} />
          <ZAxis range={[28, 28]} />
          <Tooltip isAnimationActive={false} content={({ active, payload }: any) => active && payload?.length ? (
            <div className="tooltip">
              <div className="tooltip__title">{payload[0].payload.name ?? ''}</div>
              <div>{xLabel}: <b>{payload[0].payload.x.toFixed(2)}</b></div>
              <div>{yLabel}: <b>{payload[0].payload.y.toFixed(2)}</b></div>
            </div>) : null} />
          {groups.map((g) => <Scatter key={g.label} data={g.points} fill={g.color} fillOpacity={0.85} stroke={CHART.pointStroke} strokeWidth={1} isAnimationActive={false} />)}
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Horizontal bars with direct labels. */
export function BarList({ items, total, format = (v: number) => v.toLocaleString('en-US') }: {
  items: { label: ReactNode; value: number; color: string; key: string }[]; total?: number; format?: (v: number) => string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="bars">
      {items.map((i) => (
        <div key={i.key} className="bar-row" title={`${i.value}`}>
          <span className="row nowrap" style={{ gap: 6 }}><span className="swatch" style={{ background: i.color }} />{i.label}</span>
          <div className="bar-row__track"><div className="bar-row__fill" style={{ width: `${(i.value / max) * 100}%`, background: i.color }} /></div>
          <span className="r muted" style={{ textAlign: 'right' }}>{format(i.value)}{total ? <span className="faint">  {Math.round((i.value / total) * 100)}%</span> : null}</span>
        </div>
      ))}
    </div>
  );
}

export function StackBar({ parts }: { parts: { key: string; value: number; color: string; label: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  return (
    <div>
      <div className="stackbar" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
        {parts.filter((p) => p.value > 0).map((p) => <div key={p.key} title={`${p.label}: ${p.value}`} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />)}
      </div>
      <div className="legend" style={{ marginTop: 8 }}>
        {parts.map((p) => <span key={p.key}><span className="swatch" style={{ background: p.color }} />{p.label} <b style={{ color: 'var(--text-1)' }}>{p.value.toLocaleString('en-US')}</b></span>)}
      </div>
    </div>
  );
}

function useWidth<T extends HTMLElement>(): [RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Heatmap (rows × cols) rendered as SVG with a single-hue sequential ramp. */
export function Heatmap({ counts, xEdges, yEdges, xLabel, yLabel, height = 320, onCell }: {
  counts: number[][]; xEdges: number[]; yEdges: number[]; xLabel: string; yLabel: string; height?: number;
  onCell?: (i: number, j: number) => void;
}) {
  const [hover, setHover] = useState<{ i: number; j: number } | null>(null);
  const [ref, W] = useWidth<HTMLDivElement>();
  const ny = counts.length;
  const nx = counts[0]?.length ?? 0;
  const max = Math.max(1e-9, ...counts.flat());
  const H = height;
  const m = { l: 56, r: 8, t: 8, b: 34 };
  const cw = (W - m.l - m.r) / nx;
  const ch = (H - m.t - m.b) / ny;
  // dark-mode sequential: low magnitude recedes toward the surface, high is brightest
  const ramp = (v: number) => {
    if (v <= 0) return 'transparent';
    const t = Math.pow(v / max, 0.45);
    const stops = HEAT_STOPS;
    const p = t * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(p));
    const f = p - k;
    const c = stops[k].map((a, i) => Math.round(a + (stops[k + 1][i] - a) * f));
    return `rgb(${c.join(',')})`;
  };
  const xt = xEdges.filter((_, i) => i % Math.max(1, Math.round(nx / 8)) === 0);
  const yt = yEdges.filter((_, i) => i % Math.max(1, Math.round(ny / 6)) === 0);
  return (
    <div className="chart" style={{ position: 'relative' }} ref={ref}>
      <svg width={W} height={H} role="img" aria-label={`Heatmap of ${yLabel} versus ${xLabel}`} style={{ display: 'block' }}>
        {counts.map((row, j) => row.map((v, i) => (
          <rect key={`${i}-${j}`} x={m.l + i * cw} y={H - m.b - (j + 1) * ch} width={Math.max(0, cw - 1)} height={Math.max(0, ch - 1)}
            fill={ramp(v)} onMouseEnter={() => setHover({ i, j })} onMouseLeave={() => setHover(null)}
            onClick={onCell ? () => onCell(i, j) : undefined} style={{ cursor: onCell ? 'pointer' : undefined }} />
        )))}
        {xt.map((v) => {
          const i = xEdges.indexOf(v);
          return <text key={`x${v}`} x={m.l + i * cw} y={H - m.b + 14} fill={CHART.axis} fontSize={11} textAnchor="middle">{v}</text>;
        })}
        {yt.map((v) => {
          const j = yEdges.indexOf(v);
          return <text key={`y${v}`} x={m.l - 6} y={H - m.b - j * ch + 4} fill={CHART.axis} fontSize={11} textAnchor="end">{v}</text>;
        })}
        <text x={m.l + (W - m.l - m.r) / 2} y={H - 4} fill={CHART.axis} fontSize={11} textAnchor="middle">{xLabel}</text>
        <text x={12} y={m.t + (H - m.t - m.b) / 2} fill={CHART.axis} fontSize={11} textAnchor="middle" transform={`rotate(-90 12 ${m.t + (H - m.t - m.b) / 2})`}>{yLabel}</text>
        {hover && <rect x={m.l + hover.i * cw} y={H - m.b - (hover.j + 1) * ch} width={cw - 1} height={ch - 1} fill="none" stroke={UI.text1} />}
      </svg>
      {hover && (
        <div className="tooltip" style={{ position: 'absolute', right: 8, top: 8 }}>
          {xLabel} {xEdges[hover.i]}–{xEdges[hover.i + 1]} · {yLabel} {yEdges[hover.j]}–{yEdges[hover.j + 1]}
          <div><b>{counts[hover.j][hover.i].toFixed(1)}</b> objects (time-weighted)</div>
        </div>
      )}
      <div className="legend" style={{ marginTop: 4 }}>
        <span>0</span>
        <span style={{ width: 120, height: 8, background: `linear-gradient(90deg,${HEAT_STOPS.map((c) => `rgb(${c.join(',')})`).join(',')})`, borderRadius: 2 }} />
        <span>{max.toFixed(0)} objects per cell</span>
      </div>
    </div>
  );
}

/** Horizontal time ranges (e.g. re-entry windows) with a nominal marker and a "now" line. */

export function RangeTimeline({ rows, onRow, selected }: {
  rows: { key: number; label: string; start: string; end: string; nominal: string }[];
  onRow?: (k: number) => void; selected?: number | null;
}) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const now = Date.now();
  if (!rows.length) return <div ref={ref} />;
  const t0 = Math.min(now, ...rows.map((r) => new Date(r.start).getTime()));
  const t1 = Math.max(...rows.map((r) => new Date(r.end).getTime()));
  const L = 160;
  const R = 16;
  const rowH = 24;
  const H = rows.length * rowH + 30;
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const ticks = Array.from({ length: 6 }, (_, i) => t0 + ((t1 - t0) * i) / 5);
  return (
    <div ref={ref} className="chart">
      <svg width={W} height={H} role="img" aria-label="Re-entry windows" style={{ display: 'block' }}>
        {ticks.map((t, i) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={0} y2={H - 20} stroke={CHART.grid} />
            <text x={x(t)} y={H - 6} fill={CHART.axis} fontSize={11} textAnchor={i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}>
              {fmtUTC(new Date(t).toISOString()).slice(5, 10)}
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = i * rowH + 4;
          const a = x(new Date(r.start).getTime());
          const b = x(new Date(r.end).getTime());
          const n = x(new Date(r.nominal).getTime());
          return (
            <g key={r.key} onClick={onRow ? () => onRow(r.key) : undefined} style={{ cursor: onRow ? 'pointer' : undefined }}>
              <rect x={0} y={y} width={W} height={rowH - 2} rx={4} fill={selected === r.key ? UI.selected : 'transparent'} />
              <text x={8} y={y + 15} fill={UI.text1} fontSize={12}>{r.label}</text>
              <rect x={a} y={y + 6} width={Math.max(4, b - a)} height={10} rx={4} fill={UI.serious} fillOpacity={0.22} stroke={UI.serious} strokeOpacity={0.65} />
              <line x1={n} x2={n} y1={y + 3} y2={y + 19} stroke={UI.serious} strokeWidth={2} />
            </g>
          );
        })}
        <line x1={x(now)} x2={x(now)} y1={0} y2={H - 20} stroke={UI.accent} strokeDasharray="3 3" />
        <text x={x(now) - 4} y={H - 24} fill={UI.accent} fontSize={11} textAnchor="end">now</text>
      </svg>
    </div>
  );
}
