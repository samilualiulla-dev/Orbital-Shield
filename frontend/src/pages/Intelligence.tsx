import { Link, useSearchParams } from 'react-router-dom';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { ObjectDetail, OrbitalEvent } from '@/api/types';
import { ObjectHistory } from '@/components/ObjectHistory';
import { CategoryDot } from '@/components/ui/Badges';
import { ObjectPicker } from '@/components/ui/ObjectPicker';
import { PageHead, Panel } from '@/components/ui/Panel';
import { Loading } from '@/components/ui/States';
import { fmtDate } from '@/lib/format';

export default function Intelligence() {
  const [params, setParams] = useSearchParams();
  const norad = params.get('norad') ? Number(params.get('norad')) : null;
  const obj = useApi<ObjectDetail>(['object', norad], norad ? `/objects/${norad}` : null);
  const sugg = useApi<{ items: OrbitalEvent[] }>(['events-sugg'], `/events${qs({ kind: 'maneuver_candidate', limit: 8 })}`);
  return (
    <div className="page">
      <PageHead title="Orbital Intelligence" desc="How an object's orbit evolves over archived element sets — trends separated from fitting noise, consistency residuals and epoch comparisons." />
      <div className="grid grid-3" style={{ marginBottom: 16 }}>
        <Panel title="Object">
          <ObjectPicker onPick={(o) => setParams({ norad: String(o.norad_id) })} />
          {obj.data && (
            <div style={{ marginTop: 12 }} className="stack">
              <div>
                <h2 style={{ fontSize: 'var(--fs-20)' }}><Link to={`/objects/${obj.data.norad_id}`}>{obj.data.name ?? obj.data.norad_id}</Link></h2>
                <div className="muted">NORAD {obj.data.norad_id}</div>
              </div>
              <div className="row"><CategoryDot category={obj.data.category} /><span className="badge">{obj.data.regime}</span></div>
            </div>
          )}
        </Panel>
        <Panel title="Objects with recent manoeuvre candidates" className="span-2">
          {sugg.isLoading ? <Loading /> : (
            <div className="chips">
              {sugg.data?.items.filter((e) => e.norad_id).map((e) => (
                <button key={e.id} className="chip" aria-pressed={norad === e.norad_id} onClick={() => setParams({ norad: String(e.norad_id) })}>
                  {e.name ?? e.norad_id} <span className="n">{fmtDate(e.event_time)}</span>
                </button>
              ))}
              {!sugg.data?.items.length && <span className="muted">No candidates detected yet.</span>}
            </div>
          )}
        </Panel>
      </div>
      {norad ? <ObjectHistory norad={norad} /> : <p className="muted">Choose an object to analyse its orbital history.</p>}
    </div>
  );
}
