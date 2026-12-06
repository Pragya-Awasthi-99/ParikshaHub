import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bell,
  CalendarDays,
  CreditCard,
  FileText,
  HelpCircle,
  LayoutDashboard,
  QrCode,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { defaultHomeForRole } from '../lib/roles';
import { PublicLayout } from '../components/PublicLayout';
import { AlertBanner, StatusBadge } from '../components/UiPrimitives';

const PUBLIC_NOTICES: Array<{ title: string; date: string; summary: string; tag: string }> = [
  {
    title: 'Online Application & Fee Payment Window Open',
    date: 'Cycle 2026',
    summary:
      'Eligible candidates may complete online registration, upload a passport photograph, select three distinct district preferences, and confirm their ₹500 examination fee (SC/ST/PwD fee waiver applicable).',
    tag: 'Active',
  },
  {
    title: 'Admit Card Issuance & Accessibility Arrangements',
    date: 'Pre-Examination',
    summary:
      'Admit cards are issued digitally in the Candidate Dashboard once seat allocation is completed. Candidates with declared PwD status requiring ground-floor seating or a scribe are accommodated per board norms.',
    tag: 'Advisory',
  },
  {
    title: 'Multi-Shift OMR Evaluation & Public QR Verification',
    date: 'Post-Examination',
    summary:
      'Provisional and revised 150-question answer keys undergo normalised merit computation prior to formal result publication. Public admit card verification remains privacy-preserving.',
    tag: 'Notice',
  },
];

export function LandingPage() {
  const { user } = useAuth();

  return (
    <PublicLayout title="Recruitment Examination Portal">
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">Saptagiri State Recruitment Examination Portal</h1>
          <p className="ph-subtitle">
            Unified examination portal for candidate registration, admit card download, QR verification, and published results
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {user ? (
            <Link to={defaultHomeForRole(user.role)} className="ph-btn ph-btn-primary">
              <LayoutDashboard size={16} /> Open My Dashboard
            </Link>
          ) : (
            <>
              <Link to="/candidate" className="ph-btn ph-btn-primary">
                <UserPlus size={16} /> Candidate Registration
              </Link>
              <Link to="/login" className="ph-btn">
                Sign In
              </Link>
            </>
          )}
          <Link to="/verify" className="ph-btn">
            <QrCode size={16} /> Verify Admit Card
          </Link>
        </div>
      </div>

      <AlertBanner tone="info" title="Public Information Notice">
        <strong>Saptagiri State Recruitment Board</strong> — This is the public examination portal for applicants and verification authorities. Candidates must sign in to access personal fee receipts, admit cards, or published scorecards.
      </AlertBanner>

      <div className="ph-grid ph-grid-2" style={{ marginBottom: '1.25rem' }}>
        <section className="ph-card" style={{ marginBottom: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <Bell size={18} color="#142D4E" />
            <h2 className="ph-h2" style={{ margin: 0 }}>Latest Examination Notices</h2>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {PUBLIC_NOTICES.map((notice) => (
              <div
                key={notice.title}
                style={{
                  paddingBottom: '0.75rem',
                  borderBottom: '1px solid var(--color-border)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
                  <strong style={{ color: 'var(--color-navy)', fontSize: '0.92rem' }}>{notice.title}</strong>
                  <StatusBadge tone="info">{notice.tag}</StatusBadge>
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginBottom: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <CalendarDays size={13} /> {notice.date}
                </div>
                <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                  {notice.summary}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="ph-card" style={{ marginBottom: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <ShieldCheck size={18} color="#142D4E" />
            <h2 className="ph-h2" style={{ margin: 0 }}>Candidate Services &amp; Quick Links</h2>
          </div>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', marginTop: 0 }}>
            Complete each stage of the examination lifecycle through your verified candidate account or verify an issued admit card publicly.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', paddingBottom: '0.6rem', borderBottom: '1px solid var(--color-border)' }}>
              <div>
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <FileText size={15} color="#142D4E" /> Online Application &amp; Fee Confirmation
                </strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Submit personal profile, photograph, three district preferences, and ₹500 fee (or SC/ST/PwD waiver)
                </div>
              </div>
              <Link to="/candidate" className="ph-btn ph-btn-sm ph-btn-primary">
                Apply <ArrowRight size={14} />
              </Link>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', paddingBottom: '0.6rem', borderBottom: '1px solid var(--color-border)' }}>
              <div>
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <CreditCard size={15} color="#142D4E" /> Admit Card &amp; Published Result Access
                </strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Sign in to download your hall ticket PDF, view assigned centre, or check published merit rank
                </div>
              </div>
              <Link to={user ? defaultHomeForRole(user.role) : '/login'} className="ph-btn ph-btn-sm">
                {user ? 'Open' : 'Sign In'} <ArrowRight size={14} />
              </Link>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
              <div>
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <QrCode size={15} color="#142D4E" /> Public Admit Card Verification
                </strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Check roll number, examination centre, shift, and issuance validity using a QR token (no PII shown)
                </div>
              </div>
              <Link to="/verify" className="ph-btn ph-btn-sm">
                Verify QR <ArrowRight size={14} />
              </Link>
            </div>
          </div>
        </section>
      </div>

      <section className="ph-card" style={{ marginBottom: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.65rem' }}>
          <HelpCircle size={18} color="#142D4E" />
          <h2 className="ph-h2" style={{ margin: 0 }}>Examination Information, Rules &amp; Help</h2>
        </div>
        <div className="ph-grid ph-grid-3" style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
          <div>
            <strong style={{ color: 'var(--color-navy)' }}>1. Application &amp; Fee Policy</strong>
            <p style={{ margin: '0.3rem 0 0' }}>
              Standard examination fee is ₹500. SC, ST, and verified PwD applicants receive a full fee waiver. Always reconcile any pending payment reference before attempting another transaction.
            </p>
          </div>
          <div>
            <strong style={{ color: 'var(--color-navy)' }}>2. Centre Preferences &amp; Accessibility</strong>
            <p style={{ margin: '0.3rem 0 0' }}>
              Applicants choose three distinct districts. Allocation honours submission priority and accessibility needs, including ground-floor seating and scribe facilities for eligible PwD candidates.
            </p>
          </div>
          <div>
            <strong style={{ color: 'var(--color-navy)' }}>3. Marking Scheme &amp; Normalisation</strong>
            <p style={{ margin: '0.3rem 0 0' }}>
              Each 150-question paper awards +1 for a correct answer, −0.25 for an incorrect answer, 0 for blank responses, and +1 for dropped questions. Multi-shift results apply Z-score normalisation.
            </p>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
