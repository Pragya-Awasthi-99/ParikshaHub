import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  Lock,
  XCircle,
} from 'lucide-react';
import type { PortalRole } from '../auth/AuthContext';
import { defaultHomeForRole } from '../lib/roles';

export type BadgeTone = 'success' | 'warning' | 'error' | 'info' | 'neutral';

export function StatusBadge({
  tone,
  children,
}: {
  tone: BadgeTone;
  children: ReactNode;
}) {
  return <span className={`ph-badge ph-badge-${tone}`}>{children}</span>;
}

export function AlertBanner({
  tone,
  title,
  children,
}: {
  tone: 'success' | 'warning' | 'error' | 'info';
  title?: string;
  children: ReactNode;
}) {
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? AlertTriangle
        : tone === 'error'
          ? XCircle
          : Info;
  const cls =
    tone === 'info' ? 'ph-panel-beige' : `ph-alert ph-alert-${tone}`;

  return (
    <div className={cls} role="status">
      <Icon size={18} style={{ flexShrink: 0, marginTop: 2 }} />
      <div>
        {title && <div style={{ fontWeight: 600, marginBottom: '0.15rem' }}>{title}</div>}
        <div>{children}</div>
      </div>
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string | number;
  hint?: string;
}) {
  return (
    <div className="ph-stat-card">
      <div className="ph-stat-label">{label}</div>
      <div className="ph-stat-value">{value}</div>
      {hint && <div className="ph-stat-hint">{hint}</div>}
    </div>
  );
}

export function LoadingState({ label = 'Loading data from server...' }: { label?: string }) {
  return (
    <div className="ph-card" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: 'var(--color-text-muted)' }}>
      <Loader2 size={18} />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="ph-panel-beige" style={{ textAlign: 'left' }}>
      <div style={{ fontWeight: 600, color: 'var(--color-navy)', marginBottom: '0.25rem' }}>
        {title}
      </div>
      <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>{description}</div>
      {action && <div style={{ marginTop: '0.75rem' }}>{action}</div>}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  busy = false,
  onCancel,
  onConfirm,
  children,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="ph-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="ph-confirm-title">
      <div className="ph-modal">
        <h2 id="ph-confirm-title" className="ph-h2">{title}</h2>
        <p style={{ margin: '0 0 1rem', color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>
          {message}
        </p>
        {children && <div style={{ marginBottom: '1rem' }}>{children}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
          <button type="button" className="ph-btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="ph-btn ph-btn-primary" onClick={onConfirm} disabled={busy}>
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function PaginationBar({
  page,
  limit,
  totalCount,
  onPageChange,
}: {
  page: number;
  limit: number;
  totalCount: number;
  onPageChange: (nextPage: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.75rem', fontSize: '0.85rem' }}>
      <span style={{ color: 'var(--color-text-muted)' }}>
        Showing page {page} of {totalPages} ({totalCount} total records)
      </span>
      <div style={{ display: 'flex', gap: '0.4rem' }}>
        <button
          type="button"
          className="ph-btn ph-btn-sm"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </button>
        <button
          type="button"
          className="ph-btn ph-btn-sm"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function RoleAccessGate({
  requiredRoles,
  currentRole,
  portalName,
}: {
  requiredRoles: PortalRole[];
  currentRole: PortalRole | undefined;
  portalName: string;
}) {
  return (
    <div className="ph-card" style={{ maxWidth: 560, margin: '2rem auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <Lock size={20} color="#142D4E" />
        <h2 className="ph-h2" style={{ margin: 0 }}>{portalName} — Authorised Access Required</h2>
      </div>
      <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>
        {currentRole
          ? `Your current account role is not authorised for ${portalName}. Required role: ${requiredRoles.join(' or ')}.`
          : `Please sign in to access ${portalName}.`}
      </p>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '1rem' }}>
        {currentRole ? (
          <Link to={defaultHomeForRole(currentRole)} className="ph-btn ph-btn-primary">
            Go to My Dashboard
          </Link>
        ) : (
          <>
            <Link to="/login" className="ph-btn ph-btn-primary">
              Sign In
            </Link>
            {requiredRoles.includes('CANDIDATE') && (
              <Link to="/register" className="ph-btn">
                Register Candidate Account
              </Link>
            )}
          </>
        )}
        <Link to="/" className="ph-btn">
          Return to Portal Home
        </Link>
      </div>
    </div>
  );
}

export const STANDARD_DISTRICT_OPTIONS = [
  'D01',
  'D02',
  'D03',
  'D04',
  'D05',
  'D06',
  'D07',
  'D08',
  'D09',
  'D10',
] as const;

export function DistrictSelect({
  label,
  value,
  onChange,
  extraDistricts = [],
  allowCustom = false,
}: {
  label: string;
  value: string;
  onChange: (nextDistrict: string) => void;
  extraDistricts?: string[];
  allowCustom?: boolean;
}) {
  const options = Array.from(
    new Set([
      ...STANDARD_DISTRICT_OPTIONS,
      ...extraDistricts.map((d) => d.trim().toUpperCase()).filter(Boolean),
    ]),
  ).sort();
  const isCustomValue = value && !options.includes(value);

  return (
    <label className="ph-field">
      <span className="ph-label">{label}</span>
      <select
        className="ph-select"
        value={isCustomValue ? '__CUSTOM__' : value}
        onChange={(e) => {
          if (e.target.value === '__CUSTOM__') {
            onChange('');
          } else {
            onChange(e.target.value);
          }
        }}
      >
        {options.map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
        {allowCustom && <option value="__CUSTOM__">+ Custom District Code...</option>}
      </select>
      {allowCustom && isCustomValue && (
        <input
          className="ph-input"
          style={{ marginTop: '0.35rem' }}
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          placeholder="Enter district code (e.g. D11)"
          required
        />
      )}
    </label>
  );
}

export function SectionTabs<T extends string>({
  tabs,
  activeTab,
  onChange,
}: {
  tabs: Array<{ id: T; label: string; icon?: ReactNode }>;
  activeTab: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="ph-tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={activeTab === t.id}
          className={`ph-tab-btn${activeTab === t.id ? ' active' : ''}`}
          onClick={() => onChange(t.id)}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  );
}
