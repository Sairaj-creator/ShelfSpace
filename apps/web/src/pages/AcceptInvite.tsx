import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { AuthShell } from '../components/AuthShell';

export function AcceptInvite({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiFetch('/auth/accept-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      if (res.ok) setDone(true);
      else setError((await res.json().catch(() => ({}))).error || 'Could not accept the invite');
    } catch {
      setError('An error occurred');
    }
  };

  return (
    <AuthShell subtitle="Join Your Team">
      {error && <div className="alert alert-danger">{error}</div>}
      {done ? (
        <div className="alert alert-success">
          Your account is ready. <Link to="/login" style={{ color: 'var(--accent-ledger)', fontWeight: 600 }}>Log in</Link>
        </div>
      ) : (
        <form onSubmit={submit}>
          <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>
            You were invited to a ShelfSpace organization. Choose a password to activate your account.
          </p>
          <div className="input-group">
            <label>Password</label>
            <input type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          <button type="submit" className="btn-primary" style={{ width: '100%', marginTop: '1.25rem' }}>Join organization</button>
        </form>
      )}
    </AuthShell>
  );
}
