import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Award,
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
import { useAbortableLoader, useDelayedPending } from '../components/LoadingContext';
import {
  InlineRefreshBadge,
  JobStatusBanner,
  LoadingButton,
  SkeletonStatGrid,
} from '../components/LoadingPrimitives';
import { useToast } from '../components/ToastContext';
import { ApiError, apiJson, formatIst, formatIstDate, isAbortError } from '../lib/api';
import { ProtectedWorkspace } from '../components/ProtectedWorkspace';
import {
  AlertBanner,
  ConfirmDialog,
  DistrictSelect,
  EmptyState,
  StatusBadge,
} from '../components/UiPrimitives';

type CandidateSection =
  | 'overview'
  | 'application'
  | 'payment'
  | 'admit-card'
  | 'results'
  | 'objections'
  | 'notifications';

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

interface ApplicationDraft {
  step: number;
  districtPref1?: string;
  districtPref2?: string;
  districtPref3?: string;
}

interface ProvisionalKeyQuestion {
  questionNo: number;
  correctOptions: Array<'A' | 'B' | 'C' | 'D'>;
  isDropped: boolean;
}

interface ProvisionalKeyView {
  provisionalKeyAvailable: boolean;
  objectionEligible: boolean;
  reason: string;
  rollNumber: string | null;
  examScope: string | null;
  shiftCode: string | null;
  answerKeyId?: string;
  keyVersion: number | null;
  publishedAt: string | null;
  questions: ProvisionalKeyQuestion[];
}

function draftStorageKey(candidateId: string): string {
  return `ph_candidate_draft_${candidateId}`;
}

const DEFAULT_DISTRICTS = ['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10'];
const CATEGORIES = ['GENERAL', 'OBC', 'EWS', 'SC', 'ST'] as const;
const WAIVER_CATEGORIES = new Set(['SC', 'ST', 'PWD']);

const SECTION_TITLES: Record<CandidateSection, string> = {
  overview: 'Overview',
  application: 'My Application',
  payment: 'Payment & Fee',
  'admit-card': 'Seat & Admit Card',
  results: 'Results & Marks',
  objections: 'Objections',
  notifications: 'Notifications',
};

const APPLICATION_STEPS: Array<{ title: string; subtitle: string; description: string }> = [
  {
    title: 'Personal Details',
    subtitle: 'Identity & contact info',
    description: 'Confirm your legal name, mobile number, and date of birth saved with your account.',
  },
  {
    title: 'Category & Fee',
    subtitle: 'Reservation & waiver check',
    description: 'Select your reservation category and indicate PwD eligibility to calculate your applicable fee.',
  },
  {
    title: 'Photograph',
    subtitle: 'Passport image on file',
    description: 'Ensure a passport-size PNG or JPEG photograph is attached for your admit card.',
  },
  {
    title: 'District Preferences',
    subtitle: 'Three distinct districts',
    description: 'Choose three distinct examination districts in priority order.',
  },
  {
    title: 'Accessibility',
    subtitle: 'Ground-floor & scribe',
    description: 'Request ground-floor room access or scribe assistance when eligible.',
  },
  {
    title: 'Review & Submit',
    subtitle: 'Final verification',
    description: 'Review your application details carefully before submitting.',
  },
];

function parseSection(raw: string | null): CandidateSection {
  if (
    raw === 'application' ||
    raw === 'payment' ||
    raw === 'admit-card' ||
    raw === 'results' ||
    raw === 'objections' ||
    raw === 'notifications'
  ) {
    return raw;
  }
  return 'overview';
}

