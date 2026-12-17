import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hookHarness = vi.hoisted(() => ({
  active: false,
  index: 0,
  states: [] as unknown[],
  contextValue: undefined as unknown,
  beginRender() {
    this.index = 0;
  },
  reset() {
    this.active = false;
    this.index = 0;
    this.states = [];
    this.contextValue = undefined;
  },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();

  const useStateMock = ((initialState?: unknown) => {
    if (!hookHarness.active) {
      return actual.useState(initialState);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] =
        typeof initialState === 'function'
          ? (initialState as () => unknown)()
          : initialState;
    }
    const setState = (next: unknown) => {
      hookHarness.states[idx] =
        typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(hookHarness.states[idx])
          : next;
    };
    return [hookHarness.states[idx], setState];
  }) as typeof actual.useState;

  const useRefMock = ((initialValue?: unknown) => {
    if (!hookHarness.active) {
      return actual.useRef(initialValue);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] = { current: initialValue };
    }
    return hookHarness.states[idx];
  }) as typeof actual.useRef;

  const useEffectMock: typeof actual.useEffect = (effect, deps) => {
    if (!hookHarness.active) {
      return actual.useEffect(effect, deps);
    }
  };

  const useCallbackMock = ((fn: unknown, deps: readonly unknown[]) => {
    if (!hookHarness.active) {
      return actual.useCallback(fn as never, deps as never);
    }
    return fn;
  }) as typeof actual.useCallback;

  const useMemoMock: typeof actual.useMemo = (factory, deps) => {
    if (!hookHarness.active) {
      return actual.useMemo(factory, deps);
    }
    return factory();
  };

  const useContextMock: typeof actual.useContext = (ctx) => {
    if (!hookHarness.active) {
      return actual.useContext(ctx);
    }
    return hookHarness.contextValue as never;
  };

  return {
    ...actual,
    useState: useStateMock,
    useRef: useRefMock,
    useEffect: useEffectMock,
    useCallback: useCallbackMock,
    useMemo: useMemoMock,
    useContext: useContextMock,
    default: {
      ...((actual as { default?: Record<string, unknown> }).default ?? actual),
      useState: useStateMock,
      useRef: useRefMock,
      useEffect: useEffectMock,
      useCallback: useCallbackMock,
      useMemo: useMemoMock,
      useContext: useContextMock,
    },
  };
});

import LaporanPinjamanLunas from './LaporanPinjamanLunas';
import LoanSubsidiaryLedgerModal, {
  buildLoanSubsidiaryLedger,
  buildFinancialReportUrl,
} from '../../components/loans/LoanSubsidiaryLedgerModal';
import {
  getPaidOffLoansReport,
  clearPaidOffLoansReportCache,
  getLoanTypesForFilter,
  exportPaidOffLoansExcel,
  exportPaidOffLoansPdf,
  exportPaidOffLoanCertificatePdf,
  formatReportDate,
  type PaidOffLoansSummary,
  type PaidOffLoanReportRow,
  type LoanTypeOption,
} from '../../services/paidOffLoansReportService';
import { apiFetch } from '../../lib/apiClient';
import { getDataOrigin } from '../../utils/dataOrigin';
import { clearAllMasterSyncCache } from '../../utils/masterSyncCache';
import { loanService, pruneArchivedLoanSummaries } from '../../services/loanService';

// Mock AdminLayout
vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

// Mock apiClient
vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const sampleLoanTypes: LoanTypeOption[] = [
  { id: 'lt-reg', code: 'REG', name: 'Pinjaman Reguler' },
  { id: 'lt-khs', code: 'KHS', name: 'Pinjaman Khusus' },
];

