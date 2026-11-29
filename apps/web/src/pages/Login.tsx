import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { apiFetch, setAccessToken } from '../lib/api';
import { AuthShell } from '../components/AuthShell';

export function Login() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      const res = await apiFetch('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (res.ok) {
        const data = await res.json();
        setAccessToken(data.accessToken);
        navigate('/dashboard');
      } else {
        const errData = await res.json().catch(() => ({}));
        setError(errData.error || 'Login failed');
      }
    } catch {
      setError('Could not reach the server. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell subtitle="Sign In to Inventory Manifest">
      {error && <div className="alert alert-danger">{error}</div>}

      <form onSubmit={handleSubmit}>
        <div className="input-group">
          <label>Email</label>
          <input type="email" value={email} onChange={e => setEmail(e.target.value)} required />
        </div>
        <div className="input-group">
          <label>Password</label>
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} required />
        </div>
        <button type="submit" className="btn-primary" disabled={submitting} style={{ width: '100%', marginTop: '1.25rem' }}>
          {submitting ? 'Logging in…' : 'Log In'}
        </button>
      </form>

      <p style={{ marginTop: '1rem', textAlign: 'center', fontSize: '0.875rem' }}>
        <Link to="/forgot-password" style={{ color: 'var(--accent-ledger)', fontWeight: 600 }}>Forgot your password?</Link>
      </p>
      <p style={{ marginTop: '0.5rem', textAlign: 'center', fontSize: '0.875rem', color: 'var(--text-muted)' }}>
        Don't have an account? <Link to="/signup" style={{ color: 'var(--accent-ledger)', fontWeight: 600 }}>Sign up</Link>
      </p>
    </AuthShell>
  );
}
