import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  bulkCheckAllUpToCurrentMonth,
  reconcileSingleMemberDeposit,
  generateMonthGrid,
  generateMemberTimeline,
  matchAutomaticFifo,
  calculateFifoAllocation,
  isMonthBeforeJoin,
  isMonthBeforeCutOff,
  calculateTotalChecked,
  resolveDepositTypeCode,
  MONTH_NAMES,
  saveMonthDepositWithEvidence,
  cancelMonthDepositWithReason,
  getMonthAuditHistory,
  getSavingsDiscrepancyBreakdown,
  syncMatrixDepositsToCashFlow,
  isProtectedSavingsTransaction,
  CheckMonthPayload,
  MonthAuditHistoryItem
} from './savingsMatrixService';
import { apiFetch, ApiError } from '../lib/apiClient';
import * as masterSyncCache from '../utils/masterSyncCache';
import * as savingsRateService from './savingsRateService';
import * as cashFlowAuditService from './cashFlowAuditService';
import { SavingsRateTier } from './savingsRateService';

vi.mock('../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/apiClient')>('../lib/apiClient');
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

vi.mock('./cashFlowAuditService', () => ({
  syncMatrixDepositsToCashFlow: vi.fn().mockResolvedValue({ syncedCount: 0, skippedCount: 0 }),
}));

vi.mock('./shoppingSavingsLedgerService', () => ({
  syncOrphanSalesToDepositLedger: vi.fn().mockResolvedValue(undefined),
}));

describe('savingsMatrixService - Helper Functions', () => {
  const mockTiers: SavingsRateTier[] = [
    {
      id: 'tier-wajib-1',
      deposit_type_code: 'WAJIB',
      start_year: 2024,
      start_month: 1,
      end_year: 2025,
      end_month: 10,
      monthly_rate: 150000
    },
    {
      id: 'tier-wajib-2',
      deposit_type_code: 'WAJIB',
      start_year: 2025,
      start_month: 11,
      end_year: null,
      end_month: null,
      monthly_rate: 200000
    },
    {
      id: 'tier-belanja-1',
      deposit_type_code: 'BELANJA',
      start_year: 2024,
      start_month: 1,
      end_year: null,
      end_month: null,
      monthly_rate: 25000
    },
    {
      id: 'tier-lebaran-1',
      deposit_type_code: 'LEBARAN',
      start_year: 2024,
      start_month: 1,
      end_year: null,
      end_month: null,
      monthly_rate: 50000
    }
  ];

  it('isMonthBeforeJoin returns true for months before join date and false otherwise', () => {
    expect(isMonthBeforeJoin(2024, 1, '2024-03-15')).toBe(true);
    expect(isMonthBeforeJoin(2024, 2, '2024-03-15')).toBe(true);
    expect(isMonthBeforeJoin(2024, 3, '2024-03-15')).toBe(false);
    expect(isMonthBeforeJoin(2024, 5, '2024-03-15')).toBe(false);
    expect(isMonthBeforeJoin(2024, 1, null)).toBe(false);
    expect(isMonthBeforeJoin(2024, 1, undefined)).toBe(false);
  });

  it('generateMonthGrid generates 12 months per year in chronological order', () => {
    const grid = generateMonthGrid(2024, 2025);
    expect(grid).toHaveLength(24);
    expect(grid[0]).toEqual({
      year: 2024,
      month: 1,
      label: 'Jan-24',
      key: '2024-01'
    });
    expect(grid[23]).toEqual({
      year: 2025,
      month: 12,
      label: 'Des-25',
      key: '2025-12'
    });
  });

  it('generateMonthGrid supports descending order from newest to oldest', () => {
    const descGrid = generateMonthGrid(2024, 2025, 'desc');
    expect(descGrid).toHaveLength(24);
    expect(descGrid[0]).toEqual({
      year: 2025,
      month: 12,
      label: 'Des-25',
      key: '2025-12'
    });
    expect(descGrid[23]).toEqual({
      year: 2024,
      month: 1,
      label: 'Jan-24',
      key: '2024-01'
    });
  });

  it('calculateTotalChecked calculates total rate for selected keys correctly', () => {
    const keys = ['2024-01', '2024-02', '2025-11'];
    // 2024-01 = 150000, 2024-02 = 150000, 2025-11 = 200000 => total 500000
    const total = calculateTotalChecked(keys, 'WAJIB', mockTiers);
    expect(total).toBe(500000);
  });

  it('matchAutomaticFifo accurately allocates balance according to tiered rates', () => {
    const grid = generateMonthGrid(2024, 2025);

    // Saldo 450.000 untuk Simpanan Wajib (Jan-Mar 2024 = 3 x 150.000)
    const matched3 = matchAutomaticFifo(450000, grid, 'WAJIB', mockTiers, '2024-01-01');
    expect(matched3).toEqual(['2024-01', '2024-02', '2024-03']);

    // Saldo 0 atau negatif mengembalikan array kosong
    expect(matchAutomaticFifo(0, grid, 'WAJIB', mockTiers)).toEqual([]);
    expect(matchAutomaticFifo(-10000, grid, 'WAJIB', mockTiers)).toEqual([]);

    // Saldo tidak mencukupi untuk bulan penuh berikutnya dialokasikan ke bulan berikutnya sebagai parsial
    const partialMatch = matchAutomaticFifo(200000, grid, 'WAJIB', mockTiers, '2024-01-01');
    expect(partialMatch).toEqual(['2024-01', '2024-02']); // 150.000 (Jan full) + 50.000 (Feb partial)

    // Jika includePartial diset false, hanya mengembalikan bulan penuh
    const fullOnly = matchAutomaticFifo(200000, grid, 'WAJIB', mockTiers, '2024-01-01', { includePartial: false });
    expect(fullOnly).toEqual(['2024-01']);
  });

  it('calculateFifoAllocation allocates remainder balance to next month as partial transaction', () => {
    const grid = generateMonthGrid(2022, 2026);
    // Kasus Agus Susanto: join Ags 2022, target Rp 10.200.000
    // 15 bulan @ 200.000 (Ags 22 - Okt 23) + 34 bulan @ 210.000 (Nov 23 - Ags 26) = 10.140.000
    // Sisa 60.000 dialokasikan ke Sep 2026 sebagai parsial
    const agusTiers: SavingsRateTier[] = [
      {
        id: 'tier-1',
        deposit_type_code: 'WAJIB',
        start_year: 2022,
        start_month: 8,
        end_year: 2023,
        end_month: 10,
        monthly_rate: 200000
      },
      {
        id: 'tier-2',
        deposit_type_code: 'WAJIB',
        start_year: 2023,
        start_month: 11,
        end_year: null,
        end_month: null,
        monthly_rate: 210000
      }
    ];

    const result = calculateFifoAllocation(
      10200000,
      grid,
      'WAJIB',
      agusTiers,
      '2022-08-01',
      'md-agus'
    );

    expect(result.totalAllocated).toBe(10200000);
    expect(result.remainingBalance).toBe(0);
    expect(result.matchedKeys).toHaveLength(50); // 15 + 34 + 1
    expect(result.matchedKeys[result.matchedKeys.length - 1]).toBe('2026-09');

    expect(result.partialTransaction).toBeDefined();
    expect(result.partialTransaction).toEqual({
      member_deposit_id: 'md-agus',
      transaction_type: 'deposit',
      amount: 60000,
      for_month: 9,
      for_year: 2026,
      description: 'Rekonsiliasi Otomatis (Setoran Parsial)',
      key: '2026-09',
      applicableRate: 210000,
      isPartial: true
    });
  });

  it('calculateFifoAllocation correctly covers 10.410.000 balance for Agus Susanto: September 2026 full (210k), October 2026 partial (60k), Nov-Dec unbilled', () => {
    const grid = generateMonthGrid(2022, 2026);
    // Kasus Agus Susanto setelah saldo naik dari 10.200.000 menjadi 10.410.000:
    // 15 bulan @ 200.000 (Ags 2022 - Okt 2023) = 3.000.000
    // 35 bulan @ 210.000 (Nov 2023 - Sep 2026) = 7.350.000 (Lunas Hijau s/d Sep 2026)
    // Sisa 60.000 dialokasikan ke Oktober 2026 sebagai Setoran Parsial (Amber)
    // November & Desember 2026 tidak teralokasi (Unbilled)
    const agusTiers: SavingsRateTier[] = [
      {
        id: 'tier-1',
        deposit_type_code: 'WAJIB',
        start_year: 2022,
        start_month: 8,
        end_year: 2023,
        end_month: 10,
        monthly_rate: 200000
      },
      {
        id: 'tier-2',
        deposit_type_code: 'WAJIB',
        start_year: 2023,
        start_month: 11,
        end_year: null,
        end_month: null,
        monthly_rate: 210000
      }
    ];

    const result = calculateFifoAllocation(
      10410000,
      grid,
      'WAJIB',
      agusTiers,
      '2022-08-01',
      'md-agus'
    );

    expect(result.totalAllocated).toBe(10410000);
    expect(result.remainingBalance).toBe(0);
    // 15 bulan @ 200k + 35 bulan @ 210k + 1 bulan parsial @ 60k = 51 bulan
    expect(result.matchedKeys).toHaveLength(51);
    expect(result.matchedKeys[result.matchedKeys.length - 1]).toBe('2026-10');

    // September 2026 harus lunas penuh (210.000, hijau)
    const sepTx = result.allocatedTransactions.find((tx) => tx.key === '2026-09');
    expect(sepTx).toBeDefined();
    expect(sepTx?.amount).toBe(210000);
    expect(sepTx?.isPartial).toBe(false);

    // Oktober 2026 harus parsial (60.000, amber)
    const octTx = result.allocatedTransactions.find((tx) => tx.key === '2026-10');
    expect(octTx).toBeDefined();
    expect(octTx?.amount).toBe(60000);
    expect(octTx?.isPartial).toBe(true);
    expect(result.partialTransaction).toEqual(octTx);

    // November & Desember 2026 tidak boleh ada transaksi (unbilled)
    const novTx = result.allocatedTransactions.find((tx) => tx.key === '2026-11');
    const decTx = result.allocatedTransactions.find((tx) => tx.key === '2026-12');
    expect(novTx).toBeUndefined();
    expect(decTx).toBeUndefined();
  });

  it('resolveDepositTypeCode identifies correct deposit codes', () => {
    expect(resolveDepositTypeCode({ code: 'WAJIB', name: 'Simpanan Wajib' })).toBe('WAJIB');
    expect(resolveDepositTypeCode({ code: 'SW', name: 'Simpanan Wajib' })).toBe('WAJIB');
    expect(resolveDepositTypeCode([{ code: 'BELANJA', name: 'Simpanan Belanja' }])).toBe('BELANJA');
    expect(resolveDepositTypeCode({ code: 'SL', name: 'Simpanan Hari Raya' })).toBe('LEBARAN');
    expect(resolveDepositTypeCode({ code: 'LEBARAN', name: 'Simpanan Hari Raya' })).toBe('LEBARAN');
    expect(resolveDepositTypeCode({ code: 'OTHER', name: 'Lain-lain' })).toBe(null);
    expect(resolveDepositTypeCode(null)).toBe(null);
  });
});

