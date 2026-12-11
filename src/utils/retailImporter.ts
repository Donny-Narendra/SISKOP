import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import { resolveDeterministicAutoSkuForMap } from './autoSku';
import type { MarkedImportRowStatus } from './markedExcelAnalysisExporter';

export interface ParsedSalesItem {
  sku: string;
  name: string;
  quantity: number;
  salePrice: number;
  buyPrice: number;
  subtotal: number;
  isAutoSku?: boolean;
}

export interface ParsedSalesInvoice {
  notaNo: string;
  saleDate: string; // YYYY-MM-DD
  items: ParsedSalesItem[];
  totalAmount: number;
  totalQty: number;
}

export interface ParseHistoricalSalesOptions {
  autoSkuWhenEmpty?: boolean;
}

export interface AnalyzedSalesRow {
  excelRowNumber: number;
  sku: string;
  resolvedSku: string;
  isAutoSku: boolean;
  name: string;
  notaNo: string;
  saleDateRaw: string;
  resolvedSaleDate: string;
  quantityRaw: unknown;
  resolvedQuantity: number;
  salePriceRaw: unknown;
  resolvedSalePrice: number;
  buyPriceRaw: unknown;
  resolvedBuyPrice: number;
  estimatedValue: number;
  status: MarkedImportRowStatus;
  reasonCode: string;
  reasonLabel: string;
}

export interface ParsedHistoricalSalesResult {
  invoices: ParsedSalesInvoice[];
  totalItemRows: number;
  totalInvoices: number;
  totalOmzet: number;
  minDate: string;
  maxDate: string;
  skippedRows: number;
  totalRawRows: number;
  validRowCount: number;
  mergedRows: number;
  autoSkuCount: number;
  skipSummaryByReason: Record<string, { label: string; count: number }>;
  analyzedRows: AnalyzedSalesRow[];
  existingInvoiceNumbers?: string[];
}

const HEADER_ALIASES = {
  sku: ['sku', 'kode_barang', 'kode barang', 'barcode'],
  name: ['name', 'nama', 'nama_produk', 'nama produk', 'nama_barang', 'nama barang'],
  notaNo: ['no. nota', 'no nota', 'no_nota', 'nota', 'sale_number', 'no faktur', 'no. faktur'],
  saleDate: ['sale date', 'sale_date', 'tanggal', 'tgl', 'date'],
  quantity: ['sale quantity', 'sale_quantity', 'qty', 'quantity', 'jumlah'],
  salePrice: ['sale price', 'sale_price', 'harga_jual', 'harga jual', 'price', 'harga'],
  buyPrice: ['buy price', 'buy_price', 'harga_beli', 'harga beli', 'hpp', 'modal'],
} as const;

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function getLocalIsoDate(d = new Date()): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(year, month - 1, day);
  return (
    dt.getFullYear() === year &&
    dt.getMonth() === month - 1 &&
    dt.getDate() === day
  );
}

/**
 * Mencoba mengonversi nilai tanggal dari Excel (serial number, Date object, DD/MM/YYYY,
 * atau YYYY-MM-DD) menjadi string ISO YYYY-MM-DD. Mengembalikan null bila kosong atau tidak valid.
 */
export function tryParseExcelSaleDate(raw: unknown): string | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return getLocalIsoDate(raw);
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && isValidCalendarDate(parsed.y, parsed.m, parsed.d)) {
      const yyyy = String(parsed.y).padStart(4, '0');
      const mm = String(parsed.m).padStart(2, '0');
      const dd = String(parsed.d).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    }
    return null;
  }

  const str = String(raw ?? '').trim();
  if (!str) return null;

  // YYYY-MM-DD or YYYY/MM/DD (with optional time suffix)
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    if (!isValidCalendarDate(Number(y), Number(m), Number(d))) {
      return null;
    }
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY (with optional time suffix)
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:\s.*)?$/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    if (!isValidCalendarDate(Number(y), Number(m), Number(d))) {
      return null;
    }
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // Fallback Date.parse only for strings containing month names/letters (avoid plain numbers like "0")
  if (/[a-zA-Z]/.test(str)) {
    const parsedDate = new Date(str);
    if (!Number.isNaN(parsedDate.getTime())) {
      return getLocalIsoDate(parsedDate);
    }
  }

  return null;
}

