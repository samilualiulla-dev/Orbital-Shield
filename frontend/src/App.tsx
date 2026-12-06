import { lazy, Suspense, useEffect } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { Loading } from './components/ui/States';

const Overview = lazy(() => import('./pages/Overview'));
const OrbitalView = lazy(() => import('./pages/OrbitalView'));
const Conjunctions = lazy(() => import('./pages/Conjunctions'));
const ConjunctionDetail = lazy(() => import('./pages/ConjunctionDetail'));
const Intelligence = lazy(() => import('./pages/Intelligence'));
const Maneuvers = lazy(() => import('./pages/Maneuvers'));
const Debris = lazy(() => import('./pages/Debris'));
const Reentry = lazy(() => import('./pages/Reentry'));
const Constellations = lazy(() => import('./pages/Constellations'));
const Catalog = lazy(() => import('./pages/Catalog'));
const ObjectProfile = lazy(() => import('./pages/ObjectProfile'));
const Simulation = lazy(() => import('./pages/Simulation'));
const AIAnalyst = lazy(() => import('./pages/AIAnalyst'));
const Reports = lazy(() => import('./pages/Reports'));
const Sources = lazy(() => import('./pages/Sources'));
const Settings = lazy(() => import('./pages/Settings'));
const ModelLibrary = lazy(() => import('./pages/ModelLibrary'));
const NotFound = lazy(() => import('./pages/NotFound'));

const TITLES: [RegExp, string][] = [
  [/^\/$/, 'Overview'], [/^\/orbital-view/, 'Orbital View'], [/^\/conjunctions/, 'Conjunction Analysis'],
  [/^\/intelligence\/maneuvers/, 'Maneuver Detection'], [/^\/intelligence/, 'Orbital Intelligence'],
  [/^\/debris/, 'Debris Analysis'], [/^\/reentry/, 'Re-entry Monitoring'], [/^\/constellations/, 'Constellations'],
  [/^\/catalog/, 'Object Catalog'], [/^\/objects/, 'Object'], [/^\/simulation/, 'Simulation Lab'], [/^\/ai/, 'AI Analyst'],
  [/^\/reports/, 'Reports'], [/^\/sources\/models/, '3D Model Library'], [/^\/sources/, 'Data Sources'], [/^\/settings/, 'Settings'],
];

function TitleSync() {
  const { pathname } = useLocation();
  useEffect(() => {
    const t = TITLES.find(([re]) => re.test(pathname))?.[1];
    document.title = t ? `${t} · OrbitalShield` : 'OrbitalShield';
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <AppShell>
      <TitleSync />
      <Suspense fallback={<div className="page"><Loading /></div>}>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/orbital-view" element={<OrbitalView />} />
          <Route path="/conjunctions" element={<Conjunctions />} />
          <Route path="/conjunctions/:id" element={<ConjunctionDetail />} />
          <Route path="/intelligence" element={<Intelligence />} />
          <Route path="/intelligence/maneuvers" element={<Maneuvers />} />
          <Route path="/intelligence/events" element={<Maneuvers />} />
          <Route path="/debris" element={<Debris />} />
          <Route path="/reentry" element={<Reentry />} />
          <Route path="/constellations" element={<Constellations />} />
          <Route path="/constellations/:key" element={<Constellations />} />
          <Route path="/catalog" element={<Catalog />} />
          <Route path="/objects/:id" element={<ObjectProfile />} />
          <Route path="/simulation" element={<Simulation />} />
          <Route path="/ai" element={<AIAnalyst />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/sources" element={<Sources />} />
          <Route path="/sources/models" element={<ModelLibrary />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}