export function CandidatePortalPage() {
  const { user, candidate, refreshMe } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();

  const section = parseSection(searchParams.get('section'));
  const [districts, setDistricts] = useState<string[]>(DEFAULT_DISTRICTS);

  const [appDetails, setAppDetails] = useState<DetailedApplication | null>(null);
  const [allocData, setAllocData] = useState<AllocationDetailsResponse | null>(null);
  const [admitCard, setAdmitCard] = useState<AdmitCardDetails | null>(null);
  const [publishedResult, setPublishedResult] = useState<PublishedResultDetails | null>(null);
  const [resultStatusMsg, setResultStatusMsg] = useState<string>('Checking result visibility...');
  const [showPdfPreview, setShowPdfPreview] = useState(false);

  // Saved draft & wizard form state (persists across navigation, refresh & login for incomplete applications)
  const hydratedCandidateIdRef = useRef<string | null>(null);
  const [step, setStep] = useState(1);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('1998-06-15');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('GENERAL');
  const [isPwd, setIsPwd] = useState(false);
  const [pref1, setPref1] = useState('D01');
  const [pref2, setPref2] = useState('D02');
  const [pref3, setPref3] = useState('D03');
  const [requiresGroundFloor, setRequiresGroundFloor] = useState(false);
  const [requiresScribe, setRequiresScribe] = useState(false);

  // Photograph selection & explicit Change Photograph toggle
  const [editingPhoto, setEditingPhoto] = useState(false);
  const [photoBase64, setPhotoBase64] = useState('');
  const [photoFileName, setPhotoFileName] = useState('');
  const [photoVersion, setPhotoVersion] = useState(1);

  const [busy, setBusy] = useState(false);
  const [lifecycleLoading, setLifecycleLoading] = useState(true);
  const [hasLoadedLifecycle, setHasLoadedLifecycle] = useState(false);
  const [error, setError] = useState('');
  const [confirmPayOpen, setConfirmPayOpen] = useState(false);
  const lifecycleLoader = useAbortableLoader();
  const initialLifecycleLoadDelay = useDelayedPending(!hasLoadedLifecycle && lifecycleLoading);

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
  const [provisionalKeyView, setProvisionalKeyView] = useState<ProvisionalKeyView | null>(null);
  const [keyQuestionFilter, setKeyQuestionFilter] = useState<'1-50' | '51-100' | '101-150' | 'dropped' | 'all'>('1-50');
  const [keyQuestionSearch, setKeyQuestionSearch] = useState('');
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

  // Hydrate candidate profile & persisted draft ONCE per candidateId so background refreshes never overwrite edits
  useEffect(() => {
    if (!candidate) {
      hydratedCandidateIdRef.current = null;
      setDraftLoaded(false);
      return;
    }

    if (candidate.application) {
      try {
        sessionStorage.removeItem(draftStorageKey(candidate.id));
      } catch {
        // ignore storage restrictions
      }
    }

    if (hydratedCandidateIdRef.current === candidate.id) {
      return;
    }
    hydratedCandidateIdRef.current = candidate.id;

    setFullName(candidate.fullName);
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

    if (candidate.application) {
      setDraftLoaded(true);
      return;
    }

    type LocalDraftState = {
      step?: number;
      fullName?: string;
      phone?: string;
      dob?: string;
      category?: (typeof CATEGORIES)[number];
      isPwd?: boolean;
      pref1?: string;
      pref2?: string;
      pref3?: string;
      requiresGroundFloor?: boolean;
      requiresScribe?: boolean;
    };
    let parsedLocalDraft: LocalDraftState | null = null;
    try {
      const raw = sessionStorage.getItem(draftStorageKey(candidate.id));
      if (raw) {
        parsedLocalDraft = JSON.parse(raw) as LocalDraftState;
      }
    } catch {
      parsedLocalDraft = null;
    }

    const localDraft = parsedLocalDraft;
    if (localDraft) {
      if (typeof localDraft.step === 'number') {
        setStep(Math.max(1, Math.min(APPLICATION_STEPS.length, localDraft.step)));
      }
      if (typeof localDraft.fullName === 'string') setFullName(localDraft.fullName);
      if (typeof localDraft.phone === 'string') setPhone(localDraft.phone);
      if (typeof localDraft.dob === 'string') setDob(localDraft.dob);
      if (localDraft.category && CATEGORIES.includes(localDraft.category)) {
        setCategory(localDraft.category);
      }
      if (typeof localDraft.isPwd === 'boolean') setIsPwd(localDraft.isPwd);
      if (localDraft.pref1) setPref1(localDraft.pref1);
      if (localDraft.pref2) setPref2(localDraft.pref2);
      if (localDraft.pref3) setPref3(localDraft.pref3);
      if (typeof localDraft.requiresGroundFloor === 'boolean') {
        setRequiresGroundFloor(localDraft.requiresGroundFloor);
      }
      if (typeof localDraft.requiresScribe === 'boolean') {
        setRequiresScribe(localDraft.requiresScribe);
      }
    }

    let active = true;
    apiJson<{ draft: ApplicationDraft | null }>(`/api/v1/candidates/${candidate.id}/draft`)
      .then((res) => {
        if (!active) return;
        if (res.draft && !localDraft) {
          setStep(Math.max(1, Math.min(APPLICATION_STEPS.length, res.draft.step)));
          if (res.draft.districtPref1) setPref1(res.draft.districtPref1);
          if (res.draft.districtPref2) setPref2(res.draft.districtPref2);
          if (res.draft.districtPref3) setPref3(res.draft.districtPref3);
        } else if (res.draft && localDraft) {
          if (typeof localDraft.step !== 'number') {
            setStep(Math.max(1, Math.min(APPLICATION_STEPS.length, res.draft.step)));
          }
          if (!localDraft.pref1 && res.draft.districtPref1) setPref1(res.draft.districtPref1);
          if (!localDraft.pref2 && res.draft.districtPref2) setPref2(res.draft.districtPref2);
          if (!localDraft.pref3 && res.draft.districtPref3) setPref3(res.draft.districtPref3);
        }
        setDraftLoaded(true);
      })
      .catch(() => {
        if (active) setDraftLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [candidate]);

  // Continuously persist incomplete form progress (never raw photo bytes) across navigation, refresh & re-login
  useEffect(() => {
    if (!candidate || candidate.application || !draftLoaded) return;
    try {
      sessionStorage.setItem(
        draftStorageKey(candidate.id),
        JSON.stringify({
          step,
          fullName,
          phone,
          dob,
          category,
          isPwd,
          pref1,
          pref2,
          pref3,
          requiresGroundFloor,
          requiresScribe,
        }),
      );
    } catch {
      // ignore storage errors
    }

    const timer = window.setTimeout(() => {
      const distinctPrefs = new Set([pref1, pref2, pref3]).size === 3;
      void apiJson(`/api/v1/candidates/${candidate.id}/draft`, {
        method: 'PUT',
        trackLoading: false,
        body: JSON.stringify({
          step,
          ...(distinctPrefs
            ? { districtPref1: pref1, districtPref2: pref2, districtPref3: pref3 }
            : {}),
        }),
      }).catch(() => undefined);

      if (fullName.trim().length >= 2 && phone.trim().length >= 8 && dob) {
        void apiJson(`/api/v1/candidates/${candidate.id}`, {
          method: 'PATCH',
          trackLoading: false,
          body: JSON.stringify({
            fullName: fullName.trim(),
            phone: phone.trim(),
            dob,
            category,
            isPwd,
            requiresGroundFloor,
            requiresScribe: isPwd ? requiresScribe : false,
          }),
        }).catch(() => undefined);
      }
    }, 450);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    candidate,
    draftLoaded,
    step,
    fullName,
    phone,
    dob,
    category,
    isPwd,
    pref1,
    pref2,
    pref3,
    requiresGroundFloor,
    requiresScribe,
  ]);

  const loadCandidateLifecycle = useCallback(
    async (options?: { background?: boolean }) => {
      if (!candidate?.id) return;
      const { signal, isCurrent } = lifecycleLoader.begin();
      const trackLoading = !options?.background;
      if (trackLoading) setLifecycleLoading(true);

      try {
        const notifRes = await apiJson<{ items: typeof notifications }>(
          '/api/v1/notifications/deliveries?limit=25',
          { signal, trackLoading },
        ).catch((err) => {
          if (isAbortError(err)) throw err;
          return { items: [] };
        });
        if (!isCurrent()) return;
        setNotifications(notifRes.items);

        if (!candidate.application?.id) {
          setAppDetails(null);
          setAllocData(null);
          setAdmitCard(null);
          setPublishedResult(null);
          setProvisionalKeyView(null);
          setObjections([]);
          setResultStatusMsg('Results become visible after application, examination, and final release.');
          setHasLoadedLifecycle(true);
          return;
        }

        const appId = candidate.application.id;
        try {
          const detailedApp = await apiJson<DetailedApplication>(`/api/v1/applications/${appId}`, {
            signal,
            trackLoading,
          });
          if (!isCurrent()) return;
          setAppDetails(detailedApp);
        } catch (err) {
          if (isAbortError(err)) throw err;
          if (!isCurrent()) return;
          setAppDetails(null);
        }

        let rollNumber: string | null = null;
        try {
          const alloc = await apiJson<AllocationDetailsResponse>(
            `/api/v1/examination/allocations/by-application/${appId}`,
            { signal, trackLoading },
          );
          if (!isCurrent()) return;
          setAllocData(alloc);
          rollNumber = alloc.allocation?.rollNumber ?? null;
        } catch (err) {
          if (isAbortError(err)) throw err;
          if (!isCurrent()) return;
          setAllocData(null);
        }

        try {
          const card = await apiJson<AdmitCardDetails>(
            `/api/v1/examination/admit-cards/by-application/${appId}`,
            { signal, trackLoading },
          );
          if (!isCurrent()) return;
          setAdmitCard(card);
        } catch (err) {
          if (isAbortError(err)) throw err;
          if (!isCurrent()) return;
          setAdmitCard(null);
        }

        if (rollNumber) {
          try {
            const provView = await apiJson<ProvisionalKeyView>(
              `/api/v1/evaluation/candidate/provisional-key?rollNumber=${encodeURIComponent(rollNumber)}`,
              { signal, trackLoading },
            );
            if (!isCurrent()) return;
            setProvisionalKeyView(provView);
          } catch (err) {
            if (isAbortError(err)) throw err;
            if (!isCurrent()) return;
            setProvisionalKeyView(null);
          }

          try {
            const resData = await apiJson<PublishedResultDetails>(
              `/api/v1/results/by-roll/${encodeURIComponent(rollNumber)}`,
              { signal, trackLoading },
            );
            if (!isCurrent()) return;
            setPublishedResult(resData);
            setResultStatusMsg('Final results published.');
          } catch (err) {
            if (isAbortError(err)) throw err;
            if (!isCurrent()) return;
            setPublishedResult(null);
            setResultStatusMsg(
              err instanceof ApiError && err.status === 403
                ? 'Results have not been released yet.'
                : 'Evaluation results are not available yet.',
            );
          }
        } else {
          setProvisionalKeyView(null);
          setPublishedResult(null);
          setResultStatusMsg('Awaiting seat allocation and examination.');
        }

        try {
          const objRes = await apiJson<{ items: typeof objections }>(
            '/api/v1/evaluation/objections?limit=25',
            { signal, trackLoading },
          ).catch((err) => {
            if (isAbortError(err)) throw err;
            return { items: [] };
          });
          if (!isCurrent()) return;
          setObjections(objRes.items);
        } catch (err) {
          if (isAbortError(err)) throw err;
          if (!isCurrent()) return;
          setObjections([]);
        }
        if (isCurrent()) {
          setHasLoadedLifecycle(true);
        }
      } catch (err) {
        if (!isAbortError(err) && isCurrent()) {
          setHasLoadedLifecycle(true);
        }
      } finally {
        if (trackLoading && isCurrent()) {
          setLifecycleLoading(false);
        }
      }
    },
    [candidate?.id, candidate?.application?.id, lifecycleLoader],
  );

  useEffect(() => {
    void loadCandidateLifecycle();
  }, [loadCandidateLifecycle]);

  useEffect(() => {
    if (admitCard?.status !== 'PENDING') return;
    const timer = setInterval(() => {
      void loadCandidateLifecycle({ background: true });
    }, 2000);
    return () => clearInterval(timer);
  }, [admitCard?.status, loadCandidateLifecycle]);

  async function refreshWorkspace() {
    await refreshMe();
    await loadCandidateLifecycle();
  }

  function handlePhotoFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setError('Photograph must be a valid PNG or JPEG image.');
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

  async function uploadPendingPhotoIfSelected(): Promise<boolean> {
    if (!candidate || !photoBase64) return false;
    await apiJson(`/api/v1/candidates/${candidate.id}/photo`, {
      method: 'POST',
      body: JSON.stringify({ imageBase64: photoBase64 }),
    });
    setPhotoBase64('');
    setPhotoFileName('');
    setEditingPhoto(false);
    setPhotoVersion((v) => v + 1);
    return true;
  }

  async function saveProgressAndGoToStep(
    nextStep: number,
    options?: { updateProfile?: boolean; savePrefs?: boolean; uploadPendingPhoto?: boolean },
  ) {
    if (!candidate) return;
    setError('');
    setBusy(true);
    try {
      if (options?.uploadPendingPhoto && photoBase64) {
        await uploadPendingPhotoIfSelected();
      }
      if (options?.updateProfile && !candidate.application) {
        await apiJson(`/api/v1/candidates/${candidate.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fullName: fullName.trim(),
            phone: phone.trim(),
            dob,
            category,
            isPwd,
            requiresGroundFloor,
            requiresScribe: isPwd ? requiresScribe : false,
          }),
        });
      }
      await apiJson(`/api/v1/candidates/${candidate.id}/draft`, {
        method: 'PUT',
        body: JSON.stringify({
          step: nextStep,
          ...(options?.savePrefs
            ? { districtPref1: pref1, districtPref2: pref2, districtPref3: pref3 }
            : {}),
        }),
      });
      await refreshMe();
      setStep(nextStep);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save progress');
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePhoto() {
    if (!candidate || !photoBase64) return;
    setError('');
    setBusy(true);
    try {
      await uploadPendingPhotoIfSelected();
      await refreshMe();
      await loadCandidateLifecycle();
      toast.showSuccess(
        admitCard
          ? 'Photograph updated. Priority replacement admit card queued and any previous version has been invalidated.'
          : 'Photograph saved securely.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photograph upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitApplication() {
    if (!candidate) return;
    setError('');
    if (new Set([pref1, pref2, pref3]).size !== 3) {
      setError('All three district preferences must be distinct.');
      return;
    }

    setBusy(true);
    try {
      await apiJson(`/api/v1/candidates/${candidate.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: fullName.trim(),
          phone: phone.trim(),
          dob,
          category,
          isPwd,
          requiresGroundFloor,
          requiresScribe: isPwd ? requiresScribe : false,
        }),
      });

      if (photoBase64) {
        await apiJson(`/api/v1/candidates/${candidate.id}/photo`, {
          method: 'POST',
          body: JSON.stringify({ imageBase64: photoBase64 }),
        });
        setPhotoBase64('');
        setPhotoFileName('');
        setPhotoVersion((v) => v + 1);
      }

      const appRes = await apiJson<DetailedApplication>('/api/v1/applications', {
        method: 'POST',
        body: JSON.stringify({
          candidateId: candidate.id,
          districtPref1: pref1,
          districtPref2: pref2,
          districtPref3: pref3,
        }),
      });

      await refreshMe();
      await loadCandidateLifecycle();

      try {
        sessionStorage.removeItem(draftStorageKey(candidate.id));
      } catch {
        // ignore storage errors
      }

      if (appRes.feeWaiverEligible) {
        toast.showSuccess(
          `Application ${appRes.applicationNumber} confirmed with ₹0 full fee waiver.`,
        );
      } else {
        toast.showSuccess(
          `Application ${appRes.applicationNumber} submitted. Complete your ₹500 fee payment to confirm.`,
        );
        navigate('/candidate?section=payment');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Application submission failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleInitiateOrRetryPayment(appId: string, existingIntents: PaymentIntentRecord[]) {
    setError('');
    setBusy(true);
    try {
      const pending = existingIntents.find((p) => p.status === 'PENDING_GATEWAY');
      if (pending) {
        setError('A payment attempt is already pending verification. Verify status below before retrying.');
        return;
      }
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
        toast.showSuccess('₹500 examination fee confirmed. Your application is now confirmed.');
      } else if (res.paymentIntent?.status === 'PENDING_GATEWAY') {
        toast.showWarning(
          res.message ??
            'Payment confirmation delayed. Use Verify Payment Status to confirm without duplicate charge.',
        );
      } else {
        setError(res.paymentIntent?.lastError ?? res.message ?? 'Payment attempt was not completed.');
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
    setBusy(true);
    try {
      const res = await apiJson<{ status: string; reconciliationNote?: string }>(
        `/api/v1/payments/${intentId}/reconcile`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      await refreshMe();
      await loadCandidateLifecycle();
      if (res.status === 'CAPTURED') {
        toast.showSuccess('Payment verified and captured. Your application is confirmed.');
      } else {
        toast.showInfo(`Payment status checked: ${res.status}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment verification failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitAndPayObjection(e: FormEvent) {
    e.preventDefault();
    if (!allocData?.allocation?.rollNumber || !provisionalKeyView?.provisionalKeyAvailable) return;
    setError('');
    setBusy(true);
    try {
      const created = await apiJson<{ objection: { id: string } }>('/api/v1/evaluation/objections', {
        method: 'POST',
        body: JSON.stringify({
          ...(provisionalKeyView.answerKeyId ? { answerKeyId: provisionalKeyView.answerKeyId } : {}),
          ...(provisionalKeyView.examScope ? { scope: provisionalKeyView.examScope } : {}),
          shiftCode: provisionalKeyView.shiftCode ?? allocData.allocation.centreShift.shiftCode,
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
      toast.showSuccess(`Objection for Q${objQuestionNo} submitted and ₹100 fee confirmed.`);
      await loadCandidateLifecycle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Objection submission failed');
    } finally {
      setBusy(false);
    }
  }

  async function handlePayExistingObjection(objectionId: string) {
    setError('');
    setBusy(true);
    try {
      await apiJson(`/api/v1/payments/objections/${objectionId}/pay`, {
        method: 'POST',
        headers: { 'idempotency-key': `web-obj-${objectionId}` },
        body: JSON.stringify({}),
      });
      toast.showSuccess('₹100 objection fee confirmed.');
      await loadCandidateLifecycle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Objection payment failed');
    } finally {
      setBusy(false);
    }
  }

  const activeApp = appDetails ?? candidate?.application ?? null;
  const intents = appDetails?.paymentIntents ?? candidate?.application?.paymentIntents ?? [];
  const pendingIntent = intents.find((p) => p.status === 'PENDING_GATEWAY');
  const capturedIntent = intents.find((p) => p.status === 'CAPTURED');

  // Fee status label for Overview & Payment
  const feeStatusInfo = !activeApp
    ? {
        label: WAIVER_CATEGORIES.has(category) || isPwd ? 'Waiver Eligible (₹0)' : '₹500 Upon Submission',
        tone: 'neutral' as const,
      }
    : activeApp.feeWaiverEligible
      ? { label: 'Waived (₹0)', tone: 'success' as const }
      : activeApp.status === 'CONFIRMED'
        ? { label: 'Paid (₹500)', tone: 'success' as const }
        : pendingIntent
          ? { label: 'Verification Pending', tone: 'warning' as const }
          : { label: 'Payment Due (₹500)', tone: 'error' as const };

  // Lifecycle current status + Next Action CTA for Overview
  const lifecycleChips = [
    { label: 'Account', done: Boolean(candidate), current: false },
    { label: 'Application', done: Boolean(activeApp), current: !activeApp },
    {
      label: 'Fee Confirmation',
      done: activeApp?.status === 'CONFIRMED',
      current: Boolean(activeApp) && activeApp?.status !== 'CONFIRMED',
    },
    {
      label: 'Seat Allocation',
      done: allocData?.allocation?.status === 'ACTIVE',
      current: activeApp?.status === 'CONFIRMED' && allocData?.allocation?.status !== 'ACTIVE',
    },
    {
      label: 'Admit Card',
      done: admitCard?.status === 'ISSUED',
      current: allocData?.allocation?.status === 'ACTIVE' && admitCard?.status !== 'ISSUED',
    },
    {
      label: 'Published Result',
      done: Boolean(publishedResult?.published),
      current: admitCard?.status === 'ISSUED' && !publishedResult?.published,
    },
  ];

  const currentStageLabel = publishedResult?.published
    ? 'Results Published'
    : admitCard?.status === 'ISSUED'
      ? 'Admit Card Issued'
      : allocData?.allocation?.status === 'ACTIVE'
        ? 'Seat Allocated (Admit Card Pending)'
        : allocData?.applicant?.eligibilityStatus === 'UNALLOCATED'
          ? 'Allocation Pending'
          : activeApp?.status === 'CONFIRMED'
            ? 'Application Confirmed — Awaiting Allocation'
            : activeApp
              ? 'Fee Payment Pending'
              : 'Application Incomplete';

  const nextAction = !activeApp
    ? {
        title: 'Complete Your Examination Application',
        description:
          'Enter category & PwD eligibility, attach your passport photograph, select three district preferences, and submit.',
        cta: 'Go to My Application',
        to: '/candidate?section=application',
      }
    : activeApp.status !== 'CONFIRMED'
      ? {
          title: pendingIntent ? 'Verify Pending Fee Payment' : 'Pay ₹500 Examination Fee',
          description: pendingIntent
            ? 'Your fee payment is awaiting verification. Check status in Payment & Fee.'
            : 'Complete the ₹500 examination fee to enter the seat allocation pool.',
          cta: 'Go to Payment & Fee',
          to: '/candidate?section=payment',
        }
      : !candidate?.photoKey
        ? {
            title: 'Upload Passport Photograph',
            description:
              'Your application is confirmed, but a passport photograph is required before your admit card PDF can be generated.',
            cta: 'Upload Photo in My Application',
            to: '/candidate?section=application',
          }
        : publishedResult?.published
          ? {
              title: 'View Published Score & Merit Rank',
              description:
                'Final results have been released. Inspect your normalised marks, rank, and question-wise score explanation.',
              cta: 'View Results & Marks',
              to: '/candidate?section=results',
            }
          : admitCard?.status === 'ISSUED'
            ? {
                title: 'Download Your Admit Card',
                description:
                  'Your hall ticket is issued and ready. Review your allotted centre, shift timing, and download the PDF.',
                cta: 'Open Seat & Admit Card',
                to: '/candidate?section=admit-card',
              }
            : {
                title:
                  allocData?.applicant?.eligibilityStatus === 'UNALLOCATED'
                    ? 'Seat Allocation Pending Review'
                    : 'Track Seat Allocation Status',
                description:
                  allocData?.applicant?.unallocatedReason ??
                  'Your application is confirmed and queued for seat allocation.',
                cta: 'View Seat & Admit Card',
                to: '/candidate?section=admit-card',
              };

  const photoSrc = candidate?.photoKey
    ? `/api/v1/candidates/${candidate.id}/photo?v=${photoVersion}`
    : null;

  const headerActions = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <InlineRefreshBadge active={hasLoadedLifecycle && lifecycleLoading} label="Updating..." />
      <LoadingButton
        type="button"
        className="ph-btn ph-btn-sm"
        busy={lifecycleLoading}
        pendingLabel="Refreshing..."
        onClick={() => void refreshWorkspace()}
      >
        <RefreshCw size={14} /> Refresh
      </LoadingButton>
    </div>
  );

  return (
    <ProtectedWorkspace
      title={SECTION_TITLES[section]}
      headerActions={headerActions}
      allowedRoles={['CANDIDATE']}
      portalName="Candidate Workspace"
    >
      {error && <AlertBanner tone="error">{error}</AlertBanner>}

      {/* 1. OVERVIEW */}
      {section === 'overview' && (
        initialLifecycleLoadDelay ? (
          <SkeletonStatGrid count={4} />
        ) : (
        <>
          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
              <div>
                <h2 className="ph-h2" style={{ margin: 0 }}>
                  Welcome, {candidate?.fullName ?? user?.fullName}
                </h2>
                <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                  {activeApp
                    ? `Application No: ${activeApp.applicationNumber}`
                    : 'Examination application not submitted yet'}
                </div>
              </div>
              <StatusBadge tone={activeApp?.status === 'CONFIRMED' ? 'success' : activeApp ? 'warning' : 'neutral'}>
                {activeApp ? (activeApp.status === 'CONFIRMED' ? 'Confirmed' : 'Payment Pending') : 'Incomplete'}
              </StatusBadge>
            </div>

            <div className="ph-grid ph-grid-4">
              <div className="ph-stat-card">
                <div className="ph-stat-label">Application Number</div>
                <div className="ph-stat-value ph-mono" style={{ fontSize: '1.08rem' }}>
                  {activeApp?.applicationNumber ?? 'Pending'}
                </div>
              </div>
              <div className="ph-stat-card">
                <div className="ph-stat-label">Application Status</div>
                <div style={{ marginTop: '0.4rem' }}>
                  <StatusBadge tone={activeApp?.status === 'CONFIRMED' ? 'success' : activeApp ? 'warning' : 'neutral'}>
                    {activeApp ? activeApp.status.replace(/_/g, ' ') : 'Not Submitted'}
                  </StatusBadge>
                </div>
              </div>
              <div className="ph-stat-card">
                <div className="ph-stat-label">Fee Status</div>
                <div style={{ marginTop: '0.4rem' }}>
                  <StatusBadge tone={feeStatusInfo.tone}>{feeStatusInfo.label}</StatusBadge>
                </div>
              </div>
              <div className="ph-stat-card">
                <div className="ph-stat-label">Current Stage</div>
                <div style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--color-navy)', marginTop: '0.35rem' }}>
                  {currentStageLabel}
                </div>
              </div>
            </div>
          </section>

          <section className="ph-card">
            <h2 className="ph-h2">Examination Lifecycle Summary</h2>
            <div className="ph-lifecycle-strip">
              {lifecycleChips.map((chip, idx) => (
                <div
                  key={chip.label}
                  className={`ph-lifecycle-chip${chip.done ? ' done' : chip.current ? ' current' : ''}`}
                >
                  <span>{chip.done ? '✓' : `${idx + 1}.`}</span>
                  <span>{chip.label}</span>
                </div>
              ))}
            </div>
          </section>

          <div className="ph-grid ph-grid-2">
            <section className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '0.75rem' }}>
              <div>
                <div className="ph-stat-label" style={{ marginBottom: '0.25rem' }}>Next Required Action</div>
                <h2 className="ph-h2" style={{ marginBottom: '0.35rem' }}>{nextAction.title}</h2>
                <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                  {nextAction.description}
                </p>
              </div>
              <div>
                <Link to={nextAction.to} className="ph-btn ph-btn-primary ph-btn-sm">
                  {nextAction.cta} <ArrowRight size={14} />
                </Link>
              </div>
            </section>

            <section className="ph-card" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
                <h2 className="ph-h2" style={{ margin: 0 }}>Important Updates</h2>
                <Link to="/candidate?section=notifications" style={{ fontSize: '0.82rem', fontWeight: 600 }}>
                  View All
                </Link>
              </div>
              {notifications.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--color-text-muted)' }}>
                  No candidate-specific alerts yet. Official notifications for admit card release, centre updates, and result publication will appear here.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {notifications.slice(0, 3).map((n) => (
                    <div
                      key={n.id}
                      style={{
                        paddingBottom: '0.5rem',
                        borderBottom: '1px solid var(--color-border)',
                        fontSize: '0.83rem',
                      }}
                    >
                      <div style={{ color: 'var(--color-text)' }}>{n.messageBody}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                        {formatIst(n.confirmedAt ?? n.sentAt)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
        )
      )}

      {/* 2. MY APPLICATION */}
      {section === 'application' && (
        activeApp ? (
          <div className="ph-grid ph-grid-2" style={{ alignItems: 'start' }}>
            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div>
                  <h2 className="ph-h2" style={{ margin: 0 }}>Submitted Application Details</h2>
                  <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                    Submitted: {formatIst(activeApp.submittedAt)}
                  </div>
                </div>
                <StatusBadge tone={activeApp.status === 'CONFIRMED' ? 'success' : 'warning'}>
                  {activeApp.status.replace(/_/g, ' ')}
                </StatusBadge>
              </div>

              {activeApp.status === 'PAYMENT_PENDING' && (
                <AlertBanner tone="warning" title="Fee Payment Pending">
                  Your application details are saved, but examination fee confirmation is still pending.{' '}
                  <Link to="/candidate?section=payment" style={{ fontWeight: 600 }}>Complete payment now</Link>.
                </AlertBanner>
              )}

              <div className="ph-table-wrap">
                <table className="ph-table">
                  <tbody>
                    <tr><th>Application Number</th><td className="ph-mono">{activeApp.applicationNumber}</td></tr>
                    <tr><th>Full Name</th><td>{candidate?.fullName}</td></tr>
                    <tr><th>Email / Mobile</th><td>{candidate?.email} / {candidate?.phone}</td></tr>
                    <tr><th>Date of Birth</th><td>{formatIstDate(candidate?.dob)}</td></tr>
                    <tr>
                      <th>Category</th>
                      <td>{candidate?.category === 'PWD' ? 'GENERAL' : candidate?.category}</td>
                    </tr>
                    <tr>
                      <th>PwD Status</th>
                      <td>{(candidate?.isPwd || candidate?.category === 'PWD') ? 'Yes (Benchmark Disability)' : 'No'}</td>
                    </tr>
                    <tr>
                      <th>District Preferences</th>
                      <td className="ph-mono">
                        1: {activeApp.districtPref1}, 2: {activeApp.districtPref2}, 3: {activeApp.districtPref3}
                      </td>
                    </tr>
                    <tr>
                      <th>Accessibility Support</th>
                      <td>
                        {candidate?.requiresGroundFloor || candidate?.requiresScribe
                          ? [
                              candidate?.requiresGroundFloor ? 'Ground-Floor Seat Requested' : null,
                              candidate?.requiresScribe ? 'Scribe Assistance Requested' : null,
                            ]
                              .filter(Boolean)
                              .join(' + ')
                          : 'Standard Seat (No special accommodation)'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {candidate?.requiresGroundFloor && (
                <p style={{ margin: '0.75rem 0 0', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Note: Ground-floor seating is assigned based on verified centre availability. Allocation remains pending if suitable ground-floor seating is unavailable.
                </p>
              )}
            </section>

            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                <h2 className="ph-h2" style={{ margin: 0 }}>Candidate Photograph</h2>
                <StatusBadge tone={photoSrc ? 'success' : 'warning'}>
                  {photoSrc ? 'On File' : 'Missing'}
                </StatusBadge>
              </div>

              {photoSrc ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '0.85rem', flexWrap: 'wrap' }}>
                  <img
                    src={photoSrc}
                    alt="Uploaded candidate passport photograph"
                    style={{
                      width: 96,
                      height: 96,
                      objectFit: 'cover',
                      borderRadius: 6,
                      border: '1px solid var(--color-border)',
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontWeight: 600, color: 'var(--color-navy)', fontSize: '0.9rem' }}>
                      Valid photograph saved
                    </div>
                    <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                      This photograph is embedded on your admit card.
                      {admitCard ? ' Updating your photo automatically triggers a priority replacement admit card and invalidates any previous card version.' : ''}
                    </p>
                  </div>
                </div>
              ) : (
                <AlertBanner tone="warning" title="Photograph Required for Admit Card">
                  Upload a passport-size PNG or JPEG photograph so your admit card can be generated once seats are allocated.
                </AlertBanner>
              )}

              {!editingPhoto ? (
                <button
                  type="button"
                  className={photoSrc ? 'ph-btn ph-btn-sm' : 'ph-btn ph-btn-primary ph-btn-sm'}
                  onClick={() => {
                    setEditingPhoto(true);
                    setPhotoBase64('');
                    setPhotoFileName('');
                  }}
                >
                  <Upload size={14} /> {photoSrc ? 'Change Photograph' : 'Upload Photograph'}
                </button>
              ) : (
                <div className="ph-panel-beige" style={{ marginBottom: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: '0.85rem', marginBottom: '0.45rem' }}>
                    {photoSrc ? 'Select Replacement Photograph (PNG/JPEG)' : 'Select Photograph (PNG/JPEG)'}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input type="file" accept="image/png,image/jpeg" onChange={handlePhotoFile} />
                    {photoFileName && (
                      <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                        Selected: {photoFileName}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.65rem', flexWrap: 'wrap' }}>
                    <LoadingButton
                      type="button"
                      className="ph-btn ph-btn-sm ph-btn-primary"
                      busy={busy}
                      disabled={!photoBase64}
                      pendingLabel="Uploading..."
                      onClick={() => void handleSavePhoto()}
                    >
                      <Upload size={14} /> Save Photograph
                    </LoadingButton>
                    <button
                      type="button"
                      className="ph-btn ph-btn-sm"
                      disabled={busy}
                      onClick={() => {
                        setEditingPhoto(false);
                        setPhotoBase64('');
                        setPhotoFileName('');
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="ph-wizard-shell">
            <aside className="ph-wizard-rail" aria-label="Application completion steps">
              <div className="ph-wizard-rail-head">
                <strong style={{ color: 'var(--color-navy)', fontSize: '0.92rem' }}>Application Steps</strong>
                <StatusBadge tone="info">{`Step ${step} / ${APPLICATION_STEPS.length}`}</StatusBadge>
              </div>
              <div className="ph-wizard-rail-list">
                {APPLICATION_STEPS.map((item, idx) => {
                  const sNum = idx + 1;
                  const stateCls = step === sNum ? ' current' : step > sNum ? ' done' : '';
                  return (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => {
                        if (sNum <= step) {
                          setStep(sNum);
                        }
                      }}
                      className={`ph-wizard-step${stateCls}`}
                      style={{ textAlign: 'left', width: '100%', cursor: sNum <= step ? 'pointer' : 'default' }}
                      aria-current={step === sNum ? 'step' : undefined}
                    >
                      <span className="ph-wizard-step-num">{step > sNum ? '✓' : sNum}</span>
                      <div style={{ minWidth: 0 }}>
                        <div className="ph-wizard-step-title">{item.title}</div>
                        <div className="ph-wizard-step-sub">{item.subtitle}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            <section className="ph-wizard-panel">
              <div className="ph-wizard-panel-head">
                <div className="ph-wizard-eyebrow">
                  Step {step} of {APPLICATION_STEPS.length}
                </div>
                <h2 className="ph-h2" style={{ margin: '0 0 0.2rem' }}>
                  {APPLICATION_STEPS[step - 1]?.title}
                </h2>
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--color-text-muted)' }}>
                  {APPLICATION_STEPS[step - 1]?.description}
                </p>
              </div>

              {step === 1 && (
                <>
                  <div className="ph-wizard-panel-body">
                    <div className="ph-grid ph-grid-2">
                      <label className="ph-field">
                        <span className="ph-label">Full Name</span>
                        <input
                          className="ph-input"
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          required
                        />
                      </label>
                      <label className="ph-field">
                        <span className="ph-label">Registered Email</span>
                        <input className="ph-input" value={candidate?.email ?? ''} disabled />
                      </label>
                      <label className="ph-field">
                        <span className="ph-label">Mobile Number</span>
                        <input
                          className="ph-input"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          required
                        />
                      </label>
                      <label className="ph-field">
                        <span className="ph-label">Date of Birth</span>
                        <input
                          className="ph-input"
                          type="date"
                          value={dob}
                          onChange={(e) => setDob(e.target.value)}
                          required
                        />
                      </label>
                    </div>
                  </div>
                  <div className="ph-wizard-panel-foot">
                    <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                      Changes save automatically to your draft.
                    </span>
                    <LoadingButton
                      type="button"
                      className="ph-btn ph-btn-primary"
                      busy={busy}
                      pendingLabel="Saving..."
                      onClick={() => {
                        if (fullName.trim().length < 2 || phone.trim().length < 8) {
                          setError('Please enter valid full name and mobile number (8+ digits).');
                          return;
                        }
                        void saveProgressAndGoToStep(2, { updateProfile: true });
                      }}
                    >
                      Save &amp; Continue
                    </LoadingButton>
                  </div>
                </>
              )}

              {step === 2 && (
                <>
                  <div className="ph-wizard-panel-body">
                    <div className="ph-grid ph-grid-2">
                      <label className="ph-field">
                        <span className="ph-label">Reservation Category</span>
                        <select
                          className="ph-select"
                          value={category}
                          onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])}
                        >
                          {CATEGORIES.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </label>
                      <div className="ph-field">
                        <span className="ph-label">Disability Eligibility</span>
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
                      <strong>Calculated Application Fee:</strong>{' '}
                      {WAIVER_CATEGORIES.has(category) || isPwd
                        ? '₹0 — Eligible for full examination fee waiver (SC / ST / PwD)'
                        : '₹500 standard examination fee'}
                    </div>
                  </div>
                  <div className="ph-wizard-panel-foot">
                    <button type="button" className="ph-btn" disabled={busy} onClick={() => setStep(1)}>
                      Back
                    </button>
                    <LoadingButton
                      type="button"
                      className="ph-btn ph-btn-primary"
                      busy={busy}
                      pendingLabel="Saving..."
                      onClick={() => void saveProgressAndGoToStep(3, { updateProfile: true })}
                    >
                      Save &amp; Continue
                    </LoadingButton>
                  </div>
                </>
              )}

              {step === 3 && (
                <>
                  <div className="ph-wizard-panel-body">
                    {photoSrc ? (
                      <div className="ph-panel-beige" style={{ marginBottom: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                          <img
                            src={photoSrc}
                            alt="Saved candidate photograph"
                            style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--color-border)' }}
                          />
                          <div style={{ flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.25rem' }}>
                              <strong style={{ color: 'var(--color-navy)' }}>Valid Photograph on File</strong>
                              <StatusBadge tone="success">Saved</StatusBadge>
                            </div>
                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                              Your uploaded photograph is already saved to your profile and will be used on your admit card.
                            </p>
                          </div>
                          <button
                            type="button"
                            className="ph-btn ph-btn-sm"
                            onClick={() => {
                              setEditingPhoto((p) => !p);
                              setPhotoBase64('');
                              setPhotoFileName('');
                            }}
                          >
                            {editingPhoto ? 'Keep Existing Photo' : 'Change Photograph'}
                          </button>
                        </div>

                        {editingPhoto && (
                          <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
                            <input type="file" accept="image/png,image/jpeg" onChange={handlePhotoFile} />
                            {photoBase64 && (
                              <LoadingButton
                                type="button"
                                className="ph-btn ph-btn-sm ph-btn-primary"
                                style={{ marginTop: '0.5rem' }}
                                busy={busy}
                                pendingLabel="Uploading..."
                                onClick={() => void handleSavePhoto()}
                              >
                                <Upload size={14} /> Save Replacement Photograph
                              </LoadingButton>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        <label className="ph-field">
                          <span className="ph-label">Upload Passport Photograph (PNG or JPEG)</span>
                          <input type="file" accept="image/png,image/jpeg" onChange={handlePhotoFile} />
                        </label>
                        <div className="ph-panel-beige" style={{ marginBottom: 0, display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                          {photoBase64 ? (
                            <>
                              <img src={photoBase64} alt="Preview" style={{ width: 76, height: 76, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--color-border)' }} />
                              <div style={{ flex: 1 }}>
                                <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{photoFileName}</div>
                                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>Selected — will be saved securely when uploaded or on Save &amp; Continue.</div>
                              </div>
                              <LoadingButton
                                type="button"
                                className="ph-btn ph-btn-sm ph-btn-primary"
                                busy={busy}
                                pendingLabel="Uploading..."
                                onClick={() => void handleSavePhoto()}
                              >
                                <Upload size={14} /> Upload Now
                              </LoadingButton>
                            </>
                          ) : (
                            <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                              Select a passport-size PNG or JPEG image. You can upload it now or later in My Application before Admit Card issuance.
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                  <div className="ph-wizard-panel-foot">
                    <button type="button" className="ph-btn" disabled={busy} onClick={() => setStep(2)}>
                      Back
                    </button>
                    <LoadingButton
                      type="button"
                      className="ph-btn ph-btn-primary"
                      busy={busy}
                      pendingLabel={photoBase64 ? 'Saving Photo...' : 'Saving...'}
                      onClick={() => void saveProgressAndGoToStep(4, { uploadPendingPhoto: Boolean(photoBase64) })}
                    >
                      Save &amp; Continue
                    </LoadingButton>
                  </div>
                </>
              )}

              {step === 4 && (
                <>
                  <div className="ph-wizard-panel-body">
                    <div className="ph-grid ph-grid-3">
                      <DistrictSelect label="Preference 1 (Highest)" value={pref1} onChange={setPref1} extraDistricts={districts} />
                      <DistrictSelect label="Preference 2" value={pref2} onChange={setPref2} extraDistricts={districts} />
                      <DistrictSelect label="Preference 3" value={pref3} onChange={setPref3} extraDistricts={districts} />
                    </div>
                    <div className="ph-panel-beige" style={{ marginBottom: 0, fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                      Seats are assigned in priority order (Preference 1 → 2 → 3) based on confirmed submission time and centre seat availability.
                    </div>
                  </div>
                  <div className="ph-wizard-panel-foot">
                    <button type="button" className="ph-btn" disabled={busy} onClick={() => setStep(3)}>
                      Back
                    </button>
                    <LoadingButton
                      type="button"
                      className="ph-btn ph-btn-primary"
                      busy={busy}
                      pendingLabel="Saving..."
                      onClick={() => {
                        if (new Set([pref1, pref2, pref3]).size !== 3) {
                          setError('Preferences 1, 2, and 3 must be three distinct districts.');
                          return;
                        }
                        void saveProgressAndGoToStep(5, { savePrefs: true });
                      }}
                    >
                      Save &amp; Continue
                    </LoadingButton>
                  </div>
                </>
              )}

              {step === 5 && (
                <>
                  <div className="ph-wizard-panel-body">
                    <label className="ph-wizard-option-card">
                      <input
                        type="checkbox"
                        checked={requiresGroundFloor}
                        onChange={(e) => setRequiresGroundFloor(e.target.checked)}
                        style={{ marginTop: 3 }}
                      />
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Requires Ground-Floor Examination Room</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                          Requests a verified ground-floor seat during centre allocation. Your allocation remains pending if suitable ground-floor seating is unavailable.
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
                            ? 'Requests scribe-supported examination hall allocation for eligible PwD candidates.'
                            : 'Available only when PwD status is selected under Category & Fee.'}
                        </div>
                      </div>
                    </label>
                  </div>
                  <div className="ph-wizard-panel-foot">
                    <button type="button" className="ph-btn" disabled={busy} onClick={() => setStep(4)}>
                      Back
                    </button>
                    <LoadingButton
                      type="button"
                      className="ph-btn ph-btn-primary"
                      busy={busy}
                      pendingLabel="Saving..."
                      onClick={() => void saveProgressAndGoToStep(6, { updateProfile: true, savePrefs: true })}
                    >
                      Save &amp; Review Application
                    </LoadingButton>
                  </div>
                </>
              )}

              {step === 6 && (
                <>
                  <div className="ph-wizard-panel-body">
                    <div className="ph-table-wrap">
                      <table className="ph-table">
                        <tbody>
                          <tr><th>Full Name</th><td>{fullName}</td></tr>
                          <tr><th>Email / Mobile</th><td>{candidate?.email} / {phone}</td></tr>
                          <tr><th>Date of Birth / Category</th><td>{dob} / {category} {isPwd ? '(PwD)' : ''}</td></tr>
                          <tr><th>Calculated Fee</th><td>{WAIVER_CATEGORIES.has(category) || isPwd ? '₹0 (Full Waiver)' : '₹500'}</td></tr>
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
                                : 'Standard Seat'}
                            </td>
                          </tr>
                          <tr>
                            <th>Photograph</th>
                            <td>{photoBase64 ? `Ready (${photoFileName})` : photoSrc ? 'Uploaded on file' : 'Not attached yet'}</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div className="ph-wizard-panel-foot">
                    <button type="button" className="ph-btn" disabled={busy} onClick={() => setStep(5)}>
                      Back
                    </button>
                    <LoadingButton
                      type="button"
                      className="ph-btn ph-btn-primary"
                      busy={busy}
                      pendingLabel="Submitting..."
                      onClick={() => void handleSubmitApplication()}
                    >
                      Submit Application
                    </LoadingButton>
                  </div>
                </>
              )}
            </section>
          </div>
        )
      )}

      {/* 3. PAYMENT & FEE */}
      {section === 'payment' && (
        !activeApp ? (
          <EmptyState
            title="Application Submission Required"
            description="Complete and submit your examination application under My Application before confirming your fee or fee waiver."
            action={
              <Link to="/candidate?section=application" className="ph-btn ph-btn-primary ph-btn-sm">
                Go to My Application
              </Link>
            }
          />
        ) : (
          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <h2 className="ph-h2" style={{ margin: 0 }}>Examination Fee &amp; Receipt</h2>
              <StatusBadge tone={feeStatusInfo.tone}>{feeStatusInfo.label}</StatusBadge>
            </div>

            {activeApp.status === 'CONFIRMED' ? (
              <>
                <div className="ph-panel-beige" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <CheckCircle2 size={22} color="#15803D" />
                    <div>
                      <div style={{ fontWeight: 700, color: 'var(--color-navy)' }}>
                        {activeApp.feeWaiverEligible ? 'Fee Waiver Confirmed' : 'Examination Fee Paid'}
                      </div>
                      <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                        Next step: Your application is confirmed for seat allocation. Check Seat &amp; Admit Card for allocation updates.
                      </div>
                    </div>
                  </div>
                  <Link to="/candidate?section=admit-card" className="ph-btn ph-btn-sm">
                    View Seat &amp; Admit Card <ArrowRight size={14} />
                  </Link>
                </div>

                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <tbody>
                      <tr><th>Application Number</th><td className="ph-mono">{activeApp.applicationNumber}</td></tr>
                      <tr><th>Fee Category</th><td>{activeApp.feeWaiverEligible ? 'Exempted (Full Fee Waiver)' : 'Standard Examination Fee'}</td></tr>
                      <tr><th>Amount Confirmed</th><td><strong>₹{activeApp.feeAmountInr}</strong></td></tr>
                      <tr><th>Payment Mode</th><td>{activeApp.paymentMode ?? (activeApp.feeWaiverEligible ? 'WAIVER' : 'GATEWAY')}</td></tr>
                      {capturedIntent?.gatewayTxnId && (
                        <tr><th>Transaction Reference</th><td className="ph-mono">{capturedIntent.gatewayTxnId}</td></tr>
                      )}
                      <tr><th>Confirmed At</th><td>{formatIst(capturedIntent?.capturedAt ?? activeApp.confirmedAt)}</td></tr>
                    </tbody>
                  </table>
                </div>
              </>
            ) : pendingIntent ? (
              <div>
                <AlertBanner tone="warning" title="Payment Verification in Progress">
                  Your previous fee attempt is awaiting gateway confirmation. Click below to verify payment status safely without risking a duplicate charge.
                </AlertBanner>
                <LoadingButton
                  type="button"
                  className="ph-btn ph-btn-primary"
                  busy={busy}
                  pendingLabel="Verifying Payment..."
                  onClick={() => void handleReconcileIntent(pendingIntent.id)}
                >
                  <RefreshCw size={15} /> Verify Payment Status
                </LoadingButton>
              </div>
            ) : (
              <div>
                <div className="ph-panel-beige" style={{ marginBottom: '1rem' }}>
                  <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                    Application <strong className="ph-mono">{activeApp.applicationNumber}</strong>
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-navy)', marginTop: '0.25rem' }}>
                    Applicable Examination Fee: ₹{activeApp.feeAmountInr}
                  </div>
                  <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)', marginTop: '0.2rem' }}>
                    Pay securely to confirm your application and enter the seat allocation pool.
                  </div>
                </div>
                <LoadingButton
                  type="button"
                  className="ph-btn ph-btn-primary"
                  busy={busy}
                  pendingLabel="Processing Payment..."
                  onClick={() => setConfirmPayOpen(true)}
                >
                  <CreditCard size={15} /> Pay ₹{activeApp.feeAmountInr} Examination Fee
                </LoadingButton>
              </div>
            )}
          </section>
        )
      )}

      {/* 4. SEAT & ADMIT CARD */}
      {section === 'admit-card' && (
        !activeApp ? (
          <EmptyState
            title="No Application Submitted"
            description="Submit and confirm your examination application first to enter seat allocation."
            action={
              <Link to="/candidate?section=application" className="ph-btn ph-btn-primary ph-btn-sm">
                Go to My Application
              </Link>
            }
          />
        ) : (
          <div className="ph-grid ph-grid-2" style={{ alignItems: 'start' }}>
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
                      <tr>
                        <th>Examination Centre</th>
                        <td>{allocData.allocation.centreShift.centre.name} (<span className="ph-mono">{allocData.allocation.centreShift.centre.code}</span>)</td>
                      </tr>
                      <tr>
                        <th>District &amp; Preference</th>
                        <td><span className="ph-mono">{allocData.allocation.centreShift.centre.districtCode}</span> (Preference #{allocData.allocation.matchedPreference})</td>
                      </tr>
                      <tr>
                        <th>Shift &amp; Reporting Time</th>
                        <td>{allocData.allocation.centreShift.shiftCode} — {formatIst(allocData.allocation.centreShift.startsAt)}</td>
                      </tr>
                      <tr><th>Seat Number</th><td>#{allocData.allocation.seatNumber}</td></tr>
                      <tr>
                        <th>Seat Capability</th>
                        <td>
                          {allocData.applicant?.requiresGroundFloor || allocData.applicant?.requiresScribe
                            ? [
                                allocData.applicant?.requiresGroundFloor ? 'Ground-Floor Seat' : null,
                                allocData.applicant?.requiresScribe ? 'Scribe Support' : null,
                              ]
                                .filter(Boolean)
                                .join(' + ')
                            : 'Standard Seat'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  title={allocData?.applicant?.unallocatedReason ? 'Allocation Pending Suitability' : 'Seat Not Yet Allocated'}
                  description={
                    allocData?.applicant?.unallocatedReason
                      ? `Your allocation remains pending because suitable seating matching your requirements is currently unavailable (${allocData.applicant.unallocatedReason}).`
                      : activeApp.status === 'CONFIRMED'
                        ? 'Your application is confirmed. Seat details will appear here once the Examination Controller runs seat allocation.'
                        : 'Complete your examination fee payment to become eligible for seat allocation.'
                  }
                />
              )}
            </section>

            <section className="ph-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                <h2 className="ph-h2" style={{ margin: 0 }}>Admit Card</h2>
                {admitCard && (
                  <StatusBadge tone={admitCard.status === 'ISSUED' ? 'success' : admitCard.status === 'PENDING' ? 'warning' : 'error'}>
                    {admitCard.status} (v{admitCard.cardVersion})
                  </StatusBadge>
                )}
              </div>

              {!admitCard ? (
                <EmptyState
                  title="Admit Card Not Issued Yet"
                  description="Your admit card PDF will appear here once your seat is allocated and admit card generation runs."
                />
              ) : admitCard.status === 'PENDING' ? (
                <JobStatusBanner
                  title={`Admit Card PDF Generation (v${admitCard.cardVersion})`}
                  status="PENDING"
                  subtitle="Your hall ticket PDF is queued for background generation and will appear automatically once ready."
                />
              ) : (
                <div>
                  <p style={{ marginTop: 0, fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                    Issued at {formatIst(admitCard.issuedAt)} | Roll No: <strong className="ph-mono">{admitCard.rollNumber}</strong>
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
                      <QrCode size={14} /> Public Verification <ExternalLink size={12} />
                    </Link>
                  </div>
                  {showPdfPreview && (
                    <iframe
                      title="Admit Card PDF Preview"
                      src={`/api/v1/examination/admit-cards/${activeApp.id}/download`}
                      style={{ width: '100%', height: 380, border: '1px solid var(--color-border)', borderRadius: 4 }}
                    />
                  )}
                </div>
              )}
            </section>
          </div>
        )
      )}

      {/* 5. RESULTS & MARKS */}
      {section === 'results' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 className="ph-h2" style={{ margin: 0 }}>Examination Results &amp; Marks Breakdown</h2>
            <StatusBadge tone={publishedResult ? 'success' : 'neutral'}>
              {publishedResult ? `Published (v${publishedResult.normalisationVersion})` : 'Not Published'}
            </StatusBadge>
          </div>

          {!publishedResult ? (
            <EmptyState
              title="Results Not Available Yet"
              description={resultStatusMsg}
            />
          ) : (
            <>
              <div className="ph-grid ph-grid-4" style={{ marginBottom: '1rem' }}>
                <div className="ph-stat-card">
                  <div className="ph-stat-label">Final Raw Marks</div>
                  <div className="ph-stat-value">{publishedResult.rawMarks}</div>
                  <div className="ph-stat-hint">Answer Key v{publishedResult.provenance.keyVersion}</div>
                </div>
                <div className="ph-stat-card">
                  <div className="ph-stat-label">Normalised Marks</div>
                  <div className="ph-stat-value">{publishedResult.normalisedMarks}</div>
                  <div className="ph-stat-hint">Normalisation v{publishedResult.normalisationVersion}</div>
                </div>
                <div className="ph-stat-card">
                  <div className="ph-stat-label">Merit Rank</div>
                  <div className="ph-stat-value">#{publishedResult.meritRank}</div>
                  <div className="ph-stat-hint">Incorrect responses: {publishedResult.wrongCount}</div>
                </div>
                <div className="ph-stat-card">
                  <div className="ph-stat-label">Published Timestamp</div>
                  <div className="ph-stat-value" style={{ fontSize: '0.96rem' }}>{formatIst(publishedResult.publishedAt)}</div>
                  <div className="ph-stat-hint">Shift: {publishedResult.shiftCode}</div>
                </div>
              </div>

              {publishedResult.scoreDiff?.provisionalRawMarks !== undefined && (
                <div className="ph-panel-beige">
                  <strong>Score Revision Summary:</strong> Provisional marks{' '}
                  <strong>{publishedResult.scoreDiff.provisionalRawMarks}</strong> → Revised marks{' '}
                  <strong>{publishedResult.scoreDiff.revisedRawMarks}</strong> (net change{' '}
                  <strong>
                    {(publishedResult.scoreDiff.rawDelta ?? 0) >= 0 ? '+' : ''}
                    {publishedResult.scoreDiff.rawDelta ?? 0}
                  </strong>
                  )
                  <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                    Answer Sheet Verification Checksum: <span className="ph-mono">{publishedResult.provenance.imageSha256.slice(0, 16)}...</span>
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
                        <th>Reason</th>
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

      {/* 6. OBJECTIONS */}
      {section === 'objections' && (() => {
        const keyQuestions = provisionalKeyView?.questions ?? [];
        const qSearchTrim = keyQuestionSearch.trim();
        const visibleKeyQuestions = keyQuestions.filter((q) => {
          if (qSearchTrim) {
            return String(q.questionNo) === qSearchTrim || String(q.questionNo).includes(qSearchTrim);
          }
          if (keyQuestionFilter === 'dropped') return q.isDropped;
          if (keyQuestionFilter === '1-50') return q.questionNo >= 1 && q.questionNo <= 50;
          if (keyQuestionFilter === '51-100') return q.questionNo >= 51 && q.questionNo <= 100;
          if (keyQuestionFilter === '101-150') return q.questionNo >= 101 && q.questionNo <= 150;
          return true;
        });
        const selectedKeyQ = keyQuestions.find((q) => q.questionNo === Number(objQuestionNo)) ?? null;

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div className="ph-grid ph-grid-2" style={{ alignItems: 'start' }}>
              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h2 className="ph-h2" style={{ margin: 0 }}>
                    <MessageSquareWarning size={17} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
                    Submit Answer Key Objection
                  </h2>
                  <StatusBadge tone="info">₹100 Fee (Refunded If Upheld)</StatusBadge>
                </div>

                {!allocData?.allocation ? (
                  <EmptyState
                    title="Seat Allocation Required"
                    description="You can view your published provisional answer key and submit objections once a roll number and examination shift have been allotted to you."
                  />
                ) : !provisionalKeyView ? (
                  <EmptyState
                    title="Authoritative Exam Scope Unavailable"
                    description="Your examination scope and provisional answer key status will appear once your answer sheet batch is registered."
                  />
                ) : (
                  <>
                    <div className="ph-panel-beige" style={{ marginBottom: '0.85rem', fontSize: '0.84rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span>
                          <strong>Roll Number:</strong>{' '}
                          <span className="ph-mono">{provisionalKeyView.rollNumber ?? allocData.allocation.rollNumber}</span>
                        </span>
                        <span>
                          <strong>Assigned Shift:</strong>{' '}
                          <span className="ph-mono">{provisionalKeyView.shiftCode ?? allocData.allocation.centreShift.shiftCode}</span>
                        </span>
                        <span>
                          <strong>Derived Exam Scope:</strong>{' '}
                          <span className="ph-mono">{provisionalKeyView.examScope ?? 'Pending Ingestion'}</span>
                        </span>
                      </div>
                      <div style={{ marginTop: '0.4rem', color: 'var(--color-text-muted)' }}>
                        {provisionalKeyView.reason}
                      </div>
                    </div>

                    {!provisionalKeyView.objectionEligible ? (
                      <AlertBanner tone="info" title="Objection Submission Currently Unavailable">
                        {provisionalKeyView.reason}
                      </AlertBanner>
                    ) : (
                      <form onSubmit={(e) => void handleSubmitAndPayObjection(e)} style={{ display: 'grid', gap: '0.75rem' }}>
                        <div className="ph-grid ph-grid-2" style={{ gap: '0.6rem' }}>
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
                            {selectedKeyQ && (
                              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                                Provisional Key:{' '}
                                <strong>
                                  {selectedKeyQ.isDropped ? 'Dropped (Full marks)' : selectedKeyQ.correctOptions.join(' / ')}
                                </strong>
                              </span>
                            )}
                          </label>
                          <label className="ph-field">
                            <span className="ph-label">Proposed Correct Answer</span>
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
                          <span className="ph-label">Supporting Explanation / Reference</span>
                          <input
                            className="ph-input"
                            value={objRationale}
                            onChange={(e) => setObjRationale(e.target.value)}
                            placeholder="Provide standard textbook citation or calculation..."
                            minLength={3}
                            required
                          />
                        </label>
                        <div>
                          <LoadingButton
                            type="submit"
                            className="ph-btn ph-btn-primary ph-btn-sm"
                            busy={busy}
                            pendingLabel="Submitting & Paying..."
                          >
                            Submit Objection &amp; Pay ₹100
                          </LoadingButton>
                        </div>
                      </form>
                    )}
                  </>
                )}
              </section>

              <section className="ph-card">
                <h2 className="ph-h2">Your Objections &amp; Refund Status</h2>
                {objections.length === 0 ? (
                  <EmptyState
                    title="No Objections Filed"
                    description="Questions you challenge against the provisional answer key and their refund status will be tracked here."
                  />
                ) : (
                  <div className="ph-table-wrap">
                    <table className="ph-table">
                      <thead>
                        <tr>
                          <th>Question</th>
                          <th>Payment</th>
                          <th>Review Status</th>
                          <th>Refund / Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {objections.map((o) => (
                          <tr key={o.id}>
                            <td>
                              <strong>Q{o.questionNo}</strong> ({o.scope} · {o.shiftCode}) → <span className="ph-mono">{o.proposedAnswer}</span>
                            </td>
                            <td>
                              <StatusBadge tone={o.paymentStatus === 'REFUNDED' ? 'success' : o.paymentStatus === 'PAID' ? 'info' : 'warning'}>
                                {o.paymentStatus} (₹{o.feeInr})
                              </StatusBadge>
                            </td>
                            <td>
                              <StatusBadge tone={o.status === 'UPHELD' || o.status === 'APPLIED_TO_KEY' ? 'success' : o.status === 'REJECTED' ? 'error' : 'neutral'}>
                                {o.status.replace(/_/g, ' ')}
                              </StatusBadge>
                            </td>
                            <td style={{ fontSize: '0.78rem' }}>
                              {o.paymentStatus === 'UNPAID' ? (
                                <LoadingButton
                                  type="button"
                                  className="ph-btn ph-btn-sm"
                                  busy={busy}
                                  pendingLabel="Paying..."
                                  onClick={() => void handlePayExistingObjection(o.id)}
                                >
                                  Pay ₹100
                                </LoadingButton>
                              ) : o.refundGatewayId ? (
                                <span className="ph-mono">Refunded: {o.refundGatewayId}</span>
                              ) : (
                                o.resolutionNote ?? 'Under panel review'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>

            {provisionalKeyView?.provisionalKeyAvailable && (
              <section className="ph-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <h2 className="ph-h2" style={{ margin: 0 }}>
                      Published Provisional Answer Key ({provisionalKeyView.examScope} · {provisionalKeyView.shiftCode})
                    </h2>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                      Key v{provisionalKeyView.keyVersion} · Published {formatIst(provisionalKeyView.publishedAt)} · Select a question to prefill an objection
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      className="ph-input"
                      style={{ width: 120 }}
                      value={keyQuestionSearch}
                      onChange={(e) => setKeyQuestionSearch(e.target.value)}
                      placeholder="Find Q#..."
                      aria-label="Filter provisional key by question number"
                    />
                    <select
                      className="ph-select"
                      style={{ width: 150 }}
                      value={keyQuestionFilter}
                      onChange={(e) => setKeyQuestionFilter(e.target.value as typeof keyQuestionFilter)}
                      aria-label="Select question range"
                    >
                      <option value="1-50">Q1 – Q50</option>
                      <option value="51-100">Q51 – Q100</option>
                      <option value="101-150">Q101 – Q150</option>
                      <option value="dropped">Dropped Questions</option>
                      <option value="all">All 150 Questions</option>
                    </select>
                  </div>
                </div>

                {visibleKeyQuestions.length === 0 ? (
                  <EmptyState title="No Matching Questions" description="No questions match the current filter in the published provisional key." />
                ) : (
                  <div className="ph-key-grid">
                    {visibleKeyQuestions.map((q) => (
                      <div key={q.questionNo} className={`ph-key-cell${q.isDropped ? ' dropped' : ''}`}>
                        <div>
                          <strong>Q{q.questionNo}</strong>:{' '}
                          <span className="ph-mono">
                            {q.isDropped ? 'DROPPED' : q.correctOptions.join(', ')}
                          </span>
                        </div>
                        {provisionalKeyView.objectionEligible && !q.isDropped && (
                          <button
                            type="button"
                            className="ph-btn ph-btn-sm"
                            style={{ padding: '0.16rem 0.42rem', fontSize: '0.72rem' }}
                            onClick={() => setObjQuestionNo(q.questionNo)}
                          >
                            Challenge
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        );
      })()}

      {/* 7. NOTIFICATIONS */}
      {section === 'notifications' && (
        <section className="ph-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
            <h2 className="ph-h2" style={{ margin: 0 }}>
              <Bell size={17} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
              Official Notifications
            </h2>
            <StatusBadge tone="neutral">{notifications.length} total</StatusBadge>
          </div>

          {notifications.length === 0 ? (
            <EmptyState
              title="No Notifications Yet"
              description="Important updates regarding admit card issuance, centre reallocation, and result publication will appear here."
            />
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
                      <td style={{ fontSize: '0.84rem' }}>{n.messageBody}</td>
                      <td>
                        <StatusBadge tone={n.status === 'DELIVERED' ? 'success' : n.status === 'FAILED_FALLBACK' ? 'warning' : 'neutral'}>
                          {n.status.replace(/_/g, ' ')}
                        </StatusBadge>
                      </td>
                      <td style={{ fontSize: '0.8rem' }}>{formatIst(n.confirmedAt ?? n.sentAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeApp && (
        <ConfirmDialog
          open={confirmPayOpen}
          title="Confirm Examination Fee Payment"
          message={`Proceed to pay ₹${activeApp.feeAmountInr} examination fee for application ${activeApp.applicationNumber}?`}
          confirmLabel={`Pay ₹${activeApp.feeAmountInr}`}
          busy={busy}
          onCancel={() => setConfirmPayOpen(false)}
          onConfirm={() => void handleInitiateOrRetryPayment(activeApp.id, intents)}
        />
      )}
    </ProtectedWorkspace>
  );
}
