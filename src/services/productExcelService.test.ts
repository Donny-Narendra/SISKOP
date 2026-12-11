import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ExcelJS from 'exceljs';
import { exportProductTemplate, parseProductUpload, batchUpsertProducts } from './productExcelService';
import { generateDeterministicAutoSku, importProductsFromExcel } from './productService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('productExcelService', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  });

  describe('exportProductTemplate', () => {
    it('should generate template Excel with 8 columns including kategori and Daftar Kategori sheet', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        categories: [{ id: 'cat-1', name: 'Sembako' }],
      });

      let createdBlob: Blob | null = null;
      const mockClick = vi.fn();
      const mockAnchor = { href: '', download: '', click: mockClick };
      const mockCreateElement = vi.fn().mockImplementation((tag: string) => {
        if (tag === 'a') return mockAnchor;
        return {};
      });
      const mockRevokeObjectURL = vi.fn();
      const mockCreateObjectURL = vi.fn().mockImplementation((blob: Blob) => {
        createdBlob = blob;
        return 'blob:mock-template-url';
      });

      (globalThis as any).document = {
        createElement: mockCreateElement,
      };
      (globalThis as any).window = {
        URL: {
          createObjectURL: mockCreateObjectURL,
          revokeObjectURL: mockRevokeObjectURL,
        },
      };

      await exportProductTemplate();

      expect(apiFetch).toHaveBeenCalledWith('/api/products/categories', { method: 'GET' });
      expect(mockCreateElement).toHaveBeenCalledWith('a');
      expect(mockAnchor.download).toBe('template_katalog_produk.xlsx');
      expect(mockClick).toHaveBeenCalled();
      expect(mockRevokeObjectURL).toHaveBeenCalledWith('blob:mock-template-url');

      expect(createdBlob).not.toBeNull();
      const arrayBuffer = await createdBlob!.arrayBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(arrayBuffer);

      const sheet = workbook.getWorksheet('Template Produk');
      expect(sheet).toBeDefined();

      const headers: string[] = [];
      sheet!.getRow(1).eachCell((cell) => {
        headers.push(String(cell.value).trim());
      });

      expect(headers).toEqual([
        'sku',
        'nama_produk',
        'kategori',
        'satuan',
        'harga_beli',
        'harga_jual',
        'stok_awal',
        'min_stok_alert',
      ]);
      expect(headers.length).toBe(8);

      // Verify placeholder rows exist and have proper data
      expect(sheet!.rowCount).toBeGreaterThanOrEqual(3); // 1 header + 2 placeholder rows
      const row2Sku = sheet!.getRow(2).getCell(1).value;
      const row2Name = sheet!.getRow(2).getCell(2).value;
      const row2Category = sheet!.getRow(2).getCell(3).value;
      expect(row2Sku).toBe('1234567890123');
      expect(row2Name).toBe('Minyak Cengkeh 50ml');
      expect(row2Category).toBe('Sembako');

      const catSheet = workbook.getWorksheet('Daftar Kategori');
      expect(catSheet).toBeDefined();
      expect(catSheet!.getRow(2).getCell(1).value).toBe('Sembako');
    });
  });

  describe('parseProductUpload', () => {
    async function createMockExcelFile(headers: string[], rows: any[][]): Promise<File> {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Sheet1');

      sheet.addRow(headers);
      for (const row of rows) {
        sheet.addRow(row);
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      return new File([blob], 'test_products.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    }

    it('should successfully parse 7-column Excel without category, mapping categoryName to null', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/products') {
          return {
            products: [
              {
                id: 'prod-existing',
                sku: 'SKU-002',
                name: 'Produk Eksisting',
                unit: 'pcs',
                buy_price: 15000,
                sell_price: 20000,
                stock: 10,
                min_stock_alert: 5,
                is_active: true,
              },
            ],
          };
        }
        if (url === '/api/products/categories') {
          return { categories: [] };
        }
        return {};
      });

      const headers = ['sku', 'nama_produk', 'satuan', 'harga_beli', 'harga_jual', 'stok_awal', 'min_stok_alert'];
      const rows = [
        ['SKU-001', 'Kopi Arabika 250g', 'pack', 25000, 35000, 50, 10],
        ['SKU-002', 'Produk Eksisting Update', 'pcs', 18000, 24000, 30, 8],
      ];

      const file = await createMockExcelFile(headers, rows);
      const result = await parseProductUpload(file);

      expect(apiFetch).toHaveBeenCalledWith('/api/products', { method: 'GET' });
      expect(apiFetch).toHaveBeenCalledWith('/api/products/categories', { method: 'GET' });
      expect(result.totalRows).toBe(2);
      expect(result.newCategoriesToCreate).toEqual([]);

      // Verify new product
      expect(result.newProducts).toHaveLength(1);
      const newProd = result.newProducts[0];
      expect(newProd.sku).toBe('SKU-001');
      expect(newProd.name).toBe('Kopi Arabika 250g');
      expect(newProd.categoryName).toBeNull();
      expect(newProd.unit).toBe('pack');
      expect(newProd.buy_price).toBe(25000);
      expect(newProd.sell_price).toBe(35000);
      expect(newProd.stock).toBe(50);
      expect(newProd.min_stock_alert).toBe(10);
      expect(newProd.is_active).toBe(true);

      // Verify updated product
      expect(result.updatedProducts).toHaveLength(1);
      const updatedProd = result.updatedProducts[0];
      expect(updatedProd.sku).toBe('SKU-002');
      expect(updatedProd.name).toBe('Produk Eksisting Update');
      expect(updatedProd.categoryName).toBeNull();
      expect(updatedProd.buy_price).toBe(18000);
      expect(updatedProd.sell_price).toBe(24000);
      expect(updatedProd.stock).toBe(30);
      expect(updatedProd.min_stock_alert).toBe(8);
      expect(updatedProd.is_active).toBe(true);
    });

    it('should throw validation error if mandatory column sku is missing', async () => {
      const headers = ['nama_produk', 'satuan', 'harga_beli', 'harga_jual', 'stok_awal', 'min_stok_alert'];
      const rows = [['Barang X', 'pcs', 1000, 2000, 10, 2]];

      const file = await createMockExcelFile(headers, rows);
      await expect(parseProductUpload(file)).rejects.toThrow(
        "Kolom wajib 'sku' tidak ditemukan pada template Excel."
      );
    });

    it('should throw validation error if mandatory column harga_jual is missing', async () => {
      const headers = ['sku', 'nama_produk', 'satuan', 'harga_beli', 'stok_awal', 'min_stok_alert'];
      const rows = [['SKU-009', 'Barang Y', 'pcs', 1000, 10, 2]];

      const file = await createMockExcelFile(headers, rows);
      await expect(parseProductUpload(file)).rejects.toThrow(
        "Kolom wajib 'harga_jual' tidak ditemukan pada template Excel."
      );
    });

    it('should auto-generate deterministic unique SKUs for blank-SKU rows, skip blank product names, and deduplicate explicit SKUs', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/products') return { products: [] };
        if (url === '/api/products/categories') return { categories: [] };
        return {};
      });

      const headers = ['sku', 'nama_produk', 'satuan', 'harga_beli', 'harga_jual', 'stok_awal', 'min_stok_alert'];
      const rows = [
        ['', 'FOTOCOPY F4', 'lembar', 200, 500, 100, 10],
        ['', 'FOTOCOPY F4', 'lembar', 250, 600, 50, 5],
        ['', 'HANDUK MERAH AKPOL', 'pcs', 25000, 35000, 20, 5],
        ['SKU-INVALID-NAME', '', 'pcs', 5000, 6000, 10, 2],
        ['', '', 'pcs', 0, 0, 0, 0],
        ['SKU-DUP', 'Barang Duplikat 1', 'pcs', 1000, 2000, 5, 1],
        ['SKU-DUP', 'Barang Duplikat Overwrite', 'pcs', 1500, 2500, 15, 3],
      ];

      const file = await createMockExcelFile(headers, rows);
      const result = await parseProductUpload(file);

      // 3 blank-SKU rows (kept with unique auto SKUs) + 1 deduplicated explicit SKU = 4
      expect(result.totalRows).toBe(4);
      expect(result.autoSkuCount).toBe(3);
      expect(result.newProducts).toHaveLength(4);

      const autoRows = result.newProducts.filter((p) => p.isAutoSku);
      expect(autoRows).toHaveLength(3);
      expect(autoRows[0].sku).toMatch(/^AUTO-FOTOCOPYF4-[0-9A-F]{4}$/);
      expect(autoRows[1].sku).toBe(`${autoRows[0].sku}-2`);
      expect(autoRows[2].sku).toMatch(/^AUTO-HANDUKMERAHA-[0-9A-F]{4}$/);

      // Ensure all generated + explicit SKUs are unique
      const uniqueSkus = new Set(result.newProducts.map((p) => p.sku.toUpperCase()));
      expect(uniqueSkus.size).toBe(4);

      // Explicit duplicate SKU keeps last row
      const dupRow = result.newProducts.find((p) => p.sku === 'SKU-DUP');
      expect(dupRow).toBeDefined();
      expect(dupRow!.isAutoSku).toBe(false);
      expect(dupRow!.name).toBe('Barang Duplikat Overwrite');
      expect(dupRow!.sell_price).toBe(2500);
      expect(dupRow!.stock).toBe(15);

      // Deterministic check: re-parsing the exact same file yields identical auto SKUs
      const secondResult = await parseProductUpload(file);
      expect(secondResult.newProducts.map((p) => p.sku)).toEqual(
        result.newProducts.map((p) => p.sku)
      );
    });

    it('should avoid collision when an explicit SKU matches a generated auto-SKU candidate', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/products') return { products: [] };
        if (url === '/api/products/categories') return { categories: [] };
        return {};
      });

      const expectedBaseSku = generateDeterministicAutoSku('FOTOCOPY F4', new Set<string>());
      const headers = ['sku', 'nama_produk', 'satuan', 'harga_beli', 'harga_jual', 'stok_awal', 'min_stok_alert'];
      const rows = [
        ['', 'FOTOCOPY F4', 'lembar', 200, 500, 10, 2],
        [expectedBaseSku, 'Barang Explicit Sama', 'pcs', 1000, 2000, 5, 1],
      ];

      const file = await createMockExcelFile(headers, rows);
      const result = await parseProductUpload(file);

      expect(result.totalRows).toBe(2);
      expect(result.autoSkuCount).toBe(1);
      const autoItem = result.newProducts.find((p) => p.isAutoSku);
      const explicitItem = result.newProducts.find((p) => !p.isAutoSku);
      expect(explicitItem?.sku).toBe(expectedBaseSku);
      expect(autoItem?.sku).toBe(`${expectedBaseSku}-2`);
    });

    it('should track analyzedRows with SKIPPED (EMPTY_ROW & EMPTY_NAME), MERGED_DUPLICATE, and VALID statuses matching totalRawRows accounting', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/products') return { products: [] };
        if (url === '/api/products/categories') {
          return { categories: [{ id: 'cat-1', name: 'Sembako' }] };
        }
        return {};
      });

      const headers = ['sku', 'nama_produk', 'kategori', 'satuan', 'harga_beli', 'harga_jual', 'stok_awal', 'min_stok_alert'];
      const rows = [
        ['', '', '', '', '', '', '', ''], // row 2: completely blank -> EMPTY_ROW (SKIPPED)
        ['SKU-NO-NAME', '', 'Sembako', 'pcs', 1000, 1500, 10, 2], // row 3: missing nama_produk -> EMPTY_NAME (SKIPPED)
        ['SKU-DUP', 'Produk Lama', 'Sembako', 'pcs', 2000, 3000, 5, 1], // row 4: superseded duplicate -> MERGED_DUPLICATE
        ['', 'Kopi Instan', 'KategoriAsing', 'sachet', 1200, 2000, 20, 5], // row 5: auto SKU + unmatched category -> VALID
        ['SKU-DUP', 'Produk Baru Menang', 'Sembako', 'pcs', 2500, 3500, 15, 3], // row 6: winning duplicate -> VALID
      ];

      const file = await createMockExcelFile(headers, rows);
      const result = await parseProductUpload(file);

      expect(result.totalRows).toBe(2);
      expect(result.totalRawRows).toBe(5);
      expect(result.skippedRows).toBe(2);
      expect(result.duplicateMergedCount).toBe(1);
      expect(result.unmatchedCategories).toEqual(['KategoriAsing']);

      const analyzed = result.analyzedRows ?? [];
      expect(analyzed).toHaveLength(5);
      expect(analyzed.map((r) => r.excelRowNumber)).toEqual([2, 3, 4, 5, 6]);

      expect(analyzed[0]).toMatchObject({
        excelRowNumber: 2,
        status: 'SKIPPED',
        reasonCode: 'EMPTY_ROW',
      });
      expect(analyzed[1]).toMatchObject({
        excelRowNumber: 3,
        status: 'SKIPPED',
        reasonCode: 'EMPTY_NAME',
        reasonLabel: 'Kolom nama_produk kosong',
      });
      expect(analyzed[2]).toMatchObject({
        excelRowNumber: 4,
        status: 'MERGED_DUPLICATE',
        reasonCode: 'MERGED_DUPLICATE_SKU',
      });
      expect(analyzed[3].status).toBe('VALID');
      expect(analyzed[3].data.sku).toMatch(/^AUTO-KOPIINSTAN-[0-9A-F]{4}$/);
      expect(analyzed[3].reasonLabel).toContain('SKU otomatis');
      expect(analyzed[3].reasonLabel).toContain('Kategori tidak terdaftar (dilewati)');

      expect(analyzed[4]).toMatchObject({
        excelRowNumber: 6,
        status: 'VALID',
        data: {
          sku: 'SKU-DUP',
          nama_produk: 'Produk Baru Menang',
        },
      });

      const validCount = analyzed.filter((r) => r.status === 'VALID').length;
      expect(validCount).toBe(result.totalRows);
      expect(result.totalRawRows).toBe(
        validCount + (result.skippedRows ?? 0) + (result.duplicateMergedCount ?? 0)
      );
    });
  });

  describe('importProductsFromExcel auto-SKU fallback', () => {
    it('should auto-generate unique deterministic SKUs when called directly with blank SKU rows', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const res = await importProductsFromExcel([
        { sku: '', nama_produk: 'FOTOCOPY F4', satuan: 'lembar', harga_beli: 200, harga_jual: 500, stok_awal: 10 },
        { sku: '', nama_produk: 'FOTOCOPY F4', satuan: 'lembar', harga_beli: 200, harga_jual: 500, stok_awal: 20 },
        { sku: '', nama_produk: '', satuan: 'pcs' },
      ]);

      expect(res).toEqual({ totalCount: 2, duplicateMergedCount: 0, totalBatches: 1 });
      const body = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(body.products).toHaveLength(2);
      expect(body.products[0].sku).toMatch(/^AUTO-FOTOCOPYF4-[0-9A-F]{4}$/);
      expect(body.products[1].sku).toBe(`${body.products[0].sku}-2`);
    });
  });

  describe('batchUpsertProducts', () => {
    it('should upsert products payload via POST /api/products without category_id when unspecified', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const parseResult = {
        newProducts: [
          {
            sku: 'SKU-A',
            name: 'Produk A',
            categoryName: null,
            unit: 'pcs',
            buy_price: 10000,
            sell_price: 12000,
            stock: 20,
            min_stock_alert: 5,
            is_active: true,
          },
        ],
        updatedProducts: [
          {
            sku: 'SKU-B',
            name: 'Produk B',
            categoryName: null,
            unit: 'botol',
            buy_price: 25000,
            sell_price: 30000,
            stock: 10,
            min_stock_alert: 2,
            is_active: true,
          },
        ],
        newCategoriesToCreate: [],
        totalRows: 2,
      };

      const res = await batchUpsertProducts(parseResult);

      expect(res).toEqual({ totalCount: 2, duplicateMergedCount: 0, totalBatches: 1 });
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/products', {
        method: 'POST',
        body: expect.any(String),
      });

      const body = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(body.products).toHaveLength(2);
      expect(body.products[0]).toMatchObject({
        sku: 'SKU-A',
        name: 'Produk A',
        unit: 'pcs',
        buy_price: 10000,
        sell_price: 12000,
        stock: 20,
        min_stock_alert: 5,
        is_active: true,
      });
      expect(body.products[0]).not.toHaveProperty('category_id');
      expect(body.products[1]).toMatchObject({
        sku: 'SKU-B',
        name: 'Produk B',
        unit: 'botol',
        buy_price: 25000,
        sell_price: 30000,
        stock: 10,
        min_stock_alert: 2,
        is_active: true,
      });
      expect(body.products[1]).not.toHaveProperty('category_id');
    });

    it('should do nothing if product list is empty', async () => {
      const res = await batchUpsertProducts({
        newProducts: [],
        updatedProducts: [],
        newCategoriesToCreate: [],
        totalRows: 0,
      });

      expect(res).toEqual({ totalCount: 0, duplicateMergedCount: 0, totalBatches: 0 });
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('should throw error when POST /api/products fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Database connection failed'));

      const parseResult = {
        newProducts: [
          {
            sku: 'SKU-ERR',
            name: 'Produk Error',
            categoryName: null,
            unit: 'pcs',
            buy_price: 1000,
            sell_price: 2000,
            stock: 5,
            min_stock_alert: 1,
            is_active: true,
          },
        ],
        updatedProducts: [],
        newCategoriesToCreate: [],
        totalRows: 1,
      };

      await expect(batchUpsertProducts(parseResult)).rejects.toThrow('Database connection failed');
    });
  });
});
