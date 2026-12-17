import { apiFetch } from '../lib/apiClient';
import { markDataOrigin, type DataOrigin } from '../utils/dataOrigin';
import {
  invalidateMasterCache,
  patchCachedProductRows,
  registerMasterSyncCacheClearer,
} from '../utils/masterSyncCache';
import { loadSyncedProductsCatalog } from './productService';

export const STOCK_OPNAME_CACHE_TTL_MS = 15_000;

interface TimedCacheEntry<T> {
  data: T;
  fetchedAt: number;
}

export interface OperatorAccessBundle {
  configs: OperatorAccessConfig[];
  operators: OpnameOperator[];
  allOperators: OpnameOperator[];
}

let progressCache: TimedCacheEntry<OpnameCycleProgress> | null = null;
let progressInFlight: Promise<OpnameCycleProgress> | null = null;

let accessBundleCache: TimedCacheEntry<OperatorAccessBundle> | null = null;
let accessBundleInFlight: Promise<OperatorAccessBundle> | null = null;

const comparisonCache = new Map<string, TimedCacheEntry<OpnameComparisonRow[]>>();
const comparisonInFlight = new Map<string, Promise<OpnameComparisonRow[]>>();

const kpiCache = new Map<string, TimedCacheEntry<OperatorKpiRow[]>>();
const kpiInFlight = new Map<string, Promise<OperatorKpiRow[]>>();

const operatorBlindTasksCache = new Map<string, TimedCacheEntry<OperatorBlindTask[]>>();
const operatorBlindTasksInFlight = new Map<string, Promise<OperatorBlindTask[]>>();

function isCacheFresh(entry: TimedCacheEntry<unknown> | null | undefined): boolean {
  return Boolean(entry && Date.now() - entry.fetchedAt < STOCK_OPNAME_CACHE_TTL_MS);
}

function tagRowsWithOrigin<T extends object>(rows: T[], origin: DataOrigin): T[] {
  const cloned = rows.map((row) => {
    const copy = { ...row };
    markDataOrigin(copy, origin, { deep: false });
    return copy;
  });
  markDataOrigin(cloned, origin, { deep: false });
  return cloned;
}

function clearAdminStockOpnameCaches(): void {
  progressCache = null;
  progressInFlight = null;
  accessBundleCache = null;
  accessBundleInFlight = null;
  comparisonCache.clear();
  comparisonInFlight.clear();
  kpiCache.clear();
  kpiInFlight.clear();
}

export function clearStockOpnameCache(): void {
  clearAdminStockOpnameCaches();
  operatorBlindTasksCache.clear();
  operatorBlindTasksInFlight.clear();
}

export function patchOperatorBlindTaskCache(
  updatedTask: Partial<OperatorBlindTask> & { id: string }
): void {
  if (!updatedTask?.id) return;
  for (const [key, entry] of operatorBlindTasksCache.entries()) {
    let changed = false;
    const nextData = entry.data.map((task) => {
      if (task.id !== updatedTask.id) return task;
      changed = true;
      const merged: OperatorBlindTask = {
        ...task,
        ...(updatedTask.status !== undefined ? { status: updatedTask.status } : {}),
        ...(updatedTask.observed_qty !== undefined ? { observed_qty: updatedTask.observed_qty } : {}),
        ...(updatedTask.counted_at !== undefined ? { counted_at: updatedTask.counted_at } : {}),
        ...(updatedTask.recount_qty !== undefined ? { recount_qty: updatedTask.recount_qty } : {}),
        ...(updatedTask.recounted_at !== undefined ? { recounted_at: updatedTask.recounted_at } : {}),
        ...(updatedTask.notes !== undefined ? { notes: updatedTask.notes } : {}),
      };
      markDataOrigin(merged, 'D1_LIVE', { deep: false });
      return merged;
    });
    if (changed) {
      operatorBlindTasksCache.set(key, {
        data: nextData,
        fetchedAt: entry.fetchedAt,
      });
    }
  }
}

registerMasterSyncCacheClearer(clearStockOpnameCache);

export type OpnameCycleStatus = 'active' | 'completed';

export type OpnameTaskStatus =
  | 'pending'
  | 'counted'
  | 'recount_requested'
  | 'recounted'
  | 'resolved';

export type OpnameResolutionChoice = 'use_system' | 'use_observed' | 'use_recount';

export const UNCATEGORIZED_GROUP = 'Tanpa Kategori';

export interface OpnameCycle {
  id: string;
  cycle_number: number;
  status: OpnameCycleStatus;
  started_at: string;
  completed_at?: string | null;
}

