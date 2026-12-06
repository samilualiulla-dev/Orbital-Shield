import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './client';
import type { Job, Status } from './types';
import { useToast } from '@/components/ui/Toast';

export function useStatus() {
  return useQuery({ queryKey: ['status'], queryFn: () => api.get<Status>('/status'), refetchInterval: 15000 });
}

export function useApi<T>(key: unknown[], path: string | null, opts: { refetch?: number; keepPrevious?: boolean } = {}) {
  return useQuery<T>({
    queryKey: key,
    queryFn: () => api.get<T>(path!),
    enabled: path !== null,
    refetchInterval: opts.refetch,
    placeholderData: opts.keepPrevious ? keepPreviousData : undefined,
  });
}

/** Start a background job and follow it until it finishes; invalidates all queries afterwards. */
export function useJob(label: string) {
  const qc = useQueryClient();
  const toast = useToast();
  const [job, setJob] = useState<Job | null>(null);
  const timer = useRef<number | null>(null);

  const poll = useCallback((id: number) => {
    const tick = async () => {
      try {
        const j = await api.get<Job>(`/jobs/${id}`);
        setJob(j);
        if (j.status === 'done' || j.status === 'failed') {
          if (j.status === 'done') toast(`${label} finished${j.message ? ` — ${j.message}` : ''}`, 'success');
          else toast(`${label} failed: ${j.message ?? 'unknown error'}`, 'error');
          qc.invalidateQueries();
          return;
        }
      } catch {
        /* transient — keep polling */
      }
      timer.current = window.setTimeout(tick, 1200);
    };
    tick();
  }, [label, qc, toast]);

  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  const start = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api.post<{ job_id: number }>(path, body),
    onSuccess: (r) => {
      setJob({ id: r.job_id, kind: '', status: 'queued', progress: 0, message: null, result: {} });
      toast(`${label} started`);
      poll(r.job_id);
    },
    onError: (e: Error) => toast(`${label}: ${e.message}`, 'error'),
  });
  const running = start.isPending || (job !== null && (job.status === 'queued' || job.status === 'running'));
  return { start: (path: string, body?: unknown) => start.mutate({ path, body }), job, running };
}
