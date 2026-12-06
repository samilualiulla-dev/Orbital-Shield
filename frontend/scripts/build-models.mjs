/**
 * Builds the 3D model library in public/models and its manifest.
 *
 *   node scripts/build-models.mjs [--nasa "<path to NASA-3D-Resources/3D Models>"]
 *
 * NASA models are decoded (Draco), simplified, centred, normalised to a unit
 * largest dimension, their textures resized to ≤1024 px (WebP) and meshopt-
 * compressed. Procedural models are generated here from three.js primitives.
 * Without --nasa, previously built NASA files are kept and only listed.
 *
 * Model frame (all models): +X along-track, +Y zenith (away from Earth), −Y nadir,
 * +Z cross-track. Geometry is normalised so the largest dimension is 1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, getBounds, meshopt, prune, simplify, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';
import { NASA_MODELS, PROCEDURAL_MODELS } from './models.config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, '../public/models');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const NASA_DIR = arg('--nasa');

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
  'draco3d.encoder': await draco3d.createEncoderModule(),
  'meshopt.encoder': MeshoptEncoder,
});

// ------------------------------------------------------------------ materials
// Physically based values; the renderer keeps these and adds lighting/eclipse.
const MATERIALS = {
  solar_cell: { color: [0.03, 0.045, 0.085], metal: 0.35, rough: 0.3 },      // blue-black photovoltaic
  solar_back: { color: [0.42, 0.43, 0.45], metal: 0.55, rough: 0.55 },
  frame: { color: [0.55, 0.56, 0.58], metal: 0.7, rough: 0.45 },
  mli_gold: { color: [0.78, 0.56, 0.2], metal: 0.9, rough: 0.38 },           // multi-layer insulation
  mli_silver: { color: [0.74, 0.75, 0.77], metal: 0.85, rough: 0.36 },
  white_blanket: { color: [0.84, 0.84, 0.82], metal: 0.0, rough: 0.78 },
  body_dark: { color: [0.16, 0.165, 0.175], metal: 0.55, rough: 0.5 },
  antenna_dark: { color: [0.09, 0.09, 0.1], metal: 0.2, rough: 0.62 },
  antenna_white: { color: [0.88, 0.88, 0.86], metal: 0.05, rough: 0.6 },
  radiator: { color: [0.9, 0.91, 0.92], metal: 0.05, rough: 0.35 },
  stage_white: { color: [0.8, 0.8, 0.78], metal: 0.15, rough: 0.62 },
  stage_dark: { color: [0.2, 0.2, 0.21], metal: 0.5, rough: 0.5 },
  nozzle: { color: [0.26, 0.23, 0.21], metal: 0.85, rough: 0.35 },
  fragment: { color: [0.5, 0.5, 0.52], metal: 0.65, rough: 0.5 },
  foil: { color: [0.72, 0.55, 0.24], metal: 0.85, rough: 0.42 },
  unknown: { color: [0.55, 0.56, 0.58], metal: 0.3, rough: 0.6 },
};

// ------------------------------------------------------------------ geometry helpers
function prep(g) {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.deleteAttribute('uv');
  ng.deleteAttribute('uv1');
  ng.computeVertexNormals();
  return ng;
}
function box(w, h, d, x = 0, y = 0, z = 0, rot) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rot)));
  g.translate(x, y, z);
  return prep(g);
}
function cyl(rTop, rBot, h, seg, x = 0, y = 0, z = 0, rot = [0, 0, 0], open = false) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rot)));
  g.translate(x, y, z);
  return prep(g);
}
function disc(r, depth, seg, x, y, z, rot = [0, 0, 0]) {
  // shallow dish: a cone with a very low height reads as a parabolic reflector at these scales
  const g = new THREE.ConeGeometry(r, depth, seg, 1, true);
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rot)));
  g.translate(x, y, z);
  return prep(g);
}
/** Solar wing along +Z from the origin (pivot): `panels` panels of size w (X) × l (Z) with gaps. */
function wing(panels, w, l, gap, boom, detail, sign = 1) {
  const parts = [];
  const t = 0.035;
  for (let i = 0; i < panels; i++) {
    const zc = sign * (boom + i * (l + gap) + l / 2);
    parts.push(['solar_cell', box(w, t, l, 0, t / 2 + 0.002, zc)]);
    parts.push(['solar_back', box(w, t * 0.6, l, 0, -t * 0.3, zc)]);
    if (detail) {
      parts.push(['frame', box(w + 0.04, t * 1.2, 0.04, 0, 0, zc - sign * (l / 2))]);
      parts.push(['frame', box(w + 0.04, t * 1.2, 0.04, 0, 0, zc + sign * (l / 2))]);
    }
  }
  parts.push(['frame', cyl(0.04, 0.04, boom, detail ? 8 : 4, 0, 0, sign * boom / 2, [Math.PI / 2, 0, 0])]);
  return parts;
}

