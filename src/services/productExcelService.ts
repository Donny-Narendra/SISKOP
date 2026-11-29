import ExcelJS from 'exceljs';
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
}

export interface ProductParseResult {
  newProducts: ParsedProduct[];
  updatedProducts: ParsedProduct[];
  newCategoriesToCreate: string[];
  unmatchedCategories?: string[];
  totalRows: number;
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

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) { // Skip header
      // Read cell values carefully to handle formulas or rich text
      const getVal = (col: string): any => {
        const idx = colIdx[col];
        if (!idx) return null;
        const cell = row.getCell(idx);
        let val = cell.value;
        if (val && typeof val === 'object' && 'result' in val) {
          val = (val as any).result; // handle formula result
        }
        return val;
      };

      const rawSku = getVal('sku');
      const rawName = getVal('nama_produk');
      if (!rawSku || !rawName) return; // Skip if mandatory missing

      const sku = String(rawSku).trim();
      const name = String(rawName).trim();
      if (!sku || !name) return;

      const rawCategoryVal = getVal('kategori') ?? getVal('category');
      const rawCategory = rawCategoryVal ? String(rawCategoryVal).trim() : '';
      let matchedCategory: ProductCategory | undefined;
      if (rawCategory) {
        matchedCategory = categoryMap.get(rawCategory.toLowerCase());
        if (!matchedCategory) {
          unmatchedCategorySet.add(rawCategory);
        }
      }

      rawProductsMap.set(sku.toLowerCase(), {
        sku,
        name,
        category_id: matchedCategory ? matchedCategory.id : undefined,
        categoryName: matchedCategory ? matchedCategory.name : null,
        unit: String(getVal('satuan') || 'pcs').trim() || 'pcs',
        buy_price: Math.min(Math.max(0, Number(getVal('harga_beli')) || 0), 100000000),
        sell_price: Math.min(Math.max(0, Number(getVal('harga_jual')) || 0), 100000000),
        stock: Math.min(Math.max(0, Math.round(Number(getVal('stok_awal')) || 0)), 100000),
        min_stock_alert: Math.min(Math.max(0, Math.round(Number(getVal('min_stok_alert')) || 5)), 100000),
        is_active: true
      });
    }
  });

  const rawProducts = Array.from(rawProductsMap.values());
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
    totalRows: rawProducts.length
  };
}

/**
 * 3. Batch upsert products using chunked SKU upsert (100 rows/batch)
 */
export async function batchUpsertProducts(
  parseResult: ProductParseResult,
  onProgress?: (progress: ImportProgress) => void
): Promise<ImportProductsResult> {
  const { newProducts, updatedProducts } = parseResult;
  const allProducts = [...newProducts, ...updatedProducts];
  return importProductsFromExcel(allProducts, onProgress);
}
