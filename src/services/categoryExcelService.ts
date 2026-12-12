import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';
import { getProductCategories } from './koperasiService';

/**
 * 1. Generate and download template
 */
export async function exportCategoryTemplate() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Template Kategori');

  sheet.columns = [
    { header: 'nama_kategori', key: 'nama_kategori', width: 40 }
  ];

  // Placeholder data
  sheet.addRow({ nama_kategori: 'Makanan Ringan' });
  sheet.addRow({ nama_kategori: 'Minuman' });
  sheet.addRow({ nama_kategori: 'Alat Tulis Kantor' });

  // Format header
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' }
  };

  const buffer = await workbook.xlsx.writeBuffer();
  
  // Trigger download in browser
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'template_kategori_produk.xlsx';
  a.click();
  window.URL.revokeObjectURL(url);
}

export function normalizeCategoryName(raw: unknown): string {
  return typeof raw === 'string'
    ? raw.trim().replace(/\s+/g, ' ').toUpperCase()
    : '';
}

export interface ParseResult {
  newCategories: string[];
  duplicateCategories: string[];
  totalRows: number;
}

export const CATEGORY_IMPORT_CHUNK_SIZE = 250;

export interface CategoryImportProgress {
  currentBatch: number;
  totalBatches: number;
  processedCount: number;
  totalCount: number;
}

/**
 * 2. Parse Excel file and check duplicates
 * (Stateless upload - processes entirely in memory)
 */
export async function parseCategoryUpload(
  file: File,
  existingCategories?: Array<{ name: string }>
): Promise<ParseResult> {
  const buffer = await file.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const sheet = workbook.getWorksheet(1);
  if (!sheet) {
    throw new Error("File Excel tidak memiliki worksheet yang valid.");
  }

  // Find column index for 'nama_kategori' (case-insensitive)
  let nameColIdx = -1;
  const headerRow = sheet.getRow(1);
  headerRow.eachCell((cell, colNumber) => {
    if (cell.value && String(cell.value).toLowerCase().trim() === 'nama_kategori') {
      nameColIdx = colNumber;
    }
  });

  if (nameColIdx === -1) {
    throw new Error("Header 'nama_kategori' tidak ditemukan di baris pertama.");
  }

  const rawCategoriesMap = new Map<string, string>();
  const internalDuplicates: string[] = [];
  let totalRows = 0;

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) { // Skip header
      const cellValue = row.getCell(nameColIdx).value;
      if (cellValue !== null && cellValue !== undefined) {
        const normalized = normalizeCategoryName(String(cellValue));
        if (normalized) {
          totalRows += 1;
          if (rawCategoriesMap.has(normalized)) {
            internalDuplicates.push(normalized);
          } else {
            rawCategoriesMap.set(normalized, normalized);
          }
        }
      }
    }
  });

  const categoriesFromExcel = Array.from(rawCategoriesMap.values());

  // Use already-loaded categories when available to avoid an extra D1 read
  const existingRecords = existingCategories ?? (await getProductCategories());
  const existingNames = new Set(
    existingRecords.map((c) => normalizeCategoryName(c.name)).filter(Boolean)
  );

  const newCategories: string[] = [];
  const duplicateCategories: string[] = [...internalDuplicates];

  for (const cat of categoriesFromExcel) {
    if (existingNames.has(cat)) {
      duplicateCategories.push(cat);
    } else {
      newCategories.push(cat);
    }
  }

  return {
    newCategories,
    duplicateCategories,
    totalRows,
  };
}

export interface BatchInsertCategoriesResult {
  inserted: number;
  skipped: number;
}

/**
 * 3. Batch upsert new categories via D1 API in sequential chunks (250 rows/request)
 */
export async function batchInsertCategories(
  categories: string[],
  onProgress?: (progress: CategoryImportProgress) => void
): Promise<BatchInsertCategoriesResult> {
  if (!Array.isArray(categories) || categories.length === 0) {
    return { inserted: 0, skipped: 0 };
  }

  const deduped = new Map<string, string>();
  for (const raw of categories) {
    const clean = normalizeCategoryName(raw);
    if (clean) {
      deduped.set(clean, clean);
    }
  }

  const uniqueCategories = Array.from(deduped.values());
  const totalCount = uniqueCategories.length;
  if (totalCount === 0) {
    return { inserted: 0, skipped: 0 };
  }

  const totalBatches = Math.ceil(totalCount / CATEGORY_IMPORT_CHUNK_SIZE);
  let processedCount = 0;
  let totalInserted = 0;
  let totalSkipped = 0;

  onProgress?.({
    currentBatch: 1,
    totalBatches,
    processedCount: 0,
    totalCount,
  });

  for (let i = 0; i < totalBatches; i++) {
    const currentBatch = i + 1;
    const chunk = uniqueCategories.slice(
      i * CATEGORY_IMPORT_CHUNK_SIZE,
      (i + 1) * CATEGORY_IMPORT_CHUNK_SIZE
    );

    const res = await apiFetch<{ inserted?: number; skipped?: string[] }>('/api/products/categories', {
      method: 'POST',
      body: JSON.stringify({ categories: chunk }),
    });

    totalInserted += Number(res?.inserted ?? 0);
    totalSkipped += Array.isArray(res?.skipped) ? res.skipped.length : 0;

    processedCount = Math.min(processedCount + chunk.length, totalCount);
    onProgress?.({
      currentBatch,
      totalBatches,
      processedCount,
      totalCount,
    });
  }

  if (totalInserted > 0) {
    await invalidateMasterCache('products');
  }

  return {
    inserted: totalInserted,
    skipped: totalSkipped,
  };
}
