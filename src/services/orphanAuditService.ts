import { apiFetch } from '../lib/apiClient';

export type ConsistencyCategory =
  | 'engine1_loans'
  | 'engine2_deposits'
  | 'engine3_flexible_credits'
  | 'cash_flow_integrity';

export type ConsistencySeverity = 'HIGH' | 'MEDIUM';

export type ConsistencySourceTable =
  | 'loans'
  | 'member_deposits'
  | 'flexible_credits'
  | 'anggota'
  | 'sales'
  | 'cash_flow';

export type ConsistencySummaryByCategory = Record<ConsistencyCategory, number>;

export interface ConsistencyIssue {
  id: string;
  category: ConsistencyCategory;
  issueCode: string;
  severity: ConsistencySeverity;
  sourceTable: ConsistencySourceTable;
  recordId: string;
  referenceCode: string;
  memberName: string | null;
  memberNrp: string | null;
  transactionDate: string;
  expectedValue: string | number | null;
  actualValue: string | number | null;
  differenceAmount: number;
  description: string;
  reason: string;
  repairable: boolean;
  repairAction?: 'repair_engine_summaries';
}

export interface ConsistencyScanResult {
  year: number;
  scannedAt: string;
  totalIssues: number;
  summaryByCategory: ConsistencySummaryByCategory;
  issues: ConsistencyIssue[];
  excludedHistoricalImportedSalesCount?: number;
}

export interface RepairEngineSummariesResult {
  repairedCount: number;
  skippedCount: number;
  errors: string[];
  updatedTables: Array<'loans' | 'member_deposits' | 'flexible_credits'>;
}

export interface ConsistencyAuditUpdatedDetail {
  year: number;
  totalIssues: number;
}

export const CONSISTENCY_CATEGORY_LABELS: Record<ConsistencyCategory, string> = {
  engine1_loans: 'Pinjaman',
  engine2_deposits: 'Simpanan',
  engine3_flexible_credits: 'Piutang Bergulir & Kliring',
  cash_flow_integrity: 'Buku Kas',
};

export const CONSISTENCY_CATEGORY_ORDER: ReadonlyArray<ConsistencyCategory> = [
  'engine1_loans',
  'engine2_deposits',
  'engine3_flexible_credits',
  'cash_flow_integrity',
];

export const CONSISTENCY_AUDIT_UPDATED_EVENT = 'simkop:consistency-audit-updated';

export function notifyConsistencyAuditUpdated(detail: ConsistencyAuditUpdatedDetail): void {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent<ConsistencyAuditUpdatedDetail>(CONSISTENCY_AUDIT_UPDATED_EVENT, {
          detail,
        })
      );
    }
  } catch {
    // Non-blocking in SSR/non-browser environments
  }
}

export function resolveDefaultFiscalYearWib(): number {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
    }).formatToParts(new Date());
    const yearPart = parts.find((part) => part.type === 'year')?.value;
    const parsed = yearPart ? Number.parseInt(yearPart, 10) : Number.NaN;
    if (Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2100) {
      return parsed;
    }
  } catch {
    // Fallback to UTC+7 math in restricted runtimes
  }
  const utcPlus7 = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const fallbackYear = utcPlus7.getUTCFullYear();
  if (fallbackYear >= 2000 && fallbackYear <= 2100) {
    return fallbackYear;
  }
  return 2026;
}

function normalizeYear(year?: number): number {
  if (typeof year === 'number' && Number.isInteger(year) && year >= 2000 && year <= 2100) {
    return year;
  }
  return resolveDefaultFiscalYearWib();
}

function createEmptySummaryByCategory(): ConsistencySummaryByCategory {
  return {
    engine1_loans: 0,
    engine2_deposits: 0,
    engine3_flexible_credits: 0,
    cash_flow_integrity: 0,
  };
}

function isConsistencyCategory(value: unknown): value is ConsistencyCategory {
  return (
    value === 'engine1_loans' ||
    value === 'engine2_deposits' ||
    value === 'engine3_flexible_credits' ||
    value === 'cash_flow_integrity'
  );
}

function normalizeIssue(raw: Partial<ConsistencyIssue>): ConsistencyIssue {
  const category: ConsistencyCategory = isConsistencyCategory(raw.category)
    ? raw.category
    : 'cash_flow_integrity';
  const severity: ConsistencySeverity = raw.severity === 'MEDIUM' ? 'MEDIUM' : 'HIGH';
  const repairable = Boolean(raw.repairable);

  return {
    id: String(raw.id ?? ''),
    category,
    issueCode: String(raw.issueCode ?? 'CONSISTENCY_ISSUE'),
    severity,
    sourceTable: (raw.sourceTable ?? 'cash_flow') as ConsistencySourceTable,
    recordId: String(raw.recordId ?? ''),
    referenceCode: String(raw.referenceCode ?? '-'),
    memberName: raw.memberName != null ? String(raw.memberName) : null,
    memberNrp: raw.memberNrp != null ? String(raw.memberNrp) : null,
    transactionDate: String(raw.transactionDate ?? ''),
    expectedValue:
      raw.expectedValue === undefined ? null : (raw.expectedValue as string | number | null),
    actualValue:
      raw.actualValue === undefined ? null : (raw.actualValue as string | number | null),
    differenceAmount: Number(raw.differenceAmount ?? 0) || 0,
    description: String(raw.description ?? ''),
    reason: String(raw.reason ?? ''),
    repairable,
    ...(repairable && raw.repairAction ? { repairAction: raw.repairAction } : {}),
  };
}

