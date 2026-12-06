import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, QrCode, ShieldAlert, XCircle } from 'lucide-react';
import { formatIst, isAbortError } from '../lib/api';
import { notifyTrackedRequestStart, useDelayedPending } from '../components/LoadingContext';
import { DelayedLoadingPanel, LoadingButton } from '../components/LoadingPrimitives';
import { PublicLayout } from '../components/PublicLayout';
import { AlertBanner, StatusBadge } from '../components/UiPrimitives';

interface QrVerificationResponse {
  valid: boolean;
  status: string;
  cardVersion?: number;
  rollNumber?: string;
  centreCode?: string | null;
  shiftCode?: string | null;
  verifiedAt?: string;
}

export function PublicQrVerifyPage() {
  const { qrToken } = useParams<{ qrToken?: string }>();
  const navigate = useNavigate();
  const [tokenInput, setTokenInput] = useState(qrToken ?? '');
  const [result, setResult] = useState<QrVerificationResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const showLoading = useDelayedPending(loading);
  const [error, setError] = useState('');

  useEffect(() => {
    setTokenInput(qrToken ?? '');
    if (!qrToken) {
      setResult(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError('');
    const done = notifyTrackedRequestStart();
    fetch(`/api/v1/examination/admit-cards/verify/${encodeURIComponent(qrToken)}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = (await res.json()) as QrVerificationResponse;
        if (!active) return;
        setResult(data);
      })
      .catch((err) => {
        if (!active || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Verification request failed');
      })
      .finally(() => {
        done();
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
      done();
    };
  }, [qrToken]);

  async function handleLookup(e: FormEvent) {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    if (!cleaned) return;
    // Allow pasting full URL or raw UUID token
    const extracted = cleaned.includes('/verify/')
      ? cleaned.split('/verify/').pop() ?? cleaned
      : cleaned;
    navigate(`/verify/${encodeURIComponent(extracted)}`);
  }

  const badgeTone = result?.valid
    ? 'success'
    : result?.status === 'REPLACED' || result?.status === 'WITHDRAWN'
      ? 'warning'
      : 'error';

  return (
    <PublicLayout title="Public Admit Card QR Verification">
      <div style={{ maxWidth: 680, margin: '0 auto' }}>
        <div className="ph-page-header">
          <div>
            <h1 className="ph-h1">Public Admit Card Verification</h1>
            <p className="ph-subtitle">
              Verify authenticity of a ParikshaHub admit card using its QR token (zero candidate PII exposed)
            </p>
          </div>
        </div>

        <form className="ph-card" onSubmit={(e) => void handleLookup(e)}>
          <label className="ph-field">
            <span className="ph-label">Admit Card QR Token or Verification URL</span>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input
                className="ph-input"
                style={{ flex: 1, minWidth: 220 }}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste QR UUID token (e.g. from admit card PDF)"
              />
              <LoadingButton
                type="submit"
                className="ph-btn ph-btn-primary"
                busy={loading}
                pendingLabel="Verifying..."
              >
                <QrCode size={15} /> Verify Token
              </LoadingButton>
            </div>
          </label>
        </form>

        <DelayedLoadingPanel loading={loading} label="Verifying admit card token..." />
        {error && <AlertBanner tone="error">{error}</AlertBanner>}

        {result && !showLoading && (
          <section className="ph-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                {result.valid ? (
                  <CheckCircle2 size={22} color="#15803D" />
                ) : result.status === 'REPLACED' || result.status === 'WITHDRAWN' ? (
                  <ShieldAlert size={22} color="#EAB308" />
                ) : (
                  <XCircle size={22} color="#DC2626" />
                )}
                <h2 className="ph-h2" style={{ margin: 0 }}>
                  {result.valid ? 'Admit Card Valid' : `Admit Card ${result.status}`}
                </h2>
              </div>
              <StatusBadge tone={badgeTone}>{result.valid ? 'VALID' : result.status}</StatusBadge>
            </div>

            {result.valid || result.rollNumber ? (
              <div className="ph-table-wrap">
                <table className="ph-table">
                  <tbody>
                    <tr>
                      <th>Issuance Status</th>
                      <td>{result.status}</td>
                    </tr>
                    <tr>
                      <th>Roll Number</th>
                      <td className="ph-mono">{result.rollNumber ?? 'N/A'}</td>
                    </tr>
                    <tr>
                      <th>Examination Centre</th>
                      <td className="ph-mono">{result.centreCode ?? 'N/A'}</td>
                    </tr>
                    <tr>
                      <th>Shift</th>
                      <td>{result.shiftCode ?? 'N/A'}</td>
                    </tr>
                    <tr>
                      <th>Card Version</th>
                      <td>v{result.cardVersion ?? 1}</td>
                    </tr>
                    <tr>
                      <th>Verified Timestamp</th>
                      <td>{formatIst(result.verifiedAt)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <AlertBanner tone="error">
                No valid admit card record matches this QR token, or the card has been revoked.
              </AlertBanner>
            )}

            <p style={{ marginTop: '0.85rem', marginBottom: 0, fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
              Privacy notice: Public QR verification returns only minimum non-personal examination identifiers—candidate name, photograph, date of birth, and application details are never exposed.
            </p>
          </section>
        )}
      </div>
    </PublicLayout>
  );
}
