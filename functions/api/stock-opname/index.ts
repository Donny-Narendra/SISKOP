import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
} from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

export type OpnameCycleStatus = 'active' | 'completed';
export type OpnameTaskStatus =
  | 'pending'
  | 'counted'
  | 'recount_requested'
  | 'recounted'
  | 'resolved';
export type OpnameResolutionChoice = 'use_system' | 'use_observed' | 'use_recount';

export const UNCATEGORIZED_GROUP = 'Tanpa Kategori';

export interface OpnameCycleDto {
  id: string;
  cycle_number: number;
  status: OpnameCycleStatus;
  started_at: string;
  completed_at: string | null;
}

export interface OpnameOperatorDto {
  id: string;
  nama: string;
  email: string | null;
  role: string;
  created_at: string;
  is_active: boolean;
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only_login: boolean;
}

export interface PostCountMutationBreakdownDto {
  pembelian: number;
  pengganti_retur: number;
  penjualan: number;
  retur_supplier: number;
  other_opname: number;
  netDeltaSinceCount: number;
}

interface RawOperatorRow {
  id: string;
  nama: string;
  email: string | null;
  role: string;
  created_at: string;
  is_active: number;
  can_access_pos: number;
  can_access_opname: number;
  opname_only_login: number;
}

interface RawTaskJoinedRow {
  id: string;
  cycle_id: string;
  cycle_number: number;
  slot_index: number;
  product_id: string;
  category_group: string;
  assigned_operator_id: string;
  reassigned_from_operator_id: string | null;
  scheduled_date: string;
  status: OpnameTaskStatus;
  observed_qty: number | null;
  system_stock_snapshot: number | null;
  counted_at: string | null;
  recount_operator_id: string | null;
  recount_qty: number | null;
  recount_system_snapshot: number | null;
  recounted_at: string | null;
  resolution_choice: OpnameResolutionChoice | null;
  final_approved_qty: number | null;
  applied_delta: number;
  unit_cost_snapshot: number;
  variance_value: number;
  resolved_by: string | null;
  resolved_at: string | null;
  notes: string | null;
  created_at: string;
  sku: string | null;
  product_name: string | null;
  unit: string | null;
  current_system_stock: number | null;
  current_buy_price: number | null;
  assigned_operator_name: string | null;
  assigned_operator_is_active: number | null;
  reassigned_from_operator_name: string | null;
  reassigned_from_operator_is_active: number | null;
  recount_operator_name: string | null;
  recount_operator_is_active: number | null;
}

interface RawBlindTaskRow {
  id: string;
  cycle_id: string;
  cycle_number: number;
  slot_index: number;
  product_id: string;
  category_group: string;
  assigned_operator_id: string;
  reassigned_from_operator_id: string | null;
  scheduled_date: string;
  status: OpnameTaskStatus;
  observed_qty: number | null;
  counted_at: string | null;
  recount_operator_id: string | null;
  recount_qty: number | null;
  recounted_at: string | null;
  notes: string | null;
  sku: string | null;
  product_name: string | null;
  unit: string | null;
  reassigned_from_name: string | null;
}

interface RawMutationLite {
  mutation_id: string;
  mutation_date: string;
  product_id: string;
  mutation_type: string;
  reference_number: string | null;
  qty_in: number;
  qty_out: number;
}

interface RawTaskMini {
  id: string;
  status: string;
  assigned_operator_id: string;
  reassigned_from_operator_id: string | null;
  recount_operator_id: string | null;
  scheduled_date: string;
  slot_index: number;
}

interface RawTaskRow {
  id: string;
  cycle_id: string;
  cycle_number: number;
  slot_index: number;
  product_id: string;
  category_group: string;
  assigned_operator_id: string;
  reassigned_from_operator_id: string | null;
  scheduled_date: string;
  status: OpnameTaskStatus;
  observed_qty: number | null;
  system_stock_snapshot: number | null;
  counted_at: string | null;
  recount_operator_id: string | null;
  recount_qty: number | null;
  recount_system_snapshot: number | null;
  recounted_at: string | null;
  resolution_choice: OpnameResolutionChoice | null;
  final_approved_qty: number | null;
  applied_delta: number;
  unit_cost_snapshot: number;
  variance_value: number;
  resolved_by: string | null;
  resolved_at: string | null;
  notes: string | null;
  created_at: string;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function getJakartaDateFromIso(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return iso.slice(0, 10);
  }
  return getTodayJakartaIso(dt);
}

function getDaysAgoJakartaIso(days: number): string {
  const today = getTodayJakartaIso();
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().slice(0, 10);
}

function resolveOperatorIndexForSlot(
  slotIndex: number,
  cycleNumber: number,
  operatorCount: number
): number {
  if (operatorCount <= 0) return 0;
  const shift = Math.max(0, cycleNumber - 1);
  return (((slotIndex + shift) % operatorCount) + operatorCount) % operatorCount;
}

