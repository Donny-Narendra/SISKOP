import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { X } from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope } from '../../components/common/DataOriginScope';
import { Produk, addProduk, updateProduk, deleteProduk, RiwayatStok, getRiwayatStok, ProductCategory, getProductCategories } from '../../services/koperasiService';
import {
  bulkSetAllProductStock,
  deleteAllProductsInventory,
  fetchAllProductsPaged,
  fetchProductsPage,
  ImportProgress,
  resetAllProductStockToZero,
} from '../../services/productService';
import { exportToExcel, exportToPDF } from '../../lib/exportUtils';
import { exportProductTemplate, parseProductUpload, batchUpsertProducts, ProductParseResult } from '../../services/productExcelService';
import { exportMarkedImportAnalysisExcel } from '../../utils/markedExcelAnalysisExporter';
import { invalidateMasterCache } from '../../utils/masterSyncCache';
import { useFeedback } from '../../context/FeedbackContext';

export default function ManajemenProduk() {
  const { showToast, showConfirm } = useFeedback();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCategoryFilter = (searchParams.get('category_id') || '').trim();
  const activeCategoryNameParam = (searchParams.get('category_name') || '').trim();
  const [products, setProducts] = useState<Produk[]>([]);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Produk | null>(null);

  // Riwayat Stok state
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [historyProduct, setHistoryProduct] = useState<Produk | null>(null);
  const [stockHistory, setStockHistory] = useState<RiwayatStok[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyStartDate, setHistoryStartDate] = useState('');
  const [historyEndDate, setHistoryEndDate] = useState('');

  // Form state
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [sellPrice, setSellPrice] = useState(0);
  const [buyPrice, setBuyPrice] = useState(0);
  const [stock, setStock] = useState(0);
  const [minStockAlert, setMinStockAlert] = useState(0);
  const [unit, setUnit] = useState('pcs');

  // Import & Template modal states
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [selectedImportFileName, setSelectedImportFileName] = useState('');
  const [parseResult, setParseResult] = useState<ProductParseResult | null>(null);
  const [previewFilter, setPreviewFilter] = useState<'auto' | 'all'>('auto');
  const [isImporting, setIsImporting] = useState(false);
  const [isExportingAnalysis, setIsExportingAnalysis] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [isSettingBulkStock, setIsSettingBulkStock] = useState(false);

  // Reset Inventory states
  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [resetMode, setResetMode] = useState<'zero_stock' | 'delete_all'>('zero_stock');
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [isResettingInventory, setIsResettingInventory] = useState(false);

  // Sorting & Server-Side Pagination states
  type SortField = 'name' | 'buy_price' | 'sell_price' | 'stock' | '';
  const [sortField, setSortField] = useState<SortField>('');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [totalProducts, setTotalProducts] = useState(0);
  const [lowStockCount, setLowStockCount] = useState(0);
  const [missingBuyPriceOnly, setMissingBuyPriceOnly] = useState(false);
  const [missingBuyPriceCount, setMissingBuyPriceCount] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
      setCurrentPage(1);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const activeCategoryLabel = useMemo(() => {
    if (!activeCategoryFilter) return '';
    const matched = categories.find((c) => c.id === activeCategoryFilter);
    return matched?.name || activeCategoryNameParam || activeCategoryFilter;
  }, [activeCategoryFilter, activeCategoryNameParam, categories]);

  const clearCategoryFilter = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('category_id');
    next.delete('category_name');
    setSearchParams(next, { replace: true });
    setCurrentPage(1);
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [sortField, sortDirection, activeCategoryFilter]);

  useEffect(() => {
    getProductCategories()
      .then(setCategories)
      .catch((error) => console.error('Failed to fetch product categories', error));
  }, []);

  const fetchProducts = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetchProductsPage({
        page: currentPage,
        limit: itemsPerPage,
        search: debouncedSearchQuery,
        categoryId: activeCategoryFilter || undefined,
        sortField,
        sortDirection,
        missingBuyPrice: missingBuyPriceOnly,
      });
      setProducts(res.products);
      setTotalProducts(res.total);
      setLowStockCount(res.lowStockCount);
      setMissingBuyPriceCount(res.missingBuyPriceCount);
    } catch (error) {
      console.error('Failed to fetch products', error);
    } finally {
      setLoading(false);
    }
  }, [currentPage, itemsPerPage, debouncedSearchQuery, activeCategoryFilter, sortField, sortDirection, missingBuyPriceOnly]);

  useEffect(() => {
    void fetchProducts();
  }, [fetchProducts]);

  const openAddModal = () => {
    setEditingProduct(null);
    setName('');
    setSku('');
    setCategoryId('');
    setSellPrice(0);
    setBuyPrice(0);
    setStock(0);
    setMinStockAlert(0);
    setUnit('pcs');
    setIsModalOpen(true);
  };

  const openEditModal = (product: Produk) => {
    setEditingProduct(product);
    setName(product.name);
    setSku(product.sku);
    setCategoryId(product.category_id || '');
    setSellPrice(product.sell_price);
    setBuyPrice(product.buy_price);
    setStock(product.stock);
    setMinStockAlert(product.min_stock_alert);
    setUnit(product.unit || 'pcs');
    setIsModalOpen(true);
  };

  const openHistoryModal = async (product: Produk) => {
    setHistoryProduct(product);
    setHistoryStartDate('');
    setHistoryEndDate('');
    setIsHistoryModalOpen(true);
    setLoadingHistory(true);
    try {
      const data = await getRiwayatStok(product.id);
      setStockHistory(data);
    } catch (error) {
      console.error('Failed to load stock history', error);
    } finally {
      setLoadingHistory(false);
    }
  };

  // Hitung filter & saldo awal untuk kartu stok
  let displayedHistory = stockHistory;
  let openingBalance = 0;
  let showOpeningBalance = false;

  if (historyStartDate || historyEndDate) {
    const start = historyStartDate ? new Date(historyStartDate).getTime() : 0;
    // End date covers the whole day
    const end = historyEndDate ? new Date(historyEndDate + 'T23:59:59').getTime() : Infinity;

    if (historyStartDate) {
      showOpeningBalance = true;
      const beforeStart = stockHistory.filter(h => new Date(h.tanggal).getTime() < start);
      beforeStart.forEach(h => {
        if (h.tipe === 'in') openingBalance += h.qty;
        else if (h.tipe === 'out') openingBalance -= h.qty;
      });
    }

    displayedHistory = stockHistory.filter(h => {
      const t = new Date(h.tanggal).getTime();
      return t >= start && t <= end;
    });
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (buyPrice > 100000000) {
        showToast('Harga beli tidak boleh melebihi Rp 100.000.000', 'error');
        return;
      }
      if (sellPrice > 100000000) {
        showToast('Harga jual tidak boleh melebihi Rp 100.000.000', 'error');
        return;
      }
      if (stock > 100000) {
        showToast('Stok awal tidak boleh melebihi 100.000 unit', 'error');
        return;
      }
      if (buyPrice < 0 || sellPrice < 0 || stock < 0) {
        showToast('Harga dan stok tidak boleh bernilai negatif', 'error');
        return;
      }

      if (buyPrice > sellPrice && sellPrice > 0) {
        const confirmSave = await showConfirm({
          title: 'Konfirmasi Harga Rugi',
          message: `Harga beli (Rp ${buyPrice.toLocaleString('id-ID')}) lebih tinggi dari harga jual (Rp ${sellPrice.toLocaleString('id-ID')}). Tetap simpan produk ini?`,
          confirmText: 'Tetap Simpan',
          variant: 'danger'
        });
        if (!confirmSave) return;
      }

      const productData = {
        name,
        sku,
        category_id: categoryId || null,
        sell_price: sellPrice,
        buy_price: buyPrice,
        stock,
        min_stock_alert: minStockAlert,
        unit,
        is_active: true
      };

      if (editingProduct) {
        await updateProduk(editingProduct.id, productData);
        showToast('Produk berhasil diperbarui', 'success');
      } else {
        await addProduk(productData);
        showToast('Produk baru berhasil ditambahkan', 'success');
      }
      setIsModalOpen(false);
      fetchProducts();
    } catch (error: any) {
      console.error('Error saving product', error);
      showToast(error.message || 'Gagal menyimpan produk', 'error');
    }
  };

  const resetImportModalState = () => {
    setSelectedImportFileName('');
    setParseResult(null);
    setPreviewFilter('auto');
    setImportProgress(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const openTemplateImportModal = () => {
    resetImportModalState();
    setIsTemplateModalOpen(true);
  };

  const closeTemplateImportModal = () => {
    if (isImporting) return;
    setIsTemplateModalOpen(false);
    resetImportModalState();
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const result = await parseProductUpload(file);
      setSelectedImportFileName(file.name);
      setParseResult(result);
      setPreviewFilter((result.autoSkuCount ?? 0) > 0 ? 'auto' : 'all');
    } catch (error: any) {
      setSelectedImportFileName('');
      setParseResult(null);
      showToast(error.message || 'Gagal memproses file Excel', 'error');
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleExportMarkedAnalysis = async () => {
    if (!parseResult?.analyzedRows?.length) return;
    setIsExportingAnalysis(true);
    try {
      const baseName = selectedImportFileName.replace(/\.[^.]+$/, '') || 'produk';
      await exportMarkedImportAnalysisExcel({
        fileName: `Analisa_Import_Produk_${baseName}.xlsx`,
        columns: [
          { key: 'sku', header: 'sku', width: 22, isText: true },
          { key: 'nama_produk', header: 'nama_produk', width: 36 },
          { key: 'kategori', header: 'kategori', width: 22 },
          { key: 'satuan', header: 'satuan', width: 14 },
          { key: 'harga_beli', header: 'harga_beli', width: 16, numFmt: '#,##0' },
          { key: 'harga_jual', header: 'harga_jual', width: 16, numFmt: '#,##0' },
          { key: 'stok_awal', header: 'stok_awal', width: 14, numFmt: '#,##0' },
          { key: 'min_stok_alert', header: 'min_stok_alert', width: 16, numFmt: '#,##0' },
        ],
        rows: parseResult.analyzedRows,
      });
    } catch (error: any) {
      showToast(error?.message || 'Gagal mengekspor Excel bertanda', 'error');
    } finally {
      setIsExportingAnalysis(false);
    }
  };

  const handleImportConfirm = async () => {
    if (!parseResult) return;

    setIsImporting(true);
    setImportProgress(null);
    try {
      const result = await batchUpsertProducts(parseResult, (progress) => {
        setImportProgress(progress);
      });
      await invalidateMasterCache('products');
      setIsTemplateModalOpen(false);
      resetImportModalState();
      await fetchProducts();
      showToast(
        `Berhasil memproses ${result.totalCount.toLocaleString('id-ID')} produk dalam ${result.totalBatches} batch (SKU lama diperbarui & SKU baru ditambahkan).`,
        'success'
      );
    } catch (error: any) {
      showToast(error.message || 'Gagal mengimpor produk', 'error');
    } finally {
      setIsImporting(false);
      setImportProgress(null);
    }
  };

  const handleDelete = async (id: string) => {
    const confirmed = await showConfirm({
      title: 'Hapus Produk',
      message: 'Yakin ingin menghapus produk ini?',
      confirmText: 'Hapus',
      variant: 'danger',
    });
    if (confirmed) {
      try {
        await deleteProduk(id);
        showToast('Produk berhasil dihapus', 'success');
        fetchProducts();
      } catch (error: any) {
        console.error('Error deleting product', error);
        showToast(error.message || 'Gagal menghapus produk', 'error');
      }
    }
  };

  const handleExportExcel = async () => {
    try {
      const allProducts = await fetchAllProductsPaged();
      exportToExcel(allProducts, 'Data_Produk');
    } catch (error: any) {
      showToast(error?.message || 'Gagal mengekspor data produk', 'error');
    }
  };

  const handleExportPDF = async () => {
    try {
      const allProducts = await fetchAllProductsPaged();
      const headers = ['SKU/Barcode', 'Nama Produk', 'Harga Beli', 'Harga Jual', 'Stok', 'Min. Stok', 'Satuan'];
      const data = allProducts.map(p => [
        p.sku,
        p.name,
        `Rp ${p.buy_price?.toLocaleString('id-ID') || 0}`,
        `Rp ${p.sell_price?.toLocaleString('id-ID') || 0}`,
        p.stock,
        p.min_stock_alert,
        p.unit || 'pcs'
      ]);
      exportToPDF(headers, data, 'Data_Produk', 'Laporan Data Produk Koperasi');
    } catch (error: any) {
      showToast(error?.message || 'Gagal mengekspor PDF data produk', 'error');
    }
  };

  const handleBulkSetStock100 = async () => {
    const confirmMsg =
      'Apakah Anda yakin ingin mengubah stok SELURUH produk di katalog menjadi 100 untuk keperluan uji coba?';
    const confirmed =
      typeof showConfirm === 'function'
        ? await showConfirm({
            title: 'Set Stok = 100 (Uji Coba)',
            message: confirmMsg,
            confirmText: 'Ya, Set Stok = 100',
            variant: 'primary',
          })
        : window.confirm(confirmMsg);

    if (!confirmed) return;

    setIsSettingBulkStock(true);
    try {
      await bulkSetAllProductStock(100);
      showToast('Stok seluruh produk berhasil diperbarui menjadi 100.', 'success');
      await fetchProducts();
    } catch (error: any) {
      console.error('Error setting bulk product stock', error);
      showToast(error?.message || 'Gagal memperbarui stok produk secara massal', 'error');
    } finally {
      setIsSettingBulkStock(false);
    }
  };

  const handleResetInventory = async () => {
    if (resetMode === 'delete_all' && resetConfirmText.trim().toUpperCase() !== 'RESET INVENTORY') {
      showToast('Ketik tepat "RESET INVENTORY" untuk mengonfirmasi penghapusan seluruh barang.', 'error');
      return;
    }

    setIsResettingInventory(true);
    try {
      if (resetMode === 'zero_stock') {
        await resetAllProductStockToZero();
        showToast('Stok seluruh barang di inventory berhasil direset menjadi 0.', 'success');
      } else {
        const deletedCount = await deleteAllProductsInventory();
        showToast(`Berhasil menghapus ${deletedCount} barang dari katalog inventory.`, 'success');
      }
      setIsResetModalOpen(false);
      setResetConfirmText('');
      await fetchProducts();
    } catch (error: any) {
      console.error('Error resetting inventory', error);
      showToast(error?.message || 'Gagal mereset barang inventory', 'error');
    } finally {
      setIsResettingInventory(false);
    }
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  const totalPages = Math.ceil(totalProducts / itemsPerPage);
  const paginatedProducts = products;

  return (
    <AdminLayout>
      <DataOriginScope origin="D1_LIVE">
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-display-sm font-display-sm text-primary">Katalog Produk</h1>
            <p className="text-body-lg text-on-surface-variant mt-2">Kelola master data produk dan inventory</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openTemplateImportModal}
              className="flex items-center gap-2 bg-surface-container-lowest border border-outline text-primary px-4 py-2 rounded-lg font-label-lg shadow-sm hover:bg-surface-container-low transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">upload_file</span>
              Template &amp; Import
            </button>
            <button
              type="button"
              onClick={handleBulkSetStock100}
              disabled={isSettingBulkStock || loading}
              className="flex items-center gap-2 bg-amber-50 border border-amber-300 text-amber-800 px-4 py-2 rounded-lg font-label-lg shadow-sm hover:bg-amber-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <span className="material-symbols-outlined text-[20px]">inventory_2</span>
              {isSettingBulkStock ? 'Memperbarui Stok...' : 'Set Stok = 100 (Uji Coba)'}
            </button>
            <button
              type="button"
              onClick={() => {
                setResetMode('zero_stock');
                setResetConfirmText('');
                setIsResetModalOpen(true);
              }}
              disabled={loading || products.length === 0}
              className="flex items-center gap-2 bg-error/10 border border-error/30 text-error px-4 py-2 rounded-lg font-label-lg shadow-sm hover:bg-error/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <span className="material-symbols-outlined text-[20px]">restart_alt</span>
              Reset Inventory
            </button>
            <div className="w-px h-6 bg-outline-variant/50 mx-1"></div>
            <button
              onClick={handleExportExcel}
              className="flex items-center gap-2 bg-green-600 text-white px-4 py-2 rounded-lg font-label-lg shadow hover:bg-green-700 transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">download</span>
              Excel
            </button>
            <button
              onClick={handleExportPDF}
              className="flex items-center gap-2 bg-red-600 text-white px-4 py-2 rounded-lg font-label-lg shadow hover:bg-red-700 transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">download</span>
              PDF
            </button>
            <button
              onClick={openAddModal}
              className="flex items-center gap-2 bg-primary text-on-primary px-4 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">add</span>
              Tambah Produk
            </button>
          </div>
        </div>

        {lowStockCount > 0 && !loading && (
          <div className="bg-error/10 border border-error/20 rounded-xl p-4 flex items-center gap-3 text-error">
            <span className="material-symbols-outlined">warning</span>
            <div className="flex-1">
              <p className="font-medium text-body-lg">
                {lowStockCount} produk perlu restock!
              </p>
              <p className="text-body-md text-error/80">
                Stok berada di bawah atau sama dengan batas minimum. Buka Manajemen Pembelian untuk restock.
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 bg-surface px-4 py-2 rounded-xl border border-outline-variant max-w-md flex-1 min-w-[240px]">
            <span className="material-symbols-outlined text-on-surface-variant">search</span>
            <input
              type="text"
              placeholder="Cari nama produk atau SKU..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="bg-transparent border-none outline-none flex-1 text-body-md text-on-surface"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeCategoryFilter && (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-800 border border-indigo-200 text-label-md font-semibold">
                <span>Kategori: {activeCategoryLabel}</span>
                <button
                  type="button"
                  onClick={clearCategoryFilter}
                  className="p-0.5 rounded-full hover:bg-indigo-200/70 transition-colors"
                  aria-label="Reset filter kategori"
                  title="Reset filter kategori"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {(missingBuyPriceCount > 0 || missingBuyPriceOnly) && (
            <button
              type="button"
              onClick={() => {
                setMissingBuyPriceOnly((prev) => !prev);
                setCurrentPage(1);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-label-md font-semibold transition-colors ${
                missingBuyPriceOnly
                  ? 'bg-amber-600 text-white border-amber-700 shadow-sm'
                  : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
              }`}
              title="Filter produk dengan Harga Beli = Rp 0 (input cepat kasir)"
            >
              <span className="material-symbols-outlined text-[18px]">price_check</span>
              Perlu Cek Modal ({missingBuyPriceCount.toLocaleString('id-ID')})
            </button>
            )}
          </div>
        </div>

        <div className="bg-surface rounded-2xl shadow-sm border border-outline-variant overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container-lowest border-b border-outline-variant text-label-md text-on-surface-variant">
                  <th className="p-4 font-label-md">SKU/Barcode</th>
                  <th
                    className="p-4 font-label-md cursor-pointer hover:bg-surface-container-low transition-colors select-none"
                    onClick={() => handleSort('name')}
                  >
                    <div className="flex items-center gap-1">
                      Nama Produk
                      {sortField === 'name' && (
                        <span className="material-symbols-outlined text-[16px]">
                          {sortDirection === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                        </span>
                      )}
                    </div>
                  </th>
                  <th
                    className="p-4 font-label-md text-right cursor-pointer hover:bg-surface-container-low transition-colors select-none"
                    onClick={() => handleSort('buy_price')}
                  >
                    <div className="flex items-center justify-end gap-1">
                      Harga Beli
                      {sortField === 'buy_price' && (
                        <span className="material-symbols-outlined text-[16px]">
                          {sortDirection === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                        </span>
                      )}
                    </div>
                  </th>
                  <th
                    className="p-4 font-label-md text-right cursor-pointer hover:bg-surface-container-low transition-colors select-none"
                    onClick={() => handleSort('sell_price')}
                  >
                    <div className="flex items-center justify-end gap-1">
                      Harga Jual
                      {sortField === 'sell_price' && (
                        <span className="material-symbols-outlined text-[16px]">
                          {sortDirection === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                        </span>
                      )}
                    </div>
                  </th>
                  <th
                    className="p-4 font-label-md text-right cursor-pointer hover:bg-surface-container-low transition-colors select-none"
                    onClick={() => handleSort('stock')}
                  >
                    <div className="flex items-center justify-end gap-1">
                      Stok
                      {sortField === 'stock' && (
                        <span className="material-symbols-outlined text-[16px]">
                          {sortDirection === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                        </span>
                      )}
                    </div>
                  </th>
                  <th className="p-4 font-label-md text-right">Min. Stok</th>
                  <th className="p-4 font-label-md text-center">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-on-surface-variant">Memuat data produk...</td>
                  </tr>
                ) : products.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-on-surface-variant">Belum ada produk yang terdaftar.</td>
                  </tr>
                ) : paginatedProducts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-on-surface-variant">Produk tidak ditemukan untuk pencarian "{searchQuery}".</td>
                  </tr>
                ) : (
                  paginatedProducts.map((p) => (
                    <tr key={p.id} className="border-b border-outline-variant/50 hover:bg-surface-container-lowest/50 transition-colors">
                      <td className="p-4 text-body-md text-on-surface font-mono text-sm">{p.sku}</td>
                      <td className="p-4 text-title-sm font-medium text-on-surface">{p.name}</td>
                      <td className="p-4 text-body-md text-on-surface text-right">
                        <div className="inline-flex flex-col items-end gap-0.5">
                          <span>Rp {p.buy_price?.toLocaleString('id-ID') || 0}</span>
                          {Number(p.buy_price || 0) <= 0 && (
                            <span
                              title="Harga beli masih Rp 0 (input cepat kasir). Lengkapi harga modal agar perhitungan HPP & laba akurat."
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-900 border border-amber-300"
                            >
                              Perlu Cek Modal
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-4 text-body-md text-on-surface text-right">
                        Rp {p.sell_price?.toLocaleString('id-ID') || 0}
                      </td>
                      <td className="p-4 text-body-md text-right font-medium">
                        {p.stock <= p.min_stock_alert ? (
                          <span className="inline-flex items-center gap-1 text-error bg-error/10 px-2 py-0.5 rounded" title="Stok menipis">
                            <span className="material-symbols-outlined text-[14px]">warning</span>
                            {p.stock}
                          </span>
                        ) : (
                          <span className="text-on-surface">{p.stock}</span>
                        )}
                        <span className="text-xs text-on-surface-variant ml-1">{p.unit}</span>
                      </td>
                      <td className="p-4 text-body-md text-on-surface-variant text-right">
                        {p.min_stock_alert}
                      </td>
                      <td className="p-4 flex items-center justify-center gap-2">
                        <button
                          onClick={() => openHistoryModal(p)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-tertiary hover:bg-tertiary/10 transition-colors"
                          title="Kartu Stok (Riwayat)"
                        >
                          <span className="material-symbols-outlined text-[18px]">history</span>
                        </button>
                        <button
                          onClick={() => openEditModal(p)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-primary hover:bg-primary/10 transition-colors"
                          title="Edit Produk"
                        >
                          <span className="material-symbols-outlined text-[18px]">edit</span>
                        </button>
                        <button
                          onClick={() => handleDelete(p.id)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-error hover:bg-error/10 transition-colors"
                          title="Hapus Produk"
                        >
                          <span className="material-symbols-outlined text-[18px]">delete</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-sm p-4 border-t border-outline-variant">
            <div className="flex items-center gap-2 text-on-surface-variant">
              <span>
                Menampilkan {totalProducts === 0 ? 0 : (currentPage - 1) * itemsPerPage + 1}-
                {Math.min(currentPage * itemsPerPage, totalProducts)} dari {totalProducts} produk
              </span>
              <select
                value={itemsPerPage}
                onChange={(e) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="ml-2 bg-transparent border-none font-medium text-on-surface outline-none cursor-pointer focus:ring-0"
              >
                <option value={10}>10 / halaman</option>
                <option value={25}>25 / halaman</option>
                <option value={50}>50 / halaman</option>
                <option value={100}>100 / halaman</option>
              </select>
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="px-3 py-1 text-sm bg-surface-container hover:bg-surface-container-high text-on-surface rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Prev
              </button>
              <span className="text-sm font-medium px-2 text-on-surface">
                {currentPage} / {totalPages || 1}
              </span>
              <button
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages || totalPages === 0}
                className="px-3 py-1 text-sm bg-surface-container hover:bg-surface-container-high text-on-surface rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-surface rounded-2xl w-full max-w-md overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col">
            <div className="p-6 border-b border-outline-variant/30">
              <h2 className="text-title-lg font-title-lg text-on-surface">
                {editingProduct ? 'Edit Produk' : 'Tambah Produk Baru'}
              </h2>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col flex-1 p-6 gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-label-md font-label-md text-on-surface-variant">Nama Produk</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-label-md font-label-md text-on-surface-variant">Kategori</label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                >
                  <option value="">Pilih Kategori (Opsional)</option>
                  {categories.map(cat => (
                    <option key={cat.id} value={cat.id}>{cat.name}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-label-md font-label-md text-on-surface-variant">SKU / Barcode</label>
                  <input
                    type="text"
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all font-mono"
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-label-md font-label-md text-on-surface-variant">Satuan</label>
                  <input
                    type="text"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                    placeholder="pcs, kg, dll"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-label-md font-label-md text-on-surface-variant">Harga Beli (Rp)</label>
                    <span className="text-[11px] text-on-surface-variant/60">Maks. 100 Jt</span>
                  </div>
                  <input
                    type="number"
                    value={buyPrice}
                    onChange={(e) => {
                      const valStr = e.target.value;
                      if (valStr === '') {
                        setBuyPrice(0);
                        return;
                      }
                      const val = Number(valStr);
                      // Deteksi barcode scanner tak sengaja terpindai (10 digit ke atas) atau nilai ekstrim
                      if (valStr.length > 9 || val > 100000000) {
                        showToast('Harga beli dibatasi maksimal Rp 100.000.000. Periksa apakah barcode terpindai ke kolom ini.', 'warning');
                        setBuyPrice(100000000);
                        return;
                      }
                      setBuyPrice(val < 0 ? 0 : val);
                    }}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                    min="0"
                    max="100000000"
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-label-md font-label-md text-on-surface-variant">Harga Jual (Rp)</label>
                    <span className="text-[11px] text-on-surface-variant/60">Maks. 100 Jt</span>
                  </div>
                  <input
                    type="number"
                    value={sellPrice}
                    onChange={(e) => {
                      const valStr = e.target.value;
                      if (valStr === '') {
                        setSellPrice(0);
                        return;
                      }
                      const val = Number(valStr);
                      if (valStr.length > 9 || val > 100000000) {
                        showToast('Harga jual dibatasi maksimal Rp 100.000.000.', 'warning');
                        setSellPrice(100000000);
                        return;
                      }
                      setSellPrice(val < 0 ? 0 : val);
                    }}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                    min="0"
                    max="100000000"
                    required
                  />
                </div>
              </div>

              {/* Peringatan visual jika harga beli lebih tinggi dari harga jual */}
              {buyPrice > 0 && sellPrice > 0 && buyPrice > sellPrice && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-800 text-xs">
                  <span className="material-symbols-outlined text-[18px] text-amber-600 shrink-0 mt-0.5">warning</span>
                  <div>
                    <span className="font-semibold block mb-0.5">Peringatan: Potensi Rugi Kotor</span>
                    Harga beli (Rp {buyPrice.toLocaleString('id-ID')}) lebih tinggi dari harga jual (Rp {sellPrice.toLocaleString('id-ID')}). Margin keuntungan akan bernilai minus.
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-label-md font-label-md text-on-surface-variant">Stok Awal</label>
                    <span className="text-[11px] text-on-surface-variant/60">Maks. 100.000</span>
                  </div>
                  <input
                    type="number"
                    value={stock}
                    onChange={(e) => {
                      const valStr = e.target.value;
                      if (valStr === '') {
                        setStock(0);
                        return;
                      }
                      const val = Number(valStr);
                      if (val > 100000) {
                        showToast('Stok awal dibatasi maksimal 100.000 unit.', 'warning');
                        setStock(100000);
                        return;
                      }
                      setStock(val < 0 ? 0 : val);
                    }}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                    min="0"
                    max="100000"
                    disabled={!!editingProduct} // Disable stok edit for existing product
                    required
                  />
                  {editingProduct && (
                    <span className="text-[11px] text-outline">Ubah via Restock Pembelian</span>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-label-md font-label-md text-on-surface-variant">Min. Stok (Alert)</label>
                    <span className="text-[11px] text-on-surface-variant/60">Maks. 100.000</span>
                  </div>
                  <input
                    type="number"
                    value={minStockAlert}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setMinStockAlert(Math.max(0, Math.min(100000, val)));
                    }}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                    min="0"
                    max="100000"
                    required
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-outline-variant/30 mt-4">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="bg-primary text-on-primary px-6 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors"
                >
                  Simpan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isHistoryModalOpen && historyProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-surface rounded-2xl w-full max-w-2xl overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/30">
              <div className="flex justify-between items-start mb-4">
                <div>
                  <h2 className="text-title-lg font-title-lg text-on-surface">Kartu Stok</h2>
                  <p className="text-body-md text-on-surface-variant mt-1">{historyProduct.name}</p>
                </div>
                <button onClick={() => setIsHistoryModalOpen(false)} className="text-on-surface-variant hover:text-on-surface">
                  <span className="material-symbols-outlined">close</span>
                </button>
              </div>

              {/* Date Filters */}
              <div className="flex gap-4 items-center bg-surface-container-lowest p-3 rounded-lg border border-outline-variant/30">
                <div className="flex items-center gap-2">
                  <label className="text-label-md text-on-surface-variant">Dari:</label>
                  <input
                    type="date"
                    value={historyStartDate}
                    onChange={(e) => setHistoryStartDate(e.target.value)}
                    className="px-2 py-1 bg-surface border border-outline-variant rounded focus:outline-primary text-body-sm"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-label-md text-on-surface-variant">Sampai:</label>
                  <input
                    type="date"
                    value={historyEndDate}
                    onChange={(e) => setHistoryEndDate(e.target.value)}
                    className="px-2 py-1 bg-surface border border-outline-variant rounded focus:outline-primary text-body-sm"
                  />
                </div>
                {(historyStartDate || historyEndDate) && (
                  <button
                    onClick={() => { setHistoryStartDate(''); setHistoryEndDate(''); }}
                    className="text-label-sm text-primary hover:underline ml-2"
                  >
                    Reset Filter
                  </button>
                )}
              </div>
            </div>

            <div className="p-6 overflow-y-auto">
              {loadingHistory ? (
                <div className="text-center py-8 text-on-surface-variant">Memuat riwayat stok...</div>
              ) : stockHistory.length === 0 ? (
                <div className="text-center py-8 text-on-surface-variant">Belum ada riwayat pergerakan stok.</div>
              ) : displayedHistory.length === 0 && showOpeningBalance ? (
                <div className="text-center py-8 text-on-surface-variant">
                  Tidak ada transaksi pada periode ini.<br />
                  <span className="font-bold mt-2 inline-block">Saldo Akhir: {openingBalance}</span>
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-surface-container-lowest border-b border-outline-variant text-label-md text-on-surface-variant">
                      <th className="p-3 font-label-md">Tanggal</th>
                      <th className="p-3 font-label-md">Keterangan</th>
                      <th className="p-3 font-label-md text-center">Tipe</th>
                      <th className="p-3 font-label-md text-right">Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {/* Opening Balance Row */}
                    {showOpeningBalance && (
                      <tr className="border-b border-outline-variant/80 bg-surface-container-lowest/30">
                        <td className="p-3 text-body-md text-on-surface italic">{new Date(historyStartDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                        <td className="p-3 text-body-md text-on-surface font-medium">Saldo Awal Periode</td>
                        <td className="p-3 text-center">-</td>
                        <td className="p-3 text-body-md font-bold text-right text-primary">{openingBalance}</td>
                      </tr>
                    )}

                    {/* Filtered History Rows */}
                    {displayedHistory.map(h => (
                      <tr key={h.id} className="border-b border-outline-variant/50 hover:bg-surface-container-lowest/50 transition-colors">
                        <td className="p-3 text-body-md text-on-surface">
                          <div className="flex flex-col">
                            <span>{new Date(h.tanggal).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
                            <span className="text-xs text-on-surface-variant">{new Date(h.tanggal).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                        </td>
                        <td className="p-3 text-body-md text-on-surface">{h.keterangan}</td>
                        <td className="p-3 text-center">
                          <span className={`inline-block px-2 py-1 rounded text-xs font-medium ${h.tipe === 'in' ? 'bg-success/20 text-success' : 'bg-error/20 text-error'}`}>
                            {h.tipe === 'in' ? 'Masuk' : 'Keluar'}
                          </span>
                        </td>
                        <td className="p-3 text-body-md font-medium text-right text-on-surface">{h.qty}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Modal Terpadu Template & Import Katalog Produk (.xlsx) */}
      {isTemplateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-surface rounded-2xl w-full max-w-2xl overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/30 flex items-center justify-between bg-surface-container-lowest">
              <div className="flex items-center gap-3">
                <span className="material-symbols-outlined text-primary text-[28px]">table_view</span>
                <div>
                  <h2 className="text-title-lg font-title-lg text-on-surface">Template &amp; Import Katalog Produk (.xlsx)</h2>
                  <p className="text-label-sm text-on-surface-variant mt-0.5">Unduh template, lihat daftar kategori, atau unggah file Excel hasil pengisian</p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeTemplateImportModal}
                disabled={isImporting}
                className="text-on-surface-variant hover:text-on-surface disabled:opacity-50"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="p-6 flex flex-col gap-4 overflow-y-auto">
              <div className="bg-surface-container-low rounded-lg p-4 text-body-md text-on-surface-variant flex flex-col gap-2">
                <p className="font-medium text-on-surface">Kolom pada Template Excel:</p>
                <p className="text-label-sm">
                  <code className="font-mono text-primary">sku</code> (kosongkan untuk SKU otomatis),{' '}
                  <code className="font-mono text-primary">nama_produk</code>,{' '}
                  <code className="font-mono text-primary">kategori</code> (opsional),{' '}
                  <code className="font-mono text-primary">satuan</code>,{' '}
                  <code className="font-mono text-primary">harga_beli</code>,{' '}
                  <code className="font-mono text-primary">harga_jual</code>,{' '}
                  <code className="font-mono text-primary">stok_awal</code>,{' '}
                  <code className="font-mono text-primary">min_stok_alert</code>
                </p>
              </div>

              <div className="bg-primary/5 border border-primary/20 rounded-lg p-4 flex flex-col gap-2">
                <div className="flex items-start gap-2">
                  <span className="material-symbols-outlined text-primary text-[20px] shrink-0 mt-0.5">category</span>
                  <div className="text-label-sm text-on-surface">
                    <p className="font-semibold">Catatan Pilihan Kategori Terdaftar:</p>
                    <p className="text-on-surface-variant mt-0.5">
                      Isi kolom <code className="font-mono text-on-surface">kategori</code> dengan salah satu nama kategori di bawah ini (tidak peka huruf besar/kecil). Daftar ini juga disertakan pada sheet <strong>Daftar Kategori</strong> di file Excel.
                    </p>
                  </div>
                </div>

                <div className="max-h-28 overflow-y-auto rounded-lg bg-white/80 border border-slate-200/80 p-2.5 text-xs leading-relaxed text-slate-700 select-all">
                  {categories.length > 0
                    ? categories.map((c) => c.name).join(', ')
                    : 'Belum ada kategori terdaftar.'}
                </div>
              </div>

              {/* Bagian 2: Upload File Excel (.xlsx) untuk Import Produk */}
              <div className="bg-surface-container-low border border-outline-variant/40 rounded-lg p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-body-md font-semibold text-on-surface">Upload File Excel (.xlsx)</p>
                    <p className="text-label-sm text-on-surface-variant">Pilih berkas template yang sudah diisi untuk dipratinjau dan diimpor</p>
                  </div>
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    className="hidden"
                    ref={fileInputRef}
                    onChange={handleFileUpload}
                    disabled={isImporting}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isImporting}
                    className="flex items-center gap-2 bg-surface-container-lowest border border-outline text-primary px-3.5 py-2 rounded-lg text-label-md font-medium shadow-sm hover:bg-surface-container transition-colors disabled:opacity-50 shrink-0"
                  >
                    <span className="material-symbols-outlined text-[18px]">upload_file</span>
                    {selectedImportFileName ? 'Ganti File' : 'Pilih File (.xlsx)'}
                  </button>
                </div>

                {selectedImportFileName && parseResult && (() => {
                  const readyCount = parseResult.newProducts.length + parseResult.updatedProducts.length;
                  const totalRawRows = parseResult.totalRawRows ?? parseResult.totalRows;
                  const skippedRows = parseResult.skippedRows ?? 0;
                  const duplicateMergedCount = parseResult.duplicateMergedCount ?? 0;
                  const unmatchedCategoriesCount = parseResult.unmatchedCategories?.length ?? 0;
                  const hasDiscrepancies =
                    skippedRows > 0 || duplicateMergedCount > 0 || unmatchedCategoriesCount > 0;
                  const autoSkuCount = parseResult.autoSkuCount ?? 0;
                  const allParsedProducts = [...parseResult.newProducts, ...parseResult.updatedProducts];
                  const filteredPreview =
                    previewFilter === 'auto' && autoSkuCount > 0
                      ? allParsedProducts.filter((p) => p.isAutoSku)
                      : allParsedProducts;
                  const visiblePreview = filteredPreview.slice(0, 50);

                  return (
                    <div className="rounded-lg bg-surface-container-lowest border border-outline-variant/40 p-3 flex flex-col gap-2.5 text-label-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-on-surface truncate">{selectedImportFileName}</span>
                        <span className="font-semibold text-primary shrink-0">
                          {readyCount.toLocaleString('id-ID')} / {totalRawRows.toLocaleString('id-ID')} baris siap impor
                          {autoSkuCount > 0 && (
                            <span className="text-indigo-700 font-medium">
                              {' '}• {autoSkuCount.toLocaleString('id-ID')} SKU dibuat otomatis
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-3 text-on-surface-variant">
                        <div className="flex flex-wrap items-center gap-4">
                          <span>Produk Baru: <strong className="text-primary">{parseResult.newProducts.length.toLocaleString('id-ID')}</strong></span>
                          <span>Produk Lama (Update): <strong className="text-secondary">{parseResult.updatedProducts.length.toLocaleString('id-ID')}</strong></span>
                          {autoSkuCount > 0 && (
                            <span className="inline-flex items-center gap-1 text-indigo-700">
                              SKU Otomatis: <strong>{autoSkuCount.toLocaleString('id-ID')}</strong>
                            </span>
                          )}
                        </div>
                        {(parseResult.analyzedRows?.length ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={handleExportMarkedAnalysis}
                            disabled={isExportingAnalysis || isImporting}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-50 ${
                              hasDiscrepancies
                                ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                                : 'bg-surface-container-low border-outline-variant text-on-surface hover:bg-surface-container'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[16px]">
                              {isExportingAnalysis ? 'refresh' : 'download'}
                            </span>
                            Export Excel Bertanda (.xlsx)
                          </button>
                        )}
                      </div>
                      {hasDiscrepancies && (
                        <div className="bg-amber-50 border border-amber-300 rounded-md p-2.5 text-amber-900 text-xs flex flex-col gap-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold">Analisa Selisih Data:</span>
                            {skippedRows > 0 && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded bg-red-100 text-red-900 border border-red-200 font-medium">
                                {skippedRows.toLocaleString('id-ID')} Dilewati (Kosong / Tanpa Nama)
                              </span>
                            )}
                            {duplicateMergedCount > 0 && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-medium">
                                {duplicateMergedCount.toLocaleString('id-ID')} SKU Duplikat (Ditimpa Baris Bawah)
                              </span>
                            )}
                            {unmatchedCategoriesCount > 0 && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-medium">
                                {unmatchedCategoriesCount.toLocaleString('id-ID')} Kategori Tidak Terdaftar
                              </span>
                            )}
                          </div>
                          {unmatchedCategoriesCount > 0 && (
                            <div>
                              <span className="font-medium">Kategori dilewati:</span>{' '}
                              {parseResult.unmatchedCategories!.join(', ')}
                            </div>
                          )}
                        </div>
                      )}
                      {readyCount === 0 ? (
                        <div className="text-amber-700 text-xs font-medium">
                          Tidak ada baris produk valid yang siap diimpor dari file ini.
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1.5 pt-1 border-t border-outline-variant/30">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-on-surface-variant">
                              Pratinjau Data ({visiblePreview.length} dari {filteredPreview.length.toLocaleString('id-ID')} baris)
                            </span>
                            {autoSkuCount > 0 && (
                              <div className="inline-flex rounded-md border border-outline-variant/60 overflow-hidden bg-surface">
                                <button
                                  type="button"
                                  onClick={() => setPreviewFilter('auto')}
                                  className={`px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                    previewFilter === 'auto'
                                      ? 'bg-indigo-600 text-white'
                                      : 'text-on-surface-variant hover:bg-surface-container-low'
                                  }`}
                                >
                                  SKU Otomatis ({autoSkuCount.toLocaleString('id-ID')})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPreviewFilter('all')}
                                  className={`px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                    previewFilter === 'all'
                                      ? 'bg-primary text-on-primary'
                                      : 'text-on-surface-variant hover:bg-surface-container-low'
                                  }`}
                                >
                                  Semua ({readyCount.toLocaleString('id-ID')})
                                </button>
                              </div>
                            )}
                          </div>
                          <div className="max-h-44 overflow-y-auto rounded-md border border-outline-variant/40 bg-surface">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead className="sticky top-0 bg-surface-container-low border-b border-outline-variant/40 text-on-surface-variant">
                                <tr>
                                  <th className="py-1.5 px-2 font-medium">SKU</th>
                                  <th className="py-1.5 px-2 font-medium">Nama Produk</th>
                                  <th className="py-1.5 px-2 font-medium text-right">Harga Jual</th>
                                  <th className="py-1.5 px-2 font-medium text-right">Stok</th>
                                </tr>
                              </thead>
                              <tbody>
                                {visiblePreview.map((item) => (
                                  <tr key={item.sku} className="border-b border-outline-variant/20 last:border-b-0">
                                    <td className="py-1.5 px-2 font-mono text-[11px] text-on-surface whitespace-nowrap">
                                      <div className="flex items-center gap-1.5">
                                        <span>{item.sku}</span>
                                        {item.isAutoSku && (
                                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-indigo-100 text-indigo-800 border border-indigo-200">
                                            Auto SKU
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td className="py-1.5 px-2 text-on-surface truncate max-w-[220px]" title={item.name}>
                                      {item.name}
                                    </td>
                                    <td className="py-1.5 px-2 text-right text-on-surface whitespace-nowrap">
                                      Rp {item.sell_price.toLocaleString('id-ID')}
                                    </td>
                                    <td className="py-1.5 px-2 text-right text-on-surface-variant whitespace-nowrap">
                                      {item.stock} {item.unit}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {isImporting && importProgress && (
                  <div className="bg-primary/5 border border-primary/20 rounded-lg p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between text-label-sm font-medium text-primary">
                      <span>
                        Mengimpor {importProgress.processedCount.toLocaleString('id-ID')} / {importProgress.totalCount.toLocaleString('id-ID')} produk (Batch {importProgress.currentBatch}/{importProgress.totalBatches})...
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
              </div>
            </div>

            <div className="p-5 border-t border-outline-variant/30 flex flex-wrap items-center justify-between gap-3 bg-surface-container-lowest">
              <button
                type="button"
                onClick={closeTemplateImportModal}
                disabled={isImporting}
                className="px-5 py-2.5 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors disabled:opacity-50"
              >
                Tutup
              </button>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    await exportProductTemplate(categories);
                  }}
                  disabled={isImporting}
                  className="flex items-center gap-2 bg-surface-container-lowest border border-outline text-primary px-4 py-2.5 rounded-lg font-label-lg shadow-sm hover:bg-surface-container-low transition-colors disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[18px]">download</span>
                  Download Template (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={handleImportConfirm}
                  disabled={
                    isImporting ||
                    !parseResult ||
                    parseResult.newProducts.length + parseResult.updatedProducts.length === 0
                  }
                  className="flex items-center gap-2 bg-primary text-on-primary px-5 py-2.5 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:bg-surface-container-highest disabled:text-outline"
                >
                  {isImporting ? (
                    <>
                      <span className="material-symbols-outlined text-[18px] animate-spin">refresh</span>
                      Mengimpor...
                    </>
                  ) : (
                    <>
                      <span className="material-symbols-outlined text-[18px]">upload_file</span>
                      Import Produk (.xlsx)
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Reset Barang Inventory */}
      {isResetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-surface rounded-2xl w-full max-w-md overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col">
            <div className="p-6 border-b border-outline-variant/30 flex items-center gap-3 bg-surface-container-lowest">
              <span className="material-symbols-outlined text-error text-[28px]">restart_alt</span>
              <div>
                <h2 className="text-title-lg font-title-lg text-on-surface">Reset Barang Inventory</h2>
                <p className="text-label-sm text-on-surface-variant mt-0.5">Pilih jenis reset untuk {products.length} produk</p>
              </div>
            </div>

            <div className="p-6 flex flex-col gap-3">
              <label
                className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                  resetMode === 'zero_stock'
                    ? 'border-primary bg-primary/5'
                    : 'border-outline-variant/50 hover:bg-surface-container-low'
                }`}
              >
                <input
                  type="radio"
                  name="resetMode"
                  value="zero_stock"
                  checked={resetMode === 'zero_stock'}
                  onChange={() => setResetMode('zero_stock')}
                  className="mt-1"
                />
                <div>
                  <p className="font-medium text-body-md text-on-surface">Reset Stok Menjadi 0</p>
                  <p className="text-label-sm text-on-surface-variant mt-0.5">
                    Mengubah stok seluruh barang menjadi 0. Daftar produk, SKU, harga, dan kategori tetap dipertahankan.
                  </p>
                </div>
              </label>

              <label
                className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                  resetMode === 'delete_all'
                    ? 'border-error bg-error/5'
                    : 'border-outline-variant/50 hover:bg-surface-container-low'
                }`}
              >
                <input
                  type="radio"
                  name="resetMode"
                  value="delete_all"
                  checked={resetMode === 'delete_all'}
                  onChange={() => setResetMode('delete_all')}
                  className="mt-1"
                />
                <div>
                  <p className="font-medium text-body-md text-error">Hapus Seluruh Barang di Katalog</p>
                  <p className="text-label-sm text-on-surface-variant mt-0.5">
                    Menghapus semua data produk dari inventory. Hanya dapat dilakukan jika produk tidak terikat riwayat transaksi.
                  </p>
                </div>
              </label>

              {resetMode === 'delete_all' && (
                <div className="mt-1 flex flex-col gap-1.5">
                  <label className="text-label-sm font-medium text-error">
                    Ketik <code className="font-mono font-bold">RESET INVENTORY</code> untuk konfirmasi:
                  </label>
                  <input
                    type="text"
                    value={resetConfirmText}
                    onChange={(e) => setResetConfirmText(e.target.value)}
                    placeholder="RESET INVENTORY"
                    className="w-full px-3 py-2 rounded-lg border border-error/40 bg-surface text-body-md text-on-surface outline-none focus:border-error"
                  />
                </div>
              )}
            </div>

            <div className="p-5 border-t border-outline-variant/30 flex items-center justify-end gap-3 bg-surface-container-lowest">
              <button
                type="button"
                onClick={() => setIsResetModalOpen(false)}
                disabled={isResettingInventory}
                className="px-5 py-2.5 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleResetInventory}
                disabled={
                  isResettingInventory ||
                  (resetMode === 'delete_all' && resetConfirmText.trim().toUpperCase() !== 'RESET INVENTORY')
                }
                className={`flex items-center gap-2 px-5 py-2.5 rounded-lg font-label-lg shadow transition-colors disabled:opacity-50 ${
                  resetMode === 'delete_all'
                    ? 'bg-error text-white hover:bg-error/90'
                    : 'bg-primary text-on-primary hover:bg-primary/90'
                }`}
              >
                {isResettingInventory ? 'Memproses...' : resetMode === 'delete_all' ? 'Hapus Semua Barang' : 'Reset Stok ke 0'}
              </button>
            </div>
          </div>
        </div>
      )}

          </DataOriginScope>
    </AdminLayout>
  );
}
