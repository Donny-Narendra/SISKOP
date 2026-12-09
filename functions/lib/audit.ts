import { jsonResponse } from './auth';
import type { Env, PagesData } from './types';

export interface AdminGuardContext {
  data: PagesData;
}

export interface WriteAuditLogParams {
  userId?: string | null;
  userEmail?: string | null;
  performerName?: string | null;
  tableName: string;
  recordId?: string | null;
  entityName?: string | null;
  entityId?: string | null;
  action: string;
  oldData?: unknown;
  newData?: unknown;
  notes?: string | null;
}

export interface WriteAuditLogResult {
  written: boolean;
  id?: string;
}

/**
 * Guard helper ensuring the authenticated user has the 'admin' role.
 * Returns a 403 Forbidden Response if the user is not an admin, or null if authorized.
 */
export function requireAdmin(context: AdminGuardContext): Response | null {
  if (!context.data.user || context.data.user.role !== 'admin') {
    return jsonResponse(
      { error: 'Forbidden: Hanya admin yang diizinkan mengakses sumber daya ini.' },
      403
    );
  }
  return null;
}

function serializeAuditPayload(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Bypassed at code level (0 SELECT & 0 INSERT queries to D1).
 * Kept as a no-op with the original signature for backward compatibility across callers.
 */
export async function writeAuditLog(
  _db: D1Database,
  _params: WriteAuditLogParams
): Promise<WriteAuditLogResult> {
  return { written: false };
}

export type AuditEnv = Env;
