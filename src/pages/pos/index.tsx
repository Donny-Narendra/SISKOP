import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import POSHeader from '../../components/pos/POSHeader';
import { DataOriginScope } from '../../components/common/DataOriginScope';
import ProductSearchInput from '../../components/pos/ProductSearchInput';
import CartTable from '../../components/pos/CartTable';
import SummaryPanel from '../../components/pos/SummaryPanel';
import QuantityModal from '../../components/pos/QuantityModal';
import CameraScannerModal from '../../components/pos/CameraScannerModal';
import ReceiptModal from '../../components/pos/ReceiptModal';
import SplitPaymentModal, {
  PrimaryPaymentMode,
  type SplitPaymentConfirmPayload,
  type SplitPaymentOverdueServerError,
} from '../../components/pos/SplitPaymentModal';
import ParkedTransactionsModal from '../../components/pos/ParkedTransactionsModal';
import BukaKasirModal from '../../components/pos/BukaKasirModal';
import TutupKasirModal from '../../components/pos/TutupKasirModal';
import EditItemPriceModal from '../../components/pos/EditItemPriceModal';
import OperatorOpnameDrawer from '../../components/pos/OperatorOpnameDrawer';
import QuickAddProductModal from '../../components/pos/QuickAddProductModal';
import PrinterSettingsModal from '../../components/pos/PrinterSettingsModal';
import {
  processCheckout,
  type CheckoutPayload,
  type PosCheckoutResult,
} from '../../services/posCheckoutService';
import { getMemberFinancials, MemberFinancials } from '../../services/posCreditService';
import { holdTransaction, getParkedSales } from '../../services/posParkedService';
import { getPosSettings } from '../../services/posSettingsService';
import { getActiveShift, CashierShift } from '../../services/cashierShiftService';
import {
  BluetoothConnectionStatus,
  PosPrinterConfig,
  getBluetoothConnectionStatus,
  loadPrinterConfig,
  subscribeBluetoothStatus,
} from '../../services/posPrinterService';
import { PosPrintableReceipt, printPosReceipt } from '../../utils/posReceiptPrinter';
import { generateCompactRegisterSync } from '../../utils/receiptGenerator';
import {
  ensureDailyOpnameAssignments,
  getOperatorDailyTasks,
  submitOperatorBlindCount,
  submitRecountObservation,
  type OperatorBlindTask,
} from '../../services/stockOpnameService';
import { apiFetch } from '../../lib/apiClient';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { getSyncedActiveMembers, Produk, type Anggota } from '../../services/koperasiService';
import { loadSyncedProductsCatalog } from '../../services/productService';
import {
  getServerSyncVersions,
  patchCachedProductRows,
  patchCachedProductStocks,
  type SyncedMasterLoadResult,
  type SyncVersionsResponse,
} from '../../utils/masterSyncCache';
import { useFeedback } from '../../context/FeedbackContext';
import {
  getKoperasiProfile,
  KoperasiProfile,
} from '../../services/settingsService';

export interface CartItem {
  id: string;
  barcode: string;
  name: string;
  unit: string;
  price: number;
  stock: number;
  qty: number;
  buy_price?: number;
  sku?: string;
  product_id?: string;
}

export const POS_CATALOG_AUTO_SYNC_INTERVAL_MS = 120_000;

export interface CatalogStockDeductionItem {
  id?: string;
  product_id?: string;
  barcode?: string;
  qty: number;
}

export interface LoadProductCatalogOptions {
  forceRefresh?: boolean;
  forceDeltaCheck?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  showFeedback?: boolean;
  background?: boolean;
}

export function applyCatalogStockDeduction(
  list: Produk[],
  deductItems: CatalogStockDeductionItem[],
  options?: { activeInStockOnly?: boolean }
): Produk[] {
  if (!Array.isArray(list)) return [];
  if (!deductItems || deductItems.length === 0) {
    return options?.activeInStockOnly
      ? list.filter((prod) => prod.is_active && prod.stock > 0)
      : list;
  }
  const updated = list.map((prod) => {
    const matchedQty = deductItems.reduce((sum, item) => {
      const isMatch =
        item.product_id === prod.id ||
        item.id === prod.id ||
        (Boolean(item.barcode) && prod.sku === item.barcode);
      return isMatch ? sum + Number(item.qty || 0) : sum;
    }, 0);
    if (matchedQty <= 0) return prod;
    return {
      ...prod,
      stock: Math.max(0, Number(prod.stock ?? 0) - matchedQty),
    };
  });
  return options?.activeInStockOnly
    ? updated.filter((prod) => prod.is_active && prod.stock > 0)
    : updated;
}

export function applyCatalogPriceUpdate(
  list: Produk[],
  productId: string,
  newPrice: number,
  targetBarcode?: string
): Produk[] {
  if (!Array.isArray(list)) return [];
  return list.map((prod) =>
    prod.id === productId || (Boolean(targetBarcode) && prod.sku === targetBarcode)
      ? { ...prod, sell_price: newPrice }
      : prod
  );
}

export function applyQuickAddProductToCatalog(
  list: Produk[],
  createdProduct: Produk,
  options?: { activeInStockOnly?: boolean }
): Produk[] {
  const safeList = Array.isArray(list) ? list : [];
  const exists = safeList.some(
    (p) => p.id === createdProduct.id || p.sku === createdProduct.sku
  );
  const next = exists
    ? safeList.map((p) =>
        p.id === createdProduct.id || p.sku === createdProduct.sku ? createdProduct : p
      )
    : [createdProduct, ...safeList];
  return options?.activeInStockOnly
    ? next.filter((p) => p.is_active && p.stock > 0)
    : next;
}

