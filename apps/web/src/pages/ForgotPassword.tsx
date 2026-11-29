import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { AuthShell } from '../components/AuthShell';

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  // null = still checking. Without an email provider the reset link can't reach anyone's inbox.
  const [emailDelivery, setEmailDelivery] = useState<boolean | null>(null);

  useEffect(() => {
    apiFetch('/auth/config')
      .then((res) => (res.ok ? res.json() : { emailDelivery: true }))
      .then((cfg) => setEmailDelivery(cfg.emailDelivery !== false))
      .catch(() => setEmailDelivery(true));
  }, []);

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
      {emailDelivery === false ? (
        <div className="alert alert-warning" style={{ display: 'block' }}>
          This ShelfSpace deployment doesn't send email, so a password reset link can't be delivered.
          Ask whoever runs this workspace to reset your access, or create a new account.
        </div>
      ) : sent ? (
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
