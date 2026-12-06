import * as THREE from 'three';
import { feature, mesh } from 'topojson-client';
import type { Topology } from 'topojson-specification';

/**
 * Equirectangular Earth texture drawn from Natural Earth data (public domain, via the world-atlas
 * package): ocean, land, coastlines, country borders and a 15° graticule. Rendered once to a canvas.
 */
let cached: Promise<THREE.CanvasTexture> | null = null;

export function earthTexture(): Promise<THREE.CanvasTexture> {
  if (cached) return cached;
  cached = (async () => {
    const [land, countries] = await Promise.all([
      import('world-atlas/land-50m.json').then((m) => m.default as unknown as Topology),
      import('world-atlas/countries-50m.json').then((m) => m.default as unknown as Topology),
    ]);
    const W = 4096;
    const H = 2048;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    const px = (lon: number) => ((lon + 180) / 360) * W;
    const py = (lat: number) => ((90 - lat) / 180) * H;

    ctx.fillStyle = '#0d161e';
    ctx.fillRect(0, 0, W, H);

    // graticule
    ctx.strokeStyle = 'rgba(160, 176, 192, 0.06)';
    ctx.lineWidth = 1.2;
    for (let lon = -180; lon <= 180; lon += 15) { ctx.beginPath(); ctx.moveTo(px(lon), 0); ctx.lineTo(px(lon), H); ctx.stroke(); }
    for (let lat = -75; lat <= 75; lat += 15) { ctx.beginPath(); ctx.moveTo(0, py(lat)); ctx.lineTo(W, py(lat)); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(160, 176, 192, 0.13)';
    ctx.beginPath(); ctx.moveTo(0, py(0)); ctx.lineTo(W, py(0)); ctx.stroke();

    const drawRing = (ring: number[][]) => {
      let prev: number | null = null;
      ring.forEach(([lon, lat], i) => {
        // break lines that wrap across the antimeridian
        if (i === 0 || (prev !== null && Math.abs(lon - prev) > 180)) ctx.moveTo(px(lon), py(lat));
        else ctx.lineTo(px(lon), py(lat));
        prev = lon;
      });
    };

    const landGeo = feature(land, (land.objects as any).land) as any;
    ctx.fillStyle = '#1c2630';
    ctx.beginPath();
    for (const f of landGeo.features ?? [landGeo]) {
      const g = f.geometry ?? f;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      for (const poly of polys) for (const ring of poly) drawRing(ring);
    }
    ctx.fill('evenodd');

    const borders = mesh(countries, (countries.objects as any).countries, (a: any, b: any) => a !== b) as any;
    ctx.strokeStyle = 'rgba(168, 182, 196, 0.16)';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    for (const line of borders.coordinates) drawRing(line);
    ctx.stroke();

    const coast = mesh(land, (land.objects as any).land) as any;
    ctx.strokeStyle = 'rgba(176, 192, 207, 0.42)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (const line of coast.coordinates) drawRing(line);
    ctx.stroke();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  })();
  return cached;
}
