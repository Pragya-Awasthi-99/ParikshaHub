import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Ban,
  Download,
  FileCheck2,
  QrCode,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useAbortableLoader } from '../components/LoadingContext';
import {
  InlineRefreshBadge,
  JobStatusBanner,
  LoadingButton,
  SkeletonStatGrid,
  SkeletonTable,
} from '../components/LoadingPrimitives';
import { useToast } from '../components/ToastContext';
import { apiJson, formatIst, isAbortError } from '../lib/api';
import { ProtectedWorkspace } from '../components/ProtectedWorkspace';
import {
  AlertBanner,
  ConfirmDialog,
  DistrictSelect,
  EmptyState,
  PaginationBar,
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
  portalCandidates?: number;
  syntheticCandidates?: number;
  totalApplications: number;
  portalApplications?: number;
  syntheticApplications?: number;
  confirmedApplications: number;
  portalConfirmedApplications?: number;
  syntheticConfirmedApplications?: number;
  paymentPendingApplications: number;
  portalPaymentPendingApplications?: number;
  syntheticPaymentPendingApplications?: number;
  waiverApplications: number;
  pendingGatewayIntents: number;
  failedGatewayIntents: number;
}

interface ExamOverview {
  totalCentres: number;
  activeCentres?: number;
  cancelledCentres?: number;
  configuredCentresTotal?: number;
  totalShifts: number;
  totalSeatCapacity: number;
  availableSeatCapacity: number;
  groundFloorCapacity: number;
  scribeCapacity: number;
  eligibleTotal: number;
  portalEligibleCount?: number;
  portalAllocatedCount?: number;
  portalUnallocatedCount?: number;
  testSeededEligibleCount?: number;
  eligiblePending: number;
  allocatedCount: number;
  unallocatedCount: number;
  admitCardsIssued: number;
  admitCardsQueuedPending?: number;
  admitCardsAwaitingQueue?: number;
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
    issuedCount?: number;
    pendingCount?: number;
  } | null;
}

interface CentreItem {
  id: string;
  code: string;
  name: string;
  districtCode: string;
  active?: boolean;
  status?: 'ACTIVE' | 'CANCELLED';
  cancelledAt?: string | null;
  cancellationReason?: string | null;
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
  applicationId: string;
  applicationNumber?: string | null;
  fullName?: string | null;
  rollNumber: string;
  seatNumber: number;
  status: string;
  matchedPreference: number;
  admitCardStatus?: string;
  admitCardVersion?: number | null;
  admitCardQrToken?: string | null;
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

const TAB_TITLES: Record<Tab, string> = {
  overview: 'Overview',
  centres: 'Centres & Shifts',
  allocation: 'Seat Allocation',
  'admit-cards': 'Admit Cards',
  payments: 'Payment Ledger',
  notifications: 'Notifications',
};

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
    return 'Accessibility Pending';
  }
  return 'Standard Seat';
}