export interface OpnameOperator {
  id: string;
  nama: string;
  role: string;
  created_at?: string;
  email?: string | null;
  is_active?: boolean;
  can_access_pos?: boolean;
  can_access_opname?: boolean;
  opname_only_login?: boolean;
}

export interface OperatorAccessConfig {
  id: string;
  nama: string;
  email: string | null;
  role: string;
  created_at?: string;
  is_active?: boolean;
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only_login: boolean;
}

export interface OperatorAccessUpdatePayload {
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only_login: boolean;
}

export interface CurrentOperatorAccess {
  id: string;
  nama: string;
  role: string;
  is_active?: boolean;
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only_login: boolean;
}

export interface OpnameProductSource {
  id: string;
  sku: string;
  name: string;
  unit: string;
  category_id?: string | null;
  buy_price: number;
  stock: number;
  is_active: boolean;
}

export interface SortedCycleProduct {
  product: OpnameProductSource;
  categoryGroup: string;
  slotIndex: number;
}

export interface OpnameTaskRecord {
  id: string;
  cycle_id: string;
  cycle_number: number;
  slot_index: number;
  product_id: string;
  category_group: string;
  assigned_operator_id: string;
  reassigned_from_operator_id?: string | null;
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

/**
 * Strict Blind Count model for POS Operator Drawer.
 * Intentionally omits system stock / snapshot / cost fields so operators cannot see book stock.
 */
export interface OperatorBlindTask {
  id: string;
  cycle_id: string;
  cycle_number: number;
  slot_index: number;
  product_id: string;
  sku: string;
  product_name: string;
  unit: string;
  category_group: string;
  scheduled_date: string;
  status: OpnameTaskStatus;
  is_reassigned: boolean;
  reassigned_from_name?: string;
  is_recount_task: boolean;
  observed_qty: number | null;
  counted_at: string | null;
  recount_qty: number | null;
  recounted_at: string | null;
  notes: string | null;
}

export interface PostCountMutationBreakdown {
  pembelian: number;
  pengganti_retur: number;
  penjualan: number;
  retur_supplier: number;
  other_opname: number;
  netDeltaSinceCount: number;
}

export interface OpnameComparisonRow extends OpnameTaskRecord {
  sku: string;
  product_name: string;
  unit: string;
  current_system_stock: number;
  current_buy_price: number;
  assigned_operator_name: string;
  assigned_operator_is_active: boolean;
  reassigned_from_operator_name?: string;
  reassigned_from_operator_is_active?: boolean;
  recount_operator_name?: string;
  recount_operator_is_active?: boolean;
  variance_at_count: number | null;
  recount_variance: number | null;
  mutations_since_count: PostCountMutationBreakdown;
  projected_stock_if_observed: number | null;
  projected_stock_if_recount: number | null;
  estimated_variance_value: number;
}

export interface OperatorKpiRow {
  operator_id: string;
  operator_name: string;
  role: string;
  isActive: boolean;
  total_scheduled_tasks: number;
  completed_on_time_count: number;
  reassigned_away_count: number;
  resolved_primary_count: number;
  recount_completed_count: number;
  reported_discrepancies_count: number;
  verified_real_findings_count: number;
  false_alarm_count: number;
  missed_discrepancy_count: number;
  accuracy_score: number;
  discipline_score: number;
  discovery_score: number;
  total_kpi_score: number;
}

export interface InactiveHandoverResult {
  reassignedCount: number;
  returnedToQueueCount: number;
}

export interface DailyAssignmentResult {
  cycleNumber: number;
  cycleId: string | null;
  quota: number;
  deferredCount: number;
  assignedCount: number;
  totalActiveProducts: number;
  cycleAssignedCount: number;
  operatorsCount: number;
}

export interface OpnameCycleProgress {
  cycleNumber: number;
  totalActiveProducts: number;
  assignedInCycle: number;
  countedOrResolvedInCycle: number;
  resolvedInCycle: number;
}

export interface MutationRowLite {
  mutation_id?: string;
  mutation_date: string;
  product_id: string;
  mutation_type: string;
  reference_number?: string;
  qty_in: number;
  qty_out: number;
}

export interface CashierShiftLite {
  cashier_id: string;
  opened_at: string;
  closed_at?: string | null;
  status?: string;
}

export function getLocalDateStr(d: Date = new Date()): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function normalizeNonNegativeInt(value: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0) {
    throw new Error('Jumlah fisik harus berupa bilangan bulat >= 0.');
  }
  return n;
}