/**
 * Mengonversi nilai tanggal dari Excel (serial number, Date object, DD/MM/YYYY, atau YYYY-MM-DD)
 * menjadi string ISO YYYY-MM-DD.
 */
export function parseExcelSaleDate(raw: unknown): string {
  return tryParseExcelSaleDate(raw) ?? getLocalIsoDate();
}

function tryParseNumericCell(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const str = String(raw ?? '').trim();
  if (!str) return null;
  // Remove currency symbols / spaces
  const cleaned = str.replace(/rp/gi, '').replace(/\s+/g, '');
  if (!cleaned) return null;

  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(cleaned)) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number(normalized);
    return Number.isFinite(num) ? num : null;
  }
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)) {
    const normalized = cleaned.replace(/,/g, '');
    const num = Number(normalized);
    return Number.isFinite(num) ? num : null;
  }
  const num = Number(cleaned.replace(/,/g, '.'));
  return Number.isFinite(num) ? num : null;
}

function isCellEmpty(raw: unknown): boolean {
  return raw === null || raw === undefined || String(raw).trim() === '';
}

function buildSkipSummaryByReason(
  analyzedRows: AnalyzedSalesRow[]
): Record<string, { label: string; count: number }> {
  const summary: Record<string, { label: string; count: number }> = {};
  for (const row of analyzedRows) {
    if (row.status === 'VALID') continue;
    if (!summary[row.reasonCode]) {
      summary[row.reasonCode] = { label: row.reasonLabel, count: 0 };
    }
    summary[row.reasonCode].count += 1;
  }
  return summary;
}

/**
 * Mem-parse file Excel (.xlsx / .xls / .csv) berisi 5.000+ baris riwayat penjualan retail
 * dengan 7 kolom: sku, name, no. nota, sale date, Sale Quantity, sale price, buy price.
 * Melakukan audit baris-per-baris (`analyzedRows[]`) dan Auto-SKU deterministik termemoisasi.
 */
