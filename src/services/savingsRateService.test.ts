import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getRateTiers,
  addRateTier,
  updateRateTier,
  deleteRateTier,
  getApplicableRate,
  getActiveSavingsRateTiers,
  resolveSavingsMonthlyRate,
  buildSavingsRateResolver,
  loadSavingsRateConfig,
  getMemberLebaranRates,
  upsertMemberLebaranRate,
  deleteMemberLebaranRate,
  resolveMemberSavingsRate,
  resolveMemberLebaranRateInfo,
  getPreviousMonth,
  clearTierCache,
  fetchAllMemberLebaranRatesPaged,
  fetchAllActiveMembersPaged,
  buildMemberLebaranRateTemplateWorkbook,
  parseMemberLebaranRateExcel,
  bulkUpsertMemberLebaranRatesChunked,
  DEFAULT_RATE_TIERS,
  SAVINGS_RATE_TIERS_STORAGE_KEY,
  SavingsRateTier,
  DepositTypeRateRef,
  MemberLebaranRate
} from './savingsRateService';
import { apiFetch } from '../lib/apiClient';
import { getLastCompletedLebaranCycle } from './bulkWithdrawalService';
import {
  clearAllMasterSyncCache,
  invalidateMasterCache,
  VERSION_CHECK_COOLDOWN_MS,
} from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('./bulkWithdrawalService', () => ({
  getLastCompletedLebaranCycle: vi.fn().mockResolvedValue(null),
}));

vi.mock('../utils/masterSyncCache', async () => {
  const actual = await vi.importActual<typeof import('../utils/masterSyncCache')>(
    '../utils/masterSyncCache'
  );
  return {
    ...actual,
    invalidateMasterCache: vi.fn((...args: Parameters<typeof actual.invalidateMasterCache>) =>
      actual.invalidateMasterCache(...args)
    ),
  };
});

// Mock localStorage for test environment
const mockStorage: Record<string, string> = {};
const localStorageMock = {
  getItem: vi.fn((key: string) => mockStorage[key] || null),
  setItem: vi.fn((key: string, value: string) => {
    mockStorage[key] = value.toString();
  }),
  removeItem: vi.fn((key: string) => {
    delete mockStorage[key];
  }),
  clear: vi.fn(() => {
    for (const key in mockStorage) {
      delete mockStorage[key];
    }
  })
};

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true
});

