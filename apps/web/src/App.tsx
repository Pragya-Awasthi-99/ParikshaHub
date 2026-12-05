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

  useEffect(() => {
    let active = true;
    void Promise.all(
      PROBES.map(async (probe) => {
        try {
          const res = await fetch(probe.path);
          const data = (await res.json()) as { status?: string; service?: string };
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

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 880, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>ParikshaHub Platform</h1>
      <p>Saptagiri State Recruitment Board — Foundation Health &amp; Service Topology</p>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1.5rem' }}>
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
    </main>
  );
}
