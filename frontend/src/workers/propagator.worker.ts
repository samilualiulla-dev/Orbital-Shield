/// <reference lib="webworker" />
/**
 * Client-side SGP4 for animation only (satellite.js is a port of the same Vallado SGP4 code the server
 * uses). All analytical results come from the server.
 */
import { json2satrec, propagate, type SatRec } from 'satellite.js';

interface InitMsg { type: 'init'; fields: string[]; rows: unknown[][] }
interface TickMsg { type: 'tick'; time: number; id: number }

let sats: (SatRec | null)[] = [];

self.onmessage = (e: MessageEvent<InitMsg | TickMsg>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    const f = (k: string) => msg.fields.indexOf(k);
    const idx = {
      norad: f('norad'), name: f('name'), epoch: f('epoch'), n: f('mean_motion'), e: f('eccentricity'),
      i: f('inclination'), raan: f('raan'), argp: f('arg_of_pericenter'), ma: f('mean_anomaly'), bstar: f('bstar'),
      ndot: f('mean_motion_dot'), nddot: f('mean_motion_ddot'),
    };
    sats = msg.rows.map((r) => {
      try {
        const s = json2satrec({
          OBJECT_NAME: String(r[idx.name] ?? ''), OBJECT_ID: '', EPOCH: String(r[idx.epoch]),
          MEAN_MOTION: Number(r[idx.n]), ECCENTRICITY: Number(r[idx.e]), INCLINATION: Number(r[idx.i]),
          RA_OF_ASC_NODE: Number(r[idx.raan]), ARG_OF_PERICENTER: Number(r[idx.argp]), MEAN_ANOMALY: Number(r[idx.ma]),
          EPHEMERIS_TYPE: 0, CLASSIFICATION_TYPE: 'U', NORAD_CAT_ID: Number(r[idx.norad]) % 100000, ELEMENT_SET_NO: 999,
          REV_AT_EPOCH: 0, BSTAR: Number(r[idx.bstar]), MEAN_MOTION_DOT: Number(r[idx.ndot]), MEAN_MOTION_DDOT: Number(r[idx.nddot]),
        } as any);
        return s;
      } catch {
        return null;
      }
    });
    (self as unknown as Worker).postMessage({ type: 'ready', count: sats.length });
    return;
  }
  if (msg.type === 'tick') {
    const date = new Date(msg.time);
    // Positions in float64 (scene units, 1 = 1000 km) so close-up views keep metre precision;
    // velocities (km/s, scene axes) drive attitude and smooth interpolation between ticks.
    const pos = new Float64Array(sats.length * 3);
    const vel = new Float32Array(sats.length * 3);
    const ok = new Uint8Array(sats.length);
    for (let k = 0; k < sats.length; k++) {
      const s = sats[k];
      if (!s) continue;
      const pv = propagate(s, date);
      const p = pv && (pv as any).position;
      const v = pv && (pv as any).velocity;
      if (!p || typeof p === 'boolean' || !Number.isFinite(p.x) || !v || !Number.isFinite(v.x)) continue;
      pos[k * 3] = p.x / 1000;
      pos[k * 3 + 1] = p.z / 1000;
      pos[k * 3 + 2] = -p.y / 1000;
      vel[k * 3] = v.x;
      vel[k * 3 + 1] = v.z;
      vel[k * 3 + 2] = -v.y;
      ok[k] = 1;
    }
    (self as unknown as Worker).postMessage({ type: 'positions', id: msg.id, time: msg.time, pos, vel, ok }, [pos.buffer, vel.buffer, ok.buffer]);
  }
};