describe('savingsMatrixService - reconcileSingleMemberDeposit', () => {
  const mockTiers: SavingsRateTier[] = [
    {
      id: 'tier-w-1',
      deposit_type_code: 'WAJIB',
      start_year: 2024,
      start_month: 1,
      end_year: 2025,
      end_month: 10,
      monthly_rate: 150000
    },
    {
      id: 'tier-w-2',
      deposit_type_code: 'WAJIB',
      start_year: 2025,
      start_month: 11,
      end_year: null,
      end_month: null,
      monthly_rate: 200000
    }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    savingsRateService.clearTierCache();
    vi.spyOn(savingsRateService, 'getRateTiers').mockResolvedValue(mockTiers);
  });

  it('rekonsiliasi saldo individual untuk satu jenis simpanan (WAJIB)', async () => {
    const inserted: any[] = [];
    vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
      if (url.startsWith('/api/deposits?view=all')) {
        return {
          types: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
          accounts: [
            {
              id: 'md-single-1',
              member_id: 'member-single',
              deposit_type_id: 'dt-wajib',
              deposit_types: { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }
            }
          ],
          transactions: [
            {
              id: 'tx-migra-single',
              member_deposit_id: 'md-single-1',
              amount: 300000,
              transaction_type: 'deposit',
              for_month: null,
              for_year: null,
              description: 'Saldo Awal Migrasi Sistem'
            }
          ]
        };
      }
      if (url.startsWith('/api/system-settings')) {
        return { key: 'initial_savings_effective_date', value: '2026-03-01' };
      }
      if (url === '/api/deposits/import' && options?.method === 'POST') {
        const body = JSON.parse(options.body);
        if (Array.isArray(body.rows)) inserted.push(...body.rows);
        return { success: true };
      }
      return {};
    });

    const res = await reconcileSingleMemberDeposit('member-single', 'WAJIB', {
      rateTiers: mockTiers,
      joinDate: '2024-01-01'
    });

    // Sesuai Cut-Off Maret 2026, saldo migrasi pra-Maret 2026 TIDAK dipecah ke 2024-01 / 2024-02
    expect(res.success).toBe(true);
    expect(res.matchedKeys).toEqual([]);
    expect(res.insertedCount).toBe(0);
    expect(inserted).toHaveLength(0);
  });

  it('rekonsiliasi mempertahankan "Saldo Simpanan Belum Teralokasi" pra-Maret 2026 dan tidak memecahnya ke tahun 2022-2025', async () => {
    const inserted: any[] = [];
    vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
      if (url.startsWith('/api/deposits?view=all')) {
        return {
          types: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
          accounts: [
            {
              id: 'md-single-unallocated',
              member_id: 'member-agus',
              deposit_type_id: 'dt-wajib',
              deposit_types: { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }
            }
          ],
          transactions: [
            {
              id: 'tx-unallocated',
              member_deposit_id: 'md-single-unallocated',
              amount: 10200000,
              transaction_type: 'deposit',
              for_month: null,
              for_year: null,
              description: 'Saldo Simpanan Belum Teralokasi'
            }
          ]
        };
      }
      if (url.startsWith('/api/system-settings')) {
        return { key: 'initial_savings_effective_date', value: '2026-03-01' };
      }
      if (url === '/api/deposits/import' && options?.method === 'POST') {
        const body = JSON.parse(options.body);
        if (Array.isArray(body.rows)) inserted.push(...body.rows);
        return { success: true };
      }
      return {};
    });

    const res = await reconcileSingleMemberDeposit('member-agus', 'WAJIB', {
      rateTiers: [
        {
          id: 'tier-2022',
          deposit_type_code: 'WAJIB',
          start_year: 2022,
          start_month: 1,
          end_year: 2023,
          end_month: 10,
          monthly_rate: 200000
        },
        {
          id: 'tier-2023',
          deposit_type_code: 'WAJIB',
          start_year: 2023,
          start_month: 11,
          end_year: null,
          end_month: null,
          monthly_rate: 210000
        }
      ],
      joinDate: '2022-08-01',
      startYear: 2022,
      endYear: 2026
    });

    // Sesuai Cut-Off Maret 2026, saldo belum teralokasi pra-Maret 2026 tidak dipecah ke 2022-2025
    expect(res.success).toBe(true);
    expect(res.matchedKeys).toEqual([]);
    expect(res.insertedCount).toBe(0);
  });

  describe('bulkCheckAllUpToCurrentMonth', () => {
    it('returns 0 success and 0 failed if there are no active members', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url.startsWith('/api/members')) return { members: [] };
        if (url.startsWith('/api/deposits?view=all')) return { types: [], accounts: [], transactions: [] };
        if (url.startsWith('/api/system-settings')) return { value: '2026-03-01' };
        return {};
      });

      const res = await bulkCheckAllUpToCurrentMonth('WAJIB');
      expect(res).toEqual({ totalSuccess: 0, totalFailed: 0 });
    });

    it('processes active members, inserts transactions and reports progress', async () => {
      const importCalls: any[] = [];
      const progressUpdates: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url.startsWith('/api/members')) {
          return {
            members: [
              { id: 'mem-1', nrp: '101', nama: 'Budi Test', created_at: '2026-09-01', status: 'aktif', membership_status: 'ACTIVE' }
            ]
          };
        }
        if (url.startsWith('/api/deposits?view=all')) {
          return {
            types: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
            accounts: [{ id: 'dep-acc-1', member_id: 'mem-1', deposit_type_id: 'dt-wajib' }],
            transactions: []
          };
        }
        if (url.startsWith('/api/system-settings')) {
          return { key: 'initial_savings_effective_date', value: '2026-03-01' };
        }
        if (url === '/api/deposits/import' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          importCalls.push(body);
          return { success: true };
        }
        return {};
      });

      const res = await bulkCheckAllUpToCurrentMonth('WAJIB', (p) => {
        progressUpdates.push(p);
      });

      expect(res.totalSuccess).toBe(1);
      expect(res.totalFailed).toBe(0);
      expect(progressUpdates.length).toBe(1);
      expect(progressUpdates[0].currentMemberName).toBe('Budi Test');
      expect(importCalls.length).toBe(1);
      expect(importCalls[0].mode).toBe('matrix_overwrite');
      expect(importCalls[0].member_id).toBe('mem-1');
      expect(importCalls[0].rows.length).toBeGreaterThan(0);
      expect(importCalls[0].rows[0].transaction_type).toBe('deposit');
      expect(importCalls[0].rows[0].description).toContain('Centang Setoran Rutin Matriks');
    });

    it('provisions missing member_deposits account via import endpoint without account_number and completes bulk check', async () => {
      let importPayload: any = null;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url.startsWith('/api/members')) {
          return {
            members: [
              { id: 'mem-new', nrp: '102', nama: 'Siti Baru', created_at: '2026-10-01', status: 'aktif', membership_status: 'ACTIVE' }
            ]
          };
        }
        if (url.startsWith('/api/deposits?view=all')) {
          return {
            types: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
            accounts: [],
            transactions: []
          };
        }
        if (url.startsWith('/api/system-settings')) {
          return { key: 'initial_savings_effective_date', value: '2026-03-01' };
        }
        if (url === '/api/deposits/import' && options?.method === 'POST') {
          importPayload = JSON.parse(options.body);
          return { success: true };
        }
        return {};
      });

      const res = await bulkCheckAllUpToCurrentMonth('WAJIB');
      expect(res.totalSuccess).toBe(1);
      expect(res.totalFailed).toBe(0);
      expect(importPayload).not.toBeNull();
      expect(importPayload.member_id).toBe('mem-new');
      expect(importPayload.deposit_type_id).toBe('dt-wajib');
      expect(importPayload).not.toHaveProperty('account_number');
    });

    it('isolates errors per deposit type and continues processing successfully', async () => {
      let insertCount = 0;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url.startsWith('/api/members')) {
          return {
            members: [
              { id: 'mem-partial', nrp: '103', nama: 'Rudi', created_at: '2026-10-01', status: 'aktif', membership_status: 'ACTIVE' }
            ]
          };
        }
        if (url.startsWith('/api/deposits?view=all')) {
          return {
            types: [
              { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' },
              { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja' }
            ],
            accounts: [
              { id: 'dep-wajib', member_id: 'mem-partial', deposit_type_id: 'dt-wajib' }
            ],
            transactions: []
          };
        }
        if (url.startsWith('/api/system-settings')) {
          return { key: 'initial_savings_effective_date', value: '2026-03-01' };
        }
        if (url === '/api/deposits/import' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          if (body.deposit_type_code === 'BELANJA') {
            throw new Error('Belanja account error');
          }
          insertCount++;
          return { success: true };
        }
        return {};
      });

      const res = await bulkCheckAllUpToCurrentMonth('ALL');
      expect(res.totalSuccess).toBe(1);
      expect(res.totalFailed).toBe(0);
      expect(insertCount).toBeGreaterThan(0);
    });
  });
});

