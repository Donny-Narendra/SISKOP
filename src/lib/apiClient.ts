import {
  markDataOrigin,
  parseDbEnvironmentHeader,
  setDbEnvironment,
} from '../utils/dataOrigin';

export const SESSION_REPLACED_EVENT = 'siskop:session-replaced';
export const SESSION_REPLACED_CODE = 'SESSION_REPLACED';

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: unknown;

  constructor(status: number, message: string, data?: unknown, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);

  if (typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });

  const serverDbEnv = parseDbEnvironmentHeader(response.headers.get('X-Siskop-Db-Env'));
  if (serverDbEnv) {
    setDbEnvironment(serverDbEnv);
  }

  const contentType = response.headers.get('content-type') || '';
  let parsedBody: unknown = null;

  if (response.status !== 204) {
    const rawText = await response.text();
    if (rawText) {
      if (contentType.includes('application/json')) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      } else {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      }
    }
  }

  if (!response.ok) {
    let message = `Permintaan gagal (HTTP ${response.status})`;
    let errorCode: string | undefined;
    if (parsedBody && typeof parsedBody === 'object') {
      const record = parsedBody as { error?: unknown; message?: unknown; code?: unknown };
      if (typeof record.error === 'string' && record.error.trim()) {
        message = record.error;
      } else if (typeof record.message === 'string' && record.message.trim()) {
        message = record.message;
      }
      if (typeof record.code === 'string' && record.code.trim()) {
        errorCode = record.code.trim();
      }
    } else if (typeof parsedBody === 'string' && parsedBody.trim()) {
      message = parsedBody;
    }

    if (
      response.status === 401 &&
      errorCode === SESSION_REPLACED_CODE &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(
        new CustomEvent(SESSION_REPLACED_EVENT, {
          detail: { message },
        })
      );
    }

    throw new ApiError(response.status, message, parsedBody, errorCode);
  }

  const method = (options.method || 'GET').toUpperCase();
  if (
    method === 'GET' &&
    !url.includes('/api/sync/versions') &&
    parsedBody &&
    typeof parsedBody === 'object'
  ) {
    markDataOrigin(parsedBody, 'D1_LIVE', { deep: true });
  }

  return parsedBody as T;
}

export async function verifyActiveSession(): Promise<boolean> {
  try {
    const res = await apiFetch<{ ok?: boolean; active?: boolean }>('/api/auth/heartbeat', {
      method: 'GET',
      cache: 'no-store',
    });
    return Boolean(res?.ok ?? res?.active ?? true);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return false;
    }
    return true;
  }
}
