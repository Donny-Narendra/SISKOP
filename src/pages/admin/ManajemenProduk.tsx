import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RefreshCw, X } from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import {
  Produk,
  RiwayatStok,
  getRiwayatStok,
  ProductCategory,
  getProductCategories,
} from '../../services/koperasiService';
import {
  bulkSetAllProductStock,
  createProduct,
  createStockMovement,
  deleteAllProductsInventory,
  deleteProduct,
  ImportProgress,
  loadSyncedProductsCatalog,
  resetAllProductStockToZero,
  updateProduct,
  type CreateStockMovementPayload,
  type StockMovementResult,
} from '../../services/productService';
import { exportToExcel, exportToPDF } from '../../lib/exportUtils';
import { exportProductTemplate, parseProductUpload, batchUpsertProducts, ProductParseResult } from '../../services/productExcelService';
import { exportMarkedImportAnalysisExcel } from '../../utils/markedExcelAnalysisExporter';
import {
  invalidateMasterCache,
  type SyncMetadata,
  type SyncedMasterLoadResult,
} from '../../utils/masterSyncCache';
import { useFeedback } from '../../context/FeedbackContext';

export type ProductSortField = 'name' | 'sku' | 'buy_price' | 'sell_price' | 'stock' | '';
export type ProductStockStatusFilter = 'all' | 'low' | 'out';
export type StockAdjustMode = 'adjustment' | 'opname' | 'restock';

export interface ProductKpiSummary {
  totalCatalogCount: number;
  lowStockCount: number;
  outOfStockCount: number;
  missingBuyPriceCount: number;
}

export interface ProductFilterSortCriteria {
  searchQuery: string;
  categoryId: string;
  stockStatus: ProductStockStatusFilter;
  missingBuyPriceOnly: boolean;
  sortField: ProductSortField;
  sortDirection: 'asc' | 'desc';
}

export interface ManajemenProdukProps {
  initialProducts?: Produk[];
  initialCategories?: ProductCategory[];
  initialSyncMeta?: SyncMetadata | null;
  initialLoading?: boolean;
  initialSearchQuery?: string;
  initialStockStatusFilter?: ProductStockStatusFilter;
  initialMissingBuyPriceOnly?: boolean;
  initialSortField?: ProductSortField;
  initialSortDirection?: 'asc' | 'desc';
  initialPage?: number;
  initialItemsPerPage?: number;
  initialAdjustProduct?: Produk | null;
}

export function computeProductKpis(products: ReadonlyArray<Produk>): ProductKpiSummary {
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let missingBuyPriceCount = 0;

  for (const p of products) {
    const stock = Number(p.stock ?? 0);
    const minAlert = Number(p.min_stock_alert ?? 0);
    if (stock <= minAlert) {
      lowStockCount += 1;
    }
    if (stock <= 0) {
      outOfStockCount += 1;
    }
    if (p.is_active && Number(p.buy_price || 0) <= 0) {
      missingBuyPriceCount += 1;
    }
  }

  return {
    totalCatalogCount: products.length,
    lowStockCount,
    outOfStockCount,
    missingBuyPriceCount,
  };
}

export function filterAndSortProducts(
  products: ReadonlyArray<Produk>,
  criteria: ProductFilterSortCriteria
): Produk[] {
  const q = criteria.searchQuery.trim().toLowerCase();
  const catId = criteria.categoryId.trim();

  const filtered = products.filter((p) => {
    if (catId && catId !== 'all' && (p.category_id || '') !== catId) {
      return false;
    }

    if (criteria.stockStatus === 'low' && Number(p.stock ?? 0) > Number(p.min_stock_alert ?? 0)) {
      return false;
    }
    if (criteria.stockStatus === 'out' && Number(p.stock ?? 0) > 0) {
      return false;
    }

    if (criteria.missingBuyPriceOnly && (!p.is_active || Number(p.buy_price || 0) > 0)) {
      return false;
    }

    if (q) {
      const skuMatch = String(p.sku || '').toLowerCase().includes(q);
      const nameMatch = String(p.name || '').toLowerCase().includes(q);
      const catMatch = String(p.category_name || '').toLowerCase().includes(q);
      if (!skuMatch && !nameMatch && !catMatch) {
        return false;
      }
    }

    return true;
  });

  if (!criteria.sortField) {
    return filtered;
  }

  const dir = criteria.sortDirection === 'desc' ? -1 : 1;
  const field = criteria.sortField;

  return [...filtered].sort((a, b) => {
    if (field === 'name' || field === 'sku') {
      const aVal = String(a[field] || '');
      const bVal = String(b[field] || '');
      return aVal.localeCompare(bVal, 'id', { sensitivity: 'base' }) * dir;
    }
    const aNum = Number(a[field] ?? 0);
    const bNum = Number(b[field] ?? 0);
    return (aNum - bNum) * dir;
  });
}

