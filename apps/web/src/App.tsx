import { useEffect, useState } from 'react';

interface ServiceProbe {
  name: string;
  path: string;
  status: 'loading' | 'up' | 'down';
  detail?: string;
}

const PROBES: Array<{ name: string; path: string }> = [
  { name: 'Application Service', path: '/api/v1/applications/info' },
  { name: 'Examination Service', path: '/api/v1/examination/info' },
  { name: 'Evaluation Service', path: '/api/v1/evaluation/info' },
  { name: 'Result Service', path: '/api/v1/results/info' },
  { name: 'Notification Service', path: '/api/v1/notifications/info' },
  { name: 'Vendor Simulators', path: '/simulators/info' },
];

export function App() {
  const [services, setServices] = useState<ServiceProbe[]>(
    PROBES.map((p) => ({ ...p, status: 'loading' })),
  );
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [category, setCategory] = useState<'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD'>('GENERAL');
  const [appId, setAppId] = useState('');
  const [statusLog, setStatusLog] = useState<string>('');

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
    return () => {
      active = false;
    };
  }, []);

  async function handleRegisterAndApply(e: React.FormEvent) {
    e.preventDefault();
    setStatusLog('Submitting registration and application...');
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
        }),
      });
      const cand = await candRes.json();
      if (!candRes.ok) {
        setStatusLog(`Registration error: ${JSON.stringify(cand)}`);
        return;
      }

      const appRes = await fetch('/api/v1/applications', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          candidateId: cand.id,
          districtPref1: 'D01',
          districtPref2: 'D02',
          districtPref3: 'D03',
        }),
      });
      const appData = await appRes.json();
      if (!appRes.ok) {
        setStatusLog(`Application error: ${JSON.stringify(appData)}`);
        return;
      }
      setAppId(appData.id);
      setStatusLog(
        `Application ${appData.applicationNumber} created (${appData.status}, fee: ₹${appData.feeAmountInr}).`,
      );
    } catch (err) {
      setStatusLog(err instanceof Error ? err.message : 'Request failed');
    }
  }

  async function handlePayFee() {
    if (!appId) return;
    setStatusLog('Initiating ₹500 fee payment...');
    const res = await fetch(`/api/v1/applications/${appId}/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': `web-${appId}`,
      },
    });
    const data = await res.json();
    setStatusLog(`Payment response (HTTP ${res.status}): ${JSON.stringify(data)}`);
  }

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 880, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>ParikshaHub Platform</h1>
      <p>Saptagiri State Recruitment Board — Service Health &amp; Candidate Fee Portal</p>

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
        <h2>Candidate Application &amp; Fee Payment (Scenario 1)</h2>
        <form onSubmit={handleRegisterAndApply} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <input
            type="text"
            placeholder="Full Name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
          />
          <input
            type="email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <select value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
            <option value="GENERAL">GENERAL (₹500)</option>
            <option value="OBC">OBC (₹500)</option>
            <option value="EWS">EWS (₹500)</option>
            <option value="SC">SC (Waived ₹0)</option>
            <option value="ST">ST (Waived ₹0)</option>
            <option value="PWD">PWD (Waived ₹0)</option>
          </select>
          <button type="submit">Register &amp; Apply</button>
          {appId && (
            <button type="button" onClick={() => void handlePayFee()}>
              Pay ₹500 Fee
            </button>
          )}
        </form>
        {statusLog && (
          <pre style={{ marginTop: '1rem', background: '#f8fafc', padding: '0.75rem', overflowX: 'auto' }}>
            {statusLog}
          </pre>
        )}
      </section>
    </main>
  );
}
