import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { AuthProvider } from './auth/AuthContext';
import { DistrictSelect, RoleAccessGate, SectionTabs } from './components/UiPrimitives';
import { formatIst, formatIstDate } from './lib/api';

function renderRoute(initialEntry: string): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('@parikshahub/web portal routes and utilities', () => {
  it('renders the public institutional landing page with collapsible sidebar shell at /', () => {
    const html = renderRoute('/');
    expect(html).toContain('ParikshaHub');
    expect(html).toContain('ph-app-shell');
    expect(html).toContain('ph-aside');
    expect(html).toContain('Candidate Portal');
    expect(html).toContain('Verify Admit Card');
  });

  it('renders the login and registration page at /login', () => {
    const html = renderRoute('/login');
    expect(html).toContain('Sign In');
  });

  it('renders the public QR verification view at /verify', () => {
    const html = renderRoute('/verify');
    expect(html).toContain('Public Admit Card Verification');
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
