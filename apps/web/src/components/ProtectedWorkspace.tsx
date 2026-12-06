import type { ReactNode } from 'react';
import { useAuth, type PortalRole } from '../auth/AuthContext';
import { DashboardLayout } from './DashboardLayout';
import { PublicLayout } from './PublicLayout';
import { DelayedLoadingPanel } from './LoadingPrimitives';
import { RoleAccessGate } from './UiPrimitives';

/**
 * Enforces strict separation between PublicLayout (unauthenticated) and
 * DashboardLayout (authenticated, role-restricted).
 */
export function ProtectedWorkspace({
  title,
  headerActions,
  allowedRoles,
  portalName,
  children,
}: {
  title: string;
  headerActions?: ReactNode;
  allowedRoles: PortalRole[];
  portalName: string;
  children: ReactNode;
}) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <PublicLayout title={title}>
        <DelayedLoadingPanel loading={true} label="Verifying signed-in session..." />
      </PublicLayout>
    );
  }

  if (!user) {
    return (
      <PublicLayout title={title}>
        <RoleAccessGate
          requiredRoles={allowedRoles}
          currentRole={undefined}
          portalName={portalName}
        />
      </PublicLayout>
    );
  }

  if (!allowedRoles.includes(user.role)) {
    return (
      <DashboardLayout title="Access Restricted">
        <RoleAccessGate
          requiredRoles={allowedRoles}
          currentRole={user.role}
          portalName={portalName}
        />
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout title={title} headerActions={headerActions}>
      {children}
    </DashboardLayout>
  );
}