// ------------------------------------------------------------------ procedural builders
// Each returns { body: [[mat, geom]...], arrays: [{ pivot:[x,y,z], axis:'z'|'y', parts }] } in metres.
const BUILDERS = {
  starlink(detail) {
    const body = [['body_dark', box(2.8, 0.22, 1.4)]];
    if (detail) {
      for (let i = 0; i < 4; i++) body.push(['antenna_dark', box(0.55, 0.03, 0.55, -1.0 + i * 0.66, -0.125, 0)]);
      body.push(['frame', box(0.3, 0.06, 0.2, -1.2, 0.14, 0.45)]);       // star tracker / thruster housing
    }
    // single array hinged at the +X end, extending zenith-ward ("shark fin"), turning about its long axis
    const arr = [];
    const segs = detail ? 6 : 1;
    const L = 8.0, W = 2.6, gap = detail ? 0.05 : 0;
    const segL = (L - gap * (segs - 1)) / segs;
    for (let i = 0; i < segs; i++) {
      const yc = 0.35 + i * (segL + gap) + segL / 2;
      arr.push(['solar_cell', box(0.035, segL, W, 0.02, yc, 0)]);
      arr.push(['solar_back', box(0.02, segL, W, -0.01, yc, 0)]);
    }
    arr.push(['frame', box(0.06, 0.35, 0.06, 0, 0.17, 0)]);
    return { body, arrays: [{ pivot: [1.45, 0.11, 0], axis: 'y', parts: arr }] };
  },
  oneweb(detail) {
    const body = [['mli_silver', box(1.0, 1.2, 1.0)]];
    if (detail) {
      body.push(['antenna_white', box(0.35, 0.25, 0.35, 0.22, -0.72, 0.22)]);
      body.push(['antenna_white', box(0.35, 0.25, 0.35, -0.22, -0.72, -0.22)]);
      body.push(['mli_gold', box(1.02, 0.3, 1.02, 0, 0.5, 0)]);
      body.push(['radiator', box(0.02, 0.9, 0.8, 0.51, 0, 0)]);
    }
    const mk = (sign) => ({ pivot: [0, 0.1, sign * 0.5], axis: 'z', parts: wing(2, 0.95, 1.0, 0.04, 0.25, detail, sign) });
    return { body, arrays: [mk(1), mk(-1)] };
  },
  gps(detail) {
    // GPS III fact sheet: 97 in wide (2.46 m, Z), 70 in deep (1.78 m, X), 134 in high (3.40 m, Y)
    const body = [['mli_gold', box(1.78, 3.4, 2.46)]];
    if (detail) {
      body.push(['antenna_white', cyl(0.75, 0.75, 0.08, 24, 0, -1.74, 0)]);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        body.push(['antenna_white', cyl(0.05, 0.05, 0.35, 6, Math.cos(a) * 0.55, -1.95, Math.sin(a) * 0.55)]);
      }
      body.push(['radiator', box(0.02, 3.0, 2.2, 0.9, 0, 0)]);
      body.push(['radiator', box(0.02, 3.0, 2.2, -0.9, 0, 0)]);
    }
    const mk = (sign) => ({ pivot: [0, 0.4, sign * 1.23], axis: 'z', parts: wing(3, 1.7, 1.75, 0.05, 0.6, detail, sign) });
    return { body, arrays: [mk(1), mk(-1)] };
  },
  galileo(detail) {
    // ESA: body 2.5 × 1.2 × 1.1 m; 1.4 m L-band antenna facing Earth; two 1 × 5 m wings, 14.67 m span
    const body = [['mli_silver', box(1.1, 2.5, 1.2)], ['mli_gold', box(1.12, 0.6, 1.22, 0, 0.9, 0)]];
    if (detail) {
      body.push(['antenna_white', cyl(0.7, 0.7, 0.1, 28, 0, -1.3, 0)]);
      body.push(['radiator', box(0.02, 2.2, 1.0, 0.56, 0, 0)]);
      body.push(['frame', cyl(0.06, 0.06, 0.4, 8, 0, 1.45, 0)]);
    }
    const mk = (sign) => ({ pivot: [0, 0.2, sign * 0.6], axis: 'z', parts: wing(2, 1.0, 2.48, 0.04, 1.73, detail, sign) });
    return { body, arrays: [mk(1), mk(-1)] };
  },
  payload(detail) {
    const body = [['mli_gold', box(1.6, 1.6, 1.6)]];
    if (detail) {
      body.push(['antenna_white', disc(0.6, 0.18, 24, 0, -0.95, 0, [Math.PI, 0, 0])]);
      body.push(['radiator', box(0.02, 1.4, 1.4, 0.81, 0, 0)]);
      body.push(['frame', cyl(0.03, 0.03, 0.5, 6, -0.5, 1.05, 0.5)]);
    }
    const mk = (sign) => ({ pivot: [0, 0, sign * 0.8], axis: 'z', parts: wing(2, 1.2, 1.5, 0.05, 0.4, detail, sign) });
    return { body, arrays: [mk(1), mk(-1)] };
  },
  rocketBody(detail) {
    const seg = detail ? 28 : 10;
    const body = [
      ['stage_white', cyl(1.5, 1.5, 6.0, seg, 0, 0, 0, [0, 0, Math.PI / 2])],
      ['stage_dark', cyl(1.5, 1.5, 0.6, seg, 3.3, 0, 0, [0, 0, Math.PI / 2])],
      ['nozzle', cyl(0.25, 0.9, 1.6, seg, -3.8, 0, 0, [0, 0, Math.PI / 2], true)],
      ['stage_dark', cyl(1.2, 1.5, 0.4, seg, -3.2, 0, 0, [0, 0, Math.PI / 2])],
    ];
    if (detail) {
      body.push(['stage_dark', box(0.4, 0.25, 0.25, 1.5, 1.55, 0)]);
      body.push(['frame', cyl(1.52, 1.52, 0.05, seg, 1.0, 0, 0, [0, 0, Math.PI / 2])]);
      body.push(['frame', cyl(1.52, 1.52, 0.05, seg, -1.0, 0, 0, [0, 0, Math.PI / 2])]);
    }
    return { body, arrays: [] };
  },
  debris(detail) {
    // A torn, bent plate (typical of fragmentation debris) with a small irregular chunk.
    const rng = mulberry(7);
    const plate = new THREE.BoxGeometry(1.0, 0.04, 0.62, 4, 1, 3);
    const p = plate.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i);
      const bend = 0.22 * Math.sin(x * 2.4) + 0.12 * z * x;               // crumple
      const tear = Math.abs(z) > 0.25 ? (rng() - 0.5) * 0.18 : 0;         // ragged edges
      p.setXYZ(i, x + (rng() - 0.5) * 0.05, p.getY(i) + bend, z + tear);
    }
    const body = [['fragment', prep(plate)]];
    if (detail) {
      const chunk = new THREE.IcosahedronGeometry(0.16, 0);
      const c = chunk.attributes.position;
      for (let i = 0; i < c.count; i++) c.setXYZ(i, c.getX(i) * (0.8 + rng() * 0.5) + 0.42, c.getY(i) * (0.6 + rng() * 0.4) + 0.1, c.getZ(i) * (0.8 + rng() * 0.5) - 0.12);
      body.push(['foil', prep(chunk)]);
    }
    return { body, arrays: [] };
  },
  unknown(detail) {
    const g = new THREE.DodecahedronGeometry(0.5, detail ? 0 : 0);
    g.scale(1.0, 0.8, 0.9);
    return { body: [['unknown', prep(g)]], arrays: [] };
  },
};

