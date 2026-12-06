import { gstime } from 'satellite.js';

/** 1 scene unit = 1000 km. TEME (x, y, z[north]) → three.js (x, z, −y), so +Y is the celestial pole. */
export const KM = 1 / 1000;
export const EARTH_R = 6378.137 * KM;

export function temeToScene(x: number, y: number, z: number, out: Float32Array, i: number) {
  out[i] = x * KM;
  out[i + 1] = z * KM;
  out[i + 2] = -y * KM;
}

/** Greenwich mean sidereal time (rad) — Earth mesh rotation about +Y. UT1≈UTC for display. */
export function gmst(date: Date): number {
  return gstime(date);
}

/** Low-precision solar direction (Astronomical Almanac), TEME-like frame, mapped to scene axes. */
export function sunDirectionScene(date: Date): [number, number, number] {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const rad = Math.PI / 180;
  const L = ((280.46 + 0.9856474 * n) % 360) * rad;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lam = L + 1.915 * rad * Math.sin(g) + 0.02 * rad * Math.sin(2 * g);
  const eps = (23.439 - 4e-7 * n) * rad;
  const x = Math.cos(lam);
  const y = Math.cos(eps) * Math.sin(lam);
  const z = Math.sin(eps) * Math.sin(lam);
  return [x, z, -y];
}
