import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Manifest } from './types';

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const cache = new Map<string, Promise<GLTF>>();

/** Loads (once) and caches a GLB from the model library. */
export function loadGLTF(url: string): Promise<GLTF> {
  let p = cache.get(url);
  if (!p) {
    p = loader.loadAsync(url);
    cache.set(url, p);
    p.catch(() => cache.delete(url));
  }
  return p;
}

let manifestPromise: Promise<Manifest> | null = null;
export function loadManifest(): Promise<Manifest> {
  if (!manifestPromise) {
    manifestPromise = fetch('/models/manifest.json').then((r) => {
      if (!r.ok) throw new Error(`model manifest: HTTP ${r.status}`);
      return r.json();
    });
    manifestPromise.catch(() => { manifestPromise = null; });
  }
  return manifestPromise;
}

export interface Part { geometry: THREE.BufferGeometry; materials: THREE.Material[] }
export interface FamilyGeometry {
  body: Part;
  /** Solar arrays: geometry relative to the hinge (pivot), rotated about `axis` to face the Sun. */
  arrays: { part: Part; pivot: THREE.Vector3; axis: 'y' | 'z' }[];
}

function collect(node: THREE.Object3D): Part | null {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const geoms: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  node.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    geoms.push(g.index ? g.toNonIndexed() : g);
    mats.push(Array.isArray(m.material) ? m.material[0] : m.material);
  });
  if (!geoms.length) return null;
  const geometry = mergeGeometries(geoms, true);
  geometry.computeBoundingSphere();
  return { geometry, materials: mats };
}

/** Splits a procedural family model into instancable parts (body + Sun-tracking arrays). */
export async function loadFamily(url: string): Promise<FamilyGeometry> {
  const gltf = await loadGLTF(url);
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const body = scene.getObjectByName('body');
  const arrays: FamilyGeometry['arrays'] = [];
  scene.traverse((o) => {
    if (/^array_\d+$/.test(o.name) && o.parent === scene) {
      const part = collect(o);
      if (part) arrays.push({ part, pivot: o.position.clone(), axis: (o.userData?.axis === 'y' ? 'y' : 'z') });
    }
  });
  const bodyPart = (body && collect(body)) || collect(scene)!;
  return { body: bodyPart, arrays };
}
