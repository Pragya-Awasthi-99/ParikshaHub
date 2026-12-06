import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, KeyRound, LogIn, ShieldCheck, UserPlus } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { apiJson } from '../lib/api';
import { defaultHomeForRole } from '../lib/roles';
import { PublicLayout } from '../components/PublicLayout';
import { DelayedLoadingPanel, LoadingButton } from '../components/LoadingPrimitives';
import { AlertBanner, StatusBadge } from '../components/UiPrimitives';

interface DemoAccount {
  role: string;
  label: string;
  email: string;
  secretHint: string;
}

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [demoExpanded, setDemoExpanded] = useState(true);

  useEffect(() => {
    let active = true;
    apiJson<{ accounts: DemoAccount[] }>('/api/v1/auth/demo-accounts')
      .then((res) => {
        if (active && Array.isArray(res.accounts)) {
          setDemoAccounts(res.accounts);
        }
      })
      .catch(() => {
        // Hidden gracefully when backend disables demo accounts
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <PublicLayout title="Portal Sign In">
        <DelayedLoadingPanel loading={true} label="Checking active session..." />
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

  function applyDemoAccount(acc: DemoAccount) {
    setEmail(acc.email);
    setPassword(acc.secretHint);
    setError('');
  }

  return (
    <PublicLayout title="Portal Sign In">
      <div style={{ maxWidth: demoAccounts.length > 0 ? 1020 : 520, margin: '1rem auto' }}>
        <div className="ph-page-header">
          <div>
            <h1 className="ph-h1">Portal Sign In</h1>
            <p className="ph-subtitle">
              Sign in with your registered email address and password to access your dashboard
            </p>
          </div>
        </div>

        <div
          className={demoAccounts.length > 0 ? 'ph-grid ph-grid-2' : undefined}
          style={{ alignItems: 'start', gap: '1.25rem' }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <form className="ph-card" style={{ marginBottom: 0 }} onSubmit={(e) => void handleSubmit(e)}>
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

                <LoadingButton
                  type="submit"
                  className="ph-btn ph-btn-primary"
                  busy={busy}
                  pendingLabel="Signing In..."
                >
                  <LogIn size={15} /> Sign In
                </LoadingButton>
              </div>
            </form>

            <section
              className="ph-panel-beige"
              style={{
                marginBottom: 0,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
                flexWrap: 'wrap',
              }}
            >
              <div>
                <strong style={{ color: 'var(--color-navy)', fontSize: '0.9rem' }}>New Applicant?</strong>
                <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                  Register once to apply, choose district preferences, and track your exam lifecycle.
                </div>
              </div>
              <Link to="/register" className="ph-btn">
                <UserPlus size={15} /> Register as Candidate
              </Link>
            </section>
          </div>

          {demoAccounts.length > 0 && (
            <section className="ph-card" style={{ marginBottom: 0 }} aria-label="Demo Account Credentials">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <KeyRound size={16} color="#142D4E" />
                  <h2 className="ph-h2" style={{ margin: 0, fontSize: '0.98rem' }}>Demo Passwords</h2>
                </div>
                <button
                  type="button"
                  className="ph-btn ph-btn-sm"
                  onClick={() => setDemoExpanded((prev) => !prev)}
                  aria-expanded={demoExpanded}
                >
                  {demoExpanded ? (
                    <>
                      <ChevronUp size={14} /> Hide
                    </>
                  ) : (
                    <>
                      <ChevronDown size={14} /> Show
                    </>
                  )}
                </button>
              </div>

              {demoExpanded && (
                <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                    Select a demo role below to auto-fill its email and password into the login form.
                  </p>
                  {demoAccounts.map((acc) => (
                    <div
                      key={acc.email}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.75rem',
                        padding: '0.6rem 0.75rem',
                        border: '1px solid var(--color-border)',
                        borderRadius: 6,
                        backgroundColor: 'var(--color-beige)',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.15rem', flexWrap: 'wrap' }}>
                          <StatusBadge tone="info">{acc.role}</StatusBadge>
                          <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-text)' }}>
                            {acc.label.replace(' (Synthetic)', '')}
                          </span>
                        </div>
                        <div className="ph-mono" style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                          {acc.email} &nbsp;|&nbsp; <strong style={{ color: 'var(--color-navy)' }}>{acc.secretHint}</strong>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ph-btn ph-btn-sm"
                        onClick={() => applyDemoAccount(acc)}
                      >
                        Fill
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}
