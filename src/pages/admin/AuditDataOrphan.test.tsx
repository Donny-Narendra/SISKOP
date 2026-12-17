import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import AuditDataOrphan, { computeEstimatedNetCashImpact } from './AuditDataOrphan';
import {
  backfillPosCashFlowIssues,
  deleteOrphanCashFlowIssues,
  type ConsistencyIssue,
  type ConsistencyScanResult,
} from '../../services/orphanAuditService';

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

describe('AuditDataOrphan Page (Cek Konsistensi 3 Mesin Pra-RAT)', () => {
  it('renders Ready State on initial mount with Tahun Fiskal selector, Jalankan Pemeriksaan button, and 4 category summary cards', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/audit-orphan']}>
        <AuditDataOrphan initialYear={2026} />
      </MemoryRouter>
    );

    expect(html).toContain('Cek Konsistensi 3 Mesin (Pra-RAT)');
    expect(html).toContain('data-testid="consistency-year-select"');
    expect(html).toContain('data-testid="run-consistency-check-btn"');
    expect(html).toContain('Jalankan Pemeriksaan');
    expect(html).toContain('data-testid="consistency-ready-state"');

    expect(html).toContain('data-testid="summary-card-engine1_loans"');
    expect(html).toContain('Pinjaman');
    expect(html).toContain('data-testid="summary-card-engine2_deposits"');
    expect(html).toContain('Simpanan');
    expect(html).toContain('data-testid="summary-card-engine3_flexible_credits"');
    expect(html).toContain('Piutang Bergulir &amp; Kliring');
    expect(html).toContain('data-testid="summary-card-cash_flow_integrity"');
    expect(html).toContain('Buku Kas');

    expect(html).toMatch(/data-origin="VIRTUAL_COMPUTED"[^>]*data-testid="summary-count-engine1_loans"/);
    expect(html).not.toContain('data-testid="consistency-clean-banner"');
    expect(html).not.toContain('Verifikasi &amp; Audit Data Orphan');
  });

  it('initializes Tahun Fiskal select from ?year=2025 query parameter while remaining in Ready State', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/audit-orphan?year=2025']}>
        <AuditDataOrphan />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="consistency-ready-state"');
    expect(html).toMatch(/<option value="2025" selected=""/);
  });

  it('renders clean banner "Seluruh 3 Mesin & Buku Kas Konsisten (0 Anomali)" when scan finds 0 issues', () => {
    const cleanResult: ConsistencyScanResult = {
      year: 2026,
      scannedAt: '2026-12-17T03:00:00.000Z',
      totalIssues: 0,
      summaryByCategory: {
        engine1_loans: 0,
        engine2_deposits: 0,
        engine3_flexible_credits: 0,
        cash_flow_integrity: 0,
      },
      issues: [],
    };

    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/audit-orphan']}>
        <AuditDataOrphan initialResult={cleanResult} initialYear={2026} />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="consistency-clean-banner"');
    expect(html).toContain('Seluruh 3 Mesin &amp; Buku Kas Konsisten (0 Anomali)');
    expect(html).not.toContain('data-testid="consistency-ready-state"');
  });

  it('renders 4-category issues with Option B 3-layer DataOrigin colors and shows repair action ONLY for repairable=true items', () => {
    const resultWithIssues: ConsistencyScanResult = {
      year: 2026,
      scannedAt: '2026-12-17T03:15:00.000Z',
      totalIssues: 4,
      summaryByCategory: {
        engine1_loans: 1,
        engine2_deposits: 1,
        engine3_flexible_credits: 1,
        cash_flow_integrity: 1,
      },
      issues: [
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
          transactionDate: '2026-04-10',
          expectedValue: 5_000_000,
          actualValue: 4_500_000,
          differenceAmount: 500_000,
          description: 'Pinjaman LN2026-0001 tidak seimbang',
          reason: 'paid_principal + remaining_principal != principal_amount',
          repairable: true,
          repairAction: 'repair_engine_summaries',
        },
        {
          id: 'dep-alltime:dep-1',
          category: 'engine2_deposits',
          issueCode: 'DEPOSIT_ALL_TIME_MISMATCH',
          severity: 'HIGH',
          sourceTable: 'member_deposits',
          recordId: 'dep-1',
          referenceCode: 'WAJIB-11223344',
          memberName: 'Ani Wijaya',
          memberNrp: '19850505',
          transactionDate: '2026-05-01',
          expectedValue: 1_200_000,
          actualValue: 1_000_000,
          differenceAmount: 200_000,
          description: 'Akumulasi simpanan WAJIB tidak cocok',
          reason: 'total_in_all_time - total_out_all_time != balance',
          repairable: true,
          repairAction: 'repair_engine_summaries',
        },
        {
          id: 'clearance-resigned-debt:mem-9',
          category: 'engine3_flexible_credits',
          issueCode: 'RESIGNED_DEBT_MISSING_SISA_KLIRING',
          severity: 'HIGH',
          sourceTable: 'anggota',
          recordId: 'mem-9',
          referenceCode: '99990009',
          memberName: 'Citra Eks',
          memberNrp: '99990009',
          transactionDate: '2026-06-15',
          expectedValue: 'SISA_KLIRING ACTIVE > Rp 0',
          actualValue: 'Tidak ditemukan SISA_KLIRING ACTIVE',
          differenceAmount: 0,
          description: 'Anggota RESIGNED_DEBT belum punya SISA_KLIRING ACTIVE',
          reason: 'Status RESIGNED_DEBT wajib punya siklus SISA_KLIRING aktif',
          repairable: false,
        },
        {
          id: 'pos-missing-cf:sale-1',
          category: 'cash_flow_integrity',
          issueCode: 'POS_CASH_MISSING_CASH_FLOW',
          severity: 'HIGH',
          sourceTable: 'sales',
          recordId: 'sale-1',
          referenceCode: 'POS-20260701-009',
          memberName: null,
          memberNrp: null,
          transactionDate: '2026-07-01',
          expectedValue: 250_000,
          actualValue: 0,
          differenceAmount: 250_000,
          description: 'Penjualan POS tunai belum masuk cash_flow',
          reason: 'Transaksi POS tunai selesai tidak ada di tabel cash_flow',
          repairable: false,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/audit-orphan']}>
        <AuditDataOrphan initialResult={resultWithIssues} initialYear={2026} />
      </MemoryRouter>
    );

    // 4 category cards & Option B 3-layer DataOrigin checks
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('data-origin="D1_LIVE"');
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(html).toContain('<th data-origin-static="true"');

    // Values displayed across computed vs D1 live
    expect(html).toContain('LN2026-0001');
    expect(html).toContain('5.000.000');
    expect(html).toContain('4.500.000');
    expect(html).toContain('500.000');
    expect(html).toContain('WAJIB-11223344');
    expect(html).toContain('1.200.000');
    expect(html).toContain('POS-20260701-009');
    expect(html).toContain('250.000');

    // Repair buttons strictly for repairable: true items only
    expect(html).toContain('data-testid="repair-issue-btn-loan-arith:loan-1"');
    expect(html).toContain('data-testid="repair-issue-btn-dep-alltime:dep-1"');
    expect(html).not.toContain('data-testid="repair-issue-btn-clearance-resigned-debt:mem-9"');
    expect(html).not.toContain('data-testid="repair-issue-btn-pos-missing-cf:sale-1"');
    expect(html).toContain('Audit Manual');
  });

  it('displays excluded historical imported sales info note when excludedHistoricalImportedSalesCount > 0 while keeping Buku Kas count to real anomalies', () => {
    const resultWithExcluded: ConsistencyScanResult = {
      year: 2026,
      scannedAt: '2026-12-17T03:30:00.000Z',
      totalIssues: 1,
      excludedHistoricalImportedSalesCount: 2233,
      summaryByCategory: {
        engine1_loans: 0,
        engine2_deposits: 0,
        engine3_flexible_credits: 0,
        cash_flow_integrity: 1,
      },
      issues: [
        {
          id: 'cf-orphan:318a8b9e-0000-0000-0000-000000000001',
          category: 'cash_flow_integrity',
          issueCode: 'CASH_FLOW_ORPHAN_REFERENCE',
          severity: 'HIGH',
          sourceTable: 'cash_flow',
          recordId: '318a8b9e-0000-0000-0000-000000000001',
          referenceCode: 'CF-318A8B9E',
          memberName: null,
          memberNrp: null,
          transactionDate: '2026-11-10',
          expectedValue: 'Referensi valid (sales)',
          actualValue: 50_000,
          differenceAmount: 50_000,
          description: 'Mutasi kas uji orphan',
          reason: 'reference_id tidak ditemukan pada sales',
          repairable: false,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/audit-orphan']}>
        <AuditDataOrphan initialResult={resultWithExcluded} initialYear={2026} />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="excluded-historical-sales-info"');
    expect(html).toContain('2.233');
    expect(html).toContain(
      'nota impor riwayat penjualan historis dikecualikan dari pemeriksaan kas masuk POS.'
    );
    expect(html).toMatch(
      /data-testid="summary-count-cash_flow_integrity"[^>]*>1</
    );
    expect(html).toContain('CF-318A8B9E');
    // Orphan cash_flow row has selectable checkbox and Hapus Kas button
    expect(html).toContain(
      'data-testid="select-issue-checkbox-cf-orphan:318a8b9e-0000-0000-0000-000000000001"'
    );
    expect(html).toContain(
      'data-testid="delete-orphan-cf-issue-btn-cf-orphan:318a8b9e-0000-0000-0000-000000000001"'
    );
    expect(html).toContain('Hapus Kas');
  });

  it('computes net cash impact accurately for delete_orphan_cash_flow and backfill_pos_cash_flow, and triggers zero scan calls on mount', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/audit-orphan']}>
        <AuditDataOrphan initialYear={2026} />
      </MemoryRouter>
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const orphanIssues: ConsistencyIssue[] = [
      {
        id: 'cf-orphan:318a8b9e',
        category: 'cash_flow_integrity',
        issueCode: 'CASH_FLOW_ORPHAN_REFERENCE',
        severity: 'HIGH',
        sourceTable: 'cash_flow',
        recordId: '318a8b9e',
        referenceCode: 'CF-318A8B9E',
        memberName: null,
        memberNrp: null,
        transactionDate: '2026-02-10',
        expectedValue: 'Referensi valid (member_deposits)',
        actualValue: 200_000,
        differenceAmount: 200_000,
        description: 'Kas masuk orphan',
        reason: 'reference_id tidak ditemukan',
        repairable: false,
        cashDirection: 'in',
      },
      {
        id: 'cf-orphan:38b91702',
        category: 'cash_flow_integrity',
        issueCode: 'CASH_FLOW_ORPHAN_REFERENCE',
        severity: 'HIGH',
        sourceTable: 'cash_flow',
        recordId: '38b91702',
        referenceCode: 'CF-38B91702',
        memberName: null,
        memberNrp: null,
        transactionDate: '2026-03-05',
        expectedValue: 'Referensi valid (member_deposits)',
        actualValue: 50_000,
        differenceAmount: 50_000,
        description: 'Kas keluar orphan',
        reason: 'reference_id tidak ditemukan',
        repairable: false,
        cashDirection: 'out',
      },
    ];

    expect(computeEstimatedNetCashImpact('delete_orphan_cash_flow', orphanIssues)).toBe(-150_000);

    const posIssues: ConsistencyIssue[] = [
      {
        id: 'pos-missing-cf:sale-1',
        category: 'cash_flow_integrity',
        issueCode: 'POS_CASH_MISSING_CASH_FLOW',
        severity: 'HIGH',
        sourceTable: 'sales',
        recordId: 'sale-1',
        referenceCode: 'POS-20260701-009',
        memberName: null,
        memberNrp: null,
        transactionDate: '2026-07-01',
        expectedValue: 250_000,
        actualValue: 0,
        differenceAmount: 250_000,
        description: 'Penjualan POS tunai belum masuk cash_flow',
        reason: 'Tidak ada mutasi cash_flow',
        repairable: false,
        cashDirection: 'in',
      },
    ];

    expect(computeEstimatedNetCashImpact('backfill_pos_cash_flow', posIssues)).toBe(250_000);
  });

  it('calls POST /api/audit-orphan/sync with delete_orphan_cash_flow and backfill_pos_cash_flow payloads via orphanAuditService', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
      if (parsed.action === 'delete_orphan_cash_flow') {
        return new Response(
          JSON.stringify({
            ok: true,
            action: 'delete_orphan_cash_flow',
            deletedCount: 2,
            skippedCount: 0,
            netCashImpact: -150_000,
            earliestAffectedDate: '2026-02-10',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          action: 'backfill_pos_cash_flow',
          insertedCount: 1,
          skippedCount: 0,
          earliestAffectedDate: '2026-04-10',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    try {
      const delRes = await deleteOrphanCashFlowIssues(['cf-1', 'cf-2', 'cf-1']);
      expect(delRes.deletedCount).toBe(2);
      expect(delRes.netCashImpact).toBe(-150_000);
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/audit-orphan/sync',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            action: 'delete_orphan_cash_flow',
            cashFlowIds: ['cf-1', 'cf-2'],
          }),
        })
      );

      const backfillRes = await backfillPosCashFlowIssues(['sale-1']);
      expect(backfillRes.insertedCount).toBe(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/audit-orphan/sync',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            action: 'backfill_pos_cash_flow',
            saleIds: ['sale-1'],
          }),
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('contains zero window.alert or window.confirm calls and zero legacy scan symbols', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const pageSource = fsModule.readFileSync(
      new URL('./AuditDataOrphan.tsx', import.meta.url),
      'utf8'
    );
    expect(pageSource).not.toMatch(/window\.(alert|confirm)\b/);
    expect(pageSource).not.toContain('deleteOrphanRecords');
    expect(pageSource).not.toContain('loan_schedules');
    expect(pageSource).not.toContain('loan_repayments');
    expect(pageSource).not.toContain('deposit_transactions');
  });
});
