import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiFetch,
  SESSION_REPLACED_CODE,
  SESSION_REPLACED_EVENT,
  verifyActiveSession,
} from './apiClient';
import {
  SESSION_HEARTBEAT_INTERVAL_MS,
  SESSION_ROUTE_CHECK_COOLDOWN_MS,
} from '../contexts/AuthContext';

describe('apiClient Single Active Session handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('enforces heartbeat interval >= 60,000 ms', () => {
    expect(SESSION_HEARTBEAT_INTERVAL_MS).toBeGreaterThanOrEqual(60_000);
    expect(SESSION_ROUTE_CHECK_COOLDOWN_MS).toBeGreaterThan(0);
  });

  it('dispatches SESSION_REPLACED_EVENT when apiFetch receives 401 with code SESSION_REPLACED', async () => {
    const dispatchedEvents: Event[] = [];
    const mockWindow = {
      dispatchEvent: vi.fn((ev: Event) => {
        dispatchedEvents.push(ev);
        return true;
      }),
    };
    vi.stubGlobal('window', mockWindow);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'Sesi Anda telah digantikan oleh login baru di perangkat lain.',
            code: SESSION_REPLACED_CODE,
          }),
          {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      )
    );

    await expect(apiFetch('/api/members', { method: 'GET' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      code: SESSION_REPLACED_CODE,
    });

    expect(mockWindow.dispatchEvent).toHaveBeenCalledTimes(1);
    const customEvent = dispatchedEvents[0] as CustomEvent<{ message?: string }>;
    expect(customEvent.type).toBe(SESSION_REPLACED_EVENT);
    expect(customEvent.detail?.message).toContain('digantikan');
  });

  it('verifyActiveSession returns true on 200 active response, false on 401, and true on network error', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, active: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: 'Sesi Anda telah digantikan.',
            code: SESSION_REPLACED_CODE,
          }),
          {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      )
      .mockRejectedValueOnce(new Error('Network offline'));

    vi.stubGlobal('fetch', fetchMock);

    await expect(verifyActiveSession()).resolves.toBe(true);
    await expect(verifyActiveSession()).resolves.toBe(false);
    await expect(verifyActiveSession()).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/heartbeat',
      expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'include' })
    );
  });

  it('ApiError preserves status, code, and data', () => {
    const err = new ApiError(401, 'Replaced', { code: 'SESSION_REPLACED' }, 'SESSION_REPLACED');
    expect(err.status).toBe(401);
    expect(err.code).toBe('SESSION_REPLACED');
    expect(err.data).toEqual({ code: 'SESSION_REPLACED' });
  });
});