export function paginateProducts(
  products: ReadonlyArray<Produk>,
  currentPage: number,
  itemsPerPage: number
): {
  paginatedProducts: Produk[];
  totalProducts: number;
  totalPages: number;
  safePage: number;
} {
  const safeLimit = Math.max(1, Math.floor(itemsPerPage || 10));
  const totalProducts = products.length;
  const totalPages = Math.ceil(totalProducts / safeLimit);
  const safePage = totalPages === 0 ? 1 : Math.min(Math.max(1, currentPage), totalPages);
  const start = (safePage - 1) * safeLimit;
  return {
    paginatedProducts: products.slice(start, start + safeLimit),
    totalProducts,
    totalPages,
    safePage,
  };
}

export function applyProductCreateInPlace(
  products: ReadonlyArray<Produk>,
  created: Produk
): Produk[] {
  return [created, ...products.filter((p) => p.id !== created.id)];
}

export function applyProductUpdateInPlace(
  products: ReadonlyArray<Produk>,
  updated: Produk
): Produk[] {
  return products.map((p) => (p.id === updated.id ? updated : p));
}

export function applyProductDeleteInPlace(
  products: ReadonlyArray<Produk>,
  deletedId: string,
  result?: { deactivated?: boolean; product?: Produk }
): Produk[] {
  if (result?.deactivated && result.product) {
    const updated = result.product;
    return products.map((p) => (p.id === deletedId ? updated : p));
  }
  return products.filter((p) => p.id !== deletedId);
}

export function applyStockMovementInPlace(
  products: ReadonlyArray<Produk>,
  productId: string,
  result: StockMovementResult
): Produk[] {
  const updatedRow =
    result.product ??
    result.products?.find((item) => item.id === productId) ??
    result.products?.[0] ??
    null;
  if (!updatedRow) {
    return [...products];
  }
  return products.map((p) => (p.id === productId ? updatedRow : p));
}

export function buildStockMovementPayload(params: {
  productId: string;
  mode: StockAdjustMode;
  qtyDelta: number;
  actualStock: number;
  restockQty: number;
  restockUnitCost: number;
  supplierInvoiceNumber?: string;
  notes?: string;
}): CreateStockMovementPayload {
  const trimmedNotes = params.notes?.trim() || undefined;
  if (params.mode === 'opname') {
    return {
      movement_type: 'opname',
      product_id: params.productId,
      actual_stock: Math.max(0, Math.round(params.actualStock)),
      ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    };
  }
  if (params.mode === 'restock') {
    const trimmedInvoice = params.supplierInvoiceNumber?.trim() || undefined;
    return {
      movement_type: 'restock',
      product_id: params.productId,
      qty: Math.max(1, Math.round(params.restockQty)),
      unit_cost: Math.max(0, Math.round(params.restockUnitCost)),
      ...(trimmedInvoice ? { supplier_invoice_number: trimmedInvoice } : {}),
      ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    };
  }
  return {
    movement_type: 'adjustment',
    product_id: params.productId,
    qty_delta: Math.round(params.qtyDelta),
    ...(trimmedNotes ? { notes: trimmedNotes } : {}),
  };
}

export function formatSyncDeltaToast(
  res: SyncedMasterLoadResult<Produk[]>,
  isFullRefresh?: boolean
): { message: string; type: 'success' | 'info' } {
  if (isFullRefresh) {
    return {
      message: `Katalog dimuat ulang penuh (${res.data.length.toLocaleString('id-ID')} produk).`,
      type: 'success',
    };
  }
  if ((res.deltaCount ?? 0) > 0) {
    return {
      message: `${res.deltaCount} produk diperbarui`,
      type: 'success',
    };
  }
  if (res.syncMode === 'full') {
    return {
      message: `Katalog disinkronkan penuh (${res.data.length.toLocaleString('id-ID')} produk).`,
      type: 'success',
    };
  }
  return {
    message: 'Data produk sudah terbaru',
    type: 'info',
  };
}

