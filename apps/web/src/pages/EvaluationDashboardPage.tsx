import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  MessageSquareWarning,
  RefreshCw,
  Send,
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
  EmptyState,
  SectionTabs,
  StatCard,
  StatusBadge,
} from '../components/UiPrimitives';

type EvalTab = 'overview' | 'keys' | 'scoring' | 'comparison' | 'objections' | 'publication';
type ObjectionsSubTab = 'objections' | 'alerts';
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

const TAB_TITLES: Record<EvalTab, string> = {
  overview: 'Overview',
  keys: 'Answer Keys',
  scoring: 'Scoring & Normalisation',
  comparison: 'Marks Comparison',
  objections: 'Objections & Alerts',
  publication: 'Result Publication',
};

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
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();

  const rawTab = searchParams.get('tab');
  const tab: EvalTab =
    rawTab === 'keys' ||
    rawTab === 'scoring' ||
    rawTab === 'comparison' ||
    rawTab === 'objections' ||
    rawTab === 'publication'
      ? rawTab
      : 'overview';

  const [objSubTab, setObjSubTab] = useState<ObjectionsSubTab>('objections');
  const [scope, setScope] = useState('GLOBAL');
  const [shiftCode, setShiftCode] = useState('SHIFT_1');

  const [overview, setOverview] = useState<EvalOverview | null>(null);
  const [keys, setKeys] = useState<AnswerKeyRecord[]>([]);
  const [jobs, setJobs] = useState<ScoringJobRecord[]>([]);
  const [normRuns, setNormRuns] = useState<NormalisationRunRecord[]>([]);
  const [publications, setPublications] = useState<PublicationRunRecord[]>([]);
  const [previewItems, setPreviewItems] = useState<MeritPreviewItem[]>([]);
  const [previewSearch, setPreviewSearch] = useState('');

  const [draftQuestions, setDraftQuestions] = useState<QuestionDraft[]>(() => defaultQuestions('cycle'));
  const [questionFilter, setQuestionFilter] = useState<'all' | 'changed' | 'dropped'>('all');
  const [revisionReason, setRevisionReason] = useState('Incorporated objection review updates');
  const [confirmKeyOpen, setConfirmKeyOpen] = useState(false);

  const [diffRoll, setDiffRoll] = useState('');
  const [scoreDiff, setScoreDiff] = useState<ScoreDiffResponse | null>(null);
  const [confirmPublishOpen, setConfirmPublishOpen] = useState(false);
  const [publishAtInput, setPublishAtInput] = useState('');
  const [expectedCohortInput, setExpectedCohortInput] = useState('');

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
  const [loadingCore, setLoadingCore] = useState(true);
  const [hasLoadedCore, setHasLoadedCore] = useState(false);
  const [error, setError] = useState('');
  const evalLoader = useAbortableLoader();

  const loadState = useCallback(async () => {
    if (user?.role !== 'EVALUATOR') return;
    const { signal, isCurrent } = evalLoader.begin();
    setLoadingCore(true);
    try {
      const qScope = encodeURIComponent(scope.trim().toUpperCase() || 'GLOBAL');
      const [ov, ak, sj, nr, pub, al, obj] = await Promise.all([
        apiJson<EvalOverview>(`/api/v1/evaluation/overview?scope=${qScope}`, { signal }),
        apiJson<{ items: AnswerKeyRecord[] }>(`/api/v1/evaluation/answer-keys?scope=${qScope}`, { signal }),
        apiJson<{ items: ScoringJobRecord[] }>(`/api/v1/evaluation/scoring-jobs?scope=${qScope}`, { signal }),
        apiJson<{ items: NormalisationRunRecord[] }>(`/api/v1/evaluation/normalisation/runs?scope=${qScope}`, { signal }),
        apiJson<{ items: PublicationRunRecord[] }>(`/api/v1/results/publications?scope=${qScope}`, { signal }),
        apiJson<{ items: typeof alerts }>(`/api/v1/evaluation/alerts?scope=${qScope}`, { signal }).catch((err) => {
          if (isAbortError(err)) throw err;
          return { items: [] };
        }),
        apiJson<{ items: typeof objections }>(
          `/api/v1/evaluation/objections?scope=${qScope}&limit=25`,
          { signal },
        ).catch((err) => {
          if (isAbortError(err)) throw err;
          return { items: [] };
        }),
      ]);
      if (!isCurrent()) return;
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
          { signal },
        ).catch((err) => {
          if (isAbortError(err)) throw err;
          return { items: [] };
        });
        if (!isCurrent()) return;
        setPreviewItems(preview.items);
      } else {
        setPreviewItems([]);
      }
      setHasLoadedCore(true);
    } catch (err) {
      if (!isAbortError(err) && isCurrent()) {
        setError(err instanceof Error ? err.message : 'Failed loading evaluation workspace');
      }
    } finally {
      if (isCurrent()) setLoadingCore(false);
    }
  }, [user?.role, scope, evalLoader]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const latestShiftKey = keys.find(
    (k) => k.shiftCode === shiftCode && k.scope === (scope.trim().toUpperCase() || 'GLOBAL'),
  );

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
          return q;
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
        toast.showSuccess(`Provisional key v${res.answerKey.version} saved for ${shiftCode}; scoring queued.`);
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
        toast.showSuccess(`Revised key v${res.answerKey.version} saved for ${shiftCode}; re-scoring queued.`);
      }
      setConfirmKeyOpen(false);
      await new Promise((r) => setTimeout(r, 450));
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
    setBusy(true);
    try {
      const run = await apiJson<NormalisationRunRecord>('/api/v1/evaluation/normalisation/run', {
        method: 'POST',
        body: JSON.stringify({ scope: scope.trim().toUpperCase() }),
      });
      toast.showSuccess(
        `Normalisation v${run.version} (${run.stage}) completed across ${run.totalSheets} sheets.`,
      );
      await new Promise((r) => setTimeout(r, 350));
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
      navigate('/evaluation?tab=comparison');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load candidate score comparison');
    }
  }

  async function handlePublishFinalResults() {
    setError('');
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
      toast.showSuccess(
        `Results ${res.status === 'SCHEDULED' ? 'scheduled for release' : 'published'} (Normalisation v${res.normalisationVersion}).`,
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Publication blocked by release checks');
    } finally {
      setBusy(false);
      setConfirmPublishOpen(false);
    }
  }

  async function handleAcknowledgeAlert(alertId: string) {
    setError('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/evaluation/alerts/${alertId}/acknowledge`, { method: 'POST' });
      toast.showSuccess('Corrupt sheet alert acknowledged.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed acknowledging alert');
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveObjection(objectionId: string, decision: 'UPHELD' | 'REJECTED') {
    setError('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/evaluation/objections/${objectionId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          resolutionNote:
            decision === 'UPHELD'
              ? 'Upheld by evaluation panel; ₹100 fee refund initiated.'
              : 'Rejected against verified answer key reference.',
        }),
      });
      toast.showSuccess(
        decision === 'UPHELD'
          ? 'Objection upheld and ₹100 refund queued.'
          : 'Objection rejected.',
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed resolving objection');
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyUpheldToRevisedKey() {
    setError('');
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
      toast.showSuccess(
        `Applied ${res.appliedObjectionCount} upheld objection(s) into Revised Key v${res.answerKey.version}; re-scoring queued.`,
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed applying upheld objections');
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
  const unackAlertsCount = alerts.filter((a) => !a.acknowledged).length;
  const pendingObjectionsCount = objections.filter((o) => o.status === 'SUBMITTED' && o.paymentStatus === 'PAID').length;

  const lifecycleStage = latestPub?.status === 'PUBLISHED'
    ? 'Published Results'
    : latestPub?.stage === 'REVISED'
      ? 'Ready for Publication'
      : latestNorm
        ? `Normalised (${latestNorm.stage})`
        : keys.some((k) => k.stage === 'REVISED')
          ? 'Revised Scoring'
          : keys.length > 0
            ? 'Provisional Scoring'
            : 'Awaiting Provisional Keys';

  const headerActions = (
    <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
      <InlineRefreshBadge active={hasLoadedCore && loadingCore} label="Updating..." />
      <input
        className="ph-input"
        style={{ width: 130, padding: '0.32rem 0.5rem', fontSize: '0.82rem' }}
        value={scope}
        onChange={(e) => setScope(e.target.value)}
        aria-label="Examination scope"
        placeholder="Scope (GLOBAL)"
      />
      <LoadingButton
        type="button"
        className="ph-btn ph-btn-sm"
        busy={loadingCore}
        pendingLabel="Refreshing..."
        onClick={() => void loadState()}
      >
        <RefreshCw size={14} /> Refresh
      </LoadingButton>
    </div>
  );

  return (
    <ProtectedWorkspace
      title={TAB_TITLES[tab]}
      headerActions={headerActions}
      allowedRoles={['EVALUATOR']}
      portalName="Evaluation & Normalisation"
    >
      {error && <AlertBanner tone="error">{error}</AlertBanner>}

      {tab === 'overview' && (
        <>
          {!hasLoadedCore && loadingCore ? (
            <SkeletonStatGrid count={4} />
          ) : (
            <div className="ph-grid ph-grid-4" style={{ marginBottom: '1.25rem' }}>
              <StatCard label="Ingested Sheets" value={overview?.ingestedSheets ?? 0} hint={`Total in scope: ${overview?.totalSheets ?? 0}`} />
              <StatCard label="Pending Sheet Review" value={overview?.requiresReviewSheets ?? 0} hint="Must resolve before normalisation" />
              <StatCard label="Pending Objections" value={pendingObjectionsCount} hint={`${objections.length} total filed`} />
              <StatCard label="Evaluation Stage" value={lifecycleStage} hint={latestNorm ? `Norm v${latestNorm.version}` : 'No normalisation yet'} />
            </div>
          )}

          {unackAlertsCount > 0 && (
            <AlertBanner tone="warning" title="Corrupt Sheet Operator Alerts">
              {unackAlertsCount} unacknowledged alert(s) require attention under{' '}
              <Link to="/evaluation?tab=objections" style={{ fontWeight: 600 }}>Objections &amp; Alerts</Link>.
            </AlertBanner>
          )}

          {(overview?.requiresReviewSheets ?? 0) > 0 && (
            <AlertBanner tone="warning" title="Sheets Awaiting Review">
              {overview?.requiresReviewSheets} non-standard answer sheet(s) are pending review and will block final cross-shift normalisation until cleared.
            </AlertBanner>
          )}

          <div className="ph-grid ph-grid-2">
            <section className="ph-card">
              <h2 className="ph-h2">Evaluation Pipeline Status ({scope || 'GLOBAL'})</h2>
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <tbody>
                    <tr><th>Answer Keys Published</th><td>{keys.length}</td></tr>
                    <tr><th>Scoring Jobs Completed</th><td>{jobs.filter((j) => j.status === 'COMPLETED').length} / {jobs.length}</td></tr>
                    <tr><th>Normalisation Runs</th><td>{normRuns.length}</td></tr>
                    <tr><th>Publication Status</th><td><StatusBadge tone={latestPub?.status === 'PUBLISHED' ? 'success' : 'neutral'}>{latestPub?.status ?? 'UNPUBLISHED'}</StatusBadge></td></tr>
                  </tbody>
                </table>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.9rem' }}>
                <Link to="/evaluation?tab=keys" className="ph-btn ph-btn-sm ph-btn-primary">
                  Open Answer Keys <ArrowRight size={14} />
                </Link>
                <Link to="/evaluation?tab=scoring" className="ph-btn ph-btn-sm">
                  Scoring &amp; Normalisation <ArrowRight size={14} />
                </Link>
              </div>
            </section>

            <section className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '0.75rem' }}>
              <div>
                <h2 className="ph-h2">Objections &amp; Release Readiness</h2>
                <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                  Review candidate challenges against provisional keys, apply upheld corrections into revised keys, validate completeness, and release final normalised results.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <Link to="/evaluation?tab=objections" className="ph-btn ph-btn-sm">
                  Review Objections ({pendingObjectionsCount})
                </Link>
                <Link to="/evaluation?tab=publication" className="ph-btn ph-btn-sm ph-btn-primary">
                  Result Publication <ArrowRight size={14} />
                </Link>
              </div>
            </section>
          </div>
        </>
      )}

      {tab === 'keys' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            <div>
              <h2 className="ph-h2" style={{ margin: 0 }}>150-Question Shift Answer Key Editor</h2>
              <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                {latestShiftKey
                  ? `Loaded ${shiftCode} v${latestShiftKey.version} (${latestShiftKey.stage}) — ${changedFromLatest.length} question(s) modified`
                  : `No key published yet for ${scope}/${shiftCode}. Configure all 150 questions to publish Provisional v1.`}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <select className="ph-select" style={{ width: 130 }} value={shiftCode} onChange={(e) => setShiftCode(e.target.value)}>
                <option value="SHIFT_1">SHIFT_1</option>
                <option value="SHIFT_2">SHIFT_2</option>
                <option value="SHIFT_3">SHIFT_3</option>
              </select>
              <select className="ph-select" style={{ width: 155 }} value={questionFilter} onChange={(e) => setQuestionFilter(e.target.value as 'all' | 'changed' | 'dropped')}>
                <option value="all">Show All (150)</option>
                <option value="changed">Modified ({changedFromLatest.length})</option>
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
            <LoadingButton
              type="button"
              className="ph-btn ph-btn-primary"
              busy={busy}
              disabled={Boolean(latestShiftKey) && changedFromLatest.length === 0}
              pendingLabel="Saving Key..."
              onClick={() => setConfirmKeyOpen(true)}
            >
              {latestShiftKey ? `Publish Revised Key v${latestShiftKey.version + 1} (${changedFromLatest.length} edits)` : 'Publish Provisional Key v1'}
            </LoadingButton>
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
          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div>
                <h2 className="ph-h2" style={{ margin: 0 }}>Scoring Jobs &amp; Multi-Shift Normalisation</h2>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                  Ensures every shift is scored against consistent key stages before Z-score normalisation runs.
                </p>
              </div>
              <LoadingButton
                type="button"
                className="ph-btn ph-btn-primary"
                busy={busy}
                pendingLabel="Normalising..."
                onClick={() => void handleRunNormalisation()}
              >
                Run Completeness &amp; Normalisation
              </LoadingButton>
            </div>

            {jobs.some((j) => j.status === 'RUNNING' || j.status === 'QUEUED') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '0.85rem' }}>
                {jobs
                  .filter((j) => j.status === 'RUNNING' || j.status === 'QUEUED')
                  .map((j) => (
                    <JobStatusBanner
                      key={j.id}
                      title={`Scoring ${j.shiftCode} (Key v${j.keyVersion} · ${j.stage})`}
                      status={j.status}
                      processed={j.scoredSheets}
                      total={j.totalSheets}
                    />
                  ))}
              </div>
            )}

            {!hasLoadedCore && loadingCore ? (
              <SkeletonTable rows={4} cols={6} label="Loading scoring jobs..." />
            ) : jobs.length === 0 ? (
              <EmptyState title="No Scoring Jobs Yet" description="Publish a provisional answer key under Answer Keys to start background scoring." />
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
                <h2 className="ph-h2" style={{ margin: 0 }}>Administrative Merit Preview</h2>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Internal evaluator preview — hidden from candidates until final publication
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
          <h2 className="ph-h2">Marks Comparison &amp; Audit Details</h2>
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
            <input
              className="ph-input"
              style={{ maxWidth: 320 }}
              value={diffRoll}
              onChange={(e) => setDiffRoll(e.target.value)}
              placeholder="Enter candidate roll number..."
            />
            <button type="button" className="ph-btn ph-btn-primary" onClick={() => void handleLoadScoreDiff(diffRoll)}>
              Load Score Comparison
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
                <strong>Answer Sheet Audit Reference:</strong> Roll <span className="ph-mono">{scoreDiff.rollNumber}</span> ({scoreDiff.shiftCode}) | Sheet Verification Checksum: <span className="ph-mono">{scoreDiff.provenance.imageSha256.slice(0, 16)}...</span>
              </div>

              {scoreDiff.changedQuestions.length === 0 ? (
                <AlertBanner tone="info">No question rules or marks changed between the compared key versions.</AlertBanner>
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
            <EmptyState title="Select a Roll Number" description="Enter a roll number or choose Inspect Diff from Scoring & Normalisation." />
          )}
        </section>
      )}

      {tab === 'objections' && (
        <>
          <SectionTabs<ObjectionsSubTab>
            activeTab={objSubTab}
            onChange={setObjSubTab}
            tabs={[
              {
                id: 'objections',
                label: `Objections Review (${objections.length})`,
                icon: <MessageSquareWarning size={15} />,
              },
              {
                id: 'alerts',
                label: `Corrupt Sheet Alerts (${unackAlertsCount} pending)`,
                icon: <AlertTriangle size={15} />,
              },
            ]}
          />

          {objSubTab === 'objections' && (
            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h2 className="ph-h2" style={{ margin: 0 }}>Answer Key Objections Review</h2>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                    Upholding a paid objection automatically queues a ₹100 refund and allows updating the revised answer key.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <select className="ph-select" style={{ width: 120 }} value={shiftCode} onChange={(e) => setShiftCode(e.target.value)}>
                    <option value="SHIFT_1">SHIFT_1</option>
                    <option value="SHIFT_2">SHIFT_2</option>
                    <option value="SHIFT_3">SHIFT_3</option>
                  </select>
                  <LoadingButton
                    type="button"
                    className="ph-btn ph-btn-primary ph-btn-sm"
                    busy={busy}
                    disabled={!objections.some((o) => o.status === 'UPHELD' && o.shiftCode === shiftCode)}
                    pendingLabel="Revising Key..."
                    onClick={() => void handleApplyUpheldToRevisedKey()}
                  >
                    <RefreshCw size={14} /> Apply Upheld ({shiftCode}) to Revised Key
                  </LoadingButton>
                </div>
              </div>

              {objections.length === 0 ? (
                <EmptyState title="No Candidate Objections" description="Submitted candidate answer key objections for the selected scope appear here." />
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
                          <td className="ph-mono">{o.rollNumber} ({o.shiftCode})</td>
                          <td><strong>Q{o.questionNo}</strong> → <span className="ph-mono">{o.proposedAnswer}</span></td>
                          <td style={{ fontSize: '0.82rem' }}>{o.rationale}</td>
                          <td>
                            <StatusBadge tone={o.paymentStatus === 'REFUNDED' ? 'success' : o.paymentStatus === 'PAID' ? 'info' : 'warning'}>
                              {o.paymentStatus}
                            </StatusBadge>
                          </td>
                          <td>
                            <StatusBadge tone={o.status === 'UPHELD' || o.status === 'APPLIED_TO_KEY' ? 'success' : o.status === 'REJECTED' ? 'error' : 'neutral'}>
                              {o.status.replace(/_/g, ' ')}
                            </StatusBadge>
                          </td>
                          <td style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            {o.status === 'SUBMITTED' && o.paymentStatus === 'PAID' && (
                              <>
                                <LoadingButton
                                  type="button"
                                  className="ph-btn ph-btn-sm ph-btn-primary"
                                  busy={busy}
                                  pendingLabel="Saving..."
                                  onClick={() => void handleResolveObjection(o.id, 'UPHELD')}
                                >
                                  Uphold
                                </LoadingButton>
                                <LoadingButton
                                  type="button"
                                  className="ph-btn ph-btn-sm"
                                  busy={busy}
                                  pendingLabel="Saving..."
                                  onClick={() => void handleResolveObjection(o.id, 'REJECTED')}
                                >
                                  Reject
                                </LoadingButton>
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
          )}

          {objSubTab === 'alerts' && (
            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h2 className="ph-h2" style={{ margin: 0 }}>Corrupt Sheet Operator Alerts</h2>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                    Corrupted or unreadable answer sheets isolated safely without blocking valid scoring batches.
                  </p>
                </div>
                <StatusBadge tone={unackAlertsCount > 0 ? 'error' : 'success'}>
                  Unacknowledged: {unackAlertsCount}
                </StatusBadge>
              </div>
              {alerts.length === 0 ? (
                <EmptyState title="No Corrupt Sheet Alerts" description="Corrupted OMR upload alerts requiring operator review will surface here." />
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
          )}
        </>
      )}

      {tab === 'publication' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div>
              <h2 className="ph-h2" style={{ margin: 0 }}>Final Result Publication</h2>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                Only complete, revised-key normalised results are permitted for candidate release.
              </p>
            </div>
            <StatusBadge tone={latestPub?.status === 'PUBLISHED' ? 'success' : 'warning'}>
              {lifecycleStage}
            </StatusBadge>
          </div>

          <div className="ph-panel-beige" style={{ display: 'grid', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <CheckCircle2 size={16} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
                Current Stage in <span className="ph-mono">{scope}</span>: <strong>{lifecycleStage}</strong>
              </div>
              <LoadingButton
                type="button"
                className="ph-btn ph-btn-primary"
                busy={busy}
                disabled={publications.length === 0}
                pendingLabel="Publishing..."
                onClick={() => setConfirmPublishOpen(true)}
              >
                <Send size={15} /> {publishAtInput ? 'Schedule Final Publication' : 'Publish Revised Results Now'}
              </LoadingButton>
            </div>
            <div className="ph-grid ph-grid-2" style={{ gap: '0.75rem' }}>
              <label className="ph-field">
                <span className="ph-label">Scheduled Release Time (Optional)</span>
                <input
                  className="ph-input"
                  type="datetime-local"
                  value={publishAtInput}
                  onChange={(e) => setPublishAtInput(e.target.value)}
                />
              </label>
              <label className="ph-field">
                <span className="ph-label">Expected Cohort Count Check (Optional)</span>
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

          <h3 className="ph-h3">Staged &amp; Published Runs</h3>
          {publications.length === 0 ? (
            <EmptyState title="No Staged Publication Runs" description="Complete sheet scoring and normalisation first; completed runs appear here once ready for publication." />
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
                    <th>Published At (IST)</th>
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

      <ConfirmDialog
        open={confirmKeyOpen}
        title={latestShiftKey ? `Publish Revised Key v${latestShiftKey.version + 1}?` : 'Publish Provisional Key v1?'}
        message={
          latestShiftKey
            ? `Publish ${changedFromLatest.length} question changes for ${scope}/${shiftCode}? Background workers will re-score all ingested sheets while preserving prior key history.`
            : `Publish the 150-question provisional key v1 for ${scope}/${shiftCode} and start background scoring?`
        }
        confirmLabel="Confirm & Queue Scoring"
        busy={busy}
        onCancel={() => setConfirmKeyOpen(false)}
        onConfirm={() => void handleSubmitAnswerKey()}
      />

      <ConfirmDialog
        open={confirmPublishOpen}
        title="Confirm Final Result Publication"
        message={
          publishAtInput
            ? `Schedule release of final normalised results for scope ${scope} at ${publishAtInput}?`
            : `Release final normalised results for scope ${scope} to candidates now? Only complete revised-key runs are permitted.`
        }
        confirmLabel={publishAtInput ? 'Schedule Release' : 'Publish Results'}
        busy={busy}
        onCancel={() => setConfirmPublishOpen(false)}
        onConfirm={() => void handlePublishFinalResults()}
      />
    </ProtectedWorkspace>
  );
}