/**
 * Sort active products by category name A -> Z, with products missing category_id
 * grouped at the very end under 'Tanpa Kategori', then by product name A -> Z.
 */
export function sortProductsForCycleCount(
  products: OpnameProductSource[],
  categoryMap: Map<string, string>
): SortedCycleProduct[] {
  const active = products
    .filter((p) => p.is_active !== false)
    .map((product) => {
      const rawCat = product.category_id ? categoryMap.get(String(product.category_id)) : undefined;
      const trimmed = (rawCat || '').trim();
      const categoryGroup = trimmed.length > 0 ? trimmed : UNCATEGORIZED_GROUP;
      return { product, categoryGroup };
    });

  active.sort((a, b) => {
    const aUncat = a.categoryGroup === UNCATEGORIZED_GROUP;
    const bUncat = b.categoryGroup === UNCATEGORIZED_GROUP;
    if (aUncat !== bUncat) {
      return aUncat ? 1 : -1;
    }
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
  });

  return active.map((item, idx) => ({
    ...item,
    slotIndex: idx,
  }));
}

/**
 * Deterministic cross-cycle rotation:
 * On Cycle 1, slotIndex s goes to operator (s % N).
 * On Cycle 2, slotIndex s shifts to operator ((s + 1) % N), and so on across all N operators.
 */
export function resolveOperatorIndexForSlot(
  slotIndex: number,
  cycleNumber: number,
  operatorCount: number
): number {
  if (operatorCount <= 0) return 0;
  const shift = Math.max(0, cycleNumber - 1);
  return (((slotIndex + shift) % operatorCount) + operatorCount) % operatorCount;
}

/**
 * Compute stock movements strictly after `sinceIso` for a specific product.
 * Used to isolate POS sales, restocks, returns, and claims that occurred after the physical count.
 */
