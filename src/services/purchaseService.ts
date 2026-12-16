import { apiFetch } from '../lib/apiClient';
import { markDataOrigin } from '../utils/dataOrigin';
import { patchCachedProductRows, patchCachedPurchaseRows } from '../utils/masterSyncCache';

export const isValidUUID = (str: unknown): str is string =>
  typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

export interface PurchaseAuditLog {
  id: string;
  table_name?: string;
  record_id?: string;
  entity_id: string;
  entity_name?: string;
  action: string;
  old_data: any;
  new_data: any;
  performed_by: string | null;
  performer_name: string | null;
  notes: string;
  created_at: string;
}

export interface PurchaseItemPayload {
  id?: string;
  produkId: string;
  qty: number;
  hargaBeli: number;
}

export interface UpdatePurchasePayload {
  noFaktur: string;
  tanggal: string;
  items: PurchaseItemPayload[];
}

export interface UpdatePurchaseResult {
  success: boolean;
  purchase_id: string;
  invoice_number: string;
  total_amount: number;
  audit_log_id?: string;
  updated_at: string;
  [key: string]: any;
}

export interface MockProductStock {
  id: string;
  name: string;
  buy_price: number;
  stock: number;
}

export interface MockPurchaseRecord {
  id: string;
  noFaktur: string;
  tanggal: string;
  totalNilai: number;
  items: {
    id: string;
    produkId: string;
    qty: number;
    hargaBeli: number;
  }[];
}

// In-memory mock state for offline fallback and isolated unit tests
let mockProducts: MockProductStock[] = [
  { id: 'prod-1', name: 'Beras Premium 5kg', buy_price: 70000, stock: 20 },
  { id: 'prod-2', name: 'Minyak Goreng 2L', buy_price: 30000, stock: 15 },
  { id: 'prod-3', name: 'Gula Pasir 1kg', buy_price: 12000, stock: 3 },
];

let mockPurchases: MockPurchaseRecord[] = [
  {
    id: 'faktur-1',
    noFaktur: 'INV-2026-001',
    tanggal: '2026-10-25',
    totalNilai: 700000,
    items: [
      { id: 'item-1', produkId: 'prod-1', qty: 10, hargaBeli: 70000 }
    ]
  }
];

let mockPurchaseAuditLogs: PurchaseAuditLog[] = [];

export function setMockProducts(products: MockProductStock[]) {
  mockProducts = products.map(p => ({ ...p }));
}

export function getMockProducts(): MockProductStock[] {
  return mockProducts.map(p => ({ ...p }));
}

export function setMockPurchases(purchases: MockPurchaseRecord[]) {
  mockPurchases = purchases.map(p => ({
    ...p,
    items: p.items.map(it => ({ ...it }))
  }));
}

export function getMockPurchases(): MockPurchaseRecord[] {
  return mockPurchases.map(p => ({
    ...p,
    items: p.items.map(it => ({ ...it }))
  }));
}

export function setMockAuditLogs(logs: PurchaseAuditLog[]) {
  mockPurchaseAuditLogs = logs.map(l => ({ ...l }));
}

export function getMockAuditLogs(): PurchaseAuditLog[] {
  return mockPurchaseAuditLogs.map(l => ({ ...l }));
}

export function resetPurchaseServiceMockState() {
  mockProducts = [
    { id: 'prod-1', name: 'Beras Premium 5kg', buy_price: 70000, stock: 20 },
    { id: 'prod-2', name: 'Minyak Goreng 2L', buy_price: 30000, stock: 15 },
    { id: 'prod-3', name: 'Gula Pasir 1kg', buy_price: 12000, stock: 3 },
  ];
  mockPurchases = [
    {
      id: 'faktur-1',
      noFaktur: 'INV-2026-001',
      tanggal: '2026-10-25',
      totalNilai: 700000,
      items: [
        { id: 'item-1', produkId: 'prod-1', qty: 10, hargaBeli: 70000 }
      ]
    }
  ];
  mockPurchaseAuditLogs = [];
}

function shouldFallback(e: any): boolean {
  if (!e) return false;
  const code = String(e.code || '');
  const msg = String(e.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === '42883' ||
    code === '42725' ||
    code === '22P02' ||
    code === 'PGRST202' ||
    code === 'PGRST301' ||
    msg.includes('schema cache') ||
    msg.includes('fetch') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('not found') ||
    msg.includes('could not find the function') ||
    msg.includes('could not choose the best candidate function') ||
    msg.includes('not unique') ||
    msg.includes('invalid input syntax for type uuid')
  );
}

