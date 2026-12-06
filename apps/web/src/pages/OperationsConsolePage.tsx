import { useCallback, useEffect, useState } from 'react';
import { Activity, Clock, RefreshCw, Server, Terminal } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../components/ToastContext';
import { apiJson } from '../lib/api';
import { InlineRefreshBadge, LoadingButton } from '../components/LoadingPrimitives';
import { ProtectedWorkspace } from '../components/ProtectedWorkspace';
import {
  AlertBanner,
  SectionTabs,
  StatCard,
  StatusBadge,
} from '../components/UiPrimitives';

type OpsSubTab = 'readiness' | 'testing';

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
  const { user } = useAuth();
  const toast = useToast();

  const [subTab, setSubTab] = useState<OpsSubTab>('readiness');
  const [probes, setProbes] = useState<ServiceProbe[]>(
    SERVICE_PROBES.map((p) => ({ ...p, status: 'loading' })),
  );
  const [probing, setProbing] = useState(false);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [testControlToken, setTestControlToken] = useState('');
  const [simInfoJson, setSimInfoJson] = useState('');
  const [opsMsg, setOpsMsg] = useState('');
  const [error, setError] = useState('');

  const runHealthProbes = useCallback(
    async (notify = false) => {
      if (user?.role !== 'CONTROLLER') return;
      setProbing(true);
      try {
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
        if (notify) {
          const downCount = results.filter((r) => r.status === 'down').length;
          if (downCount === 0) {
            toast.showSuccess('All 6 platform services are responding normally.');
          } else {
            toast.showWarning(`${downCount} service probe(s) returned errors.`);
          }
        }
      } finally {
        setProbing(false);
      }
    },
    [user?.role, toast],
  );

  useEffect(() => {
    void runHealthProbes(false);
  }, [runHealthProbes]);

  async function handleInspectSimulators() {
    setError('');
    setOpsMsg('');
    setInspectBusy(true);
    try {
      const simInfo = await apiJson<Record<string, unknown>>('/simulators/info');
      setSimInfoJson(JSON.stringify(simInfo, null, 2));
      setOpsMsg(
        testControlToken.trim()
          ? 'The public gateway blocks internal fault endpoints; target direct internal port 4010 with X-Test-Control-Token for test fault injection.'
          : 'Loaded simulator capabilities from /simulators/info.',
      );
      toast.showSuccess('Simulator capabilities refreshed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not query simulator info');
    } finally {
      setInspectBusy(false);
    }
  }

  const healthyCount = probes.filter((p) => p.status === 'up').length;
  const headerActions = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <InlineRefreshBadge active={probing} label="Probing..." />
      <LoadingButton
        type="button"
        className="ph-btn ph-btn-sm"
        busy={probing}
        pendingLabel="Probing..."
        onClick={() => void runHealthProbes(true)}
      >
        <RefreshCw size={14} /> Re-probe Services
      </LoadingButton>
    </div>
  );

  return (
    <ProtectedWorkspace
      title="System Operations"
      headerActions={headerActions}
      allowedRoles={['CONTROLLER']}
      portalName="System Operations"
    >
      <div className="ph-grid ph-grid-3" style={{ marginBottom: '1.25rem' }}>
        <StatCard label="Services Reachable" value={`${healthyCount} / ${probes.length}`} />
        <StatCard label="Message Broker" value="RabbitMQ Active" hint="Dead-letter & retry queues configured" />
        <StatCard label="Object & Cache Stores" value="PostgreSQL / Redis / S3" hint="Isolated per-service databases" />
      </div>

      <SectionTabs<OpsSubTab>
        activeTab={subTab}
        onChange={setSubTab}
        tabs={[
          { id: 'readiness', label: 'Service Readiness & Workers', icon: <Server size={15} /> },
          { id: 'testing', label: 'Simulator & Test Controls', icon: <Clock size={15} /> },
        ]}
      />

      {subTab === 'readiness' && (
        <>
          <section className="ph-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <Server size={18} color="#142D4E" />
              <h2 className="ph-h2" style={{ margin: 0 }}>Service Connectivity</h2>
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

          <section className="ph-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
              <Activity size={18} color="#142D4E" />
              <h2 className="ph-h2" style={{ margin: 0 }}>Asynchronous Worker Queues</h2>
            </div>
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead>
                  <tr>
                    <th>Worker</th>
                    <th>Queues</th>
                    <th>Responsibility</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="ph-mono">examination-worker</td>
                    <td className="ph-mono">q.exam.allocation, q.exam.admit-card</td>
                    <td>Seat allocation runs and admit card PDF generation</td>
                  </tr>
                  <tr>
                    <td className="ph-mono">evaluation-worker</td>
                    <td className="ph-mono">q.eval.sheet-ingestion, q.eval.scoring</td>
                    <td>OMR sheet ingestion, quarantine on unreadable scans, and scoring</td>
                  </tr>
                  <tr>
                    <td className="ph-mono">result-service</td>
                    <td className="ph-mono">q.result.projection</td>
                    <td>Result projection gated behind revised-key publication</td>
                  </tr>
                  <tr>
                    <td className="ph-mono">notification-worker</td>
                    <td className="ph-mono">q.notify.dispatch</td>
                    <td>Rate-limited SMS delivery with WhatsApp fallback</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {subTab === 'testing' && (
        <div className="ph-grid ph-grid-2" style={{ alignItems: 'start' }}>
          <section className="ph-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
              <Clock size={18} color="#142D4E" />
              <h2 className="ph-h2" style={{ margin: 0 }}>Test-Only Virtual Clock &amp; Simulators</h2>
            </div>
            <AlertBanner tone="warning" title="Restricted Testing Environments Only">
              Test-control credentials are excluded from the browser bundle. Enter a valid test token at runtime when inspecting exposed test endpoints, or use CLI verification commands.
            </AlertBanner>
            {error && <AlertBanner tone="error">{error}</AlertBanner>}
            {opsMsg && <AlertBanner tone="info">{opsMsg}</AlertBanner>}

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <label className="ph-field" style={{ flex: 1, minWidth: 220 }}>
                <span className="ph-label">Test Control Token (runtime check only)</span>
                <input
                  className="ph-input"
                  type="password"
                  value={testControlToken}
                  onChange={(e) => setTestControlToken(e.target.value)}
                  placeholder="Enter local test-control token"
                />
              </label>
              <LoadingButton
                type="button"
                className="ph-btn"
                busy={inspectBusy}
                pendingLabel="Checking..."
                onClick={() => void handleInspectSimulators()}
              >
                Inspect Simulators
              </LoadingButton>
            </div>

            {simInfoJson && (
              <pre style={{ marginTop: '0.75rem', fontSize: '0.78rem', overflowX: 'auto' }}>{simInfoJson}</pre>
            )}
          </section>

          <section className="ph-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
              <Terminal size={18} color="#142D4E" />
              <h2 className="ph-h2" style={{ margin: 0 }}>CLI Verification Reference</h2>
            </div>
            <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: 0 }}>
              Run isolated verification suites directly against live containers without clearing existing portal data:
            </p>
            <pre style={{ background: '#0F172A', color: '#E2E8F0', padding: '0.85rem', borderRadius: 4, overflowX: 'auto', fontSize: '0.78rem', margin: 0 }}>
{`pnpm test:connectivity
pnpm test:scenario1
pnpm test:scenario2
pnpm test:scenario4
pnpm test:scenario7
pnpm test:scenario10
pnpm exec vitest run tests/integration/portal-e2e.test.ts`}
            </pre>
          </section>
        </div>
      )}
    </ProtectedWorkspace>
  );
}
