import { writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

interface ShiftRow {
  id: string;
  cashier_id: string;
  shift_number: string;
  opened_at: string;
  closed_at: string | null;
  initial_cash: number;
  cash_sales: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  status: 'open' | 'closed';
  notes: string | null;
  created_at: string;
  cashier_name: string | null;
}

interface ShiftSaleRow {
  id: string;
  shift_id: string | null;
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
  sale_status: string;
}

interface ShiftLiveAgg {
  cash: number;
  deposit: number;
  credit: number;
  total: number;
  count: number;
}

function generateWibShiftNumber(now: Date = new Date()): string {
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const yyyy = wib.getUTCFullYear();
  const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const min = String(wib.getUTCMinutes()).padStart(2, '0');
  const ss = String(wib.getUTCSeconds()).padStart(2, '0');
  return `SHF-${yyyy}${mm}${dd}-${hh}${min}${ss}`;
}

function computeSaleCashPortion(sale: ShiftSaleRow): number {
  const depositVal = Math.max(0, Number(sale.paid_deposit ?? 0));
  const creditVal = Math.max(0, Number(sale.paid_credit ?? 0));
  const totalAmount = Math.max(
    0,
    Number(sale.total_amount ?? Number(sale.paid_cash ?? 0) + depositVal + creditVal)
  );
  const maxCashPortion = Math.max(0, totalAmount - (depositVal + creditVal));
  const cashVal = Math.max(0, Number(sale.paid_cash ?? 0));

  if (cashVal > 0) {
    return Math.min(cashVal, maxCashPortion);
  }
  if (depositVal === 0 && creditVal === 0 && sale.payment_scheme === 'cash') {
    return totalAmount;
  }
  return 0;
}

async function aggregateLiveShiftSales(
  db: D1Database,
  shiftIds: string[]
): Promise<Map<string, ShiftLiveAgg>> {
  const aggMap = new Map<string, ShiftLiveAgg>();
  if (shiftIds.length === 0) return aggMap;

  const CHUNK_SIZE = 80;
  for (let i = 0; i < shiftIds.length; i += CHUNK_SIZE) {
    const slice = shiftIds.slice(i, i + CHUNK_SIZE);
    const placeholders = slice.map(() => '?').join(', ');
    const salesRes = await db
      .prepare(
        `SELECT
           id, shift_id, total_amount, paid_cash, paid_deposit, paid_credit,
           payment_scheme, sale_status
         FROM sales
         WHERE shift_id IN (${placeholders})
           AND LOWER(COALESCE(sale_status, 'completed')) NOT IN ('cancelled', 'parked')`
      )
      .bind(...slice)
      .all<ShiftSaleRow>();

    for (const s of salesRes.results ?? []) {
      if (!s.shift_id) continue;
      const cur = aggMap.get(s.shift_id) || {
        cash: 0,
        deposit: 0,
        credit: 0,
        total: 0,
        count: 0,
      };
      const depositVal = Math.max(0, Number(s.paid_deposit ?? 0));
      const creditVal = Math.max(0, Number(s.paid_credit ?? 0));
      const totalAmount = Math.max(0, Number(s.total_amount ?? 0));
      const cashVal = computeSaleCashPortion(s);

      cur.cash += cashVal;
      cur.deposit += depositVal;
      cur.credit += creditVal;
      cur.total += totalAmount;
      if (cashVal > 0 || totalAmount > 0) {
        cur.count += 1;
      }
      aggMap.set(s.shift_id, cur);
    }
  }

  return aggMap;
}

function enrichShiftRow(row: ShiftRow, agg?: ShiftLiveAgg) {
  const initialCash = Math.max(0, Number(row.initial_cash ?? 0));
  const snapshotCash = Math.max(0, Number(row.cash_sales ?? 0));
  const actualCash = Math.max(0, Number(row.actual_cash ?? 0));
  const liveCash = agg?.cash ?? 0;
  const depositSales = agg?.deposit ?? 0;
  const creditSales = agg?.credit ?? 0;
  const nonCashSales = depositSales + creditSales;
  const transactionCount = agg?.count ?? 0;
  const isOpen = row.status === 'open' || !row.closed_at;

  const cashSales = isOpen
    ? liveCash
    : snapshotCash === 0 && liveCash > 0
    ? liveCash
    : snapshotCash;

  const expectedCash = initialCash + cashSales;
  const totalSales =
    agg && agg.total > 0 ? Math.max(agg.total, cashSales + nonCashSales) : cashSales + nonCashSales;
  const difference = isOpen ? 0 : actualCash - expectedCash;

  return {
    id: row.id,
    cashier_id: row.cashier_id,
    cashier_name: row.cashier_name ?? 'Kasir POS',
    shift_number: row.shift_number,
    opened_at: row.opened_at,
    closed_at: row.closed_at ?? null,
    initial_cash: initialCash,
    cash_sales: cashSales,
    deposit_sales: depositSales,
    credit_sales: creditSales,
    non_cash_sales: nonCashSales,
    total_sales: totalSales,
    transaction_count: transactionCount,
    expected_cash: expectedCash,
    actual_cash: actualCash,
    difference,
    status: row.status,
    notes: row.notes ?? null,
    created_at: row.created_at,
  };
}

function buildShiftSummary(enriched: ReturnType<typeof enrichShiftRow>) {
  return {
    shiftId: enriched.id,
    initialCash: enriched.initial_cash,
    cashSales: enriched.cash_sales,
    nonCashSales: enriched.non_cash_sales,
    depositSales: enriched.deposit_sales,
    creditSales: enriched.credit_sales,
    totalSales: enriched.total_sales,
    expectedCash: enriched.expected_cash,
    actualCash: enriched.actual_cash,
    difference: enriched.difference,
    transactionCount: enriched.transaction_count,
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const shiftId = (url.searchParams.get('shift_id') || '').trim();
  const activeOnly = (url.searchParams.get('active') || '').trim().toLowerCase() === 'true';
  const cashierIdParam = (url.searchParams.get('cashier_id') || '').trim();
  const startDate = (url.searchParams.get('start_date') || '').trim();
  const endDate = (url.searchParams.get('end_date') || '').trim();
  const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase();

  // Mode 1: Single shift lookup + reconciliation summary
  if (shiftId) {
    const row = await env.DB.prepare(
      `SELECT cs.*, u.full_name AS cashier_name
       FROM cashier_shifts cs
       LEFT JOIN users u ON u.id = cs.cashier_id
       WHERE cs.id = ?
       LIMIT 1`
    )
      .bind(shiftId)
      .first<ShiftRow>();

    if (!row) {
      return jsonResponse({ error: 'Shift kasir tidak ditemukan.' }, 404);
    }

    const aggMap = await aggregateLiveShiftSales(env.DB, [row.id]);
    const enriched = enrichShiftRow(row, aggMap.get(row.id));
    return jsonResponse({ shift: enriched, summary: buildShiftSummary(enriched) }, 200);
  }

  // Mode 2: Active open shift for current/specified cashier
  if (activeOnly) {
    const targetCashierId = cashierIdParam || data.user.id;
    const row = await env.DB.prepare(
      `SELECT cs.*, u.full_name AS cashier_name
       FROM cashier_shifts cs
       LEFT JOIN users u ON u.id = cs.cashier_id
       WHERE cs.status = 'open' AND cs.cashier_id = ?
       ORDER BY cs.opened_at DESC
       LIMIT 1`
    )
      .bind(targetCashierId)
      .first<ShiftRow>();

    if (!row) {
      return jsonResponse({ shift: null }, 200);
    }

    const aggMap = await aggregateLiveShiftSales(env.DB, [row.id]);
    const enriched = enrichShiftRow(row, aggMap.get(row.id));
    return jsonResponse({ shift: enriched, summary: buildShiftSummary(enriched) }, 200);
  }

  // Mode 3: Shift history with live sales aggregation
  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (cashierIdParam && cashierIdParam !== 'all') {
    whereClauses.push('cs.cashier_id = ?');
    bindings.push(cashierIdParam);
  }

  if (statusFilter === 'open' || statusFilter === 'closed') {
    whereClauses.push('cs.status = ?');
    bindings.push(statusFilter);
  }

  const startIso = startDate ? new Date(`${startDate}T00:00:00+07:00`).toISOString() : '';
  const endIso = endDate ? new Date(`${endDate}T23:59:59.999+07:00`).toISOString() : '';

  if (startIso && endIso) {
    whereClauses.push(
      `((cs.opened_at >= ? AND cs.opened_at <= ?)
        OR (cs.closed_at IS NOT NULL AND cs.closed_at >= ? AND cs.closed_at <= ?)
        OR EXISTS (
          SELECT 1 FROM sales sx
          WHERE sx.shift_id = cs.id
            AND sx.transaction_date BETWEEN ? AND ?
            AND LOWER(COALESCE(sx.sale_status, 'completed')) NOT IN ('cancelled', 'parked')
        ))`
    );
    bindings.push(startIso, endIso, startIso, endIso, startDate, endDate);
  } else if (startIso) {
    whereClauses.push(
      `(cs.opened_at >= ?
        OR (cs.closed_at IS NOT NULL AND cs.closed_at >= ?)
        OR EXISTS (
          SELECT 1 FROM sales sx
          WHERE sx.shift_id = cs.id
            AND sx.transaction_date >= ?
            AND LOWER(COALESCE(sx.sale_status, 'completed')) NOT IN ('cancelled', 'parked')
        ))`
    );
    bindings.push(startIso, startIso, startDate);
  } else if (endIso) {
    whereClauses.push(
      `(cs.opened_at <= ?
        OR (cs.closed_at IS NOT NULL AND cs.closed_at <= ?)
        OR EXISTS (
          SELECT 1 FROM sales sx
          WHERE sx.shift_id = cs.id
            AND sx.transaction_date <= ?
            AND LOWER(COALESCE(sx.sale_status, 'completed')) NOT IN ('cancelled', 'parked')
        ))`
    );
    bindings.push(endIso, endIso, endDate);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const res = await env.DB.prepare(
    `SELECT cs.*, u.full_name AS cashier_name
     FROM cashier_shifts cs
     LEFT JOIN users u ON u.id = cs.cashier_id
     ${whereSql}
     ORDER BY cs.opened_at DESC`
  )
    .bind(...bindings)
    .all<ShiftRow>();

  const rows = res.results ?? [];
  const aggMap = await aggregateLiveShiftSales(
    env.DB,
    rows.map((r) => r.id)
  );
  const shifts = rows.map((r) => enrichShiftRow(r, aggMap.get(r.id)));

  return jsonResponse({ shifts, total: shifts.length }, 200);
};

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin' && !data.user.can_access_pos) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki akses kasir POS.' },
      403
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const requestedCashierId =
    typeof body.cashier_id === 'string' && body.cashier_id.trim()
      ? body.cashier_id.trim()
      : typeof body.cashierId === 'string' && body.cashierId.trim()
      ? body.cashierId.trim()
      : data.user.id;

  if (requestedCashierId !== data.user.id && data.user.role !== 'admin') {
    return jsonResponse(
      { error: 'Forbidden: Hanya admin yang dapat membuka shift untuk kasir lain.' },
      403
    );
  }

  const initialCash = toIntRupiah(
    body.initial_cash ?? body.opening_cash ?? body.initialCash,
    -1
  );
  if (initialCash < 0) {
    return jsonResponse({ error: 'Modal awal kasir (initial_cash) harus bernilai >= 0.' }, 400);
  }

  const existingOpen = await env.DB.prepare(
    `SELECT id, shift_number
     FROM cashier_shifts
     WHERE cashier_id = ? AND status = 'open'
     LIMIT 1`
  )
    .bind(requestedCashierId)
    .first<{ id: string; shift_number: string }>();

  if (existingOpen) {
    return jsonResponse(
      {
        error: `Kasir masih memiliki shift aktif (${existingOpen.shift_number}) yang belum ditutup. Harap tutup shift tersebut terlebih dahulu.`,
      },
      409
    );
  }

  const notes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
  const now = new Date();
  const nowIso = now.toISOString();
  let shiftNumber = generateWibShiftNumber(now);

  const dupShiftNo = await env.DB.prepare(
    'SELECT id FROM cashier_shifts WHERE shift_number = ? LIMIT 1'
  )
    .bind(shiftNumber)
    .first<{ id: string }>();
  if (dupShiftNo) {
    shiftNumber = `${shiftNumber}-${Math.floor(10 + Math.random() * 90)}`;
  }

  const shiftId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO cashier_shifts (
       id, cashier_id, shift_number, opened_at, closed_at,
       initial_cash, cash_sales, expected_cash, actual_cash, difference,
       status, notes, created_at
     ) VALUES (?, ?, ?, ?, NULL, ?, 0, ?, 0, 0, 'open', ?, ?)`
  )
    .bind(shiftId, requestedCashierId, shiftNumber, nowIso, initialCash, initialCash, notes, nowIso)
    .run();

  const cashierRow =
    requestedCashierId === data.user.id
      ? { full_name: data.user.full_name }
      : await env.DB.prepare('SELECT full_name FROM users WHERE id = ? LIMIT 1')
          .bind(requestedCashierId)
          .first<{ full_name: string }>();

  const shift = enrichShiftRow({
    id: shiftId,
    cashier_id: requestedCashierId,
    shift_number: shiftNumber,
    opened_at: nowIso,
    closed_at: null,
    initial_cash: initialCash,
    cash_sales: 0,
    expected_cash: initialCash,
    actual_cash: 0,
    difference: 0,
    status: 'open',
    notes,
    created_at: nowIso,
    cashier_name: cashierRow?.full_name ?? data.user.full_name,
  });

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'cashier_shifts',
    recordId: shiftId,
    action: 'OPEN_SHIFT',
    newData: shift,
    notes: `Buka shift kasir ${shiftNumber} dengan modal awal Rp ${initialCash.toLocaleString('id-ID')}`,
  });

  return jsonResponse({ shift }, 201);
};

export const onRequestPatch: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin' && !data.user.can_access_pos) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki akses kasir POS.' },
      403
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const shiftId = String(body.shift_id ?? body.shiftId ?? body.id ?? '').trim();
  if (!shiftId) {
    return jsonResponse({ error: 'shift_id wajib diisi.' }, 400);
  }

  const actualCash = toIntRupiah(
    body.actual_cash ?? body.closing_cash ?? body.actualCash,
    -1
  );
  if (actualCash < 0) {
    return jsonResponse({ error: 'Uang fisik kasir (actual_cash) harus bernilai >= 0.' }, 400);
  }

  const shiftRow = await env.DB.prepare(
    `SELECT cs.*, u.full_name AS cashier_name
     FROM cashier_shifts cs
     LEFT JOIN users u ON u.id = cs.cashier_id
     WHERE cs.id = ?
     LIMIT 1`
  )
    .bind(shiftId)
    .first<ShiftRow>();

  if (!shiftRow) {
    return jsonResponse({ error: 'Shift kasir tidak ditemukan.' }, 404);
  }

  if (shiftRow.cashier_id !== data.user.id && data.user.role !== 'admin') {
    return jsonResponse(
      { error: 'Forbidden: Hanya pemilik shift atau admin yang dapat menutup shift ini.' },
      403
    );
  }

  if (shiftRow.status === 'closed') {
    return jsonResponse(
      { error: `Shift ${shiftRow.shift_number} sudah ditutup sebelumnya.` },
      409
    );
  }

  const aggMap = await aggregateLiveShiftSales(env.DB, [shiftId]);
  const liveAgg = aggMap.get(shiftId) || {
    cash: 0,
    deposit: 0,
    credit: 0,
    total: 0,
    count: 0,
  };

  const initialCash = Math.max(0, Number(shiftRow.initial_cash ?? 0));
  const cashSales = liveAgg.cash;
  const expectedCash = initialCash + cashSales;
  const difference = actualCash - expectedCash;
  const closedAt = new Date().toISOString();
  const notes =
    body.notes !== undefined
      ? typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : null
      : shiftRow.notes;

  const updRes = await env.DB.prepare(
    `UPDATE cashier_shifts
     SET closed_at = ?,
         cash_sales = ?,
         expected_cash = ?,
         actual_cash = ?,
         difference = ?,
         status = 'closed',
         notes = ?
     WHERE id = ? AND status = 'open'`
  )
    .bind(closedAt, cashSales, expectedCash, actualCash, difference, notes, shiftId)
    .run();

  if (Number(updRes.meta?.changes ?? 0) === 0) {
    return jsonResponse({ error: 'Shift sudah ditutup oleh proses lain.' }, 409);
  }

  const updatedShift = enrichShiftRow(
    {
      ...shiftRow,
      closed_at: closedAt,
      cash_sales: cashSales,
      expected_cash: expectedCash,
      actual_cash: actualCash,
      difference,
      status: 'closed',
      notes,
    },
    liveAgg
  );

  const summary = buildShiftSummary(updatedShift);

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'cashier_shifts',
    recordId: shiftId,
    action: 'CLOSE_SHIFT',
    oldData: { status: 'open', initial_cash: initialCash },
    newData: { status: 'closed', cash_sales: cashSales, expected_cash: expectedCash, actual_cash: actualCash, difference },
    notes: `Tutup shift ${shiftRow.shift_number}: Expected Rp ${expectedCash.toLocaleString('id-ID')}, Actual Rp ${actualCash.toLocaleString('id-ID')}, Selisih Rp ${difference.toLocaleString('id-ID')}`,
  });

  return jsonResponse({ shift: updatedShift, summary }, 200);
};
