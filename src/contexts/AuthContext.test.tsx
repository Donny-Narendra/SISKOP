import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_REPLACED_EVENT } from '../lib/apiClient';

interface EffectRecord {
  deps?: readonly unknown[];
  cleanup?: void | (() => void);
}

const hookHarness = vi.hoisted(() => ({
  active: false,
  index: 0,
  effectIndex: 0,
  states: [] as unknown[],
  effects: [] as EffectRecord[],
  pendingEffects: [] as Array<{
    idx: number;
    effect: () => void | (() => void);
    deps?: readonly unknown[];
  }>,
  beginRender() {
    this.index = 0;
    this.effectIndex = 0;
    this.pendingEffects = [];
  },
  flushEffects() {
    const queue = this.pendingEffects.splice(0);
    for (const item of queue) {
      const prev = this.effects[item.idx];
      if (typeof prev?.cleanup === 'function') {
        prev.cleanup();
      }
      const cleanup = item.effect();
      this.effects[item.idx] = {
        deps: item.deps,
        cleanup,
      };
    }
  },
  reset() {
    for (const record of this.effects) {
      if (typeof record?.cleanup === 'function') {
        record.cleanup();
      }
    }
    this.active = false;
    this.index = 0;
    this.effectIndex = 0;
    this.states = [];
    this.effects = [];
    this.pendingEffects = [];
  },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();

  const useStateMock = ((initialState?: unknown) => {
    if (!hookHarness.active) {
      return actual.useState(initialState);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] =
        typeof initialState === 'function'
          ? (initialState as () => unknown)()
          : initialState;
    }
    const setState = (next: unknown) => {
      hookHarness.states[idx] =
        typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(hookHarness.states[idx])
          : next;
    };
    return [hookHarness.states[idx], setState];
  }) as typeof actual.useState;

  const useRefMock = ((initialValue?: unknown) => {
    if (!hookHarness.active) {
      return actual.useRef(initialValue);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] = { current: initialValue };
    }
    return hookHarness.states[idx];
  }) as typeof actual.useRef;

  const useEffectMock: typeof actual.useEffect = (effect, deps) => {
    if (!hookHarness.active) {
      return actual.useEffect(effect, deps);
    }
    const idx = hookHarness.effectIndex++;
    const prev = hookHarness.effects[idx];
    const shouldRun =
      !prev ||
      !deps ||
      !prev.deps ||
      deps.length !== prev.deps.length ||
      deps.some((dep, i) => !Object.is(dep, prev.deps![i]));

    if (shouldRun) {
      hookHarness.pendingEffects.push({ idx, effect, deps });
    }
  };

  const useCallbackMock = ((fn: unknown, deps: readonly unknown[]) => {
    if (!hookHarness.active) {
      return actual.useCallback(fn as never, deps as never);
    }
    return fn;
  }) as typeof actual.useCallback;

  const useMemoMock: typeof actual.useMemo = (factory, deps) => {
    if (!hookHarness.active) {
      return actual.useMemo(factory, deps);
    }
    return factory();
  };

  return {
    ...actual,
    useState: useStateMock,
    useRef: useRefMock,
    useEffect: useEffectMock,
    useCallback: useCallbackMock,
    useMemo: useMemoMock,
    default: {
      ...((actual as { default?: Record<string, unknown> }).default ?? actual),
      useState: useStateMock,
      useRef: useRefMock,
      useEffect: useEffectMock,
      useCallback: useCallbackMock,
      useMemo: useMemoMock,
    },
  };
});

vi.mock('../utils/masterSyncCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/masterSyncCache')>();
  return {
    ...actual,
    clearAllMasterSyncCache: vi.fn(actual.clearAllMasterSyncCache),
  };
});

import { AuthProvider, type AuthContextValue, type AuthUser } from './AuthContext';
import { clearAllMasterSyncCache } from '../utils/masterSyncCache';

const SAMPLE_USER: AuthUser = {
  id: 'usr-admin-1',
  email: 'admin@koperasi.id',
  full_name: 'Admin Koperasi',
  role: 'admin',
  is_active: true,
  can_access_pos: true,
  can_access_opname: true,
  opname_only: false,
  restrictions: [],
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockWindow() {
  const listeners = new Map<string, Set<(ev: Event) => void>>();
  return {
    listeners,
    addEventListener: vi.fn((type: string, cb: (ev: Event) => void) => {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type)!.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (ev: Event) => void) => {
      listeners.get(type)?.delete(cb);
    }),
    dispatchEvent: vi.fn((ev: Event) => {
      for (const cb of listeners.get(ev.type) ?? []) {
        cb(ev);
      }
      return true;
    }),
    setInterval: vi.fn(() => 101),
    clearInterval: vi.fn(),
  };
}

function renderAuthProvider(): AuthContextValue {
  hookHarness.beginRender();
  const element = AuthProvider({ children: null }) as unknown as {
    props: { value: AuthContextValue };
  };
  hookHarness.flushEffects();
  return element.props.value;
}

