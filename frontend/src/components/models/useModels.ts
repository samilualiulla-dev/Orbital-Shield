import { useQuery } from '@tanstack/react-query';
import { loadManifest } from '@/components/earth/models/loader';
import { resolveModel } from '@/components/earth/models/resolve';
import type { Manifest, ObjectMeta, ResolvedModel } from '@/components/earth/models/types';

export function useModelManifest() {
  return useQuery<Manifest>({ queryKey: ['model-manifest'], queryFn: loadManifest, staleTime: Infinity });
}

export function useResolvedModel(meta: ObjectMeta | null): { resolved: ResolvedModel | null; manifest: Manifest | undefined } {
  const m = useModelManifest();
  return { resolved: meta && m.data ? resolveModel(meta, m.data) : null, manifest: m.data };
}
