import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getBelanjaDepositTypeIds,
  getShoppingSavingsLedgerBundle,
  getShoppingSavingsSummary,
  getMemberShoppingLedger,
  getSaleDetailByInvoice,
  syncOrphanSalesToDepositLedger,
  clearShoppingSavingsLedgerCache,
  sanitizeNumber,
  ShoppingLedgerItem
} from './shoppingSavingsLedgerService';
import { apiFetch } from '../lib/apiClient';
import { getDataOrigin } from '../utils/dataOrigin';
import { clearAllMasterSyncCache } from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
  SESSION_REPLACED_CODE: 'SESSION_REPLACED',
  SESSION_REPLACED_EVENT: 'siskop:session-replaced'
}));

describe('shoppingSavingsLedgerService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearShoppingSavingsLedgerCache();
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
    it('mengidentifikasi kode BELANJA/SB dari D1 endpoint', async () => {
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

  describe('syncOrphanSalesToDepositLedger (no-op legacy)', () => {
    it('tidak pernah mengirim HTTP POST ke backend', async () => {
      await expect(syncOrphanSalesToDepositLedger()).resolves.toBeUndefined();
      expect(apiFetch).not.toHaveBeenCalled();
    });
  });

  describe('getShoppingSavingsLedgerBundle (single fetch + cooldown 15s + logout hygiene)', () => {
    const mockItems: ShoppingLedgerItem[] = [
      {
        id: 'md-in-1-2026-11',
        member_deposit_id: 'md-1',
        transaction_date: '2026-11-01T00:00:00Z',
        member_id: 'm-1',
        member_name: 'Sertu Budi',
        member_nrp: '12345',
        transaction_type: 'deposit',
        amount: 100000,
        debit: 100000,
        credit: 0,
        running_balance: 100000,
        member_running_balance: 100000,
        reference_no: 'SETORAN-2026-11',
        description: 'Setoran Simpanan Belanja (2026-11)',
        payment_method: 'Manual / Potong Gaji',
        cashier_name: 'Sistem / Admin',
        created_at: '2026-11-01T00:00:00Z',
        is_pos_sale: false
      },
      {
        id: 'sale-1',
        member_deposit_id: '',
        transaction_date: '2026-11-05T09:30:00Z',
        member_id: 'm-1',
        member_name: 'Sertu Budi',
        member_nrp: '12345',
        transaction_type: 'withdrawal',
        amount: 21000,
        debit: 0,
        credit: 21000,
        running_balance: 79000,
        member_running_balance: 79000,
        reference_no: 'INV-20261105-001',
        description: 'Belanja Kasir POS (INV-20261105-001)',
        payment_method: 'potong_simpanan_belanja',
        cashier_id: 'p-1',
        cashier_name: 'Kasir Andi',
        created_at: '2026-11-05T09:30:00Z',
        is_pos_sale: true
      }
    ];

    it('menembak 1x GET ?mode=ledger (0 POST), cooldown <15 dtk mengembalikan INDEXEDDB_CACHE, dan forceRefresh mengembalikan D1_LIVE', async () => {
      (apiFetch as any).mockResolvedValue({
        summary: {
          totalDeposit: 100000,
          totalWithdrawal: 21000,
          currentBalance: 79000,
          activeMemberCount: 1,
          totalTransactions: 2
        },
        items: mockItems,
        openingBalance: 0,
        totalItems: 2
      });

      // 1. Cold fetch -> 1x GET, 0 POST, D1_LIVE
      const first = await getShoppingSavingsLedgerBundle({
        startDate: '2026-11-01',
        endDate: '2026-11-30'
      });
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/shopping-savings-ledger?mode=ledger&start_date=2026-11-01&end_date=2026-11-30'
      );
      expect(first.origin).toBe('D1_LIVE');
      expect(getDataOrigin(first.items[0])).toBe('D1_LIVE');
      expect(first.summary.currentBalance).toBe(79000);

      // 2. Warm hit <15 dtk -> 0 request tambahan, INDEXEDDB_CACHE
      const second = await getShoppingSavingsLedgerBundle({
        startDate: '2026-11-01',
        endDate: '2026-11-30'
      });
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(second.origin).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(second.items[0])).toBe('INDEXEDDB_CACHE');

      // 3. Force refresh -> 1 request baru, D1_LIVE
      const third = await getShoppingSavingsLedgerBundle(
        { startDate: '2026-11-01', endDate: '2026-11-30' },
        { forceRefresh: true }
      );
      expect(apiFetch).toHaveBeenCalledTimes(2);
      expect(third.origin).toBe('D1_LIVE');
      expect(getDataOrigin(third.items[0])).toBe('D1_LIVE');
    });

    it('clearAllMasterSyncCache() ikut membersihkan cache buku besar belanja saat logout', async () => {
      (apiFetch as any).mockResolvedValue({
        summary: {
          totalDeposit: 100000,
          totalWithdrawal: 21000,
          currentBalance: 79000,
          activeMemberCount: 1,
          totalTransactions: 2
        },
        items: mockItems,
        openingBalance: 0,
        totalItems: 2
      });

      await getShoppingSavingsLedgerBundle({ startDate: '2026-11-01', endDate: '2026-11-30' });
      expect(apiFetch).toHaveBeenCalledTimes(1);

      await clearAllMasterSyncCache();

      // Setelah logout/clear, request berikutnya harus fetch baru ke server
      await getShoppingSavingsLedgerBundle({ startDate: '2026-11-01', endDate: '2026-11-30' });
      expect(apiFetch).toHaveBeenCalledTimes(2);
    });

    it('getShoppingSavingsSummary dan getMemberShoppingLedger mendelegasikan ke bundle tunggal tanpa POST', async () => {
      (apiFetch as any).mockResolvedValue({
        summary: {
          totalDeposit: 300000,
          totalWithdrawal: 85000,
          currentBalance: 215000,
          activeMemberCount: 2,
          totalTransactions: 4
        },
        items: mockItems,
        openingBalance: 0,
        totalItems: 2
      });

      const summary = await getShoppingSavingsSummary();
      const depositOnly = await getMemberShoppingLedger({ transactionType: 'deposit' });
      const withdrawalOnly = await getMemberShoppingLedger({ transactionType: 'withdrawal' });

      // Ketiga panggilan memakai cache bundle yang sama -> total hanya 1x GET & 0x POST!
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(summary.currentBalance).toBe(215000);
      expect(depositOnly.items).toHaveLength(1);
      expect(depositOnly.items[0].transaction_type).toBe('deposit');
      expect(withdrawalOnly.items).toHaveLength(1);
      expect(withdrawalOnly.items[0].transaction_type).toBe('withdrawal');
    });
  });

  describe('getSaleDetailByInvoice (LRU cache)', () => {
    it('mengambil data struk belanja POS dan men-cache untuk klik ulang (0 request tambahan)', async () => {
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

      const first = await getSaleDetailByInvoice('INV-20260110-001');
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(first?.sale_number).toBe('INV-20260110-001');
      expect(getDataOrigin(first)).toBe('D1_LIVE');

      // Klik ulang struk yang sama -> 0 fetch, origin INDEXEDDB_CACHE
      const second = await getSaleDetailByInvoice('inv-20260110-001');
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(second?.sale_number).toBe('INV-20260110-001');
      expect(getDataOrigin(second)).toBe('INDEXEDDB_CACHE');
    });

    it('mengembalikan null jika nomor invoice tidak ditemukan', async () => {
      (apiFetch as any).mockResolvedValue({ sale: null });

      const detail = await getSaleDetailByInvoice('NON-EXISTENT');
      expect(detail).toBeNull();
    });
  });
});