describe('savingsRateService', () => {
  let serverVersions: Record<string, number>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    localStorageMock.clear();
    clearTierCache();
    await clearAllMasterSyncCache();
    vi.mocked(invalidateMasterCache).mockClear();
    localStorageMock.clear();
    localStorageMock.setItem.mockClear();
    localStorageMock.removeItem.mockClear();

    serverVersions = {
      savings_rate_tiers: 1,
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/sync/versions')) {
          return new Response(
            JSON.stringify({
              versions: serverVersions,
              updatedAt: { savings_rate_tiers: '2026-12-12T00:00:00.000Z' },
            }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        }
        return new Response('{}', { status: 404 });
      })
    );
  });

  afterEach(async () => {
    clearTierCache();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('getPreviousMonth', () => {
    it('should correctly calculate the prior month for non-January months', () => {
      const prev = getPreviousMonth(2025, 11);
      expect(prev).toEqual({ year: 2025, month: 10 });
    });

    it('should roll over to December of the previous year when month is January', () => {
      const prev = getPreviousMonth(2026, 1);
      expect(prev).toEqual({ year: 2025, month: 12 });
    });
  });

  describe('getApplicableRate', () => {
    const SAMPLE_TIERS: SavingsRateTier[] = [
      {
        id: 't-wajib-1',
        deposit_type_code: 'WAJIB',
        start_year: 2024,
        start_month: 1,
        end_year: 2025,
        end_month: 10,
        monthly_rate: 150000
      },
      {
        id: 't-wajib-2',
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 11,
        end_year: null,
        end_month: null,
        monthly_rate: 200000
      },
      {
        id: 't-belanja-1',
        deposit_type_code: 'BELANJA',
        start_year: 2024,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 25000
      },
      {
        id: 't-lebaran-1',
        deposit_type_code: 'LEBARAN',
        start_year: 2024,
        start_month: 1,
        end_year: 2025,
        end_month: 10,
        monthly_rate: 50000
      }
    ];

    const SAMPLE_DEPOSIT_TYPES: DepositTypeRateRef[] = [
      { code: 'POKOK', name: 'Simpanan Pokok', default_amount: 100000 },
      { code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 175000 },
      { code: 'BELANJA', name: 'Simpanan Belanja', default_amount: 30000 },
      { code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 300000 }
    ];

    it('should return 150000 for WAJIB in October 2025 (old rate)', () => {
      const rate = getApplicableRate('WAJIB', 2025, 10, SAMPLE_TIERS, SAMPLE_DEPOSIT_TYPES);
      expect(rate).toBe(150000);
    });

    it('should return 200000 for WAJIB in November 2025 (new rate)', () => {
      const rate = getApplicableRate('WAJIB', 2025, 11, SAMPLE_TIERS, SAMPLE_DEPOSIT_TYPES);
      expect(rate).toBe(200000);
    });

    it('should return 200000 for WAJIB for future months like 2026-06', () => {
      const rate = getApplicableRate('WAJIB', 2026, 6, SAMPLE_TIERS, SAMPLE_DEPOSIT_TYPES);
      expect(rate).toBe(200000);
    });

    it('should fall back to master deposit_types.default_amount before earliest closed tier (e.g., 2023-05)', () => {
      const rate = getApplicableRate('WAJIB', 2023, 5, SAMPLE_TIERS, SAMPLE_DEPOSIT_TYPES);
      expect(rate).toBe(175000);
    });

    it('should prioritize tier when present and fall back to master default_amount outside tier bounds', () => {
      expect(getApplicableRate('BELANJA', 2025, 5, SAMPLE_TIERS, SAMPLE_DEPOSIT_TYPES)).toBe(25000);
      expect(getApplicableRate('LEBARAN', 2025, 4, SAMPLE_TIERS, SAMPLE_DEPOSIT_TYPES)).toBe(50000);
      // Outside LEBARAN closed tier -> falls back to Master Produk default_amount (300000)
      expect(getApplicableRate('LEBARAN', 2026, 11, SAMPLE_TIERS, SAMPLE_DEPOSIT_TYPES)).toBe(300000);
    });

    it('should work with custom cachedTiers passed into the function', () => {
      const customTiers: SavingsRateTier[] = [
        {
          id: 'custom-1',
          deposit_type_code: 'WAJIB',
          start_year: 2020,
          start_month: 1,
          end_year: 2024,
          end_month: 12,
          monthly_rate: 100000
        },
        {
          id: 'custom-2',
          deposit_type_code: 'WAJIB',
          start_year: 2025,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 300000
        }
      ];

      expect(getApplicableRate('WAJIB', 2023, 8, customTiers)).toBe(100000);
      expect(getApplicableRate('WAJIB', 2025, 3, customTiers)).toBe(300000);
    });

    it('should return 0 without hardcoded overrides if both tier list and deposit_types are empty', () => {
      expect(getApplicableRate('WAJIB', 2025, 10, [], [])).toBe(0);
      expect(getApplicableRate('WAJIB', 2025, 11, [], [])).toBe(0);
      expect(getApplicableRate('BELANJA', 2025, 1, [], [])).toBe(0);
      expect(getApplicableRate('LEBARAN', 2025, 1, [], [])).toBe(0);
      expect(getApplicableRate('POKOK', 2025, 1, [], [])).toBe(0);
      expect(getApplicableRate('UNKNOWN', 2025, 1, [], [])).toBe(0);
    });

    it('should correctly evaluate tiered rates across multi-year timeline sequence', () => {
      const threeTierSequence: SavingsRateTier[] = [
        {
          id: 'tier-1',
          deposit_type_code: 'WAJIB',
          start_year: 2022,
          start_month: 1,
          end_year: 2023,
          end_month: 12,
          monthly_rate: 100000
        },
        {
          id: 'tier-2',
          deposit_type_code: 'WAJIB',
          start_year: 2024,
          start_month: 1,
          end_year: 2025,
          end_month: 10,
          monthly_rate: 150000
        },
        {
          id: 'tier-3',
          deposit_type_code: 'WAJIB',
          start_year: 2025,
          start_month: 11,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        }
      ];

      expect(getApplicableRate('WAJIB', 2022, 1, threeTierSequence)).toBe(100000);
      expect(getApplicableRate('WAJIB', 2023, 12, threeTierSequence)).toBe(100000);
      expect(getApplicableRate('WAJIB', 2024, 1, threeTierSequence)).toBe(150000);
      expect(getApplicableRate('WAJIB', 2025, 10, threeTierSequence)).toBe(150000);
      expect(getApplicableRate('WAJIB', 2025, 11, threeTierSequence)).toBe(200000);
      expect(getApplicableRate('WAJIB', 2026, 12, threeTierSequence)).toBe(200000);
    });
  });

  describe('getRateTiers', () => {
    it('should fetch rate tiers from /api/deposits/rates without writing to localStorage and serve subsequent calls from cache', async () => {
      const dbTiers: SavingsRateTier[] = [
        {
          id: 'db-1',
          deposit_type_code: 'WAJIB',
          start_year: 2024,
          start_month: 1,
          end_year: 2025,
          end_month: 10,
          monthly_rate: 150000
        },
        {
          id: 'db-2',
          deposit_type_code: 'WAJIB',
          start_year: 2025,
          start_month: 11,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        }
      ];

      vi.mocked(apiFetch).mockResolvedValue({ tiers: dbTiers, memberRates: [] });

      const tiers = await getRateTiers(undefined, true);
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/rates?scope=tiers', { method: 'GET' });
      expect(tiers).toHaveLength(2);
      expect(tiers[0].monthly_rate).toBe(150000);
      expect(tiers[1].monthly_rate).toBe(200000);
      expect(localStorageMock.setItem).not.toHaveBeenCalled();
      expect(localStorage.getItem(SAVINGS_RATE_TIERS_STORAGE_KEY)).toBeNull();

      const cachedTiers = await getRateTiers(undefined, false);
      expect(cachedTiers).toHaveLength(2);
      expect(apiFetch).toHaveBeenCalledTimes(1);
    });

    it('should issue only ONE tier GET for getRateTiers("WAJIB") and getRateTiers("POKOK") and filter in memory', async () => {
      const mixedTiers: SavingsRateTier[] = [
        {
          id: 'tier-wajib-1',
          deposit_type_code: 'WAJIB',
          start_year: 2024,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        },
        {
          id: 'tier-pokok-1',
          deposit_type_code: 'POKOK',
          start_year: 2024,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 100000
        }
      ];

      vi.mocked(apiFetch).mockResolvedValue({ tiers: mixedTiers, memberRates: [] });

      const wajibTiers = await getRateTiers('WAJIB');
      const pokokTiers = await getRateTiers('POKOK');

      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/rates?scope=tiers', { method: 'GET' });
      expect(wajibTiers).toHaveLength(1);
      expect(wajibTiers[0].deposit_type_code).toBe('WAJIB');
      expect(pokokTiers).toHaveLength(1);
      expect(pokokTiers[0].deposit_type_code).toBe('POKOK');
    });

    it('should serve from cache when server version is unchanged and refetch when server version bumps', async () => {
      let nowMs = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const v1Tiers: SavingsRateTier[] = [
        {
          id: 'tier-v1',
          deposit_type_code: 'WAJIB',
          start_year: 2025,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000,
        },
      ];
      const v2Tiers: SavingsRateTier[] = [
        {
          id: 'tier-v1',
          deposit_type_code: 'WAJIB',
          start_year: 2025,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 250000,
        },
      ];

      vi.mocked(apiFetch)
        .mockResolvedValueOnce({ tiers: v1Tiers })
        .mockResolvedValueOnce({ tiers: v2Tiers });

      const first = await getRateTiers();
      expect(first[0].monthly_rate).toBe(200000);
      expect(apiFetch).toHaveBeenCalledTimes(1);

      // Advance past cooldown with same server version -> still served from cache (no second GET)
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const secondSameVersion = await getRateTiers();
      expect(secondSameVersion[0].monthly_rate).toBe(200000);
      expect(apiFetch).toHaveBeenCalledTimes(1);

      // Server bumps version -> next load after cooldown refetches
      serverVersions.savings_rate_tiers = 2;
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const thirdBumped = await getRateTiers();
      expect(thirdBumped[0].monthly_rate).toBe(250000);
      expect(apiFetch).toHaveBeenCalledTimes(2);
    });

    it('should return empty array when API fails and no cached tiers exist (no localStorage fallback)', async () => {
      mockStorage[SAVINGS_RATE_TIERS_STORAGE_KEY] = JSON.stringify([
        {
          id: 'stale-local',
          deposit_type_code: 'WAJIB',
          start_year: 2024,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 999999,
        },
      ]);
      vi.mocked(apiFetch).mockRejectedValue(new Error('Network error'));

      const tiers = await getRateTiers(undefined, true);
      expect(tiers).toEqual([]);
      expect(localStorage.getItem(SAVINGS_RATE_TIERS_STORAGE_KEY)).toBeNull();
    });

    it('should return empty array when table is empty and not resurrect default tiers', async () => {
      vi.mocked(apiFetch).mockResolvedValue({ tiers: [], memberRates: [] });

      const tiers = await getRateTiers(undefined, true);
      expect(tiers).toEqual([]);
    });

    it('should have empty DEFAULT_RATE_TIERS and DEFAULT_TIERS constants without static mock data', () => {
      expect(DEFAULT_RATE_TIERS).toEqual([]);
    });
  });

  describe('addRateTier, updateRateTier, and Anti-Overlap Resolver', () => {
    it('should automatically cut prior open-ended tier to 1 month before new tier start and invalidate cache', async () => {
      const initialTiers: SavingsRateTier[] = [
        {
          id: 'initial-wajib-open',
          deposit_type_code: 'WAJIB',
          start_year: 2024,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 150000
        }
      ];

      const putCalls: any[] = [];
      const postCalls: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        const method = opts?.method || 'GET';
        if (url.startsWith('/api/deposits/rates') && method === 'GET') {
          return { tiers: initialTiers, memberRates: [] };
        }
        if (url === '/api/deposits/rates' && method === 'PUT') {
          const payload = JSON.parse(String(opts?.body || '{}'));
          putCalls.push(payload);
          return { success: true, tier: { ...initialTiers[0], ...payload } };
        }
        if (url === '/api/deposits/rates' && method === 'POST') {
          const payload = JSON.parse(String(opts?.body || '{}'));
          postCalls.push(payload);
          return {
            success: true,
            tier: {
              id: 'new-wajib-tier',
              deposit_type_code: 'WAJIB',
              start_year: 2025,
              start_month: 11,
              end_year: null,
              end_month: null,
              monthly_rate: 200000
            }
          };
        }
        return {};
      });

      const newTier = await addRateTier({
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 11,
        monthly_rate: 200000,
        notes: 'Tarif Baru'
      });

      expect(newTier.id).toBe('new-wajib-tier');
      expect(newTier.monthly_rate).toBe(200000);
      expect(newTier.start_year).toBe(2025);
      expect(newTier.start_month).toBe(11);

      expect(putCalls).toHaveLength(1);
      expect(putCalls[0]).toMatchObject({
        target: 'tier',
        id: 'initial-wajib-open',
        end_year: 2025,
        end_month: 10
      });
      expect(postCalls).toHaveLength(1);
      expect(postCalls[0]).toMatchObject({
        target: 'tier',
        deposit_type_code: 'WAJIB',
        monthly_rate: 200000
      });
      expect(invalidateMasterCache).toHaveBeenCalledTimes(1);
      expect(invalidateMasterCache).toHaveBeenCalledWith('savings_rate_tiers');
      expect(localStorage.getItem(SAVINGS_RATE_TIERS_STORAGE_KEY)).toBeNull();
    });

    it('should correctly cut across year boundaries when new tier starts in January', async () => {
      const initialTiers: SavingsRateTier[] = [
        {
          id: 'initial-wajib-open',
          deposit_type_code: 'WAJIB',
          start_year: 2025,
          start_month: 11,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        }
      ];

      const putCalls: any[] = [];
      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        const method = opts?.method || 'GET';
        if (url.startsWith('/api/deposits/rates') && method === 'GET') {
          return { tiers: initialTiers, memberRates: [] };
        }
        if (url === '/api/deposits/rates' && method === 'PUT') {
          const payload = JSON.parse(String(opts?.body || '{}'));
          putCalls.push(payload);
          return { success: true, tier: { ...initialTiers[0], ...payload } };
        }
        if (url === '/api/deposits/rates' && method === 'POST') {
          return {
            success: true,
            tier: {
              id: 'tier-2027',
              deposit_type_code: 'WAJIB',
              start_year: 2027,
              start_month: 1,
              end_year: null,
              end_month: null,
              monthly_rate: 250000
            }
          };
        }
        return {};
      });

      await addRateTier({
        deposit_type_code: 'WAJIB',
        start_year: 2027,
        start_month: 1,
        monthly_rate: 250000
      });

      expect(putCalls[0]).toMatchObject({
        target: 'tier',
        id: 'initial-wajib-open',
        end_year: 2026,
        end_month: 12
      });
      expect(invalidateMasterCache).toHaveBeenCalledTimes(1);
      expect(invalidateMasterCache).toHaveBeenCalledWith('savings_rate_tiers');
    });

    it('should reject and NOT write to localStorage or invalidate cache when addRateTier POST fails', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        const method = opts?.method || 'GET';
        if (url.startsWith('/api/deposits/rates') && method === 'GET') {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits/rates' && method === 'POST') {
          throw new Error('Server D1 write error');
        }
        return {};
      });

      await expect(
        addRateTier({
          deposit_type_code: 'WAJIB',
          start_year: 2026,
          start_month: 1,
          monthly_rate: 300000,
        })
      ).rejects.toThrow('Server D1 write error');

      expect(invalidateMasterCache).not.toHaveBeenCalled();
      expect(localStorage.getItem('simkop_savings_rate_tiers')).toBeNull();
      expect(localStorageMock.setItem).not.toHaveBeenCalled();
    });

    it('should reject and never call POST when cutting the prior open-ended tier PUT fails', async () => {
      const openTier: SavingsRateTier = {
        id: 'open-wajib',
        deposit_type_code: 'WAJIB',
        start_year: 2024,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 150000,
      };
      const postCalls: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        const method = opts?.method || 'GET';
        if (url.startsWith('/api/deposits/rates') && method === 'GET') {
          return { tiers: [openTier], memberRates: [] };
        }
        if (url === '/api/deposits/rates' && method === 'PUT') {
          throw new Error('PUT conflict');
        }
        if (url === '/api/deposits/rates' && method === 'POST') {
          postCalls.push(opts?.body);
          return { success: true };
        }
        return {};
      });

      await expect(
        addRateTier({
          deposit_type_code: 'WAJIB',
          start_year: 2026,
          start_month: 1,
          monthly_rate: 250000,
        })
      ).rejects.toThrow('Gagal memotong periode tier lama: PUT conflict');

      expect(postCalls).toHaveLength(0);
      expect(invalidateMasterCache).not.toHaveBeenCalled();
      expect(localStorage.getItem('simkop_savings_rate_tiers')).toBeNull();
    });

    it('should update an existing tier via PUT /api/deposits/rates and invalidate cache', async () => {
      const updated: SavingsRateTier = {
        id: 'tier-1',
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 275000,
      };
      vi.mocked(apiFetch).mockResolvedValue({ success: true, tier: updated });

      const res = await updateRateTier('tier-1', { monthly_rate: 275000 });
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/rates', {
        method: 'PUT',
        body: JSON.stringify({ target: 'tier', id: 'tier-1', monthly_rate: 275000 }),
      });
      expect(res.monthly_rate).toBe(275000);
      expect(invalidateMasterCache).toHaveBeenCalledTimes(1);
      expect(invalidateMasterCache).toHaveBeenCalledWith('savings_rate_tiers');
      expect(localStorageMock.setItem).not.toHaveBeenCalled();
    });
  });

  describe('deleteRateTier', () => {
    it('should delete tier from database and invalidate masterSyncCache without touching localStorage', async () => {
      vi.mocked(apiFetch).mockResolvedValue({ success: true });

      const success = await deleteRateTier('tier-to-delete');
      expect(success).toBe(true);
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/rates?id=tier-to-delete&target=tier',
        { method: 'DELETE' }
      );
      expect(invalidateMasterCache).toHaveBeenCalledTimes(1);
      expect(invalidateMasterCache).toHaveBeenCalledWith('savings_rate_tiers');
      expect(localStorageMock.setItem).not.toHaveBeenCalled();
      expect(localStorage.getItem(SAVINGS_RATE_TIERS_STORAGE_KEY)).toBeNull();
    });

    it('should allow deleting all tiers until empty and subsequent getRateTiers returns empty array without reseeding', async () => {
      vi.mocked(apiFetch).mockImplementation(async (_url: string, opts?: RequestInit) => {
        if (opts?.method === 'DELETE') {
          return { success: true };
        }
        return { tiers: [], memberRates: [] };
      });

      await deleteRateTier('last-tier');
      expect(invalidateMasterCache).toHaveBeenCalledTimes(1);
      expect(invalidateMasterCache).toHaveBeenCalledWith('savings_rate_tiers');

      const fetched = await getRateTiers(undefined, true);
      expect(fetched).toEqual([]);
    });

    it('should throw error and skip cache invalidation when database delete operation fails', async () => {
      vi.mocked(apiFetch).mockRejectedValue(new Error('Forbidden: delete not allowed'));

      await expect(deleteRateTier('tier-id')).rejects.toThrow('Forbidden: delete not allowed');
      expect(invalidateMasterCache).not.toHaveBeenCalled();
    });
  });

  describe('getActiveSavingsRateTiers', () => {
    it('should return active rate dictionary for given year and month with aliases', async () => {
      const mockTiers: SavingsRateTier[] = [
        {
          id: 'tier-1',
          deposit_type_code: 'WAJIB',
          start_year: 2025,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 210000
        },
        {
          id: 'tier-2',
          deposit_type_code: 'BELANJA',
          start_year: 2025,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 45000
        },
        {
          id: 'tier-3',
          deposit_type_code: 'LEBARAN',
          start_year: 2025,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 60000
        }
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return { tiers: mockTiers, memberRates: [] };
        }
        if (url.startsWith('/api/deposits/rates?scope=member_lebaran')) {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits/types') {
          return {
            types: [
              { id: 'dt-pokok', code: 'SP', name: 'Simpanan Pokok', default_amount: 100000, is_active: true }
            ]
          };
        }
        return {};
      });

      const rates = await getActiveSavingsRateTiers(2026, 5);
      expect(rates['POKOK']).toBe(100000);
      expect(rates['SP']).toBe(100000);
      expect(rates['WAJIB']).toBe(210000);
      expect(rates['SW']).toBe(210000);
      expect(rates['BELANJA']).toBe(45000);
      expect(rates['SB']).toBe(45000);
      expect(rates['LEBARAN']).toBe(60000);
      expect(rates['SL']).toBe(60000);
    });

    it('should return empty dictionary without hardcoded fallbacks if database queries fail and no cache exists', async () => {
      vi.mocked(apiFetch).mockRejectedValue(new Error('Network error'));

      const rates = await getActiveSavingsRateTiers(2026, 1);
      expect(rates).toEqual({});
    });
  });

  describe('resolveSavingsMonthlyRate & buildSavingsRateResolver', () => {
    it('prioritizes active savings_rate_tiers over deposit_types.default_amount for LEBARAN', () => {
      const tiers: SavingsRateTier[] = [
        {
          id: 't-leb-2026',
          deposit_type_code: 'LEBARAN',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 300000
        }
      ];
      const masterTypes: DepositTypeRateRef[] = [
        { code: 'SL', name: 'Simpanan Lebaran', default_amount: 200000 }
      ];

      expect(resolveSavingsMonthlyRate('LEBARAN', 2026, 11, tiers, masterTypes)).toBe(300000);
      expect(resolveSavingsMonthlyRate('SL', 2026, 11, tiers, masterTypes)).toBe(300000);
      expect(resolveSavingsMonthlyRate('Simpanan Lebaran', 2026, 11, tiers, masterTypes)).toBe(300000);
    });

    it('falls back to deposit_types.default_amount when no tier in savings_rate_tiers matches period', () => {
      const tiers: SavingsRateTier[] = [
        {
          id: 't-leb-old',
          deposit_type_code: 'LEBARAN',
          start_year: 2024,
          start_month: 1,
          end_year: 2025,
          end_month: 12,
          monthly_rate: 50000
        }
      ];
      const masterTypes: DepositTypeRateRef[] = [
        { code: 'SL', name: 'Simpanan Lebaran', default_amount: 300000 }
      ];

      const { getRateForPeriod, hasActiveTier } = buildSavingsRateResolver(tiers, masterTypes);
      expect(hasActiveTier('LEBARAN', 2025, 12)).toBe(true);
      expect(getRateForPeriod('LEBARAN', 2025, 12)).toBe(50000);

      expect(hasActiveTier('LEBARAN', 2026, 11)).toBe(false);
      expect(getRateForPeriod('LEBARAN', 2026, 11)).toBe(300000);
    });

    it('loadSavingsRateConfig combines D1 savings_rate_tiers and deposit_types faithfully', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return {
            tiers: [
              {
                id: 't-1',
                deposit_type_code: 'WAJIB',
                start_year: 2026,
                start_month: 1,
                end_year: null,
                end_month: null,
                monthly_rate: 250000
              }
            ],
            memberRates: []
          };
        }
        if (url.startsWith('/api/deposits/rates?scope=member_lebaran')) {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits/types') {
          return {
            types: [
              { id: 'dt-1', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 150000, is_active: true },
              { id: 'dt-2', code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 300000, is_active: true }
            ]
          };
        }
        return {};
      });

      const resolver = await loadSavingsRateConfig(true);
      expect(resolver.getRateForPeriod('WAJIB', 2026, 11)).toBe(250000);
      expect(resolver.getRateForPeriod('LEBARAN', 2026, 11)).toBe(300000);
    });
  });

  describe('resolveMemberSavingsRate & Member Lebaran Rate CRUD', () => {
    const GLOBAL_TIERS: SavingsRateTier[] = [
      {
        id: 'global-wajib',
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 200000
      },
      {
        id: 'global-lebaran',
        deposit_type_code: 'LEBARAN',
        start_year: 2025,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 200000
      }
    ];

    const MASTER_TYPES: DepositTypeRateRef[] = [
      { code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 150000 },
      { code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 100000 }
    ];

    const PERSONAL_RATES: MemberLebaranRate[] = [
      {
        id: 'mlr-b-2026',
        member_id: 'mem-b',
        effective_year: 2026,
        effective_month: 4,
        monthly_rate: 350000,
        cycle_label: 'Awal Siklus Lebaran 2026'
      },
      {
        id: 'mlr-b-2027',
        member_id: 'mem-b',
        effective_year: 2027,
        effective_month: 4,
        monthly_rate: 500000,
        cycle_label: 'Awal Siklus Lebaran 2027'
      }
    ];

    it('falls back to global tier rate when member has never set a personal Lebaran rate', () => {
      const rate = resolveMemberSavingsRate('mem-a', 'LEBARAN', 2026, 11, {
        globalTiers: GLOBAL_TIERS,
        depositTypes: MASTER_TYPES,
        memberLebaranRates: PERSONAL_RATES
      });
      expect(rate).toBe(200000);

      const info = resolveMemberLebaranRateInfo('mem-a', 2026, 11, {
        globalTiers: GLOBAL_TIERS,
        depositTypes: MASTER_TYPES,
        memberLebaranRates: PERSONAL_RATES
      });
      expect(info.isPersonal).toBe(false);
      expect(info.rate).toBe(200000);
      expect(info.matchedPersonal).toBeNull();
    });

    it('uses global tier before effective period, carries forward personal rate across cycles, and updates on new cycle rate', () => {
      // Before April 2026 -> falls back to global Rp 200.000
      expect(
        resolveMemberSavingsRate('mem-b', 'LEBARAN', 2026, 3, {
          globalTiers: GLOBAL_TIERS,
          depositTypes: MASTER_TYPES,
          memberLebaranRates: PERSONAL_RATES
        })
      ).toBe(200000);

      // April 2026 -> Rp 350.000
      expect(
        resolveMemberSavingsRate('mem-b', 'LEBARAN', 2026, 4, {
          globalTiers: GLOBAL_TIERS,
          depositTypes: MASTER_TYPES,
          memberLebaranRates: PERSONAL_RATES
        })
      ).toBe(350000);

      // Carried forward across 2026 -> March 2027
      expect(
        resolveMemberSavingsRate('mem-b', 'SL', 2026, 11, {
          globalTiers: GLOBAL_TIERS,
          depositTypes: MASTER_TYPES,
          memberLebaranRates: PERSONAL_RATES
        })
      ).toBe(350000);
      expect(
        resolveMemberSavingsRate('mem-b', 'LEBARAN', 2027, 3, {
          globalTiers: GLOBAL_TIERS,
          depositTypes: MASTER_TYPES,
          memberLebaranRates: PERSONAL_RATES
        })
      ).toBe(350000);

      // April 2027 -> updated to Rp 500.000 and carried forward into 2028
      expect(
        resolveMemberSavingsRate('mem-b', 'LEBARAN', 2027, 4, {
          globalTiers: GLOBAL_TIERS,
          depositTypes: MASTER_TYPES,
          memberLebaranRates: PERSONAL_RATES
        })
      ).toBe(500000);
      expect(
        resolveMemberSavingsRate('mem-b', 'LEBARAN', 2028, 2, {
          globalTiers: GLOBAL_TIERS,
          depositTypes: MASTER_TYPES,
          memberLebaranRates: PERSONAL_RATES
        })
      ).toBe(500000);

      // Non-Lebaran savings types are unaffected by personal Lebaran rates
      expect(
        resolveMemberSavingsRate('mem-b', 'WAJIB', 2026, 11, {
          globalTiers: GLOBAL_TIERS,
          depositTypes: MASTER_TYPES,
          memberLebaranRates: PERSONAL_RATES
        })
      ).toBe(200000);
    });

    it('upserts, lists, and deletes member_lebaran_rates via /api/deposits/rates', async () => {
      const savedRow: MemberLebaranRate = {
        id: 'mlr-new-1',
        member_id: 'mem-agus',
        effective_year: 2026,
        effective_month: 4,
        monthly_rate: 400000,
        cycle_label: 'Awal Siklus Lebaran 2026',
        notes: 'Untuk mudik'
      };

      const postCalls: any[] = [];
      const deleteCalls: string[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        const method = opts?.method || 'GET';
        if (url === '/api/deposits/rates' && method === 'POST') {
          const payload = JSON.parse(String(opts?.body || '{}'));
          postCalls.push(payload);
          return { success: true, memberRate: savedRow };
        }
        if (url === '/api/deposits/rates?scope=member_lebaran&member_id=mem-agus' && method === 'GET') {
          return { tiers: [], memberRates: [savedRow] };
        }
        if (url === '/api/deposits/rates?id=mlr-new-1&target=member_lebaran' && method === 'DELETE') {
          deleteCalls.push(url);
          return { success: true };
        }
        return {};
      });

      const created = await upsertMemberLebaranRate({
        memberId: 'mem-agus',
        effectiveYear: 2026,
        effectiveMonth: 4,
        monthlyRate: 400000,
        cycleLabel: 'Awal Siklus Lebaran 2026',
        notes: 'Untuk mudik',
        userId: 'admin-1'
      });

      expect(created.monthly_rate).toBe(400000);
      expect(postCalls[0]).toMatchObject({
        target: 'member_lebaran',
        member_id: 'mem-agus',
        effective_year: 2026,
        effective_month: 4,
        monthly_rate: 400000
      });

      const list = await getMemberLebaranRates('mem-agus', true);
      expect(list).toHaveLength(1);
      expect(list[0].monthly_rate).toBe(400000);

      const deleted = await deleteMemberLebaranRate('mlr-new-1');
      expect(deleted).toBe(true);
      expect(deleteCalls).toContain('/api/deposits/rates?id=mlr-new-1&target=member_lebaran');
    });
  });

  describe('bulk Lebaran rate export/import (1,000+ members anti-truncation & chunking)', () => {
    it('fetchAllActiveMembersPaged and fetchAllMemberLebaranRatesPaged should fetch > 1,000 rows without truncation', async () => {
      const totalMembers = 1250;
      const allMembers = Array.from({ length: totalMembers }, (_, i) => ({
        id: `mem-${i + 1}`,
        nrp: String(100001 + i),
        nama: `Anggota ${i + 1}`,
        tanggal_lahir: '1992-04-05',
        status: 'aktif',
        membership_status: 'ACTIVE',
      }));

      const allRates: MemberLebaranRate[] = Array.from({ length: 1120 }, (_, i) => ({
        id: `mlr-${i + 1}`,
        member_id: `mem-${i + 1}`,
        effective_year: 2026,
        effective_month: 4,
        monthly_rate: 250000,
      }));

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/members?status=ACTIVE') {
          return { members: allMembers, total: allMembers.length };
        }
        if (url === '/api/deposits/rates?scope=member_lebaran') {
          return { tiers: [], memberRates: allRates };
        }
        return {};
      });

      const fetchedMembers = await fetchAllActiveMembersPaged();
      expect(fetchedMembers).toHaveLength(1250);
      expect(fetchedMembers[1249].nrp).toBe('101250');

      const fetchedRates = await fetchAllMemberLebaranRatesPaged();
      expect(fetchedRates).toHaveLength(1120);
      expect(fetchedRates[1119].id).toBe('mlr-1120');
    });

    it('buildMemberLebaranRateTemplateWorkbook & parseMemberLebaranRateExcel should round-trip and skip empty/zero rows', async () => {
      const mockMembers = [
        { id: 'm-1', nomor_referensi: '00001001', nrp: '001122', nama: 'Budi', tanggal_lahir: '1988-11-10', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'm-2', nomor_referensi: '00001002', nrp: '001133', nama: 'Siti', tanggal_lahir: '1986-07-15', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'm-3', nomor_referensi: '00001003', nrp: '001144', nama: 'Andi', tanggal_lahir: '1980-05-14', status: 'aktif', membership_status: 'ACTIVE' },
      ];
      const mockRates: MemberLebaranRate[] = [
        { id: 'r-1', member_id: 'm-1', effective_year: 2025, effective_month: 5, monthly_rate: 300000 },
      ];

      vi.mocked(getLastCompletedLebaranCycle).mockResolvedValueOnce({
        id: 'cyc-1',
        cycle_name: 'Lebaran 2026',
        cut_off_date: '2026-03-10',
        disbursement_date: '2026-03-15',
        total_members: 3,
        total_amount: 0,
        status: 'COMPLETED',
        created_at: '2026-03-15T00:00:00Z',
        updated_at: '2026-03-15T00:00:00Z',
      });

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/members?status=ACTIVE') {
          return { members: mockMembers, total: mockMembers.length };
        }
        if (url === '/api/deposits/rates?scope=member_lebaran') {
          return { tiers: [], memberRates: mockRates };
        }
        if (url === '/api/deposits/rates?scope=tiers') {
          return {
            tiers: [{ id: 't1', deposit_type_code: 'LEBARAN', start_year: 2025, start_month: 1, end_year: null, end_month: null, monthly_rate: 150000 }],
            memberRates: []
          };
        }
        if (url === '/api/deposits/types') {
          return { types: [] };
        }
        return {};
      });

      const { workbook, meta } = await buildMemberLebaranRateTemplateWorkbook();
      expect(meta.defaultYear).toBe(2026);
      expect(meta.defaultMonth).toBe(4);
      expect(meta.filename).toBe('Template_Tarif_Simpanan_Lebaran_2026-04.xlsx');
      expect(meta.totalMembers).toBe(3);

      const sheet = workbook.getWorksheet('Tarif Lebaran Anggota')!;
      // 9-column header check
      expect(sheet.getRow(1).values).toEqual([
        undefined,
        'nomor_referensi',
        'nrp',
        'nama',
        'tanggal_lahir',
        'tarif_saat_ini',
        'tarif_lebaran_baru',
        'mulai_bulan',
        'mulai_tahun',
        'keterangan_siklus',
      ]);
      // Row 2 = Budi (personal rate 300000), Row 3 = Siti (global rate 150000)
      expect(sheet.getRow(2).getCell(1).value).toBe('00001001');
      expect(sheet.getRow(2).getCell(2).value).toBe('001122');
      expect(sheet.getRow(2).getCell(4).value).toBe('1988-11-10');
      expect(sheet.getRow(2).getCell(5).value).toBe(300000);
      expect(sheet.getRow(3).getCell(5).value).toBe(150000);

      // Admin edits row 2 (Budi -> 500000) and row 4 (Andi -> 0 -> skipped), row 3 remains empty -> skipped
      sheet.getRow(2).getCell(6).value = 500000;
      sheet.getRow(4).getCell(6).value = 0;

      const buffer = await workbook.xlsx.writeBuffer();
      const parsed = await parseMemberLebaranRateExcel(buffer as ArrayBuffer);

      expect(parsed.totalRows).toBe(3);
      expect(parsed.skippedCount).toBe(2);
      expect(parsed.invalidRows).toHaveLength(0);
      expect(parsed.validRows).toHaveLength(1);
      expect(parsed.validRows[0]).toMatchObject({
        nomor_referensi: '00001001',
        nrp: '001122',
        tanggal_lahir: '1988-11-10',
        tarif_lebaran_baru: 500000,
        mulai_bulan: 4,
        mulai_tahun: 2026,
      });
    });

    it('bulkUpsertMemberLebaranRatesChunked should split 550 rows into 250-row chunks via /api/members/batch', async () => {
      const mockMembers = Array.from({ length: 550 }, (_, i) => ({
        id: `mem-${i + 1}`,
        nrp: `NRP-${i + 1}`,
        nama: `Member ${i + 1}`,
        status: 'aktif',
        membership_status: 'ACTIVE',
      }));

      const batchBodies: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url === '/api/members?status=ACTIVE') {
          return { members: mockMembers, total: mockMembers.length };
        }
        if (url === '/api/members/batch' && opts?.method === 'POST') {
          const parsed = JSON.parse(String(opts.body || '{}'));
          batchBodies.push(parsed);
          return { success: true, updatedCount: parsed.items?.length ?? 0, errors: [] };
        }
        if (url === '/api/deposits/rates?scope=member_lebaran') {
          return { tiers: [], memberRates: [] };
        }
        return {};
      });

      const rowsToImport = mockMembers.map((m, i) => ({
        rowNumber: i + 2,
        nrp: m.nrp,
        nama: m.nama,
        tarif_saat_ini: 100000,
        tarif_lebaran_baru: 200000 + i * 1000,
        mulai_bulan: 4,
        mulai_tahun: 2026,
        keterangan_siklus: 'Awal Siklus Lebaran 2026',
      }));

      const progressCalls: Array<[number, number]> = [];
      const result = await bulkUpsertMemberLebaranRatesChunked(
        rowsToImport,
        'admin-1',
        (processed, total) => progressCalls.push([processed, total])
      );

      expect(result.updatedCount).toBe(550);
      expect(result.notFoundNrps).toHaveLength(0);
      expect(batchBodies).toHaveLength(3);
      expect(batchBodies[0].action).toBe('update_lebaran_rate');
      expect(batchBodies[0].items).toHaveLength(250);
      expect(batchBodies[1].items).toHaveLength(250);
      expect(batchBodies[2].items).toHaveLength(50);
      expect(progressCalls).toEqual([
        [250, 550],
        [500, 550],
        [550, 550],
      ]);
    });
  });
});
