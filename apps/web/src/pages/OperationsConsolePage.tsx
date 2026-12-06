import { useCallback, useEffect, useState } from 'react';
import { Activity, Clock, RefreshCw, Server, Terminal } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { apiJson, formatIst } from '../lib/api';
import { PortalLayout } from '../components/PortalLayout';
import {
  AlertBanner,
  LoadingState,
  RoleAccessGate,
  StatusBadge,
} from '../components/UiPrimitives';

interface ServiceProbe {
  name: string;
  path: string;
  status: 'loading' | 'up' | 'down';
  detail?: string;
}

const SERVICE_PROBES: Array<{ name: string; path: string }> = [
  { name: 'Application Service (4001)', path: '/api/v1/applications/info' },
  { name: 'Examination Service (4002)', path: '/api/v1/examination/info' },
  { name: 'Evaluation Service (4003)', path: '/api/v1/evaluation/info' },
  { name: 'Result Service (4004)', path: '/api/v1/results/info' },
  { name: 'Notification Service (4005)', path: '/api/v1/notifications/info' },
  { name: 'Vendor Simulators (4010)', path: '/simulators/info' },
];

export function OperationsConsolePage() {
  const { user, loading } = useAuth();
  const [probes, setProbes] = useState<ServiceProbe[]>(
    SERVICE_PROBES.map((p) => ({ ...p, status: 'loading' })),
  );
  // Operator enters test control token dynamically at runtime; NEVER embedded in frontend bundles
  const [testControlToken, setTestControlToken] = useState('');
  const [simInfoJson, setSimInfoJson] = useState('');
  const [opsMsg, setOpsMsg] = useState('');
  const [error, setError] = useState('');

  const runHealthProbes = useCallback(async () => {
    const results = await Promise.all(
      SERVICE_PROBES.map(async (p) => {
        try {
          const data = await apiJson<{ status?: string }>(p.path);
          return { ...p, status: 'up' as const, detail: data.status ?? 'ok' };
        } catch (err) {
          return {
            ...p,
            status: 'down' as const,
            detail: err instanceof Error ? err.message : 'unreachable',
          };
        }
      }),
    );
    setProbes(results);
  }, []);

  useEffect(() => {
    void runHealthProbes();
  }, [runHealthProbes]);

  async function handleInspectSimulators() {
    setError('');
    setOpsMsg('');
    try {
      const simInfo = await apiJson<Record<string, unknown>>('/simulators/info');
      setSimInfoJson(JSON.stringify(simInfo, null, 2));
      setOpsMsg(
        testControlToken.trim()
          ? 'Public Nginx gateway intentionally blocks /internal/*; use direct internal port 4010 with X-Test-Control-Token for fault injection.'
          : 'Loaded simulator capabilities from /simulators/info.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not query simulator info');
    }
  }

  if (loading) {
    return (
      <PortalLayout title="System Operations & Testing">
        <LoadingState />
      </PortalLayout>
    );
  }

  if (!user || !['CONTROLLER', 'SCANNING_OPERATOR', 'EVALUATOR'].includes(user.role)) {
    return (
      <PortalLayout title="System Operations & Testing">
        <RoleAccessGate
          requiredRoles={['CONTROLLER', 'SCANNING_OPERATOR', 'EVALUATOR']}
          currentRole={user?.role}
          portalName="System Operations Console"
        />
      </PortalLayout>
    );
  }

  return (
    <PortalLayout title="System Operations & Testing">
      <div className="ph-page-header">
        <div>
          <h1 className="ph-h1">System Operations &amp; Testing Console</h1>
          <p className="ph-subtitle">Live microservice readiness, RabbitMQ worker topology, and scenario runner verification reference</p>
        </div>
        <button type="button" className="ph-btn" onClick={() => void runHealthProbes()}>
          <RefreshCw size={15} /> Re-probe Services
        </button>
      </div>

      <section className="ph-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <Server size={18} color="#142D4E" />
          <h2 className="ph-h2" style={{ margin: 0 }}>Microservice Info &amp; Live Connectivity</h2>
        </div>
        <div className="ph-grid ph-grid-3">
          {probes.map((p) => (
            <div key={p.path} className="ph-stat-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>{p.name}</span>
                <StatusBadge tone={p.status === 'up' ? 'success' : p.status === 'down' ? 'error' : 'neutral'}>
                  {p.status.toUpperCase()}
                </StatusBadge>
              </div>
              <div className="ph-mono" style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.35rem' }}>
                {p.path} → {p.detail ?? 'checking...'}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="ph-grid ph-grid-2">
        <section className="ph-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
            <Activity size={18} color="#142D4E" />
            <h2 className="ph-h2" style={{ margin: 0 }}>Worker Queues &amp; Verified Architecture</h2>
          </div>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: 0 }}>
            Independent workers consume transactional outbox events over RabbitMQ (`parikshahub.events` / `parikshahub.dlx`). Broker queue metrics are inspectable via RabbitMQ Management UI on port 15672.
          </p>
          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Worker Container</th>
                  <th>Queue / Routing</th>
                  <th>Implemented Guarantees</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="ph-mono">examination-worker</td>
                  <td className="ph-mono">q.exam.allocation, q.exam.admit-card</td>
                  <td>Advisory lock, S3-first PDF upload, ack-after-commit</td>
                </tr>
                <tr>
                  <td className="ph-mono">evaluation-worker</td>
                  <td className="ph-mono">q.eval.sheet-ingestion, q.eval.scoring</td>
                  <td>S3 SHA-256 + grid-v1 OMR read, REQUIRES_REVIEW, skipDuplicates</td>
                </tr>
                <tr>
                  <td className="ph-mono">result-service</td>
                  <td className="ph-mono">q.result.projection</td>
                  <td>Stages runs unpublished until final REVISED release gate</td>
                </tr>
                <tr>
                  <td className="ph-mono">notification-worker</td>
                  <td className="ph-mono">q.notify.dispatch</td>
                  <td>Foundation consumer active (Priority 2 SMS/WhatsApp pending)</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="ph-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
            <Terminal size={18} color="#142D4E" />
            <h2 className="ph-h2" style={{ margin: 0 }}>Verified Scenario Commands</h2>
          </div>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: 0 }}>
            Run isolated integration tests and seeded CLI scenarios directly against Docker containers without resetting development data:
          </p>
          <pre style={{ background: '#0F172A', color: '#E2E8F0', padding: '0.85rem', borderRadius: 4, overflowX: 'auto', fontSize: '0.78rem' }}>
{`pnpm test:scenario1   # Payment timeout + 1hr late callback
pnpm test:scenario2   # Deterministic seat allocation
pnpm test:scenario4   # Worker kill + admit card recovery
pnpm test:scenario7   # Resumable + duplicate-safe sheets
pnpm test:scenario10  # Revised key + re-score + normalisation
pnpm scenario -- --scenario 10 --seed 42`}
          </pre>
        </section>
      </div>

      <section className="ph-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
          <Clock size={18} color="#142D4E" />
          <h2 className="ph-h2" style={{ margin: 0 }}>Test-Only Virtual Clock &amp; Simulator Controls</h2>
        </div>
        <AlertBanner tone="warning" title="Authorized Testing Environments Only">
          Internal test-control tokens are intentionally excluded from frontend bundles (ADR-004). Enter a valid token dynamically to inspect test controls when exposed, or use CLI runner scripts.
        </AlertBanner>
        {error && <AlertBanner tone="error">{error}</AlertBanner>}
        {opsMsg && <AlertBanner tone="info">{opsMsg}</AlertBanner>}

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="ph-field" style={{ flex: 1, minWidth: 240 }}>
            <span className="ph-label">X-Test-Control-Token (optional session check, never stored)</span>
            <input
              className="ph-input"
              type="password"
              value={testControlToken}
              onChange={(e) => setTestControlToken(e.target.value)}
              placeholder="Enter local test-control token"
            />
          </label>
          <button type="button" className="ph-btn" onClick={() => void handleInspectSimulators()}>
            Check Simulator Endpoints
          </button>
        </div>

        {simInfoJson && <pre style={{ marginTop: '0.75rem', fontSize: '0.78rem' }}>{simInfoJson}</pre>}
      </section>
    </PortalLayout>
  );
}
