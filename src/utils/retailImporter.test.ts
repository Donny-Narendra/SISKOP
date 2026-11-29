import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as XLSX from 'xlsx';
import { parseExcelSaleDate, parseHistoricalSalesExcel } from './retailImporter';
import { fetchAllPaged, importHistoricalSalesBatch } from '../services/retail-report.service';
import { supabase } from '../lib/supabaseClient';

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
  },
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

  it('importHistoricalSalesBatch chunks products, cleanup, sales, and sale_items at CHUNK_SIZE = 100', async () => {
    const invoices = Array.from({ length: 210 }, (_, idx) => ({
      notaNo: `NOTA-${idx + 1}`,
      saleDate: '2026-05-04',
      totalAmount: 10000,
      totalQty: 2,
      items: [
        {
          sku: `SKU-${idx % 120}`,
          name: `Item ${idx % 120}`,
          quantity: 2,
          salePrice: 5000,
          buyPrice: 3000,
          subtotal: 10000,
        },
      ],
    }));

    const productUpsertCalls: number[] = [];
    const salesInsertCalls: number[] = [];
    const saleItemsInsertCalls: number[] = [];

    const mockFrom = supabase.from as any;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'products') {
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({
              data: [
                { id: 'p-0', sku: 'SKU-0', name: 'Item 0', buy_price: 3000, sell_price: 5000 },
              ],
              error: null,
            }),
          }),
          upsert: vi.fn().mockImplementation((batch: any[]) => {
            productUpsertCalls.push(batch.length);
            return Promise.resolve({ error: null });
          }),
        };
      }
      if (table === 'sales') {
        return {
          select: vi.fn().mockReturnValue({
            in: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          }),
          insert: vi.fn().mockImplementation((batch: any[]) => {
            salesInsertCalls.push(batch.length);
            return {
              select: vi.fn().mockResolvedValue({
                data: batch.map((b, i) => ({ id: `sale-${salesInsertCalls.length}-${i}`, sale_number: b.sale_number })),
                error: null,
              }),
            };
          }),
        };
      }
      if (table === 'sale_items') {
        return {
          insert: vi.fn().mockImplementation((batch: any[]) => {
            saleItemsInsertCalls.push(batch.length);
            return Promise.resolve({ error: null });
          }),
        };
      }
      return {};
    });

    const progressUpdates: number[] = [];
    const result = await importHistoricalSalesBatch(
      invoices,
      { syncToCashFlow: false },
      (p) => progressUpdates.push(p.processedRows)
    );

    expect(result.importedInvoices).toBe(210);
    expect(result.importedItems).toBe(210);
    expect(productUpsertCalls).toEqual([100, 19]); // 120 unique SKUs minus 1 existing = 119
    expect(salesInsertCalls).toEqual([100, 100, 10]);
    expect(saleItemsInsertCalls).toEqual([100, 100, 10]);
    expect(progressUpdates.length).toBeGreaterThan(0);
  });
});
