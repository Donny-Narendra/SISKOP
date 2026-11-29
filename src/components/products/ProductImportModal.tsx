import { ProductParseResult } from '../../services/productExcelService';
import type { ImportProgress } from '../../services/productService';
import type { ProductCategory } from '../../services/koperasiService';

interface ProductImportModalProps {
  isOpen: boolean;
  parseResult: ProductParseResult | null;
  categories?: ProductCategory[];
  onClose: () => void;
  onConfirm: () => void;
  isSubmitting: boolean;
  importProgress?: ImportProgress | null;
}

export default function ProductImportModal({
  isOpen,
  parseResult,
  categories = [],
  onClose,
  onConfirm,
  isSubmitting,
  importProgress,
}: ProductImportModalProps) {
  if (!isOpen || !parseResult) return null;

  const totalValid = parseResult.newProducts.length + parseResult.updatedProducts.length;
  const categorizedCount = [...parseResult.newProducts, ...parseResult.updatedProducts].filter(
    (p) => Boolean(p.category_id)
  ).length;
  const unmatchedCategories = parseResult.unmatchedCategories ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
      <div className="bg-surface rounded-2xl w-full max-w-lg overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col max-h-[90vh]">
        <div className="p-6 border-b border-outline-variant/30 flex items-center gap-3 bg-surface-container-lowest">
          <span className="material-symbols-outlined text-primary text-[28px]">upload_file</span>
          <div>
            <h2 className="text-title-lg font-title-lg text-on-surface">Konfirmasi Import Produk</h2>
            <p className="text-label-sm text-on-surface-variant mt-0.5">Ringkasan data dari file Excel</p>
          </div>
        </div>
        
        <div className="p-6 flex flex-col gap-4 overflow-y-auto">
          <div className="bg-surface-container-low rounded-lg p-4 flex flex-col gap-3">
            <div className="flex justify-between items-center border-b border-outline-variant/30 pb-2">
              <span className="text-body-md text-on-surface-variant">Total Baris Produk Valid</span>
              <span className="font-title-md font-bold text-on-surface">{totalValid} / {parseResult.totalRows}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-body-md text-on-surface-variant">Produk Baru (Insert)</span>
              <span className="font-title-md font-bold text-primary">{parseResult.newProducts.length}</span>
            </div>
            <div className="flex justify-between items-center text-secondary">
              <span className="text-body-md">Produk Lama (Update)</span>
              <span className="font-title-md font-bold">{parseResult.updatedProducts.length}</span>
            </div>
            <div className="flex justify-between items-center border-t border-outline-variant/30 pt-2">
              <span className="text-body-md text-on-surface-variant">Kategori Terpetakan Otomatis</span>
              <span className="font-title-md font-bold text-on-surface">{categorizedCount} produk</span>
            </div>
          </div>

          <div className="bg-surface-container border border-outline-variant/30 rounded-lg p-3 text-label-sm text-on-surface-variant flex flex-col gap-2">
            <div className="flex items-start gap-2">
              <span className="material-symbols-outlined text-primary text-[18px] shrink-0 mt-0.5">info</span>
              <span>
                Kolom <code className="font-mono text-on-surface">kategori</code> di Excel dicocokkan otomatis dengan kategori yang terdaftar di <strong>Data Kategori</strong>. Jika dikosongkan, kategori produk lama tetap dipertahankan.
              </span>
            </div>
            {categories.length > 0 ? (
              <div className="pl-6 flex flex-wrap gap-1.5">
                {categories.map((cat) => (
                  <span
                    key={cat.id}
                    className="px-2 py-0.5 rounded-md bg-primary/10 text-primary text-[11px] font-medium"
                  >
                    {cat.name}
                  </span>
                ))}
              </div>
            ) : (
              <p className="pl-6 text-[11px] text-on-surface-variant/80">
                Belum ada kategori terdaftar. Tambahkan kategori terlebih dahulu di menu Kategori Produk jika ingin mengisi kolom kategori.
              </p>
            )}
          </div>

          {unmatchedCategories.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-label-sm text-amber-900 flex items-start gap-2">
              <span className="material-symbols-outlined text-amber-700 text-[18px] shrink-0 mt-0.5">warning</span>
              <div>
                <p className="font-medium">
                  {unmatchedCategories.length} nama kategori di Excel belum terdaftar di Data Kategori (akan dilewati):
                </p>
                <p className="text-[11px] mt-1 text-amber-800">
                  {unmatchedCategories.join(', ')}
                </p>
              </div>
            </div>
          )}

          {isSubmitting && importProgress && (
            <div className="bg-primary/5 border border-primary/20 rounded-lg p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between text-label-sm font-medium text-primary">
                <span>
                  Menyimpan batch {importProgress.currentBatch}/{importProgress.totalBatches} ({importProgress.processedCount} / {importProgress.totalCount} produk)...
                </span>
                <span>
                  {Math.round((importProgress.processedCount / Math.max(1, importProgress.totalCount)) * 100)}%
                </span>
              </div>
              <div className="w-full h-2 bg-surface-container-highest rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary transition-all duration-200"
                  style={{
                    width: `${Math.min(100, Math.round((importProgress.processedCount / Math.max(1, importProgress.totalCount)) * 100))}%`,
                  }}
                />
              </div>
            </div>
          )}

          {totalValid === 0 && (
            <div className="bg-surface-container border border-outline-variant rounded-lg p-3 text-label-sm text-on-surface-variant text-center">
              Tidak ada produk valid yang ditemukan untuk diimpor.
            </div>
          )}
        </div>

        <div className="p-5 border-t border-outline-variant/30 flex items-center justify-end gap-3 bg-surface-container-lowest">
          <button 
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="px-5 py-2.5 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors disabled:opacity-50"
          >
            Batal
          </button>
          <button 
            type="button"
            onClick={onConfirm}
            disabled={isSubmitting || totalValid === 0}
            className="flex items-center gap-2 bg-primary text-on-primary px-6 py-2.5 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:bg-surface-container-highest disabled:text-outline"
          >
            {isSubmitting ? (
              <>
                <span className="material-symbols-outlined text-[18px] animate-spin">refresh</span>
                Menyimpan...
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[18px]">check_circle</span>
                Konfirmasi & Simpan
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