export function normalizeConsistencyScanResult(
  raw: Partial<ConsistencyScanResult> | null | undefined,
  fallbackYear?: number
): ConsistencyScanResult {
  const resolvedYear = normalizeYear(
    typeof raw?.year === 'number' ? raw.year : fallbackYear
  );
  const issues = Array.isArray(raw?.issues) ? raw.issues.map((item) => normalizeIssue(item)) : [];

  const computedSummary = createEmptySummaryByCategory();
  for (const issue of issues) {
    computedSummary[issue.category] += 1;
  }

  const rawSummary = raw?.summaryByCategory;
  const summaryByCategory: ConsistencySummaryByCategory = rawSummary
    ? {
        engine1_loans: Number(rawSummary.engine1_loans ?? computedSummary.engine1_loans) || 0,
        engine2_deposits:
          Number(rawSummary.engine2_deposits ?? computedSummary.engine2_deposits) || 0,
        engine3_flexible_credits:
          Number(
            rawSummary.engine3_flexible_credits ?? computedSummary.engine3_flexible_credits
          ) || 0,
        cash_flow_integrity:
          Number(rawSummary.cash_flow_integrity ?? computedSummary.cash_flow_integrity) || 0,
      }
    : computedSummary;

  const totalIssues =
    typeof raw?.totalIssues === 'number' && Number.isFinite(raw.totalIssues)
      ? Math.max(0, Math.trunc(raw.totalIssues))
      : issues.length;

  const scannedAt =
    typeof raw?.scannedAt === 'string' && raw.scannedAt.trim()
      ? raw.scannedAt
      : new Date().toISOString();

  const excludedHistoricalImportedSalesCount =
    typeof raw?.excludedHistoricalImportedSalesCount === 'number' &&
    Number.isFinite(raw.excludedHistoricalImportedSalesCount)
      ? Math.max(0, Math.trunc(raw.excludedHistoricalImportedSalesCount))
      : 0;

  return {
    year: resolvedYear,
    scannedAt,
    totalIssues,
    summaryByCategory,
    issues,
    excludedHistoricalImportedSalesCount,
  };
}

/**
 * Menjalankan pemeriksaan konsistensi 3 Mesin & Buku Kas secara on-demand untuk tahun fiskal tertentu.
 * Memanggil GET /api/audit-orphan/scan?year=YYYY dengan Cache-Control no-store.
 */
export async function scanEngineConsistency(year?: number): Promise<ConsistencyScanResult> {
  const resolvedYear = normalizeYear(year);
  const raw = await apiFetch<Partial<ConsistencyScanResult>>(
    `/api/audit-orphan/scan?year=${encodeURIComponent(String(resolvedYear))}`,
    { cache: 'no-store' }
  );

  const normalized = normalizeConsistencyScanResult(raw, resolvedYear);
  notifyConsistencyAuditUpdated({
    year: normalized.year,
    totalIssues: normalized.totalIssues,
  });
  return normalized;
}

export interface RepairEngineSummaryItemInput {
  sourceTable: ConsistencySourceTable;
  recordId: string;
  repairable?: boolean;
}

/**
 * Memperbaiki ringkasan kolom mesin (loans, member_deposits, flexible_credits)
 * secara deterministik dari JSON sumber otoritatif via POST /api/audit-orphan/sync.
 */
export async function repairEngineSummaryIssues(
  items: ReadonlyArray<RepairEngineSummaryItemInput>
): Promise<RepairEngineSummariesResult> {
  const validItems = (Array.isArray(items) ? items : [])
    .filter((item) => item && item.repairable !== false)
    .map((item) => ({
      sourceTable: item.sourceTable,
      recordId: String(item.recordId ?? '').trim(),
    }))
    .filter((item) => Boolean(item.sourceTable && item.recordId));

  if (validItems.length === 0) {
    return {
      repairedCount: 0,
      skippedCount: Array.isArray(items) ? items.length : 0,
      errors: [],
      updatedTables: [],
    };
  }

  const response = await apiFetch<Partial<RepairEngineSummariesResult>>('/api/audit-orphan/sync', {
    method: 'POST',
    body: JSON.stringify({
      action: 'repair_engine_summaries',
      items: validItems,
    }),
  });

  return {
    repairedCount: Number(response?.repairedCount ?? 0) || 0,
    skippedCount: Number(response?.skippedCount ?? 0) || 0,
    errors: Array.isArray(response?.errors) ? response.errors.map(String) : [],
    updatedTables: Array.isArray(response?.updatedTables)
      ? (response.updatedTables as Array<'loans' | 'member_deposits' | 'flexible_credits'>)
      : [],
  };
}
