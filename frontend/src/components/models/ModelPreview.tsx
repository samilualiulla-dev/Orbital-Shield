import { Suspense, useEffect, useMemo, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadGLTF } from '@/components/earth/models/loader';
import { UI } from '@/lib/colors';

/** Neutral studio lighting for inspecting a model: one Sun-like key light, faint earthshine from below. */
function Lights() {
  return (
    <>
      <directionalLight position={[3, 2.2, 2.5]} intensity={2.6} color="#fff6ea" />
      <hemisphereLight args={['#1a2230', '#3a4a5c', 0.55]} />
      <ambientLight intensity={0.12} />
    </>
  );
}

function Model({ gltf }: { gltf: GLTF }) {
  const obj = useMemo(() => {
    const s = gltf.scene.clone(true);
    s.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.castShadow = false; m.receiveShadow = false; }
    });
    return s;
  }, [gltf]);
  return <primitive object={obj} />;
}

export function ModelPreview({ url, height = 240, autoRotate = true, label }: {
  url: string; height?: number | string; autoRotate?: boolean; label?: string;
}) {
  const [gltf, setGltf] = useState<GLTF | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setGltf(null);
    setErr(null);
    loadGLTF(url).then((g) => live && setGltf(g)).catch((e) => live && setErr(String(e?.message ?? e)));
    return () => { live = false; };
  }, [url]);
  return (
    <div className="model-preview" style={{ height }} aria-label={label ?? '3D model preview'}>
      {err ? <div className="model-preview__state">Model could not be loaded: {err}</div>
        : !gltf ? <div className="model-preview__state"><span className="spinner" /> Loading model…</div>
          : (
            <Canvas camera={{ position: [1.02, 0.52, 1.1], fov: 35, near: 0.01, far: 50 }} dpr={[1, 2]}
              gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }} style={{ background: UI.space }}>
              <Suspense fallback={null}>
                <Lights />
                <Model gltf={gltf} />
              </Suspense>
              <OrbitControls enablePan={false} minDistance={0.6} maxDistance={6} autoRotate={autoRotate} autoRotateSpeed={0.6} />
            </Canvas>
          )}
    </div>
  );
}
