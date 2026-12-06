import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { KeyRound, LogIn, UserPlus } from 'lucide-react';
import { useAuth, type PortalRole } from '../auth/AuthContext';
import { apiJson } from '../lib/api';
import { PortalLayout } from '../components/PortalLayout';
import { AlertBanner, StatusBadge } from '../components/UiPrimitives';

interface DemoAccountInfo {
  role: PortalRole;
  label: string;
  email: string;
  secretHint: string;
}

function defaultHomeForRole(role: PortalRole): string {
  if (role === 'CONTROLLER') return '/controller';
  if (role === 'SCANNING_OPERATOR') return '/scanning-hub';
  if (role === 'EVALUATOR') return '/evaluation';
  return '/candidate';
}

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [demoAccounts, setDemoAccounts] = useState<DemoAccountInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiJson<{ accounts: DemoAccountInfo[] }>('/api/v1/auth/demo-accounts')
      .then((d) => setDemoAccounts(d.accounts))
      .catch(() => undefined);
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const signedIn = await login(email, password);
      navigate(defaultHomeForRole(signedIn.role));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <PortalLayout title="Portal Sign In & Registration">
      <div style={{ maxWidth: 880, margin: '0 auto' }}>
        <div className="ph-page-header">
          <div>
            <h1 className="ph-h1">Portal Sign In</h1>
            <p className="ph-subtitle">
              Authenticate via server-verified `HttpOnly` JWT session cookies
            </p>
          </div>
          <Link to="/candidate" className="ph-btn">
            <UserPlus size={15} /> New Candidate Registration
          </Link>
        </div>

        {user && (
          <AlertBanner tone="info" title="Active Session">
            Currently signed in as <strong>{user.fullName}</strong> ({user.role}). Submitting below switches sessions cleanly on the server.
          </AlertBanner>
        )}

        <div className="ph-grid ph-grid-2">
          <form className="ph-card" onSubmit={(e) => void handleSubmit(e)}>
            <h2 className="ph-h2">Credentials</h2>
            {error && (
              <AlertBanner tone="error">{error}</AlertBanner>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <label className="ph-field">
                <span className="ph-label">Email Address</span>
                <input
                  className="ph-input"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@parikshahub.test"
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
                <LogIn size={15} /> {busy ? 'Verifying...' : 'Sign In'}
              </button>
            </div>
          </form>

          <section className="ph-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.5rem' }}>
              <KeyRound size={17} color="#142D4E" />
              <h2 className="ph-h2" style={{ margin: 0 }}>Synthetic Demo Accounts</h2>
            </div>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.85rem', marginTop: 0 }}>
              Seeded non-production accounts verified using scrypt password hashes and HS256 JWT cookies. Select an account to populate the sign-in form.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              {demoAccounts.map((acc) => (
                <div
                  key={acc.email}
                  className="ph-panel-beige"
                  style={{
                    marginBottom: 0,
                    padding: '0.65rem 0.8rem',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                  }}
                >
                  <div style={{ fontSize: '0.82rem' }}>
                    <div style={{ fontWeight: 600 }}>{acc.label}</div>
                    <div className="ph-mono" style={{ color: 'var(--color-text-muted)' }}>
                      {acc.email} / {acc.secretHint}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <StatusBadge tone="info">{acc.role}</StatusBadge>
                    <button
                      type="button"
                      className="ph-btn ph-btn-sm"
                      onClick={() => {
                        setEmail(acc.email);
                        setPassword(acc.secretHint);
                      }}
                    >
                      Use
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </PortalLayout>
  );
}
