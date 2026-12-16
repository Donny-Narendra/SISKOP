import { apiFetch } from '../lib/apiClient';
import {
  loadSyncedMasterData,
  invalidateMasterCache,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import { normalizeSatker } from '../utils/memberMigrationParser';
import { generateNextCompactRegister } from '../utils/receiptGenerator';

// ==========================================
// Domain Re-exports (Backward-Compatibility Facade)
// ==========================================
export * from './memberService';
export * from './purchaseInvoiceService';
export * from './depositManagementService';
export {
  getSyncedMemberDeposits,
  getRealtimeMemberDeposits,
  parseMonthlySummary,
  parseYearlySummary,
  type DepositUsageMode,
  type DepositMonthlySummaryBucket,
  type DepositYearlySummaryBucket,
} from './depositManagementService';
export * from './setoranService';
export * from './savingsBillingService';
import {
  adjustStock,
  bulkSetAllProductStock,
  createProduct,
  createStockMovement,
  deleteProduct,
  loadSyncedProductsCatalog,
  updateProduct,
  updateProductSellPriceFromPos,
  type CreateStockMovementPayload,
  type ProductDeltaSyncOptions,
  type StockMovementResult,
} from './productService';
export {
  adjustStock,
  bulkSetAllProductStock,
  createProduct,
  createStockMovement,
  deleteProduct,
  loadSyncedProductsCatalog,
  updateProduct,
  updateProductSellPriceFromPos,
  type CreateStockMovementPayload,
  type ProductDeltaSyncOptions,
  type StockMovementResult,
};
export {
  syncInitialLoanBalances,
  bulkImportLoanTypes,
  type InitialLoansSyncResult,
  type BulkImportLoanTypeItem,
  type BulkImportLoanTypesResult,
} from './loanService';
export {
  exportMemberTemplate,
  parseMemberUpload,
  executeMigration,
  type MemberParseResult,
  type MigrationRowData,
} from './memberExcelService';

// Dashboard & Purchase Service Re-exports
export {
  getDashboardStats,
  fetchDashboardMetrics,
  type DashboardStats
} from './dashboardService';

export {
  updatePurchaseInvoice,
  getPurchaseAuditLogs,
  type PurchaseAuditLog,
  type PurchaseItemPayload,
  type UpdatePurchasePayload,
  type UpdatePurchaseResult,
  type MockProductStock,
  type MockPurchaseRecord,
  setMockProducts,
  getMockProducts,
  setMockPurchases,
  getMockPurchases,
  setMockAuditLogs,
  getMockAuditLogs,
  resetPurchaseServiceMockState
} from './purchaseService';

// ==========================================
// Batch Satker Update Domain
// ==========================================
export interface BatchSatkerUpdateItem {
  id?: string;
  nrp?: string;
  satker: string | null;
}

export interface BatchSatkerUpdateResult {
  updatedCount: number;
  errors: string[];
}

const SATKER_CHUNK_SIZE = 250;

/**
 * Memperbarui kolom `satker` pada `public.anggota` secara massal dengan pengelompokan
 * per nilai satker unik dan chunking 250 record per request.
 * Tidak menyentuh kolom profil, status keanggotaan, maupun saldo simpanan/pinjaman.
 */
export async function batchUpdateMemberSatker(
  updates: BatchSatkerUpdateItem[],
  onProgress?: (processed: number, total: number) => void
): Promise<BatchSatkerUpdateResult> {
  if (!Array.isArray(updates) || updates.length === 0) {
    return { updatedCount: 0, errors: [] };
  }

  // Deduplikasi berdasarkan id (prioritas) atau nrp yang sudah di-trim; penulisan terakhir menang
  const deduped = new Map<string, { id?: string; nrp?: string; satker: string | null }>();
  for (const item of updates) {
    const cleanId = item?.id ? String(item.id).trim() : '';
    const cleanNrp = item?.nrp ? String(item.nrp).trim() : '';
    if (!cleanId && !cleanNrp) continue;

    const dedupeKey = cleanId ? `id:${cleanId}` : `nrp:${cleanNrp}`;
    deduped.set(dedupeKey, {
      id: cleanId || undefined,
      nrp: cleanNrp || undefined,
      satker: normalizeSatker(item.satker),
    });
  }

  const uniqueItems = Array.from(deduped.values());
  if (uniqueItems.length === 0) {
    return { updatedCount: 0, errors: [] };
  }

  const total = uniqueItems.length;
  let processed = 0;
  let updatedCount = 0;
  const errors: string[] = [];

  for (let i = 0; i < uniqueItems.length; i += SATKER_CHUNK_SIZE) {
    const chunk = uniqueItems.slice(i, i + SATKER_CHUNK_SIZE);
    try {
      const res = await apiFetch<{
        success?: boolean;
        updatedCount?: number;
        errors?: string[];
      }>('/api/members/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_satker',
          items: chunk,
        }),
      });
      updatedCount += Number(res?.updatedCount ?? 0);
      if (Array.isArray(res?.errors) && res.errors.length > 0) {
        errors.push(...res.errors);
      }
    } catch (err: any) {
      errors.push(
        `Gagal memperbarui satker (${chunk.length} data): ${err?.message || 'Kesalahan server'}`
      );
    }

    processed += chunk.length;
    onProgress?.(Math.min(processed, total), total);
  }

  if (updatedCount > 0 || (processed > 0 && errors.length === 0)) {
    await invalidateMasterCache('anggota');
  }

  return { updatedCount, errors };
}

