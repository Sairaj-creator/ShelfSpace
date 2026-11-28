import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { AuthShell } from '../components/AuthShell';

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiFetch('/auth/request-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (res.ok) setSent(true);
      else setError((await res.json().catch(() => ({}))).error || 'Request failed');
    } catch {
      setError('An error occurred');
    }
  };

  return (
    <AuthShell subtitle="Reset Password">
      {error && <div className="alert alert-danger">{error}</div>}
      {sent ? (
        <div className="alert alert-success">If an account exists for that email, a reset link is on its way.</div>
      ) : (
        <form onSubmit={submit}>
          <div className="input-group">
            <label>Email</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <button type="submit" className="btn-primary" style={{ width: '100%', marginTop: '1.25rem' }}>Send reset link</button>
        </form>
      )}
      <p style={{ marginTop: '1.25rem', textAlign: 'center', fontSize: '0.875rem' }}>
        <Link to="/login" style={{ color: 'var(--accent-ledger)', fontWeight: 600 }}>Back to log in</Link>
      </p>
    </AuthShell>
  );
}
