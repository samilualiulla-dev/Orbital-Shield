import { NavLink } from 'react-router-dom';
import { Icon } from '@/components/ui/Icon';

const GROUPS: { label: string; items: { to: string; label: string; icon: string; end?: boolean }[] }[] = [
  { label: 'Main', items: [
    { to: '/', label: 'Overview', icon: 'overview', end: true },
    { to: '/orbital-view', label: 'Orbital View', icon: 'globe' },
    { to: '/conjunctions', label: 'Conjunction Analysis', icon: 'conj' },
  ] },
  { label: 'Intelligence', items: [
    { to: '/intelligence', label: 'Orbital Intelligence', icon: 'intel', end: true },
    { to: '/intelligence/maneuvers', label: 'Maneuver Detection', icon: 'maneuver' },
    { to: '/debris', label: 'Debris Analysis', icon: 'debris' },
    { to: '/reentry', label: 'Re-entry Monitoring', icon: 'reentry' },
    { to: '/constellations', label: 'Constellations', icon: 'const' },
  ] },
  { label: 'Tools', items: [
    { to: '/catalog', label: 'Object Catalog', icon: 'catalog' },
    { to: '/simulation', label: 'Simulation Lab', icon: 'sim' },
    { to: '/ai', label: 'AI Analyst', icon: 'ai' },
    { to: '/reports', label: 'Reports', icon: 'report' },
  ] },
  { label: 'System', items: [
    { to: '/sources', label: 'Data Sources', icon: 'sources' },
    { to: '/settings', label: 'Settings', icon: 'settings' },
  ] },
];

export function Logo() {
  return (
    <svg className="brand__mark" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="6.2" fill="none" stroke="#a3afba" strokeWidth="1.4" />
      <path d="M11.6 13.2a6.2 6.2 0 0 1 8.8 0" fill="none" stroke="#7895ac" strokeWidth="1.4" />
      <ellipse cx="16" cy="16" rx="13" ry="5" fill="none" stroke="#7895ac" strokeWidth="1.2" transform="rotate(-24 16 16)" />
      <circle cx="26.9" cy="11.3" r="1.8" fill="#e2e7ec" />
    </svg>
  );
}

export function Sidebar({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  return (
    <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
      <NavLink to="/" className="brand" onClick={onNavigate}>
        <Logo />
        <div>
          <div className="brand__name">OrbitalShield</div>
          <div className="brand__sub">Orbital intelligence</div>
        </div>
      </NavLink>
      {GROUPS.map((g) => (
        <nav key={g.label} className="nav-group" aria-label={g.label}>
          <div className="nav-group__label">{g.label}</div>
          {g.items.map((it) => (
            <NavLink key={it.to} to={it.to} end={it.end} className="nav-link" onClick={onNavigate}>
              <Icon name={it.icon} /> {it.label}
            </NavLink>
          ))}
        </nav>
      ))}
      <div className="sidebar__foot">
        Positions are SGP4 predictions from public element sets. <a href="/api/docs" target="_blank" rel="noreferrer">API docs</a>
      </div>
    </aside>
  );
}