// ==========================================
// Pengelola Domain
// ==========================================
export interface Pengelola {
  id: string;
  nama: string;
  email?: string | null;
  role: 'admin' | 'operator';
  created_at?: string;
  is_active?: boolean;
  can_access_pos?: boolean;
  can_access_opname?: boolean;
  opname_only_login?: boolean;
  deactivated_at?: string | null;
  deactivation_reason?: string | null;
  [key: string]: any;
}

function mapApiUserToPengelola(u: any): Pengelola {
  const nama = String(u?.nama ?? u?.full_name ?? u?.email ?? '').trim();
  return {
    ...u,
    id: String(u?.id ?? ''),
    nama,
    full_name: String(u?.full_name ?? nama),
    email: u?.email ?? null,
    role: u?.role === 'admin' ? 'admin' : 'operator',
    is_active: u?.is_active !== undefined ? Boolean(u.is_active) : true,
    can_access_pos: u?.can_access_pos !== undefined ? Boolean(u.can_access_pos) : true,
    can_access_opname: u?.can_access_opname !== undefined ? Boolean(u.can_access_opname) : true,
    opname_only_login: Boolean(u?.opname_only_login ?? u?.opname_only),
    created_at: u?.created_at,
  };
}

/**
 * Fetch list of pengelola (staff/admin) with optional pagination
 */
export async function getPengelolaList(limit: number = 50, offset: number = 0) {
  const res = await apiFetch<{ users?: any[] }>('/api/manage-users', {
    method: 'GET',
  });
  const mapped = (Array.isArray(res?.users) ? res.users : [])
    .map(mapApiUserToPengelola)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.floor(limit));
  return {
    data: mapped.slice(safeOffset, safeOffset + safeLimit),
    count: mapped.length,
  };
}

/**
 * Fetch user restrictions (dynamic roles limit)
 */
export async function getUserRestrictions(userId: string) {
  if (!userId) return [];
  const res = await apiFetch<{ users?: any[] }>('/api/manage-users', {
    method: 'GET',
  });
  const user = (Array.isArray(res?.users) ? res.users : []).find((u) => u?.id === userId);
  const restrictions = Array.isArray(user?.restrictions) ? user.restrictions : [];
  return restrictions.map((featureKey: string) => ({
    user_id: userId,
    feature_key: featureKey,
    is_allowed: false,
  }));
}

/**
 * Insert a new pengelola
 */
export async function insertPengelola(pengelolaData: Omit<Pengelola, 'id'>) {
  if (!pengelolaData.nama || !pengelolaData.role) {
    throw new Error('Validation failed: nama and role are required.');
  }

  const res = await apiFetch<{ success?: boolean; user?: any }>('/api/manage-users', {
    method: 'POST',
    body: JSON.stringify({
      ...pengelolaData,
      full_name: pengelolaData.full_name || pengelolaData.nama,
      nama: pengelolaData.nama,
    }),
  });

  return mapApiUserToPengelola(res?.user ?? pengelolaData);
}

/**
 * Update an existing pengelola
 */
