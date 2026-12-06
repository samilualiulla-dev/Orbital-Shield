/**
 * Draws every tracked object as a 3D model.
 *
 * - One InstancedMesh per model family and level of detail (far: lod1, near: lod0); up to six of the
 *   largest-on-screen objects get their full GLB model (NASA or procedural) instead.
 * - Positions come from SGP4 (worker) advanced to the current frame; they are never altered for display.
 *   Only the drawn size changes: Scientific scale = true size (ESA DISCOS dimension, model reference size,
 *   or a flagged nominal size); Visibility scale = at least a few pixels on screen.
 * - Attitude is nominal: payloads Earth-pointing (+X along-track, +Y zenith), solar arrays turned to the
 *   Sun; rocket bodies and debris keep a fixed arbitrary orientation (their attitude is unknown).
 * - Lighting: one directional Sun; objects inside Earth's shadow cylinder receive no direct light.
 * - Category/status colour is a separate outline layer, so models keep their real material colours.
 * - Instances are written relative to a floating origin (the camera target) for metre-level precision.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CATEGORY, UI } from '@/lib/colors';
import { EARTH_R, sunDirectionScene } from './coords';
import { loadFamily, loadGLTF, type FamilyGeometry, type Part } from './models/loader';
import { resolveModel } from './models/resolve';
import type { Manifest, ResolvedModel } from './models/types';
import type { Kinematics, SceneObjects } from './sceneData';

export type ScaleMode = 'visibility' | 'scientific';
export type ColorMode = 'category' | 'status' | 'none';
export interface Emphasis { indices: number[]; colors: string[] }
export interface ScaleInfo { index: number; drawnM: number; trueM: number; sizeKind: 'ESA DISCOS' | 'model reference' | 'nominal'; sunlit: boolean }

/** Display sizes used only when the true size is unknown; always reported as nominal. */
export const NOMINAL_SIZE_M: Record<string, number> = { payload: 3, 'rocket-body': 8, debris: 0.5, unknown: 1 };
const M_TO_SCENE = 1e-6;          // 1 scene unit = 1000 km
export type DetailLevel = 'high' | 'standard' | 'low';
/** lod0: projected size (px) above which the detailed instanced mesh is used; full: above which the full
 *  GLB model replaces the instance (specific: for objects with an exact/representative NASA model). */
const DETAIL: Record<DetailLevel, { lod0: number; full: number; specific: number; slots: number }> = {
  high: { lod0: 16, full: 48, specific: 12, slots: 8 },
  standard: { lod0: 26, full: 70, specific: 16, slots: 6 },
  low: { lod0: Infinity, full: Infinity, specific: Infinity, slots: 1 },
};
const LOD0_CAP = 3000;

const STATUS_COLOR: Record<string, string> = {
  'payload-active': UI.success, 'payload-inactive': UI.neutral, 'payload-unknown-status': '#6E7A86',
  'rocket-body': UI.neutral, debris: UI.neutral, unknown: '#6E7A86',
};

// ------------------------------------------------------------------ materials

function patchLit(src: THREE.Material, mode: 'instanced' | 'uniform') {
  const m = src.clone() as THREE.MeshStandardMaterial;
  const uniforms = { uLit: { value: 1 }, uState: { value: 1 } };
  m.onBeforeCompile = (sh) => {
    if (mode === 'uniform') { sh.uniforms.uLit = uniforms.uLit; sh.uniforms.uState = uniforms.uState; }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${mode === 'instanced' ? 'attribute float aLit;\nattribute float aState;' : 'uniform float uLit;\nuniform float uState;'}\nvarying float vLit;\nvarying float vState;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${mode === 'instanced' ? 'vLit = aLit; vState = aState;' : 'vLit = uLit; vState = uState;'}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLit;\nvarying float vState;')
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= vLit;\nreflectedLight.directSpecular *= vLit;')
      .replace('#include <opaque_fragment>', 'outgoingLight *= vState;\n#include <opaque_fragment>');
  };
  m.customProgramCacheKey = () => `os-lit-${mode}`;
  m.userData.lit = uniforms;
  return m;
}

