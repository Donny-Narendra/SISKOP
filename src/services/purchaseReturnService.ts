import { apiFetch } from '../lib/apiClient';
import { markDataOrigin, peekDataOrigin } from '../utils/dataOrigin';
import {
  invalidateMasterCache,
  loadSyncedMasterData,
  loadSyncedPurchaseReturns,
  patchCachedProductRows,
  patchCachedPurchaseReturnRows,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import {
  generateNextCompactRegister,
  getNextCompactRegister,
  resolveValidDate,
} from '../utils/receiptGenerator';

export interface PurchaseReturnSyncOptions {
  forceRefresh?: boolean;
  forceFullRefresh?: boolean;
  forceDeltaCheck?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}

export interface SupplierSyncOptions {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}

interface ApiErrorLike extends Error {
  status: number;
  data?: unknown;
}

export const isValidUUID = (str: unknown): str is string =>
  typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

export interface Supplier {
  id: string;
  name: string;
  phone?: string;
  address?: string;
  created_at?: string;
}

export type PurchaseReturnType = 'BARANG_RUSAK' | 'PIUTANG_PENGGANTIAN';
export type ClaimStatus = 'MENUNGGU_PENGGANTIAN' | 'SELESAI_DIGANTI' | 'HAPUS_BUKU';

export interface PurchaseReturnItem {
  id: string;
  return_id?: string;
  product_id: string;
  product_name?: string;
  sku?: string;
  qty: number;
  cost_per_unit: number;
  subtotal: number;
  reason?: string;
  created_at?: string;
}

export interface PurchaseReturn {
  id: string;
  return_number: string;
  return_date: string;
  supplier_id?: string;
  supplier_name: string;
  original_invoice_number?: string;
  return_type: PurchaseReturnType;
  claim_status: ClaimStatus;
  total_amount: number;
  replacement_received_at?: string | null;
  notes?: string | null;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  items?: PurchaseReturnItem[];
}

export interface CreatePurchaseReturnPayload {
  return_number?: string;
  return_date: string;
  supplier_id?: string;
  supplier_name: string;
  original_invoice_number?: string;
  return_type: PurchaseReturnType;
  notes?: string;
  items: {
    product_id: string;
    product_name?: string;
    sku?: string;
    qty: number;
    cost_per_unit: number;
    reason?: string;
  }[];
}

export interface CompleteReturnClaimResult {
  success: boolean;
  return_id: string;
  claim_status: ClaimStatus;
  items_restocked: number;
  total_restocked_qty: number;
  audit_log_id?: string;
  completed_at: string;
  [key: string]: any;
}

export interface MockReturnProduct {
  id: string;
  name: string;
  sku?: string;
  stock: number;
  buy_price?: number;
}

// In-memory mock states for offline fallback & isolated unit tests
let mockSuppliers: Supplier[] = [
  { id: 'sup-1', name: 'PT Indofood Sukses Makmur', phone: '021-5551234', address: 'Kawasan Industri Pulogadung, Jakarta' },
  { id: 'sup-2', name: 'Wings Food Distributor', phone: '031-8884321', address: 'Jl. Rungkut Industri, Surabaya' },
  { id: 'sup-3', name: 'CV Berkah Tani Mandiri', phone: '081234567890', address: 'Jl. Raya Lembang No. 45, Bandung' },
];

let mockProducts: MockReturnProduct[] = [
  { id: 'prod-1', name: 'Beras Premium 5kg', sku: 'BRS-01', stock: 20, buy_price: 70000 },
  { id: 'prod-2', name: 'Minyak Goreng 2L', sku: 'MYK-02', stock: 15, buy_price: 30000 },
  { id: 'prod-3', name: 'Gula Pasir 1kg', sku: 'GLA-03', stock: 5, buy_price: 12000 },
];

let mockReturns: PurchaseReturn[] = [];
let mockReturnItems: PurchaseReturnItem[] = [];
let mockAuditLogs: any[] = [];

export function setMockSuppliers(suppliers: Supplier[]) {
  mockSuppliers = suppliers.map((s) => ({ ...s }));
}

export function getMockSuppliers(): Supplier[] {
  return mockSuppliers.map((s) => ({ ...s }));
}

export function setMockReturnProducts(products: MockReturnProduct[]) {
  mockProducts = products.map((p) => ({ ...p }));
}

export function getMockReturnProducts(): MockReturnProduct[] {
  return mockProducts.map((p) => ({ ...p }));
}

export function setMockReturns(returns: PurchaseReturn[]) {
  mockReturns = returns.map((r) => ({
    ...r,
    items: r.items ? r.items.map((it) => ({ ...it })) : undefined,
  }));
}

export function getMockReturns(): PurchaseReturn[] {
  return mockReturns.map((r) => ({
    ...r,
    items: r.items ? r.items.map((it) => ({ ...it })) : undefined,
  }));
}

export function setMockReturnItems(items: PurchaseReturnItem[]) {
  mockReturnItems = items.map((it) => ({ ...it }));
}

export function getMockReturnItems(): PurchaseReturnItem[] {
  return mockReturnItems.map((it) => ({ ...it }));
}

export function getMockReturnAuditLogs(): any[] {
  return mockAuditLogs.map((l) => ({ ...l }));
}

export function resetPurchaseReturnMockState() {
  mockSuppliers = [
    { id: 'sup-1', name: 'PT Indofood Sukses Makmur', phone: '021-5551234', address: 'Kawasan Industri Pulogadung, Jakarta' },
    { id: 'sup-2', name: 'Wings Food Distributor', phone: '031-8884321', address: 'Jl. Rungkut Industri, Surabaya' },
    { id: 'sup-3', name: 'CV Berkah Tani Mandiri', phone: '081234567890', address: 'Jl. Raya Lembang No. 45, Bandung' },
  ];
  mockProducts = [
    { id: 'prod-1', name: 'Beras Premium 5kg', sku: 'BRS-01', stock: 20, buy_price: 70000 },
    { id: 'prod-2', name: 'Minyak Goreng 2L', sku: 'MYK-02', stock: 15, buy_price: 30000 },
    { id: 'prod-3', name: 'Gula Pasir 1kg', sku: 'GLA-03', stock: 5, buy_price: 12000 },
  ];
  mockReturns = [];
  mockReturnItems = [];
  mockAuditLogs = [];
}

export function generateReturnNumber(dateStr?: string): string {
  const targetDate = resolveValidDate(dateStr);
  return getNextCompactRegister(
    'RB',
    mockReturns.map((r) => r.return_number),
    targetDate
  );
}

export async function generateNextReturnNumber(dateStr?: string): Promise<string> {
  return generateNextCompactRegister({
    table: 'purchase_returns',
    column: 'return_number',
    prefix: 'RB',
    date: dateStr,
    extraCodes: mockReturns.map((r) => r.return_number),
  });
}

function isApiError(e: unknown): e is ApiErrorLike {
  if (!e || typeof e !== 'object') return false;
  const rec = e as { name?: unknown; status?: unknown };
  return rec.name === 'ApiError' && typeof rec.status === 'number';
}

export function shouldFallback(e: any): boolean {
  if (!e) return false;
  if (isApiError(e)) {
    return false;
  }
  const code = String(e.code || '');
  const msg = String(e.message || '').toLowerCase();
  return (
    code === '42P01' || // undefined_table
    code === '42703' || // undefined_column
    code === '42883' || // undefined_function
    code === '42725' || // ambiguous_function
    code === '22P02' || // invalid_text_representation
    code === 'PGRST202' ||
    code === 'PGRST301' ||
    msg.includes('schema cache') ||
    msg.includes('fetch') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('not found') ||
    msg.includes('does not exist') ||
    msg.includes('could not find the function') ||
    msg.includes('could not choose the best candidate function') ||
    msg.includes('not unique') ||
    msg.includes('invalid input syntax for type uuid')
  );
}

function getMockReturnsWithItems(): PurchaseReturn[] {
  return mockReturns.map((ret) => {
    const items = mockReturnItems.filter((it) => it.return_id === ret.id);
    return {
      ...ret,
      items: items.map((it) => {
        const prod = mockProducts.find((p) => p.id === it.product_id);
        return {
          ...it,
          product_name: it.product_name || prod?.name,
          sku: it.sku || prod?.sku,
        };
      }),
    };
  });
}

function getMockReturnDetail(returnId: string): PurchaseReturn | null {
  const found = mockReturns.find((r) => r.id === returnId || r.return_number === returnId);
  if (!found) return null;
  const items = mockReturnItems.filter((it) => it.return_id === found.id);
  return {
    ...found,
    items: items.map((it) => {
      const prod = mockProducts.find((p) => p.id === it.product_id);
      return {
        ...it,
        product_name: it.product_name || prod?.name,
        sku: it.sku || prod?.sku,
      };
    }),
  };
}

function formatReturnRecord(data: any): PurchaseReturn {
  const existingOrigin = peekDataOrigin(data);
  const items = (data.items || []).map((it: any) => ({
    id: it.id,
    return_id: it.return_id,
    product_id: it.product_id,
    product_name: it.product?.name || it.product_name,
    sku: it.product?.sku || it.sku,
    qty: Number(it.qty) || 0,
    cost_per_unit: Number(it.cost_per_unit) || 0,
    subtotal: Number(it.subtotal) || 0,
    reason: it.reason || undefined,
    created_at: it.created_at,
  }));

  const formatted: PurchaseReturn = {
    id: data.id,
    return_number: data.return_number,
    return_date: data.return_date,
    supplier_id: data.supplier_id || undefined,
    supplier_name: data.supplier_name || 'Supplier Umum',
    original_invoice_number: data.original_invoice_number || undefined,
    return_type: data.return_type,
    claim_status: data.claim_status,
    total_amount: Number(data.total_amount) || 0,
    replacement_received_at: data.replacement_received_at || null,
    notes: data.notes || null,
    created_by: data.created_by || null,
    created_at: data.created_at,
    updated_at: data.updated_at,
    items,
  };

  if (existingOrigin) {
    markDataOrigin(formatted, existingOrigin, { deep: true });
  }

  return formatted;
}

/**
 * Mengambil daftar supplier aktif melalui IndexedDB sync cache (`suppliers`) atau fallback list default.
 */
export async function getSuppliers(options?: SupplierSyncOptions): Promise<Supplier[]> {
  try {
    const result = await loadSyncedMasterData<Supplier[]>({
      tableName: 'suppliers',
      forceRefresh: options?.forceRefresh,
      prefetchedVersions: options?.prefetchedVersions,
      fetcher: async () => {
        const res = await apiFetch<{ suppliers?: Supplier[] }>('/api/suppliers', {
          method: 'GET',
        });
        if (!res || !Array.isArray(res.suppliers)) {
          return [];
        }
        return res.suppliers;
      },
    });

    if (Array.isArray(result.data) && result.data.length > 0) {
      return result.data;
    }
    return getMockSuppliers();
  } catch (err: any) {
    if (shouldFallback(err)) {
      return getMockSuppliers();
    }
    throw err;
  }
}

/**
 * Mengambil seluruh riwayat faktur retur melalui IndexedDB delta sync (`purchase_returns`),
 * diurutkan dari yang terbaru (return_date DESC, created_at DESC).
 */
export async function getPurchaseReturns(
  options?: PurchaseReturnSyncOptions
): Promise<PurchaseReturn[]> {
  try {
    let hadInvalidFullPayload = false;

    const result = await loadSyncedPurchaseReturns<PurchaseReturn>({
      forceFullRefresh: options?.forceFullRefresh ?? options?.forceRefresh,
      forceDeltaCheck: options?.forceDeltaCheck,
      prefetchedVersions: options?.prefetchedVersions,
      fullFetcher: async () => {
        const res = await apiFetch<{ returns?: any[]; sync_version?: number }>(
          '/api/purchase-returns',
          { method: 'GET' }
        );
        if (!res || !Array.isArray(res.returns)) {
          hadInvalidFullPayload = true;
          return { items: [] };
        }
        const items = res.returns.map(formatReturnRecord);
        return {
          items,
          syncVersion: res.sync_version ?? null,
        };
      },
      deltaFetcher: async (updatedAfter: string) => {
        const res = await apiFetch<{
          returns?: any[];
          items?: any[];
          delta?: boolean;
          sync_version?: number | null;
          server_max_timestamp?: string | null;
          server_max_updated_at?: string | null;
        }>(`/api/purchase-returns?updated_after=${encodeURIComponent(updatedAfter)}`, {
          method: 'GET',
        });
        const rawItems = Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res?.returns)
            ? res.returns
            : [];
        return {
          items: rawItems.map(formatReturnRecord),
          delta: true,
          sync_version: res?.sync_version ?? null,
          server_max_updated_at:
            res?.server_max_updated_at ?? res?.server_max_timestamp ?? null,
        };
      },
    });

    if (hadInvalidFullPayload) {
      return getMockReturnsWithItems();
    }

    const outerOrigin =
      peekDataOrigin(result.data) ??
      (result.source === 'cache' ? 'INDEXEDDB_CACHE' : 'D1_LIVE');

    const finalData = Array.isArray(result.data)
      ? result.data.map(formatReturnRecord)
      : [];

    markDataOrigin(finalData, outerOrigin, { deep: false });
    return finalData;
  } catch (err: any) {
    if (shouldFallback(err)) {
      return getMockReturnsWithItems();
    }
    throw err;
  }
}

