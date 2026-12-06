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
      <circle cx="16" cy="16" r="6" fill="#338ced" />
      <ellipse cx="16" cy="16" rx="13" ry="5.2" fill="none" stroke="#9fb3cc" strokeWidth="1.3" transform="rotate(-28 16 16)" />
      <circle cx="26.6" cy="10.6" r="1.9" fill="#e8eef6" />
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