function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ glTF assembly
function makeMaterial(doc, cache, name) {
  if (cache[name]) return cache[name];
  const m = MATERIALS[name];
  cache[name] = doc.createMaterial(name).setBaseColorFactor([...m.color, 1]).setMetallicFactor(m.metal)
    .setRoughnessFactor(m.rough).setDoubleSided(true);
  return cache[name];
}
function meshFromParts(doc, buffer, cache, name, parts, scale, offset = [0, 0, 0]) {
  const byMat = new Map();
  for (const [mat, g] of parts) {
    const gg = g.clone();
    gg.translate(-offset[0], -offset[1], -offset[2]);
    gg.scale(scale, scale, scale);
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat).push(gg);
  }
  const mesh = doc.createMesh(name);
  let tris = 0;
  for (const [mat, list] of byMat) {
    const g = mergeGeometries(list, false);
    const pos = g.getAttribute('position').array;
    const nor = g.getAttribute('normal').array;
    tris += pos.length / 9;
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buffer))
      .setMaterial(makeMaterial(doc, cache, mat));
    mesh.addPrimitive(prim);
  }
  return { mesh, tris };
}
function boundsOf(model) {
  const b = new THREE.Box3();
  const all = [...model.body.map((p) => p[1])];
  for (const a of model.arrays) for (const [, g] of a.parts) {
    const gg = g.clone();
    gg.translate(...a.pivot);
    all.push(gg);
  }
  for (const g of all) { g.computeBoundingBox(); b.union(g.boundingBox); }
  return b;
}
async function writeProcedural(def, detail) {
  const model = BUILDERS[def.builder](detail);
  const b = boundsOf(model);
  const size = b.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  const center = b.getCenter(new THREE.Vector3());
  const k = 1 / maxDim;
  const doc = new Document();
  const buffer = doc.createBuffer();
  const cache = {};
  const scene = doc.createScene('model');
  const { mesh: bodyMesh, tris: bt } = meshFromParts(doc, buffer, cache, 'body', model.body, k, center.toArray());
  scene.addChild(doc.createNode('body').setMesh(bodyMesh));
  let tris = bt;
  model.arrays.forEach((a, i) => {
    const { mesh, tris: at } = meshFromParts(doc, buffer, cache, `array_${i}`, a.parts, k);
    tris += at;
    const pv = [(a.pivot[0] - center.x) * k, (a.pivot[1] - center.y) * k, (a.pivot[2] - center.z) * k];
    scene.addChild(doc.createNode(`array_${i}`).setMesh(mesh).setTranslation(pv).setExtras({ axis: a.axis }));
  });
  await doc.transform(dedup(), weld(), prune());
  const file = path.join(OUT, 'procedural', `${def.id}${detail ? '' : '.lod1'}.glb`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await io.write(file, doc);
  return { file, tris: Math.round(tris), dims_m: size.toArray().map((v) => +v.toFixed(2)), arrays: model.arrays.length };
}

async function processNasa(def, rel, target, maxError = 0.004) {
  const src = path.join(NASA_DIR, rel);
  const doc = await io.read(src);
  const root = doc.getRoot();
  // Geometry is decoded on read; re-encode with meshopt only (no Draco decoder needed in the browser).
  for (const ext of root.listExtensionsUsed()) if (ext.extensionName === 'KHR_draco_mesh_compression') ext.dispose();
  if (def.drop_nodes && rel === def.file) {
    for (const n of root.listNodes()) {
      if (def.drop_nodes.some((p) => (n.getName() || '').startsWith(p))) n.dispose();
    }
  }
  let tris = 0;
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
    const idx = p.getIndices();
    tris += idx ? idx.getCount() / 3 : p.getAttribute('POSITION').getCount() / 3;
  }
  const scene = root.getDefaultScene() || root.listScenes()[0];
  const b = getBounds(scene);
  const size = b.max.map((v, i) => v - b.min[i]);
  const maxDim = Math.max(...size);
  const ctr = b.max.map((v, i) => (v + b.min[i]) / 2);
  const wrap = doc.createNode('normalise').setScale([1 / maxDim, 1 / maxDim, 1 / maxDim])
    .setTranslation(ctr.map((c) => -c / maxDim));
  for (const child of scene.listChildren()) { scene.removeChild(child); wrap.addChild(child); }
  const euler = rel === def.file ? def.euler_deg : def.far_euler_deg;
  if (euler && euler.some((v) => v)) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...euler.map((d) => (d * Math.PI) / 180), 'XYZ'));
    const orient = doc.createNode('orient').setRotation([q.x, q.y, q.z, q.w]);
    orient.addChild(wrap);
    scene.addChild(orient);
  } else scene.addChild(wrap);
  const ratio = Math.min(1, target / tris);
  const steps = [dedup(), prune(), weld()];
  if (ratio < 0.98) steps.push(simplify({ simplifier: MeshoptSimplifier, ratio, error: maxError, lockBorder: false }));
  steps.push(textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }));
  steps.push(prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await doc.transform(...steps);
  let after = 0;
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
    const idx = p.getIndices();
    after += idx ? idx.getCount() / 3 : p.getAttribute('POSITION').getCount() / 3;
  }
  return { doc, trisBefore: Math.round(tris), tris: Math.round(after) };
}