describe('savingsMatrixService - Evidence Documentation & Audit Trail', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  afterEach(async () => {
    await masterSyncCache.clearAllMasterSyncCache();
  });

  describe('saveMonthDepositWithEvidence', () => {
    it('throws error when required fields are missing', async () => {
      await expect(
        saveMonthDepositWithEvidence({
          memberDepositId: '',
          month: 1,
          year: 2026,
          amount: 200000
        })
      ).rejects.toThrow('memberDepositId, month, dan year wajib diisi');

      await expect(
        saveMonthDepositWithEvidence({
          memberDepositId: 'md-1',
          month: 0,
          year: 2026,
          amount: 200000
        })
      ).rejects.toThrow('memberDepositId, month, dan year wajib diisi');

      await expect(
        saveMonthDepositWithEvidence({
          memberDepositId: 'md-1',
          month: 5,
          year: 0,
          amount: 200000
        })
      ).rejects.toThrow('memberDepositId, month, dan year wajib diisi');
    });

    it('cleans existing transaction and inserts new one with complete evidence metadata', async () => {
      let postedPayload: any = null;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'POST') {
          postedPayload = JSON.parse(options.body);
          return { transaction: { id: 'tx-new-123', ...postedPayload } };
        }
        return {};
      });

      const payload: CheckMonthPayload = {
        memberDepositId: 'md-agus',
        month: 5,
        year: 2026,
        amount: 200000,
        referenceNo: 'KW-2026/05/001',
        paymentMethod: 'transfer',
        notes: 'Bukti transfer BCA via m-Banking',
        description: 'Setoran Matriks Mei 2026'
      };

      const result = await saveMonthDepositWithEvidence(payload);

      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data.id).toBe('tx-new-123');

      expect(postedPayload).toMatchObject({
        member_deposit_id: 'md-agus',
        amount: 200000,
        transaction_type: 'deposit',
        for_month: 5,
        for_year: 2026,
        replace_period: true,
        reference_no: 'KW-2026/05/001',
        payment_method: 'transfer',
        notes: 'Bukti transfer BCA via m-Banking',
        description: 'Setoran Matriks Mei 2026'
      });
    });

    it('uses sensible defaults for optional fields and handles unauthenticated session', async () => {
      let postedPayload: any = null;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'POST') {
          postedPayload = JSON.parse(options.body);
          return { transaction: postedPayload };
        }
        return {};
      });

      const result = await saveMonthDepositWithEvidence({
        memberDepositId: 'md-defaults',
        month: 2,
        year: 2026,
        amount: 150000
      });

      expect(result.success).toBe(true);
      expect(postedPayload).toMatchObject({
        member_deposit_id: 'md-defaults',
        amount: 150000,
        transaction_type: 'deposit',
        for_month: 2,
        for_year: 2026,
        replace_period: true,
        payment_method: 'tunai',
        reference_no: null,
        notes: null
      });
      expect(postedPayload.description).toContain('Setoran Matriks Bulan Feb 2026');
    });
  });

  describe('cancelMonthDepositWithReason', () => {
    it('throws error when validation fails', async () => {
      await expect(
        cancelMonthDepositWithReason('', 2026, 5, 'Salah centang')
      ).rejects.toThrow('memberDepositId, year, dan month wajib diisi');

      await expect(
        cancelMonthDepositWithReason('md-1', 0, 5, 'Salah centang')
      ).rejects.toThrow('memberDepositId, year, dan month wajib diisi');

      await expect(
        cancelMonthDepositWithReason('md-1', 2026, 0, 'Salah centang')
      ).rejects.toThrow('memberDepositId, year, dan month wajib diisi');

      await expect(
        cancelMonthDepositWithReason('md-1', 2026, 5, '')
      ).rejects.toThrow('Alasan pembatalan wajib diisi');

      await expect(
        cancelMonthDepositWithReason('md-1', 2026, 5, '   ')
      ).rejects.toThrow('Alasan pembatalan wajib diisi');

      await expect(
        cancelMonthDepositWithReason('md-1', 2026, 5, 'ab')
      ).rejects.toThrow('Alasan pembatalan minimal 3 karakter');
    });

    it('captures existing transaction, logs explicit DELETE audit trail, and deletes row', async () => {
      let deletePayload: any = null;
      let deleteCalled = false;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'DELETE') {
          deleteCalled = true;
          deletePayload = JSON.parse(options.body);
          return { success: true, cancelledCount: 1, reversedAmount: 200000 };
        }
        return {};
      });

      const res = await cancelMonthDepositWithReason(
        'md-test',
        2026,
        6,
        'Koreksi pembukuan: anggota belum melunasi iuran ini'
      );

      expect(res.success).toBe(true);
      expect(res.cancelledCount).toBe(1);
      expect(res.reversedAmount).toBe(200000);
      expect(deleteCalled).toBe(true);

      expect(deletePayload).toMatchObject({
        action: 'cancel_pembayaran',
        member_deposit_id: 'md-test',
        for_year: 2026,
        for_month: 6,
        notes: 'Koreksi pembukuan: anggota belum melunasi iuran ini'
      });
    });
  });

  describe('getMonthAuditHistory', () => {
    it('returns empty array when arguments are missing', async () => {
      expect(await getMonthAuditHistory('', 2026, 5)).toEqual([]);
      expect(await getMonthAuditHistory('md-1', 0, 5)).toEqual([]);
      expect(await getMonthAuditHistory('md-1', 2026, 0)).toEqual([]);
    });

    it('reconstructs active period entries from Engine 2 monthly_summary_json + read-only archive without querying /api/audit-logs', async () => {
      const calledUrls: string[] = [];
      const activeTx = {
        id: 'tx-active-1',
        member_deposit_id: 'md-history',
        amount: 200000,
        for_month: 7,
        for_year: 2026,
        reference_no: 'KW-2026/07/99',
        payment_method: 'potong_gaji',
        notes: 'Pencatatan setoran via payroll',
        created_by: 'user-pengelola-1',
        created_at: '2026-07-10T14:00:00Z'
      };

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        calledUrls.push(url);
        if (url.startsWith('/api/deposits?view=accounts')) {
          return {
            accounts: [
              {
                id: 'md-history',
                member_id: 'm-history',
                deposit_type_id: 'dt-wajib',
                updated_at: '2026-07-12T10:00:00Z',
                monthly_summary_json: JSON.stringify({
                  '2026-07': {
                    in: 250000,
                    out: 50000,
                    end_bal: 200000,
                    paid: true,
                    refs: ['KW-2026/07/99', 'KS2607-0002'],
                  },
                }),
              },
            ],
          };
        }
        if (url.startsWith('/api/deposits?view=transactions')) {
          return { transactions: [activeTx] };
        }
        if (url.startsWith('/api/manage-users')) {
          return { users: [{ id: 'user-pengelola-1', full_name: 'Siti Bendahara', nama: 'Siti Bendahara' }] };
        }
        return {};
      });

      const history = await getMonthAuditHistory('md-history', 2026, 7);

      expect(calledUrls.some((u) => u.includes('/api/audit-logs'))).toBe(false);
      expect(history).toHaveLength(3);

      // Engine 2 entries (2026-07-12) sorted ahead of archive tx (2026-07-10)
      expect(history[0]).toMatchObject({
        id: 'engine2-md-history-2026-07-in-KS2607-0002',
        action: 'CREATE',
        amount: 50000,
        referenceNo: 'KS2607-0002',
        forMonth: 7,
        forYear: 2026,
      });
      expect(history[1]).toMatchObject({
        id: 'engine2-md-history-2026-07-out',
        action: 'UPDATE',
        amount: 50000,
        forMonth: 7,
        forYear: 2026,
      });
      expect(history[2]).toEqual({
        id: 'tx-active-1',
        action: 'CREATE',
        amount: 200000,
        forMonth: 7,
        forYear: 2026,
        referenceNo: 'KW-2026/07/99',
        paymentMethod: 'potong_gaji',
        notes: 'Pencatatan setoran via payroll',
        performerName: 'Siti Bendahara',
        performerId: 'user-pengelola-1',
        createdAt: '2026-07-10T14:00:00Z'
      });
    });

    it('reconstructs Engine 2 active period entries when deposit_transactions archive is empty', async () => {
      const calledUrls: string[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        calledUrls.push(url);
        if (url.startsWith('/api/deposits?view=accounts')) {
          return {
            accounts: [
              {
                id: 'md-e2-only',
                member_id: 'm-1',
                deposit_type_id: 'dt-belanja',
                updated_at: '2026-09-15T10:00:00Z',
                monthly_summary_json: JSON.stringify({
                  '2026-09': {
                    in: 100000,
                    out: 100000,
                    end_bal: 0,
                    paid: true,
                    refs: ['KS2609-0005'],
                  },
                }),
              },
            ],
          };
        }
        if (url.startsWith('/api/deposits?view=transactions')) {
          return { transactions: [] };
        }
        return {};
      });

      const history = await getMonthAuditHistory('md-e2-only', 2026, 9);

      expect(calledUrls.some((u) => u.includes('/api/audit-logs'))).toBe(false);
      expect(history).toHaveLength(2);
      expect(history[0]).toMatchObject({
        action: 'CREATE',
        amount: 100000,
        referenceNo: 'KS2609-0005',
        forMonth: 9,
        forYear: 2026,
      });
      expect(history[1]).toMatchObject({
        action: 'UPDATE',
        amount: 100000,
        forMonth: 9,
        forYear: 2026,
      });
    });

    it('does not duplicate Engine 2 bucket when read-only archive transaction already covers ref and amount', async () => {
      const calledUrls: string[] = [];
      const activeTx = {
        id: 'tx-archive-dup',
        member_deposit_id: 'md-matrix-test',
        amount: 200000,
        for_month: 8,
        for_year: 2026,
        reference_no: 'KW-02',
        description: 'Setoran Matriks WAJIB Ags 2026',
        created_at: '2026-08-15T10:00:02Z',
      };

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        calledUrls.push(url);
        if (url.startsWith('/api/deposits?view=accounts')) {
          return {
            accounts: [
              {
                id: 'md-matrix-test',
                member_id: 'm-1',
                deposit_type_id: 'dt-wajib',
                monthly_summary_json: JSON.stringify({
                  '2026-08': { in: 200000, out: 0, end_bal: 200000, paid: true, refs: ['KW-02'] },
                }),
              },
            ],
          };
        }
        if (url.startsWith('/api/deposits?view=transactions')) {
          return { transactions: [activeTx] };
        }
        return {};
      });

      const history = await getMonthAuditHistory('md-matrix-test', 2026, 8);

      expect(calledUrls.some((u) => u.includes('/api/audit-logs'))).toBe(false);
      expect(history).toHaveLength(1);
      expect(history[0].id).toBe('tx-archive-dup');
      expect(history[0].referenceNo).toBe('KW-02');
    });

    it('reconstructs archive fallback when monthly_summary_json has no period bucket and uses warm member_deposits cache with 0 /api/audit-logs calls', async () => {
      const calledUrls: string[] = [];
      await masterSyncCache.loadSyncedMasterData({
        tableName: 'member_deposits',
        prefetchedVersions: { versions: { member_deposits: 4 }, updatedAt: {} },
        fetcher: async () => [
          {
            id: 'md-cached-hist',
            member_id: 'm-cache',
            deposit_type_id: 'dt-wajib',
            monthly_summary_json: JSON.stringify({
              '2026-06': { in: 200000, out: 0, end_bal: 200000, paid: true, refs: ['KW-06'] },
            }),
          },
        ],
      });

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        calledUrls.push(url);
        if (url.startsWith('/api/deposits?view=transactions')) {
          return {
            transactions: [
              {
                id: 'tx-archive-fallback',
                member_deposit_id: 'md-cached-hist',
                amount: 200000,
                for_month: 5,
                for_year: 2026,
                reference_no: 'KW-05-ARC',
                payment_method: 'tunai',
                description: 'Arsip Setoran Mei 2026',
                performer_name: 'Bendahara Arsip',
                created_at: '2026-05-10T09:00:00Z',
              },
            ],
          };
        }
        return {};
      });

      const history = await getMonthAuditHistory('md-cached-hist', 2026, 5);

      expect(calledUrls.some((u) => u.includes('/api/audit-logs'))).toBe(false);
      expect(calledUrls.some((u) => u.includes('/api/deposits?view=accounts'))).toBe(false);
      expect(history).toEqual([
        {
          id: 'tx-archive-fallback',
          action: 'CREATE',
          amount: 200000,
          forMonth: 5,
          forYear: 2026,
          referenceNo: 'KW-05-ARC',
          paymentMethod: 'tunai',
          notes: 'Arsip Setoran Mei 2026',
          performerName: 'Bendahara Arsip',
          performerId: undefined,
          createdAt: '2026-05-10T09:00:00Z',
        },
      ]);
    });
  });

  describe('getSavingsDiscrepancyBreakdown', () => {
    it('returns empty breakdown when both memberDepositId and memberId are empty', async () => {
      const res = await getSavingsDiscrepancyBreakdown('', 'BELANJA', '');
      expect(res.withdrawals).toEqual([]);
      expect(res.totalSpent).toBe(0);
    });

    it('fetches withdrawal and pos_spend transactions, enriches cashier name, and identifies POS sales', async () => {
      const mockWithdrawals = [
        {
          id: 'tx-pos-1',
          member_deposit_id: 'md-belanja-yanto',
          transaction_type: 'pos_spend',
          created_at: '2026-11-01T10:00:00Z',
          transaction_date: '2026-11-01T10:00:00Z',
          amount: 41000,
          reference_no: 'INV-20261101-001',
          description: 'Belanja Kasir POS (INV-20261101-001)',
          payment_method: 'potong_simpanan_belanja',
          created_by: 'user-cashier-1',
          notes: 'Belanja sembako'
        },
        {
          id: 'tx-wd-1',
          member_deposit_id: 'md-belanja-yanto',
          transaction_type: 'withdrawal',
          created_at: '2026-10-15T08:30:00Z',
          transaction_date: '2026-10-15T08:30:00Z',
          amount: 50000,
          reference_no: 'WD-001',
          description: 'Penarikan simpanan tunai',
          payment_method: 'cash',
          created_by: 'user-cashier-2',
          notes: 'Penarikan langsung di teller'
        }
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url.startsWith('/api/deposits?view=all')) {
          return {
            types: [{ id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja' }],
            accounts: [{ id: 'md-belanja-yanto', member_id: 'm-yanto', deposit_type_id: 'dt-belanja' }],
            transactions: mockWithdrawals
          };
        }
        if (url.startsWith('/api/manage-users')) {
          return {
            users: [
              { id: 'user-cashier-1', full_name: 'Siti Rahma', nama: 'Siti Rahma' },
              { id: 'user-cashier-2', full_name: 'Budi Teller', nama: 'Budi Teller' }
            ]
          };
        }
        return {};
      });

      const res = await getSavingsDiscrepancyBreakdown('md-belanja-yanto', 'BELANJA');

      expect(res.totalSpent).toBe(91000);
      expect(res.withdrawals).toHaveLength(2);

      // Verify POS transaction
      expect(res.withdrawals[0].id).toBe('tx-pos-1');
      expect(res.withdrawals[0].amount).toBe(41000);
      expect(res.withdrawals[0].is_pos_sale).toBe(true);
      expect(res.withdrawals[0].cashier_name).toBe('Siti Rahma');
      expect(res.withdrawals[0].reference_no).toBe('INV-20261101-001');

      // Verify non-POS withdrawal
      expect(res.withdrawals[1].id).toBe('tx-wd-1');
      expect(res.withdrawals[1].amount).toBe(50000);
      expect(res.withdrawals[1].is_pos_sale).toBe(false);
      expect(res.withdrawals[1].cashier_name).toBe('Budi Teller');
    });

    it('resolves memberDepositId from memberId and depositTypeCode if memberDepositId is empty', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url.startsWith('/api/deposits?view=all')) {
          return {
            types: [{ id: 'dt-belanja', code: 'BELANJA' }],
            accounts: [{ id: 'md-auto-resolved', member_id: 'member-yanto-123', deposit_type_id: 'dt-belanja' }],
            transactions: [
              {
                id: 'tx-1',
                member_deposit_id: 'md-auto-resolved',
                transaction_type: 'pos_spend',
                amount: 41000,
                description: 'Belanja POS',
                created_at: '2026-11-01T10:00:00Z'
              }
            ]
          };
        }
        return {};
      });

      const res = await getSavingsDiscrepancyBreakdown('', 'BELANJA', 'member-yanto-123');
      expect(res.totalSpent).toBe(41000);
      expect(res.withdrawals).toHaveLength(1);
    });

    it('throws error when query to deposit_transactions fails', async () => {
      vi.mocked(apiFetch).mockRejectedValue(new Error('DB Connection Error'));

      await expect(getSavingsDiscrepancyBreakdown('md-1', 'BELANJA')).rejects.toThrow('DB Connection Error');
    });

    it('falls back to sales table when deposit_transactions has 0 transactions for member', async () => {
      const mockSales = [
        {
          id: 'sale-yanto-1',
          member_id: 'member-yanto-uuid',
          invoice_number: 'INV-20261101-001',
          created_at: '2026-11-01T09:00:00Z',
          paid_deposit: 41000,
          total_amount: 55000,
          payment_scheme: 'split',
          cashier_id: 'cashier-kasir-1'
        }
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url.startsWith('/api/deposits?view=all')) {
          return {
            types: [{ id: 'dt-belanja', code: 'BELANJA' }],
            accounts: [{ id: 'md-belanja-yanto', member_id: 'member-yanto-uuid', deposit_type_id: 'dt-belanja' }],
            transactions: []
          };
        }
        if (url.startsWith('/api/reports/retail')) {
          return { transactions: mockSales };
        }
        if (url.startsWith('/api/manage-users')) {
          return { users: [{ id: 'cashier-kasir-1', full_name: 'Kasir Utama Toko', nama: 'Kasir Utama Toko' }] };
        }
        return {};
      });

      // Calling with new signature (memberId, memberDepositId, depositTypeCode)
      const res = await getSavingsDiscrepancyBreakdown('member-yanto-uuid', 'md-belanja-yanto', 'BELANJA');

      expect(res.totalSpent).toBe(41000);
      expect(res.withdrawals).toHaveLength(1);
      expect(res.withdrawals[0].id).toBe('sale-yanto-1');
      expect(res.withdrawals[0].reference_no).toBe('INV-20261101-001');
      expect(res.withdrawals[0].description).toBe('Belanja Kasir POS (Struk INV-20261101-001)');
      expect(res.withdrawals[0].payment_method).toBe('potong_simpanan_belanja');
      expect(res.withdrawals[0].cashier_name).toBe('Kasir Utama Toko');
      expect(res.withdrawals[0].source).toBe('sales_pos');
    });
  });

  describe('Cut-Off Saldo Awal Utuh & Forward-Only Allocation', () => {
    it('isMonthBeforeCutOff hanya mengembalikan true untuk bulan sebelum bulan pengesahan saldo awal', () => {
      expect(isMonthBeforeCutOff(2026, 10, '2026-11-13')).toBe(true);
      expect(isMonthBeforeCutOff(2026, 1, '2026-11-13')).toBe(true);
      expect(isMonthBeforeCutOff(2026, 11, '2026-11-13')).toBe(false);
      expect(isMonthBeforeCutOff(2026, 12, '2026-11-13')).toBe(false);
      expect(isMonthBeforeCutOff(2026, 5, null)).toBe(false);
    });

    it('calculateFifoAllocation dan matchAutomaticFifo hanya mengalokasikan ke bulan mulai/setelah cut-off', () => {
      const months = generateMonthGrid(2026, 2026);
      const tiers: SavingsRateTier[] = [
        {
          id: 't-2026',
          deposit_type_code: 'WAJIB',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        }
      ];

      const allocatedKeys = matchAutomaticFifo(400000, months, 'WAJIB', tiers, '2022-01-01', {
        initialSavingsCutOffDate: '2026-11-13'
      });

      expect(allocatedKeys).toEqual(['2026-11', '2026-12']);
    });

    it('reconcileSingleMemberDeposit mempertahankan Saldo Awal Simpanan dan hanya mendistribusikan setoran baru pasca cut-off', async () => {
      const tiers: SavingsRateTier[] = [
        {
          id: 't-2026',
          deposit_type_code: 'WAJIB',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        }
      ];

      const deletedIds: string[] = [];
      const insertedRows: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url.startsWith('/api/system-settings')) {
          return { key: 'initial_savings_effective_date', value: '2026-11-13' };
        }
        if (url.startsWith('/api/deposits?view=all')) {
          return {
            types: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
            accounts: [
              {
                id: 'md-wajib-cut',
                member_id: 'm-cut-1',
                deposit_type_id: 'dt-wajib',
                deposit_types: { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }
              }
            ],
            transactions: [
              {
                id: 'tx-opening-utuh',
                member_deposit_id: 'md-wajib-cut',
                amount: 10200000,
                transaction_type: 'deposit',
                for_month: null,
                for_year: null,
                description: 'Saldo Awal Simpanan (Aktif sejak 2026-11-13)'
              },
              {
                id: 'tx-new-post',
                member_deposit_id: 'md-wajib-cut',
                amount: 200000,
                transaction_type: 'deposit',
                for_month: 11,
                for_year: 2026,
                description: 'Setoran Matriks WAJIB Nov 2026'
              }
            ]
          };
        }
        if (url === '/api/deposits/import' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          if (Array.isArray(body.delete_tx_ids)) deletedIds.push(...body.delete_tx_ids);
          if (Array.isArray(body.rows)) insertedRows.push(...body.rows);
          return { success: true };
        }
        return {};
      });

      const res = await reconcileSingleMemberDeposit('m-cut-1', 'WAJIB', {
        rateTiers: tiers,
        joinDate: '2020-01-01',
        startYear: 2026,
        endYear: 2026,
        initialSavingsCutOffDate: '2026-11-13'
      });

      // Saldo Awal Simpanan tidak pernah dihapus atau dipecah
      expect(deletedIds).not.toContain('tx-opening-utuh');
      expect(deletedIds).toContain('tx-new-post');
      // Hanya setoran baru Rp 200.000 pasca cut-off yang didistribusikan ke 2026-11
      expect(res.matchedKeys).toEqual(['2026-11']);
      expect(insertedRows).toHaveLength(1);
      expect(insertedRows[0].amount).toBe(200000);
      expect(insertedRows[0].for_year).toBe(2026);
      expect(insertedRows[0].for_month).toBe(11);
    });

    it('generateMemberTimeline starts directly at cut-off period for Taufik Santoso (10 Okt 2026) without pre-cut-off months', () => {
      const timeline = generateMemberTimeline('2026-10-10', '2025-12-01', 2026);
      expect(timeline).toEqual([
        { year: 2026, month: 10, label: 'Okt-26', key: '2026-10' },
        { year: 2026, month: 11, label: 'Nov-26', key: '2026-11' },
        { year: 2026, month: 12, label: 'Des-26', key: '2026-12' }
      ]);
      expect(timeline.some(m => m.key === '2025-12' || m.key === '2026-09')).toBe(false);
    });

    it('generateMemberTimeline falls back to joinDate when effectiveDate is null', () => {
      const timeline = generateMemberTimeline(null, '2025-11-15', 2026);
      expect(timeline[0]).toEqual({ year: 2025, month: 11, label: 'Nov-25', key: '2025-11' });
      expect(timeline).toHaveLength(14); // Nov-25, Des-25 + 12 bulan 2026
    });
  });

  describe('Two-way Cash Flow Synchronization (Matrix Check, Uncheck & Backfill)', () => {
    it('saveMonthDepositWithEvidence flags Setoran Simpanan cash_flow recording for Jan-26, Feb-26, and Mar-26 matrix check deposits and skips opening balance descriptions', async () => {
      const transactionRequests: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          transactionRequests.push(body);
          return {
            transaction: {
              id: `tx-${body.for_year}-${body.for_month}`,
              ...body,
              created_at: '2026-11-19T08:30:00.000Z'
            }
          };
        }
        return {};
      });

      // 1. Mar 2026 matrix check deposit flags record_cash_flow: true
      await saveMonthDepositWithEvidence({
        memberDepositId: 'md-bagus-wajib',
        year: 2026,
        month: 3,
        amount: 200000,
        referenceNo: 'KW-2026/03/00050543',
        paymentMethod: 'tunai',
        memberNrp: '00050543',
        memberName: 'BAGUS BUDI PRASETYO',
        depositTypeName: 'Simpanan Wajib'
      });

      // 2. Jan 2026 matrix check deposit ALSO flags record_cash_flow: true even when cut-off defaults to 2026-03-01
      await saveMonthDepositWithEvidence({
        memberDepositId: 'md-bagus-wajib',
        year: 2026,
        month: 1,
        amount: 200000,
        referenceNo: 'KW-2026/01/00050543',
        paymentMethod: 'tunai',
        memberNrp: '00050543',
        memberName: 'BAGUS BUDI PRASETYO',
        depositTypeName: 'Simpanan Wajib'
      });

      // 3. Feb 2026 matrix check deposit ALSO flags record_cash_flow: true
      await saveMonthDepositWithEvidence({
        memberDepositId: 'md-bagus-wajib',
        year: 2026,
        month: 2,
        amount: 200000,
        referenceNo: 'KW-2026/02/00050543',
        paymentMethod: 'tunai',
        memberNrp: '00050543',
        memberName: 'BAGUS BUDI PRASETYO',
        depositTypeName: 'Simpanan Wajib'
      });

      // 4. Opening / cut-off description must NOT flag record_cash_flow: true
      await saveMonthDepositWithEvidence({
        memberDepositId: 'md-bagus-wajib',
        year: 2026,
        month: 2,
        amount: 3200000,
        description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
        memberNrp: '00050543',
        memberName: 'BAGUS BUDI PRASETYO',
        depositTypeName: 'Simpanan Wajib'
      });

      expect(transactionRequests).toHaveLength(4);
      const cashFlowEnabled = transactionRequests.filter((r) => r.record_cash_flow === true);
      expect(cashFlowEnabled).toHaveLength(3);
      expect(cashFlowEnabled[0]).toMatchObject({
        category: 'Setoran Simpanan',
        amount: 200000,
        for_year: 2026,
        for_month: 3,
        record_cash_flow: true,
        cash_flow_description:
          'Setoran Simpanan Wajib [Mar 2026] — 00050543 - BAGUS BUDI PRASETYO (KW-2026/03/00050543)'
      });
      expect(cashFlowEnabled[1]).toMatchObject({
        category: 'Setoran Simpanan',
        amount: 200000,
        for_year: 2026,
        for_month: 1,
        record_cash_flow: true,
        cash_flow_description:
          'Setoran Simpanan Wajib [Jan 2026] — 00050543 - BAGUS BUDI PRASETYO (KW-2026/01/00050543)'
      });
      expect(cashFlowEnabled[2]).toMatchObject({
        category: 'Setoran Simpanan',
        amount: 200000,
        for_year: 2026,
        for_month: 2,
        record_cash_flow: true,
        cash_flow_description:
          'Setoran Simpanan Wajib [Feb 2026] — 00050543 - BAGUS BUDI PRASETYO (KW-2026/02/00050543)'
      });
      expect(transactionRequests[3].record_cash_flow).toBe(false);
    });

    it('saveMonthDepositWithEvidence throws explicit error instead of swallowing when API cash_flow recording fails', async () => {
      vi.mocked(apiFetch).mockRejectedValue(
        new ApiError(500, 'Gagal mencatat ke Arus Kas: RLS violation on cash_flow')
      );

      await expect(
        saveMonthDepositWithEvidence({
          memberDepositId: 'md-bagus-wajib',
          year: 2026,
          month: 1,
          amount: 200000,
          referenceNo: 'KW-2026/01/00050543',
          paymentMethod: 'tunai',
          memberNrp: '00050543',
          memberName: 'BAGUS BUDI PRASETYO',
          depositTypeName: 'Simpanan Wajib'
        })
      ).rejects.toThrow('Gagal mencatat ke Arus Kas: RLS violation on cash_flow');
    });

    it('cancelMonthDepositWithReason dispatches DELETE /api/deposits/transactions with cancellation metadata when unchecking an active month', async () => {
      let deletePayload: any = null;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'DELETE') {
          deletePayload = JSON.parse(options.body);
          return { success: true, cancelledCount: 1, reversedAmount: 200000 };
        }
        return {};
      });

      const res = await cancelMonthDepositWithReason(
        'md-donny-wajib',
        2026,
        11,
        'Salah input bulan',
        {
          memberNrp: '00060019',
          memberName: 'DONNY ILHAM PAMBUDI',
          depositTypeName: 'Simpanan Wajib',
          adminName: 'Admin Keuangan'
        }
      );

      expect(res).toEqual({ success: true, cancelledCount: 1, reversedAmount: 200000 });
      expect(deletePayload).toMatchObject({
        member_deposit_id: 'md-donny-wajib',
        for_year: 2026,
        for_month: 11,
        notes: 'Salah input bulan',
        member_nrp: '00060019',
        member_name: 'DONNY ILHAM PAMBUDI',
        deposit_type_name: 'Simpanan Wajib',
        admin_name: 'Admin Keuangan'
      });
    });

    it('cancelMonthDepositWithReason returns empty cancellation when API reports 404 (already deleted or protected)', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(404, 'Not found'));

      const res = await cancelMonthDepositWithReason(
        'md-donny-wajib',
        2026,
        2,
        'Koreksi periode pra cut-off',
        {
          memberNrp: '00060019',
          memberName: 'DONNY ILHAM PAMBUDI',
          depositTypeName: 'Simpanan Wajib'
        }
      );

      expect(res).toEqual({ success: true, cancelledCount: 0, reversedAmount: 0 });
    });

    it('re-exports syncMatrixDepositsToCashFlow delegating to cashFlowAuditService', async () => {
      vi.mocked(cashFlowAuditService.syncMatrixDepositsToCashFlow).mockResolvedValueOnce({
        syncedCount: 3,
        skippedCount: 0
      });

      const result = await syncMatrixDepositsToCashFlow();

      expect(cashFlowAuditService.syncMatrixDepositsToCashFlow).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ syncedCount: 3, skippedCount: 0 });
    });
  });

  describe('Opening Balance Cut-Off & Withdrawal Protection (DONNY ILHAM PAMBUDI Regression)', () => {
    it('isProtectedSavingsTransaction protects Saldo Awal Cut-Off (2026-02), for_month null, pre-cutoff, and withdrawals', () => {
      const cutoff = '2026-03-01';

      // Saldo Awal Cut-Off (s/d Feb 2026) tersimpan pada for_year=2026, for_month=2
      expect(
        isProtectedSavingsTransaction(
          {
            transaction_type: 'deposit',
            description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
            for_year: 2026,
            for_month: 2
          },
          cutoff
        )
      ).toBe(true);

      // Penampung for_month NULL
      expect(
        isProtectedSavingsTransaction(
          {
            transaction_type: 'deposit',
            description: 'Saldo Awal Simpanan',
            for_year: null,
            for_month: null
          },
          cutoff
        )
      ).toBe(true);

      // Pencairan Massal Lebaran (withdrawal)
      expect(
        isProtectedSavingsTransaction(
          {
            transaction_type: 'withdrawal',
            description: 'Pencairan Massal Simpanan Lebaran - Pencairan THR Idul Fitri 2026',
            for_year: null,
            for_month: null
          },
          cutoff
        )
      ).toBe(true);

      // Setoran rutin pasca cut-off (Mar-26 s/d Nov-26) tidak dilindungi (boleh di-toggle)
      expect(
        isProtectedSavingsTransaction(
          {
            transaction_type: 'deposit',
            description: 'Setoran Matriks WAJIB Mar 2026',
            for_year: 2026,
            for_month: 3
          },
          cutoff
        )
      ).toBe(false);
    });

    it('saveMonthDepositWithEvidence delegates replace_period: true to POST /api/deposits/transactions without client-side deletion of protected rows', async () => {
      let postedBody: any = null;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'POST') {
          postedBody = JSON.parse(options.body);
          return { transaction: { id: 'tx-inserted-1', ...postedBody } };
        }
        return {};
      });

      const res = await saveMonthDepositWithEvidence({
        memberDepositId: 'md-donny-wajib',
        year: 2026,
        month: 2,
        amount: 200000
      });

      expect(res.success).toBe(true);
      expect(res.data?.id).toBe('tx-inserted-1');
      expect(postedBody?.replace_period).toBe(true);
      expect(postedBody?.for_year).toBe(2026);
      expect(postedBody?.for_month).toBe(2);
    });

    it('cancelMonthDepositWithReason returns cancelledCount 0 when backend skips protected Saldo Awal Cut-Off or withdrawal rows', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'DELETE') {
          return { success: true, cancelledCount: 0, reversedAmount: 0 };
        }
        return {};
      });

      const res = await cancelMonthDepositWithReason(
        'md-donny-wajib',
        2026,
        2,
        'Uji proteksi saldo awal'
      );

      expect(res).toEqual({ success: true, cancelledCount: 0, reversedAmount: 0 });
    });
  });

  describe('Engine 2 JSON Idempotency & Cache Invalidation', () => {
    it('bulkCheckAllUpToCurrentMonth skips already-paid Engine 2 monthly_summary_json months idempotently and invalidates member_deposits cache on write', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      const importCalls: any[] = [];
      const now = new Date();
      const curY = now.getFullYear();
      const curM = now.getMonth() + 1;
      const curKey = `${curY}-${String(curM).padStart(2, '0')}`;
      const prevM = curM === 1 ? 12 : curM - 1;
      const prevY = curM === 1 ? curY - 1 : curY;
      const prevKey = `${prevY}-${String(prevM).padStart(2, '0')}`;
      const joinDateIso = `${prevY}-${String(prevM).padStart(2, '0')}-01`;

      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url.startsWith('/api/members')) {
          return {
            members: [
              { id: 'mem-e2', nrp: '201', nama: 'Anggota Engine 2', created_at: joinDateIso, status: 'aktif', membership_status: 'ACTIVE' },
            ],
          };
        }
        if (url === '/api/deposits/types') {
          return {
            types: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 200000, can_be_withdrawn: false, is_active: true }],
          };
        }
        if (url === '/api/deposits?view=accounts&scope=active') {
          return {
            accounts: [
              {
                id: 'md-e2',
                member_id: 'mem-e2',
                deposit_type_id: 'dt-wajib',
                balance: 200000,
                total_in_all_time: 200000,
                monthly_summary_json: JSON.stringify({
                  [prevKey]: { in: 200000, out: 0, end_bal: 200000, paid: true, refs: ['KS-PREV'] },
                }),
              },
            ],
          };
        }
        if (url.startsWith('/api/system-settings')) {
          return { key: 'initial_savings_effective_date', value: joinDateIso };
        }
        if (url.startsWith('/api/deposits/rates')) {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits/import' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          importCalls.push(body);
          return { success: true };
        }
        return {};
      });

      const res = await bulkCheckAllUpToCurrentMonth('WAJIB');
      expect(res.totalSuccess).toBe(1);
      expect(importCalls).toHaveLength(1);
      // prevKey is already paid in monthly_summary_json, so ONLY curKey is inserted!
      expect(importCalls[0].rows.map((r: any) => `${r.for_year}-${String(r.for_month).padStart(2, '0')}`)).toEqual([curKey]);
      expect(invalidateSpy).toHaveBeenCalledWith('member_deposits');
    });

    it('reconcileSingleMemberDeposit skips already-paid Engine 2 months when deposit_transactions is empty', async () => {
      const importCalls: any[] = [];
      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url.startsWith('/api/system-settings')) {
          return { key: 'initial_savings_effective_date', value: '2026-03-01' };
        }
        if (url === '/api/deposits/import' && options?.method === 'POST') {
          importCalls.push(JSON.parse(options.body));
          return { success: true };
        }
        return {};
      });

      const res = await reconcileSingleMemberDeposit('mem-e2', 'WAJIB', {
        joinDate: '2026-03-01',
        startYear: 2026,
        endYear: 2026,
        initialSavingsCutOffDate: '2026-03-01',
        depTypes: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
        rateTiers: [
          { id: 't-1', deposit_type_code: 'WAJIB', start_year: 2025, start_month: 1, end_year: null, end_month: null, monthly_rate: 200000 },
        ],
        memberDeposits: [
          {
            id: 'md-e2-wajib',
            member_id: 'mem-e2',
            deposit_type_id: 'dt-wajib',
            balance: 400000,
            total_in_all_time: 400000,
            monthly_summary_json: JSON.stringify({
              '2026-03': { in: 200000, out: 0, end_bal: 200000, paid: true },
              '2026-04': { in: 200000, out: 0, end_bal: 400000, paid: true },
            }),
            deposit_transactions: [],
          },
        ],
      });

      expect(res.success).toBe(true);
      expect(res.matchedKeys).toEqual(['2026-03', '2026-04']);
      expect(res.insertedCount).toBe(0);
      expect(importCalls).toHaveLength(0);
    });

    it('saveMonthDepositWithEvidence and cancelMonthDepositWithReason invalidate member_deposits cache', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: any) => {
        if (url === '/api/deposits/transactions' && options?.method === 'POST') {
          return { success: true, transaction: { id: 'tx-1' } };
        }
        if (url === '/api/deposits/transactions' && options?.method === 'DELETE') {
          return { success: true, cancelledCount: 1, reversedAmount: 200000 };
        }
        return {};
      });

      await saveMonthDepositWithEvidence({
        memberDepositId: 'md-1',
        year: 2026,
        month: 10,
        amount: 200000,
      });
      await cancelMonthDepositWithReason('md-1', 2026, 10, 'Cancel pembayaran salah input');

      expect(invalidateSpy).toHaveBeenCalledWith('member_deposits');
      expect(invalidateSpy).toHaveBeenCalledTimes(2);
    });
  });
});
