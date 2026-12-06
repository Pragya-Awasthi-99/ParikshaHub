import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Bell,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  MessageSquareWarning,
  QrCode,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { ApiError, apiJson, formatIst, formatIstDate } from '../lib/api';
import { DashboardLayout } from '../components/DashboardLayout';
import { PublicLayout } from '../components/PublicLayout';
import {
  AlertBanner,
  ConfirmDialog,
  LoadingState,
  RoleAccessGate,
  StatusBadge,
} from '../components/UiPrimitives';

interface PaymentIntentRecord {
  id: string;
  idempotencyKey: string;
  merchantTxnRef: string;
  amountInr: number;
  status: string;
  gatewayTxnId: string | null;
  reconciliationNote: string | null;
  lastError: string | null;
  capturedAt: string | null;
}

interface DetailedApplication {
  id: string;
  applicationNumber: string;
  status: string;
  feeWaiverEligible: boolean;
  feeAmountInr: number;
  paymentMode: string | null;
  districtPref1: string;
  districtPref2: string;
  districtPref3: string;
  submittedAt: string;
  confirmedAt: string | null;
  paymentIntents: PaymentIntentRecord[];
}

interface AllocationDetailsResponse {
  applicant: {
    eligibilityStatus: string;
    unallocatedReason: string | null;
    requiresGroundFloor?: boolean;
    requiresScribe?: boolean;
  };
  allocation: {
    rollNumber: string;
    seatNumber: number;
    matchedPreference: number;
    status: string;
    allocatedAt: string;
    centreShift: {
      shiftCode: string;
      startsAt: string;
      centre: { code: string; name: string; districtCode: string };
    };
  } | null;
}

interface AdmitCardDetails {
  id: string;
  status: string;
  rollNumber: string;
  cardVersion: number;
  qrToken: string;
  qrVerifyUrl?: string;
  issuedAt: string | null;
}

interface PublishedResultDetails {
  published: boolean;
  publishedAt: string;
  normalisationVersion: number;
  rollNumber: string;
  shiftCode: string;
  meritRank: number;
  rawMarks: number;
  normalisedMarks: number;
  wrongCount: number;
  provenance: {
    s3Key: string;
    imageSha256: string;
    answerKeyId: string;
    keyVersion: number;
    normalisationVersion: number;
  };
  scoreDiff: {
    provisionalRawMarks?: number;
    revisedRawMarks?: number;
    rawDelta?: number;
    changedQuestions?: Array<{
      questionNo: number;
      candidateResponse: string;
      oldMarks: number;
      newMarks: number;
      deltaMarks: number;
      reason: string;
    }>;
  };
}

const DEFAULT_DISTRICTS = ['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10'];
const CATEGORIES = ['GENERAL', 'OBC', 'EWS', 'SC', 'ST'] as const;
const WAIVER_CATEGORIES = new Set(['SC', 'ST', 'PWD']);

const WIZARD_STEPS: Array<{ title: string; subtitle: string; description: string }> = [
  {
    title: 'Personal Details',
    subtitle: 'Identity & account login',
    description: 'Enter your legal name, active email, mobile number, date of birth, and portal password.',
  },
  {
    title: 'Category & Fee',
    subtitle: 'Reservation & waiver check',
    description: 'Select your reservation category and indicate independent PwD status to determine applicable fee.',
  },
  {
    title: 'Photograph',
    subtitle: 'Passport image upload',
    description: 'Attach a recent passport-size PNG or JPEG photograph (optional now, required on Admit Card).',
  },
  {
    title: 'Preferences',
    subtitle: 'Three distinct districts',
    description: 'Choose three distinct examination districts in priority order for deterministic seat allocation.',
  },
  {
    title: 'Accessibility',
    subtitle: 'Ground-floor & scribe',
    description: 'Specify ground-floor room requirements or scribe support (scribe requires PwD declaration).',
  },
  {
    title: 'Review & Submit',
    subtitle: 'Verify entered details',
    description: 'Inspect all application entries carefully before submitting your application to the portal.',
  },
  {
    title: 'Fee Payment',
    subtitle: 'Confirm ₹500 or waiver',
    description: 'Complete fee confirmation or reconcile any pending payment reference safely.',
  },
  {
    title: 'Confirmation',
    subtitle: 'Application completed',
    description: 'Your application is confirmed and ready for examination lifecycle tracking.',
  },
];

