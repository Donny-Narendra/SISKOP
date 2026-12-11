import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  getEffectivePeriodDateIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  extractValidYmd,
  markFiscalMonthDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface CashFlowRow {
  id: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_by: string | null;
  created_at: string;
}

const SYSTEM_LINKED_CATEGORIES = new Set<string>([
  'SALDO_AWAL_SIMPANAN',
  'SALDO_AWAL',
  'PENJUALAN_POS',
  'PENJUALAN_KASIR_TUNAI',
  'MODAL_KASIR_AWAL',
  'PENUTUPAN_KASIR',
  'PELUNASAN_BON_TOKO',
  'PENCAIRAN_PINJAMAN',
  'ANGSURAN_PINJAMAN',
  'ANGSURAN_PEMBIAYAAN',
  'ANGSURAN_PEMBIAYAAN_BARANG',
  'PEMBAYARAN_PINJAMAN',
  'PELUNASAN_PINJAMAN',
  'LOAN_REPAYMENT',
  'SIMPANAN',
  'SETORAN_SIMPANAN',
  'SETORAN_ANGGOTA',
  'PENARIKAN_SIMPANAN',
  'PENCAIRAN_SIMPANAN',
  'PENARIKAN_LEBARAN',
  'PENCAIRAN_LEBARAN',
  'TALANGAN_GAGAL_DEBET',
  'PELUNASAN_GAGAL_DEBET',
  'KLIRING_ANGGOTA_KELUAR',
  'PEMBELIAN_STOK',
  'RESTOCK_SUPPLIER',
  'PEMBELIAN_BARANG',
  'PEMBAGIAN_SHU_RAT',
  'KOREKSI_TAHUN_LALU',
  'OPENING_BALANCE_NEW_YEAR',
]);

function normalizeCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[-\s]+/g, '_');
}

function isSystemLinkedCategory(category?: string | null): boolean {
  const catKey = normalizeCategoryKey(category);
  if (!catKey) return false;
  return catKey.startsWith('SALDO_AWAL') || SYSTEM_LINKED_CATEGORIES.has(catKey);
}

function isSystemLinkedCashFlow(
  row: Pick<CashFlowRow, 'reference_id' | 'category'>
): boolean {
  if (row.reference_id && String(row.reference_id).trim() !== '') {
    return true;
  }
  return isSystemLinkedCategory(row.category);
}

