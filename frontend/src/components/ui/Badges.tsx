import type { Tier } from '@/api/types';
import { CATEGORY, TIER } from '@/lib/colors';
import { Icon } from './Icon';

export function TierBadge({ tier }: { tier: Tier }) {
  const t = TIER[tier];
  const icon = tier === 'CRITICAL' || tier === 'HIGH' ? 'alert' : tier === 'MODERATE' ? 'info' : 'check';
  return (
    <span className={`badge badge--${t.cls === 'neutral' ? '' : t.cls}`} title={`${tier}: ${t.desc}. Distance-based screening tier, not a collision probability.`}>
      <Icon name={icon} /> {tier}
    </span>
  );
}

const Q: Record<string, { cls: string; label: string; icon: string }> = {
  fresh: { cls: 'good', label: 'Fresh data', icon: 'check' },
  aging: { cls: 'warning', label: 'Aging data', icon: 'info' },
  outdated: { cls: 'serious', label: 'Outdated data', icon: 'alert' },
  'no-elements': { cls: 'serious', label: 'No elements', icon: 'alert' },
  incomplete: { cls: '', label: 'Incomplete', icon: 'info' },
  unverified: { cls: 'warning', label: 'Unverified', icon: 'info' },
  synthetic: { cls: 'synthetic', label: 'Synthetic', icon: 'diamond' },
  'history-limited': { cls: '', label: 'Limited history', icon: 'info' },
};

export function QualityBadges({ labels, reasons, only }: { labels: string[]; reasons?: Record<string, string>; only?: string[] }) {
  return (
    <span className="row" style={{ gap: 4 }}>
      {labels.filter((l) => !only || only.includes(l)).map((l) => {
        const q = Q[l] ?? { cls: '', label: l, icon: 'info' };
        return (
          <span key={l} className={`badge ${q.cls ? `badge--${q.cls}` : ''}`} title={reasons?.[l]}>
            <Icon name={q.icon} /> {q.label}
          </span>
        );
      })}
    </span>
  );
}

export function CategoryDot({ category }: { category: string }) {
  const c = CATEGORY[category] ?? CATEGORY.unknown;
  return (
    <span className="row nowrap" style={{ gap: 6 }}>
      <span className="swatch" style={{ background: c.color }} /> {c.label}
    </span>
  );
}

export function PcStatus({ pc, status, note }: { pc: number | null; status: string; note?: string | null }) {
  if (status === 'unavailable' || pc === null) {
    return <span className="faint" title={note ?? 'Probability of Collision unavailable — insufficient uncertainty data.'}>unavailable</span>;
  }
  const label = status === 'experimental' ? 'exp.' : status === 'reported' ? 'CDM' : '';
  return (
    <span title={note ?? ''} className="nowrap">
      {pc.toExponential(1)} {label && <span className="badge badge--warning" style={{ height: 16, fontSize: 10 }}>{label}</span>}
    </span>
  );
}
