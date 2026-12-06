import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { LOADING_DELAY_MS, useDelayedPending } from './LoadingContext';
import { StatusBadge } from './UiPrimitives';

export function InlineSpinner({
  size = 14,
  label = 'Loading',
}: {
  size?: number;
  label?: string;
}) {
  return (
    <span
      className="ph-spinner"
      style={{ width: size, height: size }}
      role="status"
      aria-label={label}
    />
  );
}

export interface LoadingButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  busy?: boolean;
  pendingLabel?: string;
  children: ReactNode;
}

/**
 * Prevents duplicate submissions at 0ms (`disabled`) while only revealing
 * the visual spinner / pending text once `busy` exceeds 100ms.
 */
export function LoadingButton({
  busy = false,
  pendingLabel,
  disabled,
  children,
  className = 'ph-btn',
  type = 'button',
  ...rest
}: LoadingButtonProps) {
  const showSpinner = useDelayedPending(busy, LOADING_DELAY_MS);
  return (
    <button
      {...rest}
      type={type}
      className={className}
      disabled={Boolean(disabled || busy)}
      aria-busy={busy || undefined}
    >
      {showSpinner ? (
        <>
          <InlineSpinner size={14} label={pendingLabel ?? 'Processing'} />
          <span>{pendingLabel ?? children}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
}

export function InlineRefreshBadge({
  active,
  label = 'Refreshing...',
}: {
  active: boolean;
  label?: string;
}) {
  const show = useDelayedPending(active, LOADING_DELAY_MS);
  if (!show) return null;
  return (
    <span className="ph-refresh-chip" role="status" aria-live="polite">
      <RefreshCw size={12} className="ph-spin-icon" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function SkeletonBlock({
  width = '100%',
  height = 16,
  className = '',
}: {
  width?: string | number;
  height?: number;
  className?: string;
}) {
  return (
    <div
      className={`ph-skeleton ${className}`.trim()}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}

export function SkeletonStatGrid({ count = 4 }: { count?: number }) {
  return (
    <div
      className="ph-grid ph-grid-4"
      style={{ marginBottom: '1.25rem' }}
      role="status"
      aria-label="Loading summary metrics"
    >
      {Array.from({ length: count }, (_, idx) => (
        <div key={idx} className="ph-stat-card">
          <SkeletonBlock width="58%" height={12} />
          <div style={{ marginTop: 10 }}>
            <SkeletonBlock width="42%" height={26} />
          </div>
          <div style={{ marginTop: 8 }}>
            <SkeletonBlock width="76%" height={12} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SkeletonTable({
  rows = 5,
  cols = 5,
  label = 'Loading records...',
}: {
  rows?: number;
  cols?: number;
  label?: string;
}) {
  return (
    <div className="ph-table-wrap" role="status" aria-label={label}>
      <table className="ph-table">
        <thead>
          <tr>
            {Array.from({ length: cols }, (_, c) => (
              <th key={c}>
                <SkeletonBlock width="70%" height={12} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, r) => (
            <tr key={r}>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c}>
                  <SkeletonBlock width={c === 0 ? '82%' : '66%'} height={14} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DelayedLoadingPanel({
  loading,
  label = 'Loading...',
  children,
}: {
  loading: boolean;
  label?: string;
  children?: ReactNode;
}) {
  const show = useDelayedPending(loading, LOADING_DELAY_MS);
  if (!show) return null;
  if (children) return <>{children}</>;
  return (
    <div className="ph-card" role="status" aria-label={label}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: 'var(--color-text-muted)' }}>
        <InlineSpinner size={16} label={label} />
        <span style={{ fontSize: '0.88rem', fontWeight: 500 }}>{label}</span>
      </div>
    </div>
  );
}

export function JobStatusBanner({
  title,
  status,
  processed,
  total,
  subtitle,
}: {
  title: string;
  status: string;
  processed?: number;
  total?: number;
  subtitle?: string;
}) {
  const norm = status.toUpperCase();
  const tone =
    norm === 'COMPLETED' || norm === 'ISSUED' || norm === 'PUBLISHED'
      ? 'success'
      : norm === 'FAILED' || norm === 'CANCELLED'
        ? 'error'
        : norm === 'RUNNING' || norm === 'PROCESSING' || norm === 'QUEUED' || norm === 'PENDING'
          ? 'warning'
          : 'neutral';
  const active =
    norm === 'RUNNING' || norm === 'PROCESSING' || norm === 'QUEUED' || norm === 'PENDING';
  const pct =
    typeof processed === 'number' && typeof total === 'number' && total > 0
      ? Math.min(100, Math.round((processed / total) * 100))
      : null;

  return (
    <div className="ph-job-banner" role="status" aria-live="polite">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          {active && <InlineSpinner size={13} label={`${title} ${norm}`} />}
          <strong style={{ fontSize: '0.86rem', color: 'var(--color-navy)' }}>{title}</strong>
        </div>
        <StatusBadge tone={tone}>
          {norm}
          {pct !== null ? ` (${processed}/${total} · ${pct}%)` : ''}
        </StatusBadge>
      </div>
      {pct !== null && (
        <div className="ph-job-meter" aria-hidden="true">
          <div className="ph-job-meter-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
      {subtitle && (
        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
          {subtitle}
        </div>
      )}
    </div>
  );
}
