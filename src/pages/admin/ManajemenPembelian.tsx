import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, ClipboardCheck, Edit3, Eye, FileDown, Loader2, Printer, RefreshCw, X } from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import ProductSearchAutocomplete from '../../components/common/ProductSearchAutocomplete';
import { type Produk } from '../../services/koperasiService';
import { loadSyncedProductsCatalog } from '../../services/productService';
import {
  loadSyncedPurchaseHistory,
  catatRestockFakturWithDetails,
  generateNextPurchaseInvoiceNumber,
  isPurchaseInvoiceNumberExists,
  type FakturPembelian,
} from '../../services/purchaseInvoiceService';
import { updatePurchaseInvoice, getMockAuditLogs, PurchaseAuditLog, isValidUUID } from '../../services/purchaseService';
import {
  getKoperasiProfile,
  getStoredLocalProfile,
  DEFAULT_KOPERASI_PROFILE,
  type KoperasiProfile
} from '../../services/settingsService';
import {
  generatePurchaseInvoicePdf,
  type PurchaseChecklistData,
  type PurchaseInvoicePdfMode
} from '../../utils/purchaseInvoicePdf';
import { markDataOrigin } from '../../utils/dataOrigin';
import {
  getCachedMasterWithinCooldown,
  getServerSyncVersions,
  type SyncMetadata,
  type SyncedMasterLoadResult,
} from '../../utils/masterSyncCache';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { exportToExcel, exportToPDF } from '../../lib/exportUtils';
import { useFeedback } from '../../context/FeedbackContext';

const GENERAL_CHECKLIST_ITEMS: Array<{
  key: keyof PurchaseChecklistData['generalChecks'];
  label: string;
}> = [
  {
    key: 'suratJalanMatch',
    label: 'Kesesuaian surat jalan / nota asli supplier dengan nomor faktur',
  },
  {
    key: 'packagingIntact',
    label: 'Kemasan, segel, dan fisik seluruh barang dalam kondisi baik / tidak cacat',
  },
  {
    key: 'expiryChecked',
    label: 'Masa kedaluwarsa (expired date) / spesifikasi barang telah diperiksa',
  },
  {
    key: 'stockPlaced',
    label: 'Jumlah fisik barang sesuai faktur dan siap/telah masuk ke stok POS',
  },
];

const getChecklistItemKey = (item: { id?: string }, index: number): string =>
  item.id || String(index);

const createInitialChecklistData = (faktur: FakturPembelian): PurchaseChecklistData => {
  const itemChecks: PurchaseChecklistData['itemChecks'] = {};
  faktur.items.forEach((item, idx) => {
    itemChecks[getChecklistItemKey(item, idx)] = {
      qtyMatch: false,
      conditionGood: false,
      priceMatch: false,
      note: '',
    };
  });

  return {
    itemChecks,
    generalChecks: {
      suratJalanMatch: false,
      packagingIntact: false,
      expiryChecked: false,
      stockPlaced: false,
    },
    inspectorNotes: '',
  };
};

const getTodayDateString = (): string => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export interface PurchaseKpiSummary {
  totalInvoicesCount: number;
  totalPurchaseValue: number;
  filteredInvoicesCount: number;
  filteredPurchaseValue: number;
  totalItemsQty: number;
}

export interface PurchaseFilterCriteria {
  searchQuery: string;
  startDate: string;
  endDate: string;
}

export interface PurchaseCartItemInput {
  id: string;
  produkId: string;
  qty: number;
  hargaBeli: number;
}

export interface ManajemenPembelianProps {
  initialFakturList?: FakturPembelian[];
  initialProducts?: Produk[];
  initialSyncMeta?: SyncMetadata | null;
  initialLoading?: boolean;
  initialIsFormOpen?: boolean;
  initialCartItems?: PurchaseCartItemInput[];
  initialSearchQuery?: string;
  initialStartDate?: string;
  initialEndDate?: string;
  initialPage?: number;
  initialItemsPerPage?: number;
}

export function computePurchaseKpis(
  allFaktur: ReadonlyArray<FakturPembelian>,
  filteredFaktur: ReadonlyArray<FakturPembelian>
): PurchaseKpiSummary {
  let totalPurchaseValue = 0;
  let totalItemsQty = 0;
  for (const faktur of allFaktur) {
    totalPurchaseValue += Number(faktur.totalNilai || 0);
    if (Array.isArray(faktur.items)) {
      for (const item of faktur.items) {
        totalItemsQty += Number(item.qty || 0);
      }
    }
  }

  let filteredPurchaseValue = 0;
  for (const faktur of filteredFaktur) {
    filteredPurchaseValue += Number(faktur.totalNilai || 0);
  }

  return {
    totalInvoicesCount: allFaktur.length,
    totalPurchaseValue,
    filteredInvoicesCount: filteredFaktur.length,
    filteredPurchaseValue,
    totalItemsQty,
  };
}