export async function executePosCheckoutWithRefresh(params: {
  checkoutPayload: CheckoutPayload;
  selectedMemberId?: string | null;
  cart: CartItem[];
  onSuccess: (res: PosCheckoutResult) => void;
  onFailure: (errorMessage: string) => void;
  onOverdueOverrideRequired?: (res: PosCheckoutResult) => void;
  onFinancialsRefreshed: (financials: MemberFinancials) => void;
  runCheckout?: (payload: CheckoutPayload) => Promise<PosCheckoutResult>;
  fetchFinancials?: (memberId: string) => Promise<MemberFinancials>;
  syncStock?: (cart: CartItem[]) => void;
}): Promise<PosCheckoutResult> {
  const runCheckout = params.runCheckout ?? processCheckout;
  const fetchFinancials = params.fetchFinancials ?? getMemberFinancials;
  const res = await runCheckout(params.checkoutPayload);

  if (res.success) {
    params.syncStock?.(params.cart);
    if (params.selectedMemberId) {
      fetchFinancials(params.selectedMemberId)
        .then(params.onFinancialsRefreshed)
        .catch(() => {});
    }
    params.onSuccess(res);
  } else {
    if (res.requiresOverdueOverride) {
      params.onOverdueOverrideRequired?.(res);
    }
    params.onFailure(res.error || 'Checkout gagal');
    if (params.selectedMemberId) {
      fetchFinancials(params.selectedMemberId)
        .then(params.onFinancialsRefreshed)
        .catch(() => {});
    }
  }

  return res;
}

export async function fetchSyncedActivePosMembers(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}): Promise<Anggota[]> {
  const nextOptions: {
    forceRefresh?: boolean;
    prefetchedVersions?: SyncVersionsResponse | null;
  } = {
    forceRefresh: options?.forceRefresh,
  };
  if (options?.prefetchedVersions !== undefined) {
    nextOptions.prefetchedVersions = options.prefetchedVersions;
  }
  return getSyncedActiveMembers(nextOptions);
}

export async function fetchSyncedPosCatalogData(options?: {
  forceRefresh?: boolean;
  forceDeltaCheck?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}): Promise<SyncedMasterLoadResult<Produk[]>> {
  const nextOptions: {
    activeOnly: boolean;
    inStockOnly: boolean;
    forceFullRefresh?: boolean;
    forceDeltaCheck?: boolean;
    prefetchedVersions?: SyncVersionsResponse | null;
  } = {
    activeOnly: true,
    inStockOnly: true,
  };
  if (options?.forceRefresh !== undefined) {
    nextOptions.forceFullRefresh = options.forceRefresh;
  }
  if (options?.forceDeltaCheck !== undefined) {
    nextOptions.forceDeltaCheck = options.forceDeltaCheck;
  }
  if (options?.prefetchedVersions !== undefined) {
    nextOptions.prefetchedVersions = options.prefetchedVersions;
  }
  return loadSyncedProductsCatalog(nextOptions);
}

export async function loadPosInitialMasterSync(deps?: {
  loadCatalog?: (options: { prefetchedVersions: SyncVersionsResponse | null }) => Promise<unknown>;
  loadMembers?: (options: { prefetchedVersions: SyncVersionsResponse | null }) => Promise<unknown>;
}): Promise<{
  prefetchedVersions: SyncVersionsResponse | null;
}> {
  const prefetchedVersions = await getServerSyncVersions(['anggota', 'products']).catch(() => null);
  const loadCatalog = deps?.loadCatalog ?? ((opts) => fetchSyncedPosCatalogData(opts));
  const loadMembers = deps?.loadMembers ?? ((opts) => fetchSyncedActivePosMembers(opts));
  await Promise.all([
    loadCatalog({ prefetchedVersions }),
    loadMembers({ prefetchedVersions }),
  ]);
  return { prefetchedVersions };
}

export function resolveCatalogSyncToast(
  syncRes: SyncedMasterLoadResult<Produk[]>,
  options?: Pick<LoadProductCatalogOptions, 'showFeedback' | 'background'>
): { message: string; type: 'success' | 'info' } | null {
  if (options?.showFeedback) {
    return {
      message: `Katalog disinkronkan (${syncRes.data.length} produk aktif).`,
      type: 'success',
    };
  }
  if (options?.background && syncRes.source === 'network') {
    return {
      message: `Katalog produk diperbarui otomatis (v${syncRes.version})`,
      type: 'info',
    };
  }
  return null;
}

export async function executePosCatalogSync(params: {
  options?: LoadProductCatalogOptions;
  isSyncingRef: { current: boolean };
  onProducts: (products: Produk[]) => void;
  onToast: (message: string, type: 'success' | 'info' | 'error') => void;
  onRefreshingChange?: (refreshing: boolean) => void;
}): Promise<SyncedMasterLoadResult<Produk[]> | null> {
  const { options, isSyncingRef, onProducts, onToast, onRefreshingChange } = params;
  if (options?.background && isSyncingRef.current) {
    return null;
  }

  isSyncingRef.current = true;
  if (!options?.background) {
    onRefreshingChange?.(true);
  }

  try {
    const syncRes = await fetchSyncedPosCatalogData({
      forceRefresh: options?.forceRefresh,
      forceDeltaCheck: options?.forceDeltaCheck,
      prefetchedVersions: options?.prefetchedVersions,
    });
    onProducts(syncRes.data);
    const toast = resolveCatalogSyncToast(syncRes, options);
    if (toast) {
      onToast(toast.message, toast.type);
    }
    return syncRes;
  } catch (err) {
    console.warn('Gagal memuat katalog produk POS:', err);
    if (options?.showFeedback) {
      onToast('Gagal menyinkronkan katalog produk.', 'error');
    }
    return null;
  } finally {
    isSyncingRef.current = false;
    if (!options?.background) {
      onRefreshingChange?.(false);
    }
  }
}

