import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  purchaseReturnService,
  getSuppliers,
  getPurchaseReturns,
  getPurchaseReturnDetail,
  createPurchaseReturn,
  completeReturnClaim,
  updatePurchaseReturn,
  generateReturnNumber,
  generateNextReturnNumber,
  isValidUUID,
  resetPurchaseReturnMockState,
  setMockReturnProducts,
  getMockReturnProducts,
  setMockReturns,
  CreatePurchaseReturnPayload,
  Supplier,
  shouldFallback,
} from './purchaseReturnService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);

function makeApiError(status: number, message: string) {
  return Object.assign(new Error(message), { name: 'ApiError', status });
}

describe('purchaseReturnService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
    resetPurchaseReturnMockState();
  });

  describe('Utility: isValidUUID & generateReturnNumber', () => {
    it('should validate UUID format correctly', () => {
      expect(isValidUUID('f47ac10b-58cc-4372-a567-0e02b2c3d479')).toBe(true);
      expect(isValidUUID('invalid-uuid-string')).toBe(false);
      expect(isValidUUID('')).toBe(false);
      expect(isValidUUID(null)).toBe(false);
      expect(isValidUUID(undefined)).toBe(false);
    });

    it('should generate standardized return number format RBYYMM-XXXX', () => {
      const returnNumber = generateReturnNumber('2026-10-30');
      expect(returnNumber).toMatch(/^RB2610-\d{4}$/);
    });

    it('should return RB2611-0002 from generateNextReturnNumber via /api/registers/next', async () => {
      mockedApiFetch.mockResolvedValueOnce({
        code: 'RB2611-0002',
        prefix: 'RB2611-',
        sequence: 2,
      });

      const nextNumber = await generateNextReturnNumber('2026-11-14');
      expect(nextNumber).toBe('RB2611-0002');
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      const calledUrl = mockedApiFetch.mock.calls[0][0];
      expect(calledUrl).toContain('/api/registers/next?');
      expect(calledUrl).toContain('table=purchase_returns');
      expect(calledUrl).toContain('column=return_number');
      expect(calledUrl).toContain('prefix=RB');
      expect(calledUrl).toContain('date=2026-11-14');
    });

    it('should fallback to highest sequence number from mockReturns when /api/registers/next is offline', async () => {
      mockedApiFetch.mockResolvedValueOnce(undefined as any);
      setMockReturns([
        {
          id: 'r1',
          return_number: 'RB2611-0001',
          return_date: '2026-11-01',
          supplier_name: 'PT A',
          return_type: 'PIUTANG_PENGGANTIAN',
          claim_status: 'MENUNGGU_PENGGANTIAN',
          total_amount: 10000,
          created_at: '2026-11-01T00:00:00Z',
          updated_at: '2026-11-01T00:00:00Z',
        },
        {
          id: 'r2',
          return_number: 'RB2611-0004',
          return_date: '2026-11-05',
          supplier_name: 'PT B',
          return_type: 'PIUTANG_PENGGANTIAN',
          claim_status: 'MENUNGGU_PENGGANTIAN',
          total_amount: 20000,
          created_at: '2026-11-05T00:00:00Z',
          updated_at: '2026-11-05T00:00:00Z',
        },
      ]);

      const nextNumber = await generateNextReturnNumber('2026-11-14');
      expect(nextNumber).toBe('RB2611-0005');
    });
  });

  describe('getSuppliers', () => {
    it('should return fallback suppliers list when API is offline or unmocked', async () => {
      mockedApiFetch.mockResolvedValueOnce(undefined as any);

      const suppliers = await getSuppliers();
      expect(suppliers.length).toBeGreaterThan(0);
      expect(suppliers[0].name).toContain('Indofood');
    });

    it('should return suppliers from GET /api/suppliers when available', async () => {
      const dbSuppliers: Supplier[] = [
        { id: 'sup-db-1', name: 'PT Sumber Alfaria', phone: '021-123456', address: 'Tangerang' },
      ];

      mockedApiFetch.mockResolvedValueOnce({ suppliers: dbSuppliers });

      const suppliers = await getSuppliers();
      expect(suppliers).toEqual(dbSuppliers);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/suppliers', { method: 'GET' });
    });

    it('should fallback if API call throws a network error', async () => {
      mockedApiFetch.mockRejectedValueOnce(new Error('Failed to fetch'));

      const suppliers = await getSuppliers();
      expect(suppliers.length).toBeGreaterThan(0);
      expect(suppliers[0].name).toContain('Indofood');
    });

    it('should rethrow ApiError (401/403) without falling back', async () => {
      mockedApiFetch.mockRejectedValueOnce(makeApiError(401, 'Unauthorized'));

      await expect(getSuppliers()).rejects.toThrow('Unauthorized');
    });
  });

  describe('createPurchaseReturn - Validation', () => {
    const validPayload: CreatePurchaseReturnPayload = {
      return_number: 'RET/202610/0001',
      return_date: '2026-10-30',
      supplier_id: 'sup-1',
      supplier_name: 'PT Indofood Sukses Makmur',
      original_invoice_number: 'INV-2026-001',
      return_type: 'PIUTANG_PENGGANTIAN',
      items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 70000, reason: 'Kemasan rusak' }],
    };

    it('should throw an error if supplier_name is empty', async () => {
      await expect(
        createPurchaseReturn({ ...validPayload, supplier_name: '' })
      ).rejects.toThrow('Nama supplier harus diisi.');
    });

    it('should throw an error if return_date is empty', async () => {
      await expect(
        createPurchaseReturn({ ...validPayload, return_date: '' })
      ).rejects.toThrow('Tanggal retur harus diisi.');
    });

    it('should throw an error if items array is empty or missing', async () => {
      await expect(
        createPurchaseReturn({ ...validPayload, items: [] })
      ).rejects.toThrow('Retur pembelian harus memiliki minimal satu item produk.');
    });

    it('should throw an error if item is missing product_id', async () => {
      await expect(
        createPurchaseReturn({
          ...validPayload,
          items: [{ product_id: '', qty: 1, cost_per_unit: 10000 }],
        })
      ).rejects.toThrow('Setiap item retur harus memiliki ID produk.');
    });

    it('should throw an error if item qty <= 0', async () => {
      await expect(
        createPurchaseReturn({
          ...validPayload,
          items: [{ product_id: 'prod-1', qty: 0, cost_per_unit: 10000 }],
        })
      ).rejects.toThrow('Kuantitas item retur harus lebih besar dari 0.');

      await expect(
        createPurchaseReturn({
          ...validPayload,
          items: [{ product_id: 'prod-1', qty: -5, cost_per_unit: 10000 }],
        })
      ).rejects.toThrow('Kuantitas item retur harus lebih besar dari 0.');
    });

    it('should throw an error if item cost_per_unit is negative', async () => {
      await expect(
        createPurchaseReturn({
          ...validPayload,
          items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: -100 }],
        })
      ).rejects.toThrow('Biaya/harga beli per unit tidak boleh negatif.');
    });
  });

  describe('createPurchaseReturn - D1 API & In-Memory Stock Deduction', () => {
    beforeEach(() => {
      setMockReturnProducts([
        { id: 'prod-1', name: 'Beras Premium 5kg', sku: 'BRS-01', stock: 10, buy_price: 70000 },
        { id: 'prod-2', name: 'Minyak Goreng 2L', sku: 'MYK-02', stock: 5, buy_price: 30000 },
      ]);
    });

    it('should call POST /api/purchase-returns and return formatted record when API succeeds', async () => {
      mockedApiFetch
        .mockResolvedValueOnce({ code: 'RB2611-0001' })
        .mockResolvedValueOnce({
          success: true,
          data: {
            id: 'ret-d1-1',
            return_number: 'RB2611-0001',
            return_date: '2026-11-14',
            supplier_id: 'sup-1',
            supplier_name: 'PT Indofood Sukses Makmur',
            return_type: 'PIUTANG_PENGGANTIAN',
            claim_status: 'MENUNGGU_PENGGANTIAN',
            total_amount: 140000,
            created_at: '2026-11-14T10:00:00Z',
            updated_at: '2026-11-14T10:00:00Z',
            items: [
              {
                id: 'item-1',
                return_id: 'ret-d1-1',
                product_id: 'prod-1',
                product_name: 'Beras Premium 5kg',
                sku: 'BRS-01',
                qty: 2,
                cost_per_unit: 70000,
                subtotal: 140000,
              },
            ],
          },
        });

      const result = await createPurchaseReturn(
        {
          return_date: '2026-11-14',
          supplier_id: 'sup-1',
          supplier_name: 'PT Indofood Sukses Makmur',
          return_type: 'PIUTANG_PENGGANTIAN',
          items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 70000 }],
        },
        'user-1',
        'Admin SIMKOP'
      );

      expect(result.id).toBe('ret-d1-1');
      expect(result.return_number).toBe('RB2611-0001');
      expect(result.claim_status).toBe('MENUNGGU_PENGGANTIAN');
      expect(result.items?.[0].product_name).toBe('Beras Premium 5kg');
      expect(mockedApiFetch).toHaveBeenNthCalledWith(
        2,
        '/api/purchase-returns',
        expect.objectContaining({ method: 'POST' })
      );
    });

    it('should propagate insufficient stock error from API without in-memory fallback', async () => {
      mockedApiFetch.mockRejectedValueOnce(
        makeApiError(
          409,
          'Stok produk "Beras Premium 5kg" tidak mencukupi untuk diretur. Stok saat ini: 2, kuantitas retur: 5'
        )
      );

      await expect(
        createPurchaseReturn({
          return_number: 'RB2611-0009',
          return_date: '2026-11-14',
          supplier_name: 'PT Indofood',
          return_type: 'PIUTANG_PENGGANTIAN',
          items: [{ product_id: 'prod-1', qty: 5, cost_per_unit: 70000 }],
        })
      ).rejects.toThrow('Stok produk "Beras Premium 5kg" tidak mencukupi untuk diretur.');
    });

    it('should reject return creation in mock fallback if requested qty exceeds current warehouse stock', async () => {
      const payload: CreatePurchaseReturnPayload = {
        return_date: '2026-10-30',
        supplier_name: 'PT Indofood Sukses Makmur',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [
          { product_id: 'prod-1', qty: 15, cost_per_unit: 70000, reason: 'Cacat produksi' },
        ],
      };

      await expect(createPurchaseReturn(payload)).rejects.toThrow(
        'Stok produk "Beras Premium 5kg" tidak mencukupi untuk diretur. Stok saat ini: 10, kuantitas retur: 15'
      );

      const products = getMockReturnProducts();
      expect(products.find((p) => p.id === 'prod-1')?.stock).toBe(10);
    });

    it('should successfully create return with PIUTANG_PENGGANTIAN and deduct physical stock in fallback mode', async () => {
      const payload: CreatePurchaseReturnPayload = {
        return_date: '2026-10-30',
        supplier_name: 'PT Indofood Sukses Makmur',
        original_invoice_number: 'INV-2026-001',
        return_type: 'PIUTANG_PENGGANTIAN',
        notes: 'Retur 3 karung beras bocor kemasan',
        items: [
          { product_id: 'prod-1', qty: 3, cost_per_unit: 70000, reason: 'Bocor kemasan' },
        ],
      };

      const result = await createPurchaseReturn(payload, 'user-1', 'Admin Budi');

      expect(result.id).toBeDefined();
      expect(result.return_number).toMatch(/^RB2610-\d{4}$/);
      expect(result.return_type).toBe('PIUTANG_PENGGANTIAN');
      expect(result.claim_status).toBe('MENUNGGU_PENGGANTIAN');
      expect(result.total_amount).toBe(210000);
      expect(result.items?.length).toBe(1);
      expect(result.items?.[0].subtotal).toBe(210000);

      const products = getMockReturnProducts();
      expect(products.find((p) => p.id === 'prod-1')?.stock).toBe(7);
    });

    it('should set claim_status to HAPUS_BUKU when return_type is BARANG_RUSAK', async () => {
      const payload: CreatePurchaseReturnPayload = {
        return_date: '2026-10-30',
        supplier_name: 'Wings Food',
        return_type: 'BARANG_RUSAK',
        items: [{ product_id: 'prod-2', qty: 2, cost_per_unit: 30000, reason: 'Barang basi' }],
      };

      const result = await createPurchaseReturn(payload);

      expect(result.return_type).toBe('BARANG_RUSAK');
      expect(result.claim_status).toBe('HAPUS_BUKU');
      expect(result.total_amount).toBe(60000);

      const products = getMockReturnProducts();
      expect(products.find((p) => p.id === 'prod-2')?.stock).toBe(3);
    });
  });

  describe('completeReturnClaim - D1 Endpoint, Double-Claim Guard & Stock Restock', () => {
    beforeEach(() => {
      setMockReturnProducts([
        { id: 'prod-1', name: 'Beras Premium 5kg', sku: 'BRS-01', stock: 7, buy_price: 70000 },
        { id: 'prod-2', name: 'Minyak Goreng 2L', sku: 'MYK-02', stock: 3, buy_price: 30000 },
      ]);
    });

    it('should throw an error if returnId is empty or whitespace', async () => {
      await expect(completeReturnClaim('')).rejects.toThrow('ID retur pembelian harus disertakan.');
      await expect(completeReturnClaim('   ')).rejects.toThrow(
        'ID retur pembelian harus disertakan.'
      );
    });

    it('should call POST /api/purchase-returns/:id/complete and return result directly when API succeeds', async () => {
      const returnId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
      const mockApiResult = {
        success: true,
        return_id: returnId,
        claim_status: 'SELESAI_DIGANTI' as const,
        items_restocked: 2,
        total_restocked_qty: 5,
        completed_at: new Date().toISOString(),
      };

      mockedApiFetch.mockResolvedValueOnce(mockApiResult);

      const res = await completeReturnClaim(
        returnId,
        'f47ac10b-58cc-4372-a567-0e02b2c3d480',
        'Diterima dari supplier'
      );

      expect(res).toEqual(mockApiResult);
      expect(mockedApiFetch).toHaveBeenCalledWith(
        `/api/purchase-returns/${returnId}/complete`,
        {
          method: 'POST',
          body: JSON.stringify({
            user_id: 'f47ac10b-58cc-4372-a567-0e02b2c3d480',
            notes: 'Diterima dari supplier',
          }),
        }
      );
    });

    it('should throw business validation error without fallback when API rejects duplicate claim (409)', async () => {
      mockedApiFetch.mockRejectedValueOnce(
        makeApiError(
          409,
          'Status klaim retur bukan MENUNGGU_PENGGANTIAN (status saat ini: SELESAI_DIGANTI). Klaim sudah diproses sebelumnya.'
        )
      );

      await expect(
        completeReturnClaim('f47ac10b-58cc-4372-a567-0e02b2c3d479')
      ).rejects.toThrow('Status klaim retur bukan MENUNGGU_PENGGANTIAN');
    });

    it('should work identically via service object method or destructured function', async () => {
      const returnId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
      const mockApiResult = {
        success: true,
        return_id: returnId,
        claim_status: 'SELESAI_DIGANTI' as const,
        items_restocked: 1,
        total_restocked_qty: 2,
        completed_at: new Date().toISOString(),
      };

      mockedApiFetch.mockResolvedValue(mockApiResult);

      const viaService = await purchaseReturnService.completeReturnClaim(
        returnId,
        undefined,
        'Via service'
      );
      expect(viaService).toEqual(mockApiResult);

      const { completeReturnClaim: destructuredFn } = purchaseReturnService;
      const viaDestructuring = await destructuredFn(returnId, undefined, 'Via destructuring');
      expect(viaDestructuring).toEqual(mockApiResult);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
    });

    it('should throw an error if return record is not found in mock fallback', async () => {
      await expect(completeReturnClaim('non-existent-id')).rejects.toThrow(
        'Data retur pembelian dengan ID non-existent-id tidak ditemukan.'
      );
    });

    it('should reject claim completion if return_type is not PIUTANG_PENGGANTIAN', async () => {
      const ret = await createPurchaseReturn({
        return_date: '2026-10-30',
        supplier_name: 'Wings Food',
        return_type: 'BARANG_RUSAK',
        items: [{ product_id: 'prod-2', qty: 1, cost_per_unit: 30000 }],
      });

      await expect(completeReturnClaim(ret.id)).rejects.toThrow(
        'Hanya retur bertipe PIUTANG_PENGGANTIAN yang dapat diselesaikan klaim penggantian barangnya (tipe saat ini: BARANG_RUSAK).'
      );
    });

    it('should successfully complete claim in fallback mode: update claim_status to SELESAI_DIGANTI and restock products', async () => {
      const ret = await createPurchaseReturn({
        return_date: '2026-10-30',
        supplier_name: 'PT Indofood Sukses Makmur',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 3, cost_per_unit: 70000 }],
      });

      expect(getMockReturnProducts().find((p) => p.id === 'prod-1')?.stock).toBe(4);

      const claimResult = await completeReturnClaim(
        ret.id,
        'user-uuid-1',
        'Barang pengganti telah diterima dalam kondisi prima.'
      );

      expect(claimResult.success).toBe(true);
      expect(claimResult.claim_status).toBe('SELESAI_DIGANTI');
      expect(claimResult.items_restocked).toBe(1);
      expect(claimResult.total_restocked_qty).toBe(3);
      expect(claimResult.completed_at).toBeDefined();

      expect(getMockReturnProducts().find((p) => p.id === 'prod-1')?.stock).toBe(7);

      const updatedDetail = await getPurchaseReturnDetail(ret.id);
      expect(updatedDetail?.claim_status).toBe('SELESAI_DIGANTI');
      expect(updatedDetail?.replacement_received_at).toBeDefined();
    });

    it('should enforce idempotency: reject duplicate completion if claim is already SELESAI_DIGANTI', async () => {
      const ret = await createPurchaseReturn({
        return_date: '2026-10-30',
        supplier_name: 'PT Indofood',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 70000 }],
      });

      await completeReturnClaim(ret.id);

      await expect(completeReturnClaim(ret.id)).rejects.toThrow(
        'Status klaim retur bukan MENUNGGU_PENGGANTIAN (status saat ini: SELESAI_DIGANTI). Klaim sudah diproses sebelumnya.'
      );
    });
  });

  describe('getPurchaseReturns & getPurchaseReturnDetail', () => {
    it('should fetch returns from GET /api/purchase-returns', async () => {
      mockedApiFetch.mockResolvedValueOnce({
        returns: [
          {
            id: 'ret-1',
            return_number: 'RB2611-0001',
            return_date: '2026-11-10',
            supplier_name: 'PT Sumber Makmur',
            return_type: 'PIUTANG_PENGGANTIAN',
            claim_status: 'MENUNGGU_PENGGANTIAN',
            total_amount: 100000,
            created_at: '2026-11-10T08:00:00Z',
            updated_at: '2026-11-10T08:00:00Z',
            items: [
              {
                id: 'item-1',
                return_id: 'ret-1',
                product_id: 'prod-1',
                product_name: 'Beras',
                sku: 'BRS-01',
                qty: 1,
                cost_per_unit: 100000,
                subtotal: 100000,
              },
            ],
          },
        ],
      });

      const list = await getPurchaseReturns();
      expect(list).toHaveLength(1);
      expect(list[0].return_number).toBe('RB2611-0001');
      expect(list[0].items?.[0].sku).toBe('BRS-01');
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/purchase-returns', { method: 'GET' });
    });

    it('should return null from getPurchaseReturnDetail when API returns 404', async () => {
      mockedApiFetch.mockRejectedValueOnce(makeApiError(404, 'Not found'));

      const detail = await getPurchaseReturnDetail('missing-id');
      expect(detail).toBeNull();
    });

    it('should list returns in reverse chronological order in mock fallback mode', async () => {
      await createPurchaseReturn({
        return_number: 'RET/202610/0001',
        return_date: '2026-10-25',
        supplier_name: 'Supplier A',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 1, cost_per_unit: 70000 }],
      });

      await createPurchaseReturn({
        return_number: 'RET/202610/0002',
        return_date: '2026-10-28',
        supplier_name: 'Supplier B',
        return_type: 'BARANG_RUSAK',
        items: [{ product_id: 'prod-2', qty: 2, cost_per_unit: 30000 }],
      });

      const list = await getPurchaseReturns();
      expect(list.length).toBe(2);
      expect(list[0].return_number).toBe('RET/202610/0002');
      expect(list[1].return_number).toBe('RET/202610/0001');
    });

    it('should return null for getPurchaseReturnDetail when id does not exist', async () => {
      const detail = await getPurchaseReturnDetail('not-found-id');
      expect(detail).toBeNull();
    });

    it('should return full detail with items populated', async () => {
      const ret = await createPurchaseReturn({
        return_number: 'RET/202610/0010',
        return_date: '2026-10-30',
        supplier_name: 'Supplier C',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 70000, reason: 'Pecah botol' }],
      });

      const detail = await getPurchaseReturnDetail(ret.id);
      expect(detail).not.toBeNull();
      expect(detail?.return_number).toBe('RET/202610/0010');
      expect(detail?.items?.length).toBe(1);
      expect(detail?.items?.[0].product_name).toBe('Beras Premium 5kg');
      expect(detail?.items?.[0].reason).toBe('Pecah botol');
    });
  });

  describe('updatePurchaseReturn', () => {
    it('should call PUT /api/purchase-returns/:id and return updated data when API succeeds', async () => {
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        data: {
          id: 'ret-1',
          return_number: 'RB2611-0001-REV',
          return_date: '2026-11-10',
          supplier_name: 'Supplier A',
          return_type: 'PIUTANG_PENGGANTIAN',
          claim_status: 'MENUNGGU_PENGGANTIAN',
          total_amount: 70000,
          notes: 'Catatan diperbarui',
          created_at: '2026-11-10T00:00:00Z',
          updated_at: '2026-11-11T00:00:00Z',
          items: [],
        },
      });

      const updated = await updatePurchaseReturn(
        'ret-1',
        { return_number: 'RB2611-0001-REV', notes: 'Catatan diperbarui' },
        'user-1',
        'Koreksi nomor retur dan catatan'
      );

      expect(updated.return_number).toBe('RB2611-0001-REV');
      expect(updated.notes).toBe('Catatan diperbarui');
      expect(mockedApiFetch).toHaveBeenCalledWith(
        '/api/purchase-returns/ret-1',
        expect.objectContaining({ method: 'PUT' })
      );
    });

    it('should reject update if returnId is empty', async () => {
      await expect(updatePurchaseReturn('', { notes: 'Catatan baru' })).rejects.toThrow(
        'ID retur pembelian harus disertakan.'
      );
    });

    it('should reject update if change reason is too short', async () => {
      const ret = await createPurchaseReturn({
        return_date: '2026-10-30',
        supplier_name: 'Supplier A',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 1, cost_per_unit: 70000 }],
      });

      await expect(
        updatePurchaseReturn(ret.id, { notes: 'Catatan baru' }, 'user-1', 'pendek')
      ).rejects.toThrow('Alasan perubahan minimal 10 karakter.');
    });

    it('should allow update with exactly 10 characters change reason', async () => {
      const ret = await createPurchaseReturn({
        return_date: '2026-10-30',
        supplier_name: 'Supplier A',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 1, cost_per_unit: 70000 }],
      });

      const updated = await updatePurchaseReturn(
        ret.id,
        { notes: 'Updated notes' },
        'user-1',
        '1234567890'
      );
      expect(updated.notes).toBe('Updated notes');
    });

    it('should reject update if claim is already SELESAI_DIGANTI', async () => {
      const ret = await createPurchaseReturn({
        return_date: '2026-10-30',
        supplier_name: 'Supplier A',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 1, cost_per_unit: 70000 }],
      });

      await completeReturnClaim(ret.id);

      await expect(
        updatePurchaseReturn(
          ret.id,
          { notes: 'Perubahan baru' },
          'user-1',
          'Alasan perubahan yang cukup panjang'
        )
      ).rejects.toThrow('Retur pembelian yang klaimnya sudah selesai tidak dapat diubah.');
    });

    it('should successfully update return info when still pending', async () => {
      const ret = await createPurchaseReturn({
        return_date: '2026-10-30',
        supplier_name: 'Supplier A',
        original_invoice_number: 'INV-001',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 1, cost_per_unit: 70000 }],
      });

      const updated = await updatePurchaseReturn(
        ret.id,
        {
          notes: 'Update keterangan retur klaim garansi supplier',
          original_invoice_number: 'INV-001-REV',
        },
        'user-1',
        'Koreksi nomor faktur asli dari distributor'
      );

      expect(updated.notes).toBe('Update keterangan retur klaim garansi supplier');
      expect(updated.original_invoice_number).toBe('INV-001-REV');
    });
  });

  describe('shouldFallback & ApiError tolerance', () => {
    it('should identify undefined_column (code 42703) and column does not exist as fallbackable, while rejecting ApiError', () => {
      expect(
        shouldFallback({ code: '42703', message: 'column products_2.barcode does not exist' })
      ).toBe(true);
      expect(shouldFallback({ message: 'column products_2.barcode does not exist' })).toBe(true);
      expect(
        shouldFallback({ code: '42P01', message: 'relation public.purchase_returns does not exist' })
      ).toBe(true);
      expect(shouldFallback(makeApiError(409, 'Conflict'))).toBe(false);
      expect(shouldFallback(null)).toBe(false);
    });
  });

  describe('Pagination Calculation & Slicing Logic', () => {
    const calculatePagination = (totalItems: number, currentPage: number, pageSize: number) => {
      const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
      const validPage = Math.max(1, Math.min(currentPage, totalPages));
      const startIndex = (validPage - 1) * pageSize;
      const endIndex = Math.min(startIndex + pageSize, totalItems);
      return { totalPages, validPage, startIndex, endIndex };
    };

    it('should calculate correct pages and bounds for empty items list', () => {
      const res = calculatePagination(0, 1, 10);
      expect(res.totalPages).toBe(1);
      expect(res.startIndex).toBe(0);
      expect(res.endIndex).toBe(0);
    });

    it('should calculate correct bounds for 10, 25, 50, and 100 pageSize options', () => {
      const total = 55;
      expect(calculatePagination(total, 1, 10)).toEqual({
        totalPages: 6,
        validPage: 1,
        startIndex: 0,
        endIndex: 10,
      });
      expect(calculatePagination(total, 6, 10)).toEqual({
        totalPages: 6,
        validPage: 6,
        startIndex: 50,
        endIndex: 55,
      });
      expect(calculatePagination(total, 1, 25)).toEqual({
        totalPages: 3,
        validPage: 1,
        startIndex: 0,
        endIndex: 25,
      });
      expect(calculatePagination(total, 3, 25)).toEqual({
        totalPages: 3,
        validPage: 3,
        startIndex: 50,
        endIndex: 55,
      });
      expect(calculatePagination(total, 1, 50)).toEqual({
        totalPages: 2,
        validPage: 1,
        startIndex: 0,
        endIndex: 50,
      });
      expect(calculatePagination(total, 2, 50)).toEqual({
        totalPages: 2,
        validPage: 2,
        startIndex: 50,
        endIndex: 55,
      });
      expect(calculatePagination(total, 1, 100)).toEqual({
        totalPages: 1,
        validPage: 1,
        startIndex: 0,
        endIndex: 55,
      });
    });

    it('should clamp page numbers exceeding totalPages safely', () => {
      const total = 12;
      const res = calculatePagination(total, 99, 10);
      expect(res.validPage).toBe(2);
      expect(res.startIndex).toBe(10);
      expect(res.endIndex).toBe(12);
    });
  });
});
