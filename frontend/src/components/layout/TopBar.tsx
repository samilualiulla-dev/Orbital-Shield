import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, qs } from '@/api/client';
import { useApi, useStatus } from '@/api/hooks';
import type { ObjectSummary } from '@/api/types';
import { Icon } from '@/components/ui/Icon';
import { fmtRelative, fmtUTC } from '@/lib/format';
import { CATEGORY } from '@/lib/colors';

function UtcClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="utc-clock" aria-label="Current UTC time">{fmtUTC(now.toISOString(), true)} UTC</span>;
}

function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(0);
  const nav = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const term = q.trim();
  const res = useApi<{ total: number; items: ObjectSummary[] }>(['gsearch', term], term.length >= 2 ? `/objects${qs({ q: term, limit: 8 })}` : null);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const slash = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        box.current?.querySelector('input')?.focus();
      }
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', slash);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', slash); };
  }, []);

  const items = res.data?.items ?? [];
  const go = (o: ObjectSummary) => { setOpen(false); setQ(''); nav(`/objects/${o.norad_id}`); };
  return (
    <div className="global-search" ref={box} role="search">
      <Icon name="search" />
      <input
        value={q} placeholder="Search NORAD ID, name or designator" aria-label="Search the catalogue (shortcut /)"
        onChange={(e) => { setQ(e.target.value); setOpen(true); setIdx(0); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { setIdx((i) => Math.min(i + 1, items.length - 1)); e.preventDefault(); }
          if (e.key === 'ArrowUp') { setIdx((i) => Math.max(i - 1, 0)); e.preventDefault(); }
          if (e.key === 'Enter') {
            if (items[idx]) go(items[idx]);
            else if (term) { setOpen(false); nav(`/catalog?q=${encodeURIComponent(term)}`); }
          }
          if (e.key === 'Escape') setOpen(false);
        }}
      />
      <kbd aria-hidden="true">/</kbd>
      {open && term.length >= 2 && (
        <div className="search-results" role="listbox">
          {res.isLoading && <div className="state">Searching…</div>}
          {!res.isLoading && items.length === 0 && <div className="state">No objects match “{term}”.</div>}
          {items.map((o, i) => (
            <button key={o.norad_id} role="option" aria-selected={i === idx} onMouseEnter={() => setIdx(i)} onClick={() => go(o)}>
              <span className="faint mono">{o.norad_id}</span>
              <span>{o.name ?? '—'}</span>
              <span className="row faint" style={{ gap: 6 }}>
                <span className="swatch" style={{ background: CATEGORY[o.category]?.color }} />{o.regime}
              </span>
            </button>
          ))}
          {(res.data?.total ?? 0) > items.length && (
            <button onClick={() => { setOpen(false); nav(`/catalog?q=${encodeURIComponent(term)}`); }}>
              <span /> <span className="muted">All {res.data!.total} results in the catalogue</span> <span />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface Notif { id: number; time: string; level: string; kind: string; title: string; body: string | null; link: string | null; read: boolean }

function Notifications({ unread }: { unread: number }) {
  const [open, setOpen] = useState(false);
  const list = useApi<Notif[]>(['notifications'], open ? '/notifications' : null);
  const qc = useQueryClient();
  const markRead = async () => { await api.post('/notifications/read-all'); qc.invalidateQueries({ queryKey: ['status'] }); qc.invalidateQueries({ queryKey: ['notifications'] }); };
  return (
    <>
      <button className="icon-btn" aria-label={`Notifications, ${unread} unread`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="bell" />{unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Notifications">
          <div className="popover__head">
            <strong>Notifications</strong>
            <button className="btn btn--ghost btn--sm" onClick={markRead} disabled={!unread}>Mark all read</button>
          </div>
          {list.data?.length === 0 && <div className="state">Nothing yet. Alerts about close approaches, manoeuvre candidates and data updates appear here.</div>}
          {list.data?.map((n) => (
            <Link key={n.id} className="notif" to={n.link ?? '#'} onClick={() => setOpen(false)}>
              <div className="notif__title">
                <span className={`badge ${n.level === 'warning' ? 'badge--warning' : n.level === 'critical' ? 'badge--critical' : ''}`}>{n.kind}</span>
                <span style={{ fontWeight: n.read ? 400 : 600 }}>{n.title}</span>
              </div>
              {n.body && <div className="notif__body">{n.body}</div>}
              <div className="notif__time">{fmtRelative(n.time)}</div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const st = useStatus();
  const mode = st.data?.data_mode.mode;
  const jobs = st.data?.jobs ?? [];
  return (
    <header className="topbar">
      <button className="icon-btn topbar__burger" aria-label="Open navigation" onClick={onMenu}><Icon name="menu" /></button>
      <GlobalSearch />
      <div className="topbar__spacer" />
      {jobs.length > 0 && (
        <Link to="/sources" className="status-pill" title="Background jobs">
          <span className="spinner" style={{ width: 12, height: 12 }} /> {jobs[0].kind.replace('_', ' ')} {Math.round(jobs[0].progress * 100)}%
        </Link>
      )}
      <Link to="/sources" className="status-pill" title="Data status">
        <span className="swatch" style={{ background: mode === 'real' ? 'var(--good)' : mode === 'demo' ? 'var(--warning)' : 'var(--neutral)' }} />
        {st.isError ? 'Backend offline' : mode === 'real' ? 'Catalogue data' : mode === 'demo' ? 'Demo data' : mode === 'empty' ? 'No data loaded' : '…'}
        {st.data?.newest_epoch && <span className="faint">newest element {fmtRelative(st.data.newest_epoch)}</span>}
      </Link>
      <Notifications unread={st.data?.unread_notifications ?? 0} />
      <span className="topbar__sep" aria-hidden="true" />
      <UtcClock />
    </header>
  );
}
