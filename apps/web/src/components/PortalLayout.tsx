import type { ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import {
  Activity,
  Award,
  ClipboardCheck,
  FileCheck2,
  Home,
  LogIn,
  LogOut,
  QrCode,
  ScanLine,
  Shield,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

export function PortalLayout({
  children,
}: {
  children: ReactNode;
}) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate('/');
  }

  return (
    <div className="ph-shell">
      <div className="ph-notice-strip">
        <strong>ParikshaHub</strong> — Saptagiri State Recruitment Board (Fictional Simulation Platform for Examination Operations &amp; Engineering Assessment; Not an official government website)
      </div>

      <header className="ph-topbar">
        <div className="ph-topbar-inner">
          <Link to="/" className="ph-brand">
            <Shield size={24} />
            <div>
              <div className="ph-brand-title">ParikshaHub</div>
              <div className="ph-brand-sub">Saptagiri State Recruitment Board</div>
            </div>
          </Link>

          <nav className="ph-nav" aria-label="Primary navigation">
            <NavLink to="/" end className={({ isActive }) => `ph-nav-link${isActive ? ' active' : ''}`}>
              <Home size={15} /> Home
            </NavLink>
            <NavLink to="/candidate" className={({ isActive }) => `ph-nav-link${isActive ? ' active' : ''}`}>
              <UserCheck size={15} /> Candidate Portal
            </NavLink>
            <NavLink to="/verify" className={({ isActive }) => `ph-nav-link${isActive ? ' active' : ''}`}>
              <QrCode size={15} /> Verify Admit Card
            </NavLink>
            <NavLink to="/controller" className={({ isActive }) => `ph-nav-link${isActive ? ' active' : ''}`}>
              <ClipboardCheck size={15} /> Controller
            </NavLink>
            <NavLink to="/scanning-hub" className={({ isActive }) => `ph-nav-link${isActive ? ' active' : ''}`}>
              <ScanLine size={15} /> Scanning Hub
            </NavLink>
            <NavLink to="/evaluation" className={({ isActive }) => `ph-nav-link${isActive ? ' active' : ''}`}>
              <Award size={15} /> Evaluation
            </NavLink>
            <NavLink to="/ops" className={({ isActive }) => `ph-nav-link${isActive ? ' active' : ''}`}>
              <Activity size={15} /> Operations
            </NavLink>
          </nav>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {user ? (
              <>
                <span className="ph-user-pill">
                  <FileCheck2 size={14} />
                  <span>{user.fullName}</span>
                  <span style={{ opacity: 0.75 }}>({user.role})</span>
                </span>
                <button
                  type="button"
                  className="ph-btn ph-btn-sm"
                  onClick={() => void handleLogout()}
                  aria-label="Sign out"
                >
                  <LogOut size={14} /> Sign Out
                </button>
              </>
            ) : (
              <Link to="/login" className="ph-btn ph-btn-sm ph-btn-primary">
                <LogIn size={14} /> Sign In / Register
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="ph-main">{children}</main>

      <footer className="ph-footer">
        <div className="ph-footer-inner">
          <span>ParikshaHub — Saptagiri State Recruitment Board (Fictional Assessment System)</span>
          <span>All timestamps shown in IST (Asia/Kolkata). Server-verified session authentication enabled.</span>
        </div>
      </footer>
    </div>
  );
}
