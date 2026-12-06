import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { CATEGORY, UI } from '@/lib/colors';
import { EARTH_R, gmst, sunDirectionScene } from './coords';
import { earthTexture } from './earthTexture';
import { useModelManifest } from '@/components/models/useModels';
import { SpacecraftLayer, SunLight, type ColorMode, type DetailLevel, type Emphasis, type ScaleInfo, type ScaleMode } from './SpacecraftLayer';
import type { Kinematics, PropState, SceneObjects, VisualCatalog } from './sceneData';

// Logarithmic depth measured in metres instead of scene units (1 unit = 1000 km). three.js computes
// log2(1 + w), which is nearly linear for w ≪ 1 and leaves only ~25 cm of depth resolution next to a
// spacecraft; in metres the resolution is sub-millimetre up close and ~30 m at Earth distance.
// The far plane is fixed at 3000 units (CAMERA_FAR) for every view that uses this module.
const CAMERA_FAR = 3000;
THREE.ShaderChunk.logdepthbuf_vertex = THREE.ShaderChunk.logdepthbuf_vertex
  .replace('vFragDepth = 1.0 + gl_Position.w;', 'vFragDepth = 1.0 + gl_Position.w * 1.0e6;');
THREE.ShaderChunk.logdepthbuf_fragment = THREE.ShaderChunk.logdepthbuf_fragment
  .replace('log2( vFragDepth ) * logDepthBufFC * 0.5', `log2( vFragDepth ) * ${(1 / Math.log2(CAMERA_FAR * 1e6 + 1)).toFixed(10)}`);

export { toSceneObjects } from './sceneData';
export type { SceneObjects, VisualCatalog } from './sceneData';
export type { ColorMode, DetailLevel, Emphasis, ScaleInfo, ScaleMode } from './SpacecraftLayer';
export { NOMINAL_SIZE_M } from './SpacecraftLayer';