export function CandidatePortalPage() {
  const { user, candidate, loading, refreshMe, registerCandidate } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionParam = searchParams.get('section') ?? 'all';
  const [districts, setDistricts] = useState<string[]>(DEFAULT_DISTRICTS);

  // Dashboard persisted backend state
  const [appDetails, setAppDetails] = useState<DetailedApplication | null>(null);
  const [allocData, setAllocData] = useState<AllocationDetailsResponse | null>(null);
  const [admitCard, setAdmitCard] = useState<AdmitCardDetails | null>(null);
  const [publishedResult, setPublishedResult] = useState<PublishedResultDetails | null>(null);
  const [resultStatusMsg, setResultStatusMsg] = useState<string>('Checking publication status...');
  const [showPdfPreview, setShowPdfPreview] = useState(false);

  // Wizard state (only used when candidate hasn't completed application)
  const [step, setStep] = useState(1);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('1998-06-15');
  const [password, setPassword] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('GENERAL');
  const [isPwd, setIsPwd] = useState(false);
  const [photoBase64, setPhotoBase64] = useState('');
  const [photoFileName, setPhotoFileName] = useState('');
  const [pref1, setPref1] = useState('D01');
  const [pref2, setPref2] = useState('D02');
  const [pref3, setPref3] = useState('D03');
  const [requiresGroundFloor, setRequiresGroundFloor] = useState(false);
  const [requiresScribe, setRequiresScribe] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [confirmPayOpen, setConfirmPayOpen] = useState(false);

  // Batch C: Answer key objections (₹100) + candidate notification deliveries
  const [objections, setObjections] = useState<
    Array<{
      id: string;
      scope: string;
      shiftCode: string;
      questionNo: number;
      proposedAnswer: string;
      status: string;
      paymentStatus: string;
      feeInr: number;
      refundGatewayId: string | null;
      resolutionNote: string | null;
      createdAt: string;
    }>
  >([]);
  const [objScope, setObjScope] = useState('GLOBAL');
  const [objQuestionNo, setObjQuestionNo] = useState(1);
  const [objProposedAnswer, setObjProposedAnswer] = useState<'A' | 'B' | 'C' | 'D'>('B');
  const [objRationale, setObjRationale] = useState('');
  const [notifications, setNotifications] = useState<
    Array<{
      id: string;
      eventType: string;
      channel: string;
      status: string;
      messageBody: string;
      sentAt: string | null;
      confirmedAt: string | null;
    }>
  >([]);

  useEffect(() => {
    if (user?.role !== 'CANDIDATE') return;
    apiJson<{ items: Array<{ districtCode: string }> }>('/api/v1/examination/centres')
      .then((res) => {
        const set = new Set([...DEFAULT_DISTRICTS, ...res.items.map((c) => c.districtCode)]);
        setDistricts([...set].sort());
      })
      .catch(() => undefined);
  }, [user?.role]);

  const loadCandidateLifecycle = useCallback(async () => {
    if (!candidate?.application?.id) {
      setAppDetails(null);
      setAllocData(null);
      setAdmitCard(null);
      setPublishedResult(null);
      return;
    }

    const appId = candidate.application.id;
    try {
      const detailedApp = await apiJson<DetailedApplication>(`/api/v1/applications/${appId}`);
      setAppDetails(detailedApp);
    } catch {
      setAppDetails(null);
    }

    let rollNumber: string | null = null;
    try {
      const alloc = await apiJson<AllocationDetailsResponse>(
        `/api/v1/examination/allocations/by-application/${appId}`,
      );
      setAllocData(alloc);
      rollNumber = alloc.allocation?.rollNumber ?? null;
    } catch {
      setAllocData(null);
    }

    try {
      const card = await apiJson<AdmitCardDetails>(
        `/api/v1/examination/admit-cards/by-application/${appId}`,
      );
      setAdmitCard(card);
    } catch {
      setAdmitCard(null);
    }

    if (rollNumber) {
      try {
        const resData = await apiJson<PublishedResultDetails>(
          `/api/v1/results/by-roll/${encodeURIComponent(rollNumber)}`,
        );
        setPublishedResult(resData);
        setResultStatusMsg('Results published.');
      } catch (err) {
        setPublishedResult(null);
        setResultStatusMsg(
          err instanceof ApiError && err.status === 403
            ? 'Results have not been published yet.'
            : 'Evaluation results are not available yet.',
        );
      }
    } else {
      setPublishedResult(null);
      setResultStatusMsg('Awaiting seat allocation and examination.');
    }

    try {
      const [objRes, notifRes] = await Promise.all([
        apiJson<{ items: typeof objections }>('/api/v1/evaluation/objections?limit=25').catch(() => ({
          items: [],
        })),
        apiJson<{ items: typeof notifications }>('/api/v1/notifications/deliveries?limit=25').catch(
          () => ({ items: [] }),
        ),
      ]);
      setObjections(objRes.items);
      setNotifications(notifRes.items);
    } catch {
      setObjections([]);
      setNotifications([]);
    }
  }, [candidate?.application?.id]);

  async function handleSubmitAndPayObjection(e: React.FormEvent) {
    e.preventDefault();
    if (!allocData?.allocation?.rollNumber) return;
    setError('');
    setInfoMsg('');
    setBusy(true);
    try {
      const created = await apiJson<{ objection: { id: string } }>('/api/v1/evaluation/objections', {
        method: 'POST',
        body: JSON.stringify({
          scope: objScope.trim().toUpperCase() || 'GLOBAL',
          shiftCode: allocData.allocation.centreShift.shiftCode,
          rollNumber: allocData.allocation.rollNumber,
          questionNo: Number(objQuestionNo),
          proposedAnswer: objProposedAnswer,
          rationale: objRationale.trim(),
        }),
      });
      await apiJson(`/api/v1/payments/objections/${created.objection.id}/pay`, {
        method: 'POST',
        headers: { 'idempotency-key': `web-obj-${created.objection.id}` },
        body: JSON.stringify({}),
      });
      setObjRationale('');
      setInfoMsg(`Objection Q${objQuestionNo} submitted and ₹100 fee captured.`);
      await new Promise((r) => setTimeout(r, 350));
      await loadCandidateLifecycle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Objection submission or fee payment failed');
    } finally {
      setBusy(false);
    }
  }

  async function handlePayExistingObjection(objectionId: string) {
    setError('');
    setInfoMsg('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/payments/objections/${objectionId}/pay`, {
        method: 'POST',
        headers: { 'idempotency-key': `web-obj-${objectionId}` },
        body: JSON.stringify({}),
      });
      setInfoMsg('₹100 objection fee payment confirmed.');
      await new Promise((r) => setTimeout(r, 350));
      await loadCandidateLifecycle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Objection payment failed');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void loadCandidateLifecycle();
  }, [loadCandidateLifecycle]);

  // Sync wizard step when candidate is registered without an application, or in payment pending
  useEffect(() => {
    if (candidate && !candidate.application) {
      setFullName(candidate.fullName);
      setEmail(candidate.email);
      setPhone(candidate.phone);
      setDob(candidate.dob.slice(0, 10));
      setCategory(
        candidate.category === 'PWD'
          ? 'GENERAL'
          : (candidate.category as (typeof CATEGORIES)[number]),
      );
      setIsPwd(Boolean(candidate.isPwd || candidate.category === 'PWD'));
      setRequiresGroundFloor(candidate.requiresGroundFloor);
      setRequiresScribe(candidate.requiresScribe);
      if (step < 3) setStep(candidate.photoKey ? 4 : 3);
    } else if (candidate?.application && step === 7 && candidate.application.status === 'CONFIRMED') {
      setStep(8);
    }
  }, [candidate, step]);

  // Poll pending admit card status gently
  useEffect(() => {
    if (admitCard?.status !== 'PENDING') return;
    const timer = setInterval(() => {
      void loadCandidateLifecycle();
    }, 2000);
    return () => clearInterval(timer);
  }, [admitCard?.status, loadCandidateLifecycle]);

  function handlePhotoFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setError('Photograph must be a valid PNG or JPEG file.');
      return;
    }
    setError('');
    setPhotoFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPhotoBase64(reader.result);
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSubmitApplicationWizard() {
    setError('');
    setInfoMsg('');
    if (new Set([pref1, pref2, pref3]).size !== 3) {
      setError('All three district preferences must be distinct.');
      return;
    }
    if (!candidate && (!fullName.trim() || !email.trim() || !phone.trim() || password.length < 6)) {
      setError('Please complete personal details and choose a password (min 6 characters).');
      return;
    }

    setBusy(true);
    try {
      let targetCandidateId = candidate?.id;
      if (!targetCandidateId) {
        const created = await registerCandidate({
          email,
          phone,
          fullName,
          dob,
          category,
          isPwd,
          requiresGroundFloor,
          requiresScribe: isPwd ? requiresScribe : false,
          password,
        });
        targetCandidateId = created.candidateId;
      }

      if (targetCandidateId && photoBase64) {
        await apiJson(`/api/v1/candidates/${targetCandidateId}/photo`, {
          method: 'POST',
          body: JSON.stringify({ imageBase64: photoBase64 }),
        });
      }

      const appRes = await apiJson<DetailedApplication>('/api/v1/applications', {
        method: 'POST',
        body: JSON.stringify({
          candidateId: targetCandidateId,
          districtPref1: pref1,
          districtPref2: pref2,
          districtPref3: pref3,
        }),
      });

      await refreshMe();
      setStep(appRes.status === 'CONFIRMED' ? 8 : 7);
      setInfoMsg(
        appRes.feeWaiverEligible
          ? `Application ${appRes.applicationNumber} confirmed with ₹0 full fee waiver.`
          : `Application ${appRes.applicationNumber} created. Please complete the ₹500 examination fee.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Application submission failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadStandalonePhoto() {
    if (!candidate || !photoBase64) return;
    setError('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/candidates/${candidate.id}/photo`, {
        method: 'POST',
        body: JSON.stringify({ imageBase64: photoBase64 }),
      });
      await refreshMe();
      setInfoMsg('Candidate photograph updated in S3 object storage.');
      setPhotoBase64('');
      setPhotoFileName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleInitiateOrRetryPayment(appId: string, existingIntents: PaymentIntentRecord[]) {
    setError('');
    setInfoMsg('');
    setBusy(true);
    try {
      const pending = existingIntents.find((p) => p.status === 'PENDING_GATEWAY');
      if (pending) {
        setError('A payment attempt is already pending verification. Reconcile that attempt first.');
        return;
      }
      // Stable idempotency key per failed attempt index so retries on same attempt don't duplicate
      const failedCount = existingIntents.filter((p) => p.status === 'FAILED').length;
      const idemKey = `cand-${appId}-attempt-${failedCount + 1}`;
      const res = await apiJson<{
        deduplicated?: boolean;
        message?: string;
        paymentIntent?: PaymentIntentRecord;
      }>(`/api/v1/applications/${appId}/payments`, {
        method: 'POST',
        headers: { 'idempotency-key': idemKey },
        body: JSON.stringify({}),
      });
      await refreshMe();
      await loadCandidateLifecycle();
      if (res.paymentIntent?.status === 'CAPTURED') {
        setInfoMsg('₹500 Examination Fee captured and application confirmed.');
        if (step === 7) setStep(8);
      } else if (res.paymentIntent?.status === 'PENDING_GATEWAY') {
        setInfoMsg(
          res.message ??
            'Gateway timed out or status uncertain. Payment held safely as PENDING_GATEWAY — click Reconcile Status.',
        );
      } else {
        setError(res.paymentIntent?.lastError ?? res.message ?? 'Payment attempt was not captured.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment initiation error');
    } finally {
      setBusy(false);
      setConfirmPayOpen(false);
    }
  }

  async function handleReconcileIntent(intentId: string) {
    setError('');
    setInfoMsg('');
    setBusy(true);
    try {
      const res = await apiJson<{ status: string; reconciliationNote?: string }>(
        `/api/v1/payments/${intentId}/reconcile`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      await refreshMe();
      await loadCandidateLifecycle();
      setInfoMsg(
        `Reconciliation completed (${res.status})${res.reconciliationNote ? `: ${res.reconciliationNote}` : ''}.`,
      );
      if (res.status === 'CAPTURED' && step === 7) setStep(8);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reconciliation failed');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <PublicLayout title="Candidate Registration">
        <LoadingState label="Restoring verified candidate session..." />
      </PublicLayout>
    );
  }

  if (user && user.role !== 'CANDIDATE') {
    return (
      <DashboardLayout title="Authorised Access Required">
        <RoleAccessGate
          requiredRoles={['CANDIDATE']}
          currentRole={user.role}
          portalName="Candidate Portal"
        />
      </DashboardLayout>
    );
  }

  const showDashboard = Boolean(candidate?.application) && step >= 8;
  const activeApp = appDetails ?? candidate?.application ?? null;
  const intents = appDetails?.paymentIntents ?? candidate?.application?.paymentIntents ?? [];
  const pendingIntent = intents.find((p) => p.status === 'PENDING_GATEWAY');
  const capturedIntent = intents.find((p) => p.status === 'CAPTURED');

  // If returning candidate loads with an existing application (default step=1), go straight to dashboard
  const isDashboardMode = Boolean(activeApp) && (step === 1 || showDashboard);

  const timelineStages = [
    { label: 'Registration', done: Boolean(candidate), active: !candidate },
    { label: 'Application', done: Boolean(activeApp), active: Boolean(candidate) && !activeApp },
    {
      label: 'Fee Confirmation',
      done: activeApp?.status === 'CONFIRMED',
      active: Boolean(activeApp) && activeApp?.status !== 'CONFIRMED',
    },
    {
      label: 'Seat Allocation',
      done: allocData?.allocation?.status === 'ACTIVE',
      active: activeApp?.status === 'CONFIRMED' && allocData?.allocation?.status !== 'ACTIVE',
    },
    {
      label: 'Admit Card',
      done: admitCard?.status === 'ISSUED',
      active: allocData?.allocation?.status === 'ACTIVE' && admitCard?.status !== 'ISSUED',
    },
    {
      label: 'Examination',
      done: Boolean(publishedResult),
      active: admitCard?.status === 'ISSUED' && !publishedResult,
    },
    {
      label: 'Evaluation',
      done: Boolean(publishedResult),
      active: false,
    },
    {
      label: 'Published Result',
      done: Boolean(publishedResult?.published),
      active: false,
    },
  ];

  const pageContent = (
    <>
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">Candidate Portal</h1>
          <p className="ph-subtitle">
            {candidate
              ? `Signed in as ${candidate.fullName} (${candidate.email})`
              : 'Complete structured registration or sign in to access your existing application'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {!user && (
            <Link to="/login" className="ph-btn">
              Returning Candidate Sign In
            </Link>
          )}
          {isDashboardMode && (
            <button type="button" className="ph-btn" onClick={() => void loadCandidateLifecycle()}>
              <RefreshCw size={15} /> Refresh Status
            </button>
          )}
        </div>
      </div>

      {isDashboardMode && activeApp && (
        <div className="ph-tabs" role="tablist" aria-label="Candidate dashboard views">
          {[
            { id: 'all', label: 'Overview' },
            { id: 'payment', label: 'Payment Receipt' },
            { id: 'admit-card', label: 'Seat & Admit Card' },
            { id: 'results', label: 'Results & Marks' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              className={`ph-tab-btn${sectionParam === item.id ? ' active' : ''}`}
              onClick={() => setSearchParams(item.id === 'all' ? {} : { section: item.id })}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {error && <AlertBanner tone="error">{error}</AlertBanner>}
      {infoMsg && <AlertBanner tone="success">{infoMsg}</AlertBanner>}

      {isDashboardMode && activeApp ? (
        <>
          {/* Persistent Lifecycle Timeline */}
          {(sectionParam === 'all' || sectionParam === 'overview') && (
            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h2 className="ph-h2" style={{ margin: 0 }}>Application Lifecycle Progress</h2>
                  <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                    Application No: <span className="ph-mono">{activeApp.applicationNumber}</span>
                  </div>
                </div>
                <StatusBadge tone={activeApp.status === 'CONFIRMED' ? 'success' : 'warning'}>
                  {activeApp.status}
                </StatusBadge>
              </div>
              <div className="ph-timeline">
                {timelineStages.map((st, idx) => (
                  <div
                    key={st.label}
                    className={`ph-timeline-item${st.done ? ' done' : st.active ? ' active' : ''}`}
                  >
                    <div style={{ fontWeight: 700, color: 'var(--color-navy)' }}>
                      {idx + 1}. {st.label}
                    </div>
                    <div style={{ color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                      {st.done ? 'Completed' : st.active ? 'Current Step' : 'Pending'}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="ph-grid ph-grid-2">
            {/* Profile & Application Summary */}
            {(sectionParam === 'all' || sectionParam === 'overview') && (
              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '0.75rem' }}>
                  <div>
                    <h2 className="ph-h2" style={{ margin: 0 }}>Candidate Profile &amp; Preferences</h2>
                    <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                      Submitted: {formatIst(activeApp.submittedAt)}
                    </div>
                  </div>
                  {candidate?.photoKey && (
                    <img
                      src={`/api/v1/candidates/${candidate.id}/photo`}
                      alt="Candidate photograph"
                      style={{
                        width: 64,
                        height: 64,
                        objectFit: 'cover',
                        borderRadius: 4,
                        border: '1px solid var(--color-border)',
                      }}
                    />
                  )}
                </div>

                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <tbody>
                      <tr><th>Full Name</th><td>{candidate?.fullName}</td></tr>
                      <tr><th>Date of Birth</th><td>{formatIstDate(candidate?.dob)}</td></tr>
                      <tr>
                        <th>Category / PwD</th>
                        <td>
                          {candidate?.category === 'PWD' ? 'GENERAL' : candidate?.category}
                          {(candidate?.isPwd || candidate?.category === 'PWD') ? ' (PwD Eligible)' : ' (Non-PwD)'}
                        </td>
                      </tr>
                      <tr>
                        <th>District Preferences</th>
                        <td className="ph-mono">
                          1: {activeApp.districtPref1}, 2: {activeApp.districtPref2}, 3: {activeApp.districtPref3}
                        </td>
                      </tr>
                      <tr>
                        <th>Requested Accommodations</th>
                        <td>
                          {candidate?.requiresGroundFloor || candidate?.requiresScribe
                            ? [
                                candidate?.requiresGroundFloor ? 'Ground-Floor Seat' : null,
                                candidate?.requiresScribe ? 'Scribe Support' : null,
                              ]
                                .filter(Boolean)
                                .join(' + ')
                            : 'None requested (General Seat)'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="ph-panel-beige" style={{ marginTop: '1rem', marginBottom: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: '0.85rem', marginBottom: '0.4rem' }}>
                    Update Candidate Photograph (PNG/JPEG)
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input type="file" accept="image/png,image/jpeg" onChange={handlePhotoFile} />
                    {photoBase64 && (
                      <button
                        type="button"
                        className="ph-btn ph-btn-sm ph-btn-primary"
                        disabled={busy}
                        onClick={() => void handleUploadStandalonePhoto()}
                      >
                        <Upload size={14} /> Upload Photo
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* Clean Payment Receipt (No Technical Gateway Ledger) */}
            {(sectionParam === 'all' || sectionParam === 'overview' || sectionParam === 'payment') && (
              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h2 className="ph-h2" style={{ margin: 0 }}>Examination Fee Receipt</h2>
                  <StatusBadge tone={activeApp.status === 'CONFIRMED' ? 'success' : pendingIntent ? 'warning' : 'error'}>
                    {activeApp.feeWaiverEligible
                      ? 'WAIVED (₹0)'
                      : activeApp.status === 'CONFIRMED'
                        ? 'PAID (₹500)'
                        : pendingIntent
                          ? 'VERIFICATION PENDING'
                          : 'PAYMENT DUE (₹500)'}
                  </StatusBadge>
                </div>

                {activeApp.status === 'CONFIRMED' ? (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <tbody>
                        <tr><th>Application No</th><td className="ph-mono">{activeApp.applicationNumber}</td></tr>
                        <tr><th>Fee Category</th><td>{activeApp.feeWaiverEligible ? 'Exempted (Full Fee Waiver)' : 'Standard Examination Fee'}</td></tr>
                        <tr><th>Amount Paid</th><td><strong>₹{activeApp.feeAmountInr}</strong></td></tr>
                        <tr><th>Payment Mode</th><td>{activeApp.paymentMode ?? (activeApp.feeWaiverEligible ? 'WAIVER' : 'GATEWAY')}</td></tr>
                        {capturedIntent?.gatewayTxnId && (
                          <tr><th>Receipt / Txn ID</th><td className="ph-mono">{capturedIntent.gatewayTxnId}</td></tr>
                        )}
                        <tr><th>Confirmed At</th><td>{formatIst(capturedIntent?.capturedAt ?? activeApp.confirmedAt)}</td></tr>
                      </tbody>
                    </table>
                  </div>
                ) : pendingIntent ? (
                  <div>
                    <AlertBanner tone="warning" title="Payment Verification in Progress">
                      Your previous fee payment attempt is awaiting gateway confirmation. Click below to verify status safely without risking a duplicate charge.
                    </AlertBanner>
                    <button
                      type="button"
                      className="ph-btn ph-btn-primary"
                      disabled={busy}
                      onClick={() => void handleReconcileIntent(pendingIntent.id)}
                    >
                      <RefreshCw size={15} /> Verify Payment Status
                    </button>
                  </div>
                ) : (
                  <div>
                    <p style={{ fontSize: '0.9rem', color: 'var(--color-text-muted)', marginTop: 0 }}>
                      Standard examination fee: <strong>₹500</strong>. Confirm payment to enter the seat allocation pool.
                    </p>
                    <button
                      type="button"
                      className="ph-btn ph-btn-primary"
                      disabled={busy}
                      onClick={() => setConfirmPayOpen(true)}
                    >
                      <CreditCard size={15} /> Pay ₹500 Examination Fee
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>

          {/* Seat Allocation & Admit Card — Scenarios 2 & 4 */}
          {(sectionParam === 'all' || sectionParam === 'overview' || sectionParam === 'admit-card') && (
            <div className="ph-grid ph-grid-2">
              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h2 className="ph-h2" style={{ margin: 0 }}>Seat Allocation</h2>
                  <StatusBadge
                    tone={
                      allocData?.allocation?.status === 'ACTIVE'
                        ? 'success'
                        : allocData?.applicant?.eligibilityStatus === 'UNALLOCATED'
                          ? 'error'
                          : 'neutral'
                    }
                  >
                    {allocData?.allocation?.status ?? allocData?.applicant?.eligibilityStatus ?? 'PENDING'}
                  </StatusBadge>
                </div>

                {allocData?.allocation ? (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <tbody>
                        <tr><th>Roll Number</th><td className="ph-mono">{allocData.allocation.rollNumber}</td></tr>
                        <tr><th>Centre</th><td>{allocData.allocation.centreShift.centre.name} (<span className="ph-mono">{allocData.allocation.centreShift.centre.code}</span>)</td></tr>
                        <tr><th>District / Preference</th><td><span className="ph-mono">{allocData.allocation.centreShift.centre.districtCode}</span> (Matched Preference #{allocData.allocation.matchedPreference})</td></tr>
                        <tr><th>Shift &amp; Reporting</th><td>{allocData.allocation.centreShift.shiftCode} — {formatIst(allocData.allocation.centreShift.startsAt)}</td></tr>
                        <tr><th>Seat Number</th><td>#{allocData.allocation.seatNumber}</td></tr>
                        <tr>
                          <th>Verified Seat Capability</th>
                          <td>
                            {allocData.applicant?.requiresGroundFloor || allocData.applicant?.requiresScribe
                              ? [
                                  allocData.applicant?.requiresGroundFloor ? 'Ground-Floor Seat' : null,
                                  allocData.applicant?.requiresScribe ? 'Scribe Support' : null,
                                ]
                                  .filter(Boolean)
                                  .join(' + ')
                              : 'General Seat (Standard)'}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <AlertBanner tone="info">
                    {allocData?.applicant?.unallocatedReason
                      ? `Unallocated: ${allocData.applicant.unallocatedReason}`
                      : activeApp.status === 'CONFIRMED'
                        ? 'Eligible for seat allocation. Waiting for the Examination Controller to execute an allocation run.'
                        : 'Confirm fee payment to enter the eligible allocation pool.'}
                  </AlertBanner>
                )}
              </section>

              <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                <h2 className="ph-h2" style={{ margin: 0 }}>Admit Card (Scenario 4)</h2>
                {admitCard && (
                  <StatusBadge tone={admitCard.status === 'ISSUED' ? 'success' : admitCard.status === 'PENDING' ? 'warning' : 'error'}>
                    {admitCard.status} (v{admitCard.cardVersion})
                  </StatusBadge>
                )}
              </div>

              {!admitCard ? (
                <AlertBanner tone="info">
                  Admit card will appear here once seats are allocated and the Controller initiates bulk generation.
                </AlertBanner>
              ) : admitCard.status === 'PENDING' ? (
                <AlertBanner tone="warning">
                  Your admit card PDF (v{admitCard.cardVersion}) is queued and generating in the background...
                </AlertBanner>
              ) : (
                <div>
                  <p style={{ marginTop: 0, fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                    Issued at {formatIst(admitCard.issuedAt)} | Roll: <strong className="ph-mono">{admitCard.rollNumber}</strong>
                  </p>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                    <a
                      href={`/api/v1/examination/admit-cards/${activeApp.id}/download`}
                      download={`${admitCard.rollNumber}-v${admitCard.cardVersion}.pdf`}
                      className="ph-btn ph-btn-primary ph-btn-sm"
                    >
                      <Download size={14} /> Download Admit Card PDF
                    </a>
                    <button
                      type="button"
                      className="ph-btn ph-btn-sm"
                      onClick={() => setShowPdfPreview((p) => !p)}
                    >
                      <FileText size={14} /> {showPdfPreview ? 'Hide Preview' : 'Preview PDF'}
                    </button>
                    <Link to={`/verify/${encodeURIComponent(admitCard.qrToken)}`} className="ph-btn ph-btn-sm">
                      <QrCode size={14} /> Public QR Check <ExternalLink size={12} />
                    </Link>
                  </div>
                  {showPdfPreview && (
                    <iframe
                      title="Admit Card PDF Preview"
                      src={`/api/v1/examination/admit-cards/${activeApp.id}/download`}
                      style={{ width: '100%', height: 360, border: '1px solid var(--color-border)', borderRadius: 4 }}
                    />
                  )}
                </div>
              )}
            </section>
            </div>
          )}

          {/* Candidate Results — Scenario 10 */}
          {(sectionParam === 'all' || sectionParam === 'overview' || sectionParam === 'results') && (
          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <h2 className="ph-h2" style={{ margin: 0 }}>Published Examination Result &amp; Marks Explanation</h2>
              <StatusBadge tone={publishedResult ? 'success' : 'neutral'}>
                {publishedResult ? `Published (Norm v${publishedResult.normalisationVersion})` : 'Not Published'}
              </StatusBadge>
            </div>

            {!publishedResult ? (
              <AlertBanner tone="info">{resultStatusMsg}</AlertBanner>
            ) : (
              <>
                <div className="ph-grid ph-grid-4" style={{ marginBottom: '1rem' }}>
                  <div className="ph-stat-card">
                    <div className="ph-stat-label">Final Raw Marks</div>
                    <div className="ph-stat-value">{publishedResult.rawMarks}</div>
                    <div className="ph-stat-hint">Key v{publishedResult.provenance.keyVersion}</div>
                  </div>
                  <div className="ph-stat-card">
                    <div className="ph-stat-label">Normalised Marks</div>
                    <div className="ph-stat-value">{publishedResult.normalisedMarks}</div>
                    <div className="ph-stat-hint">Normalisation v{publishedResult.normalisationVersion}</div>
                  </div>
                  <div className="ph-stat-card">
                    <div className="ph-stat-label">Merit Rank</div>
                    <div className="ph-stat-value">#{publishedResult.meritRank}</div>
                    <div className="ph-stat-hint">Wrong answers: {publishedResult.wrongCount}</div>
                  </div>
                  <div className="ph-stat-card">
                    <div className="ph-stat-label">Published Timestamp</div>
                    <div className="ph-stat-value" style={{ fontSize: '1rem' }}>{formatIst(publishedResult.publishedAt)}</div>
                    <div className="ph-stat-hint">Final departmental selection pending separate phase</div>
                  </div>
                </div>

                {publishedResult.scoreDiff?.provisionalRawMarks !== undefined && (
                  <div className="ph-panel-beige">
                    <strong>Score Revision Comparison:</strong> Provisional key marks{' '}
                    <strong>{publishedResult.scoreDiff.provisionalRawMarks}</strong> → Revised key marks{' '}
                    <strong>{publishedResult.scoreDiff.revisedRawMarks}</strong> (net change{' '}
                    <strong>
                      {(publishedResult.scoreDiff.rawDelta ?? 0) >= 0 ? '+' : ''}
                      {publishedResult.scoreDiff.rawDelta ?? 0}
                    </strong>
                    )
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                      Sheet image SHA-256: <span className="ph-mono">{publishedResult.provenance.imageSha256.slice(0, 16)}...</span> | Object Key: <span className="ph-mono">{publishedResult.provenance.s3Key}</span>
                    </div>
                  </div>
                )}

                {publishedResult.scoreDiff?.changedQuestions && publishedResult.scoreDiff.changedQuestions.length > 0 && (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Question</th>
                          <th>Your Response</th>
                          <th>Old Marks</th>
                          <th>New Marks</th>
                          <th>Delta</th>
                          <th>Explanation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {publishedResult.scoreDiff.changedQuestions.map((cq) => (
                          <tr key={cq.questionNo}>
                            <td><strong>Q{cq.questionNo}</strong></td>
                            <td className="ph-mono">{cq.candidateResponse}</td>
                            <td>{cq.oldMarks}</td>
                            <td>{cq.newMarks}</td>
                            <td>
                              <StatusBadge tone={cq.deltaMarks > 0 ? 'success' : cq.deltaMarks < 0 ? 'error' : 'neutral'}>
                                {cq.deltaMarks > 0 ? `+${cq.deltaMarks}` : cq.deltaMarks}
                              </StatusBadge>
                            </td>
                            <td>{cq.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
          )}

          {/* Answer Key Objections (₹100) & Candidate Notification Alerts */}
          {(sectionParam === 'all' ||
            sectionParam === 'overview' ||
            sectionParam === 'objections' ||
            sectionParam === 'results') && (
            <div className="ph-grid ph-grid-2">
              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h2 className="ph-h2" style={{ margin: 0 }}>
                    <MessageSquareWarning size={17} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
                    Answer Key Objections (₹100 / Question)
                  </h2>
                  <StatusBadge tone="info">Refunded Automatically If Upheld</StatusBadge>
                </div>

                {!allocData?.allocation ? (
                  <AlertBanner tone="info">
                    Seat allocation and roll number are required before raising question objections.
                  </AlertBanner>
                ) : (
                  <form onSubmit={(e) => void handleSubmitAndPayObjection(e)} style={{ display: 'grid', gap: '0.65rem', marginBottom: '1rem' }}>
                    <div className="ph-grid ph-grid-3" style={{ gap: '0.5rem' }}>
                      <label className="ph-field">
                        <span className="ph-label">Exam Scope</span>
                        <input className="ph-input" value={objScope} onChange={(e) => setObjScope(e.target.value)} required />
                      </label>
                      <label className="ph-field">
                        <span className="ph-label">Question No (1–150)</span>
                        <input
                          className="ph-input"
                          type="number"
                          min={1}
                          max={150}
                          value={objQuestionNo}
                          onChange={(e) => setObjQuestionNo(Number(e.target.value))}
                          required
                        />
                      </label>
                      <label className="ph-field">
                        <span className="ph-label">Proposed Key</span>
                        <select
                          className="ph-select"
                          value={objProposedAnswer}
                          onChange={(e) => setObjProposedAnswer(e.target.value as 'A' | 'B' | 'C' | 'D')}
                        >
                          <option value="A">Option A</option>
                          <option value="B">Option B</option>
                          <option value="C">Option C</option>
                          <option value="D">Option D</option>
                        </select>
                      </label>
                    </div>
                    <label className="ph-field">
                      <span className="ph-label">Academic / Evidence Rationale</span>
                      <input
                        className="ph-input"
                        value={objRationale}
                        onChange={(e) => setObjRationale(e.target.value)}
                        placeholder="Cite textbook reference or step calculation..."
                        minLength={3}
                        required
                      />
                    </label>
                    <div>
                      <button type="submit" className="ph-btn ph-btn-primary ph-btn-sm" disabled={busy}>
                        Submit Objection &amp; Pay ₹100
                      </button>
                    </div>
                  </form>
                )}

                {objections.length > 0 && (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Question</th>
                          <th>Payment</th>
                          <th>Status</th>
                          <th>Refund / Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {objections.map((o) => (
                          <tr key={o.id}>
                            <td>
                              <strong>Q{o.questionNo}</strong> ({o.shiftCode}) → <span className="ph-mono">{o.proposedAnswer}</span>
                            </td>
                            <td>
                              <StatusBadge tone={o.paymentStatus === 'REFUNDED' ? 'success' : o.paymentStatus === 'PAID' ? 'info' : 'warning'}>
                                {o.paymentStatus} (₹{o.feeInr})
                              </StatusBadge>
                            </td>
                            <td>
                              <StatusBadge tone={o.status === 'UPHELD' || o.status === 'APPLIED_TO_KEY' ? 'success' : o.status === 'REJECTED' ? 'error' : 'neutral'}>
                                {o.status}
                              </StatusBadge>
                            </td>
                            <td style={{ fontSize: '0.78rem' }}>
                              {o.paymentStatus === 'UNPAID' ? (
                                <button type="button" className="ph-btn ph-btn-sm" disabled={busy} onClick={() => void handlePayExistingObjection(o.id)}>
                                  Pay ₹100
                                </button>
                              ) : o.refundGatewayId ? (
                                <span className="ph-mono">Refund: {o.refundGatewayId}</span>
                              ) : (
                                o.resolutionNote ?? 'Pending review'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h2 className="ph-h2" style={{ margin: 0 }}>
                    <Bell size={17} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
                    Official Notifications Feed
                  </h2>
                  <StatusBadge tone="neutral">{notifications.length} dispatches</StatusBadge>
                </div>
                {notifications.length === 0 ? (
                  <AlertBanner tone="info">
                    Admit card, centre reallocation, and result publication alerts appear here once dispatched.
                  </AlertBanner>
                ) : (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Channel</th>
                          <th>Message</th>
                          <th>Status</th>
                          <th>Time (IST)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {notifications.map((n) => (
                          <tr key={n.id}>
                            <td><StatusBadge tone="info">{n.channel}</StatusBadge></td>
                            <td style={{ fontSize: '0.8rem' }}>{n.messageBody}</td>
                            <td>
                              <StatusBadge tone={n.status === 'DELIVERED' ? 'success' : n.status === 'FAILED_FALLBACK' ? 'warning' : 'neutral'}>
                                {n.status}
                              </StatusBadge>
                            </td>
                            <td style={{ fontSize: '0.78rem' }}>{formatIst(n.confirmedAt ?? n.sentAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      ) : (
        /* Structured Fixed-Geometry 8-Step Registration & Application Wizard */
        <div className="ph-wizard-shell">
          <aside className="ph-wizard-rail" aria-label="Application steps">
            <div className="ph-wizard-rail-head">
              <strong style={{ color: 'var(--color-navy)', fontSize: '0.92rem' }}>Application Steps</strong>
              <StatusBadge tone="info">{`Step ${step} / ${WIZARD_STEPS.length}`}</StatusBadge>
            </div>
            <div className="ph-wizard-rail-list">
              {WIZARD_STEPS.map((item, idx) => {
                const sNum = idx + 1;
                const stateCls = step === sNum ? ' current' : step > sNum ? ' done' : '';
                return (
                  <div
                    key={item.title}
                    className={`ph-wizard-step${stateCls}`}
                    aria-current={step === sNum ? 'step' : undefined}
                  >
                    <span className="ph-wizard-step-num">
                      {step > sNum ? '✓' : sNum}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div className="ph-wizard-step-title">{item.title}</div>
                      <div className="ph-wizard-step-sub">{item.subtitle}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>

          <section className="ph-wizard-panel">
            <div className="ph-wizard-panel-head">
              <div className="ph-wizard-eyebrow">
                Step {step} of {WIZARD_STEPS.length}
              </div>
              <h2 className="ph-h2" style={{ margin: '0 0 0.2rem' }}>
                {WIZARD_STEPS[step - 1]?.title}
              </h2>
              <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--color-text-muted)' }}>
                {WIZARD_STEPS[step - 1]?.description}
              </p>
            </div>

            {step === 1 && (
              <>
                <div className="ph-wizard-panel-body">
                  <div className="ph-grid ph-grid-2">
                    <label className="ph-field">
                      <span className="ph-label">Full Name</span>
                      <input className="ph-input" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="e.g. Aarav Kumar" required />
                    </label>
                    <label className="ph-field">
                      <span className="ph-label">Email Address</span>
                      <input className="ph-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="candidate@example.test" required />
                    </label>
                    <label className="ph-field">
                      <span className="ph-label">Mobile Number</span>
                      <input className="ph-input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="9876543210" required />
                    </label>
                    <label className="ph-field">
                      <span className="ph-label">Date of Birth</span>
                      <input className="ph-input" type="date" value={dob} onChange={(e) => setDob(e.target.value)} required />
                    </label>
                    {!candidate && (
                      <label className="ph-field">
                        <span className="ph-label">Portal Account Password (min 6 chars)</span>
                        <input className="ph-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Choose a password" required />
                      </label>
                    )}
                    <div className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                      <strong style={{ fontSize: '0.82rem', color: 'var(--color-navy)' }}>Account Notice</strong>
                      <span style={{ fontSize: '0.79rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                        Your email and password create a verified candidate session for fee receipts, admit cards, and result access.
                      </span>
                    </div>
                  </div>
                </div>
                <div className="ph-wizard-panel-foot">
                  <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                    All fields marked here establish your candidate profile.
                  </span>
                  <button
                    type="button"
                    className="ph-btn ph-btn-primary"
                    onClick={() => {
                      if (!fullName.trim() || !email.includes('@') || phone.trim().length < 8 || (!candidate && password.length < 6)) {
                        setError('Please enter valid name, email, phone (8+ digits), and password (6+ chars).');
                        return;
                      }
                      setError('');
                      setStep(2);
                    }}
                  >
                    Continue to Category &amp; Eligibility
                  </button>
                </div>
              </>
            )}

            {step === 2 && (
              <>
                <div className="ph-wizard-panel-body">
                  <div className="ph-grid ph-grid-2">
                    <label className="ph-field">
                      <span className="ph-label">Reservation Category</span>
                      <select className="ph-select" value={category} onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])}>
                        {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </label>
                    <div className="ph-field">
                      <span className="ph-label">Disability Status (Independent)</span>
                      <label className="ph-wizard-option-card" style={{ padding: '0.52rem 0.75rem' }}>
                        <input
                          type="checkbox"
                          checked={isPwd}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setIsPwd(checked);
                            if (!checked) setRequiresScribe(false);
                          }}
                        />
                        <span style={{ fontSize: '0.86rem' }}>Person with Benchmark Disability (PwD)</span>
                      </label>
                    </div>
                  </div>
                  <div className="ph-panel-beige" style={{ marginBottom: 0 }}>
                    <strong>Calculated Fee:</strong>{' '}
                    {WAIVER_CATEGORIES.has(category) || isPwd
                      ? '₹0 — Eligible for full examination fee waiver (SC / ST / PwD)'
                      : '₹500 standard examination fee'}
                  </div>
                </div>
                <div className="ph-wizard-panel-foot">
                  <button type="button" className="ph-btn" onClick={() => setStep(1)}>Back</button>
                  <button type="button" className="ph-btn ph-btn-primary" onClick={() => setStep(3)}>Continue to Photograph Upload</button>
                </div>
              </>
            )}

            {step === 3 && (
              <>
                <div className="ph-wizard-panel-body">
                  <label className="ph-field">
                    <span className="ph-label">Select Passport Photograph (PNG or JPEG)</span>
                    <input type="file" accept="image/png,image/jpeg" onChange={handlePhotoFile} />
                  </label>
                  <div
                    className="ph-panel-beige"
                    style={{
                      marginBottom: 0,
                      minHeight: 112,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '1rem',
                    }}
                  >
                    {photoBase64 ? (
                      <>
                        <img src={photoBase64} alt="Preview" style={{ width: 76, height: 76, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--color-border)' }} />
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{photoFileName}</div>
                          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>Ready for secure S3 upload on submission.</div>
                        </div>
                      </>
                    ) : (
                      <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                        No photograph selected yet. You may select a PNG or JPEG image now or upload it later from your Candidate Dashboard before Admit Card generation.
                      </div>
                    )}
                  </div>
                </div>
                <div className="ph-wizard-panel-foot">
                  <button type="button" className="ph-btn" onClick={() => setStep(2)}>Back</button>
                  <button type="button" className="ph-btn ph-btn-primary" onClick={() => setStep(4)}>Continue to District Preferences</button>
                </div>
              </>
            )}

            {step === 4 && (
              <>
                <div className="ph-wizard-panel-body">
                  <div className="ph-grid ph-grid-3">
                    <label className="ph-field">
                      <span className="ph-label">Preference 1 (Highest)</span>
                      <select className="ph-select" value={pref1} onChange={(e) => setPref1(e.target.value)}>
                        {districts.map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                    </label>
                    <label className="ph-field">
                      <span className="ph-label">Preference 2</span>
                      <select className="ph-select" value={pref2} onChange={(e) => setPref2(e.target.value)}>
                        {districts.map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                    </label>
                    <label className="ph-field">
                      <span className="ph-label">Preference 3</span>
                      <select className="ph-select" value={pref3} onChange={(e) => setPref3(e.target.value)}>
                        {districts.map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="ph-panel-beige" style={{ marginBottom: 0, fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                    Seats are allocated deterministically in priority order (Preference 1 → 2 → 3) based on confirmed submission timestamp and district seat availability.
                  </div>
                </div>
                <div className="ph-wizard-panel-foot">
                  <button type="button" className="ph-btn" onClick={() => setStep(3)}>Back</button>
                  <button
                    type="button"
                    className="ph-btn ph-btn-primary"
                    onClick={() => {
                      if (new Set([pref1, pref2, pref3]).size !== 3) {
                        setError('Preferences 1, 2, and 3 must be three distinct districts.');
                        return;
                      }
                      setError('');
                      setStep(5);
                    }}
                  >
                    Continue to Accessibility
                  </button>
                </div>
              </>
            )}

            {step === 5 && (
              <>
                <div className="ph-wizard-panel-body">
                  <label className="ph-wizard-option-card">
                    <input type="checkbox" checked={requiresGroundFloor} onChange={(e) => setRequiresGroundFloor(e.target.checked)} style={{ marginTop: 3 }} />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Requires Ground-Floor Examination Room</div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                        Reserves a verified ground-floor seat during centre allocation when capacity permits.
                      </div>
                    </div>
                  </label>
                  <label className="ph-wizard-option-card" style={{ opacity: isPwd ? 1 : 0.7 }}>
                    <input
                      type="checkbox"
                      checked={requiresScribe}
                      disabled={!isPwd}
                      onChange={(e) => setRequiresScribe(e.target.checked)}
                      style={{ marginTop: 3 }}
                    />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Requires Scribe Assistance</div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                        {isPwd
                          ? 'Eligible for scribe-supported examination hall allocation based on declared PwD status.'
                          : 'Disabled: Select Person with Benchmark Disability (PwD) in Step 2 to request a Scribe.'}
                      </div>
                    </div>
                  </label>
                </div>
                <div className="ph-wizard-panel-foot">
                  <button type="button" className="ph-btn" onClick={() => setStep(4)}>Back</button>
                  <button type="button" className="ph-btn ph-btn-primary" onClick={() => setStep(6)}>Review Application</button>
                </div>
              </>
            )}

            {step === 6 && (
              <>
                <div className="ph-wizard-panel-body">
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <tbody>
                        <tr><th>Candidate Name</th><td>{fullName}</td></tr>
                        <tr><th>Email / Phone</th><td>{email} / {phone}</td></tr>
                        <tr><th>Date of Birth / Category</th><td>{dob} / {category} {isPwd ? '(PwD)' : ''}</td></tr>
                        <tr><th>Fee Due</th><td>{WAIVER_CATEGORIES.has(category) || isPwd ? '₹0 (Full Waiver)' : '₹500'}</td></tr>
                        <tr><th>District Preferences</th><td className="ph-mono">{pref1}, {pref2}, {pref3}</td></tr>
                        <tr>
                          <th>Accessibility</th>
                          <td>
                            {requiresGroundFloor || requiresScribe
                              ? [
                                  requiresGroundFloor ? 'Ground-Floor Seat' : null,
                                  requiresScribe ? 'Scribe Support' : null,
                                ]
                                  .filter(Boolean)
                                  .join(' + ')
                              : 'None requested (General Seat)'}
                          </td>
                        </tr>
                        <tr><th>Photograph Attached</th><td>{photoBase64 ? photoFileName : candidate?.photoKey ? 'Previously uploaded' : 'None (can upload later)'}</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
                <div className="ph-wizard-panel-foot">
                  <button type="button" className="ph-btn" onClick={() => setStep(5)}>Back</button>
                  <button
                    type="button"
                    className="ph-btn ph-btn-primary"
                    disabled={busy}
                    onClick={() => void handleSubmitApplicationWizard()}
                  >
                    {busy ? 'Submitting...' : 'Submit Application'}
                  </button>
                </div>
              </>
            )}

            {step === 7 && activeApp && (
              <>
                <div className="ph-wizard-panel-body">
                  <div className="ph-panel-beige" style={{ marginBottom: 0 }}>
                    <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>Application Number</div>
                    <div className="ph-mono" style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-navy)', marginBottom: '0.35rem' }}>
                      {activeApp.applicationNumber}
                    </div>
                    <div style={{ fontSize: '0.9rem' }}>
                      Fee Payable: <strong>₹{activeApp.feeAmountInr}</strong>
                    </div>
                  </div>
                  {pendingIntent && (
                    <AlertBanner tone="warning" title="Pending Gateway Verification">
                      Payment <span className="ph-mono">{pendingIntent.merchantTxnRef}</span> is uncertain. Reconcile status instead of paying again.
                    </AlertBanner>
                  )}
                </div>
                <div className="ph-wizard-panel-foot">
                  <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                    Protected by single-capture idempotency key.
                  </span>
                  {pendingIntent ? (
                    <button type="button" className="ph-btn ph-btn-primary" disabled={busy} onClick={() => void handleReconcileIntent(pendingIntent.id)}>
                      <RefreshCw size={15} /> Reconcile Payment Status
                    </button>
                  ) : (
                    <button type="button" className="ph-btn ph-btn-primary" disabled={busy} onClick={() => setConfirmPayOpen(true)}>
                      <CreditCard size={15} /> Pay ₹500 Fee Now
                    </button>
                  )}
                </div>
              </>
            )}

            {step === 8 && activeApp && (
              <>
                <div className="ph-wizard-panel-body">
                  <div className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <CheckCircle2 size={24} color="#15803D" />
                    <div>
                      <div style={{ fontWeight: 700, color: 'var(--color-navy)' }}>Application Confirmed</div>
                      <div style={{ fontSize: '0.86rem', color: 'var(--color-text-muted)' }}>
                        Your application <strong className="ph-mono">{activeApp.applicationNumber}</strong> is confirmed and synced to the Examination Controller pool.
                      </div>
                    </div>
                  </div>
                </div>
                <div className="ph-wizard-panel-foot">
                  <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                    Proceed to track seat allocation, admit card, and results.
                  </span>
                  <button
                    type="button"
                    className="ph-btn ph-btn-primary"
                    onClick={() => setStep(1)}
                  >
                    Open Candidate Dashboard
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {activeApp && (
        <ConfirmDialog
          open={confirmPayOpen}
          title="Confirm Examination Fee Payment"
          message={`Initiate ₹${activeApp.feeAmountInr} payment for application ${activeApp.applicationNumber}? A single idempotency key protects this attempt from duplicate captures.`}
          confirmLabel="Proceed with ₹500 Payment"
          busy={busy}
          onCancel={() => setConfirmPayOpen(false)}
          onConfirm={() => void handleInitiateOrRetryPayment(activeApp.id, intents)}
        />
      )}
    </>
  );

  if (user?.role === 'CANDIDATE') {
    return <DashboardLayout title="Candidate Dashboard">{pageContent}</DashboardLayout>;
  }

  return <PublicLayout title="Candidate Registration">{pageContent}</PublicLayout>;
}
