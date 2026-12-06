import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ClipboardCheck,
  FileCheck2,
  FlaskConical,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { apiJson, formatIst } from '../lib/api';
import { PortalLayout } from '../components/PortalLayout';
import {
  AlertBanner,
  EmptyState,
  LoadingState,
  PaginationBar,
  RoleAccessGate,
  SectionTabs,
  StatCard,
  StatusBadge,
} from '../components/UiPrimitives';

type ScanTab = 'ingestion' | 'batches' | 'sheets' | 'simulator';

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

async function sha256HexFromBytes(bytes: Uint8Array): Promise<string> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const hashBuffer = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function ingestionTone(status: string): 'success' | 'warning' | 'error' | 'info' | 'neutral' {
  if (status === 'INGESTED') return 'success';
  if (status === 'REQUIRES_REVIEW' || status === 'INTERRUPTED' || status === 'UPLOADED') return 'warning';
  if (status === 'CORRUPT' || status === 'FAILED') return 'error';
  if (status === 'DEDUPLICATED_CROSS_BATCH' || status === 'DEDUPLICATED_IN_BATCH') return 'info';
  return 'neutral';
}

export function ScanningHubDashboardPage() {
  const { user, loading } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: ScanTab =
    rawTab === 'batches' || rawTab === 'sheets' || rawTab === 'simulator' ? rawTab : 'ingestion';

  function selectTab(next: ScanTab) {
    setSearchParams(next === 'ingestion' ? {} : { tab: next });
  }

  const [centres, setCentres] = useState<CentreItem[]>([]);
  const [selectedCentre, setSelectedCentre] = useState('');
  const [selectedShift, setSelectedShift] = useState('SHIFT_1');

  // Paginated server-side allocation lookup (removes 500-record ceiling)
  const [eligibleRolls, setEligibleRolls] = useState<string[]>([]);
  const [rollTotal, setRollTotal] = useState(0);
  const [rollPage, setRollPage] = useState(1);

  const [hubCode, setHubCode] = useState('HUB-SCAN-01');
  const [examScope, setExamScope] = useState('GLOBAL');
  const [batchKey, setBatchKey] = useState(`BATCH-${new Date().toISOString().slice(0, 10)}-01`);

  // Simulator fault controls (isolated under Simulator tab)
  const [abortAfterSheets, setAbortAfterSheets] = useState('');
  const [useChunkedTransfer, setUseChunkedTransfer] = useState(false);

  // Manual file upload state
  const [manualRoll, setManualRoll] = useState('');
  const [manualFileStatus, setManualFileStatus] = useState('');

  const [overview, setOverview] = useState<EvalOverview | null>(null);
  const [batches, setBatches] = useState<BatchSessionView[]>([]);
  const [sheets, setSheets] = useState<AnswerSheetRow[]>([]);
  const [searchRoll, setSearchRoll] = useState('');

  const [busy, setBusy] = useState(false);
  const [busyMsg, setBusyMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');

  const loadData = useCallback(async () => {
    if (!user || !['SCANNING_OPERATOR', 'CONTROLLER'].includes(user.role)) return;
    try {
      const [cRes, ovRes, bRes, sRes] = await Promise.all([
        apiJson<{ items: CentreItem[] }>('/api/v1/examination/centres'),
        apiJson<EvalOverview>('/api/v1/evaluation/overview'),
        apiJson<{ items: BatchSessionView[] }>('/api/v1/evaluation/batches'),
        apiJson<{ items: AnswerSheetRow[] }>(
          `/api/v1/evaluation/sheets?limit=50${selectedCentre ? `&centreCode=${encodeURIComponent(selectedCentre)}` : ''}`,
        ),
      ]);
      setCentres(cRes.items);
      if (!selectedCentre && cRes.items[0]) {
        setSelectedCentre(cRes.items[0].code);
      }
      setOverview(ovRes);
      setBatches(bRes.items);
      setSheets(sRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading scanning hub state');
    }
  }, [user, selectedCentre]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!selectedCentre) return;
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
  }, [selectedCentre, selectedShift, rollPage]);

  async function runSimulatorBatch(options: {
    targetHub: string;
    targetBatchKey: string;
    abortCount: number | null;
    label: string;
  }) {
    if (!selectedCentre) {
      setStatusMsg('');
      setError('Select an active examination centre first.');
      return;
    }
    setError('');
    setStatusMsg('');
    setBusyMsg(`${options.label}...`);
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
        setStatusMsg(
          `INTERRUPTED (${data.interruptedReason}): uploaded ${data.uploadedRollNumbers?.length ?? 0}, remaining ${data.remainingRollNumbers?.length ?? 0}. Use "Resume Interrupted Batch" to continue without losing progress.`,
        );
      } else if (!res.ok) {
        setStatusMsg('');
        setError(data.error ?? `Upload failed with HTTP ${res.status}`);
      } else {
        setStatusMsg(
          `Batch ${options.targetBatchKey} COMPLETED: uploaded=${data.uploadedRollNumbers?.length ?? 0}, skipped=${data.skippedRollNumbers?.length ?? 0}, duplicate=${data.deduplicatedRollNumbers?.length ?? 0}${data.duplicateOfBatchId ? ` (Duplicate of ${data.duplicateOfBatchId.slice(0, 8)})` : ''}.`,
        );
      }
      await new Promise((r) => setTimeout(r, 450));
      await loadData();
    } catch (err) {
      setStatusMsg('');
      setError(err instanceof Error ? err.message : 'Batch upload error');
    } finally {
      setBusyMsg('');
      setBusy(false);
    }
  }

  async function handleManualSheetUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !manualRoll) return;
    setError('');
    setStatusMsg('');
    setManualFileStatus(`Reading ${file.name}...`);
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

      setManualFileStatus(
        `Uploaded ${manualRoll} (SHA-256 ${sha256.slice(0, 12)}..., outcome: ${up.outcome}). Non-grid PNGs will be marked REQUIRES_REVIEW by worker.`,
      );
      await new Promise((r) => setTimeout(r, 450));
      await loadData();
    } catch (err) {
      setManualFileStatus('');
      setError(err instanceof Error ? err.message : 'Manual sheet upload rejected');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <PortalLayout title="District Scanning Hub">
        <LoadingState />
      </PortalLayout>
    );
  }

  if (!user || !['SCANNING_OPERATOR', 'CONTROLLER'].includes(user.role)) {
    return (
      <PortalLayout title="District Scanning Hub">
        <RoleAccessGate
          requiredRoles={['SCANNING_OPERATOR', 'CONTROLLER']}
          currentRole={user?.role}
          portalName="District Scanning Hub Dashboard"
        />
      </PortalLayout>
    );
  }

  const filteredSheets = sheets.filter(
    (s) => !searchRoll.trim() || s.rollNumber.toLowerCase().includes(searchRoll.toLowerCase()),
  );

  return (
    <PortalLayout title="District Scanning Hub">
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">District Scanning Hub</h1>
          <p className="ph-subtitle">Standard answer-sheet ingestion operations with separated simulator &amp; fault-injection controls</p>
        </div>
        <button type="button" className="ph-btn" onClick={() => void loadData()}>
          <RefreshCw size={15} /> Refresh Queues
        </button>
      </div>

      <SectionTabs<ScanTab>
        activeTab={tab}
        onChange={selectTab}
        tabs={[
          { id: 'ingestion', label: 'Sheet Ingestion', icon: <ScanLine size={15} /> },
          { id: 'batches', label: `Batch History (${batches.length})`, icon: <FileCheck2 size={15} /> },
          { id: 'sheets', label: `Sheet Ledger (${filteredSheets.length})`, icon: <ClipboardCheck size={15} /> },
          { id: 'simulator', label: 'Simulator & Fault Testing', icon: <FlaskConical size={15} /> },
        ]}
      />

      {error && <AlertBanner tone="error">{error}</AlertBanner>}
      {busyMsg && <AlertBanner tone="info">{busyMsg}</AlertBanner>}
      {statusMsg && <AlertBanner tone={statusMsg.startsWith('INTERRUPTED') ? 'warning' : 'success'}>{statusMsg}</AlertBanner>}

      <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
        <StatCard label="Upload Batches" value={overview?.totalBatches ?? 0} />
        <StatCard label="Ingested Sheets" value={overview?.ingestedSheets ?? 0} hint={`Out of ${overview?.totalSheets ?? 0} stored`} />
        <StatCard label="Requires Review" value={overview?.requiresReviewSheets ?? 0} hint="Unsupported/unreadable OMR images" />
        <StatCard label="Rejected / Corrupt" value={overview?.corruptSheets ?? 0} />
      </div>

      {tab === 'ingestion' && (
        <section className="ph-card">
          <h2 className="ph-h2">Normal Scanning Operations — Eligible Candidates &amp; File Upload</h2>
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
              <strong>Eligible Allocated Roll Numbers ({rollTotal} matching {selectedCentre || '—'} / {selectedShift})</strong>
            </div>
            <div className="ph-mono" style={{ fontSize: '0.78rem', maxHeight: 84, overflowY: 'auto' }}>
              {eligibleRolls.length > 0 ? eligibleRolls.join(', ') : 'No active allocations found for selected centre and shift.'}
            </div>
            <PaginationBar page={rollPage} limit={25} totalCount={rollTotal} onPageChange={setRollPage} />
          </div>

          <div style={{ paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
            <h3 className="ph-h3">Manual Scanned Answer Sheet Upload (PNG / JPEG)</h3>
            <p style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)', marginTop: 0 }}>
              Upload a physical scan for an eligible roll number. Non-grid PNGs are quarantined safely as <span className="ph-mono">REQUIRES_REVIEW</span> without synthetic scoring.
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
              <label className="ph-btn ph-btn-primary ph-btn-sm">
                <Upload size={14} /> Upload Image File
                <input type="file" accept="image/png,image/jpeg" onChange={(e) => void handleManualSheetUpload(e)} style={{ display: 'none' }} />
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
          <h2 className="ph-h2">Upload Batch Session History ({batches.length})</h2>
          {batches.length === 0 ? (
            <EmptyState title="No Upload Batches Yet" description="Upload answer sheets via Sheet Ingestion or run a simulated batch in the Simulator tab." />
          ) : (
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Batch Key / Hub</th>
                    <th>Centre / Shift</th>
                    <th>Status</th>
                    <th>Uploaded / Expected</th>
                    <th>Stored</th>
                    <th>Duplicate Hits</th>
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
                      <td><StatusBadge tone={ingestionTone(b.effectiveStatus)}>{b.effectiveStatus}</StatusBadge></td>
                      <td>{b.receivedCount} / {b.expectedCount}</td>
                      <td>{b.storedCount}</td>
                      <td>{b.deduplicatedCount} sheets (batch hits: {b.duplicateBatchHits})</td>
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
            <h2 className="ph-h2" style={{ margin: 0 }}>Answer Sheet Ingestion Ledger ({filteredSheets.length})</h2>
            <input className="ph-input" style={{ maxWidth: 260 }} value={searchRoll} onChange={(e) => setSearchRoll(e.target.value)} placeholder="Search roll number..." />
          </div>
          {filteredSheets.length === 0 ? (
            <EmptyState title="No Answer Sheets Found" description="Upload answer sheets via Sheet Ingestion or the Simulator tab." />
          ) : (
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Roll Number</th>
                    <th>Centre / Shift</th>
                    <th>Status</th>
                    <th>Duplicate Attempts</th>
                    <th>SHA-256 Digest</th>
                    <th>RustFS S3 Key</th>
                    <th>Ingested At (IST)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSheets.map((s) => (
                    <tr key={s.id}>
                      <td className="ph-mono">{s.rollNumber}</td>
                      <td className="ph-mono">{s.centreCode} / {s.shiftCode}</td>
                      <td><StatusBadge tone={ingestionTone(s.ingestionStatus)}>{s.ingestionStatus}</StatusBadge></td>
                      <td>{s.duplicateUploadCount}</td>
                      <td className="ph-mono">{s.imageSha256.slice(0, 14)}...</td>
                      <td className="ph-mono" style={{ fontSize: '0.76rem' }}>{s.s3Key}</td>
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 className="ph-h2" style={{ margin: 0 }}>Simulator &amp; Fault-Injection Controls (Scenario 7 Testing)</h2>
            <StatusBadge tone="warning">Testing &amp; Operations Only</StatusBadge>
          </div>
          <AlertBanner tone="warning" title="Synthetic Batch Simulator">
            Generates deterministic <span className="ph-mono">ParikshaHubOMR=grid-v1</span> PNGs for allocated candidates in <strong className="ph-mono">{selectedCentre || '—'}</strong> ({selectedShift}, scope <strong className="ph-mono">{examScope}</strong>) via server-paginated lookup (<span className="ph-mono">status=ACTIVE</span>) to verify network drops, byte-chunk resumption, and duplicate batch prevention.
          </AlertBanner>

          <div className="ph-grid ph-grid-2">
            <label className="ph-field">
              <span className="ph-label">Idempotent Batch Key</span>
              <input className="ph-input" value={batchKey} onChange={(e) => setBatchKey(e.target.value)} />
            </label>
            <label className="ph-field">
              <span className="ph-label">Simulate Drop After N Sheets</span>
              <input className="ph-input" value={abortAfterSheets} onChange={(e) => setAbortAfterSheets(e.target.value)} placeholder="Leave blank for full batch" />
            </label>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.75rem', fontSize: '0.85rem' }}>
            <input type="checkbox" checked={useChunkedTransfer} onChange={(e) => setUseChunkedTransfer(e.target.checked)} />
            Enable Byte-Level Chunked Staging (PUT /chunks/:index + commit)
          </label>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.95rem' }}>
            <button
              type="button"
              className="ph-btn ph-btn-primary"
              disabled={busy || rollTotal === 0}
              onClick={() =>
                void runSimulatorBatch({
                  targetHub: hubCode,
                  targetBatchKey: batchKey,
                  abortCount: abortAfterSheets.trim() === '' ? null : Number(abortAfterSheets),
                  label: 'Uploading simulated answer sheet batch',
                })
              }
            >
              <ScanLine size={15} /> {abortAfterSheets.trim() ? 'Start & Interrupt Batch' : 'Upload Generated Batch'}
            </button>
            <button
              type="button"
              className="ph-btn"
              disabled={busy}
              onClick={() =>
                void runSimulatorBatch({
                  targetHub: hubCode,
                  targetBatchKey: batchKey,
                  abortCount: null,
                  label: 'Resuming existing batch session',
                })
              }
            >
              Resume Interrupted Batch
            </button>
            <button
              type="button"
              className="ph-btn"
              disabled={busy || rollTotal === 0}
              onClick={() =>
                void runSimulatorBatch({
                  targetHub: `${hubCode}-DUP`,
                  targetBatchKey: `${batchKey}-DUP-${Date.now().toString().slice(-4)}`,
                  abortCount: null,
                  label: 'Submitting duplicate batch from secondary hub',
                })
              }
            >
              <ShieldAlert size={15} /> Submit Duplicate Batch
            </button>
          </div>
        </section>
      )}
    </PortalLayout>
  );
}