export function ControllerDashboardPage() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const toast = useToast();

  const rawTab = searchParams.get('tab');
  const tab: Tab =
    rawTab === 'centres' ||
    rawTab === 'allocation' ||
    rawTab === 'admit-cards' ||
    rawTab === 'payments' ||
    rawTab === 'notifications'
      ? rawTab
      : 'overview';

  const [appSummary, setAppSummary] = useState<AppSummary | null>(null);
  const [examOverview, setExamOverview] = useState<ExamOverview | null>(null);
  const [centres, setCentres] = useState<CentreItem[]>([]);
  const [runs, setRuns] = useState<AllocationRunItem[]>([]);
  const [batches, setBatches] = useState<AdmitCardBatch[]>([]);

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

  const [cCode, setCCode] = useState('');
  const [cName, setCName] = useState('');
  const [cDistrict, setCDistrict] = useState('D01');
  const [shiftDrafts, setShiftDrafts] = useState<ShiftDraft[]>(DEFAULT_SHIFTS);

  const [confirmAllocOpen, setConfirmAllocOpen] = useState(false);
  const [incrementalAlloc, setIncrementalAlloc] = useState(true);
  const [confirmGenOpen, setConfirmGenOpen] = useState(false);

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
  const [cancelReason, setCancelReason] = useState('Emergency relocation / facility unavailability');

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
  const [coreLoading, setCoreLoading] = useState(true);
  const [hasLoadedCore, setHasLoadedCore] = useState(false);
  const [tableLoading, setTableLoading] = useState(false);
  const [selectedAppIds, setSelectedAppIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const coreLoader = useAbortableLoader();
  const tableLoader = useAbortableLoader();

  const loadCore = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const { signal, isCurrent } = coreLoader.begin();
    setCoreLoading(true);
    try {
      const [sum, ov, cList, rList, bList, canList] = await Promise.all([
        apiJson<AppSummary>('/api/v1/applications/summary', { signal }),
        apiJson<ExamOverview>('/api/v1/examination/overview', { signal }),
        apiJson<{ items: CentreItem[] }>('/api/v1/examination/centres', { signal }),
        apiJson<{ items: AllocationRunItem[] }>('/api/v1/examination/allocations/runs', { signal }),
        apiJson<{ items: AdmitCardBatch[] }>('/api/v1/examination/admit-cards/batches', { signal }),
        apiJson<{ items: typeof cancellations }>('/api/v1/examination/cancellations', { signal }).catch((err) => {
          if (isAbortError(err)) throw err;
          return { items: [] };
        }),
      ]);
      if (!isCurrent()) return;
      setAppSummary(sum);
      setExamOverview(ov);
      setCentres(cList.items);
      setRuns(rList.items);
      setBatches(bList.items);
      setCancellations(canList.items);
      setHasLoadedCore(true);
    } catch (err) {
      if (!isAbortError(err) && isCurrent()) {
        setError(err instanceof Error ? err.message : 'Failed loading controller overview');
      }
    } finally {
      if (isCurrent()) setCoreLoading(false);
    }
  }, [user?.role, coreLoader]);

  const loadAllocations = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const { signal, isCurrent } = tableLoader.begin();
    setTableLoading(true);
    try {
      const qs = new URLSearchParams({
        limit: '15',
        page: String(allocPage),
        search: allocSearch,
      });
      if (allocShiftFilter) qs.set('shiftCode', allocShiftFilter);
      const data = await apiJson<{ items: AllocationRecord[]; totalCount: number }>(
        `/api/v1/examination/allocations?${qs.toString()}`,
        { signal },
      );
      if (!isCurrent()) return;
      setAllocItems(data.items);
      setAllocTotal(data.totalCount);
    } catch (err) {
      if (!isAbortError(err) && isCurrent()) {
        setError(err instanceof Error ? err.message : 'Failed loading seat allocations');
      }
    } finally {
      if (isCurrent()) setTableLoading(false);
    }
  }, [user?.role, allocPage, allocSearch, allocShiftFilter, tableLoader]);

  const loadAdmitCards = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const { signal, isCurrent } = tableLoader.begin();
    setTableLoading(true);
    try {
      const data = await apiJson<{ items: AdmitCardRow[]; totalCount: number }>(
        `/api/v1/examination/admit-cards?limit=15&page=${cardPage}&search=${encodeURIComponent(cardSearch)}`,
        { signal },
      );
      if (!isCurrent()) return;
      setCardItems(data.items);
      setCardTotal(data.totalCount);
    } catch (err) {
      if (!isAbortError(err) && isCurrent()) {
        setError(err instanceof Error ? err.message : 'Failed loading admit cards');
      }
    } finally {
      if (isCurrent()) setTableLoading(false);
    }
  }, [user?.role, cardPage, cardSearch, tableLoader]);

  const loadPayments = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const { signal, isCurrent } = tableLoader.begin();
    setTableLoading(true);
    try {
      const data = await apiJson<{ items: PaymentLedgerRow[]; totalCount: number }>(
        `/api/v1/applications/payment-ledger?limit=15&page=${payPage}&search=${encodeURIComponent(paySearch)}`,
        { signal },
      );
      if (!isCurrent()) return;
      setPayItems(data.items);
      setPayTotal(data.totalCount);
    } catch (err) {
      if (!isAbortError(err) && isCurrent()) {
        setError(err instanceof Error ? err.message : 'Failed loading payment ledger');
      }
    } finally {
      if (isCurrent()) setTableLoading(false);
    }
  }, [user?.role, payPage, paySearch, tableLoader]);

  const loadNotifications = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const { signal, isCurrent } = tableLoader.begin();
    setTableLoading(true);
    try {
      const [sum, del] = await Promise.all([
        apiJson<typeof notifySummary>('/api/v1/notifications/summary', { signal }),
        apiJson<{ items: typeof notifyItems; totalCount: number }>(
          `/api/v1/notifications/deliveries?limit=15&page=${notifyPage}`,
          { signal },
        ),
      ]);
      if (!isCurrent()) return;
      setNotifySummary(sum);
      setNotifyItems(del.items);
      setNotifyTotal(del.totalCount);
    } catch (err) {
      if (!isAbortError(err) && isCurrent()) {
        setError(err instanceof Error ? err.message : 'Failed loading notification logs');
      }
    } finally {
      if (isCurrent()) setTableLoading(false);
    }
  }, [user?.role, notifyPage, tableLoader]);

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
    const target = cancelTargetCode;
    setError('');
    setBusy(true);
    try {
      const res = await apiJson<{
        reallocatedCount: number;
        unallocatedCount: number;
        reissuedCardsCount: number;
      }>(`/api/v1/examination/centres/${encodeURIComponent(target)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          reason: cancelReason.trim() || 'Emergency relocation / facility unavailability',
        }),
      });
      setCancelTargetCode(null);
      toast.showSuccess(
        `Centre ${target} cancelled: ${res.reallocatedCount} reallocated, ${res.reissuedCardsCount} replacement admit cards queued.`,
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
    setBusy(true);
    try {
      await apiJson(`/api/v1/examination/admit-cards/regenerate/${applicationId}`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Controller priority reissue' }),
      });
      toast.showSuccess(`Priority admit card reissue queued for ${rollNumber}.`);
      await new Promise((r) => setTimeout(r, 350));
      await loadAdmitCards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Priority reissue failed');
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
      toast.showSuccess(
        `Centre ${created.code} provisioned (${enabledShifts.map((s) => s.shiftCode).join(', ')}).`,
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
    setBusy(true);
    try {
      const run = await apiJson<{ id: string }>('/api/v1/examination/allocations/run', {
        method: 'POST',
        body: JSON.stringify({ incremental: incrementalAlloc }),
      });
      setConfirmAllocOpen(false);
      toast.showInfo('Seat allocation job started...');
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 350));
        const st = await apiJson<AllocationRunItem>(`/api/v1/examination/allocations/runs/${run.id}`);
        if (st.status === 'COMPLETED' || st.status === 'FAILED') {
          if (st.status === 'COMPLETED') {
            toast.showSuccess(
              `Allocation completed: ${st.allocatedCount} allocated, ${st.unallocatedCount} pending/unallocated.`,
            );
          } else {
            setError('Seat allocation run failed.');
          }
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
    setBusy(true);
    try {
      const res = await apiJson<{
        queuedCount: number;
        noAllocations?: boolean;
        message?: string;
      }>('/api/v1/examination/admit-cards/generate', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConfirmGenOpen(false);
      if (res.noAllocations) {
        setError(res.message ?? 'No active seat allocations exist yet.');
      } else {
        toast.showSuccess(
          res.queuedCount > 0
            ? `Queued ${res.queuedCount} admit card PDF generation job(s).`
            : res.message ?? 'All active seat allocations already have admit cards.',
        );
      }
      await loadCore();
      await loadAdmitCards();
      await loadAllocations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admit card generation failed');
    } finally {
      setBusy(false);
      setConfirmGenOpen(false);
    }
  }

  async function handleGenerateTargetedCards(
    applicationIds: string[],
    options?: { regenerateIfIssued?: boolean },
  ) {
    if (applicationIds.length === 0) return;
    setError('');
    setBusy(true);
    try {
      const res = await apiJson<{
        queuedCount: number;
        skippedAlreadyIssuedCount: number;
        message: string;
      }>('/api/v1/examination/admit-cards/generate-targeted', {
        method: 'POST',
        body: JSON.stringify({
          applicationIds,
          regenerateIfIssued: Boolean(options?.regenerateIfIssued),
        }),
      });
      setSelectedAppIds((prev) => prev.filter((id) => !applicationIds.includes(id)));
      if (res.queuedCount > 0) {
        toast.showSuccess(res.message);
      } else {
        toast.showInfo(res.message);
      }
      await loadCore();
      await loadAllocations();
      if (tab === 'admit-cards') await loadAdmitCards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Targeted admit card generation failed');
    } finally {
      setBusy(false);
    }
  }

  function toggleSelectAppId(appId: string) {
    setSelectedAppIds((prev) =>
      prev.includes(appId) ? prev.filter((id) => id !== appId) : [...prev, appId],
    );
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

  const confirmedCount = appSummary?.confirmedApplications ?? 0;
  const activeCentresCount = examOverview?.activeCentres ?? examOverview?.totalCentres ?? 0;
  const cancelledCentresCount = examOverview?.cancelledCentres ?? 0;
  const capacityShortfall =
    (examOverview?.eligiblePending ?? 0) > (examOverview?.availableSeatCapacity ?? 0);

  const isRefreshing = coreLoading || tableLoading;

  const headerActions = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <InlineRefreshBadge active={hasLoadedCore && isRefreshing} label="Updating..." />
      <LoadingButton
        type="button"
        className="ph-btn ph-btn-sm"
        busy={isRefreshing}
        pendingLabel="Refreshing..."
        onClick={() => {
          void loadCore();
          if (tab === 'allocation') void loadAllocations();
          if (tab === 'admit-cards') void loadAdmitCards();
          if (tab === 'payments') void loadPayments();
          if (tab === 'notifications') void loadNotifications();
        }}
      >
        <RefreshCw size={14} /> Refresh
      </LoadingButton>
    </div>
  );

  return (
    <ProtectedWorkspace
      title={TAB_TITLES[tab]}
      headerActions={headerActions}
      allowedRoles={['CONTROLLER']}
      portalName="Examination Controller Console"
    >
      {error && <AlertBanner tone="error">{error}</AlertBanner>}

      {tab === 'overview' && (
        <>
          {!hasLoadedCore && coreLoading ? (
            <SkeletonStatGrid count={4} />
          ) : (
            <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
              <StatCard
                label="Confirmed Applications"
                value={confirmedCount}
                hint={`Portal/Demo: ${appSummary?.portalConfirmedApplications ?? 0} · Test Cohort: ${appSummary?.syntheticConfirmedApplications ?? 0}`}
              />
              <StatCard
                label="Pending Payments"
                value={appSummary?.paymentPendingApplications ?? 0}
                hint={`Awaiting gateway verification: ${appSummary?.pendingGatewayIntents ?? 0}`}
              />
              <StatCard
                label="Active Exam Centres"
                value={activeCentresCount}
                hint={`${cancelledCentresCount} cancelled · ${examOverview?.availableSeatCapacity ?? 0} / ${examOverview?.totalSeatCapacity ?? 0} seats free`}
              />
              <StatCard
                label="Admit Cards Issued"
                value={examOverview?.admitCardsIssued ?? 0}
                hint={`Queued: ${examOverview?.admitCardsQueuedPending ?? 0} · Not Queued: ${examOverview?.admitCardsAwaitingQueue ?? 0}`}
              />
            </div>
          )}

          {capacityShortfall && (
            <AlertBanner tone="warning" title="Seat Capacity Shortfall">
              <strong>{examOverview?.eligiblePending}</strong> applicants await seat assignment while{' '}
              <strong>{examOverview?.availableSeatCapacity}</strong> seats remain available across active centres. Provision additional centres or shifts under{' '}
              <Link to="/controller?tab=centres" style={{ fontWeight: 600 }}>Centres &amp; Shifts</Link>.
            </AlertBanner>
          )}

          {(examOverview?.admitCardsFailed ?? 0) > 0 && (
            <AlertBanner tone="warning" title="Admit Card Issuance Attention Needed">
              {examOverview?.admitCardsFailed} admit card record(s) require review or reissue under{' '}
              <Link to="/controller?tab=admit-cards" style={{ fontWeight: 600 }}>Admit Cards</Link>.
            </AlertBanner>
          )}

          <div className="ph-grid ph-grid-2">
            <section className="ph-card">
              <h2 className="ph-h2">Cohort Breakdown &amp; Seat Readiness</h2>
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <tbody>
                    <tr><th>Portal / Registered Candidates (App Service)</th><td>{appSummary?.portalCandidates ?? 0} ({appSummary?.portalConfirmedApplications ?? 0} confirmed)</td></tr>
                    <tr><th>Test Cohort Accounts (App Service)</th><td>{appSummary?.syntheticCandidates ?? 0} ({appSummary?.syntheticConfirmedApplications ?? 0} confirmed)</td></tr>
                    <tr><th>Examination Pool Eligible (Exam Service)</th><td><strong>{examOverview?.eligibleTotal ?? 0}</strong> (Portal: {examOverview?.portalEligibleCount ?? 0} · Seeded Cohort: {examOverview?.testSeededEligibleCount ?? 0})</td></tr>
                    <tr><th>Allocated / Pending / Unallocated</th><td>{examOverview?.allocatedCount ?? 0} / {examOverview?.eligiblePending ?? 0} / {examOverview?.unallocatedCount ?? 0}</td></tr>
                    <tr><th>Admit Cards (Issued / Pending Queue)</th><td>{examOverview?.admitCardsIssued ?? 0} / {examOverview?.admitCardsPending ?? 0}</td></tr>
                    <tr><th>Active Ground-Floor / Scribe Seats</th><td>{examOverview?.groundFloorCapacity ?? 0} / {examOverview?.scribeCapacity ?? 0}</td></tr>
                  </tbody>
                </table>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.9rem' }}>
                <Link to="/controller?tab=allocation" className="ph-btn ph-btn-sm ph-btn-primary">
                  Manage Seat Allocation <ArrowRight size={14} />
                </Link>
                <Link to="/controller?tab=admit-cards" className="ph-btn ph-btn-sm">
                  Admit Card Issuance <ArrowRight size={14} />
                </Link>
              </div>
            </section>

            <section className="ph-card">
              <h2 className="ph-h2">Background Processing Jobs</h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', fontSize: '0.88rem' }}>
                {examOverview?.latestAllocationRun ? (
                  <JobStatusBanner
                    title="Latest Seat Allocation Run"
                    status={examOverview.latestAllocationRun.status}
                    processed={examOverview.latestAllocationRun.allocatedCount}
                    total={examOverview.latestAllocationRun.allocatedCount + examOverview.latestAllocationRun.unallocatedCount}
                    subtitle={`Duration: ${examOverview.latestAllocationRun.durationMs ?? 0}ms`}
                  />
                ) : (
                  <div className="ph-panel-beige" style={{ marginBottom: 0 }}>No allocation runs executed yet.</div>
                )}
                {examOverview?.latestAdmitCardBatch ? (
                  <JobStatusBanner
                    title="Latest Admit Card Batch"
                    status={examOverview.latestAdmitCardBatch.status}
                    processed={examOverview.latestAdmitCardBatch.issuedCount}
                    total={examOverview.latestAdmitCardBatch.totalCards}
                    subtitle={`${examOverview.latestAdmitCardBatch.totalCards} cards in batch`}
                  />
                ) : (
                  <div className="ph-panel-beige" style={{ marginBottom: 0 }}>No admit card batches queued yet.</div>
                )}
                {(appSummary?.pendingGatewayIntents ?? 0) > 0 && (
                  <div className="ph-panel-beige" style={{ marginBottom: 0 }}>
                    <strong>Pending Fee Verifications:</strong> {appSummary?.pendingGatewayIntents}{' '}
                    transaction(s) awaiting reconciliation in{' '}
                    <Link to="/controller?tab=payments" style={{ fontWeight: 600 }}>Payment Ledger</Link>.
                  </div>
                )}
              </div>
            </section>
          </div>
        </>
      )}

      {tab === 'centres' && (
        <>
          <form className="ph-card" onSubmit={(e) => void handleCreateCentre(e)}>
            <h2 className="ph-h2">Provision Examination Centre &amp; Shifts</h2>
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
                        <span className="ph-label">Scribe Seats</span>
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
              <LoadingButton
                type="submit"
                className="ph-btn ph-btn-primary"
                busy={busy}
                pendingLabel="Provisioning..."
              >
                Provision Examination Centre
              </LoadingButton>
            </div>
          </form>

          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
              <h2 className="ph-h2" style={{ margin: 0 }}>Configured Centres ({filteredCentres.length})</h2>
              <input className="ph-input" style={{ maxWidth: 260 }} value={centreSearch} onChange={(e) => setCentreSearch(e.target.value)} placeholder="Filter code, name, or district..." />
            </div>
            {filteredCentres.length === 0 ? (
              <EmptyState title="No Matching Centres" description="Provision an examination centre above or clear the search filter." />
            ) : (
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th>Centre Name</th>
                      <th>District</th>
                      <th>Status</th>
                      <th>Shift Schedule &amp; Capacity</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCentres.map((c) => {
                      const isCancelled = c.active === false || c.status === 'CANCELLED';
                      return (
                        <tr key={c.id} style={isCancelled ? { opacity: 0.78 } : undefined}>
                          <td className="ph-mono">{c.code}</td>
                          <td>
                            <div>{c.name}</div>
                            {isCancelled && c.cancellationReason && (
                              <div style={{ fontSize: '0.75rem', color: 'var(--color-error)' }}>
                                {c.cancellationReason}
                              </div>
                            )}
                          </td>
                          <td className="ph-mono">{c.districtCode}</td>
                          <td>
                            <StatusBadge tone={isCancelled ? 'error' : 'success'}>
                              {isCancelled ? 'CANCELLED' : 'ACTIVE'}
                            </StatusBadge>
                          </td>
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
                              disabled={busy || isCancelled}
                              title={isCancelled ? 'This centre is already cancelled and excluded from allocation' : 'Cancel centre and reallocate affected candidates'}
                              onClick={() => setCancelTargetCode(c.code)}
                            >
                              <Ban size={13} /> {isCancelled ? 'Cancelled' : 'Cancel Centre'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {cancellations.length > 0 && (
            <section className="ph-card">
              <h2 className="ph-h2">Centre Cancellation &amp; Reallocation History</h2>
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
          {capacityShortfall && (
            <AlertBanner tone="warning" title="Insufficient Remaining Capacity">
              {examOverview?.eligiblePending} applicants await seats while {examOverview?.availableSeatCapacity} seats remain available. Some applicants may remain pending until additional capacity is provisioned.
            </AlertBanner>
          )}

          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <div>
                <h2 className="ph-h2" style={{ margin: 0 }}>Run Deterministic Seat Allocation</h2>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                  Awaiting assignment: {examOverview?.eligiblePending ?? 0} | Allocated: {examOverview?.allocatedCount ?? 0} | Unallocated: {examOverview?.unallocatedCount ?? 0}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem' }}>
                  <input type="checkbox" checked={incrementalAlloc} onChange={(e) => setIncrementalAlloc(e.target.checked)} />
                  Incremental (preserve existing seats)
                </label>
                <LoadingButton
                  type="button"
                  className="ph-btn ph-btn-primary"
                  busy={busy}
                  pendingLabel="Starting Allocation..."
                  onClick={() => setConfirmAllocOpen(true)}
                >
                  Initiate Allocation Run
                </LoadingButton>
              </div>
            </div>

            {runs.length > 0 && (
              <>
                <h3 className="ph-h3" style={{ marginTop: '1rem' }}>Allocation Run History</h3>
                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <thead>
                      <tr>
                        <th>Started (IST)</th>
                        <th>Status</th>
                        <th>Allocated / Total</th>
                        <th>Unallocated</th>
                        <th>Duration</th>
                        <th>Run Checksum</th>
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
              </>
            )}
          </section>

          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <h2 className="ph-h2" style={{ margin: 0 }}>Allocated Candidate Records ({allocTotal})</h2>
                <InlineRefreshBadge active={allocItems.length > 0 && tableLoading} />
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                {selectedAppIds.length > 0 && (
                  <LoadingButton
                    type="button"
                    className="ph-btn ph-btn-primary ph-btn-sm"
                    busy={busy}
                    pendingLabel="Queueing Cards..."
                    onClick={() => void handleGenerateTargetedCards(selectedAppIds)}
                  >
                    <FileCheck2 size={14} /> Generate Selected Cards ({selectedAppIds.length})
                  </LoadingButton>
                )}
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
                  style={{ width: 250 }}
                  value={allocSearch}
                  onChange={(e) => {
                    setAllocSearch(e.target.value);
                    setAllocPage(1);
                  }}
                  placeholder="Search app #, roll #, or centre..."
                />
              </div>
            </div>
            {allocItems.length === 0 && tableLoading ? (
              <SkeletonTable rows={6} cols={8} label="Loading seat allocations..." />
            ) : allocItems.length === 0 ? (
              <EmptyState title="No Allocated Candidates Found" description="Run seat allocation above or clear your current search filters." />
            ) : (
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all visible allocations"
                          checked={
                            allocItems.length > 0 &&
                            allocItems.every((item) => selectedAppIds.includes(item.applicationId))
                          }
                          onChange={(e) => {
                            const visibleIds = allocItems.map((i) => i.applicationId);
                            if (e.target.checked) {
                              setSelectedAppIds((prev) => [...new Set([...prev, ...visibleIds])]);
                            } else {
                              setSelectedAppIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
                            }
                          }}
                        />
                      </th>
                      <th>Roll Number</th>
                      <th>Application #</th>
                      <th>Centre / District</th>
                      <th>Shift / Seat</th>
                      <th>Seat Capability</th>
                      <th>Admit Card</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allocItems.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${a.rollNumber}`}
                            checked={selectedAppIds.includes(a.applicationId)}
                            onChange={() => toggleSelectAppId(a.applicationId)}
                          />
                        </td>
                        <td className="ph-mono">{a.rollNumber}</td>
                        <td className="ph-mono">{a.applicationNumber ?? '—'}</td>
                        <td className="ph-mono">{a.centreShift.centre.code} ({a.centreShift.centre.districtCode})</td>
                        <td>{a.centreShift.shiftCode} · #{a.seatNumber} (P{a.matchedPreference})</td>
                        <td>
                          <StatusBadge tone={a.allocatedGroundFloor || a.allocatedScribe ? 'info' : 'neutral'}>
                            {formatSeatCapability(a)}
                          </StatusBadge>
                        </td>
                        <td>
                          <StatusBadge
                            tone={
                              a.admitCardStatus === 'ISSUED'
                                ? 'success'
                                : a.admitCardStatus === 'PENDING'
                                  ? 'warning'
                                  : 'neutral'
                            }
                          >
                            {a.admitCardStatus === 'NOT_GENERATED'
                              ? 'Not Issued'
                              : `${a.admitCardStatus} (v${a.admitCardVersion ?? 1})`}
                          </StatusBadge>
                        </td>
                        <td>
                          <LoadingButton
                            type="button"
                            className="ph-btn ph-btn-sm"
                            busy={busy}
                            disabled={a.status !== 'ACTIVE' || a.admitCardStatus === 'PENDING'}
                            pendingLabel="Queueing..."
                            onClick={() =>
                              void handleGenerateTargetedCards([a.applicationId], {
                                regenerateIfIssued: a.admitCardStatus === 'ISSUED',
                              })
                            }
                          >
                            <FileCheck2 size={13} />{' '}
                            {a.admitCardStatus === 'ISSUED' ? 'Regenerate' : 'Generate Card'}
                          </LoadingButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationBar page={allocPage} limit={15} totalCount={allocTotal} onPageChange={setAllocPage} />
          </section>
        </>
      )}

      {tab === 'admit-cards' && (
        <>
          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <div>
                <h2 className="ph-h2" style={{ margin: 0 }}>Bulk &amp; Targeted Admit Card Generation</h2>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                  Issued: {examOverview?.admitCardsIssued ?? 0} | Queued Pending: {examOverview?.admitCardsQueuedPending ?? 0} | Not Yet Queued: {examOverview?.admitCardsAwaitingQueue ?? 0}
                </p>
              </div>
              <LoadingButton
                type="button"
                className="ph-btn ph-btn-primary"
                busy={busy}
                disabled={(examOverview?.allocatedCount ?? 0) === 0}
                pendingLabel="Queueing Batch..."
                onClick={() => setConfirmGenOpen(true)}
              >
                <FileCheck2 size={15} /> Generate Pending Admit Cards
              </LoadingButton>
            </div>

            {(examOverview?.allocatedCount ?? 0) === 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <EmptyState
                  title="No Active Seat Allocations"
                  description="Admit cards can be generated once candidates have active seat assignments."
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
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <h2 className="ph-h2" style={{ margin: 0 }}>Admit Card Records</h2>
                <InlineRefreshBadge active={cardItems.length > 0 && tableLoading} />
              </div>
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
            {cardItems.length === 0 && tableLoading ? (
              <SkeletonTable rows={6} cols={5} label="Loading admit card records..." />
            ) : cardItems.length === 0 ? (
              <EmptyState title="No Admit Card Records" description="Generated candidate admit cards will appear here." />
            ) : (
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
                          <LoadingButton
                            type="button"
                            className="ph-btn ph-btn-sm"
                            busy={busy}
                            pendingLabel="Queueing..."
                            onClick={() => void handlePriorityRegenerateCard(card.applicationId, card.rollNumber)}
                          >
                            <RefreshCw size={13} /> Priority Reissue
                          </LoadingButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationBar page={cardPage} limit={15} totalCount={cardTotal} onPageChange={setCardPage} />
          </section>
        </>
      )}

      {tab === 'payments' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div>
              <h2 className="ph-h2" style={{ margin: 0 }}>
                Fee Payment &amp; Reconciliation Ledger{' '}
                <InlineRefreshBadge active={payItems.length > 0 && tableLoading} />
              </h2>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                Gateway payment attempts, transaction references, and reconciliation status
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
          {payItems.length === 0 && tableLoading ? (
            <SkeletonTable rows={6} cols={7} label="Loading payment ledger..." />
          ) : payItems.length === 0 ? (
            <EmptyState title="No Payment Records Found" description="Candidate examination fee payment attempts will appear here." />
          ) : (
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Application / Candidate</th>
                    <th>Merchant Ref / Key</th>
                    <th>Gateway Txn</th>
                    <th>Status</th>
                    <th>Amount</th>
                    <th>Reconciliation Note</th>
                    <th>Timestamp (IST)</th>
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
                          {pi.status.replace(/_/g, ' ')}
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
            <StatCard label="Unique Recipients" value={notifySummary?.uniqueRecipients ?? 0} hint="Single delivery per event" />
            <StatCard label="SMS Delivered" value={notifySummary?.smsDelivered ?? 0} hint={`Pending receipt: ${notifySummary?.smsSentUnconfirmed ?? 0}`} />
            <StatCard label="SMS Fallback Escalations" value={notifySummary?.smsFailedFallback ?? 0} hint="Auto-routed to WhatsApp" />
            <StatCard label="WhatsApp Delivered" value={notifySummary?.whatsappDelivered ?? 0} hint="Zero duplicate dispatches" />
          </div>

          {notifySummary?.capacityAnalysis && (
            <AlertBanner tone="warning" title="Peak Throughput & Delivery Capacity Advisory">
              At <strong>{notifySummary.capacityAnalysis.configuredSmsRateLimitPerSec} msg/sec</strong> per gateway,
              notifying 900,000 candidates requires <strong>{notifySummary.capacityAnalysis.theoreticalMinHoursAtLimit} hours</strong>{' '}
              (a 30-minute window requires {notifySummary.capacityAnalysis.requiredAggregateThroughputPerSecFor30Min} msg/sec across aggregated providers).{' '}
              {notifySummary.capacityAnalysis.mitigationStrategy}
            </AlertBanner>
          )}

          <section className="ph-card">
            <h2 className="ph-h2">Notification Delivery Log</h2>
            {notifyItems.length === 0 ? (
              <EmptyState title="No Notifications Dispatched" description="Admit card issuance, centre reallocation, and result notifications appear here once triggered." />
            ) : (
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Channel</th>
                      <th>Candidate Ref</th>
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
                            {n.status.replace(/_/g, ' ')}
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
        message="This will cancel the centre, reallocate only its affected candidates into available reserve centres while respecting ground-floor and scribe seats, invalidate old QR codes, reissue affected admit cards, and notify affected candidates."
        confirmLabel="Cancel Centre & Reallocate"
        busy={busy}
        onCancel={() => setCancelTargetCode(null)}
        onConfirm={() => void handleCancelCentre()}
      >
        <label className="ph-field">
          <span className="ph-label">Cancellation Reason</span>
          <input
            className="ph-input"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Reason recorded on audit log"
          />
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmAllocOpen}
        title="Confirm Seat Allocation Run"
        message={
          incrementalAlloc
            ? 'Run incremental seat allocation for eligible unassigned applicants while preserving all existing seat assignments?'
            : 'Run full seat allocation? Existing seat assignments will be recomputed from deterministic application order.'
        }
        confirmLabel="Start Allocation"
        busy={busy}
        onCancel={() => setConfirmAllocOpen(false)}
        onConfirm={() => void handleRunAllocation()}
      />

      <ConfirmDialog
        open={confirmGenOpen}
        title="Confirm Bulk Admit Card Generation"
        message="Queue admit card PDF generation jobs for all allocated candidates without an active admit card?"
        confirmLabel="Queue Generation"
        busy={busy}
        onCancel={() => setConfirmGenOpen(false)}
        onConfirm={() => void handleGenerateAdmitCards()}
      />
    </ProtectedWorkspace>
  );
}