export function registerPosCatalogAutoSync(
  onSync: () => void,
  env?: {
    doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
    win?: Pick<Window, 'addEventListener' | 'removeEventListener' | 'setInterval' | 'clearInterval'>;
  }
): () => void {
  const doc = env?.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = env?.win ?? (typeof window !== 'undefined' ? window : undefined);

  const isVisible = () => !doc || doc.visibilityState === 'visible';

  const handleVisibilityChange = () => {
    if (isVisible()) {
      onSync();
    }
  };

  const handleFocusOrInterval = () => {
    if (isVisible()) {
      onSync();
    }
  };

  doc?.addEventListener('visibilitychange', handleVisibilityChange);
  win?.addEventListener('focus', handleFocusOrInterval);
  const intervalId = win?.setInterval(handleFocusOrInterval, POS_CATALOG_AUTO_SYNC_INTERVAL_MS);

  return () => {
    doc?.removeEventListener('visibilitychange', handleVisibilityChange);
    win?.removeEventListener('focus', handleFocusOrInterval);
    if (intervalId !== undefined) {
      win?.clearInterval(intervalId);
    }
  };
}

export default function POSPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast } = useFeedback();
  const auth = useOptionalAuth();
  const [products, setProducts] = useState<Produk[]>([]);
  const [members, setMembers] = useState<Anggota[]>([]);
  const [selectedMember, setSelectedMember] = useState<Anggota | null>(null);
  const [isRefreshingMembers, setIsRefreshingMembers] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [activeItemForQty, setActiveItemForQty] = useState<Omit<CartItem, 'qty'> | null>(null);
  const [qtyModalMode, setQtyModalMode] = useState<'add' | 'edit'>('add');
  const [editingPriceItem, setEditingPriceItem] = useState<CartItem | null>(null);
  const [lastPayment, setLastPayment] = useState<any>(null);
  const [lastSaleNumber, setLastSaleNumber] = useState<string | null>(null);
  const [koperasiProfile, setKoperasiProfile] = useState<KoperasiProfile | null>(null);
  const [parkedCount, setParkedCount] = useState<number>(0);
  const [memberDiscountPercentage, setMemberDiscountPercentage] = useState<number>(5.0);

  // Shift & Cashier State
  const [activeShift, setActiveShift] = useState<CashierShift | null>(null);
  const [currentCashier, setCurrentCashier] = useState<{
    id: string;
    nama?: string;
    role?: string;
    can_access_pos?: boolean;
    can_access_opname?: boolean;
    opname_only_login?: boolean;
  } | null>(null);

  const [modals, setModals] = useState({
    qty: false,
    camera: false,
    receipt: false,
    splitPayment: false,
    parked: false,
    bukaKasir: false,
    tutupKasir: false,
    opname: false,
    quickAdd: false,
    printer: false,
  });
  const [printerConfig, setPrinterConfig] = useState<PosPrinterConfig>(() =>
    loadPrinterConfig(auth?.user?.id)
  );
  const [bluetoothStatus, setBluetoothStatus] = useState<BluetoothConnectionStatus>(() =>
    getBluetoothConnectionStatus()
  );
  const [quickAddInitialQuery, setQuickAddInitialQuery] = useState('');
  const [opnameTasks, setOpnameTasks] = useState<OperatorBlindTask[]>([]);
  const [isLoadingOpname, setIsLoadingOpname] = useState(false);
  const [initialPaymentMethod, setInitialPaymentMethod] = useState('Tunai');
  const [memberFinancials, setMemberFinancials] = useState<MemberFinancials | null>(null);
  const [isLoadingFinancials, setIsLoadingFinancials] = useState(false);
  const [isSubmittingCheckout, setIsSubmittingCheckout] = useState(false);
  const [overduePromptDetails, setOverduePromptDetails] =
    useState<SplitPaymentOverdueServerError | null>(null);

  const [isRefreshingCatalog, setIsRefreshingCatalog] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const isCatalogSyncingRef = useRef(false);

  const availableCategories = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of products) {
      const catId = p.category_id ?? p.product_categories?.id;
      const catName = p.category_name ?? p.product_categories?.name;
      if (catId && catName && !map.has(catId)) {
        map.set(catId, catName);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [products]);

  const loadProductCatalog = useCallback(
    async (options?: LoadProductCatalogOptions) => {
      await executePosCatalogSync({
        options,
        isSyncingRef: isCatalogSyncingRef,
        onProducts: setProducts,
        onToast: showToast,
        onRefreshingChange: setIsRefreshingCatalog,
      });
    },
    [showToast]
  );

  const syncLocalCatalogStock = useCallback((deductItems: CatalogStockDeductionItem[]) => {
    if (!deductItems || deductItems.length === 0) return;
    setProducts((prev) => applyCatalogStockDeduction(prev, deductItems, { activeInStockOnly: true }));
    void patchCachedProductStocks<Produk>(deductItems);
  }, []);

  const refreshParkedCount = useCallback(async () => {
    try {
      const list = await getParkedSales();
      setParkedCount(list.length);
    } catch {
      // ignore
    }
  }, []);

  const loadActivePosMembers = useCallback(
    async (options?: {
      forceRefresh?: boolean;
      prefetchedVersions?: SyncVersionsResponse | null;
      showFeedback?: boolean;
    }) => {
      if (options?.forceRefresh) {
        setIsRefreshingMembers(true);
      }
      try {
        const activeMembers = await fetchSyncedActivePosMembers({
          forceRefresh: options?.forceRefresh,
          prefetchedVersions: options?.prefetchedVersions,
        });
        setMembers(activeMembers);
        if (options?.showFeedback) {
          showToast(
            `Daftar anggota disegarkan (${activeMembers.length} anggota aktif).`,
            'success'
          );
        }
      } catch (err) {
        console.warn('Gagal memuat daftar anggota POS:', err);
        if (!options?.forceRefresh) {
          setMembers([]);
        }
        if (options?.showFeedback) {
          showToast('Gagal menyegarkan daftar anggota.', 'error');
        }
      } finally {
        if (options?.forceRefresh) {
          setIsRefreshingMembers(false);
        }
      }
    },
    [showToast]
  );

  const loadOperatorOpnameTasks = useCallback(async (operatorId?: string) => {
    if (!operatorId || operatorId === '00000000-0000-0000-0000-000000000000') return;
    setIsLoadingOpname(true);
    try {
      await ensureDailyOpnameAssignments({ operatorId });
      const list = await getOperatorDailyTasks(operatorId);
      setOpnameTasks(list);
    } catch (err) {
      console.warn('Gagal memuat tugas cek fisik harian:', err);
    } finally {
      setIsLoadingOpname(false);
    }
  }, []);

  useEffect(() => {
    const allowPosSwitch = Boolean(
      (location.state as { allowPosSwitch?: boolean } | null)?.allowPosSwitch
    );

    async function initSession() {
      try {
        const user =
          auth?.user ??
          (await apiFetch<{ user?: any }>('/api/auth/me', { method: 'GET' }))?.user;
        const cashierInfo: {
          id: string;
          nama: string;
          role?: string;
          can_access_pos?: boolean;
          can_access_opname?: boolean;
          opname_only_login?: boolean;
        } = {
          id: user?.id || '00000000-0000-0000-0000-000000000000',
          nama: user?.full_name || user?.nama || user?.email || 'Kasir POS',
          role: user?.role || 'operator',
          can_access_pos: user ? user.can_access_pos !== false : true,
          can_access_opname: user ? user.can_access_opname !== false : true,
          opname_only_login: Boolean(user?.opname_only ?? user?.opname_only_login),
        };

        if (
          cashierInfo.role !== 'admin' &&
          (cashierInfo.can_access_pos === false ||
            (cashierInfo.opname_only_login === true && !allowPosSwitch))
        ) {
          navigate('/operator/stock-opname', { replace: true });
          return;
        }

        setCurrentCashier(cashierInfo);
        setPrinterConfig(loadPrinterConfig(cashierInfo.id));

        const canLoadOpname =
          cashierInfo.role === 'admin' || cashierInfo.can_access_opname !== false;
        const shift = await getActiveShift(cashierInfo.id);
        if (shift) {
          setActiveShift(shift);
          if (canLoadOpname) {
            loadOperatorOpnameTasks(cashierInfo.id);
          }
        } else {
          setActiveShift(null);
          setModals(m => ({ ...m, bukaKasir: true }));
        }
      } catch (err) {
        console.warn('Gagal memuat active shift:', err);
        const shift = await getActiveShift();
        if (shift) {
          setActiveShift(shift);
        } else {
          setActiveShift(null);
          setModals(m => ({ ...m, bukaKasir: true }));
        }
      }
    }

    initSession();
    getKoperasiProfile().then(setKoperasiProfile);
    getPosSettings().then(s => {
      if (s && typeof s.member_discount_percentage === 'number') {
        setMemberDiscountPercentage(s.member_discount_percentage);
      }
    }).catch(err => {
      console.warn('Gagal memuat pengaturan POS:', err);
    });
    void loadPosInitialMasterSync({
      loadCatalog: (opts) => loadProductCatalog(opts),
      loadMembers: (opts) => loadActivePosMembers(opts),
    });
    refreshParkedCount();
  }, [loadProductCatalog, loadActivePosMembers, refreshParkedCount, showToast]);

  useEffect(() => {
    return registerPosCatalogAutoSync(() => {
      void loadProductCatalog({ background: true });
    });
  }, [loadProductCatalog]);

  const effectivePrinterUserId = currentCashier?.id || auth?.user?.id || null;

  useEffect(() => {
    setPrinterConfig(loadPrinterConfig(effectivePrinterUserId));
  }, [effectivePrinterUserId]);

  useEffect(() => {
    setBluetoothStatus(getBluetoothConnectionStatus());
    return subscribeBluetoothStatus((status) => {
      setBluetoothStatus(status);
    });
  }, []);

  useEffect(() => {
    if (searchParams.get('view') === 'parked') {
      setModals(m => ({ ...m, parked: true }));
    }
  }, [searchParams]);

  useEffect(() => {
    let active = true;
    setOverduePromptDetails(null);
    if (!selectedMember?.id) {
      setMemberFinancials(null);
      setIsLoadingFinancials(false);
      return;
    }
    setMemberFinancials(null);
    setIsLoadingFinancials(true);
    getMemberFinancials(selectedMember.id)
      .then((data) => {
        if (active) setMemberFinancials(data);
      })
      .catch((err) => {
        console.warn('Gagal memuat data finansial anggota:', err);
        if (active) setMemberFinancials(null);
      })
      .finally(() => {
        if (active) setIsLoadingFinancials(false);
      });
    return () => {
      active = false;
    };
  }, [selectedMember?.id]);

  const resolvedPrimaryMode: PrimaryPaymentMode = !selectedMember
    ? 'cash'
    : initialPaymentMethod === 'Potong Simpanan'
      ? 'deposit'
      : initialPaymentMethod === 'Bon Toko'
        ? 'store_credit'
        : initialPaymentMethod === 'Split' || initialPaymentMethod === 'split'
          ? 'split'
          : 'cash';

  const subtotal = cart.reduce((sum, i) => sum + (i.price * i.qty), 0);
  const discount = selectedMember ? subtotal * (memberDiscountPercentage / 100) : 0; 
  const total = subtotal - discount;
  const canAccessOpname =
    currentCashier?.role === 'admin' || currentCashier?.can_access_opname !== false;

  const handleHoldTransaction = useCallback(async () => {
    if (!activeShift) {
      showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
      setModals(m => ({ ...m, bukaKasir: true }));
      return;
    }

    if (cart.length === 0) {
      showToast('Keranjang masih kosong untuk ditahan.', 'warning');
      return;
    }

    try {
      const res = await holdTransaction({
        cart,
        member: selectedMember,
      });

      if (res.success) {
        const timeFormatted = res.expiresAt
          ? new Date(res.expiresAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
          : '';
        showToast(
          `Transaksi #${res.saleNumber} berhasil ditahan ${timeFormatted ? `(hingga ${timeFormatted} WIB)` : ''}. Stok direservasi.`,
          'success'
        );
        setCart([]);
        syncLocalCatalogStock(cart);
        await refreshParkedCount();
        setTimeout(() => searchInputRef.current?.focus(), 100);
      } else {
        showToast(res.error || 'Gagal menahan transaksi.', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Terjadi kesalahan sistem saat menahan transaksi', 'error');
    }
  }, [cart, selectedMember, activeShift, showToast, refreshParkedCount, syncLocalCatalogStock]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleGlobalKeydown = (e: KeyboardEvent) => {
      // Don't trigger if a modal is open
      if (editingPriceItem || modals.qty || modals.camera || modals.receipt || modals.splitPayment || modals.parked || modals.bukaKasir || modals.tutupKasir || modals.opname || modals.quickAdd) return;
      
      if (e.key === 'F1') {
        e.preventDefault();
        if (!activeShift) {
          setModals(m => ({ ...m, bukaKasir: true }));
        } else {
          setModals(m => ({ ...m, tutupKasir: true }));
        }
        return;
      }

      if ((e.ctrlKey && e.key === 'k') || e.key === 'F2') {
        e.preventDefault();
        if (!activeShift) {
          showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
          setModals(m => ({ ...m, bukaKasir: true }));
          return;
        }
        searchInputRef.current?.focus();
      } else if (e.key === 'F4') {
        if (!activeShift) {
          e.preventDefault();
          showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
          setModals(m => ({ ...m, bukaKasir: true }));
          return;
        }
        if (cart.length > 0) {
          e.preventDefault();
          setActiveItemForQty(cart[cart.length - 1]);
          setQtyModalMode('edit');
          setModals(m => ({ ...m, qty: true }));
        }
      } else if (e.key === 'F8') {
        e.preventDefault();
        handleHoldTransaction();
      } else if (e.key === 'F9' || (e.key === ' ' && (e.target as HTMLElement).tagName !== 'INPUT')) {
        if (!activeShift) {
          e.preventDefault();
          showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
          setModals(m => ({ ...m, bukaKasir: true }));
          return;
        }
        if (cart.length > 0) {
          e.preventDefault();
          if (!selectedMember) {
            setInitialPaymentMethod('Tunai');
          }
          setOverduePromptDetails(null);
          setModals(m => ({ ...m, splitPayment: true }));
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeydown);
    return () => window.removeEventListener('keydown', handleGlobalKeydown);
  }, [modals, editingPriceItem, cart, activeShift, handleHoldTransaction, showToast, selectedMember]);

  const handleSelectProduct = (product: Omit<CartItem, 'qty'>) => {
    if (!activeShift) {
      showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
      setModals(m => ({ ...m, bukaKasir: true }));
      return;
    }
    setActiveItemForQty(product);
    setQtyModalMode('add');
    setModals(m => ({ ...m, qty: true }));
  };

  const handleConfirmQty = (qty: number) => {
    setModals(m => ({ ...m, qty: false }));
    if (!activeItemForQty) return;
    
    const parsedQty = Math.max(1, parseInt(String(qty), 10) || 1);

    setCart(prev => {
      const existing = prev.findIndex(p => p.barcode === activeItemForQty.barcode || p.id === activeItemForQty.id);
      if (existing >= 0) {
        const next = [...prev];
        if (qtyModalMode === 'edit') {
          // Exact replacement when editing via F4
          next[existing].qty = parsedQty;
        } else {
          // Additive when scanning or selecting a product
          next[existing].qty += parsedQty;
        }
        return next;
      }
      return [...prev, { ...activeItemForQty, qty: parsedQty }];
    });
    
    // focus back to search after small delay
    setTimeout(() => searchInputRef.current?.focus(), 100);
  };

  const currentUserRole = auth?.user?.role ?? currentCashier?.role ?? 'operator';

  const handleCheckoutConfirm = async (payload: SplitPaymentConfirmPayload) => {
    if (!activeShift) {
      showToast('Shift kasir belum aktif! Harap buka shift kasir terlebih dahulu.', 'error');
      setModals(m => ({ ...m, bukaKasir: true }));
      return;
    }
    if (isSubmittingCheckout) return;

    setIsSubmittingCheckout(true);
    const cashierId = activeShift.cashier_id || currentCashier?.id || null;
    try {
      await executePosCheckoutWithRefresh({
        checkoutPayload: {
          memberId: selectedMember?.id || null,
          memberNrp: selectedMember?.nrp || null,
          memberName: selectedMember?.nama || null,
          cashierId,
          shiftId: activeShift.id,
          cart,
          subtotal,
          discount,
          totalAmount: total,
          paidCash: payload.paidCash,
          paidDeposit: payload.paidDeposit,
          paidCredit: payload.paidCredit,
          paymentScheme: payload.scheme,
          creditDueDate: payload.creditDueDate,
          overdueOverride: payload.overdueOverride,
          adminOverrideAuth: payload.adminOverrideAuth,
          transactionDate: payload.transactionDate,
        },
        selectedMemberId: selectedMember?.id || null,
        cart,
        syncStock: syncLocalCatalogStock,
        onFinancialsRefreshed: setMemberFinancials,
        onOverdueOverrideRequired: (errRes) => {
          setOverduePromptDetails((prev) => ({
            code: errRes.errorCode,
            message: errRes.error,
            remainingBalance:
              errRes.overdueDetails?.remainingBalance ?? prev?.remainingBalance,
            dueDate: errRes.overdueDetails?.dueDate || prev?.dueDate,
          }));
        },
        onFailure: (errorMsg) => {
          showToast(errorMsg, 'error');
        },
        onSuccess: (res) => {
          const resolvedCreditDueDate =
            payload.creditDueDate || res.flexibleCredit?.due_date || undefined;
          setOverduePromptDetails(null);
          setLastPayment({
            ...payload,
            ...(resolvedCreditDueDate ? { creditDueDate: resolvedCreditDueDate } : {}),
          });
          setLastSaleNumber(res.saleNumber || null);
          setModals((m) => ({ ...m, splitPayment: false, receipt: true }));

          if (printerConfig.autoPrint) {
            const now = new Date();
            const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            const isExplicitBackdate =
              Boolean(payload.transactionDate) && payload.transactionDate !== todayIso;
            const totalPaid =
              (payload.paidCash || 0) + (payload.paidDeposit || 0) + (payload.paidCredit || 0);
            const receiptPayload: PosPrintableReceipt = {
              saleNumber: res.saleNumber || generateCompactRegisterSync('POS'),
              transactionDate: isExplicitBackdate ? payload.transactionDate : now,
              cashierName: activeShift.cashier_name || currentCashier?.nama || 'Kasir POS',
              memberName: selectedMember?.nama || null,
              memberNrp: selectedMember?.nrp || null,
              memberSatker: selectedMember?.satker || null,
              items: cart.map((item) => ({
                id: item.id,
                name: item.name,
                qty: item.qty,
                unit: item.unit,
                price: item.price,
                subtotal: item.price * item.qty,
              })),
              subtotal,
              discount,
              discountPercentage: memberDiscountPercentage,
              total,
              paidCash: payload.paidCash,
              paidDeposit: payload.paidDeposit,
              paidCredit: payload.paidCredit,
              changeAmount: Math.max(0, totalPaid - total),
              profile: koperasiProfile || undefined,
            };

            void printPosReceipt(receiptPayload, printerConfig)
              .then((printRes) => {
                if (!printRes.ok) {
                  showToast(
                    printRes.message ||
                      'Cetak otomatis gagal. Periksa koneksi printer atau cetak dari struk.',
                    'warning'
                  );
                }
              })
              .catch((printErr) => {
                console.warn('Auto-print struk gagal:', printErr);
                showToast(
                  'Cetak otomatis gagal. Silakan cetak manual dari modal struk.',
                  'warning'
                );
              });
          }
        },
      });
    } finally {
      setIsSubmittingCheckout(false);
    }
  };

  const handleReloadParked = (items: CartItem[], memberId?: string | null) => {
    setCart(items);
    if (memberId && members.length > 0) {
      const found = members.find(m => m.id === memberId);
      if (found) {
        setSelectedMember(found);
      } else {
        setSelectedMember(null);
        setInitialPaymentMethod('Tunai');
      }
    } else {
      setSelectedMember(null);
      setInitialPaymentMethod('Tunai');
    }
    refreshParkedCount();
    void loadProductCatalog({ forceDeltaCheck: true });
    setTimeout(() => searchInputRef.current?.focus(), 100);
  };

  return (
    <div className="bg-background text-on-surface antialiased font-body-md select-none min-h-screen flex flex-col">
      <POSHeader 
        onOpenQty={() => { 
          if (!activeShift) {
            showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
            setModals(m => ({ ...m, bukaKasir: true }));
            return;
          }
          if (cart.length > 0) {
            setActiveItemForQty(cart[cart.length - 1]);
            setQtyModalMode('edit');
            setModals(m => ({ ...m, qty: true }));
          }
        }}
        onOpenReceipt={() => { 
          if (!activeShift) {
            showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
            setModals(m => ({ ...m, bukaKasir: true }));
            return;
          }
          if(cart.length>0) {
            if (!selectedMember) {
              setInitialPaymentMethod('Tunai');
            }
            setOverduePromptDetails(null);
            setModals(m => ({...m, splitPayment: true}));
          }
        }}
        onOpenCamera={() => {
          if (!activeShift) {
            showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
            setModals(m => ({ ...m, bukaKasir: true }));
            return;
          }
          setModals(m => ({...m, camera: true}));
        }}
        onOpenPrinter={() => setModals(m => ({ ...m, printer: true }))}
        printerConfig={printerConfig}
        bluetoothConnected={bluetoothStatus.connected}
        onReset={() => setCart([])}
        onHold={handleHoldTransaction}
        onOpenParked={() => setModals(m => ({...m, parked: true}))}
        parkedCount={parkedCount}
        activeShift={activeShift}
        onOpenBukaKasir={() => setModals(m => ({ ...m, bukaKasir: true }))}
        onOpenTutupKasir={() => setModals(m => ({ ...m, tutupKasir: true }))}
        onOpenOpname={canAccessOpname ? () => setModals(m => ({ ...m, opname: true })) : undefined}
        opnameProgress={
          canAccessOpname
            ? {
                completed: opnameTasks.filter(t => t.status === 'counted' || t.status === 'recounted' || t.status === 'resolved').length,
                total: opnameTasks.length,
                pendingRecount: opnameTasks.filter(t => t.is_recount_task && t.status === 'recount_requested').length,
              }
            : null
        }
      />
      
      <main className="w-full max-w-[1720px] mx-auto p-3 lg:p-4 flex-1 flex flex-col gap-3">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start flex-1">
          <section className="lg:col-span-8 flex flex-col gap-3 h-full">
            <DataOriginScope source={products}>
              <ProductSearchInput 
                products={products}
                searchRef={searchInputRef}
                disabled={!activeShift}
                onSelectProduct={handleSelectProduct}
                onQuickAdd={(q) => {
                  if (!activeShift) {
                    showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
                    setModals(m => ({ ...m, bukaKasir: true }));
                    return;
                  }
                  setQuickAddInitialQuery(q);
                  setModals(m => ({ ...m, quickAdd: true }));
                }}
                onRefreshCatalog={() => void loadProductCatalog({ forceRefresh: true, showFeedback: true })}
                isRefreshingCatalog={isRefreshingCatalog}
                onOpenCamera={() => {
                  if (!activeShift) {
                    showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
                    setModals(m => ({ ...m, bukaKasir: true }));
                    return;
                  }
                  setModals(m => ({...m, camera: true}));
                }}
              />
            </DataOriginScope>
            <CartTable 
              cart={cart}
              onUpdateQty={(idx: number, q: number) => {
                if (q < 1) return;
                const next = [...cart];
                next[idx].qty = q;
                setCart(next);
              }}
              onRemoveItem={(idx: number) => {
                const next = [...cart];
                next.splice(idx, 1);
                setCart(next);
              }}
              onClear={() => setCart([])}
              onEditPrice={(item) => {
                const matchedProduct = products.find(
                  (p) =>
                    p.id === item.product_id ||
                    p.id === item.id ||
                    (item.barcode && p.sku === item.barcode)
                );
                setEditingPriceItem({
                  ...item,
                  product_id: item.product_id || matchedProduct?.id || item.id,
                  sku: item.sku || item.barcode || matchedProduct?.sku,
                  buy_price: item.buy_price ?? matchedProduct?.buy_price,
                });
              }}
            />
          </section>
          
          <SummaryPanel 
            cart={cart}
            members={members}
            selectedMember={selectedMember}
            onRefreshMembers={() => void loadActivePosMembers({ forceRefresh: true, showFeedback: true })}
            isRefreshingMembers={isRefreshingMembers}
            memberDiscountPercentage={memberDiscountPercentage}
            selectedPaymentType={initialPaymentMethod}
            onPaymentTypeChange={setInitialPaymentMethod}
            onSelectMember={(member: any) => {
              setSelectedMember(member);
              if (!member) {
                setInitialPaymentMethod('Tunai');
              }
            }}
            memberFinancials={memberFinancials}
            isLoadingFinancials={isLoadingFinancials}
            defaultMemberMode={true}
            isShiftActive={!!activeShift}
            onPay={(method: string) => { 
              if (!activeShift) {
                showToast('Harap buka shift kasir terlebih dahulu.', 'warning');
                setModals(m => ({ ...m, bukaKasir: true }));
                return;
              }
              if(cart.length>0) {
                const effectiveMethod = !selectedMember ? 'Tunai' : method;
                setInitialPaymentMethod(effectiveMethod);
                setOverduePromptDetails(null);
                setModals(m => ({...m, splitPayment: true}));
              } 
            }}
            onHold={handleHoldTransaction}
            onReset={() => {
              setCart([]);
              setInitialPaymentMethod('Tunai');
            }}
            parkedCount={parkedCount}
            onOpenParked={() => setModals(m => ({...m, parked: true}))}
          />
        </div>
      </main>

      <QuantityModal 
        isOpen={modals.qty}
        item={activeItemForQty}
        mode={qtyModalMode}
        onClose={() => {
          setModals(m => ({...m, qty: false}));
          setTimeout(() => searchInputRef.current?.focus(), 100);
        }}
        onConfirm={handleConfirmQty}
      />
      
      <CameraScannerModal 
        isOpen={modals.camera}
        onClose={() => setModals(m => ({...m, camera: false}))}
        onScanSuccess={(text: string) => {
          setModals(m => ({...m, camera: false}));
          const product = products.find(p => p.sku === text);
          if (product) {
            handleSelectProduct({
              barcode: product.sku,
              sku: product.sku,
              name: product.name,
              unit: product.unit,
              price: product.sell_price,
              buy_price: product.buy_price,
              stock: product.stock,
              id: product.id,
            });
          } else {
            showToast('Produk tidak ditemukan dalam katalog!', 'warning');
          }
        }}
      />
      
      <SplitPaymentModal 
        isOpen={modals.splitPayment}
        onClose={() => {
          setOverduePromptDetails(null);
          setModals(m => ({...m, splitPayment: false}));
        }}
        cart={cart}
        total={total}
        memberId={selectedMember?.id || null}
        selectedMember={selectedMember}
        initialMethod={!selectedMember ? 'Tunai' : initialPaymentMethod}
        primaryMode={resolvedPrimaryMode}
        initialFinancials={!selectedMember ? null : memberFinancials}
        currentUserRole={currentUserRole}
        overdueServerError={overduePromptDetails}
        isSubmitting={isSubmittingCheckout}
        onClearOverdueServerError={() => setOverduePromptDetails(null)}
        onConfirm={handleCheckoutConfirm}
      />
      
      <ReceiptModal 
        isOpen={modals.receipt}
        cart={cart}
        subtotal={subtotal}
        discount={discount}
        total={total}
        payment={lastPayment}
        saleNumber={lastSaleNumber}
        memberName={selectedMember ? `${selectedMember.nama} (${selectedMember.nrp})` : undefined}
        memberSatker={selectedMember?.satker}
        cashierName={activeShift?.cashier_name || currentCashier?.nama || 'Kasir POS'}
        profile={koperasiProfile}
        discountPercentage={memberDiscountPercentage}
        printerConfig={printerConfig}
        onClose={() => {
          setModals(m => ({...m, receipt: false}));
          setCart([]);
          setLastPayment(null);
          setLastSaleNumber(null);
          setTimeout(() => searchInputRef.current?.focus(), 100);
        }}
      />

      <PrinterSettingsModal
        isOpen={modals.printer}
        onClose={() => {
          setModals(m => ({ ...m, printer: false }));
          setTimeout(() => searchInputRef.current?.focus(), 100);
        }}
        userId={effectivePrinterUserId}
        cashierName={
          activeShift?.cashier_name ||
          currentCashier?.nama ||
          auth?.user?.full_name ||
          'Kasir POS'
        }
        config={printerConfig}
        onSave={(nextConfig) => setPrinterConfig(nextConfig)}
        koperasiProfile={koperasiProfile}
      />

      <ParkedTransactionsModal
        isOpen={modals.parked}
        onClose={() => {
          setModals(m => ({...m, parked: false}));
          refreshParkedCount();
          void loadProductCatalog({ forceDeltaCheck: true });
          setTimeout(() => searchInputRef.current?.focus(), 100);
        }}
        onReload={handleReloadParked}
      />

      {/* Modal Buka Kasir Baru */}
      <BukaKasirModal
        isOpen={modals.bukaKasir}
        cashierId={currentCashier?.id}
        cashierName={currentCashier?.nama || 'Kasir POS'}
        userRole={currentCashier?.role}
        isAdmin={currentCashier?.role === 'admin'}
        canCancel={activeShift !== null}
        onClose={() => setModals(m => ({ ...m, bukaKasir: false }))}
        onSuccess={(shift) => {
          setActiveShift(shift);
          setModals(m => ({ ...m, bukaKasir: false }));
          if (canAccessOpname) {
            loadOperatorOpnameTasks(shift.cashier_id || currentCashier?.id);
          }
          setTimeout(() => searchInputRef.current?.focus(), 150);
        }}
      />

      {/* Modal Tutup Kasir & Rekonsiliasi Z-Report */}
      <TutupKasirModal
        isOpen={modals.tutupKasir}
        shift={activeShift}
        onClose={() => setModals(m => ({ ...m, tutupKasir: false }))}
        onSuccess={(_closedShift) => {
          setActiveShift(null);
          setCart([]);
          setModals(m => ({ ...m, tutupKasir: false, bukaKasir: true }));
        }}
      />

      {/* Modal Edit Harga Jual Langsung dari Kasir */}
      <EditItemPriceModal
        isOpen={!!editingPriceItem}
        item={editingPriceItem}
        currentUserId={currentCashier?.id}
        onClose={() => {
          setEditingPriceItem(null);
          setTimeout(() => searchInputRef.current?.focus(), 100);
        }}
        onSuccess={(productId, newPrice) => {
          const targetBarcode = editingPriceItem?.barcode;
          const resolvedId =
            products.find(
              (p) => p.id === productId || (targetBarcode && p.sku === targetBarcode)
            )?.id || productId;
          setCart((prev) =>
            prev.map((cartItem) =>
              cartItem.id === productId ||
              cartItem.product_id === productId ||
              (targetBarcode && cartItem.barcode === targetBarcode)
                ? { ...cartItem, price: newPrice }
                : cartItem
            )
          );
          setProducts((prev) => applyCatalogPriceUpdate(prev, productId, newPrice, targetBarcode));
          void patchCachedProductRows<Produk>([{ id: resolvedId, sell_price: newPrice }]);
        }}
      />
      {/* Modal Tambah Barang Cepat dari Kasir (0 extra D1 read) */}
      <QuickAddProductModal
        isOpen={modals.quickAdd}
        initialQuery={quickAddInitialQuery}
        categories={availableCategories}
        onClose={() => {
          setModals(m => ({ ...m, quickAdd: false }));
          setTimeout(() => searchInputRef.current?.focus(), 100);
        }}
        onCreated={(createdProduct, qtyToCart) => {
          // IndexedDB 'products' sudah di-patch 1x oleh quickCreateProduct / reuse handler.
          setProducts((prev) =>
            applyQuickAddProductToCatalog(prev, createdProduct, { activeInStockOnly: true })
          );

          setCart((prev) => {
            const existingIdx = prev.findIndex(
              (item) => item.id === createdProduct.id || item.barcode === createdProduct.sku
            );
            if (existingIdx >= 0) {
              const next = [...prev];
              next[existingIdx] = {
                ...next[existingIdx],
                qty: next[existingIdx].qty + qtyToCart,
              };
              return next;
            }
            return [
              ...prev,
              {
                id: createdProduct.id,
                product_id: createdProduct.id,
                barcode: createdProduct.sku,
                sku: createdProduct.sku,
                name: createdProduct.name,
                unit: createdProduct.unit || 'buah',
                price: createdProduct.sell_price,
                buy_price: createdProduct.buy_price,
                stock: createdProduct.stock,
                qty: qtyToCart,
              },
            ];
          });

          setModals(m => ({ ...m, quickAdd: false }));
          setQuickAddInitialQuery('');
          showToast(
            `${createdProduct.name} (${createdProduct.sku}) ditambahkan ke inventori & keranjang.`,
            'success'
          );
          setTimeout(() => searchInputRef.current?.focus(), 100);
        }}
      />

      {/* Drawer Tugas Cek Fisik Harian (Blind Count) */}
      {canAccessOpname && (
        <OperatorOpnameDrawer
          isOpen={modals.opname}
          onClose={() => {
            setModals(m => ({ ...m, opname: false }));
            setTimeout(() => searchInputRef.current?.focus(), 100);
          }}
          tasks={opnameTasks}
          operatorName={activeShift?.cashier_name || currentCashier?.nama || 'Operator'}
          isLoading={isLoadingOpname}
          onRefresh={() => loadOperatorOpnameTasks(activeShift?.cashier_id || currentCashier?.id)}
          onSubmitCount={async (taskId, qty, notes) => {
            try {
              await submitOperatorBlindCount(taskId, qty, notes);
              showToast('Angka pengamatan fisik berhasil disimpan (snapshot stok dikunci).', 'success');
              await loadOperatorOpnameTasks(activeShift?.cashier_id || currentCashier?.id);
            } catch (err: any) {
              showToast(err?.message || 'Gagal menyimpan hitungan fisik', 'error');
            }
          }}
          onSubmitRecount={async (taskId, qty, notes) => {
            try {
              await submitRecountObservation(taskId, qty, activeShift?.cashier_id || currentCashier?.id, notes);
              showToast('Hasil pemeriksaan ulang (Re-Count) berhasil dikirim ke Admin.', 'success');
              await loadOperatorOpnameTasks(activeShift?.cashier_id || currentCashier?.id);
            } catch (err: any) {
              showToast(err?.message || 'Gagal menyimpan hasil re-count', 'error');
            }
          }}
        />
      )}
    </div>
  );
}