export async function updatePengelola(id: string, updates: Partial<Omit<Pengelola, 'id'>>) {
  if (!id) {
    throw new Error('Validation failed: id is required for update.');
  }

  const payload: Record<string, unknown> = {
    userId: id,
    ...updates,
  };
  if (updates.nama !== undefined && updates.full_name === undefined) {
    payload.full_name = updates.nama;
  }
  if (updates.full_name !== undefined && updates.nama === undefined) {
    payload.nama = updates.full_name;
  }

  const res = await apiFetch<{ success?: boolean; user?: any }>('/api/manage-users', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });

  return mapApiUserToPengelola(res?.user ?? { id, ...updates });
}

// ==========================================
// POS / Kasir Transaction
// ==========================================
/**
 * Save a new transaction
 */
export async function saveTransaction(items: any[], total: number, payment: number) {
  const res = await apiFetch<{
    success: boolean;
    sale_id?: string;
    sale_number?: string;
    change?: number;
  }>('/api/pos/checkout', {
    method: 'POST',
    body: JSON.stringify({
      subtotal: total,
      discount: 0,
      total_amount: total,
      paid_cash: payment,
      paid_deposit: 0,
      paid_credit: 0,
      payment_scheme: 'cash',
      items: (items || []).map((item) => ({
        product_id: item.id ?? item.product_id,
        product_name: item.name || item.product_name || 'Produk',
        qty: item.qty ?? item.quantity ?? 1,
        price: item.price ?? item.unit_price ?? 0,
      })),
    }),
  });

  return {
    id: res.sale_id || 'tx-d1',
    total,
    payment,
    change: res.change ?? Math.max(0, payment - total),
  };
}

// ==========================================
// Master Produk & Kategori
// ==========================================
export interface ProductCategory {
  id: string;
  name: string;
  description?: string | null;
  product_count?: number;
}

export async function getProductCategories(): Promise<ProductCategory[]> {
  const res = await apiFetch<{ categories?: ProductCategory[] }>('/api/products/categories', {
    method: 'GET',
  });
  return res.categories ?? [];
}

