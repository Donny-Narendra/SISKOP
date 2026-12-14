import { parseFlexibleCreditAdditionsJson } from '../../../../src/shared/engines/flexibleCreditEngine';
import { jsonResponse } from '../../../lib/auth';
import type { AppPagesFunction } from '../../../lib/types';

interface SaleRow {
  id: string;
  sale_number: string;
  member_id: string | null;
  cashier_id: string | null;
  shift_id: string | null;
  subtotal: number;
  discount: number;
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
  sale_status: string;
  transaction_date: string | null;
  period_year: number | null;
  period_month: number | null;
  notes: string | null;
  created_at: string;
}

interface SaleItemJoinedRow {
  id: string;
  sale_id: string;
  product_id: string | null;
  product_name: string;
  qty: number;
  price: number;
  buy_price: number;
  subtotal: number;
  product_sku: string | null;
  product_unit: string | null;
  product_master_name: string | null;
}

export const onRequestGet: AppPagesFunction = async ({ params, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const saleId = String(params.id || '').trim();
  if (!saleId) {
    return jsonResponse({ error: 'ID transaksi penjualan tidak valid.' }, 400);
  }

  const sale = await env.DB.prepare('SELECT * FROM sales WHERE id = ? LIMIT 1')
    .bind(saleId)
    .first<SaleRow>();

  if (!sale) {
    return jsonResponse({ error: 'Data transaksi penjualan tidak ditemukan.' }, 404);
  }

  const paidCredit = Math.max(0, Number(sale.paid_credit ?? 0));
  const saleNumber = sale.sale_number || sale.id;

  const [itemsRes, memberRow, cashierRow, bonCreditsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         si.id,
         si.sale_id,
         si.product_id,
         si.product_name,
         si.qty,
         si.price,
         si.buy_price,
         si.subtotal,
         p.sku AS product_sku,
         p.unit AS product_unit,
         p.name AS product_master_name
       FROM sale_items si
       LEFT JOIN products p ON p.id = si.product_id
       WHERE si.sale_id = ?
       ORDER BY si.created_at ASC`
    )
      .bind(saleId)
      .all<SaleItemJoinedRow>(),
    sale.member_id
      ? env.DB.prepare(
          'SELECT id, nomor_referensi, nrp, nama, satker FROM anggota WHERE id = ? LIMIT 1'
        )
          .bind(sale.member_id)
          .first<{
            id: string;
            nomor_referensi: string | null;
            nrp: string | null;
            nama: string;
            satker: string | null;
          }>()
      : Promise.resolve(null),
    sale.cashier_id
      ? env.DB.prepare('SELECT id, full_name FROM users WHERE id = ? LIMIT 1')
          .bind(sale.cashier_id)
          .first<{ id: string; full_name: string }>()
      : Promise.resolve(null),
    paidCredit > 0 && sale.member_id
      ? env.DB.prepare(
          `SELECT id, due_date, additions_json
           FROM flexible_credits
           WHERE member_id = ? AND credit_type = 'BON_TOKO'
           ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
                    last_addition_date DESC,
                    id ASC`
        )
          .bind(sale.member_id)
          .all<{ id: string; due_date: string | null; additions_json: string | null }>()
      : Promise.resolve({
          results: [] as Array<{
            id: string;
            due_date: string | null;
            additions_json: string | null;
          }>,
        }),
  ]);

  let creditDueDate: string | null = null;
  if (paidCredit > 0 && sale.member_id) {
    const cleanSaleNumber = String(saleNumber || '').trim();
    const cleanSaleId = String(sale.id || '').trim();
    for (const row of bonCreditsRes.results ?? []) {
      const additions = parseFlexibleCreditAdditionsJson(row.additions_json);
      const matchedEntry = additions.find((entry) => {
        const ref = typeof entry.ref === 'string' ? entry.ref.trim() : '';
        return ref !== '' && (ref === cleanSaleNumber || ref === cleanSaleId);
      });
      if (matchedEntry) {
        creditDueDate = matchedEntry.due_date || row.due_date || null;
        break;
      }
    }
  }

  const items = (itemsRes.results ?? []).map((it, idx) => {
    const qty = Math.max(0, Number(it.qty ?? 0));
    const unitPrice = Math.max(0, Number(it.price ?? 0));
    const subtotal = Math.max(0, Number(it.subtotal ?? qty * unitPrice));
    return {
      id: it.id || `${saleId}-item-${idx}`,
      product_id: it.product_id ?? null,
      product_name: it.product_name || it.product_master_name || '-',
      barcode: it.product_sku ?? null,
      unit: it.product_unit ?? null,
      qty,
      unit_price: unitPrice,
      subtotal,
    };
  });

  const totalAmount = Math.max(0, Number(sale.total_amount ?? 0));
  const discount = Math.max(0, Number(sale.discount ?? 0));
  const paidDeposit = Math.max(0, Number(sale.paid_deposit ?? 0));
  let paidCash = Math.max(0, Number(sale.paid_cash ?? 0));
  if (paidCash === 0 && sale.payment_scheme === 'cash' && paidDeposit === 0 && paidCredit === 0) {
    paidCash = totalAmount;
  }

  const itemsSubtotal = items.reduce((sum, it) => sum + it.subtotal, 0);
  const rawSubtotal = Number(sale.subtotal ?? 0);
  const subtotal =
    rawSubtotal > 0 ? rawSubtotal : itemsSubtotal > 0 ? itemsSubtotal : totalAmount + discount;

  const cashReceived = paidCash;
  const changeAmount = Math.max(0, cashReceived + paidDeposit + paidCredit - totalAmount);

  const receipt = {
    id: sale.id,
    sale_number: saleNumber,
    invoice_number: saleNumber,
    transaction_date: sale.transaction_date ?? null,
    created_at: sale.created_at ?? null,
    completed_at: sale.created_at ?? null,
    cashier_name: cashierRow?.full_name || 'Kasir POS',
    member: memberRow
      ? {
          id: memberRow.id,
          nomor_referensi: memberRow.nomor_referensi ?? null,
          nrp: memberRow.nrp ?? null,
          nama: memberRow.nama || 'Anggota',
          satker: memberRow.satker ?? null,
        }
      : null,
    subtotal,
    discount,
    total_amount: totalAmount,
    paid_cash: paidCash,
    paid_deposit: paidDeposit,
    paid_credit: paidCredit,
    cash_received: cashReceived,
    change_amount: changeAmount,
    payment_scheme: sale.payment_scheme || 'cash',
    sale_status: sale.sale_status || 'completed',
    ...(paidCredit > 0 ? { credit_due_date: creditDueDate } : {}),
    items,
  };

  return jsonResponse({ receipt, ...receipt }, 200);
};
