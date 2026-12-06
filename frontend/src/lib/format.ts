const pad = (n: number) => String(n).padStart(2, '0');

export function fmtUTC(iso: string | null | undefined, withSeconds = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const base = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return withSeconds ? `${base}:${pad(d.getUTCSeconds())}` : base;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return fmtUTC(iso).slice(0, 10);
}

/** "in 3 h 20 min" / "2.4 days ago" */
export function fmtRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const dt = (new Date(iso).getTime() - now) / 1000;
  const a = Math.abs(dt);
  let s: string;
  if (a < 90) s = `${Math.round(a)} s`;
  else if (a < 5400) s = `${Math.round(a / 60)} min`;
  else if (a < 86400 * 2) {
    const h = Math.floor(a / 3600);
    const m = Math.round((a % 3600) / 60);
    s = m ? `${h} h ${m} min` : `${h} h`;
  } else s = `${(a / 86400).toFixed(1)} days`;
  return dt >= 0 ? `in ${s}` : `${s} ago`;
}

export function fmtNum(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtInt(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return Math.round(v).toLocaleString('en-US');
}

export function fmtKm(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  if (Math.abs(v) < 1) return `${(v * 1000).toFixed(0)} m`;
  if (Math.abs(v) < 100) return `${v.toFixed(2)} km`;
  return `${fmtInt(v)} km`;
}

/** Values a source did not provide: shown as "Unavailable", never as zero. */
export const UNAVAILABLE = 'Unavailable';

export function fmtSpeed(v: number | null | undefined, digits = 2): string {
  return v === null || v === undefined ? UNAVAILABLE : `${v.toFixed(digits)} km/s`;
}

export function fmtPc(pc: number | null | undefined): string {
  if (pc === null || pc === undefined) return 'unavailable';
  if (pc <= 0) return '0';
  if (pc >= 0.01) return pc.toFixed(3);
  const e = Math.floor(Math.log10(pc));
  const m = pc / 10 ** e;
  return `${m.toFixed(1)} × 10${toSup(String(e))}`;
}

const SUP: Record<string, string> = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
function toSup(d: string) {
  return d.split('').map((c) => SUP[c] ?? c).join('');
}

export function objectLabel(o: { norad_id: number; name?: string | null }): string {
  return o.name ? `${o.name}` : `NORAD ${o.norad_id}`;
}