/** Owns the propagation worker; returns a ref to the latest position buffer. */
export function usePropagator(cat: VisualCatalog | undefined) {
  const worker = useRef<Worker | null>(null);
  const [ready, setReady] = useState(false);
  const pos = useRef<PropState | null>(null);
  const busy = useRef(false);
  const seq = useRef(0);

  useEffect(() => {
    if (!cat) return;
    const w = new Worker(new URL('../../workers/propagator.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    setReady(false);
    w.onmessage = (e) => {
      if (e.data.type === 'ready') setReady(true);
      if (e.data.type === 'positions') {
        busy.current = false;
        pos.current = { pos: e.data.pos, vel: e.data.vel, ok: e.data.ok, time: e.data.time, version: (pos.current?.version ?? 0) + 1 };
      }
    };
    w.postMessage({ type: 'init', fields: cat.fields, rows: cat.rows });
    return () => { w.terminate(); worker.current = null; };
  }, [cat]);

  const request = (time: number) => {
    if (!worker.current || !ready || busy.current) return false;
    busy.current = true;
    worker.current.postMessage({ type: 'tick', time, id: ++seq.current });
    return true;
  };
  return { ready, pos, request };
}

const earthVert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv; varying vec3 vN;
void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
const earthFrag = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D map; uniform vec3 sunDir; varying vec2 vUv; varying vec3 vN;
void main() {
  #include <logdepthbuf_fragment>
  vec3 c = texture2D(map, vUv).rgb;
  float d = dot(normalize(vN), normalize(sunDir));
  float lit = smoothstep(-0.18, 0.22, d);
  gl_FragColor = vec4(c * (0.42 + 0.66 * lit), 1.0);
  #include <colorspace_fragment>
}`;
const atmoVert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vN; varying vec3 vV;
void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;
const atmoFrag = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec3 vN; varying vec3 vV;
void main() {
  #include <logdepthbuf_fragment>
  float f = pow(1.0 - abs(dot(vN, vV)), 4.0); gl_FragColor = vec4(0.56, 0.66, 0.76, f * 0.24); }`;

const pointVert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 color; attribute float size; attribute float vis;
uniform float pr; varying vec3 vColor; varying float vVis;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
  gl_PointSize = size * pr * clamp(120.0 / -mv.z, 1.3, 4.2);
  vColor = color; vVis = vis;
}`;
const pointFrag = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec3 vColor; varying float vVis;
void main() {
  #include <logdepthbuf_fragment>
  if (vVis < 0.5) discard;
  vec2 c = gl_PointCoord - 0.5; float r = length(c);
  if (r > 0.5) discard;
  gl_FragColor = vec4(vColor, 0.95 * smoothstep(0.5, 0.4, r));
  #include <colorspace_fragment>
}`;

function Earth({ timeRef }: { timeRef: MutableRefObject<number> }) {
  const mesh = useRef<THREE.Mesh>(null);
  const [tex, setTex] = useState<THREE.Texture | null>(null);
  const uniforms = useMemo(() => ({ map: { value: null as THREE.Texture | null }, sunDir: { value: new THREE.Vector3(1, 0, 0) } }), []);
  useEffect(() => { earthTexture().then(setTex); }, []);
  useEffect(() => { uniforms.map.value = tex; }, [tex, uniforms]);
  useFrame(() => {
    const d = new Date(timeRef.current);
    if (mesh.current) mesh.current.rotation.y = gmst(d);
    const s = sunDirectionScene(d);
    uniforms.sunDir.value.set(s[0], s[1], s[2]);
  });
  return (
    <group>
      <mesh ref={mesh}>
        <sphereGeometry args={[EARTH_R, 128, 64]} />
        {tex ? <shaderMaterial vertexShader={earthVert} fragmentShader={earthFrag} uniforms={uniforms} />
          : <meshBasicMaterial color={UI.surface} />}
      </mesh>
      <mesh scale={1.016}>
        <sphereGeometry args={[EARTH_R, 64, 32]} />
        <shaderMaterial vertexShader={atmoVert} fragmentShader={atmoFrag} transparent depthWrite={false} side={THREE.BackSide} blending={THREE.AdditiveBlending} />
      </mesh>
    </group>
  );
}

const SHELLS = [
  { alt: 2000, label: 'LEO limit, 2 000 km', color: UI.text3 },
  { alt: 20200, label: 'GNSS MEO, 20 200 km', color: UI.text3 },
  { alt: 35786, label: 'GEO, 35 786 km', color: UI.text3 },
];

function RegionRings({ show }: { show: boolean }) {
  const rings = useMemo(() => SHELLS.map((s) => {
    const r = (6378.137 + s.alt) / 1000;
    const pts: [number, number, number][] = [];
    for (let k = 0; k <= 256; k++) {
      const a = (k / 256) * Math.PI * 2;
      pts.push([r * Math.cos(a), 0, r * Math.sin(a)]);
    }
    return { ...s, r, pts };
  }), []);
  if (!show) return null;
  return (
    <group>
      {rings.map((s) => (
        <group key={s.alt}>
          <Line points={s.pts} color={s.color} lineWidth={1} transparent opacity={0.3} dashed dashSize={0.25} gapSize={0.35} />
          <Html position={[s.r * 0.707, 0, s.r * 0.707]} style={{ pointerEvents: 'none' }}>
            <div style={{ color: s.color, fontSize: 11, whiteSpace: 'nowrap', opacity: 0.9, fontFamily: 'IBM Plex Mono, monospace', transform: 'translate(6px,-50%)' }}>{s.label}</div>
          </Html>
        </group>
      ))}
    </group>
  );
}

function ObjectPoints({ objs, prop, kin, origin, selDrawn, visible, selectedIndex, onPick, onHover, showPoints }: {
  objs: SceneObjects; prop: ReturnType<typeof usePropagator>; kin: MutableRefObject<Kinematics | null>;
  origin: MutableRefObject<THREE.Vector3>; selDrawn: MutableRefObject<number>; visible: (i: number) => boolean;
  selectedIndex: number; onPick: (i: number | null) => void; onHover: (h: { i: number; x: number; y: number } | null) => void;
  showPoints: boolean;
}) {
  const n = objs.norad.length;
  const { gl, camera, raycaster } = useThree();
  const geom = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    const col = new Float32Array(n * 3);
    const sz = new Float32Array(n);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const meta = CATEGORY[objs.category[i]] ?? CATEGORY.unknown;
      c.set(meta.color).convertSRGBToLinear();
      col.set([c.r, c.g, c.b], i * 3);
      sz[i] = 0.9 + meta.size * 1.0;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.BufferAttribute(sz, 1));
    g.setAttribute('vis', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 500);
    return g;
  }, [objs, n]);
  const mat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: pointVert, fragmentShader: pointFrag, transparent: true, depthWrite: false,
    uniforms: { pr: { value: gl.getPixelRatio() } },
  }), [gl]);
  const version = useRef(-1);
  const lastCopy = useRef(0);
  const pickOrigin = useRef(new THREE.Vector3());
  const pointsGroup = useRef<THREE.Group>(null);
  const ringGroup = useRef<THREE.Group>(null);
  const selRef = useRef<THREE.Mesh>(null);
  const visRef = useRef(visible);
  visRef.current = visible;

  const refreshVis = () => {
    const vis = geom.getAttribute('vis') as THREE.BufferAttribute;
    const ok = prop.pos.current?.ok;
    for (let i = 0; i < n; i++) (vis.array as Float32Array)[i] = visRef.current(i) && (!ok || ok[i]) ? 1 : 0;
    vis.needsUpdate = true;
  };
  useEffect(refreshVis, [visible, geom, n, prop.pos]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame(() => {
    const k = kin.current;
    const p = prop.pos.current;
    if (!k?.valid) return;
    if (p && p.version !== version.current) { version.current = p.version; refreshVis(); }
    const O = origin.current;
    const now = performance.now();
    // Points are written relative to the floating origin. When they are hidden they are only used for
    // picking, so a few refreshes per second are enough.
    if (showPoints || now - lastCopy.current > 250) {
      lastCopy.current = now;
      pickOrigin.current.copy(O);
      const arr = (geom.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
      const src = k.pos;
      for (let i = 0; i < n; i++) {
        arr[i * 3] = src[i * 3] - O.x; arr[i * 3 + 1] = src[i * 3 + 1] - O.y; arr[i * 3 + 2] = src[i * 3 + 2] - O.z;
      }
      (geom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }
    pointsGroup.current?.position.copy(pickOrigin.current);
    ringGroup.current?.position.copy(O);
    if (selRef.current) {
      if (selectedIndex >= 0 && k.ok[selectedIndex]) {
        const x = k.pos[selectedIndex * 3], y = k.pos[selectedIndex * 3 + 1], z = k.pos[selectedIndex * 3 + 2];
        selRef.current.position.set(x - O.x, y - O.y, z - O.z);
        selRef.current.visible = true;
        const d = Math.hypot(camera.position.x - x, camera.position.y - y, camera.position.z - z);
        // ring stays outside the drawn model; fades out when the model fills a large part of the view
        const r = Math.max(d * 0.016, selDrawn.current * 0.8);
        selRef.current.scale.setScalar(r);
        (selRef.current.material as THREE.MeshBasicMaterial).opacity = r / d > 0.12 ? 0 : 0.85;
        selRef.current.quaternion.copy(camera.quaternion);
      } else selRef.current.visible = false;
    }
  });

  const pick = (clientX: number, clientY: number) => {
    const rect = gl.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(v, camera);
    const pos = (geom.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    const vis = (geom.getAttribute('vis') as THREE.BufferAttribute).array as Float32Array;
    const PO = pickOrigin.current;
    const o = raycaster.ray.origin.clone().sub(PO);
    const d = raycaster.ray.direction;
    let best = -1;
    let bestD = Infinity;
    const earthHit = raycaster.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), EARTH_R), new THREE.Vector3());
    const earthDist = earthHit ? earthHit.distanceTo(raycaster.ray.origin) : Infinity;
    for (let i = 0; i < n; i++) {
      if (!vis[i]) continue;
      const vx = pos[i * 3] - o.x, vy = pos[i * 3 + 1] - o.y, vz = pos[i * 3 + 2] - o.z;
      const along = vx * d.x + vy * d.y + vz * d.z;
      if (along < 0 || along > earthDist) continue; // behind the camera or hidden by Earth
      const dist2 = vx * vx + vy * vy + vz * vz - along * along;
      const thr = (along * 0.012) ** 2; // ~0.7° pick cone
      if (dist2 < thr && dist2 < bestD) { bestD = dist2; best = i; }
    }
    return best;
  };

  useEffect(() => {
    const el = gl.domElement;
    let down = { x: 0, y: 0 };
    let raf = 0;
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return; // a drag, not a click
      const i = pick(e.clientX, e.clientY);
      onPick(i >= 0 ? i : null);
    };
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const i = pick(e.clientX, e.clientY);
        const rect = el.getBoundingClientRect();
        onHover(i >= 0 ? { i, x: e.clientX - rect.left, y: e.clientY - rect.top } : null);
        el.style.cursor = i >= 0 ? 'pointer' : 'grab';
      });
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointermove', onMove);
    return () => { el.removeEventListener('pointerdown', onDown); el.removeEventListener('pointerup', onUp); el.removeEventListener('pointermove', onMove); cancelAnimationFrame(raf); };
  });

  return (
    <>
      <group ref={pointsGroup}><points geometry={geom} material={mat} frustumCulled={false} visible={showPoints} /></group>
      <group ref={ringGroup}>
        <mesh ref={selRef} visible={false} renderOrder={5}>
          <ringGeometry args={[0.9, 1.08, 48]} />
          <meshBasicMaterial color={UI.text1} transparent opacity={0.85} depthTest={false} />
        </mesh>
      </group>
    </>
  );
}