function normalizeYmdInput(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return trimmed;
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { env, data, params } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const id = String(params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID entri arus kas wajib diisi.' }, 400);
  }

  const existing = await env.DB.prepare(
    `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
     FROM cash_flow
     WHERE id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<CashFlowRow>();

  if (!existing) {
    return jsonResponse({ error: 'Entri arus kas tidak ditemukan.' }, 404);
  }

  return jsonResponse({
    entry: {
      ...existing,
      amount: toIntRupiah(existing.amount, 0),
    },
    isSystemLinked: isSystemLinkedCashFlow(existing),
  });
};

async function handleUpdate(context: Parameters<AppPagesFunction>[0]): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { request, env, data, params } = context;
  const id = String(params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID entri arus kas wajib diisi.' }, 400);
  }

  const existing = await env.DB.prepare(
    `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
     FROM cash_flow
     WHERE id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<CashFlowRow>();

  if (!existing) {
    return jsonResponse({ error: 'Entri arus kas tidak ditemukan.' }, 404);
  }

  if (isSystemLinkedCashFlow(existing)) {
    return jsonResponse(
      {
        error:
          'Entri arus kas yang terhubung dengan transaksi sistem tidak dapat diubah secara manual.',
      },
      409
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  let nextDirection: 'in' | 'out' = existing.direction;
  if (body.direction !== undefined) {
    const dir = String(body.direction).trim().toLowerCase();
    if (dir !== 'in' && dir !== 'out') {
      return jsonResponse(
        { error: 'Arah arus kas (direction) wajib bernilai "in" atau "out".' },
        400
      );
    }
    nextDirection = dir;
  }

  let nextAmount = toIntRupiah(existing.amount, 0);
  if (body.amount !== undefined) {
    const parsed = toIntRupiah(body.amount, 0);
    if (parsed <= 0) {
      return jsonResponse(
        { error: 'Nominal arus kas harus lebih besar dari Rp 0.' },
        400
      );
    }
    nextAmount = parsed;
  }

  let nextCategory = existing.category;
  if (body.category !== undefined) {
    const cat = typeof body.category === 'string' ? body.category.trim() : '';
    if (!cat) {
      return jsonResponse({ error: 'Kategori arus kas wajib diisi.' }, 400);
    }
    if (isSystemLinkedCategory(cat)) {
      return jsonResponse(
        {
          error:
            'Kategori sistem tidak dapat ditetapkan pada entri arus kas manual.',
        },
        400
      );
    }
    nextCategory = cat;
  }

  let nextDescription = existing.description;
  if (body.description !== undefined) {
    nextDescription =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : null;
  }

  let nextTransactionDate = existing.transaction_date;
  const rawTxDate = body.transaction_date ?? body.transactionDate;
  if (rawTxDate !== undefined && rawTxDate !== null && String(rawTxDate).trim() !== '') {
    const normalized = normalizeYmdInput(String(rawTxDate));
    if (!normalized) {
      return jsonResponse({ error: 'Format transaction_date wajib YYYY-MM-DD.' }, 400);
    }
    nextTransactionDate = normalized;
  } else if (body.period_year !== undefined || body.periodYear !== undefined) {
    const py = Math.trunc(Number(body.period_year ?? body.periodYear));
    const pm = Math.trunc(Number(body.period_month ?? body.periodMonth));
    if (
      !Number.isInteger(py) ||
      py < 1900 ||
      py > 2100 ||
      !Number.isInteger(pm) ||
      pm < 1 ||
      pm > 12
    ) {
      return jsonResponse({ error: 'Parameter period_year / period_month tidak valid.' }, 400);
    }
    nextTransactionDate = getEffectivePeriodDateIso(py, pm);
  }

  await env.DB.prepare(
    `UPDATE cash_flow
     SET direction = ?,
         amount = ?,
         category = ?,
         description = ?,
         transaction_date = ?
     WHERE id = ?`
  )
    .bind(
      nextDirection,
      nextAmount,
      nextCategory,
      nextDescription,
      nextTransactionDate,
      id
    )
    .run();

  const existingEffDate =
    extractValidYmd(existing.transaction_date) || extractValidYmd(existing.created_at);
  await markFiscalMonthDirtySafe(
    env.DB,
    pickEarliestDate(existingEffDate, nextTransactionDate)
  );

  const updated: CashFlowRow = {
    ...existing,
    direction: nextDirection,
    amount: nextAmount,
    category: nextCategory,
    description: nextDescription,
    transaction_date: nextTransactionDate,
  };

  await writeAuditLog(env.DB, {
    userId: data.user!.id,
    userEmail: data.user!.email,
    performerName: data.user!.full_name,
    tableName: 'cash_flow',
    recordId: id,
    action: 'UPDATE_MANUAL_CASH_FLOW',
    oldData: existing,
    newData: updated,
    notes: `Perbarui entri arus kas manual (${updated.category}: Rp ${updated.amount.toLocaleString('id-ID')})`,
  });

  return jsonResponse({ success: true, entry: updated });
}

export const onRequestPut: AppPagesFunction = async (context) => handleUpdate(context);
export const onRequestPatch: AppPagesFunction = async (context) => handleUpdate(context);

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env, data, params } = context;
  const id = String(params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID entri arus kas wajib diisi.' }, 400);
  }

  const existing = await env.DB.prepare(
    `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
     FROM cash_flow
     WHERE id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<CashFlowRow>();

  if (!existing) {
    return jsonResponse({ error: 'Entri arus kas tidak ditemukan.' }, 404);
  }

  if (isSystemLinkedCashFlow(existing)) {
    return jsonResponse(
      {
        error:
          'Entri arus kas yang terhubung dengan transaksi sistem tidak dapat dihapus secara manual.',
      },
      409
    );
  }

  const delRes = await env.DB.prepare('DELETE FROM cash_flow WHERE id = ?')
    .bind(id)
    .run();

  if (Number(delRes.meta?.changes ?? 0) === 0) {
    return jsonResponse({ error: 'Entri arus kas tidak ditemukan.' }, 404);
  }

  const existingEffDate =
    extractValidYmd(existing.transaction_date) || extractValidYmd(existing.created_at);
  await markFiscalMonthDirtySafe(env.DB, existingEffDate);

  await writeAuditLog(env.DB, {
    userId: data.user!.id,
    userEmail: data.user!.email,
    performerName: data.user!.full_name,
    tableName: 'cash_flow',
    recordId: id,
    action: 'DELETE_MANUAL_CASH_FLOW',
    oldData: existing,
    notes: `Hapus entri arus kas manual (${existing.category}: Rp ${toIntRupiah(existing.amount, 0).toLocaleString('id-ID')})`,
  });

  return jsonResponse({ success: true, deletedId: id });
};
