import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { AuthShell } from '../components/AuthShell';

export function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const [state, setState] = useState<'working' | 'ok' | 'error'>(token ? 'working' : 'error');
  const [message, setMessage] = useState(token ? '' : 'This verification link is missing its token.');

  useEffect(() => {
    if (!token) return;
    apiFetch('/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        if (res.ok) setState('ok');
        else {
          const data = await res.json().catch(() => ({}));
          setMessage(data.error || 'Verification failed.');
          setState('error');
        }
      })
      .catch(() => { setMessage('Could not reach the server.'); setState('error'); });
  }, [token]);

  return (
    <AuthShell subtitle="Email Verification">
      {state === 'working' && <p style={{ textAlign: 'center', color: 'var(--text-muted)' }}>Verifying your email…</p>}
      {state === 'ok' && <div className="alert alert-success">Email verified! You can now log in.</div>}
      {state === 'error' && <div className="alert alert-danger">{message}</div>}
      <p style={{ marginTop: '1.25rem', textAlign: 'center', fontSize: '0.875rem' }}>
        <Link to="/login" style={{ color: 'var(--accent-ledger)', fontWeight: 600 }}>Go to log in</Link>
      </p>
    </AuthShell>
  );
}