const MU = 398600.4418; // km³/s²

/** Advances the worker's last positions to the current simulation time (2nd-order, ≤ 10 min). */
function useKinematics(prop: ReturnType<typeof usePropagator>, timeRef: MutableRefObject<number>) {
  const kin = useRef<Kinematics | null>(null);
  const lastReq = useRef(0);
  const lastTime = useRef(0);
  useFrame(() => {
    // ask the worker for fresh SGP4 states when simulated time has moved or every second
    const t = timeRef.current;
    const now = performance.now();
    if (prop.ready && (Math.abs(t - lastTime.current) > 50 || now - lastReq.current > 1000) && now - lastReq.current > 60) {
      if (prop.request(t)) { lastReq.current = now; lastTime.current = t; }
    }
    const p = prop.pos.current;
    if (!p || !p.vel) return;
    const n = p.ok.length;
    if (!kin.current || kin.current.n !== n) kin.current = { pos: new Float64Array(n * 3), vel: p.vel, ok: p.ok, time: 0, n, valid: false };
    const k = kin.current;
    k.vel = p.vel; k.ok = p.ok;
    let dt = (timeRef.current - p.time) / 1000;
    if (Math.abs(dt) > 600) dt = 0; // far from the last tick: wait for the worker
    const src = p.pos, v = p.vel, out = k.pos;
    const h = 0.5 * dt * dt;
    for (let i = 0; i < n; i++) {
      if (!p.ok[i]) continue;
      const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
      const rkm = Math.sqrt(x * x + y * y + z * z) * 1000;
      const g = -MU / (rkm * rkm * rkm); // acceleration per km of radius (s⁻²)
      out[i * 3] = x + (v[i * 3] * dt) / 1000 + g * x * h;
      out[i * 3 + 1] = y + (v[i * 3 + 1] * dt) / 1000 + g * y * h;
      out[i * 3 + 2] = z + (v[i * 3 + 2] * dt) / 1000 + g * z * h;
    }
    k.time = timeRef.current;
    k.valid = true;
  }, -3);
  return kin;
}

