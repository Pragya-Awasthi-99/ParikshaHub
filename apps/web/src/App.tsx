import { useEffect, useState } from 'react';

interface ServiceProbe {
  name: string;
  path: string;
  status: 'loading' | 'up' | 'down';
  detail?: string;
}

interface ApplicationView {
  id: string;
  candidateId: string;
  applicationNumber: string;
  status: string;
  feeWaiverEligible: boolean;
  feeAmountInr: number;
  paymentMode: string | null;
  districtPref1: string;
  districtPref2: string;
  districtPref3: string;
  latestPaymentStatus?: string;
}

interface CentreShiftView {
  id: string;
  shiftCode: string;
  totalSeats: number;
  groundFloorSeats: number;
  scribeSeats: number;
  allocatedCount: number;
  allocatedGroundFloor: number;
  allocatedScribe: number;
}

interface ExamCentreView {
  id: string;
  code: string;
  name: string;
  districtCode: string;
  shifts: CentreShiftView[];
}

interface AllocationRunView {
  id: string;
  status: string;
  totalApplicants: number;
  allocatedCount: number;
  unallocatedCount: number;
  deterministicHash: string | null;
  durationMs: number | null;
}

interface AdmitCardBatchView {
  id: string;
  status: string;
  totalCards: number;
  issuedCount: number;
  pendingCount: number;
}

interface AdmitCardStatusView {
  id: string;
  status: string;
  rollNumber: string;
  cardVersion: number;
  qrToken: string;
  issuedAt?: string | null;
}

interface UploadBatchSessionView {
  id: string;
  hubCode: string;
  batchKey: string;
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
}

interface AnswerSheetView {
  id: string;
  rollNumber: string;
  centreCode: string;
  shiftCode: string;
  s3Key: string;
  imageSha256: string;
  ingestionStatus: string;
  duplicateUploadCount: number;
}

interface AnswerKeySummaryView {
  id: string;
  scope: string;
  shiftCode: string;
  version: number;
  stage: string;
  revisionReason: string | null;
}

interface ScoringJobView {
  id: string;
  scope: string;
  shiftCode: string;
  keyVersion: number;
  stage: string;
  status: string;
  scoredSheets: number;
  totalSheets: number;
}

interface NormalisationRunView {
  id: string;
  scope: string;
  version: number;
  stage: string;
  totalSheets: number;
  overallMean: number;
  overallStdDev: number;
  zeroStdDevFallback: boolean;
}

interface ScoreDiffView {
  rollNumber: string;
  scope: string;
  shiftCode: string;
  fromVersion: { keyVersion: number; rawMarks: number; normalisedMarks: number | null };
  toVersion: { keyVersion: number; rawMarks: number; normalisedMarks: number | null };
  rawDelta: number;
  normalisedDelta: number | null;
  totalChangedQuestions: number;
  changedQuestions: Array<{ questionNo: number; deltaMarks: number; reason: string }>;
}

const PROBES: Array<{ name: string; path: string }> = [
  { name: 'Application Service', path: '/api/v1/applications/info' },
  { name: 'Examination Service', path: '/api/v1/examination/info' },
  { name: 'Evaluation Service', path: '/api/v1/evaluation/info' },
  { name: 'Result Service', path: '/api/v1/results/info' },
  { name: 'Notification Service', path: '/api/v1/notifications/info' },
  { name: 'Vendor Simulators', path: '/simulators/info' },
];

const DISTRICTS = ['D01', 'D02', 'D03', 'D04', 'D05'];

function formatApplicationStatus(app: ApplicationView): string {
  if (app.status === 'CONFIRMED' && app.feeWaiverEligible) {
    return 'Application Confirmed (Full Fee Waiver Applied — ₹0 due)';
  }
  if (app.status === 'CONFIRMED') {
    return 'Application Confirmed (₹500 Examination Fee Captured)';
  }
  if (app.latestPaymentStatus === 'PENDING_GATEWAY') {
    return 'Payment Pending Verification at Gateway (No duplicate charge will be made)';
  }
  if (app.latestPaymentStatus === 'FAILED') {
    return 'Previous Payment Attempt Failed — Ready to Retry ₹500 Fee';
  }
  return 'Awaiting ₹500 Examination Fee Payment';
}