// ------------------------------------------------------------------ main
fs.mkdirSync(OUT, { recursive: true });
const manifest = {
  version: 1,
  generated_at: new Date().toISOString(),
  frame: '+X along-track, +Y zenith, -Y nadir, +Z cross-track; geometry normalised to a largest dimension of 1',
  accuracy_levels: {
    exact: 'Verified model of the identified spacecraft (or of an identical spacecraft series).',
    representative: 'Model of the spacecraft family or class; details and generation may differ from the object.',
    generic: 'Generalised geometry used when no more specific information is available.',
  },
  models: [],
};
const sizeOf = (f) => fs.statSync(f).size;
const relOut = (f) => '/models/' + path.relative(OUT, f).split(path.sep).join('/');

for (const def of PROCEDURAL_MODELS) {
  const lod0 = await writeProcedural(def, true);
  const lod1 = await writeProcedural(def, false);
  manifest.models.push({
    id: def.id, name: def.name, family: def.family, accuracy: def.accuracy, kind: 'procedural',
    asset: relOut(lod0.file), lod1: relOut(lod1.file),
    bytes: sizeOf(lod0.file) + sizeOf(lod1.file), triangles: { lod0: lod0.tris, lod1: lod1.tris },
    arrays: lod0.arrays, dims_m: lod0.dims_m, size_m: def.size_m ?? null, size_ref: def.size_ref ?? null,
    generation: def.generation ?? null, note: def.note, references: def.references ?? [],
    source: def.source, match: def.match, orientation: { euler_deg: [0, 0, 0] },
  });
  console.log(`procedural ${def.id.padEnd(12)} lod0 ${String(lod0.tris).padStart(5)} tris, lod1 ${String(lod1.tris).padStart(4)} tris`);
}