export function calculatePostCountMutations(
  mutations: MutationRowLite[],
  productId: string,
  sinceIso?: string | null,
  excludeReferenceNo?: string | null
): PostCountMutationBreakdown {
  const breakdown: PostCountMutationBreakdown = {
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

/**
 * Pure KPI evaluator for automatic operator scoring:
 * - Accuracy vs Final Approved Ground Truth (60%)
 * - Daily Quota Completion Discipline on Active Shift Days (25%)
 * - Verified Real Discrepancy Findings (15%)
 */
export function calculateOperatorOpnameKpis(
  operators: OpnameOperator[],
  tasks: OpnameTaskRecord[],
  shifts: CashierShiftLite[] = []
): OperatorKpiRow[] {
  const shiftDatesByOperator = new Map<string, Set<string>>();
  for (const s of shifts) {
    if (!s.cashier_id || !s.opened_at) continue;
    const dateKey = getLocalDateStr(new Date(s.opened_at));
    if (!shiftDatesByOperator.has(s.cashier_id)) {
      shiftDatesByOperator.set(s.cashier_id, new Set());
    }
    shiftDatesByOperator.get(s.cashier_id)!.add(dateKey);
  }

  const rows: OperatorKpiRow[] = operators.map((op) => {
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
        const countedDate = getLocalDateStr(new Date(t.counted_at));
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
      const taskAccuracy = Math.max(0, 100 - (Math.abs(observed - expectedAtFirstCount) / denom) * 100);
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

// ─── Operator Feature Access Helpers ──────────────────────────────────────────

const MIN_FEATURE_ACCESS_ERROR =
  'Minimal satu izin fitur (Kasir POS atau Cek Fisik Inventory) harus aktif untuk akun operator.';

export function normalizeOperatorAccessUpdate(
  current: OperatorAccessUpdatePayload,
  patch: Partial<OperatorAccessUpdatePayload>
): OperatorAccessUpdatePayload {
  const next: OperatorAccessUpdatePayload = {
    can_access_pos: current.can_access_pos,
    can_access_opname: current.can_access_opname,
    opname_only_login: current.opname_only_login,
    ...patch,
  };

  if (patch.opname_only_login === true) {
    next.can_access_opname = true;
  }

  if (patch.can_access_opname === false) {
    if (!next.can_access_pos) {
      throw new Error(MIN_FEATURE_ACCESS_ERROR);
    }
    next.opname_only_login = false;
  }

  if (patch.can_access_pos === false) {
    if (!next.can_access_opname) {
      throw new Error(MIN_FEATURE_ACCESS_ERROR);
    }
    next.opname_only_login = true;
  }

  if (!next.can_access_pos && !next.can_access_opname) {
    throw new Error(MIN_FEATURE_ACCESS_ERROR);
  }

  if (!next.can_access_pos && next.can_access_opname) {
    next.opname_only_login = true;
  }

  if (next.opname_only_login) {
    next.can_access_opname = true;
  }

  return {
    can_access_pos: Boolean(next.can_access_pos),
    can_access_opname: Boolean(next.can_access_opname),
    opname_only_login: Boolean(next.opname_only_login),
  };
}

// ─── Cloudflare D1 API Clients ────────────────────────────────────────────────

export async function getCurrentOperatorAccess(
  userId: string = '',
  fallbackRole: string = 'operator'
): Promise<CurrentOperatorAccess> {
  const defaultAccess: CurrentOperatorAccess = {
    id: userId,
    nama: 'Operator',
    role: fallbackRole || 'operator',
    is_active: true,
    can_access_pos: true,
    can_access_opname: true,
    opname_only_login: false,
  };

  try {
    const res = await apiFetch<{ access?: CurrentOperatorAccess }>(
      '/api/stock-opname/operators?mode=current_access'
    );
    const data = res?.access;
    if (!data) return defaultAccess;

    return {
      id: String(data.id || userId),
      nama: String(data.nama || 'Operator'),
      role: String(data.role || fallbackRole || 'operator'),
      is_active: data.is_active !== false,
      can_access_pos: data.can_access_pos !== false,
      can_access_opname: data.can_access_opname !== false,
      opname_only_login: Boolean(data.opname_only_login),
    };
  } catch {
    return defaultAccess;
  }
}

export const getMyOperatorAccess = getCurrentOperatorAccess;

export async function getOperatorAccessBundle(options?: {
  forceRefresh?: boolean;
}): Promise<OperatorAccessBundle> {
  const forceRefresh = Boolean(options?.forceRefresh);
  if (!forceRefresh && isCacheFresh(accessBundleCache) && accessBundleCache) {
    return {
      configs: tagRowsWithOrigin(accessBundleCache.data.configs, 'INDEXEDDB_CACHE'),
      operators: tagRowsWithOrigin(accessBundleCache.data.operators, 'INDEXEDDB_CACHE'),
      allOperators: tagRowsWithOrigin(accessBundleCache.data.allOperators, 'INDEXEDDB_CACHE'),
    };
  }

  if (!forceRefresh && accessBundleInFlight) {
    return accessBundleInFlight;
  }

  const promise = (async (): Promise<OperatorAccessBundle> => {
    const res = await apiFetch<{
      configs?: OperatorAccessConfig[];
      all_operators?: OpnameOperator[];
    }>('/api/stock-opname/operators?mode=access_configs&include_inactive=1');

    const rawAll = res?.all_operators ?? res?.configs ?? [];
    const allOperators: OpnameOperator[] = rawAll.map((r) => ({
      id: String(r.id),
      nama: String(r.nama || 'Operator'),
      role: String(r.role || 'operator'),
      created_at: r.created_at,
      email: r.email ? String(r.email) : null,
      is_active: r.is_active !== false,
      can_access_pos: r.can_access_pos !== false,
      can_access_opname: r.can_access_opname !== false,
      opname_only_login: Boolean(r.opname_only_login),
    }));

    const configs: OperatorAccessConfig[] = (res?.configs || allOperators)
      .filter((r) => r.is_active !== false)
      .map((r) => ({
        id: String(r.id),
        nama: String(r.nama || 'Operator'),
        email: r.email ? String(r.email) : null,
        role: String(r.role || 'operator'),
        created_at: r.created_at,
        is_active: true,
        can_access_pos: r.can_access_pos !== false,
        can_access_opname: r.can_access_opname !== false,
        opname_only_login: Boolean(r.opname_only_login),
      }));

    const operators = allOperators.filter(
      (op) => op.is_active !== false && op.can_access_opname !== false
    );

    const bundle: OperatorAccessBundle = { configs, operators, allOperators };
    accessBundleCache = { data: bundle, fetchedAt: Date.now() };
    return {
      configs: tagRowsWithOrigin(configs, 'D1_LIVE'),
      operators: tagRowsWithOrigin(operators, 'D1_LIVE'),
      allOperators: tagRowsWithOrigin(allOperators, 'D1_LIVE'),
    };
  })();

  accessBundleInFlight = promise;
  try {
    return await promise;
  } finally {
    if (accessBundleInFlight === promise) {
      accessBundleInFlight = null;
    }
  }
}

export async function getOperatorAccessConfigs(options?: {
  forceRefresh?: boolean;
}): Promise<OperatorAccessConfig[]> {
  const bundle = await getOperatorAccessBundle(options);
  return bundle.configs;
}

export const getOperatorAccessList = getOperatorAccessConfigs;

export async function reassignPendingTasksFromOperator(
  disabledOperatorId: string,
  todayStr: string = getLocalDateStr()
): Promise<number> {
  if (!disabledOperatorId) return 0;

  const res = await apiFetch<{ reassignedCount?: number }>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'reassign_tasks',
      disabled_operator_id: disabledOperatorId,
      today_str: todayStr,
    }),
  });

  clearStockOpnameCache();
  return Number(res?.reassignedCount ?? 0);
}

/**
 * Reassign open stock opname tasks ('pending' & 'recount_requested') belonging to
 * inactive or opname-disabled operators evenly across active opname-enabled operators,
 * or return them to the cycle/audit queue if no active opname operator exists.
 */
export async function reassignTasksFromInactiveOperators(
  todayStr: string = getLocalDateStr()
): Promise<InactiveHandoverResult> {
  const res = await apiFetch<Partial<InactiveHandoverResult>>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'reassign_tasks',
      today_str: todayStr,
    }),
  });

  clearStockOpnameCache();
  return {
    reassignedCount: Number(res?.reassignedCount ?? 0),
    returnedToQueueCount: Number(res?.returnedToQueueCount ?? 0),
  };
}

