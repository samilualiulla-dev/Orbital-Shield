import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { ObjectSummary } from '@/api/types';
import { CategoryDot, QualityBadges } from '@/components/ui/Badges';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { PageHead, Panel } from '@/components/ui/Panel';
import { Empty, ErrorState, Loading } from '@/components/ui/States';
import { REGIME_ORDER } from '@/lib/colors';
import { fmtInt, fmtNum, fmtRelative } from '@/lib/format';

const CATS: [string, string][] = [['', 'All categories'], ['payload-active', 'Active payloads'], ['payload-inactive', 'Inactive payloads'],
  ['rocket-body', 'Rocket bodies'], ['debris', 'Debris'], ['unknown', 'Other / unknown']];

export default function Catalog() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const get = (k: string) => params.get(k) ?? '';
  const [q, setQ] = useState(get('q'));
  const sort = get('sort') || 'norad_id';
  const order = (get('order') || 'asc') as 'asc' | 'desc';
  const page = Number(get('page') || 0);
  const limit = 50;
  useEffect(() => {
    const t = setTimeout(() => { if (q !== get('q')) set('q', q); }, 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    if (k !== 'page') p.delete('page');
    setParams(p, { replace: true });
  };
  const constel = useApi<{ key: string; name: string }[]>(['constellations'], '/constellations');
  const res = useApi<{ total: number; items: ObjectSummary[] }>(['catalog', params.toString()],
    `/objects${qs({ q: get('q'), category: get('category'), regime: get('regime'), constellation: get('constellation'), freshness: get('freshness'),
      sort, order, limit, offset: page * limit })}`, { keepPrevious: true });

  const cols: Column<ObjectSummary>[] = [
    { key: 'norad_id', header: 'NORAD', sortable: true, render: (o) => <span className="mono">{o.norad_id}</span> },
    { key: 'name', header: 'Name', sortable: true, render: (o) => <span>{o.name ?? '—'}</span> },
    { key: 'intl', header: 'Int. designator', render: (o) => <span className="muted mono">{o.intl_designator ?? '—'}</span> },
    { key: 'cat', header: 'Category', render: (o) => <CategoryDot category={o.category} /> },
    { key: 'regime', header: 'Regime', render: (o) => o.regime ?? '—' },
    { key: 'perigee_km', header: 'Perigee', align: 'right', sortable: true, render: (o) => `${fmtInt(o.perigee_km)} km` },
    { key: 'apogee_km', header: 'Apogee', align: 'right', sortable: true, render: (o) => `${fmtInt(o.apogee_km)} km` },
    { key: 'inclination', header: 'Incl.', align: 'right', sortable: true, render: (o) => `${fmtNum(o.inclination, 2)}°` },
    { key: 'latest_epoch', header: 'Element epoch', sortable: true, render: (o) => <span className="nowrap">{fmtRelative(o.latest_epoch)}</span> },
    { key: 'q', header: 'Data quality', render: (o) => <QualityBadges labels={o.quality} only={['fresh', 'aging', 'outdated', 'incomplete', 'unverified', 'synthetic']} /> },
  ];
  return (
    <div className="page">
      <PageHead title="Object Catalog" desc="Every tracked object with its identifiers, orbit and data quality. Search by NORAD ID, international designator or name." />
      <Panel flush>
        <div className="row" style={{ padding: 12, gap: 10 }}>
          <input className="input" style={{ width: 280 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="NORAD ID, designator or name" aria-label="Search" />
          <select className="select" value={get('category')} onChange={(e) => set('category', e.target.value)} aria-label="Category">
            {CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select className="select" value={get('regime')} onChange={(e) => set('regime', e.target.value)} aria-label="Regime">
            <option value="">All regimes</option>{REGIME_ORDER.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          <select className="select" value={get('constellation')} onChange={(e) => set('constellation', e.target.value)} aria-label="Constellation">
            <option value="">Any constellation</option>{constel.data?.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
          <select className="select" value={get('freshness')} onChange={(e) => set('freshness', e.target.value)} aria-label="Data freshness">
            <option value="">Any data age</option><option value="fresh">Fresh</option><option value="aging">Aging</option><option value="outdated">Outdated</option>
          </select>
        </div>
        {res.isLoading ? <Loading /> : res.isError ? <ErrorState error={res.error} /> : !res.data?.items.length ? (
          <Empty title="No objects match">Clear some filters or check the spelling. Decayed objects are excluded.</Empty>
        ) : (
          <>
            <DataTable columns={cols} rows={res.data.items} rowKey={(o) => o.norad_id} onRowClick={(o) => nav(`/objects/${o.norad_id}`)}
              card={(o) => (
                <Link to={`/objects/${o.norad_id}`} className="m-card">
                  <div className="m-card__top"><span className="mono">{o.norad_id}</span><CategoryDot category={o.category} /></div>
                  <div className="m-card__title">{o.name ?? 'Unnamed object'}</div>
                  <div className="m-card__meta">
                    <span>{o.regime ?? '—'}</span><span className="nowrap">{fmtInt(o.perigee_km)} × {fmtInt(o.apogee_km)} km</span>
                    <span className="nowrap">{fmtNum(o.inclination, 1)}°</span><span className="faint nowrap">{fmtRelative(o.latest_epoch)}</span>
                  </div>
                  <QualityBadges labels={o.quality} only={['fresh', 'aging', 'outdated', 'synthetic']} />
                </Link>
              )}
              sort={{ key: sort, dir: order }} onSort={(k) => { const p = new URLSearchParams(params); p.set('sort', k); p.set('order', sort === k && order === 'asc' ? 'desc' : 'asc'); p.delete('page'); setParams(p, { replace: true }); }} caption="Catalogue objects" />
            <div className="pager">
              <span>{fmtInt(res.data.total)} objects</span>
              <span className="row">
                <button className="btn btn--sm" disabled={page === 0} onClick={() => set('page', String(page - 1))}>Previous</button>
                <span>Page {page + 1} of {Math.max(1, Math.ceil(res.data.total / limit))}</span>
                <button className="btn btn--sm" disabled={(page + 1) * limit >= res.data.total} onClick={() => set('page', String(page + 1))}>Next</button>
              </span>
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}
