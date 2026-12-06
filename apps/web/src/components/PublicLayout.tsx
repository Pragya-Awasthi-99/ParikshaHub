import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  Shield,
  UserPlus,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { defaultHomeForRole } from '../lib/roles';

interface PublicNavLink {
  to: string;
  label: string;
  matchExact?: boolean;
}

const PUBLIC_NAV_LINKS: PublicNavLink[] = [
  { to: '/', label: 'Home', matchExact: true },
  { to: '/candidate', label: 'Candidate Registration' },
  { to: '/verify', label: 'Verify Admit Card' },
];

export function PublicLayout({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  function isActive(item: PublicNavLink): boolean {
    if (item.matchExact) {
      return location.pathname === item.to;
    }
    return location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
  }

  async function handleLogout() {
    setMobileOpen(false);
    await logout();
    navigate('/', { replace: true });
  }

  return (
    <div className="ph-public-shell" data-layout="public" data-page-title={title ?? 'ParikshaHub'}>
      <div className="ph-public-banner">
        <strong>ParikshaHub</strong> — Saptagiri State Recruitment Board (Official Examination Portal Simulation)
      </div>

      <header className="ph-public-header">
        <div className="ph-public-header-inner">
          <Link to="/" className="ph-public-brand" onClick={() => setMobileOpen(false)}>
            <div className="ph-brand-mark">
              <Shield size={18} />
            </div>
            <div>
              <div style={{ fontSize: '0.96rem', fontWeight: 700, lineHeight: 1.15 }}>
                ParikshaHub
              </div>
              <div style={{ fontSize: '0.7rem', color: 'rgba(255,255,255,0.72)' }}>
                Saptagiri State Recruitment Board
              </div>
            </div>
          </Link>

          <nav className="ph-public-nav" aria-label="Public navigation">
            {PUBLIC_NAV_LINKS.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className={`ph-public-nav-link${isActive(item) ? ' active' : ''}`}
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="ph-public-actions">
            {user ? (
              <>
                <Link to={defaultHomeForRole(user.role)} className="ph-public-btn-primary">
                  <LayoutDashboard size={15} /> Open Dashboard
                </Link>
                <button
                  type="button"
                  className="ph-public-btn-outline"
                  onClick={() => void handleLogout()}
                >
                  <LogOut size={15} /> Sign Out
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="ph-public-btn-outline">
                  <LogIn size={15} /> Sign In
                </Link>
                <Link to="/candidate" className="ph-public-btn-primary">
                  <UserPlus size={15} /> Register
                </Link>
              </>
            )}
          </div>

          <button
            type="button"
            className="ph-public-mobile-btn"
            onClick={() => setMobileOpen((o) => !o)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>

        {mobileOpen && (
          <div className="ph-public-mobile-drawer">
            {PUBLIC_NAV_LINKS.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className={`ph-public-nav-link${isActive(item) ? ' active' : ''}`}
              >
                {item.label}
              </Link>
            ))}
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
              {user ? (
                <>
                  <Link
                    to={defaultHomeForRole(user.role)}
                    className="ph-public-btn-primary"
                    onClick={() => setMobileOpen(false)}
                  >
                    <LayoutDashboard size={15} /> Open Dashboard
                  </Link>
                  <button
                    type="button"
                    className="ph-public-btn-outline"
                    onClick={() => void handleLogout()}
                  >
                    <LogOut size={15} /> Sign Out
                  </button>
                </>
              ) : (
                <>
                  <Link
                    to="/login"
                    className="ph-public-btn-outline"
                    onClick={() => setMobileOpen(false)}
                  >
                    <LogIn size={15} /> Sign In
                  </Link>
                  <Link
                    to="/candidate"
                    className="ph-public-btn-primary"
                    onClick={() => setMobileOpen(false)}
                  >
                    <UserPlus size={15} /> Register
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      <main className="ph-public-main">{children}</main>

      <footer className="ph-public-footer">
        <div className="ph-public-footer-inner">
          <span>
            ParikshaHub — Saptagiri State Recruitment Board (Fictional Assessment System)
          </span>
          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
            <Link to="/">Home</Link>
            <Link to="/candidate">Candidate Registration</Link>
            <Link to="/verify">Verify Admit Card</Link>
            <Link to="/login">Sign In</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