const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('AuthContext masterSyncCache purge wiring', () => {
  let mockWindow: ReturnType<typeof createMockWindow>;
  const clearCacheSpy = vi.mocked(clearAllMasterSyncCache);

  beforeEach(() => {
    hookHarness.reset();
    hookHarness.active = true;
    clearCacheSpy.mockReset();
    clearCacheSpy.mockResolvedValue(undefined);
    mockWindow = createMockWindow();
    vi.stubGlobal('window', mockWindow);
  });

  afterEach(() => {
    hookHarness.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('logout() calls /api/auth/logout and clearAllMasterSyncCache() even if request fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
      .mockResolvedValueOnce(makeJsonResponse({ ok: true }))
      .mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
      .mockRejectedValueOnce(new Error('Network offline'));
    vi.stubGlobal('fetch', fetchMock);

    let ctx = renderAuthProvider();
    await flushPromises();
    ctx = renderAuthProvider();
    expect(ctx.user?.id).toBe(SAMPLE_USER.id);
    clearCacheSpy.mockClear();

    // 1. Successful logout
    await ctx.logout();
    ctx = renderAuthProvider();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'include' })
    );
    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    expect(ctx.user).toBeNull();
    expect(ctx.isManualLogout).toBe(true);

    // 2. Failing logout still clears cache in finally block
    await ctx.refreshUser();
    ctx = renderAuthProvider();
    expect(ctx.user?.id).toBe(SAMPLE_USER.id);
    clearCacheSpy.mockClear();

    await ctx.logout();
    ctx = renderAuthProvider();

    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    expect(ctx.user).toBeNull();
  });

  it('clears master cache and user when SESSION_REPLACED_EVENT is dispatched', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
    );

    let ctx = renderAuthProvider();
    await flushPromises();
    ctx = renderAuthProvider();
    expect(ctx.user?.id).toBe(SAMPLE_USER.id);
    clearCacheSpy.mockClear();

    const replacedEvent = new CustomEvent(SESSION_REPLACED_EVENT, {
      detail: { message: 'Login baru terdeteksi di perangkat lain.' },
    });
    mockWindow.dispatchEvent(replacedEvent);
    ctx = renderAuthProvider();

    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    expect(ctx.user).toBeNull();
    expect(ctx.sessionReplacedMessage).toBe('Login baru terdeteksi di perangkat lain.');
  });

  it('verifyActiveSession() clears master cache and user when heartbeat returns 401 (false)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
      .mockResolvedValueOnce(makeJsonResponse({ error: 'Unauthorized' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    let ctx = renderAuthProvider();
    await flushPromises();
    ctx = renderAuthProvider();
    expect(ctx.user?.id).toBe(SAMPLE_USER.id);
    clearCacheSpy.mockClear();

    const isValid = await ctx.verifyActiveSession({ respectCooldown: false });
    ctx = renderAuthProvider();

    expect(isValid).toBe(false);
    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    expect(ctx.user).toBeNull();
  });

  it('refreshUser() and initial bootstrap clear master cache on null or 401 /api/auth/me', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ error: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
      .mockResolvedValueOnce(makeJsonResponse({ user: null }))
      .mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
      .mockResolvedValueOnce(makeJsonResponse({ error: 'Session expired' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    // Bootstrap 401 triggers cache purge
    let ctx = renderAuthProvider();
    await flushPromises();
    ctx = renderAuthProvider();
    expect(ctx.user).toBeNull();
    expect(clearCacheSpy).toHaveBeenCalledTimes(1);

    // Refresh valid user, then refresh returning { user: null }
    await ctx.refreshUser();
    ctx = renderAuthProvider();
    expect(ctx.user?.id).toBe(SAMPLE_USER.id);
    clearCacheSpy.mockClear();

    const nullUser = await ctx.refreshUser();
    ctx = renderAuthProvider();
    expect(nullUser).toBeNull();
    expect(ctx.user).toBeNull();
    expect(clearCacheSpy).toHaveBeenCalledTimes(1);

    // Refresh returning 401
    await ctx.refreshUser();
    ctx = renderAuthProvider();
    expect(ctx.user?.id).toBe(SAMPLE_USER.id);
    clearCacheSpy.mockClear();

    const errUser = await ctx.refreshUser();
    ctx = renderAuthProvider();
    expect(errUser).toBeNull();
    expect(ctx.user).toBeNull();
    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
  });

  it('login() and setupAdmin() purge stale cache before setting the authenticated user', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ user: null }))
      .mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          user: { ...SAMPLE_USER, id: 'usr-setup-2', email: 'setup@koperasi.id' },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    let ctx = renderAuthProvider();
    await flushPromises();
    ctx = renderAuthProvider();
    clearCacheSpy.mockClear();

    const loggedIn = await ctx.login('admin@koperasi.id', 'password123');
    ctx = renderAuthProvider();

    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    expect(loggedIn.id).toBe(SAMPLE_USER.id);
    expect(ctx.user?.email).toBe(SAMPLE_USER.email);

    clearCacheSpy.mockClear();
    const setupUser = await ctx.setupAdmin({
      full_name: 'Super Admin',
      email: 'setup@koperasi.id',
      password: 'password123',
    });
    ctx = renderAuthProvider();

    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    expect(setupUser.id).toBe('usr-setup-2');
    expect(ctx.user?.email).toBe('setup@koperasi.id');
  });

  it('never blocks logout state cleanup if clearAllMasterSyncCache rejects', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ user: SAMPLE_USER }))
      .mockResolvedValueOnce(makeJsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    let ctx = renderAuthProvider();
    await flushPromises();
    ctx = renderAuthProvider();
    expect(ctx.user?.id).toBe(SAMPLE_USER.id);

    clearCacheSpy.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    await expect(ctx.logout()).resolves.toBeUndefined();
    ctx = renderAuthProvider();

    expect(ctx.user).toBeNull();
    expect(ctx.isManualLogout).toBe(true);
  });
});