/** Keeps the camera on the selected object (follow) and moves the floating origin to the camera target. */
function CameraRig({ kin, selectedIndex, follow, controls, origin, zoomRequest, zoomDistance }: {
  kin: MutableRefObject<Kinematics | null>; selectedIndex: number; follow: boolean;
  controls: MutableRefObject<OrbitControlsImpl | null>; origin: MutableRefObject<THREE.Vector3>;
  zoomRequest?: number; zoomDistance?: number;
}) {
  const { camera } = useThree();
  const handledZoom = useRef(zoomRequest ?? 0);
  const anim = useRef<{ from: number; to: number; t0: number } | null>(null);
  const release = useRef<{ from: THREE.Vector3; dist: number; t0: number } | null>(null);
  const wasFollowing = useRef(follow);
  useFrame(() => {
    const k = kin.current;
    const c = controls.current;
    if (!c) return;
    // Leaving follow mode close to an object: glide back to an Earth-centred view.
    if (wasFollowing.current && !follow && camera.position.distanceTo(c.target) < 7.2) {
      release.current = { from: c.target.clone(), dist: camera.position.distanceTo(c.target), t0: performance.now() };
    }
    wasFollowing.current = follow;
    if (release.current) {
      const r = release.current;
      const u = Math.min(1, (performance.now() - r.t0) / 1200);
      const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
      const dir = camera.position.clone().sub(c.target).normalize();
      c.target.copy(r.from).multiplyScalar(1 - e);
      const dist = Math.exp(Math.log(Math.max(r.dist, 1e-5)) + (Math.log(22) - Math.log(Math.max(r.dist, 1e-5))) * e);
      camera.position.copy(c.target).addScaledVector(dir, dist);
      if (u >= 1) release.current = null;
    }
    const sel = selectedIndex >= 0 && k?.valid && k.ok[selectedIndex];
    if (sel && (follow || anim.current)) {
      const x = k!.pos[selectedIndex * 3], y = k!.pos[selectedIndex * 3 + 1], z = k!.pos[selectedIndex * 3 + 2];
      const dx = x - c.target.x, dy = y - c.target.y, dz = z - c.target.z;
      c.target.set(x, y, z);
      camera.position.x += dx; camera.position.y += dy; camera.position.z += dz;
    }
    if (zoomRequest && zoomRequest !== handledZoom.current && sel && zoomDistance) {
      handledZoom.current = zoomRequest;
      anim.current = { from: camera.position.distanceTo(c.target), to: zoomDistance, t0: performance.now() };
    }
    if (anim.current) {
      const a = anim.current;
      const u = Math.min(1, (performance.now() - a.t0) / 1400);
      const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
      const dist = Math.exp(Math.log(a.from) + (Math.log(a.to) - Math.log(a.from)) * e);
      const dir = camera.position.clone().sub(c.target).normalize();
      camera.position.copy(c.target).addScaledVector(dir, dist);
      if (u >= 1) anim.current = null;
    }
    origin.current.copy(c.target);
  }, -2);
  return null;
}

