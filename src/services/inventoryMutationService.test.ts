import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getInventoryMutations,
  getProductStockLedger,
  getAllProductsForFilter,
  calculateKPISummary,
  parseDateBoundary,
  shouldFallback,
  setMockProducts,
  getMockProducts,
  setMockInventoryMutations,
  getMockInventoryMutations,
  resetInventoryMutationMockState,
  clearInventoryMutationCache,
  InventoryMutation,
  ProductOption,
} from './inventoryMutationService';
import { apiFetch } from '../lib/apiClient';
import { loadSyncedProductsCatalog } from './productService';
import { getDataOrigin } from '../utils/dataOrigin';
import { clearAllMasterSyncCache } from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
  SESSION_REPLACED_CODE: 'SESSION_REPLACED',
  SESSION_REPLACED_EVENT: 'siskop:session-replaced',
}));

vi.mock('./productService', () => ({
  loadSyncedProductsCatalog: vi.fn(),
}));

describe('inventoryMutationService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetInventoryMutationMockState();
    // Default mock apiFetch returns undefined to trigger safe in-memory fallback
    vi.mocked(apiFetch).mockResolvedValue(undefined as any);
    vi.mocked(loadSyncedProductsCatalog).mockResolvedValue({
      data: [],
      version: 1,
      source: 'cache',
      syncedAt: '2026-12-17T00:00:00.000Z',
    });
  });

  describe('Utility & Helper Functions', () => {
    it('parseDateBoundary should handle YYYY-MM-DD and fallback dates', () => {
      const start = parseDateBoundary('2026-10-01', false);
      expect(start.toISOString()).toContain('2026-10-01');

      const end = parseDateBoundary('2026-10-31', true);
      expect(end.toISOString()).toContain('2026-10-31T23:59:59.999Z');

      const fallbackStart = parseDateBoundary(undefined, false);
      expect(fallbackStart.getUTCFullYear()).toBe(1970);

      const fallbackEnd = parseDateBoundary(undefined, true);
      expect(fallbackEnd.getUTCFullYear()).toBe(9999);
    });

    it('calculateKPISummary should accurately compute all KPI metrics', () => {
      const testItems: InventoryMutation[] = [
        {
          mutation_id: '1',
          mutation_date: '2026-10-01T08:00:00Z',
          product_id: 'p1',
          mutation_type: 'MASUK_PEMBELIAN',
          type_label: 'Restock Pembelian',
          reference_number: 'PO-001',
          qty_in: 20,
          qty_out: 0,
          unit_price: 10000,
          notes: 'Restock',
        },
        {
          mutation_id: '2',
          mutation_date: '2026-10-02T09:00:00Z',
          product_id: 'p1',
          mutation_type: 'KELUAR_PENJUALAN',
          type_label: 'Penjualan Kasir',
          reference_number: 'SL-001',
          qty_in: 0,
          qty_out: 5,
          unit_price: 15000,
          notes: 'Penjualan',
        },
        {
          mutation_id: '3',
          mutation_date: '2026-10-03T10:00:00Z',
          product_id: 'p1',
          mutation_type: 'KELUAR_RETUR',
          type_label: 'Retur ke Supplier',
          reference_number: 'RET-001',
          qty_in: 0,
          qty_out: 2,
          unit_price: 10000,
          notes: 'Retur rusak',
        },
      ];

      const kpi = calculateKPISummary(testItems);
      expect(kpi.totalMasuk).toBe(20);
      expect(kpi.totalKeluar).toBe(7);
      expect(kpi.netPerubahan).toBe(13); // 20 - 7
      expect(kpi.totalNilaiMasuk).toBe(200000); // 20 * 10000
      expect(kpi.totalNilaiKeluar).toBe(95000); // (5 * 15000) + (2 * 10000) = 75000 + 20000
      expect(kpi.totalTransaksi).toBe(3);
    });

    it('shouldFallback correctly recognizes database, HTTP, and network errors', () => {
      expect(shouldFallback({ code: '42P01' })).toBe(true);
      expect(shouldFallback({ status: 503, message: 'Service Unavailable' })).toBe(true);
      expect(shouldFallback({ message: 'no such table: v_inventory_mutations' })).toBe(true);
      expect(shouldFallback({ message: 'Failed to fetch' })).toBe(true);
      expect(shouldFallback(null)).toBe(false);
      expect(shouldFallback(undefined)).toBe(false);
      expect(shouldFallback({ code: '23505', message: 'duplicate key' })).toBe(false);
    });

    it('manages mock store via getter, setter, and reset', () => {
      const customProducts: ProductOption[] = [
        { id: 'custom-p1', name: 'Barang Tes Khusus', sku: 'TST-01', stock: 100, unit: 'pcs' },
      ];
      setMockProducts(customProducts);
      expect(getMockProducts()).toHaveLength(1);
      expect(getMockProducts()[0].name).toBe('Barang Tes Khusus');

      const customMutations: InventoryMutation[] = [
        {
          mutation_id: 'custom-m1',
          mutation_date: '2026-10-01T00:00:00Z',
          product_id: 'custom-p1',
          mutation_type: 'MASUK_PEMBELIAN',
          type_label: 'Restock Pembelian',
          reference_number: 'PO-CUSTOM',
          qty_in: 50,
          qty_out: 0,
          unit_price: 1000,
          notes: 'Custom mock',
        },
      ];
      setMockInventoryMutations(customMutations);
      expect(getMockInventoryMutations()).toHaveLength(1);

      resetInventoryMutationMockState();
      expect(getMockProducts().length).toBeGreaterThan(1);
      expect(getMockInventoryMutations().length).toBeGreaterThan(1);
    });
  });

  describe('getInventoryMutations', () => {
    it('should return mutations and calculate KPI accurately for default date range', async () => {
      const result = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });

      expect(result.mutations.length).toBeGreaterThan(0);
      expect(result.kpi.totalTransaksi).toBe(result.mutations.length);
      expect(result.kpi.totalMasuk).toBeGreaterThan(0);
      expect(result.kpi.totalKeluar).toBeGreaterThan(0);
      expect(result.kpi.netPerubahan).toBe(result.kpi.totalMasuk - result.kpi.totalKeluar);
      expect(result.kpi.totalNilaiMasuk).toBeGreaterThan(0);
      expect(result.kpi.totalNilaiKeluar).toBeGreaterThan(0);
    });

    it('should filter correctly by mutationType', async () => {
      const salesResult = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        mutationType: 'KELUAR_PENJUALAN',
      });

      expect(salesResult.mutations.length).toBeGreaterThan(0);
      salesResult.mutations.forEach(m => {
        expect(m.mutation_type).toBe('KELUAR_PENJUALAN');
        expect(m.qty_in).toBe(0);
        expect(m.qty_out).toBeGreaterThan(0);
      });
      expect(salesResult.kpi.totalMasuk).toBe(0);
      expect(salesResult.kpi.totalKeluar).toBeGreaterThan(0);
      expect(salesResult.kpi.netPerubahan).toBe(-salesResult.kpi.totalKeluar);

      const purchaseResult = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        mutationType: 'MASUK_PEMBELIAN',
      });

      expect(purchaseResult.mutations.length).toBeGreaterThan(0);
      purchaseResult.mutations.forEach(m => {
        expect(m.mutation_type).toBe('MASUK_PEMBELIAN');
        expect(m.qty_out).toBe(0);
        expect(m.qty_in).toBeGreaterThan(0);
      });
      expect(purchaseResult.kpi.totalKeluar).toBe(0);
      expect(purchaseResult.kpi.totalMasuk).toBeGreaterThan(0);
    });

    it('should filter correctly by productId', async () => {
      const result = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        productId: 'prod-1',
      });

      expect(result.mutations.length).toBeGreaterThan(0);
      result.mutations.forEach(m => {
        expect(m.product_id).toBe('prod-1');
        expect(m.product_name).toBe('Beras Premium 5kg');
        expect(m.balance_after).toBeDefined();
      });
    });

    it('should filter correctly by search text keyword', async () => {
      const result = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        search: 'PO-202610-001',
      });

      expect(result.mutations.length).toBe(1);
      expect(result.mutations[0].reference_number).toBe('PO-202610-001');
      expect(result.kpi.totalTransaksi).toBe(1);
    });

    it('should return empty list and zeroed KPI when date range has no transactions', async () => {
      const result = await getInventoryMutations({
        startDate: '2025-01-01',
        endDate: '2025-01-31',
      });

      expect(result.mutations).toHaveLength(0);
      expect(result.kpi).toEqual({
        totalMasuk: 0,
        totalKeluar: 0,
        netPerubahan: 0,
        totalNilaiMasuk: 0,
        totalNilaiKeluar: 0,
        totalTransaksi: 0,
      });
    });
  });

  describe('getProductStockLedger', () => {
    it('should calculate initialBalance and sequential balance_after with mathematical rigor', async () => {
      const testProduct: ProductOption = {
        id: 'prod-test-ledger',
        name: 'Gula Aren Kristal 1kg',
        sku: 'GLA-AREN',
        unit: 'pouch',
        stock: 125,
      };

      const testMutations: InventoryMutation[] = [
        {
          mutation_id: 't-0',
          mutation_date: '2026-09-15T08:00:00.000Z',
          product_id: 'prod-test-ledger',
          mutation_type: 'MASUK_PEMBELIAN',
          type_label: 'Restock Pembelian',
          reference_number: 'PO-SEP-001',
          qty_in: 100,
          qty_out: 0,
          unit_price: 25000,
          notes: 'Stok awal September',
        },
        {
          mutation_id: 't-1',
          mutation_date: '2026-10-05T10:00:00.000Z',
          product_id: 'prod-test-ledger',
          mutation_type: 'KELUAR_PENJUALAN',
          type_label: 'Penjualan Kasir',
          reference_number: 'SL-OCT-001',
          qty_in: 0,
          qty_out: 20,
          unit_price: 30000,
          notes: 'Penjualan retail',
        },
        {
          mutation_id: 't-2',
          mutation_date: '2026-10-10T11:00:00.000Z',
          product_id: 'prod-test-ledger',
          mutation_type: 'MASUK_PEMBELIAN',
          type_label: 'Restock Pembelian',
          reference_number: 'PO-OCT-002',
          qty_in: 50,
          qty_out: 0,
          unit_price: 25000,
          notes: 'Restock tambahan',
        },
        {
          mutation_id: 't-3',
          mutation_date: '2026-10-15T14:30:00.000Z',
          product_id: 'prod-test-ledger',
          mutation_type: 'KELUAR_RETUR',
          type_label: 'Retur ke Supplier',
          reference_number: 'RET-OCT-003',
          qty_in: 0,
          qty_out: 10,
          unit_price: 25000,
          notes: 'Retur rusak',
        },
        {
          mutation_id: 't-4',
          mutation_date: '2026-10-20T16:00:00.000Z',
          product_id: 'prod-test-ledger',
          mutation_type: 'MASUK_KLAIM_PENGGANTI',
          type_label: 'Penerimaan Klaim Pengganti',
          reference_number: 'RET-OCT-003',
          qty_in: 5,
          qty_out: 0,
          unit_price: 25000,
          notes: 'Penggantian retur',
        },
      ];

      setMockProducts([testProduct]);
      setMockInventoryMutations(testMutations);

      const ledger = await getProductStockLedger('prod-test-ledger', '2026-10-01', '2026-10-31');

      expect(ledger.productId).toBe('prod-test-ledger');
      expect(ledger.productName).toBe('Gula Aren Kristal 1kg');
      expect(ledger.sku).toBe('GLA-AREN');
      expect(ledger.unit).toBe('pouch');

      expect(ledger.initialBalance).toBe(100);
      expect(ledger.mutations).toHaveLength(4);
      expect(ledger.mutations[0].balance_after).toBe(80);
      expect(ledger.mutations[1].balance_after).toBe(130);
      expect(ledger.mutations[2].balance_after).toBe(120);
      expect(ledger.mutations[3].balance_after).toBe(125);
      expect(ledger.finalBalance).toBe(125);

      expect(ledger.kpi.totalMasuk).toBe(55);
      expect(ledger.kpi.totalKeluar).toBe(30);
      expect(ledger.kpi.netPerubahan).toBe(25);
      expect(ledger.finalBalance).toBe(
        ledger.initialBalance + ledger.kpi.totalMasuk - ledger.kpi.totalKeluar
      );
    });

    it('should respect initialBalanceOverride parameter if provided', async () => {
      const ledger = await getProductStockLedger('prod-1', '2026-10-01', '2026-10-31', 200);

      expect(ledger.initialBalance).toBe(200);
      expect(ledger.mutations[0].balance_after).toBe(
        200 + ledger.mutations[0].qty_in - ledger.mutations[0].qty_out
      );
      expect(ledger.finalBalance).toBe(
        ledger.initialBalance + ledger.kpi.totalMasuk - ledger.kpi.totalKeluar
      );
    });

    it('should handle product with no mutations in date range gracefully', async () => {
      const ledger = await getProductStockLedger('prod-1', '2024-01-01', '2024-01-31');

      expect(ledger.mutations).toHaveLength(0);
      expect(ledger.initialBalance).toBe(0);
      expect(ledger.finalBalance).toBe(0);
      expect(ledger.kpi.totalTransaksi).toBe(0);
    });
  });

  describe('getAllProductsForFilter', () => {
    it('should return all products mapped with stock and sku for filter dropdown', async () => {
      const products = await getAllProductsForFilter();
      expect(products.length).toBeGreaterThan(0);
      expect(products[0]).toHaveProperty('id');
      expect(products[0]).toHaveProperty('name');
      expect(products[0]).toHaveProperty('stock');
    });
  });

  describe('D1 API Integration (/api/products/mutations) & Period Cache Handling', () => {
    it('should load products from shared loadSyncedProductsCatalog without calling ?mode=products', async () => {
      vi.mocked(loadSyncedProductsCatalog).mockResolvedValueOnce({
        data: [
          { id: 'p-d1', name: 'Kopi Arabika 1kg', sku: 'KOP-ARB', unit: 'kg', stock: 25 } as any,
        ],
        version: 1,
        source: 'cache',
        syncedAt: '2026-12-17T00:00:00.000Z',
      });

      const products = await getAllProductsForFilter();

      expect(loadSyncedProductsCatalog).toHaveBeenCalledTimes(1);
      expect(apiFetch).not.toHaveBeenCalled();
      expect(products).toEqual([
        { id: 'p-d1', name: 'Kopi Arabika 1kg', sku: 'KOP-ARB', unit: 'kg', stock: 25 },
      ]);
    });

    it('should cache period dataset for 15s, filter mutationType & search locally, and purge on clearAllMasterSyncCache', async () => {
      const mockDbMutations = [
        {
          mutation_id: 'db-1',
          mutation_date: '2026-10-02T10:00:00.000Z',
          product_id: 'p-online',
          mutation_type: 'MASUK_PEMBELIAN',
          type_label: 'Restock Pembelian',
          reference_number: 'PO-DB-001',
          qty_in: 25,
          qty_out: 0,
          unit_price: 50000,
          notes: 'Restock dari D1',
          product_name: 'Kopi Arabika 1kg',
          sku: 'KOP-ARB',
          unit: 'kg',
          balance_after: 25,
        },
        {
          mutation_id: 'db-2',
          mutation_date: '2026-10-03T11:00:00.000Z',
          product_id: 'p-online',
          mutation_type: 'KELUAR_PENJUALAN',
          type_label: 'Penjualan Kasir',
          reference_number: 'SL-DB-002',
          qty_in: 0,
          qty_out: 5,
          unit_price: 60000,
          notes: 'Penjualan Kasir',
          product_name: 'Kopi Arabika 1kg',
          sku: 'KOP-ARB',
          unit: 'kg',
          balance_after: 20,
        },
      ];

      vi.mocked(apiFetch).mockResolvedValue({
        mutations: mockDbMutations,
      });

      const first = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });

      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/products/mutations?mode=mutations&start_date=2026-10-01&end_date=2026-10-31'
      );
      expect(first.mutations).toHaveLength(2);
      expect(getDataOrigin(first.mutations[0])).toBe('D1_LIVE');

      // Filter lokal (mutationType & search) dalam cooldown 15 dtk -> 0 request D1 tambahan!
      const second = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        mutationType: 'MASUK_PEMBELIAN',
        search: 'PO-DB',
      });

      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(second.mutations).toHaveLength(1);
      expect(second.mutations[0].reference_number).toBe('PO-DB-001');
      expect(getDataOrigin(second.mutations[0])).toBe('INDEXEDDB_CACHE');
      expect(second.kpi.totalMasuk).toBe(25);

      // Logout purge via clearAllMasterSyncCache -> cache terhapus & fetch ulang
      await clearAllMasterSyncCache();
      await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      expect(apiFetch).toHaveBeenCalledTimes(2);
      clearInventoryMutationCache();
    });

    it('should fetch product stock ledger from /api/products/mutations?mode=ledger', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        product: { id: 'p-online', name: 'Kopi Arabika 1kg', sku: 'KOP-ARB', unit: 'kg', stock: 35 },
        initialBalance: 10,
        finalBalance: 35,
        mutations: [
          {
            mutation_id: 'db-1',
            mutation_date: '2026-10-02T10:00:00.000Z',
            product_id: 'p-online',
            mutation_type: 'MASUK_PEMBELIAN',
            type_label: 'Restock Pembelian',
            reference_number: 'PO-DB-001',
            qty_in: 25,
            qty_out: 0,
            unit_price: 50000,
            notes: 'Restock dari D1',
            balance_after: 35,
          },
        ],
      });

      const ledger = await getProductStockLedger('p-online', '2026-10-01', '2026-10-31');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/products/mutations?mode=ledger&product_id=p-online&start_date=2026-10-01&end_date=2026-10-31'
      );
      expect(ledger.initialBalance).toBe(10);
      expect(ledger.finalBalance).toBe(35);
      expect(ledger.mutations[0].balance_after).toBe(35);
      expect(ledger.kpi.totalMasuk).toBe(25);
    });

    it('should smoothly fallback to mock data when apiFetch rejects with network/D1 error', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce({
        status: 503,
        message: 'no such table: v_inventory_mutations',
      });

      const res = await getInventoryMutations({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });

      expect(res.mutations.length).toBeGreaterThan(0);
      expect(res.kpi.totalTransaksi).toBe(res.mutations.length);
    });
  });
});
