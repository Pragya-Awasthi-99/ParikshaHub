import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Award,
  Building2,
  ClipboardCheck,
  HelpCircle,
  QrCode,
  ScanLine,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { apiJson } from '../lib/api';
import { PortalLayout } from '../components/PortalLayout';
import { AlertBanner, StatCard, StatusBadge } from '../components/UiPrimitives';

interface PublicCentreSummary {
  id: string;
  code: string;
  districtCode: string;
  shifts: Array<{ shiftCode: string; totalSeats: number; startsAt: string }>;
}

export function LandingPage() {
  const { user, candidate } = useAuth();
  const [centres, setCentres] = useState<PublicCentreSummary[]>([]);
  const [publishedAvailable, setPublishedAvailable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiJson<{ items: PublicCentreSummary[] }>('/api/v1/examination/centres').catch(() => ({
        items: [],
      })),
      apiJson<{ published: boolean }>('/api/v1/results/merit?scope=GLOBAL')
        .then(() => true)
        .catch(() => false),
    ]).then(([centreData, hasPublished]) => {
      if (!active) return;
      setCentres(centreData.items);
      setPublishedAvailable(hasPublished);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const configuredDistricts = new Set(centres.map((c) => c.districtCode));
  const totalConfiguredSeats = centres.reduce(
    (sum, c) => sum + c.shifts.reduce((sSum, s) => sSum + s.totalSeats, 0),
    0,
  );

  return (
    <PortalLayout title="Recruitment Examination Overview">
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">ParikshaHub Recruitment Examination Portal</h1>
          <p className="ph-subtitle">
            Saptagiri State Recruitment Board — Unified platform from candidate registration through result publication
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Link to="/candidate" className="ph-btn ph-btn-primary">
            <UserCheck size={16} />
            {candidate ? 'Open My Dashboard' : 'Candidate Registration / Apply'}
          </Link>
          <Link to="/verify" className="ph-btn">
            <QrCode size={16} /> Verify Admit Card
          </Link>
        </div>
      </div>

      <AlertBanner tone="info" title="Institutional Simulation Notice">
        <strong>Saptagiri State Recruitment Board</strong> is a fictional recruitment authority created for engineering evaluation. Live statuses below reflect only records persisted in the active backend environment.
      </AlertBanner>

      <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
        <StatCard
          label="Configured Centres"
          value={loading ? '...' : centres.length}
          hint="Live count from examination_db"
        />
        <StatCard
          label="Configured Districts"
          value={loading ? '...' : configuredDistricts.size}
          hint="Districts with active seat capacity"
        />
        <StatCard
          label="Total Seat Capacity"
          value={loading ? '...' : totalConfiguredSeats}
          hint="Across configured shifts"
        />
        <StatCard
          label="Global Merit Results"
          value={publishedAvailable === null ? '...' : publishedAvailable ? 'Published' : 'Unpublished'}
          hint={publishedAvailable ? 'Public merit view available' : 'Awaiting final release'}
        />
      </div>

      <div className="ph-grid ph-grid-2">
        <section className="ph-card">
          <h2 className="ph-h2">Candidate Services</h2>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem', marginTop: 0 }}>
            Register once with a verified session, upload your photograph, choose three distinct district preferences, pay the ₹500 fee (or apply SC/ST/PWD waiver), download your admit card, and check published results.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.55rem 0', borderBottom: '1px solid var(--color-border)' }}>
              <div>
                <strong>Application &amp; Status</strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  {candidate?.application
                    ? `Active Application: ${candidate.application.applicationNumber} (${candidate.application.status})`
                    : user
                      ? `Signed in as ${user.fullName}`
                      : 'Register or sign in to continue an existing application'}
                </div>
              </div>
              <Link to="/candidate" className="ph-btn ph-btn-sm ph-btn-primary">
                Open <ArrowRight size={14} />
              </Link>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.55rem 0', borderBottom: '1px solid var(--color-border)' }}>
              <div>
                <strong>Admit Card Access</strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Retrieve your generated PDF, centre, shift, and QR token after sign-in
                </div>
              </div>
              <Link to="/candidate" className="ph-btn ph-btn-sm">
                View Card <ArrowRight size={14} />
              </Link>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.55rem 0', borderBottom: '1px solid var(--color-border)' }}>
              <div>
                <strong>Public Admit Card Verification</strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Verify roll number, centre, shift, and issuance validity via QR token (no PII exposed)
                </div>
              </div>
              <Link to="/verify" className="ph-btn ph-btn-sm">
                Verify QR <ArrowRight size={14} />
              </Link>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '0.55rem' }}>
              <div>
                <strong>Published Results &amp; Marks Comparison</strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Accessible only after authorised final publication; includes per-question diffs
                </div>
              </div>
              {publishedAvailable ? (
                <StatusBadge tone="success">Released</StatusBadge>
              ) : (
                <StatusBadge tone="neutral">Pending Release</StatusBadge>
              )}
            </div>
          </div>
        </section>

        <section className="ph-card">
          <h2 className="ph-h2">Authorised Examination Portals</h2>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem', marginTop: 0 }}>
            Role-restricted workspaces for board officials. Protected endpoints enforce server-signed session roles (`CONTROLLER`, `SCANNING_OPERATOR`, `EVALUATOR`).
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <Link to="/controller" className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--color-text)' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                <ClipboardCheck size={17} color="#142D4E" /> Examination Controller Dashboard
              </span>
              <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>Centres, Allocation &amp; Admit Cards</span>
            </Link>

            <Link to="/scanning-hub" className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--color-text)' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                <ScanLine size={17} color="#142D4E" /> District Scanning Hub
              </span>
              <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>Resumable OMR Batches &amp; Checksums</span>
            </Link>

            <Link to="/evaluation" className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--color-text)' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                <Award size={17} color="#142D4E" /> Evaluation &amp; Normalisation
              </span>
              <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>150-Q Keys, Re-scoring &amp; Publication</span>
            </Link>

            <Link to="/ops" className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--color-text)' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                <Activity size={17} color="#142D4E" /> System Operations &amp; Testing Console
              </span>
              <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>Readiness, Clock &amp; Simulators</span>
            </Link>
          </div>
        </section>
      </div>

      <section className="ph-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
          <HelpCircle size={18} color="#142D4E" />
          <h2 className="ph-h2" style={{ margin: 0 }}>Examination Rules &amp; Help</h2>
        </div>
        <div className="ph-grid ph-grid-3" style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
          <div>
            <strong style={{ color: 'var(--color-navy)' }}>Fee &amp; Payment Policy</strong>
            <p style={{ margin: '0.3rem 0 0' }}>
              Standard fee is ₹500; SC, ST, and PWD categories receive a full fee waiver. If a gateway timeout leaves payment status pending verification, reconcile the existing reference before initiating a new charge.
            </p>
          </div>
          <div>
            <strong style={{ color: 'var(--color-navy)' }}>Deterministic Seat Allocation</strong>
            <p style={{ margin: '0.3rem 0 0' }}>
              Each applicant selects three distinct district preferences. Seats are allocated deterministically by preference order and submission time, preserving ground-floor and scribe capacities.
            </p>
          </div>
          <div>
            <strong style={{ color: 'var(--color-navy)' }}>Scoring &amp; Normalisation</strong>
            <p style={{ margin: '0.3rem 0 0' }}>
              150-question paper per shift: +1 correct, −0.25 incorrect, 0 unanswered, and +1 for all candidates on dropped questions. Final multi-shift scores use Z-score normalisation rounded to 2 decimal places.
            </p>
          </div>
        </div>
        {centres.length > 0 && (
          <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)', fontSize: '0.82rem', color: 'var(--color-text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
            <Building2 size={15} />
            <span>Active configured districts: {[...configuredDistricts].sort().join(', ')}</span>
          </div>
        )}
      </section>
    </PortalLayout>
  );
}
