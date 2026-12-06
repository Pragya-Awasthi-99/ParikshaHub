import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Ban,
  Bell,
  Building2,
  CreditCard,
  Download,
  FileCheck2,
  GitBranch,
  LayoutDashboard,
  QrCode,
  Receipt,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { apiJson, formatIst } from '../lib/api';
import { ProtectedWorkspace } from '../components/ProtectedWorkspace';
import {
  AlertBanner,
  ConfirmDialog,
  DistrictSelect,
  EmptyState,
  PaginationBar,
  SectionTabs,
  StatCard,
  StatusBadge,
} from '../components/UiPrimitives';

type Tab = 'overview' | 'centres' | 'allocation' | 'admit-cards' | 'payments' | 'notifications';
type ShiftCode = 'SHIFT_1' | 'SHIFT_2' | 'SHIFT_3';

interface ShiftDraft {
  shiftCode: ShiftCode;
  enabled: boolean;
  startsAtLocal: string;
  totalSeats: number;
  groundFloorSeats: number;
  scribeSeats: number;
}

interface AppSummary {
  totalCandidates: number;
  totalApplications: number;
  confirmedApplications: number;
  paymentPendingApplications: number;
  waiverApplications: number;
  pendingGatewayIntents: number;
  failedGatewayIntents: number;
}

interface ExamOverview {
  totalCentres: number;
  totalShifts: number;
  totalSeatCapacity: number;
  availableSeatCapacity: number;
  groundFloorCapacity: number;
  scribeCapacity: number;
  eligibleTotal: number;
  portalEligibleCount?: number;
  testSeededEligibleCount?: number;
  eligiblePending: number;
  allocatedCount: number;
  unallocatedCount: number;
  admitCardsIssued: number;
  admitCardsPending: number;
  admitCardsFailed: number;
  latestAllocationRun: {
    id: string;
    status: string;
    allocatedCount: number;
    unallocatedCount: number;
    deterministicHash: string | null;
    durationMs: number | null;
    createdAt: string;
  } | null;
  latestAdmitCardBatch: {
    id: string;
    status: string;
    totalCards: number;
  } | null;
}

interface CentreItem {
  id: string;
  code: string;
  name: string;
  districtCode: string;
  shifts: Array<{
    id: string;
    shiftCode: string;
    startsAt: string;
    totalSeats: number;
    groundFloorSeats: number;
    scribeSeats: number;
    allocatedCount: number;
    allocatedGroundFloor: number;
    allocatedScribe: number;
  }>;
}

interface AllocationRunItem {
  id: string;
  status: string;
  totalApplicants: number;
  allocatedCount: number;
  unallocatedCount: number;
  deterministicHash: string | null;
  durationMs: number | null;
  createdAt: string;
}

interface AllocationRecord {
  id: string;
  rollNumber: string;
  seatNumber: number;
  status: string;
  matchedPreference: number;
  requiresGroundFloor?: boolean;
  requiresScribe?: boolean;
  allocatedGroundFloor?: boolean;
  allocatedScribe?: boolean;
  centreShift: { shiftCode: string; centre: { code: string; districtCode: string } };
}

interface AdmitCardBatch {
  id: string;
  status: string;
  totalCards: number;
  issuedCount: number;
  pendingCount: number;
}

interface AdmitCardRow {
  id: string;
  applicationId: string;
  rollNumber: string;
  cardVersion: number;
  status: string;
  qrToken: string;
  issuedAt: string | null;
}

interface PaymentLedgerRow {
  id: string;
  idempotencyKey: string;
  merchantTxnRef: string;
  gatewayTxnId: string | null;
  amountInr: number;
  status: string;
  callbackStatus: string | null;
  gatewayQueryStatus: string | null;
  reconciliationNote: string | null;
  lastError: string | null;
  capturedAt: string | null;
  createdAt: string;
  application: {
    applicationNumber: string;
    status: string;
    candidate: { email: string; fullName: string };
  };
}

const DEFAULT_SHIFTS: ShiftDraft[] = [
  {
    shiftCode: 'SHIFT_1',
    enabled: true,
    startsAtLocal: '2026-12-20T09:00',
    totalSeats: 200,
    groundFloorSeats: 40,
    scribeSeats: 10,
  },
  {
    shiftCode: 'SHIFT_2',
    enabled: true,
    startsAtLocal: '2026-12-20T14:00',
    totalSeats: 200,
    groundFloorSeats: 40,
    scribeSeats: 10,
  },
  {
    shiftCode: 'SHIFT_3',
    enabled: false,
    startsAtLocal: '2026-12-21T09:00',
    totalSeats: 200,
    groundFloorSeats: 40,
    scribeSeats: 10,
  },
];

function formatSeatCapability(a: AllocationRecord): string {
  const parts: string[] = [];
  if (a.allocatedGroundFloor) parts.push('Ground Floor');
  if (a.allocatedScribe) parts.push('Scribe Support');
  if (parts.length > 0) return parts.join(' + ');
  if (a.requiresGroundFloor || a.requiresScribe) {
    return 'Accessibility Verification Pending';
  }
  return 'General Seat';
}