export function filterAndSortPurchases(
  list: ReadonlyArray<FakturPembelian>,
  products: ReadonlyArray<Produk>,
  criteria: PurchaseFilterCriteria
): FakturPembelian[] {
  const q = criteria.searchQuery.trim().toLowerCase();
  const startDate = criteria.startDate.trim();
  const endDate = criteria.endDate.trim();

  const productById = new Map<string, Produk>();
  if (q) {
    for (const p of products) {
      if (p?.id) {
        productById.set(p.id, p);
      }
    }
  }

  const filtered = list.filter((faktur) => {
    const invoiceDate = String(faktur.tanggal || '').slice(0, 10);
    if (startDate && invoiceDate < startDate) {
      return false;
    }
    if (endDate && invoiceDate > endDate) {
      return false;
    }

    if (q) {
      const noFakturMatch = String(faktur.noFaktur || '').toLowerCase().includes(q);
      const supplierMatch = String(faktur.supplierName || '').toLowerCase().includes(q);
      const notesMatch = String(faktur.notes || '').toLowerCase().includes(q);
      const itemMatch =
        Array.isArray(faktur.items) &&
        faktur.items.some((item) => {
          const prod = productById.get(item.produkId);
          const itemName = String(prod?.name || item.productName || '').toLowerCase();
          const itemSku = String(prod?.sku || item.productSku || '').toLowerCase();
          return itemName.includes(q) || itemSku.includes(q);
        });
      if (!noFakturMatch && !supplierMatch && !notesMatch && !itemMatch) {
        return false;
      }
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    const aDate = String(a.tanggal || '').slice(0, 10);
    const bDate = String(b.tanggal || '').slice(0, 10);
    if (aDate !== bDate) {
      return bDate.localeCompare(aDate);
    }

    const aPrimaryTs = String(a.createdAt || a.updated_at || '');
    const bPrimaryTs = String(b.createdAt || b.updated_at || '');
    if (aPrimaryTs !== bPrimaryTs) {
      return bPrimaryTs.localeCompare(aPrimaryTs);
    }

    const aUpdatedTs = String(a.updated_at || '');
    const bUpdatedTs = String(b.updated_at || '');
    if (aUpdatedTs !== bUpdatedTs) {
      return bUpdatedTs.localeCompare(aUpdatedTs);
    }

    return 0;
  });
}

export function paginatePurchases(
  list: ReadonlyArray<FakturPembelian>,
  currentPage: number,
  itemsPerPage: number
): {
  paginatedFakturList: FakturPembelian[];
  totalFaktur: number;
  totalPages: number;
  safePage: number;
} {
  const safeLimit = Math.max(1, Math.floor(itemsPerPage || 10));
  const totalFaktur = list.length;
  const totalPages = Math.ceil(totalFaktur / safeLimit);
  const safePage = totalPages === 0 ? 1 : Math.min(Math.max(1, currentPage), totalPages);
  const start = (safePage - 1) * safeLimit;
  return {
    paginatedFakturList: list.slice(start, start + safeLimit),
    totalFaktur,
    totalPages,
    safePage,
  };
}

export function applyPurchaseCreateInPlace(
  list: ReadonlyArray<FakturPembelian>,
  created: FakturPembelian
): FakturPembelian[] {
  markDataOrigin(created, 'D1_LIVE', { deep: true });
  return [created, ...list.filter((f) => f.id !== created.id)];
}

export function applyPurchaseUpdateInPlace(
  list: ReadonlyArray<FakturPembelian>,
  updated: FakturPembelian
): FakturPembelian[] {
  markDataOrigin(updated, 'D1_LIVE', { deep: true });
  return list.map((f) => (f.id === updated.id ? updated : f));
}

export function applyProductPatchesInPlace(
  products: ReadonlyArray<Produk>,
  updatedProducts: ReadonlyArray<Partial<Produk> & { id: string }>
): Produk[] {
  if (!Array.isArray(updatedProducts) || updatedProducts.length === 0) {
    return [...products];
  }
  const patchById = new Map<string, Partial<Produk> & { id: string }>();
  for (const patch of updatedProducts) {
    if (patch && patch.id) {
      patchById.set(patch.id, patch);
    }
  }
  if (patchById.size === 0) {
    return [...products];
  }

  const seenIds = new Set<string>();
  const next = products.map((p) => {
    const patch = patchById.get(p.id);
    if (!patch) {
      return p;
    }
    seenIds.add(p.id);
    const merged = { ...p, ...patch } as Produk;
    markDataOrigin(merged, 'D1_LIVE', { deep: true });
    return merged;
  });

  for (const [id, patch] of patchById.entries()) {
    if (!seenIds.has(id) && 'name' in patch && 'sku' in patch) {
      const inserted = { ...patch } as Produk;
      markDataOrigin(inserted, 'D1_LIVE', { deep: true });
      next.unshift(inserted);
    }
  }

  return next;
}

export function formatPurchaseSyncDeltaToast(
  res: SyncedMasterLoadResult<FakturPembelian[]>,
  isFullRefresh?: boolean
): { message: string; type: 'success' | 'info' } {
  if (isFullRefresh) {
    return {
      message: `Riwayat pembelian dimuat ulang penuh (${res.data.length.toLocaleString('id-ID')} faktur).`,
      type: 'success',
    };
  }
  if ((res.deltaCount ?? 0) > 0) {
    return {
      message: `${res.deltaCount} faktur pembelian diperbarui`,
      type: 'success',
    };
  }
  if (res.syncMode === 'full') {
    return {
      message: `Riwayat pembelian disinkronkan penuh (${res.data.length.toLocaleString('id-ID')} faktur).`,
      type: 'success',
    };
  }
  return {
    message: 'Data pembelian sudah terbaru',
    type: 'info',
  };
}

export default function ManajemenPembelian({
  initialFakturList,
  initialProducts,
  initialSyncMeta = null,
  initialLoading,
  initialIsFormOpen = false,
  initialCartItems,
  initialSearchQuery = '',
  initialStartDate = '',
  initialEndDate = '',
  initialPage = 1,
  initialItemsPerPage = 10,
}: ManajemenPembelianProps = {}) {
  const { showToast } = useFeedback();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const [fakturList, setFakturList] = useState<FakturPembelian[]>(initialFakturList ?? []);
  const [products, setProducts] = useState<Produk[]>(initialProducts ?? []);
  const [koperasiProfile, setKoperasiProfile] = useState<KoperasiProfile>(DEFAULT_KOPERASI_PROFILE);
  const [syncMeta, setSyncMeta] = useState<SyncMetadata | null>(initialSyncMeta ?? null);
  const [loading, setLoading] = useState(initialLoading ?? initialFakturList === undefined);
  const [isSyncing, setIsSyncing] = useState(false);

  // Form Mode (New Invoice)
  const [isFormOpen, setIsFormOpen] = useState(initialIsFormOpen);
  const [noFaktur, setNoFaktur] = useState('');
  const [tanggal, setTanggal] = useState(getTodayDateString);
  const [isManualNoFaktur, setIsManualNoFaktur] = useState(false);
  const [isGeneratingNoFaktur, setIsGeneratingNoFaktur] = useState(false);
  const [isSubmittingFaktur, setIsSubmittingFaktur] = useState(false);
  const invoiceGenRequestRef = useRef(0);

  // Cart items
  const [items, setItems] = useState<PurchaseCartItemInput[]>(initialCartItems ?? []);

  // Item Form Modal
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [qty, setQty] = useState(1);
  const [hargaBeli, setHargaBeli] = useState(0);
  const qtyInputRef = useRef<HTMLInputElement>(null);

  // View Detail Modal
  const [selectedFaktur, setSelectedFaktur] = useState<FakturPembelian | null>(null);
  const [checklistData, setChecklistData] = useState<PurchaseChecklistData | null>(null);
  const [auditLogs, setAuditLogs] = useState<PurchaseAuditLog[]>([]);
  const [isLoadingAudit, setIsLoadingAudit] = useState(false);

  // Edit Invoice Modal
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingFaktur, setEditingFaktur] = useState<FakturPembelian | null>(null);
  const [editNoFaktur, setEditNoFaktur] = useState('');
  const [editTanggal, setEditTanggal] = useState('');
  const [editItems, setEditItems] = useState<{ id?: string; produkId: string; qty: number; hargaBeli: number }[]>([]);
  const [changeReason, setChangeReason] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Client-side search, date filter, & pagination states (0 D1 reads)
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);
  const [startDate, setStartDate] = useState(initialStartDate);
  const [endDate, setEndDate] = useState(initialEndDate);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [itemsPerPage, setItemsPerPage] = useState(initialItemsPerPage);

  const auth = useOptionalAuth();
  const currentUser = useMemo(() => {
    const user = auth?.user as any;
    if (user) {
      return {
        id: String(user.id || 'dev-admin-id'),
        name: String(user.full_name || user.nama || user.email || 'Pengelola'),
        role: String(user.role || 'admin'),
      };
    }
    return {
      id: 'dev-admin-id',
      name: 'Admin SIMKOP',
      role: 'admin',
    };
  }, [auth?.user]);

  const skipInitialLoad = initialFakturList !== undefined || initialLoading === false;

  const loadPembelianData = useCallback(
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

        if (!options?.forceDeltaCheck && !options?.forceFullRefresh) {
          const [cachedPurchases, cachedProducts] = await Promise.all([
            getCachedMasterWithinCooldown<FakturPembelian[]>('purchases'),
            getCachedMasterWithinCooldown<Produk[]>('products'),
          ]);

          if (cachedPurchases && cachedProducts) {
            setFakturList(cachedPurchases.data);
            setProducts(cachedProducts.data);
            setSyncMeta({
              version: cachedPurchases.version,
              source: cachedPurchases.source,
              syncedAt: cachedPurchases.syncedAt,
              lastSyncedAt: cachedPurchases.lastSyncedAt,
              syncMode: cachedPurchases.syncMode ?? 'cache',
              deltaCount: cachedPurchases.deltaCount ?? 0,
            });
            const localProfile = getStoredLocalProfile();
            if (localProfile) {
              setKoperasiProfile(localProfile);
            }
            return cachedPurchases;
          }
        }

        const prefetchedVersions = await getServerSyncVersions(['purchases', 'products']);

        const [purchaseRes, productRes, profileRes] = await Promise.all([
          loadSyncedPurchaseHistory({
            forceDeltaCheck: options?.forceDeltaCheck,
            forceFullRefresh: options?.forceFullRefresh,
            prefetchedVersions,
            onSyncMeta: (meta) => setSyncMeta(meta),
          }),
          loadSyncedProductsCatalog({
            forceDeltaCheck: options?.forceDeltaCheck,
            forceFullRefresh: options?.forceFullRefresh,
            prefetchedVersions,
          }),
          getKoperasiProfile().catch(() => DEFAULT_KOPERASI_PROFILE),
        ]);

        setFakturList(purchaseRes.data);
        setProducts(productRes.data);
        setKoperasiProfile(profileRes);
        setSyncMeta({
          version: purchaseRes.version,
          source: purchaseRes.source,
          syncedAt: purchaseRes.syncedAt,
          lastSyncedAt: purchaseRes.lastSyncedAt,
          syncMode: purchaseRes.syncMode,
          deltaCount: purchaseRes.deltaCount,
        });

        if (options?.showFeedback) {
          const toast = formatPurchaseSyncDeltaToast(purchaseRes, options?.forceFullRefresh);
          showToastRef.current(toast.message, toast.type);
        }
        return purchaseRes;
      } catch (error: any) {
        console.error('Failed to fetch purchase data', error);
        showToastRef.current(error?.message || 'Gagal memuat data pembelian', 'error');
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
    if (skipInitialLoad) {
      return;
    }
    void loadPembelianData();
  }, [skipInitialLoad, loadPembelianData]);

  const getProductName = (id: string, fallbackName?: string | null) =>
    products.find((p) => p.id === id)?.name || fallbackName || 'Produk Unknown';

  const loadAutoInvoiceNumber = async (targetDate: string, resetManual = false) => {
    const requestId = ++invoiceGenRequestRef.current;
    setIsGeneratingNoFaktur(true);
    try {
      const generated = await generateNextPurchaseInvoiceNumber(targetDate, fakturList);
      if (invoiceGenRequestRef.current === requestId) {
        setNoFaktur(generated);
        if (resetManual) {
          setIsManualNoFaktur(false);
        }
      }
    } catch (error: any) {
      if (invoiceGenRequestRef.current === requestId) {
        showToast(error?.message || 'Gagal membuat nomor faktur otomatis, silakan isi manual', 'warning');
      }
    } finally {
      if (invoiceGenRequestRef.current === requestId) {
        setIsGeneratingNoFaktur(false);
      }
    }
  };

  const handleOpenForm = () => {
    const today = getTodayDateString();
    setNoFaktur('');
    setTanggal(today);
    setItems([]);
    setIsManualNoFaktur(false);
    setIsFormOpen(true);
    void loadAutoInvoiceNumber(today, true);
  };

  const handleOpenItemModal = () => {
    setSelectedProductId('');
    setQty(1);
    setHargaBeli(0);
    setIsItemModalOpen(true);
  };


  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProductId) return;

    // Cek jika produk sudah ada di cart
    const existingIndex = items.findIndex(i => i.produkId === selectedProductId);
    if (existingIndex > -1) {
      const newItems = [...items];
      newItems[existingIndex] = {
        ...newItems[existingIndex],
        qty: newItems[existingIndex].qty + qty,
        hargaBeli,
      };
      setItems(newItems);
    } else {
      setItems([...items, {
        id: `temp-${Date.now()}`,
        produkId: selectedProductId,
        qty,
        hargaBeli
      }]);
    }
    setIsItemModalOpen(false);
  };

  const handleRemoveItem = (index: number) => {
    const newItems = [...items];
    newItems.splice(index, 1);
    setItems(newItems);
  };

  const handleSubmitFaktur = async () => {
    const trimmedNoFaktur = noFaktur.trim();
    if (!trimmedNoFaktur) {
      showToast('Nomor Faktur harus diisi', 'warning');
      return;
    }
    if (items.length === 0) {
      showToast('Belum ada barang yang ditambahkan', 'warning');
      return;
    }

    setIsSubmittingFaktur(true);
    try {
      let finalNoFaktur = trimmedNoFaktur;
      const exists = await isPurchaseInvoiceNumberExists(finalNoFaktur, fakturList);
      if (exists) {
        if (!isManualNoFaktur) {
          finalNoFaktur = await generateNextPurchaseInvoiceNumber(tanggal, fakturList);
          setNoFaktur(finalNoFaktur);
          showToast(`Nomor faktur sudah terpakai, otomatis diperbarui ke ${finalNoFaktur}`, 'info');
        } else {
          showToast(`Nomor faktur "${finalNoFaktur}" sudah terdaftar. Gunakan nomor lain atau klik Auto.`, 'warning');
          return;
        }
      }

      const { faktur: savedFaktur, updatedProducts } = await catatRestockFakturWithDetails({
        noFaktur: finalNoFaktur,
        tanggal,
        items
      });
      setFakturList((prev) => applyPurchaseCreateInPlace(prev, savedFaktur));
      if (updatedProducts.length > 0) {
        setProducts((prev) => applyProductPatchesInPlace(prev, updatedProducts));
      }
      showToast('Faktur pembelian berhasil dicatat', 'success');
      setIsFormOpen(false);
      setCurrentPage(1);
    } catch (error: any) {
      showToast(error.message || 'Terjadi kesalahan saat menyimpan faktur', 'error');
    } finally {
      setIsSubmittingFaktur(false);
    }
  };

  const cartTotal = items.reduce((sum, item) => sum + (item.qty * item.hargaBeli), 0);

  const handleOpenDetailModal = (faktur: FakturPembelian) => {
    setSelectedFaktur(faktur);
    setChecklistData(createInitialChecklistData(faktur));
    setIsLoadingAudit(false);
    const localLogs = getMockAuditLogs().filter(
      (log) => log.entity_id === faktur.id || log.record_id === faktur.id
    );
    setAuditLogs(localLogs);
  };

  const handleCloseDetailModal = () => {
    setSelectedFaktur(null);
    setAuditLogs([]);
    setChecklistData(null);
  };

  const handleToggleItemCheck = (
    itemKey: string,
    field: 'qtyMatch' | 'conditionGood' | 'priceMatch'
  ) => {
    setChecklistData(prev => {
      if (!prev) return prev;
      const existing = prev.itemChecks[itemKey] || {
        qtyMatch: false,
        conditionGood: false,
        priceMatch: false,
        note: '',
      };
      return {
        ...prev,
        itemChecks: {
          ...prev.itemChecks,
          [itemKey]: {
            ...existing,
            [field]: !existing[field],
          },
        },
      };
    });
  };

  const handleItemNoteChange = (itemKey: string, value: string) => {
    setChecklistData(prev => {
      if (!prev) return prev;
      const existing = prev.itemChecks[itemKey] || {
        qtyMatch: false,
        conditionGood: false,
        priceMatch: false,
        note: '',
      };
      return {
        ...prev,
        itemChecks: {
          ...prev.itemChecks,
          [itemKey]: {
            ...existing,
            note: value,
          },
        },
      };
    });
  };

  const handleToggleGeneralCheck = (
    field: keyof PurchaseChecklistData['generalChecks']
  ) => {
    setChecklistData(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        generalChecks: {
          ...prev.generalChecks,
          [field]: !prev.generalChecks[field],
        },
      };
    });
  };

  const areAllChecksSelected = Boolean(
    selectedFaktur &&
      checklistData &&
      selectedFaktur.items.every((item, idx) => {
        const entry = checklistData.itemChecks[getChecklistItemKey(item, idx)];
        return Boolean(entry?.qtyMatch && entry?.conditionGood && entry?.priceMatch);
      }) &&
      GENERAL_CHECKLIST_ITEMS.every(({ key }) => checklistData.generalChecks[key])
  );

  const handleCheckAllMatch = () => {
    if (!selectedFaktur) return;
    const nextValue = !areAllChecksSelected;
    setChecklistData(prev => {
      if (!prev) return prev;
      const nextItemChecks: PurchaseChecklistData['itemChecks'] = {};
      selectedFaktur.items.forEach((item, idx) => {
        const key = getChecklistItemKey(item, idx);
        const existing = prev.itemChecks[key];
        nextItemChecks[key] = {
          qtyMatch: nextValue,
          conditionGood: nextValue,
          priceMatch: nextValue,
          note: existing?.note ?? '',
        };
      });

      return {
        ...prev,
        itemChecks: nextItemChecks,
        generalChecks: {
          suratJalanMatch: nextValue,
          packagingIntact: nextValue,
          expiryChecked: nextValue,
          stockPlaced: nextValue,
        },
      };
    });
  };

  const handleOpenEditModal = (faktur: FakturPembelian) => {
    if (currentUser && currentUser.role !== 'admin') {
      showToast('Hanya admin yang dapat mengedit faktur pembelian', 'warning');
      return;
    }
    setEditingFaktur(faktur);
    setEditNoFaktur(faktur.noFaktur);
    setEditTanggal(faktur.tanggal);
    setEditItems(faktur.items.map(it => {
      // Pastikan produkId berupa UUID produk yang valid
      const matched = products.find(p => p.id === it.produkId || p.sku === it.produkId);
      const validProductId = (matched && isValidUUID(matched.id)) ? matched.id : it.produkId;
      return {
        id: it.id,
        produkId: validProductId,
        qty: it.qty,
        hargaBeli: it.hargaBeli
      };
    }));
    setChangeReason('');
    setIsEditModalOpen(true);
  };

  const handleEditItemQtyChange = (index: number, val: number) => {
    setEditItems(prev => {
      const copy = [...prev];
      copy[index] = { ...copy[index], qty: val };
      return copy;
    });
  };

  const handleEditItemPriceChange = (index: number, val: number) => {
    setEditItems(prev => {
      const copy = [...prev];
      copy[index] = { ...copy[index], hargaBeli: val };
      return copy;
    });
  };

  const handleSubmitEditFaktur = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFaktur) return;

    if (!editNoFaktur.trim()) {
      showToast('Nomor Faktur harus diisi', 'warning');
      return;
    }

    if (editItems.length === 0) {
      showToast('Faktur harus memiliki minimal satu item produk', 'warning');
      return;
    }

    if (changeReason.trim().length < 10) {
      showToast('Alasan perubahan wajib diisi minimal 10 karakter', 'warning');
      return;
    }

    for (const item of editItems) {
      if (!item.qty || item.qty <= 0) {
        showToast('Kuantitas setiap item harus lebih besar dari 0', 'warning');
        return;
      }
      if (item.hargaBeli === undefined || item.hargaBeli < 0) {
        showToast('Harga beli tidak boleh negatif', 'warning');
        return;
      }
    }

    setIsSavingEdit(true);
    try {
      // Pastikan setiap item yang dikirim memiliki product_id berupa UUID produk yang valid
      const sanitizedItems = editItems.map(item => {
        const matched = products.find(p => p.id === item.produkId || p.sku === item.produkId);
        const validProductId = (matched && isValidUUID(matched.id)) ? matched.id : item.produkId;
        return {
          ...item,
          produkId: validProductId
        };
      });

      // Sanitasi userId: hanya gunakan jika merupakan UUID valid, jika tidak kirim empty string agar diproses null
      const validUserId = isValidUUID(currentUser?.id) ? currentUser!.id : '';

      const editResult = await updatePurchaseInvoice(
        editingFaktur.id,
        {
          noFaktur: editNoFaktur.trim(),
          tanggal: editTanggal,
          items: sanitizedItems
        },
        changeReason.trim(),
        {
          id: validUserId,
          name: currentUser?.name || 'Administrator'
        }
      );

      const updatedFaktur: FakturPembelian = markDataOrigin(
        {
          ...editingFaktur,
          id: editResult.purchase_id || editingFaktur.id,
          noFaktur: editResult.invoice_number || editNoFaktur.trim(),
          tanggal: editTanggal,
          totalNilai: Number(
            editResult.total_amount ??
              sanitizedItems.reduce((sum, item) => sum + item.qty * item.hargaBeli, 0)
          ),
          updated_at: editResult.updated_at || new Date().toISOString(),
          items: sanitizedItems.map((item) => {
            const matchedProd = products.find((p) => p.id === item.produkId);
            return {
              ...(item.id !== undefined ? { id: item.id } : {}),
              produkId: item.produkId,
              qty: item.qty,
              hargaBeli: item.hargaBeli,
              ...(matchedProd?.sku ? { productSku: matchedProd.sku } : {}),
              ...(matchedProd?.name ? { productName: matchedProd.name } : {}),
              ...(matchedProd?.unit ? { productUnit: matchedProd.unit } : {}),
              subtotal: item.qty * item.hargaBeli,
            };
          }),
        },
        'D1_LIVE',
        { deep: true }
      );

      setFakturList((prev) => applyPurchaseUpdateInPlace(prev, updatedFaktur));

      const rawUpdatedProducts = Array.isArray(editResult.updated_products)
        ? editResult.updated_products
        : Array.isArray(editResult.products)
          ? editResult.products
          : [];
      if (rawUpdatedProducts.length > 0) {
        setProducts((prev) => applyProductPatchesInPlace(prev, rawUpdatedProducts));
      }

      showToast('Faktur pembelian dan stok berhasil diperbarui', 'success');
      setIsEditModalOpen(false);
      setEditingFaktur(null);
    } catch (error: any) {
      showToast(error.message || 'Gagal memperbarui faktur pembelian', 'error');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const editCartTotal = editItems.reduce((sum, item) => sum + ((item.qty || 0) * (item.hargaBeli || 0)), 0);

  const filteredFakturList = useMemo(
    () =>
      filterAndSortPurchases(fakturList, products, {
        searchQuery,
        startDate,
        endDate,
      }),
    [fakturList, products, searchQuery, startDate, endDate]
  );

  const kpis = useMemo(
    () => computePurchaseKpis(fakturList, filteredFakturList),
    [fakturList, filteredFakturList]
  );

  const { paginatedFakturList, totalFaktur, totalPages, safePage } = useMemo(
    () => paginatePurchases(filteredFakturList, currentPage, itemsPerPage),
    [filteredFakturList, currentPage, itemsPerPage]
  );

  const handleExportExcel = () => {
    const data = filteredFakturList.map(f => ({
      'Tanggal': f.tanggal,
      'No. Faktur': f.noFaktur,
      'Jml Item (Macam)': f.items.length,
      'Total Nilai': f.totalNilai
    }));
    exportToExcel(data, 'Laporan_Pembelian');
  };

  const handleExportPDF = () => {
    const headers = ['Tanggal', 'No. Faktur', 'Jml Item', 'Total Nilai'];
    const data = filteredFakturList.map(f => [
      f.tanggal,
      f.noFaktur,
      `${f.items.length} Macam`,
      `Rp ${f.totalNilai.toLocaleString('id-ID')}`
    ]);
    exportToPDF(headers, data, 'Laporan_Pembelian', 'Laporan Riwayat Pembelian');
  };

  const handleInvoicePdf = (
    faktur: FakturPembelian,
    mode: PurchaseInvoicePdfMode,
    checklist?: PurchaseChecklistData
  ) => {
    try {
      const mappedItems = faktur.items.map((item, idx) => ({
        id: getChecklistItemKey(item, idx),
        productName: getProductName(item.produkId, item.productName),
        qty: item.qty,
        buyPrice: item.hargaBeli,
        subtotal: item.qty * item.hargaBeli
      }));

      generatePurchaseInvoicePdf(
        {
          invoiceNumber: faktur.noFaktur,
          date: faktur.tanggal,
          totalAmount: faktur.totalNilai
        },
        mappedItems,
        koperasiProfile,
        mode,
        checklist
      );

      if (mode === 'download') {
        showToast(`Faktur ${faktur.noFaktur} berhasil diunduh`, 'success');
      }
    } catch (error: any) {
      showToast(error?.message || 'Gagal membuat dokumen PDF faktur pembelian', 'error');
    }
  };

  const hasActiveFilter = Boolean(searchQuery.trim() || startDate || endDate);

  if (isFormOpen) {
    return (
      <AdminLayout>
      <DataOriginScope origin="INDEXEDDB_CACHE">
        <div className="flex flex-col gap-6">
          <div className="flex items-center justify-between">
            <div>
              <h1 data-origin-static="true" className="text-display-sm font-display-sm text-primary">Input Faktur Pembelian</h1>
              <p data-origin-static="true" className="text-body-lg text-on-surface-variant mt-2">Catat barang masuk dari supplier</p>
            </div>
            <button
              onClick={() => setIsFormOpen(false)}
              className="px-4 py-2 text-primary font-label-lg hover:bg-primary/5 rounded-lg transition-colors"
            >
              Kembali
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="md:col-span-1 flex flex-col gap-4 bg-surface p-6 rounded-2xl shadow-sm border border-outline-variant">
              <h2 data-origin-static="true" className="text-title-md font-medium text-on-surface border-b border-outline-variant/30 pb-3">Informasi Faktur</h2>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label data-origin-static="true" className="text-label-md font-label-md text-on-surface-variant">No. Faktur</label>
                  {!isManualNoFaktur ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/10 text-emerald-700 border border-emerald-500/20">
                      Otomatis • Unik
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/10 text-amber-700 border border-amber-500/20">
                      Manual
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={noFaktur}
                    onChange={(e) => {
                      invoiceGenRequestRef.current += 1;
                      setIsGeneratingNoFaktur(false);
                      setNoFaktur(e.target.value);
                      setIsManualNoFaktur(true);
                    }}
                    className="flex-1 min-w-0 px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md font-mono focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                    placeholder="PB/20261122/001"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => void loadAutoInvoiceNumber(tanggal, true)}
                    disabled={isGeneratingNoFaktur}
                    title="Generate ulang nomor faktur otomatis"
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-surface-container hover:bg-surface-container-high text-on-surface border border-outline-variant rounded-lg text-label-md font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                  >
                    <RefreshCw className={`w-4 h-4 ${isGeneratingNoFaktur ? 'animate-spin' : ''}`} />
                    <span>Auto</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label data-origin-static="true" className="text-label-md font-label-md text-on-surface-variant">Tanggal</label>
                <input
                  type="date"
                  value={tanggal}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setTanggal(nextDate);
                    if (nextDate && !isManualNoFaktur) {
                      void loadAutoInvoiceNumber(nextDate);
                    }
                  }}
                  className="px-4 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                  required
                />
              </div>
            </div>

            <div className="md:col-span-2 flex flex-col gap-4 bg-surface p-6 rounded-2xl shadow-sm border border-outline-variant">
              <div className="flex justify-between items-center border-b border-outline-variant/30 pb-3">
                <h2 data-origin-static="true" className="text-title-md font-medium text-on-surface">Daftar Barang</h2>
                <button
                  onClick={handleOpenItemModal}
                  className="flex items-center gap-1 bg-secondary/10 text-secondary px-3 py-1.5 rounded text-sm font-medium hover:bg-secondary/20 transition-colors"
                >
                  <span className="material-symbols-outlined text-[18px]">add</span>
                  Tambah Barang
                </button>
              </div>

              {items.length === 0 ? (
                <div data-origin-static="true" className="py-8 text-center text-on-surface-variant">
                  <p>Belum ada barang di faktur ini.</p>
                  <p className="text-sm">Klik "Tambah Barang" untuk mulai memasukkan produk.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-outline-variant text-label-md text-on-surface-variant">
                        <th className="py-2 font-medium">Produk</th>
                        <th className="py-2 font-medium text-right">Qty</th>
                        <th className="py-2 font-medium text-right">Harga Beli</th>
                        <th className="py-2 font-medium text-right">Subtotal</th>
                        <th className="py-2"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, idx) => (
                        <tr key={idx} className="border-b border-outline-variant/30">
                          <td className="py-3 text-body-md text-on-surface">{getProductName(item.produkId)}</td>
                          <td className="py-3 text-body-md text-on-surface text-right">{item.qty}</td>
                          <td className="py-3 text-body-md text-on-surface text-right">Rp {item.hargaBeli.toLocaleString('id-ID')}</td>
                          <td className="py-3 text-body-md font-medium text-right">
                            <DataOriginValue origin="VIRTUAL_COMPUTED">
                              Rp {(item.qty * item.hargaBeli).toLocaleString('id-ID')}
                            </DataOriginValue>
                          </td>
                          <td className="py-3 text-right">
                            <button
                              onClick={() => handleRemoveItem(idx)}
                              className="text-error hover:bg-error/10 p-1 rounded transition-colors"
                            >
                              <span className="material-symbols-outlined text-[18px]">delete</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={3} data-origin-static="true" className="py-4 text-right font-medium text-on-surface">Total Faktur:</td>
                        <td className="py-4 text-right font-bold text-title-md">
                          <DataOriginValue origin="VIRTUAL_COMPUTED" data-testid="cart-total-value">
                            Rp {cartTotal.toLocaleString('id-ID')}
                          </DataOriginValue>
                        </td>
                        <td></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              <div className="mt-4 flex justify-end">
                <button
                  onClick={handleSubmitFaktur}
                  disabled={items.length === 0 || !noFaktur.trim() || isGeneratingNoFaktur || isSubmittingFaktur}
                  className="inline-flex items-center gap-2 bg-primary text-on-primary px-8 py-2.5 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmittingFaktur && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isSubmittingFaktur ? 'Menyimpan...' : 'Simpan Faktur Pembelian'}
                </button>
              </div>
            </div>
          </div>
        </div>

        {isItemModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-surface rounded-2xl w-full max-w-md overflow-visible shadow-lg border border-outline-variant/30">
              <div className="p-4 border-b border-outline-variant/30 flex justify-between items-center">
                <h3 data-origin-static="true" className="font-medium text-on-surface">Tambah Barang Masuk</h3>
                <button onClick={() => setIsItemModalOpen(false)} className="text-on-surface-variant">
                  <span className="material-symbols-outlined">close</span>
                </button>
              </div>
              <form onSubmit={handleAddItem} className="p-4 flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <label data-origin-static="true" className="text-label-md text-on-surface-variant">Produk</label>
                  <ProductSearchAutocomplete
                    products={products}
                    selectedProductId={selectedProductId}
                    onSelect={(prod) => {
                      setSelectedProductId(prod.id);
                      if (prod.buy_price !== undefined) {
                        setHargaBeli(prod.buy_price);
                      }
                      // Auto-focus dan seleksi teks input Qty untuk mempercepat pengisian
                      setTimeout(() => {
                        qtyInputRef.current?.focus();
                        qtyInputRef.current?.select();
                      }, 50);
                    }}
                    placeholder="Cari nama produk atau ketik/scan barcode/SKU..."
                    autoFocus={true}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label data-origin-static="true" className="text-label-md text-on-surface-variant">Qty</label>
                    <input
                      ref={qtyInputRef}
                      type="number"
                      value={qty}
                      onChange={(e) => setQty(Number(e.target.value))}
                      className="px-3 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 outline-none"
                      min="1"
                      required
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label data-origin-static="true" className="text-label-md text-on-surface-variant">Harga Beli Satuan</label>
                    <input
                      type="number"
                      value={hargaBeli}
                      onChange={(e) => setHargaBeli(Number(e.target.value))}
                      className="px-3 py-2 bg-surface-container-lowest border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 outline-none"
                      min="0"
                      required
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={!selectedProductId}
                  className="mt-2 bg-secondary text-on-secondary py-2 rounded-lg font-medium hover:bg-secondary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Tambahkan ke Faktur
                </button>
              </form>
            </div>
          </div>
        )}
            </DataOriginScope>
    </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <DataOriginScope origin="INDEXEDDB_CACHE">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h1 data-origin-static="true" className="text-display-sm font-display-sm text-primary">Manajemen Pembelian</h1>
              <p data-origin-static="true" className="text-body-lg text-on-surface-variant mt-2">Riwayat faktur pembelian / barang masuk</p>
            </div>
            {syncMeta && (
              <span
                data-origin-ignore="true"
                data-testid="purchases-sync-badge"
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
                data-testid="sync-purchases-button"
                onClick={(e) => {
                  if (e.shiftKey) {
                    void loadPembelianData({ forceFullRefresh: true, showFeedback: true });
                  } else {
                    void loadPembelianData({ forceDeltaCheck: true, showFeedback: true });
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
                data-testid="force-full-sync-purchases-button"
                onClick={() => void loadPembelianData({ forceFullRefresh: true, showFeedback: true })}
                disabled={loading || isSyncing}
                title="Muat Ulang Penuh dari server (abaikan cache lokal)"
                className="inline-flex items-center justify-center px-3 py-2 rounded-lg border border-outline-variant bg-surface hover:bg-surface-container-low text-on-surface-variant text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
              >
                Muat Ulang Penuh
              </button>
            </div>
            <button
              onClick={handleExportExcel}
              className="flex items-center gap-2 bg-[#217346] text-white px-4 py-2 rounded-lg font-label-lg shadow hover:bg-[#1e6b41] transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">table_chart</span>
              Export Excel
            </button>
            <button
              onClick={handleExportPDF}
              className="flex items-center gap-2 bg-[#db4437] text-white px-4 py-2 rounded-lg font-label-lg shadow hover:bg-[#c53929] transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">picture_as_pdf</span>
              Export PDF
            </button>
            <button
              onClick={handleOpenForm}
              className="flex items-center gap-2 bg-primary text-on-primary px-4 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">post_add</span>
              Input Faktur
            </button>
          </div>
        </div>

        {/* KPI Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span data-origin-static="true" className="text-label-sm font-semibold text-on-surface-variant">Total Faktur</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-total-invoices"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              {kpis.totalInvoicesCount.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span data-origin-static="true" className="text-label-sm font-semibold text-on-surface-variant">Total Nilai Pembelian</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-total-purchase-value"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              Rp {kpis.totalPurchaseValue.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span data-origin-static="true" className="text-label-sm font-semibold text-on-surface-variant">Nilai Terfilter</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-filtered-purchase-value"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              Rp {kpis.filteredPurchaseValue.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
          <div className="bg-surface rounded-xl border border-outline-variant p-4 shadow-2xs">
            <span data-origin-static="true" className="text-label-sm font-semibold text-on-surface-variant">Total Item Masuk</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              as="p"
              data-testid="kpi-total-items-qty"
              className="text-2xl font-bold mt-1 tabular-nums"
            >
              {kpis.totalItemsQty.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
        </div>

        {/* Search & Date Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 bg-surface px-4 py-2 rounded-xl border border-outline-variant max-w-md flex-1 min-w-[240px]">
            <span className="material-symbols-outlined text-on-surface-variant">search</span>
            <input
              type="text"
              data-testid="purchase-search-input"
              placeholder="Cari no. faktur, produk, SKU, supplier, atau catatan..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-transparent border-none outline-none flex-1 text-body-md text-on-surface"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 bg-surface px-3 py-1.5 rounded-xl border border-outline-variant">
              <label data-origin-static="true" htmlFor="purchase-start-date" className="text-label-sm text-on-surface-variant">Dari</label>
              <input
                id="purchase-start-date"
                data-testid="purchase-start-date-input"
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setCurrentPage(1);
                }}
                className="bg-transparent border-none outline-none text-body-sm text-on-surface"
              />
            </div>
            <div className="flex items-center gap-2 bg-surface px-3 py-1.5 rounded-xl border border-outline-variant">
              <label data-origin-static="true" htmlFor="purchase-end-date" className="text-label-sm text-on-surface-variant">Sampai</label>
              <input
                id="purchase-end-date"
                data-testid="purchase-end-date-input"
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setCurrentPage(1);
                }}
                className="bg-transparent border-none outline-none text-body-sm text-on-surface"
              />
            </div>
            {hasActiveFilter && (
              <button
                type="button"
                data-testid="purchase-reset-filter-button"
                onClick={() => {
                  setSearchQuery('');
                  setStartDate('');
                  setEndDate('');
                  setCurrentPage(1);
                }}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container-low text-label-md font-medium text-on-surface transition-colors"
              >
                <X className="w-4 h-4" />
                <span>Reset Filter</span>
              </button>
            )}
          </div>
        </div>

        <div className="bg-surface rounded-2xl shadow-sm border border-outline-variant overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container-lowest border-b border-outline-variant text-label-md text-on-surface-variant">
                  <th className="p-4 font-label-md">Tanggal</th>
                  <th className="p-4 font-label-md">No. Faktur</th>
                  <th className="p-4 font-label-md text-right">Jml Item</th>
                  <th className="p-4 font-label-md text-right">Total Nilai</th>
                  <th className="p-4 font-label-md text-center">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={5} data-origin-static="true" className="p-8 text-center text-on-surface-variant">Memuat data faktur...</td>
                  </tr>
                ) : fakturList.length === 0 ? (
                  <tr>
                    <td colSpan={5} data-origin-static="true" className="p-8 text-center text-on-surface-variant">Belum ada riwayat pembelian.</td>
                  </tr>
                ) : paginatedFakturList.length === 0 ? (
                  <tr>
                    <td colSpan={5} data-origin-static="true" className="p-8 text-center text-on-surface-variant">
                      {searchQuery
                        ? `Faktur tidak ditemukan untuk pencarian "${searchQuery}".`
                        : 'Tidak ada faktur pembelian yang sesuai dengan filter saat ini.'}
                    </td>
                  </tr>
                ) : (
                  paginatedFakturList.map((faktur) => (
                    <DataOriginScope
                      as="tr"
                      key={faktur.id}
                      source={faktur}
                      fallback="INDEXEDDB_CACHE"
                      className="border-b border-outline-variant/50 hover:bg-surface-container-lowest/50 transition-colors"
                    >
                      <td className="p-4 text-body-md text-on-surface">{faktur.tanggal}</td>
                      <td className="p-4 text-title-sm font-medium text-on-surface">{faktur.noFaktur}</td>
                      <td className="p-4 text-body-md text-on-surface text-right">{faktur.items.length} Macam</td>
                      <td className="p-4 text-body-md font-medium text-on-surface text-right">
                        Rp {faktur.totalNilai.toLocaleString('id-ID')}
                      </td>
                      <td className="p-4 flex items-center justify-center gap-2">
                        <button
                          onClick={() => handleOpenDetailModal(faktur)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-tertiary hover:bg-tertiary/10 transition-colors"
                          title="Detail, Checklist Barang & Cetak PDF"
                          aria-label={`Detail, Checklist Barang & Cetak PDF ${faktur.noFaktur}`}
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {currentUser?.role === 'admin' ? (
                          <button
                            onClick={() => handleOpenEditModal(faktur)}
                            className="w-8 h-8 rounded-full flex items-center justify-center text-primary hover:bg-primary/10 transition-colors"
                            title="Edit Faktur"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        ) : (
                          <button
                            disabled
                            className="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant/40 cursor-not-allowed opacity-50"
                            title="Hanya admin yang dapat mengedit faktur"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        )}
                      </td>
                    </DataOriginScope>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-sm p-4 border-t border-outline-variant">
            <div className="flex flex-wrap items-center gap-2 text-on-surface-variant">
              <span data-origin-static="true">
                Menampilkan {totalFaktur === 0 ? 0 : (safePage - 1) * itemsPerPage + 1}-
                {Math.min(safePage * itemsPerPage, totalFaktur)} dari {totalFaktur} faktur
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
              <span className="ml-2 pl-2 border-l border-outline-variant/60">
                <span data-origin-static="true">Total Nilai Terfilter:</span>{' '}
                <DataOriginValue
                  origin="VIRTUAL_COMPUTED"
                  as="strong"
                  data-testid="filtered-total-value"
                  className="tabular-nums"
                >
                  Rp {kpis.filteredPurchaseValue.toLocaleString('id-ID')}
                </DataOriginValue>
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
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

      {/* Modal Detail Faktur & Verifikasi Barang */}
      {selectedFaktur && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-surface rounded-2xl w-full max-w-4xl overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/30 flex justify-between items-center bg-surface-container-lowest">
              <div>
                <h2 data-origin-static="true" className="text-title-lg font-title-lg text-on-surface">Detail & Verifikasi Faktur</h2>
                <p className="text-body-md text-on-surface-variant mt-1 font-mono">{selectedFaktur.noFaktur} - {selectedFaktur.tanggal}</p>
              </div>
              <button onClick={handleCloseDetailModal} className="text-on-surface-variant hover:text-on-surface">
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex flex-col gap-6">
              {/* Daftar Barang & Checklist Kecocokan */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h3 data-origin-static="true" className="text-title-sm font-medium text-on-surface">Daftar Barang & Checklist Kecocokan</h3>
                  <button
                    type="button"
                    onClick={handleCheckAllMatch}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-label-md font-medium bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 border border-emerald-500/20 transition-colors"
                  >
                    <CheckCheck className="w-4 h-4" />
                    <span>{areAllChecksSelected ? 'Reset Centang' : 'Centang Semua Sesuai'}</span>
                  </button>
                </div>
                <div className="border border-outline-variant/30 rounded-xl overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-[720px]">
                    <thead>
                      <tr className="bg-surface-container-lowest border-b border-outline-variant text-label-md text-on-surface-variant">
                        <th className="py-2.5 px-4 font-medium">Produk</th>
                        <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                        <th className="py-2.5 px-3 font-medium text-right">Harga Beli</th>
                        <th className="py-2.5 px-3 font-medium text-right">Subtotal</th>
                        <th className="py-2.5 px-2.5 font-medium text-center">Qty Sesuai</th>
                        <th className="py-2.5 px-2.5 font-medium text-center">Kondisi Baik</th>
                        <th className="py-2.5 px-2.5 font-medium text-center">Harga Sesuai</th>
                        <th className="py-2.5 px-3 font-medium">Catatan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedFaktur.items.map((item, idx) => {
                        const itemKey = getChecklistItemKey(item, idx);
                        const itemCheck = checklistData?.itemChecks[itemKey] || {
                          qtyMatch: false,
                          conditionGood: false,
                          priceMatch: false,
                          note: '',
                        };

                        return (
                          <DataOriginScope
                            as="tr"
                            key={itemKey}
                            source={selectedFaktur}
                            fallback="INDEXEDDB_CACHE"
                            className="border-b border-outline-variant/30 hover:bg-surface-container-lowest/30"
                          >
                            <td className="py-3 px-4 text-body-md text-on-surface">{getProductName(item.produkId, item.productName)}</td>
                            <td className="py-3 px-3 text-body-md text-on-surface text-right">{item.qty}</td>
                            <td className="py-3 px-3 text-body-md text-on-surface text-right">Rp {item.hargaBeli.toLocaleString('id-ID')}</td>
                            <td className="py-3 px-3 text-body-md font-medium text-right">
                              <DataOriginValue origin="VIRTUAL_COMPUTED">
                                Rp {(item.qty * item.hargaBeli).toLocaleString('id-ID')}
                              </DataOriginValue>
                            </td>
                            <td className="py-3 px-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={itemCheck.qtyMatch}
                                onChange={() => handleToggleItemCheck(itemKey, 'qtyMatch')}
                                aria-label={`Qty Sesuai untuk ${getProductName(item.produkId, item.productName)}`}
                                className="w-4 h-4 rounded border-outline text-primary focus:ring-primary cursor-pointer"
                              />
                            </td>
                            <td className="py-3 px-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={itemCheck.conditionGood}
                                onChange={() => handleToggleItemCheck(itemKey, 'conditionGood')}
                                aria-label={`Kondisi Baik untuk ${getProductName(item.produkId, item.productName)}`}
                                className="w-4 h-4 rounded border-outline text-primary focus:ring-primary cursor-pointer"
                              />
                            </td>
                            <td className="py-3 px-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={itemCheck.priceMatch}
                                onChange={() => handleToggleItemCheck(itemKey, 'priceMatch')}
                                aria-label={`Harga Sesuai untuk ${getProductName(item.produkId, item.productName)}`}
                                className="w-4 h-4 rounded border-outline text-primary focus:ring-primary cursor-pointer"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                value={itemCheck.note}
                                onChange={(e) => handleItemNoteChange(itemKey, e.target.value)}
                                placeholder="Catatan item..."
                                className="w-full min-w-[120px] px-2.5 py-1 text-body-sm bg-surface-container-lowest border border-outline-variant rounded-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                              />
                            </td>
                          </DataOriginScope>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="bg-surface-container-lowest/50">
                        <td colSpan={3} data-origin-static="true" className="py-3 px-4 text-right font-medium text-on-surface">Total:</td>
                        <td className="py-3 px-3 text-right font-bold text-title-md">
                          <DataOriginValue origin="VIRTUAL_COMPUTED" data-testid="detail-total-value">
                            Rp {selectedFaktur.totalNilai.toLocaleString('id-ID')}
                          </DataOriginValue>
                        </td>
                        <td colSpan={4} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>

              {/* Formulir Checklist Kecocokan Barang & Faktur */}
              <div className="p-4 bg-surface-container-lowest rounded-xl border border-outline-variant/40 flex flex-col gap-3">
                <h3 data-origin-static="true" className="text-title-sm font-medium text-on-surface flex items-center gap-2">
                  <ClipboardCheck className="w-4 h-4 text-primary" />
                  Formulir Checklist Kecocokan Barang &amp; Faktur
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {GENERAL_CHECKLIST_ITEMS.map(({ key, label }) => (
                    <label
                      key={key}
                      className="flex items-start gap-2.5 p-2.5 rounded-lg bg-surface border border-outline-variant/30 hover:border-primary/40 cursor-pointer transition-colors"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(checklistData?.generalChecks[key])}
                        onChange={() => handleToggleGeneralCheck(key)}
                        className="mt-0.5 w-4 h-4 rounded border-outline text-primary focus:ring-primary cursor-pointer shrink-0"
                      />
                      <span data-origin-static="true" className="text-body-sm text-on-surface leading-snug">{label}</span>
                    </label>
                  ))}
                </div>
                <div className="flex flex-col gap-1.5 mt-1">
                  <label data-origin-static="true" className="text-label-md font-label-md text-on-surface-variant">
                    Catatan Pemeriksa Gudang
                  </label>
                  <textarea
                    rows={2}
                    value={checklistData?.inspectorNotes ?? ''}
                    onChange={(e) =>
                      setChecklistData(prev =>
                        prev ? { ...prev, inspectorNotes: e.target.value } : prev
                      )
                    }
                    placeholder="Tambahkan catatan hasil pemeriksaan fisik barang atau keterangan selisih..."
                    className="px-3 py-2 bg-surface border border-outline-variant rounded-lg text-body-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none resize-none"
                  />
                </div>
              </div>

              {/* Riwayat Perubahan (Audit Trail) */}
              <div className="flex flex-col gap-3 pt-4 border-t border-outline-variant/30">
                <h3 data-origin-static="true" className="text-title-sm font-medium text-on-surface flex items-center gap-2">
                  <span className="material-symbols-outlined text-[20px] text-primary">history</span>
                  Riwayat Perubahan (Audit Trail)
                </h3>

                {isLoadingAudit ? (
                  <div data-origin-static="true" className="p-4 bg-surface-container-lowest rounded-xl border border-outline-variant/30 text-center text-on-surface-variant text-body-sm flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-primary" />
                    Memuat riwayat perubahan...
                  </div>
                ) : auditLogs.length === 0 ? (
                  <div data-origin-static="true" className="p-4 bg-surface-container-lowest rounded-xl border border-outline-variant/30 text-center text-on-surface-variant text-body-sm">
                    Belum ada riwayat koreksi pada faktur ini.
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {auditLogs.map((log) => (
                      <div key={log.id} className="p-3.5 bg-surface-container-lowest rounded-xl border border-outline-variant/40 flex flex-col gap-2">
                        <div className="flex items-center justify-between text-label-sm">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-primary">{log.performer_name || 'Pengelola'}</span>
                            <span className="text-xs px-2 py-0.5 rounded-full bg-secondary/10 text-secondary font-medium">
                              {log.action === 'UPDATE_PURCHASE' ? 'Koreksi Faktur' : log.action}
                            </span>
                          </div>
                          <span className="text-on-surface-variant text-xs font-mono">
                            {new Date(log.created_at).toLocaleString('id-ID', {
                              dateStyle: 'medium',
                              timeStyle: 'short'
                            })}
                          </span>
                        </div>
                        <div className="text-body-sm text-on-surface bg-surface p-2.5 rounded-lg border border-outline-variant/20">
                          <span className="font-medium text-on-surface-variant mr-1">Alasan:</span>
                          "{log.notes}"
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 border-t border-outline-variant/30 bg-surface-container-lowest flex flex-wrap justify-end gap-2.5 items-center">
              <button
                type="button"
                onClick={() => handleInvoicePdf(selectedFaktur, 'print', checklistData ?? undefined)}
                className="flex items-center gap-2 px-4 py-2 rounded-lg border border-outline bg-surface hover:bg-surface-container text-on-surface font-label-lg transition-colors"
              >
                <Printer className="w-4 h-4" />
                <span>Cetak Faktur</span>
              </button>
              <button
                type="button"
                onClick={() => handleInvoicePdf(selectedFaktur, 'download', checklistData ?? undefined)}
                className="flex items-center gap-2 bg-[#db4437] text-white px-4 py-2 rounded-lg font-label-lg shadow hover:bg-[#c53929] transition-colors"
              >
                <FileDown className="w-4 h-4" />
                <span>Download Faktur PDF</span>
              </button>
              <button
                type="button"
                onClick={handleCloseDetailModal}
                className="px-4 py-2 text-on-surface-variant font-label-lg hover:bg-surface-container rounded-lg transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Edit Faktur */}
      {isEditModalOpen && editingFaktur && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-surface rounded-2xl w-full max-w-3xl overflow-hidden shadow-lg border border-outline-variant/30 flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/30 flex justify-between items-center bg-surface-container-lowest">
              <div>
                <h2 data-origin-static="true" className="text-title-lg font-title-lg text-on-surface">Edit Faktur Pembelian: {editingFaktur.noFaktur}</h2>
                <p data-origin-static="true" className="text-body-md text-on-surface-variant mt-0.5">
                  Sesuaikan nomor faktur, tanggal, kuantitas, atau harga beli barang
                </p>
              </div>
              <button
                onClick={() => {
                  if (!isSavingEdit) {
                    setIsEditModalOpen(false);
                    setEditingFaktur(null);
                  }
                }}
                className="text-on-surface-variant hover:text-on-surface"
                disabled={isSavingEdit}
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <form onSubmit={handleSubmitEditFaktur} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-6 overflow-y-auto flex flex-col gap-5">
                {/* Header Inputs: No. Faktur & Tanggal */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-surface-container-lowest p-4 rounded-xl border border-outline-variant/30">
                  <div className="flex flex-col gap-1.5">
                    <label data-origin-static="true" className="text-label-md font-label-md text-on-surface-variant">No. Faktur</label>
                    <input
                      type="text"
                      value={editNoFaktur}
                      onChange={(e) => setEditNoFaktur(e.target.value)}
                      className="px-3.5 py-2 bg-surface border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                      placeholder="INV/2026/..."
                      required
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label data-origin-static="true" className="text-label-md font-label-md text-on-surface-variant">Tanggal</label>
                    <input
                      type="date"
                      value={editTanggal}
                      onChange={(e) => setEditTanggal(e.target.value)}
                      className="px-3.5 py-2 bg-surface border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                      required
                    />
                  </div>
                </div>

                {/* Items Table */}
                <div className="flex flex-col gap-2">
                  <h3 data-origin-static="true" className="text-title-sm font-medium text-on-surface">Rincian Barang & Penyesuaian</h3>
                  <div className="border border-outline-variant/40 rounded-xl overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-surface-container-lowest border-b border-outline-variant/40 text-label-sm text-on-surface-variant">
                          <th className="py-2.5 px-4 font-medium">Produk</th>
                          <th className="py-2.5 px-3 font-medium text-right w-28">Qty</th>
                          <th className="py-2.5 px-3 font-medium text-right w-36">Harga Beli (Rp)</th>
                          <th className="py-2.5 px-4 font-medium text-right w-36">Subtotal</th>
                        </tr>
                      </thead>
                      <tbody>
                        {editItems.map((item, idx) => (
                          <tr key={item.id || idx} className="border-b border-outline-variant/20 hover:bg-surface-container-lowest/30">
                            <td className="py-2.5 px-4 text-body-sm text-on-surface font-medium">
                              {getProductName(item.produkId)}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <input
                                type="number"
                                min="1"
                                value={item.qty}
                                onChange={(e) => handleEditItemQtyChange(idx, parseInt(e.target.value) || 0)}
                                className="w-20 px-2 py-1 text-right bg-surface border border-outline rounded text-body-sm focus:border-primary outline-none"
                                required
                              />
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <input
                                type="number"
                                min="0"
                                value={item.hargaBeli}
                                onChange={(e) => handleEditItemPriceChange(idx, parseInt(e.target.value) || 0)}
                                className="w-28 px-2 py-1 text-right bg-surface border border-outline rounded text-body-sm focus:border-primary outline-none"
                                required
                              />
                            </td>
                            <td className="py-2.5 px-4 text-right text-body-sm font-medium">
                              <DataOriginValue origin="VIRTUAL_COMPUTED">
                                Rp {((item.qty || 0) * (item.hargaBeli || 0)).toLocaleString('id-ID')}
                              </DataOriginValue>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-surface-container-lowest/50">
                          <td colSpan={3} data-origin-static="true" className="py-3 px-4 text-right font-medium text-on-surface text-body-sm">
                            Total Faktur Baru:
                          </td>
                          <td className="py-3 px-4 text-right font-bold text-title-sm">
                            <DataOriginValue origin="VIRTUAL_COMPUTED" data-testid="edit-cart-total-value">
                              Rp {editCartTotal.toLocaleString('id-ID')}
                            </DataOriginValue>
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>

                {/* Reason Textarea (Required, >= 10 chars) */}
                <div className="flex flex-col gap-1.5 bg-surface-container-lowest p-4 rounded-xl border border-outline-variant/30">
                  <div className="flex items-center justify-between">
                    <label data-origin-static="true" className="text-label-md font-label-md text-on-surface">
                      Alasan Perubahan / Koreksi <span className="text-error font-bold">*</span>
                    </label>
                    <span data-origin-static="true" className="text-xs text-on-surface-variant">Wajib diisi</span>
                  </div>
                  <textarea
                    value={changeReason}
                    onChange={(e) => setChangeReason(e.target.value)}
                    rows={3}
                    className="px-3.5 py-2.5 bg-surface border border-outline rounded-lg text-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all resize-none"
                    placeholder="Jelaskan alasan perubahan faktur (misal: koreksi salah input kuantitas barang dari supplier)..."
                    required
                  />
                  <div className="flex justify-between items-center text-xs mt-1">
                    <span className={changeReason.trim().length >= 10 ? 'text-primary font-medium' : 'text-error font-medium'}>
                      {changeReason.trim().length >= 10
                        ? '✓ Alasan memenuhi syarat minimal'
                        : `Minimal 10 karakter - saat ini: ${changeReason.trim().length} karakter`}
                    </span>
                    <span className="text-on-surface-variant font-mono">{changeReason.trim().length} karakter</span>
                  </div>
                </div>
              </div>

              {/* Modal Actions */}
              <div className="p-4 border-t border-outline-variant/30 bg-surface-container-lowest flex justify-end gap-3 items-center">
                <button
                  type="button"
                  onClick={() => {
                    setIsEditModalOpen(false);
                    setEditingFaktur(null);
                  }}
                  disabled={isSavingEdit}
                  className="px-4 py-2 text-on-surface-variant font-label-lg hover:bg-surface-container rounded-lg transition-colors disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={changeReason.trim().length < 10 || isSavingEdit || editItems.length === 0 || !editNoFaktur.trim()}
                  className="flex items-center gap-2 bg-primary text-on-primary px-6 py-2 rounded-lg font-label-lg shadow hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSavingEdit && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isSavingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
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
