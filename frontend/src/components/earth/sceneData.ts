/** Catalogue rows for the 3D views and the per-object arrays derived from them. */
export interface VisualCatalog {
  fields: string[];
  rows: unknown[][];
  generated_at: string;
  data_mode: string;
}

export interface SceneObjects {
  norad: Int32Array;
  name: string[];
  category: string[];
  regime: string[];
  objectType: (string | null)[];
  /** Verified group memberships (CelesTrak group keys). */
  groups: string[][];
  /** Largest ESA DISCOS dimension in metres; NaN when not available. */
  sizeM: Float32Array;
  shape: (string | null)[];
  /** Analyst model assignment, 'model_id|accuracy'. */
  model: (string | null)[];
  synthetic: Uint8Array;
  cospar: (string | null)[];
}

export function toSceneObjects(cat: VisualCatalog): SceneObjects {
  const f = (k: string) => cat.fields.indexOf(k);
  const col = <T>(k: string, map: (v: unknown) => T, dflt: T): T[] => {
    const j = f(k);
    return cat.rows.map((r) => (j < 0 ? dflt : map(r[j])));
  };
  const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
  return {
    norad: Int32Array.from(col('norad', Number, 0)),
    name: col('name', (v) => String(v ?? ''), ''),
    category: col('category', (v) => String(v ?? 'unknown'), 'unknown'),
    regime: col('regime', (v) => String(v ?? 'OTHER'), 'OTHER'),
    objectType: col('object_type', str, null),
    groups: col('groups', (v) => (v ? String(v).split('|').filter(Boolean) : []), [] as string[]),
    sizeM: Float32Array.from(col('size_m', (v) => (typeof v === 'number' && v > 0 ? v : NaN), NaN)),
    shape: col('shape', str, null),
    model: col('model', str, null),
    synthetic: Uint8Array.from(col('synthetic', (v) => (v ? 1 : 0), 0)),
    cospar: col('cospar', str, null),
  };
}

/** Propagated state from the worker: positions (float64, scene units) and velocities (km/s, scene axes). */
export interface PropState { pos: Float64Array; vel: Float32Array; ok: Uint8Array; time: number; version: number }

/** Positions advanced to the current simulation time every frame (between worker updates). */
export interface Kinematics { pos: Float64Array; vel: Float32Array; ok: Uint8Array; time: number; n: number; valid: boolean }