for (const def of NASA_MODELS) {
  const out = path.join(OUT, 'nasa', `${def.id}.glb`);
  const outFar = def.far ? path.join(OUT, 'nasa', `${def.id}.lod1.glb`) : null;
  let info = {};
  if (NASA_DIR) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const r = await processNasa(def, def.file, def.id === 'iss' ? 90000 : 40000, def.simplify_error ?? 0.004);
    await io.write(out, r.doc);
    info = { trisBefore: r.trisBefore, tris: r.tris };
    if (outFar) {
      const f = await processNasa(def, def.far, 4000);
      await io.write(outFar, f.doc);
      info.trisFar = f.tris;
    }
    console.log(`nasa ${def.id.padEnd(12)} ${r.trisBefore} -> ${r.tris} tris, ${(sizeOf(out) / 1024).toFixed(0)} KB`);
  } else if (!fs.existsSync(out)) {
    console.warn(`skip ${def.id}: not built (run with --nasa)`);
    continue;
  }
  const prev = (globalThis.__prev ??= (() => {
    try { return JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8')); } catch { return { models: [] }; }
  })()).models.find((m) => m.id === def.id);
  manifest.models.push({
    id: def.id, name: def.name, family: def.family, accuracy: def.accuracy, kind: 'nasa',
    asset: relOut(out), lod1: outFar ? relOut(outFar) : null,
    bytes: sizeOf(out) + (outFar && fs.existsSync(outFar) ? sizeOf(outFar) : 0),
    triangles: { lod0: info.tris ?? prev?.triangles?.lod0 ?? null, source: info.trisBefore ?? prev?.triangles?.source ?? null,
      lod1: info.trisFar ?? prev?.triangles?.lod1 ?? null },
    arrays: 0, size_m: def.size_m ?? null, size_ref: def.size_ref ?? null, generation: def.generation ?? null,
    note: def.note ?? null, references: [],
    source: { ...def.source, file: `3D Models/${def.file}` }, match: def.match, orientation: { euler_deg: def.euler_deg ?? [0, 0, 0], applied: 'baked into the asset' },
  });
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`manifest: ${manifest.models.length} models, ${(manifest.models.reduce((a, m) => a + m.bytes, 0) / 1048576).toFixed(1)} MB`);