/**
 * Mengambil satu header retur lengkap beserta array items barangnya.
 */
export async function getPurchaseReturnDetail(returnId: string): Promise<PurchaseReturn | null> {
  if (!returnId || returnId.trim() === '') {
    return null;
  }

  try {
    const res = await apiFetch<{ data?: any; return?: any }>(
      `/api/purchase-returns/${encodeURIComponent(returnId.trim())}`,
      { method: 'GET' }
    );

    if (!res) {
      return getMockReturnDetail(returnId);
    }

    const record = res.data ?? res.return ?? ((res as any).id ? res : null);
    if (!record) {
      return null;
    }

    return formatReturnRecord(record);
  } catch (err: any) {
    if (isApiError(err) && err.status === 404) {
      return null;
    }
    if (shouldFallback(err)) {
      return getMockReturnDetail(returnId);
    }
    throw err;
  }
}

/**
 * Membuat faktur retur pembelian baru dengan validasi stok inventori,
 * pemotongan stok fisik pada produk, dan pencatatan audit log di D1.
 */
export async function createPurchaseReturn(
  payload: CreatePurchaseReturnPayload,
  userId?: string,
  userName?: string
): Promise<PurchaseReturn> {
  // 1. Validasi Input Payload
  if (!payload.supplier_name || payload.supplier_name.trim() === '') {
    throw new Error('Nama supplier harus diisi.');
  }

  if (!payload.return_date || payload.return_date.trim() === '') {
    throw new Error('Tanggal retur harus diisi.');
  }

  if (!payload.items || !Array.isArray(payload.items) || payload.items.length === 0) {
    throw new Error('Retur pembelian harus memiliki minimal satu item produk.');
  }

  for (const item of payload.items) {
    if (!item.product_id || item.product_id.trim() === '') {
      throw new Error('Setiap item retur harus memiliki ID produk.');
    }
    if (typeof item.qty !== 'number' || item.qty <= 0) {
      throw new Error('Kuantitas item retur harus lebih besar dari 0.');
    }
    if (typeof item.cost_per_unit !== 'number' || item.cost_per_unit < 0) {
      throw new Error('Biaya/harga beli per unit tidak boleh negatif.');
    }
  }

  const claimStatus: ClaimStatus =
    payload.return_type === 'BARANG_RUSAK' ? 'HAPUS_BUKU' : 'MENUNGGU_PENGGANTIAN';
  const currentReturnNumber =
    payload.return_number?.trim() || (await generateNextReturnNumber(payload.return_date));
  const totalAmount = payload.items.reduce(
    (sum, item) => sum + item.qty * item.cost_per_unit,
    0
  );
  const nowIso = new Date().toISOString();

  // 2. Kirim ke endpoint Cloudflare D1
  try {
    const res = await apiFetch<{
      success?: boolean;
      data?: any;
      purchase_return?: any;
      updated_products?: Array<{ id: string } & Record<string, unknown>>;
    }>('/api/purchase-returns', {
      method: 'POST',
      body: JSON.stringify({
        return_number: currentReturnNumber,
        return_date: payload.return_date,
        supplier_id: payload.supplier_id || undefined,
        supplier_name: payload.supplier_name.trim(),
        original_invoice_number: payload.original_invoice_number?.trim() || undefined,
        return_type: payload.return_type,
        notes: payload.notes?.trim() || undefined,
        items: payload.items.map((it) => ({
          product_id: it.product_id,
          product_name: it.product_name,
          sku: it.sku,
          qty: it.qty,
          cost_per_unit: it.cost_per_unit,
          reason: it.reason?.trim() || undefined,
        })),
        created_by: userId,
        performer_name: userName,
      }),
    });

    const returnPayload = res?.purchase_return ?? res?.data;
    if (!res || !returnPayload) {
      return executeInMemoryCreateReturn(
        payload,
        currentReturnNumber,
        claimStatus,
        totalAmount,
        userId,
        userName,
        nowIso
      );
    }

    const formatted = formatReturnRecord(returnPayload);
    markDataOrigin(formatted, 'D1_LIVE', { deep: true });

    if (Array.isArray(res.updated_products) && res.updated_products.length > 0) {
      await patchCachedProductRows(res.updated_products);
    } else {
      await invalidateMasterCache('products');
    }

    await patchCachedPurchaseReturnRows([formatted]);

    return formatted;
  } catch (err: any) {
    if (isApiError(err)) {
      throw err;
    }

    const msg = err?.message || '';
    if (
      msg.includes('tidak mencukupi') ||
      msg.includes('harus diisi') ||
      msg.includes('harus memiliki minimal') ||
      msg.includes('lebih besar dari 0') ||
      msg.includes('tidak boleh negatif') ||
      msg.includes('ID produk')
    ) {
      throw err;
    }

    if (shouldFallback(err)) {
      return executeInMemoryCreateReturn(
        payload,
        currentReturnNumber,
        claimStatus,
        totalAmount,
        userId,
        userName,
        nowIso
      );
    }

    throw err;
  }
}

