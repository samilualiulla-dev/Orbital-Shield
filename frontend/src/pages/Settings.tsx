import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, getAdminToken, setAdminToken } from '@/api/client';
import { useApi, useStatus } from '@/api/hooks';
import { PageHead, Panel } from '@/components/ui/Panel';
import { ErrorState, Loading } from '@/components/ui/States';
import { useToast } from '@/components/ui/Toast';

const FIELD_LABEL: Record<string, string> = {
  threshold_km: 'Screening threshold (km)', step_s: 'Grid step (s)', hours: 'Window (h)', max_element_age_days: 'Max. element age (days)',
  critical_km: 'CRITICAL below (km)', high_km: 'HIGH below (km)', moderate_km: 'MODERATE below (km)', radial_escalation_km: 'Radial escalation (km)',
  z_threshold: 'Robust z threshold', min_da_km: 'Min. Δa (km)', min_resid_km: 'Min. residual (km)', min_resid_ratio: 'Residual / median ratio',
  watch_perigee_km: 'Watch perigee below (km)', min_rate_km_day: 'Min. decay rate (km/day)', hbr_m: 'Hard-body radius (m)',
  experimental_tle_covariance: 'Experimental TLE covariance', min_count: 'Min. new pieces', history_window_days: 'History window (days)',
  fresh_days: 'Fresh up to (days)', outdated_days: 'Outdated after (days)',
};

interface Resp { values: Record<string, Record<string, any>>; defaults: Record<string, Record<string, any>>; descriptions: Record<string, string> }

const TITLES: Record<string, string> = {
  screening: 'Conjunction screening', freshness: 'Data freshness', maneuver: 'Manoeuvre detection', anomaly: 'Anomaly detection',
  reentry: 'Re-entry monitoring', pc: 'Collision probability', fragmentation: 'Fragmentation detection', analysis: 'History window',
};

function Group({ k, values, defaults, desc }: { k: string; values: Record<string, any>; defaults: Record<string, any>; desc: string }) {
  const [draft, setDraft] = useState<Record<string, any>>(values);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const flat = Object.entries(draft).filter(([, v]) => typeof v !== 'object');
  const dirty = flat.some(([kk, v]) => v !== values[kk]);
  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      await api.put(`/settings/${k}`, Object.fromEntries(flat));
      qc.invalidateQueries({ queryKey: ['settings'] });
      toast(`${TITLES[k] ?? k} saved — applies to the next analysis run`, 'success');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  if (!flat.length) return null;
  return (
    <Panel title={TITLES[k] ?? k} sub={desc} foot={<div className="row" style={{ justifyContent: 'space-between' }}>
      {err ? <span className="field__error">{err}</span> : <span />}
      <span className="row">
        <button className="btn btn--ghost btn--sm" onClick={() => setDraft({ ...values, ...Object.fromEntries(flat.map(([kk]) => [kk, defaults[kk]])) })}>Defaults</button>
        <button className="btn btn--primary btn--sm" disabled={!dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
      </span></div>}>
      <div className="form-row">
        {flat.map(([kk, v]) => (
          <div className="field" key={kk}>
            <label htmlFor={`${k}-${kk}`}>{FIELD_LABEL[kk] ?? kk.replace(/_/g, ' ')}</label>
            {typeof v === 'boolean' ? (
              <label className="row" style={{ height: 32 }}><input id={`${k}-${kk}`} type="checkbox" checked={v} onChange={(e) => setDraft({ ...draft, [kk]: e.target.checked })} /> {v ? 'on' : 'off'}</label>
            ) : (
              <input id={`${k}-${kk}`} className="input" type="number" step="any" value={v} onChange={(e) => setDraft({ ...draft, [kk]: e.target.value === '' ? '' : Number(e.target.value) })} />
            )}
            {defaults[kk] !== v && <span className="field__hint">default {String(defaults[kk])}</span>}
          </div>
        ))}
      </div>
    </Panel>
  );
}

export default function Settings() {
  const q = useApi<Resp>(['settings'], '/settings');
  const st = useStatus();
  const [token, setToken] = useState(getAdminToken() ?? '');
  const toast = useToast();
  if (q.isLoading) return <div className="page"><Loading /></div>;
  if (q.isError) return <div className="page"><ErrorState error={q.error} /></div>;
  const d = q.data!;
  return (
    <div className="page">
      <PageHead title="Settings" desc="Thresholds used by the analyses. Changes apply from the next run; existing results keep the settings they were computed with." />
      <div className="grid grid-2">
        {Object.keys(d.values).filter((k) => k !== 'freshness').map((k) => (
          <Group key={k} k={k} values={d.values[k]} defaults={d.defaults[k]} desc={d.descriptions[k]} />
        ))}
        <Panel title="Data freshness thresholds" sub={d.descriptions.freshness}>
          <dl className="kv">
            {Object.entries(d.values.freshness).map(([band, v]: any) => <div key={band} style={{ display: 'contents' }}><dt>{band === 'LEO' ? 'LEO' : 'Other regimes'}</dt><dd>fresh ≤ {v.fresh_days} d, outdated &gt; {v.outdated_days} d</dd></div>)}
          </dl>
        </Panel>
        <Panel title="Access and integrations">
          <div className="stack" style={{ gap: 10 }}>
            <div className="field">
              <label htmlFor="adm">Admin token (only needed when the server sets OS_ADMIN_TOKEN)</label>
              <div className="row">
                <input id="adm" className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} style={{ flex: 1 }} />
                <button className="btn btn--sm" onClick={() => { setAdminToken(token || null); toast(token ? 'Token stored in this browser' : 'Token cleared', 'success'); }}>Save</button>
              </div>
            </div>
            <dl className="kv">
              <dt>Space-Track</dt><dd>{st.data?.integrations.spacetrack ? 'configured' : 'not configured'}</dd>
              <dt>AI provider</dt><dd>{st.data?.integrations.ai_provider ? 'configured' : 'offline analyst'}</dd>
              <dt>Automatic updates</dt><dd>{st.data?.integrations.auto_update ? 'every 2 h' : 'off (OS_AUTO_UPDATE)'}</dd>
              <dt>API documentation</dt><dd><a href="/api/docs" target="_blank" rel="noreferrer">/api/docs</a></dd>
            </dl>
          </div>
        </Panel>
      </div>
    </div>
  );
}
