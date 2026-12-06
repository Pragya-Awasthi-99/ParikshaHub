import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  FileDiff,
  KeyRound,
  RefreshCw,
  Send,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { apiJson, formatIst } from '../lib/api';
import { ProtectedWorkspace } from '../components/ProtectedWorkspace';
import {
  AlertBanner,
  ConfirmDialog,
  EmptyState,
  SectionTabs,
  StatCard,
  StatusBadge,
} from '../components/UiPrimitives';

type EvalTab = 'keys' | 'scoring' | 'comparison' | 'objections' | 'publication';
type Opt = 'A' | 'B' | 'C' | 'D';

interface QuestionDraft {
  questionNo: number;
  correctOptions: Opt[];
  isDropped: boolean;
}

interface AnswerKeyRecord {
  id: string;
  scope: string;
  shiftCode: string;
  version: number;
  stage: 'PROVISIONAL' | 'REVISED';
  revisionReason: string | null;
  questions: QuestionDraft[];
  createdAt: string;
}

interface ScoringJobRecord {
  id: string;
  scope: string;
  shiftCode: string;
  keyVersion: number;
  stage: string;
  status: string;
  scoredSheets: number;
  totalSheets: number;
  completedAt: string | null;
}

interface NormalisationRunRecord {
  id: string;
  scope: string;
  version: number;
  stage: 'PROVISIONAL' | 'REVISED';
  totalSheets: number;
  overallMean: number;
  overallStdDev: number;
  zeroStdDevFallback: boolean;
  createdAt: string;
}

interface MeritPreviewItem {
  meritRank: number;
  rollNumber: string;
  shiftCode: string;
  rawMarks: number;
  normalisedMarks: number;
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  droppedCount: number;
  provenance: {
    s3Key: string;
    imageSha256: string;
    keyVersion: number;
    normalisationVersion: number;
  };
}

interface ScoreDiffResponse {
  rollNumber: string;
  scope: string;
  shiftCode: string;
  fromVersion: {
    keyVersion: number;
    stage: string;
    rawMarks: number;
    normalisedMarks: number | null;
  };
  toVersion: {
    keyVersion: number;
    stage: string;
    rawMarks: number;
    normalisedMarks: number | null;
  };
  rawDelta: number;
  normalisedDelta: number | null;
  changedQuestions: Array<{
    questionNo: number;
    candidateResponse: string;
    oldMarks: number;
    newMarks: number;
    deltaMarks: number;
    reason: string;
  }>;
  provenance: {
    s3Key: string;
    imageSha256: string;
    latestKeyVersion: number;
    latestNormalisationVersion: number | null;
  };
}

interface PublicationRunRecord {
  id: string;
  scope: string;
  normalisationVersion: number;
  stage: string;
  totalCandidates: number;
  overallMean: number;
  overallStdDev: number;
  status: string;
  publishedAt: string | null;
}

interface EvalOverview {
  ingestedSheets: number;
  requiresReviewSheets: number;
  corruptSheets: number;
  uploadedSheets: number;
  totalSheets: number;
}

function defaultQuestions(pattern: 'cycle' | 'allA' = 'cycle'): QuestionDraft[] {
  const opts: Opt[] = ['A', 'B', 'C', 'D'];
  return Array.from({ length: 150 }, (_, idx) => ({
    questionNo: idx + 1,
    correctOptions: [pattern === 'allA' ? 'A' : opts[idx % 4]!],
    isDropped: false,
  }));
}

function questionsEqual(a: QuestionDraft, b: QuestionDraft | undefined): boolean {
  if (!b) return false;
  if (a.isDropped !== b.isDropped) return false;
  if (a.correctOptions.length !== b.correctOptions.length) return false;
  const sA = [...a.correctOptions].sort().join(',');
  const sB = [...b.correctOptions].sort().join(',');
  return sA === sB;
}