export async function updateOperatorAccessConfig(
  operatorId: string,
  payload: OperatorAccessUpdatePayload
): Promise<{ config: OperatorAccessUpdatePayload; reassignedCount: number }> {
  const normalized = normalizeOperatorAccessUpdate(payload, payload);

  const res = await apiFetch<{
    config?: OperatorAccessUpdatePayload;
    reassignedCount?: number;
  }>('/api/stock-opname/operators', {
    method: 'PUT',
    body: JSON.stringify({
      operator_id: operatorId,
      can_access_pos: normalized.can_access_pos,
      can_access_opname: normalized.can_access_opname,
      opname_only_login: normalized.opname_only_login,
    }),
  });

  clearStockOpnameCache();
  return {
    config: res?.config ?? normalized,
    reassignedCount: Number(res?.reassignedCount ?? 0),
  };
}

export const updateOperatorAccess = updateOperatorAccessConfig;

export async function getOpnameOperators(options?: {
  includeDisabled?: boolean;
  includeInactive?: boolean;
}): Promise<OpnameOperator[]> {
  try {
    const params = new URLSearchParams({ mode: 'operators' });
    if (options?.includeDisabled) params.set('include_disabled', 'true');
    if (options?.includeInactive) params.set('include_inactive', 'true');

    const res = await apiFetch<{ operators?: OpnameOperator[] }>(
      `/api/stock-opname/operators?${params.toString()}`
    );

    return (res?.operators || []).map((r) => ({
      id: String(r.id),
      nama: String(r.nama || 'Operator'),
      role: String(r.role || 'operator'),
      created_at: r.created_at,
      email: r.email ?? null,
      is_active: r.is_active !== false,
      can_access_pos: r.can_access_pos !== false,
      can_access_opname: r.can_access_opname !== false,
      opname_only_login: Boolean(r.opname_only_login),
    }));
  } catch (err: any) {
    console.warn('[stockOpnameService] getOpnameOperators error:', err?.message || err);
    return [];
  }
}

export async function getOrCreateActiveCycle(): Promise<OpnameCycle> {
  const res = await apiFetch<{ cycle: OpnameCycle }>(
    '/api/stock-opname?action=active_cycle'
  );
  return res.cycle;
}

export async function completeOpnameCycle(cycleId?: string): Promise<OpnameCycle> {
  const res = await apiFetch<{ cycle: OpnameCycle }>('/api/stock-opname', {
    method: 'POST',
    body: JSON.stringify({
      action: 'complete_cycle',
      ...(cycleId ? { cycle_id: cycleId } : {}),
    }),
  });
  clearStockOpnameCache();
  return res.cycle;
}

/**
 * Reassign unfinished tasks from previous dates where the assigned operator had NO shift (libur)
 * to operators working today, strictly respecting the daily quota per operator.
 */
