import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { DashboardLayout } from './components/DashboardLayout';
import { DistrictSelect, RoleAccessGate, SectionTabs } from './components/UiPrimitives';
import { formatIst, formatIstDate } from './lib/api';
import type { AuthUser, CandidateProfile, PortalRole } from './auth/AuthContext';

let mockedUser: AuthUser | null = null;
let mockedCandidate: CandidateProfile | null = null;
let mockedLoading = false;

vi.mock('./auth/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./auth/AuthContext')>();
  return {
    ...actual,
    useAuth: () => ({
      user: mockedUser,
      candidate: mockedCandidate,
      loading: mockedLoading,
      refreshMe: async () => undefined,
      login: async () => {
        throw new Error('Not implemented in unit test');
      },
      registerCandidate: async () => {
        throw new Error('Not implemented in unit test');
      },
      logout: async () => undefined,
    }),
  };
});

function renderRoute(
  initialEntry: string,
  user: AuthUser | null = null,
  candidate: CandidateProfile | null = null,
): string {
  mockedUser = user;
  mockedCandidate = candidate;
  mockedLoading = false;
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[initialEntry]}>
      <App />
    </MemoryRouter>,
  );
}

function makeUser(role: PortalRole): AuthUser {
  return {
    id: `u-${role.toLowerCase()}`,
    email: `${role.toLowerCase()}@example.test`,
    role,
    fullName: `Test ${role}`,
    ...(role === 'CANDIDATE' ? { candidateId: 'cand-1' } : {}),
  };
}

function makeCandidate(overrides?: Partial<CandidateProfile>): CandidateProfile {
  return {
    id: 'cand-1',
    email: 'candidate@example.test',
    phone: '9876543210',
    fullName: 'Aarav Kumar',
    dob: '1998-06-15',
    category: 'GENERAL',
    isPwd: false,
    requiresGroundFloor: true,
    requiresScribe: false,
    photoKey: null,
    application: null,
    ...overrides,
  };
}

