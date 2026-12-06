import type { Accuracy, Manifest, ModelDef, ObjectMeta, ResolvedModel } from './types';

/**
 * Picks the 3D model for an object. Order (most specific first):
 *   1. analyst assignment            (stored, verified by a person)
 *   2. exact / representative match  — NORAD number AND catalogue name must both match
 *   3. family match                  — verified constellation group or family name pattern
 *   4. generic by object type, using ESA DISCOS size where available (CubeSats)
 * Synthetic demonstration objects only ever receive generic geometry.
 */
const reCache = new Map<string, RegExp>();
function re(src: string): RegExp {
  let r = reCache.get(src);
  if (!r) { r = new RegExp(src); reCache.set(src, r); }
  return r;
}
const idCache = new WeakMap<Manifest, Map<string, ModelDef>>();

export function resolveModel(meta: ObjectMeta, manifest: Manifest): ResolvedModel {
  let byId = idCache.get(manifest);
  if (!byId) { byId = new Map(manifest.models.map((m) => [m.id, m])); idCache.set(manifest, byId); }
  const done = (model: ModelDef, accuracy: Accuracy, reason: string): ResolvedModel => {
    let sizeM: number | null = null;
    let sizeSource: ResolvedModel['sizeSource'] = 'unknown';
    if (meta.sizeM && meta.sizeM > 0) { sizeM = meta.sizeM; sizeSource = 'ESA DISCOS'; }
    else if (model.size_m && accuracy !== 'generic') { sizeM = model.size_m; sizeSource = 'model reference (approximate)'; }
    return { model, accuracy, reason, sizeM, sizeSource };
  };
  const generic = (id: string, reason: string) => done(byId!.get(id) ?? byId!.get('unknown') ?? manifest.models[0], 'generic', reason);
  const type = (meta.objectType ?? '').toUpperCase();
  const isPayload = type === 'PAYLOAD' || meta.category.startsWith('payload');
  const isRocket = type === 'ROCKET BODY' || meta.category === 'rocket-body';
  const isDebris = type === 'DEBRIS' || meta.category === 'debris';

  if (meta.synthetic) {
    const why = 'synthetic demonstration object — generic geometry only';
    if (isRocket) return generic('rocket-body', why);
    if (isDebris) return generic('debris', why);
    if (isPayload) return generic('payload', why);
    return generic('unknown', why);
  }

  if (meta.assigned) {
    const [id, acc] = meta.assigned.split('|');
    const m = byId.get(id);
    const a: Accuracy = acc === 'exact' || acc === 'representative' || acc === 'generic' ? acc : m?.accuracy ?? 'generic';
    if (m) return done(m, a, 'assigned by an analyst');
  }

  const name = (meta.name ?? '').trim().toUpperCase();
  for (const m of manifest.models) {
    const r = m.match;
    if (r.norad?.length && r.name) {
      if (r.norad.includes(meta.norad) && re(r.name).test(name)) {
        return done(m, m.accuracy, `NORAD ${meta.norad} and catalogue name match this model`);
      }
    }
  }
  for (const m of manifest.models) {
    const r = m.match;
    if (r.norad?.length) continue;
    const inGroup = r.groups?.some((g) => meta.groups.includes(g));
    const byName = r.name ? re(r.name).test(name) : false;
    if (inGroup || byName) {
      return done(m, m.accuracy, inGroup ? `member of group "${r.groups!.find((g) => meta.groups.includes(g))}"`
        : 'catalogue name matches the family');
    }
  }

  if (isPayload) {
    if (meta.sizeM && meta.sizeM <= 0.2) return generic('cubesat-1u', 'payload ≤ 0.2 m (ESA DISCOS dimensions)');
    if (meta.sizeM && meta.sizeM <= 0.45) return generic('cubesat-2u', 'payload ≤ 0.45 m (ESA DISCOS dimensions)');
    if (meta.regime === 'GEO') return generic('ssl-1300', 'geostationary payload without a specific model');
    return generic('payload', 'payload without a specific model');
  }
  if (isRocket) return generic('rocket-body', 'rocket body');
  if (isDebris) return generic('debris', 'debris');
  return generic('unknown', 'object type not known');
}

export const ACCURACY_LABEL: Record<Accuracy, string> = {
  exact: 'Exact model',
  representative: 'Representative model',
  generic: 'Generic model',
};
