import { useState } from 'react';
import ConfigPage from './ConfigPage';
import LoadTestPage from './LoadTestPage';
import QueriesPage from './QueriesPage';

type View = 'loadtest' | 'setup' | 'queries';

const NAV: { id: View; label: string }[] = [
  { id: 'loadtest', label: 'Load Test' },
  { id: 'setup', label: 'Setup' },
  { id: 'queries', label: 'Queries' },
];

export default function App() {
  const [view, setView] = useState<View>('loadtest');

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <h1>SmartStock</h1>
          <span className="subtitle">Lakehouse//RT vs Serverless SQL</span>
        </div>
        <nav>
          {NAV.map((n) => (
            <button
              key={n.id}
              className={view === n.id ? 'nav-item active' : 'nav-item'}
              aria-current={view === n.id ? 'page' : undefined}
              onClick={() => setView(n.id)}
            >
              {n.label}
            </button>
          ))}
        </nav>
      </aside>
      <main>
        <header className="page-header">
          <h2>{NAV.find((n) => n.id === view)!.label}</h2>
        </header>
        {view === 'loadtest' && <LoadTestPage onOpenSetup={() => setView('setup')} />}
        {view === 'setup' && <ConfigPage />}
        {view === 'queries' && <QueriesPage onOpenSetup={() => setView('setup')} />}
      </main>
    </div>
  );
}