export async function deferMissedOperatorTasksToNextDay(params: {
  todayStr: string;
  quota: number;
  activeOperatorIdsToday: string[];
  allOperators: OpnameOperator[];
}): Promise<{ deferredCount: number; todayLoadMap: Map<string, number> }> {
  const res = await apiFetch<{
    deferredCount?: number;
    todayLoad?: Record<string, number>;
  }>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'defer_missed_tasks',
      today_str: params.todayStr,
      quota: params.quota,
      active_operator_ids_today: params.activeOperatorIdsToday,
    }),
  });

  const todayLoadMap = new Map<string, number>();
  for (const [opId, count] of Object.entries(res?.todayLoad || {})) {
    todayLoadMap.set(opId, Number(count) || 0);
  }

  return {
    deferredCount: Number(res?.deferredCount ?? 0),
    todayLoadMap,
  };
}

/**
 * Ensures daily cycle count tasks are generated for today up to `daily_opname_quota`,
 * sweeping categories A -> Z (+ 'Tanpa Kategori' last) and rotating blocks across operators on each new cycle.
 */
export async function ensureDailyOpnameAssignments(options?: {
  operatorId?: string;
  todayStr?: string;
}): Promise<DailyAssignmentResult> {
  const todayStr = options?.todayStr || getLocalDateStr();
  const res = await apiFetch<DailyAssignmentResult>('/api/stock-opname', {
    method: 'POST',
    body: JSON.stringify({
      action: 'ensure_daily_tasks',
      today_str: todayStr,
      ...(options?.operatorId ? { operator_id: options.operatorId } : {}),
    }),
  });
  clearStockOpnameCache();
  return res;
}

/**
 * Fetch today's Blind Count tasks + any Admin-requested Re-Count tasks for the logged-in operator.
 * NEVER returns `stock` or `system_stock_snapshot`.
 */
export async function getOperatorBlindTasks(
  operatorId: string,
  todayStr: string = getLocalDateStr(),
  options?: { forceRefresh?: boolean }
): Promise<OperatorBlindTask[]> {
  if (!operatorId) return [];

  const forceRefresh = Boolean(options?.forceRefresh);
  const cacheKey = `${operatorId}|${todayStr}`;

  const cached = operatorBlindTasksCache.get(cacheKey);
  if (!forceRefresh && isCacheFresh(cached) && cached) {
    return tagRowsWithOrigin(cached.data, 'INDEXEDDB_CACHE');
  }

  const inFlight = operatorBlindTasksInFlight.get(cacheKey);
  if (!forceRefresh && inFlight) {
    return inFlight;
  }

  const promise = (async (): Promise<OperatorBlindTask[]> => {
    const params = new URLSearchParams({
      action: 'operator_blind_tasks',
      scheduled_date: todayStr,
      operator_id: operatorId,
    });

    const res = await apiFetch<{ tasks?: OperatorBlindTask[] }>(
      `/api/stock-opname?${params.toString()}`
    );
    const tasks = res?.tasks || [];
    operatorBlindTasksCache.set(cacheKey, { data: tasks, fetchedAt: Date.now() });
    return tagRowsWithOrigin(tasks, 'D1_LIVE');
  })();

  operatorBlindTasksInFlight.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    if (operatorBlindTasksInFlight.get(cacheKey) === promise) {
      operatorBlindTasksInFlight.delete(cacheKey);
    }
  }
}

export const getOperatorDailyTasks = getOperatorBlindTasks;

/**
 * Operator submits Blind Count physical qty.
 * Locks `system_stock_snapshot` and `counted_at` at the exact instant of submission on the server.
 */
export async function submitOperatorBlindCount(
  taskId: string,
  observedQty: number,
  notes?: string
): Promise<OpnameTaskRecord> {
  const cleanQty = normalizeNonNegativeInt(observedQty);

  const res = await apiFetch<{ task: OpnameTaskRecord }>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'submit_blind_count',
      task_id: taskId,
      observed_qty: cleanQty,
      notes: notes?.trim() || null,
    }),
  });

  clearAdminStockOpnameCaches();
  if (res?.task) {
    markDataOrigin(res.task, 'D1_LIVE', { deep: false });
    patchOperatorBlindTaskCache(res.task);
  }
  return res.task;
}

export async function requestTaskRecount(
  taskId: string,
  recountOperatorId: string,
  notes?: string
): Promise<OpnameTaskRecord> {
  if (!recountOperatorId) {
    throw new Error('Harap pilih operator untuk melakukan pemeriksaan ulang (re-count).');
  }

  const res = await apiFetch<{ task: OpnameTaskRecord }>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'request_recount',
      task_id: taskId,
      recount_operator_id: recountOperatorId,
      notes: notes?.trim() || null,
    }),
  });

  clearStockOpnameCache();
  return res.task;
}

