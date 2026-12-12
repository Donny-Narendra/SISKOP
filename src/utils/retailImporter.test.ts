import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as XLSX from 'xlsx';
import {
  parseExcelSaleDate,
  tryParseExcelSaleDate,
  parseHistoricalSalesExcel,
  applyExistingInvoicesToSalesAnalysis,
  type ParsedSalesInvoice,
} from './retailImporter';
import { generateDeterministicAutoSku } from './autoSku';
import {
  fetchAllPaged,
  checkDuplicateHistoricalSalesInvoices,
  importHistoricalSalesBatch,
  type HistoricalSalesImportProgress,
} from '../services/retail-report.service';
import { apiFetch } from '../lib/apiClient';
import * as masterSyncCache from './masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

function buildExcelFile(rows: Record<string, unknown>[], fileName = 'test.xlsx'): File {
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const arrayBuffer = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

  return {
    name: fileName,
    arrayBuffer: async () => arrayBuffer,
  } as unknown as File;
}

describe('retailImporter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('parses DD/MM/YYYY, YYYY-MM-DD, and Excel serial dates into YYYY-MM-DD and rejects invalid dates', () => {
    expect(parseExcelSaleDate('04/05/2026')).toBe('2026-05-04');
    expect(parseExcelSaleDate('2026-11-27')).toBe('2026-11-27');
    // Excel serial 46146 -> 2026-05-04
    expect(parseExcelSaleDate(46146)).toBe('2026-05-04');

    expect(tryParseExcelSaleDate('')).toBeNull();
    expect(tryParseExcelSaleDate('bukan-tanggal')).toBeNull();
    expect(tryParseExcelSaleDate('31/02/2026')).toBeNull();
    expect(tryParseExcelSaleDate('0')).toBeNull();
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

    const fakeFile = buildExcelFile(rows, 'sales_5100.xlsx');
    const parsed = await parseHistoricalSalesExcel(fakeFile);

    expect(parsed.totalItemRows).toBe(5100);
    expect(parsed.totalInvoices).toBe(1700);
    expect(parsed.totalOmzet).toBe(5100 * 2 * 5000);
    expect(parsed.minDate).toBe('2026-05-04');
    expect(parsed.maxDate).toBe('2026-05-04');
    expect(parsed.totalRawRows).toBe(5100);
    expect(parsed.validRowCount).toBe(5100);
    expect(parsed.skippedRows).toBe(0);
    expect(parsed.mergedRows).toBe(0);
    expect(parsed.totalRawRows).toBe(
      parsed.validRowCount + parsed.skippedRows + parsed.mergedRows
    );
  });

  it('memoizes deterministic Auto-SKU matching product catalog across invoices and skips blank SKU when autoSkuWhenEmpty is false', async () => {
    const expectedAutoSku = generateDeterministicAutoSku('FOTOCOPY F4');
    const file = buildExcelFile([
      {
        sku: '',
        name: '  Fotocopy   F4 ',
        'no. nota': 'INV-AUTO-1',
        'sale date': '04/05/2026',
        'Sale Quantity': 3,
        'sale price': 500,
        'buy price': 250,
      },
      {
        sku: '',
        name: 'FOTOCOPY F4',
        'no. nota': 'INV-AUTO-2',
        'sale date': '05/05/2026',
        'Sale Quantity': 5,
        'sale price': 500,
        'buy price': 250,
      },
      {
        sku: '8991112223334',
        name: 'Pulpen Hitam',
        'no. nota': 'INV-AUTO-2',
        'sale date': '05/05/2026',
        'Sale Quantity': 1,
        'sale price': 3000,
        'buy price': 2000,
      },
    ]);

    const parsedAuto = await parseHistoricalSalesExcel(file, {
      autoSkuWhenEmpty: true,
    });
    expect(parsedAuto.autoSkuCount).toBe(2);
    expect(parsedAuto.validRowCount).toBe(3);
    expect(parsedAuto.invoices[0].items[0].sku).toBe(expectedAutoSku);
    expect(parsedAuto.invoices[0].items[0].isAutoSku).toBe(true);
    expect(parsedAuto.invoices[1].items[0].sku).toBe(expectedAutoSku);
    expect(parsedAuto.invoices[1].items[0].isAutoSku).toBe(true);
    expect(parsedAuto.invoices[1].items[1].sku).toBe('8991112223334');
    expect(parsedAuto.invoices[1].items[1].isAutoSku).toBeUndefined();

    const parsedManual = await parseHistoricalSalesExcel(file, {
      autoSkuWhenEmpty: false,
    });
    expect(parsedManual.autoSkuCount).toBe(0);
    expect(parsedManual.skippedRows).toBe(2);
    expect(parsedManual.validRowCount).toBe(1);
    expect(parsedManual.analyzedRows[0].status).toBe('SKIPPED');
    expect(parsedManual.analyzedRows[0].reasonCode).toBe('EMPTY_SKU');
    expect(parsedManual.analyzedRows[1].status).toBe('SKIPPED');
    expect(parsedManual.analyzedRows[1].reasonCode).toBe('EMPTY_SKU');
    expect(parsedManual.analyzedRows[2].status).toBe('VALID');
  });

  it('audits all skip & merge discrepancies accurately and reconciles totalRawRows === validRowCount + skippedRows + mergedRows', async () => {
    const file = buildExcelFile([
      // Row 2: blank row -> EMPTY_ROW
      {
        sku: '',
        name: '',
        'no. nota': '',
        'sale date': '',
        'Sale Quantity': '',
        'sale price': '',
        'buy price': '',
      },
      // Row 3: blank no. nota -> EMPTY_NOTA
      {
        sku: 'SKU-1',
        name: 'Item 1',
        'no. nota': '',
        'sale date': '04/05/2026',
        'Sale Quantity': 1,
        'sale price': 5000,
        'buy price': 3000,
      },
      // Row 4: invalid date -> INVALID_SALE_DATE
      {
        sku: 'SKU-1',
        name: 'Item 1',
        'no. nota': 'INV-BAD-DATE',
        'sale date': 'tanggal-ngaco',
        'Sale Quantity': 1,
        'sale price': 5000,
        'buy price': 3000,
      },
      // Row 5: both sku and name empty -> EMPTY_SKU_AND_NAME
      {
        sku: '',
        name: '',
        'no. nota': 'INV-NO-ITEM',
        'sale date': '04/05/2026',
        'Sale Quantity': 1,
        'sale price': 5000,
        'buy price': 3000,
      },
      // Row 6: qty <= 0 -> INVALID_QTY
      {
        sku: 'SKU-1',
        name: 'Item 1',
        'no. nota': 'INV-QTY-0',
        'sale date': '04/05/2026',
        'Sale Quantity': 0,
        'sale price': 5000,
        'buy price': 3000,
      },
      // Row 7: negative sale price -> NEGATIVE_PRICE
      {
        sku: 'SKU-1',
        name: 'Item 1',
        'no. nota': 'INV-NEG-PRICE',
        'sale date': '04/05/2026',
        'Sale Quantity': 2,
        'sale price': -1500,
        'buy price': 1000,
      },
      // Row 8: VALID item in INV-OK
      {
        sku: 'SKU-A',
        name: 'Barang A',
        'no. nota': 'INV-OK',
        'sale date': '04/05/2026',
        'Sale Quantity': 2,
        'sale price': 5000,
        'buy price': 3000,
      },
      // Row 9: Duplicate SKU-A same price in INV-OK -> MERGED_DUPLICATE_ITEM
      {
        sku: 'SKU-A',
        name: 'Barang A',
        'no. nota': 'INV-OK',
        'sale date': '04/05/2026',
        'Sale Quantity': 3,
        'sale price': 5000,
        'buy price': 3000,
      },
      // Row 10: Different date on INV-OK -> MERGED_INVOICE_DATE_CONFLICT
      {
        sku: 'SKU-B',
        name: 'Barang B',
        'no. nota': 'INV-OK',
        'sale date': '05/05/2026',
        'Sale Quantity': 1,
        'sale price': 8000,
        'buy price': 6000,
      },
    ]);

    const parsed = await parseHistoricalSalesExcel(file);

    expect(parsed.totalRawRows).toBe(9);
    expect(parsed.skippedRows).toBe(6);
    expect(parsed.validRowCount).toBe(1);
    expect(parsed.mergedRows).toBe(2);
    expect(parsed.totalRawRows).toBe(
      parsed.validRowCount + parsed.skippedRows + parsed.mergedRows
    );

    expect(parsed.analyzedRows.map((r) => r.excelRowNumber)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(parsed.analyzedRows[0].reasonCode).toBe('EMPTY_ROW');
    expect(parsed.analyzedRows[1].reasonCode).toBe('EMPTY_NOTA');
    expect(parsed.analyzedRows[2].reasonCode).toBe('INVALID_SALE_DATE');
    expect(parsed.analyzedRows[3].reasonCode).toBe('EMPTY_SKU_AND_NAME');
    expect(parsed.analyzedRows[4].reasonCode).toBe('INVALID_QTY');
    expect(parsed.analyzedRows[5].reasonCode).toBe('NEGATIVE_PRICE');
    expect(parsed.analyzedRows[6].status).toBe('VALID');
    expect(parsed.analyzedRows[7].reasonCode).toBe('MERGED_DUPLICATE_ITEM');
    expect(parsed.analyzedRows[8].reasonCode).toBe('MERGED_INVOICE_DATE_CONFLICT');

    expect(parsed.totalInvoices).toBe(1);
    expect(parsed.totalItemRows).toBe(2); // SKU-A (qty 5) + SKU-B (qty 1)
    expect(parsed.invoices[0].items[0].quantity).toBe(5);
    expect(parsed.invoices[0].items[0].subtotal).toBe(25000);
    expect(parsed.invoices[0].totalAmount).toBe(33000);
    expect(parsed.totalOmzet).toBe(33000);

    expect(parsed.skipSummaryByReason.EMPTY_ROW?.count).toBe(1);
    expect(parsed.skipSummaryByReason.MERGED_DUPLICATE_ITEM?.count).toBe(1);
    expect(parsed.skipSummaryByReason.MERGED_INVOICE_DATE_CONFLICT?.count).toBe(1);
  });

  it('returns empty invoices without throwing when all rows are skipped so UI can export Marked Excel', async () => {
    const file = buildExcelFile([
      {
        sku: 'SKU-X',
        name: 'Item X',
        'no. nota': '',
        'sale date': '04/05/2026',
        'Sale Quantity': 1,
        'sale price': 1000,
        'buy price': 500,
      },
    ]);

    const parsed = await parseHistoricalSalesExcel(file);
    expect(parsed.totalRawRows).toBe(1);
    expect(parsed.skippedRows).toBe(1);
    expect(parsed.invoices).toEqual([]);
    expect(parsed.analyzedRows).toHaveLength(1);
    expect(parsed.analyzedRows[0].status).toBe('SKIPPED');
  });

  it('applyExistingInvoicesToSalesAnalysis tags matching notaNo rows as ALREADY_IMPORTED', async () => {
    const file = buildExcelFile([
      {
        sku: 'SKU-1',
        name: 'Item 1',
        'no. nota': 'INV-DUP-1',
        'sale date': '04/05/2026',
        'Sale Quantity': 2,
        'sale price': 5000,
        'buy price': 3000,
      },
      {
        sku: 'SKU-2',
        name: 'Item 2',
        'no. nota': 'INV-NEW-2',
        'sale date': '04/05/2026',
        'Sale Quantity': 1,
        'sale price': 7000,
        'buy price': 4000,
      },
      {
        sku: 'SKU-3',
        name: 'Item 3',
        'no. nota': '',
        'sale date': '04/05/2026',
        'Sale Quantity': 1,
        'sale price': 1000,
        'buy price': 500,
      },
    ]);

    const parsed = await parseHistoricalSalesExcel(file);
    const tagged = applyExistingInvoicesToSalesAnalysis(parsed, ['INV-DUP-1']);

    expect(tagged.existingInvoiceNumbers).toEqual(['INV-DUP-1']);
    expect(tagged.analyzedRows[0].status).toBe('ALREADY_IMPORTED');
    expect(tagged.analyzedRows[0].reasonCode).toBe('ALREADY_IMPORTED');
    expect(tagged.analyzedRows[1].status).toBe('VALID');
    expect(tagged.analyzedRows[2].status).toBe('SKIPPED');
    expect(tagged.skipSummaryByReason.ALREADY_IMPORTED?.count).toBe(1);
    expect(tagged.skipSummaryByReason.EMPTY_NOTA?.count).toBe(1);
  });
});

