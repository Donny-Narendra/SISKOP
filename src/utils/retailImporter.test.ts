import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as XLSX from 'xlsx';
import { parseExcelSaleDate, parseHistoricalSalesExcel } from './retailImporter';
import { fetchAllPaged, importHistoricalSalesBatch } from '../services/retail-report.service';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('retailImporter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('parses DD/MM/YYYY, YYYY-MM-DD, and Excel serial dates into YYYY-MM-DD', () => {
    expect(parseExcelSaleDate('04/05/2026')).toBe('2026-05-04');
    expect(parseExcelSaleDate('2026-11-27')).toBe('2026-11-27');
    // Excel serial 46146 -> 2026-05-04
    expect(parseExcelSaleDate(46146)).toBe('2026-05-04');
  });

  it('parses 5,100+ Excel rows and groups them accurately by no. nota', async () => {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 5100; i++) {
      const notaIdx = Math.floor(i / 3) + 1;
      rows.push({
        sku: `899000${String(i % 250).padStart(4, '0')}`,
        name: `Produk ${i % 250}`,
        'no. nota': `INV-${String(notaIdx).padStart(5, '0')}`,
        'sale date': '04/05/2026',
        'Sale Quantity': 2,
        'sale price': 5000,
        'buy price': 3500,
      });
    }

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const arrayBuffer = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const fakeFile = {
      name: 'sales_5100.xlsx',
      arrayBuffer: async () => arrayBuffer,
    } as unknown as File;

    const parsed = await parseHistoricalSalesExcel(fakeFile);

    expect(parsed.totalItemRows).toBe(5100);
    expect(parsed.totalInvoices).toBe(1700);
    expect(parsed.totalOmzet).toBe(5100 * 2 * 5000);
    expect(parsed.minDate).toBe('2026-05-04');
    expect(parsed.maxDate).toBe('2026-05-04');
  });
});

describe('fetchAllPaged & importHistoricalSalesBatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetchAllPaged fetches all pages beyond 1,000 rows until page < 1000', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }));
    const page2 = Array.from({ length: 1000 }, (_, i) => ({ id: 1001 + i }));
    const page3 = Array.from({ length: 350 }, (_, i) => ({ id: 2001 + i }));

    const rangeMock = vi
      .fn()
      .mockResolvedValueOnce({ data: page1, error: null })
      .mockResolvedValueOnce({ data: page2, error: null })
      .mockResolvedValueOnce({ data: page3, error: null });

    const all = await fetchAllPaged(() => ({ range: rangeMock }));

    expect(all).toHaveLength(2350);
    expect(rangeMock).toHaveBeenNthCalledWith(1, 0, 999);
    expect(rangeMock).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(rangeMock).toHaveBeenNthCalledWith(3, 2000, 2999);
  });

  it('importHistoricalSalesBatch returns empty summary for empty invoices and throws explicit D1 unavailability for non-empty batch', async () => {
    const emptyResult = await importHistoricalSalesBatch([], { syncToCashFlow: false });
    expect(emptyResult).toEqual({
      importedInvoices: 0,
      importedItems: 0,
      createdProducts: 0,
      replacedInvoices: 0,
      syncedCashFlowCount: 0,
    });
    expect(apiFetch).not.toHaveBeenCalled();

    const invoices = [
      {
        notaNo: 'NOTA-1',
        saleDate: '2026-05-04',
        totalAmount: 10000,
        totalQty: 2,
        items: [
          {
            sku: 'SKU-1',
            name: 'Item 1',
            quantity: 2,
            salePrice: 5000,
            buyPrice: 3000,
            subtotal: 10000,
          },
        ],
      },
    ];

    await expect(
      importHistoricalSalesBatch(invoices, { syncToCashFlow: false })
    ).rejects.toThrow(
      'Impor batch riwayat penjualan historis belum tersedia pada endpoint Cloudflare D1 saat ini.'
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