export function App() {
  const [services, setServices] = useState<ServiceProbe[]>(
    PROBES.map((p) => ({ ...p, status: 'loading' })),
  );

  // Candidate & Scenario 1 state
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [category, setCategory] = useState<'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD'>('GENERAL');
  const [requiresGroundFloor, setRequiresGroundFloor] = useState(false);
  const [requiresScribe, setRequiresScribe] = useState(false);
  const [pref1, setPref1] = useState('D01');
  const [pref2, setPref2] = useState('D02');
  const [pref3, setPref3] = useState('D03');
  const [photoBase64, setPhotoBase64] = useState<string>('');
  const [currentApp, setCurrentApp] = useState<ApplicationView | null>(null);
  const [appMessage, setAppMessage] = useState('');
  const [appSeatResult, setAppSeatResult] = useState<string>('');
  const [admitCard, setAdmitCard] = useState<AdmitCardStatusView | null>(null);
  const [qrVerifyMessage, setQrVerifyMessage] = useState<string>('');

  // Examination, Scenario 2 & Scenario 4 state
  const [centreCode, setCentreCode] = useState('D01-C101');
  const [centreName, setCentreName] = useState('Saptagiri Government College');
  const [centreDistrict, setCentreDistrict] = useState('D01');
  const [shiftSeats, setShiftSeats] = useState(200);
  const [shiftGfSeats, setShiftGfSeats] = useState(40);
  const [shiftScribeSeats, setShiftScribeSeats] = useState(10);
  const [centres, setCentres] = useState<ExamCentreView[]>([]);
  const [runs, setRuns] = useState<AllocationRunView[]>([]);
  const [batches, setBatches] = useState<AdmitCardBatchView[]>([]);
  const [examMessage, setExamMessage] = useState('');

  // Evaluation & Scenario 7 state
  const [hubCode, setHubCode] = useState('HUB-SCAN-01');
  const [batchKey, setBatchKey] = useState(`BATCH-${new Date().toISOString().slice(0, 10)}-01`);
  const [sheetCentreCode, setSheetCentreCode] = useState('D01-C101');
  const [sheetShiftCode, setSheetShiftCode] = useState('SHIFT_1');
  const [abortAfterSheets, setAbortAfterSheets] = useState<string>('');
  const [useChunkedTransfer, setUseChunkedTransfer] = useState(false);
  const [evalBatches, setEvalBatches] = useState<UploadBatchSessionView[]>([]);
  const [ingestedSheets, setIngestedSheets] = useState<AnswerSheetView[]>([]);
  const [evalMessage, setEvalMessage] = useState('');

  // Scoring, Normalisation & Scenario 10 state
  const [scoreScope, setScoreScope] = useState('GLOBAL');
  const [keyShiftCode, setKeyShiftCode] = useState('SHIFT_1');
  const [diffRollNumber, setDiffRollNumber] = useState('');
  const [answerKeys, setAnswerKeys] = useState<AnswerKeySummaryView[]>([]);
  const [scoringJobs, setScoringJobs] = useState<ScoringJobView[]>([]);
  const [normRuns, setNormRuns] = useState<NormalisationRunView[]>([]);
  const [scoreDiff, setScoreDiff] = useState<ScoreDiffView | null>(null);
  const [scoreMessage, setScoreMessage] = useState('');
  const [candidateResultJson, setCandidateResultJson] = useState('');

  async function refreshEvaluationState() {
    const controllerHeaders = { 'x-admin-role': 'CONTROLLER' };
    const [ebRes, shRes, akRes, sjRes, nrRes] = await Promise.all([
      fetch('/api/v1/evaluation/batches'),
      fetch('/api/v1/evaluation/sheets?limit=50'),
      fetch(`/api/v1/evaluation/answer-keys?scope=${encodeURIComponent(scoreScope)}`, {
        headers: controllerHeaders,
      }),
      fetch(`/api/v1/evaluation/scoring-jobs?scope=${encodeURIComponent(scoreScope)}`, {
        headers: controllerHeaders,
      }),
      fetch(`/api/v1/evaluation/normalisation/runs?scope=${encodeURIComponent(scoreScope)}`, {
        headers: controllerHeaders,
      }),
    ]);
    if (ebRes.ok) {
      const ebData = (await ebRes.json()) as { items: UploadBatchSessionView[] };
      setEvalBatches(ebData.items);
    }
    if (shRes.ok) {
      const shData = (await shRes.json()) as { items: AnswerSheetView[] };
      setIngestedSheets(shData.items);
    }
    if (akRes.ok) {
      const akData = (await akRes.json()) as { items: AnswerKeySummaryView[] };
      setAnswerKeys(akData.items);
    }
    if (sjRes.ok) {
      const sjData = (await sjRes.json()) as { items: ScoringJobView[] };
      setScoringJobs(sjData.items);
    }
    if (nrRes.ok) {
      const nrData = (await nrRes.json()) as { items: NormalisationRunView[] };
      setNormRuns(nrData.items);
    }
  }

  async function refreshExaminationState() {
    const [cRes, rRes, bRes] = await Promise.all([
      fetch('/api/v1/examination/centres'),
      fetch('/api/v1/examination/allocations/runs'),
      fetch('/api/v1/examination/admit-cards/batches'),
    ]);
    if (cRes.ok) {
      const cData = (await cRes.json()) as { items: ExamCentreView[] };
      setCentres(cData.items);
    }
    if (rRes.ok) {
      const rData = (await rRes.json()) as { items: AllocationRunView[] };
      setRuns(rData.items);
    }
    if (bRes.ok) {
      const bData = (await bRes.json()) as { items: AdmitCardBatchView[] };
      setBatches(bData.items);
    }
  }

  useEffect(() => {
    let active = true;
    void Promise.all(
      PROBES.map(async (probe) => {
        try {
          const res = await fetch(probe.path);
          const data = (await res.json()) as { status?: string };
          return {
            ...probe,
            status: res.ok ? ('up' as const) : ('down' as const),
            detail: data.status ?? `HTTP ${res.status}`,
          };
        } catch (err) {
          return {
            ...probe,
            status: 'down' as const,
            detail: err instanceof Error ? err.message : 'unreachable',
          };
        }
      }),
    ).then((results) => {
      if (active) setServices(results);
    });
    void refreshExaminationState().catch(() => undefined);
    void refreshEvaluationState().catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function refreshApplication(appId: string) {
    const res = await fetch(`/api/v1/applications/${appId}`);
    if (!res.ok) return;
    const data = (await res.json()) as ApplicationView & {
      paymentIntents?: Array<{ status: string }>;
    };
    setCurrentApp({
      ...data,
      latestPaymentStatus: data.paymentIntents?.[0]?.status,
    });
  }

  function handlePhotoFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPhotoBase64(reader.result);
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleRegisterAndApply(e: React.FormEvent) {
    e.preventDefault();
    setAppMessage('Submitting candidate registration, photo, and application...');
    setAppSeatResult('');
    setAdmitCard(null);
    setQrVerifyMessage('');
    try {
      const candRes = await fetch('/api/v1/candidates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email,
          phone: '9876543210',
          fullName,
          dob: '1998-01-15',
          category,
          requiresGroundFloor,
          requiresScribe,
        }),
      });
      const cand = (await candRes.json()) as { id?: string; error?: string };
      if (!candRes.ok || !cand.id) {
        setAppMessage(`Could not register candidate: ${cand.error ?? 'Unknown error'}`);
        return;
      }

      if (photoBase64) {
        const photoRes = await fetch(`/api/v1/candidates/${cand.id}/photo`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ imageBase64: photoBase64 }),
        });
        if (!photoRes.ok) {
          const pErr = (await photoRes.json()) as { error?: string };
          setAppMessage(`Candidate created, but photo upload failed: ${pErr.error ?? 'Invalid file'}`);
          return;
        }
      }

      const appRes = await fetch('/api/v1/applications', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          candidateId: cand.id,
          districtPref1: pref1,
          districtPref2: pref2,
          districtPref3: pref3,
        }),
      });
      const appData = (await appRes.json()) as ApplicationView & { error?: string };
      if (!appRes.ok) {
        setAppMessage(`Could not submit application: ${appData.error ?? 'Unknown error'}`);
        return;
      }
      setCurrentApp(appData);
      setAppMessage(
        `Application ${appData.applicationNumber} submitted. ${formatApplicationStatus(appData)}.`,
      );
    } catch (err) {
      setAppMessage(err instanceof Error ? err.message : 'Request failed');
    }
  }

  async function handlePayFee() {
    if (!currentApp || currentApp.feeWaiverEligible || currentApp.status === 'CONFIRMED') return;
    setAppMessage('Processing ₹500 examination fee...');
    const res = await fetch(`/api/v1/applications/${currentApp.id}/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': `web-${currentApp.id}`,
      },
    });
    const data = (await res.json()) as { message?: string; error?: string };
    await refreshApplication(currentApp.id);
    if (res.status === 200) {
      setAppMessage('₹500 fee captured successfully. Application is now confirmed.');
    } else if (res.status === 202) {
      setAppMessage(data.message ?? 'Gateway response pending; status verification in progress.');
    } else {
      setAppMessage(data.error ?? `Payment update returned status ${res.status}.`);
    }
  }

  async function handleCheckSeatAndAdmitCard() {
    if (!currentApp) return;
    const seatRes = await fetch(`/api/v1/examination/allocations/by-application/${currentApp.id}`);
    const seatData = (await seatRes.json()) as {
      error?: string;
      applicant?: { eligibilityStatus: string; unallocatedReason?: string | null };
      allocation?: {
        rollNumber: string;
        seatNumber: number;
        matchedPreference: number;
        centreShift: { shiftCode: string; centre: { code: string; districtCode: string } };
      } | null;
    };
    if (!seatRes.ok) {
      setAppSeatResult(seatData.error ?? 'Allocation record not available yet.');
    } else if (seatData.allocation) {
      setAppSeatResult(
        `Allocated: Roll ${seatData.allocation.rollNumber} | Centre ${seatData.allocation.centreShift.centre.code} (${seatData.allocation.centreShift.centre.districtCode}) | ${seatData.allocation.centreShift.shiftCode} | Seat #${seatData.allocation.seatNumber} (Pref ${seatData.allocation.matchedPreference})`,
      );
    } else if (seatData.applicant?.eligibilityStatus === 'UNALLOCATED') {
      setAppSeatResult(`Unallocated (${seatData.applicant.unallocatedReason ?? 'Capacity full'})`);
    } else {
      setAppSeatResult('Eligible for allocation — awaiting next allocation run.');
    }

    const cardRes = await fetch(
      `/api/v1/examination/admit-cards/by-application/${currentApp.id}`,
      { headers: { 'x-candidate-id': currentApp.candidateId } },
    );
    if (cardRes.ok) {
      const cardData = (await cardRes.json()) as AdmitCardStatusView;
      setAdmitCard(cardData);
    } else {
      setAdmitCard(null);
    }
  }

  async function handleDownloadAdmitCard() {
    if (!currentApp || !admitCard) return;
    const res = await fetch(
      `/api/v1/examination/admit-cards/${currentApp.id}/download`,
      { headers: { 'x-candidate-id': currentApp.candidateId } },
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setAppMessage(err.error ?? `Admit card status: HTTP ${res.status}`);
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${admitCard.rollNumber}-v${admitCard.cardVersion}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleVerifyQr() {
    if (!admitCard) return;
    const res = await fetch(`/api/v1/examination/admit-cards/verify/${admitCard.qrToken}`);
    const data = (await res.json()) as {
      valid: boolean;
      status: string;
      cardVersion?: number;
      rollNumber?: string;
      centreCode?: string;
      shiftCode?: string;
    };
    setQrVerifyMessage(
      data.valid
        ? `QR Valid: ${data.rollNumber} | Centre ${data.centreCode} | ${data.shiftCode} | Version v${data.cardVersion} (Zero PII exposed)`
        : `QR Invalid (${data.status})`,
    );
  }

  async function handleCreateCentre(e: React.FormEvent) {
    e.preventDefault();
    setExamMessage('Creating centre and shifts...');
    const res = await fetch('/api/v1/examination/centres', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: centreCode,
        name: centreName,
        districtCode: centreDistrict,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: shiftSeats,
            groundFloorSeats: shiftGfSeats,
            scribeSeats: shiftScribeSeats,
          },
          {
            shiftCode: 'SHIFT_2',
            startsAt: '2026-12-20T14:00:00.000Z',
            totalSeats: shiftSeats,
            groundFloorSeats: shiftGfSeats,
            scribeSeats: shiftScribeSeats,
          },
        ],
      }),
    });
    const data = (await res.json()) as { code?: string; error?: string };
    if (!res.ok) {
      setExamMessage(`Centre creation failed: ${data.error ?? 'Unknown error'}`);
      return;
    }
    setExamMessage(`Centre ${data.code} created with SHIFT_1 and SHIFT_2.`);
    await refreshExaminationState();
  }

  async function handleRunAllocation() {
    setExamMessage('Queuing background deterministic allocation run...');
    const res = await fetch('/api/v1/examination/allocations/run', { method: 'POST' });
    const run = (await res.json()) as { id?: string; error?: string };
    if (!res.ok || !run.id) {
      setExamMessage(`Could not start allocation run: ${run.error ?? 'Unknown error'}`);
      return;
    }
    for (let i = 0; i < 15; i += 1) {
      await new Promise((r) => setTimeout(r, 350));
      const poll = await fetch(`/api/v1/examination/allocations/runs/${run.id}`);
      if (poll.ok) {
        const latest = (await poll.json()) as AllocationRunView;
        if (latest.status === 'COMPLETED' || latest.status === 'FAILED') {
          setExamMessage(
            latest.status === 'COMPLETED'
              ? `Allocation completed: ${latest.allocatedCount} allocated, ${latest.unallocatedCount} unallocated.`
              : `Allocation run failed.`,
          );
          await refreshExaminationState();
          return;
        }
      }
    }
    await refreshExaminationState();
  }

  async function handleGenerateAdmitCards() {
    setExamMessage('Queuing bulk admit card PDF generation...');
    const res = await fetch('/api/v1/examination/admit-cards/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = (await res.json()) as {
      batchRun?: { id: string } | null;
      queuedCount: number;
      message?: string;
    };
    if (data.queuedCount === 0) {
      setExamMessage(data.message ?? 'No pending admit cards to generate.');
      await refreshExaminationState();
      return;
    }
    const batchId = data.batchRun?.id;
    if (!batchId) return;
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 400));
      const poll = await fetch(`/api/v1/examination/admit-cards/batches/${batchId}`);
      if (poll.ok) {
        const batch = (await poll.json()) as AdmitCardBatchView;
        setExamMessage(
          `Admit card batch: ${batch.issuedCount}/${batch.totalCards} issued (${batch.pendingCount} pending)...`,
        );
        if (batch.status === 'COMPLETED') {
          await refreshExaminationState();
          return;
        }
      }
    }
    await refreshExaminationState();
  }

  async function runHubUpload(options: {
    targetHubCode: string;
    targetBatchKey: string;
    abortCount: number | null;
    label: string;
  }) {
    setEvalMessage(`${options.label}...`);
    const res = await fetch('/simulators/scanning-hub/upload-batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: options.targetHubCode,
        batchKey: options.targetBatchKey,
        centreCode: sheetCentreCode,
        shiftCode: sheetShiftCode,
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
      setEvalMessage(
        `Upload INTERRUPTED (${data.interruptedReason}): uploaded ${data.uploadedRollNumbers?.length ?? 0} sheets, ${data.remainingRollNumbers?.length ?? 0} remaining. Click Resume Interrupted Batch with the same batchKey.`,
      );
    } else if (!res.ok) {
      setEvalMessage(data.error ?? `Hub upload returned HTTP ${res.status}`);
    } else {
      setEvalMessage(
        `Upload COMPLETED (${options.targetBatchKey}): uploaded=${data.uploadedRollNumbers?.length ?? 0}, skipped=${data.skippedRollNumbers?.length ?? 0}, deduplicated=${data.deduplicatedRollNumbers?.length ?? 0}${data.duplicateOfBatchId ? `, duplicateOf=${data.duplicateOfBatchId.slice(0, 8)}` : ''}.`,
      );
    }
    await new Promise((r) => setTimeout(r, 400));
    await refreshEvaluationState();
  }

  async function handlePublishProvisionalKey() {
    setScoreMessage(`Publishing 150-question PROVISIONAL key for ${scoreScope}/${keyShiftCode}...`);
    const questions = Array.from({ length: 150 }, (_, idx) => ({
      questionNo: idx + 1,
      correctOptions: [['A', 'B', 'C', 'D'][idx % 4]!],
      isDropped: false,
    }));
    const res = await fetch('/api/v1/evaluation/answer-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-role': 'CONTROLLER' },
      body: JSON.stringify({
        scope: scoreScope,
        shiftCode: keyShiftCode,
        stage: 'PROVISIONAL',
        questions,
      }),
    });
    const data = (await res.json()) as { error?: string; answerKey?: { version: number } };
    setScoreMessage(
      res.ok
        ? `Provisional key v${data.answerKey?.version} queued for background scoring.`
        : (data.error ?? `HTTP ${res.status}`),
    );
    await new Promise((r) => setTimeout(r, 500));
    await refreshEvaluationState();
  }

  async function handleReviseKeyThreeAndDropOne() {
    setScoreMessage(`Revising 3 answers and dropping 1 question on ${scoreScope}/${keyShiftCode}...`);
    const res = await fetch('/api/v1/evaluation/answer-keys/revise', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-role': 'CONTROLLER' },
      body: JSON.stringify({
        scope: scoreScope,
        shiftCode: keyShiftCode,
        revisionReason: 'Revised Q1, Q2, Q3 (multi-correct) and dropped Q4',
        changes: [
          { questionNo: 1, correctOptions: ['B'] },
          { questionNo: 2, correctOptions: ['C', 'D'] },
          { questionNo: 3, correctOptions: ['A'] },
          { questionNo: 4, isDropped: true },
        ],
      }),
    });
    const data = (await res.json()) as { error?: string; answerKey?: { version: number } };
    setScoreMessage(
      res.ok
        ? `Revised key v${data.answerKey?.version} queued for re-scoring.`
        : (data.error ?? `HTTP ${res.status}`),
    );
    await new Promise((r) => setTimeout(r, 500));
    await refreshEvaluationState();
  }

  async function handleRunNormalisation() {
    setScoreMessage(`Running completeness-checked normalisation for ${scoreScope}...`);
    const res = await fetch('/api/v1/evaluation/normalisation/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-role': 'CONTROLLER' },
      body: JSON.stringify({ scope: scoreScope }),
    });
    const data = (await res.json()) as {
      error?: string;
      version?: number;
      overallMean?: number;
      overallStdDev?: number;
    };
    setScoreMessage(
      res.ok
        ? `Normalisation run v${data.version} completed (mean=${data.overallMean}, sd=${data.overallStdDev}).`
        : (data.error ?? `HTTP ${res.status}`),
    );
    await refreshEvaluationState();
  }

  async function handleInspectScoreDiff() {
    if (!diffRollNumber.trim()) return;
    const res = await fetch(
      `/api/v1/evaluation/admin/sheets/${encodeURIComponent(diffRollNumber.trim())}/score-diff`,
      { headers: { 'x-admin-role': 'CONTROLLER' } },
    );
    if (res.ok) {
      setScoreDiff((await res.json()) as ScoreDiffView);
      setScoreMessage(`Loaded admin preview score comparison for ${diffRollNumber}.`);
    } else {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setScoreMessage(err.error ?? `HTTP ${res.status}`);
    }
  }

  async function handlePublishFinalResults() {
    const res = await fetch('/api/v1/results/publications/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-role': 'CONTROLLER' },
      body: JSON.stringify({ scope: scoreScope }),
    });
    const data = (await res.json()) as { error?: string; status?: string; normalisationVersion?: number };
    setScoreMessage(
      res.ok
        ? `Published final results (normalisation v${data.normalisationVersion}, status=${data.status}).`
        : (data.error ?? `Publish blocked: HTTP ${res.status}`),
    );
  }

  async function handleLookupCandidateResult() {
    if (!diffRollNumber.trim()) return;
    const res = await fetch(
      `/api/v1/results/by-roll/${encodeURIComponent(diffRollNumber.trim())}`,
      { headers: currentApp ? { 'x-candidate-id': currentApp.candidateId } : {} },
    );
    const data = await res.json().catch(() => ({}));
    setCandidateResultJson(JSON.stringify({ status: res.status, ...data }, null, 2));
  }

  const canPayFee =
    currentApp !== null &&
    !currentApp.feeWaiverEligible &&
    currentApp.status !== 'CONFIRMED';

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 960, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>ParikshaHub Platform</h1>
      <p>Saptagiri State Recruitment Board — Service Health, Candidate Portal &amp; Examination Operations</p>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
        <thead>
          <tr style={{ textAlign: 'left', borderBottom: '2px solid #cbd5e1' }}>
            <th style={{ padding: '0.5rem' }}>Service</th>
            <th style={{ padding: '0.5rem' }}>Endpoint</th>
            <th style={{ padding: '0.5rem' }}>Status</th>
            <th style={{ padding: '0.5rem' }}>Detail</th>
          </tr>
        </thead>
        <tbody>
          {services.map((svc) => (
            <tr key={svc.name} style={{ borderBottom: '1px solid #e2e8f0' }}>
              <td style={{ padding: '0.5rem', fontWeight: 600 }}>{svc.name}</td>
              <td style={{ padding: '0.5rem' }}><code>{svc.path}</code></td>
              <td style={{ padding: '0.5rem' }}>{svc.status.toUpperCase()}</td>
              <td style={{ padding: '0.5rem' }}>{svc.detail ?? 'checking...'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section style={{ marginTop: '2rem', padding: '1rem', border: '1px solid #cbd5e1', borderRadius: 6 }}>
        <h2>Candidate Registration, Photo, Preferences &amp; Admit Card</h2>
        <form onSubmit={handleRegisterAndApply} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="text" placeholder="Full Name" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <select value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
            <option value="GENERAL">GENERAL (₹500)</option>
            <option value="OBC">OBC (₹500)</option>
            <option value="EWS">EWS (₹500)</option>
            <option value="SC">SC (Waived ₹0)</option>
            <option value="ST">ST (Waived ₹0)</option>
            <option value="PWD">PWD (Waived ₹0)</option>
          </select>
          <label>
            Photo (PNG/JPG): <input type="file" accept="image/png,image/jpeg" onChange={handlePhotoFileChange} />
          </label>
          <label>
            Pref 1:{' '}
            <select value={pref1} onChange={(e) => setPref1(e.target.value)}>
              {DISTRICTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label>
            Pref 2:{' '}
            <select value={pref2} onChange={(e) => setPref2(e.target.value)}>
              {DISTRICTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label>
            Pref 3:{' '}
            <select value={pref3} onChange={(e) => setPref3(e.target.value)}>
              {DISTRICTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={requiresGroundFloor} onChange={(e) => setRequiresGroundFloor(e.target.checked)} />
            Ground Floor
          </label>
          <label>
            <input type="checkbox" checked={requiresScribe} onChange={(e) => setRequiresScribe(e.target.checked)} />
            Scribe
          </label>
          <button type="submit">Register &amp; Apply</button>
        </form>

        {currentApp && (
          <div style={{ marginTop: '1rem', padding: '0.75rem', background: '#f8fafc', borderRadius: 4 }}>
            <div><strong>Application:</strong> {currentApp.applicationNumber}</div>
            <div><strong>Status:</strong> {formatApplicationStatus(currentApp)}</div>
            <div><strong>Preferences:</strong> {currentApp.districtPref1}, {currentApp.districtPref2}, {currentApp.districtPref3}</div>
            <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {canPayFee && (
                <button type="button" onClick={() => void handlePayFee()}>
                  Pay ₹500 Fee
                </button>
              )}
              {currentApp.status === 'CONFIRMED' && (
                <button type="button" onClick={() => void handleCheckSeatAndAdmitCard()}>
                  Check Seat &amp; Admit Card Status
                </button>
              )}
              {admitCard && admitCard.status === 'ISSUED' && (
                <>
                  <button type="button" onClick={() => void handleDownloadAdmitCard()}>
                    Download Admit Card PDF (v{admitCard.cardVersion})
                  </button>
                  <button type="button" onClick={() => void handleVerifyQr()}>
                    Verify QR Publicly
                  </button>
                </>
              )}
            </div>
            {appSeatResult && <div style={{ marginTop: '0.5rem' }}><strong>Seat:</strong> {appSeatResult}</div>}
            {admitCard && (
              <div style={{ marginTop: '0.5rem' }}>
                <strong>Admit Card:</strong> {admitCard.status} (Roll: {admitCard.rollNumber}, v{admitCard.cardVersion})
              </div>
            )}
            {qrVerifyMessage && <div style={{ marginTop: '0.5rem' }}><strong>QR Check:</strong> {qrVerifyMessage}</div>}
          </div>
        )}
        {appMessage && <p style={{ marginTop: '0.75rem' }}>{appMessage}</p>}
      </section>

      <section style={{ marginTop: '2rem', padding: '1rem', border: '1px solid #cbd5e1', borderRadius: 6 }}>
        <h2>Examination Centres, Allocation &amp; Bulk Admit Cards</h2>
        <form onSubmit={handleCreateCentre} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="text" placeholder="Centre Code" value={centreCode} onChange={(e) => setCentreCode(e.target.value)} required />
          <input type="text" placeholder="Centre Name" value={centreName} onChange={(e) => setCentreName(e.target.value)} required />
          <select value={centreDistrict} onChange={(e) => setCentreDistrict(e.target.value)}>
            {DISTRICTS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <label>Seats/shift: <input type="number" min={1} max={1200} value={shiftSeats} onChange={(e) => setShiftSeats(Number(e.target.value))} style={{ width: 70 }} /></label>
          <label>GF: <input type="number" min={0} max={1200} value={shiftGfSeats} onChange={(e) => setShiftGfSeats(Number(e.target.value))} style={{ width: 60 }} /></label>
          <label>Scribe: <input type="number" min={0} max={1200} value={shiftScribeSeats} onChange={(e) => setShiftScribeSeats(Number(e.target.value))} style={{ width: 60 }} /></label>
          <button type="submit">Add Centre</button>
          <button type="button" onClick={() => void handleRunAllocation()}>Run Allocation</button>
          <button type="button" onClick={() => void handleGenerateAdmitCards()}>Generate Admit Cards</button>
          <button type="button" onClick={() => void refreshExaminationState()}>Refresh</button>
        </form>
        {examMessage && <p style={{ marginTop: '0.75rem' }}>{examMessage}</p>}

        <h3>Centres ({centres.length})</h3>
        <ul>
          {centres.map((c) => (
            <li key={c.id}>
              <strong>{c.code}</strong> ({c.districtCode}) — {c.name}:{' '}
              {c.shifts.map((s) => `${s.shiftCode} [${s.allocatedCount}/${s.totalSeats}, GF ${s.allocatedGroundFloor}/${s.groundFloorSeats}, Scribe ${s.allocatedScribe}/${s.scribeSeats}]`).join(' | ')}
            </li>
          ))}
        </ul>

        <h3>Recent Allocation Runs</h3>
        <ul>
          {runs.map((r) => (
            <li key={r.id}>
              {r.status} — {r.allocatedCount} allocated, {r.unallocatedCount} unallocated, {r.durationMs ?? 0}ms, hash: <code>{r.deterministicHash?.slice(0, 16) ?? 'pending'}</code>
            </li>
          ))}
        </ul>

        <h3>Admit Card Generation Batches</h3>
        <ul>
          {batches.map((b) => (
            <li key={b.id}>
              {b.status} — {b.issuedCount}/{b.totalCards} issued ({b.pendingCount} pending)
            </li>
          ))}
        </ul>
      </section>

      <section style={{ marginTop: '2rem', padding: '1rem', border: '1px solid #cbd5e1', borderRadius: 6 }}>
        <h2>Scanning Hub &amp; Resumable Answer Sheet Ingestion (Scenario 7)</h2>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.5rem' }}>
          <input value={hubCode} onChange={(e) => setHubCode(e.target.value)} placeholder="Hub Code (HUB-SCAN-01)" />
          <input value={batchKey} onChange={(e) => setBatchKey(e.target.value)} placeholder="Batch Key" />
          <input value={sheetCentreCode} onChange={(e) => setSheetCentreCode(e.target.value)} placeholder="Centre Code" />
          <input value={sheetShiftCode} onChange={(e) => setSheetShiftCode(e.target.value)} placeholder="Shift Code" />
          <input
            value={abortAfterSheets}
            onChange={(e) => setAbortAfterSheets(e.target.value)}
            placeholder="Interrupt after N sheets (optional)"
          />
          <label>
            <input
              type="checkbox"
              checked={useChunkedTransfer}
              onChange={(e) => setUseChunkedTransfer(e.target.checked)}
            />{' '}
            Byte-Chunked Upload
          </label>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() =>
              void runHubUpload({
                targetHubCode: hubCode,
                targetBatchKey: batchKey,
                abortCount: abortAfterSheets.trim() === '' ? null : Number(abortAfterSheets),
                label: 'Uploading batch from scanning hub',
              })
            }
          >
            Upload / Interrupt Batch
          </button>
          <button
            type="button"
            onClick={() =>
              void runHubUpload({
                targetHubCode: hubCode,
                targetBatchKey: batchKey,
                abortCount: null,
                label: 'Resuming interrupted batch',
              })
            }
          >
            Resume Interrupted Batch
          </button>
          <button
            type="button"
            onClick={() =>
              void runHubUpload({
                targetHubCode: `${hubCode}-DUP`,
                targetBatchKey: `${batchKey}-DUP-${Date.now().toString().slice(-4)}`,
                abortCount: null,
                label: 'Submitting duplicate batch',
              })
            }
          >
            Submit Duplicate Batch
          </button>
          <button type="button" onClick={() => void refreshEvaluationState()}>
            Refresh Ingestion Status
          </button>
        </div>

        {evalMessage && (
          <p style={{ marginTop: '0.75rem', padding: '0.5rem', background: '#f8fafc', borderRadius: 4 }}>
            {evalMessage}
          </p>
        )}

        <h3>Upload Batch Sessions ({evalBatches.length})</h3>
        <ul>
          {evalBatches.map((b) => (
            <li key={b.id}>
              <code>{b.batchKey}</code> ({b.hubCode} / {b.centreCode}) —{' '}
              <strong>{b.effectiveStatus}</strong> | received {b.receivedCount}/{b.expectedCount}, stored{' '}
              {b.storedCount}, deduped {b.deduplicatedCount}, ingested {b.ingestedCount}, dupBatchHits{' '}
              {b.duplicateBatchHits}
            </li>
          ))}
        </ul>

        <h3>Ingested Answer Sheets ({ingestedSheets.length})</h3>
        <ul>
          {ingestedSheets.slice(0, 20).map((s) => (
            <li key={s.id}>
              Roll <strong>{s.rollNumber}</strong> ({s.centreCode}/{s.shiftCode}) —{' '}
              <strong>{s.ingestionStatus}</strong> | dedupeHits: {s.duplicateUploadCount} | sha256:{' '}
              <code>{s.imageSha256.slice(0, 12)}</code> | <code>{s.s3Key}</code>
            </li>
          ))}
        </ul>
      </section>

      <section style={{ marginTop: '2rem', padding: '1rem', border: '1px solid #cbd5e1', borderRadius: 6 }}>
        <h2>Answer Keys, Re-Scoring &amp; Normalisation (Scenario 10)</h2>
        <p style={{ fontSize: '0.9rem', color: '#475569' }}>
          <strong>Controller Admin Preview</strong> (unpublished data isolated from candidates until final revised key publication)
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.5rem' }}>
          <input value={scoreScope} onChange={(e) => setScoreScope(e.target.value)} placeholder="Exam Scope (GLOBAL)" />
          <input value={keyShiftCode} onChange={(e) => setKeyShiftCode(e.target.value)} placeholder="Shift Code (SHIFT_1)" />
          <input value={diffRollNumber} onChange={(e) => setDiffRollNumber(e.target.value)} placeholder="Roll Number for Diff / Result" />
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
          <button type="button" onClick={() => void handlePublishProvisionalKey()}>
            Publish Provisional Key (v1)
          </button>
          <button type="button" onClick={() => void handleReviseKeyThreeAndDropOne()}>
            Revise Key (+3 edits, 1 drop)
          </button>
          <button type="button" onClick={() => void handleRunNormalisation()}>
            Run Normalisation
          </button>
          <button type="button" onClick={() => void handleInspectScoreDiff()}>
            Inspect Admin Marks Diff
          </button>
          <button type="button" onClick={() => void handlePublishFinalResults()}>
            Publish Final Results
          </button>
          <button type="button" onClick={() => void handleLookupCandidateResult()}>
            Candidate Result Lookup
          </button>
        </div>

        {scoreMessage && (
          <p style={{ marginTop: '0.75rem', padding: '0.5rem', background: '#f8fafc', borderRadius: 4 }}>
            {scoreMessage}
          </p>
        )}

        <h3>Answer Keys ({answerKeys.length}) &amp; Scoring Jobs ({scoringJobs.length})</h3>
        <ul>
          {answerKeys.map((k) => (
            <li key={k.id}>
              {k.scope}/{k.shiftCode} v{k.version} (<strong>{k.stage}</strong>)
              {k.revisionReason ? ` — ${k.revisionReason}` : ''}
            </li>
          ))}
          {scoringJobs.slice(0, 10).map((j) => (
            <li key={j.id}>
              Job {j.shiftCode} v{j.keyVersion} ({j.stage}): <strong>{j.status}</strong> ({j.scoredSheets}/{j.totalSheets} sheets)
            </li>
          ))}
        </ul>

        <h3>Normalisation Runs ({normRuns.length})</h3>
        <ul>
          {normRuns.map((n) => (
            <li key={n.id}>
              v{n.version} (<strong>{n.stage}</strong>) — {n.totalSheets} sheets | mean={n.overallMean}, sd={n.overallStdDev}
              {n.zeroStdDevFallback ? ' [zero-SD fallback]' : ''}
            </li>
          ))}
        </ul>

        {scoreDiff && (
          <div style={{ marginTop: '0.75rem', padding: '0.75rem', background: '#f8fafc', borderRadius: 4 }}>
            <strong>Marks Comparison Preview ({scoreDiff.rollNumber}):</strong>{' '}
            v{scoreDiff.fromVersion.keyVersion} raw={scoreDiff.fromVersion.rawMarks} → v{scoreDiff.toVersion.keyVersion} raw={scoreDiff.toVersion.rawMarks} (Δ {scoreDiff.rawDelta >= 0 ? '+' : ''}{scoreDiff.rawDelta})
            {scoreDiff.normalisedDelta !== null && (
              <> | normalised: {scoreDiff.fromVersion.normalisedMarks} → {scoreDiff.toVersion.normalisedMarks} (Δ {scoreDiff.normalisedDelta >= 0 ? '+' : ''}{scoreDiff.normalisedDelta})</>
            )}
            <ul>
              {scoreDiff.changedQuestions.map((cq) => (
                <li key={cq.questionNo}>{cq.reason}</li>
              ))}
            </ul>
          </div>
        )}

        {candidateResultJson && (
          <pre style={{ marginTop: '0.75rem', padding: '0.75rem', background: '#0f172a', color: '#e2e8f0', borderRadius: 4, overflowX: 'auto' }}>
            {candidateResultJson}
          </pre>
        )}
      </section>
    </main>
  );
}
