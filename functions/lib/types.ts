export type UserRole = 'admin' | 'operator';

export interface Env {
  DB: D1Database;
  JWT_SECRET: string;
}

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

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  role: UserRole;
  is_active: number;
  can_access_pos: number;
  can_access_opname: number;
  opname_only_login: number;
  deactivated_at: string | null;
  deactivation_reason: string | null;
  last_login_at: string | null;
  active_session_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
  sid: string;
  iat: number;
  exp: number;
}

export interface PagesData extends Record<string, unknown> {
  user?: AuthUser;
  sessionId?: string;
}

export type AppPagesFunction = PagesFunction<Env, string, PagesData>;