// Human-readable attribution next to the assets.
const lines = [
  '# 3D model attribution', '',
  'Generated by `scripts/build-models.mjs` together with `manifest.json`. Accuracy levels:', '',
  ...Object.entries(manifest.accuracy_levels).map(([k, v]) => `- **${k}**: ${v}`), '',
  '## NASA 3D Resources', '',
  'Source: https://github.com/nasa/NASA-3D-Resources. The repository states that its assets are free to use and without copyright;',
  'NASA media usage guidelines apply (https://www.nasa.gov/nasa-brand-center/images-and-media): credit NASA and do not imply',
  'NASA endorsement. The repository metadata lists the NASA Open Source Agreement 1.3. Files were converted (simplified,',
  'textures re-encoded as WebP, meshopt compression); geometry was not otherwise altered except where noted.', '',
  '| Model | Accuracy | Source file | Notes |', '|---|---|---|---|',
  ...manifest.models.filter((m) => m.kind === 'nasa').map((m) => `| ${m.name} | ${m.accuracy} | ${m.source.file ?? ''} | ${m.note ?? ''} |`), '',
  '## OrbitalShield procedural models', '',
  'Built from code in this repository from public descriptions; part of OrbitalShield. They are approximations.', '',
  '| Model | Accuracy | Generation | References |', '|---|---|---|---|',
  ...manifest.models.filter((m) => m.kind === 'procedural').map((m) => `| ${m.name} | ${m.accuracy} | ${m.generation ?? ''} | ${(m.references ?? []).join('; ')} |`), '',
];
fs.writeFileSync(path.join(OUT, 'ATTRIBUTION.md'), lines.join('\n'));
