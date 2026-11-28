import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { AuthShell } from '../components/AuthShell';

// The reset token is a JWT whose (non-secret) payload carries the user id the API expects alongside it.
function userIdFromToken(token: string): string | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.userId === 'string' ? payload.userId : null;
  } catch {
    return null;
  }
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const userId = token ? userIdFromToken(token) : null;
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState(userId ? '' : 'This reset link is invalid.');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiFetch('/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, token, newPassword: password }),
      });
      if (res.ok) setDone(true);
      else setError((await res.json().catch(() => ({}))).error || 'Reset failed');
    } catch {
      setError('An error occurred');
    }
  };

  return (
    <AuthShell subtitle="Choose a New Password">
      {error && <div className="alert alert-danger">{error}</div>}
      {done ? (
        <div className="alert alert-success">Password updated. You can now log in.</div>
      ) : userId ? (
        <form onSubmit={submit}>
          <div className="input-group">
            <label>New password</label>
            <input type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          <button type="submit" className="btn-primary" style={{ width: '100%', marginTop: '1.25rem' }}>Update password</button>
        </form>
      ) : null}
      <p style={{ marginTop: '1.25rem', textAlign: 'center', fontSize: '0.875rem' }}>
        <Link to="/login" style={{ color: 'var(--accent-ledger)', fontWeight: 600 }}>Back to log in</Link>
      </p>
    </AuthShell>
  );
}
