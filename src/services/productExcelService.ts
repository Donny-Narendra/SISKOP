import ExcelJS from 'exceljs';
import { generateDeterministicAutoSku } from '../utils/autoSku';
import { type MarkedImportRow } from '../utils/markedExcelAnalysisExporter';
import { getProductCategories, ProductCategory } from './koperasiService';
import {
  fetchAllProductsPaged,
  importProductsFromExcel,
  ImportProgress,
  ImportProductsResult,
} from './productService';

/**
 * 1. Generate and download template for Products (including kategori column & Daftar Kategori sheet)
 */
export async function exportProductTemplate(categories: ProductCategory[] = []) {
  const resolvedCategories =
    categories.length > 0 ? categories : await getProductCategories().catch(() => []);

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Template Produk');

  sheet.columns = [
    { header: 'sku', key: 'sku', width: 20 },
    { header: 'nama_produk', key: 'nama_produk', width: 40 },
    { header: 'kategori', key: 'kategori', width: 25 },
    { header: 'satuan', key: 'satuan', width: 15 },
    { header: 'harga_beli', key: 'harga_beli', width: 20 },
    { header: 'harga_jual', key: 'harga_jual', width: 20 },
    { header: 'stok_awal', key: 'stok_awal', width: 15 },
    { header: 'min_stok_alert', key: 'min_stok_alert', width: 15 }
  ];

  const sampleCat1 = resolvedCategories[0]?.name || '';
  const sampleCat2 = resolvedCategories[1]?.name || sampleCat1;

  // Placeholder data
  sheet.addRow({ 
    sku: '1234567890123', 
    nama_produk: 'Minyak Cengkeh 50ml', 
    kategori: sampleCat1,
    satuan: 'botol', 
    harga_beli: 15000, 
    harga_jual: 20000, 
    stok_awal: 50, 
    min_stok_alert: 5 
  });
  sheet.addRow({ 
    sku: '0987654321098', 
    nama_produk: 'Minyak Seree 100ml', 
    kategori: sampleCat2,
    satuan: 'botol', 
    harga_beli: 25000, 
    harga_jual: 35000, 
    stok_awal: 20, 
    min_stok_alert: 5 
  });

  // Force SKU column to be interpreted as Text/String in Excel
  sheet.getColumn('sku').numFmt = '@';

  // Format header
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' }
  };

  // Sheet referensi Daftar Kategori
  const catSheet = workbook.addWorksheet('Daftar Kategori');
  catSheet.columns = [{ header: 'nama_kategori_terdaftar', key: 'name', width: 35 }];
  catSheet.getRow(1).font = { bold: true };
  catSheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' }
  };
  if (resolvedCategories.length > 0) {
    resolvedCategories.forEach((cat) => {
      catSheet.addRow({ name: cat.name });
    });
  } else {
    catSheet.addRow({ name: '(Belum ada kategori terdaftar)' });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  
  // Trigger download
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'template_katalog_produk.xlsx';
  a.click();
  window.URL.revokeObjectURL(url);
}

export interface ParsedProduct {
  sku: string;
  name: string;
  category_id?: string | null;
  categoryName?: string | null;
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: boolean;
  isAutoSku?: boolean;
}

export type ProductAnalysisExcelRow = {
  sku: string;
  nama_produk: string;
  kategori: string;
  satuan: string;
  harga_beli: number;
  harga_jual: number;
  stok_awal: number;
  min_stok_alert: number;
};

export interface ProductParseResult {
  newProducts: ParsedProduct[];
  updatedProducts: ParsedProduct[];
  newCategoriesToCreate: string[];
  unmatchedCategories?: string[];
  totalRows: number;
  autoSkuCount?: number;
  totalRawRows?: number;
  skippedRows?: number;
  duplicateMergedCount?: number;
  analyzedRows?: Array<MarkedImportRow<ProductAnalysisExcelRow>>;
}

function isCellBlank(val: unknown): boolean {
  return val === null || val === undefined || String(val).trim() === '';
}

/**
 * 2. Parse Excel file and check for new/update products without category dependency
 */
