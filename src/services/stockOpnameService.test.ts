import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculateOperatorOpnameKpis,
  calculatePostCountMutations,
  clearStockOpnameCache,
  deferMissedOperatorTasksToNextDay,
  ensureDailyOpnameAssignments,
  getActiveCycleProgress,
  getCurrentOperatorAccess,
  getOperatorAccessBundle,
  getOperatorAccessConfigs,
  getOperatorBlindTasks,
  getOperatorOpnameKpis,
  getOpnameComparisonList,
  getOpnameOperators,
  getOrCreateActiveCycle,
  normalizeOperatorAccessUpdate,
  reassignPendingTasksFromOperator,
  reassignTasksFromInactiveOperators,
  requestTaskRecount,
  resolveBulkZeroVarianceTasks,
  resolveOperatorIndexForSlot,
  resolveOpnameTask,
  sortProductsForCycleCount,
  submitOperatorBlindCount,
  submitRecountObservation,
  UNCATEGORIZED_GROUP,
  updateOperatorAccessConfig,
  type CashierShiftLite,
  type MutationRowLite,
  type OpnameOperator,
  type OpnameProductSource,
  type OpnameTaskRecord,
} from './stockOpnameService';
import { apiFetch } from '../lib/apiClient';
import { getDataOrigin } from '../utils/dataOrigin';
import {
  clearAllMasterSyncCache,
  invalidateMasterCache,
  patchCachedProductRows,
} from '../utils/masterSyncCache';
import { loadSyncedProductsCatalog } from './productService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('../utils/masterSyncCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/masterSyncCache')>();
  return {
    ...actual,
    invalidateMasterCache: vi.fn().mockResolvedValue(undefined),
    patchCachedProductRows: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('./productService', () => ({
  loadSyncedProductsCatalog: vi.fn().mockResolvedValue({
    data: [],
    source: 'cache',
    version: 1,
    syncedAt: '2026-11-25T00:00:00Z',
    lastSyncedAt: '2026-11-25T00:00:00Z',
    syncMode: 'cache',
    deltaCount: 0,
  }),
}));

vi.mock('./posSettingsService', () => ({
  getPosSettings: vi.fn().mockResolvedValue({
    max_hold_duration_minutes: 120,
    allow_negative_stock: false,
    member_discount_percentage: 5,
    receipt_paper_size: '80mm',
    daily_opname_quota: 15,
  }),
}));

describe('stockOpnameService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearStockOpnameCache();
  });

  it('sorts active products A -> Z by category and places uncategorized products last under Tanpa Kategori', () => {
    const categoryMap = new Map<string, string>([
      ['cat-b', 'Minuman'],
      ['cat-a', 'Beras & Sembako'],
    ]);

    const products: OpnameProductSource[] = [
      { id: 'p-uncat', sku: 'U1', name: 'Aksesoris Toko', unit: 'pcs', category_id: null, buy_price: 5000, stock: 10, is_active: true },
      { id: 'p-minum', sku: 'M1', name: 'Teh Botol', unit: 'btl', category_id: 'cat-b', buy_price: 3000, stock: 24, is_active: true },
      { id: 'p-beras-2', sku: 'B2', name: 'Minyak 2L', unit: 'pch', category_id: 'cat-a', buy_price: 28000, stock: 12, is_active: true },
      { id: 'p-beras-1', sku: 'B1', name: 'Beras 5kg', unit: 'sak', category_id: 'cat-a', buy_price: 65000, stock: 8, is_active: true },
      { id: 'p-inactive', sku: 'X1', name: 'Barang Nonaktif', unit: 'pcs', category_id: 'cat-a', buy_price: 1000, stock: 0, is_active: false },
    ];

    const sorted = sortProductsForCycleCount(products, categoryMap);
    expect(sorted).toHaveLength(4);
    expect(sorted.map((s) => s.product.id)).toEqual([
      'p-beras-1',
      'p-beras-2',
      'p-minum',
      'p-uncat',
    ]);
    expect(sorted[0].categoryGroup).toBe('Beras & Sembako');
    expect(sorted[2].categoryGroup).toBe('Minuman');
    expect(sorted[3].categoryGroup).toBe(UNCATEGORIZED_GROUP);
    expect(sorted.map((s) => s.slotIndex)).toEqual([0, 1, 2, 3]);
  });

  it('rotates operator assignments across cycles so every operator covers different blocks', () => {
    expect(resolveOperatorIndexForSlot(0, 1, 3)).toBe(0);
    expect(resolveOperatorIndexForSlot(0, 2, 3)).toBe(1);
    expect(resolveOperatorIndexForSlot(0, 3, 3)).toBe(2);
    expect(resolveOperatorIndexForSlot(0, 4, 3)).toBe(0);

    expect(resolveOperatorIndexForSlot(1, 1, 3)).toBe(1);
    expect(resolveOperatorIndexForSlot(1, 2, 3)).toBe(2);
    expect(resolveOperatorIndexForSlot(1, 3, 3)).toBe(0);
  });

  it('defers unfinished tasks of off-duty operators via /api/stock-opname/tasks within quota', async () => {
    const operators: OpnameOperator[] = [
      { id: 'op-a', nama: 'Kasir A', role: 'operator' },
      { id: 'op-b', nama: 'Kasir B', role: 'operator' },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce({
      deferredCount: 1,
      todayLoad: { 'op-a': 0, 'op-b': 2 },
    });

    const res = await deferMissedOperatorTasksToNextDay({
      todayStr: '2026-11-25',
      quota: 2,
      activeOperatorIdsToday: ['op-b'],
      allOperators: operators,
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'defer_missed_tasks',
        today_str: '2026-11-25',
        quota: 2,
        active_operator_ids_today: ['op-b'],
      }),
    });
    expect(res.deferredCount).toBe(1);
    expect(res.todayLoadMap.get('op-b')).toBe(2);
  });

  it('computes post-count mutation breakdown strictly after counted_at', () => {
    const countedAt = '2026-11-25T10:00:00.000Z';
    const mutations: MutationRowLite[] = [
      { product_id: 'p1', mutation_date: '2026-11-25T09:59:00.000Z', mutation_type: 'KELUAR_PENJUALAN', qty_in: 0, qty_out: 4 },
      { product_id: 'p1', mutation_date: '2026-11-25T10:05:00.000Z', mutation_type: 'MASUK_PEMBELIAN', qty_in: 10, qty_out: 0 },
      { product_id: 'p1', mutation_date: '2026-11-25T10:15:00.000Z', mutation_type: 'MASUK_KLAIM_PENGGANTI', qty_in: 2, qty_out: 0 },
      { product_id: 'p1', mutation_date: '2026-11-25T10:30:00.000Z', mutation_type: 'KELUAR_PENJUALAN', qty_in: 0, qty_out: 3 },
      { product_id: 'p1', mutation_date: '2026-11-25T11:00:00.000Z', mutation_type: 'KELUAR_RETUR', qty_in: 0, qty_out: 1 },
      { product_id: 'p2', mutation_date: '2026-11-25T11:05:00.000Z', mutation_type: 'MASUK_PEMBELIAN', qty_in: 50, qty_out: 0 },
    ];

    const breakdown = calculatePostCountMutations(mutations, 'p1', countedAt);
    expect(breakdown.pembelian).toBe(10);
    expect(breakdown.pengganti_retur).toBe(2);
    expect(breakdown.penjualan).toBe(3);
    expect(breakdown.retur_supplier).toBe(1);
    expect(breakdown.netDeltaSinceCount).toBe(8); // +10 + 2 - 3 - 1
  });

  it('submits blind count via /api/stock-opname/tasks and validates non-negative integer qty', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      task: {
        id: 'task-1',
        product_id: 'prod-1',
        observed_qty: 22,
        system_stock_snapshot: 25,
        unit_cost_snapshot: 12000,
        status: 'counted',
        notes: 'Kurang 3 pcs di rak',
      },
    });

    const result = await submitOperatorBlindCount('task-1', 22, 'Kurang 3 pcs di rak');

    expect(apiFetch).toHaveBeenCalledWith('/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'submit_blind_count',
        task_id: 'task-1',
        observed_qty: 22,
        notes: 'Kurang 3 pcs di rak',
      }),
    });
    expect(result.observed_qty).toBe(22);
    expect(result.status).toBe('counted');

    await expect(submitOperatorBlindCount('task-1', -1)).rejects.toThrow(
      /bilangan bulat >= 0/
    );
  });

  it('reconciles use_observed via /api/stock-opname/tasks preserving post-count delta', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      task: {
        id: 'task-10',
        product_id: 'prod-1',
        status: 'resolved',
        resolution_choice: 'use_observed',
        final_approved_qty: 22,
        applied_delta: -3,
        variance_value: -30000,
      },
    });

    const resolved = await resolveOpnameTask({
      taskId: 'task-10',
      choice: 'use_observed',
      resolvedBy: 'admin-1',
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'resolve_task',
        task_id: 'task-10',
        choice: 'use_observed',
        resolved_by: 'admin-1',
      }),
    });
    expect(resolved.applied_delta).toBe(-3);
    expect(resolved.final_approved_qty).toBe(22);
    expect(resolved.status).toBe('resolved');
  });

  it('calculates automatic Operator KPI with 60% accuracy, 25% discipline, and 15% verified discrepancy findings', () => {
    const operators: OpnameOperator[] = [
      { id: 'op-a', nama: 'Kasir Teliti', role: 'operator' },
      { id: 'op-b', nama: 'Kasir Ceroboh', role: 'operator' },
    ];

    const shifts: CashierShiftLite[] = [
      { cashier_id: 'op-a', opened_at: '2026-11-25T08:00:00Z' },
      { cashier_id: 'op-b', opened_at: '2026-11-25T08:00:00Z' },
    ];

    const tasks: OpnameTaskRecord[] = [
      {
        id: 'ta-1',
        cycle_id: 'c1',
        cycle_number: 1,
        slot_index: 0,
        product_id: 'p1',
        category_group: 'Sembako',
        assigned_operator_id: 'op-a',
        scheduled_date: '2026-11-25',
        status: 'resolved',
        observed_qty: 18,
        system_stock_snapshot: 20,
        counted_at: '2026-11-25T10:00:00Z',
        recount_operator_id: null,
        recount_qty: null,
        recount_system_snapshot: null,
        recounted_at: null,
        resolution_choice: 'use_observed',
        final_approved_qty: 18,
        applied_delta: -2,
        unit_cost_snapshot: 10000,
        variance_value: -20000,
        resolved_by: 'admin-1',
        resolved_at: '2026-11-25T15:00:00Z',
        notes: null,
        created_at: '2026-11-25T08:00:00Z',
      },
      {
        id: 'tb-1',
        cycle_id: 'c1',
        cycle_number: 1,
        slot_index: 1,
        product_id: 'p2',
        category_group: 'Sembako',
        assigned_operator_id: 'op-b',
        scheduled_date: '2026-11-25',
        status: 'resolved',
        observed_qty: 10,
        system_stock_snapshot: 20,
        counted_at: '2026-11-25T11:00:00Z',
        recount_operator_id: 'op-a',
        recount_qty: 20,
        recount_system_snapshot: 20,
        recounted_at: '2026-11-25T14:00:00Z',
        resolution_choice: 'use_recount',
        final_approved_qty: 20,
        applied_delta: 0,
        unit_cost_snapshot: 10000,
        variance_value: 0,
        resolved_by: 'admin-1',
        resolved_at: '2026-11-25T15:00:00Z',
        notes: null,
        created_at: '2026-11-25T08:00:00Z',
      },
      {
        id: 'tb-2',
        cycle_id: 'c1',
        cycle_number: 1,
        slot_index: 2,
        product_id: 'p3',
        category_group: 'Minuman',
        assigned_operator_id: 'op-b',
        scheduled_date: '2026-11-25',
        status: 'pending',
        observed_qty: null,
        system_stock_snapshot: null,
        counted_at: null,
        recount_operator_id: null,
        recount_qty: null,
        recount_system_snapshot: null,
        recounted_at: null,
        resolution_choice: null,
        final_approved_qty: null,
        applied_delta: 0,
        unit_cost_snapshot: 0,
        variance_value: 0,
        resolved_by: null,
        resolved_at: null,
        notes: null,
        created_at: '2026-11-25T08:00:00Z',
      },
    ];

    const kpis = calculateOperatorOpnameKpis(operators, tasks, shifts);
    expect(kpis).toHaveLength(2);

    const kpiA = kpis[0];
    expect(kpiA.operator_id).toBe('op-a');
    expect(kpiA.accuracy_score).toBe(100);
    expect(kpiA.discipline_score).toBe(100);
    expect(kpiA.discovery_score).toBe(100);
    expect(kpiA.total_kpi_score).toBe(100);
    expect(kpiA.recount_completed_count).toBe(1);

    const kpiB = kpis[1];
    expect(kpiB.operator_id).toBe('op-b');
    expect(kpiB.accuracy_score).toBe(50);
    expect(kpiB.discipline_score).toBe(50);
    expect(kpiB.discovery_score).toBe(0);
    expect(kpiB.false_alarm_count).toBe(1);
    expect(kpiB.total_kpi_score).toBe(42.5);
  });

  it('enforces operator feature access consistency rules and rejects disabling both POS and Opname', () => {
    expect(
      normalizeOperatorAccessUpdate(
        { can_access_pos: true, can_access_opname: false, opname_only_login: false },
        { opname_only_login: true }
      )
    ).toEqual({
      can_access_pos: true,
      can_access_opname: true,
      opname_only_login: true,
    });

    expect(
      normalizeOperatorAccessUpdate(
        { can_access_pos: true, can_access_opname: true, opname_only_login: false },
        { can_access_pos: false }
      )
    ).toEqual({
      can_access_pos: false,
      can_access_opname: true,
      opname_only_login: true,
    });

    expect(
      normalizeOperatorAccessUpdate(
        { can_access_pos: true, can_access_opname: true, opname_only_login: true },
        { can_access_opname: false }
      )
    ).toEqual({
      can_access_pos: true,
      can_access_opname: false,
      opname_only_login: false,
    });

    expect(() =>
      normalizeOperatorAccessUpdate(
        { can_access_pos: false, can_access_opname: true, opname_only_login: true },
        { can_access_opname: false }
      )
    ).toThrow(/Minimal satu izin fitur/);
  });

  it('reassigns pending tasks of an opname-disabled operator via /api/stock-opname/tasks', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ reassignedCount: 2 });

    const count = await reassignPendingTasksFromOperator('op-disabled', '2026-11-26');

    expect(apiFetch).toHaveBeenCalledWith('/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reassign_tasks',
        disabled_operator_id: 'op-disabled',
        today_str: '2026-11-26',
      }),
    });
    expect(count).toBe(2);
  });

  it('reassigns or returns tasks from inactive operators via /api/stock-opname/tasks', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      reassignedCount: 2,
      returnedToQueueCount: 0,
    });

    const res = await reassignTasksFromInactiveOperators('2026-11-26');
    expect(apiFetch).toHaveBeenCalledWith('/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reassign_tasks',
        today_str: '2026-11-26',
      }),
    });
    expect(res).toEqual({ reassignedCount: 2, returnedToQueueCount: 0 });
  });

  it('excludes inactive operators in getOperatorAccessConfigs and sets isActive flag in calculateOperatorOpnameKpis', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      configs: [
        { id: 'op-1', nama: 'Aktif', email: 'a@k.id', role: 'operator', is_active: true, can_access_pos: true, can_access_opname: true, opname_only_login: false },
        { id: 'op-2', nama: 'Keluar', email: 'k@k.id', role: 'operator', is_active: false, can_access_pos: false, can_access_opname: false, opname_only_login: false },
      ],
    });

    const configs = await getOperatorAccessConfigs();
    expect(apiFetch).toHaveBeenCalledWith(
      '/api/stock-opname/operators?mode=access_configs&include_inactive=1'
    );
    expect(configs).toHaveLength(1);
    expect(configs[0].id).toBe('op-1');

    const kpis = calculateOperatorOpnameKpis(
      [
        { id: 'op-1', nama: 'Aktif', role: 'operator', is_active: true },
        { id: 'op-2', nama: 'Keluar', role: 'operator', is_active: false },
      ],
      []
    );
    expect(kpis.find((k) => k.operator_id === 'op-1')?.isActive).toBe(true);
    expect(kpis.find((k) => k.operator_id === 'op-2')?.isActive).toBe(false);
  });

  it('routes cycle, blind-count, recount, comparison, KPI, and operator access operations to /api/stock-opname/*', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        cycle: { id: 'cyc-1', cycle_number: 2, status: 'active', started_at: '2026-11-25T00:00:00Z' },
        progress: { cycleNumber: 2, totalActiveProducts: 50, assignedInCycle: 15, countedOrResolvedInCycle: 10, resolvedInCycle: 5 },
      })
      .mockResolvedValueOnce({
        progress: { cycleNumber: 2, totalActiveProducts: 50, assignedInCycle: 15, countedOrResolvedInCycle: 10, resolvedInCycle: 5 },
      })
      .mockResolvedValueOnce({
        tasks: [
          {
            id: 't-blind-1',
            cycle_id: 'cyc-1',
            cycle_number: 2,
            slot_index: 0,
            product_id: 'p1',
            sku: 'SKU-1',
            product_name: 'Beras',
            unit: 'kg',
            category_group: 'Sembako',
            scheduled_date: '2026-11-25',
            status: 'pending',
            is_reassigned: false,
            is_recount_task: false,
            observed_qty: null,
            counted_at: null,
            recount_qty: null,
            recounted_at: null,
            notes: null,
          },
        ],
      })
      .mockResolvedValueOnce({ operators: [{ id: 'op-1', nama: 'Op 1', role: 'operator' }] })
      .mockResolvedValueOnce({ access: { id: 'op-1', nama: 'Op 1', role: 'operator', can_access_pos: true, can_access_opname: true, opname_only_login: false } })
      .mockResolvedValueOnce({ config: { can_access_pos: true, can_access_opname: false, opname_only_login: false }, reassignedCount: 3 })
      .mockResolvedValueOnce({ cycleNumber: 2, cycleId: 'cyc-1', quota: 15, deferredCount: 0, assignedCount: 5, totalActiveProducts: 50, cycleAssignedCount: 20, operatorsCount: 2 })
      .mockResolvedValueOnce({ task: { id: 't-1', status: 'recount_requested', recount_operator_id: 'op-2' } })
      .mockResolvedValueOnce({ task: { id: 't-1', status: 'recounted', recount_qty: 19 } })
      .mockResolvedValueOnce({ rows: [{ id: 't-1', sku: 'SKU-1', product_name: 'Beras' }] })
      .mockResolvedValueOnce({ approvedCount: 4 })
      .mockResolvedValueOnce({ kpis: [{ operator_id: 'op-1', total_kpi_score: 95 }] });

    const cycle = await getOrCreateActiveCycle();
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/stock-opname?action=active_cycle');
    expect(cycle.cycle_number).toBe(2);

    const progress = await getActiveCycleProgress();
    expect(apiFetch).toHaveBeenNthCalledWith(
      2,
      '/api/stock-opname?action=progress&skip_product_count=1'
    );
    expect(progress.totalActiveProducts).toBe(50);

    const blindTasks = await getOperatorBlindTasks('op-1', '2026-11-25');
    expect(apiFetch).toHaveBeenNthCalledWith(
      3,
      '/api/stock-opname?action=operator_blind_tasks&scheduled_date=2026-11-25&operator_id=op-1'
    );
    expect(blindTasks).toHaveLength(1);
    expect((blindTasks[0] as any).system_stock_snapshot).toBeUndefined();

    const ops = await getOpnameOperators({ includeDisabled: true });
    expect(apiFetch).toHaveBeenNthCalledWith(
      4,
      '/api/stock-opname/operators?mode=operators&include_disabled=true'
    );
    expect(ops[0].nama).toBe('Op 1');

    const myAccess = await getCurrentOperatorAccess('op-1');
    expect(apiFetch).toHaveBeenNthCalledWith(
      5,
      '/api/stock-opname/operators?mode=current_access'
    );
    expect(myAccess.can_access_opname).toBe(true);

    const updRes = await updateOperatorAccessConfig('op-1', {
      can_access_pos: true,
      can_access_opname: false,
      opname_only_login: false,
    });
    expect(apiFetch).toHaveBeenNthCalledWith(6, '/api/stock-opname/operators', {
      method: 'PUT',
      body: JSON.stringify({
        operator_id: 'op-1',
        can_access_pos: true,
        can_access_opname: false,
        opname_only_login: false,
      }),
    });
    expect(updRes.reassignedCount).toBe(3);

    const assignRes = await ensureDailyOpnameAssignments({
      operatorId: 'op-1',
      todayStr: '2026-11-25',
    });
    expect(apiFetch).toHaveBeenNthCalledWith(7, '/api/stock-opname', {
      method: 'POST',
      body: JSON.stringify({
        action: 'ensure_daily_tasks',
        today_str: '2026-11-25',
        operator_id: 'op-1',
      }),
    });
    expect(assignRes.assignedCount).toBe(5);

    const reqRecount = await requestTaskRecount('t-1', 'op-2', 'Cek ulang rak A');
    expect(apiFetch).toHaveBeenNthCalledWith(8, '/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'request_recount',
        task_id: 't-1',
        recount_operator_id: 'op-2',
        notes: 'Cek ulang rak A',
      }),
    });
    expect(reqRecount.status).toBe('recount_requested');

    const subRecount = await submitRecountObservation('t-1', 19, 'op-2', 'Sesuai');
    expect(apiFetch).toHaveBeenNthCalledWith(9, '/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'submit_recount',
        task_id: 't-1',
        recount_qty: 19,
        recount_operator_id: 'op-2',
        notes: 'Sesuai',
      }),
    });
    expect(subRecount.recount_qty).toBe(19);

    const compRows = await getOpnameComparisonList({
      mode: 'custom',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      status: 'counted',
      operatorId: 'op-1',
    });
    expect(apiFetch).toHaveBeenNthCalledWith(
      10,
      '/api/stock-opname?action=comparison_list&mode=custom&start_date=2026-11-01&end_date=2026-11-30&status=counted&operator_id=op-1'
    );
    expect(compRows).toHaveLength(1);

    const bulkCount = await resolveBulkZeroVarianceTasks(['t-2', 't-3'], 'admin-1');
    expect(apiFetch).toHaveBeenNthCalledWith(11, '/api/stock-opname/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'resolve_bulk_zero',
        task_ids: ['t-2', 't-3'],
        resolved_by: 'admin-1',
      }),
    });
    expect(bulkCount).toBe(4);

    const kpiRows = await getOperatorOpnameKpis('2026-11-01', '2026-11-30');
    expect(apiFetch).toHaveBeenNthCalledWith(
      12,
      '/api/stock-opname?action=operator_kpis&start_date=2026-11-01&end_date=2026-11-30'
    );
    expect(kpiRows[0].total_kpi_score).toBe(95);
  });

  it('patches cached products in-place when resolveOpnameTask returns updated_product (no full invalidation)', async () => {
    const updatedProd = { id: 'p-1', sku: 'SKU-1', name: 'Beras', stock: 18 };
    vi.mocked(apiFetch).mockResolvedValueOnce({
      task: {
        id: 't-1',
        status: 'resolved',
        applied_delta: -2,
      },
      updated_product: updatedProd,
    });

    await resolveOpnameTask({
      taskId: 't-1',
      choice: 'use_observed',
      resolvedBy: 'admin-1',
    });

    expect(patchCachedProductRows).toHaveBeenCalledTimes(1);
    expect(patchCachedProductRows).toHaveBeenCalledWith([updatedProd]);
    expect(invalidateMasterCache).not.toHaveBeenCalled();
  });

  it('computes totalActiveProducts from IndexedDB catalog when progress returns skipped count', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      progress: {
        cycleNumber: 3,
        totalActiveProducts: null,
        productCountSkipped: true,
        assignedInCycle: 12,
        countedOrResolvedInCycle: 10,
        resolvedInCycle: 8,
      },
      product_count_skipped: true,
    });
    vi.mocked(loadSyncedProductsCatalog).mockResolvedValueOnce({
      data: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] as any,
      source: 'cache',
      version: 2,
      syncedAt: '2026-11-25T00:00:00Z',
      lastSyncedAt: '2026-11-25T00:00:00Z',
      syncMode: 'cache',
      deltaCount: 0,
    });

    const progress = await getActiveCycleProgress();
    expect(apiFetch).toHaveBeenCalledWith(
      '/api/stock-opname?action=progress&skip_product_count=1'
    );
    expect(progress.totalActiveProducts).toBe(3);
  });

  it('caches comparison_list & access_configs for 15s, marks origin, and clears via clearAllMasterSyncCache', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      rows: [{ id: 't-1', sku: 'SKU-1', product_name: 'Beras' }],
    });

    const first = await getOpnameComparisonList({ mode: 'active_30d', sinceDate: '2026-11-01' });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(getDataOrigin(first[0])).toBe('D1_LIVE');

    const second = await getOpnameComparisonList({ mode: 'active_30d', sinceDate: '2026-11-01' });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(getDataOrigin(second[0])).toBe('INDEXEDDB_CACHE');

    await clearAllMasterSyncCache();
    vi.mocked(apiFetch).mockResolvedValueOnce({
      rows: [{ id: 't-1', sku: 'SKU-1', product_name: 'Beras' }],
    });
    const third = await getOpnameComparisonList({ mode: 'active_30d', sinceDate: '2026-11-01' });
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(getDataOrigin(third[0])).toBe('D1_LIVE');
  });

  it('deduplicates operators into a single access_configs call via getOperatorAccessBundle', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      configs: [
        { id: 'op-1', nama: 'Aktif Opname', email: 'a@k.id', role: 'operator', is_active: true, can_access_pos: true, can_access_opname: true, opname_only_login: false },
        { id: 'op-2', nama: 'Kasir Only', email: 'b@k.id', role: 'kasir', is_active: true, can_access_pos: true, can_access_opname: false, opname_only_login: false },
      ],
      all_operators: [
        { id: 'op-1', nama: 'Aktif Opname', email: 'a@k.id', role: 'operator', is_active: true, can_access_pos: true, can_access_opname: true, opname_only_login: false },
        { id: 'op-2', nama: 'Kasir Only', email: 'b@k.id', role: 'kasir', is_active: true, can_access_pos: true, can_access_opname: false, opname_only_login: false },
        { id: 'op-3', nama: 'Mantan', email: 'c@k.id', role: 'operator', is_active: false, can_access_pos: false, can_access_opname: false, opname_only_login: false },
      ],
    });

    const bundle = await getOperatorAccessBundle();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(bundle.configs).toHaveLength(2);
    expect(bundle.operators).toHaveLength(1);
    expect(bundle.operators[0].id).toBe('op-1');
    expect(bundle.allOperators).toHaveLength(3);
  });

  it('caches getOperatorBlindTasks for 15s, marks origin, patches in-place on submit, and clears on clearAllMasterSyncCache', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      tasks: [
        {
          id: 'bt-1',
          cycle_id: 'c1',
          cycle_number: 1,
          slot_index: 0,
          product_id: 'p1',
          sku: 'SKU-1',
          product_name: 'Gula 1kg',
          unit: 'pcs',
          category_group: 'Sembako',
          scheduled_date: '2026-12-17',
          status: 'pending',
          is_reassigned: false,
          is_recount_task: false,
          observed_qty: null,
          counted_at: null,
          recount_qty: null,
          recounted_at: null,
          notes: null,
        },
      ],
    });

    const first = await getOperatorBlindTasks('op-1', '2026-12-17');
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(getDataOrigin(first[0])).toBe('D1_LIVE');

    // Second call within 15s cooldown hits cache (0 extra network calls)
    const second = await getOperatorBlindTasks('op-1', '2026-12-17');
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(getDataOrigin(second[0])).toBe('INDEXEDDB_CACHE');

    // Submit blind count patches cached task in-place without invalidating 15s cooldown
    vi.mocked(apiFetch).mockResolvedValueOnce({
      task: {
        id: 'bt-1',
        status: 'counted',
        observed_qty: 14,
        counted_at: '2026-12-17T10:00:00Z',
        notes: null,
      },
    });
    const saved = await submitOperatorBlindCount('bt-1', 14);
    expect(getDataOrigin(saved)).toBe('D1_LIVE');

    const afterPatch = await getOperatorBlindTasks('op-1', '2026-12-17');
    expect(apiFetch).toHaveBeenCalledTimes(2); // 1 initial fetch + 1 submit, 0 refetch
    expect(afterPatch[0].status).toBe('counted');
    expect(afterPatch[0].observed_qty).toBe(14);

    // Logout / master cache clear purges operator blind tasks cache
    await clearAllMasterSyncCache();
    vi.mocked(apiFetch).mockResolvedValueOnce({ tasks: [] });
    await getOperatorBlindTasks('op-1', '2026-12-17');
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });
});