export default function ManajemenProduk({
  initialProducts,
  initialCategories,
  initialSyncMeta = null,
  initialLoading,
  initialSearchQuery = '',
  initialStockStatusFilter = 'all',
  initialMissingBuyPriceOnly = false,
  initialSortField = '',
  initialSortDirection = 'asc',
  initialPage = 1,
  initialItemsPerPage = 10,
  initialAdjustProduct = null,
}: ManajemenProdukProps = {}) {
  const { showToast, showConfirm } = useFeedback();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCategoryFilter = (searchParams.get('category_id') || '').trim();
  const activeCategoryNameParam = (searchParams.get('category_name') || '').trim();
  const [allProducts, setAllProducts] = useState<Produk[]>(initialProducts ?? []);
  const [categories, setCategories] = useState<ProductCategory[]>(initialCategories ?? []);
  const [syncMeta, setSyncMeta] = useState<SyncMetadata | null>(initialSyncMeta ?? null);
  const [loading, setLoading] = useState(initialLoading ?? initialProducts === undefined);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Produk | null>(null);

  // Stock Adjust / Opname / Restock modal states
  const [adjustProduct, setAdjustProduct] = useState<Produk | null>(initialAdjustProduct ?? null);
  const [adjustMode, setAdjustMode] = useState<StockAdjustMode>('adjustment');
  const [adjustQtyDelta, setAdjustQtyDelta] = useState<string>('0');
  const [adjustActualStock, setAdjustActualStock] = useState<string>(
    initialAdjustProduct ? String(initialAdjustProduct.stock) : '0'
  );
  const [adjustRestockQty, setAdjustRestockQty] = useState<string>('1');
  const [adjustUnitCost, setAdjustUnitCost] = useState<string>(
    initialAdjustProduct ? String(initialAdjustProduct.buy_price || 0) : '0'
  );
  const [adjustSupplierInvoice, setAdjustSupplierInvoice] = useState<string>('');
  const [adjustNotes, setAdjustNotes] = useState<string>('');
  const [isSubmittingAdjust, setIsSubmittingAdjust] = useState(false);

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

  // Client-side Filtering, Sorting & Pagination states (0 D1 reads)
  const [sortField, setSortField] = useState<ProductSortField>(initialSortField);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>(initialSortDirection);
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);
  const [stockStatusFilter, setStockStatusFilter] = useState<ProductStockStatusFilter>(
    initialStockStatusFilter
  );
  const [missingBuyPriceOnly, setMissingBuyPriceOnly] = useState(initialMissingBuyPriceOnly);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [itemsPerPage, setItemsPerPage] = useState(initialItemsPerPage);

  const activeCategoryLabel = useMemo(() => {
    if (!activeCategoryFilter) return '';
    const matched = categories.find((c) => c.id === activeCategoryFilter);
    return matched?.name || activeCategoryNameParam || activeCategoryFilter;
  }, [activeCategoryFilter, activeCategoryNameParam, categories]);

  const setCategoryFilterParam = useCallback(
    (nextCategoryId: string) => {
      const next = new URLSearchParams(searchParams);
      if (nextCategoryId) {
        next.set('category_id', nextCategoryId);
        const matched = categories.find((c) => c.id === nextCategoryId);
        if (matched?.name) {
          next.set('category_name', matched.name);
        } else {
          next.delete('category_name');
        }
      } else {
        next.delete('category_id');
        next.delete('category_name');
      }
      setSearchParams(next, { replace: true });
      setCurrentPage(1);
    },
    [categories, searchParams, setSearchParams]
  );

  const clearCategoryFilter = () => {
    setCategoryFilterParam('');
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [
    searchQuery,
    sortField,
    sortDirection,
    activeCategoryFilter,
    stockStatusFilter,
    missingBuyPriceOnly,
    itemsPerPage,
  ]);

  useEffect(() => {
    getProductCategories()
      .then(setCategories)
      .catch((error) => console.error('Failed to fetch product categories', error));
  }, []);

  const loadCatalog = useCallback(
    async (options?: {
      forceDeltaCheck?: boolean;
      forceFullRefresh?: boolean;
      showFeedback?: boolean;
    }) => {
      const isManualSync = Boolean(options?.forceDeltaCheck || options?.forceFullRefresh);
      try {
        if (isManualSync) {
          setIsSyncing(true);
        } else {
          setLoading(true);
        }

        const res = await loadSyncedProductsCatalog({
          forceDeltaCheck: options?.forceDeltaCheck,
          forceFullRefresh: options?.forceFullRefresh,
          onSyncMeta: (meta) => setSyncMeta(meta),
        });

        setAllProducts(res.data);
        setSyncMeta({
          version: res.version,
          source: res.source,
          syncedAt: res.syncedAt,
          lastSyncedAt: res.lastSyncedAt,
          syncMode: res.syncMode,
          deltaCount: res.deltaCount,
        });

        if (options?.showFeedback) {
          const toast = formatSyncDeltaToast(res, options?.forceFullRefresh);
          showToastRef.current(toast.message, toast.type);
        }
        return res;
      } catch (error: any) {
        console.error('Failed to load products catalog', error);
        showToastRef.current(error?.message || 'Gagal memuat katalog produk', 'error');
        return null;
      } finally {
        if (isManualSync) {
          setIsSyncing(false);
        } else {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const kpis = useMemo(() => computeProductKpis(allProducts), [allProducts]);

  const filteredAndSortedProducts = useMemo(
    () =>
      filterAndSortProducts(allProducts, {
        searchQuery,
        categoryId: activeCategoryFilter,
        stockStatus: stockStatusFilter,
        missingBuyPriceOnly,
        sortField,
        sortDirection,
      }),
    [
      allProducts,
      searchQuery,
      activeCategoryFilter,
      stockStatusFilter,
      missingBuyPriceOnly,
      sortField,
      sortDirection,
    ]
  );

  const { paginatedProducts, totalProducts, totalPages, safePage } = useMemo(
    () => paginateProducts(filteredAndSortedProducts, currentPage, itemsPerPage),
    [filteredAndSortedProducts, currentPage, itemsPerPage]
  );

  const openAdjustModal = (product: Produk) => {
    setAdjustProduct(product);
    setAdjustMode('adjustment');
    setAdjustQtyDelta('0');
    setAdjustActualStock(String(product.stock));
    setAdjustRestockQty('1');
    setAdjustUnitCost(String(product.buy_price || 0));
    setAdjustSupplierInvoice('');
    setAdjustNotes('');
  };

  const closeAdjustModal = () => {
    if (isSubmittingAdjust) return;
    setAdjustProduct(null);
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustProduct || isSubmittingAdjust) return;

    const currentStock = Number(adjustProduct.stock ?? 0);
    const parsedDelta = Math.round(Number(adjustQtyDelta || 0));
    const parsedActual = Math.round(Number(adjustActualStock || 0));
    const parsedRestockQty = Math.round(Number(adjustRestockQty || 0));
    const parsedUnitCost = Math.round(Number(adjustUnitCost || 0));

    if (adjustMode === 'adjustment') {
      if (!Number.isFinite(parsedDelta) || parsedDelta === 0) {
        showToast('Selisih penyesuaian stok tidak boleh nol.', 'error');
        return;
      }
      if (currentStock + parsedDelta < 0) {
        showToast(
          `Stok tidak mencukupi. Stok saat ini ${currentStock}, tidak bisa dikurangi ${Math.abs(parsedDelta)}.`,
          'error'
        );
        return;
      }
    } else if (adjustMode === 'opname') {
      if (!Number.isFinite(parsedActual) || parsedActual < 0) {
        showToast('Stok fisik opname tidak boleh bernilai negatif.', 'error');
        return;
      }
    } else if (adjustMode === 'restock') {
      if (!Number.isFinite(parsedRestockQty) || parsedRestockQty <= 0) {
        showToast('Jumlah restock harus lebih besar dari 0.', 'error');
        return;
      }
      if (!Number.isFinite(parsedUnitCost) || parsedUnitCost < 0) {
        showToast('Harga modal per unit tidak boleh bernilai negatif.', 'error');
        return;
      }
    }

    setIsSubmittingAdjust(true);
    try {
      const payload = buildStockMovementPayload({
        productId: adjustProduct.id,
        mode: adjustMode,
        qtyDelta: parsedDelta,
        actualStock: parsedActual,
        restockQty: parsedRestockQty,
        restockUnitCost: parsedUnitCost,
        supplierInvoiceNumber: adjustSupplierInvoice,
        notes: adjustNotes,
      });
      const res = await createStockMovement(payload);
      setAllProducts((prev) => applyStockMovementInPlace(prev, adjustProduct.id, res));
      if (res.syncVersion) {
        setSyncMeta((prev) => (prev ? { ...prev, version: res.syncVersion! } : prev));
      }
      const nextStockLabel =
        res.new_stock ??
        res.product?.stock ??
        res.products?.[0]?.stock ??
        adjustProduct.stock;
      showToast(
        `Stok ${adjustProduct.name} diperbarui (${currentStock} → ${nextStockLabel} ${adjustProduct.unit || 'pcs'}).`,
        'success'
      );
      setAdjustProduct(null);
    } catch (error: any) {
      console.error('Error adjusting product stock', error);
      showToast(error?.message || 'Gagal memperbarui stok produk', 'error');
    } finally {
      setIsSubmittingAdjust(false);
    }
  };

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
        is_active: editingProduct ? editingProduct.is_active : true,
      };

      if (editingProduct) {
        const res = await updateProduct(editingProduct.id, productData);
        setAllProducts((prev) => applyProductUpdateInPlace(prev, res.product));
        if (res.syncVersion) {
          setSyncMeta((prev) => (prev ? { ...prev, version: res.syncVersion! } : prev));
        }
        showToast('Produk berhasil diperbarui', 'success');
      } else {
        const res = await createProduct(productData);
        setAllProducts((prev) => applyProductCreateInPlace(prev, res.product));
        if (res.syncVersion) {
          setSyncMeta((prev) => (prev ? { ...prev, version: res.syncVersion! } : prev));
        }
        showToast('Produk baru berhasil ditambahkan', 'success');
      }
      setIsModalOpen(false);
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
      await loadCatalog({ forceFullRefresh: true });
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
        const res = await deleteProduct(id);
        setAllProducts((prev) => applyProductDeleteInPlace(prev, id, res));
        if (res.syncVersion) {
          setSyncMeta((prev) => (prev ? { ...prev, version: res.syncVersion! } : prev));
        }
        showToast(
          res.deactivated ? 'Produk dinonaktifkan karena memiliki riwayat transaksi' : 'Produk berhasil dihapus',
          'success'
        );
      } catch (error: any) {
        console.error('Error deleting product', error);
        showToast(error.message || 'Gagal menghapus produk', 'error');
      }
    }
  };

  const handleExportExcel = () => {
    const exportList = filteredAndSortedProducts.length > 0 ? filteredAndSortedProducts : allProducts;
    if (exportList.length === 0) {
      showToast('Belum ada data produk untuk diekspor', 'warning');
      return;
    }
    try {
      exportToExcel(exportList, 'Data_Produk');
    } catch (error: any) {
      showToast(error?.message || 'Gagal mengekspor data produk', 'error');
    }
  };

  const handleExportPDF = () => {
    const exportList = filteredAndSortedProducts.length > 0 ? filteredAndSortedProducts : allProducts;
    if (exportList.length === 0) {
      showToast('Belum ada data produk untuk diekspor', 'warning');
      return;
    }
    try {
      const headers = ['SKU/Barcode', 'Nama Produk', 'Harga Beli', 'Harga Jual', 'Stok', 'Min. Stok', 'Satuan'];
      const data = exportList.map(p => [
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
      await loadCatalog({ forceFullRefresh: true });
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
      await loadCatalog({ forceFullRefresh: true });
    } catch (error: any) {
      console.error('Error resetting inventory', error);
      showToast(error?.message || 'Gagal mereset barang inventory', 'error');
    } finally {
      setIsResettingInventory(false);
    }
  };

  const handleSort = (field: Exclude<ProductSortField, ''>) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  return (
    <AdminLayout>
      <DataOriginScope origin="INDEXEDDB_CACHE">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h1 className="text-display-sm font-display-sm text-primary">Katalog Produk</h1>
              <p className="text-body-lg text-on-surface-variant mt-1">Kelola master data produk dan inventory</p>
            </div>
            {syncMeta && (
              <span
                data-origin-ignore="true"
                data-testid="products-sync-badge"
                title={`Terakhir sinkron: ${syncMeta.syncedAt}${syncMeta.lastSyncedAt ? ` (cursor: ${syncMeta.lastSyncedAt})` : ''}`}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${
                  syncMeta.source === 'cache'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-sky-50 text-sky-700 border-sky-200'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    syncMeta.source === 'cache' ? 'bg-emerald-500' : 'bg-sky-500'
                  }`}
                />
                {syncMeta.source === 'cache'
                  ? `Cache Lokal (v${syncMeta.version})`
                  : `Tersinkron (v${syncMeta.version})`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5" data-origin-ignore="true">
              <button
                type="button"
                data-testid="sync-products-button"
                onClick={(e) => {
                  if (e.shiftKey) {
                    void loadCatalog({ forceFullRefresh: true, showFeedback: true });
                  } else {
                    void loadCatalog({ forceDeltaCheck: true, showFeedback: true });
                  }
                }}
                disabled={loading || isSyncing}
                title="Klik untuk sinkron delta terbaru • Shift+Klik untuk muat ulang penuh"
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-outline bg-surface-container-lowest hover:bg-surface-container-low text-primary font-label-lg shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 shrink-0 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Menyinkronkan...' : 'Sinkronkan'}</span>
              </button>
              <button
                type="button"
                data-testid="force-full-sync-products-button"
                onClick={() => void loadCatalog({ forceFullRefresh: true, showFeedback: true })}
                disabled={loading || isSyncing}
                title="Muat Ulang Penuh dari server (abaikan cache lokal)"
                className="inline-flex items-center justify-center px-3 py-2 rounded-lg border border-outline-variant bg-surface hover:bg-surface-container-low text-on-surface-variant text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
              >
                Muat Ulang Penuh
              </button>
            </div>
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
              disabled={loading || allProducts.length === 0}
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

        {/* KPI Summary Strip (Virtual Computed) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span className="text-label-sm font-semibold text-on-surface-variant">Total Produk Katalog</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-total-catalog"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              {kpis.totalCatalogCount.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span className="text-label-sm font-semibold text-on-surface-variant">Stok Kritis</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-low-stock"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              {kpis.lowStockCount.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span className="text-label-sm font-semibold text-on-surface-variant">Stok Habis</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-out-of-stock"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              {kpis.outOfStockCount.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span className="text-label-sm font-semibold text-on-surface-variant">Perlu Cek Modal</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-missing-buy-price"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              {kpis.missingBuyPriceCount.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
        </div>

        {kpis.lowStockCount > 0 && !loading && (
          <div className="bg-error/10 border border-error/20 rounded-xl p-4 flex items-center gap-3 text-error">
            <span className="material-symbols-outlined">warning</span>
            <div className="flex-1">
              <p className="font-medium text-body-lg">
                {kpis.lowStockCount} produk perlu restock!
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
              placeholder="Cari nama produk, SKU, atau kategori..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-transparent border-none outline-none flex-1 text-body-md text-on-surface"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter kategori produk"
              data-testid="category-filter-select"
              value={activeCategoryFilter}
              onChange={(e) => setCategoryFilterParam(e.target.value)}
              className="px-3 py-2 rounded-xl bg-surface border border-outline-variant text-label-md font-medium text-on-surface outline-none cursor-pointer"
            >
              <option value="">Semua Kategori</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <div
              className="inline-flex rounded-xl border border-outline-variant bg-surface overflow-hidden"
              role="group"
              aria-label="Filter status stok"
            >
              {(
                [
                  { id: 'all', label: 'Semua' },
                  { id: 'low', label: 'Stok Kritis' },
                  { id: 'out', label: 'Stok Habis' },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  data-testid={`stock-status-pill-${option.id}`}
                  onClick={() => {
                    setStockStatusFilter(option.id);
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-2 text-label-md font-semibold transition-colors cursor-pointer ${
                    stockStatusFilter === option.id
                      ? 'bg-primary text-on-primary'
                      : 'text-on-surface-variant hover:bg-surface-container-low'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>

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

            {(kpis.missingBuyPriceCount > 0 || missingBuyPriceOnly) && (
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
              Perlu Cek Modal ({kpis.missingBuyPriceCount.toLocaleString('id-ID')})
            </button>
            )}
          </div>
        </div>

        <div className="bg-surface rounded-2xl shadow-sm border border-outline-variant overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container-lowest border-b border-outline-variant text-label-md text-on-surface-variant">
                  <th
                    className="p-4 font-label-md cursor-pointer hover:bg-surface-container-low transition-colors select-none"
                    onClick={() => handleSort('sku')}
                  >
                    <div className="flex items-center gap-1">
                      SKU/Barcode
                      {sortField === 'sku' && (
                        <span className="material-symbols-outlined text-[16px]">
                          {sortDirection === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                        </span>
                      )}
                    </div>
                  </th>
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
                ) : allProducts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-on-surface-variant">Belum ada produk yang terdaftar.</td>
                  </tr>
                ) : paginatedProducts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-on-surface-variant">
                      {searchQuery
                        ? `Produk tidak ditemukan untuk pencarian "${searchQuery}".`
                        : 'Tidak ada produk yang sesuai dengan filter saat ini.'}
                    </td>
                  </tr>
                ) : (
                  paginatedProducts.map((p) => (
                    <DataOriginScope
                      as="tr"
                      key={p.id}
                      source={p}
                      fallback="INDEXEDDB_CACHE"
                      className="border-b border-outline-variant/50 hover:bg-surface-container-lowest/50 transition-colors"
                    >
                      <td className="p-4 text-body-md text-on-surface font-mono text-sm">{p.sku}</td>
                      <td className="p-4 text-title-sm font-medium text-on-surface">
                        <div>{p.name}</div>
                        {p.category_name && (
                          <span className="block text-xs font-normal text-on-surface-variant mt-0.5">
                            {p.category_name}
                          </span>
                        )}
                      </td>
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
                      <td className="p-4 flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openAdjustModal(p)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-emerald-700 hover:bg-emerald-50 transition-colors"
                          title="Penyesuaian Stok"
                          aria-label={`Penyesuaian Stok ${p.name}`}
                        >
                          <span className="material-symbols-outlined text-[18px]">tune</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openHistoryModal(p)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-tertiary hover:bg-tertiary/10 transition-colors"
                          title="Kartu Stok (Riwayat)"
                        >
                          <span className="material-symbols-outlined text-[18px]">history</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(p)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-primary hover:bg-primary/10 transition-colors"
                          title="Edit Produk"
                        >
                          <span className="material-symbols-outlined text-[18px]">edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(p.id)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-error hover:bg-error/10 transition-colors"
                          title="Hapus Produk"
                        >
                          <span className="material-symbols-outlined text-[18px]">delete</span>
                        </button>
                      </td>
                    </DataOriginScope>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-sm p-4 border-t border-outline-variant">
            <div className="flex items-center gap-2 text-on-surface-variant">
              <span>
                Menampilkan {totalProducts === 0 ? 0 : (safePage - 1) * itemsPerPage + 1}-
                {Math.min(safePage * itemsPerPage, totalProducts)} dari {totalProducts} produk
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
                type="button"
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={safePage === 1}
                className="px-3 py-1 text-sm bg-surface-container hover:bg-surface-container-high text-on-surface rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Prev
              </button>
              <span className="text-sm font-medium px-2 text-on-surface">
                {safePage} / {totalPages || 1}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={safePage === totalPages || totalPages === 0}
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
                <p className="text-label-sm text-on-surface-variant mt-0.5">Pilih jenis reset untuk {allProducts.length} produk</p>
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

      {/* Modal Penyesuaian Stok / Opname / Restock Cepat */}
      {adjustProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="stock-adjust-modal-title"
            className="bg-surface rounded-2xl w-full max-w-md overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col"
          >
            <div className="p-5 border-b border-outline-variant/30 flex items-center justify-between bg-surface-container-lowest">
              <div>
                <h2 id="stock-adjust-modal-title" className="text-title-lg font-title-lg text-on-surface">
                  Penyesuaian Stok Produk
                </h2>
                <p className="text-label-sm text-on-surface-variant mt-0.5">
                  {adjustProduct.sku} • {adjustProduct.name} (Stok saat ini: <strong>{adjustProduct.stock} {adjustProduct.unit || 'pcs'}</strong>)
                </p>
              </div>
              <button
                type="button"
                onClick={closeAdjustModal}
                disabled={isSubmittingAdjust}
                aria-label="Tutup modal penyesuaian stok"
                className="text-on-surface-variant hover:text-on-surface disabled:opacity-50"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <form onSubmit={handleAdjustSubmit} className="p-5 flex flex-col gap-4">
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'adjustment', label: 'Selisih (+/-)' },
                    { id: 'opname', label: 'Stok Opname' },
                    { id: 'restock', label: 'Restock (+)' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`adjust-mode-${tab.id}`}
                    onClick={() => setAdjustMode(tab.id)}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      adjustMode === tab.id
                        ? 'bg-primary text-on-primary border-primary'
                        : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant hover:bg-surface-container-low'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {adjustMode === 'adjustment' && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-label-md font-label-md text-on-surface-variant">
                    Selisih Kuantitas (Contoh: +5 atau -2)
                  </label>
                  <input
                    type="number"
                    data-testid="adjust-qty-delta-input"
                    value={adjustQtyDelta}
                    onChange={(e) => setAdjustQtyDelta(e.target.value)}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                    required
                  />
                  <span className="text-xs text-on-surface-variant">
                    Estimasi stok akhir: <strong>{adjustProduct.stock + Math.round(Number(adjustQtyDelta || 0))} {adjustProduct.unit || 'pcs'}</strong>
                  </span>
                </div>
              )}

              {adjustMode === 'opname' && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-label-md font-label-md text-on-surface-variant">
                    Jumlah Stok Fisik Aktual
                  </label>
                  <input
                    type="number"
                    min="0"
                    data-testid="adjust-actual-stock-input"
                    value={adjustActualStock}
                    onChange={(e) => setAdjustActualStock(e.target.value)}
                    className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                    required
                  />
                  <span className="text-xs text-on-surface-variant">
                    Selisih opname: <strong>{Math.round(Number(adjustActualStock || 0)) - adjustProduct.stock}</strong>
                  </span>
                </div>
              )}

              {adjustMode === 'restock' && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-label-md font-label-md text-on-surface-variant">
                        Qty Masuk
                      </label>
                      <input
                        type="number"
                        min="1"
                        data-testid="adjust-restock-qty-input"
                        value={adjustRestockQty}
                        onChange={(e) => setAdjustRestockQty(e.target.value)}
                        className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                        required
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-label-md font-label-md text-on-surface-variant">
                        Harga Modal / Unit (Rp)
                      </label>
                      <input
                        type="number"
                        min="0"
                        data-testid="adjust-unit-cost-input"
                        value={adjustUnitCost}
                        onChange={(e) => setAdjustUnitCost(e.target.value)}
                        className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                        required
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-label-md font-label-md text-on-surface-variant">
                      No. Faktur Supplier (Opsional)
                    </label>
                    <input
                      type="text"
                      value={adjustSupplierInvoice}
                      onChange={(e) => setAdjustSupplierInvoice(e.target.value)}
                      placeholder="Kosongkan jika restock internal"
                      className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                    />
                  </div>
                </>
              )}

              <div className="flex flex-col gap-1.5">
                <label className="text-label-md font-label-md text-on-surface-variant">
                  Catatan Mutasi Stok
                </label>
                <input
                  type="text"
                  data-testid="adjust-notes-input"
                  value={adjustNotes}
                  onChange={(e) => setAdjustNotes(e.target.value)}
                  placeholder="Contoh: Koreksi opname rak, barang rusak, atau restock"
                  className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-outline-variant/30">
                <button
                  type="button"
                  onClick={closeAdjustModal}
                  disabled={isSubmittingAdjust}
                  className="px-4 py-2 rounded-lg text-primary font-label-lg hover:bg-primary/5 transition-colors disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingAdjust}
                  className="bg-primary text-on-primary px-5 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors disabled:opacity-50"
                >
                  {isSubmittingAdjust ? 'Menyimpan...' : 'Simpan Mutasi Stok'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

          </DataOriginScope>
    </AdminLayout>
  );
}