const prabowoSchedules = Array.from({ length: 24 }, (_, idx) => {
  const period = idx + 1;
  const startDate = new Date(2024, 10 + idx, 25);
  const dueDate = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-25`;
  return {
    id: `sched-prabowo-${period}`,
    periodNumber: period,
    dueDate,
    targetAmount: 1000000,
    paidAmount: 1000000,
    status: 'paid',
    paymentDate: `${dueDate}T10:00:00.000Z`,
    paymentMethod: 'potong_gaji',
    receiptNumber: `KW-PINJ/PINJ-MIGRASI-97109810/B${period}`,
    notes: 'Pelunasan Angsuran',
  };
});

const prabowoRow: PaidOffLoanReportRow = {
  id: 'loan-prabowo-1',
  loanId: 'loan-prabowo-1',
  loanNumber: 'PINJ-MIGRASI-97109810',
  memberId: 'mem-prabowo',
  memberName: 'Prabowo Hadi',
  nrp: '97109810',
  tanggal_lahir: '1983-08-15',
  loanTypeId: 'lt-reg',
  loanTypeCode: 'REG',
  loanTypeName: 'Pinjaman Reguler',
  principalAmount: 24000000,
  tenor: 24,
  monthlyInstallment: 1000000,
  totalPaid: 24000000,
  disbursedAt: '2024-10-25',
  paidOffDate: '2026-10-25T10:00:00.000Z',
  paidOffYear: 2026,
  status: 'completed',
  paidPeriodsCount: 24,
  schedules: prabowoSchedules,
};

const budiRow: PaidOffLoanReportRow = {
  id: 'loan-budi-2',
  loanId: 'loan-budi-2',
  loanNumber: 'PJ-2025-009',
  memberId: 'mem-budi',
  memberName: 'Budi Santoso',
  nrp: '88010203',
  tanggal_lahir: '1985-05-20',
  loanTypeId: 'lt-khs',
  loanTypeCode: 'KHS',
  loanTypeName: 'Pinjaman Khusus',
  principalAmount: 12000000,
  tenor: 12,
  monthlyInstallment: 1000000,
  totalPaid: 12000000,
  disbursedAt: '2024-06-15',
  paidOffDate: '2025-06-15T09:30:00.000Z',
  paidOffYear: 2025,
  status: 'paid_off',
  paidPeriodsCount: 12,
  schedules: [],
};

const mockSummary: PaidOffLoansSummary = {
  totalPaidOffLoans: 2,
  uniqueMembersCount: 2,
  totalPrincipalAmount: 36000000,
  totalPaidAmount: 36000000,
  rows: [prabowoRow, budiRow],
};

describe('LaporanPinjamanLunas Page Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPaidOffLoansReportCache();
  });

  it('renders header, active fiscal year badge (2026), action buttons, and 3 KPI summary cards scoped to active fiscal year', () => {
    const html = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={mockSummary}
        initialLoanTypes={sampleLoanTypes}
      />
    );

    expect(html).toContain('Laporan Anggota Pinjaman Lunas');
    expect(html).toContain('data-testid="active-fiscal-year-badge"');
    expect(html).toContain('Tahun Fiskal 2026');
    expect(html).toContain('SIMKOP');
    expect(html).toContain('Simpan Pinjam');
    expect(html).toContain('Laporan Pinjaman Lunas');
    expect(html).toContain('Export Excel');
    expect(html).toContain('Cetak PDF');

    // KPI Cards scoped to active fiscal year (only Prabowo 2026, not Budi 2025)
    expect(html).toContain('Total Berkas Lunas');
    expect(html).toContain('data-testid="kpi-total-loans">1<');
    expect(html).toContain('Jumlah Anggota Lunas');
    expect(html).toContain('data-testid="kpi-unique-members">1<');
    expect(html).toContain('Total Plafon Terselesaikan');
    expect(html).toContain('24.000.000');
    expect(html).not.toContain('36.000.000');
  });

  it('renders Prabowo Hadi (2026) by default and excludes 2025 rows until fiscal year 2025 is selected', () => {
    const html2026 = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={mockSummary}
        initialLoanTypes={sampleLoanTypes}
      />
    );

    expect(html2026).toContain('Prabowo Hadi');
    expect(html2026).toContain('97109810');
    expect(html2026).toContain('15/08/1983');
    expect(html2026).toContain('PINJ-MIGRASI-97109810');
    expect(html2026).toContain('Pinjaman Reguler');
    expect(html2026).toContain('24.000.000');
    expect(html2026).toContain('24 Bln');
    expect(html2026).toContain('✓ Lunas Penuh');
    expect(html2026).not.toContain('Budi Santoso');

    const html2025 = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={mockSummary}
        initialLoanTypes={sampleLoanTypes}
        initialFiscalYear={2025}
      />
    );

    expect(html2025).toContain('Tahun Fiskal 2025');
    expect(html2025).toContain('data-testid="kpi-total-loans">1<');
    expect(html2025).toContain('12.000.000');
    expect(html2025).toContain('Budi Santoso');
    expect(html2025).toContain('Pinjaman Khusus');
    expect(html2025).toContain('12 Bln');
    expect(html2025).not.toContain('Prabowo Hadi');
  });

  it('renders filter dropdowns for Jenis Pinjaman and Tahun Lunas without "Semua Tahun" and independent year options', () => {
    const emptySummary: PaidOffLoansSummary = {
      totalPaidOffLoans: 0,
      uniqueMembersCount: 0,
      totalPrincipalAmount: 0,
      totalPaidAmount: 0,
      rows: [],
    };

    const html = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={emptySummary}
        initialLoanTypes={sampleLoanTypes}
      />
    );

    expect(html).toContain('data-testid="search-paid-loans-input"');
    expect(html).toContain('data-testid="filter-loan-type-select"');
    expect(html).toContain('Semua Jenis Pinjaman');
    expect(html).toContain('<option value="Pinjaman Reguler">Pinjaman Reguler</option>');
    expect(html).toContain('<option value="Pinjaman Khusus">Pinjaman Khusus</option>');

    expect(html).toContain('data-testid="filter-paid-year-select"');
    expect(html).not.toContain('Semua Tahun');
    expect(html).toMatch(/<option[^>]*selected[^>]*value="2026"|<option[^>]*value="2026"[^>]*selected/);
    expect(html).toContain('>2026</option>');
    expect(html).toContain('>2025</option>');
    expect(html).toContain('>2024</option>');
    expect(html).toContain('>2023</option>');
    expect(html).toContain('>2022</option>');
  });

  it('renders Detail & Surat Keterangan Lunas modal with installment schedules when initialSelectedRow is provided', () => {
    const html = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={mockSummary}
        initialLoanTypes={sampleLoanTypes}
        initialSelectedRow={prabowoRow}
      />
    );

    expect(html).toContain('data-testid="paid-loan-detail-modal"');
    expect(html).toContain('Detail &amp; Surat Keterangan Lunas Pinjaman');
    expect(html).toContain('Prabowo Hadi');
    expect(html).toContain('97109810');
    expect(html).toContain('Pinjaman Reguler');
    expect(html).toContain('Riwayat Angsuran (Periode 1 s/d 24)');
    expect(html).toContain('Ke-1');
    expect(html).toContain('Ke-24');
    expect(html).toContain('KW-PINJ/PINJ-MIGRASI-97109810/B24');
    expect(html).toContain('data-testid="print-certificate-btn"');
    expect(html).toContain('Cetak Bukti Keterangan Lunas (PDF)');
  });

  it('renders empty state gracefully when there are no paid-off loans', () => {
    const emptySummary: PaidOffLoansSummary = {
      totalPaidOffLoans: 0,
      uniqueMembersCount: 0,
      totalPrincipalAmount: 0,
      totalPaidAmount: 0,
      rows: [],
    };

    const html = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={emptySummary}
        initialLoanTypes={sampleLoanTypes}
      />
    );

    expect(html).toContain('Belum ada data pinjaman lunas yang cocok pada Tahun Fiskal 2026');
    expect(html).toContain('Menampilkan 0-0 dari 0 berkas pinjaman lunas');
  });

  it('renders Lunas Kompensasi Top-Up badge for TOPUP_SETTLED rows and safe prune-summaries React modal', () => {
    const topupSettledRow: PaidOffLoanReportRow = {
      ...prabowoRow,
      id: 'loan-topup-settled-1',
      loanId: 'loan-topup-settled-1',
      loanNumber: 'LN-TOPUP-OLD-1',
      closedReason: 'TOPUP_SETTLED',
    };
    const combinedSummary: PaidOffLoansSummary = {
      totalPaidOffLoans: 2,
      uniqueMembersCount: 2,
      totalPrincipalAmount: 48000000,
      totalPaidAmount: 48000000,
      rows: [topupSettledRow, { ...prabowoRow, id: 'loan-reg-1', loanId: 'loan-reg-1', closedReason: 'LUNAS_NORMAL' }],
    };

    const html = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={combinedSummary}
        initialLoanTypes={sampleLoanTypes}
        initialShowPruneModal={true}
        initialPruneYears={[
          { year: 2026, active_count: 2, paid_count: 5, prunable_count: 5, eligible: false },
          { year: 2024, active_count: 0, paid_count: 10, prunable_count: 4, eligible: true },
        ]}
      />
    );

    expect(html).toContain('data-testid="status-topup-settled-loan-topup-settled-1"');
    expect(html).toContain('Lunas Kompensasi Top-Up');
    expect(html).toContain('✓ Lunas Penuh');
    expect(html).toContain('data-testid="open-prune-summaries-modal-btn"');
    expect(html).toContain('Ringkas Arsip Tahunan');
    expect(html).toContain('data-testid="prune-summaries-modal"');
    expect(html).toContain('Masih Ada Pinjaman Aktif');
    expect(html).toContain('Siap Diringkas (4 akad)');
    expect(html).toMatch(/data-testid="btn-execute-prune-2026"[^>]*disabled=""/);
    expect(html).not.toMatch(/data-testid="btn-execute-prune-2024"[^>]*disabled=""/);

    const detailModalHtml = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={combinedSummary}
        initialLoanTypes={sampleLoanTypes}
        initialSelectedRow={topupSettledRow}
      />
    );
    expect(detailModalHtml).toContain('Lunas Kompensasi Top-Up');
  });

  it('executes safe Ringkas Arsip Tahunan modal flow via GET/POST /api/loans/prune-summaries with 0 native alert/confirm/prompt', async () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    const alertSpy = vi.fn();
    const confirmSpy = vi.fn();
    const promptSpy = vi.fn();
    (globalThis as { window?: unknown }).window = {
      alert: alertSpy,
      confirm: confirmSpy,
      prompt: promptSpy,
    };

    const findElementByTestId = (
      node: React.ReactNode,
      testId: string
    ): React.ReactElement<any> | null => {
      if (node === null || node === undefined || typeof node === 'boolean') return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findElementByTestId(child, testId);
          if (found) return found;
        }
        return null;
      }
      if (React.isValidElement(node)) {
        const props = (node.props ?? {}) as Record<string, any>;
        if (props['data-testid'] === testId) return node;
        if (props.children !== undefined) return findElementByTestId(props.children, testId);
      }
      return null;
    };

    const renderPage = () => {
      hookHarness.active = true;
      hookHarness.beginRender();
      try {
        return LaporanPinjamanLunas({
          initialData: mockSummary,
          initialLoanTypes: sampleLoanTypes,
        });
      } finally {
        hookHarness.active = false;
      }
    };

    try {
      vi.mocked(apiFetch).mockReset();
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          success: true,
          years: [
            { year: 2024, active_count: 0, paid_count: 10, prunable_count: 4, eligible: true },
          ],
        })
        .mockResolvedValueOnce({
          success: true,
          year: 2024,
          prunedLoansCount: 4,
        })
        .mockResolvedValueOnce({
          success: true,
          years: [
            { year: 2024, active_count: 0, paid_count: 10, prunable_count: 0, eligible: false },
          ],
        });

      const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

      let tree = renderPage();
      const openBtn = findElementByTestId(tree, 'open-prune-summaries-modal-btn');
      expect(openBtn).not.toBeNull();
      openBtn!.props.onClick();
      await flushMicrotasks();

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/prune-summaries', { method: 'GET' });

      tree = renderPage();
      const executeBtn = findElementByTestId(tree, 'btn-execute-prune-2024');
      expect(executeBtn).not.toBeNull();
      executeBtn!.props.onClick();
      await flushMicrotasks();

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/prune-summaries', {
        method: 'POST',
        body: JSON.stringify({ year: 2024 }),
      });

      tree = renderPage();
      const bannerHtml = renderToStaticMarkup(tree as React.ReactElement);
      expect(bannerHtml).toContain('data-testid="prune-modal-banner"');
      expect(bannerHtml).toContain(
        'Arsip tahun 2024 berhasil diringkas (4 akad pinjaman lunas).'
      );
      expect(bannerHtml).toContain('Sudah Diringkas');

      expect(alertSpy).not.toHaveBeenCalled();
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(promptSpy).not.toHaveBeenCalled();
      expect(bannerHtml).not.toContain('Gagal Debet');
    } finally {
      hookHarness.reset();
      vi.mocked(apiFetch).mockReset();
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});

describe('paidOffLoansReportService - Query, Auto-Sync & Exporters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPaidOffLoansReportCache();
  });

  it('includes active loans whose loan_schedules are 100% paid (Prabowo Hadi, NRP 97109810), syncs status via PATCH /api/loans/:id, and resolves loan_types.name', async () => {
    const patchCalls: Array<{ url: string; body: any }> = [];

    const mockLoans = [
      {
        id: 'loan-prabowo-1',
        loan_number: 'PINJ-MIGRASI-97109810',
        member_id: 'mem-prabowo',
        loan_type_id: 'lt-reg',
        principal_amount: 24000000,
        tenor: 24,
        agreed_tenor_months: 24,
        monthly_target: 1000000,
        disbursed_at: '2024-10-25',
        status: 'active', // Belum ter-update completed tapi 24 jadwal sudah lunas
        loan_types: { id: 'lt-reg', code: 'REG', name: 'Pinjaman Reguler' },
        anggota: { id: 'mem-prabowo', nrp: '97109810', nama: 'Prabowo Hadi', tanggal_lahir: '1983-08-15' },
        loan_schedules: Array.from({ length: 24 }, (_, idx) => ({
          id: `sp-${idx + 1}`,
          loan_id: 'loan-prabowo-1',
          period_number: idx + 1,
          due_date: `2025-${String((idx % 12) + 1).padStart(2, '0')}-25`,
          target_amount: 1000000,
          paid_amount: 1000000,
          status: 'paid',
        })),
        loan_repayments: [
          {
            id: 'rep-prabowo-24',
            loan_id: 'loan-prabowo-1',
            schedule_id: 'sp-24',
            amount_paid: 1000000,
            payment_date: '2026-10-25T10:00:00.000Z',
            payment_method: 'potong_gaji',
            receipt_number: 'KW-PINJ/PINJ-MIGRASI-97109810/B24',
          },
        ],
      },
      {
        id: 'loan-unpaid-99',
        loan_number: 'PJ-AKTIF-99',
        member_id: 'mem-other',
        loan_type_id: 'lt-khs',
        principal_amount: 10000000,
        tenor: 10,
        status: 'active',
        sisa_pinjaman: 5000000,
        loan_types: { id: 'lt-khs', code: 'KHS', name: 'Pinjaman Khusus' },
        anggota: { id: 'mem-other', nrp: '11112222', nama: 'Anggota Belum Lunas', tanggal_lahir: '1988-11-10' },
        loan_schedules: [
          {
            id: 'su-1',
            loan_id: 'loan-unpaid-99',
            period_number: 1,
            due_date: '2026-01-25',
            target_amount: 1000000,
            paid_amount: 0,
            status: 'unpaid',
          },
        ],
        loan_repayments: [],
      },
      {
        id: 'loan-old-completed',
        loan_number: 'PJ-2025-009',
        member_id: 'mem-budi',
        loan_type_id: 'lt-khs',
        principal_amount: 12000000,
        tenor: 12,
        disbursed_at: '2024-06-15',
        status: 'completed',
        loan_types: { id: 'lt-khs', code: 'KHS', name: 'Pinjaman Khusus' },
        anggota: { id: 'mem-budi', nrp: '88010203', nama: 'Budi Santoso', tanggal_lahir: '1985-05-20' },
        loan_schedules: [],
        loan_repayments: [
          {
            id: 'rep-budi-12',
            loan_id: 'loan-old-completed',
            schedule_id: null,
            amount_paid: 12000000,
            payment_date: '2025-06-15T09:00:00.000Z',
            payment_method: 'transfer',
            receipt_number: 'KW-2025-009',
          },
        ],
      },
    ];

    vi.mocked(apiFetch).mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/reports/paid-off-loans')) {
        return { loans: mockLoans, loanTypes: sampleLoanTypes };
      }
      if (url === '/api/loans/products') {
        return { loan_types: sampleLoanTypes };
      }
      if (url.startsWith('/api/loans/') && init?.method === 'PATCH') {
        patchCalls.push({ url, body: JSON.parse(String(init.body || '{}')) });
        return { success: true };
      }
      return {};
    });

    const summary = await getPaidOffLoansReport();

    expect(summary.totalPaidOffLoans).toBe(2);
    expect(summary.uniqueMembersCount).toBe(2);
    expect(summary.totalPrincipalAmount).toBe(36000000);

    // Urutan terbaru (2026 Prabowo Hadi) di baris pertama
    expect(summary.rows[0].memberName).toBe('Prabowo Hadi');
    expect(summary.rows[0].nrp).toBe('97109810');
    expect(summary.rows[0].tenor).toBe(24);
    expect(summary.rows[0].loanTypeName).toBe('Pinjaman Reguler');
    expect(summary.rows[0].paidOffYear).toBe(2026);
    expect(summary.rows[0].schedules).toHaveLength(24);

    // Anggota yang belum lunas tidak ikut masuk
    expect(summary.rows.some((r) => r.memberName === 'Anggota Belum Lunas')).toBe(false);

    // Auto-sync status 'active' -> 'completed' dipanggil untuk Prabowo Hadi
    expect(patchCalls).toContainEqual({
      url: '/api/loans/loan-prabowo-1',
      body: { status: 'completed', sisa_pinjaman: 0 },
    });

    // getLoanTypesForFilter works via /api/loans/products
    const types = await getLoanTypesForFilter();
    expect(types).toHaveLength(2);
  });

  it('generates Excel workbook and PDF documents cleanly with fiscal year metadata without errors', async () => {
    const workbook = await exportPaidOffLoansExcel([prabowoRow], null, false, 2026);
    const sheet = workbook.getWorksheet('Laporan Pinjaman Lunas');
    expect(sheet).toBeDefined();
    expect(sheet!.rowCount).toBeGreaterThanOrEqual(7);
    const sheetValues = JSON.stringify(sheet!.getSheetValues());
    expect(sheetValues).toContain('TAHUN FISKAL 2026');
    expect(sheetValues).toContain('Tahun Fiskal: 2026');

    const reportDoc = exportPaidOffLoansPdf([prabowoRow], null, false, 2026);
    expect(reportDoc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
    const pdfContent = JSON.stringify((reportDoc as any).internal.pages);
    expect(pdfContent).toContain('TAHUN FISKAL 2026');

    const certDoc = exportPaidOffLoanCertificatePdf(prabowoRow, null, false);
    expect(certDoc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });

  it('filters paid-off loans by fiscalYear (2026 vs 2025) and excludes loans settled in a different year', async () => {
    const loan2026 = {
      id: 'loan-2026-only',
      loan_number: 'PJ-2026-001',
      member_id: 'mem-1',
      loan_type_id: 'lt-reg',
      principal_amount: 5000000,
      tenor: 5,
      disbursed_at: '2025-11-01',
      updated_at: '2026-03-15T10:00:00.000Z',
      status: 'completed',
      loan_types: { id: 'lt-reg', code: 'REG', name: 'Pinjaman Reguler' },
      anggota: { id: 'mem-1', nrp: '10001', nama: 'Anggota 2026', tanggal_lahir: '1990-01-01' },
      loan_schedules: [],
      loan_repayments: [
        {
          id: 'r-2025-part',
          loan_id: 'loan-2026-only',
          schedule_id: null,
          amount_paid: 1000000,
          payment_date: '2025-12-10T10:00:00.000Z',
          payment_method: 'potong_gaji',
        },
        {
          id: 'r-2026-final',
          loan_id: 'loan-2026-only',
          schedule_id: null,
          amount_paid: 4000000,
          payment_date: '2026-03-15T10:00:00.000Z',
          payment_method: 'potong_gaji',
        },
      ],
    };

    const loan2025 = {
      id: 'loan-2025-only',
      loan_number: 'PJ-2025-001',
      member_id: 'mem-2',
      loan_type_id: 'lt-khs',
      principal_amount: 3000000,
      tenor: 3,
      disbursed_at: '2025-01-01',
      updated_at: '2025-04-10T10:00:00.000Z',
      status: 'paid_off',
      loan_types: { id: 'lt-khs', code: 'KHS', name: 'Pinjaman Khusus' },
      anggota: { id: 'mem-2', nrp: '10002', nama: 'Anggota 2025', tanggal_lahir: '1991-02-02' },
      loan_schedules: [],
      loan_repayments: [
        {
          id: 'r-2025-full',
          loan_id: 'loan-2025-only',
          schedule_id: null,
          amount_paid: 3000000,
          payment_date: '2025-04-10T10:00:00.000Z',
          payment_method: 'transfer',
        },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValue({
      loans: [loan2026, loan2025],
      loanTypes: sampleLoanTypes,
    });

    // 1. Query default active year 2026 -> only loan-2026-only returned via single ?skip_loan_types=1 fetch
    const res2026 = await getPaidOffLoansReport(2026);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/reports/paid-off-loans?skip_loan_types=1');
    expect(res2026.rows).toHaveLength(1);
    expect(res2026.rows[0].loanId).toBe('loan-2026-only');
    expect(res2026.rows[0].paidOffYear).toBe(2026);

    // 2. Query historical year 2025 -> served 100% from 15s memory cache (0 extra HTTP calls)
    const res2025 = await getPaidOffLoansReport(2025);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(res2025.rows).toHaveLength(1);
    expect(res2025.rows[0].loanId).toBe('loan-2025-only');
    expect(res2025.rows[0].paidOffYear).toBe(2025);
  });

  it('extracts costPrice, markupAmount, itemDescription, financingScheme, and repayments in getPaidOffLoansReport', async () => {
    const goodsLoan = {
      id: 'loan-goods-1',
      loan_number: 'LOAN-1795083121561',
      member_id: 'mem-goods',
      loan_type_id: 'lt-brg',
      principal_amount: 2100000,
      cost_price: 2000000,
      markup_amount: 100000,
      item_description: 'Laptop Kerja Asus VivoBook',
      tenor: 1,
      agreed_tenor_months: 1,
      monthly_target: 2100000,
      disbursed_at: '2026-10-19',
      status: 'completed',
      loan_types: {
        id: 'lt-brg',
        code: 'PEMBIAYAAN_BARANG',
        name: 'Pembiayaan Barang',
        financing_scheme: 'GOODS_MARKUP',
      },
      anggota: { id: 'mem-goods', nrp: '87010011', nama: 'Surya Pratama', tanggal_lahir: '1985-05-20' },
      loan_schedules: [
        {
          id: 'sg-1',
          loan_id: 'loan-goods-1',
          period_number: 1,
          due_date: '2026-11-19',
          target_amount: 2100000,
          principal_portion: 2000000,
          margin_portion: 100000,
          paid_amount: 2100000,
          status: 'paid',
        },
      ],
      loan_repayments: [
        {
          id: 'rg-1',
          loan_id: 'loan-goods-1',
          schedule_id: 'sg-1',
          amount_paid: 2100000,
          principal_portion: 2000000,
          margin_portion: 100000,
          payment_date: '2026-11-19T08:00:00.000Z',
          payment_method: 'potong_gaji',
          receipt_number: 'KW-PINJ/LOAN-1795083121561/B1/20261119-TCD',
          notes: 'Pelunasan pembiayaan barang',
        },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [goodsLoan],
      loanTypes: [],
    });

    const summary = await getPaidOffLoansReport();
    expect(summary.rows).toHaveLength(1);
    const row = summary.rows[0];
    expect(row.financingScheme).toBe('GOODS_MARKUP');
    expect(row.costPrice).toBe(2000000);
    expect(row.markupAmount).toBe(100000);
    expect(row.itemDescription).toBe('Laptop Kerja Asus VivoBook');
    expect(row.repayments).toHaveLength(1);
    expect(row.repayments?.[0]).toMatchObject({
      receiptNumber: 'KW-PINJ/LOAN-1795083121561/B1/20261119-TCD',
      principalPortion: 2000000,
      marginPortion: 100000,
      paymentMethod: 'potong_gaji',
    });
  });
});

describe('Clickable LOAN-... Reference & LoanSubsidiaryLedgerModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPaidOffLoansReportCache();
  });
  const goodsMarkupRow: PaidOffLoanReportRow = {
    id: 'loan-goods-1795083121561',
    loanId: 'loan-goods-1795083121561',
    loanNumber: 'LOAN-1795083121561',
    memberId: 'mem-surya',
    memberName: 'Surya Pratama',
    nrp: '87010011',
    tanggal_lahir: '1985-05-20',
    loanTypeId: 'lt-brg',
    loanTypeCode: 'PEMBIAYAAN_BARANG',
    loanTypeName: 'Pembiayaan Barang',
    financingScheme: 'GOODS_MARKUP',
    itemDescription: 'Pengadaan Unit Elektronik TV 43 Inch',
    costPrice: 2000000,
    markupAmount: 100000,
    principalAmount: 2100000,
    tenor: 1,
    monthlyInstallment: 2100000,
    totalPaid: 2100000,
    disbursedAt: '2026-10-19',
    paidOffDate: '2026-11-19T08:00:00.000Z',
    paidOffYear: 2026,
    status: 'completed',
    paidPeriodsCount: 1,
    schedules: [
      {
        id: 'sg-1',
        periodNumber: 1,
        dueDate: '2026-11-19',
        targetAmount: 2100000,
        paidAmount: 2100000,
        principalPortion: 2000000,
        marginPortion: 100000,
        status: 'paid',
        paymentDate: '2026-11-19T08:00:00.000Z',
        paymentMethod: 'potong_gaji',
        receiptNumber: 'KW-PINJ/LOAN-1795083121561/B1/20261119-TCD',
      },
    ],
    repayments: [
      {
        id: 'rep-g-1',
        scheduleId: 'sg-1',
        periodNumber: 1,
        amountPaid: 2100000,
        principalPortion: 2000000,
        marginPortion: 100000,
        paymentDate: '2026-11-19T08:00:00.000Z',
        paymentMethod: 'potong_gaji',
        receiptNumber: 'KW-PINJ/LOAN-1795083121561/B1/20261119-TCD',
        notes: 'Pelunasan ke-1',
      },
    ],
  };

  it('renders NO. PINJAMAN column as an interactive button opening subsidiary ledger and renders modal via initialSelectedLedgerRow', () => {
    const summaryWithGoods: PaidOffLoansSummary = {
      totalPaidOffLoans: 1,
      uniqueMembersCount: 1,
      totalPrincipalAmount: 2100000,
      totalPaidAmount: 2100000,
      rows: [goodsMarkupRow],
    };

    const html = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={summaryWithGoods}
        initialLoanTypes={sampleLoanTypes}
        initialSelectedLedgerRow={goodsMarkupRow}
      />
    );

    expect(html).toContain('data-testid="open-ledger-loan-goods-1795083121561"');
    expect(html).toContain('title="Klik untuk membuka Buku Pembantu Piutang &amp; Rincian Angsuran"');
    expect(html).toContain('data-testid="loan-subsidiary-ledger-modal"');
    expect(html).toContain('Buku Pembantu Piutang &amp; Mutasi Angsuran');
    expect(html).toContain('LOAN-1795083121561');
  });

  it('renders LoanSubsidiaryLedgerModal for GOODS_MARKUP inside MemoryRouter with supplier cost, markup, kwitansi, Rp 0 balance, and matrix shortcut', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LoanSubsidiaryLedgerModal loanRecord={goodsMarkupRow} onClose={() => {}} />
      </MemoryRouter>
    );

    expect(html).toContain('Pembiayaan Barang (Markup Margin)');
    expect(html).toContain('Pengadaan Unit Elektronik TV 43 Inch');
    expect(html).toContain('Harga Modal Supplier');
    expect(html).toContain('Rp 2.000.000');
    expect(html).toContain('Margin Markup');
    expect(html).toContain('Rp 100.000');
    expect(html).toContain('Total Akad Piutang');
    expect(html).toContain('Rp 2.100.000');
    expect(html).toContain('Realisasi Akad Pembiayaan Barang / Pencairan Pinjaman');
    expect(html).toContain('+Rp 2.100.000');
    expect(html).toContain('Angsuran Ke-1');
    expect(html).toContain('KW-PINJ/LOAN-1795083121561/B1/20261119-TCD');
    expect(html).toContain('POTONG_GAJI');
    expect(html).toContain('Pokok: Rp 2.000.000 • Margin: Rp 100.000');
    expect(html).toContain('Rp 0 (Lunas)');
    expect(html).toContain('data-testid="open-in-loan-matrix-btn"');
    expect(html).toContain('Buka di Matriks Pinjaman');
    expect(html).toContain('(/admin/loan-matrix)');
  });

  it('renders LoanSubsidiaryLedgerModal for 0% cash loan (Prabowo Hadi) with Plafon Pokok, 0% interest, and 24-month ledger', () => {
    const html = renderToStaticMarkup(
      <LoanSubsidiaryLedgerModal loanRecord={prabowoRow} onClose={() => {}} />
    );

    expect(html).toContain('Pinjaman Tunai 0%');
    expect(html).toContain('Plafon Pokok');
    expect(html).toContain('Rp 24.000.000');
    expect(html).toContain('>0%<');
    expect(html).toContain('24 Bulan');
    expect(html).toContain('Angsuran Ke-1');
    expect(html).toContain('Angsuran Ke-24');
    expect(html).toContain('KW-PINJ/PINJ-MIGRASI-97109810/B24');
    expect(html).toContain('Rp 0 (Lunas)');
  });

  it('buildLoanSubsidiaryLedger accurately computes running balance across partial repayments and schedule-less loans', () => {
    const partialLoan: PaidOffLoanReportRow = {
      ...goodsMarkupRow,
      tenor: 2,
      principalAmount: 2100000,
      schedules: [
        {
          id: 's-1',
          periodNumber: 1,
          dueDate: '2026-10-19',
          targetAmount: 1050000,
          paidAmount: 1050000,
          principalPortion: 1000000,
          marginPortion: 50000,
          status: 'paid',
          receiptNumber: 'KW-1',
        },
        {
          id: 's-2',
          periodNumber: 2,
          dueDate: '2026-11-19',
          targetAmount: 1050000,
          paidAmount: 1050000,
          principalPortion: 1000000,
          marginPortion: 50000,
          status: 'paid',
          receiptNumber: 'KW-2',
        },
      ],
      repayments: [
        {
          id: 'r-1a',
          scheduleId: 's-1',
          amountPaid: 500000,
          paymentDate: '2026-10-10',
          paymentMethod: 'tunai',
          receiptNumber: 'KW-1A',
        },
        {
          id: 'r-1b',
          scheduleId: 's-1',
          amountPaid: 550000,
          paymentDate: '2026-10-19',
          paymentMethod: 'transfer',
          receiptNumber: 'KW-1B',
        },
        {
          id: 'r-2',
          scheduleId: 's-2',
          amountPaid: 1050000,
          paymentDate: '2026-11-19',
          paymentMethod: 'potong_gaji',
          receiptNumber: 'KW-2',
        },
      ],
    };

    const ledger = buildLoanSubsidiaryLedger(partialLoan);
    expect(ledger.entries).toHaveLength(4);
    expect(ledger.entries[0].runningBalance).toBe(2100000);
    expect(ledger.entries[1].runningBalance).toBe(1600000);
    expect(ledger.entries[2].runningBalance).toBe(1050000);
    expect(ledger.entries[3].runningBalance).toBe(0);
    expect(ledger.totalDebit).toBe(2100000);
    expect(ledger.totalCredit).toBe(2100000);
    expect(ledger.endingBalance).toBe(0);

    // Fallback for schedule-less loan (budiRow)
    const fallbackLedger = buildLoanSubsidiaryLedger(budiRow);
    expect(fallbackLedger.entries).toHaveLength(2);
    expect(fallbackLedger.entries[0].debit).toBe(12000000);
    expect(fallbackLedger.entries[1].credit).toBe(12000000);
    expect(fallbackLedger.endingBalance).toBe(0);
  });

  it('builds deep-link URLs to /admin/laporan-keuangan and renders clickable KW-PINJ/... buttons for margin and 0% loans', () => {
    const goodsUrl = buildFinancialReportUrl('LOAN-1795083121561', {
      marginPortion: 100000,
      date: '2026-11-19T08:00:00.000Z',
      referenceNumber: 'KW-PINJ/LOAN-1795083121561/B1/20261119-TCD',
    });
    expect(goodsUrl).toBe(
      '/admin/laporan-keuangan?tab=shu&ref=LOAN-1795083121561&receipt=KW-PINJ%2FLOAN-1795083121561%2FB1%2F20261119-TCD&date=2026-11-19'
    );

    const cashUrl = buildFinancialReportUrl('LOAN-1795088101742', {
      marginPortion: 0,
      date: '2026-11-19T10:15:00.000Z',
      referenceNumber: 'KW-PINJ/LOAN-1795088101742/B1/20261119-HXO',
    });
    expect(cashUrl).toBe(
      '/admin/laporan-keuangan?tab=cashflow&ref=LOAN-1795088101742&receipt=KW-PINJ%2FLOAN-1795088101742%2FB1%2F20261119-HXO&date=2026-11-19'
    );

    // Goods markup modal renders indigo SHU deep-link button for repayment and static badge for disbursement
    const goodsHtml = renderToStaticMarkup(
      <MemoryRouter>
        <LoanSubsidiaryLedgerModal loanRecord={goodsMarkupRow} onClose={() => {}} />
      </MemoryRouter>
    );
    expect(goodsHtml).toContain('data-testid="inspect-receipt-repay-rep-g-1"');
    expect(goodsHtml).toContain(
      'data-report-url="/admin/laporan-keuangan?tab=shu&amp;ref=LOAN-1795083121561&amp;receipt=KW-PINJ%2FLOAN-1795083121561%2FB1%2F20261119-TCD&amp;date=2026-11-19"'
    );
    expect(goodsHtml).toContain(
      'title="Klik untuk menelusuri baris referensi di Estimasi SHU Berjalan (/admin/laporan-keuangan)"'
    );
    expect(goodsHtml).not.toContain('data-testid="inspect-receipt-disbursement-');

    // 0% cash loan renders emerald Cash Flow deep-link button (works without Router too)
    const cashLoanRow: PaidOffLoanReportRow = {
      ...prabowoRow,
      id: 'loan-cash-1795088101742',
      loanId: 'loan-cash-1795088101742',
      loanNumber: 'LOAN-1795088101742',
      tenor: 1,
      principalAmount: 1000000,
      monthlyInstallment: 1000000,
      totalPaid: 1000000,
      schedules: [
        {
          id: 'sc-cash-1',
          periodNumber: 1,
          dueDate: '2026-11-19',
          targetAmount: 1000000,
          paidAmount: 1000000,
          status: 'paid',
          paymentDate: '2026-11-19T10:15:00.000Z',
          paymentMethod: 'potong_gaji',
          receiptNumber: 'KW-PINJ/LOAN-1795088101742/B1/20261119-HXO',
        },
      ],
      repayments: [
        {
          id: 'rep-cash-1',
          scheduleId: 'sc-cash-1',
          periodNumber: 1,
          amountPaid: 1000000,
          principalPortion: 1000000,
          marginPortion: 0,
          paymentDate: '2026-11-19T10:15:00.000Z',
          paymentMethod: 'potong_gaji',
          receiptNumber: 'KW-PINJ/LOAN-1795088101742/B1/20261119-HXO',
        },
      ],
    };

    const cashHtml = renderToStaticMarkup(
      <LoanSubsidiaryLedgerModal loanRecord={cashLoanRow} onClose={() => {}} />
    );
    expect(cashHtml).toContain('data-testid="inspect-receipt-repay-rep-cash-1"');
    expect(cashHtml).toContain(
      'data-report-url="/admin/laporan-keuangan?tab=cashflow&amp;ref=LOAN-1795088101742&amp;receipt=KW-PINJ%2FLOAN-1795088101742%2FB1%2F20261119-HXO&amp;date=2026-11-19"'
    );
    expect(cashHtml).toContain(
      'title="Klik untuk menelusuri mutasi kas angsuran di Laporan Keuangan (/admin/laporan-keuangan)"'
    );
    expect(cashHtml).toContain('bg-emerald-50');
  });

  it('excludes partially-paid SALDO-AWAL loan (HERY SETYO WIBOWO) from getPaidOffLoansReport, repairs it to active via PATCH /api/loans/:id, and keeps truly settled LN2611-0002', async () => {
    const patchCalls: Array<{ url: string; body: any }> = [];

    const herySchedules = Array.from({ length: 94 }, (_, idx) => {
      const period = idx + 1;
      const isPaid = period <= 12;
      return {
        id: `sh-hery-${period}`,
        loan_id: 'loan-hery-1',
        period_number: period,
        due_date: `2026-${String(((period - 1) % 12) + 1).padStart(2, '0')}-01`,
        target_amount: 734043,
        paid_amount: isPaid ? 734043 : 0,
        status: isPaid ? 'paid' : 'unpaid',
      };
    });

    const heryLoan = {
      id: 'loan-hery-1',
      loan_number: 'SALDO-AWAL-75100839-GAJISIPA',
      member_id: 'mem-hery',
      loan_type_id: 'lt-reg',
      principal_amount: 69000000,
      tenor: 94,
      agreed_tenor_months: 94,
      monthly_target: 734043,
      disbursed_at: '2025-12-01',
      status: 'paid_off',
      sisa_pinjaman: 0,
      loan_types: { id: 'lt-reg', code: 'GAJISIPA', name: 'Gaji Sipa' },
      anggota: { id: 'mem-hery', nrp: '75100839', nama: 'HERY SETYO WIBOWO', tanggal_lahir: '1975-10-08' },
      loan_schedules: herySchedules,
      loan_repayments: [],
    };

    const ln2611Loan = {
      id: 'loan-ln2611-2',
      loan_number: 'LN2611-0002',
      member_id: 'mem-tes-1',
      loan_type_id: 'lt-brg',
      principal_amount: 2020000,
      tenor: 3,
      agreed_tenor_months: 3,
      monthly_target: 673334,
      disbursed_at: '2026-11-20',
      status: 'paid_off',
      sisa_pinjaman: 0,
      loan_types: { id: 'lt-brg', code: 'PEMBIAYAAN_BARANG', name: 'Pembiayaan Barang' },
      anggota: { id: 'mem-tes-1', nrp: '200001', nama: 'anggota tes 1', tanggal_lahir: '1990-01-01' },
      loan_schedules: [
        { id: 'sl-1', loan_id: 'loan-ln2611-2', period_number: 1, due_date: '2026-12-24', target_amount: 673334, paid_amount: 673334, status: 'paid' },
        { id: 'sl-2', loan_id: 'loan-ln2611-2', period_number: 2, due_date: '2027-01-24', target_amount: 673333, paid_amount: 673333, status: 'paid' },
        { id: 'sl-3', loan_id: 'loan-ln2611-2', period_number: 3, due_date: '2027-02-24', target_amount: 673333, paid_amount: 673333, status: 'paid' },
      ],
      loan_repayments: [
        {
          id: 'rep-ln-1',
          loan_id: 'loan-ln2611-2',
          schedule_id: null,
          amount_paid: 2020000,
          payment_date: '2026-11-24T10:00:00.000Z',
          payment_method: 'transfer',
        },
      ],
    };

    vi.mocked(apiFetch).mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/reports/paid-off-loans')) {
        return { loans: [heryLoan, ln2611Loan], loanTypes: sampleLoanTypes };
      }
      if (url.startsWith('/api/loans/') && init?.method === 'PATCH') {
        patchCalls.push({ url, body: JSON.parse(String(init.body || '{}')) });
        return { success: true };
      }
      return {};
    });

    const summary = await getPaidOffLoansReport();

    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0].loanNumber).toBe('LN2611-0002');
    expect(summary.rows.some((r) => r.loanNumber === 'SALDO-AWAL-75100839-GAJISIPA')).toBe(false);

    expect(patchCalls).toContainEqual({
      url: '/api/loans/loan-hery-1',
      body: {
        status: 'active',
        sisa_pinjaman: 60191484,
      },
    });
  });

  it('renders dynamic "Berjalan (13% Terbayar)" and "Sisa Piutang: Rp 60.191.484" in LoanSubsidiaryLedgerModal for partially paid loan', () => {
    const partialHeryRow: PaidOffLoanReportRow = {
      id: 'loan-hery-1',
      loanId: 'loan-hery-1',
      loanNumber: 'SALDO-AWAL-75100839-GAJISIPA',
      memberId: 'mem-hery',
      memberName: 'HERY SETYO WIBOWO',
      nrp: '75100839',
      tanggal_lahir: '1975-10-08',
      loanTypeId: 'lt-reg',
      loanTypeCode: 'GAJISIPA',
      loanTypeName: 'Gaji Sipa',
      principalAmount: 69000000,
      tenor: 94,
      monthlyInstallment: 734043,
      totalPaid: 8808516,
      disbursedAt: '2025-12-01',
      paidOffDate: null,
      paidOffYear: null,
      status: 'completed',
      paidPeriodsCount: 12,
      schedules: Array.from({ length: 12 }, (_, idx) => ({
        id: `sh-hery-${idx + 1}`,
        periodNumber: idx + 1,
        dueDate: `2026-${String(idx + 1).padStart(2, '0')}-01`,
        targetAmount: 734043,
        paidAmount: 734043,
        status: 'paid',
      })),
    };

    const html = renderToStaticMarkup(
      <LoanSubsidiaryLedgerModal loanRecord={partialHeryRow} onClose={() => {}} />
    );

    expect(html).toContain('Berjalan (13% Terbayar)');
    expect(html).toContain('Sisa Piutang: Rp 60.191.484');
    expect(html).not.toContain('✓ Lunas Penuh');
    expect(html).not.toContain('100% Lunas');
  });

  it('filters out redundant legacy lump-sum SALDO_AWAL row (KW2611-0079) when per-period SALDO_AWAL_MIGRASI receipts exist in buildLoanSubsidiaryLedger', () => {
    const harjosoRow: PaidOffLoanReportRow = {
      id: 'loan-harjoso-1',
      loanId: 'loan-harjoso-1',
      loanNumber: 'SALDO-AWAL-197006162009101001-GAJISIPA',
      memberId: 'mem-harjoso',
      memberName: 'HARJOSO',
      nrp: '197006162009101001',
      tanggal_lahir: '1970-06-16',
      loanTypeId: 'lt-reg',
      loanTypeCode: 'GAJISIPA',
      loanTypeName: 'Gaji Sipa',
      principalAmount: 9000000,
      tenor: 9,
      monthlyInstallment: 1000000,
      totalPaid: 9000000,
      disbursedAt: '2026-01-01',
      paidOffDate: '2026-11-22T08:00:00.000Z',
      paidOffYear: 2026,
      status: 'completed',
      paidPeriodsCount: 9,
      schedules: Array.from({ length: 9 }, (_, idx) => ({
        id: `sh-harjoso-${idx + 1}`,
        periodNumber: idx + 1,
        dueDate: `2026-${String(idx + 2).padStart(2, '0')}-01`,
        targetAmount: 1000000,
        paidAmount: 1000000,
        status: 'paid',
        receiptNumber:
          idx < 2
            ? `KW-MIGRASI/SALDO-AWAL-197006162009101001-GAJISIPA/B${idx + 1}`
            : `KW2611-153${idx + 7}`,
      })),
      repayments: [
        {
          id: 'rep-harjoso-b1',
          scheduleId: 'sh-harjoso-1',
          periodNumber: 1,
          amountPaid: 1000000,
          paymentDate: '2026-02-01T08:00:00.000Z',
          paymentMethod: 'SALDO_AWAL_MIGRASI',
          receiptNumber: 'KW-MIGRASI/SALDO-AWAL-197006162009101001-GAJISIPA/B1',
          notes: 'Angsuran Saldo Awal Migrasi Bln ke-1',
        },
        {
          id: 'rep-harjoso-b2',
          scheduleId: 'sh-harjoso-2',
          periodNumber: 2,
          amountPaid: 1000000,
          paymentDate: '2026-03-01T08:00:00.000Z',
          paymentMethod: 'SALDO_AWAL_MIGRASI',
          receiptNumber: 'KW-MIGRASI/SALDO-AWAL-197006162009101001-GAJISIPA/B2',
          notes: 'Angsuran Saldo Awal Migrasi Bln ke-2',
        },
        ...Array.from({ length: 7 }, (_, idx) => ({
          id: `rep-harjoso-${idx + 3}`,
          scheduleId: `sh-harjoso-${idx + 3}`,
          periodNumber: idx + 3,
          amountPaid: 1000000,
          paymentDate: `2026-${String(idx + 4).padStart(2, '0')}-01T08:00:00.000Z`,
          paymentMethod: 'potong_gaji',
          receiptNumber: `KW2611-153${idx + 9}`,
          notes: `Angsuran ke-${idx + 3}`,
        })),
        {
          id: 'rep-harjoso-lump-sum',
          scheduleId: null,
          periodNumber: null,
          amountPaid: 2000000,
          paymentDate: '2026-11-22T08:00:00.000Z',
          paymentMethod: 'SALDO_AWAL',
          receiptNumber: 'KW2611-0079',
          notes: 'Total Terangsur Saldo Awal (2026-11-22)',
        },
      ],
    };

    const ledger = buildLoanSubsidiaryLedger(harjosoRow);
    expect(ledger.entries).toHaveLength(10);
    expect(ledger.totalCredit).toBe(9000000);
    expect(ledger.endingBalance).toBe(0);
    expect(ledger.entries.some((e) => e.referenceNumber === 'KW2611-0079')).toBe(false);
  });

  it('excludes redundant legacy lump-sum SALDO_AWAL row in getPaidOffLoansReport', async () => {
    const harjosoLoan = {
      id: 'loan-harjoso-1',
      loan_number: 'SALDO-AWAL-197006162009101001-GAJISIPA',
      member_id: 'mem-harjoso',
      loan_type_id: 'lt-reg',
      principal_amount: 9000000,
      tenor: 9,
      agreed_tenor_months: 9,
      monthly_target: 1000000,
      disbursed_at: '2026-01-01',
      status: 'completed',
      loan_types: { id: 'lt-reg', code: 'GAJISIPA', name: 'Gaji Sipa' },
      anggota: { id: 'mem-harjoso', nrp: '197006162009101001', nama: 'HARJOSO', tanggal_lahir: '1970-06-16' },
      loan_schedules: Array.from({ length: 9 }, (_, idx) => ({
        id: `sh-h-${idx + 1}`,
        loan_id: 'loan-harjoso-1',
        period_number: idx + 1,
        due_date: `2026-${String(idx + 2).padStart(2, '0')}-01`,
        target_amount: 1000000,
        paid_amount: 1000000,
        status: 'paid',
      })),
      loan_repayments: [
        {
          id: 'rep-mig-1',
          loan_id: 'loan-harjoso-1',
          schedule_id: 'sh-h-1',
          amount_paid: 1000000,
          payment_date: '2026-02-01T08:00:00.000Z',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: 'KW-MIGRASI/SALDO-AWAL-197006162009101001-GAJISIPA/B1',
          notes: 'Angsuran Saldo Awal Migrasi Bln ke-1',
        },
        {
          id: 'rep-mig-2',
          loan_id: 'loan-harjoso-1',
          schedule_id: 'sh-h-2',
          amount_paid: 1000000,
          payment_date: '2026-03-01T08:00:00.000Z',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: 'KW-MIGRASI/SALDO-AWAL-197006162009101001-GAJISIPA/B2',
          notes: 'Angsuran Saldo Awal Migrasi Bln ke-2',
        },
        ...Array.from({ length: 7 }, (_, idx) => ({
          id: `rep-reg-${idx + 3}`,
          loan_id: 'loan-harjoso-1',
          schedule_id: `sh-h-${idx + 3}`,
          amount_paid: 1000000,
          payment_date: `2026-${String(idx + 4).padStart(2, '0')}-01T08:00:00.000Z`,
          payment_method: 'potong_gaji',
          receipt_number: `KW2611-153${idx + 9}`,
          notes: `Angsuran ke-${idx + 3}`,
        })),
        {
          id: 'rep-lump-sum',
          loan_id: 'loan-harjoso-1',
          schedule_id: null,
          amount_paid: 2000000,
          payment_date: '2026-11-22T08:00:00.000Z',
          payment_method: 'SALDO_AWAL',
          receipt_number: 'KW2611-0079',
          notes: 'Total Terangsur Saldo Awal (2026-11-22)',
        },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [harjosoLoan],
      loanTypes: sampleLoanTypes,
    });

    const summary = await getPaidOffLoansReport();
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0].totalPaid).toBe(9000000);
    expect(summary.rows[0].repayments).toHaveLength(9);
    expect(summary.rows[0].repayments?.some((r) => r.receiptNumber === 'KW2611-0079')).toBe(false);
  });
});

describe('paidOffLoansReportService - Legacy Deduplication, Concurrency & Date Clamping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPaidOffLoansReportCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('filters redundant legacy SALDO_AWAL / migrasi_awal lump-sum rows so totals are not double-counted', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 25, 10, 0, 0));

    const loanA = {
      id: 'loan-legacy-sa',
      loan_number: 'SALDO-AWAL-19810202-GAJISIPA',
      member_id: 'mem-a',
      loan_type_id: 'lt-reg',
      principal_amount: 2000000,
      tenor: 2,
      agreed_tenor_months: 2,
      monthly_target: 1000000,
      disbursed_at: '2026-08-01',
      status: 'completed',
      loan_types: { id: 'lt-reg', code: 'GAJISIPA', name: 'Gaji Sipa' },
      anggota: { id: 'mem-a', nrp: '19810202', nama: 'Anggota SA', tanggal_lahir: '1981-02-02' },
      loan_schedules: [
        { id: 'sa-1', loan_id: 'loan-legacy-sa', period_number: 1, due_date: '2026-09-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
        { id: 'sa-2', loan_id: 'loan-legacy-sa', period_number: 2, due_date: '2026-10-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      ],
      loan_repayments: [
        {
          id: 'rep-mig-a1',
          loan_id: 'loan-legacy-sa',
          schedule_id: 'sa-1',
          amount_paid: 1000000,
          payment_date: '2026-09-01T08:00:00.000Z',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: 'KW-MIGRASI/SALDO-AWAL-19810202-GAJISIPA/B1',
        },
        {
          id: 'rep-mig-a2',
          loan_id: 'loan-legacy-sa',
          schedule_id: 'sa-2',
          amount_paid: 1000000,
          payment_date: '2026-10-01T08:00:00.000Z',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: 'KW-MIGRASI/SALDO-AWAL-19810202-GAJISIPA/B2',
        },
        {
          id: 'rep-old-sa',
          loan_id: 'loan-legacy-sa',
          schedule_id: null,
          amount_paid: 2000000,
          payment_date: '2026-10-01T08:00:00.000Z',
          payment_method: 'SALDO_AWAL',
          receipt_number: 'KW2610-0011',
          notes: 'Ringkasan Total Terangsur Saldo Awal',
        },
      ],
    };

    const loanB = {
      id: 'loan-legacy-ma',
      loan_number: 'SALDO-AWAL-19820303-GAJISIPA',
      member_id: 'mem-b',
      loan_type_id: 'lt-reg',
      principal_amount: 1500000,
      tenor: 1,
      agreed_tenor_months: 1,
      monthly_target: 1500000,
      disbursed_at: '2026-08-01',
      status: 'paid_off',
      loan_types: { id: 'lt-reg', code: 'GAJISIPA', name: 'Gaji Sipa' },
      anggota: { id: 'mem-b', nrp: '19820303', nama: 'Anggota MA', tanggal_lahir: '1982-03-03' },
      loan_schedules: [
        { id: 'sb-1', loan_id: 'loan-legacy-ma', period_number: 1, due_date: '2026-09-15', target_amount: 1500000, paid_amount: 1500000, status: 'paid' },
      ],
      loan_repayments: [
        {
          id: 'rep-mig-b1',
          loan_id: 'loan-legacy-ma',
          schedule_id: 'sb-1',
          amount_paid: 1500000,
          payment_date: '2026-09-15T08:00:00.000Z',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: 'KW-MIGRASI/SALDO-AWAL-19820303-GAJISIPA/B1',
        },
        {
          id: 'rep-old-ma',
          loan_id: 'loan-legacy-ma',
          schedule_id: null,
          amount_paid: 1500000,
          payment_date: '2026-09-15T08:00:00.000Z',
          payment_method: 'migrasi_awal',
          receipt_number: 'KW2609-0022',
          notes: 'Total Terangsur Saldo Awal',
        },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [loanA, loanB],
      loanTypes: sampleLoanTypes,
    });

    const summary = await getPaidOffLoansReport();

    const rowA = summary.rows.find((r) => r.loanId === loanA.id);
    const rowB = summary.rows.find((r) => r.loanId === loanB.id);
    expect(rowA?.totalPaid).toBe(2000000);
    expect(rowA?.repayments).toHaveLength(2);
    expect(rowB?.totalPaid).toBe(1500000);
    expect(rowB?.repayments).toHaveLength(1);
    expect(summary.totalPaidAmount).toBe(3500000);
  });

  it('handles concurrent Promise.all calls and sequential re-calls consistently', async () => {
    const loan = {
      id: 'loan-lock-1',
      loan_number: 'SALDO-AWAL-19900101-GAJISIPA',
      member_id: 'mem-lock-1',
      loan_type_id: 'lt-reg',
      principal_amount: 2000000,
      tenor: 2,
      agreed_tenor_months: 2,
      monthly_target: 1000000,
      disbursed_at: '2026-07-01',
      status: 'completed',
      loan_types: { id: 'lt-reg', code: 'GAJISIPA', name: 'Gaji Sipa' },
      anggota: { id: 'mem-lock-1', nrp: '19900101', nama: 'Anggota Lock', tanggal_lahir: '1990-01-01' },
      loan_schedules: [
        { id: 'slk-1', loan_id: 'loan-lock-1', period_number: 1, due_date: '2026-08-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
        { id: 'slk-2', loan_id: 'loan-lock-1', period_number: 2, due_date: '2026-09-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      ],
      loan_repayments: [
        { id: 'rlk-1', loan_id: 'loan-lock-1', schedule_id: 'slk-1', amount_paid: 1000000, payment_date: '2026-08-01T08:00:00.000Z', payment_method: 'SALDO_AWAL_MIGRASI' },
        { id: 'rlk-2', loan_id: 'loan-lock-1', schedule_id: 'slk-2', amount_paid: 1000000, payment_date: '2026-09-01T08:00:00.000Z', payment_method: 'SALDO_AWAL_MIGRASI' },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValue({
      loans: [loan],
      loanTypes: sampleLoanTypes,
    });

    const [res1, res2] = await Promise.all([
      getPaidOffLoansReport(),
      getPaidOffLoansReport(),
    ]);

    expect(res1.rows).toHaveLength(1);
    expect(res2.rows).toHaveLength(1);

    const res3 = await getPaidOffLoansReport();
    expect(res3.rows[0].repayments).toHaveLength(2);
  });

  it('clamps future payment_date and fallback due_date (e.g. 2026-12-01) to today (2026-11-25)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 25, 10, 0, 0));

    const loanFutureRepay = {
      id: 'loan-future-repay',
      loan_number: 'PJ-FUTURE-01',
      member_id: 'mem-fr-1',
      loan_type_id: 'lt-reg',
      principal_amount: 1000000,
      tenor: 1,
      disbursed_at: '2026-10-01',
      status: 'completed',
      loan_types: { id: 'lt-reg', code: 'REG', name: 'Pinjaman Reguler' },
      anggota: { id: 'mem-fr-1', nrp: '700001', nama: 'Anggota Future Repay', tanggal_lahir: '1988-01-01' },
      loan_schedules: [
        { id: 's-fr-1', loan_id: 'loan-future-repay', period_number: 1, due_date: '2026-12-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      ],
      loan_repayments: [
        {
          id: 'rep-future-1',
          loan_id: 'loan-future-repay',
          schedule_id: 's-fr-1',
          amount_paid: 1000000,
          payment_date: '2026-12-01T10:00:00.000Z',
          payment_method: 'potong_gaji',
          receipt_number: 'KW-PINJ/PJ-FUTURE-01/B1',
        },
      ],
    };

    const loanFutureFallbackDue = {
      id: 'loan-future-due',
      loan_number: 'PJ-FUTURE-02',
      member_id: 'mem-fd-2',
      loan_type_id: 'lt-reg',
      principal_amount: 1000000,
      tenor: 1,
      disbursed_at: '2026-10-01',
      status: 'completed',
      loan_types: { id: 'lt-reg', code: 'REG', name: 'Pinjaman Reguler' },
      anggota: { id: 'mem-fd-2', nrp: '700002', nama: 'Anggota Future Due', tanggal_lahir: '1989-02-02' },
      loan_schedules: [
        { id: 's-fd-1', loan_id: 'loan-future-due', period_number: 1, due_date: '2026-12-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      ],
      loan_repayments: [],
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [loanFutureRepay, loanFutureFallbackDue],
      loanTypes: sampleLoanTypes,
    });

    const summary = await getPaidOffLoansReport();
    expect(summary.rows).toHaveLength(2);

    const rowRepay = summary.rows.find((r) => r.loanId === loanFutureRepay.id);
    expect(rowRepay?.paidOffDate).toBe('2026-11-25T08:00:00.000Z');
    expect(rowRepay?.paidOffYear).toBe(2026);
    expect(formatReportDate(rowRepay?.paidOffDate)).toBe('25 Nov 2026');
    expect(formatReportDate(rowRepay?.paidOffDate)).not.toBe('1 Des 2026');

    const rowDue = summary.rows.find((r) => r.loanId === loanFutureFallbackDue.id);
    expect(rowDue?.paidOffDate).toBe('2026-11-25');
    expect(rowDue?.paidOffYear).toBe(2026);
    expect(formatReportDate(rowDue?.paidOffDate)).toBe('25 Nov 2026');
    expect(formatReportDate(rowDue?.paidOffDate)).not.toBe('1 Des 2026');
  });

  it('handles repayments without receipt_number cleanly without throwing', async () => {
    const loan = {
      id: 'loan-no-receipt-col',
      loan_number: 'SALDO-AWAL-19850505-GAJISIPA',
      member_id: 'mem-nrc',
      loan_type_id: 'lt-reg',
      principal_amount: 1000000,
      tenor: 1,
      disbursed_at: '2026-08-01',
      status: 'completed',
      loan_types: { id: 'lt-reg', code: 'GAJISIPA', name: 'Gaji Sipa' },
      anggota: { id: 'mem-nrc', nrp: '19850505', nama: 'Anggota Fallback', tanggal_lahir: '1985-05-05' },
      loan_schedules: [
        { id: 'snrc-1', loan_id: 'loan-no-receipt-col', period_number: 1, due_date: '2026-09-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      ],
      loan_repayments: [
        {
          id: 'rep-nrc-1',
          loan_id: 'loan-no-receipt-col',
          schedule_id: 'snrc-1',
          amount_paid: 1000000,
          payment_date: '2026-09-01T08:00:00.000Z',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: null,
        },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [loan],
      loanTypes: sampleLoanTypes,
    });

    const res1 = await getPaidOffLoansReport();
    expect(res1.rows).toHaveLength(1);
    expect(res1.rows[0].repayments?.[0]).toMatchObject({
      scheduleId: 'snrc-1',
      paymentMethod: 'SALDO_AWAL_MIGRASI',
      receiptNumber: null,
    });
  });
});

describe('Optimasi Wave 2 & 3: 15s Cooldown Cache, masterSyncCache loan_types, Prune Cache, & Option B Coloring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPaidOffLoansReportCache();
  });

  it('caches getPaidOffLoansReport for 15s with INDEXEDDB_CACHE origin on hit, supports forceRefresh, and purges via clearAllMasterSyncCache', async () => {
    const mockLoan = {
      id: 'loan-cache-1',
      loan_number: 'LN-CACHE-001',
      member_id: 'mem-c1',
      loan_type_id: 'lt-reg',
      principal_amount: 1000000,
      tenor: 1,
      status: 'paid',
      closed_at: '2026-05-01',
      paid_principal: 1000000,
      sisa_pinjaman: 0,
      anggota: { id: 'mem-c1', nama: 'Cache User', nrp: '999001' },
      loan_types: { id: 'lt-reg', code: 'REG', name: 'Pinjaman Reguler' },
      loan_schedules: [
        { id: 'sc-1', period_number: 1, due_date: '2026-05-01', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      ],
      loan_repayments: [
        { id: 'rp-1', schedule_id: 'sc-1', amount_paid: 1000000, payment_date: '2026-05-01' },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValue({ loans: [mockLoan], loanTypes: [] });

    // 1. Fresh fetch -> D1_LIVE
    const first = await getPaidOffLoansReport();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/reports/paid-off-loans?skip_loan_types=1');
    expect(getDataOrigin(first.rows[0])).toBe('D1_LIVE');

    // 2. Second call within 15s -> 0 HTTP calls, INDEXEDDB_CACHE origin
    const second = await getPaidOffLoansReport();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(getDataOrigin(second.rows[0])).toBe('INDEXEDDB_CACHE');

    // 3. forceRefresh: true -> triggers fresh fetch, D1_LIVE origin
    const forced = await getPaidOffLoansReport({ forceRefresh: true });
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(getDataOrigin(forced.rows[0])).toBe('D1_LIVE');

    // 4. Logout cleanup via clearAllMasterSyncCache() -> clears cache so next call fetches again
    await clearAllMasterSyncCache();
    const afterLogout = await getPaidOffLoansReport();
    expect(apiFetch).toHaveBeenCalledTimes(3);
    expect(getDataOrigin(afterLogout.rows[0])).toBe('D1_LIVE');
  });

  it('delegates getLoanTypesForFilter to loanService.getAllLoanTypes without calling /api/loans/products directly', async () => {
    const spy = vi.spyOn(loanService, 'getAllLoanTypes').mockResolvedValueOnce([
      { id: 'lt-b', code: 'B', name: 'Pinjaman Barang', is_active: true } as never,
      { id: 'lt-a', code: 'A', name: 'Pinjaman A', is_active: true } as never,
    ]);

    const types = await getLoanTypesForFilter();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(apiFetch).not.toHaveBeenCalledWith('/api/loans/products');
    expect(types.map((t) => t.name)).toEqual(['Pinjaman A', 'Pinjaman Barang']);
    spy.mockRestore();
  });

  it('pruneArchivedLoanSummaries clears paid-off report cache without triggering active_loans invalidation', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ loans: [], loanTypes: [] });
    await getPaidOffLoansReport();
    expect(apiFetch).toHaveBeenCalledTimes(1);

    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, year: 2024, prunedLoansCount: 2 });
    const res = await pruneArchivedLoanSummaries(2024);
    expect(res.prunedLoansCount).toBe(2);

    // Next call to getPaidOffLoansReport must refetch because cache was cleared
    vi.mocked(apiFetch).mockResolvedValueOnce({ loans: [], loanTypes: [] });
    await getPaidOffLoansReport();
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it('renders Option B 3-layer coloring without global D1_LIVE wrapper, with data-origin-static on chrome/thead, VIRTUAL_COMPUTED on KPIs, and per-row DataOriginScope', () => {
    const html = renderToStaticMarkup(
      <LaporanPinjamanLunas
        initialData={mockSummary}
        initialLoanTypes={sampleLoanTypes}
      />
    );

    // No global wrapper <div data-origin="D1_LIVE"><div class="space-y-6">
    expect(html).not.toContain('data-origin="D1_LIVE"><div class="space-y-6">');
    // Static chrome & thead th marked data-origin-static="true"
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('<th data-origin-static="true"');
    // KPIs marked VIRTUAL_COMPUTED
    expect(html).toContain('data-origin-value="true" data-origin="VIRTUAL_COMPUTED"');
    // Per-row tr has data-origin attribute
    expect(html).toMatch(/<tr[^>]*data-origin="(D1_LIVE|INDEXEDDB_CACHE)"[^>]*data-testid="paid-loan-row-loan-prabowo-1"/);
  });
});
