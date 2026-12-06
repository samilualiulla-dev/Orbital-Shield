import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { CATEGORY, UI } from '@/lib/colors';
import { EARTH_R, gmst, sunDirectionScene } from './coords';
import { earthTexture } from './earthTexture';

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
}

export function toSceneObjects(cat: VisualCatalog): SceneObjects {
  const f = (k: string) => cat.fields.indexOf(k);
  return {
    norad: Int32Array.from(cat.rows.map((r) => Number(r[f('norad')]))),
    name: cat.rows.map((r) => String(r[f('name')] ?? '')),
    category: cat.rows.map((r) => String(r[f('category')])),
    regime: cat.rows.map((r) => String(r[f('regime')])),
  };
}

/** Owns the propagation worker; returns a ref to the latest position buffer. */
export function usePropagator(cat: VisualCatalog | undefined) {
  const worker = useRef<Worker | null>(null);
  const [ready, setReady] = useState(false);
  const pos = useRef<{ pos: Float32Array; ok: Uint8Array; time: number; version: number } | null>(null);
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
        pos.current = { pos: e.data.pos, ok: e.data.ok, time: e.data.time, version: (pos.current?.version ?? 0) + 1 };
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
varying vec2 vUv; varying vec3 vN;
void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const earthFrag = /* glsl */ `
uniform sampler2D map; uniform vec3 sunDir; varying vec2 vUv; varying vec3 vN;
void main() {
  vec3 c = texture2D(map, vUv).rgb;
  float d = dot(normalize(vN), normalize(sunDir));
  float lit = smoothstep(-0.18, 0.22, d);
  gl_FragColor = vec4(c * (0.42 + 0.66 * lit), 1.0);
  #include <colorspace_fragment>
}`;
const atmoVert = /* glsl */ `
varying vec3 vN; varying vec3 vV;
void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`;
const atmoFrag = /* glsl */ `
varying vec3 vN; varying vec3 vV;
void main() { float f = pow(1.0 - abs(dot(vN, vV)), 4.0); gl_FragColor = vec4(0.56, 0.66, 0.76, f * 0.24); }`;

const pointVert = /* glsl */ `
attribute vec3 color; attribute float size; attribute float vis;
uniform float pr; varying vec3 vColor; varying float vVis;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = size * pr * clamp(120.0 / -mv.z, 1.3, 4.2);
  vColor = color; vVis = vis;
}`;
const pointFrag = /* glsl */ `
varying vec3 vColor; varying float vVis;
void main() {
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

function ObjectPoints({ objs, prop, visible, selectedIndex, onPick, onHover, timeRef, follow, controls }: {
  objs: SceneObjects; prop: ReturnType<typeof usePropagator>; visible: (i: number) => boolean;
  selectedIndex: number; onPick: (i: number | null) => void; onHover: (h: { i: number; x: number; y: number } | null) => void;
  timeRef: MutableRefObject<number>; follow: boolean; controls: MutableRefObject<OrbitControlsImpl | null>;
}) {
  const n = objs.norad.length;
  const { gl, camera, raycaster, pointer, size } = useThree();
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
  const lastReq = useRef(0);
  const lastTime = useRef(0);
  const selPos = useRef(new THREE.Vector3());
  const selRef = useRef<THREE.Mesh>(null);
  const visRef = useRef(visible);
  visRef.current = visible;

  useEffect(() => {
    const vis = geom.getAttribute('vis') as THREE.BufferAttribute;
    const ok = prop.pos.current?.ok;
    for (let i = 0; i < n; i++) (vis.array as Float32Array)[i] = visible(i) && (!ok || ok[i]) ? 1 : 0;
    vis.needsUpdate = true;
  }, [visible, geom, n, prop.pos]);

  useFrame(() => {
    const t = timeRef.current;
    const now = performance.now();
    if (prop.ready && (Math.abs(t - lastTime.current) > 50 || now - lastReq.current > 1000) && now - lastReq.current > 60) {
      if (prop.request(t)) { lastReq.current = now; lastTime.current = t; }
    }
    const p = prop.pos.current;
    if (p && p.version !== version.current) {
      version.current = p.version;
      const pa = geom.getAttribute('position') as THREE.BufferAttribute;
      (pa.array as Float32Array).set(p.pos);
      pa.needsUpdate = true;
      const vis = geom.getAttribute('vis') as THREE.BufferAttribute;
      for (let i = 0; i < n; i++) (vis.array as Float32Array)[i] = p.ok[i] && visRef.current(i) ? 1 : 0;
      vis.needsUpdate = true;
    }
    if (selectedIndex >= 0 && p && p.ok[selectedIndex]) {
      selPos.current.set(p.pos[selectedIndex * 3], p.pos[selectedIndex * 3 + 1], p.pos[selectedIndex * 3 + 2]);
      if (selRef.current) {
        selRef.current.position.copy(selPos.current);
        selRef.current.visible = true;
        const d = camera.position.distanceTo(selPos.current);
        selRef.current.scale.setScalar(d * 0.012);
        selRef.current.quaternion.copy(camera.quaternion);
      }
      if (follow && controls.current) {
        const delta = selPos.current.clone().sub(controls.current.target);
        controls.current.target.add(delta);
        camera.position.add(delta);
      }
    } else if (selRef.current) selRef.current.visible = false;
  });

  const pick = (clientX: number, clientY: number) => {
    const rect = gl.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(v, camera);
    const pos = (geom.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    const vis = (geom.getAttribute('vis') as THREE.BufferAttribute).array as Float32Array;
    const { origin: o, direction: d } = raycaster.ray;
    let best = -1;
    let bestD = Infinity;
    const earthHit = raycaster.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), EARTH_R), new THREE.Vector3());
    const earthDist = earthHit ? earthHit.distanceTo(o) : Infinity;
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
  void pointer; void size;

  return (
    <group>
      <points geometry={geom} material={mat} frustumCulled={false} />
      <mesh ref={selRef} visible={false}>
        <ringGeometry args={[0.9, 1.15, 40]} />
        <meshBasicMaterial color={UI.text1} transparent opacity={0.9} depthTest={false} />
      </mesh>
    </group>
  );
}

export function OrbitPath({ points, color = UI.text2 }: { points: [number, number, number][]; color?: string }) {
  if (points.length < 2) return null;
  return <Line points={points} color={color} lineWidth={1.2} transparent opacity={0.8} />;
}

function FocusCamera({ focus, controls }: { focus: [number, number, number]; controls: MutableRefObject<OrbitControlsImpl | null> }) {
  const { camera } = useThree();
  useEffect(() => {
    const f = new THREE.Vector3(...focus);
    const dir = f.clone().normalize();
    camera.position.copy(f.clone().add(dir.multiplyScalar(5.5)).add(new THREE.Vector3(0, 1.2, 0)));
    if (controls.current) { controls.current.target.copy(f); controls.current.update(); }
    camera.lookAt(f);
  }, [focus[0], focus[1], focus[2]]); // eslint-disable-line react-hooks/exhaustive-deps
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
}

export function EarthScene(props: EarthSceneProps) {
  const { objs, prop, timeRef, visible, selectedIndex, onSelect, showShells = true, follow = false, orbit, orbits, compact, autoRotate, focus, markers } = props;
  const controls = useRef<OrbitControlsImpl | null>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <Canvas camera={{ position: compact ? [0, 9, 26] : [4, 10, 24], fov: 42, near: 0.01, far: 2000 }}
        dpr={[1, 2]} gl={{ antialias: true }} style={{ background: UI.space }} aria-label="3D view of Earth and tracked objects">
        <Earth timeRef={timeRef} />
        <RegionRings show={showShells} />
        {objs && <ObjectPoints objs={objs} prop={prop} visible={visible} selectedIndex={selectedIndex} onPick={onSelect}
          onHover={setHover} timeRef={timeRef} follow={follow} controls={controls} />}
        {orbit && <OrbitPath points={orbit} />}
        {orbits?.map((o, k) => <OrbitPath key={k} points={o.points} color={o.color} />)}
        {markers?.map((m, k) => (
          <mesh key={k} position={m.pos}><sphereGeometry args={[0.035, 16, 12]} /><meshBasicMaterial color={m.color} /></mesh>
        ))}
        {focus && <FocusCamera focus={focus} controls={controls} />}
        <OrbitControls ref={controls as any} enablePan={!compact || !!focus} minDistance={focus ? 0.3 : 7.2} maxDistance={180} rotateSpeed={0.5}
          zoomSpeed={0.8} autoRotate={autoRotate} autoRotateSpeed={0.25} makeDefault />
      </Canvas>
      {hover && objs && (
        <div className="hover-label" style={{ left: hover.x, top: hover.y }}>
          <b>{objs.name[hover.i] || '—'}</b> <span className="muted">{objs.norad[hover.i]}</span> <span className="faint">{objs.regime[hover.i]}</span>
        </div>
      )}
    </div>
  );
}
