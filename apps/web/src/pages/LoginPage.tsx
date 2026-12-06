import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { LogIn, ShieldCheck, UserPlus } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { defaultHomeForRole } from '../lib/roles';
import { PublicLayout } from '../components/PublicLayout';
import { AlertBanner, LoadingState } from '../components/UiPrimitives';

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (loading) {
    return (
      <PublicLayout title="Portal Sign In">
        <LoadingState label="Checking active session..." />
      </PublicLayout>
    );
  }

  if (user) {
    return <Navigate to={defaultHomeForRole(user.role)} replace />;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const signedIn = await login(email, password);
      navigate(defaultHomeForRole(signedIn.role), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicLayout title="Portal Sign In">
      <div style={{ maxWidth: 480, margin: '1rem auto' }}>
        <div className="ph-page-header">
          <div>
            <h1 className="ph-h1">Portal Sign In</h1>
            <p className="ph-subtitle">
              Sign in with your registered email address and password to access your dashboard
            </p>
          </div>
        </div>

        <form className="ph-card" onSubmit={(e) => void handleSubmit(e)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
            <ShieldCheck size={18} color="#142D4E" />
            <h2 className="ph-h2" style={{ margin: 0 }}>Account Credentials</h2>
          </div>

          {error && <AlertBanner tone="error">{error}</AlertBanner>}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <label className="ph-field">
              <span className="ph-label">Email Address</span>
              <input
                className="ph-input"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter registered email address"
              />
            </label>

            <label className="ph-field">
              <span className="ph-label">Password</span>
              <input
                className="ph-input"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
              />
            </label>

            <button type="submit" className="ph-btn ph-btn-primary" disabled={busy}>
              <LogIn size={15} /> {busy ? 'Signing In...' : 'Sign In'}
            </button>
          </div>
        </form>

        <section className="ph-panel-beige" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div>
            <strong style={{ color: 'var(--color-navy)', fontSize: '0.9rem' }}>New Applicant?</strong>
            <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
              Register once to apply, choose district preferences, and track your exam lifecycle.
            </div>
          </div>
          <Link to="/candidate" className="ph-btn">
            <UserPlus size={15} /> Register as Candidate
          </Link>
        </section>
      </div>
    </PublicLayout>
  );
}
