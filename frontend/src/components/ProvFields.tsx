import type { ReactNode } from 'react';
import type { Characteristics, DiscosState, ProvField, ProvValue } from '@/api/types';
import { fmtUTC, UNAVAILABLE } from '@/lib/format';

/** Formats a provider value for display. Values are shown as delivered; nothing is derived. */
export function fmtValue(v: unknown, unit: string | null): string {
  if (v === null || v === undefined || v === '') return UNAVAILABLE;
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'number') {
    const abs = Math.abs(v);
    const s = abs >= 1000 ? Math.round(v).toLocaleString('en-US').replace(/,/g, ' ')
      : abs >= 100 ? v.toFixed(1).replace(/\.0$/, '')
        : abs >= 1 ? String(+v.toFixed(3)) : String(+v.toPrecision(3));
    return unit ? `${s} ${unit}` : s;
  }
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return unit ? `${String(v)} ${unit}` : String(v);
}

export function fieldOf(ch: Characteristics | undefined, group: string, key: string): ProvField | undefined {
  return ch?.groups.find((g) => g.key === group)?.fields.find((f) => f.key === key);
}

/** First value of a field, or null. Used only where a field has a single provider. */
export function firstValue(ch: Characteristics | undefined, group: string, key: string): unknown {
  return fieldOf(ch, group, key)?.values[0]?.value ?? null;
}

function Source({ v }: { v: ProvValue }) {
  return (
    <span className="prov-src">
      {v.provider}
      {v.source_time && <span className="faint"> as of {fmtUTC(v.source_time)}</span>}
      {v.note && <span className="faint"> ({v.note})</span>}
    </span>
  );
}

/** Field list with the provider of every value. Conflicting providers are listed side by side. */
export function ProvList({ fields, empty }: { fields: ProvField[]; empty?: ReactNode }) {
  return (
    <div className="prov-list" role="table">
      {fields.map((f) => (
        <div key={f.key} className={`prov-row prov-row--${f.status}`} role="row">
          <div className="prov-row__label" role="rowheader">{f.label}</div>
          <div className="prov-row__values" role="cell">
            {f.status === 'unavailable' ? (
              <span className="prov-unavailable">{empty ?? UNAVAILABLE}</span>
            ) : f.values.map((v, k) => (
              <div key={k} className="prov-value">
                <span className="prov-value__v">{fmtValue(v.value, f.unit)}</span>
                <Source v={v} />
              </div>
            ))}
            {f.status === 'conflict' && <span className="badge badge--warning" title="Providers report different values. Neither is preferred automatically.">Sources disagree</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

export const DISCOS_STATE_TEXT: Record<DiscosState, string> = {
  found: 'Record retrieved from ESA DISCOS.',
  'not-found': 'ESA DISCOS returned no record for this NORAD number.',
  'not-synced': 'ESA DISCOS is configured, but this object has not been requested yet.',
  'not-configured': 'ESA DISCOS — Not configured. Physical characteristics come from ESA DISCOS; set OS_DISCOS_TOKEN in backend/.env to enable it.',
  synthetic: 'Synthetic demonstration object: no external data exists for it.',
};
