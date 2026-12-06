import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ShieldCheck, UserPlus } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../components/ToastContext';
import { PublicLayout } from '../components/PublicLayout';
import { DelayedLoadingPanel, LoadingButton } from '../components/LoadingPrimitives';
import { AlertBanner } from '../components/UiPrimitives';
import { defaultHomeForRole } from '../lib/roles';

export function RegisterPage() {
  const { user, loading, registerCandidate } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('1998-06-15');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (loading) {
    return (
      <PublicLayout title="Candidate Registration">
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

    if (fullName.trim().length < 2) {
      setError('Please enter your full legal name (at least 2 characters).');
      return;
    }
    if (!email.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (phone.trim().length < 8) {
      setError('Please enter a valid mobile number (at least 8 digits).');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password and confirmation do not match.');
      return;
    }

    setBusy(true);
    try {
      await registerCandidate({
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        dob,
        category: 'GENERAL',
        isPwd: false,
        requiresGroundFloor: false,
        requiresScribe: false,
        password,
      });
      toast.showSuccess(
        'Account registered successfully. Complete your examination application inside your dashboard.',
      );
      navigate('/candidate', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Account registration failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicLayout title="Candidate Registration">
      <div style={{ maxWidth: 680, margin: '1rem auto' }}>
        <div className="ph-page-header">
          <div>
            <h1 className="ph-h1">Candidate Account Registration</h1>
            <p className="ph-subtitle">
              Create your ParikshaHub account to access the candidate workspace and complete your examination application
            </p>
          </div>
        </div>

        <form className="ph-card" onSubmit={(e) => void handleSubmit(e)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
            <ShieldCheck size={18} color="#142D4E" />
            <h2 className="ph-h2" style={{ margin: 0 }}>Create Your Account</h2>
          </div>

          {error && <AlertBanner tone="error">{error}</AlertBanner>}

          <div className="ph-grid ph-grid-2" style={{ gap: '0.9rem' }}>
            <label className="ph-field">
              <span className="ph-label">Full Name</span>
              <input
                className="ph-input"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Aarav Kumar"
                required
              />
            </label>

            <label className="ph-field">
              <span className="ph-label">Email Address</span>
              <input
                className="ph-input"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="candidate@example.test"
                required
              />
            </label>

            <label className="ph-field">
              <span className="ph-label">Mobile Number</span>
              <input
                className="ph-input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="9876543210"
                required
              />
            </label>

            <label className="ph-field">
              <span className="ph-label">Date of Birth</span>
              <input
                className="ph-input"
                type="date"
                value={dob}
                onChange={(e) => setDob(e.target.value)}
                required
              />
            </label>

            <label className="ph-field">
              <span className="ph-label">Password (min 6 characters)</span>
              <input
                className="ph-input"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Choose a password"
                required
              />
            </label>

            <label className="ph-field">
              <span className="ph-label">Confirm Password</span>
              <input
                className="ph-input"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                required
              />
            </label>
          </div>

          <div className="ph-panel-beige" style={{ marginTop: '1rem', marginBottom: '1rem', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
            After creating your account, you will be signed in and taken to your Candidate Dashboard to enter reservation category, photograph, district preferences, accessibility requests, and fee confirmation.
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
              Already have an account? <Link to="/login">Sign In</Link>
            </span>
            <LoadingButton
              type="submit"
              className="ph-btn ph-btn-primary"
              busy={busy}
              pendingLabel="Creating Account..."
            >
              <UserPlus size={15} /> Register Account
            </LoadingButton>
          </div>
        </form>
      </div>
    </PublicLayout>
  );
}