export async function parseHistoricalSalesExcel(
  file: File,
  options: ParseHistoricalSalesOptions = {}
): Promise<ParsedHistoricalSalesResult> {
  const autoSkuWhenEmpty = options.autoSkuWhenEmpty !== false;
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('File Excel tidak memiliki sheet yang dapat dibaca.');
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: true,
  });

  if (!rawRows || rawRows.length === 0) {
    throw new Error('Sheet pertama pada file Excel kosong.');
  }

  // Build header mapping from first row keys
  const firstRowKeys = Object.keys(rawRows[0]);
  const columnMap: Partial<Record<keyof typeof HEADER_ALIASES, string>> = {};

  for (const key of firstRowKeys) {
    const norm = normalizeHeader(key);
    for (const [field, aliases] of Object.entries(HEADER_ALIASES) as Array<
      [keyof typeof HEADER_ALIASES, readonly string[]]
    >) {
      if (!columnMap[field] && aliases.includes(norm)) {
        columnMap[field] = key;
      }
    }
  }

  if (!columnMap.sku && !columnMap.name) {
    throw new Error(
      'Kolom "sku" dan "name" tidak ditemukan. Pastikan header sesuai template: sku, name, no. nota, sale date, Sale Quantity, sale price, buy price.'
    );
  }
  if (!columnMap.sku && !autoSkuWhenEmpty) {
    throw new Error(
      'Kolom "sku" tidak ditemukan. Pastikan header sesuai template: sku, name, no. nota, sale date, Sale Quantity, sale price, buy price.'
    );
  }

  // Pass 1: Kumpulkan seluruh SKU eksplisit non-kosong agar Auto-SKU tidak pernah bentrok
  const usedSkus = new Set<string>();
  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const explicitSku = columnMap.sku ? String(row[columnMap.sku] ?? '').trim() : '';
    if (explicitSku) {
      usedSkus.add(explicitSku.toUpperCase());
    }
  }

  // Pass 2: Audit setiap baris mulai dari baris Excel 2
  const nameToAutoSku = new Map<string, string>();
  const invoiceMap = new Map<string, ParsedSalesInvoice>();
  const analyzedRows: AnalyzedSalesRow[] = [];

  let totalOmzet = 0;
  let skippedRows = 0;
  let validRowCount = 0;
  let mergedRows = 0;
  let autoSkuCount = 0;
  let minDate = '';
  let maxDate = '';

  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const excelRowNumber = i + 2;

    const rawSkuCell = columnMap.sku ? row[columnMap.sku] : '';
    const rawNameCell = columnMap.name ? row[columnMap.name] : '';
    const rawNotaCell = columnMap.notaNo ? row[columnMap.notaNo] : '';
    const rawSaleDateCell = columnMap.saleDate ? row[columnMap.saleDate] : '';
    const rawQtyCell = columnMap.quantity ? row[columnMap.quantity] : '';
    const rawSalePriceCell = columnMap.salePrice ? row[columnMap.salePrice] : '';
    const rawBuyPriceCell = columnMap.buyPrice ? row[columnMap.buyPrice] : '';

    const skuTrimmed = String(rawSkuCell ?? '').trim();
    const nameTrimmed = String(rawNameCell ?? '').trim();
    const notaNo = String(rawNotaCell ?? '').trim();
    const saleDateRaw =
      rawSaleDateCell instanceof Date && !Number.isNaN(rawSaleDateCell.getTime())
        ? getLocalIsoDate(rawSaleDateCell)
        : String(rawSaleDateCell ?? '').trim();
    const parsedDate = tryParseExcelSaleDate(rawSaleDateCell);
    const parsedQty = tryParseNumericCell(rawQtyCell);
    const parsedSalePrice = tryParseNumericCell(rawSalePriceCell);
    const parsedBuyPrice = tryParseNumericCell(rawBuyPriceCell);

    const safeQty = parsedQty !== null && parsedQty > 0 ? Math.round(parsedQty) : 0;
    const safeSalePrice =
      parsedSalePrice !== null && parsedSalePrice >= 0 ? parsedSalePrice : 0;
    const safeBuyPrice =
      parsedBuyPrice !== null && parsedBuyPrice >= 0 ? parsedBuyPrice : 0;

    const allMappedEmpty =
      isCellEmpty(rawSkuCell) &&
      isCellEmpty(rawNameCell) &&
      isCellEmpty(rawNotaCell) &&
      isCellEmpty(rawSaleDateCell) &&
      isCellEmpty(rawQtyCell) &&
      isCellEmpty(rawSalePriceCell) &&
      isCellEmpty(rawBuyPriceCell);

    const recordSkipped = (reasonCode: string, reasonLabel: string) => {
      skippedRows++;
      analyzedRows.push({
        excelRowNumber,
        sku: skuTrimmed,
        resolvedSku: skuTrimmed,
        isAutoSku: false,
        name: nameTrimmed || skuTrimmed,
        notaNo,
        saleDateRaw,
        resolvedSaleDate: parsedDate ?? '',
        quantityRaw: rawQtyCell,
        resolvedQuantity: safeQty,
        salePriceRaw: rawSalePriceCell,
        resolvedSalePrice: safeSalePrice,
        buyPriceRaw: rawBuyPriceCell,
        resolvedBuyPrice: safeBuyPrice,
        estimatedValue: safeQty * safeSalePrice,
        status: 'SKIPPED',
        reasonCode,
        reasonLabel,
      });
    };

    if (allMappedEmpty) {
      recordSkipped('EMPTY_ROW', 'Baris kosong tanpa data');
      continue;
    }

    if (!notaNo) {
      recordSkipped('EMPTY_NOTA', 'Kolom no. nota kosong');
      continue;
    }

    if (parsedDate === null) {
      recordSkipped(
        'INVALID_SALE_DATE',
        'Tanggal transaksi (sale date) kosong atau format tidak valid'
      );
      continue;
    }

    if (!skuTrimmed && !nameTrimmed) {
      recordSkipped('EMPTY_SKU_AND_NAME', 'Kolom sku dan name kosong');
      continue;
    }

    if (!skuTrimmed && !autoSkuWhenEmpty) {
      recordSkipped('EMPTY_SKU', 'Kolom sku kosong (Auto-SKU nonaktif)');
      continue;
    }

    if (parsedQty === null || parsedQty <= 0 || Math.round(parsedQty) <= 0) {
      recordSkipped('INVALID_QTY', 'Sale Quantity harus lebih besar dari 0');
      continue;
    }

    if (parsedSalePrice === null || parsedSalePrice < 0) {
      recordSkipped('NEGATIVE_PRICE', 'sale price tidak boleh negatif');
      continue;
    }

    // Validated row values
    let resolvedSku = skuTrimmed;
    let isAutoSku = false;
    if (!resolvedSku) {
      resolvedSku = resolveDeterministicAutoSkuForMap(
        nameTrimmed,
        nameToAutoSku,
        usedSkus
      );
      isAutoSku = true;
      autoSkuCount++;
    }

    const name = nameTrimmed || resolvedSku;
    const quantity = Math.round(parsedQty);
    const salePrice = parsedSalePrice;
    const buyPrice = safeBuyPrice;
    const subtotal = quantity * salePrice;

    let invoice = invoiceMap.get(notaNo);
    let rowStatus: MarkedImportRowStatus = 'VALID';
    let reasonCode = 'VALID';
    let reasonLabel = 'Siap impor';

    if (!invoice) {
      invoice = {
        notaNo,
        saleDate: parsedDate,
        items: [],
        totalAmount: 0,
        totalQty: 0,
      };
      invoiceMap.set(notaNo, invoice);
      if (!minDate || parsedDate < minDate) minDate = parsedDate;
      if (!maxDate || parsedDate > maxDate) maxDate = parsedDate;
    } else if (invoice.saleDate !== parsedDate) {
      rowStatus = 'MERGED_DUPLICATE';
      reasonCode = 'MERGED_INVOICE_DATE_CONFLICT';
      reasonLabel =
        'Tanggal berbeda pada no. nota yang sama — digabungkan ke tanggal pertama nota';
    }

    const existingItem = invoice.items.find(
      (item) =>
        item.sku.toUpperCase() === resolvedSku.toUpperCase() &&
        item.salePrice === salePrice
    );

    if (existingItem) {
      existingItem.quantity += quantity;
      existingItem.subtotal += subtotal;
      if (rowStatus === 'VALID') {
        rowStatus = 'MERGED_DUPLICATE';
        reasonCode = 'MERGED_DUPLICATE_ITEM';
        reasonLabel = 'Item SKU duplikat dalam nota yang sama digabungkan';
      }
    } else {
      invoice.items.push({
        sku: resolvedSku,
        name,
        quantity,
        salePrice,
        buyPrice,
        subtotal,
        ...(isAutoSku ? { isAutoSku: true } : {}),
      });
    }

    invoice.totalAmount += subtotal;
    invoice.totalQty += quantity;
    totalOmzet += subtotal;

    if (rowStatus === 'MERGED_DUPLICATE') {
      mergedRows++;
    } else {
      validRowCount++;
    }

    analyzedRows.push({
      excelRowNumber,
      sku: skuTrimmed,
      resolvedSku,
      isAutoSku,
      name,
      notaNo,
      saleDateRaw,
      resolvedSaleDate: parsedDate,
      quantityRaw: rawQtyCell,
      resolvedQuantity: quantity,
      salePriceRaw: rawSalePriceCell,
      resolvedSalePrice: salePrice,
      buyPriceRaw: rawBuyPriceCell,
      resolvedBuyPrice: buyPrice,
      estimatedValue: subtotal,
      status: rowStatus,
      reasonCode,
      reasonLabel,
    });
  }

  const invoices = Array.from(invoiceMap.values());
  const totalItemRows = invoices.reduce((sum, inv) => sum + inv.items.length, 0);
  const skipSummaryByReason = buildSkipSummaryByReason(analyzedRows);

  return {
    invoices,
    totalItemRows,
    totalInvoices: invoices.length,
    totalOmzet,
    minDate,
    maxDate,
    skippedRows,
    totalRawRows: rawRows.length,
    validRowCount,
    mergedRows,
    autoSkuCount,
    skipSummaryByReason,
    analyzedRows,
  };
}

