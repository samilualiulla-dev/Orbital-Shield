import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHead, Panel } from '@/components/ui/Panel';
import { ErrorState, Loading } from '@/components/ui/States';
import { ModelPreview } from '@/components/models/ModelPreview';
import { ModelAccuracy } from '@/components/models/ModelAccuracy';
import { useModelManifest } from '@/components/models/useModels';
import type { Accuracy, ModelDef } from '@/components/earth/models/types';
import { fmtInt } from '@/lib/format';

const ORDER: Accuracy[] = ['exact', 'representative', 'generic'];

function Detail({ m }: { m: ModelDef }) {
  return (
    <div className="stack" style={{ gap: 14 }}>
      <ModelPreview url={m.asset} height={380} label={`3D model: ${m.name}`} />
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ fontSize: 'var(--fs-18)' }}>{m.name}</h2>
        <ModelAccuracy accuracy={m.accuracy} />
      </div>
      {m.note && <p className="muted">{m.note}</p>}
      <dl className="kv">
        <dt>Source</dt>
        <dd>{m.source.url ? <a href={m.source.url} target="_blank" rel="noreferrer">{m.source.name}</a> : m.source.name}
          {m.source.file && <div className="faint mono" style={{ fontSize: 'var(--fs-12)' }}>{m.source.file}</div>}</dd>
        <dt>Licence</dt><dd>{m.source.license}</dd>
        <dt>Generation</dt><dd>{m.generation ?? 'not applicable'}</dd>
        <dt>Reference size</dt><dd>{m.size_m ? <>{m.size_m} m <span className="faint">({m.size_ref})</span></> : 'none — uses ESA DISCOS dimensions when available'}</dd>
        <dt>Triangles</dt><dd className="mono">{fmtInt(m.triangles.lod0)}{m.triangles.lod1 ? ` / far ${fmtInt(m.triangles.lod1)}` : ''}</dd>
        <dt>File size</dt><dd className="mono">{(m.bytes / 1024).toFixed(0)} KB</dd>
        <dt>Assigned to</dt>
        <dd>{m.match.norad?.length ? <>NORAD <span className="mono">{m.match.norad.join(', ')}</span> when the catalogue name matches <code>{m.match.name}</code></>
          : m.match.groups?.length || m.match.name ? <>group {m.match.groups?.map((g) => <code key={g}>{g}</code>)}{m.match.name && <> or name <code>{m.match.name}</code></>}</>
            : 'by object type (fallback)'}</dd>
      </dl>
      {m.references.length > 0 && (
        <div>
          <div className="section-label">References</div>
          <ul className="muted" style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--fs-13)' }}>
            {m.references.map((r) => <li key={r}>{r}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function ModelLibrary() {
  const q = useModelManifest();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Accuracy | 'all'>('all');
  if (q.isLoading) return <div className="page"><Loading /></div>;
  if (q.isError || !q.data) return <div className="page"><ErrorState error={q.error} /></div>;
  const models = q.data.models;
  const sel = models.find((m) => m.id === params.get('model')) ?? models[0];
  return (
    <div className="page">
      <PageHead title="3D model library"
        desc="Spacecraft models used by Orbital View and object profiles, with their source, licence and how closely each represents the real object." />
      <div className="callout" style={{ marginBottom: 'var(--sp-4)' }}>
        {Object.entries(q.data.accuracy_levels).map(([k, v]) => <div key={k}><strong>{k[0].toUpperCase() + k.slice(1)}:</strong> {v}</div>)}
        <div style={{ marginTop: 6 }}>Displayed attitude is nominal (Earth-pointing, arrays turned to the Sun), not measured. <Link to="/sources">Back to data sources</Link></div>
      </div>
      <div className="lib">
        <Panel title="Models" sub={`${models.length} models, ${(models.reduce((a, m) => a + m.bytes, 0) / 1048576).toFixed(1)} MB, loaded on demand`} flush>
          <div className="chips" style={{ padding: '0 16px 10px' }}>
            {(['all', ...ORDER] as const).map((k) => (
              <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {k === 'all' ? 'All' : k[0].toUpperCase() + k.slice(1)}
                <span className="n">{k === 'all' ? models.length : models.filter((m) => m.accuracy === k).length}</span>
              </button>
            ))}
          </div>
          <div className="table-wrap" style={{ maxHeight: 640 }}>
            <table className="table">
              <thead><tr><th>Model</th><th>Accuracy</th><th>Source</th><th className="r">File</th></tr></thead>
              <tbody>
                {models.filter((m) => filter === 'all' || m.accuracy === filter).map((m) => (
                  <tr key={m.id} className={`clickable ${m.id === sel.id ? 'selected' : ''}`} onClick={() => setParams({ model: m.id })}>
                    <td>{m.name}</td>
                    <td className="nowrap"><ModelAccuracy accuracy={m.accuracy} /></td>
                    <td className="muted nowrap">{m.kind === 'nasa' ? 'NASA' : 'Procedural'}</td>
                    <td className="r nowrap">{(m.bytes / 1024).toFixed(0)} KB</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel><Detail m={sel} /></Panel>
      </div>
    </div>
  );
}
