import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CONSISTENCY_AUDIT_UPDATED_EVENT,
  CONSISTENCY_CATEGORY_LABELS,
  repairEngineSummaryIssues,
  resolveDefaultFiscalYearWib,
  scanEngineConsistency,
  type ConsistencyIssue,
  type ConsistencyScanResult,
} from './orphanAuditService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);

describe('orphanAuditService (3-Engine Consistency Diagnostics)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exposes the 4 canonical 3-Engine consistency category labels', () => {
    expect(CONSISTENCY_CATEGORY_LABELS).toEqual({
      engine1_loans: 'Pinjaman',
      engine2_deposits: 'Simpanan',
      engine3_flexible_credits: 'Piutang Bergulir & Kliring',
      cash_flow_integrity: 'Buku Kas',
    });
  });

  it('resolveDefaultFiscalYearWib returns a valid 4-digit fiscal year in Jakarta WIB', () => {
    const year = resolveDefaultFiscalYearWib();
    expect(Number.isInteger(year)).toBe(true);
    expect(year).toBeGreaterThanOrEqual(2000);
    expect(year).toBeLessThanOrEqual(2100);
  });

  it('scanEngineConsistency(2026) calls apiFetch with /api/audit-orphan/scan?year=2026 and { cache: no-store }, normalizes output, and dispatches CONSISTENCY_AUDIT_UPDATED_EVENT', async () => {
    const dispatchedEvents: Array<{ type: string; detail: unknown }> = [];
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn((event: { type: string; detail?: unknown }) => {
        dispatchedEvents.push({ type: event.type, detail: event.detail });
        return true;
      }),
    });

    const sampleIssues: ConsistencyIssue[] = [
      {
        id: 'loan-arith:loan-1',
        category: 'engine1_loans',
        issueCode: 'LOAN_ARITHMETIC_MISMATCH',
        severity: 'HIGH',
        sourceTable: 'loans',
        recordId: 'loan-1',
        referenceCode: 'LN2026-0001',
        memberName: 'Budi Santoso',
        memberNrp: '19800101',
        transactionDate: '2026-03-10',
        expectedValue: 5_000_000,
        actualValue: 4_500_000,
        differenceAmount: 500_000,
        description: 'Pinjaman LN2026-0001 tidak seimbang',
        reason: 'paid_principal + remaining_principal != principal_amount',
        repairable: true,
        repairAction: 'repair_engine_summaries',
      },
      {
        id: 'pos-missing-cf:sale-1',
        category: 'cash_flow_integrity',
        issueCode: 'POS_CASH_MISSING_CASH_FLOW',
        severity: 'HIGH',
        sourceTable: 'sales',
        recordId: 'sale-1',
        referenceCode: 'POS-20260312-0001',
        memberName: null,
        memberNrp: null,
        transactionDate: '2026-03-12',
        expectedValue: 150_000,
        actualValue: 0,
        differenceAmount: 150_000,
        description: 'Penjualan POS tunai belum tercatat di cash_flow',
        reason: 'Transaksi selesai tidak memiliki mutasi cash_flow',
        repairable: false,
      },
    ];

    mockedApiFetch.mockResolvedValueOnce({
      year: 2026,
      scannedAt: '2026-12-17T02:00:00.000Z',
      totalIssues: 2,
      summaryByCategory: {
        engine1_loans: 1,
        engine2_deposits: 0,
        engine3_flexible_credits: 0,
        cash_flow_integrity: 1,
      },
      issues: sampleIssues,
    } satisfies ConsistencyScanResult);

    const result = await scanEngineConsistency(2026);

    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/audit-orphan/scan?year=2026', {
      cache: 'no-store',
    });

    expect(result).toEqual({
      year: 2026,
      scannedAt: '2026-12-17T02:00:00.000Z',
      totalIssues: 2,
      summaryByCategory: {
        engine1_loans: 1,
        engine2_deposits: 0,
        engine3_flexible_credits: 0,
        cash_flow_integrity: 1,
      },
      issues: sampleIssues,
      excludedHistoricalImportedSalesCount: 0,
    });

    expect(dispatchedEvents).toHaveLength(1);
    expect(dispatchedEvents[0]).toEqual({
      type: CONSISTENCY_AUDIT_UPDATED_EVENT,
      detail: { year: 2026, totalIssues: 2 },
    });
  });

  it('scanEngineConsistency derives summaryByCategory and totalIssues defensively when backend omits summary fields', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      issues: [
        {
          id: 'dep-alltime:dep-1',
          category: 'engine2_deposits',
          issueCode: 'DEPOSIT_ALL_TIME_MISMATCH',
          severity: 'HIGH',
          sourceTable: 'member_deposits',
          recordId: 'dep-1',
          referenceCode: 'WAJIB-DEP1',
          memberName: 'Ani Wijaya',
          memberNrp: '19900202',
          transactionDate: '2026-04-01',
          expectedValue: 1_200_000,
          actualValue: 1_000_000,
          differenceAmount: 200_000,
          description: 'Akumulasi simpanan tidak sesuai saldo',
          reason: 'Selisih total_in_all_time - total_out_all_time vs balance',
          repairable: true,
        },
      ],
    });

    const result = await scanEngineConsistency(2025);

    expect(mockedApiFetch).toHaveBeenCalledWith('/api/audit-orphan/scan?year=2025', {
      cache: 'no-store',
    });
    expect(result.year).toBe(2025);
    expect(result.totalIssues).toBe(1);
    expect(result.summaryByCategory).toEqual({
      engine1_loans: 0,
      engine2_deposits: 1,
      engine3_flexible_credits: 0,
      cash_flow_integrity: 0,
    });
    expect(result.scannedAt).toBeTruthy();
  });

  it('repairEngineSummaryIssues sends { action: repair_engine_summaries, items } to POST /api/audit-orphan/sync and filters out non-repairable items', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      repairedCount: 2,
      skippedCount: 0,
      errors: [],
      updatedTables: ['loans', 'member_deposits'],
    });

    const res = await repairEngineSummaryIssues([
      { sourceTable: 'loans', recordId: 'loan-1', repairable: true },
      { sourceTable: 'member_deposits', recordId: 'dep-1' },
      { sourceTable: 'sales', recordId: 'sale-1', repairable: false },
    ]);

    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/audit-orphan/sync', {
      method: 'POST',
      body: JSON.stringify({
        action: 'repair_engine_summaries',
        items: [
          { sourceTable: 'loans', recordId: 'loan-1' },
          { sourceTable: 'member_deposits', recordId: 'dep-1' },
        ],
      }),
    });

    expect(res).toEqual({
      repairedCount: 2,
      skippedCount: 0,
      errors: [],
      updatedTables: ['loans', 'member_deposits'],
    });
  });

  it('repairEngineSummaryIssues avoids unnecessary network calls when no repairable items are supplied', async () => {
    const res = await repairEngineSummaryIssues([
      { sourceTable: 'cash_flow', recordId: 'cf-1', repairable: false },
    ]);

    expect(mockedApiFetch).not.toHaveBeenCalled();
    expect(res).toEqual({
      repairedCount: 0,
      skippedCount: 1,
      errors: [],
      updatedTables: [],
    });
  });

  it('contains zero legacy table references or legacy delete/sync functions in source code', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const sourceText = fsModule.readFileSync(
      new URL('./orphanAuditService.ts', import.meta.url),
      'utf8'
    );

    for (const forbidden of [
      'loan_schedules',
      'loan_repayments',
      'deposit_transactions',
      'store_credit_payments',
      'deleteOrphanRecords',
      'cleanupRedundantLegacy',
      'syncUnreceiptedInstallments',
      'scanAllOrphanRecords',
    ]) {
      expect(sourceText).not.toContain(forbidden);
    }
  });
});