/**
 * Menandai baris yang nomor notanya sudah ada di database Cloudflare D1 sebagai
 * `ALREADY_IMPORTED` agar admin dapat melihat nota duplikat sebelum menekan Import.
 */
export function applyExistingInvoicesToSalesAnalysis(
  parsed: ParsedHistoricalSalesResult,
  existingInvoices: string[]
): ParsedHistoricalSalesResult {
  const existingSet = new Set(
    (existingInvoices || []).map((n) => String(n ?? '').trim()).filter(Boolean)
  );

  const analyzedRows: AnalyzedSalesRow[] = parsed.analyzedRows.map((row) => {
    if (
      (row.status === 'VALID' || row.status === 'MERGED_DUPLICATE') &&
      existingSet.has(row.notaNo)
    ) {
      return {
        ...row,
        status: 'ALREADY_IMPORTED',
        reasonCode: 'ALREADY_IMPORTED',
        reasonLabel:
          'Nomor nota sudah pernah diimpor di database (dilewati agar omzet tidak ganda)',
      };
    }
    return row;
  });

  const matchedExistingInvoices = Array.from(
    new Set(
      parsed.invoices
        .map((inv) => inv.notaNo)
        .filter((nota) => existingSet.has(nota))
    )
  );

  return {
    ...parsed,
    analyzedRows,
    existingInvoiceNumbers: matchedExistingInvoices,
    skipSummaryByReason: buildSkipSummaryByReason(analyzedRows),
  };
}

