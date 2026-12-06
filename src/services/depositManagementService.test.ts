import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getDepositTypes,
  addDepositType,
  updateDepositType,
  deleteDepositType,
  getMemberDeposits,
  ensureMandatoryDepositsAndEnroll,
  getMemberDepositBills,
  addDepositTransaction,
  getMonthlyDepositCommitments,
} from './depositManagementService';
import { apiFetch } from '../lib/apiClient';
import { clearTierCache } from './savingsRateService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('depositManagementService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTierCache();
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
  });
});
