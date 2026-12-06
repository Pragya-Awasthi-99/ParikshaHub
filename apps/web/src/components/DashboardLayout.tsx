import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Award,
  Bell,
  Building2,
  ClipboardCheck,
  CreditCard,
  FileCheck2,
  FileDiff,
  FlaskConical,
  GitBranch,
  Home,
  KeyRound,
  LogOut,
  Menu,
  PanelLeft,
  Receipt,
  ScanLine,
  Send,
  Shield,
  UserCheck,
  X,
} from 'lucide-react';
import { useAuth, type PortalRole } from '../auth/AuthContext';
import { defaultHomeForRole, roleDisplayName } from '../lib/roles';
import { PublicLayout } from './PublicLayout';
import { LoadingState, StatusBadge } from './UiPrimitives';

interface NavEntry {
  to: string;
  label: string;
  icon: ReactNode;
  matchExact?: boolean;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return 'PH';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}

function getRoleNavigationGroups(role: PortalRole): Array<{ heading: string; items: NavEntry[] }> {
  if (role === 'CANDIDATE') {
    return [
      {
        heading: 'Candidate Workspace',
        items: [
          { to: '/candidate', label: 'Overview', icon: <UserCheck size={18} />, matchExact: true },
          { to: '/candidate?section=payment', label: 'Payment & Fee', icon: <Receipt size={18} /> },
          { to: '/candidate?section=admit-card', label: 'Seat & Admit Card', icon: <CreditCard size={18} /> },
          { to: '/candidate?section=results', label: 'Results & Marks', icon: <Award size={18} /> },
          { to: '/candidate?section=objections', label: 'Objections & Alerts', icon: <Bell size={18} /> },
        ],
      },
    ];
  }

  if (role === 'CONTROLLER') {
    return [
      {
        heading: 'Controller Workspace',
        items: [
          { to: '/controller', label: 'Overview', icon: <ClipboardCheck size={18} />, matchExact: true },
          { to: '/controller?tab=centres', label: 'Centres & Shifts', icon: <Building2 size={18} /> },
          { to: '/controller?tab=allocation', label: 'Seat Allocation', icon: <GitBranch size={18} /> },
          { to: '/controller?tab=admit-cards', label: 'Admit Cards', icon: <FileCheck2 size={18} /> },
          { to: '/controller?tab=payments', label: 'Payment Ledger', icon: <Receipt size={18} /> },
          { to: '/controller?tab=notifications', label: 'Notifications & SLA', icon: <Bell size={18} /> },
        ],
      },
      {
        heading: 'Administration',
        items: [
          { to: '/ops', label: 'System Operations', icon: <Activity size={18} /> },
        ],
      },
    ];
  }

  if (role === 'SCANNING_OPERATOR') {
    return [
      {
        heading: 'Scanning Operations',
        items: [
          { to: '/scanning-hub', label: 'Active Ingestion', icon: <ScanLine size={18} />, matchExact: true },
          { to: '/scanning-hub?tab=batches', label: 'Batch Sessions', icon: <ClipboardCheck size={18} /> },
          { to: '/scanning-hub?tab=sheets', label: 'Answer Sheets', icon: <FileCheck2 size={18} /> },
          { to: '/scanning-hub?tab=simulator', label: 'Upload Simulator', icon: <FlaskConical size={18} /> },
        ],
      },
    ];
  }

  // EVALUATOR
  return [
    {
      heading: 'Evaluation Workspace',
      items: [
        { to: '/evaluation', label: 'Answer Keys (150-Q)', icon: <KeyRound size={18} />, matchExact: true },
        { to: '/evaluation?tab=scoring', label: 'Scoring & Normalisation', icon: <Award size={18} /> },
        { to: '/evaluation?tab=comparison', label: 'Marks Comparison', icon: <FileDiff size={18} /> },
        { to: '/evaluation?tab=objections', label: 'Objections & Alerts', icon: <AlertTriangle size={18} /> },
        { to: '/evaluation?tab=publication', label: 'Result Publication', icon: <Send size={18} /> },
      ],
    },
  ];
}

