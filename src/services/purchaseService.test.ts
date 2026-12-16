import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  updatePurchaseInvoice,
  getPurchaseAuditLogs,
  recordPurchaseAuditLog,
  isValidUUID,
  resetPurchaseServiceMockState,
  setMockProducts,
  getMockProducts,
  setMockPurchases,
  getMockPurchases,
  setMockAuditLogs,
  getMockAuditLogs,
  UpdatePurchasePayload
} from './purchaseService';
import { apiFetch } from '../lib/apiClient';
import { peekDataOrigin } from '../utils/dataOrigin';
import {
  clearAllMasterSyncCache,
  getCachedMasterSnapshot,
  MASTER_SYNC_STORE_NAME,
  syncPurchasesDeltaCache,
} from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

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

describe('purchaseService', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    resetPurchaseServiceMockState();
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('updatePurchaseInvoice - Validation Checks', () => {
    const validUser = { id: 'admin-uuid-1', name: 'Budi Santoso' };
    const validPayload: UpdatePurchasePayload = {
      noFaktur: 'INV-2026-001-REV',
      tanggal: '2026-10-26',
      items: [
        { produkId: 'prod-1', qty: 12, hargaBeli: 72000 }
      ]
    };

    it('should throw an error if purchaseId is empty or whitespace', async () => {
      await expect(
        updatePurchaseInvoice('', validPayload, 'Koreksi kuantitas barang sesuai DO', validUser)
      ).rejects.toThrow('ID faktur pembelian harus disertakan.');

      await expect(
        updatePurchaseInvoice('   ', validPayload, 'Koreksi kuantitas barang sesuai DO', validUser)
      ).rejects.toThrow('ID faktur pembelian harus disertakan.');
    });

    it('should throw an error if changeReason is missing or less than 10 characters', async () => {
      await expect(
        updatePurchaseInvoice('faktur-1', validPayload, '', validUser)
      ).rejects.toThrow('Alasan perubahan minimal 10 karakter.');

      await expect(
        updatePurchaseInvoice('faktur-1', validPayload, 'pendek', validUser)
      ).rejects.toThrow('Alasan perubahan minimal 10 karakter.');

      await expect(
        updatePurchaseInvoice('faktur-1', validPayload, '123456789', validUser)
      ).rejects.toThrow('Alasan perubahan minimal 10 karakter.');
    });

    it('should throw an error if invoice number (noFaktur) is empty', async () => {
      const invalidPayload = { ...validPayload, noFaktur: '   ' };
      await expect(
        updatePurchaseInvoice('faktur-1', invalidPayload, 'Koreksi faktur nomor kosong', validUser)
      ).rejects.toThrow('Nomor faktur pembelian harus diisi.');
    });

    it('should throw an error if items array is empty or missing', async () => {
      const payloadNoItems = { ...validPayload, items: [] };
      await expect(
        updatePurchaseInvoice('faktur-1', payloadNoItems, 'Koreksi item faktur kosong', validUser)
      ).rejects.toThrow('Faktur pembelian harus memiliki minimal satu item produk.');
    });

    it('should throw an error if an item is missing produkId', async () => {
      const invalidItemPayload: UpdatePurchasePayload = {
        ...validPayload,
        items: [{ produkId: '', qty: 5, hargaBeli: 10000 }]
      };
      await expect(
        updatePurchaseInvoice('faktur-1', invalidItemPayload, 'Koreksi produk ID kosong', validUser)
      ).rejects.toThrow('Setiap item faktur harus memiliki ID produk.');
    });

    it('should throw an error if item quantity is zero or negative', async () => {
      const zeroQtyPayload: UpdatePurchasePayload = {
        ...validPayload,
        items: [{ produkId: 'prod-1', qty: 0, hargaBeli: 10000 }]
      };
      await expect(
        updatePurchaseInvoice('faktur-1', zeroQtyPayload, 'Koreksi kuantitas nol', validUser)
      ).rejects.toThrow('Kuantitas setiap item produk harus lebih besar dari 0.');

      const negativeQtyPayload: UpdatePurchasePayload = {
        ...validPayload,
        items: [{ produkId: 'prod-1', qty: -5, hargaBeli: 10000 }]
      };
      await expect(
        updatePurchaseInvoice('faktur-1', negativeQtyPayload, 'Koreksi kuantitas negatif', validUser)
      ).rejects.toThrow('Kuantitas setiap item produk harus lebih besar dari 0.');
    });

    it('should throw an error if item buy price is negative', async () => {
      const negativePricePayload: UpdatePurchasePayload = {
        ...validPayload,
        items: [{ produkId: 'prod-1', qty: 5, hargaBeli: -1000 }]
      };
      await expect(
        updatePurchaseInvoice('faktur-1', negativePricePayload, 'Koreksi harga beli negatif', validUser)
      ).rejects.toThrow('Harga beli item produk tidak boleh negatif.');
    });
  });

  describe('updatePurchaseInvoice - Execution & Audit Snapshot', () => {
    const validUser = { id: 'c56a4180-65aa-42ec-a945-5fd21dec0538', name: 'Budi Santoso' };
    const validPayload: UpdatePurchasePayload = {
      noFaktur: 'INV-2026-001-REV',
      tanggal: '2026-10-26',
      items: [
        { produkId: 'prod-1', qty: 15, hargaBeli: 75000 }
      ]
    };

    it('should successfully update purchase invoice and record audit snapshot', async () => {
      const result = await updatePurchaseInvoice(
        'faktur-1',
        validPayload,
        'Penyesuaian kuantitas fisik dan harga per unit',
        validUser
      );

      expect(result.success).toBe(true);
      expect(result.purchase_id).toBe('faktur-1');
      expect(result.invoice_number).toBe('INV-2026-001-REV');
      expect(result.total_amount).toBe(1125000);
      expect(result.audit_log_id).toBeTruthy();

      const logs = getMockAuditLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].performed_by).toBe('c56a4180-65aa-42ec-a945-5fd21dec0538');
      expect(logs[0].performer_name).toBe('Budi Santoso');
    });

    it('should preserve user metadata when updating with numeric user id "4779"', async () => {
      const numericUser = { id: '4779', name: 'Pengelola 4779' };

      const result = await updatePurchaseInvoice(
        'faktur-1',
        validPayload,
        'Penyesuaian kuantitas fisik dan harga per unit',
        numericUser
      );

      expect(result.success).toBe(true);
      const logs = getMockAuditLogs();
      expect(logs[0].performed_by).toBe('4779');
      expect(logs[0].performer_name).toBe('Pengelola 4779');
    });

    it('should throw immediately if product ID in items does not exist', async () => {
      const missingProductPayload: UpdatePurchasePayload = {
        noFaktur: 'INV-2026-001-REV',
        tanggal: '2026-10-26',
        items: [{ produkId: 'prod-missing', qty: 2, hargaBeli: 10000 }]
      };

      await expect(
        updatePurchaseInvoice(
          'faktur-1',
          missingProductPayload,
          'Penyesuaian item faktur yang tidak terdaftar',
          validUser
        )
      ).rejects.toThrow('Produk dengan ID prod-missing tidak ditemukan di master produk.');
    });
  });

  describe('updatePurchaseInvoice - Offline Fallback & Stock Reconciliation', () => {
    const validUser = { id: 'admin-uuid-1', name: 'Budi Santoso' };

    beforeEach(() => {
      // Set initial mock state:
      // prod-1: stock 20, buy_price 70000
      // prod-2: stock 15, buy_price 30000
      // prod-3: stock 3, buy_price 12000
      setMockProducts([
        { id: 'prod-1', name: 'Beras Premium 5kg', buy_price: 70000, stock: 20 },
        { id: 'prod-2', name: 'Minyak Goreng 2L', buy_price: 30000, stock: 15 },
        { id: 'prod-3', name: 'Gula Pasir 1kg', buy_price: 12000, stock: 3 },
      ]);

      // faktur-1 originally has 1 item: prod-1 qty 10, hargaBeli 70000 (total: 700000)
      setMockPurchases([
        {
          id: 'faktur-1',
          noFaktur: 'INV-2026-001',
          tanggal: '2026-10-25',
          totalNilai: 700000,
          items: [
            { id: 'item-1', produkId: 'prod-1', qty: 10, hargaBeli: 70000 }
          ]
        }
      ]);

      setMockAuditLogs([]);
    });

    it('should reconcile stock addition (delta positive) and recalculate total invoice amount', async () => {
      // Old qty for prod-1 was 10. New qty is 14. Delta = +4.
      // Initial prod-1 stock is 20 -> expected new stock is 24.
      // New buy_price is 75000. Total = 14 * 75000 = 1050000.
      const payload: UpdatePurchasePayload = {
        noFaktur: 'INV-2026-001-EDITED',
        tanggal: '2026-10-27',
        items: [
          { produkId: 'prod-1', qty: 14, hargaBeli: 75000 }
        ]
      };

      const result = await updatePurchaseInvoice(
        'faktur-1',
        payload,
        'Penambahan stok barang karena ada bonus dari supplier',
        validUser
      );

      expect(result.success).toBe(true);
      expect(result.invoice_number).toBe('INV-2026-001-EDITED');
      expect(result.total_amount).toBe(1050000);

      // Verify product stock and price updated
      const updatedProducts = getMockProducts();
      const prod1 = updatedProducts.find(p => p.id === 'prod-1')!;
      expect(prod1.stock).toBe(24);
      expect(prod1.buy_price).toBe(75000);

      // Verify purchase updated in store
      const updatedPurchases = getMockPurchases();
      const purchase = updatedPurchases.find(p => p.id === 'faktur-1')!;
      expect(purchase.noFaktur).toBe('INV-2026-001-EDITED');
      expect(purchase.totalNilai).toBe(1050000);
      expect(purchase.items[0].qty).toBe(14);
      expect(purchase.items[0].hargaBeli).toBe(75000);

      // Verify audit log recorded
      const logs = getMockAuditLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].entity_id).toBe('faktur-1');
      expect(logs[0].table_name).toBe('purchases');
      expect(logs[0].record_id).toBe('faktur-1');
      expect(logs[0].action).toBe('UPDATE_PURCHASE');
      expect(logs[0].performer_name).toBe('Budi Santoso');
      expect(logs[0].notes).toBe('Penambahan stok barang karena ada bonus dari supplier');
      expect(logs[0].old_data.purchase.total_amount).toBe(700000);
      expect(logs[0].new_data.purchase.total_amount).toBe(1050000);
    });

    it('should reconcile stock reduction (delta negative) safely when stock is sufficient', async () => {
      // Old qty for prod-1 was 10. New qty is 6. Delta = -4.
      // Initial prod-1 stock is 20 -> expected new stock is 16.
      // New buy_price is 70000. Total = 6 * 70000 = 420000.
      const payload: UpdatePurchasePayload = {
        noFaktur: 'INV-2026-001',
        tanggal: '2026-10-25',
        items: [
          { produkId: 'prod-1', qty: 6, hargaBeli: 70000 }
        ]
      };

      const result = await updatePurchaseInvoice(
        'faktur-1',
        payload,
        'Pengurangan kuantitas karena 4 pcs barang cacat dikembalikan',
        validUser
      );

      expect(result.success).toBe(true);
      expect(result.total_amount).toBe(420000);

      const prod1 = getMockProducts().find(p => p.id === 'prod-1')!;
      expect(prod1.stock).toBe(16);
    });

    it('should reject update if stock reduction causes stock to become negative', async () => {
      // Suppose prod-1 stock is only 2 currently in warehouse (e.g. 8 pcs were already sold).
      // Old invoice qty was 10. User tries to reduce invoice qty to 3 (delta = -7).
      // But stock is only 2: 2 + (-7) = -5 < 0. Should be rejected!
      setMockProducts([
        { id: 'prod-1', name: 'Beras Premium 5kg', buy_price: 70000, stock: 2 }
      ]);

      const payload: UpdatePurchasePayload = {
        noFaktur: 'INV-2026-001',
        tanggal: '2026-10-25',
        items: [
          { produkId: 'prod-1', qty: 3, hargaBeli: 70000 }
        ]
      };

      await expect(
        updatePurchaseInvoice(
          'faktur-1',
          payload,
          'Koreksi pengurangan faktur tetapi barang sudah terjual',
          validUser
        )
      ).rejects.toThrow(
        'Stok produk "Beras Premium 5kg" tidak mencukupi untuk dikurangi. Stok saat ini: 2, dibutuhkan pengurangan: 7. Sebagian barang sudah terjual.'
      );

      // Verify product stock remains unchanged
      const prod1 = getMockProducts().find(p => p.id === 'prod-1')!;
      expect(prod1.stock).toBe(2);

      // Verify no audit log added
      expect(getMockAuditLogs()).toHaveLength(0);
    });

    it('should correctly handle multi-item additions and removals in a single invoice', async () => {
      // Existing: prod-1 qty 10.
      // Updated: prod-1 qty 8 (delta -2, stock 20 -> 18)
      //          prod-2 qty 5 (delta +5, stock 15 -> 20, buy_price 31000)
      const multiPayload: UpdatePurchasePayload = {
        noFaktur: 'INV-2026-001-MULTI',
        tanggal: '2026-10-28',
        items: [
          { produkId: 'prod-1', qty: 8, hargaBeli: 70000 },
          { produkId: 'prod-2', qty: 5, hargaBeli: 31000 }
        ]
      };

      const result = await updatePurchaseInvoice(
        'faktur-1',
        multiPayload,
        'Penyesuaian faktur multi-item: kurangi beras dan tambahkan minyak',
        validUser
      );

      expect(result.success).toBe(true);
      // Expected total: (8 * 70000) + (5 * 31000) = 560000 + 155000 = 715000
      expect(result.total_amount).toBe(715000);

      const products = getMockProducts();
      const prod1 = products.find(p => p.id === 'prod-1')!;
      const prod2 = products.find(p => p.id === 'prod-2')!;

      expect(prod1.stock).toBe(18);
      expect(prod2.stock).toBe(20);
      expect(prod2.buy_price).toBe(31000);
    });

    it('should throw an error if purchase record is not found in mock state', async () => {
      const payload: UpdatePurchasePayload = {
        noFaktur: 'INV-NOT-FOUND',
        tanggal: '2026-10-25',
        items: [{ produkId: 'prod-1', qty: 5, hargaBeli: 70000 }]
      };

      await expect(
        updatePurchaseInvoice(
          'non-existent-faktur',
          payload,
          'Mencoba mengubah faktur yang tidak ada di database',
          validUser
        )
      ).rejects.toThrow('Faktur pembelian dengan ID non-existent-faktur belum mendukung penyuntingan atomik di backend D1 saat ini.');
    });
  });

  describe('getPurchaseAuditLogs', () => {
    it('should return an empty array if purchaseId is falsy', async () => {
      const logs = await getPurchaseAuditLogs('');
      expect(logs).toEqual([]);
    });

    it('should return audit logs from D1 /api/audit-logs when request succeeds', async () => {
      const mockDbLogs = [
        {
          id: 'audit-log-1',
          table_name: 'purchases',
          record_id: 'faktur-1',
          entity_id: 'faktur-1',
          entity_name: 'purchases',
          action: 'UPDATE_PURCHASE',
          old_data: JSON.stringify({ total: 100000 }),
          new_data: JSON.stringify({ total: 120000 }),
          user_id: 'user-1',
          performer_name: 'Budi Santoso',
          notes: 'Koreksi nomor faktur dan kuantitas barang',
          created_at: '2026-10-27T10:00:00Z'
        },
        {
          id: 'audit-log-other',
          table_name: 'purchases',
          record_id: 'faktur-other',
          entity_id: 'faktur-other',
          action: 'UPDATE_PURCHASE',
          old_data: {},
          new_data: {},
          user_id: 'user-2',
          performer_name: 'Ani',
          notes: 'Faktur lain',
          created_at: '2026-10-27T11:00:00Z'
        }
      ];

      vi.mocked(apiFetch).mockResolvedValueOnce({ logs: mockDbLogs });

      const logs = await getPurchaseAuditLogs('faktur-1');
      expect(apiFetch).toHaveBeenCalledWith('/api/audit-logs?table_name=purchases&limit=1000', { method: 'GET' });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toEqual({
        id: 'audit-log-1',
        table_name: 'purchases',
        record_id: 'faktur-1',
        entity_id: 'faktur-1',
        entity_name: 'purchases',
        action: 'UPDATE_PURCHASE',
        old_data: { total: 100000 },
        new_data: { total: 120000 },
        performed_by: 'user-1',
        performer_name: 'Budi Santoso',
        notes: 'Koreksi nomor faktur dan kuantitas barang',
        created_at: '2026-10-27T10:00:00Z'
      });
    });

    it('should fallback to mock audit logs when /api/audit-logs fails', async () => {
      const mockLocalLog = {
        id: 'local-audit-1',
        entity_id: 'faktur-1',
        action: 'UPDATE_PURCHASE',
        old_data: {},
        new_data: {},
        performed_by: 'user-1',
        performer_name: 'Admin Fallback',
        notes: 'Catatan log audit offline',
        created_at: '2026-10-28T09:00:00Z'
      };

      setMockAuditLogs([
        mockLocalLog,
        {
          id: 'local-audit-2',
          entity_id: 'faktur-2',
          action: 'UPDATE_PURCHASE',
          old_data: {},
          new_data: {},
          performed_by: 'user-2',
          performer_name: 'Other',
          notes: 'Faktur lain',
          created_at: '2026-10-28T09:30:00Z'
        }
      ]);

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('D1 connection error'));

      const logs = await getPurchaseAuditLogs('faktur-1');
      expect(logs).toHaveLength(1);
      expect(logs[0].id).toBe('local-audit-1');
      expect(logs[0].entity_id).toBe('faktur-1');
    });
  });

  describe('isValidUUID helper', () => {
    it('should return true for valid standard UUIDs', () => {
      expect(isValidUUID('c56a4180-65aa-42ec-a945-5fd21dec0538')).toBe(true);
      expect(isValidUUID('A1B2C3D4-E5F6-7A8B-9C0D-1E2F3A4B5C6D')).toBe(true);
    });

    it('should return false for numeric string "4779" or non-UUID values', () => {
      expect(isValidUUID('4779')).toBe(false);
      expect(isValidUUID('faktur-1')).toBe(false);
      expect(isValidUUID('admin-uuid-1')).toBe(false);
      expect(isValidUUID('')).toBe(false);
      expect(isValidUUID(null)).toBe(false);
      expect(isValidUUID(undefined)).toBe(false);
      expect(isValidUUID(1234)).toBe(false);
    });
  });

  describe('recordPurchaseAuditLog', () => {
    const validPurchaseUuid = 'c56a4180-65aa-42ec-a945-5fd21dec0538';
    const validUserUuid = 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d';

    it('should record audit log locally with table_name = "purchases" and valid UUIDs', async () => {
      const res = await recordPurchaseAuditLog(
        validPurchaseUuid,
        { noFaktur: 'INV-001' },
        { noFaktur: 'INV-001-REV' },
        'Koreksi nomor faktur',
        { id: validUserUuid, name: 'Budi' }
      );

      expect(res.error).toBeNull();
      expect(res.data).toHaveLength(1);
      expect(res.data[0]).toMatchObject({
        table_name: 'purchases',
        action: 'UPDATE',
        record_id: validPurchaseUuid,
        old_data: { noFaktur: 'INV-001' },
        new_data: { noFaktur: 'INV-001-REV' },
        performed_by: validUserUuid,
        performer_name: 'Budi',
        notes: 'Koreksi nomor faktur',
        entity_name: 'purchases',
        entity_id: validPurchaseUuid
      });
      expect(getMockAuditLogs()).toHaveLength(1);
    });

    it('should sanitize non-UUID or numeric "4779" performed_by to null', async () => {
      const res = await recordPurchaseAuditLog(
        '4779',
        { noFaktur: 'INV-001' },
        { noFaktur: 'INV-001-REV' },
        'Koreksi nomor faktur numeric id',
        { id: '4779', name: 'User 4779' }
      );

      expect(res.error).toBeNull();
      expect(res.data[0]).toMatchObject({
        table_name: 'purchases',
        action: 'UPDATE',
        record_id: '4779',
        old_data: { noFaktur: 'INV-001' },
        new_data: { noFaktur: 'INV-001-REV' },
        performed_by: null,
        performer_name: 'User 4779',
        notes: 'Koreksi nomor faktur numeric id',
        entity_name: 'purchases',
        entity_id: '4779'
      });
    });
  });

  describe("updatePurchaseInvoice - IndexedDB 'purchases' in-place cache patching", () => {
    it("patches warm 'purchases' cache in IndexedDB in-place without advancing lastSyncedAt and tags updated row D1_LIVE", async () => {
      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      const anchorIso = '2026-12-14T06:00:00.000Z';
      await syncPurchasesDeltaCache<{
        id: string;
        noFaktur: string;
        tanggal: string;
        totalNilai: number;
        updated_at?: string;
        items: Array<{ id?: string; produkId: string; qty: number; hargaBeli: number }>;
      }>({
        fullFetcher: async () => ({
          items: [
            {
              id: 'faktur-1',
              noFaktur: 'INV-2026-001',
              tanggal: '2026-10-25',
              totalNilai: 700000,
              updated_at: '2026-12-14T05:00:00.000Z',
              items: [{ id: 'item-1', produkId: 'prod-1', qty: 10, hargaBeli: 70000 }],
            },
            {
              id: 'faktur-2',
              noFaktur: 'INV-2026-002',
              tanggal: '2026-10-26',
              totalNilai: 300000,
              updated_at: anchorIso,
              items: [{ id: 'item-2', produkId: 'prod-2', qty: 10, hargaBeli: 30000 }],
            },
          ],
          syncVersion: 2,
          serverMaxUpdatedAt: anchorIso,
        }),
        deltaFetcher: vi.fn(),
        prefetchedVersions: { versions: { purchases: 2 }, updatedAt: {} },
      });

      const result = await updatePurchaseInvoice(
        'faktur-1',
        {
          noFaktur: 'INV-2026-001-REV',
          tanggal: '2026-10-28',
          items: [{ id: 'item-1', produkId: 'prod-1', qty: 12, hargaBeli: 75000 }],
        },
        'Koreksi harga beli dan kuantitas sesuai nota fisik',
        { id: 'c56a4180-65aa-42ec-a945-5fd21dec0538', name: 'Budi Santoso' }
      );

      expect(result.success).toBe(true);
      expect(result.total_amount).toBe(900000);

      const snapshot = await getCachedMasterSnapshot<
        Array<{
          id: string;
          noFaktur: string;
          tanggal: string;
          totalNilai: number;
          updated_at?: string;
          items: Array<{ id?: string; produkId: string; qty: number; hargaBeli: number }>;
        }>
      >('purchases');

      expect(snapshot?.version).toBe(2);
      expect(snapshot?.lastSyncedAt).toBe(anchorIso);
      expect(backingStore.get('purchases')).toMatchObject({
        version: 2,
        lastSyncedAt: anchorIso,
      });

      const updatedRow = snapshot?.data.find((f) => f.id === 'faktur-1');
      const untouchedRow = snapshot?.data.find((f) => f.id === 'faktur-2');

      expect(updatedRow).toMatchObject({
        id: 'faktur-1',
        noFaktur: 'INV-2026-001-REV',
        tanggal: '2026-10-28',
        totalNilai: 900000,
        updated_at: result.updated_at,
        items: [{ id: 'item-1', produkId: 'prod-1', qty: 12, hargaBeli: 75000 }],
      });
      expect(untouchedRow?.noFaktur).toBe('INV-2026-002');
      expect(peekDataOrigin(updatedRow)).toBe('D1_LIVE');
      expect(peekDataOrigin(untouchedRow)).toBe('INDEXEDDB_CACHE');
    });
  });
});
