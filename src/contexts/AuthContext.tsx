import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, apiFetch } from '../lib/apiClient';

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
  login: (email: string, password: string) => Promise<AuthUser>;
  setupAdmin: (payload: SetupAdminPayload) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<AuthUser | null>;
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

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const data = await apiFetch<{ user?: AuthUser }>('/api/auth/me', {
        method: 'GET',
      });
      if (data?.user) {
        const normalized = normalizeAuthUser(data.user);
        setUser(normalized);
        return normalized;
      }
      setUser(null);
      return null;
    } catch (err) {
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
        setUser(data?.user ? normalizeAuthUser(data.user) : null);
      } catch (err) {
        if (!active) return;
        if (!(err instanceof ApiError && err.status === 401)) {
          console.warn('Gagal memeriksa sesi autentikasi:', err);
        }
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

  const login = useCallback(async (email: string, password: string): Promise<AuthUser> => {
    const data = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    const normalized = normalizeAuthUser(data.user);
    setUser(normalized);
    return normalized;
  }, []);

  const setupAdmin = useCallback(async (payload: SetupAdminPayload): Promise<AuthUser> => {
    const data = await apiFetch<{ user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const normalized = normalizeAuthUser(data.user);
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
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      login,
      setupAdmin,
      logout,
      refreshUser,
    }),
    [user, loading, login, setupAdmin, logout, refreshUser]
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