export function OrbitPath({ points, color = UI.text2 }: { points: [number, number, number][]; color?: string }) {
  if (points.length < 2) return null;
  return <Line points={points} color={color} lineWidth={1.2} transparent opacity={0.8} />;
}

function RingMarker({ pos, label }: { pos: [number, number, number]; label: string }) {
  const ref = useRef<THREE.Mesh>(null);
  const { camera, size } = useThree();
  useFrame(() => {
    if (!ref.current) return;
    const d = camera.position.distanceTo(ref.current.position);
    const wpp = (2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2) * d) / Math.max(1, size.height);
    ref.current.scale.setScalar(wpp * 16);
    ref.current.quaternion.copy(camera.quaternion);
  });
  return (
    <group>
      <mesh ref={ref} position={pos} renderOrder={6}>
        <ringGeometry args={[0.82, 1, 48]} />
        <meshBasicMaterial color={UI.text1} transparent opacity={0.9} depthTest={false} />
      </mesh>
      <Html position={pos} style={{ pointerEvents: 'none' }}>
        <div style={{ color: UI.text1, fontSize: 11, whiteSpace: 'nowrap', fontFamily: 'IBM Plex Mono, monospace', transform: 'translate(20px, -50%)' }}>{label}</div>
      </Html>
    </group>
  );
}

