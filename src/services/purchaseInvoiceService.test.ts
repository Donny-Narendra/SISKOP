import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getFakturPembelian,
  catatRestockFaktur,
  catatRestockFakturWithDetails,
  getRiwayatStok,
  generateNextPurchaseInvoiceNumber,
  isPurchaseInvoiceNumberExists,
  loadSyncedPurchaseHistory,
  normalizePurchaseRow,
  setMockFakturList,
  type FakturPembelian,
} from './purchaseInvoiceService';
import { apiFetch } from '../lib/apiClient';
import { getDataOrigin, markDataOrigin, peekDataOrigin } from '../utils/dataOrigin';
import {
  clearAllMasterSyncCache,
  MASTER_SYNC_STORE_NAME,
  VERSION_CHECK_COOLDOWN_MS,
  type SyncMetadata,
} from '../utils/masterSyncCache';
import { loadSyncedProductsCatalog } from './productService';
import type { Produk } from './koperasiService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

function makeVersionsResponse(versions: Record<string, number>): Response {
  const updatedAt: Record<string, string> = {};
  for (const key of Object.keys(versions)) {
    updatedAt[key] = '2026-12-15T00:00:00.000Z';
  }
  return new Response(JSON.stringify({ versions, updatedAt }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockIndexedDB() {
  const backingStore = new Map<string, unknown>();
  const storeNames = new Set<string>();

  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;

    queueMicrotask(() => {
      try {
        (req as unknown as { result: T }).result = executor();
        req.onsuccess?.({} as Event);
      } catch (err) {
        (req as unknown as { error: unknown }).error = err;
        req.onerror?.({} as Event);
      }
    });

    return req;
  };

  const db = {
    objectStoreNames: {
      contains: (name: string) => storeNames.has(name),
    },
    createObjectStore: (name: string) => {
      storeNames.add(name);
      return {};
    },
    transaction: () => {
      const store = {
        get: (key: string) => makeRequest(() => backingStore.get(key)),
        put: (value: { tableName: string }) =>
          makeRequest(() => {
            backingStore.set(value.tableName, value);
            return value.tableName;
          }),
        delete: (key: string) =>
          makeRequest(() => {
            backingStore.delete(key);
            return undefined;
          }),
        clear: () =>
          makeRequest(() => {
            backingStore.clear();
            return undefined;
          }),
      };
      return {
        objectStore: () => store,
        onerror: null,
        onabort: null,
      };
    },
    close: vi.fn(),
    onversionchange: null,
    onclose: null,
  };

  const idbFactory = {
    open: () => {
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onblocked: null as ((ev: Event) => void) | null,
      } as unknown as IDBOpenDBRequest;

      queueMicrotask(() => {
        if (!storeNames.has(MASTER_SYNC_STORE_NAME)) {
          req.onupgradeneeded?.({} as IDBVersionChangeEvent);
        }
        req.onsuccess?.({} as Event);
      });

      return req;
    },
  } as unknown as IDBFactory;

  return { idbFactory, backingStore };
}

describe('purchaseInvoiceService', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(apiFetch).mockReset();
    setMockFakturList([]);
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

  describe('loadSyncedPurchaseHistory, normalizePurchaseRow, dual-store patching & zero-D1 invoice checks', () => {
    it('normalizePurchaseRow preserves WeakMap DataOrigin tags for both D1 wire rows and normalized cache rows', () => {
      const d1Wire = markDataOrigin(
        {
          id: 'pur-wire-1',
          invoice_number: 'PB2612-0001',
          purchase_date: '2026-12-15',
          total_amount: 150000,
          supplier_id: 'sup-1',
          supplier_name: 'PT Sumber Jaya',
          payment_status: 'paid',
          notes: 'Pengiriman pagi',
          created_at: '2026-12-15T07:00:00.000Z',
          updated_at: '2026-12-15T07:05:00.000Z',
          items: [
            {
              id: 'pi-1',
              product_id: 'prod-1',
              product_sku: 'SKU-001',
              product_name: 'Beras 5kg',
              product_unit: 'sak',
              qty: 2,
              buy_price: 75000,
              subtotal: 150000,
            },
          ],
        },
        'D1_LIVE',
        { deep: true }
      );

      const normalizedWire = normalizePurchaseRow(d1Wire);
      expect(normalizedWire).toMatchObject({
        id: 'pur-wire-1',
        noFaktur: 'PB2612-0001',
        tanggal: '2026-12-15',
        totalNilai: 150000,
        supplierId: 'sup-1',
        supplierName: 'PT Sumber Jaya',
        paymentStatus: 'paid',
        notes: 'Pengiriman pagi',
        createdAt: '2026-12-15T07:00:00.000Z',
        updated_at: '2026-12-15T07:05:00.000Z',
        items: [
          {
            id: 'pi-1',
            produkId: 'prod-1',
            productSku: 'SKU-001',
            productName: 'Beras 5kg',
            productUnit: 'sak',
            qty: 2,
            hargaBeli: 75000,
            subtotal: 150000,
          },
        ],
      });
      expect(peekDataOrigin(normalizedWire)).toBe('D1_LIVE');
      expect(peekDataOrigin(normalizedWire.items[0])).toBe('D1_LIVE');

      const cachedInput: FakturPembelian = markDataOrigin(
        {
          id: 'pur-cache-1',
          noFaktur: 'PB2612-0002',
          tanggal: '2026-12-15',
          totalNilai: 50000,
          items: [{ id: 'pi-2', produkId: 'prod-2', qty: 5, hargaBeli: 10000 }],
        },
        'INDEXEDDB_CACHE',
        { deep: true }
      );
      const normalizedCached = normalizePurchaseRow(cachedInput);
      expect(peekDataOrigin(normalizedCached)).toBe('INDEXEDDB_CACHE');
      expect(peekDataOrigin(normalizedCached.items[0])).toBe('INDEXEDDB_CACHE');
    });

    it('loadSyncedPurchaseHistory executes cold load, cooldown cache hit, and ?updated_after delta sync preserving per-row D1_LIVE vs INDEXEDDB_CACHE tags', async () => {
      let nowMs = 1_700_060_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeVersionsResponse({ purchases: 2 }))
      );

      vi.mocked(apiFetch).mockResolvedValueOnce({
        purchases: [
          {
            id: 'pur-1',
            invoice_number: 'PB2612-0001',
            purchase_date: '2026-12-14',
            total_amount: 100000,
            updated_at: '2026-12-14T08:00:00.000Z',
            items: [{ id: 'pi-1', product_id: 'prod-1', qty: 10, buy_price: 10000 }],
          },
          {
            id: 'pur-2',
            invoice_number: 'PB2612-0002',
            purchase_date: '2026-12-14',
            total_amount: 200000,
            updated_at: '2026-12-14T09:00:00.000Z',
            items: [{ id: 'pi-2', product_id: 'prod-2', qty: 20, buy_price: 10000 }],
          },
        ],
        sync_version: 2,
        server_max_updated_at: '2026-12-14T09:00:00.000Z',
      });

      const metaEvents: SyncMetadata[] = [];
      const cold = await loadSyncedPurchaseHistory({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });

      expect(cold).toMatchObject({
        version: 2,
        source: 'network',
        syncMode: 'full',
        lastSyncedAt: '2026-12-14T09:00:00.000Z',
      });
      expect(cold.data).toHaveLength(2);
      expect(getDataOrigin(cold.data[0])).toBe('D1_LIVE');
      expect(getDataOrigin(cold.data[1])).toBe('D1_LIVE');
      expect(metaEvents[0]).toMatchObject({ version: 2, source: 'network', syncMode: 'full' });

      // Within cooldown -> 0 apiFetch calls, all INDEXEDDB_CACHE
      nowMs += 3_000;
      vi.mocked(apiFetch).mockClear();
      const warm = await loadSyncedPurchaseHistory();
      expect(vi.mocked(apiFetch)).not.toHaveBeenCalled();
      expect(warm.source).toBe('cache');
      expect(getDataOrigin(warm.data[0])).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(warm.data[1])).toBe('INDEXEDDB_CACHE');

      // Past cooldown -> ?updated_after= delta returns 1 updated + 1 new row
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      vi.mocked(apiFetch).mockResolvedValueOnce({
        items: [
          {
            id: 'pur-2',
            invoice_number: 'PB2612-0002',
            purchase_date: '2026-12-14',
            total_amount: 240000,
            updated_at: '2026-12-15T10:00:00.000Z',
            items: [{ id: 'pi-2', product_id: 'prod-2', qty: 24, buy_price: 10000 }],
          },
          {
            id: 'pur-3',
            invoice_number: 'PB2612-0003',
            purchase_date: '2026-12-15',
            total_amount: 300000,
            updated_at: '2026-12-15T10:05:00.000Z',
            items: [{ id: 'pi-3', product_id: 'prod-3', qty: 15, buy_price: 20000 }],
          },
        ],
        delta: true,
        sync_version: 2,
        server_max_updated_at: '2026-12-15T10:05:00.000Z',
      });

      const deltaResult = await loadSyncedPurchaseHistory();
      expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
        '/api/products/stock-movements?mode=purchases&updated_after=2026-12-14T09%3A00%3A00.000Z',
        { method: 'GET' }
      );
      expect(deltaResult).toMatchObject({
        source: 'network',
        syncMode: 'delta',
        deltaCount: 2,
        lastSyncedAt: '2026-12-15T10:05:00.000Z',
      });
      expect(deltaResult.data).toHaveLength(3);
      expect(peekDataOrigin(deltaResult.data.find((f) => f.id === 'pur-1'))).toBe('INDEXEDDB_CACHE');
      expect(peekDataOrigin(deltaResult.data.find((f) => f.id === 'pur-2'))).toBe('D1_LIVE');
      expect(peekDataOrigin(deltaResult.data.find((f) => f.id === 'pur-3'))).toBe('D1_LIVE');
      expect(peekDataOrigin(deltaResult.data.find((f) => f.id === 'pur-1')?.items[0])).toBe('INDEXEDDB_CACHE');
      expect(peekDataOrigin(deltaResult.data.find((f) => f.id === 'pur-3')?.items[0])).toBe('D1_LIVE');
    });

    it("catatRestockFakturWithDetails patches both 'products' (preferring updated_products) and 'purchases' (using res.purchase) in-place without advancing either store's lastSyncedAt", async () => {
      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeVersionsResponse({ products: 3, purchases: 5 }))
      );

      const anchorProducts = '2026-12-14T01:00:00.000Z';
      const anchorPurchases = '2026-12-14T02:00:00.000Z';

      // Warm both caches
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          products: [
            {
              id: 'prod-1',
              sku: 'SKU-1',
              name: 'Gula 1kg',
              unit: 'pcs',
              buy_price: 10000,
              sell_price: 14000,
              stock: 5,
              min_stock_alert: 3,
              is_active: true,
              updated_at: anchorProducts,
            } as Produk,
            {
              id: 'prod-2',
              sku: 'SKU-2',
              name: 'Kopi 100g',
              unit: 'pcs',
              buy_price: 8000,
              sell_price: 12000,
              stock: 10,
              min_stock_alert: 2,
              is_active: true,
              updated_at: anchorProducts,
            } as Produk,
          ],
          sync_version: 3,
          server_max_updated_at: anchorProducts,
        })
        .mockResolvedValueOnce({
          purchases: [
            {
              id: 'pur-old',
              invoice_number: 'PB2612-0001',
              purchase_date: '2026-12-14',
              total_amount: 50000,
              updated_at: anchorPurchases,
              items: [{ id: 'pi-old', product_id: 'prod-2', qty: 5, buy_price: 10000 }],
            },
          ],
          sync_version: 5,
          server_max_updated_at: anchorPurchases,
        });

      await loadSyncedProductsCatalog();
      await loadSyncedPurchaseHistory();

      // Mock POST returning both res.products (old/partial) and res.updated_products (preferred) + res.purchase
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        purchase_id: 'pur-new',
        invoice_number: 'PB2612-0002',
        total_cost: 120000,
        products: [
          {
            id: 'prod-1',
            sku: 'SKU-1',
            name: 'Gula 1kg',
            unit: 'pcs',
            buy_price: 10000,
            sell_price: 14000,
            stock: 999, // should be ignored in favor of updated_products
            min_stock_alert: 3,
            is_active: true,
          },
        ],
        updated_products: [
          {
            id: 'prod-1',
            sku: 'SKU-1',
            name: 'Gula 1kg',
            unit: 'pcs',
            buy_price: 12000,
            sell_price: 14000,
            stock: 15,
            min_stock_alert: 3,
            is_active: 1,
            updated_at: '2026-12-15T12:00:00.000Z',
          },
        ],
        purchase: {
          id: 'pur-new',
          invoice_number: 'PB2612-0002',
          purchase_date: '2026-12-15',
          total_amount: 120000,
          payment_status: 'paid',
          updated_at: '2026-12-15T12:00:00.000Z',
          items: [
            {
              id: 'pi-new',
              product_id: 'prod-1',
              product_sku: 'SKU-1',
              product_name: 'Gula 1kg',
              product_unit: 'pcs',
              qty: 10,
              buy_price: 12000,
              subtotal: 120000,
            },
          ],
        },
      });

      const details = await catatRestockFakturWithDetails({
        noFaktur: 'PB2612-0002',
        tanggal: '2026-12-15',
        items: [{ produkId: 'prod-1', qty: 10, hargaBeli: 12000 }],
      });

      expect(details.faktur.id).toBe('pur-new');
      expect(details.faktur.noFaktur).toBe('PB2612-0002');
      expect(details.faktur.items[0].productName).toBe('Gula 1kg');
      expect(details.updatedProducts).toHaveLength(1);
      expect(details.updatedProducts[0].stock).toBe(15);
      expect(details.updatedProducts[0].is_active).toBe(true);

      const prodStore = backingStore.get('products') as {
        version: number;
        lastSyncedAt: string;
        data: Produk[];
      };
      expect(prodStore.lastSyncedAt).toBe(anchorProducts);
      expect(prodStore.data.find((p) => p.id === 'prod-1')?.stock).toBe(15);
      expect(prodStore.data.find((p) => p.id === 'prod-1')?.buy_price).toBe(12000);
      expect(peekDataOrigin(prodStore.data.find((p) => p.id === 'prod-1'))).toBe('D1_LIVE');
      expect(peekDataOrigin(prodStore.data.find((p) => p.id === 'prod-2'))).toBe('INDEXEDDB_CACHE');

      const purchStore = backingStore.get('purchases') as {
        version: number;
        lastSyncedAt: string;
        data: FakturPembelian[];
      };
      expect(purchStore.lastSyncedAt).toBe(anchorPurchases);
      expect(purchStore.data.map((f) => f.id)).toEqual(['pur-new', 'pur-old']);
      expect(peekDataOrigin(purchStore.data.find((f) => f.id === 'pur-new'))).toBe('D1_LIVE');
      expect(peekDataOrigin(purchStore.data.find((f) => f.id === 'pur-old'))).toBe('INDEXEDDB_CACHE');
    });

    it("generateNextPurchaseInvoiceNumber and isPurchaseInvoiceNumberExists make 0 GET ?mode=purchases calls when passed knownPurchases or when 'purchases' cache is warm", async () => {
      // 1. Direct knownPurchases bypasses IDB & network completely
      const nextFromKnown = await generateNextPurchaseInvoiceNumber('2026-12-15', [
        { noFaktur: 'PB2612-0001' },
        { noFaktur: 'PB2612-0007' },
      ]);
      expect(nextFromKnown).toBe('PB2612-0008');

      const existsFromKnown = await isPurchaseInvoiceNumberExists('pb2612-0007', [
        { noFaktur: 'PB2612-0007' },
      ]);
      expect(existsFromKnown).toBe(true);
      expect(vi.mocked(apiFetch)).not.toHaveBeenCalled();

      // 2. Warm IndexedDB 'purchases' cache also serves 0 network calls when knownPurchases is omitted
      const { idbFactory } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeVersionsResponse({ purchases: 2 }))
      );

      vi.mocked(apiFetch).mockResolvedValueOnce({
        purchases: [
          {
            id: 'pur-1',
            invoice_number: 'PB2612-0004',
            purchase_date: '2026-12-15',
            total_amount: 40000,
            updated_at: '2026-12-15T08:00:00.000Z',
            items: [],
          },
        ],
        sync_version: 2,
        server_max_updated_at: '2026-12-15T08:00:00.000Z',
      });

      await loadSyncedPurchaseHistory();
      vi.mocked(apiFetch).mockClear();

      await expect(generateNextPurchaseInvoiceNumber('2026-12-15')).resolves.toBe('PB2612-0005');
      await expect(isPurchaseInvoiceNumberExists('PB2612-0004')).resolves.toBe(true);
      await expect(isPurchaseInvoiceNumberExists('PB2612-0099')).resolves.toBe(false);
      expect(vi.mocked(apiFetch)).not.toHaveBeenCalled();
    });
  });
});

