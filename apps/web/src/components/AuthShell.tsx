import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export function AuthShell({ subtitle, children }: { subtitle: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', backgroundColor: 'var(--bg-paper)', padding: '1rem' }}>
      <div className="card" style={{ width: '100%', maxWidth: '420px', padding: '2.5rem 2rem' }}>
        <div style={{ textAlign: 'center', marginBottom: '1.75rem' }}>
          <h1 style={{ fontSize: '1.75rem', marginBottom: '0.25rem' }}>
            <Link to="/" style={{ color: 'var(--accent-ledger)', textDecoration: 'none' }}>SHELFSPACE</Link>
          </h1>
          <p style={{ fontSize: '0.8125rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 600 }}>
            {subtitle}
          </p>
        </div>
        {children}
      </div>
    </div>
  );
}
