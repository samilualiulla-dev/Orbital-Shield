import { readFileSync, existsSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveModel } from '@/components/earth/models/resolve';
import type { Manifest, ObjectMeta } from '@/components/earth/models/types';

const root = resolvePath(__dirname, '../../public');
const manifest: Manifest = JSON.parse(readFileSync(resolvePath(root, 'models/manifest.json'), 'utf8'));

const meta = (o: Partial<ObjectMeta>): ObjectMeta => ({
  norad: 1, name: null, objectType: 'PAYLOAD', category: 'payload-active', regime: 'LEO', groups: [],
  sizeM: null, shape: null, assigned: null, synthetic: false, ...o,
});

describe('model manifest', () => {
  it('lists assets that exist and are binary glTF 2.0', () => {
    for (const m of manifest.models) {
      for (const url of [m.asset, m.lod1].filter(Boolean) as string[]) {
        const file = resolvePath(root, url.replace(/^\//, ''));
        expect(existsSync(file), url).toBe(true);
        const head = readFileSync(file).subarray(0, 8);
        expect(head.subarray(0, 4).toString('latin1'), url).toBe('glTF');
        expect(head.readUInt32LE(4), url).toBe(2);
      }
    }
  });
  it('records source, licence and accuracy for every model', () => {
    for (const m of manifest.models) {
      expect(m.source.name.length, m.id).toBeGreaterThan(0);
      expect(m.source.license.length, m.id).toBeGreaterThan(0);
      expect(['exact', 'representative', 'generic']).toContain(m.accuracy);
    }
  });
  it('ties every exact model to specific NORAD numbers and a name pattern', () => {
    for (const m of manifest.models.filter((x) => x.accuracy === 'exact')) {
      expect(m.match.norad?.length, m.id).toBeGreaterThan(0);
      expect(m.match.name, m.id).toBeTruthy();
    }
  });
  it('makes no generation claim for constellation models', () => {
    for (const id of ['starlink', 'gps', 'oneweb', 'galileo']) {
      const m = manifest.models.find((x) => x.id === id)!;
      expect(m.accuracy).toBe('representative');
      expect(m.generation ?? '').toMatch(/not identified/);
    }
  });
});

describe('resolveModel', () => {
  it('uses the exact ISS model only when NORAD number and name both match', () => {
    const r = resolveModel(meta({ norad: 25544, name: 'ISS (ZARYA)' }), manifest);
    expect(r.model.id).toBe('iss');
    expect(r.accuracy).toBe('exact');
    expect(resolveModel(meta({ norad: 25544, name: 'SOMETHING ELSE' }), manifest).accuracy).toBe('generic');
    expect(resolveModel(meta({ norad: 99999, name: 'ISS (ZARYA)' }), manifest).model.id).not.toBe('iss');
  });
  it('gives Starlink a representative model without a generation claim', () => {
    const byGroup = resolveModel(meta({ norad: 44235, name: 'STARLINK-31', groups: ['starlink'] }), manifest);
    expect(byGroup.model.id).toBe('starlink');
    expect(byGroup.accuracy).toBe('representative');
    expect(resolveModel(meta({ norad: 50000, name: 'STARLINK-4000' }), manifest).model.id).toBe('starlink');
  });
  it('never gives synthetic objects a specific model', () => {
    const r = resolveModel(meta({ norad: 900001, name: 'STARLINK-1', groups: ['starlink'], synthetic: true }), manifest);
    expect(r.accuracy).toBe('generic');
    expect(r.model.id).toBe('payload');
    expect(resolveModel(meta({ norad: 25544, name: 'ISS (ZARYA)', synthetic: true }), manifest).accuracy).toBe('generic');
  });
  it('falls back by object type', () => {
    expect(resolveModel(meta({ objectType: 'ROCKET BODY', category: 'rocket-body' }), manifest).model.id).toBe('rocket-body');
    expect(resolveModel(meta({ objectType: 'DEBRIS', category: 'debris' }), manifest).model.id).toBe('debris');
    expect(resolveModel(meta({ objectType: null, category: 'unknown' }), manifest).model.id).toBe('unknown');
    expect(resolveModel(meta({ regime: 'GEO' }), manifest).model.id).toBe('ssl-1300');
  });
  it('chooses CubeSat geometry only from ESA DISCOS dimensions', () => {
    const r = resolveModel(meta({ sizeM: 0.1 }), manifest);
    expect(r.model.id).toBe('cubesat-1u');
    expect(r.sizeM).toBe(0.1);
    expect(r.sizeSource).toBe('ESA DISCOS');
    expect(resolveModel(meta({}), manifest).model.id).toBe('payload');
  });
  it('never attaches a reference size to generic geometry', () => {
    const r = resolveModel(meta({}), manifest);
    expect(r.sizeM).toBeNull();
    expect(r.sizeSource).toBe('unknown');
    const iss = resolveModel(meta({ norad: 25544, name: 'ISS' }), manifest);
    expect(iss.sizeSource).toBe('model reference (approximate)');
  });
  it('honours an analyst assignment', () => {
    const r = resolveModel(meta({ norad: 12345, name: 'X', assigned: 'goes|representative' }), manifest);
    expect(r.model.id).toBe('goes');
    expect(r.accuracy).toBe('representative');
    expect(r.reason).toMatch(/analyst/);
  });
});
