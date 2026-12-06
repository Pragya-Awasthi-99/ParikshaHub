import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  Upload,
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
  EmptyState,
  PaginationBar,
  StatCard,
  StatusBadge,
} from '../components/UiPrimitives';

type ScanTab = 'overview' | 'ingestion' | 'batches' | 'sheets' | 'simulator';

interface CentreItem {
  id: string;
  code: string;
  name: string;
  districtCode: string;
  shifts: Array<{ shiftCode: string }>;
}

interface BatchSessionView {
  id: string;
  hubCode: string;
  batchKey: string;
  examScope: string;
  centreCode: string;
  shiftCode: string;
  expectedCount: number;
  status: string;
  effectiveStatus: string;
  duplicateBatchHits: number;
  receivedCount: number;
  storedCount: number;
  deduplicatedCount: number;
  ingestedCount: number;
  requiresReviewCount?: number;
  corruptCount?: number;
  uploadedRollNumbers: string[];
  createdAt: string;
}

interface AnswerSheetRow {
  id: string;
  rollNumber: string;
  centreCode: string;
  shiftCode: string;
  s3Key: string;
  imageSha256: string;
  ingestionStatus: string;
  duplicateUploadCount: number;
  ingestedAt: string | null;
}

interface EvalOverview {
  totalBatches: number;
  totalSheets: number;
  ingestedSheets: number;
  requiresReviewSheets: number;
  corruptSheets: number;
  uploadedSheets: number;
}

const TAB_TITLES: Record<ScanTab, string> = {
  overview: 'Overview',
  ingestion: 'Sheet Ingestion',
  batches: 'Batch Sessions',
  sheets: 'Answer Sheets',
  simulator: 'Testing Simulator',
};

async function sha256HexFromBytes(bytes: Uint8Array): Promise<string> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const hashBuffer = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function ingestionTone(status: string): 'success' | 'warning' | 'error' | 'info' | 'neutral' {
  if (status === 'INGESTED' || status === 'COMPLETED') return 'success';
  if (status === 'REQUIRES_REVIEW' || status === 'INTERRUPTED' || status === 'UPLOADED') return 'warning';
  if (status === 'CORRUPT' || status === 'FAILED') return 'error';
  if (status === 'DEDUPLICATED_CROSS_BATCH' || status === 'DEDUPLICATED_IN_BATCH') return 'info';
  return 'neutral';
}

function formatStatusLabel(status: string): string {
  if (status === 'REQUIRES_REVIEW') return 'Needs Review';
  return status.replace(/_/g, ' ');
}