export async function submitRecountObservation(
  taskId: string,
  recountQty: number,
  recountOperatorId?: string,
  notes?: string
): Promise<OpnameTaskRecord> {
  const cleanQty = normalizeNonNegativeInt(recountQty);

  const res = await apiFetch<{ task: OpnameTaskRecord }>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'submit_recount',
      task_id: taskId,
      recount_qty: cleanQty,
      ...(recountOperatorId ? { recount_operator_id: recountOperatorId } : {}),
      ...(notes !== undefined ? { notes: notes.trim() || null } : {}),
    }),
  });

  clearAdminStockOpnameCaches();
  if (res?.task) {
    markDataOrigin(res.task, 'D1_LIVE', { deep: false });
    patchOperatorBlindTaskCache(res.task);
  }
  return res.task;
}

export async function getActiveCycleProgress(options?: {
  forceRefresh?: boolean;
  skipProductCount?: boolean;
}): Promise<OpnameCycleProgress> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const skipProductCount = options?.skipProductCount !== false;

  if (!forceRefresh && isCacheFresh(progressCache) && progressCache) {
    const copy = { ...progressCache.data };
    markDataOrigin(copy, 'INDEXEDDB_CACHE', { deep: false });
    return copy;
  }

  if (!forceRefresh && progressInFlight) {
    return progressInFlight;
  }

  const promise = (async (): Promise<OpnameCycleProgress> => {
    const url = skipProductCount
      ? '/api/stock-opname?action=progress&skip_product_count=1'
      : '/api/stock-opname?action=progress';

    const [res, catalogResult] = await Promise.all([
      apiFetch<{
        progress: OpnameCycleProgress & {
          totalActiveProducts: number | null;
          productCountSkipped?: boolean;
          product_count_skipped?: boolean;
        };
        product_count_skipped?: boolean;
      }>(url),
      skipProductCount
        ? loadSyncedProductsCatalog({ activeOnly: true }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const rawProgress = res.progress;
    const serverTotal =
      rawProgress.totalActiveProducts !== null && rawProgress.totalActiveProducts !== undefined
        ? Number(rawProgress.totalActiveProducts)
        : null;
    const computedTotal =
      serverTotal !== null
        ? serverTotal
        : Array.isArray(catalogResult?.data)
          ? catalogResult.data.length
          : 0;

    const progress: OpnameCycleProgress = {
      cycleNumber: Number(rawProgress.cycleNumber ?? 1),
      totalActiveProducts: computedTotal,
      assignedInCycle: Number(rawProgress.assignedInCycle ?? 0),
      countedOrResolvedInCycle: Number(rawProgress.countedOrResolvedInCycle ?? 0),
      resolvedInCycle: Number(rawProgress.resolvedInCycle ?? 0),
    };

    progressCache = { data: progress, fetchedAt: Date.now() };
    const copy = { ...progress };
    markDataOrigin(copy, 'D1_LIVE', { deep: false });
    return copy;
  })();

  progressInFlight = promise;
  try {
    return await promise;
  } finally {
    if (progressInFlight === promise) {
      progressInFlight = null;
    }
  }
}

/**
 * Fetches tasks for Admin Audit & Comparison along with live system stock and post-count store mutations.
 */
export async function getOpnameComparisonList(filters?: {
  mode?: 'active_30d' | 'all' | 'custom';
  sinceDate?: string;
  startDate?: string;
  endDate?: string;
  status?: string;
  operatorId?: string;
  forceRefresh?: boolean;
}): Promise<OpnameComparisonRow[]> {
  const forceRefresh = Boolean(filters?.forceRefresh);
  const cacheKey = [
    filters?.mode || 'active_30d',
    filters?.sinceDate || '',
    filters?.startDate || '',
    filters?.endDate || '',
    filters?.status || 'all',
    filters?.operatorId || 'all',
  ].join('|');

  const cached = comparisonCache.get(cacheKey);
  if (!forceRefresh && isCacheFresh(cached) && cached) {
    return tagRowsWithOrigin(cached.data, 'INDEXEDDB_CACHE');
  }

  const inFlight = comparisonInFlight.get(cacheKey);
  if (!forceRefresh && inFlight) {
    return inFlight;
  }

  const promise = (async (): Promise<OpnameComparisonRow[]> => {
    const params = new URLSearchParams({ action: 'comparison_list' });

    if (filters?.mode) params.set('mode', filters.mode);
    if (filters?.sinceDate) params.set('since_date', filters.sinceDate);
    if (filters?.startDate) params.set('start_date', filters.startDate);
    if (filters?.endDate) params.set('end_date', filters.endDate);
    if (filters?.status && filters.status !== 'all') params.set('status', filters.status);
    if (filters?.operatorId && filters.operatorId !== 'all') {
      params.set('operator_id', filters.operatorId);
    }

    const res = await apiFetch<{ rows?: OpnameComparisonRow[] }>(
      `/api/stock-opname?${params.toString()}`
    );
    const rows = res?.rows || [];
    comparisonCache.set(cacheKey, { data: rows, fetchedAt: Date.now() });
    return tagRowsWithOrigin(rows, 'D1_LIVE');
  })();

  comparisonInFlight.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    if (comparisonInFlight.get(cacheKey) === promise) {
      comparisonInFlight.delete(cacheKey);
    }
  }
}

/**
 * Admin reconciles a task with one of 3 choices:
 * - 'use_system': keep system stock, applied_delta = 0
 * - 'use_observed': apply observed_qty - system_stock_snapshot delta to live products.stock
 * - 'use_recount': apply recount_qty - recount_system_snapshot delta (supports direct admin recount input)
 */
export async function resolveOpnameTask(params: {
  taskId: string;
  choice: OpnameResolutionChoice;
  resolvedBy: string;
  adminRecountQty?: number;
  notes?: string;
}): Promise<OpnameTaskRecord> {
  const { taskId, choice, resolvedBy, adminRecountQty, notes } = params;

  const cleanAdminQty =
    choice === 'use_recount' && adminRecountQty !== undefined && adminRecountQty !== null
      ? normalizeNonNegativeInt(adminRecountQty)
      : undefined;

  const res = await apiFetch<{
    task: OpnameTaskRecord;
    updated_product?: (Record<string, unknown> & { id: string }) | null;
  }>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'resolve_task',
      task_id: taskId,
      choice,
      resolved_by: resolvedBy,
      ...(cleanAdminQty !== undefined ? { admin_recount_qty: cleanAdminQty } : {}),
      ...(notes !== undefined ? { notes: notes.trim() || null } : {}),
    }),
  });

  if (res?.updated_product && res.updated_product.id) {
    await patchCachedProductRows([res.updated_product]);
  } else if (res?.task && Number(res.task.applied_delta ?? 0) !== 0) {
    await invalidateMasterCache('products');
  }

  clearStockOpnameCache();
  return res.task;
}

