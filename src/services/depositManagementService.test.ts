import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getDepositTypes,
  addDepositType,
  updateDepositType,
  deleteDepositType,
  getMemberDeposits,
  getSyncedMemberDeposits,
  getRealtimeMemberDeposits,
  patchMemberDepositsCacheInPlace,
  parseMonthlySummary,
  parseYearlySummary,
  ensureMandatoryDepositsAndEnroll,
  getMemberDepositBills,
  addDepositTransaction,
  getMonthlyDepositCommitments,
} from './depositManagementService';
import {
  getSyncedMemberDeposits as barrelGetSyncedMemberDeposits,
  getRealtimeMemberDeposits as barrelGetRealtimeMemberDeposits,
  type DepositUsageMode,
} from './koperasiService';
import { apiFetch } from '../lib/apiClient';
import { clearTierCache } from './savingsRateService';
import {
  clearAllMasterSyncCache,
  type SyncMetadata,
} from '../utils/masterSyncCache';
import * as masterSyncCache from '../utils/masterSyncCache';
import { getDataOrigin } from '../utils/dataOrigin';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('depositManagementService', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    clearTierCache();
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    await clearAllMasterSyncCache();
    vi.unstubAllGlobals();
  });

  describe('getDepositTypes', () => {
    it('harus memuat deposit_types dan menyinkronkan dengan tarif simpanan bertingkat', async () => {
      const mockTypes = [
        {
          id: 'dt-1',
          code: 'SW',
          name: 'Simpanan Wajib',
          frequency_type: 'monthly',
          default_amount: 50000,
          can_be_withdrawn: false,
          is_active: true,
        },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: mockTypes };
        }
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return {
            tiers: [
              {
                id: 't-wajib',
                deposit_type_code: 'WAJIB',
                start_year: 2025,
                start_month: 1,
                end_year: null,
                end_month: null,
                monthly_rate: 250000,
              },
            ],
            memberRates: [],
          };
        }
        return {};
      });

      const types = await getDepositTypes();
      expect(types).toHaveLength(1);
      expect(types[0].effective_amount).toBe(250000);
      expect(types[0].rate_source).toBe('tier');
    });

    it('harus mengembalikan array kosong jika daftar jenis simpanan kosong', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: [] };
        }
        return { tiers: [], memberRates: [] };
      });

      const types = await getDepositTypes();
      expect(types).toEqual([]);
    });
  });

  describe('CRUD deposit_types', () => {
    it('harus menambahkan jenis simpanan baru', async () => {
      const newType = {
        code: 'ST',
        name: 'Simpanan Khusus',
        frequency_type: 'monthly',
        default_amount: 75000,
        can_be_withdrawn: true,
        is_active: true,
      };
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        type: { id: 'dt-new', ...newType },
      });

      const res = await addDepositType(newType);
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/types', {
        method: 'POST',
        body: JSON.stringify(newType),
      });
      expect(res.id).toBe('dt-new');
      expect(res.code).toBe('ST');
    });

    it('harus mengupdate jenis simpanan', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        type: { id: 'dt-1', name: 'Simpanan Wajib Update' },
      });

      const res = await updateDepositType('dt-1', { name: 'Simpanan Wajib Update' });
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/types', {
        method: 'PUT',
        body: JSON.stringify({ id: 'dt-1', name: 'Simpanan Wajib Update' }),
      });
      expect(res.name).toBe('Simpanan Wajib Update');
    });

    it('harus menghapus jenis simpanan', async () => {
      vi.mocked(apiFetch).mockResolvedValue({ success: true });

      await expect(deleteDepositType('dt-1')).resolves.not.toThrow();
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/types?id=dt-1', {
        method: 'DELETE',
      });
    });
  });

  describe('getMemberDeposits & getMemberDepositBills', () => {
    it('harus memuat rekening simpanan anggota dari /api/deposits?view=accounts', async () => {
      const mockAccounts = [{ id: 'md-1', member_id: 'm-1', deposit_type_id: 'dt-sw' }];
      vi.mocked(apiFetch).mockResolvedValue({ accounts: mockAccounts });

      const accounts = await getMemberDeposits('m-1');
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits?view=accounts&member_id=m-1', {
        method: 'GET',
      });
      expect(accounts).toEqual(mockAccounts);
    });

    it('harus memuat tagihan simpanan anggota dengan benar', async () => {
      const mockTypes = [
        {
          id: 'dt-sw',
          code: 'SW',
          name: 'Simpanan Wajib',
          frequency_type: 'monthly',
          default_amount: 50000,
          can_be_withdrawn: false,
          is_active: true,
        },
      ];
      const mockMemberDeposits = [{ id: 'md-1', member_id: 'm-1', deposit_type_id: 'dt-sw' }];
      const mockTx = [
        { id: 'tx-1', member_deposit_id: 'md-1', amount: 20000, for_month: 11, for_year: 2026 },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: mockTypes };
        }
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return { tiers: [], memberRates: [] };
        }
        if (url.startsWith('/api/deposits/rates?scope=member_lebaran')) {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits?view=all&member_id=m-1') {
          return { accounts: mockMemberDeposits, transactions: mockTx };
        }
        return {};
      });

      await expect(ensureMandatoryDepositsAndEnroll('m-1')).resolves.toBeUndefined();
      const bills = await getMemberDepositBills('m-1', 11, 2026);
      expect(bills).toHaveLength(1);
      expect(bills[0].deposit_name).toBe('Simpanan Wajib');
      expect(bills[0].remaining_balance).toBe(30000); // 50000 - 20000
    });
  });

  describe('addDepositTransaction', () => {
    it('harus mencatat transaksi setoran simpanan melalui /api/deposits/transactions', async () => {
      const mockTx = {
        id: 'tx-new',
        member_deposit_id: 'md-1',
        amount: 50000,
        for_month: 11,
        for_year: 2026,
        transaction_type: 'deposit',
      };
      vi.mocked(apiFetch).mockResolvedValue({ success: true, transaction: mockTx });

      const res = await addDepositTransaction('md-1', 50000, 11, 2026);
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/transactions',
        expect.objectContaining({ method: 'POST' })
      );
      expect(res.id).toBe('tx-new');
      expect(res.amount).toBe(50000);
    });
  });

  describe('getMonthlyDepositCommitments', () => {
    it('harus menghitung komitmen simpanan bulanan dari /api/members, /api/deposits, dan resolver tarif', async () => {
      const mockMembers = [
        {
          id: 'm-1',
          nama: 'Budi',
          nrp: 'NRP-01',
          status: 'aktif',
          membership_status: 'ACTIVE',
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'm-future',
          nama: 'Calon Anggota Des',
          nrp: 'NRP-02',
          status: 'aktif',
          membership_status: 'ACTIVE',
          created_at: '2026-12-01T00:00:00Z',
        },
      ];
      const mockTypes = [
        {
          id: 'dt-sw',
          code: 'SW',
          name: 'Simpanan Wajib',
          frequency_type: 'monthly',
          default_amount: 100000,
          can_be_withdrawn: false,
          is_active: true,
        },
      ];
      const mockAccounts = [{ id: 'md-1', member_id: 'm-1', deposit_type_id: 'dt-sw' }];
      const mockTransactions = [
        {
          id: 'tx-1',
          member_deposit_id: 'md-1',
          member_id: 'm-1',
          deposit_type_id: 'dt-sw',
          amount: 100000,
          for_month: 11,
          for_year: 2026,
          transaction_type: 'deposit',
          description: 'Setoran Rutin Wajib',
        },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/members?status=ACTIVE') {
          return { members: mockMembers, total: mockMembers.length };
        }
        if (url === '/api/deposits?view=all') {
          return { accounts: mockAccounts, transactions: mockTransactions, types: mockTypes };
        }
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return { tiers: [], memberRates: [] };
        }
        if (url.startsWith('/api/deposits/rates?scope=member_lebaran')) {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits/types') {
          return { types: mockTypes };
        }
        return {};
      });

      const commitments = await getMonthlyDepositCommitments(11, 2026);
      expect(commitments).toHaveLength(1);
      expect(commitments[0].member_id).toBe('m-1');
      expect(commitments[0].status).toBe('lunas');
      expect(commitments[0].commitment_amount).toBe(100000);
      expect(commitments[0].remaining_balance).toBe(0);
      expect(commitments[0].anggota?.nama).toBe('Budi');
    });

    it('memprioritaskan monthly_summary_json pada akun Engine 2 dan menjaga kepatuhan BELANJA saat saldo POS habis ke Rp 0', async () => {
      const mockMembers = [
        {
          id: 'm-1',
          nama: 'Budi',
          nrp: 'NRP-01',
          status: 'aktif',
          membership_status: 'ACTIVE',
          created_at: '2026-01-01T00:00:00Z',
        },
      ];
      const mockTypes = [
        {
          id: 'dt-sw',
          code: 'WAJIB',
          name: 'Simpanan Wajib',
          frequency_type: 'monthly',
          default_amount: 100000,
          can_be_withdrawn: false,
          usage_mode: 'TIDAK_DITARIK' as DepositUsageMode,
          is_active: true,
        },
        {
          id: 'dt-sb',
          code: 'BELANJA',
          name: 'Simpanan Belanja',
          frequency_type: 'monthly',
          default_amount: 50000,
          can_be_withdrawn: true,
          usage_mode: 'KHUSUS_BELANJA_POS' as DepositUsageMode,
          is_active: true,
        },
      ];
      const mockAccounts = [
        {
          id: 'md-sw',
          member_id: 'm-1',
          deposit_type_id: 'dt-sw',
          deposit_type_code: 'WAJIB',
          balance: 40000,
          monthly_summary_json: JSON.stringify({
            '2026-11': { in: 40000, out: 0, end_bal: 40000, paid: false },
          }),
        },
        {
          id: 'md-sb',
          member_id: 'm-1',
          deposit_type_id: 'dt-sb',
          deposit_type_code: 'BELANJA',
          balance: 0,
          monthly_summary_json: JSON.stringify({
            '2026-11': { in: 50000, out: 50000, end_bal: 0, paid: true },
          }),
        },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/members?status=ACTIVE') {
          return { members: mockMembers, total: mockMembers.length };
        }
        if (url === '/api/deposits?view=all') {
          return { accounts: mockAccounts, transactions: [], types: mockTypes };
        }
        if (url.startsWith('/api/deposits/rates')) {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits/types') {
          return { types: mockTypes };
        }
        return {};
      });

      const commitments = await getMonthlyDepositCommitments(11, 2026);
      const wajib = commitments.find((c) => c.deposit_type_id === 'dt-sw');
      const belanja = commitments.find((c) => c.deposit_type_id === 'dt-sb');

      expect(wajib).toMatchObject({
        total_paid: 40000,
        remaining_balance: 60000,
        status: 'belum_lunas',
      });
      expect(belanja).toMatchObject({
        total_paid: 50000,
        remaining_balance: 0,
        status: 'lunas',
      });
    });
  });

  describe('Engine 2 Sync Cache, Realtime & Summary Helpers', () => {
    beforeEach(async () => {
      await clearAllMasterSyncCache();
    });

    afterEach(async () => {
      await clearAllMasterSyncCache();
      vi.unstubAllGlobals();
    });

    it('getSyncedMemberDeposits memakai loadSyncedMasterData("member_deposits") dan ter-invalidate setelah addDepositTransaction', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(() =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                versions: { member_deposits: 2 },
                updatedAt: { member_deposits: '2026-12-13T00:00:00Z' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          )
        )
      );

      const mockAccounts = [
        {
          id: 'md-1',
          member_id: 'm-1',
          deposit_type_id: 'dt-sw',
          deposit_type_code: 'WAJIB',
          balance: 100000,
          status: 'ACTIVE',
        },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url === '/api/deposits?view=accounts&scope=active') {
          return { accounts: mockAccounts };
        }
        if (url === '/api/deposits/transactions' && opts?.method === 'POST') {
          return {
            success: true,
            transaction: { id: 'tx-1', member_deposit_id: 'md-1', amount: 50000, transaction_type: 'deposit' },
          };
        }
        return {};
      });

      const metaList: SyncMetadata[] = [];
      const first = await getSyncedMemberDeposits({ onSyncMeta: (m) => metaList.push(m) });
      expect(first).toEqual(mockAccounts);
      expect(metaList[0]).toMatchObject({ version: 2, source: 'network' });

      const second = await barrelGetSyncedMemberDeposits({ onSyncMeta: (m) => metaList.push(m) });
      expect(second).toEqual(mockAccounts);
      expect(metaList[1]).toMatchObject({ version: 2, source: 'cache' });
      expect(
        vi.mocked(apiFetch).mock.calls.filter(([u]) => u === '/api/deposits?view=accounts&scope=active')
      ).toHaveLength(1);

      await addDepositTransaction('md-1', 50000, 11, 2026);

      await getSyncedMemberDeposits({ onSyncMeta: (m) => metaList.push(m) });
      expect(metaList[2]).toMatchObject({ version: 2, source: 'network' });
      expect(
        vi.mocked(apiFetch).mock.calls.filter(([u]) => u === '/api/deposits?view=accounts&scope=active')
      ).toHaveLength(2);
    });

    it('getRealtimeMemberDeposits memanggil endpoint view=accounts&realtime=1 (0 deposit_transactions read) dan mengambil types dari cache tersinkronisasi', async () => {
      const accountPayload = {
        accounts: [{ id: 'md-1', member_id: 'm-9', deposit_type_id: 'dt-sw', balance: 250000 }],
      };
      const typesPayload = {
        types: [{ id: 'dt-sw', code: 'WAJIB', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 50000, can_be_withdrawn: false, usage_mode: 'TIDAK_DITARIK', is_active: true }],
      };
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits?view=accounts&member_id=m-9&realtime=1') return accountPayload;
        if (url === '/api/deposits/types') return typesPayload;
        return {};
      });

      const res = await barrelGetRealtimeMemberDeposits('m-9');
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits?view=accounts&member_id=m-9&realtime=1', {
        method: 'GET',
      });
      expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('view=all'), expect.anything());
      expect(res.accounts).toEqual(accountPayload.accounts);
      expect(res.transactions).toEqual([]);
      expect(res.types).toHaveLength(1);
    });

    it('getRealtimeMemberDeposits("m-1") memanggil endpoint view=accounts&member_id=m-1&realtime=1', async () => {
      const accountPayload = { accounts: [{ id: 'md-m1', member_id: 'm-1', balance: 120000 }] };
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits?view=accounts&member_id=m-1&realtime=1') return accountPayload;
        if (url === '/api/deposits/types') return { types: [] };
        return {};
      });

      const res = await getRealtimeMemberDeposits('m-1');
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits?view=accounts&member_id=m-1&realtime=1', {
        method: 'GET',
      });
      expect(res).toEqual({ accounts: accountPayload.accounts, transactions: [], types: [] });
    });

    it('usage_mode round-trip pada getDepositTypes & addDepositType mempertahankan usage_mode dan menginvalidasi cache deposit_types', async () => {
      let serverVersion = 1;
      const serverTypes = [
        {
          id: 'dt-sw',
          code: 'WAJIB',
          name: 'Simpanan Wajib',
          frequency_type: 'monthly',
          default_amount: 200000,
          can_be_withdrawn: false,
          usage_mode: 'TIDAK_DITARIK' as DepositUsageMode,
          is_active: true,
        },
        {
          id: 'dt-sb',
          code: 'BELANJA',
          name: 'Simpanan Belanja',
          frequency_type: 'monthly',
          default_amount: 50000,
          can_be_withdrawn: false,
          is_active: true,
        },
        {
          id: 'dt-sl',
          code: 'LEBARAN',
          name: 'Simpanan Lebaran',
          frequency_type: 'monthly',
          default_amount: 100000,
          can_be_withdrawn: true,
          usage_mode: 'PENCAIRAN_MASSAL' as DepositUsageMode,
          is_active: true,
        },
      ];

      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(() =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                versions: { deposit_types: serverVersion, savings_rate_tiers: 1 },
                updatedAt: { deposit_types: '2026-12-13T00:00:00Z' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          )
        )
      );

      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url === '/api/deposits/types' && (!opts?.method || opts.method === 'GET')) {
          return { types: [...serverTypes] };
        }
        if (url === '/api/deposits/types' && opts?.method === 'POST') {
          const parsed = JSON.parse(String(opts.body));
          const created = { id: 'dt-voucher', ...parsed };
          serverTypes.push(created);
          serverVersion += 1;
          return { success: true, type: created };
        }
        if (url.startsWith('/api/deposits/rates')) {
          return { tiers: [], memberRates: [] };
        }
        return {};
      });

      const initialTypes = await getDepositTypes();
      expect(initialTypes.find((t) => t.code === 'WAJIB')?.usage_mode).toBe('TIDAK_DITARIK');
      expect(initialTypes.find((t) => t.code === 'BELANJA')?.usage_mode).toBe('KHUSUS_BELANJA_POS');
      expect(initialTypes.find((t) => t.code === 'LEBARAN')?.usage_mode).toBe('PENCAIRAN_MASSAL');

      const created = await addDepositType({
        code: 'VOUCHER_POS',
        name: 'Simpanan Voucher Toko',
        frequency_type: 'monthly',
        default_amount: 75000,
        can_be_withdrawn: false,
        usage_mode: 'KHUSUS_BELANJA_POS',
        is_active: true,
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/types', {
        method: 'POST',
        body: JSON.stringify({
          code: 'VOUCHER_POS',
          name: 'Simpanan Voucher Toko',
          frequency_type: 'monthly',
          default_amount: 75000,
          can_be_withdrawn: false,
          usage_mode: 'KHUSUS_BELANJA_POS',
          is_active: true,
        }),
      });
      expect(created.usage_mode).toBe('KHUSUS_BELANJA_POS');

      const refreshedTypes = await getDepositTypes();
      expect(refreshedTypes.find((t) => t.code === 'VOUCHER_POS')?.usage_mode).toBe(
        'KHUSUS_BELANJA_POS'
      );
    });

    it('parseMonthlySummary, parseYearlySummary, dan getMemberDepositBills membaca Engine 2 JSON dengan benar', async () => {
      expect(
        parseMonthlySummary('{"2026-11":{"in":50000,"out":50000,"end_bal":0,"paid":true}}')
      ).toEqual({
        '2026-11': { in: 50000, out: 50000, end_bal: 0, paid: true },
      });
      expect(
        parseYearlySummary({ '2026': { in: 50000, out: 50000, end_bal: 0, paid_months: 1 } })
      ).toEqual({
        '2026': { in: 50000, out: 50000, end_bal: 0, paid_months: 1 },
      });

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return {
            types: [
              { id: 'dt-sp', code: 'POKOK', name: 'Simpanan Pokok', frequency_type: 'one_time', default_amount: 100000, can_be_withdrawn: false, is_active: true },
              { id: 'dt-sw', code: 'WAJIB', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 50000, can_be_withdrawn: false, is_active: true },
            ],
          };
        }
        if (url.startsWith('/api/deposits/rates')) {
          return { tiers: [], memberRates: [] };
        }
        if (url === '/api/deposits?view=all&member_id=m-1') {
          return {
            accounts: [
              {
                id: 'md-sp',
                member_id: 'm-1',
                deposit_type_id: 'dt-sp',
                total_in_all_time: 100000,
                monthly_summary_json: JSON.stringify({
                  '2026-01': { in: 100000, out: 0, end_bal: 100000, paid: true },
                }),
              },
              {
                id: 'md-sw',
                member_id: 'm-1',
                deposit_type_id: 'dt-sw',
                monthly_summary_json: JSON.stringify({
                  '2026-11': { in: 20000, out: 0, end_bal: 20000, paid: false },
                }),
              },
            ],
            transactions: [],
          };
        }
        return {};
      });

      const bills = await getMemberDepositBills('m-1', 11, 2026);
      expect(bills).toEqual([
        {
          member_deposit_id: 'md-sw',
          deposit_name: 'Simpanan Wajib',
          remaining_balance: 30000,
        },
      ]);
    });

    it('patchMemberDepositsCacheInPlace mem-patch baris berubah secara in-place tanpa invalidateMasterCache dan menandai D1_LIVE hanya pada baris berubah', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ versions: { member_deposits: 10 } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
      );
      vi.mocked(apiFetch).mockResolvedValueOnce({
        accounts: [
          { id: 'md-1', member_id: 'm-1', deposit_type_id: 'dt-sw', balance: 100000 },
          { id: 'md-2', member_id: 'm-2', deposit_type_id: 'dt-sw', balance: 200000 },
        ],
      });

      await getSyncedMemberDeposits();
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      const patchSpy = vi.spyOn(masterSyncCache, 'patchCachedMasterData');
      vi.mocked(apiFetch).mockClear();

      const ok = await patchMemberDepositsCacheInPlace(
        [
          {
            id: 'md-1',
            member_id: 'm-1',
            deposit_type_id: 'dt-sw',
            balance: 250000,
            is_terminated: false,
          } as any,
        ],
        11
      );

      expect(ok).toBe(true);
      expect(patchSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).not.toHaveBeenCalledWith('member_deposits');

      const afterPatch = await getSyncedMemberDeposits();
      expect(apiFetch).not.toHaveBeenCalled();
      const m1 = afterPatch.find((a) => a.id === 'md-1');
      const m2 = afterPatch.find((a) => a.id === 'md-2');
      expect(m1?.balance).toBe(250000);
      expect(getDataOrigin(m1)).toBe('D1_LIVE');
      expect(getDataOrigin(m2)).toBe('INDEXEDDB_CACHE');
    });
  });
});