describe('fetchAllPaged, checkDuplicateHistoricalSalesInvoices & importHistoricalSalesBatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

  it('checkDuplicateHistoricalSalesInvoices deduplicates client-side and chunks 500 invoices per request', async () => {
    const emptyRes = await checkDuplicateHistoricalSalesInvoices({ invoiceNumbers: [] });
    expect(emptyRes).toEqual({ existingInvoices: [], existingCount: 0 });
    expect(apiFetch).not.toHaveBeenCalled();

    const invoiceNumbers = Array.from({ length: 650 }, (_, idx) => `INV-${idx + 1}`);
    // Add client-side duplicates that should be deduplicated before POST
    invoiceNumbers.push('INV-1', 'INV-2');

    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ existingInvoices: ['INV-10', 'INV-20'], existingCount: 2 })
      .mockResolvedValueOnce({ existingInvoices: ['INV-600'], existingCount: 1 });

    const res = await checkDuplicateHistoricalSalesInvoices({
      minDate: '2026-05-01',
      maxDate: '2026-05-31',
      invoiceNumbers,
    });

    expect(apiFetch).toHaveBeenCalledTimes(2);
    const firstCallBody = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body));
    const secondCallBody = JSON.parse(String(vi.mocked(apiFetch).mock.calls[1][1]?.body));
    expect(vi.mocked(apiFetch).mock.calls[0][0]).toBe(
      '/api/reports/retail/import-sales/check-duplicates'
    );
    expect(firstCallBody.invoiceNumbers).toHaveLength(500);
    expect(secondCallBody.invoiceNumbers).toHaveLength(150);
    expect(res).toEqual({
      existingInvoices: ['INV-10', 'INV-20', 'INV-600'],
      existingCount: 3,
    });
  });

  it('importHistoricalSalesBatch returns zeroed result for empty input and sequentially chunks requests with cache invalidation', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    const emptyResult = await importHistoricalSalesBatch([], { syncToCashFlow: false });
    expect(emptyResult).toEqual({
      importedInvoices: 0,
      skippedExistingInvoices: 0,
      importedItems: 0,
      createdProducts: 0,
      replacedInvoices: 0,
      syncedCashFlowCount: 0,
    });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();

    const removeItemMock = vi.fn();
    vi.stubGlobal('localStorage', {
      removeItem: removeItemMock,
    });

    // Build 3 invoices with 120 items each (360 items total -> chunks of 240 + 120 items)
    const makeInvoice = (idx: number, itemCount: number): ParsedSalesInvoice => ({
      notaNo: `NOTA-${idx}`,
      saleDate: '2026-05-04',
      totalAmount: itemCount * 5000,
      totalQty: itemCount,
      items: Array.from({ length: itemCount }, (__, j) => ({
        sku: `SKU-${idx}-${j}`,
        name: `Item ${j}`,
        quantity: 1,
        salePrice: 5000,
        buyPrice: 3000,
        subtotal: 5000,
      })),
    });

    const invoices = [
      makeInvoice(1, 120),
      makeInvoice(2, 120),
      makeInvoice(3, 120),
    ];

    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        importedInvoices: 1,
        skippedExistingInvoices: 1,
        importedItems: 120,
        createdProducts: 3,
        replacedInvoices: 0,
        syncedCashFlowCount: 1,
      })
      .mockResolvedValueOnce({
        importedInvoices: 1,
        skippedExistingInvoices: 0,
        importedItems: 120,
        createdProducts: 2,
        replacedInvoices: 0,
        syncedCashFlowCount: 1,
      });

    const progressEvents: HistoricalSalesImportProgress[] = [];
    const result = await importHistoricalSalesBatch(
      invoices,
      { syncToCashFlow: true },
      (p) => progressEvents.push(p)
    );

    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiFetch).mock.calls[0][0]).toBe('/api/reports/retail/import-sales');
    const body1 = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body));
    const body2 = JSON.parse(String(vi.mocked(apiFetch).mock.calls[1][1]?.body));
    expect(body1.syncToCashFlow).toBe(true);
    expect(body1.invoices).toHaveLength(2); // 240 items <= 250
    expect(body2.invoices).toHaveLength(1); // 120 items

    expect(result).toEqual({
      importedInvoices: 2,
      skippedExistingInvoices: 1,
      importedItems: 240,
      createdProducts: 5,
      replacedInvoices: 0,
      syncedCashFlowCount: 2,
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith('products');
    expect(removeItemMock).toHaveBeenCalledWith('siskop_pos_catalog_cache_v1');
    expect(progressEvents[0].stage).toBe('sales');
    expect(progressEvents[progressEvents.length - 1].stage).toBe('done');
  });

  it('importHistoricalSalesBatch caps each chunk to <= 200 invoices even when each invoice has 1 item', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    const invoices: ParsedSalesInvoice[] = Array.from({ length: 250 }, (_, idx) => ({
      notaNo: `INV-SINGLE-${idx + 1}`,
      saleDate: '2026-05-04',
      totalAmount: 5000,
      totalQty: 1,
      items: [
        {
          sku: 'SKU-1',
          name: 'Item 1',
          quantity: 1,
          salePrice: 5000,
          buyPrice: 3000,
          subtotal: 5000,
        },
      ],
    }));

    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        importedInvoices: 200,
        skippedExistingInvoices: 0,
        importedItems: 200,
        createdProducts: 0,
        replacedInvoices: 0,
        syncedCashFlowCount: 0,
      })
      .mockResolvedValueOnce({
        importedInvoices: 50,
        skippedExistingInvoices: 0,
        importedItems: 50,
        createdProducts: 0,
        replacedInvoices: 0,
        syncedCashFlowCount: 0,
      });

    const result = await importHistoricalSalesBatch(invoices, { syncToCashFlow: false });

    expect(apiFetch).toHaveBeenCalledTimes(2);
    const body1 = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body));
    const body2 = JSON.parse(String(vi.mocked(apiFetch).mock.calls[1][1]?.body));
    expect(body1.invoices).toHaveLength(200);
    expect(body2.invoices).toHaveLength(50);
    expect(result.importedInvoices).toBe(250);
    expect(result.importedItems).toBe(250);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