export async function parseProductUpload(file: File): Promise<ProductParseResult> {
  const buffer = await file.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  
  const sheet = workbook.getWorksheet(1);
  if (!sheet) {
    throw new Error("File Excel tidak memiliki worksheet yang valid.");
  }

  // Find column indices (case-insensitive)
  const colIdx: Record<string, number> = {};
  const headerRow = sheet.getRow(1);
  headerRow.eachCell((cell, colNumber) => {
    if (cell.value) {
      const headerName = String(cell.value).toLowerCase().trim();
      colIdx[headerName] = colNumber;
    }
  });

  const reqCols = ['sku', 'nama_produk', 'satuan', 'harga_beli', 'harga_jual', 'stok_awal', 'min_stok_alert'];
  for (const c of reqCols) {
    if (!colIdx[c]) throw new Error(`Kolom wajib '${c}' tidak ditemukan pada template Excel.`);
  }

  // Fetch registered categories and existing products (paged)
  const [existingProducts, registeredCategories] = await Promise.all([
    fetchAllProductsPaged(),
    getProductCategories(),
  ]);

  const categoryMap = new Map<string, ProductCategory>();
  for (const cat of registeredCategories) {
    categoryMap.set(cat.name.trim().toLowerCase(), cat);
  }

  const rawProductsMap = new Map<string, ParsedProduct>();
  const unmatchedCategorySet = new Set<string>();
  const usedSkus = new Set<string>();

  interface ExtractedSheetRow {
    excelRowNumber: number;
    sku: string;
    name: string;
    rawCategory: string;
    unit: string;
    buy_price: number;
    sell_price: number;
    stock: number;
    min_stock_alert: number;
  }

  const extractedRows: ExtractedSheetRow[] = [];
  const analyzedRows: Array<MarkedImportRow<ProductAnalysisExcelRow>> = [];
  let skippedRows = 0;

  // Pass 1: Baca seluruh baris data (rowNumber > 1), catat baris kosong/nama kosong & kumpulkan SKU eksplisit
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) { // Skip header
      // Read cell values carefully to handle formulas, rich text, or hyperlinks
      const getVal = (col: string): unknown => {
        const idx = colIdx[col];
        if (!idx) return null;
        const cell = row.getCell(idx);
        let val: unknown = cell.value;
        if (val && typeof val === 'object') {
          if ('result' in val) {
            val = (val as { result?: unknown }).result;
          } else if ('richText' in val && Array.isArray((val as { richText?: unknown[] }).richText)) {
            val = (val as { richText: Array<{ text?: string }> }).richText
              .map((part) => part?.text ?? '')
              .join('');
          } else if ('text' in val) {
            val = (val as { text?: unknown }).text;
          }
        }
        return val;
      };

      const rawSkuVal = getVal('sku');
      const rawNameVal = getVal('nama_produk');
      const rawCategoryVal = getVal('kategori') ?? getVal('category');
      const rawUnitVal = getVal('satuan');
      const rawBuyVal = getVal('harga_beli');
      const rawSellVal = getVal('harga_jual');
      const rawStockVal = getVal('stok_awal');
      const rawMinAlertVal = getVal('min_stok_alert');

      const allBlank =
        isCellBlank(rawSkuVal) &&
        isCellBlank(rawNameVal) &&
        isCellBlank(rawCategoryVal) &&
        isCellBlank(rawUnitVal) &&
        isCellBlank(rawBuyVal) &&
        isCellBlank(rawSellVal) &&
        isCellBlank(rawStockVal) &&
        isCellBlank(rawMinAlertVal);

      const sku = !isCellBlank(rawSkuVal) ? String(rawSkuVal).trim() : '';
      const name = !isCellBlank(rawNameVal) ? String(rawNameVal).trim() : '';
      const rawCategory = !isCellBlank(rawCategoryVal) ? String(rawCategoryVal).trim() : '';
      const unit = !isCellBlank(rawUnitVal) ? String(rawUnitVal).trim() : 'pcs';
      const buy_price = Math.min(Math.max(0, Number(rawBuyVal) || 0), 100000000);
      const sell_price = Math.min(Math.max(0, Number(rawSellVal) || 0), 100000000);
      const stock = Math.min(Math.max(0, Math.round(Number(rawStockVal) || 0)), 100000);
      const min_stock_alert = Math.min(Math.max(0, Math.round(Number(rawMinAlertVal) || 5)), 100000);

      if (allBlank) {
        skippedRows += 1;
        analyzedRows.push({
          excelRowNumber: rowNumber,
          data: {
            sku: '',
            nama_produk: '',
            kategori: '',
            satuan: '',
            harga_beli: 0,
            harga_jual: 0,
            stok_awal: 0,
            min_stok_alert: 0,
          },
          status: 'SKIPPED',
          reasonCode: 'EMPTY_ROW',
          reasonLabel: 'Baris kosong tanpa data',
        });
        return;
      }

      if (!name) {
        skippedRows += 1;
        analyzedRows.push({
          excelRowNumber: rowNumber,
          data: {
            sku,
            nama_produk: '',
            kategori: rawCategory,
            satuan: !isCellBlank(rawUnitVal) ? String(rawUnitVal).trim() : '',
            harga_beli: buy_price,
            harga_jual: sell_price,
            stok_awal: stock,
            min_stok_alert: min_stock_alert,
          },
          status: 'SKIPPED',
          reasonCode: 'EMPTY_NAME',
          reasonLabel: 'Kolom nama_produk kosong',
        });
        return;
      }

      if (sku) {
        usedSkus.add(sku.toUpperCase());
      }

      extractedRows.push({
        excelRowNumber: rowNumber,
        sku,
        name,
        rawCategory,
        unit: unit || 'pcs',
        buy_price,
        sell_price,
        stock,
        min_stock_alert,
      });
    }
  });

  // Pass 2: Bangun daftar produk, auto-generate SKU deterministik unik bila kolom sku kosong, dan tandai duplikat
  const latestIndexBySkuKey = new Map<string, number>();
  let duplicateMergedCount = 0;

  for (const item of extractedRows) {
    let sku = item.sku;
    let isAutoSku = false;
    if (!sku) {
      sku = generateDeterministicAutoSku(item.name, usedSkus);
      isAutoSku = true;
    }

    let matchedCategory: ProductCategory | undefined;
    if (item.rawCategory) {
      matchedCategory = categoryMap.get(item.rawCategory.toLowerCase());
      if (!matchedCategory) {
        unmatchedCategorySet.add(item.rawCategory);
      }
    }

    const skuKey = sku.toLowerCase();
    const prevIdx = latestIndexBySkuKey.get(skuKey);
    if (prevIdx !== undefined) {
      analyzedRows[prevIdx] = {
        ...analyzedRows[prevIdx],
        status: 'MERGED_DUPLICATE',
        reasonCode: 'MERGED_DUPLICATE_SKU',
        reasonLabel: 'SKU duplikat di file Excel — ditimpa baris yang lebih bawah',
      };
      duplicateMergedCount += 1;
    }

    const notes: string[] = [];
    if (isAutoSku) {
      notes.push(`SKU otomatis (${sku})`);
    }
    if (item.rawCategory && !matchedCategory) {
      notes.push('Kategori tidak terdaftar (dilewati)');
    }

    const reasonCode = isAutoSku
      ? 'AUTO_SKU'
      : item.rawCategory && !matchedCategory
        ? 'UNMATCHED_CATEGORY'
        : 'VALID';
    const reasonLabel = notes.length > 0 ? notes.join('; ') : 'Siap impor';

    const nextIdx = analyzedRows.length;
    analyzedRows.push({
      excelRowNumber: item.excelRowNumber,
      data: {
        sku,
        nama_produk: item.name,
        kategori: item.rawCategory,
        satuan: item.unit,
        harga_beli: item.buy_price,
        harga_jual: item.sell_price,
        stok_awal: item.stock,
        min_stok_alert: item.min_stock_alert,
      },
      status: 'VALID',
      reasonCode,
      reasonLabel,
    });
    latestIndexBySkuKey.set(skuKey, nextIdx);

    rawProductsMap.set(skuKey, {
      sku,
      name: item.name,
      category_id: matchedCategory ? matchedCategory.id : undefined,
      categoryName: matchedCategory ? matchedCategory.name : null,
      unit: item.unit,
      buy_price: item.buy_price,
      sell_price: item.sell_price,
      stock: item.stock,
      min_stock_alert: item.min_stock_alert,
      is_active: true,
      isAutoSku,
    });
  }

  analyzedRows.sort((a, b) => a.excelRowNumber - b.excelRowNumber);

  const rawProducts = Array.from(rawProductsMap.values());
  const autoSkuCount = rawProducts.filter((p) => p.isAutoSku).length;
  const existingSkus = new Set(existingProducts.map(p => p.sku.trim().toLowerCase()));

  const newProducts: ParsedProduct[] = [];
  const updatedProducts: ParsedProduct[] = [];

  // Determine new vs update products
  for (const p of rawProducts) {
    if (existingSkus.has(p.sku.toLowerCase())) {
      updatedProducts.push(p);
    } else {
      newProducts.push(p);
    }
  }

  return {
    newProducts,
    updatedProducts,
    newCategoriesToCreate: [],
    unmatchedCategories: Array.from(unmatchedCategorySet),
    totalRows: rawProducts.length,
    autoSkuCount,
    totalRawRows: analyzedRows.length,
    skippedRows,
    duplicateMergedCount,
    analyzedRows,
  };
}

/**
 * 3. Batch upsert products using chunked SKU upsert (250 rows/batch)
 */
export async function batchUpsertProducts(
  parseResult: ProductParseResult,
  onProgress?: (progress: ImportProgress) => void
): Promise<ImportProductsResult> {
  const { newProducts, updatedProducts } = parseResult;
  const allProducts = [...newProducts, ...updatedProducts];
  return importProductsFromExcel(allProducts, onProgress);
}
