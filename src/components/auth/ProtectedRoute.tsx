import React, { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';

export default function ProtectedRoute({
  children,
  requireAdmin = false,
  requirePosAccess = false,
  requireOpnameAccess = false,
  requiredFeature,
}: {
  children: React.ReactNode;
  requireAdmin?: boolean;
  requirePosAccess?: boolean;
  requireOpnameAccess?: boolean;
  requiredFeature?: string;
}) {
  const { user, loading, sessionReplacedMessage, isManualLogout, verifyActiveSession } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!user?.id) {
      return;
    }
    void verifyActiveSession({ respectCooldown: true });
  }, [location.pathname, user?.id, verifyActiveSession]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="animate-spin h-8 w-8 text-primary border-4 border-t-transparent rounded-full"></div>
      </div>
    );
  }

  if (!user) {
    if (sessionReplacedMessage) {
      return (
        <Navigate
          to="/login?reason=session_replaced"
          state={{ from: location, authError: sessionReplacedMessage }}
          replace
        />
      );
    }
    return (
      <Navigate
        to="/login"
        state={isManualLogout ? null : { from: location }}
        replace
      />
    );
  }

  if (!user.is_active) {
    return (
      <Navigate
        to="/login"
        state={{
          from: location,
          authError: 'Akun Anda telah dinonaktifkan oleh Admin.',
        }}
        replace
      />
    );
  }

  const isAdmin = user.role === 'admin';
  const canAccessPos = user.can_access_pos !== false;
  const canAccessOpname = user.can_access_opname !== false;
  const opnameOnlyLogin = Boolean(user.opname_only);

  const defaultOperatorRoute =
    (!canAccessPos || opnameOnlyLogin) && canAccessOpname
      ? '/operator/stock-opname'
      : '/admin/kasir';

  if (requireAdmin && !isAdmin) {
    return <Navigate to={defaultOperatorRoute} replace />;
  }

  if (
    !isAdmin &&
    requiredFeature &&
    Array.isArray(user.restrictions) &&
    user.restrictions.includes(requiredFeature)
  ) {
    return <Navigate to={defaultOperatorRoute} replace />;
  }

  const allowPosSwitch = Boolean(
    (location.state as { allowPosSwitch?: boolean } | null)?.allowPosSwitch
  );

  if (requirePosAccess && !isAdmin) {
    if (!canAccessPos) {
      return <Navigate to="/operator/stock-opname" replace />;
    }
    if (opnameOnlyLogin && !allowPosSwitch) {
      return <Navigate to="/operator/stock-opname" replace />;
    }
  }

  if (requireOpnameAccess && !isAdmin && !canAccessOpname) {
    return <Navigate to="/admin/kasir" replace />;
  }

  return <>{children}</>;
}
