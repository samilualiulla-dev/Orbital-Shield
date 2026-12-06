import { useMemo, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '@/api/hooks';
import type { ConjunctionEvent, ObjectSummary, Tier } from '@/api/types';
import { TimeSeriesChart } from '@/components/charts/Charts';
import { EarthScene, usePropagator } from '@/components/earth/EarthScene';
import { CategoryDot, QualityBadges, TierBadge } from '@/components/ui/Badges';
import { Icon } from '@/components/ui/Icon';
import { Metric, PageHead, Panel, Provenance } from '@/components/ui/Panel';
import { ErrorState, Loading } from '@/components/ui/States';
import { PAIR, TIER } from '@/lib/colors';
import { fmtKm, fmtNum, fmtPc, fmtRelative, fmtUTC, fmtSpeed } from '@/lib/format';

interface Detail extends ConjunctionEvent {
  details: { state_teme?: { r1: number[]; v1: number[]; r2: number[]; v2: number[] }; propagation_span_days?: { primary: number; secondary: number };
    pc?: { pc: number; sigma_major_km: number; sigma_minor_km: number; hbr_km: number; method: string; assumptions: string[]; miss_2d_km: number[];
      covariance_primary?: { k_km_per_day: number[]; samples: number }; covariance_secondary?: { k_km_per_day: number[]; samples: number } };
    cdm?: { originator: string; message_id: string; reported_pc: number | null; reported_method: string | null; hbr_m: number } };
  pc_context: { hbr_m: number; pc_max: number; note: string };
  objects: Record<'primary' | 'secondary', { summary: ObjectSummary | null; quality: { labels: string[]; reasons: Record<string, string> } | null }>;
  relative_distance?: { t: string[]; distance_km: (number | null)[] };
  trajectories?: { t: string[]; primary_teme_km: (number[] | null[])[]; secondary_teme_km: (number[] | null[])[] };
}

const toScene = (pts: (number[] | null[])[] | undefined): [number, number, number][] =>
  (pts ?? []).filter((p): p is number[] => p[0] !== null).map(([x, y, z]) => [x / 1000, z / 1000, -y / 1000]);

function Geometry({ d }: { d: Detail }) {
  const timeRef = useRef(new Date(d.tca).getTime());
  const prop = usePropagator(undefined);
  const orbits = useMemo(() => [
    { points: toScene(d.trajectories?.primary_teme_km), color: PAIR.a },
    { points: toScene(d.trajectories?.secondary_teme_km), color: PAIR.b },
  ], [d]);
  const st = d.details.state_teme;
  const p1 = st ? toScene([st.r1])[0] : undefined;
  const p2 = st ? toScene([st.r2])[0] : undefined;
  const markers = p1 && p2 ? [{ pos: p1, color: PAIR.a }, { pos: p2, color: PAIR.b }] : undefined;
  return (
    <div style={{ position: 'relative', height: 360 }}>
      <EarthScene objs={null} prop={prop} timeRef={timeRef} visible={() => false} selectedIndex={-1} onSelect={() => {}} showShells={false}
        orbits={orbits} markers={markers} focus={p1} compact />
      <div className="canvas-overlay">
        <div className="overlay-card">
          <div className="row" style={{ gap: 6 }}><span className="swatch" style={{ background: PAIR.a }} />{d.primary.name ?? d.primary.norad_id}</div>
          <div className="row" style={{ gap: 6 }}><span className="swatch" style={{ background: PAIR.b }} />{d.secondary.name ?? d.secondary.norad_id}</div>
          <div>Half an orbit either side of TCA; dots mark both objects at TCA. Drag to rotate, scroll to zoom.</div>
        </div>
      </div>
    </div>
  );
}

function RicBar({ ric }: { ric: Detail['ric_km'] }) {
  if (ric.radial === null || ric.in_track === null || ric.cross_track === null) {
    return <p className="muted">Unavailable: the source provided no state vectors for this event.</p>;
  }
  const max = Math.max(0.001, Math.abs(ric.radial), Math.abs(ric.in_track), Math.abs(ric.cross_track));
  const rows: [string, number][] = [['Radial', ric.radial], ['In-track', ric.in_track], ['Cross-track', ric.cross_track]];
  return (
    <div className="stack" style={{ gap: 8 }}>
      {rows.map(([k, v]) => (
        <div key={k} className="bar-row" style={{ gridTemplateColumns: '90px 1fr 80px' }}>
          <span className="muted">{k}</span>
          <div style={{ position: 'relative', height: 10, background: 'var(--bg-0)', borderRadius: 2 }}>
            <div style={{ position: 'absolute', left: '50%', top: -2, bottom: -2, width: 1, background: 'var(--line-strong)' }} />
            <div style={{ position: 'absolute', top: 0, bottom: 0, background: 'var(--accent)', borderRadius: 2,
              left: v >= 0 ? '50%' : `${50 - (Math.abs(v) / max) * 50}%`, width: `${(Math.abs(v) / max) * 50}%` }} />
          </div>
          <span style={{ textAlign: 'right' }}>{v >= 0 ? '+' : '−'}{fmtKm(Math.abs(v))}</span>
        </div>
      ))}
      <p className="faint" style={{ fontSize: 'var(--fs-12)' }}>Position of object B relative to object A at TCA, in A's radial / in-track / cross-track frame.</p>
    </div>
  );
}

export default function ConjunctionDetail() {
  const { id } = useParams();
  const q = useApi<Detail>(['conjunction', id], `/conjunctions/${id}`);
  if (q.isLoading) return <div className="page"><Loading /></div>;
  if (q.isError) return <div className="page"><ErrorState error={q.error} retry={() => q.refetch()} /></div>;
  const d = q.data!;
  const tier = d.screening_tier as Tier;
  const series = (d.relative_distance?.t ?? []).map((t, i) => ({ t, d: d.relative_distance!.distance_km[i] }));
  const spans = d.details.propagation_span_days;
  const pc = d.details.pc;
  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 8 }}><Link to="/conjunctions" className="muted">← All close approaches</Link></div>
      <PageHead title={`${d.primary.name ?? d.primary.norad_id}  ×  ${d.secondary.name ?? d.secondary.norad_id}`}
        desc={<>Close approach #{d.id}, TCA {fmtUTC(d.tca, true)} UTC ({fmtRelative(d.tca)}). {d.origin === 'cdm-upload' ? 'Imported from a CDM.' : d.origin === 'cdm-public' ? 'Reported in a Space-Track public CDM; geometry from SGP4 at the reported TCA.' : 'Predicted by SGP4 propagation of catalogue element sets.'}</>}
        actions={<>
          <TierBadge tier={tier} />
          <Link className="btn" to={`/ai?event=${d.id}`}><Icon name="ai" /> Explain with AI Analyst</Link>
          <Link className="btn" to={`/orbital-view?conjunction=${d.id}`}><Icon name="globe" /> Show in Orbital View</Link>
        </>} />

      <Panel flush>
        <div className="metrics">
          <Metric label="Time of closest approach" value={`${fmtUTC(d.tca, true).slice(11)} UTC`} note={`${fmtUTC(d.tca).slice(0, 10)}, ${fmtRelative(d.tca)}`} />
          <Metric label="Minimum separation" value={fmtKm(d.miss_distance_km)} note="miss distance at TCA" />
          <Metric label="Relative velocity" value={fmtSpeed(d.relative_speed_km_s, 3)} />
          <Metric label="Screening tier" value={<span style={{ color: TIER[tier].color }}>{tier}</span>} note={TIER[tier].desc} />
          <Metric label="Probability of collision" value={d.pc_status === 'unavailable' ? <span className="muted" style={{ fontSize: 'var(--fs-16)' }}>unavailable</span> : fmtPc(d.pc)}
            note={d.pc_status === 'experimental' ? 'experimental estimate' : d.pc_status === 'computed' ? 'from CDM covariance' : d.pc_status === 'reported' ? 'as reported in CDM' : 'insufficient uncertainty data'} />
          <Metric label="Data confidence" value={d.data_confidence} note={spans ? `elements ${fmtNum(spans.primary, 1)} d and ${fmtNum(spans.secondary, 1)} d old at TCA` : undefined} />
        </div>
      </Panel>

      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <Panel title="Separation around TCA" sub="SGP4-predicted distance in km, ±20 minutes around TCA, 5 s sampling">
          {series.length ? <TimeSeriesChart data={series} series={[{ key: 'd', label: 'Separation' }]} unit="km" height={260}
            markers={[{ t: d.tca, label: 'TCA', color: TIER[tier].color }]} yDomain={[0, 'auto']} /> : <p className="muted">Trajectory data not available for imported CDM events.</p>}
        </Panel>
        <Panel title="Encounter geometry">
          {d.trajectories ? <Geometry d={d} /> : <p className="muted">Trajectories are available for screening events.</p>}
        </Panel>
        <Panel title="Relative position at TCA"><RicBar ric={d.ric_km} />
          <div style={{ marginTop: 12 }} className="callout">Why {tier}: {d.tier_reason}. Tiers are configurable distance thresholds — they describe how much further analysis the geometry warrants, not the chance of collision.</div>
        </Panel>
        <Panel title="Probability of collision">
          {d.pc_status === 'unavailable' ? (
            <div className="stack" style={{ gap: 10 }}>
              <div className="callout callout--info"><strong>Probability of Collision unavailable — insufficient uncertainty data.</strong> Public element sets carry no covariance, and Pc cannot be derived from miss distance alone.</div>
              <p className="muted" style={{ fontSize: 'var(--fs-13)' }}>
                For context only: across all possible covariance sizes the largest Pc this geometry could have is {fmtPc(d.pc_context.pc_max)} (hard-body radius {d.pc_context.hbr_m} m). {d.pc_context.note}
              </p>
            </div>
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {d.pc_status === 'experimental' && <div className="callout callout--warning"><strong>Experimental estimate.</strong> {d.pc_note}</div>}
              {d.pc_status === 'reported' && <div className="callout">{d.pc_note}</div>}
              <dl className="kv">
                <dt>Pc</dt><dd><b>{fmtPc(d.pc)}</b></dd>
                {pc && <><dt>Method</dt><dd>{pc.method}</dd>
                  <dt>Combined σ in encounter plane</dt><dd>{fmtKm(pc.sigma_major_km)} × {fmtKm(pc.sigma_minor_km)}</dd>
                  <dt>Hard-body radius</dt><dd>{(pc.hbr_km * 1000).toFixed(0)} m</dd></>}
                {pc?.covariance_primary && <><dt>Covariance basis</dt><dd>TLE-consistency residuals: {pc.covariance_primary.samples} and {pc.covariance_secondary?.samples} samples; in-track growth {fmtNum(pc.covariance_primary.k_km_per_day[1], 2)} / {fmtNum(pc.covariance_secondary?.k_km_per_day[1], 2)} km/day</dd></>}
                {d.details.cdm && <><dt>CDM originator</dt><dd>{d.details.cdm.originator} ({d.details.cdm.message_id})</dd>
                  <dt>Reported Pc</dt><dd>{d.details.cdm.reported_pc !== null ? fmtPc(d.details.cdm.reported_pc) : '—'} {d.details.cdm.reported_method ?? ''}</dd></>}
              </dl>
              {pc?.assumptions && <ul className="faint" style={{ fontSize: 'var(--fs-12)', paddingLeft: 18, margin: 0 }}>{pc.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>}
            </div>
          )}
        </Panel>
        {(['primary', 'secondary'] as const).map((role) => {
          const o = d.objects[role];
          const ev = d[role];
          return (
            <Panel key={role} title={`${role === 'primary' ? 'Object A' : 'Object B'}: ${ev.name ?? ev.norad_id}`}
              actions={<Link className="btn btn--sm" to={`/objects/${ev.norad_id}`}>Profile</Link>}>
              {o.summary ? (
                <div className="stack" style={{ gap: 8 }}>
                  <div className="row"><CategoryDot category={o.summary.category} /><span className="badge">{o.summary.regime}</span></div>
                  {o.quality && <QualityBadges labels={o.quality.labels} reasons={o.quality.reasons} />}
                  <dl className="kv">
                    <dt>NORAD / designator</dt><dd className="mono">{o.summary.norad_id} / {o.summary.intl_designator ?? '—'}</dd>
                    <dt>Perigee × apogee</dt><dd>{fmtNum(o.summary.perigee_km, 0)} × {fmtNum(o.summary.apogee_km, 0)} km, {fmtNum(o.summary.inclination, 2)}°</dd>
                    <dt>Element set used</dt><dd>{fmtUTC(d.element_epochs[role])} UTC {spans && <span className="faint">({fmtNum(spans[role], 2)} d before TCA)</span>}</dd>
                  </dl>
                </div>
              ) : <p className="muted">Object {ev.norad_id} is not in the catalogue database.</p>}
            </Panel>
          );
        })}
      </div>
      <Panel className="" title="Partner risk assessment">
        {d.partner_risk ? (
          <dl className="kv">
            <dt>Risk class</dt><dd><strong>{d.partner_risk.risk_class}</strong> (score {d.partner_risk.risk_score})</dd>
            <dt>Explanation</dt><dd>{d.partner_risk.explanation}</dd>
            <dt>Source</dt><dd className="muted">{d.partner_risk.model ?? 'partner model'}{d.partner_risk.assessed_at ? `, assessed ${fmtUTC(d.partner_risk.assessed_at)} UTC` : ''}. Produced by the partner AI model, not by OrbitalShield Core.</dd>
          </dl>
        ) : (
          <p className="muted">The AI/ML risk model is not connected. Risk score, class and explanation are produced only by that model — OrbitalShield Core never generates them.</p>
        )}
      </Panel>
      <div style={{ marginTop: 12 }}>
        <Provenance items={[['Analysis', `${fmtUTC(d.analysis_time)} UTC`], ['Model', 'SGP4 (WGS-72), TEME frame, Brent TCA refinement'], ['Source', d.origin === 'cdm-upload' ? 'CCSDS CDM import' : `screening run #${d.run_id}`]]} />
      </div>
    </div>
  );
}