const outlineVert = /* glsl */ `
attribute vec4 aHalo;
uniform float uWpp;
varying vec3 vColor; varying float vW;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  vColor = aHalo.rgb; vW = aHalo.w;
  vec4 c = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float s = max(length(instanceMatrix[0].xyz), 1e-12);
  float grow = aHalo.w * uWpp * max(-c.z, 1e-9) / s;
  vec4 mv = modelViewMatrix * instanceMatrix * vec4(position + normal * grow, 1.0);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;
const outlineFrag = /* glsl */ `
varying vec3 vColor; varying float vW;
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  if (vW <= 0.0) discard;
  gl_FragColor = vec4(vColor, 0.95);
  #include <colorspace_fragment>
}`;

function smoothNormals(g: THREE.BufferGeometry): THREE.BufferAttribute {
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const acc = new Map<string, number[]>();
  const keys: string[] = [];
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
    keys.push(k);
    const a = acc.get(k) ?? [0, 0, 0];
    a[0] += nor.getX(i); a[1] += nor.getY(i); a[2] += nor.getZ(i);
    acc.set(k, a);
  }
  const out = new Float32Array(pos.count * 3);
  keys.forEach((k, i) => {
    const a = acc.get(k)!;
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    out[i * 3] = a[0] / l; out[i * 3 + 1] = a[1] / l; out[i * 3 + 2] = a[2] / l;
  });
  return new THREE.BufferAttribute(out, 3);
}

// ------------------------------------------------------------------ instanced families

interface LodMesh {
  group: THREE.Group;
  body: THREE.InstancedMesh;
  arrays: { mesh: THREE.InstancedMesh; pivot: THREE.Vector3; axis: 'y' | 'z' }[];
  outline: THREE.InstancedMesh;
  lit: THREE.InstancedBufferAttribute; state: THREE.InstancedBufferAttribute; halo: THREE.InstancedBufferAttribute;
  cap: number; n: number;
}
interface Family { id: string; lod: [LodMesh | null, LodMesh | null] }

function buildLod(geo: FamilyGeometry, cap: number, outlineMat: THREE.ShaderMaterial): LodMesh {
  const lit = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
  const state = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
  const halo = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const mk = (part: Part) => {
    const g = part.geometry.clone();
    g.setAttribute('aLit', lit);
    g.setAttribute('aState', state);
    const mats = part.materials.map((m) => patchLit(m, 'instanced'));
    const mesh = new THREE.InstancedMesh(g, mats.length === 1 ? mats[0] : mats, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  };
  const body = mk(geo.body);
  const arrays = geo.arrays.map((a) => ({ mesh: mk(a.part), pivot: a.pivot, axis: a.axis }));
  const og = new THREE.BufferGeometry();
  og.setAttribute('position', body.geometry.getAttribute('position'));
  og.setAttribute('normal', smoothNormals(body.geometry));
  og.setAttribute('aHalo', halo);
  const outline = new THREE.InstancedMesh(og, outlineMat, cap);
  outline.instanceMatrix = body.instanceMatrix;
  outline.frustumCulled = false;
  outline.count = 0;
  outline.renderOrder = 2;
  const group = new THREE.Group();
  group.add(body, ...arrays.map((a) => a.mesh), outline);
  return { group, body, arrays, outline, lit, state, halo, cap, n: 0 };
}

// ------------------------------------------------------------------ per-object static data

interface Static {
  resolved: ResolvedModel[];
  fam: Int16Array;
  famIds: string[];
  famCount: number[];
  trueM: Float32Array;
  sizeKind: Uint8Array;       // 0 DISCOS, 1 model reference, 2 nominal
  tumble: Float32Array;       // 9 per object (rotation columns); NaN marks Earth-pointing objects
  specific: Uint8Array;       // 1 = exact/representative NASA model available for detail view
  cat: Float32Array; status: Float32Array; // linear RGB
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function buildStatic(objs: SceneObjects, manifest: Manifest): Static {
  const n = objs.norad.length;
  const famIds = manifest.models.filter((m) => m.kind === 'procedural').map((m) => m.id);
  const famIndex = new Map(famIds.map((id, k) => [id, k]));
  const s: Static = {
    resolved: new Array(n), fam: new Int16Array(n), famIds, famCount: famIds.map(() => 0),
    trueM: new Float32Array(n), sizeKind: new Uint8Array(n), tumble: new Float32Array(n * 9).fill(NaN),
    specific: new Uint8Array(n), cat: new Float32Array(n * 3), status: new Float32Array(n * 3),
  };
  const c = new THREE.Color();
  const q = new THREE.Quaternion();
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const r = resolveModel({
      norad: objs.norad[i], name: objs.name[i], objectType: objs.objectType[i], category: objs.category[i],
      regime: objs.regime[i], groups: objs.groups[i], sizeM: Number.isFinite(objs.sizeM[i]) ? objs.sizeM[i] : null,
      shape: objs.shape[i], assigned: objs.model[i], synthetic: !!objs.synthetic[i],
    }, manifest);
    s.resolved[i] = r;
    const cls = r.model.kind === 'procedural' ? r.model.id
      : objs.category[i] === 'rocket-body' ? 'rocket-body' : objs.category[i] === 'debris' ? 'debris'
        : objs.category[i].startsWith('payload') ? 'payload' : 'unknown';
    const fk = famIndex.get(cls) ?? famIndex.get('unknown') ?? 0;
    s.fam[i] = fk;
    s.famCount[fk]++;
    s.specific[i] = r.model.kind === 'nasa' && r.accuracy !== 'generic' ? 1 : 0;
    const nominalKey = objs.category[i] === 'rocket-body' ? 'rocket-body' : objs.category[i] === 'debris' ? 'debris'
      : objs.category[i].startsWith('payload') ? 'payload' : 'unknown';
    if (r.sizeM) { s.trueM[i] = r.sizeM; s.sizeKind[i] = r.sizeSource === 'ESA DISCOS' ? 0 : 1; }
    else { s.trueM[i] = NOMINAL_SIZE_M[nominalKey]; s.sizeKind[i] = 2; }
    if (nominalKey !== 'payload') {
      const rnd = mulberry(objs.norad[i] * 2654435761);
      q.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
      m4.makeRotationFromQuaternion(q);
      const e = m4.elements;
      s.tumble.set([e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]], i * 9);
    }
    c.set((CATEGORY[objs.category[i]] ?? CATEGORY.unknown).color).convertSRGBToLinear();
    s.cat.set([c.r, c.g, c.b], i * 3);
    c.set(STATUS_COLOR[objs.category[i]] ?? UI.neutral).convertSRGBToLinear();
    s.status.set([c.r, c.g, c.b], i * 3);
  }
  return s;
}

// ------------------------------------------------------------------ detailed single models

interface DetailEntry { obj: THREE.Object3D; arrays: { node: THREE.Object3D; axis: 'y' | 'z'; base: THREE.Quaternion }[]; lit: { value: number }[]; state: { value: number }[] }

function DetailModel({ url, index, registry }: { url: string; index: number; registry: MutableRefObject<Map<number, DetailEntry>> }) {
  const [gltf, setGltf] = useState<GLTF | null>(null);
  useEffect(() => { let live = true; loadGLTF(url).then((g) => live && setGltf(g)).catch(() => undefined); return () => { live = false; }; }, [url]);
  const entry = useMemo<DetailEntry | null>(() => {
    if (!gltf) return null;
    const obj = gltf.scene.clone(true);
    const lit: { value: number }[] = [];
    const state: { value: number }[] = [];
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((x) => {
        const p = patchLit(x, 'uniform');
        lit.push(p.userData.lit.uLit);
        state.push(p.userData.lit.uState);
        return p;
      });
      m.material = mats.length === 1 ? mats[0] : mats;
      m.frustumCulled = false;
    });
    const arrays: DetailEntry['arrays'] = [];
    obj.children.forEach((ch) => {
      if (/^array_\d+$/.test(ch.name)) arrays.push({ node: ch, axis: ch.userData?.axis === 'y' ? 'y' : 'z', base: ch.quaternion.clone() });
    });
    obj.matrixAutoUpdate = false;
    obj.visible = false;
    return { obj, arrays, lit, state };
  }, [gltf]);
  useEffect(() => {
    if (!entry) return;
    registry.current.set(index, entry);
    return () => { registry.current.delete(index); };
  }, [entry, index, registry]);
  return entry ? <primitive object={entry.obj} /> : null;
}

// ------------------------------------------------------------------ layer

export function SpacecraftLayer({ objs, manifest, kin, visible, selectedIndex, scaleMode, colorMode, emphasis, minPx, origin, onScale, detail = 'standard', selDrawn }: {
  objs: SceneObjects; manifest: Manifest; kin: MutableRefObject<Kinematics | null>; visible: (i: number) => boolean;
  selectedIndex: number; scaleMode: ScaleMode; colorMode: ColorMode; emphasis?: Emphasis | null; minPx: number; detail?: DetailLevel;
  selDrawn?: MutableRefObject<number>;
  origin: MutableRefObject<THREE.Vector3>; onScale?: (s: ScaleInfo | null) => void;
}) {
  const { camera, size } = useThree();
  const stat = useMemo(() => buildStatic(objs, manifest), [objs, manifest]);
  const outlineMat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: outlineVert, fragmentShader: outlineFrag, uniforms: { uWpp: { value: 0.001 } },
    side: THREE.BackSide, transparent: true, depthWrite: false,
  }), []);
  const root = useMemo(() => new THREE.Group(), []);
  const fams = useRef<Family[]>([]);
  const [, setLoaded] = useState(0);

  // Load the instanced families that this catalogue uses (both levels of detail), lazily.
  useEffect(() => {
    let live = true;
    const list: Family[] = stat.famIds.map((id) => ({ id, lod: [null, null] }));
    fams.current = list;
    stat.famIds.forEach((id, k) => {
      const count = stat.famCount[k];
      if (!count) return;
      const def = manifest.models.find((m) => m.id === id)!;
      const urls: [string, string] = [def.asset, def.lod1 ?? def.asset];
      urls.forEach((url, lod) => {
        loadFamily(url).then((geo) => {
          if (!live) return;
          const mesh = buildLod(geo, lod === 0 ? Math.min(count, LOD0_CAP) : count, outlineMat);
          list[k].lod[lod as 0 | 1] = mesh;
          root.add(mesh.group);
          setLoaded((x) => x + 1);
        }).catch((e) => console.warn('model family failed to load', id, e));
      });
    });
    return () => {
      live = false;
      for (const f of list) for (const l of f.lod) if (l) { root.remove(l.group); l.body.geometry.dispose(); l.arrays.forEach((a) => a.mesh.geometry.dispose()); l.outline.geometry.dispose(); }
    };
  }, [stat, manifest, root, outlineMat]);

  // Visible flags cached as a typed array (the predicate is called once per change, not per frame).
  const vis = useMemo(() => {
    const v = new Uint8Array(objs.norad.length);
    for (let i = 0; i < v.length; i++) v[i] = visible(i) ? 1 : 0;
    return v;
  }, [objs, visible]);

  // Emphasis (conjunction mode): chosen objects keep their halo in the event colour; others are dimmed.
  const emph = useMemo(() => {
    if (!emphasis?.indices.length) return null;
    const m = new Map<number, [number, number, number]>();
    const c = new THREE.Color();
    emphasis.indices.forEach((i, k) => { c.set(emphasis.colors[k] ?? UI.text1).convertSRGBToLinear(); m.set(i, [c.r, c.g, c.b]); });
    return m;
  }, [emphasis]);

  const detailReg = useRef(new Map<number, DetailEntry>());
  const [slots, setSlots] = useState<number[]>([]);
  const slotKey = useRef('');
  const lastSlotPick = useRef(0);
  const lastScale = useRef(0);
  const sel = useMemo(() => new THREE.Color(UI.text1).convertSRGBToLinear(), []);
  const tmp = useMemo(() => ({ frustum: new THREE.Frustum(), m: new THREE.Matrix4(), cand: [] as [number, number][] }), []);

  useFrame(() => {
    const k = kin.current;
    if (!k?.valid || k.n !== objs.norad.length) return;
    const t0 = import.meta.env.DEV ? performance.now() : 0;
    const cam = camera as THREE.PerspectiveCamera;
    const wpp1 = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / Math.max(1, size.height);
    outlineMat.uniforms.uWpp.value = wpp1;
    tmp.frustum.setFromProjectionMatrix(tmp.m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const planes = tmp.frustum.planes;
    const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
    const O = origin.current;
    root.position.copy(O);
    root.updateMatrixWorld();
    const sd = sunDirectionScene(new Date(k.time));
    const [sx, sy, sz] = sd;
    const scientific = scaleMode === 'scientific';
    const D = DETAIL[detail];
    const R2 = (EARTH_R * 0.999) ** 2;
    const pos = k.pos, vel = k.vel, ok = k.ok;
    const n = k.n;
    const reg = detailReg.current;
    const pickSlots = performance.now() - lastSlotPick.current > 250;
    if (pickSlots) tmp.cand.length = 0;
    for (const f of fams.current) for (const l of f.lod) if (l) l.n = 0;
    for (const d of reg.values()) d.obj.visible = false; // shown again below only if placed this frame

    let selInfo: ScaleInfo | null = null;
    for (let i = 0; i < n; i++) {
      if (!ok[i] || !vis[i]) continue;
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
      const dx = px - cx, dy = py - cy, dz = pz - cz;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const wpp = wpp1 * dist;
      const sTrue = stat.trueM[i] * M_TO_SCENE;
      const mp = emph?.has(i) ? Math.max(minPx, 26) : i === selectedIndex ? Math.max(minPx, 12) : minPx;
      const s = scientific ? sTrue : Math.max(sTrue, mp * wpp);
      const pxSize = s / wpp;
      if (i === selectedIndex && selDrawn) selDrawn.current = s;
      if (i === selectedIndex) {
        const al = px * sx + py * sy + pz * sz;
        const sunlit = al >= 0 || Math.hypot(px - al * sx, py - al * sy, pz - al * sz) > EARTH_R;
        selInfo = { index: i, drawnM: s / M_TO_SCENE, trueM: stat.trueM[i], sizeKind: (['ESA DISCOS', 'model reference', 'nominal'] as const)[stat.sizeKind[i]], sunlit };
      }
      if (scientific && pxSize < 0.4) continue; // below a pixel: the point marker shows it
      // frustum (bounding sphere ≈ s) and Earth occlusion
      let inside = true;
      for (let p = 0; p < 6; p++) {
        const pl = planes[p];
        if (pl.normal.x * px + pl.normal.y * py + pl.normal.z * pz + pl.constant < -s) { inside = false; break; }
      }
      if (!inside) continue;
      const dd = dx * dx + dy * dy + dz * dz;
      const t = -(cx * dx + cy * dy + cz * dz) / dd;
      if (t > 0 && t < 1) {
        const qx = cx + t * dx, qy = cy + t * dy, qz = cz + t * dz;
        if (qx * qx + qy * qy + qz * qz < R2) continue;
      }
      if (pickSlots && (pxSize >= D.full || (stat.specific[i] && pxSize >= D.specific) || (i === selectedIndex && pxSize >= 24))) {
        tmp.cand.push([i, pxSize + (i === selectedIndex ? 1e6 : 0)]);
      }

      // attitude basis: X along-track, Y zenith, Z cross-track (or a fixed arbitrary orientation)
      let ax: number, ay: number, az: number, bx: number, by: number, bz: number, ex: number, ey: number, ez: number;
      const tb = i * 9;
      const r = Math.sqrt(px * px + py * py + pz * pz);
      if (Number.isNaN(stat.tumble[tb])) {
        bx = px / r; by = py / r; bz = pz / r;
        const vx = vel[i * 3], vy = vel[i * 3 + 1], vz = vel[i * 3 + 2];
        const vr = vx * bx + vy * by + vz * bz;
        ax = vx - vr * bx; ay = vy - vr * by; az = vz - vr * bz;
        const la = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
        ax /= la; ay /= la; az /= la;
        ex = ay * bz - az * by; ey = az * bx - ax * bz; ez = ax * by - ay * bx;
      } else {
        const T = stat.tumble;
        ax = T[tb]; ay = T[tb + 1]; az = T[tb + 2]; bx = T[tb + 3]; by = T[tb + 4]; bz = T[tb + 5]; ex = T[tb + 6]; ey = T[tb + 7]; ez = T[tb + 8];
      }
      // Earth shadow (cylinder), soft edge ~40 km
      const along = px * sx + py * sy + pz * sz;
      let lit = 1;
      if (along < 0) {
        const qx = px - along * sx, qy = py - along * sy, qz = pz - along * sz;
        const perp = Math.sqrt(qx * qx + qy * qy + qz * qz);
        lit = Math.min(1, Math.max(0, (perp - (EARTH_R - 0.02)) / 0.04));
      }
      const dim = emph ? (emph.has(i) ? 1 : 0.3) : 1;

      const det = reg.get(i);
      if (det) { // full model
        const e = det.obj.matrix.elements;
        e[0] = ax * s; e[1] = ay * s; e[2] = az * s; e[3] = 0;
        e[4] = bx * s; e[5] = by * s; e[6] = bz * s; e[7] = 0;
        e[8] = ex * s; e[9] = ey * s; e[10] = ez * s; e[11] = 0;
        e[12] = px - O.x; e[13] = py - O.y; e[14] = pz - O.z; e[15] = 1;
        det.obj.matrixWorldNeedsUpdate = true;
        det.obj.visible = true;
        for (const u of det.lit) u.value = lit;
        for (const u of det.state) u.value = dim;
        const sbx = sx * ax + sy * ay + sz * az, sby = sx * bx + sy * by + sz * bz, sbz = sx * ex + sy * ey + sz * ez;
        for (const a of det.arrays) {
          const th = a.axis === 'z' ? Math.atan2(-sbx, sby) : Math.atan2(-sbz, sbx);
          a.node.quaternion.copy(a.base).multiply(new THREE.Quaternion().setFromAxisAngle(a.axis === 'z' ? Z_AXIS : Y_AXIS, th));
          a.node.updateMatrix();
        }
        continue;
      }

      const fam = fams.current[stat.fam[i]];
      if (!fam) continue;
      let lod: 0 | 1 = pxSize >= D.lod0 ? 0 : 1;
      let L = fam.lod[lod];
      if (!L || L.n >= L.cap) { lod = lod === 0 ? 1 : 0; L = fam.lod[lod]; }
      if (!L || L.n >= L.cap) continue;
      const j = L.n++;
      const e = L.body.instanceMatrix.array as Float32Array;
      const o = j * 16;
      const tx = px - O.x, ty = py - O.y, tz = pz - O.z;
      e[o] = ax * s; e[o + 1] = ay * s; e[o + 2] = az * s; e[o + 3] = 0;
      e[o + 4] = bx * s; e[o + 5] = by * s; e[o + 6] = bz * s; e[o + 7] = 0;
      e[o + 8] = ex * s; e[o + 9] = ey * s; e[o + 10] = ez * s; e[o + 11] = 0;
      e[o + 12] = tx; e[o + 13] = ty; e[o + 14] = tz; e[o + 15] = 1;
      if (L.arrays.length) {
        // Sun direction in the body frame; arrays rotate about their hinge axis to face it.
        const sbx = sx * ax + sy * ay + sz * az, sby = sx * bx + sy * by + sz * bz, sbz = sx * ex + sy * ey + sz * ez;
        for (const a of L.arrays) {
          const th = a.axis === 'z' ? Math.atan2(-sbx, sby) : Math.atan2(-sbz, sbx);
          const cs = Math.cos(th), sn = Math.sin(th);
          let X0, X1, X2, Y0, Y1, Y2, Z0, Z1, Z2;
          if (a.axis === 'z') {
            X0 = ax * cs + bx * sn; X1 = ay * cs + by * sn; X2 = az * cs + bz * sn;
            Y0 = -ax * sn + bx * cs; Y1 = -ay * sn + by * cs; Y2 = -az * sn + bz * cs;
            Z0 = ex; Z1 = ey; Z2 = ez;
          } else {
            X0 = ax * cs - ex * sn; X1 = ay * cs - ey * sn; X2 = az * cs - ez * sn;
            Y0 = bx; Y1 = by; Y2 = bz;
            Z0 = ax * sn + ex * cs; Z1 = ay * sn + ey * cs; Z2 = az * sn + ez * cs;
          }
          const pv = a.pivot;
          const ae = a.mesh.instanceMatrix.array as Float32Array;
          ae[o] = X0 * s; ae[o + 1] = X1 * s; ae[o + 2] = X2 * s; ae[o + 3] = 0;
          ae[o + 4] = Y0 * s; ae[o + 5] = Y1 * s; ae[o + 6] = Y2 * s; ae[o + 7] = 0;
          ae[o + 8] = Z0 * s; ae[o + 9] = Z1 * s; ae[o + 10] = Z2 * s; ae[o + 11] = 0;
          ae[o + 12] = tx + s * (ax * pv.x + bx * pv.y + ex * pv.z);
          ae[o + 13] = ty + s * (ay * pv.x + by * pv.y + ey * pv.z);
          ae[o + 14] = tz + s * (az * pv.x + bz * pv.y + ez * pv.z);
          ae[o + 15] = 1;
        }
      }
      (L.lit.array as Float32Array)[j] = lit;
      (L.state.array as Float32Array)[j] = dim;
      const h = L.halo.array as Float32Array;
      const ho = j * 4;
      if (i === selectedIndex) { h[ho] = sel.r; h[ho + 1] = sel.g; h[ho + 2] = sel.b; h[ho + 3] = 2.2; }
      else if (emph) {
        const c = emph.get(i);
        if (c) { h[ho] = c[0]; h[ho + 1] = c[1]; h[ho + 2] = c[2]; h[ho + 3] = 2.2; } else h[ho + 3] = 0;
      } else if (colorMode === 'none') h[ho + 3] = 0;
      else {
        const src = colorMode === 'status' ? stat.status : stat.cat;
        h[ho] = src[i * 3]; h[ho + 1] = src[i * 3 + 1]; h[ho + 2] = src[i * 3 + 2];
        h[ho + 3] = pxSize < 14 ? 1.2 : 1.0;
      }
    }

    for (const f of fams.current) for (const L of f.lod) {
      if (!L) continue;
      const cnt = L.n;
      const meshes = [L.body, ...L.arrays.map((a) => a.mesh)];
      for (const m of meshes) {
        m.count = cnt;
        m.visible = cnt > 0;
        if (cnt) { m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, cnt * 16); m.instanceMatrix.needsUpdate = true; }
      }
      L.outline.count = cnt;
      L.outline.visible = cnt > 0 && (colorMode !== 'none' || selectedIndex >= 0 || !!emph);
      for (const [attr, w] of [[L.lit, 1], [L.state, 1], [L.halo, 4]] as const) {
        if (!cnt) continue;
        attr.clearUpdateRanges(); attr.addUpdateRange(0, cnt * w); attr.needsUpdate = true;
      }
    }

    if (import.meta.env.DEV) {
      const w = window as any;
      const ms = performance.now() - t0;
      w.__osLayerMs = (w.__osLayerMs ?? []).slice(-119).concat(ms);
      w.__osLayer = { n, fams: fams.current.map((f) => [f.id, f.lod[0]?.n ?? null, f.lod[1]?.n ?? null]), slots: [...reg.keys()], scaleMode };
    }
    if (pickSlots) {
      lastSlotPick.current = performance.now();
      tmp.cand.sort((a, b) => b[1] - a[1]);
      const next = tmp.cand.slice(0, D.slots).map((c) => c[0]).sort((a, b) => a - b);
      const key = next.join(',');
      if (key !== slotKey.current) { slotKey.current = key; setSlots(next); }
    }
    if (onScale && performance.now() - lastScale.current > 400) { lastScale.current = performance.now(); onScale(selInfo); }
  });

  return (
    <primitive object={root}>
      {slots.map((i) => <DetailModel key={`${i}:${stat.resolved[i].model.asset}`} url={stat.resolved[i].model.asset} index={i} registry={detailReg} />)}
    </primitive>
  );
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Directional sunlight plus faint fill; the light direction follows the simulated time. */
export function SunLight({ timeRef }: { timeRef: MutableRefObject<number> }) {
  const light = useRef<THREE.DirectionalLight>(null);
  useFrame(() => {
    const s = sunDirectionScene(new Date(timeRef.current));
    light.current?.position.set(s[0] * 100, s[1] * 100, s[2] * 100);
  });
  return (
    <>
      <directionalLight ref={light} intensity={3.2} color="#fff8ef" />
      <ambientLight intensity={0.32} color="#9fb3c8" />
    </>
  );
}
