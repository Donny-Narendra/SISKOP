import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getFakturPembelian,
  catatRestockFaktur,
  getRiwayatStok,
  generateNextPurchaseInvoiceNumber,
  isPurchaseInvoiceNumberExists,
  setMockFakturList
} from './purchaseInvoiceService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('purchaseInvoiceService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMockFakturList([]);
  });

  describe('getFakturPembelian', () => {
    it('harus memuat daftar faktur dari D1 /api/products/stock-movements?mode=purchases', async () => {
      const mockData = [
        {
          id: 'p-1',
          invoice_number: 'INV-001',
          purchase_date: '2026-11-10',
          total_amount: 100000,
          items: [
            { id: 'pi-1', product_id: 'prod-1', qty: 10, buy_price: 10000 }
          ]
        }
      ];

      vi.mocked(apiFetch).mockResolvedValueOnce({ purchases: mockData });

      const result = await getFakturPembelian();

      expect(apiFetch).toHaveBeenCalledWith('/api/products/stock-movements?mode=purchases', { method: 'GET' });
      expect(result).toHaveLength(1);
      expect(result[0].noFaktur).toBe('INV-001');
      expect(result[0].totalNilai).toBe(100000);
      expect(result[0].items[0].produkId).toBe('prod-1');
    });

    it('harus menggunakan fallback in-memory jika terjadi error jaringan / API', async () => {
      setMockFakturList([
        {
          id: 'mock-1',
          noFaktur: 'MOCK-001',
          tanggal: '2026-11-09',
          totalNilai: 50000,
          items: [{ produkId: 'prod-mock', qty: 5, hargaBeli: 10000 }]
        }
      ]);

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));

      const result = await getFakturPembelian();
      expect(result).toHaveLength(1);
      expect(result[0].noFaktur).toBe('MOCK-001');
    });
  });

  describe('catatRestockFaktur', () => {
    it('harus memvalidasi nomor faktur dan item', async () => {
      await expect(catatRestockFaktur({
        noFaktur: '',
        tanggal: '2026-11-11',
        items: [{ produkId: 'p1', qty: 1, hargaBeli: 1000 }]
      })).rejects.toThrow('Nomor Faktur (noFaktur) harus diisi');

      await expect(catatRestockFaktur({
        noFaktur: 'FAKTUR-1',
        tanggal: '2026-11-11',
        items: []
      })).rejects.toThrow('Faktur pembelian harus memiliki minimal satu item produk.');
    });

    it('harus mengirim payload restock faktur ke POST /api/products/stock-movements', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        purchase_id: 'purch-d1-1',
        invoice_number: 'INV-D1-1',
        total_cost: 200000
      });

      const res = await catatRestockFaktur({
        noFaktur: 'INV-D1-1',
        tanggal: '2026-11-11',
        items: [{ produkId: 'prod-1', qty: 10, hargaBeli: 20000 }]
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/products/stock-movements', {
        method: 'POST',
        body: JSON.stringify({
          movement_type: 'purchase',
          create_purchase: true,
          invoice_number: 'INV-D1-1',
          supplier_invoice_number: 'INV-D1-1',
          purchase_date: '2026-11-11',
          transaction_date: '2026-11-11',
          items: [{ product_id: 'prod-1', qty: 10, buy_price: 20000, unit_cost: 20000 }]
        })
      });
      expect(res.id).toBe('purch-d1-1');
      expect(res.totalNilai).toBe(200000);
    });

    it('harus meneruskan error jika endpoint stock-movements gagal', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Gagal menyimpan faktur restock'));

      await expect(catatRestockFaktur({
        noFaktur: 'INV-ERR-1',
        tanggal: '2026-11-11',
        items: [{ produkId: 'prod-1', qty: 1, hargaBeli: 15000 }]
      })).rejects.toThrow('Gagal menyimpan faktur restock');
    });
  });

  describe('getRiwayatStok', () => {
    it('harus mengambil riwayat mutasi stok barang dari /api/products/stock-movements', async () => {
      const mockMovements = [
        {
          id: 'mov-1',
          transaction_date: '2026-11-10',
          qty_in: 25,
          qty_out: 0,
          supplier_invoice_number: 'FAK-123',
          movement_type: 'purchase'
        }
      ];

      vi.mocked(apiFetch).mockResolvedValueOnce({ movements: mockMovements });

      const history = await getRiwayatStok('prod-1');

      expect(apiFetch).toHaveBeenCalledWith('/api/products/stock-movements?product_id=prod-1', { method: 'GET' });
      expect(history).toHaveLength(1);
      expect(history[0].qty).toBe(25);
      expect(history[0].tipe).toBe('in');
      expect(history[0].keterangan).toContain('FAK-123');
    });
  });

  describe('generateNextPurchaseInvoiceNumber', () => {
    it('harus menghasilkan PBYYMM-0001 jika belum ada faktur pada bulan tersebut', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ purchases: [] });

      const result = await generateNextPurchaseInvoiceNumber('2026-11-22');

      expect(apiFetch).toHaveBeenCalledWith('/api/products/stock-movements?mode=purchases', { method: 'GET' });
      expect(result).toBe('PB2611-0001');
    });

    it('harus mengambil nomor urut maksimum + 1 dan mengabaikan suffix non-numerik', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        purchases: [
          { id: '1', invoice_number: 'PB2611-0001', purchase_date: '2026-11-22', total_amount: 0, items: [] },
          { id: '2', invoice_number: 'PB2611-0003', purchase_date: '2026-11-22', total_amount: 0, items: [] },
          { id: '3', invoice_number: 'PB2611-ABC', purchase_date: '2026-11-22', total_amount: 0, items: [] }
        ]
      });

      const result = await generateNextPurchaseInvoiceNumber('2026-11-22');

      expect(result).toBe('PB2611-0004');
    });

    it('harus mereset nomor urut ke 0001 untuk bulan yang berbeda', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        purchases: [
          { id: '1', invoice_number: 'PB2611-0009', purchase_date: '2026-11-22', total_amount: 0, items: [] }
        ]
      });

      const result = await generateNextPurchaseInvoiceNumber('2026-12-01');

      expect(result).toBe('PB2612-0001');
    });

    it('harus fallback ke mockFakturList saat terjadi error jaringan / API', async () => {
      setMockFakturList([
        {
          id: 'mock-1',
          noFaktur: 'PB2611-0001',
          tanggal: '2026-11-22',
          totalNilai: 50000,
          items: []
        },
        {
          id: 'mock-2',
          noFaktur: 'PB2611-0002',
          tanggal: '2026-11-22',
          totalNilai: 75000,
          items: []
        },
        {
          id: 'mock-3',
          noFaktur: 'PB2612-0005',
          tanggal: '2026-12-01',
          totalNilai: 10000,
          items: []
        }
      ]);

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('D1 unavailable'));

      const result = await generateNextPurchaseInvoiceNumber('2026-11-22');

      expect(result).toBe('PB2611-0003');
    });
  });

  describe('isPurchaseInvoiceNumberExists', () => {
    it('harus mengembalikan true jika nomor faktur sudah ada di database', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        purchases: [
          { id: 'p-1', invoice_number: 'PB/20261122/001', purchase_date: '2026-11-22', total_amount: 0, items: [] }
        ]
      });

      const exists = await isPurchaseInvoiceNumberExists(' PB/20261122/001 ');

      expect(apiFetch).toHaveBeenCalledWith('/api/products/stock-movements?mode=purchases', { method: 'GET' });
      expect(exists).toBe(true);
    });

    it('harus mengembalikan false jika nomor faktur belum terdaftar', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ purchases: [] });

      const exists = await isPurchaseInvoiceNumberExists('PB/20261122/099');

      expect(exists).toBe(false);
    });

    it('harus fallback ke mockFakturList saat terjadi error jaringan / API', async () => {
      setMockFakturList([
        {
          id: 'mock-1',
          noFaktur: 'PB/20261122/001',
          tanggal: '2026-11-22',
          totalNilai: 50000,
          items: []
        }
      ]);

      vi.mocked(apiFetch).mockRejectedValue(new Error('D1 unavailable'));

      await expect(isPurchaseInvoiceNumberExists('pb/20261122/001')).resolves.toBe(true);
      await expect(isPurchaseInvoiceNumberExists('PB/20261122/002')).resolves.toBe(false);
    });
  });
});