describe('@parikshahub/web layout separation, navigation, role isolation, and utilities', () => {
  beforeEach(() => {
    mockedUser = null;
    mockedCandidate = null;
    mockedLoading = false;
  });

  it('renders PublicLayout on /, /login, /register, /verify, and unauthenticated /candidate without sidebar or staff links', () => {
    for (const route of ['/', '/login', '/register', '/verify', '/candidate']) {
      const html = renderRoute(route, null);
      expect(html).toContain('data-layout="public"');
      expect(html).not.toContain('data-layout="dashboard"');
      expect(html).not.toContain('ph-aside');
      expect(html).not.toContain('/controller');
      expect(html).not.toContain('/scanning-hub');
      expect(html).not.toContain('/evaluation');
      expect(html).not.toContain('/ops');
      expect(html).not.toContain('Synthetic Demo Accounts');
      expect(html).not.toContain('Switch Account');
    }

    const landingHtml = renderRoute('/', null);
    expect(landingHtml).toContain('Candidate Registration');
    expect(landingHtml).toContain('Verify Admit Card');
    expect(landingHtml).toContain('Sign In');
    expect(landingHtml).not.toContain('Configured Centres');
    expect(landingHtml).not.toContain('Total Seat Capacity');

    const registerHtml = renderRoute('/register', null);
    expect(registerHtml).toContain('Candidate Account Registration');
    expect(registerHtml).toContain('Register Account');
    expect(registerHtml).not.toContain('ph-wizard-shell');

    const unauthCandidateHtml = renderRoute('/candidate', null);
    expect(unauthCandidateHtml).toContain('Authorised Access Required');
    expect(unauthCandidateHtml).toContain('Register Candidate Account');
    expect(unauthCandidateHtml).not.toContain('ph-wizard-shell');
  });

  it('keeps Candidate Workspace sidebar focused across all 7 sections without overview bloat or duplicate tabs', () => {
    const user = makeUser('CANDIDATE');
    const submittedCandidate = makeCandidate({
      photoKey: 'candidates/cand-1/photo.png',
      application: {
        id: 'app-1',
        applicationNumber: 'PH2026-TEST0001',
        candidateId: 'cand-1',
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
        feeWaiverEligible: false,
        feeAmountInr: 500,
        status: 'PAYMENT_PENDING',
        paymentMode: null,
        submittedAt: '2026-12-01T10:00:00.000Z',
        confirmedAt: null,
      },
    });

    const overviewHtml = renderRoute('/candidate', user, submittedCandidate);
    expect(overviewHtml).toContain('data-layout="dashboard"');
    expect(overviewHtml).not.toContain('ph-notice-strip');
    expect(overviewHtml).not.toContain('role="tablist"');
    expect(overviewHtml).toContain('My Application');
    expect(overviewHtml).toContain('Payment &amp; Fee');
    expect(overviewHtml).toContain('Seat &amp; Admit Card');
    expect(overviewHtml).toContain('Results &amp; Marks');
    expect(overviewHtml).toContain('Objections');
    expect(overviewHtml).toContain('Notifications');
    expect(overviewHtml).toContain('Welcome, Aarav Kumar');
    expect(overviewHtml).toContain('PH2026-TEST0001');
    expect(overviewHtml).toContain('ph-lifecycle-strip');
    // Overview must not display photo upload forms, objections form, or detailed tables
    expect(overviewHtml).not.toContain('Change Photograph');
    expect(overviewHtml).not.toContain('Submit Answer Key Objection');

    const myAppSubmittedHtml = renderRoute('/candidate?section=application', user, submittedCandidate);
    expect(myAppSubmittedHtml).toContain('Submitted Application Details');
    expect(myAppSubmittedHtml).toContain('Change Photograph');
    expect(myAppSubmittedHtml).not.toContain('Select Replacement Photograph');
    expect(myAppSubmittedHtml).toContain('Allocation remains pending if suitable ground-floor seating is unavailable');

    const incompleteCandidate = makeCandidate({ photoKey: null, application: null });
    const myAppWizardHtml = renderRoute('/candidate?section=application', user, incompleteCandidate);
    expect(myAppWizardHtml).toContain('ph-wizard-shell');
    expect(myAppWizardHtml).toContain('ph-wizard-rail');
    expect(myAppWizardHtml).toContain('Application Steps');
  });

  it('never renders DashboardLayout on protected staff routes when unauthenticated', () => {
    for (const route of ['/controller', '/scanning-hub', '/evaluation', '/ops']) {
      const html = renderRoute(route, null);
      expect(html).toContain('data-layout="public"');
      expect(html).not.toContain('data-layout="dashboard"');
      expect(html).not.toContain('ph-aside');
      expect(html).toContain('Authorised Access Required');
    }
  });

  it('renders strictly isolated role navigation menus inside DashboardLayout without duplicate section tabs', () => {
    const candidateHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/candidate']}>
        {(() => {
          mockedUser = makeUser('CANDIDATE');
          return <DashboardLayout title="Overview"><div>Body</div></DashboardLayout>;
        })()}
      </MemoryRouter>,
    );
    expect(candidateHtml).toContain('data-layout="dashboard"');
    expect(candidateHtml).toContain('Candidate Workspace');
    expect(candidateHtml).not.toContain('/controller');
    expect(candidateHtml).not.toContain('/scanning-hub');
    expect(candidateHtml).not.toContain('/evaluation');
    expect(candidateHtml).not.toContain('/ops');
    expect(candidateHtml).not.toContain('Switch Account');
    expect(candidateHtml).not.toContain('Authorised Session');

    const controllerHtml = renderRoute('/controller', makeUser('CONTROLLER'));
    expect(controllerHtml).toContain('data-layout="dashboard"');
    expect(controllerHtml).toContain('Controller Workspace');
    expect(controllerHtml).toContain('/ops');
    expect(controllerHtml).not.toContain('/scanning-hub');
    expect(controllerHtml).not.toContain('/evaluation');
    expect(controllerHtml).not.toContain('href="/candidate"');
    expect(controllerHtml).not.toContain('role="tablist"');

    const scannerHtml = renderRoute('/scanning-hub', makeUser('SCANNING_OPERATOR'));
    expect(scannerHtml).toContain('data-layout="dashboard"');
    expect(scannerHtml).toContain('Scanning Operations');
    expect(scannerHtml).not.toContain('/controller');
    expect(scannerHtml).not.toContain('/evaluation');
    expect(scannerHtml).not.toContain('/ops');
    expect(scannerHtml).not.toContain('role="tablist"');

    const evaluatorHtml = renderRoute('/evaluation', makeUser('EVALUATOR'));
    expect(evaluatorHtml).toContain('data-layout="dashboard"');
    expect(evaluatorHtml).toContain('Evaluation Workspace');
    expect(evaluatorHtml).not.toContain('/controller');
    expect(evaluatorHtml).not.toContain('/scanning-hub');
    expect(evaluatorHtml).not.toContain('/ops');
    expect(evaluatorHtml).not.toContain('role="tablist"');
  });

  it('blocks cross-role dashboard access without exposing target workspace UI', () => {
    const candidateOnController = renderRoute('/controller', makeUser('CANDIDATE'));
    expect(candidateOnController).toContain('data-layout="dashboard"');
    expect(candidateOnController).toContain('Authorised Access Required');
    expect(candidateOnController).toContain('Go to My Dashboard');
    expect(candidateOnController).not.toContain('Centres &amp; Shifts');

    const scannerOnEval = renderRoute('/evaluation', makeUser('SCANNING_OPERATOR'));
    expect(scannerOnEval).toContain('Authorised Access Required');
    expect(scannerOnEval).not.toContain('150-Question Shift Answer Key Editor');
  });

  it('renders role-restricted access gate with clear guidance', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <RoleAccessGate
          requiredRoles={['CONTROLLER']}
          currentRole="CANDIDATE"
          portalName="Controller Console"
        />
      </MemoryRouter>,
    );
    expect(html).toContain('Authorised Access Required');
    expect(html).toContain('CONTROLLER');
    expect(html).toContain('Go to My Dashboard');
    expect(html).not.toContain('Switch Account');
  });

  it('renders district dropdown and nested section tabs primitives', () => {
    const html = renderToStaticMarkup(
      <>
        <DistrictSelect
          label="District"
          value="D01"
          onChange={() => undefined}
          extraDistricts={['D12']}
        />
        <SectionTabs
          tabs={[
            { id: 'objections', label: 'Objections Review' },
            { id: 'alerts', label: 'Corrupt Sheet Alerts' },
          ]}
          activeTab="objections"
          onChange={() => undefined}
        />
      </>,
    );
    expect(html).toContain('<select');
    expect(html).toContain('D12');
    expect(html).toContain('Objections Review');
  });

  it('formats UTC timestamps explicitly in IST', () => {
    expect(formatIst('2026-06-14T04:00:00.000Z')).toContain('IST');
    expect(formatIstDate('2026-06-14T04:00:00.000Z')).toContain('2026');
    expect(formatIst(null)).toBe('Not available');
  });
});