/**
 * Mengunduh template Excel (.xlsx) untuk impor riwayat penjualan retail.
 */
export async function downloadHistoricalSalesTemplate(): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Riwayat Penjualan');

  sheet.columns = [
    { header: 'sku', key: 'sku', width: 20 },
    { header: 'name', key: 'name', width: 35 },
    { header: 'no. nota', key: 'notaNo', width: 22 },
    { header: 'sale date', key: 'saleDate', width: 16 },
    { header: 'Sale Quantity', key: 'quantity', width: 15 },
    { header: 'sale price', key: 'salePrice', width: 16 },
    { header: 'buy price', key: 'buyPrice', width: 16 },
  ];

  // Format teks (@) untuk sku dan no. nota agar angka panjang / leading zero tidak rusak
  sheet.getColumn('sku').numFmt = '@';
  sheet.getColumn('notaNo').numFmt = '@';

  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE2E8F0' },
  };

  sheet.addRow({
    sku: '8991234567890',
    name: 'Kopi Sachet Contoh',
    notaNo: 'INV-20260504-001',
    saleDate: '04/05/2026',
    quantity: 2,
    salePrice: 5000,
    buyPrice: 3800,
  });
  sheet.addRow({
    sku: '8990987654321',
    name: 'Air Mineral 600ml',
    notaNo: 'INV-20260504-001',
    saleDate: '04/05/2026',
    quantity: 1,
    salePrice: 4000,
    buyPrice: 2800,
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Template_Import_Penjualan_Retail.xlsx';
  a.click();
  window.URL.revokeObjectURL(url);
}
