import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  apiFetch,
  SESSION_REPLACED_EVENT,
  verifyActiveSession as verifyActiveSessionRequest,
} from '../lib/apiClient';
import { clearAllMasterSyncCache } from '../utils/masterSyncCache';

export const SESSION_HEARTBEAT_INTERVAL_MS = 120_000;
export const SESSION_ROUTE_CHECK_COOLDOWN_MS = 15_000;
const DEFAULT_SESSION_REPLACED_MESSAGE =
  'Sesi Anda telah digantikan oleh login baru di perangkat lain.';

export type UserRole = 'admin' | 'operator';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only: boolean;
  restrictions: string[];
}

export interface SetupAdminPayload {
  full_name: string;
  email: string;
  password: string;
}

export interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  sessionReplacedMessage: string | null;
  isManualLogout?: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  setupAdmin: (payload: SetupAdminPayload) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<AuthUser | null>;
  verifyActiveSession: (options?: { respectCooldown?: boolean }) => Promise<boolean>;
  checkSessionBeforeTransaction: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function normalizeAuthUser(raw: Partial<AuthUser> & { opname_only_login?: boolean }): AuthUser {
  return {
    id: String(raw.id ?? ''),
    email: String(raw.email ?? ''),
    full_name: String(raw.full_name ?? ''),
    role: raw.role === 'admin' ? 'admin' : 'operator',
    is_active: raw.is_active !== false,
    can_access_pos: raw.can_access_pos !== false,
    can_access_opname: raw.can_access_opname !== false,
    opname_only: Boolean(raw.opname_only ?? raw.opname_only_login ?? false),
    restrictions: Array.isArray(raw.restrictions) ? raw.restrictions : [],
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [sessionReplacedMessage, setSessionReplacedMessage] = useState<string | null>(null);
  const [isManualLogout, setIsManualLogout] = useState<boolean>(false);
  const lastHeartbeatAtRef = useRef<number>(0);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const data = await apiFetch<{ user?: AuthUser }>('/api/auth/me', {
        method: 'GET',
      });
      if (data?.user) {
        const normalized = normalizeAuthUser(data.user);
        lastHeartbeatAtRef.current = Date.now();
        setSessionReplacedMessage(null);
        setIsManualLogout(false);
        setUser(normalized);
        return normalized;
      }
      void clearAllMasterSyncCache().catch(() => {});
      setUser(null);
      return null;
    } catch (err) {
      void clearAllMasterSyncCache().catch(() => {});
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        return null;
      }
      setUser(null);
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;

    async function bootstrapSession() {
      try {
        const data = await apiFetch<{ user?: AuthUser }>('/api/auth/me', {
          method: 'GET',
        });
        if (!active) return;
        if (data?.user) {
          lastHeartbeatAtRef.current = Date.now();
          setSessionReplacedMessage(null);
          setUser(normalizeAuthUser(data.user));
        } else {
          void clearAllMasterSyncCache().catch(() => {});
          setUser(null);
        }
      } catch (err) {
        if (!active) return;
        if (!(err instanceof ApiError && err.status === 401)) {
          console.warn('Gagal memeriksa sesi autentikasi:', err);
        }
        void clearAllMasterSyncCache().catch(() => {});
        setUser(null);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    bootstrapSession();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleSessionReplaced = (event: Event) => {
      const customEvent = event as CustomEvent<{ message?: string }>;
      setSessionReplacedMessage(
        customEvent.detail?.message || DEFAULT_SESSION_REPLACED_MESSAGE
      );
      void clearAllMasterSyncCache().catch(() => {});
      setUser(null);
    };

    window.addEventListener(SESSION_REPLACED_EVENT, handleSessionReplaced);
    return () => {
      window.removeEventListener(SESSION_REPLACED_EVENT, handleSessionReplaced);
    };
  }, []);

  const verifyActiveSession = useCallback(
    async (options?: { respectCooldown?: boolean }): Promise<boolean> => {
      if (!user) {
        return false;
      }

      const respectCooldown = options?.respectCooldown ?? false;
      if (respectCooldown && Date.now() - lastHeartbeatAtRef.current < SESSION_ROUTE_CHECK_COOLDOWN_MS) {
        return true;
      }

      lastHeartbeatAtRef.current = Date.now();
      const isValid = await verifyActiveSessionRequest();
      if (!isValid) {
        await clearAllMasterSyncCache().catch(() => {});
        setUser(null);
        return false;
      }
      return true;
    },
    [user]
  );

  const checkSessionBeforeTransaction = useCallback(async (): Promise<boolean> => {
    return verifyActiveSession({ respectCooldown: false });
  }, [verifyActiveSession]);

  useEffect(() => {
    if (!user || typeof window === 'undefined') {
      return;
    }

    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      void verifyActiveSession({ respectCooldown: true });
    }, SESSION_HEARTBEAT_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        Date.now() - lastHeartbeatAtRef.current >= SESSION_HEARTBEAT_INTERVAL_MS
      ) {
        void verifyActiveSession({ respectCooldown: false });
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      window.clearInterval(intervalId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [user, verifyActiveSession]);

  const login = useCallback(async (email: string, password: string): Promise<AuthUser> => {
    const data = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    const normalized = normalizeAuthUser(data.user);
    await clearAllMasterSyncCache().catch(() => {});
    lastHeartbeatAtRef.current = Date.now();
    setSessionReplacedMessage(null);
    setIsManualLogout(false);
    setUser(normalized);
    return normalized;
  }, []);

  const setupAdmin = useCallback(async (payload: SetupAdminPayload): Promise<AuthUser> => {
    const data = await apiFetch<{ user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const normalized = normalizeAuthUser(data.user);
    await clearAllMasterSyncCache().catch(() => {});
    lastHeartbeatAtRef.current = Date.now();
    setSessionReplacedMessage(null);
    setIsManualLogout(false);
    setUser(normalized);
    return normalized;
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await apiFetch<{ ok?: boolean }>('/api/auth/logout', {
        method: 'POST',
      });
    } catch {
      // Tetap bersihkan state lokal meskipun permintaan logout gagal
    } finally {
      await clearAllMasterSyncCache().catch(() => {});
      lastHeartbeatAtRef.current = 0;
      setSessionReplacedMessage(null);
      setIsManualLogout(true);
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      sessionReplacedMessage,
      isManualLogout,
      login,
      setupAdmin,
      logout,
      refreshUser,
      verifyActiveSession,
      checkSessionBeforeTransaction,
    }),
    [
      user,
      loading,
      sessionReplacedMessage,
      isManualLogout,
      login,
      setupAdmin,
      logout,
      refreshUser,
      verifyActiveSession,
      checkSessionBeforeTransaction,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth harus digunakan di dalam <AuthProvider>.');
  }
  return ctx;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}
