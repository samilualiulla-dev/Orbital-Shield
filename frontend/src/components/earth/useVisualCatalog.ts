import { useMemo } from 'react';
import { useApi } from '@/api/hooks';
import { toSceneObjects, type VisualCatalog } from './EarthScene';

export function useVisualCatalog() {
  const q = useApi<VisualCatalog>(['visual-catalog'], '/visual/catalog');
  const objs = useMemo(() => (q.data ? toSceneObjects(q.data) : null), [q.data]);
  const indexOf = useMemo(() => {
    const m = new Map<number, number>();
    objs?.norad.forEach((n, i) => m.set(n, i));
    return m;
  }, [objs]);
  return { ...q, objs, indexOf };
}
