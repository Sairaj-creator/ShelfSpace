import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { apiFetch, setAccessToken } from '../lib/api';
import { AcceptInvite } from './AcceptInvite';
import { AuthShell } from '../components/AuthShell';

export function Signup() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const inviteToken = searchParams.get('invite');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [orgName, setOrgName] = useState('');
  const [error, setError] = useState('');
  const [accountExists, setAccountExists] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setAccountExists(false);
    setSubmitting(true);

    try {
      const res = await apiFetch('/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, orgName }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && data.accessToken) {
        // Demo deployments verify instantly and sign you in: go straight to the app.
        setAccessToken(data.accessToken);
        navigate('/dashboard');
      } else if (res.ok) {
        setCheckEmail(true);
      } else {
        setAccountExists(res.status === 409);
        setError(data.error || 'Signup failed');
      }
    } catch {
      setError('Could not reach the server. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (inviteToken) return <AcceptInvite token={inviteToken} />;

  return (
    <AuthShell subtitle="Create Store Organization">
      {error && (
        <div className="alert alert-danger">
          <span>
            {error}{' '}
            {accountExists && <Link to="/login" style={{ color: 'inherit', fontWeight: 700 }}>Go to log in</Link>}
          </span>
        </div>
      )}
      {checkEmail ? (
        <div className="alert alert-success">
          Signup successful! Please check your email for a verification link to log in.
        </div>
      ) : (
        <form onSubmit={handleSubmit}>
          <div className="input-group">
            <label>Organization Name</label>
            <input type="text" value={orgName} onChange={e => setOrgName(e.target.value)} required />
          </div>
          <div className="input-group">
            <label>Email</label>
            <input type="email" value={email} onChange={e => setEmail(e.target.value)} required />
          </div>
          <div className="input-group">
            <label>Password</label>
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} required />
          </div>
          <button type="submit" className="btn-primary" disabled={submitting} style={{ width: '100%', marginTop: '1.25rem' }}>
            {submitting ? 'Creating account…' : 'Sign Up'}
          </button>
        </form>
      )}

      <p style={{ marginTop: '1.25rem', textAlign: 'center', fontSize: '0.875rem', color: 'var(--text-muted)' }}>
        Already have an account? <Link to="/login" style={{ color: 'var(--accent-ledger)', fontWeight: 600 }}>Log in</Link>
      </p>
    </AuthShell>
  );
}
