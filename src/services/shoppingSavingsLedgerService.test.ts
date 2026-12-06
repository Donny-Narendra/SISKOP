import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getBelanjaDepositTypeIds,
  getShoppingSavingsSummary,
  getMemberShoppingLedger,
  getSaleDetailByInvoice,
  syncOrphanSalesToDepositLedger,
  sanitizeNumber,
  ShoppingLedgerItem
} from './shoppingSavingsLedgerService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn()
}));

describe('shoppingSavingsLedgerService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('sanitizeNumber', () => {
    it('mengubah string atau nilai numerik menjadi number yang valid', () => {
      expect(sanitizeNumber('50000')).toBe(50000);
      expect(sanitizeNumber(12500)).toBe(12500);
      expect(sanitizeNumber(undefined, 0)).toBe(0);
      expect(sanitizeNumber('invalid', 10)).toBe(10);
    });
  });

  describe('getBelanjaDepositTypeIds', () => {
    it('mengidentifikasi kode BELANJA, SB, atau nama belanja dari D1 endpoint', async () => {
      (apiFetch as any).mockResolvedValue({
        depositTypeIds: ['dt-1', 'dt-3']
      });

      const ids = await getBelanjaDepositTypeIds();
      expect(ids).toEqual(['dt-1', 'dt-3']);
      expect(apiFetch).toHaveBeenCalledWith('/api/reports/shopping-savings-ledger?mode=types');
    });

    it('mengembalikan array kosong jika request gagal', async () => {
      (apiFetch as any).mockRejectedValue(new Error('Timeout'));

      const ids = await getBelanjaDepositTypeIds();
      expect(ids).toEqual([]);
    });
  });

  describe('getShoppingSavingsSummary', () => {
    it('menghitung total setoran, penarikan/belanja, sisa saldo, dan jumlah anggota pengguna', async () => {
      (apiFetch as any).mockImplementation((url: string, options?: RequestInit) => {
        if (options?.method === 'POST') {
          return Promise.resolve({ success: true, syncedCount: 0 });
        }
        if (url.startsWith('/api/reports/shopping-savings-ledger')) {
          return Promise.resolve({
            summary: {
              totalDeposit: 300000,
              totalWithdrawal: 85000,
              currentBalance: 215000,
              activeMemberCount: 2,
              totalTransactions: 4
            }
          });
        }
        return Promise.resolve({});
      });

      const summary = await getShoppingSavingsSummary();

      expect(apiFetch).toHaveBeenNthCalledWith(
        1,
        '/api/reports/shopping-savings-ledger',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'sync_orphan_sales' })
        })
      );
      expect(apiFetch).toHaveBeenNthCalledWith(
        2,
        '/api/reports/shopping-savings-ledger?mode=ledger'
      );
      expect(summary.totalDeposit).toBe(300000);
      expect(summary.totalWithdrawal).toBe(85000);
      expect(summary.currentBalance).toBe(215000);
      expect(summary.activeMemberCount).toBe(2);
      expect(summary.totalTransactions).toBe(4);
    });
  });

  describe('getMemberShoppingLedger', () => {
    it('menghitung running balance kronologis dengan tepat untuk setiap mutasi', async () => {
      const mockItems: ShoppingLedgerItem[] = [
        {
          id: 'tx-1',
          member_deposit_id: 'md-1',
          transaction_date: '2026-01-05T08:00:00Z',
          member_id: 'm-1',
          member_name: 'Sertu Budi',
          member_nrp: '12345',
          transaction_type: 'deposit',
          amount: 100000,
          debit: 100000,
          credit: 0,
          running_balance: 100000,
          member_running_balance: 100000,
          reference_no: 'TRX-001',
          description: 'Iuran Simpanan Belanja Jan 2026',
          payment_method: 'potong_gaji',
          cashier_id: 'p-1',
          cashier_name: 'Kasir Maya',
          created_at: '2026-01-05T08:00:00Z',
          is_pos_sale: false
        },
        {
          id: 'tx-2',
          member_deposit_id: 'md-1',
          transaction_date: '2026-01-10T12:30:00Z',
          member_id: 'm-1',
          member_name: 'Sertu Budi',
          member_nrp: '12345',
          transaction_type: 'withdrawal',
          amount: 45000,
          debit: 0,
          credit: 45000,
          running_balance: 55000,
          member_running_balance: 55000,
          reference_no: 'INV-20260110-01',
          description: 'Belanja Toko di Kasir POS (INV-20260110-01)',
          notes: 'Transaksi kasir',
          payment_method: 'potong_simpanan_belanja',
          cashier_id: 'p-1',
          cashier_name: 'Kasir Maya',
          created_at: '2026-01-10T12:30:00Z',
          is_pos_sale: true
        }
      ];

      (apiFetch as any).mockImplementation((_url: string, options?: RequestInit) => {
        if (options?.method === 'POST') {
          return Promise.resolve({ success: true, syncedCount: 0 });
        }
        return Promise.resolve({
          items: mockItems,
          openingBalance: 0,
          totalItems: 2
        });
      });

      const result = await getMemberShoppingLedger();
      expect(result.items).toHaveLength(2);

      // Item 1: Setoran Masuk 100.000
      expect(result.items[0].debit).toBe(100000);
      expect(result.items[0].credit).toBe(0);
      expect(result.items[0].running_balance).toBe(100000);
      expect(result.items[0].member_name).toBe('Sertu Budi');
      expect(result.items[0].is_pos_sale).toBe(false);

      // Item 2: Belanja POS 45.000
      expect(result.items[1].debit).toBe(0);
      expect(result.items[1].credit).toBe(45000);
      expect(result.items[1].running_balance).toBe(55000);
      expect(result.items[1].is_pos_sale).toBe(true);
      expect(result.items[1].cashier_name).toBe('Kasir Maya');
    });

    it('mendukung filter jenis mutasi deposit atau withdrawal serta parameter query lengkap', async () => {
      (apiFetch as any).mockImplementation((url: string, options?: RequestInit) => {
        if (options?.method === 'POST') {
          return Promise.resolve({ success: true, syncedCount: 0 });
        }
        if (url.includes('transaction_type=deposit')) {
          return Promise.resolve({
            items: [
              {
                id: 'tx-1',
                member_deposit_id: 'md-1',
                transaction_date: '2026-01-01',
                member_id: 'm-1',
                member_name: 'Sertu Budi',
                member_nrp: '12345',
                transaction_type: 'deposit',
                amount: 100000,
                debit: 100000,
                credit: 0,
                running_balance: 100000,
                member_running_balance: 100000,
                reference_no: 'SETORAN',
                description: 'Setoran',
                created_at: '2026-01-01',
                is_pos_sale: false
              }
            ],
            openingBalance: 0,
            totalItems: 1
          });
        }
        if (url.includes('transaction_type=withdrawal')) {
          return Promise.resolve({
            items: [
              {
                id: 'tx-2',
                member_deposit_id: 'md-1',
                transaction_date: '2026-01-02',
                member_id: 'm-1',
                member_name: 'Sertu Budi',
                member_nrp: '12345',
                transaction_type: 'withdrawal',
                amount: 40000,
                debit: 0,
                credit: 40000,
                running_balance: 60000,
                member_running_balance: 60000,
                reference_no: 'INV-002',
                description: 'Belanja POS',
                created_at: '2026-01-02',
                is_pos_sale: true
              }
            ],
            openingBalance: 100000,
            totalItems: 1
          });
        }
        return Promise.resolve({ items: [], openingBalance: 0, totalItems: 0 });
      });

      const resDepositOnly = await getMemberShoppingLedger({ transactionType: 'deposit' });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/shopping-savings-ledger?mode=ledger&transaction_type=deposit'
      );
      expect(resDepositOnly.items).toHaveLength(1);
      expect(resDepositOnly.items[0].transaction_type).toBe('deposit');

      const resWithdrawalOnly = await getMemberShoppingLedger({
        memberId: 'm-1',
        startDate: '2026-01-01',
        endDate: '2026-01-31',
        transactionType: 'withdrawal',
        searchQuery: 'Budi'
      });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/shopping-savings-ledger?mode=ledger&member_id=m-1&start_date=2026-01-01&end_date=2026-01-31&transaction_type=withdrawal&search=Budi'
      );
      expect(resWithdrawalOnly.items).toHaveLength(1);
      expect(resWithdrawalOnly.items[0].transaction_type).toBe('withdrawal');
      expect(resWithdrawalOnly.openingBalance).toBe(100000);
    });
  });

  describe('getSaleDetailByInvoice', () => {
    it('mengambil data struk belanja POS dan daftar item barangnya', async () => {
      (apiFetch as any).mockResolvedValue({
        sale: {
          id: 'sale-123',
          sale_number: 'INV-20260110-001',
          created_at: '2026-01-10T12:00:00Z',
          cashier_name: 'Siti Rahma',
          member_name: 'Mayor Dani',
          member_nrp: '998877',
          subtotal: 50000,
          discount: 0,
          total_amount: 50000,
          paid_amount: 50000,
          paid_cash: 0,
          paid_deposit: 50000,
          paid_credit: 0,
          payment_scheme: 'deposit',
          items: [
            {
              id: 'si-1',
              product_id: 'p-1',
              product_name: 'Beras Premium 5kg',
              quantity: 1,
              unit_price: 50000,
              subtotal: 50000
            }
          ]
        }
      });

      const detail = await getSaleDetailByInvoice('INV-20260110-001');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/shopping-savings-ledger?mode=sale_detail&sale_number=INV-20260110-001&sale_id=INV-20260110-001'
      );
      expect(detail).not.toBeNull();
      expect(detail?.sale_number).toBe('INV-20260110-001');
      expect(detail?.member_name).toBe('Mayor Dani');
      expect(detail?.cashier_name).toBe('Siti Rahma');
      expect(detail?.paid_deposit).toBe(50000);
      expect(detail?.items).toHaveLength(1);
      expect(detail?.items[0].product_name).toBe('Beras Premium 5kg');
    });

    it('mengembalikan null jika nomor invoice tidak ditemukan', async () => {
      (apiFetch as any).mockResolvedValue({ sale: null });

      const detail = await getSaleDetailByInvoice('NON-EXISTENT');
      expect(detail).toBeNull();
    });
  });

  describe('syncOrphanSalesToDepositLedger', () => {
    it('mengirim POST action sync_orphan_sales ke /api/reports/shopping-savings-ledger', async () => {
      (apiFetch as any).mockResolvedValue({ success: true, syncedCount: 1 });

      await syncOrphanSalesToDepositLedger();

      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/reports/shopping-savings-ledger', {
        method: 'POST',
        body: JSON.stringify({ action: 'sync_orphan_sales' })
      });
    });

    it('menangani error sinkronisasi dengan aman tanpa melempar exception', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      (apiFetch as any).mockRejectedValue(new Error('Network error'));

      await expect(syncOrphanSalesToDepositLedger()).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it('menampilkan transaksi belanja kasir POS Rp 21.000 dengan nota pembelanjaan di buku besar belanja', async () => {
      (apiFetch as any).mockImplementation((_url: string, options?: RequestInit) => {
        if (options?.method === 'POST') {
          return Promise.resolve({ success: true, syncedCount: 1 });
        }
        return Promise.resolve({
          items: [
            {
              id: 'tx-setoran-1',
              member_deposit_id: 'md-1',
              transaction_date: '2026-11-01T08:00:00Z',
              member_id: 'm-1',
              member_name: 'Sertu Budi',
              member_nrp: '12345',
              transaction_type: 'deposit',
              amount: 7450000,
              debit: 7450000,
              credit: 0,
              running_balance: 7450000,
              member_running_balance: 7450000,
              reference_no: 'SETORAN-01',
              description: 'Setoran Simpanan Belanja',
              created_at: '2026-11-01T08:00:00Z',
              is_pos_sale: false
            },
            {
              id: 'tx-pos-21k',
              member_deposit_id: 'md-1',
              transaction_date: '2026-11-05T09:30:00Z',
              member_id: 'm-1',
              member_name: 'Sertu Budi',
              member_nrp: '12345',
              transaction_type: 'withdrawal',
              amount: 21000,
              debit: 0,
              credit: 21000,
              running_balance: 7450000 - 21000,
              member_running_balance: 7450000 - 21000,
              reference_no: 'INV-20261105-001',
              description: 'Belanja Kasir POS (INV-20261105-001)',
              payment_method: 'potong_simpanan_belanja',
              cashier_id: 'p-1',
              cashier_name: 'Kasir Andi',
              created_at: '2026-11-05T09:30:00Z',
              is_pos_sale: true
            }
          ],
          openingBalance: 0,
          totalItems: 2
        });
      });

      const res = await getMemberShoppingLedger();

      expect(apiFetch).toHaveBeenNthCalledWith(
        1,
        '/api/reports/shopping-savings-ledger',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'sync_orphan_sales' })
        })
      );
      expect(res.items.length).toBeGreaterThanOrEqual(2);

      const depositItem = res.items.find(i => i.transaction_type === 'deposit');
      expect(depositItem).toBeDefined();
      expect(depositItem?.amount).toBe(7450000);

      const withdrawalItem = res.items.find(i => i.transaction_type === 'withdrawal');
      expect(withdrawalItem).toBeDefined();
      expect(withdrawalItem?.credit).toBe(21000);
      expect(withdrawalItem?.reference_no).toBe('INV-20261105-001');
      expect(withdrawalItem?.is_pos_sale).toBe(true);
      expect(withdrawalItem?.cashier_name).toBe('Kasir Andi');

      // Final running balance
      const lastItem = res.items[res.items.length - 1];
      expect(lastItem.running_balance).toBe(7450000 - 21000);
    });
  });
});