function executeInMemoryCreateReturn(
  payload: CreatePurchaseReturnPayload,
  returnNumber: string,
  claimStatus: ClaimStatus,
  totalAmount: number,
  userId?: string,
  userName?: string,
  nowIso: string = new Date().toISOString()
): PurchaseReturn {
  // Validasi stok produk in-memory
  for (const item of payload.items) {
    const prod = mockProducts.find((p) => p.id === item.product_id);
    if (prod) {
      if (prod.stock < item.qty) {
        throw new Error(
          `Stok produk "${prod.name}" tidak mencukupi untuk diretur. Stok saat ini: ${prod.stock}, kuantitas retur: ${item.qty}`
        );
      }
    }
  }

  // Kurangi stok produk in-memory
  for (const item of payload.items) {
    const prod = mockProducts.find((p) => p.id === item.product_id);
    if (prod) {
      prod.stock -= item.qty;
    }
  }

  const returnId = `ret-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  const createdItems: PurchaseReturnItem[] = payload.items.map((it, idx) => {
    const prod = mockProducts.find((p) => p.id === it.product_id);
    return {
      id: `ret-item-${Date.now()}-${idx}`,
      return_id: returnId,
      product_id: it.product_id,
      product_name: it.product_name || prod?.name || 'Produk',
      sku: it.sku || prod?.sku,
      qty: it.qty,
      cost_per_unit: it.cost_per_unit,
      subtotal: it.qty * it.cost_per_unit,
      reason: it.reason?.trim() || undefined,
      created_at: nowIso,
    };
  });

  const newReturnRecord: PurchaseReturn = {
    id: returnId,
    return_number: returnNumber,
    return_date: payload.return_date,
    supplier_id: payload.supplier_id || 'sup-1',
    supplier_name: payload.supplier_name.trim(),
    original_invoice_number: payload.original_invoice_number?.trim() || undefined,
    return_type: payload.return_type,
    claim_status: claimStatus,
    total_amount: totalAmount,
    replacement_received_at: null,
    notes: payload.notes?.trim() || null,
    created_by: userId || null,
    created_at: nowIso,
    updated_at: nowIso,
    items: createdItems,
  };

  mockReturns.unshift(newReturnRecord);
  mockReturnItems.push(...createdItems);

  mockAuditLogs.unshift({
    id: `audit-${Date.now()}`,
    table_name: 'purchase_returns',
    action: 'CREATE_RETURN',
    record_id: returnId,
    entity_name: 'purchase_returns',
    entity_id: returnId,
    new_data: newReturnRecord,
    performed_by: userId || null,
    performer_name: userName || 'Pengelola',
    notes: `Pembuatan retur pembelian ${returnNumber}`,
    created_at: nowIso,
  });

  return newReturnRecord;
}

/**
 * Menyelesaikan klaim retur pembelian (penerimaan barang pengganti):
 * Menambahkan kembali stok produk ke inventori master dan memperbarui status klaim menjadi 'SELESAI_DIGANTI'
 * melalui endpoint D1 atomik `POST /api/purchase-returns/:id/complete`.
 */
export async function completeReturnClaim(
  returnId: string,
  userId?: string,
  notes?: string
): Promise<CompleteReturnClaimResult> {
  if (!returnId || returnId.trim() === '') {
    throw new Error('ID retur pembelian harus disertakan.');
  }

  try {
    const res = await apiFetch<CompleteReturnClaimResult>(
      `/api/purchase-returns/${encodeURIComponent(returnId.trim())}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({
          user_id: userId ?? null,
          notes: notes?.trim() || null,
        }),
      }
    );

    if (!res) {
      return await executeFallbackCompleteReturnClaim(returnId, userId, notes);
    }

    if (res.success !== false) {
      if (Array.isArray(res.updated_products) && res.updated_products.length > 0) {
        await patchCachedProductRows(res.updated_products);
      } else {
        await invalidateMasterCache('products');
      }

      if (res.purchase_return) {
        const formattedReturn = formatReturnRecord(res.purchase_return);
        markDataOrigin(formattedReturn, 'D1_LIVE', { deep: true });
        await patchCachedPurchaseReturnRows([formattedReturn]);
      }
    }

    return res;
  } catch (err: any) {
    if (isApiError(err)) {
      throw err;
    }

    const msg = err?.message || '';
    if (
      msg.includes('tidak ditemukan') ||
      msg.includes('PIUTANG_PENGGANTIAN') ||
      msg.includes('MENUNGGU_PENGGANTIAN') ||
      msg.includes('Klaim sudah diproses') ||
      msg.includes('harus disertakan')
    ) {
      throw err;
    }

    if (shouldFallback(err)) {
      console.warn(
        'Terjadi kesalahan jaringan pada completeReturnClaim. Beralih ke fallback in-memory:',
        msg
      );
      return await executeFallbackCompleteReturnClaim(returnId, userId, notes);
    }

    throw err;
  }
}