export function EvaluationDashboardPage() {
  const { user, loading } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: EvalTab =
    rawTab === 'scoring' ||
    rawTab === 'comparison' ||
    rawTab === 'objections' ||
    rawTab === 'publication'
      ? rawTab
      : 'keys';

  function setTab(next: EvalTab) {
    setSearchParams(next === 'keys' ? {} : { tab: next });
  }

  const [scope, setScope] = useState('GLOBAL');
  const [shiftCode, setShiftCode] = useState('SHIFT_1');

  const [overview, setOverview] = useState<EvalOverview | null>(null);
  const [keys, setKeys] = useState<AnswerKeyRecord[]>([]);
  const [jobs, setJobs] = useState<ScoringJobRecord[]>([]);
  const [normRuns, setNormRuns] = useState<NormalisationRunRecord[]>([]);
  const [publications, setPublications] = useState<PublicationRunRecord[]>([]);
  const [previewItems, setPreviewItems] = useState<MeritPreviewItem[]>([]);
  const [previewSearch, setPreviewSearch] = useState('');

  // 150-Question editor
  const [draftQuestions, setDraftQuestions] = useState<QuestionDraft[]>(() => defaultQuestions('cycle'));
  const [questionFilter, setQuestionFilter] = useState<'all' | 'changed' | 'dropped'>('all');
  const [revisionReason, setRevisionReason] = useState('Incorporated objection review updates');
  const [confirmKeyOpen, setConfirmKeyOpen] = useState(false);

  // Comparison & Publication
  const [diffRoll, setDiffRoll] = useState('');
  const [scoreDiff, setScoreDiff] = useState<ScoreDiffResponse | null>(null);
  const [confirmPublishOpen, setConfirmPublishOpen] = useState(false);
  const [publishAtInput, setPublishAtInput] = useState('');
  const [expectedCohortInput, setExpectedCohortInput] = useState('');

  // Batch A & C: Corrupt sheet alerts & Answer key objections
  const [alerts, setAlerts] = useState<
    Array<{
      id: string;
      severity: string;
      alertType: string;
      rollNumber: string | null;
      message: string;
      acknowledged: boolean;
      createdAt: string;
    }>
  >([]);
  const [objections, setObjections] = useState<
    Array<{
      id: string;
      rollNumber: string;
      shiftCode: string;
      questionNo: number;
      proposedAnswer: string;
      rationale: string;
      status: string;
      paymentStatus: string;
      feeInr: number;
      refundGatewayId: string | null;
      createdAt: string;
    }>
  >([]);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const loadState = useCallback(async () => {
    if (user?.role !== 'EVALUATOR') return;
    try {
      const qScope = encodeURIComponent(scope.trim().toUpperCase() || 'GLOBAL');
      const [ov, ak, sj, nr, pub, al, obj] = await Promise.all([
        apiJson<EvalOverview>(`/api/v1/evaluation/overview?scope=${qScope}`),
        apiJson<{ items: AnswerKeyRecord[] }>(`/api/v1/evaluation/answer-keys?scope=${qScope}`),
        apiJson<{ items: ScoringJobRecord[] }>(`/api/v1/evaluation/scoring-jobs?scope=${qScope}`),
        apiJson<{ items: NormalisationRunRecord[] }>(`/api/v1/evaluation/normalisation/runs?scope=${qScope}`),
        apiJson<{ items: PublicationRunRecord[] }>(`/api/v1/results/publications?scope=${qScope}`),
        apiJson<{ items: typeof alerts }>(`/api/v1/evaluation/alerts?scope=${qScope}`).catch(() => ({
          items: [],
        })),
        apiJson<{ items: typeof objections }>(
          `/api/v1/evaluation/objections?scope=${qScope}&limit=25`,
        ).catch(() => ({ items: [] })),
      ]);
      setOverview(ov);
      setKeys(ak.items);
      setJobs(sj.items);
      setNormRuns(nr.items);
      setPublications(pub.items);
      setAlerts(al.items);
      setObjections(obj.items);

      if (nr.items.length > 0) {
        const preview = await apiJson<{ items: MeritPreviewItem[] }>(
          `/api/v1/evaluation/admin/merit-preview?scope=${qScope}`,
        ).catch(() => ({ items: [] }));
        setPreviewItems(preview.items);
      } else {
        setPreviewItems([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading evaluation workspace');
    }
  }, [user, scope]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const latestShiftKey = keys.find(
    (k) => k.shiftCode === shiftCode && k.scope === (scope.trim().toUpperCase() || 'GLOBAL'),
  );

  // Load latest saved key for selected shift when switching shifts/scopes
  useEffect(() => {
    if (latestShiftKey) {
      setDraftQuestions(
        latestShiftKey.questions.map((q) => ({
          questionNo: q.questionNo,
          correctOptions: [...q.correctOptions],
          isDropped: q.isDropped,
        })),
      );
    } else {
      setDraftQuestions(defaultQuestions('cycle'));
    }
  }, [latestShiftKey?.id]);

  function toggleOption(qNo: number, opt: Opt) {
    setDraftQuestions((prev) =>
      prev.map((q) => {
        if (q.questionNo !== qNo) return q;
        const exists = q.correctOptions.includes(opt);
        const nextOpts = exists
          ? q.correctOptions.filter((o) => o !== opt)
          : [...q.correctOptions, opt];
        if (nextOpts.length === 0 && !q.isDropped) {
          return q; // keep at least 1 option unless dropped
        }
        return { ...q, correctOptions: nextOpts };
      }),
    );
  }

  function toggleDropped(qNo: number) {
    setDraftQuestions((prev) =>
      prev.map((q) => (q.questionNo === qNo ? { ...q, isDropped: !q.isDropped } : q)),
    );
  }

  const changedFromLatest = latestShiftKey
    ? draftQuestions.filter((q) => {
        const prev = latestShiftKey.questions.find((pq) => pq.questionNo === q.questionNo);
        return !questionsEqual(q, prev);
      })
    : [];

  async function handleSubmitAnswerKey() {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      if (!latestShiftKey) {
        const res = await apiJson<{ answerKey: AnswerKeyRecord }>('/api/v1/evaluation/answer-keys', {
          method: 'POST',
          body: JSON.stringify({
            scope: scope.trim().toUpperCase(),
            shiftCode,
            stage: 'PROVISIONAL',
            questions: draftQuestions,
          }),
        });
        setMsg(`Provisional key v${res.answerKey.version} created for ${shiftCode}; background scoring queued.`);
      } else {
        if (changedFromLatest.length === 0) {
          setError('Modify at least one question option or dropped flag to publish a revised version.');
          setConfirmKeyOpen(false);
          return;
        }
        const res = await apiJson<{ answerKey: AnswerKeyRecord }>('/api/v1/evaluation/answer-keys/revise', {
          method: 'POST',
          body: JSON.stringify({
            scope: scope.trim().toUpperCase(),
            shiftCode,
            revisionReason: revisionReason.trim() || 'Revised key published',
            changes: changedFromLatest.map((c) => ({
              questionNo: c.questionNo,
              correctOptions: c.correctOptions,
              isDropped: c.isDropped,
            })),
          }),
        });
        setMsg(`Revised key v${res.answerKey.version} created for ${shiftCode}; re-scoring queued.`);
      }
      setConfirmKeyOpen(false);
      await new Promise((r) => setTimeout(r, 500));
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed submitting answer key');
    } finally {
      setBusy(false);
      setConfirmKeyOpen(false);
    }
  }

  async function handleRunNormalisation() {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const run = await apiJson<NormalisationRunRecord>('/api/v1/evaluation/normalisation/run', {
        method: 'POST',
        body: JSON.stringify({ scope: scope.trim().toUpperCase() }),
      });
      setMsg(
        `Normalisation v${run.version} (${run.stage}) completed: mean=${run.overallMean}, SD=${run.overallStdDev} (${run.totalSheets} sheets).`,
      );
      await new Promise((r) => setTimeout(r, 400));
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Normalisation blocked by completeness validation');
    } finally {
      setBusy(false);
    }
  }

  async function handleLoadScoreDiff(roll: string) {
    if (!roll.trim()) return;
    setError('');
    setDiffRoll(roll.trim());
    try {
      const diff = await apiJson<ScoreDiffResponse>(
        `/api/v1/evaluation/admin/sheets/${encodeURIComponent(roll.trim())}/score-diff`,
      );
      setScoreDiff(diff);
      setTab('comparison');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load candidate score comparison');
    }
  }

  async function handlePublishFinalResults() {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const payload: { scope: string; publishAt?: string; expectedCohortCount?: number } = {
        scope: scope.trim().toUpperCase(),
      };
      if (publishAtInput.trim()) {
        payload.publishAt = new Date(publishAtInput.trim()).toISOString();
      }
      if (expectedCohortInput.trim()) {
        payload.expectedCohortCount = Number(expectedCohortInput.trim());
      }
      const res = await apiJson<PublicationRunRecord>('/api/v1/results/publications/publish', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setConfirmPublishOpen(false);
      setMsg(
        `Results ${res.status === 'SCHEDULED' ? 'scheduled' : 'published'} (Normalisation v${res.normalisationVersion}, status=${res.status}).`,
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Publication blocked by release gate');
    } finally {
      setBusy(false);
      setConfirmPublishOpen(false);
    }
  }

  async function handleAcknowledgeAlert(alertId: string) {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/evaluation/alerts/${alertId}/acknowledge`, { method: 'POST' });
      setMsg('Corrupt sheet operator alert acknowledged.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed acknowledging alert');
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveObjection(objectionId: string, decision: 'UPHELD' | 'REJECTED') {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/evaluation/objections/${objectionId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          resolutionNote:
            decision === 'UPHELD'
              ? 'Upheld by evaluation panel; ₹100 refund queued.'
              : 'Rejected against verified answer key reference.',
        }),
      });
      setMsg(`Objection ${decision.toLowerCase()}.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed resolving objection');
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyUpheldToRevisedKey() {
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const res = await apiJson<{ appliedObjectionCount: number; answerKey: { version: number } }>(
        '/api/v1/evaluation/answer-keys/revise-from-upheld',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: scope.trim().toUpperCase(),
            shiftCode,
            revisionReason: `Applied upheld objections for ${shiftCode}`,
          }),
        },
      );
      setMsg(
        `Applied ${res.appliedObjectionCount} upheld objection(s) into Revised Answer Key v${res.answerKey.version}; re-scoring queued.`,
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed revising answer key from upheld objections');
    } finally {
      setBusy(false);
    }
  }

  const displayedQuestions = draftQuestions.filter((q) => {
    if (questionFilter === 'dropped') return q.isDropped;
    if (questionFilter === 'changed' && latestShiftKey) {
      const prev = latestShiftKey.questions.find((pq) => pq.questionNo === q.questionNo);
      return !questionsEqual(q, prev);
    }
    return true;
  });

  const filteredPreview = previewItems.filter(
    (p) => !previewSearch.trim() || p.rollNumber.toLowerCase().includes(previewSearch.toLowerCase()),
  );

  const latestNorm = normRuns[0] ?? null;
  const latestPub = publications[0] ?? null;
  const lifecycleStage = latestPub?.status === 'PUBLISHED'
    ? 'Published Results'
    : latestPub?.stage === 'REVISED'
      ? 'Ready for Publication'
      : latestNorm
        ? `Normalisation Completed (${latestNorm.stage})`
        : keys.some((k) => k.stage === 'REVISED')
          ? 'Revised Evaluation'
          : keys.length > 0
            ? 'Provisional Evaluation'
            : 'Awaiting Provisional Keys';

  return (
    <ProtectedWorkspace
      title="Evaluation & Normalisation Board"
      allowedRoles={['EVALUATOR']}
      portalName="Evaluation & Normalisation Dashboard"
    >
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">Evaluation &amp; Normalisation Dashboard</h1>
          <p className="ph-subtitle">Versioned 150-question answer keys, background re-scoring, Z-score normalisation &amp; publication gate (Scenario 10)</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="ph-input"
            style={{ width: 140 }}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            aria-label="Examination scope"
            placeholder="Scope (GLOBAL)"
          />
          <button type="button" className="ph-btn" onClick={() => void loadState()}>
            <RefreshCw size={15} /> Refresh
          </button>
        </div>
      </div>

      <SectionTabs<EvalTab>
        activeTab={tab}
        onChange={setTab}
        tabs={[
          { id: 'keys', label: '150-Q Answer Keys', icon: <KeyRound size={15} /> },
          { id: 'scoring', label: 'Scoring & Normalisation', icon: <Award size={15} /> },
          { id: 'comparison', label: 'Marks Comparison', icon: <FileDiff size={15} /> },
          { id: 'objections', label: 'Objections & Alerts', icon: <AlertTriangle size={15} /> },
          { id: 'publication', label: 'Result Publication', icon: <Send size={15} /> },
        ]}
      />

      {error && <AlertBanner tone="error">{error}</AlertBanner>}
      {msg && <AlertBanner tone="success">{msg}</AlertBanner>}

      <div>
          {tab === 'keys' && (
            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                <div>
                  <h2 className="ph-h2" style={{ margin: 0 }}>150-Question Shift Answer Key Editor</h2>
                  <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                    {latestShiftKey
                      ? `Loaded ${shiftCode} v${latestShiftKey.version} (${latestShiftKey.stage}) — ${changedFromLatest.length} question(s) modified for next revision`
                      : `No key published yet for ${scope}/${shiftCode}. Configure all 150 questions to publish Provisional v1.`}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <select className="ph-select" style={{ width: 130 }} value={shiftCode} onChange={(e) => setShiftCode(e.target.value)}>
                    <option value="SHIFT_1">SHIFT_1</option>
                    <option value="SHIFT_2">SHIFT_2</option>
                    <option value="SHIFT_3">SHIFT_3</option>
                  </select>
                  <select className="ph-select" style={{ width: 150 }} value={questionFilter} onChange={(e) => setQuestionFilter(e.target.value as 'all' | 'changed' | 'dropped')}>
                    <option value="all">Show All (150)</option>
                    <option value="changed">Changed ({changedFromLatest.length})</option>
                    <option value="dropped">Dropped ({draftQuestions.filter((q) => q.isDropped).length})</option>
                  </select>
                </div>
              </div>

              <div className="ph-panel-beige" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                {latestShiftKey ? (
                  <label className="ph-field" style={{ flex: 1, minWidth: 240 }}>
                    <span className="ph-label">Revision Reason</span>
                    <input className="ph-input" value={revisionReason} onChange={(e) => setRevisionReason(e.target.value)} />
                  </label>
                ) : (
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <button type="button" className="ph-btn ph-btn-sm" onClick={() => setDraftQuestions(defaultQuestions('cycle'))}>Fill A/B/C/D Pattern</button>
                    <button type="button" className="ph-btn ph-btn-sm" onClick={() => setDraftQuestions(defaultQuestions('allA'))}>Fill All A Baseline</button>
                  </div>
                )}
                <button
                  type="button"
                  className="ph-btn ph-btn-primary"
                  disabled={busy || (Boolean(latestShiftKey) && changedFromLatest.length === 0)}
                  onClick={() => setConfirmKeyOpen(true)}
                >
                  {latestShiftKey ? `Publish Revised Key v${latestShiftKey.version + 1} (${changedFromLatest.length} edits)` : 'Publish Provisional Key v1'}
                </button>
              </div>

              <div className="ph-key-grid">
                {displayedQuestions.map((q) => {
                  const prev = latestShiftKey?.questions.find((pq) => pq.questionNo === q.questionNo);
                  const isChanged = latestShiftKey ? !questionsEqual(q, prev) : false;
                  return (
                    <div
                      key={q.questionNo}
                      className={`ph-key-cell${q.isDropped ? ' dropped' : isChanged ? ' changed' : ''}`}
                    >
                      <strong style={{ minWidth: 34 }}>Q{q.questionNo}</strong>
                      <div style={{ display: 'flex', gap: '0.2rem' }}>
                        {(['A', 'B', 'C', 'D'] as Opt[]).map((opt) => {
                          const selected = q.correctOptions.includes(opt);
                          return (
                            <button
                              key={opt}
                              type="button"
                              disabled={q.isDropped}
                              onClick={() => toggleOption(q.questionNo, opt)}
                              style={{
                                width: 22,
                                height: 22,
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                borderRadius: 3,
                                border: '1px solid var(--color-border-strong)',
                                background: selected ? 'var(--color-navy)' : 'var(--color-surface)',
                                color: selected ? '#FFF' : 'var(--color-text)',
                                cursor: q.isDropped ? 'not-allowed' : 'pointer',
                                opacity: q.isDropped ? 0.45 : 1,
                              }}
                              aria-pressed={selected}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 2, fontSize: '0.72rem' }}>
                        <input
                          type="checkbox"
                          checked={q.isDropped}
                          onChange={() => toggleDropped(q.questionNo)}
                        />
                        Drop
                      </label>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {tab === 'scoring' && (
            <>
              <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
                <StatCard label="Ingested Ready" value={overview?.ingestedSheets ?? 0} hint={`Total in scope: ${overview?.totalSheets ?? 0}`} />
                <StatCard label="Requires Review" value={overview?.requiresReviewSheets ?? 0} hint="Blocks normalisation until resolved" />
                <StatCard label="Scoring Jobs" value={jobs.length} hint={`Completed: ${jobs.filter((j) => j.status === 'COMPLETED').length}`} />
                <StatCard label="Normalisation Runs" value={normRuns.length} hint={latestNorm ? `Latest: v${latestNorm.version} (${latestNorm.stage})` : 'None'} />
              </div>

              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <h2 className="ph-h2" style={{ margin: 0 }}>Background Scoring Jobs &amp; Completeness-Checked Normalisation</h2>
                    <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                      Prevents mixed provisional/revised key versions across shifts (409 guard).
                    </p>
                  </div>
                  <button type="button" className="ph-btn ph-btn-primary" disabled={busy} onClick={() => void handleRunNormalisation()}>
                    Run Completeness &amp; Normalisation
                  </button>
                </div>

                {jobs.length === 0 ? (
                  <EmptyState title="No Scoring Jobs Yet" description="Publish a 150-question provisional key on the Answer Keys tab to trigger background scoring." />
                ) : (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Shift</th>
                          <th>Key Version</th>
                          <th>Stage</th>
                          <th>Progress</th>
                          <th>Status</th>
                          <th>Completed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {jobs.map((j) => (
                          <tr key={j.id}>
                            <td>{j.shiftCode}</td>
                            <td>v{j.keyVersion}</td>
                            <td><StatusBadge tone={j.stage === 'REVISED' ? 'info' : 'neutral'}>{j.stage}</StatusBadge></td>
                            <td>{j.scoredSheets} / {j.totalSheets} sheets</td>
                            <td><StatusBadge tone={j.status === 'COMPLETED' ? 'success' : 'warning'}>{j.status}</StatusBadge></td>
                            <td>{formatIst(j.completedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div>
                    <h2 className="ph-h2" style={{ margin: 0 }}>Administrative Result Preview</h2>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                      Internal Controller/Evaluator preview only — isolated from candidates until publication
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <StatusBadge tone="warning">Unpublished Preview</StatusBadge>
                    <input className="ph-input" style={{ width: 200 }} value={previewSearch} onChange={(e) => setPreviewSearch(e.target.value)} placeholder="Search roll number..." />
                  </div>
                </div>

                {filteredPreview.length === 0 ? (
                  <EmptyState title="No Normalised Preview Available" description="Score ingested sheets and run normalisation to inspect candidate ranks." />
                ) : (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Rank</th>
                          <th>Roll Number</th>
                          <th>Shift</th>
                          <th>Key / Norm Ver</th>
                          <th>Raw Marks</th>
                          <th>Normalised</th>
                          <th>C / W / B / D</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredPreview.map((row) => (
                          <tr key={row.rollNumber}>
                            <td><strong>#{row.meritRank}</strong></td>
                            <td className="ph-mono">{row.rollNumber}</td>
                            <td>{row.shiftCode}</td>
                            <td>v{row.provenance.keyVersion} / v{row.provenance.normalisationVersion}</td>
                            <td>{row.rawMarks}</td>
                            <td><strong>{row.normalisedMarks}</strong></td>
                            <td className="ph-mono">{row.correctCount}/{row.wrongCount}/{row.blankCount}/{row.droppedCount}</td>
                            <td>
                              <button type="button" className="ph-btn ph-btn-sm" onClick={() => void handleLoadScoreDiff(row.rollNumber)}>
                                Inspect Diff
                              </button>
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

          {tab === 'comparison' && (
            <section className="ph-card">
              <h2 className="ph-h2">Marks Comparison &amp; Provenance Audit</h2>
              <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
                <input
                  className="ph-input"
                  style={{ maxWidth: 320 }}
                  value={diffRoll}
                  onChange={(e) => setDiffRoll(e.target.value)}
                  placeholder="Enter candidate roll number..."
                />
                <button type="button" className="ph-btn ph-btn-primary" onClick={() => void handleLoadScoreDiff(diffRoll)}>
                  Load Score Diff
                </button>
              </div>

              {scoreDiff ? (
                <>
                  <div className="ph-grid ph-grid-3" style={{ marginBottom: '1rem' }}>
                    <StatCard
                      label={`Provisional (Key v${scoreDiff.fromVersion.keyVersion})`}
                      value={scoreDiff.fromVersion.rawMarks}
                      hint={`Normalised: ${scoreDiff.fromVersion.normalisedMarks ?? 'N/A'}`}
                    />
                    <StatCard
                      label={`Latest (Key v${scoreDiff.toVersion.keyVersion})`}
                      value={scoreDiff.toVersion.rawMarks}
                      hint={`Normalised: ${scoreDiff.toVersion.normalisedMarks ?? 'N/A'}`}
                    />
                    <StatCard
                      label="Net Delta (Raw / Norm)"
                      value={`${scoreDiff.rawDelta >= 0 ? '+' : ''}${scoreDiff.rawDelta}`}
                      hint={scoreDiff.normalisedDelta !== null ? `Norm delta: ${scoreDiff.normalisedDelta >= 0 ? '+' : ''}${scoreDiff.normalisedDelta}` : 'Norm delta N/A'}
                    />
                  </div>

                  <div className="ph-panel-beige">
                    <strong>Score Provenance (Invariant 5):</strong> Roll <span className="ph-mono">{scoreDiff.rollNumber}</span> ({scoreDiff.shiftCode}) | Sheet Key: <span className="ph-mono">{scoreDiff.provenance.s3Key}</span> | SHA-256: <span className="ph-mono">{scoreDiff.provenance.imageSha256.slice(0, 16)}...</span>
                  </div>

                  {scoreDiff.changedQuestions.length === 0 ? (
                    <AlertBanner tone="info">No question rules or marks changed between compared versions.</AlertBanner>
                  ) : (
                    <div className="ph-table-wrap">
                      <table className="ph-table">
                        <thead>
                          <tr>
                            <th>Question</th>
                            <th>Candidate Mark</th>
                            <th>Old</th>
                            <th>New</th>
                            <th>Delta</th>
                            <th>Explanation</th>
                          </tr>
                        </thead>
                        <tbody>
                          {scoreDiff.changedQuestions.map((cq) => (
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
              ) : (
                <EmptyState title="Select a Roll Number" description="Enter a roll number or click Inspect Diff from the Scoring & Normalisation tab." />
              )}
            </section>
          )}

          {tab === 'objections' && (
            <>
              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <h2 className="ph-h2" style={{ margin: 0 }}>Corrupt OMR Operator Alerts (Scenario 16)</h2>
                    <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                      Corrupted sheets isolated via dead-letter queue without blocking healthy batch ingestion.
                    </p>
                  </div>
                  <StatusBadge tone={alerts.some((a) => !a.acknowledged) ? 'error' : 'success'}>
                    Unacknowledged: {alerts.filter((a) => !a.acknowledged).length}
                  </StatusBadge>
                </div>
                {alerts.length === 0 ? (
                  <EmptyState title="No Corrupt Sheet Alerts" description="Corrupted OMR images or unresolved queue alerts will surface here for operator acknowledgement." />
                ) : (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Roll No</th>
                          <th>Details</th>
                          <th>Status</th>
                          <th>Raised (IST)</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {alerts.map((al) => (
                          <tr key={al.id}>
                            <td className="ph-mono">{al.alertType}</td>
                            <td className="ph-mono">{al.rollNumber ?? '—'}</td>
                            <td style={{ fontSize: '0.82rem' }}>{al.message}</td>
                            <td>
                              <StatusBadge tone={al.acknowledged ? 'success' : 'error'}>
                                {al.acknowledged ? 'ACKNOWLEDGED' : 'PENDING'}
                              </StatusBadge>
                            </td>
                            <td>{formatIst(al.createdAt)}</td>
                            <td>
                              {!al.acknowledged && (
                                <button type="button" className="ph-btn ph-btn-sm" disabled={busy} onClick={() => void handleAcknowledgeAlert(al.id)}>
                                  Acknowledge
                                </button>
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <h2 className="ph-h2" style={{ margin: 0 }}>Answer Key Objections Review (Scenario 9)</h2>
                    <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                      Upholding a paid objection automatically triggers a single ₹100 gateway refund and can be applied into a revised key.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="ph-btn ph-btn-primary ph-btn-sm"
                    disabled={busy || !objections.some((o) => o.status === 'UPHELD')}
                    onClick={() => void handleApplyUpheldToRevisedKey()}
                  >
                    <RefreshCw size={14} /> Apply Upheld ({shiftCode}) to Revised Key
                  </button>
                </div>

                {objections.length === 0 ? (
                  <EmptyState title="No Candidate Objections" description="Submitted answer key objections for the selected scope appear here." />
                ) : (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Roll / Shift</th>
                          <th>Q# / Proposed</th>
                          <th>Rationale</th>
                          <th>Payment</th>
                          <th>Status</th>
                          <th>Decision</th>
                        </tr>
                      </thead>
                      <tbody>
                        {objections.map((o) => (
                          <tr key={o.id}>
                            <td className="ph-mono">
                              {o.rollNumber} ({o.shiftCode})
                            </td>
                            <td>
                              <strong>Q{o.questionNo}</strong> → <span className="ph-mono">{o.proposedAnswer}</span>
                            </td>
                            <td style={{ fontSize: '0.82rem' }}>{o.rationale}</td>
                            <td>
                              <StatusBadge tone={o.paymentStatus === 'REFUNDED' ? 'success' : o.paymentStatus === 'PAID' ? 'info' : 'warning'}>
                                {o.paymentStatus}
                              </StatusBadge>
                            </td>
                            <td>
                              <StatusBadge tone={o.status === 'UPHELD' || o.status === 'APPLIED_TO_KEY' ? 'success' : o.status === 'REJECTED' ? 'error' : 'neutral'}>
                                {o.status}
                              </StatusBadge>
                            </td>
                            <td style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                              {o.status === 'SUBMITTED' && o.paymentStatus === 'PAID' && (
                                <>
                                  <button type="button" className="ph-btn ph-btn-sm ph-btn-primary" disabled={busy} onClick={() => void handleResolveObjection(o.id, 'UPHELD')}>
                                    Uphold
                                  </button>
                                  <button type="button" className="ph-btn ph-btn-sm" disabled={busy} onClick={() => void handleResolveObjection(o.id, 'REJECTED')}>
                                    Reject
                                  </button>
                                </>
                              )}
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

          {tab === 'publication' && (
            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h2 className="ph-h2" style={{ margin: 0 }}>Authorised Result Publication Gate (Invariant 6)</h2>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                    Backend rejects provisional publication (409) and gates candidate access behind `REVISED` completeness and release timestamps.
                  </p>
                </div>
                <StatusBadge tone={latestPub?.status === 'PUBLISHED' ? 'success' : 'warning'}>
                  Stage: {lifecycleStage}
                </StatusBadge>
              </div>

              <div className="ph-panel-beige" style={{ display: 'grid', gap: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <div>
                    <CheckCircle2 size={16} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
                    Current Latest Stage in <span className="ph-mono">{scope}</span>: <strong>{lifecycleStage}</strong>
                  </div>
                  <button
                    type="button"
                    className="ph-btn ph-btn-primary"
                    disabled={busy || publications.length === 0}
                    onClick={() => setConfirmPublishOpen(true)}
                  >
                    <Send size={15} /> {publishAtInput ? 'Schedule Final Publication' : 'Publish Revised Results Now'}
                  </button>
                </div>
                <div className="ph-grid ph-grid-2" style={{ gap: '0.75rem' }}>
                  <label className="ph-field">
                    <span className="ph-label">Scheduled Release Time (Optional — Scenario 12)</span>
                    <input
                      className="ph-input"
                      type="datetime-local"
                      value={publishAtInput}
                      onChange={(e) => setPublishAtInput(e.target.value)}
                    />
                  </label>
                  <label className="ph-field">
                    <span className="ph-label">Expected Cohort Size Check (Optional Completeness Guard)</span>
                    <input
                      className="ph-input"
                      type="number"
                      min={1}
                      placeholder="Leave blank to publish staged cohort"
                      value={expectedCohortInput}
                      onChange={(e) => setExpectedCohortInput(e.target.value)}
                    />
                  </label>
                </div>
              </div>

              <h3 className="ph-h3">Result Service Publication Runs</h3>
              {publications.length === 0 ? (
                <EmptyState title="No Staged Publication Runs" description="Complete scoring and normalisation first; evaluation.scoring.completed projects staged runs into result_db." />
              ) : (
                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <thead>
                      <tr>
                        <th>Scope</th>
                        <th>Norm Version</th>
                        <th>Key Stage</th>
                        <th>Candidates</th>
                        <th>Mean / SD</th>
                        <th>Status</th>
                        <th>Published At</th>
                      </tr>
                    </thead>
                    <tbody>
                      {publications.map((p) => (
                        <tr key={p.id}>
                          <td className="ph-mono">{p.scope}</td>
                          <td>v{p.normalisationVersion}</td>
                          <td><StatusBadge tone={p.stage === 'REVISED' ? 'info' : 'warning'}>{p.stage}</StatusBadge></td>
                          <td>{p.totalCandidates}</td>
                          <td>{p.overallMean} / {p.overallStdDev}</td>
                          <td><StatusBadge tone={p.status === 'PUBLISHED' ? 'success' : 'neutral'}>{p.status}</StatusBadge></td>
                          <td>{formatIst(p.publishedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>

      <ConfirmDialog
        open={confirmKeyOpen}
        title={latestShiftKey ? `Publish Revised Key v${latestShiftKey.version + 1}?` : 'Publish Provisional Key v1?'}
        message={
          latestShiftKey
            ? `Publish ${changedFromLatest.length} question changes for ${scope}/${shiftCode}? Background workers will re-score all ingested sheets without overwriting v1 scores.`
            : `Publish 150-question provisional key v1 for ${scope}/${shiftCode} and trigger scoring?`
        }
        confirmLabel="Confirm & Queue Scoring"
        busy={busy}
        onCancel={() => setConfirmKeyOpen(false)}
        onConfirm={() => void handleSubmitAnswerKey()}
      />

      <ConfirmDialog
        open={confirmPublishOpen}
        title="Confirm Final Result Publication"
        message={`Release final normalised results for scope ${scope} to all candidates? Unpublished provisional stages are rejected automatically by the server.`}
        confirmLabel="Publish Results"
        busy={busy}
        onCancel={() => setConfirmPublishOpen(false)}
        onConfirm={() => void handlePublishFinalResults()}
      />
    </ProtectedWorkspace>
  );
}
