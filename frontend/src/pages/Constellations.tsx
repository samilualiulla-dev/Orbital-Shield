import { Link, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '@/api/hooks';
import type { ObjectSummary } from '@/api/types';
import { BarList, ScatterPlot } from '@/components/charts/Charts';
import { QualityBadges } from '@/components/ui/Badges';
import { DataTable } from '@/components/ui/DataTable';
import { Icon } from '@/components/ui/Icon';
import { PageHead, Panel, Readout } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { CAT, REGIME_COLOR } from '@/lib/colors';
import { fmtInt, fmtNum, fmtRelative } from '@/lib/format';

interface Item { key: string; name: string; operator: string; service: string; members: number; by_method: Record<string, number> }
interface Detail {
  key: string; info: { name: string; operator?: string; service?: string };
  stats: { members: number; assignment_methods: Record<string, number>; by_regime: Record<string, number>;
    altitude_km: { min: number; median: number; max: number } | null; shells: { inclination_deg: number; altitude_km: number; count: number }[] };
  membership_history: { first_seen_by_day: Record<string, number>; no_longer_listed: number[]; note: string };
  members: ObjectSummary[];
}

const METHOD_LABEL: Record<string, string> = { 'source-group': 'source group list', 'name-pattern': 'inferred from name', synthetic: 'synthetic demo' };

function List() {
  const q = useApi<Item[]>(['constellations'], '/constellations');
  const nav = useNavigate();
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} />;
  if (!q.data?.length) return <Panel><Empty title="No constellation memberships yet">Memberships are recorded when CelesTrak group lists (starlink, oneweb, gps-ops, galileo, glo-ops, beidou) are downloaded.</Empty></Panel>;
  return (
    <div className="grid grid-3">
      {q.data.map((c) => (
        <button key={c.key} className="panel card-link" onClick={() => nav(`/constellations/${c.key}`)}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 className="panel__title" style={{ fontSize: 'var(--fs-16)' }}>{c.name}</h2>
            <span className="faint"><Icon name="arrow" size={15} /></span>
          </div>
          <div className="faint" style={{ fontSize: 'var(--fs-13)' }}>{[c.operator, c.service].filter((x) => x && x !== '—').join(', ')}</div>
          <div className="stat__value" style={{ marginTop: 12 }}>{fmtInt(c.members)}<small>members</small></div>
          <div className="row" style={{ marginTop: 8 }}>
            {Object.entries(c.by_method).map(([m, n]) => <span key={m} className={`badge ${m === 'name-pattern' ? 'badge--warning' : ''}`}>{fmtInt(n)} {METHOD_LABEL[m] ?? m}</span>)}
          </div>
        </button>
      ))}
    </div>
  );
}

function DetailView({ k }: { k: string }) {
  const q = useApi<Detail>(['constellation', k], `/constellations/${k}`);
  const nav = useNavigate();
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} />;
  const d = q.data!;
  const pts = d.members.filter((m) => m.apogee_km !== null).map((m) => ({ x: ((m.apogee_km ?? 0) + (m.perigee_km ?? 0)) / 2, y: m.inclination ?? 0, name: m.name ?? String(m.norad_id) }));
  return (
    <div className="stack">
      <div className="row"><Link to="/constellations" className="muted">← All constellations</Link></div>
      <div className="grid const-top">
        <div className="readout readout--stack">
          <Readout label="Members" value={fmtInt(d.stats.members)} />
          <Readout label="Median altitude" value={<>{d.stats.altitude_km ? fmtInt(d.stats.altitude_km.median) : '—'}<small>km</small></>}
            note={d.stats.altitude_km ? `range ${fmtInt(d.stats.altitude_km.min)}–${fmtInt(d.stats.altitude_km.max)} km` : undefined} />
        </div>
        <Panel title="How membership was assigned">
          <div className="stack" style={{ gap: 4 }}>{Object.entries(d.stats.assignment_methods).map(([m, n]) => <div key={m}>{fmtInt(n)} {METHOD_LABEL[m] ?? m}</div>)}</div>
          {d.stats.assignment_methods['name-pattern'] && <p className="faint" style={{ fontSize: 'var(--fs-12)', marginTop: 6 }}>Name-based assignments are unverified.</p>}
        </Panel>
        <Panel title="By regime"><BarList items={Object.entries(d.stats.by_regime).map(([r, n]) => ({ key: r, label: r, value: n, color: REGIME_COLOR[r] ?? CAT.gray }))} /></Panel>
      </div>
      <div className="grid grid-2">
        <Panel title="Orbital distribution" sub="Mean altitude versus inclination of each member">
          <ScatterPlot groups={[{ label: d.info.name, color: CAT.blue, points: pts }]} x="alt" y="inc" xLabel="Mean altitude (km)" yLabel="Inclination (°)" height={300} />
        </Panel>
        <Panel title="Orbital shells" sub="Members grouped by rounded inclination and altitude" flush>
          <table className="table"><thead><tr><th className="r">Inclination</th><th className="r">Altitude</th><th className="r">Members</th></tr></thead>
            <tbody>{d.stats.shells.map((s) => <tr key={`${s.inclination_deg}-${s.altitude_km}`}><td className="r">{s.inclination_deg}°</td><td className="r">{fmtInt(s.altitude_km)} km</td><td className="r">{fmtInt(s.count)}</td></tr>)}</tbody></table>
        </Panel>
      </div>
      <Panel title="Membership history" sub={d.membership_history.note}>
        <dl className="kv">
          <dt>First seen (by day)</dt><dd>{Object.entries(d.membership_history.first_seen_by_day).slice(-10).map(([day, n]) => `${day}: ${n}`).join('   ')}</dd>
          <dt>No longer listed by the source</dt><dd>{d.membership_history.no_longer_listed.length ? d.membership_history.no_longer_listed.slice(0, 30).join(', ') : 'none'}</dd>
        </dl>
      </Panel>
      <Panel title="Members" flush>
        <DataTable rows={d.members.slice(0, 500)} rowKey={(m) => m.norad_id} onRowClick={(m) => nav(`/objects/${m.norad_id}`)} maxHeight={480}
          columns={[
            { key: 'n', header: 'NORAD', render: (m) => m.norad_id },
            { key: 'name', header: 'Name', render: (m) => m.name },
            { key: 'alt', header: 'Perigee × apogee', align: 'right', render: (m) => `${fmtInt(m.perigee_km)} × ${fmtInt(m.apogee_km)} km` },
            { key: 'inc', header: 'Incl.', align: 'right', render: (m) => `${fmtNum(m.inclination, 2)}°` },
            { key: 'ep', header: 'Element epoch', render: (m) => fmtRelative(m.latest_epoch) },
            { key: 'q', header: 'Data', render: (m) => <QualityBadges labels={m.quality} only={['fresh', 'aging', 'outdated', 'unverified']} /> },
          ]} />
      </Panel>
    </div>
  );
}

export default function Constellations() {
  const { key } = useParams();
  return (
    <div className="page">
      <PageHead title={key ? `Constellation: ${key}` : 'Constellations'} desc="Satellite groups with traceable membership: every assignment records whether it came from a source's group list or was inferred from the object name." />
      {key ? <DetailView k={key} /> : <List />}
    </div>
  );
}
