import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { buildMarkFiscalMonthDirtyStmt, pickEarliestDate } from '../../lib/fiscalMonthlySummary';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';
import {
  deferMissedOperatorTasksInDb,
  fetchOpnameOperatorsInDb,
  reassignPendingTasksFromOperatorInDb,
  reassignTasksFromInactiveOperatorsInDb,
  type OpnameResolutionChoice,
  type OpnameTaskStatus,
} from './index';

interface TaskRow {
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

interface ProductMiniRow {
  id: string;
  name: string;
  stock: number;
  buy_price: number;
}

function parseNonNegativeInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  const rounded = Math.round(parsed);
  if (rounded < 0) return null;
  return rounded;
}

function buildOpnameReferenceNo(taskId: string): string {
  const todayCompact = getTodayJakartaIso().replace(/-/g, '');
  const suffix =
    taskId
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 4)
      .toUpperCase() || '0001';
  const rand = Math.floor(100 + Math.random() * 900);
  return `OPN-${todayCompact}-${suffix}${rand}`;
}

function sanitizeTaskForCaller(task: TaskRow, isAdmin: boolean) {
  if (isAdmin) {
    return task;
  }
  // Never expose book stock snapshots or unit cost to operator callers
  return {
    id: task.id,
    cycle_id: task.cycle_id,
    cycle_number: task.cycle_number,
    slot_index: task.slot_index,
    product_id: task.product_id,
    category_group: task.category_group,
    assigned_operator_id: task.assigned_operator_id,
    reassigned_from_operator_id: task.reassigned_from_operator_id,
    scheduled_date: task.scheduled_date,
    status: task.status,
    observed_qty: task.observed_qty,
    system_stock_snapshot: null,
    counted_at: task.counted_at,
    recount_operator_id: task.recount_operator_id,
    recount_qty: task.recount_qty,
    recount_system_snapshot: null,
    recounted_at: task.recounted_at,
    resolution_choice: task.resolution_choice,
    final_approved_qty: null,
    applied_delta: 0,
    unit_cost_snapshot: 0,
    variance_value: 0,
    resolved_by: task.resolved_by,
    resolved_at: task.resolved_at,
    notes: task.notes,
    created_at: task.created_at,
  };
}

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
  const isAdmin = data.user.role === 'admin';

  if (action === 'submit_blind_count') {
    const taskId = String(body.task_id ?? body.taskId ?? '').trim();
    const cleanQty = parseNonNegativeInt(body.observed_qty ?? body.observedQty);
    const notesRaw = body.notes;
    const cleanNotes =
      typeof notesRaw === 'string' && notesRaw.trim() ? notesRaw.trim() : null;

    if (!taskId) {
      return jsonResponse({ error: 'task_id wajib diisi.' }, 400);
    }
    if (cleanQty === null) {
      return jsonResponse(
        { error: 'Jumlah fisik harus berupa bilangan bulat >= 0.' },
        400
      );
    }

    const task = await env.DB.prepare('SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1')
      .bind(taskId)
      .first<TaskRow>();

    if (!task) {
      return jsonResponse({ error: 'Tugas opname tidak ditemukan.' }, 404);
    }
    if (task.status === 'resolved') {
      return jsonResponse(
        { error: 'Tugas ini sudah disahkan oleh Admin dan tidak dapat diubah.' },
        400
      );
    }
    if (!isAdmin && task.assigned_operator_id !== data.user.id) {
      return jsonResponse(
        { error: 'Forbidden: Anda tidak berhak mengisi tugas opname operator lain.' },
        403
      );
    }

    const prod = await env.DB.prepare(
      'SELECT id, name, stock, buy_price FROM products WHERE id = ? LIMIT 1'
    )
      .bind(task.product_id)
      .first<ProductMiniRow>();

    if (!prod) {
      return jsonResponse(
        { error: 'Produk tidak ditemukan untuk mengambil snapshot stok sistem.' },
        404
      );
    }

    const systemSnapshot = toIntRupiah(prod.stock, 0);
    const unitCostSnapshot = toIntRupiah(prod.buy_price, 0);
    const nowIso = new Date().toISOString();

    await env.DB.prepare(
      `UPDATE stock_opname_tasks
       SET observed_qty = ?,
           system_stock_snapshot = ?,
           unit_cost_snapshot = ?,
           counted_at = ?,
           status = 'counted',
           notes = ?
       WHERE id = ?`
    )
      .bind(cleanQty, systemSnapshot, unitCostSnapshot, nowIso, cleanNotes, taskId)
      .run();

    const updated = await env.DB.prepare(
      'SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1'
    )
      .bind(taskId)
      .first<TaskRow>();

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'stock_opname_tasks',
      recordId: taskId,
      action: 'SUBMIT_BLIND_COUNT',
      oldData: { status: task.status, observed_qty: task.observed_qty },
      newData: {
        status: 'counted',
        observed_qty: cleanQty,
        system_stock_snapshot: systemSnapshot,
        counted_at: nowIso,
      },
      notes: `Blind count produk ${prod.name}: fisik ${cleanQty}`,
    });

    return jsonResponse(
      { task: updated ? sanitizeTaskForCaller(updated, isAdmin) : null },
      200
    );
  }

  if (action === 'request_recount') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const taskId = String(body.task_id ?? body.taskId ?? '').trim();
    const recountOperatorId = String(
      body.recount_operator_id ?? body.recountOperatorId ?? ''
    ).trim();
    const cleanNotes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

    if (!taskId) {
      return jsonResponse({ error: 'task_id wajib diisi.' }, 400);
    }
    if (!recountOperatorId) {
      return jsonResponse(
        { error: 'Harap pilih operator untuk melakukan pemeriksaan ulang (re-count).' },
        400
      );
    }

    const task = await env.DB.prepare('SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1')
      .bind(taskId)
      .first<TaskRow>();

    if (!task) {
      return jsonResponse({ error: 'Tugas opname tidak ditemukan.' }, 404);
    }
    if (task.status === 'resolved') {
      return jsonResponse({ error: 'Tugas ini sudah disahkan.' }, 400);
    }

    const opUser = await env.DB.prepare(
      'SELECT id, full_name FROM users WHERE id = ? AND is_active = 1 LIMIT 1'
    )
      .bind(recountOperatorId)
      .first<{ id: string; full_name: string }>();

    if (!opUser) {
      return jsonResponse(
        { error: 'Operator re-count tidak ditemukan atau tidak aktif.' },
        400
      );
    }

    await env.DB.prepare(
      `UPDATE stock_opname_tasks
       SET status = 'recount_requested',
           recount_operator_id = ?,
           notes = ?
       WHERE id = ?`
    )
      .bind(recountOperatorId, cleanNotes, taskId)
      .run();

    const updated = await env.DB.prepare(
      'SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1'
    )
      .bind(taskId)
      .first<TaskRow>();

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'stock_opname_tasks',
      recordId: taskId,
      action: 'REQUEST_RECOUNT',
      oldData: { status: task.status, recount_operator_id: task.recount_operator_id },
      newData: {
        status: 'recount_requested',
        recount_operator_id: recountOperatorId,
        notes: cleanNotes,
      },
      notes: `Menugaskan re-count ke ${opUser.full_name}`,
    });

    return jsonResponse({ task: updated }, 200);
  }

  if (action === 'submit_recount') {
    const taskId = String(body.task_id ?? body.taskId ?? '').trim();
    const cleanQty = parseNonNegativeInt(body.recount_qty ?? body.recountQty);
    const requestedRecountOpId = String(
      body.recount_operator_id ?? body.recountOperatorId ?? ''
    ).trim();
    const hasNotes = body.notes !== undefined;
    const cleanNotes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

    if (!taskId) {
      return jsonResponse({ error: 'task_id wajib diisi.' }, 400);
    }
    if (cleanQty === null) {
      return jsonResponse(
        { error: 'Jumlah fisik harus berupa bilangan bulat >= 0.' },
        400
      );
    }

    const task = await env.DB.prepare('SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1')
      .bind(taskId)
      .first<TaskRow>();

    if (!task) {
      return jsonResponse({ error: 'Tugas re-count tidak ditemukan.' }, 404);
    }
    if (task.status === 'resolved') {
      return jsonResponse({ error: 'Tugas ini sudah disahkan oleh Admin.' }, 400);
    }
    if (!isAdmin && task.recount_operator_id && task.recount_operator_id !== data.user.id) {
      return jsonResponse(
        { error: 'Forbidden: Tugas re-count ini ditugaskan ke operator lain.' },
        403
      );
    }

    const prod = await env.DB.prepare(
      'SELECT id, name, stock, buy_price FROM products WHERE id = ? LIMIT 1'
    )
      .bind(task.product_id)
      .first<ProductMiniRow>();

    if (!prod) {
      return jsonResponse({ error: 'Produk tidak ditemukan.' }, 404);
    }

    const recountSnapshot = toIntRupiah(prod.stock, 0);
    const unitCostSnapshot = toIntRupiah(prod.buy_price, 0);
    const nowIso = new Date().toISOString();
    const effectiveRecountOpId = isAdmin
      ? requestedRecountOpId || task.recount_operator_id || data.user.id
      : data.user.id;
    const nextNotes = hasNotes ? cleanNotes : task.notes;

    await env.DB.prepare(
      `UPDATE stock_opname_tasks
       SET recount_qty = ?,
           recount_system_snapshot = ?,
           unit_cost_snapshot = ?,
           recounted_at = ?,
           status = 'recounted',
           recount_operator_id = ?,
           notes = ?
       WHERE id = ?`
    )
      .bind(
        cleanQty,
        recountSnapshot,
        unitCostSnapshot,
        nowIso,
        effectiveRecountOpId,
        nextNotes,
        taskId
      )
      .run();

    const updated = await env.DB.prepare(
      'SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1'
    )
      .bind(taskId)
      .first<TaskRow>();

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'stock_opname_tasks',
      recordId: taskId,
      action: 'SUBMIT_RECOUNT',
      oldData: { status: task.status, recount_qty: task.recount_qty },
      newData: {
        status: 'recounted',
        recount_qty: cleanQty,
        recount_system_snapshot: recountSnapshot,
        recounted_at: nowIso,
      },
      notes: `Re-count produk ${prod.name}: fisik ${cleanQty}`,
    });

    return jsonResponse(
      { task: updated ? sanitizeTaskForCaller(updated, isAdmin) : null },
      200
    );
  }

  if (action === 'resolve_task') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const taskId = String(body.task_id ?? body.taskId ?? '').trim();
    const choice = String(body.choice ?? '').trim() as OpnameResolutionChoice;
    const rawAdminQty = body.admin_recount_qty ?? body.adminRecountQty;
    const hasNotes = body.notes !== undefined;
    const cleanNotes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

    if (!taskId) {
      return jsonResponse({ error: 'task_id wajib diisi.' }, 400);
    }
    if (
      choice !== 'use_system' &&
      choice !== 'use_observed' &&
      choice !== 'use_recount'
    ) {
      return jsonResponse(
        { error: 'choice harus berupa use_system, use_observed, atau use_recount.' },
        400
      );
    }

    const task = await env.DB.prepare('SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1')
      .bind(taskId)
      .first<TaskRow>();

    if (!task) {
      return jsonResponse({ error: 'Tugas opname tidak ditemukan.' }, 404);
    }
    if (task.status === 'resolved') {
      return jsonResponse({ error: 'Tugas opname ini sudah disahkan sebelumnya.' }, 400);
    }

    const prod = await env.DB.prepare(
      'SELECT id, name, stock, buy_price FROM products WHERE id = ? LIMIT 1'
    )
      .bind(task.product_id)
      .first<ProductMiniRow>();

    if (!prod) {
      return jsonResponse({ error: 'Produk terkait tidak ditemukan.' }, 404);
    }

    const liveStock = toIntRupiah(prod.stock, 0);
    const buyPrice = toIntRupiah(prod.buy_price, toIntRupiah(task.unit_cost_snapshot, 0));
    const nowIso = new Date().toISOString();

    let finalApprovedQty = 0;
    let appliedDelta = 0;
    let nextRecountQty = task.recount_qty;
    let nextRecountSnapshot = task.recount_system_snapshot;
    let nextRecountedAt = task.recounted_at;

    if (choice === 'use_system') {
      if (
        task.system_stock_snapshot === null ||
        task.system_stock_snapshot === undefined
      ) {
        return jsonResponse(
          { error: 'Snapshot stok sistem belum tersedia (tugas belum dihitung).' },
          400
        );
      }
      finalApprovedQty = toIntRupiah(task.system_stock_snapshot, 0);
      appliedDelta = 0;
    } else if (choice === 'use_observed') {
      if (task.observed_qty === null || task.observed_qty === undefined) {
        return jsonResponse(
          { error: 'Angka pengamatan operator belum diinput.' },
          400
        );
      }
      if (
        task.system_stock_snapshot === null ||
        task.system_stock_snapshot === undefined
      ) {
        return jsonResponse(
          { error: 'Snapshot stok sistem saat hitung tidak ditemukan.' },
          400
        );
      }
      finalApprovedQty = toIntRupiah(task.observed_qty, 0);
      appliedDelta = finalApprovedQty - toIntRupiah(task.system_stock_snapshot, 0);
    } else {
      if (rawAdminQty !== undefined && rawAdminQty !== null && rawAdminQty !== '') {
        const cleanAdminQty = parseNonNegativeInt(rawAdminQty);
        if (cleanAdminQty === null) {
          return jsonResponse(
            { error: 'Jumlah fisik harus berupa bilangan bulat >= 0.' },
            400
          );
        }
        finalApprovedQty = cleanAdminQty;
        appliedDelta = cleanAdminQty - liveStock;
        nextRecountQty = cleanAdminQty;
        nextRecountSnapshot = liveStock;
        nextRecountedAt = nowIso;
      } else {
        if (task.recount_qty === null || task.recount_qty === undefined) {
          return jsonResponse(
            { error: 'Hasil pemeriksaan ulang (re-count) belum tersedia.' },
            400
          );
        }
        const refSnapshot =
          task.recount_system_snapshot !== null &&
          task.recount_system_snapshot !== undefined
            ? toIntRupiah(task.recount_system_snapshot, 0)
            : liveStock;
        finalApprovedQty = toIntRupiah(task.recount_qty, 0);
        appliedDelta = finalApprovedQty - refSnapshot;
      }
    }

    const varianceValue = toIntRupiah(appliedDelta * buyPrice, 0);
    const statements: D1PreparedStatement[] = [];
    let adjustmentRefNo: string | null = null;

    if (appliedDelta !== 0) {
      const newStock = Math.max(0, liveStock + appliedDelta);
      statements.push(
        env.DB.prepare(
          'UPDATE products SET stock = ?, updated_at = ? WHERE id = ? AND COALESCE(stock, 0) != ?'
        ).bind(newStock, nowIso, task.product_id, newStock)
      );

      adjustmentRefNo = buildOpnameReferenceNo(taskId);
      const adjNotes =
        cleanNotes ||
        `Penyesuaian Stock Opname (${choice === 'use_recount' ? 'Re-Count' : 'Pengamatan'}) - ${prod.name}`;

      statements.push(
        env.DB.prepare(
          `INSERT INTO stock_opname_adjustments (
             id, task_id, product_id, reference_no,
             qty_in, qty_out, unit_cost, total_value,
             notes, approved_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          taskId,
          task.product_id,
          adjustmentRefNo,
          appliedDelta > 0 ? appliedDelta : 0,
          appliedDelta < 0 ? Math.abs(appliedDelta) : 0,
          buyPrice,
          varianceValue,
          adjNotes,
          data.user.id,
          nowIso
        )
      );
    }

    const nextNotes = hasNotes ? cleanNotes : task.notes;
    statements.push(
      env.DB.prepare(
        `UPDATE stock_opname_tasks
         SET recount_qty = ?,
             recount_system_snapshot = ?,
             recounted_at = ?,
             status = 'resolved',
             resolution_choice = ?,
             final_approved_qty = ?,
             applied_delta = ?,
             unit_cost_snapshot = ?,
             variance_value = ?,
             resolved_by = ?,
             resolved_at = ?,
             notes = ?
         WHERE id = ? AND status != 'resolved'`
      ).bind(
        nextRecountQty,
        nextRecountSnapshot,
        nextRecountedAt,
        choice,
        finalApprovedQty,
        appliedDelta,
        buyPrice,
        varianceValue,
        data.user.id,
        nowIso,
        nextNotes,
        taskId
      )
    );

    if (appliedDelta !== 0) {
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
        env.DB,
        pickEarliestDate(nowIso.slice(0, 10), getTodayJakartaIso()),
        nowIso
      );
      if (dirtyStmt) {
        statements.push(dirtyStmt);
      }
      statements.push(bumpSyncVersionStmt(env.DB, 'products'));
    }

    await executeChunkedBatch(env.DB, statements);

    if (appliedDelta !== 0) {
      await safeRecalculateDashboardMetrics(env.DB);
    }

    const updatedTask = await env.DB.prepare(
      'SELECT * FROM stock_opname_tasks WHERE id = ? LIMIT 1'
    )
      .bind(taskId)
      .first<TaskRow>();

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'stock_opname_tasks',
      recordId: taskId,
      action: 'RESOLVE_OPNAME_TASK',
      oldData: { status: task.status, live_stock: liveStock },
      newData: {
        status: 'resolved',
        choice,
        final_approved_qty: finalApprovedQty,
        applied_delta: appliedDelta,
        variance_value: varianceValue,
        adjustment_ref_no: adjustmentRefNo,
      },
      notes: `Pengesahan opname ${prod.name} (${choice}), delta ${appliedDelta}`,
    });

    return jsonResponse({ task: updatedTask }, 200);
  }

  if (action === 'resolve_bulk_zero') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const rawIds = body.task_ids ?? body.taskIds;
    const taskIds = Array.isArray(rawIds)
      ? Array.from(
          new Set(rawIds.map((id) => String(id || '').trim()).filter(Boolean))
        )
      : [];

    if (taskIds.length === 0) {
      return jsonResponse({ approvedCount: 0 }, 200);
    }

    const loadedTasks: TaskRow[] = [];
    const CHUNK = 80;
    for (let i = 0; i < taskIds.length; i += CHUNK) {
      const slice = taskIds.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      const res = await env.DB.prepare(
        `SELECT * FROM stock_opname_tasks WHERE id IN (${placeholders})`
      )
        .bind(...slice)
        .all<TaskRow>();
      loadedTasks.push(...(res.results ?? []));
    }

    const taskMap = new Map<string, TaskRow>(loadedTasks.map((t) => [t.id, t]));
    const nowIso = new Date().toISOString();
    const statements: D1PreparedStatement[] = [];

    for (const id of taskIds) {
      const t = taskMap.get(id);
      if (!t) {
        return jsonResponse({ error: `Tugas opname ${id} tidak ditemukan.` }, 404);
      }
      if (t.status === 'resolved') {
        return jsonResponse(
          { error: `Tugas opname ${id} sudah disahkan sebelumnya.` },
          400
        );
      }
      if (t.system_stock_snapshot === null || t.system_stock_snapshot === undefined) {
        return jsonResponse(
          { error: `Snapshot stok sistem untuk tugas ${id} belum tersedia.` },
          400
        );
      }

      const finalQty = toIntRupiah(t.system_stock_snapshot, 0);
      statements.push(
        env.DB.prepare(
          `UPDATE stock_opname_tasks
           SET status = 'resolved',
               resolution_choice = 'use_system',
               final_approved_qty = ?,
               applied_delta = 0,
               variance_value = 0,
               resolved_by = ?,
               resolved_at = ?,
               notes = 'Pengesahan massal item cocok (selisih 0)'
           WHERE id = ? AND status != 'resolved'`
        ).bind(finalQty, data.user.id, nowIso, id)
      );
    }

    await executeChunkedBatch(env.DB, statements);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'stock_opname_tasks',
      action: 'RESOLVE_BULK_ZERO_OPNAME',
      newData: { approved_count: taskIds.length, task_ids: taskIds },
      notes: `Pengesahan massal ${taskIds.length} item opname selisih 0`,
    });

    return jsonResponse({ approvedCount: taskIds.length }, 200);
  }

  if (action === 'defer_missed_tasks') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const todayStr =
      String(body.today_str ?? body.todayStr ?? getTodayJakartaIso()).trim() ||
      getTodayJakartaIso();

    const posSettingRow = await env.DB.prepare(
      'SELECT daily_opname_quota FROM pos_settings WHERE id = 1 LIMIT 1'
    ).first<{ daily_opname_quota: number | null }>();
    const rawQuota = Number(body.quota ?? posSettingRow?.daily_opname_quota ?? 15);
    const quota = Math.max(
      1,
      Math.min(200, Number.isFinite(rawQuota) ? Math.round(rawQuota) : 15)
    );

    const allOperators = await fetchOpnameOperatorsInDb(env.DB);
    const rawActiveIds = body.active_operator_ids_today ?? body.activeOperatorIdsToday;
    const activeOperatorIdsToday = Array.isArray(rawActiveIds)
      ? rawActiveIds.map((id) => String(id || '').trim()).filter(Boolean)
      : allOperators.map((o) => o.id);

    const { deferredCount, todayLoadMap } = await deferMissedOperatorTasksInDb(env.DB, {
      todayStr,
      quota,
      activeOperatorIdsToday,
      allOperators,
    });

    const todayLoad: Record<string, number> = {};
    for (const [k, v] of todayLoadMap.entries()) {
      todayLoad[k] = v;
    }

    return jsonResponse({ deferredCount, todayLoad }, 200);
  }

  if (action === 'reassign_tasks') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const todayStr =
      String(body.today_str ?? body.todayStr ?? getTodayJakartaIso()).trim() ||
      getTodayJakartaIso();
    const disabledOperatorId = String(
      body.disabled_operator_id ?? body.disabledOperatorId ?? ''
    ).trim();

    if (disabledOperatorId) {
      const reassignedCount = await reassignPendingTasksFromOperatorInDb(
        env.DB,
        disabledOperatorId,
        todayStr
      );

      if (reassignedCount > 0) {
        await writeAuditLog(env.DB, {
          userId: data.user.id,
          userEmail: data.user.email,
          performerName: data.user.full_name,
          tableName: 'stock_opname_tasks',
          recordId: disabledOperatorId,
          action: 'REASSIGN_OPERATOR_OPNAME_TASKS',
          newData: { disabled_operator_id: disabledOperatorId, reassignedCount },
          notes: `Mengalihkan ${reassignedCount} tugas pending dari operator ${disabledOperatorId}`,
        });
      }

      return jsonResponse({ reassignedCount, returnedToQueueCount: 0 }, 200);
    }

    const result = await reassignTasksFromInactiveOperatorsInDb(env.DB, todayStr);
    if (result.reassignedCount > 0 || result.returnedToQueueCount > 0) {
      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'stock_opname_tasks',
        action: 'REASSIGN_INACTIVE_OPNAME_TASKS',
        newData: result,
        notes: `Handover tugas operator nonaktif: ${result.reassignedCount} dialihkan, ${result.returnedToQueueCount} dikembalikan ke antrean`,
      });
    }

    return jsonResponse(result, 200);
  }

  return jsonResponse({ error: `Action POST '${action}' tidak dikenal.` }, 400);
};
