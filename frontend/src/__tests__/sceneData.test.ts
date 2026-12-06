import { describe, expect, it } from 'vitest';
import { toSceneObjects } from '@/components/earth/sceneData';

describe('toSceneObjects', () => {
  it('reads the 3D-model fields and keeps unknown sizes unknown', () => {
    const o = toSceneObjects({
      fields: ['norad', 'name', 'category', 'regime', 'object_type', 'groups', 'size_m', 'shape', 'model', 'synthetic', 'cospar'],
      rows: [
        [25544, 'ISS (ZARYA)', 'payload-active', 'LEO', 'PAYLOAD', 'stations', 109.0, 'Cyl', null, false, '1998-067A'],
        [900001, 'DEMO-1', 'payload-active', 'LEO', 'PAYLOAD', 'demo|x', null, null, 'goes|representative', true, null],
      ],
      generated_at: '', data_mode: 'real',
    });
    expect(o.groups[0]).toEqual(['stations']);
    expect(o.groups[1]).toEqual(['demo', 'x']);
    expect(o.sizeM[0]).toBeCloseTo(109);
    expect(Number.isNaN(o.sizeM[1])).toBe(true);
    expect(o.synthetic[0]).toBe(0);
    expect(o.synthetic[1]).toBe(1);
    expect(o.model[1]).toBe('goes|representative');
    expect(o.cospar[0]).toBe('1998-067A');
  });
  it('accepts catalogues from older servers without the new columns', () => {
    const o = toSceneObjects({ fields: ['norad', 'name', 'category', 'regime'], rows: [[1, 'A', 'debris', 'LEO']], generated_at: '', data_mode: 'real' });
    expect(o.objectType[0]).toBeNull();
    expect(o.groups[0]).toEqual([]);
    expect(Number.isNaN(o.sizeM[0])).toBe(true);
    expect(o.synthetic[0]).toBe(0);
  });
});