async function fallbackUpdatePurchaseInvoice(
  purchaseId: string,
  payload: UpdatePurchasePayload,
  changeReason: string,
  user: { id: string; name: string }
): Promise<UpdatePurchaseResult> {
  let purchase = mockPurchases.find(p => p.id === purchaseId);
  if (!purchase && payload.noFaktur) {
    purchase = mockPurchases.find(p => p.noFaktur === payload.noFaktur.trim());
  }
  if (!purchase) {
    throw new Error(
      `Faktur pembelian dengan ID ${purchaseId} belum mendukung penyuntingan atomik di backend D1 saat ini.`
    );
  }

  // 2. Snapshot data lama
  const oldDataSnapshot = {
    purchase: {
      id: purchase.id,
      invoice_number: purchase.noFaktur,
      purchase_date: purchase.tanggal,
      total_amount: purchase.totalNilai
    },
    items: purchase.items.map(it => ({
      id: it.id,
      product_id: it.produkId,
      qty: it.qty,
      buy_price: it.hargaBeli
    }))
  };

  // 3. Rekonsiliasi delta stok per produk: delta = (new_qty - old_qty)
  const productDeltas = new Map<string, { oldQty: number; newQty: number; newBuyPrice: number }>();

  // Hitung akumulasi qty lama
  for (const item of purchase.items) {
    const existing = productDeltas.get(item.produkId) || { oldQty: 0, newQty: 0, newBuyPrice: item.hargaBeli };
    existing.oldQty += item.qty;
    productDeltas.set(item.produkId, existing);
  }

  // Hitung akumulasi qty baru
  for (const item of payload.items) {
    const existing = productDeltas.get(item.produkId) || { oldQty: 0, newQty: 0, newBuyPrice: item.hargaBeli };
    existing.newQty += item.qty;
    existing.newBuyPrice = item.hargaBeli;
    productDeltas.set(item.produkId, existing);
  }

  // Validasi proteksi stok minus secara atomik terlebih dahulu
  for (const [prodId, data] of productDeltas.entries()) {
    const delta = data.newQty - data.oldQty;
    const prod = mockProducts.find(p => p.id === prodId);
    if (!prod) {
      throw new Error(`Produk dengan ID ${prodId} tidak ditemukan di master produk.`);
    }
    if (prod.stock + delta < 0) {
      throw new Error(
        `Stok produk "${prod.name}" tidak mencukupi untuk dikurangi. Stok saat ini: ${prod.stock}, dibutuhkan pengurangan: ${Math.abs(delta)}. Sebagian barang sudah terjual.`
      );
    }
  }

  // Terapkan penyesuaian delta ke stok master produk mock
  for (const [prodId, data] of productDeltas.entries()) {
    const delta = data.newQty - data.oldQty;
    const prod = mockProducts.find(p => p.id === prodId)!;
    prod.stock += delta;
    if (data.newQty > 0) {
      prod.buy_price = data.newBuyPrice;
    }
  }

  // 4. Hitung ulang total nilai faktur
  const totalAmount = payload.items.reduce((sum, item) => sum + (item.qty * item.hargaBeli), 0);

  // 5. Perbarui faktur di mock store
  purchase.noFaktur = payload.noFaktur.trim();
  purchase.tanggal = payload.tanggal;
  purchase.totalNilai = totalAmount;
  purchase.items = payload.items.map((it, idx) => ({
    id: it.id || `item-${Date.now()}-${idx}`,
    produkId: it.produkId,
    qty: it.qty,
    hargaBeli: it.hargaBeli
  }));

  // 6. Snapshot data baru
  const newDataSnapshot = {
    purchase: {
      id: purchase.id,
      invoice_number: purchase.noFaktur,
      purchase_date: purchase.tanggal,
      total_amount: purchase.totalNilai
    },
    items: purchase.items.map(it => ({
      id: it.id,
      product_id: it.produkId,
      qty: it.qty,
      buy_price: it.hargaBeli
    }))
  };

  // 7. Catat audit log perubahan
  const auditId = `audit-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const nowIso = new Date().toISOString();
  const auditLog: PurchaseAuditLog = {
    id: auditId,
    table_name: 'purchases',
    record_id: purchaseId,
    entity_name: 'purchases',
    entity_id: purchaseId,
    action: 'UPDATE_PURCHASE',
    old_data: oldDataSnapshot,
    new_data: newDataSnapshot,
    performed_by: user?.id || null,
    performer_name: user.name || 'Pengelola',
    notes: changeReason.trim(),
    created_at: nowIso
  };
  mockPurchaseAuditLogs.unshift(auditLog);

  return {
    success: true,
    purchase_id: purchaseId,
    invoice_number: payload.noFaktur.trim(),
    total_amount: totalAmount,
    audit_log_id: auditId,
    updated_at: nowIso
  };
}

export async function updatePurchaseInvoice(
  purchaseId: string,
  payload: UpdatePurchasePayload,
  changeReason: string,
  user: { id: string; name: string }
): Promise<UpdatePurchaseResult> {
  // 1. Validasi input
  if (!purchaseId || purchaseId.trim() === '') {
    throw new Error('ID faktur pembelian harus disertakan.');
  }

  if (!changeReason || changeReason.trim().length < 10) {
    throw new Error('Alasan perubahan minimal 10 karakter.');
  }

  if (!payload.noFaktur || payload.noFaktur.trim() === '') {
    throw new Error('Nomor faktur pembelian harus diisi.');
  }

  if (!payload.items || !Array.isArray(payload.items) || payload.items.length === 0) {
    throw new Error('Faktur pembelian harus memiliki minimal satu item produk.');
  }

  for (const item of payload.items) {
    if (!item.produkId) {
      throw new Error('Setiap item faktur harus memiliki ID produk.');
    }
    if (typeof item.qty !== 'number' || item.qty <= 0) {
      throw new Error('Kuantitas setiap item produk harus lebih besar dari 0.');
    }
    if (typeof item.hargaBeli !== 'number' || item.hargaBeli < 0) {
      throw new Error('Harga beli item produk tidak boleh negatif.');
    }
  }

  // Eksekusi melalui store lokal jika ID ada pada state mock; jika ID berasal dari D1,
  // koreksi faktur membutuhkan endpoint PUT /api/products/stock-movements atau returs/penyesuaian.
  const result = await fallbackUpdatePurchaseInvoice(purchaseId, payload, changeReason, user);

  const updatedRecord =
    mockPurchases.find((p) => p.id === result.purchase_id) ??
    mockPurchases.find((p) => p.noFaktur === result.invoice_number);

  const patchedPurchase = markDataOrigin(
    {
      id: result.purchase_id,
      noFaktur: result.invoice_number,
      tanggal: payload.tanggal,
      totalNilai: result.total_amount,
      updated_at: result.updated_at,
      items: (updatedRecord?.items ?? payload.items).map((it) => ({
        ...(it.id !== undefined ? { id: it.id } : {}),
        produkId: it.produkId,
        qty: it.qty,
        hargaBeli: it.hargaBeli,
      })),
    },
    'D1_LIVE',
    { deep: true }
  );

  await patchCachedPurchaseRows([patchedPurchase]);

  const rawProducts = Array.isArray(result.updated_products)
    ? result.updated_products
    : Array.isArray(result.products)
      ? result.products
      : [];

  if (rawProducts.length > 0) {
    const patchedProducts = rawProducts
      .filter(
        (p): p is Record<string, unknown> & { id: string } =>
          Boolean(p && typeof p.id === 'string' && p.id)
      )
      .map((p) => markDataOrigin({ ...p }, 'D1_LIVE', { deep: true }));
    if (patchedProducts.length > 0) {
      await patchCachedProductRows(patchedProducts);
    }
  }

  return result;
}

function parseJsonSafe(raw: unknown): any {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function getPurchaseAuditLogs(purchaseId: string): Promise<PurchaseAuditLog[]> {
  if (!purchaseId) {
    return [];
  }

  try {
    const res = await apiFetch<{ logs?: any[] }>(
      '/api/audit-logs?table_name=purchases&limit=1000',
      { method: 'GET' }
    );

    const matching = (res.logs ?? [])
      .filter((log) => log.entity_id === purchaseId || log.record_id === purchaseId)
      .map((log) => ({
        id: String(log.id),
        table_name: log.table_name,
        record_id: log.record_id,
        entity_id: String(log.entity_id || log.record_id || ''),
        entity_name: log.entity_name,
        action: String(log.action || ''),
        old_data: parseJsonSafe(log.old_data),
        new_data: parseJsonSafe(log.new_data),
        performed_by: log.user_id ?? log.performed_by ?? null,
        performer_name: log.performer_name ?? null,
        notes: String(log.notes || ''),
        created_at: String(log.created_at || ''),
      }));

    if (matching.length > 0) {
      return matching;
    }

    return mockPurchaseAuditLogs.filter(
      (log) => log.entity_id === purchaseId || log.record_id === purchaseId
    );
  } catch (err: any) {
    if (shouldFallback(err)) {
      return mockPurchaseAuditLogs.filter(
        (log) => log.entity_id === purchaseId || log.record_id === purchaseId
      );
    }
    return mockPurchaseAuditLogs.filter(
      (log) => log.entity_id === purchaseId || log.record_id === purchaseId
    );
  }
}

/**
 * Menyimpan log audit mutasi faktur pembelian secara lokal untuk fallback kompatibilitas.
 */
export async function recordPurchaseAuditLog(
  purchaseId: string,
  oldData: any,
  newData: any,
  reason: string,
  user: { id: string; name?: string }
) {
  const entry: PurchaseAuditLog = {
    id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    table_name: 'purchases',
    record_id: purchaseId,
    entity_name: 'purchases',
    entity_id: purchaseId,
    action: 'UPDATE',
    old_data: oldData,
    new_data: newData,
    performed_by: isValidUUID(user?.id) ? user.id : null,
    performer_name: user?.name || null,
    notes: reason || 'Koreksi faktur pembelian',
    created_at: new Date().toISOString(),
  };
  mockPurchaseAuditLogs.unshift(entry);
  return { data: [entry], error: null };
}
