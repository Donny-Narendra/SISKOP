import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

import { apiFetch } from '../lib/apiClient';
import { clearAllMasterSyncCache } from '../utils/masterSyncCache';
import {
  importMembersChunked,
  fetchAllAnggotaPaged,
  getAnggota,
  getSyncedMembers,
  getSyncedActiveMembers,
  getDepositTypes,
  getCommitmentStats,
  catatRestockFaktur,
  getPengelolaList,
  getUserRestrictions,
  insertPengelola,
  updatePengelola,
  getLoanTypes,
  addLoanType,
  updateLoanType,
  deleteLoanType,
  ajukanPinjaman,
  getPendingPinjaman,
  updateStatusPinjaman,
  getPinjamanById,
  getLoans,
  addLoanInstallment,
  getMonthlyLoanCommitments,
} from './koperasiService';
import { clearTierCache } from './savingsRateService';

describe('koperasiService - Cloudflare D1 API Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTierCache();
  });

  describe('fetchAllAnggotaPaged & getAnggota', () => {
    it('harus memuat seluruh anggota (>1.000 anggota) tanpa terpotong dari /api/members', async () => {
      const members = Array.from({ length: 1250 }, (_, i) => ({
        id: `member-${i + 1}`,
        nrp: `NRP-${i + 1}`,
        nama: `Anggota ${i + 1}`,
      }));

      vi.mocked(apiFetch).mockResolvedValueOnce({ members });

      const allMembers = await fetchAllAnggotaPaged();
      expect(apiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(allMembers).toHaveLength(1250);
      expect(allMembers[0].nrp).toBe('NRP-1');
      expect(allMembers[1249].nrp).toBe('NRP-1250');
    });

    it('getAnggota harus mendelegasikan ke fetchAllAnggotaPaged', async () => {
      const dummyData = [{ id: 'm-1', nrp: '101', nama: 'Test' }];
      vi.mocked(apiFetch).mockResolvedValueOnce({ members: dummyData });

      const result = await getAnggota();
      expect(apiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(result).toEqual(dummyData);
    });

    it('getSyncedMembers & getSyncedActiveMembers dari facade koperasiService harus menggunakan cache anggota terpadu dan memfilter aktif di memori', async () => {
      await clearAllMasterSyncCache();
      try {
        const fetchMock = vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              versions: { anggota: 1 },
              updatedAt: { anggota: '2026-12-12T00:00:00Z' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
        vi.stubGlobal('fetch', fetchMock);

        const dataset = [
          {
            id: 'm-aktif',
            nomor_referensi: '001',
            nrp: '111',
            nama: 'Anggota Aktif',
            satker: 'PITU',
            status: 'aktif',
            membership_status: 'ACTIVE',
          },
          {
            id: 'm-resigned',
            nomor_referensi: '002',
            nrp: '222',
            nama: 'Anggota Keluar',
            satker: 'PITU',
            status: 'nonaktif',
            membership_status: 'RESIGNED',
          },
        ];

        vi.mocked(apiFetch).mockResolvedValueOnce({ members: dataset });

        const all = await getSyncedMembers();
        const active = await getSyncedActiveMembers();

        expect(all).toEqual(dataset);
        expect(active).toEqual([dataset[0]]);
        expect(apiFetch).toHaveBeenCalledTimes(1);
        expect(apiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        await clearAllMasterSyncCache();
        vi.unstubAllGlobals();
      }
    });

    it('importMembersChunked harus menangani array input kosong dengan anggun', async () => {
      const result = await importMembersChunked([]);
      expect(result).toEqual({
        totalProcessed: 0,
        successCount: 0,
        failedCount: 0,
        errors: [],
      });
    });
  });

  describe('getDepositTypes', () => {
    it('harus memperkaya jenis simpanan dengan effective_amount dari tarif bertingkat aktif', async () => {
      const mockDepositTypes = [
        { id: 'dt-1', code: 'SW', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 50000, can_be_withdrawn: false, is_active: true },
        { id: 'dt-2', code: 'SB', name: 'Simpanan Belanja', frequency_type: 'monthly', default_amount: 25000, can_be_withdrawn: true, is_active: true },
        { id: 'dt-3', code: 'SP', name: 'Simpanan Pokok', frequency_type: 'one_time', default_amount: 100000, can_be_withdrawn: false, is_active: true },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: mockDepositTypes };
        }
        if (url === '/api/deposits/rates?scope=tiers') {
          return {
            tiers: [
              { id: 't-1', deposit_type_code: 'WAJIB', start_year: 2025, start_month: 1, end_year: null, end_month: null, monthly_rate: 210000 },
              { id: 't-2', deposit_type_code: 'BELANJA', start_year: 2025, start_month: 1, end_year: null, end_month: null, monthly_rate: 45000 },
            ],
          };
        }
        return {};
      });

      const types = await getDepositTypes();
      expect(types).toHaveLength(3);

      const sw = types.find((t) => t.code === 'SW');
      expect(sw?.default_amount).toBe(50000);
      expect(sw?.effective_amount).toBe(210000);

      const sb = types.find((t) => t.code === 'SB');
      expect(sb?.default_amount).toBe(25000);
      expect(sb?.effective_amount).toBe(45000);

      const sp = types.find((t) => t.code === 'SP');
      expect(sp?.default_amount).toBe(100000);
      expect(sp?.effective_amount).toBe(100000);
    });

    it('harus memperkaya Simpanan Pokok dengan effective_amount dari tarif bertingkat POKOK yang aktif', async () => {
      const mockDepositTypes = [
        { id: 'dt-3', code: 'SP', name: 'Simpanan Pokok', frequency_type: 'one_time', default_amount: 100000, can_be_withdrawn: false, is_active: true },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: mockDepositTypes };
        }
        if (url === '/api/deposits/rates?scope=tiers') {
          return {
            tiers: [
              { id: 't-pokok', deposit_type_code: 'POKOK', start_year: 2025, start_month: 1, end_year: null, end_month: null, monthly_rate: 150000 },
            ],
          };
        }
        return {};
      });

      const types = await getDepositTypes();
      expect(types).toHaveLength(1);

      const sp = types.find((t) => t.code === 'SP');
      expect(sp?.default_amount).toBe(100000);
      expect(sp?.effective_amount).toBe(150000);
    });

    it('harus fallback ke default_amount jika query /api/deposits/rates gagal', async () => {
      const mockDepositTypes = [
        { id: 'dt-1', code: 'SW', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 50000, can_be_withdrawn: false, is_active: true },
      ];

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: mockDepositTypes };
        }
        if (url === '/api/deposits/rates?scope=tiers') {
          throw new Error('DB Error');
        }
        return {};
      });

      const types = await getDepositTypes();
      expect(types).toHaveLength(1);
      expect(types[0].effective_amount).toBeGreaterThan(0);
    });
  });

  describe('catatRestockFaktur - D1 Atomic Stock Movement', () => {
    it('harus memvalidasi nomor faktur dan item produk sebelum mengeksekusi', async () => {
      await expect(
        catatRestockFaktur({
          noFaktur: '   ',
          tanggal: '2026-11-11',
          items: [{ produkId: 'p1', qty: 10, hargaBeli: 5000 }],
        })
      ).rejects.toThrow('Nomor Faktur (noFaktur) harus diisi');

      await expect(
        catatRestockFaktur({
          noFaktur: 'FAKTUR-001',
          tanggal: '2026-11-11',
          items: [],
        })
      ).rejects.toThrow('Faktur pembelian harus memiliki minimal satu item produk.');
    });

    it('harus memanggil POST /api/products/stock-movements untuk mencatat restock faktur', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        purchase_id: 'purchase-uuid-123',
        invoice_number: 'FAKTUR-RESTOCK-99',
        total_cost: 150000,
      });

      const result = await catatRestockFaktur({
        noFaktur: 'FAKTUR-RESTOCK-99',
        tanggal: '2026-11-11',
        items: [{ produkId: 'prod-1', qty: 10, hargaBeli: 15000 }],
      });

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/products/stock-movements',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"invoice_number":"FAKTUR-RESTOCK-99"'),
        })
      );
      expect(result.id).toBe('purchase-uuid-123');
      expect(result.noFaktur).toBe('FAKTUR-RESTOCK-99');
      expect(result.totalNilai).toBe(150000);
    });

    it('harus melempar error jika /api/products/stock-movements mengembalikan error', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Produk dengan ID prod-missing tidak ditemukan'));

      await expect(
        catatRestockFaktur({
          noFaktur: 'FAKTUR-ERR',
          tanggal: '2026-11-11',
          items: [{ produkId: 'prod-missing', qty: 5, hargaBeli: 20000 }],
        })
      ).rejects.toThrow('Produk dengan ID prod-missing tidak ditemukan');
    });
  });

  describe('getCommitmentStats', () => {
    it('mengambil statistik komitmen dari /api/dashboard tanpa batas 1.000 baris', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        commitmentStats: {
          deposit: { lunas: 1050, belum_lunas: 150 },
          loan: { lunas: 2, belum_lunas: 1, active_loans: 3 },
        },
      });

      const stats = await getCommitmentStats(11, 2026);
      expect(apiFetch).toHaveBeenCalledWith('/api/dashboard?year=2026&month=11');
      expect(stats.deposit).toEqual({ lunas: 1050, belum_lunas: 150 });
      expect(stats.loan).toEqual({ lunas: 2, belum_lunas: 1, active_loans: 3 });
    });

    it('mengembalikan nilai nol aman ketika /api/dashboard gagal', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));

      const stats = await getCommitmentStats(11, 2026);
      expect(stats).toEqual({
        deposit: { lunas: 0, belum_lunas: 0 },
        loan: { lunas: 0, belum_lunas: 0, active_loans: 0 },
      });
    });
  });

  describe('Pengelola & User Restrictions (/api/manage-users)', () => {
    it('memetakan getPengelolaList dan getUserRestrictions dari GET /api/manage-users', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        users: [
          {
            id: 'u-1',
            email: 'admin@simkop.test',
            full_name: 'Admin Utama',
            role: 'admin',
            is_active: true,
            can_access_pos: true,
            can_access_opname: true,
            opname_only_login: false,
            created_at: '2026-01-01T00:00:00Z',
            restrictions: [],
          },
          {
            id: 'u-2',
            email: 'op@simkop.test',
            full_name: 'Operator Kasir',
            role: 'operator',
            is_active: true,
            can_access_pos: true,
            can_access_opname: false,
            opname_only_login: false,
            created_at: '2026-02-01T00:00:00Z',
            restrictions: ['audit_logs', 'system_reset'],
          },
        ],
      });

      const list = await getPengelolaList(10, 0);
      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', { method: 'GET' });
      expect(list.count).toBe(2);
      expect(list.data[0].nama).toBe('Operator Kasir');
      expect(list.data[1].nama).toBe('Admin Utama');

      const restrictions = await getUserRestrictions('u-2');
      expect(restrictions).toEqual([
        { user_id: 'u-2', feature_key: 'audit_logs', is_allowed: false },
        { user_id: 'u-2', feature_key: 'system_reset', is_allowed: false },
      ]);
    });

    it('insertPengelola dan updatePengelola memetakan full_name <-> nama ke POST/PUT /api/manage-users', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        user: {
          id: 'u-new',
          email: 'staf@simkop.test',
          full_name: 'Staf Baru',
          role: 'operator',
        },
      });

      const created = await insertPengelola({
        nama: 'Staf Baru',
        email: 'staf@simkop.test',
        password: 'Password#1',
        role: 'operator',
      });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/manage-users',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"full_name":"Staf Baru"'),
        })
      );
      expect(created.id).toBe('u-new');
      expect(created.nama).toBe('Staf Baru');

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        user: {
          id: 'u-new',
          full_name: 'Staf Senior',
          role: 'admin',
        },
      });

      const updated = await updatePengelola('u-new', { nama: 'Staf Senior', role: 'admin' });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/manage-users',
        expect.objectContaining({
          method: 'PUT',
          body: expect.stringContaining('"userId":"u-new"'),
        })
      );
      expect(updated.nama).toBe('Staf Senior');
      expect(updated.role).toBe('admin');
    });
  });

  describe('Loan Types & Loans Domain (/api/loans*)', () => {
    it('CRUD getLoanTypes, addLoanType, updateLoanType, deleteLoanType mengarah ke /api/loans/products', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        loan_types: [
          { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler', max_duration_months: 24, is_active: true },
        ],
      });
      const types = await getLoanTypes();
      expect(apiFetch).toHaveBeenCalledWith('/api/loans/products', { method: 'GET' });
      expect(types).toHaveLength(1);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        loan_type: { id: 'lt-2', code: 'BRG', name: 'Pembiayaan Barang', max_duration_months: 12, is_active: true },
      });
      const added = await addLoanType({
        code: 'BRG',
        name: 'Pembiayaan Barang',
        max_duration_months: 12,
        is_active: true,
      });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/loans/products',
        expect.objectContaining({ method: 'POST' })
      );
      expect(added.id).toBe('lt-2');

      vi.mocked(apiFetch).mockResolvedValueOnce({
        loan_type: { id: 'lt-2', code: 'BRG', name: 'Pembiayaan Barang Baru', max_duration_months: 18, is_active: true },
      });
      const updated = await updateLoanType('lt-2', { name: 'Pembiayaan Barang Baru', max_duration_months: 18 });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/loans/products',
        expect.objectContaining({ method: 'PUT' })
      );
      expect(updated.name).toBe('Pembiayaan Barang Baru');

      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });
      await deleteLoanType('lt-2');
      expect(apiFetch).toHaveBeenCalledWith('/api/loans/products?id=lt-2', { method: 'DELETE' });
    });

    it('ajukanPinjaman, getPendingPinjaman, updateStatusPinjaman, getPinjamanById, getLoans memanggil endpoint D1 /api/loans*', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/registers/next')) {
          return { code: 'LN2612-0005' };
        }
        if (url === '/api/loans' && init?.method === 'POST') {
          return {
            success: true,
            loan: {
              id: 'loan-new-1',
              loan_number: 'LN2612-0005',
              member_id: 'm-1',
              loan_type_id: 'lt-1',
              principal_amount: 3000000,
              agreed_tenor_months: 6,
              planned_installment_amount: 500000,
              status: 'pending',
            },
          };
        }
        if (url === '/api/loans?status=PENDING') {
          return { loans: [{ id: 'loan-new-1', status: 'pending' }] };
        }
        if (url === '/api/loans/loan-new-1/approve' && init?.method === 'POST') {
          return { success: true, loan: { id: 'loan-new-1', status: 'active' } };
        }
        if (url === '/api/loans/loan-new-1/reject' && init?.method === 'POST') {
          return { success: true, loan: { id: 'loan-new-1', status: 'rejected' } };
        }
        if (url === '/api/loans/loan-new-1') {
          return { loan: { id: 'loan-new-1', loan_number: 'LN2612-0005' } };
        }
        if (url === '/api/loans?member_id=m-1') {
          return { loans: [{ id: 'loan-new-1', member_id: 'm-1' }] };
        }
        return {};
      });

      const submitted = await ajukanPinjaman({
        member_id: 'm-1',
        loan_type_id: 'lt-1',
        principal_amount: 3000000,
        agreed_tenor_months: 6,
        planned_installment_amount: 500000,
      });
      expect(submitted.loan_number).toBe('LN2612-0005');

      const pending = await getPendingPinjaman();
      expect(pending).toHaveLength(1);

      const approved = await updateStatusPinjaman('loan-new-1', 'approved');
      expect(approved.status).toBe('active');

      const rejected = await updateStatusPinjaman('loan-new-1', 'rejected');
      expect(rejected.status).toBe('rejected');

      const detail = await getPinjamanById('loan-new-1');
      expect(detail.loan_number).toBe('LN2612-0005');

      const memberLoans = await getLoans('m-1');
      expect(memberLoans).toHaveLength(1);
    });

    it('addLoanInstallment & getMonthlyLoanCommitments diarahkan ke /api/loans/repayments dan /api/loans?status=ACTIVE', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        repaymentId: 'rep-1',
      });

      const installment = await addLoanInstallment({
        loan_id: 'loan-1',
        amount: 500000,
        payment_date: '2026-11-25',
        notes: 'Cicilan 1',
      });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/loans/repayments',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"loan_id":"loan-1"'),
        })
      );
      expect(installment.id).toBe('rep-1');

      vi.mocked(apiFetch).mockResolvedValueOnce({
        loans: [
          {
            id: 'loan-1',
            member_id: 'm-1',
            principal_amount: 2000000,
            sisa_pinjaman: 1500000,
            monthly_target: 500000,
            transaction_date: '2026-10-01',
          },
        ],
      });

      const commitments = await getMonthlyLoanCommitments({ memberId: 'm-1' });
      expect(apiFetch).toHaveBeenCalledWith('/api/loans?status=ACTIVE&member_id=m-1', { method: 'GET' });
      expect(commitments).toEqual([
        {
          loan_id: 'loan-1',
          member_id: 'm-1',
          commitment_amount: 500000,
          for_month: 10,
          for_year: 2026,
          total_paid: 500000,
          remaining_balance: 1500000,
          status: 'belum_lunas',
        },
      ]);
    });
  });
});