export function ScanningHubDashboardPage() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const toast = useToast();

  const rawTab = searchParams.get('tab');
  const tab: ScanTab =
    rawTab === 'ingestion' || rawTab === 'batches' || rawTab === 'sheets' || rawTab === 'simulator'
      ? rawTab
      : 'overview';

  const [centres, setCentres] = useState<CentreItem[]>([]);
  const [selectedCentre, setSelectedCentre] = useState('');
  const [selectedShift, setSelectedShift] = useState('SHIFT_1');

  const [eligibleRolls, setEligibleRolls] = useState<string[]>([]);
  const [rollTotal, setRollTotal] = useState(0);
  const [rollPage, setRollPage] = useState(1);

  const [hubCode, setHubCode] = useState('HUB-SCAN-01');
  const [examScope, setExamScope] = useState('GLOBAL');
  const [batchKey, setBatchKey] = useState(`BATCH-${new Date().toISOString().slice(0, 10)}-01`);

  // Isolated simulator testing controls
  const [abortAfterSheets, setAbortAfterSheets] = useState('');
  const [useChunkedTransfer, setUseChunkedTransfer] = useState(false);

  const [manualRoll, setManualRoll] = useState('');
  const [manualFileStatus, setManualFileStatus] = useState('');

  const [overview, setOverview] = useState<EvalOverview | null>(null);
  const [batches, setBatches] = useState<BatchSessionView[]>([]);
  const [sheets, setSheets] = useState<AnswerSheetRow[]>([]);
  const [searchRoll, setSearchRoll] = useState('');

  const [busy, setBusy] = useState(false);
  const [loadingData, setLoadingData] = useState(true);
  const [hasLoadedData, setHasLoadedData] = useState(false);
  const [error, setError] = useState('');
  const scanLoader = useAbortableLoader();

  const loadData = useCallback(async () => {
    if (user?.role !== 'SCANNING_OPERATOR') return;
    const { signal, isCurrent } = scanLoader.begin();
    setLoadingData(true);
    try {
      const [cRes, ovRes, bRes, sRes] = await Promise.all([
        apiJson<{ items: CentreItem[] }>('/api/v1/examination/centres', { signal }),
        apiJson<EvalOverview>('/api/v1/evaluation/overview', { signal }),
        apiJson<{ items: BatchSessionView[] }>('/api/v1/evaluation/batches', { signal }),
        apiJson<{ items: AnswerSheetRow[] }>(
          `/api/v1/evaluation/sheets?limit=50${selectedCentre ? `&centreCode=${encodeURIComponent(selectedCentre)}` : ''}`,
          { signal },
        ),
      ]);
      if (!isCurrent()) return;
      setCentres(cRes.items);
      if (!selectedCentre && cRes.items[0]) {
        setSelectedCentre(cRes.items[0].code);
      }
      setOverview(ovRes);
      setBatches(bRes.items);
      setSheets(sRes.items);
      setHasLoadedData(true);
    } catch (err) {
      if (!isAbortError(err) && isCurrent()) {
        setError(err instanceof Error ? err.message : 'Failed loading scanning hub state');
      }
    } finally {
      if (isCurrent()) setLoadingData(false);
    }
  }, [user?.role, selectedCentre, scanLoader]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!selectedCentre || user?.role !== 'SCANNING_OPERATOR') return;
    const qs = new URLSearchParams({
      centreCode: selectedCentre,
      shiftCode: selectedShift,
      status: 'ACTIVE',
      limit: '25',
      page: String(rollPage),
    });
    apiJson<{ items: Array<{ rollNumber: string }>; totalCount: number }>(
      `/api/v1/examination/allocations?${qs.toString()}`,
    )
      .then((res) => {
        const rolls = res.items.map((a) => a.rollNumber);
        setEligibleRolls(rolls);
        setRollTotal(res.totalCount);
        setManualRoll((prev) => (prev && rolls.includes(prev) ? prev : (rolls[0] ?? '')));
      })
      .catch(() => {
        setEligibleRolls([]);
        setRollTotal(0);
        setManualRoll('');
      });
  }, [user?.role, selectedCentre, selectedShift, rollPage]);

  async function runSimulatorBatch(options: {
    targetHub: string;
    targetBatchKey: string;
    abortCount: number | null;
  }) {
    if (!selectedCentre) {
      setError('Select an examination centre first.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/simulators/scanning-hub/upload-batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          hubCode: options.targetHub,
          batchKey: options.targetBatchKey,
          examScope,
          centreCode: selectedCentre,
          shiftCode: selectedShift,
          useChunkedTransfer,
          abortAfterSheets: options.abortCount,
        }),
      });
      const data = (await res.json()) as {
        status?: string;
        interruptedReason?: string;
        error?: string;
        uploadedRollNumbers?: string[];
        skippedRollNumbers?: string[];
        deduplicatedRollNumbers?: string[];
        remainingRollNumbers?: string[];
        duplicateOfBatchId?: string | null;
      };
      if (res.status === 503 && data.status === 'INTERRUPTED') {
        toast.showWarning(
          `Batch paused (${data.interruptedReason}): uploaded ${data.uploadedRollNumbers?.length ?? 0}, remaining ${data.remainingRollNumbers?.length ?? 0}. Use Resume Interrupted Batch to continue.`,
        );
      } else if (!res.ok) {
        setError(data.error ?? `Upload failed with HTTP ${res.status}`);
      } else {
        toast.showSuccess(
          `Batch ${options.targetBatchKey} completed: ${data.uploadedRollNumbers?.length ?? 0} uploaded, ${data.skippedRollNumbers?.length ?? 0} resumed/skipped, ${data.deduplicatedRollNumbers?.length ?? 0} duplicate-safe.`,
        );
      }
      await new Promise((r) => setTimeout(r, 400));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch upload error');
    } finally {
      setBusy(false);
    }
  }

  async function handleManualSheetUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !manualRoll) return;
    setError('');
    setManualFileStatus(`Uploading ${file.name}...`);
    setBusy(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const sha256 = await sha256HexFromBytes(buf);
      let binary = '';
      for (let i = 0; i < buf.length; i += 1) binary += String.fromCharCode(buf[i]!);
      const b64 = btoa(binary);

      const mBatchKey = `MANUAL-${selectedCentre}-${Date.now().toString(36).toUpperCase()}`;
      const init = await apiJson<{ session: { id: string } }>('/api/v1/evaluation/batches/init', {
        method: 'POST',
        body: JSON.stringify({
          hubCode,
          batchKey: mBatchKey,
          examScope,
          centreCode: selectedCentre,
          shiftCode: selectedShift,
          expectedCount: 1,
        }),
      });
      const up = await apiJson<{ deduplicated: boolean; outcome: string }>(
        `/api/v1/evaluation/batches/${init.session.id}/sheets`,
        {
          method: 'POST',
          body: JSON.stringify({
            rollNumber: manualRoll,
            sequenceNo: 1,
            imageSha256: sha256,
            imageBase64: b64,
          }),
        },
      );
      await apiJson(`/api/v1/evaluation/batches/${init.session.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({}),
      });

      setManualFileStatus(`Uploaded answer sheet for ${manualRoll} (${up.outcome}).`);
      toast.showSuccess(`Answer sheet uploaded for ${manualRoll}.`);
      await new Promise((r) => setTimeout(r, 400));
      await loadData();
    } catch (err) {
      setManualFileStatus('');
      setError(err instanceof Error ? err.message : 'Answer sheet upload rejected');
    } finally {
      setBusy(false);
    }
  }

  const filteredSheets = sheets.filter(
    (s) => !searchRoll.trim() || s.rollNumber.toLowerCase().includes(searchRoll.toLowerCase()),
  );

  const headerActions = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <InlineRefreshBadge active={hasLoadedData && loadingData} label="Updating..." />
      <LoadingButton
        type="button"
        className="ph-btn ph-btn-sm"
        busy={loadingData}
        pendingLabel="Refreshing..."
        onClick={() => void loadData()}
      >
        <RefreshCw size={14} /> Refresh
      </LoadingButton>
    </div>
  );

  return (
    <ProtectedWorkspace
      title={TAB_TITLES[tab]}
      headerActions={headerActions}
      allowedRoles={['SCANNING_OPERATOR']}
      portalName="District Scanning Hub"
    >
      {error && <AlertBanner tone="error">{error}</AlertBanner>}

      {tab === 'overview' && (
        <>
          {!hasLoadedData && loadingData ? (
            <SkeletonStatGrid count={4} />
          ) : (
            <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
              <StatCard label="Upload Batches" value={overview?.totalBatches ?? 0} />
              <StatCard label="Ingested Sheets" value={overview?.ingestedSheets ?? 0} hint={`Out of ${overview?.totalSheets ?? 0} stored`} />
              <StatCard label="Needs Review" value={overview?.requiresReviewSheets ?? 0} hint="Unreadable or non-standard scans" />
              <StatCard label="Rejected / Corrupt" value={overview?.corruptSheets ?? 0} />
            </div>
          )}

          {((overview?.requiresReviewSheets ?? 0) > 0 || (overview?.corruptSheets ?? 0) > 0) && (
            <AlertBanner tone="warning" title="Manual Review Required for Quarantined Scans">
              {overview?.requiresReviewSheets ?? 0} sheet(s) flagged as needing review and {overview?.corruptSheets ?? 0} corrupt upload(s) are isolated without interrupting valid batches.
            </AlertBanner>
          )}

          <div className="ph-grid ph-grid-2">
            <section className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '0.75rem' }}>
              <div>
                <h2 className="ph-h2">Scanning Operations</h2>
                <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                  Upload scanned candidate answer sheets by examination centre and shift, inspect batch progress, or audit stored roll records.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <Link to="/scanning-hub?tab=ingestion" className="ph-btn ph-btn-primary ph-btn-sm">
                  Upload Answer Sheets <ArrowRight size={14} />
                </Link>
                <Link to="/scanning-hub?tab=sheets" className="ph-btn ph-btn-sm">
                  View Answer Sheets <ArrowRight size={14} />
                </Link>
              </div>
            </section>

            <section className="ph-card" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
                <h2 className="ph-h2" style={{ margin: 0 }}>Recent Upload Batches</h2>
                <Link to="/scanning-hub?tab=batches" style={{ fontSize: '0.82rem', fontWeight: 600 }}>
                  View All
                </Link>
              </div>
              {batches.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--color-text-muted)' }}>
                  No scanning batches recorded yet. Start by uploading sheets under Sheet Ingestion.
                </p>
              ) : (
                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <thead>
                      <tr>
                        <th>Batch Key</th>
                        <th>Centre / Shift</th>
                        <th>Status</th>
                        <th>Ingested</th>
                      </tr>
                    </thead>
                    <tbody>
                      {batches.slice(0, 5).map((b) => (
                        <tr key={b.id}>
                          <td className="ph-mono">{b.batchKey}</td>
                          <td className="ph-mono">{b.centreCode} / {b.shiftCode}</td>
                          <td><StatusBadge tone={ingestionTone(b.effectiveStatus)}>{formatStatusLabel(b.effectiveStatus)}</StatusBadge></td>
                          <td>{b.ingestedCount} / {b.expectedCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </>
      )}

      {tab === 'ingestion' && (
        <section className="ph-card">
          <h2 className="ph-h2">Upload Candidate Answer Sheets</h2>
          <div className="ph-grid ph-grid-4">
            <label className="ph-field">
              <span className="ph-label">Examination Centre</span>
              <select
                className="ph-select"
                value={selectedCentre}
                onChange={(e) => {
                  setSelectedCentre(e.target.value);
                  setRollPage(1);
                }}
              >
                {centres.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code} ({c.districtCode}) — {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="ph-field">
              <span className="ph-label">Shift</span>
              <select
                className="ph-select"
                value={selectedShift}
                onChange={(e) => {
                  setSelectedShift(e.target.value);
                  setRollPage(1);
                }}
              >
                <option value="SHIFT_1">SHIFT_1</option>
                <option value="SHIFT_2">SHIFT_2</option>
                <option value="SHIFT_3">SHIFT_3</option>
              </select>
            </label>
            <label className="ph-field">
              <span className="ph-label">Hub Code</span>
              <input className="ph-input" value={hubCode} onChange={(e) => setHubCode(e.target.value)} />
            </label>
            <label className="ph-field">
              <span className="ph-label">Evaluation Scope</span>
              <input className="ph-input" value={examScope} onChange={(e) => setExamScope(e.target.value)} />
            </label>
          </div>

          <div className="ph-panel-beige" style={{ marginTop: '1rem' }}>
            <div style={{ marginBottom: '0.35rem' }}>
              <strong>Allocated Roll Numbers ({rollTotal} in {selectedCentre || '—'} / {selectedShift})</strong>
            </div>
            <div className="ph-mono" style={{ fontSize: '0.78rem', maxHeight: 84, overflowY: 'auto' }}>
              {eligibleRolls.length > 0 ? eligibleRolls.join(', ') : 'No active allocations found for the selected centre and shift.'}
            </div>
            <PaginationBar page={rollPage} limit={25} totalCount={rollTotal} onPageChange={setRollPage} />
          </div>

          <div style={{ paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
            <h3 className="ph-h3">Single Sheet Upload (PNG / JPEG)</h3>
            <p style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)', marginTop: 0 }}>
              Select an allocated roll number and attach a scanned OMR image. Unreadable or non-standard scans are isolated for manual review without affecting valid sheets.
            </p>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <select className="ph-select" style={{ maxWidth: 260 }} value={manualRoll} onChange={(e) => setManualRoll(e.target.value)}>
                <option value="">Select roll number...</option>
                {eligibleRolls.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <label className={`ph-btn ph-btn-primary ph-btn-sm${busy || !manualRoll ? ' disabled' : ''}`}>
                <Upload size={14} /> Upload Image File
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  disabled={busy || !manualRoll}
                  onChange={(e) => void handleManualSheetUpload(e)}
                  style={{ display: 'none' }}
                />
              </label>
            </div>
            {manualFileStatus && (
              <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginTop: '0.5rem' }}>{manualFileStatus}</div>
            )}
          </div>
        </section>
      )}

      {tab === 'batches' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 className="ph-h2" style={{ margin: 0 }}>Upload Batch Sessions ({batches.length})</h2>
            <InlineRefreshBadge active={hasLoadedData && loadingData} />
          </div>
          {!hasLoadedData && loadingData ? (
            <SkeletonTable rows={4} cols={6} label="Loading batch sessions..." />
          ) : batches.length === 0 ? (
            <EmptyState title="No Upload Batches Yet" description="Upload candidate sheets under Sheet Ingestion to record a scanning batch." />
          ) : (
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Batch Key / Hub</th>
                    <th>Centre / Shift</th>
                    <th>Status</th>
                    <th>Received / Expected</th>
                    <th>Stored</th>
                    <th>Duplicates Skipped</th>
                    <th>Ingested / Review</th>
                    <th>Created (IST)</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((b) => (
                    <tr key={b.id}>
                      <td>
                        <div className="ph-mono">{b.batchKey}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{b.hubCode} ({b.examScope})</div>
                      </td>
                      <td className="ph-mono">{b.centreCode} / {b.shiftCode}</td>
                      <td><StatusBadge tone={ingestionTone(b.effectiveStatus)}>{formatStatusLabel(b.effectiveStatus)}</StatusBadge></td>
                      <td>{b.receivedCount} / {b.expectedCount}</td>
                      <td>{b.storedCount}</td>
                      <td>{b.deduplicatedCount} sheets ({b.duplicateBatchHits} retries)</td>
                      <td>{b.ingestedCount} ok / {b.requiresReviewCount ?? 0} review</td>
                      <td>{formatIst(b.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'sheets' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <h2 className="ph-h2" style={{ margin: 0 }}>Uploaded Answer Sheets ({filteredSheets.length})</h2>
              <InlineRefreshBadge active={hasLoadedData && loadingData} />
            </div>
            <input className="ph-input" style={{ maxWidth: 260 }} value={searchRoll} onChange={(e) => setSearchRoll(e.target.value)} placeholder="Search roll number..." />
          </div>
          {!hasLoadedData && loadingData ? (
            <SkeletonTable rows={5} cols={6} label="Loading uploaded answer sheets..." />
          ) : filteredSheets.length === 0 ? (
            <EmptyState title="No Answer Sheets Found" description="Answer sheets uploaded for the selected centre appear here once received." />
          ) : (
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Roll Number</th>
                    <th>Centre / Shift</th>
                    <th>Status</th>
                    <th>Duplicate Hits</th>
                    <th>Verification Checksum</th>
                    <th>Ingested At (IST)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSheets.map((s) => (
                    <tr key={s.id}>
                      <td className="ph-mono">{s.rollNumber}</td>
                      <td className="ph-mono">{s.centreCode} / {s.shiftCode}</td>
                      <td><StatusBadge tone={ingestionTone(s.ingestionStatus)}>{formatStatusLabel(s.ingestionStatus)}</StatusBadge></td>
                      <td>{s.duplicateUploadCount}</td>
                      <td className="ph-mono">{s.imageSha256.slice(0, 14)}...</td>
                      <td>{formatIst(s.ingestedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'simulator' && (
        <section className="ph-card" style={{ borderColor: 'var(--color-border-strong)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 className="ph-h2" style={{ margin: 0 }}>Verification &amp; Fault-Injection Simulator</h2>
            <StatusBadge tone="warning">Testing &amp; Verification Only</StatusBadge>
          </div>
          <AlertBanner tone="warning" title="Separated Simulator Controls">
            Generates synthetic OMR batches for allocated candidates in{' '}
            <strong className="ph-mono">{selectedCentre || '—'}</strong> ({selectedShift}, scope{' '}
            <strong className="ph-mono">{examScope}</strong>) to verify network drops, chunked uploads, and duplicate-safe batch resumption.
          </AlertBanner>

          <div className="ph-grid ph-grid-2" style={{ marginBottom: '0.85rem' }}>
            <label className="ph-field">
              <span className="ph-label">Examination Centre</span>
              <select
                className="ph-select"
                value={selectedCentre}
                onChange={(e) => {
                  setSelectedCentre(e.target.value);
                  setRollPage(1);
                }}
              >
                {centres.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code} ({c.districtCode}) — {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="ph-field">
              <span className="ph-label">Shift / Scope</span>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <select
                  className="ph-select"
                  value={selectedShift}
                  onChange={(e) => {
                    setSelectedShift(e.target.value);
                    setRollPage(1);
                  }}
                >
                  <option value="SHIFT_1">SHIFT_1</option>
                  <option value="SHIFT_2">SHIFT_2</option>
                  <option value="SHIFT_3">SHIFT_3</option>
                </select>
                <input className="ph-input" value={examScope} onChange={(e) => setExamScope(e.target.value)} placeholder="Scope" />
              </div>
            </label>
            <label className="ph-field">
              <span className="ph-label">Simulator Batch Key</span>
              <input className="ph-input" value={batchKey} onChange={(e) => setBatchKey(e.target.value)} />
            </label>
            <label className="ph-field">
              <span className="ph-label">Simulate Network Drop After N Sheets</span>
              <input className="ph-input" value={abortAfterSheets} onChange={(e) => setAbortAfterSheets(e.target.value)} placeholder="Leave blank for complete batch" />
            </label>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.85rem' }}>
            <input type="checkbox" checked={useChunkedTransfer} onChange={(e) => setUseChunkedTransfer(e.target.checked)} />
            Enable byte-level chunked staging transfer
          </label>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.95rem' }}>
            <LoadingButton
              type="button"
              className="ph-btn ph-btn-primary"
              busy={busy}
              disabled={rollTotal === 0}
              pendingLabel="Uploading Batch..."
              onClick={() =>
                void runSimulatorBatch({
                  targetHub: hubCode,
                  targetBatchKey: batchKey,
                  abortCount: abortAfterSheets.trim() === '' ? null : Number(abortAfterSheets),
                })
              }
            >
              <ScanLine size={15} /> {abortAfterSheets.trim() ? 'Start & Interrupt Batch' : 'Upload Simulated Batch'}
            </LoadingButton>
            <LoadingButton
              type="button"
              className="ph-btn"
              busy={busy}
              pendingLabel="Resuming..."
              onClick={() =>
                void runSimulatorBatch({
                  targetHub: hubCode,
                  targetBatchKey: batchKey,
                  abortCount: null,
                })
              }
            >
              Resume Interrupted Batch
            </LoadingButton>
            <LoadingButton
              type="button"
              className="ph-btn"
              busy={busy}
              disabled={rollTotal === 0}
              pendingLabel="Submitting Duplicate..."
              onClick={() =>
                void runSimulatorBatch({
                  targetHub: `${hubCode}-DUP`,
                  targetBatchKey: `${batchKey}-DUP-${Date.now().toString().slice(-4)}`,
                  abortCount: null,
                })
              }
            >
              <ShieldAlert size={15} /> Submit Duplicate Batch
            </LoadingButton>
          </div>
        </section>
      )}
    </ProtectedWorkspace>
  );
}
