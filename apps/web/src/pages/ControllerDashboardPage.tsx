import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Building2,
  CreditCard,
  Download,
  FileCheck2,
  GitBranch,
  LayoutDashboard,
  QrCode,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { apiJson, formatIst } from '../lib/api';
import { PortalLayout } from '../components/PortalLayout';
import {
  AlertBanner,
  ConfirmDialog,
  EmptyState,
  LoadingState,
  PaginationBar,
  RoleAccessGate,
  StatCard,
  StatusBadge,
} from '../components/UiPrimitives';

type Tab = 'overview' | 'centres' | 'allocation' | 'admit-cards';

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
  allocationRound: number;
  preferenceRankUsed: number;
  allocatedGroundFloor: boolean;
  allocatedScribe: boolean;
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

export function ControllerDashboardPage() {
  const { user, loading } = useAuth();
  const [tab, setTab] = useState<Tab>('overview');
  const [appSummary, setAppSummary] = useState<AppSummary | null>(null);
  const [examOverview, setExamOverview] = useState<ExamOverview | null>(null);
  const [centres, setCentres] = useState<CentreItem[]>([]);
  const [runs, setRuns] = useState<AllocationRunItem[]>([]);
  const [batches, setBatches] = useState<AdmitCardBatch[]>([]);

  // Search & pagination state
  const [centreSearch, setCentreSearch] = useState('');
  const [allocSearch, setAllocSearch] = useState('');
  const [allocPage, setAllocPage] = useState(1);
  const [allocItems, setAllocItems] = useState<AllocationRecord[]>([]);
  const [allocTotal, setAllocTotal] = useState(0);

  const [cardSearch, setCardSearch] = useState('');
  const [cardPage, setCardPage] = useState(1);
  const [cardItems, setCardItems] = useState<AdmitCardRow[]>([]);
  const [cardTotal, setCardTotal] = useState(0);

  // Create centre form
  const [cCode, setCCode] = useState('');
  const [cName, setCName] = useState('');
  const [cDistrict, setCDistrict] = useState('D01');
  const [totalSeats, setTotalSeats] = useState(200);
  const [gfSeats, setGfSeats] = useState(40);
  const [scribeSeats, setScribeSeats] = useState(10);

  // Allocation & Admit Card confirm dialogs
  const [confirmAllocOpen, setConfirmAllocOpen] = useState(false);
  const [incrementalAlloc, setIncrementalAlloc] = useState(true);
  const [confirmGenOpen, setConfirmGenOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const loadCore = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    try {
      const [sum, ov, cList, rList, bList] = await Promise.all([
        apiJson<AppSummary>('/api/v1/applications/summary'),
        apiJson<ExamOverview>('/api/v1/examination/overview'),
        apiJson<{ items: CentreItem[] }>('/api/v1/examination/centres'),
        apiJson<{ items: AllocationRunItem[] }>('/api/v1/examination/allocations/runs'),
        apiJson<{ items: AdmitCardBatch[] }>('/api/v1/examination/admit-cards/batches'),
      ]);
      setAppSummary(sum);
      setExamOverview(ov);
      setCentres(cList.items);
      setRuns(rList.items);
      setBatches(bList.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading controller state');
    }
  }, [user?.role]);

  const loadAllocations = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const data = await apiJson<{ items: AllocationRecord[]; totalCount: number }>(
      `/api/v1/examination/allocations?limit=15&page=${allocPage}&search=${encodeURIComponent(allocSearch)}`,
    );
    setAllocItems(data.items);
    setAllocTotal(data.totalCount);
  }, [user?.role, allocPage, allocSearch]);

  const loadAdmitCards = useCallback(async () => {
    if (user?.role !== 'CONTROLLER') return;
    const data = await apiJson<{ items: AdmitCardRow[]; totalCount: number }>(
      `/api/v1/examination/admit-cards?limit=15&page=${cardPage}&search=${encodeURIComponent(cardSearch)}`,
    );
    setCardItems(data.items);
    setCardTotal(data.totalCount);
  }, [user?.role, cardPage, cardSearch]);

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  useEffect(() => {
    if (tab === 'allocation') void loadAllocations();
  }, [tab, loadAllocations]);

  useEffect(() => {
    if (tab === 'admit-cards') void loadAdmitCards();
  }, [tab, loadAdmitCards]);

  async function handleCreateCentre(e: FormEvent) {
    e.preventDefault();
    setError('');
    setMsg('');
    if (gfSeats > totalSeats || scribeSeats > totalSeats) {
      setError('Ground-floor and scribe seats cannot exceed total shift capacity.');
      return;
    }
    setBusy(true);
    try {
      const created = await apiJson<{ code: string }>('/api/v1/examination/centres', {
        method: 'POST',
        body: JSON.stringify({
          code: cCode.trim().toUpperCase(),
          name: cName.trim(),
          districtCode: cDistrict.trim().toUpperCase(),
          shifts: [
            {
              shiftCode: 'SHIFT_1',
              startsAt: '2026-12-20T09:00:00.000Z',
              totalSeats,
              groundFloorSeats: gfSeats,
              scribeSeats,
            },
            {
              shiftCode: 'SHIFT_2',
              startsAt: '2026-12-20T14:00:00.000Z',
              totalSeats,
              groundFloorSeats: gfSeats,
              scribeSeats,
            },
          ],
        }),
      });
      setMsg(`Exam centre ${created.code} created with SHIFT_1 and SHIFT_2.`);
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
        batchRun: { id: string } | null;
        queuedCount: number;
        noAllocations?: boolean;
        message?: string;
      }>('/api/v1/examination/admit-cards/generate', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConfirmGenOpen(false);
      if (res.noAllocations) {
        setError(res.message ?? 'No active seat allocations exist.');
        return;
      }
      if (res.queuedCount === 0) {
        setMsg(res.message ?? 'No pending admit cards to queue.');
        await loadCore();
        return;
      }
      const batchId = res.batchRun?.id;
      setMsg(`Queued ${res.queuedCount} admit card PDF jobs...`);
      if (batchId) {
        for (let i = 0; i < 25; i += 1) {
          await new Promise((r) => setTimeout(r, 400));
          const b = await apiJson<AdmitCardBatch>(
            `/api/v1/examination/admit-cards/batches/${batchId}`,
          );
          setMsg(`Admit card batch: ${b.issuedCount}/${b.totalCards} issued (${b.pendingCount} pending)`);
          if (b.status === 'COMPLETED') break;
        }
      }
      await loadCore();
      await loadAdmitCards();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admit card generation error');
    } finally {
      setBusy(false);
      setConfirmGenOpen(false);
    }
  }

  if (loading) {
    return (
      <PortalLayout>
        <LoadingState />
      </PortalLayout>
    );
  }

  if (!user || user.role !== 'CONTROLLER') {
    return (
      <PortalLayout>
        <RoleAccessGate
          requiredRoles={['CONTROLLER']}
          currentRole={user?.role}
          portalName="Examination Controller Dashboard"
        />
      </PortalLayout>
    );
  }

  const filteredCentres = centres.filter(
    (c) =>
      !centreSearch.trim() ||
      c.code.toLowerCase().includes(centreSearch.toLowerCase()) ||
      c.name.toLowerCase().includes(centreSearch.toLowerCase()) ||
      c.districtCode.toLowerCase().includes(centreSearch.toLowerCase()),
  );

  return (
    <PortalLayout>
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">Examination Controller Dashboard</h1>
          <p className="ph-subtitle">Centre provisioning, deterministic allocation, and bulk admit card issuance</p>
        </div>
        <button type="button" className="ph-btn" onClick={() => void loadCore()}>
          <RefreshCw size={15} /> Refresh Metrics
        </button>
      </div>

      {error && <AlertBanner tone="error">{error}</AlertBanner>}
      {msg && <AlertBanner tone="success">{msg}</AlertBanner>}

      <div className="ph-portal-layout">
        <aside className="ph-sidebar" aria-label="Controller sections">
          <div className="ph-sidebar-title">Controller Portal</div>
          <button type="button" className={`ph-sidebar-btn${tab === 'overview' ? ' active' : ''}`} onClick={() => setTab('overview')}>
            <LayoutDashboard size={16} /> Overview
          </button>
          <button type="button" className={`ph-sidebar-btn${tab === 'centres' ? ' active' : ''}`} onClick={() => setTab('centres')}>
            <Building2 size={16} /> Centre Management
          </button>
          <button type="button" className={`ph-sidebar-btn${tab === 'allocation' ? ' active' : ''}`} onClick={() => setTab('allocation')}>
            <GitBranch size={16} /> Seat Allocation
          </button>
          <button type="button" className={`ph-sidebar-btn${tab === 'admit-cards' ? ' active' : ''}`} onClick={() => setTab('admit-cards')}>
            <CreditCard size={16} /> Admit Cards
          </button>
        </aside>

        <div>
          {tab === 'overview' && (
            <>
              <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
                <StatCard label="Registered Candidates" value={appSummary?.totalCandidates ?? 0} hint={`Confirmed apps: ${appSummary?.confirmedApplications ?? 0}`} />
                <StatCard label="Pending Payments" value={appSummary?.paymentPendingApplications ?? 0} hint={`Gateway holds: ${appSummary?.pendingGatewayIntents ?? 0}`} />
                <StatCard label="Centres &amp; Seats" value={`${examOverview?.totalCentres ?? 0} / ${examOverview?.totalSeatCapacity ?? 0}`} hint={`Available: ${examOverview?.availableSeatCapacity ?? 0}`} />
                <StatCard label="Admit Cards Issued" value={examOverview?.admitCardsIssued ?? 0} hint={`Pending: ${examOverview?.admitCardsPending ?? 0}`} />
              </div>

              <div className="ph-grid ph-grid-2">
                <section className="ph-card">
                  <h2 className="ph-h2">Allocation Readiness</h2>
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <tbody>
                        <tr><th>Total Eligible Applicants</th><td>{examOverview?.eligibleTotal ?? 0}</td></tr>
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
                <h2 className="ph-h2">Provision Examination Centre (Scenario 2)</h2>
                <div className="ph-grid ph-grid-3">
                  <label className="ph-field">
                    <span className="ph-label">Centre Code</span>
                    <input className="ph-input" value={cCode} onChange={(e) => setCCode(e.target.value)} placeholder="D01-C201" required />
                  </label>
                  <label className="ph-field">
                    <span className="ph-label">Centre Name</span>
                    <input className="ph-input" value={cName} onChange={(e) => setCName(e.target.value)} placeholder="Saptagiri Model School" required />
                  </label>
                  <label className="ph-field">
                    <span className="ph-label">District Code</span>
                    <input className="ph-input" value={cDistrict} onChange={(e) => setCDistrict(e.target.value)} placeholder="D01" required />
                  </label>
                  <label className="ph-field">
                    <span className="ph-label">Total Seats / Shift</span>
                    <input className="ph-input" type="number" min={1} max={5000} value={totalSeats} onChange={(e) => setTotalSeats(Number(e.target.value))} />
                  </label>
                  <label className="ph-field">
                    <span className="ph-label">Ground-Floor Seats</span>
                    <input className="ph-input" type="number" min={0} value={gfSeats} onChange={(e) => setGfSeats(Number(e.target.value))} />
                  </label>
                  <label className="ph-field">
                    <span className="ph-label">Scribe Seats</span>
                    <input className="ph-input" type="number" min={0} value={scribeSeats} onChange={(e) => setScribeSeats(Number(e.target.value))} />
                  </label>
                </div>
                <div style={{ marginTop: '0.85rem' }}>
                  <button type="submit" className="ph-btn ph-btn-primary" disabled={busy}>Create Centre with SHIFT_1 &amp; SHIFT_2</button>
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
                          <th>Shift Utilisation</th>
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
                                <div key={s.id} style={{ fontSize: '0.8rem' }}>
                                  <strong>{s.shiftCode}</strong>: {s.allocatedCount}/{s.totalSeats} seats (GF {s.allocatedGroundFloor}/{s.groundFloorSeats}, Scribe {s.allocatedScribe}/{s.scribeSeats})
                                </div>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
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
                        <th>Started / Created</th>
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
                  <h2 className="ph-h2" style={{ margin: 0 }}>Allocated Candidate Records</h2>
                  <input
                    className="ph-input"
                    style={{ maxWidth: 260 }}
                    value={allocSearch}
                    onChange={(e) => { setAllocSearch(e.target.value); setAllocPage(1); }}
                    placeholder="Search roll number or centre..."
                  />
                </div>
                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <thead>
                      <tr>
                        <th>Roll Number</th>
                        <th>Centre / District</th>
                        <th>Shift</th>
                        <th>Seat</th>
                        <th>Pref Used</th>
                        <th>Accessibility</th>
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
                          <td>Pref #{a.preferenceRankUsed}</td>
                          <td>{a.allocatedGroundFloor ? 'GF ' : ''}{a.allocatedScribe ? 'Scribe' : (!a.allocatedGroundFloor ? 'Standard' : '')}</td>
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
                    onChange={(e) => { setCardSearch(e.target.value); setCardPage(1); }}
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
                        <th>Issued At</th>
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
        </div>
      </div>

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
    </PortalLayout>
  );
}