export function ControllerDashboardPage() {
  const { user, loading } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: Tab =
    rawTab === 'centres' ||
    rawTab === 'allocation' ||
    rawTab === 'admit-cards' ||
    rawTab === 'payments' ||
    rawTab === 'notifications'
      ? rawTab
      : 'overview';

  function selectTab(next: Tab) {
    setSearchParams(next === 'overview' ? {} : { tab: next });
  }

  const [appSummary, setAppSummary] = useState<AppSummary | null>(null);
  const [examOverview, setExamOverview] = useState<ExamOverview | null>(null);
  const [centres, setCentres] = useState<CentreItem[]>([]);
  const [runs, setRuns] = useState<AllocationRunItem[]>([]);
  const [batches, setBatches] = useState<AdmitCardBatch[]>([]);

  // Search & pagination state
  const [centreSearch, setCentreSearch] = useState('');
  const [allocSearch, setAllocSearch] = useState('');
  const [allocShiftFilter, setAllocShiftFilter] = useState('');
  const [allocPage, setAllocPage] = useState(1);
  const [allocItems, setAllocItems] = useState<AllocationRecord[]>([]);
  const [allocTotal, setAllocTotal] = useState(0);

  const [cardSearch, setCardSearch] = useState('');
  const [cardPage, setCardPage] = useState(1);
  const [cardItems, setCardItems] = useState<AdmitCardRow[]>([]);
  const [cardTotal, setCardTotal] = useState(0);

  const [paySearch, setPaySearch] = useState('');
  const [payPage, setPayPage] = useState(1);
  const [payItems, setPayItems] = useState<PaymentLedgerRow[]>([]);
  const [payTotal, setPayTotal] = useState(0);

  // Create centre form (district dropdown + configurable shifts)
  const [cCode, setCCode] = useState('');
  const [cName, setCName] = useState('');
  const [cDistrict, setCDistrict] = useState('D01');
  const [shiftDrafts, setShiftDrafts] = useState<ShiftDraft[]>(DEFAULT_SHIFTS);

  // Allocation & Admit Card confirm dialogs
  const [confirmAllocOpen, setConfirmAllocOpen] = useState(false);
  const [incrementalAlloc, setIncrementalAlloc] = useState(true);
  const [confirmGenOpen, setConfirmGenOpen] = useState(false);

  // Batch B & C: Centre cancellation + priority regeneration + notifications SLA ledger
  const [cancellations, setCancellations] = useState<
    Array<{
      id: string;
      centreCode: string;
      reason: string;
      affectedCount: number;
      reallocatedCount: number;
      unallocatedCount: number;
      reissuedCardsCount: number;
      completedAt: string | null;
    }>
  >([]);
  const [cancelTargetCode, setCancelTargetCode] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('Structural inspection / emergency relocation');

  const [notifySummary, setNotifySummary] = useState<{
    uniqueRecipients: number;
    smsSentUnconfirmed: number;
    smsDelivered: number;
    smsFailedFallback: number;
    whatsappDelivered: number;
    capacityAnalysis?: {
      configuredSmsRateLimitPerSec: number;
      fullScaleCandidates: number;
      theoreticalMinHoursAtLimit: number;
      singleProviderSlaFeasible: boolean;
      requiredAggregateThroughputPerSecFor30Min: number;
      mitigationStrategy: string;
    };
  } | null>(null);
  const [notifyItems, setNotifyItems] = useState<
    Array<{
      id: string;
      candidateId: string;
      eventType: string;
      channel: string;
      recipientPhone: string;
      status: string;
      sentAt: string | null;
      confirmedAt: string | null;
    }>
  >([]);
  const [notifyTotal, setNotifyTotal] = useState(0);
  const [notifyPage, setNotifyPage] = useState(1);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const loadCore = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    try {
      const [sum, ov, cList, rList, bList, canList] = await Promise.all([
        apiJson<AppSummary>('/api/v1/applications/summary'),
        apiJson<ExamOverview>('/api/v1/examination/overview'),
        apiJson<{ items: CentreItem[] }>('/api/v1/examination/centres'),
        apiJson<{ items: AllocationRunItem[] }>('/api/v1/examination/allocations/runs'),
        apiJson<{ items: AdmitCardBatch[] }>('/api/v1/examination/admit-cards/batches'),
        apiJson<{ items: typeof cancellations }>('/api/v1/examination/cancellations').catch(() => ({
          items: [],
        })),
      ]);
      setAppSummary(sum);
      setExamOverview(ov);
      setCentres(cList.items);
      setRuns(rList.items);
      setBatches(bList.items);
      setCancellations(canList.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading controller state');
    }
  }, [user?.role]);

  const loadAllocations = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const qs = new URLSearchParams({
      limit: '15',
      page: String(allocPage),
      search: allocSearch,
    });
    if (allocShiftFilter) qs.set('shiftCode', allocShiftFilter);
    const data = await apiJson<{ items: AllocationRecord[]; totalCount: number }>(
      `/api/v1/examination/allocations?${qs.toString()}`,
    );
    setAllocItems(data.items);
    setAllocTotal(data.totalCount);
  }, [user?.role, allocPage, allocSearch, allocShiftFilter]);

  const loadAdmitCards = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const data = await apiJson<{ items: AdmitCardRow[]; totalCount: number }>(
      `/api/v1/examination/admit-cards?limit=15&page=${cardPage}&search=${encodeURIComponent(cardSearch)}`,
    );
    setCardItems(data.items);
    setCardTotal(data.totalCount);
  }, [user?.role, cardPage, cardSearch]);

  const loadPayments = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const data = await apiJson<{ items: PaymentLedgerRow[]; totalCount: number }>(
      `/api/v1/applications/payment-ledger?limit=15&page=${payPage}&search=${encodeURIComponent(paySearch)}`,
    );
    setPayItems(data.items);
    setPayTotal(data.totalCount);
  }, [user?.role, payPage, paySearch]);

  const loadNotifications = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const [sum, del] = await Promise.all([
      apiJson<typeof notifySummary>('/api/v1/notifications/summary'),
      apiJson<{ items: typeof notifyItems; totalCount: number }>(
        `/api/v1/notifications/deliveries?limit=15&page=${notifyPage}`,
      ),
    ]);
    setNotifySummary(sum);
    setNotifyItems(del.items);
    setNotifyTotal(del.totalCount);
  }, [user?.role, notifyPage]);

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  useEffect(() => {
    if (tab === 'allocation') void loadAllocations();
  }, [tab, loadAllocations]);

  useEffect(() => {
    if (tab === 'admit-cards') void loadAdmitCards();
  }, [tab, loadAdmitCards]);

  useEffect(() => {
    if (tab === 'payments') void loadPayments();
  }, [tab, loadPayments]);

  useEffect(() => {
    if (tab === 'notifications') void loadNotifications();
  }, [tab, loadNotifications]);

  async function handleCancelCentre() {
    if (!cancelTargetCode) return;
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const res = await apiJson<{
        reallocatedCount: number;
        unallocatedCount: number;
        reissuedCardsCount: number;
      }>(`/api/v1/examination/centres/${encodeURIComponent(cancelTargetCode)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          reason: cancelReason.trim() || 'Centre emergency closure',
        }),
      });
      setCancelTargetCode(null);
      setMsg(
        `Centre ${cancelTargetCode} cancelled cleanly: ${res.reallocatedCount} reallocated, ${res.reissuedCardsCount} replacement admit cards queued, ${res.unallocatedCount} unallocated.`,
      );
      await loadCore();
      if (tab === 'admit-cards') await loadAdmitCards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Centre cancellation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handlePriorityRegenerateCard(applicationId: string, rollNumber: string) {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/examination/admit-cards/regenerate/${applicationId}`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Controller priority regeneration' }),
      });
      setMsg(`Urgent priority-9 admit card regeneration queued for ${rollNumber}.`);
      await new Promise((r) => setTimeout(r, 400));
      await loadAdmitCards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Priority regeneration failed');
    } finally {
      setBusy(false);
    }
  }

  function updateShiftDraft(code: ShiftCode, patch: Partial<ShiftDraft>) {
    setShiftDrafts((prev) => prev.map((s) => (s.shiftCode === code ? { ...s, ...patch } : s)));
  }

  async function handleCreateCentre(e: FormEvent) {
    e.preventDefault();
    setError('');
    setMsg('');
    const enabledShifts = shiftDrafts.filter((s) => s.enabled);
    if (enabledShifts.length === 0) {
      setError('Select at least one examination shift for the centre.');
      return;
    }
    if (!cDistrict.trim()) {
      setError('Select or enter a valid district code.');
      return;
    }
    for (const s of enabledShifts) {
      if (s.groundFloorSeats > s.totalSeats || s.scribeSeats > s.totalSeats) {
        setError(`${s.shiftCode}: ground-floor and scribe seats cannot exceed total seats.`);
        return;
      }
    }
    setBusy(true);
    try {
      const created = await apiJson<{ code: string }>('/api/v1/examination/centres', {
        method: 'POST',
        body: JSON.stringify({
          code: cCode.trim().toUpperCase(),
          name: cName.trim(),
          districtCode: cDistrict.trim().toUpperCase(),
          shifts: enabledShifts.map((s) => ({
            shiftCode: s.shiftCode,
            startsAt: new Date(`${s.startsAtLocal}:00+05:30`).toISOString(),
            totalSeats: s.totalSeats,
            groundFloorSeats: s.groundFloorSeats,
            scribeSeats: s.scribeSeats,
          })),
        }),
      });
      setMsg(
        `Exam centre ${created.code} created with ${enabledShifts.map((s) => s.shiftCode).join(', ')}.`,
      );
      setCCode('');
      setCName('');
      await loadCore();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Centre creation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunAllocation() {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const run = await apiJson<{ id: string }>('/api/v1/examination/allocations/run', {
        method: 'POST',
        body: JSON.stringify({ incremental: incrementalAlloc }),
      });
      setConfirmAllocOpen(false);
      setMsg(`Allocation run ${run.id.slice(0, 8)} queued. Polling progress...`);
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 350));
        const st = await apiJson<AllocationRunItem>(`/api/v1/examination/allocations/runs/${run.id}`);
        if (st.status === 'COMPLETED' || st.status === 'FAILED') {
          setMsg(
            `Allocation ${st.status}: ${st.allocatedCount} allocated, ${st.unallocatedCount} unallocated in ${st.durationMs ?? 0}ms.`,
          );
          break;
        }
      }
      await loadCore();
      await loadAllocations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Allocation run failed');
    } finally {
      setBusy(false);
      setConfirmAllocOpen(false);
    }
  }

  async function handleGenerateAdmitCards() {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const res = await apiJson<{
        queuedCount: number;
        noAllocations?: boolean;
        message?: string;
        batchRun?: { id: string } | null;
      }>('/api/v1/examination/admit-cards/generate', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConfirmGenOpen(false);
      if (res.noAllocations) {
        setError(res.message ?? 'No active seat allocations exist yet.');
      } else {
        setMsg(
          res.queuedCount > 0
            ? `Queued ${res.queuedCount} admit card PDF job(s) (Batch ${res.batchRun?.id.slice(0, 8)}).`
            : res.message ?? 'All active allocations already have admit cards.',
        );
      }
      await new Promise((r) => setTimeout(r, 500));
      await loadCore();
      await loadAdmitCards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admit card generation failed');
    } finally {
      setBusy(false);
      setConfirmGenOpen(false);
    }
  }

  const filteredCentres = centres.filter((c) => {
    const q = centreSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      c.code.toLowerCase().includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.districtCode.toLowerCase().includes(q)
    );
  });

  const portalCount = examOverview?.portalEligibleCount ?? 0;
  const confirmedCount = appSummary?.confirmedApplications ?? 0;
  const syncMismatch = portalCount !== confirmedCount;

  return (
    <ProtectedWorkspace
      title="Examination Controller Console"
      allowedRoles={['CONTROLLER']}
      portalName="Examination Controller Console"
    >
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">Examination Controller Console</h1>
          <p className="ph-subtitle">Centre capacities, deterministic seat allocation, admit card issuance, and payment ledger oversight</p>
        </div>
        <button
          type="button"
          className="ph-btn"
          onClick={() => {
            void loadCore();
            if (tab === 'allocation') void loadAllocations();
            if (tab === 'admit-cards') void loadAdmitCards();
            if (tab === 'payments') void loadPayments();
            if (tab === 'notifications') void loadNotifications();
          }}
        >
          <RefreshCw size={15} /> Refresh Data
        </button>
      </div>

      <SectionTabs<Tab>
        activeTab={tab}
        onChange={selectTab}
        tabs={[
          { id: 'overview', label: 'Overview', icon: <LayoutDashboard size={15} /> },
          { id: 'centres', label: 'Centres & Shifts', icon: <Building2 size={15} /> },
          { id: 'allocation', label: 'Seat Allocation', icon: <GitBranch size={15} /> },
          { id: 'admit-cards', label: 'Admit Cards', icon: <CreditCard size={15} /> },
          { id: 'payments', label: 'Payment Ledger', icon: <Receipt size={15} /> },
          { id: 'notifications', label: 'Notifications & SLA', icon: <Bell size={15} /> },
        ]}
      />

      {error && <AlertBanner tone="error">{error}</AlertBanner>}
      {msg && <AlertBanner tone="success">{msg}</AlertBanner>}

      {tab === 'overview' && (
        <>
          <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
            <StatCard
              label="Portal Confirmed Apps"
              value={confirmedCount}
              hint={`Registered candidates: ${appSummary?.totalCandidates ?? 0}`}
            />
            <StatCard
              label="Pending Payments"
              value={appSummary?.paymentPendingApplications ?? 0}
              hint={`Gateway holds: ${appSummary?.pendingGatewayIntents ?? 0}`}
            />
            <StatCard
              label="Centres & Seats"
              value={`${examOverview?.totalCentres ?? 0} / ${examOverview?.totalSeatCapacity ?? 0}`}
              hint={`Available: ${examOverview?.availableSeatCapacity ?? 0}`}
            />
            <StatCard
              label="Admit Cards Issued"
              value={examOverview?.admitCardsIssued ?? 0}
              hint={`Pending: ${examOverview?.admitCardsPending ?? 0}`}
            />
          </div>

          {syncMismatch && (
            <AlertBanner tone="info" title="Cross-Service Count Reconciliation Note">
              Application DB reports <strong>{confirmedCount}</strong> confirmed portal application(s), while Examination DB holds <strong>{portalCount}</strong> portal-synced record(s) and <strong>{examOverview?.testSeededEligibleCount ?? 0}</strong> isolated test-seeded cohort record(s). Test scenarios avoid wiping existing manual records.
            </AlertBanner>
          )}

          <div className="ph-grid ph-grid-2">
            <section className="ph-card">
              <h2 className="ph-h2">Allocation Readiness &amp; Cohort Breakdown</h2>
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <tbody>
                    <tr><th>Portal-Synced Eligible (PH2026-*)</th><td>{portalCount}</td></tr>
                    <tr><th>Test-Seeded Bulk Eligible (Isolated)</th><td>{examOverview?.testSeededEligibleCount ?? 0}</td></tr>
                    <tr><th>Total Eligible Applicants</th><td><strong>{examOverview?.eligibleTotal ?? 0}</strong></td></tr>
                    <tr><th>Awaiting Allocation</th><td>{examOverview?.eligiblePending ?? 0}</td></tr>
                    <tr><th>Allocated Candidates</th><td>{examOverview?.allocatedCount ?? 0}</td></tr>
                    <tr><th>Unallocated (Capacity/Constraint)</th><td>{examOverview?.unallocatedCount ?? 0}</td></tr>
                    <tr><th>Ground-Floor / Scribe Capacity</th><td>{examOverview?.groundFloorCapacity ?? 0} / {examOverview?.scribeCapacity ?? 0}</td></tr>
                  </tbody>
                </table>
              </div>
            </section>

            <section className="ph-card">
              <h2 className="ph-h2">Background Job Status</h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', fontSize: '0.88rem' }}>
                <div className="ph-panel-beige" style={{ marginBottom: 0 }}>
                  <strong>Latest Allocation Run:</strong>{' '}
                  {examOverview?.latestAllocationRun ? (
                    <>
                      <StatusBadge tone={examOverview.latestAllocationRun.status === 'COMPLETED' ? 'success' : 'warning'}>
                        {examOverview.latestAllocationRun.status}
                      </StatusBadge>{' '}
                      ({examOverview.latestAllocationRun.allocatedCount} allocated, {examOverview.latestAllocationRun.durationMs ?? 0}ms)
                    </>
                  ) : (
                    'No allocation runs executed yet.'
                  )}
                </div>
                <div className="ph-panel-beige" style={{ marginBottom: 0 }}>
                  <strong>Latest Admit Card Batch:</strong>{' '}
                  {examOverview?.latestAdmitCardBatch ? (
                    <>
                      <StatusBadge tone={examOverview.latestAdmitCardBatch.status === 'COMPLETED' ? 'success' : 'warning'}>
                        {examOverview.latestAdmitCardBatch.status}
                      </StatusBadge>{' '}
                      ({examOverview.latestAdmitCardBatch.totalCards} cards in batch)
                    </>
                  ) : (
                    'No admit card batch runs yet.'
                  )}
                </div>
              </div>
            </section>
          </div>
        </>
      )}

      {tab === 'centres' && (
        <>
          <form className="ph-card" onSubmit={(e) => void handleCreateCentre(e)}>
            <h2 className="ph-h2">Provision Examination Centre &amp; Shifts (Scenario 2)</h2>
            <div className="ph-grid ph-grid-3" style={{ marginBottom: '1rem' }}>
              <label className="ph-field">
                <span className="ph-label">Centre Code</span>
                <input className="ph-input" value={cCode} onChange={(e) => setCCode(e.target.value)} placeholder="D01-C201" required />
              </label>
              <label className="ph-field">
                <span className="ph-label">Centre Name</span>
                <input className="ph-input" value={cName} onChange={(e) => setCName(e.target.value)} placeholder="Saptagiri Model School" required />
              </label>
              <DistrictSelect
                label="District"
                value={cDistrict}
                onChange={setCDistrict}
                extraDistricts={centres.map((c) => c.districtCode)}
                allowCustom
              />
            </div>

            <div className="ph-h3">Shift Configuration (IST Asia/Kolkata)</div>
            <div className="ph-grid ph-grid-3">
              {shiftDrafts.map((s) => (
                <div
                  key={s.shiftCode}
                  className="ph-stat-card"
                  style={{ opacity: s.enabled ? 1 : 0.72, borderColor: s.enabled ? 'var(--color-navy)' : 'var(--color-border)' }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700, color: 'var(--color-navy)', marginBottom: '0.6rem' }}>
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      onChange={(e) => updateShiftDraft(s.shiftCode, { enabled: e.target.checked })}
                    />
                    <span>{s.shiftCode}</span>
                  </label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label className="ph-field">
                      <span className="ph-label">Start Time (IST)</span>
                      <input
                        className="ph-input"
                        type="datetime-local"
                        disabled={!s.enabled}
                        value={s.startsAtLocal}
                        onChange={(e) => updateShiftDraft(s.shiftCode, { startsAtLocal: e.target.value })}
                        required={s.enabled}
                      />
                    </label>
                    <label className="ph-field">
                      <span className="ph-label">Total Seats</span>
                      <input
                        className="ph-input"
                        type="number"
                        min={1}
                        max={5000}
                        disabled={!s.enabled}
                        value={s.totalSeats}
                        onChange={(e) => updateShiftDraft(s.shiftCode, { totalSeats: Number(e.target.value) })}
                      />
                    </label>
                    <div className="ph-grid ph-grid-2" style={{ gap: '0.5rem' }}>
                      <label className="ph-field">
                        <span className="ph-label">Ground Floor</span>
                        <input
                          className="ph-input"
                          type="number"
                          min={0}
                          disabled={!s.enabled}
                          value={s.groundFloorSeats}
                          onChange={(e) => updateShiftDraft(s.shiftCode, { groundFloorSeats: Number(e.target.value) })}
                        />
                      </label>
                      <label className="ph-field">
                        <span className="ph-label">Scribe Cap</span>
                        <input
                          className="ph-input"
                          type="number"
                          min={0}
                          disabled={!s.enabled}
                          value={s.scribeSeats}
                          onChange={(e) => updateShiftDraft(s.shiftCode, { scribeSeats: Number(e.target.value) })}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ marginTop: '1rem' }}>
              <button type="submit" className="ph-btn ph-btn-primary" disabled={busy}>
                Provision Examination Centre
              </button>
            </div>
          </form>

          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
              <h2 className="ph-h2" style={{ margin: 0 }}>Configured Centres ({filteredCentres.length})</h2>
              <input className="ph-input" style={{ maxWidth: 260 }} value={centreSearch} onChange={(e) => setCentreSearch(e.target.value)} placeholder="Filter code, name, or district..." />
            </div>
            {filteredCentres.length === 0 ? (
              <EmptyState title="No Matching Centres" description="Provision a new examination centre above or adjust your search query." />
            ) : (
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th>Centre Name</th>
                      <th>District</th>
                      <th>Shift Schedule &amp; Capacity</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCentres.map((c) => (
                      <tr key={c.id}>
                        <td className="ph-mono">{c.code}</td>
                        <td>{c.name}</td>
                        <td className="ph-mono">{c.districtCode}</td>
                        <td>
                          {c.shifts.map((s) => (
                            <div key={s.id} style={{ fontSize: '0.8rem', marginBottom: '0.2rem' }}>
                              <strong>{s.shiftCode}</strong> ({formatIst(s.startsAt)}): {s.allocatedCount}/{s.totalSeats} seats (GF {s.allocatedGroundFloor}/{s.groundFloorSeats}, Scribe {s.allocatedScribe}/{s.scribeSeats})
                            </div>
                          ))}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="ph-btn ph-btn-sm ph-btn-danger"
                            disabled={busy}
                            onClick={() => setCancelTargetCode(c.code)}
                          >
                            <Ban size={13} /> Cancel Centre
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {cancellations.length > 0 && (
            <section className="ph-card">
              <h2 className="ph-h2">Centre Cancellation &amp; Reallocation History (Scenario 3)</h2>
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <thead>
                    <tr>
                      <th>Cancelled Centre</th>
                      <th>Reason</th>
                      <th>Affected</th>
                      <th>Reallocated</th>
                      <th>Reissued Cards</th>
                      <th>Completed (IST)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cancellations.map((run) => (
                      <tr key={run.id}>
                        <td className="ph-mono">{run.centreCode}</td>
                        <td>{run.reason}</td>
                        <td>{run.affectedCount}</td>
                        <td><StatusBadge tone="success">{run.reallocatedCount}</StatusBadge></td>
                        <td>{run.reissuedCardsCount}</td>
                        <td>{formatIst(run.completedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {tab === 'allocation' && (
        <>
          {(examOverview?.eligiblePending ?? 0) > (examOverview?.availableSeatCapacity ?? 0) && (
            <AlertBanner tone="warning" title="Insufficient Remaining Capacity">
              {examOverview?.eligiblePending} applicants await seats, while only {examOverview?.availableSeatCapacity} seats remain across configured centres. Some applicants may remain UNALLOCATED.
            </AlertBanner>
          )}

          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <div>
                <h2 className="ph-h2" style={{ margin: 0 }}>Run Deterministic Seat Allocation</h2>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                  Eligible pending: {examOverview?.eligiblePending ?? 0} | Allocated: {examOverview?.allocatedCount ?? 0} | Unallocated: {examOverview?.unallocatedCount ?? 0}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem' }}>
                  <input type="checkbox" checked={incrementalAlloc} onChange={(e) => setIncrementalAlloc(e.target.checked)} />
                  Incremental (preserve existing seats)
                </label>
                <button type="button" className="ph-btn ph-btn-primary" disabled={busy} onClick={() => setConfirmAllocOpen(true)}>
                  Initiate Allocation Run
                </button>
              </div>
            </div>

            <h3 className="ph-h3" style={{ marginTop: '1rem' }}>Allocation Run History</h3>
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Started / Created (IST)</th>
                    <th>Status</th>
                    <th>Allocated / Total</th>
                    <th>Unallocated</th>
                    <th>Duration</th>
                    <th>Deterministic Hash</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td>{formatIst(r.createdAt)}</td>
                      <td><StatusBadge tone={r.status === 'COMPLETED' ? 'success' : 'warning'}>{r.status}</StatusBadge></td>
                      <td>{r.allocatedCount} / {r.totalApplicants}</td>
                      <td>{r.unallocatedCount}</td>
                      <td>{r.durationMs ?? 0} ms</td>
                      <td className="ph-mono">{r.deterministicHash?.slice(0, 14) ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
              <h2 className="ph-h2" style={{ margin: 0 }}>Allocated Candidate Records ({allocTotal})</h2>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <select
                  className="ph-select"
                  style={{ width: 140 }}
                  value={allocShiftFilter}
                  onChange={(e) => {
                    setAllocShiftFilter(e.target.value);
                    setAllocPage(1);
                  }}
                  aria-label="Filter allocations by shift"
                >
                  <option value="">All Shifts</option>
                  <option value="SHIFT_1">SHIFT_1</option>
                  <option value="SHIFT_2">SHIFT_2</option>
                  <option value="SHIFT_3">SHIFT_3</option>
                </select>
                <input
                  className="ph-input"
                  style={{ width: 230 }}
                  value={allocSearch}
                  onChange={(e) => {
                    setAllocSearch(e.target.value);
                    setAllocPage(1);
                  }}
                  placeholder="Search roll number or centre..."
                />
              </div>
            </div>
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Roll Number</th>
                    <th>Centre / District</th>
                    <th>Shift</th>
                    <th>Seat</th>
                    <th>Matched Preference</th>
                    <th>Seat Capability</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {allocItems.map((a) => (
                    <tr key={a.id}>
                      <td className="ph-mono">{a.rollNumber}</td>
                      <td className="ph-mono">{a.centreShift.centre.code} ({a.centreShift.centre.districtCode})</td>
                      <td>{a.centreShift.shiftCode}</td>
                      <td>#{a.seatNumber}</td>
                      <td>Pref #{a.matchedPreference}</td>
                      <td>
                        <StatusBadge
                          tone={
                            a.allocatedGroundFloor || a.allocatedScribe ? 'info' : 'neutral'
                          }
                        >
                          {formatSeatCapability(a)}
                        </StatusBadge>
                      </td>
                      <td><StatusBadge tone={a.status === 'ACTIVE' ? 'success' : 'warning'}>{a.status}</StatusBadge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar page={allocPage} limit={15} totalCount={allocTotal} onPageChange={setAllocPage} />
          </section>
        </>
      )}

      {tab === 'admit-cards' && (
        <>
          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <div>
                <h2 className="ph-h2" style={{ margin: 0 }}>Bulk Admit Card Generation (Scenario 4)</h2>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                  Issued: {examOverview?.admitCardsIssued ?? 0} | Pending: {examOverview?.admitCardsPending ?? 0} | Failed/Withdrawn: {examOverview?.admitCardsFailed ?? 0}
                </p>
              </div>
              <button
                type="button"
                className="ph-btn ph-btn-primary"
                disabled={busy || (examOverview?.allocatedCount ?? 0) === 0}
                onClick={() => setConfirmGenOpen(true)}
              >
                <FileCheck2 size={15} /> Generate Pending Admit Cards
              </button>
            </div>

            {(examOverview?.allocatedCount ?? 0) === 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <EmptyState
                  title="No Active Seat Allocations"
                  description="Admit cards cannot be generated until candidates have active seat allocations. Run seat allocation first."
                />
              </div>
            )}

            {batches.length > 0 && (
              <div className="ph-table-wrap" style={{ marginTop: '1rem' }}>
                <table className="ph-table">
                  <thead>
                    <tr>
                      <th>Batch ID</th>
                      <th>Status</th>
                      <th>Issued</th>
                      <th>Pending</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batches.map((b) => (
                      <tr key={b.id}>
                        <td className="ph-mono">{b.id.slice(0, 10)}</td>
                        <td><StatusBadge tone={b.status === 'COMPLETED' ? 'success' : 'warning'}>{b.status}</StatusBadge></td>
                        <td>{b.issuedCount}</td>
                        <td>{b.pendingCount}</td>
                        <td>{b.totalCards}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
              <h2 className="ph-h2" style={{ margin: 0 }}>Admit Card Records</h2>
              <input
                className="ph-input"
                style={{ maxWidth: 260 }}
                value={cardSearch}
                onChange={(e) => {
                  setCardSearch(e.target.value);
                  setCardPage(1);
                }}
                placeholder="Search roll number..."
              />
            </div>
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Roll Number</th>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Issued At (IST)</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {cardItems.map((card) => (
                    <tr key={card.id}>
                      <td className="ph-mono">{card.rollNumber}</td>
                      <td>v{card.cardVersion}</td>
                      <td><StatusBadge tone={card.status === 'ISSUED' ? 'success' : card.status === 'PENDING' ? 'warning' : 'error'}>{card.status}</StatusBadge></td>
                      <td>{formatIst(card.issuedAt)}</td>
                      <td style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        {card.status === 'ISSUED' && (
                          <a href={`/api/v1/examination/admit-cards/${card.applicationId}/download`} className="ph-btn ph-btn-sm">
                            <Download size={13} /> PDF
                          </a>
                        )}
                        <Link to={`/verify/${encodeURIComponent(card.qrToken)}`} className="ph-btn ph-btn-sm">
                          <QrCode size={13} /> Verify
                        </Link>
                        <button
                          type="button"
                          className="ph-btn ph-btn-sm"
                          disabled={busy}
                          onClick={() => void handlePriorityRegenerateCard(card.applicationId, card.rollNumber)}
                        >
                          <RefreshCw size={13} /> Priority Regenerate
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar page={cardPage} limit={15} totalCount={cardTotal} onPageChange={setCardPage} />
          </section>
        </>
      )}

      {tab === 'payments' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div>
              <h2 className="ph-h2" style={{ margin: 0 }}>Technical Payment Gateway Ledger</h2>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                Idempotency keys, gateway transaction references, and callback reconciliation audit log (restricted to staff)
              </p>
            </div>
            <input
              className="ph-input"
              style={{ maxWidth: 260 }}
              value={paySearch}
              onChange={(e) => {
                setPaySearch(e.target.value);
                setPayPage(1);
              }}
              placeholder="Search app #, txn ref, or status..."
            />
          </div>
          {payItems.length === 0 ? (
            <EmptyState title="No Payment Intents Found" description="Gateway payment attempts appear here once candidates initiate fee payments." />
          ) : (
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Application / Candidate</th>
                    <th>Merchant Ref / Idempotency</th>
                    <th>Gateway Txn</th>
                    <th>Status</th>
                    <th>Amount</th>
                    <th>Reconciliation Note</th>
                    <th>Created (IST)</th>
                  </tr>
                </thead>
                <tbody>
                  {payItems.map((pi) => (
                    <tr key={pi.id}>
                      <td>
                        <div className="ph-mono">{pi.application.applicationNumber}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{pi.application.candidate.email}</div>
                      </td>
                      <td>
                        <div className="ph-mono">{pi.merchantTxnRef}</div>
                        <div className="ph-mono" style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>{pi.idempotencyKey}</div>
                      </td>
                      <td className="ph-mono">{pi.gatewayTxnId ?? '—'}</td>
                      <td>
                        <StatusBadge tone={pi.status === 'CAPTURED' ? 'success' : pi.status === 'PENDING_GATEWAY' ? 'warning' : 'error'}>
                          {pi.status}
                        </StatusBadge>
                      </td>
                      <td>₹{pi.amountInr}</td>
                      <td style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                        {pi.reconciliationNote ?? pi.lastError ?? '—'}
                      </td>
                      <td>{formatIst(pi.capturedAt ?? pi.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar page={payPage} limit={15} totalCount={payTotal} onPageChange={setPayPage} />
        </section>
      )}

      {tab === 'notifications' && (
        <>
          <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
            <StatCard
              label="Unique Recipients"
              value={notifySummary?.uniqueRecipients ?? 0}
              hint="Deduplicated via UNIQUE ledger"
            />
            <StatCard
              label="SMS Delivered"
              value={notifySummary?.smsDelivered ?? 0}
              hint={`Pending receipt: ${notifySummary?.smsSentUnconfirmed ?? 0}`}
            />
            <StatCard
              label="Silent Drops Detected"
              value={notifySummary?.smsFailedFallback ?? 0}
              hint="Escalated to WhatsApp automatically"
            />
            <StatCard
              label="WhatsApp Delivered"
              value={notifySummary?.whatsappDelivered ?? 0}
              hint="Zero duplicates to SMS-confirmed users"
            />
          </div>

          {notifySummary?.capacityAnalysis && (
            <AlertBanner tone="warning" title="900,000-Candidate SLA & Vendor Rate Limit Analysis (Scenario 13)">
              Configured SMS rate limit: <strong>{notifySummary.capacityAnalysis.configuredSmsRateLimitPerSec} msg/sec</strong>{' '}
              → 900,000 candidates require <strong>{notifySummary.capacityAnalysis.theoreticalMinHoursAtLimit} hours</strong>{' '}
              (&gt;30 min SLA; requires {notifySummary.capacityAnalysis.requiredAggregateThroughputPerSecFor30Min} msg/sec).{' '}
              {notifySummary.capacityAnalysis.mitigationStrategy}
            </AlertBanner>
          )}

          <section className="ph-card">
            <h2 className="ph-h2">Notification Delivery Audit Ledger</h2>
            {notifyItems.length === 0 ? (
              <EmptyState title="No Notifications Dispatched" description="Admit card issuance, centre cancellation, and result publication dispatches appear here." />
            ) : (
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <thead>
                    <tr>
                      <th>Event Type</th>
                      <th>Channel</th>
                      <th>Candidate ID</th>
                      <th>Phone</th>
                      <th>Status</th>
                      <th>Confirmed (IST)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {notifyItems.map((n) => (
                      <tr key={n.id}>
                        <td className="ph-mono">{n.eventType}</td>
                        <td><StatusBadge tone="info">{n.channel}</StatusBadge></td>
                        <td className="ph-mono">{n.candidateId.slice(0, 12)}</td>
                        <td className="ph-mono">{n.recipientPhone}</td>
                        <td>
                          <StatusBadge tone={n.status === 'DELIVERED' ? 'success' : n.status === 'FAILED_FALLBACK' ? 'warning' : 'neutral'}>
                            {n.status}
                          </StatusBadge>
                        </td>
                        <td>{formatIst(n.confirmedAt ?? n.sentAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationBar page={notifyPage} limit={15} totalCount={notifyTotal} onPageChange={setNotifyPage} />
          </section>
        </>
      )}

      <ConfirmDialog
        open={Boolean(cancelTargetCode)}
        title={`Cancel Centre ${cancelTargetCode ?? ''}?`}
        message="Cancel this centre, reallocate only its affected candidates into reserve centres preserving ground-floor/scribe capacity, invalidate old QR codes, reissue cards, and send single cancellation notifications?"
        confirmLabel="Cancel Centre & Reallocate"
        busy={busy}
        onCancel={() => setCancelTargetCode(null)}
        onConfirm={() => void handleCancelCentre()}
      />

      <ConfirmDialog
        open={confirmAllocOpen}
        title="Confirm Seat Allocation Run"
        message={
          incrementalAlloc
            ? 'Run incremental allocation for awaiting ELIGIBLE applicants without modifying existing seat assignments?'
            : 'Run FULL re-allocation? Existing seats in examination_db will be recomputed from deterministic timestamps.'
        }
        confirmLabel="Start Allocation"
        busy={busy}
        onCancel={() => setConfirmAllocOpen(false)}
        onConfirm={() => void handleRunAllocation()}
      />

      <ConfirmDialog
        open={confirmGenOpen}
        title="Confirm Bulk Admit Card Generation"
        message="Queue PDF generation jobs for all allocated candidates without an active admit card?"
        confirmLabel="Queue Bulk Generation"
        busy={busy}
        onCancel={() => setConfirmGenOpen(false)}
        onConfirm={() => void handleGenerateAdmitCards()}
      />
    </ProtectedWorkspace>
  );
}