export function DashboardLayout({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  const { user, loading, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(256);
  const [isResizing, setIsResizing] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isResizing) return;
    const onMove = (e: MouseEvent) => {
      if (e.clientX < 185) {
        setSidebarOpen(false);
      } else {
        setSidebarOpen(true);
        setSidebarWidth(Math.min(Math.max(e.clientX, 210), 380));
      }
    };
    const onUp = () => setIsResizing(false);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [isResizing]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [profileMenuOpen]);

  // Strict separation rule: DashboardLayout never renders without an authenticated user
  if (loading) {
    return (
      <PublicLayout title={title}>
        <LoadingState label="Verifying authenticated session..." />
      </PublicLayout>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  async function handleLogout() {
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    await logout();
    navigate('/', { replace: true });
  }

  const navGroups = getRoleNavigationGroups(user.role);
  const currentFullPath = `${location.pathname}${location.search}`;

  function isLinkActive(entry: NavEntry): boolean {
    if (entry.to.includes('?')) {
      return currentFullPath === entry.to;
    }
    if (entry.matchExact) {
      return location.pathname === entry.to && !location.search;
    }
    return location.pathname === entry.to || location.pathname.startsWith(`${entry.to}/`);
  }

  return (
    <div className="ph-app-shell" data-layout="dashboard" data-role={user.role}>
      <div
        className={`ph-mobile-backdrop${mobileMenuOpen ? ' open' : ''}`}
        onClick={() => setMobileMenuOpen(false)}
        aria-hidden="true"
      />

      <aside
        className={`ph-aside${!sidebarOpen ? ' collapsed' : ''}${mobileMenuOpen ? ' mobile-open' : ''}`}
        style={{ width: sidebarOpen ? `${sidebarWidth}px` : undefined }}
        aria-label="Authenticated workspace navigation"
      >
        <div className="ph-aside-header">
          <Link
            to={defaultHomeForRole(user.role)}
            className="ph-brand"
            onClick={() => setMobileMenuOpen(false)}
          >
            <div className="ph-brand-mark">
              <Shield size={18} />
            </div>
            {(sidebarOpen || mobileMenuOpen) && (
              <div style={{ minWidth: 0 }}>
                <div className="ph-brand-title">ParikshaHub</div>
                <div className="ph-brand-sub">{roleDisplayName(user.role)}</div>
              </div>
            )}
          </Link>

          <button
            type="button"
            className="ph-collapse-btn"
            onClick={() => setSidebarOpen((s) => !s)}
            title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          >
            <PanelLeft size={18} />
          </button>

          <button
            type="button"
            className="ph-collapse-btn ph-mobile-close-btn"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={18} />
          </button>
        </div>

        <div
          className={`ph-aside-resizer${isResizing ? ' active' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            setIsResizing(true);
          }}
          title="Drag to resize sidebar"
          aria-hidden="true"
        >
          <div className="ph-aside-resizer-grip" />
        </div>

        <div className="ph-aside-scroll">
          {navGroups.map((group) => (
            <div key={group.heading} style={{ width: '100%' }}>
              {sidebarOpen && <div className="ph-aside-section-label">{group.heading}</div>}
              <nav className="ph-aside-nav" aria-label={group.heading}>
                {group.items.map((item) => {
                  const active = isLinkActive(item);
                  return (
                    <div key={item.to} className="ph-aside-item-wrap">
                      <Link
                        to={item.to}
                        onClick={() => setMobileMenuOpen(false)}
                        className={`ph-aside-link${active ? ' active' : ''}`}
                      >
                        <span style={{ display: 'inline-flex', flexShrink: 0 }}>{item.icon}</span>
                        {sidebarOpen && <span>{item.label}</span>}
                      </Link>
                      {!sidebarOpen && <span className="ph-aside-tooltip">{item.label}</span>}
                    </div>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>

        <div className="ph-aside-footer" ref={profileRef}>
          <button
            type="button"
            className="ph-aside-profile-trigger"
            onClick={() => setProfileMenuOpen((o) => !o)}
            aria-expanded={profileMenuOpen}
            aria-label="Account profile and sign out"
          >
            <div className="ph-avatar-circle">{initialsOf(user.fullName)}</div>
            {sidebarOpen && (
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontSize: '0.84rem',
                    fontWeight: 700,
                    color: 'var(--color-navy)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {user.fullName}
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                  {roleDisplayName(user.role)}
                </div>
              </div>
            )}
          </button>

          {profileMenuOpen && (
            <div className="ph-profile-popover" role="menu">
              <div style={{ padding: '0.5rem 0.85rem', borderBottom: '1px solid var(--color-border)' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--color-navy)' }}>
                  {user.fullName}
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                  {user.email}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-navy)', marginTop: '0.15rem', fontWeight: 600 }}>
                  {roleDisplayName(user.role)}
                </div>
              </div>
              <Link
                to="/"
                className="ph-popover-item"
                onClick={() => setProfileMenuOpen(false)}
              >
                <Home size={15} /> Public Portal Home
              </Link>
              <button
                type="button"
                className="ph-popover-item danger"
                onClick={() => void handleLogout()}
              >
                <LogOut size={15} /> Sign Out
              </button>
            </div>
          )}
        </div>
      </aside>

      <div className="ph-workspace">
        <div className="ph-notice-strip">
          <strong>ParikshaHub</strong> — Saptagiri State Recruitment Board (Authorised Session)
        </div>

        <header className="ph-topbar-sticky">
          <div className="ph-topbar-left">
            <button
              type="button"
              className="ph-mobile-menu-btn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={18} />
            </button>
            <div
              style={{
                fontWeight: 700,
                color: 'var(--color-navy)',
                fontSize: '0.95rem',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {title ?? 'ParikshaHub Workspace'}
            </div>
          </div>

          <div className="ph-topbar-right">
            <StatusBadge tone="info">{roleDisplayName(user.role)}</StatusBadge>
            <button
              type="button"
              className="ph-btn ph-btn-sm"
              onClick={() => void handleLogout()}
              aria-label="Sign out"
            >
              <LogOut size={14} /> Sign Out
            </button>
          </div>
        </header>

        <main className="ph-main">{children}</main>

        <footer className="ph-footer">
          <div className="ph-footer-inner">
            <span>ParikshaHub — Saptagiri State Recruitment Board (Fictional Assessment System)</span>
            <span>All examination timestamps displayed in IST (Asia/Kolkata).</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