async function executeFallbackCompleteReturnClaim(
  returnId: string,
  _userId?: string,
  notes?: string
): Promise<CompleteReturnClaimResult> {
  const nowIso = new Date().toISOString();

  const mockRet = mockReturns.find((r) => r.id === returnId || r.return_number === returnId);
  if (!mockRet) {
    throw new Error(`Data retur pembelian dengan ID ${returnId} tidak ditemukan.`);
  }

  if (mockRet.return_type !== 'PIUTANG_PENGGANTIAN') {
    throw new Error(
      `Hanya retur bertipe PIUTANG_PENGGANTIAN yang dapat diselesaikan klaim penggantian barangnya (tipe saat ini: ${mockRet.return_type}).`
    );
  }

  if (mockRet.claim_status !== 'MENUNGGU_PENGGANTIAN') {
    throw new Error(
      `Status klaim retur bukan MENUNGGU_PENGGANTIAN (status saat ini: ${mockRet.claim_status}). Klaim sudah diproses sebelumnya.`
    );
  }

  const items = mockReturnItems.filter((it) => it.return_id === mockRet.id);
  let totalRestockedQty = 0;

  for (const it of items) {
    const prod = mockProducts.find((p) => p.id === it.product_id);
    if (prod) {
      prod.stock += it.qty;
    }
    totalRestockedQty += it.qty;
  }

  mockRet.claim_status = 'SELESAI_DIGANTI';
  mockRet.replacement_received_at = nowIso;
  const trimmedNotes = notes?.trim();
  if (trimmedNotes) {
    mockRet.notes = `${mockRet.notes ? mockRet.notes + ' | ' : ''}Diterima: ${trimmedNotes}`;
  }
  mockRet.updated_at = nowIso;

  const auditId = `audit-${Date.now()}`;
  mockAuditLogs.unshift({
    id: auditId,
    table_name: 'purchase_returns',
    action: 'COMPLETE_CLAIM',
    record_id: mockRet.id,
    entity_name: 'purchase_returns',
    entity_id: mockRet.id,
    notes:
      notes ||
      'Barang pengganti dari supplier telah diterima dan stok ditambahkan kembali ke inventori',
    created_at: nowIso,
  });

  return {
    success: true,
    return_id: mockRet.id,
    claim_status: 'SELESAI_DIGANTI',
    items_restocked: items.length,
    total_restocked_qty: totalRestockedQty,
    audit_log_id: auditId,
    completed_at: nowIso,
  };
}

