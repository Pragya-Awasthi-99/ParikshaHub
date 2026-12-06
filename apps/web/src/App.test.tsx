import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { DashboardLayout } from './components/DashboardLayout';
import { DistrictSelect, RoleAccessGate, SectionTabs } from './components/UiPrimitives';
import { formatIst, formatIstDate } from './lib/api';
import type { AuthUser, PortalRole } from './auth/AuthContext';

let mockedUser: AuthUser | null = null;
let mockedLoading = false;

vi.mock('./auth/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./auth/AuthContext')>();
  return {
    ...actual,
    useAuth: () => ({
      user: mockedUser,
      candidate: null,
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

function renderRoute(initialEntry: string, user: AuthUser | null = null): string {
  mockedUser = user;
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
  };
}

describe('@parikshahub/web layout separation, role isolation, and utilities', () => {
  beforeEach(() => {
    mockedUser = null;
    mockedLoading = false;
  });

  it('renders PublicLayout on /, /login, /verify, and unauthenticated /candidate without sidebar or staff links', () => {
    for (const route of ['/', '/login', '/verify', '/candidate']) {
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

    const wizardHtml = renderRoute('/candidate', null);
    expect(wizardHtml).toContain('ph-wizard-shell');
    expect(wizardHtml).toContain('ph-wizard-rail');
    expect(wizardHtml).toContain('ph-wizard-panel');
    expect(wizardHtml).toContain('ph-wizard-panel-foot');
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

  it('renders strictly isolated role navigation menus inside DashboardLayout', () => {
    const candidateHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/candidate']}>
        {(() => {
          mockedUser = makeUser('CANDIDATE');
          return <DashboardLayout title="Candidate Dashboard"><div>Body</div></DashboardLayout>;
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

    const controllerHtml = renderRoute('/controller', makeUser('CONTROLLER'));
    expect(controllerHtml).toContain('data-layout="dashboard"');
    expect(controllerHtml).toContain('Controller Workspace');
    expect(controllerHtml).toContain('/ops');
    expect(controllerHtml).not.toContain('/scanning-hub');
    expect(controllerHtml).not.toContain('/evaluation');
    expect(controllerHtml).not.toContain('href="/candidate"');

    const scannerHtml = renderRoute('/scanning-hub', makeUser('SCANNING_OPERATOR'));
    expect(scannerHtml).toContain('data-layout="dashboard"');
    expect(scannerHtml).toContain('Scanning Operations');
    expect(scannerHtml).not.toContain('/controller');
    expect(scannerHtml).not.toContain('/evaluation');
    expect(scannerHtml).not.toContain('/ops');

    const evaluatorHtml = renderRoute('/evaluation', makeUser('EVALUATOR'));
    expect(evaluatorHtml).toContain('data-layout="dashboard"');
    expect(evaluatorHtml).toContain('Evaluation Workspace');
    expect(evaluatorHtml).not.toContain('/controller');
    expect(evaluatorHtml).not.toContain('/scanning-hub');
    expect(evaluatorHtml).not.toContain('/ops');
  });

  it('blocks cross-role dashboard access without exposing target workspace UI', () => {
    const candidateOnController = renderRoute('/controller', makeUser('CANDIDATE'));
    expect(candidateOnController).toContain('data-layout="dashboard"');
    expect(candidateOnController).toContain('Authorised Access Required');
    expect(candidateOnController).toContain('Go to My Dashboard');
    expect(candidateOnController).not.toContain('Centres &amp; Shifts');

    const scannerOnEval = renderRoute('/evaluation', makeUser('SCANNING_OPERATOR'));
    expect(scannerOnEval).toContain('Authorised Access Required');
    expect(scannerOnEval).not.toContain('Answer Keys (150-Q)');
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
    expect(html).toContain('CANDIDATE');
    expect(html).toContain('Go to My Dashboard');
    expect(html).not.toContain('Switch Account');
  });

  it('renders district dropdown and section tabs primitives', () => {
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
            { id: 'overview', label: 'Overview' },
            { id: 'payments', label: 'Payment Ledger' },
          ]}
          activeTab="payments"
          onChange={() => undefined}
        />
      </>,
    );
    expect(html).toContain('<select');
    expect(html).toContain('D12');
    expect(html).toContain('Payment Ledger');
  });

  it('formats UTC timestamps explicitly in IST', () => {
    expect(formatIst('2026-06-14T04:00:00.000Z')).toContain('IST');
    expect(formatIstDate('2026-06-14T04:00:00.000Z')).toContain('2026');
    expect(formatIst(null)).toBe('Not available');
  });
});