function FocusCamera({ focus, controls, distance = 5.5 }: { focus: [number, number, number]; controls: MutableRefObject<OrbitControlsImpl | null>; distance?: number }) {
  const { camera } = useThree();
  useEffect(() => {
    const f = new THREE.Vector3(...focus);
    const dir = f.clone().normalize();
    camera.position.copy(f.clone().add(dir.multiplyScalar(distance)).add(new THREE.Vector3(0, distance * 0.22, 0)));
    if (controls.current) { controls.current.target.copy(f); controls.current.update(); }
    camera.lookAt(f);
  }, [focus[0], focus[1], focus[2], distance]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export interface EarthSceneProps {
  objs: SceneObjects | null;
  prop: ReturnType<typeof usePropagator>;
  timeRef: MutableRefObject<number>;
  visible: (i: number) => boolean;
  selectedIndex: number;
  onSelect: (i: number | null) => void;
  showShells?: boolean;
  follow?: boolean;
  orbit?: [number, number, number][];
  orbits?: { points: [number, number, number][]; color: string }[];
  compact?: boolean;
  autoRotate?: boolean;
  focus?: [number, number, number];
  markers?: { pos: [number, number, number]; color: string }[];
  /** 'models' draws 3D spacecraft; 'points' draws category-coloured markers only (low-power fallback). */
  renderMode?: 'models' | 'points';
  scaleMode?: ScaleMode;
  colorMode?: ColorMode;
  emphasis?: Emphasis | null;
  /** Minimum drawn size in pixels in visibility scale. */
  minPx?: number;
  onScale?: (s: ScaleInfo | null) => void;
  /** Increment to fly the camera to the selected object at `zoomDistance` (scene units). */
  zoomRequest?: number;
  zoomDistance?: number;
  detail?: DetailLevel;
  /** Camera distance used with `focus` (scene units). */
  focusDistance?: number;
  /** Fixed-size ring marking a location, e.g. the time of closest approach. */
  ringMarker?: { pos: [number, number, number]; label: string };
}

export function EarthScene(props: EarthSceneProps) {
  const { objs, prop, timeRef, visible, selectedIndex, onSelect, showShells = true, follow = false, orbit, orbits, compact, autoRotate, focus, markers,
    renderMode = 'models', scaleMode = 'visibility', colorMode = 'category', emphasis, minPx = 7, onScale, zoomRequest, zoomDistance, detail, focusDistance, ringMarker } = props;
  const controls = useRef<OrbitControlsImpl | null>(null);
  const origin = useRef(new THREE.Vector3());
  const selDrawn = useRef(0);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const manifest = useModelManifest();
  const models = renderMode === 'models' && !!manifest.data && !!objs;
  const showPoints = !models || scaleMode === 'scientific';
  const following = follow && selectedIndex >= 0;
  // keep the small minimum distance for the glide back after following ends
  const [releasing, setReleasing] = useState(false);
  const prevFollowing = useRef(following);
  useEffect(() => {
    if (prevFollowing.current && !following) { setReleasing(true); const t = window.setTimeout(() => setReleasing(false), 1400); prevFollowing.current = following; return () => window.clearTimeout(t); }
    prevFollowing.current = following;
  }, [following]);
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <Canvas camera={{ position: compact ? [0, 9, 26] : [4, 10, 24], fov: 42, near: 1e-6, far: CAMERA_FAR }}
        dpr={[1, 2]} gl={{ antialias: true, logarithmicDepthBuffer: true }} style={{ background: UI.space }} aria-label="3D view of Earth and tracked objects">
        <SceneContent objs={objs} prop={prop} timeRef={timeRef} visible={visible} selectedIndex={selectedIndex} onSelect={onSelect}
          setHover={setHover} controls={controls} origin={origin} selDrawn={selDrawn} follow={following} models={models} showPoints={showPoints}
          manifest={manifest.data} scaleMode={scaleMode} colorMode={colorMode} emphasis={emphasis} minPx={minPx} onScale={onScale}
          zoomRequest={zoomRequest} zoomDistance={zoomDistance} detail={detail} />
        <RegionRings show={showShells} />
        {orbit && <OrbitPath points={orbit} />}
        {orbits?.map((o, k) => <OrbitPath key={k} points={o.points} color={o.color} />)}
        {markers?.map((m, k) => (
          <mesh key={k} position={m.pos}><sphereGeometry args={[0.035, 16, 12]} /><meshBasicMaterial color={m.color} /></mesh>
        ))}
        {ringMarker && <RingMarker pos={ringMarker.pos} label={ringMarker.label} />}
        {focus && <FocusCamera focus={focus} controls={controls} distance={focusDistance} />}
        <OrbitControls ref={controls as any} enablePan={!compact || !!focus} minDistance={following || releasing ? 4e-6 : focus ? 0.05 : 7.2} maxDistance={180} rotateSpeed={0.5}
          zoomSpeed={following ? 1.6 : 0.8} autoRotate={autoRotate} autoRotateSpeed={0.25} makeDefault />
      </Canvas>
      {hover && objs && (
        <div className="hover-label" style={{ left: hover.x, top: hover.y }}>
          <b>{objs.name[hover.i] || '—'}</b> <span className="muted">{objs.norad[hover.i]}</span> <span className="faint">{objs.regime[hover.i]}</span>
        </div>
      )}
    </div>
  );
}

function SceneContent({ objs, prop, timeRef, visible, selectedIndex, onSelect, setHover, controls, origin, selDrawn, follow, models, showPoints, manifest,
  scaleMode, colorMode, emphasis, minPx, onScale, zoomRequest, zoomDistance, detail }: {
  objs: SceneObjects | null; prop: ReturnType<typeof usePropagator>; timeRef: MutableRefObject<number>; visible: (i: number) => boolean;
  selectedIndex: number; onSelect: (i: number | null) => void; setHover: (h: { i: number; x: number; y: number } | null) => void;
  controls: MutableRefObject<OrbitControlsImpl | null>; origin: MutableRefObject<THREE.Vector3>; selDrawn: MutableRefObject<number>; follow: boolean; models: boolean;
  showPoints: boolean; manifest: ReturnType<typeof useModelManifest>['data']; scaleMode: ScaleMode; colorMode: ColorMode;
  emphasis?: Emphasis | null; minPx: number; onScale?: (s: ScaleInfo | null) => void; zoomRequest?: number; zoomDistance?: number;
  detail?: DetailLevel;
}) {
  const kin = useKinematics(prop, timeRef);
  return (
    <>
      <Earth timeRef={timeRef} />
      <SunLight timeRef={timeRef} />
      <CameraRig kin={kin} selectedIndex={selectedIndex} follow={follow} controls={controls} origin={origin}
        zoomRequest={zoomRequest} zoomDistance={zoomDistance} />
      {objs && <ObjectPoints objs={objs} prop={prop} kin={kin} origin={origin} selDrawn={selDrawn} visible={visible} selectedIndex={selectedIndex}
        onPick={onSelect} onHover={setHover} showPoints={showPoints} />}
      {objs && models && manifest && (
        <SpacecraftLayer objs={objs} manifest={manifest} kin={kin} visible={visible} selectedIndex={selectedIndex}
          scaleMode={scaleMode} colorMode={colorMode} emphasis={emphasis} minPx={minPx} origin={origin} onScale={onScale} detail={detail} selDrawn={selDrawn} />
      )}
    </>
  );
}
