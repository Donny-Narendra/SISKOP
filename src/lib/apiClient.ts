export class ApiError extends Error {
  status: number;
  data?: unknown;

  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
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
    if (parsedBody && typeof parsedBody === 'object') {
      const record = parsedBody as { error?: unknown; message?: unknown };
      if (typeof record.error === 'string' && record.error.trim()) {
        message = record.error;
      } else if (typeof record.message === 'string' && record.message.trim()) {
        message = record.message;
      }
    } else if (typeof parsedBody === 'string' && parsedBody.trim()) {
      message = parsedBody;
    }

    throw new ApiError(response.status, message, parsedBody);
  }

  return parsedBody as T;
}
