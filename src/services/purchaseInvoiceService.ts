// File: src/services/purchaseInvoiceService.ts
// Domain service untuk pengelolaan Faktur Pembelian (Restock) dan Riwayat Pergerakan Stok Barang Masuk

import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache, patchCachedProductRows } from '../utils/masterSyncCache';
import type { Produk } from './koperasiService';
import {
  formatCompactRegister,
  getNextCompactRegister,
  resolveValidDate,
} from '../utils/receiptGenerator';

function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeInvoiceDate(invoiceDate?: string): string {
  const trimmed = (invoiceDate || '').trim();
  if (!trimmed) {
    return getLocalDateString();
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  return trimmed;
}

export function formatPurchaseInvoiceNumber(invoiceDate: string, seq: number): string {
  const normalizedDate = normalizeInvoiceDate(invoiceDate);
  const targetDate = resolveValidDate(normalizedDate);
  return formatCompactRegister('PB', seq, targetDate);
}

export interface RestockItem {
  id?: string;
  produkId: string;
  qty: number;
  hargaBeli: number;
}

export interface FakturPembelian {
  id: string;
  noFaktur: string;
  tanggal: string;
  totalNilai: number;
  items: RestockItem[];
}

export interface RiwayatStok {
  id: string;
  tanggal: string;
  tipe: 'in' | 'out';
  qty: number;
  keterangan: string;
}

// In-memory fallback state untuk pengujian offline / kompatibilitas unit test
let mockFakturList: FakturPembelian[] = [];

export function getMockFakturList(): FakturPembelian[] {
  return mockFakturList;
}

export function setMockFakturList(list: FakturPembelian[]): void {
  mockFakturList = list;
}

export async function getFakturPembelian(): Promise<FakturPembelian[]> {
  try {
    const res = await apiFetch<{ purchases?: any[] }>(
      '/api/products/stock-movements?mode=purchases',
      { method: 'GET' }
    );

    const result: FakturPembelian[] = (res.purchases ?? []).map((p: any) => ({
      id: String(p.id),
      noFaktur: String(p.invoice_number || ''),
      tanggal: String(p.purchase_date || ''),
      totalNilai: Number(p.total_amount || 0),
      items: (p.items || []).map((pi: any) => ({
        id: pi.id,
        produkId: String(pi.product_id || ''),
        qty: Number(pi.qty || 0),
        hargaBeli: Number(pi.buy_price || 0),
      })),
    }));

    return result;
  } catch (err: any) {
    if (mockFakturList.length > 0) {
      return [...mockFakturList].sort(
        (a, b) => new Date(b.tanggal).getTime() - new Date(a.tanggal).getTime()
      );
    }
    throw new Error(`Gagal memuat faktur pembelian: ${err?.message || err}`);
  }
}

export async function catatRestockFaktur(
  faktur: Omit<FakturPembelian, 'id' | 'totalNilai'>
): Promise<FakturPembelian> {
  if (!faktur.noFaktur || faktur.noFaktur.trim() === '') {
    throw new Error('Nomor Faktur (noFaktur) harus diisi');
  }

  if (!faktur.items || !Array.isArray(faktur.items) || faktur.items.length === 0) {
    throw new Error('Faktur pembelian harus memiliki minimal satu item produk.');
  }

  const totalNilai = faktur.items.reduce((sum, item) => sum + item.qty * item.hargaBeli, 0);
  const purchaseDate = normalizeInvoiceDate(faktur.tanggal);

  const res = await apiFetch<{
    success: boolean;
    purchase_id?: string | null;
    invoice_number?: string;
    total_cost?: number;
    products?: Produk[];
  }>('/api/products/stock-movements', {
    method: 'POST',
    body: JSON.stringify({
      movement_type: 'purchase',
      create_purchase: true,
      invoice_number: faktur.noFaktur.trim(),
      supplier_invoice_number: faktur.noFaktur.trim(),
      purchase_date: purchaseDate,
      transaction_date: purchaseDate,
      items: faktur.items.map((item) => ({
        product_id: item.produkId,
        qty: item.qty,
        buy_price: item.hargaBeli,
        unit_cost: item.hargaBeli,
      })),
    }),
  });

  if (Array.isArray(res.products) && res.products.length > 0) {
    const normalizedProducts = res.products.map((p) => ({
      ...p,
      buy_price: Number(p.buy_price ?? 0),
      sell_price: Number(p.sell_price ?? 0),
      stock: Number(p.stock ?? 0),
      min_stock_alert: Number(p.min_stock_alert ?? 5),
      is_active: Boolean(p.is_active),
    }));
    await patchCachedProductRows<Produk>(normalizedProducts);
  } else {
    await invalidateMasterCache('products');
  }

  return {
    ...faktur,
    noFaktur: res.invoice_number || faktur.noFaktur.trim(),
    tanggal: purchaseDate,
    id: res.purchase_id || `faktur-${Date.now()}`,
    totalNilai: Number(res.total_cost ?? totalNilai),
  };
}

export async function getRiwayatStok(produkId: string): Promise<RiwayatStok[]> {
  try {
    const res = await apiFetch<{ movements?: any[] }>(
      `/api/products/stock-movements?product_id=${encodeURIComponent(produkId)}`,
      { method: 'GET' }
    );

    return (res.movements ?? []).map((m: any) => {
      const qtyIn = Number(m.qty_in || 0);
      const qtyOut = Number(m.qty_out || 0);
      const isOut = qtyOut > 0 && qtyIn === 0;
      return {
        id: String(m.id),
        tanggal: String(m.transaction_date || m.created_at || new Date().toISOString()),
        tipe: isOut ? 'out' : 'in',
        qty: isOut ? qtyOut : qtyIn || qtyOut,
        keterangan:
          m.notes ||
          (m.supplier_invoice_number
            ? `Restock (Faktur: ${m.supplier_invoice_number})`
            : m.reference_no || m.movement_type || 'Mutasi Stok'),
      };
    });
  } catch {
    const riwayat: RiwayatStok[] = [];
    mockFakturList.forEach((faktur) => {
      const item = faktur.items.find((i) => i.produkId === produkId);
      if (item) {
        riwayat.push({
          id: `riwayat-${faktur.id}`,
          tanggal: faktur.tanggal,
          tipe: 'in',
          qty: item.qty,
          keterangan: `Restock (Faktur: ${faktur.noFaktur})`,
        });
      }
    });
    return riwayat;
  }
}

export async function generateNextPurchaseInvoiceNumber(invoiceDate: string): Promise<string> {
  const normalizedDate = normalizeInvoiceDate(invoiceDate);
  const targetDate = resolveValidDate(normalizedDate);

  try {
    const purchases = await getFakturPembelian();
    return getNextCompactRegister(
      'PB',
      purchases.map((p) => p.noFaktur),
      targetDate
    );
  } catch {
    return getNextCompactRegister(
      'PB',
      mockFakturList.map((f) => f.noFaktur),
      targetDate
    );
  }
}

export async function isPurchaseInvoiceNumberExists(invoiceNumber: string): Promise<boolean> {
  const trimmed = invoiceNumber.trim();
  if (!trimmed) {
    return false;
  }

  try {
    const purchases = await getFakturPembelian();
    return purchases.some((p) => p.noFaktur.trim().toLowerCase() === trimmed.toLowerCase());
  } catch {
    return mockFakturList.some(
      (f) => f.noFaktur.trim().toLowerCase() === trimmed.toLowerCase()
    );
  }
}