/**
 * Bulk-approve tasks where observed_qty === system_stock_snapshot (zero variance).
 */
export async function resolveBulkZeroVarianceTasks(
  taskIds: string[],
  resolvedBy: string
): Promise<number> {
  if (!taskIds || taskIds.length === 0) return 0;

  const res = await apiFetch<{ approvedCount?: number }>('/api/stock-opname/tasks', {
    method: 'POST',
    body: JSON.stringify({
      action: 'resolve_bulk_zero',
      task_ids: taskIds,
      resolved_by: resolvedBy,
    }),
  });

  clearStockOpnameCache();
  return Number(res?.approvedCount ?? taskIds.length);
}

/**
 * Fetches tasks and shifts within [startDate, endDate] and calculates Operator KPI scores.
 */
export async function getOperatorOpnameKpis(
  startDate: string,
  endDate: string,
  options?: { forceRefresh?: boolean }
): Promise<OperatorKpiRow[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const cacheKey = `${startDate}|${endDate}`;

  const cached = kpiCache.get(cacheKey);
  if (!forceRefresh && isCacheFresh(cached) && cached) {
    return tagRowsWithOrigin(cached.data, 'INDEXEDDB_CACHE');
  }

  const inFlight = kpiInFlight.get(cacheKey);
  if (!forceRefresh && inFlight) {
    return inFlight;
  }

  const promise = (async (): Promise<OperatorKpiRow[]> => {
    const params = new URLSearchParams({
      action: 'operator_kpis',
      start_date: startDate,
      end_date: endDate,
    });

    const res = await apiFetch<{ kpis?: OperatorKpiRow[] }>(
      `/api/stock-opname?${params.toString()}`
    );
    const rows = res?.kpis || [];
    kpiCache.set(cacheKey, { data: rows, fetchedAt: Date.now() });
    return tagRowsWithOrigin(rows, 'D1_LIVE');
  })();

  kpiInFlight.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    if (kpiInFlight.get(cacheKey) === promise) {
      kpiInFlight.delete(cacheKey);
    }
  }
}
