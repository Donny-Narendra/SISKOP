import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';

export const RESET_CONFIRMATION_PHRASE = 'RESET DATA TRANSAKSI' as const;

export const PRESERVED_MASTER_TABLES = [
  { name: 'anggota', label: 'Data Master Anggota' },
  { name: 'deposit_types', label: 'Jenis & Aturan Simpanan' },
  { name: 'cooperative_settings', label: 'Profil & Identitas Koperasi' },
  { name: 'loan_types', label: 'Jenis Produk Pinjaman & Pembiayaan' },
  { name: 'users', label: 'Akun Admin & Pengelola Sistem' },
  { name: 'pos_settings', label: 'Pengaturan Kasir & POS' },
  { name: 'product_categories', label: 'Kategori Produk Toko' },
  { name: 'products', label: 'Katalog Produk & Harga Toko' },
  { name: 'savings_rate_tiers', label: 'Tiering Tarif Simpanan' },
] as const;

export const TRANSACTIONAL_PREVIEW_TABLES = [
  { table: 'cash_flow', label: 'Arus Kas' },
  { table: 'deposit_transactions', label: 'Mutasi Simpanan' },
  { table: 'member_deposits', label: 'Rekening Simpanan' },
  { table: 'loans', label: 'Pinjaman' },
  { table: 'loan_repayments', label: 'Angsuran Pinjaman' },
  { table: 'sales', label: 'Penjualan POS' },
  { table: 'purchases', label: 'Pembelian / Restock' },
  { table: 'purchase_returns', label: 'Retur Pembelian' },
  { table: 'store_credit_payments', label: 'Bon & Kredit Toko' },
  { table: 'fiscal_year_closings', label: 'Tutup Buku' },
  { table: 'lebaran_disbursement_cycles', label: 'Pencairan Lebaran' },
] as const;

export interface SystemTransactionalResetResult {
  success: boolean;
  truncatedCount: number;
  truncatedTables: string[];
  preservedTables: string[];
  restoredMembersCount: number;
}

export interface TransactionalTableStat {
  table: string;
  label: string;
  count: number;
}

export interface TransactionalResetPreview {
  totalRows: number;
  tables: TransactionalTableStat[];
}

const TRANSACTIONAL_LOCAL_STORAGE_KEYS = [
  'simkop_active_shift_id',
  'simkop_active_shift_data',
  'simkop_pos_cart',
  'simkop_parked_sales_local',
] as const;

/**
 * Membersihkan cache operasional POS/shift di localStorage setelah reset transaksional.
 */
export function clearTransactionalLocalCaches(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    for (const key of TRANSACTIONAL_LOCAL_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Abaikan jika browser membatasi akses localStorage
  }
}

/**
 * Mengambil estimasi jumlah baris data transaksional aktif pada tabel-tabel utama
 * untuk ditampilkan sebagai pratinjau sebelum eksekusi reset.
 */
export async function getTransactionalResetPreview(): Promise<TransactionalResetPreview> {
  try {
    const data = await apiFetch<Partial<TransactionalResetPreview>>('/api/system/reset');
    const countsMap = new Map<string, number>();

    if (Array.isArray(data?.tables)) {
      for (const item of data.tables) {
        if (item && typeof item.table === 'string') {
          const parsedCount = Number(item.count);
          countsMap.set(item.table, Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : 0);
        }
      }
    }

    const tables: TransactionalTableStat[] = TRANSACTIONAL_PREVIEW_TABLES.map(({ table, label }) => ({
      table,
      label,
      count: countsMap.get(table) ?? 0,
    }));

    const totalRows = tables.reduce((sum, item) => sum + item.count, 0);
    return { totalRows, tables };
  } catch {
    const tables: TransactionalTableStat[] = TRANSACTIONAL_PREVIEW_TABLES.map(({ table, label }) => ({
      table,
      label,
      count: 0,
    }));
    return { totalRows: 0, tables };
  }
}

/**
 * Mengeksekusi reset seluruh data transaksional melalui endpoint atomik Cloudflare D1
 * `/api/system/reset` sambil mempertahankan 9 tabel master inti.
 */
export async function executeSystemTransactionalReset(
  confirmationPhrase: string
): Promise<SystemTransactionalResetResult> {
  const trimmedPhrase = (confirmationPhrase ?? '').trim();
  if (trimmedPhrase !== RESET_CONFIRMATION_PHRASE) {
    throw new Error(`Frasa konfirmasi tidak valid. Ketik tepat: ${RESET_CONFIRMATION_PHRASE}`);
  }

  const data = await apiFetch<Record<string, unknown>>('/api/system/reset', {
    method: 'POST',
    body: JSON.stringify({
      action: 'reset_transactional',
      confirmation_phrase: trimmedPhrase,
    }),
  });

  clearTransactionalLocalCaches();
  await invalidateMasterCache('anggota');

  const payload = data && typeof data === 'object' ? data : {};
  const truncatedTables = Array.isArray(payload.truncated_tables)
    ? payload.truncated_tables.map((t: unknown) => String(t))
    : [];
  const preservedTables = Array.isArray(payload.preserved_tables)
    ? payload.preserved_tables.map((t: unknown) => String(t))
    : PRESERVED_MASTER_TABLES.map((t) => t.name);
  const truncatedCount =
    typeof payload.truncated_count === 'number'
      ? payload.truncated_count
      : truncatedTables.length;
  const restoredMembersCount =
    typeof payload.restored_members_count === 'number'
      ? payload.restored_members_count
      : 0;

  return {
    success: typeof payload.success === 'boolean' ? payload.success : true,
    truncatedCount,
    truncatedTables,
    preservedTables,
    restoredMembersCount,
  };
}
