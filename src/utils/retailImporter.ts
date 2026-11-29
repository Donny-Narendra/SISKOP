import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';

export interface ParsedSalesItem {
  sku: string;
  name: string;
  quantity: number;
  salePrice: number;
  buyPrice: number;
  subtotal: number;
}

export interface ParsedSalesInvoice {
  notaNo: string;
  saleDate: string; // YYYY-MM-DD
  items: ParsedSalesItem[];
  totalAmount: number;
  totalQty: number;
}

export interface ParsedHistoricalSalesResult {
  invoices: ParsedSalesInvoice[];
  totalItemRows: number;
  totalInvoices: number;
  totalOmzet: number;
  minDate: string;
  maxDate: string;
  skippedRows: number;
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

/**
 * Mengonversi nilai tanggal dari Excel (serial number, Date object, DD/MM/YYYY, atau YYYY-MM-DD)
 * menjadi string ISO YYYY-MM-DD.
 */
export function parseExcelSaleDate(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return getLocalIsoDate(raw);
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Excel serial date (epoch 1899-12-30)
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const yyyy = String(parsed.y).padStart(4, '0');
      const mm = String(parsed.m).padStart(2, '0');
      const dd = String(parsed.d).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    }
  }

  const str = String(raw ?? '').trim();
  if (!str) return getLocalIsoDate();

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // Fallback Date.parse
  const parsedDate = new Date(str);
  if (!Number.isNaN(parsedDate.getTime())) {
    return getLocalIsoDate(parsedDate);
  }

  return getLocalIsoDate();
}

function parseNumericCell(raw: unknown, fallback = 0): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : fallback;
  }
  const str = String(raw ?? '').trim();
  if (!str) return fallback;
  // Remove currency symbols / spaces / thousand separators if formatted like "Rp 15.000"
  const cleaned = str.replace(/rp/gi, '').replace(/\s+/g, '');
  // If both comma and dot exist, assume comma or dot thousand separator heuristically
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(cleaned)) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number(normalized);
    return Number.isFinite(num) ? num : fallback;
  }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)) {
    const normalized = cleaned.replace(/,/g, '');
    const num = Number(normalized);
    return Number.isFinite(num) ? num : fallback;
  }
  const num = Number(cleaned.replace(/,/g, '.'));
  return Number.isFinite(num) ? num : fallback;
}

/**
 * Mem-parse file Excel (.xlsx / .xls / .csv) berisi 5.000+ baris riwayat penjualan retail
 * dengan 7 kolom: sku, name, no. nota, sale date, Sale Quantity, sale price, buy price.
 */
export async function parseHistoricalSalesExcel(file: File): Promise<ParsedHistoricalSalesResult> {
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

  if (!columnMap.sku) {
    throw new Error('Kolom "sku" tidak ditemukan. Pastikan header sesuai template: sku, name, no. nota, sale date, Sale Quantity, sale price, buy price.');
  }

  const invoiceMap = new Map<string, ParsedSalesInvoice>();
  let totalItemRows = 0;
  let totalOmzet = 0;
  let skippedRows = 0;
  let minDate = '';
  let maxDate = '';

  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const sku = String(columnMap.sku ? row[columnMap.sku] ?? '' : '').trim();
    if (!sku) {
      skippedRows++;
      continue;
    }

    const nameRaw = columnMap.name ? String(row[columnMap.name] ?? '').trim() : '';
    const name = nameRaw || sku;
    const rawNota = columnMap.notaNo ? String(row[columnMap.notaNo] ?? '').trim() : '';
    const saleDate = parseExcelSaleDate(columnMap.saleDate ? row[columnMap.saleDate] : '');
    const notaNo = rawNota || `IMP-${saleDate}-${i + 2}`;

    const quantity = Math.max(1, Math.round(parseNumericCell(columnMap.quantity ? row[columnMap.quantity] : 1, 1)));
    const salePrice = Math.max(0, parseNumericCell(columnMap.salePrice ? row[columnMap.salePrice] : 0, 0));
    const buyPrice = Math.max(0, parseNumericCell(columnMap.buyPrice ? row[columnMap.buyPrice] : 0, 0));
    const subtotal = quantity * salePrice;

    if (!minDate || saleDate < minDate) minDate = saleDate;
    if (!maxDate || saleDate > maxDate) maxDate = saleDate;

    let invoice = invoiceMap.get(notaNo);
    if (!invoice) {
      invoice = {
        notaNo,
        saleDate,
        items: [],
        totalAmount: 0,
        totalQty: 0,
      };
      invoiceMap.set(notaNo, invoice);
    }

    invoice.items.push({
      sku,
      name,
      quantity,
      salePrice,
      buyPrice,
      subtotal,
    });
    invoice.totalAmount += subtotal;
    invoice.totalQty += quantity;

    totalItemRows++;
    totalOmzet += subtotal;
  }

  if (totalItemRows === 0) {
    throw new Error('Tidak ada baris transaksi valid (kolom sku wajib terisi).');
  }

  const invoices = Array.from(invoiceMap.values());

  return {
    invoices,
    totalItemRows,
    totalInvoices: invoices.length,
    totalOmzet,
    minDate,
    maxDate,
    skippedRows,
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