/**
 * Memperbarui data retur pembelian jika belum diselesaikan klaimnya.
 */
export async function updatePurchaseReturn(
  returnId: string,
  payload: Partial<CreatePurchaseReturnPayload>,
  userId?: string,
  reason?: string
): Promise<PurchaseReturn> {
  if (!returnId || returnId.trim() === '') {
    throw new Error('ID retur pembelian harus disertakan.');
  }

  if (reason !== undefined && reason.trim().length > 0 && reason.trim().length < 10) {
    throw new Error('Alasan perubahan minimal 10 karakter.');
  }

  const nowIso = new Date().toISOString();

  try {
    const res = await apiFetch<{ success?: boolean; data?: any; purchase_return?: any }>(
      `/api/purchase-returns/${encodeURIComponent(returnId.trim())}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          ...payload,
          user_id: userId,
          reason: reason?.trim() || undefined,
        }),
      }
    );

    const updatedPayload = res?.purchase_return ?? res?.data;
    if (!res || !updatedPayload) {
      return updateInMemoryReturn(returnId, payload, reason, userId, nowIso);
    }

    const formatted = formatReturnRecord(updatedPayload);
    markDataOrigin(formatted, 'D1_LIVE', { deep: true });
    await patchCachedPurchaseReturnRows([formatted]);

    return formatted;
  } catch (err: any) {
    if (isApiError(err)) {
      throw err;
    }
    if (shouldFallback(err)) {
      return updateInMemoryReturn(returnId, payload, reason, userId, nowIso);
    }
    throw err;
  }
}

function updateInMemoryReturn(
  returnId: string,
  payload: Partial<CreatePurchaseReturnPayload>,
  reason?: string,
  userId?: string,
  nowIso: string = new Date().toISOString()
): PurchaseReturn {
  const target = mockReturns.find((r) => r.id === returnId || r.return_number === returnId);
  if (!target) {
    throw new Error(`Data retur pembelian dengan ID ${returnId} tidak ditemukan.`);
  }

  if (target.claim_status === 'SELESAI_DIGANTI') {
    throw new Error('Retur pembelian yang klaimnya sudah selesai tidak dapat diubah.');
  }

  const oldDataSnapshot = { ...target };

  if (payload.return_number) target.return_number = payload.return_number.trim();
  if (payload.return_date) target.return_date = payload.return_date;
  if (payload.supplier_name) target.supplier_name = payload.supplier_name.trim();
  if (payload.original_invoice_number !== undefined) {
    target.original_invoice_number = payload.original_invoice_number?.trim();
  }
  if (payload.notes !== undefined) target.notes = payload.notes?.trim() || null;
  target.updated_at = nowIso;

  mockAuditLogs.unshift({
    id: `audit-${Date.now()}`,
    table_name: 'purchase_returns',
    action: 'UPDATE_RETURN',
    record_id: target.id,
    entity_name: 'purchase_returns',
    entity_id: target.id,
    old_data: oldDataSnapshot,
    new_data: { ...target },
    performed_by: userId || null,
    performer_name: 'Pengelola',
    notes: reason?.trim() || 'Perubahan data retur pembelian',
    created_at: nowIso,
  });

  return { ...target };
}

export const purchaseReturnService = {
  isValidUUID,
  setMockSuppliers,
  getMockSuppliers,
  setMockReturnProducts,
  getMockReturnProducts,
  setMockReturns,
  getMockReturns,
  setMockReturnItems,
  getMockReturnItems,
  getMockReturnAuditLogs,
  resetPurchaseReturnMockState,
  generateReturnNumber,
  generateNextReturnNumber,
  shouldFallback,
  getSuppliers,
  getPurchaseReturns,
  getPurchaseReturnDetail,
  createPurchaseReturn,
  completeReturnClaim,
  updatePurchaseReturn,
};
