import { apiFetch } from '../lib/apiClient';
import { CartItem } from '../pages/pos';

export interface ParkedSaleItem {
  id?: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  unit?: string;
  stock?: number;
}

export interface ParkedSale {
  id: string;
  sale_number: string;
  member_id?: string | null;
  member_name?: string | null;
  customer_note?: string;
  subtotal: number;
  discount: number;
  total_amount: number;
  created_at: string;
  expires_at: string;
  items: ParkedSaleItem[];
  is_expired?: boolean;
}

const LOCAL_PARKED_STORAGE_KEY = 'simkop_parked_sales_local';

function getLocalParkedSales(): ParkedSale[] {
  try {
    const raw = localStorage.getItem(LOCAL_PARKED_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalParkedSales(sales: ParkedSale[]): void {
  try {
    localStorage.setItem(LOCAL_PARKED_STORAGE_KEY, JSON.stringify(sales));
  } catch (e) {
    console.warn('Gagal menyimpan parked sales ke localStorage:', e);
  }
}

function mapApiParkedNote(raw: any): ParkedSale {
  const itemsRaw = Array.isArray(raw?.items) ? raw.items : [];
  const items: ParkedSaleItem[] = itemsRaw.map((i: any) => ({
    id: i.id,
    product_id: String(i.product_id ?? i.id ?? ''),
    product_name: String(i.product_name ?? i.name ?? 'Produk'),
    quantity: Number(i.quantity ?? i.qty ?? 1),
    unit_price: Number(i.unit_price ?? i.price ?? 0),
    unit: typeof i.unit === 'string' ? i.unit : 'pcs',
    stock: i.stock !== undefined ? Number(i.stock) : undefined,
  }));

  return {
    id: String(raw.id),
    sale_number: String(raw.sale_number ?? raw.note_number ?? ''),
    member_id: raw.member_id ?? null,
    member_name: raw.member_name ?? (raw.member_id ? 'Member' : 'Pelanggan Umum'),
    customer_note: raw.customer_note ?? raw.notes ?? undefined,
    subtotal: Number(raw.subtotal ?? 0),
    discount: Number(raw.discount ?? 0),
    total_amount: Number(raw.total_amount ?? 0),
    created_at: String(raw.created_at ?? new Date().toISOString()),
    expires_at: String(raw.expires_at ?? ''),
    items,
    is_expired: Boolean(raw.is_expired),
  };
}

/**
 * Hold a transaction: reserve inventory stock and save parked note in D1.
 */
export async function holdTransaction(params: {
  cart: CartItem[];
  member?: any | null;
  customerNote?: string;
  cashierId?: string | null;
}): Promise<{ success: boolean; saleId?: string; saleNumber?: string; expiresAt?: string; error?: string }> {
  if (!params.cart || params.cart.length === 0) {
    return { success: false, error: 'Keranjang belanja kosong.' };
  }

  try {
    const res = await apiFetch<{ parkedNote: any }>('/api/pos/parked-notes', {
      method: 'POST',
      body: JSON.stringify({
        items: params.cart.map((c) => ({
          product_id: c.id,
          product_name: c.name,
          qty: c.qty,
          quantity: c.qty,
          price: c.price,
          unit_price: c.price,
          unit: c.unit || 'pcs',
        })),
        member_id: params.member?.id || null,
        customer_note:
          params.customerNote || (params.member ? `Member: ${params.member.nama}` : 'Pelanggan Umum'),
        notes:
          params.customerNote || (params.member ? `Member: ${params.member.nama}` : 'Pelanggan Umum'),
        cashier_id: params.cashierId || null,
        reserve_stock: true,
      }),
    });

    const mapped = mapApiParkedNote(res.parkedNote);
    const currentLocal = getLocalParkedSales().filter((s) => s.id !== mapped.id);
    currentLocal.unshift(mapped);
    saveLocalParkedSales(currentLocal);

    return {
      success: true,
      saleId: mapped.id,
      saleNumber: mapped.sale_number,
      expiresAt: mapped.expires_at,
    };
  } catch (err: any) {
    console.error('Error holding transaction:', err);
    return { success: false, error: err?.message || 'Gagal menahan transaksi.' };
  }
}

/**
 * Retrieve all currently parked sales from D1 (running server-side expiration cleanup).
 */
export async function getParkedSales(): Promise<ParkedSale[]> {
  try {
    const res = await apiFetch<{ parkedNotes?: any[] }>(
      '/api/pos/parked-notes?cleanup_expired=true',
      { method: 'GET' }
    );
    const list = (res.parkedNotes ?? []).map(mapApiParkedNote);
    saveLocalParkedSales(list);
    return list.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  } catch (err) {
    console.warn('Gagal membaca parked sales dari API D1, fallback ke localStorage:', err);
    const now = new Date();
    return getLocalParkedSales()
      .map((loc) => ({
        ...loc,
        is_expired: loc.expires_at ? new Date(loc.expires_at) < now : false,
      }))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }
}

/**
 * Resume a parked transaction:
 * Marks the parked note as resumed in D1 (backend restores reserved stock so checkout can deduct accurately)
 * and returns items for the active cart.
 */
export async function resumeParkedSale(
  saleId: string
): Promise<{ success: boolean; cartItems: CartItem[]; memberId?: string | null; error?: string }> {
  try {
    const res = await apiFetch<{
      success: boolean;
      member_id?: string | null;
      items?: any[];
    }>(`/api/pos/parked-notes?id=${encodeURIComponent(saleId)}&action=resume`, {
      method: 'DELETE',
    });

    const rawItems = Array.isArray(res.items) ? res.items : [];
    const cartItems: CartItem[] = rawItems.map((item: any) => ({
      id: String(item.product_id ?? item.id ?? ''),
      barcode: '',
      name: String(item.product_name ?? item.name ?? 'Produk'),
      unit: item.unit || 'pcs',
      price: Number(item.unit_price ?? item.price ?? 0),
      stock: 999,
      qty: Number(item.quantity ?? item.qty ?? 1),
    }));

    const remainingLocal = getLocalParkedSales().filter((s) => s.id !== saleId);
    saveLocalParkedSales(remainingLocal);

    return {
      success: true,
      cartItems,
      memberId: res.member_id ?? null,
    };
  } catch (err: any) {
    return {
      success: false,
      cartItems: [],
      error: err?.message || 'Gagal memuat kembali transaksi.',
    };
  }
}

/**
 * Cancel and delete a parked sale, restoring stock in D1.
 */
export async function cancelAndRestockParkedSale(
  saleId: string
): Promise<{ success: boolean; restoredCount: number; error?: string }> {
  try {
    const res = await apiFetch<{
      success: boolean;
      restoredCount?: number;
    }>(`/api/pos/parked-notes?id=${encodeURIComponent(saleId)}&action=cancel`, {
      method: 'DELETE',
    });

    const remainingLocal = getLocalParkedSales().filter((s) => s.id !== saleId);
    saveLocalParkedSales(remainingLocal);

    return {
      success: true,
      restoredCount: Number(res.restoredCount ?? 0),
    };
  } catch (err: any) {
    return {
      success: false,
      restoredCount: 0,
      error: err?.message || 'Gagal membatalkan transaksi.',
    };
  }
}

