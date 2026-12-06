import { useState } from 'react';
import { qs } from '@/api/client';
import { useApi } from '@/api/hooks';
import type { ObjectSummary } from '@/api/types';

export function ObjectPicker({ onPick, label = 'Find an object', placeholder = 'NORAD ID or name' }: {
  onPick: (o: ObjectSummary) => void; label?: string; placeholder?: string;
}) {
  const [q, setQ] = useState('');
  const term = q.trim();
  const r = useApi<{ items: ObjectSummary[] }>(['picker', term], term.length >= 2 ? `/objects${qs({ q: term, limit: 8 })}` : null);
  return (
    <div className="field" style={{ position: 'relative' }}>
      <label htmlFor="picker">{label}</label>
      <input id="picker" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} autoComplete="off" />
      {term.length >= 2 && (
        <div className="search-results" style={{ top: 58 }}>
          {r.data?.items.length === 0 && <div className="state">No match.</div>}
          {r.data?.items.map((o) => (
            <button key={o.norad_id} onClick={() => { onPick(o); setQ(''); }}>
              <span className="muted">{o.norad_id}</span><span>{o.name}</span><span className="faint">{o.regime}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