function normalizeMutationDateIso(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(trimmed)) {
    return trimmed;
  }
  const sqliteMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/);
  if (sqliteMatch) {
    const dt = new Date(`${sqliteMatch[1]}T${sqliteMatch[2]}Z`);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00.000Z`;
  }
  const dt = new Date(trimmed);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toISOString();
  }
  return trimmed;
}

const SQL_IN_CHUNK_SIZE = 80;

function chunkStrings(items: string[], size = SQL_IN_CHUNK_SIZE): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function fetchAdjustmentRefsByTaskIds(
  db: D1Database,
  taskIds: string[]
): Promise<Map<string, string>> {
  const taskRefMap = new Map<string, string>();
  const uniqueIds = Array.from(new Set(taskIds.filter(Boolean)));
  if (uniqueIds.length === 0) return taskRefMap;

  const chunks = chunkStrings(uniqueIds);
  const results = await Promise.all(
    chunks.map((chunk) => {
      const placeholders = chunk.map(() => '?').join(', ');
      return db
        .prepare(
          `SELECT task_id, reference_no
           FROM stock_opname_adjustments
           WHERE task_id IN (${placeholders})`
        )
        .bind(...chunk)
        .all<{ task_id: string; reference_no: string }>();
    })
  );

  for (const res of results) {
    for (const a of res.results ?? []) {
      taskRefMap.set(String(a.task_id), String(a.reference_no));
    }
  }
  return taskRefMap;
}

async function fetchPostCountMutationsForProducts(
  db: D1Database,
  productIds: string[],
  earliestIso: string
): Promise<RawMutationLite[]> {
  const uniqueProductIds = Array.from(new Set(productIds.filter(Boolean)));
  if (uniqueProductIds.length === 0 || !earliestIso) return [];

  const startYmd = earliestIso.slice(0, 10);
  const chunks = chunkStrings(uniqueProductIds);

  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const placeholders = chunk.map(() => '?').join(', ');

      const [salesRes, purchasesRes, returnsRes, claimsRes, opnameAdjRes] = await Promise.all([
        db
          .prepare(
            `SELECT
               si.id AS mutation_id,
               s.created_at AS mutation_date,
               si.product_id AS product_id,
               'KELUAR_PENJUALAN' AS mutation_type,
               COALESCE(s.sale_number, '-') AS reference_number,
               0 AS qty_in,
               COALESCE(si.qty, 0) AS qty_out
             FROM sale_items si
             INNER JOIN sales s ON si.sale_id = s.id
             WHERE si.product_id IN (${placeholders})
               AND COALESCE(s.sale_status, 'completed') = 'completed'
               AND s.created_at >= ?`
          )
          .bind(...chunk, startYmd)
          .all<RawMutationLite>(),
        db
          .prepare(
            `SELECT
               pi.id AS mutation_id,
               COALESCE(pu.created_at, pu.purchase_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
               pi.product_id AS product_id,
               'MASUK_PEMBELIAN' AS mutation_type,
               COALESCE(pu.invoice_number, '-') AS reference_number,
               COALESCE(pi.qty, 0) AS qty_in,
               0 AS qty_out
             FROM purchase_items pi
             INNER JOIN purchases pu ON pi.purchase_id = pu.id
             WHERE pi.product_id IN (${placeholders})
               AND (pu.created_at >= ? OR pu.purchase_date >= ?)`
          )
          .bind(...chunk, startYmd, startYmd)
          .all<RawMutationLite>(),
        db
          .prepare(
            `SELECT
               pri.id AS mutation_id,
               COALESCE(pr.created_at, pr.return_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
               pri.product_id AS product_id,
               'KELUAR_RETUR' AS mutation_type,
               COALESCE(pr.return_number, '-') AS reference_number,
               0 AS qty_in,
               COALESCE(pri.qty, 0) AS qty_out
             FROM purchase_return_items pri
             INNER JOIN purchase_returns pr ON pri.return_id = pr.id
             WHERE pri.product_id IN (${placeholders})
               AND (pr.created_at >= ? OR pr.return_date >= ?)`
          )
          .bind(...chunk, startYmd, startYmd)
          .all<RawMutationLite>(),
        db
          .prepare(
            `SELECT
               (pri.id || '-claim') AS mutation_id,
               pr.replacement_received_at AS mutation_date,
               pri.product_id AS product_id,
               'MASUK_KLAIM_PENGGANTI' AS mutation_type,
               COALESCE(pr.return_number, '-') AS reference_number,
               COALESCE(pri.qty, 0) AS qty_in,
               0 AS qty_out
             FROM purchase_return_items pri
             INNER JOIN purchase_returns pr ON pri.return_id = pr.id
             WHERE pri.product_id IN (${placeholders})
               AND pr.claim_status = 'SELESAI_DIGANTI'
               AND pr.replacement_received_at IS NOT NULL
               AND pr.replacement_received_at >= ?`
          )
          .bind(...chunk, startYmd)
          .all<RawMutationLite>(),
        db
          .prepare(
            `SELECT
               (soa.id || '-opname') AS mutation_id,
               soa.created_at AS mutation_date,
               soa.product_id AS product_id,
               'PENYESUAIAN_OPNAME' AS mutation_type,
               COALESCE(soa.reference_no, '-') AS reference_number,
               COALESCE(soa.qty_in, 0) AS qty_in,
               COALESCE(soa.qty_out, 0) AS qty_out
             FROM stock_opname_adjustments soa
             WHERE soa.product_id IN (${placeholders})
               AND soa.created_at >= ?`
          )
          .bind(...chunk, startYmd)
          .all<RawMutationLite>(),
      ]);

      return [
        ...(salesRes.results ?? []),
        ...(purchasesRes.results ?? []),
        ...(returnsRes.results ?? []),
        ...(claimsRes.results ?? []),
        ...(opnameAdjRes.results ?? []),
      ];
    })
  );

  const normalized: RawMutationLite[] = [];
  for (const list of chunkResults) {
    for (const row of list) {
      const isoDate = normalizeMutationDateIso(row.mutation_date);
      if (isoDate && isoDate > earliestIso) {
        normalized.push({
          ...row,
          mutation_date: isoDate,
        });
      }
    }
  }
  return normalized;
}

function calculatePostCountMutations(
  mutations: RawMutationLite[],
  productId: string,
  sinceIso?: string | null,
  excludeReferenceNo?: string | null
): PostCountMutationBreakdownDto {
  const breakdown: PostCountMutationBreakdownDto = {
    pembelian: 0,
    pengganti_retur: 0,
    penjualan: 0,
    retur_supplier: 0,
    other_opname: 0,
    netDeltaSinceCount: 0,
  };

  if (!sinceIso) return breakdown;
  const sinceMs = new Date(sinceIso).getTime();
  if (Number.isNaN(sinceMs)) return breakdown;

  for (const m of mutations) {
    if (String(m.product_id) !== String(productId)) continue;
    if (excludeReferenceNo && m.reference_number === excludeReferenceNo) continue;

    const mMs = new Date(m.mutation_date).getTime();
    if (Number.isNaN(mMs) || mMs <= sinceMs) continue;

    const qtyIn = Number(m.qty_in) || 0;
    const qtyOut = Number(m.qty_out) || 0;

    switch (m.mutation_type) {
      case 'MASUK_PEMBELIAN':
        breakdown.pembelian += qtyIn;
        break;
      case 'MASUK_KLAIM_PENGGANTI':
        breakdown.pengganti_retur += qtyIn;
        break;
      case 'KELUAR_PENJUALAN':
        breakdown.penjualan += qtyOut;
        break;
      case 'KELUAR_RETUR':
        breakdown.retur_supplier += qtyOut;
        break;
      case 'PENYESUAIAN_OPNAME':
        breakdown.other_opname += qtyIn - qtyOut;
        break;
      default:
        break;
    }

    breakdown.netDeltaSinceCount += qtyIn - qtyOut;
  }

  return breakdown;
}

export async function fetchOpnameOperatorsInDb(
  db: D1Database,
  options?: { includeDisabled?: boolean; includeInactive?: boolean }
): Promise<OpnameOperatorDto[]> {
  const res = await db
    .prepare(
      `SELECT
         id,
         full_name AS nama,
         email,
         role,
         created_at,
         is_active,
         can_access_pos,
         can_access_opname,
         opname_only_login
       FROM users
       WHERE role IN ('operator', 'kasir')
       ORDER BY created_at ASC, id ASC`
    )
    .all<RawOperatorRow>();

  const mapped: OpnameOperatorDto[] = (res.results ?? []).map((r) => ({
    id: String(r.id),
    nama: String(r.nama || 'Operator'),
    email: r.email ? String(r.email) : null,
    role: String(r.role || 'operator'),
    created_at: String(r.created_at || ''),
    is_active: Number(r.is_active) === 1,
    can_access_pos: Number(r.can_access_pos) === 1,
    can_access_opname: Number(r.can_access_opname) === 1,
    opname_only_login: Number(r.opname_only_login) === 1,
  }));

  return mapped.filter((op) => {
    if (!options?.includeInactive && !op.is_active) return false;
    if (!options?.includeDisabled && !op.can_access_opname) return false;
    return true;
  });
}

export async function getOrCreateActiveCycleInDb(db: D1Database): Promise<OpnameCycleDto> {
  const activeRow = await db
    .prepare(
      `SELECT id, cycle_number, status, started_at, completed_at
       FROM stock_opname_cycles
       WHERE status = 'active'
       ORDER BY cycle_number DESC
       LIMIT 1`
    )
    .first<OpnameCycleDto>();

  if (activeRow) {
    return {
      ...activeRow,
      cycle_number: Number(activeRow.cycle_number),
    };
  }

  const latestRow = await db
    .prepare('SELECT cycle_number FROM stock_opname_cycles ORDER BY cycle_number DESC LIMIT 1')
    .first<{ cycle_number: number }>();

  const nextCycleNumber = latestRow ? Number(latestRow.cycle_number) + 1 : 1;
  const newId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  try {
    await db
      .prepare(
        `INSERT INTO stock_opname_cycles (id, cycle_number, status, started_at)
         VALUES (?, ?, 'active', ?)`
      )
      .bind(newId, nextCycleNumber, startedAt)
      .run();

    return {
      id: newId,
      cycle_number: nextCycleNumber,
      status: 'active',
      started_at: startedAt,
      completed_at: null,
    };
  } catch {
    const retryRow = await db
      .prepare(
        `SELECT id, cycle_number, status, started_at, completed_at
         FROM stock_opname_cycles
         WHERE status = 'active'
         ORDER BY cycle_number DESC
         LIMIT 1`
      )
      .first<OpnameCycleDto>();

    if (retryRow) {
      return {
        ...retryRow,
        cycle_number: Number(retryRow.cycle_number),
      };
    }
    throw new Error('Gagal membuat siklus opname aktif.');
  }
}

async function advanceToNextCycleInDb(
  db: D1Database,
  currentCycle: OpnameCycleDto
): Promise<OpnameCycleDto> {
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE stock_opname_cycles
       SET status = 'completed', completed_at = ?
       WHERE id = ?`
    )
    .bind(nowIso, currentCycle.id)
    .run();

  const nextCycleNumber = Number(currentCycle.cycle_number) + 1;
  const existingNext = await db
    .prepare(
      `SELECT id, cycle_number, status, started_at, completed_at
       FROM stock_opname_cycles
       WHERE cycle_number = ?
       LIMIT 1`
    )
    .bind(nextCycleNumber)
    .first<OpnameCycleDto>();

  if (existingNext) {
    return {
      ...existingNext,
      cycle_number: Number(existingNext.cycle_number),
    };
  }

  const newId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO stock_opname_cycles (id, cycle_number, status, started_at)
       VALUES (?, ?, 'active', ?)`
    )
    .bind(newId, nextCycleNumber, nowIso)
    .run();

  return {
    id: newId,
    cycle_number: nextCycleNumber,
    status: 'active',
    started_at: nowIso,
    completed_at: null,
  };
}

export async function reassignPendingTasksFromOperatorInDb(
  db: D1Database,
  disabledOperatorId: string,
  todayStr: string = getTodayJakartaIso()
): Promise<number> {
  if (!disabledOperatorId) return 0;

  const enabledOperators = (await fetchOpnameOperatorsInDb(db)).filter(
    (op) => op.id !== disabledOperatorId && op.is_active && op.can_access_opname
  );
  if (enabledOperators.length === 0) return 0;

  const pendingRes = await db
    .prepare(
      `SELECT id, assigned_operator_id, reassigned_from_operator_id, scheduled_date, slot_index
       FROM stock_opname_tasks
       WHERE assigned_operator_id = ?
         AND status = 'pending'
       ORDER BY scheduled_date ASC, slot_index ASC`
    )
    .bind(disabledOperatorId)
    .all<RawTaskMini>();

  const pendingTasks = pendingRes.results ?? [];
  if (pendingTasks.length === 0) return 0;

  const loadMap = new Map<string, number>();
  for (const op of enabledOperators) {
    loadMap.set(op.id, 0);
  }

  const todayRes = await db
    .prepare('SELECT assigned_operator_id FROM stock_opname_tasks WHERE scheduled_date = ?')
    .bind(todayStr)
    .all<{ assigned_operator_id: string }>();

  for (const row of todayRes.results ?? []) {
    const opId = String(row.assigned_operator_id);
    if (loadMap.has(opId)) {
      loadMap.set(opId, (loadMap.get(opId) || 0) + 1);
    }
  }

  const statements: D1PreparedStatement[] = [];
  let reassignedCount = 0;

  for (const task of pendingTasks) {
    const receiver = [...enabledOperators].sort(
      (a, b) => (loadMap.get(a.id) || 0) - (loadMap.get(b.id) || 0)
    )[0];
    if (!receiver) break;

    const reassignedFrom = task.reassigned_from_operator_id || disabledOperatorId;
    statements.push(
      db
        .prepare(
          `UPDATE stock_opname_tasks
           SET assigned_operator_id = ?,
               reassigned_from_operator_id = ?,
               scheduled_date = ?
           WHERE id = ? AND status = 'pending'`
        )
        .bind(receiver.id, reassignedFrom, todayStr, task.id)
    );
    loadMap.set(receiver.id, (loadMap.get(receiver.id) || 0) + 1);
    reassignedCount += 1;
  }

  await executeChunkedBatch(db, statements);
  return reassignedCount;
}

export async function reassignTasksFromInactiveOperatorsInDb(
  db: D1Database,
  todayStr: string = getTodayJakartaIso()
): Promise<{ reassignedCount: number; returnedToQueueCount: number }> {
  const allOps = await fetchOpnameOperatorsInDb(db, {
    includeDisabled: true,
    includeInactive: true,
  });

  const eligibleOperators = allOps.filter(
    (op) => op.is_active && op.can_access_opname
  );
  const ineligibleIdSet = new Set<string>(
    allOps.filter((op) => !op.is_active || !op.can_access_opname).map((op) => op.id)
  );

  const usersRes = await db
    .prepare('SELECT id, is_active, can_access_opname FROM users')
    .all<{ id: string; is_active: number; can_access_opname: number }>();

  for (const u of usersRes.results ?? []) {
    if (Number(u.is_active) === 0 || Number(u.can_access_opname) === 0) {
      ineligibleIdSet.add(String(u.id));
    }
  }

  if (ineligibleIdSet.size === 0) {
    return { reassignedCount: 0, returnedToQueueCount: 0 };
  }

  const openRes = await db
    .prepare(
      `SELECT id, status, assigned_operator_id, reassigned_from_operator_id, recount_operator_id, scheduled_date, slot_index
       FROM stock_opname_tasks
       WHERE status IN ('pending', 'recount_requested')
       ORDER BY scheduled_date ASC, slot_index ASC`
    )
    .all<RawTaskMini>();

  const openTasks = openRes.results ?? [];
  const pendingToHandle = openTasks.filter(
    (t) => t.status === 'pending' && ineligibleIdSet.has(String(t.assigned_operator_id))
  );
  const recountToHandle = openTasks.filter(
    (t) =>
      t.status === 'recount_requested' &&
      t.recount_operator_id &&
      ineligibleIdSet.has(String(t.recount_operator_id))
  );

  if (pendingToHandle.length === 0 && recountToHandle.length === 0) {
    return { reassignedCount: 0, returnedToQueueCount: 0 };
  }

  const statements: D1PreparedStatement[] = [];
  let reassignedCount = 0;
  let returnedToQueueCount = 0;

  if (eligibleOperators.length > 0) {
    const loadMap = new Map<string, number>();
    for (const op of eligibleOperators) {
      loadMap.set(op.id, 0);
    }

    const todayRes = await db
      .prepare('SELECT assigned_operator_id FROM stock_opname_tasks WHERE scheduled_date = ?')
      .bind(todayStr)
      .all<{ assigned_operator_id: string }>();

    for (const row of todayRes.results ?? []) {
      const opId = String(row.assigned_operator_id);
      if (loadMap.has(opId)) {
        loadMap.set(opId, (loadMap.get(opId) || 0) + 1);
      }
    }

    for (const task of pendingToHandle) {
      const receiver = [...eligibleOperators].sort(
        (a, b) => (loadMap.get(a.id) || 0) - (loadMap.get(b.id) || 0)
      )[0];
      if (!receiver) break;

      const reassignedFrom = task.reassigned_from_operator_id || task.assigned_operator_id;
      statements.push(
        db
          .prepare(
            `UPDATE stock_opname_tasks
             SET assigned_operator_id = ?,
                 reassigned_from_operator_id = ?,
                 scheduled_date = ?
             WHERE id = ? AND status = 'pending'`
          )
          .bind(receiver.id, reassignedFrom, todayStr, task.id)
      );
      loadMap.set(receiver.id, (loadMap.get(receiver.id) || 0) + 1);
      reassignedCount += 1;
    }

    for (const task of recountToHandle) {
      const primaryOpId = String(task.assigned_operator_id);
      const receiver = [...eligibleOperators].sort((a, b) => {
        const aIsPrimary = a.id === primaryOpId ? 1 : 0;
        const bIsPrimary = b.id === primaryOpId ? 1 : 0;
        if (aIsPrimary !== bIsPrimary) return aIsPrimary - bIsPrimary;
        return (loadMap.get(a.id) || 0) - (loadMap.get(b.id) || 0);
      })[0];
      if (!receiver) break;

      statements.push(
        db
          .prepare(
            `UPDATE stock_opname_tasks
             SET recount_operator_id = ?
             WHERE id = ? AND status = 'recount_requested'`
          )
          .bind(receiver.id, task.id)
      );
      loadMap.set(receiver.id, (loadMap.get(receiver.id) || 0) + 1);
      reassignedCount += 1;
    }
  } else {
    for (const task of pendingToHandle) {
      statements.push(
        db
          .prepare("DELETE FROM stock_opname_tasks WHERE id = ? AND status = 'pending'")
          .bind(task.id)
      );
      returnedToQueueCount += 1;
    }

    for (const task of recountToHandle) {
      statements.push(
        db
          .prepare(
            `UPDATE stock_opname_tasks
             SET status = 'counted', recount_operator_id = NULL
             WHERE id = ? AND status = 'recount_requested'`
          )
          .bind(task.id)
      );
      returnedToQueueCount += 1;
    }
  }

  await executeChunkedBatch(db, statements);
  return { reassignedCount, returnedToQueueCount };
}

export async function deferMissedOperatorTasksInDb(
  db: D1Database,
  params: {
    todayStr: string;
    quota: number;
    activeOperatorIdsToday: string[];
    allOperators: OpnameOperatorDto[];
  }
): Promise<{ deferredCount: number; todayLoadMap: Map<string, number> }> {
  const { todayStr, quota, activeOperatorIdsToday, allOperators } = params;
  const enabledOperators = allOperators.filter(
    (op) => op.is_active && op.can_access_opname
  );
  const enabledIdSet = new Set(enabledOperators.map((op) => op.id));
  const todayLoadMap = new Map<string, number>();

  for (const op of enabledOperators) {
    todayLoadMap.set(op.id, 0);
  }

  const todayRes = await db
    .prepare('SELECT assigned_operator_id FROM stock_opname_tasks WHERE scheduled_date = ?')
    .bind(todayStr)
    .all<{ assigned_operator_id: string }>();

  for (const row of todayRes.results ?? []) {
    const opId = String(row.assigned_operator_id);
    if (enabledIdSet.has(opId)) {
      todayLoadMap.set(opId, (todayLoadMap.get(opId) || 0) + 1);
    }
  }

  const pastRes = await db
    .prepare(
      `SELECT id, assigned_operator_id, reassigned_from_operator_id, scheduled_date, slot_index
       FROM stock_opname_tasks
       WHERE status = 'pending'
         AND scheduled_date < ?
       ORDER BY scheduled_date ASC, slot_index ASC`
    )
    .bind(todayStr)
    .all<RawTaskMini>();

  const pastPending = pastRes.results ?? [];
  if (pastPending.length === 0) {
    return { deferredCount: 0, todayLoadMap };
  }

  const earliestDate = String(pastPending[0].scheduled_date);
  const shiftRes = await db
    .prepare(
      `SELECT cashier_id, opened_at
       FROM cashier_shifts
       WHERE opened_at >= ? AND opened_at <= ?`
    )
    .bind(`${earliestDate}T00:00:00`, `${todayStr}T23:59:59.999Z`)
    .all<{ cashier_id: string; opened_at: string }>();

  const shiftDateSet = new Set<string>();
  for (const s of shiftRes.results ?? []) {
    if (!s.cashier_id || !s.opened_at) continue;
    shiftDateSet.add(`${s.cashier_id}|${getJakartaDateFromIso(s.opened_at)}`);
  }

  const enabledActiveToday = activeOperatorIdsToday.filter((id) => enabledIdSet.has(id));
  const candidateReceivers =
    enabledActiveToday.length > 0
      ? enabledActiveToday
      : enabledOperators.map((o) => o.id);

  if (candidateReceivers.length === 0) {
    return { deferredCount: 0, todayLoadMap };
  }

  const statements: D1PreparedStatement[] = [];
  let deferredCount = 0;

  for (const task of pastPending) {
    const origOpId = String(task.assigned_operator_id);
    const taskDate = String(task.scheduled_date);
    const hadShiftOnTaskDate = shiftDateSet.has(`${origOpId}|${taskDate}`);

    const eligible = candidateReceivers
      .filter((opId) => (todayLoadMap.get(opId) || 0) < quota)
      .sort((a, b) => {
        const aIsOrig = !hadShiftOnTaskDate && a === origOpId ? 1 : 0;
        const bIsOrig = !hadShiftOnTaskDate && b === origOpId ? 1 : 0;
        if (aIsOrig !== bIsOrig) return aIsOrig - bIsOrig;
        return (todayLoadMap.get(a) || 0) - (todayLoadMap.get(b) || 0);
      });

    if (eligible.length === 0) {
      break;
    }

    const receiverId = eligible[0];
    const reassignedFrom =
      receiverId !== origOpId
        ? task.reassigned_from_operator_id || origOpId
        : task.reassigned_from_operator_id || null;

    statements.push(
      db
        .prepare(
          `UPDATE stock_opname_tasks
           SET assigned_operator_id = ?,
               reassigned_from_operator_id = ?,
               scheduled_date = ?
           WHERE id = ? AND status = 'pending'`
        )
        .bind(receiverId, reassignedFrom, todayStr, task.id)
    );
    todayLoadMap.set(receiverId, (todayLoadMap.get(receiverId) || 0) + 1);
    deferredCount += 1;
  }

  await executeChunkedBatch(db, statements);
  return { deferredCount, todayLoadMap };
}

function computeOperatorKpis(
  operators: OpnameOperatorDto[],
  tasks: RawTaskRow[],
  shifts: Array<{ cashier_id: string; opened_at: string }>
) {
  const shiftDatesByOperator = new Map<string, Set<string>>();
  for (const s of shifts) {
    if (!s.cashier_id || !s.opened_at) continue;
    const dateKey = getJakartaDateFromIso(s.opened_at);
    if (!shiftDatesByOperator.has(s.cashier_id)) {
      shiftDatesByOperator.set(s.cashier_id, new Set());
    }
    shiftDatesByOperator.get(s.cashier_id)!.add(dateKey);
  }

  const rows = operators.map((op) => {
    const opShiftDates = shiftDatesByOperator.get(op.id) ?? new Set<string>();
    const ownedTasks = tasks.filter((t) => t.assigned_operator_id === op.id);
    const reassignedAwayTasks = tasks.filter((t) => t.reassigned_from_operator_id === op.id);

    const scheduledActiveTasks = ownedTasks.filter((t) => {
      if (t.status !== 'pending') return true;
      if (opShiftDates.size === 0) return true;
      return opShiftDates.has(t.scheduled_date);
    });

    let completedOnTimeCount = 0;
    for (const t of scheduledActiveTasks) {
      if (t.status !== 'pending' && t.counted_at) {
        const countedDate = getJakartaDateFromIso(t.counted_at);
        if (countedDate <= t.scheduled_date) {
          completedOnTimeCount += 1;
        }
      }
    }

    const disciplineScore =
      scheduledActiveTasks.length > 0
        ? round1((completedOnTimeCount / scheduledActiveTasks.length) * 100)
        : 100;

    const resolvedPrimaryTasks = ownedTasks.filter(
      (t) =>
        t.status === 'resolved' &&
        t.observed_qty !== null &&
        t.final_approved_qty !== null &&
        t.system_stock_snapshot !== null
    );

    const recountCompletedCount = tasks.filter(
      (t) => t.recount_operator_id === op.id && t.recounted_at !== null
    ).length;

    let accuracySum = 0;
    let reportedDiscrepancies = 0;
    let verifiedRealFindings = 0;
    let falseAlarmCount = 0;
    let missedDiscrepancyCount = 0;

    for (const t of resolvedPrimaryTasks) {
      const observed = Number(t.observed_qty ?? 0);
      const snapshot = Number(t.system_stock_snapshot ?? 0);
      const expectedAtFirstCount =
        t.resolution_choice === 'use_recount'
          ? snapshot + Number(t.applied_delta || 0)
          : Number(t.final_approved_qty ?? snapshot);

      const denom = Math.max(1, Math.abs(expectedAtFirstCount), Math.abs(observed));
      const taskAccuracy = Math.max(
        0,
        100 - (Math.abs(observed - expectedAtFirstCount) / denom) * 100
      );
      accuracySum += taskAccuracy;

      const operatorReportedVariance = observed !== snapshot;
      const realVarianceApproved =
        (t.resolution_choice === 'use_observed' || t.resolution_choice === 'use_recount') &&
        Number(t.applied_delta || 0) !== 0;

      if (operatorReportedVariance) {
        reportedDiscrepancies += 1;
        if (
          realVarianceApproved &&
          (t.resolution_choice === 'use_observed' ||
            Math.sign(observed - snapshot) === Math.sign(t.applied_delta))
        ) {
          verifiedRealFindings += 1;
        } else {
          falseAlarmCount += 1;
        }
      } else if (realVarianceApproved) {
        missedDiscrepancyCount += 1;
      }
    }

    const accuracyScore =
      resolvedPrimaryTasks.length > 0 ? round1(accuracySum / resolvedPrimaryTasks.length) : 0;

    let discoveryScore = 0;
    if (resolvedPrimaryTasks.length > 0) {
      if (reportedDiscrepancies > 0) {
        const precision = verifiedRealFindings / reportedDiscrepancies;
        const missedPenalty = missedDiscrepancyCount * 10;
        discoveryScore = round1(Math.max(0, Math.min(100, precision * 100 - missedPenalty)));
      } else {
        discoveryScore = round1(Math.max(0, 100 - missedDiscrepancyCount * 15));
      }
    }

    const hasEvaluatedWork = resolvedPrimaryTasks.length > 0 || scheduledActiveTasks.length > 0;
    const totalKpiScore = hasEvaluatedWork
      ? round1(accuracyScore * 0.6 + disciplineScore * 0.25 + discoveryScore * 0.15)
      : 0;

    return {
      operator_id: op.id,
      operator_name: op.nama,
      role: op.role,
      isActive: op.is_active !== false,
      total_scheduled_tasks: scheduledActiveTasks.length,
      completed_on_time_count: completedOnTimeCount,
      reassigned_away_count: reassignedAwayTasks.length,
      resolved_primary_count: resolvedPrimaryTasks.length,
      recount_completed_count: recountCompletedCount,
      reported_discrepancies_count: reportedDiscrepancies,
      verified_real_findings_count: verifiedRealFindings,
      false_alarm_count: falseAlarmCount,
      missed_discrepancy_count: missedDiscrepancyCount,
      accuracy_score: accuracyScore,
      discipline_score: disciplineScore,
      discovery_score: discoveryScore,
      total_kpi_score: totalKpiScore,
    };
  });

  return rows.sort((a, b) => {
    if (b.total_kpi_score !== a.total_kpi_score) return b.total_kpi_score - a.total_kpi_score;
    if (b.resolved_primary_count !== a.resolved_primary_count) {
      return b.resolved_primary_count - a.resolved_primary_count;
    }
    return a.operator_name.localeCompare(b.operator_name, 'id');
  });
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const action = (
    url.searchParams.get('action') ||
    url.searchParams.get('mode') ||
    'active_cycle'
  )
    .trim()
    .toLowerCase();

  if (action === 'active_cycle' || action === 'progress') {
    const skipProductCount =
      url.searchParams.get('skip_product_count') === '1' ||
      url.searchParams.get('skip_product_count') === 'true';
    const cycle = await getOrCreateActiveCycleInDb(env.DB);
    const [prodCountRow, tasksRes] = await Promise.all([
      skipProductCount
        ? Promise.resolve(null)
        : env.DB.prepare('SELECT COUNT(*) AS cnt FROM products WHERE is_active = 1').first<{
            cnt: number;
          }>(),
      env.DB.prepare('SELECT status FROM stock_opname_tasks WHERE cycle_id = ?')
        .bind(cycle.id)
        .all<{ status: string }>(),
    ]);

    const taskRows = tasksRes.results ?? [];
    const progress = {
      cycleNumber: Number(cycle.cycle_number),
      totalActiveProducts: skipProductCount ? null : Number(prodCountRow?.cnt ?? 0),
      total_active_products: skipProductCount ? null : Number(prodCountRow?.cnt ?? 0),
      productCountSkipped: skipProductCount,
      product_count_skipped: skipProductCount,
      assignedInCycle: taskRows.length,
      countedOrResolvedInCycle: taskRows.filter((t) => t.status !== 'pending').length,
      resolvedInCycle: taskRows.filter((t) => t.status === 'resolved').length,
    };

    return jsonResponse(
      {
        cycle,
        progress,
        product_count_skipped: skipProductCount,
      },
      200
    );
  }

  if (action === 'operator_blind_tasks') {
    const todayStr = (
      url.searchParams.get('scheduled_date') ||
      url.searchParams.get('today') ||
      getTodayJakartaIso()
    ).trim();
    const requestedOperatorId = (url.searchParams.get('operator_id') || '').trim();
    const targetOperatorId =
      data.user.role === 'admin' && requestedOperatorId ? requestedOperatorId : data.user.id;

    // STRICT BLIND COUNT: Never select or return products.stock, system_stock_snapshot,
    // recount_system_snapshot, unit_cost_snapshot, or buy_price.
    const [dailyRes, recountRes] = await Promise.all([
      env.DB.prepare(
        `SELECT
           t.id,
           t.cycle_id,
           t.cycle_number,
           t.slot_index,
           t.product_id,
           t.category_group,
           t.assigned_operator_id,
           t.reassigned_from_operator_id,
           t.scheduled_date,
           t.status,
           t.observed_qty,
           t.counted_at,
           t.recount_operator_id,
           t.recount_qty,
           t.recounted_at,
           t.notes,
           p.sku,
           p.name AS product_name,
           p.unit,
           u_from.full_name AS reassigned_from_name
         FROM stock_opname_tasks t
         LEFT JOIN products p ON p.id = t.product_id
         LEFT JOIN users u_from ON u_from.id = t.reassigned_from_operator_id
         WHERE t.assigned_operator_id = ?
           AND t.scheduled_date = ?
         ORDER BY t.slot_index ASC`
      )
        .bind(targetOperatorId, todayStr)
        .all<RawBlindTaskRow>(),
      env.DB.prepare(
        `SELECT
           t.id,
           t.cycle_id,
           t.cycle_number,
           t.slot_index,
           t.product_id,
           t.category_group,
           t.assigned_operator_id,
           t.reassigned_from_operator_id,
           t.scheduled_date,
           t.status,
           t.observed_qty,
           t.counted_at,
           t.recount_operator_id,
           t.recount_qty,
           t.recounted_at,
           t.notes,
           p.sku,
           p.name AS product_name,
           p.unit,
           u_from.full_name AS reassigned_from_name
         FROM stock_opname_tasks t
         LEFT JOIN products p ON p.id = t.product_id
         LEFT JOIN users u_from ON u_from.id = t.reassigned_from_operator_id
         WHERE t.recount_operator_id = ?
           AND t.status = 'recount_requested'
         ORDER BY t.scheduled_date ASC`
      )
        .bind(targetOperatorId)
        .all<RawBlindTaskRow>(),
    ]);

    const combinedMap = new Map<string, RawBlindTaskRow & { __isRecountTask: boolean }>();
    for (const row of recountRes.results ?? []) {
      combinedMap.set(String(row.id), { ...row, __isRecountTask: true });
    }
    for (const row of dailyRes.results ?? []) {
      const id = String(row.id);
      if (!combinedMap.has(id)) {
        combinedMap.set(id, {
          ...row,
          __isRecountTask:
            row.status === 'recount_requested' &&
            row.recount_operator_id === targetOperatorId,
        });
      }
    }

    const tasks = Array.from(combinedMap.values())
      .map((t) => {
        const reassignedFromId = t.reassigned_from_operator_id
          ? String(t.reassigned_from_operator_id)
          : null;
        return {
          id: String(t.id),
          cycle_id: String(t.cycle_id),
          cycle_number: Number(t.cycle_number) || 1,
          slot_index: Number(t.slot_index) || 0,
          product_id: String(t.product_id),
          sku: String(t.sku || '-'),
          product_name: String(t.product_name || 'Produk'),
          unit: String(t.unit || 'pcs'),
          category_group: String(t.category_group || UNCATEGORIZED_GROUP),
          scheduled_date: String(t.scheduled_date),
          status: t.status,
          is_reassigned: Boolean(reassignedFromId),
          reassigned_from_name: reassignedFromId
            ? String(t.reassigned_from_name || 'Operator Lain')
            : undefined,
          is_recount_task: Boolean(t.__isRecountTask),
          observed_qty:
            t.observed_qty !== null && t.observed_qty !== undefined
              ? Number(t.observed_qty)
              : null,
          counted_at: t.counted_at ?? null,
          recount_qty:
            t.recount_qty !== null && t.recount_qty !== undefined
              ? Number(t.recount_qty)
              : null,
          recounted_at: t.recounted_at ?? null,
          notes: t.notes ?? null,
        };
      })
      .sort((a, b) => {
        if (a.is_recount_task !== b.is_recount_task) return a.is_recount_task ? -1 : 1;
        return a.slot_index - b.slot_index;
      });

    return jsonResponse({ tasks }, 200);
  }

  if (action === 'comparison_list') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const startDate = (url.searchParams.get('start_date') || '').trim();
    const endDate = (url.searchParams.get('end_date') || '').trim();
    const rawMode = (url.searchParams.get('mode') || '').trim();
    const mode =
      rawMode === 'all' || rawMode === 'custom' || rawMode === 'active_30d'
        ? rawMode
        : startDate || endDate
          ? 'custom'
          : 'active_30d';
    const sinceDate = (url.searchParams.get('since_date') || getDaysAgoJakartaIso(30)).trim();
    const status = (url.searchParams.get('status') || '').trim();
    const operatorId = (url.searchParams.get('operator_id') || '').trim();

    const whereClauses: string[] = [];
    const bindings: unknown[] = [];

    if (mode === 'active_30d') {
      whereClauses.push("(t.status != 'resolved' OR t.scheduled_date >= ?)");
      bindings.push(sinceDate);
    } else if (mode === 'custom') {
      if (startDate) {
        whereClauses.push('t.scheduled_date >= ?');
        bindings.push(startDate);
      }
      if (endDate) {
        whereClauses.push('t.scheduled_date <= ?');
        bindings.push(endDate);
      }
    }

    if (status && status !== 'all') {
      whereClauses.push('t.status = ?');
      bindings.push(status);
    }

    if (operatorId && operatorId !== 'all') {
      whereClauses.push('t.assigned_operator_id = ?');
      bindings.push(operatorId);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const tasksRes = await env.DB.prepare(
      `SELECT
         t.*,
         p.sku,
         p.name AS product_name,
         p.unit,
         p.stock AS current_system_stock,
         p.buy_price AS current_buy_price,
         u_ass.full_name AS assigned_operator_name,
         u_ass.is_active AS assigned_operator_is_active,
         u_rea.full_name AS reassigned_from_operator_name,
         u_rea.is_active AS reassigned_from_operator_is_active,
         u_rec.full_name AS recount_operator_name,
         u_rec.is_active AS recount_operator_is_active
       FROM stock_opname_tasks t
       LEFT JOIN products p ON p.id = t.product_id
       LEFT JOIN users u_ass ON u_ass.id = t.assigned_operator_id
       LEFT JOIN users u_rea ON u_rea.id = t.reassigned_from_operator_id
       LEFT JOIN users u_rec ON u_rec.id = t.recount_operator_id
       ${whereSql}
       ORDER BY t.scheduled_date DESC, t.slot_index ASC`
    )
      .bind(...bindings)
      .all<RawTaskJoinedRow>();

    const tasks = tasksRes.results ?? [];
    if (tasks.length === 0) {
      return jsonResponse({ rows: [] }, 200);
    }

    const taskIds = tasks.map((t) => String(t.id));
    const unresolvedCountedTasks = tasks.filter(
      (t) => t.status !== 'resolved' && Boolean(t.counted_at || t.recounted_at)
    );
    const countTimes = unresolvedCountedTasks
      .map((t) => t.counted_at || t.recounted_at)
      .filter(Boolean)
      .map((iso) => new Date(String(iso)).getTime())
      .filter((ms) => !Number.isNaN(ms));
    const mutationProductIds = Array.from(
      new Set(unresolvedCountedTasks.map((t) => String(t.product_id)).filter(Boolean))
    );

    const [taskRefMap, mutations] = await Promise.all([
      fetchAdjustmentRefsByTaskIds(env.DB, taskIds),
      countTimes.length > 0 && mutationProductIds.length > 0
        ? fetchPostCountMutationsForProducts(
            env.DB,
            mutationProductIds,
            new Date(Math.min(...countTimes)).toISOString()
          )
        : Promise.resolve([] as RawMutationLite[]),
    ]);

    const rows = tasks.map((t) => {
      const currentStock = Number(t.current_system_stock ?? 0);
      const currentBuyPrice = Number(t.current_buy_price ?? t.unit_cost_snapshot ?? 0);
      const ownRefNo = taskRefMap.get(String(t.id)) || null;

      const anchorTime =
        t.status === 'recounted' && t.recounted_at ? t.recounted_at : t.counted_at;
      const mutationsSinceCount =
        t.status === 'resolved'
          ? {
              pembelian: 0,
              pengganti_retur: 0,
              penjualan: 0,
              retur_supplier: 0,
              other_opname: 0,
              netDeltaSinceCount: 0,
            }
          : calculatePostCountMutations(mutations, t.product_id, anchorTime, ownRefNo);

      const observedQty =
        t.observed_qty !== null && t.observed_qty !== undefined
          ? Number(t.observed_qty)
          : null;
      const systemSnapshot =
        t.system_stock_snapshot !== null && t.system_stock_snapshot !== undefined
          ? Number(t.system_stock_snapshot)
          : null;
      const recountQty =
        t.recount_qty !== null && t.recount_qty !== undefined
          ? Number(t.recount_qty)
          : null;
      const recountSnapshot =
        t.recount_system_snapshot !== null && t.recount_system_snapshot !== undefined
          ? Number(t.recount_system_snapshot)
          : null;

      const varianceAtCount =
        observedQty !== null && systemSnapshot !== null
          ? observedQty - systemSnapshot
          : null;

      const recountVariance =
        recountQty !== null && recountSnapshot !== null
          ? recountQty - recountSnapshot
          : null;

      const projectedIfObserved =
        observedQty !== null
          ? observedQty + mutationsSinceCount.netDeltaSinceCount
          : null;

      const projectedIfRecount =
        recountQty !== null
          ? recountQty + mutationsSinceCount.netDeltaSinceCount
          : null;

      const activeDeltaForEstimate =
        t.status === 'resolved'
          ? Number(t.applied_delta || 0)
          : recountVariance !== null
            ? recountVariance
            : varianceAtCount ?? 0;

      const estimatedVarianceValue =
        t.status === 'resolved'
          ? Number(t.variance_value || 0)
          : activeDeltaForEstimate * currentBuyPrice;

      return {
        id: String(t.id),
        cycle_id: String(t.cycle_id),
        cycle_number: Number(t.cycle_number),
        slot_index: Number(t.slot_index),
        product_id: String(t.product_id),
        category_group: String(t.category_group || UNCATEGORIZED_GROUP),
        assigned_operator_id: String(t.assigned_operator_id),
        reassigned_from_operator_id: t.reassigned_from_operator_id ?? null,
        scheduled_date: String(t.scheduled_date),
        status: t.status,
        observed_qty: observedQty,
        system_stock_snapshot: systemSnapshot,
        counted_at: t.counted_at ?? null,
        recount_operator_id: t.recount_operator_id ?? null,
        recount_qty: recountQty,
        recount_system_snapshot: recountSnapshot,
        recounted_at: t.recounted_at ?? null,
        resolution_choice: t.resolution_choice ?? null,
        final_approved_qty:
          t.final_approved_qty !== null && t.final_approved_qty !== undefined
            ? Number(t.final_approved_qty)
            : null,
        applied_delta: Number(t.applied_delta || 0),
        unit_cost_snapshot: Number(t.unit_cost_snapshot || 0),
        variance_value: Number(t.variance_value || 0),
        resolved_by: t.resolved_by ?? null,
        resolved_at: t.resolved_at ?? null,
        notes: t.notes ?? null,
        created_at: String(t.created_at),
        sku: String(t.sku || '-'),
        product_name: String(t.product_name || 'Produk'),
        unit: String(t.unit || 'pcs'),
        current_system_stock: currentStock,
        current_buy_price: currentBuyPrice,
        assigned_operator_name: String(t.assigned_operator_name || 'Operator'),
        assigned_operator_is_active:
          t.assigned_operator_is_active !== null
            ? Number(t.assigned_operator_is_active) === 1
            : true,
        reassigned_from_operator_name: t.reassigned_from_operator_id
          ? String(t.reassigned_from_operator_name || 'Operator Lain')
          : undefined,
        reassigned_from_operator_is_active: t.reassigned_from_operator_id
          ? t.reassigned_from_operator_is_active !== null
            ? Number(t.reassigned_from_operator_is_active) === 1
            : true
          : undefined,
        recount_operator_name: t.recount_operator_id
          ? String(t.recount_operator_name || 'Pengusul Ulang')
          : undefined,
        recount_operator_is_active: t.recount_operator_id
          ? t.recount_operator_is_active !== null
            ? Number(t.recount_operator_is_active) === 1
            : true
          : undefined,
        variance_at_count: varianceAtCount,
        recount_variance: recountVariance,
        mutations_since_count: mutationsSinceCount,
        projected_stock_if_observed: projectedIfObserved,
        projected_stock_if_recount: projectedIfRecount,
        estimated_variance_value: estimatedVarianceValue,
      };
    });

    return jsonResponse({ rows }, 200);
  }

  if (action === 'operator_kpis') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const startDate = (url.searchParams.get('start_date') || getDaysAgoJakartaIso(30)).trim();
    const endDate = (url.searchParams.get('end_date') || getTodayJakartaIso()).trim();

    const [operators, tasksRes, shiftsRes] = await Promise.all([
      fetchOpnameOperatorsInDb(env.DB, {
        includeDisabled: true,
        includeInactive: true,
      }),
      env.DB.prepare(
        `SELECT *
         FROM stock_opname_tasks
         WHERE scheduled_date >= ? AND scheduled_date <= ?`
      )
        .bind(startDate, endDate)
        .all<RawTaskRow>(),
      env.DB.prepare(
        `SELECT cashier_id, opened_at, closed_at, status
         FROM cashier_shifts
         WHERE opened_at >= ? AND opened_at <= ?`
      )
        .bind(`${startDate}T00:00:00`, `${endDate}T23:59:59.999Z`)
        .all<{ cashier_id: string; opened_at: string; closed_at: string | null; status: string }>(),
    ]);

    const kpis = computeOperatorKpis(
      operators,
      tasksRes.results ?? [],
      shiftsRes.results ?? []
    );

    return jsonResponse({ kpis }, 200);
  }

  return jsonResponse({ error: `Action GET '${action}' tidak dikenal.` }, 400);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = String(body.action || '').trim().toLowerCase();

  if (action === 'ensure_daily_tasks' || action === 'generate_schedule') {
    const todayStr =
      String(body.today_str ?? body.todayStr ?? getTodayJakartaIso()).trim() ||
      getTodayJakartaIso();
    const requestedOpId = String(body.operator_id ?? body.operatorId ?? '').trim();
    const isAdmin = data.user.role === 'admin';
    const operatorId = isAdmin ? requestedOpId || undefined : data.user.id;

    const posSettingRow = await env.DB.prepare(
      'SELECT daily_opname_quota FROM pos_settings WHERE id = 1 LIMIT 1'
    ).first<{ daily_opname_quota: number | null }>();

    const rawQuota = Number(posSettingRow?.daily_opname_quota ?? 15);
    const quota = Math.max(1, Math.min(200, Number.isFinite(rawQuota) ? Math.round(rawQuota) : 15));

    if (operatorId) {
      const existingCountRow = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt
         FROM stock_opname_tasks
         WHERE assigned_operator_id = ? AND scheduled_date = ?`
      )
        .bind(operatorId, todayStr)
        .first<{ cnt: number }>();

      if (Number(existingCountRow?.cnt ?? 0) >= quota) {
        const activeCycle = await env.DB.prepare(
          `SELECT id, cycle_number
           FROM stock_opname_cycles
           WHERE status = 'active'
           ORDER BY cycle_number DESC
           LIMIT 1`
        ).first<{ id: string; cycle_number: number }>();

        return jsonResponse(
          {
            cycleNumber: activeCycle?.cycle_number ?? 1,
            cycleId: activeCycle?.id ?? null,
            quota,
            deferredCount: 0,
            assignedCount: 0,
            createdCount: 0,
            totalActiveProducts: 0,
            cycleAssignedCount: 0,
            operatorsCount: 1,
            skippedReason: 'quota_already_filled',
          },
          200
        );
      }
    }

    const handover = await reassignTasksFromInactiveOperatorsInDb(env.DB, todayStr);

    const allOperators = await fetchOpnameOperatorsInDb(env.DB);
    if (allOperators.length === 0) {
      return jsonResponse(
        {
          cycleNumber: 1,
          cycleId: null,
          quota,
          deferredCount: handover.reassignedCount,
          assignedCount: 0,
          totalActiveProducts: 0,
          cycleAssignedCount: 0,
          operatorsCount: 0,
        },
        200
      );
    }

    const todayShiftRes = await env.DB.prepare(
      `SELECT cashier_id, status, opened_at
       FROM cashier_shifts
       WHERE status = 'open' OR opened_at >= ?`
    )
      .bind(`${todayStr}T00:00:00`)
      .all<{ cashier_id: string; status: string; opened_at: string }>();

    const operatorIdSet = new Set(allOperators.map((o) => o.id));
    const activeTodaySet = new Set<string>();
    for (const s of todayShiftRes.results ?? []) {
      const cid = String(s.cashier_id || '');
      if (operatorIdSet.has(cid)) {
        const openedDate = s.opened_at ? getJakartaDateFromIso(s.opened_at) : '';
        if (s.status === 'open' || openedDate === todayStr) {
          activeTodaySet.add(cid);
        }
      }
    }

    if (operatorId && operatorIdSet.has(operatorId)) {
      activeTodaySet.add(operatorId);
    }

    if (!operatorId && activeTodaySet.size > 0) {
      for (const op of allOperators) {
        if (op.opname_only_login || !op.can_access_pos) {
          activeTodaySet.add(op.id);
        }
      }
    }

    const targetOperatorIds =
      activeTodaySet.size > 0
        ? allOperators.filter((o) => activeTodaySet.has(o.id)).map((o) => o.id)
        : allOperators.map((o) => o.id);

    const { deferredCount, todayLoadMap } = await deferMissedOperatorTasksInDb(env.DB, {
      todayStr,
      quota,
      activeOperatorIdsToday: targetOperatorIds,
      allOperators,
    });

    const [prodRes, catRes] = await Promise.all([
      env.DB.prepare(
        `SELECT id, sku, name, unit, category_id, buy_price, stock, is_active
         FROM products
         WHERE is_active = 1`
      ).all<{
        id: string;
        sku: string;
        name: string;
        unit: string;
        category_id: string | null;
        buy_price: number;
        stock: number;
        is_active: number;
      }>(),
      env.DB.prepare('SELECT id, name FROM product_categories').all<{
        id: string;
        name: string;
      }>(),
    ]);

    const categoryMap = new Map<string, string>();
    for (const c of catRes.results ?? []) {
      if (c.id) categoryMap.set(String(c.id), String(c.name || '').trim());
    }

    const sortedActive = (prodRes.results ?? [])
      .map((p) => {
        const rawCat = p.category_id ? categoryMap.get(String(p.category_id)) : undefined;
        const trimmed = (rawCat || '').trim();
        return {
          product: p,
          categoryGroup: trimmed.length > 0 ? trimmed : UNCATEGORIZED_GROUP,
        };
      })
      .sort((a, b) => {
        const aUncat = a.categoryGroup === UNCATEGORIZED_GROUP;
        const bUncat = b.categoryGroup === UNCATEGORIZED_GROUP;
        if (aUncat !== bUncat) return aUncat ? 1 : -1;

        const catCmp = a.categoryGroup.localeCompare(b.categoryGroup, 'id', {
          sensitivity: 'base',
          numeric: true,
        });
        if (catCmp !== 0) return catCmp;

        const nameCmp = (a.product.name || '').localeCompare(b.product.name || '', 'id', {
          sensitivity: 'base',
          numeric: true,
        });
        if (nameCmp !== 0) return nameCmp;

        return String(a.product.id).localeCompare(String(b.product.id));
      })
      .map((item, idx) => ({ ...item, slotIndex: idx }));

    let cycle = await getOrCreateActiveCycleInDb(env.DB);
    if (sortedActive.length === 0) {
      return jsonResponse(
        {
          cycleNumber: cycle.cycle_number,
          cycleId: cycle.id,
          quota,
          deferredCount: handover.reassignedCount + deferredCount,
          assignedCount: 0,
          totalActiveProducts: 0,
          cycleAssignedCount: 0,
          operatorsCount: allOperators.length,
        },
        200
      );
    }

    let totalInserted = 0;
    let cycleAssignedCount = 0;

    for (let pass = 0; pass < 2; pass++) {
      const existingRes = await env.DB.prepare(
        'SELECT product_id FROM stock_opname_tasks WHERE cycle_id = ?'
      )
        .bind(cycle.id)
        .all<{ product_id: string }>();

      const assignedProductIds = new Set(
        (existingRes.results ?? []).map((t) => String(t.product_id))
      );
      cycleAssignedCount = assignedProductIds.size;

      const unassignedSlots = sortedActive.filter(
        (item) => !assignedProductIds.has(String(item.product.id))
      );

      if (unassignedSlots.length === 0) {
        cycle = await advanceToNextCycleInDb(env.DB, cycle);
        cycleAssignedCount = 0;
        continue;
      }

      const toInsert: Array<{
        cycle_id: string;
        cycle_number: number;
        slot_index: number;
        product_id: string;
        category_group: string;
        assigned_operator_id: string;
        scheduled_date: string;
      }> = [];
      const claimedInPass = new Set<string>();

      for (let opIdx = 0; opIdx < allOperators.length; opIdx++) {
        const op = allOperators[opIdx];
        if (!targetOperatorIds.includes(op.id)) continue;

        let currentLoad = todayLoadMap.get(op.id) || 0;
        if (currentLoad >= quota) continue;

        for (const item of unassignedSlots) {
          if (currentLoad >= quota) break;
          if (claimedInPass.has(item.product.id)) continue;

          const laneIdx = resolveOperatorIndexForSlot(
            item.slotIndex,
            cycle.cycle_number,
            allOperators.length
          );
          if (laneIdx === opIdx) {
            claimedInPass.add(item.product.id);
            toInsert.push({
              cycle_id: cycle.id,
              cycle_number: cycle.cycle_number,
              slot_index: item.slotIndex,
              product_id: item.product.id,
              category_group: item.categoryGroup,
              assigned_operator_id: op.id,
              scheduled_date: todayStr,
            });
            currentLoad += 1;
            todayLoadMap.set(op.id, currentLoad);
          }
        }
      }

      for (const opId of targetOperatorIds) {
        let currentLoad = todayLoadMap.get(opId) || 0;
        if (currentLoad >= quota) continue;

        for (const item of unassignedSlots) {
          if (currentLoad >= quota) break;
          if (claimedInPass.has(item.product.id)) continue;

          claimedInPass.add(item.product.id);
          toInsert.push({
            cycle_id: cycle.id,
            cycle_number: cycle.cycle_number,
            slot_index: item.slotIndex,
            product_id: item.product.id,
            category_group: item.categoryGroup,
            assigned_operator_id: opId,
            scheduled_date: todayStr,
          });
          currentLoad += 1;
          todayLoadMap.set(opId, currentLoad);
        }
      }

      if (toInsert.length > 0) {
        const nowIso = new Date().toISOString();
        const stmts = toInsert.map((row) =>
          env.DB.prepare(
            `INSERT OR IGNORE INTO stock_opname_tasks (
               id, cycle_id, cycle_number, slot_index, product_id,
               category_group, assigned_operator_id, scheduled_date, status, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
          ).bind(
            crypto.randomUUID(),
            row.cycle_id,
            row.cycle_number,
            row.slot_index,
            row.product_id,
            row.category_group,
            row.assigned_operator_id,
            row.scheduled_date,
            nowIso
          )
        );
        await executeChunkedBatch(env.DB, stmts);
        totalInserted += toInsert.length;
        cycleAssignedCount += toInsert.length;
      }

      const allOperatorsFull = targetOperatorIds.every(
        (id) => (todayLoadMap.get(id) || 0) >= quota
      );
      if (cycleAssignedCount >= sortedActive.length && !allOperatorsFull) {
        cycle = await advanceToNextCycleInDb(env.DB, cycle);
        cycleAssignedCount = 0;
        continue;
      }
      break;
    }

    return jsonResponse(
      {
        cycleNumber: cycle.cycle_number,
        cycleId: cycle.id,
        quota,
        deferredCount: handover.reassignedCount + deferredCount,
        assignedCount: totalInserted,
        totalActiveProducts: sortedActive.length,
        cycleAssignedCount,
        operatorsCount: allOperators.length,
      },
      200
    );
  }

  if (action === 'complete_cycle') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const cycleId = String(body.cycle_id ?? body.cycleId ?? '').trim();
    const targetCycle = cycleId
      ? await env.DB.prepare(
          'SELECT id, cycle_number, status, started_at, completed_at FROM stock_opname_cycles WHERE id = ? LIMIT 1'
        )
          .bind(cycleId)
          .first<OpnameCycleDto>()
      : await env.DB.prepare(
          "SELECT id, cycle_number, status, started_at, completed_at FROM stock_opname_cycles WHERE status = 'active' ORDER BY cycle_number DESC LIMIT 1"
        ).first<OpnameCycleDto>();

    if (!targetCycle) {
      return jsonResponse({ error: 'Siklus stock opname aktif tidak ditemukan.' }, 404);
    }

    const completedAt = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE stock_opname_cycles
       SET status = 'completed', completed_at = ?
       WHERE id = ?`
    )
      .bind(completedAt, targetCycle.id)
      .run();

    const updatedCycle: OpnameCycleDto = {
      ...targetCycle,
      cycle_number: Number(targetCycle.cycle_number),
      status: 'completed',
      completed_at: completedAt,
    };

    return jsonResponse({ cycle: updatedCycle, completed: true }, 200);
  }

  return jsonResponse({ error: `Action POST '${action}' tidak dikenal.` }, 400);
};