export async function addProductCategory(name: string): Promise<ProductCategory> {
  const res = await apiFetch<{ category: ProductCategory }>('/api/products/categories', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  await invalidateMasterCache('products');
  return res.category;
}

export async function updateProductCategory(id: string, name: string): Promise<ProductCategory> {
  const res = await apiFetch<{ category: ProductCategory }>('/api/products/categories', {
    method: 'PUT',
    body: JSON.stringify({ id, name }),
  });
  await invalidateMasterCache('products');
  return res.category;
}

export async function deleteProductCategory(id: string): Promise<void> {
  await apiFetch(`/api/products/categories?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await invalidateMasterCache('products');
}

export interface Produk {
  id: string;
  sku: string;
  name: string;
  category_id?: string | null;
  category_name?: string | null;
  product_categories?: { id: string; name: string | null } | null;
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export async function getProduk(): Promise<Produk[]> {
  const res = await apiFetch<{ products?: Produk[] }>('/api/products', {
    method: 'GET',
  });
  return (res.products ?? []).map((p) => ({
    ...p,
    buy_price: Number(p.buy_price ?? 0),
    sell_price: Number(p.sell_price ?? 0),
    stock: Number(p.stock ?? 0),
    min_stock_alert: Number(p.min_stock_alert ?? 5),
    is_active: Boolean(p.is_active),
  }));
}

export async function addProduk(produk: Omit<Produk, 'id' | 'created_at' | 'updated_at'>): Promise<Produk> {
  const { product } = await createProduct(produk);
  return product;
}

export async function updateProduk(id: string, updates: Partial<Omit<Produk, 'id' | 'created_at' | 'updated_at'>>): Promise<Produk> {
  const { product } = await updateProduct(id, updates);
  return product;
}

export async function deleteProduk(id: string): Promise<void> {
  await deleteProduct(id);
}

// ==========================================
// Loans Legacy & Commitments
// ==========================================
export type FinancingScheme = 'CASH_ZERO_INTEREST' | 'GOODS_MARKUP';

export interface LoanType {
  id: string;
  code: string;
  name: string;
  max_duration_months: number;
  is_active: boolean;
  financing_scheme?: FinancingScheme;
  default_markup_percent?: number;
  interest_rate?: number;
}

export interface Loan {
  id: string;
  loan_number: string;
  member_id: string;
  loan_type_id: string;
  principal_amount: number;
  agreed_tenor_months: number;
  planned_installment_amount: number;
  status: 'draft' | 'approved' | 'active' | 'paid_off' | 'defaulted' | 'completed' | 'rejected';
  created_at?: string;
}

export interface LoanInstallment {
  id: string;
  loan_id: string;
  amount: number;
  payment_date: string;
  for_month?: number | null;
  for_year?: number | null;
  notes?: string;
  created_at?: string;
}

export interface MonthlyLoanCommitment {
  loan_id: string;
  member_id: string;
  commitment_amount: number;
  for_month: number | null;
  for_year: number | null;
  total_paid: number;
  remaining_balance: number;
  status: 'lunas' | 'belum_lunas';
}

/**
 * Mengajukan pinjaman baru (0% bunga)
 */
export async function ajukanPinjaman(data: Omit<Loan, 'id' | 'created_at' | 'status' | 'loan_number'>) {
  const loanNumber = await generateNextCompactRegister({
    table: 'loans',
    column: 'loan_number',
    prefix: 'LN',
  });

  const res = await apiFetch<{ success?: boolean; loan: Loan }>('/api/loans', {
    method: 'POST',
    body: JSON.stringify({
      ...data,
      loan_number: loanNumber,
    }),
  });

  return res.loan;
}

/**
 * Mengambil daftar pinjaman dengan status pending
 */
export async function getPendingPinjaman() {
  const res = await apiFetch<{ loans?: any[] }>('/api/loans?status=PENDING', {
    method: 'GET',
  });
  return Array.isArray(res?.loans) ? res.loans : [];
}

/**
 * Update status pinjaman (approved / rejected)
 */
export async function updateStatusPinjaman(id: string, status: 'approved' | 'rejected') {
  const actionSegment = status === 'approved' ? 'approve' : 'reject';
  const res = await apiFetch<{ success?: boolean; loan: Loan }>(
    `/api/loans/${encodeURIComponent(id)}/${actionSegment}`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
  return res.loan;
}

/**
 * Mengambil detail pinjaman beserta anggotanya
 */
export async function getPinjamanById(id: string) {
  const res = await apiFetch<{ loan: any }>(`/api/loans/${encodeURIComponent(id)}`, {
    method: 'GET',
  });
  return res.loan;
}

export async function getLoanTypes(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}): Promise<LoanType[]> {
  const syncRes = await loadSyncedMasterData<LoanType[]>({
    tableName: 'loan_types',
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
    fetcher: async () => {
      const res = await apiFetch<{ products?: LoanType[]; loan_types?: LoanType[] }>(
        '/api/loans/products',
        { method: 'GET' }
      );
      return Array.isArray(res?.loan_types)
        ? res.loan_types
        : Array.isArray(res?.products)
          ? res.products
          : [];
    },
  });
  options?.onSyncMeta?.({
    version: syncRes.version,
    source: syncRes.source,
    syncedAt: syncRes.syncedAt,
  });
  return syncRes.data
    .map((lt) => ({
      ...lt,
      max_duration_months: Number(lt.max_duration_months ?? 24),
      default_markup_percent: Number(lt.default_markup_percent ?? 0),
      is_active: Boolean(lt.is_active),
    }))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'id'));
}

export async function addLoanType(loanType: Omit<LoanType, 'id'>): Promise<LoanType> {
  const res = await apiFetch<{ product?: LoanType; loan_type?: LoanType }>(
    '/api/loans/products',
    {
      method: 'POST',
      body: JSON.stringify(loanType),
    }
  );
  await invalidateMasterCache('loan_types');
  return (res.loan_type ?? res.product) as LoanType;
}

export async function updateLoanType(id: string, updates: Partial<Omit<LoanType, 'id'>>): Promise<LoanType> {
  const res = await apiFetch<{ product?: LoanType; loan_type?: LoanType }>(
    '/api/loans/products',
    {
      method: 'PUT',
      body: JSON.stringify({ id, ...updates }),
    }
  );
  await invalidateMasterCache('loan_types');
  return (res.loan_type ?? res.product) as LoanType;
}

export async function deleteLoanType(id: string, soft: boolean = false): Promise<void> {
  const qs = new URLSearchParams({ id });
  if (soft) qs.set('soft', 'true');
  await apiFetch(`/api/loans/products?${qs.toString()}`, {
    method: 'DELETE',
  });
  await invalidateMasterCache('loan_types');
}

export async function getLoans(memberId: string): Promise<Loan[]> {
  const res = await apiFetch<{ loans?: Loan[] }>(
    `/api/loans?member_id=${encodeURIComponent(memberId)}`,
    { method: 'GET' }
  );
  return Array.isArray(res?.loans) ? res.loans : [];
}

export async function addLoanInstallment(installment: Omit<LoanInstallment, 'id' | 'created_at'>): Promise<LoanInstallment> {
  const res = await apiFetch<{
    success?: boolean;
    repaymentId?: string;
    repayments?: Array<{ id?: string }>;
  }>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify({
      action: 'pay',
      loan_id: installment.loan_id,
      amount_paid: installment.amount,
      effective_date: installment.payment_date?.slice(0, 10),
      notes: installment.notes,
    }),
  });

  return {
    id: res?.repaymentId || res?.repayments?.[0]?.id || `repay-${Date.now()}`,
    loan_id: installment.loan_id,
    amount: installment.amount,
    payment_date: installment.payment_date,
    for_month: installment.for_month ?? null,
    for_year: installment.for_year ?? null,
    notes: installment.notes,
    created_at: new Date().toISOString(),
  };
}

export async function getMonthlyLoanCommitments(options?: { memberId?: string, loanId?: string }): Promise<MonthlyLoanCommitment[]> {
  const url = options?.memberId
    ? `/api/loans?status=ACTIVE&member_id=${encodeURIComponent(options.memberId)}`
    : '/api/loans?status=ACTIVE';

  const res = await apiFetch<{ loans?: any[] }>(url, { method: 'GET' });
  let loans = Array.isArray(res?.loans) ? res.loans : [];
  if (options?.loanId) {
    loans = loans.filter((l) => l.id === options.loanId);
  }

  return loans.map((l) => {
    const totalPrincipal = Number(l.principal_amount ?? l.amount ?? 0);
    const remaining = Number(l.sisa_pinjaman ?? totalPrincipal);
    const totalPaid = Math.max(0, totalPrincipal - remaining);
    const refDate = String(l.transaction_date || l.start_date || '');
    const ymMatch = refDate.match(/^(\d{4})-(\d{2})/);
    return {
      loan_id: l.id,
      member_id: l.member_id,
      commitment_amount: Number(l.monthly_target ?? l.planned_installment_amount ?? 0),
      for_month: ymMatch ? Number(ymMatch[2]) : null,
      for_year: ymMatch ? Number(ymMatch[1]) : null,
      total_paid: totalPaid,
      remaining_balance: remaining,
      status: remaining <= 0 ? 'lunas' : 'belum_lunas',
    };
  });
}

// ==========================================
// Commitment Stats
// ==========================================
export interface CommitmentStats {
  deposit: {
    lunas: number;
    belum_lunas: number;
  };
  loan: {
    lunas: number;
    belum_lunas: number;
    active_loans: number;
  };
}

export async function getCommitmentStats(month: number, year: number): Promise<CommitmentStats> {
  const emptyStats: CommitmentStats = {
    deposit: { lunas: 0, belum_lunas: 0 },
    loan: { lunas: 0, belum_lunas: 0, active_loans: 0 },
  };

  try {
    const res = await apiFetch<{ commitmentStats?: CommitmentStats }>(
      '/api/dashboard?year=' +
        encodeURIComponent(String(year)) +
        '&month=' +
        encodeURIComponent(String(month))
    );
    if (!res?.commitmentStats) {
      return emptyStats;
    }
    return {
      deposit: {
        lunas: Number(res.commitmentStats.deposit?.lunas ?? 0),
        belum_lunas: Number(res.commitmentStats.deposit?.belum_lunas ?? 0),
      },
      loan: {
        lunas: Number(res.commitmentStats.loan?.lunas ?? 0),
        belum_lunas: Number(res.commitmentStats.loan?.belum_lunas ?? 0),
        active_loans: Number(res.commitmentStats.loan?.active_loans ?? 0),
      },
    };
  } catch (err) {
    console.warn('Error fetching commitment stats:', err);
    return emptyStats;
  }
}
