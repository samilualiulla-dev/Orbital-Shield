import { describe, expect, it } from 'vitest';
import { fmtKm, fmtPc, fmtRelative, fmtUTC } from '@/lib/format';
import { tickFormatterFor } from '@/components/charts/Charts';
import { gmst, temeToScene } from '@/components/earth/coords';

describe('formatting', () => {
  it('formats UTC timestamps without the local time zone', () => {
    expect(fmtUTC('2026-12-06T07:51:41.697Z')).toBe('2026-12-06 07:51');
    expect(fmtUTC('2026-12-06T07:51:41.697Z', true)).toBe('2026-12-06 07:51:41');
    expect(fmtUTC(null)).toBe('—');
  });

  it('formats relative times in both directions', () => {
    const now = Date.parse('2026-12-06T00:00:00Z');
    expect(fmtRelative('2026-12-06T02:30:00Z', now)).toBe('in 2 h 30 min');
    expect(fmtRelative('2026-12-03T00:00:00Z', now)).toBe('3.0 days ago');
  });

  it('switches miss distance units at 1 km', () => {
    expect(fmtKm(0.073)).toBe('73 m');
    expect(fmtKm(2.5)).toBe('2.50 km');
    expect(fmtKm(1234.4)).toBe('1,234 km');
  });

  it('never invents a probability when none is available', () => {
    expect(fmtPc(null)).toBe('unavailable');
    expect(fmtPc(undefined)).toBe('unavailable');
    expect(fmtPc(3.76e-3)).toBe('3.8 × 10⁻³');
    expect(fmtPc(0.25)).toBe('0.250');
  });

  it('chooses tick precision that keeps neighbouring ticks distinct', () => {
    const f = tickFormatterFor([86.3262, 86.3281]);
    const ticks = [86.326, 86.3265, 86.327, 86.3275, 86.328].map(f);
    expect(new Set(ticks).size).toBe(ticks.length);
    expect(tickFormatterFor([7535, 7537.5])(7535.5)).toBe('7535.5');
  });
});

describe('scene coordinates', () => {
  it('maps TEME (km) to the y-up scene frame in thousands of km', () => {
    const out = new Float32Array(3);
    temeToScene(7000, 1000, 2000, out, 0);
    expect(Array.from(out)).toEqual([7, 2, -1]);
  });

  it('computes GMST at the J2000 epoch', () => {
    // GMST at 2000-01-01 12:00 UT1 is 280.46062°
    const deg = (gmst(new Date('2000-01-01T12:00:00Z')) * 180) / Math.PI;
    expect(((deg % 360) + 360) % 360).toBeCloseTo(280.4606, 2);
  });
});
