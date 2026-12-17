import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getLoanMatrixAvailableYears,
  getLoanMatrix,
  MonthLoanCell,
  LoanMatrixMember,
  LoanMatrixRow,
  getCumulativePaidUpToMonth,
  getLoanInteractiveGrid,
  toggleLoanSchedulePaid,
  calculateRemainingInstallmentDeficit,
  autoReconcileLoanInstallments,
  checkAllLoanUpToCurrentMonth,
  uncheckAllLoanSchedules,
  getImportedRepaidBalance,
  bulkCheckAllLoansUpToMonth,
  bulkCheckAllLoansUpToCurrentMonth,
  bulkAutoReconcileAllLoans,
  bulkAutoReconcileLoans,
  bulkAutoReconcileLoansUpToImportedBalance,
  batchPayLoansFifo,
  batchCancelLoanPayments,
  cancelLoanSchedulePayment,
} from './loanMatrixService';
import { apiFetch } from '../lib/apiClient';
import { loanService } from './loanService';
import * as masterSyncCache from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

function buildMatrixPayload(params: {
  year?: number;
  loans?: any[];
  schedules?: any[];
  repayments?: any[];
}) {
  const loanMap = new Map<string, any>();
  for (const loan of params.loans ?? []) {
    if (loan?.id) {
      loanMap.set(String(loan.id), loan);
    }
  }
  const normalizedSchedules = (params.schedules ?? []).map((s: any) => {
    const loan = s?.loan;
    if (loan?.id && !loanMap.has(String(loan.id))) {
      loanMap.set(String(loan.id), loan);
    }
    const loanId = s?.loan_id ?? loan?.id;
    return {
      ...s,
      loan_id: loanId,
    };
  });

  return {
    year: params.year ?? 2026,
    loans: Array.from(loanMap.values()),
    schedules: normalizedSchedules,
    repayments: params.repayments ?? [],
    cutoffDate: null,
  };
}

describe('loanMatrixService - getLoanMatrixAvailableYears', () => {
  const currentYear = 2026;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('Kasus 1: Tidak ada pinjaman aktif -> mengembalikan [currentYear] tanpa menembak /api/loans/matrix?include_paid=true', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ loans: [] });

    const years = await getLoanMatrixAvailableYears();
    expect(apiFetch).not.toHaveBeenCalledWith('/api/loans/matrix?include_paid=true', {
      method: 'GET',
    });
    expect(years).toEqual([currentYear]);
  });

  it('Kasus 2: Pinjaman aktif tertua 2023-05-10, jadwal terjauh 2026-12-01 -> [2026, 2025, 2024, 2023]', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [
        {
          id: 'l-1',
          status: 'active',
          disbursed_at: '2023-05-10T00:00:00.000Z',
          created_at: '2023-05-01T00:00:00.000Z',
        },
      ],
      schedules: [{ due_date: '2026-12-01' }],
    });

    const years = await getLoanMatrixAvailableYears();
    expect(years).toEqual([2026, 2025, 2024, 2023]);
  });

  it('Kasus 3: Pinjaman aktif tertua 2024-01-15, jadwal jatuh tempo terjauh hingga 2028-10-01 -> [2028, 2027, 2026, 2025, 2024]', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [
        {
          id: 'l-1',
          status: 'active',
          disbursed_at: '2024-01-15T00:00:00.000Z',
          created_at: '2024-01-10T00:00:00.000Z',
          first_due_period: '2024-02',
          agreed_tenor_months: 57,
        },
      ],
    });

    const years = await getLoanMatrixAvailableYears();
    expect(years).toEqual([2028, 2027, 2026, 2025, 2024]);
  });

  it('Kasus 4: disbursed_at null, fallback ke created_at (2022-08-01) -> tahun mulai 2022', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [
        {
          id: 'l-1',
          status: 'active',
          disbursed_at: null,
          created_at: '2022-08-01T00:00:00.000Z',
        },
      ],
      schedules: [{ due_date: '2026-05-01' }],
    });

    const years = await getLoanMatrixAvailableYears();
    expect(years).toEqual([2026, 2025, 2024, 2023, 2022]);
  });

  it('Kasus 5: Error query API -> graceful fallback mengembalikan [currentYear]', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Database connection failed'));

    const years = await getLoanMatrixAvailableYears();
    expect(years).toEqual([currentYear]);
  });
});

describe('loanMatrixService - getLoanMatrix & MonthLoanCell Data Contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('MonthLoanCell contract allows both uppercase and lowercase status and optional year/dueDate', () => {
    const sampleCell: MonthLoanCell = {
      month: 1,
      year: 2026,
      dueDate: '2026-01-10',
      status: 'PAID',
      targetAmount: 500000,
      paidAmount: 500000,
    };
    expect(sampleCell.month).toBe(1);
    expect(sampleCell.year).toBe(2026);
    expect(sampleCell.dueDate).toBe('2026-01-10');
    expect(sampleCell.status).toBe('PAID');
    expect(sampleCell.targetAmount).toBe(500000);
    expect(sampleCell.paidAmount).toBe(500000);

    const lowercaseCell: MonthLoanCell = {
      month: 2,
      year: 2026,
      dueDate: '2026-02-10',
      status: 'projection',
      targetAmount: 500000,
      paidAmount: 0,
    };
    expect(lowercaseCell.status).toBe('projection');
  });

  it('getLoanMatrix returns empty summary when no loans exist for the year', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans: [], schedules: [], repayments: [] })
    );

    const summary = await getLoanMatrix(2026);
    expect(apiFetch).toHaveBeenCalledWith('/api/loans/matrix?year=2026', { method: 'GET' });
    expect(summary.complianceYTD).toBe(0);
    expect(summary.totalCollectedYTD).toBe(0);
    expect(summary.projectedNextMonth).toBe(0);
    expect(summary.unpaidMembersCount).toBe(0);
    expect(summary.members).toEqual([]);
  });

  it('getLoanMatrix populates year, dueDate, and MonthLoanCell properties on schedules', async () => {
    const loan = {
      id: 'loan-101',
      loan_number: 'PINJ-2026-001',
      tenor: 12,
      status: 'active',
      monthly_target: 1000000,
      member: {
        id: 'mem-101',
        nrp: 'NRP-999',
        nama: 'Sertu Bambang',
      },
    };
    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [loan],
        schedules: [
          {
            id: 'sched-101',
            loan_id: 'loan-101',
            period_number: 1,
            due_date: '2026-01-15',
            target_amount: 1000000,
            paid_amount: 1000000,
            status: 'paid',
          },
          {
            id: 'sched-102',
            loan_id: 'loan-101',
            period_number: 2,
            due_date: '2026-02-15',
            target_amount: 1000000,
            paid_amount: 500000,
            status: 'partial',
          },
        ],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members.length).toBe(1);

    const member = summary.members[0];
    expect(member.memberId).toBe('mem-101');
    expect(member.nama).toBe('Sertu Bambang');

    const janCell: MonthLoanCell = member.months[1];
    expect(janCell).toBeDefined();
    expect(janCell.month).toBe(1);
    expect(janCell.year).toBe(2026);
    expect(janCell.dueDate).toBe('2026-01-15');
    expect(janCell.status).toBe('PAID');
    expect(janCell.targetAmount).toBe(1000000);
    expect(janCell.paidAmount).toBe(1000000);
    expect(janCell.cumulativePaidAmount).toBe(1000000);

    const febCell: MonthLoanCell = member.months[2];
    expect(febCell).toBeDefined();
    expect(febCell.month).toBe(2);
    expect(febCell.year).toBe(2026);
    expect(febCell.dueDate).toBe('2026-02-15');
    expect(febCell.status).toBe('PARTIAL');
    expect(febCell.targetAmount).toBe(1000000);
    expect(febCell.paidAmount).toBe(500000);
    expect(febCell.cumulativePaidAmount).toBe(1500000);

    const decCell: MonthLoanCell = member.months[12];
    expect(decCell).toBeDefined();
    expect(decCell.month).toBe(12);
    expect(decCell.year).toBe(2026);
    expect(decCell.status).toBe('NONE');
    expect(decCell.targetAmount).toBe(0);
    expect(decCell.paidAmount).toBe(0);
    expect(decCell.cumulativePaidAmount).toBeUndefined();
  });

  it('calculates priorYearPaid and priorYearRemaining correctly for loans spanning multiple years', async () => {
    const loan1 = {
      id: 'loan-prior-1',
      loan_number: 'PINJ-2025-001',
      principal_amount: 10000000,
      tenor: 10,
      monthly_target: 1000000,
      status: 'active',
      member: { id: 'mem-1', nrp: '111', nama: 'Prajurit Satu' },
    };
    const loan2 = {
      id: 'loan-new-2',
      loan_number: 'PINJ-2026-002',
      principal_amount: 5000000,
      tenor: 5,
      monthly_target: 1000000,
      status: 'active',
      member: { id: 'mem-2', nrp: '222', nama: 'Prajurit Dua' },
    };
    const loan3 = {
      id: 'loan-overpaid-3',
      loan_number: 'PINJ-2025-003',
      principal_amount: 3000000,
      tenor: 3,
      monthly_target: 1500000,
      status: 'active',
      member: { id: 'mem-3', nrp: '333', nama: 'Prajurit Tiga' },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [loan1, loan2, loan3],
        schedules: [
          { id: 's-1', loan_id: 'loan-prior-1', period_number: 1, due_date: '2025-11-10', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 's-2', loan_id: 'loan-prior-1', period_number: 2, due_date: '2025-12-10', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 's-3', loan_id: 'loan-prior-1', period_number: 3, due_date: '2026-01-10', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 's-4', loan_id: 'loan-new-2', period_number: 1, due_date: '2026-01-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 's-5', loan_id: 'loan-overpaid-3', period_number: 1, due_date: '2025-10-15', target_amount: 1500000, paid_amount: 1500000, status: 'paid' },
          { id: 's-6', loan_id: 'loan-overpaid-3', period_number: 2, due_date: '2025-11-15', target_amount: 1500000, paid_amount: 2000000, status: 'paid' },
          { id: 's-7', loan_id: 'loan-overpaid-3', period_number: 3, due_date: '2026-01-20', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
        ],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members.length).toBe(3);

    const rowLoan1 = summary.members.find((m) => m.loanId === 'loan-prior-1');
    expect(rowLoan1).toBeDefined();
    expect(rowLoan1?.principalAmount).toBe(10000000);
    expect(rowLoan1?.priorYearPaid).toBe(2000000);
    expect(rowLoan1?.priorYearRemaining).toBe(8000000);

    const rowLoan2 = summary.members.find((m) => m.loanId === 'loan-new-2');
    expect(rowLoan2).toBeDefined();
    expect(rowLoan2?.principalAmount).toBe(5000000);
    expect(rowLoan2?.priorYearPaid).toBe(0);
    expect(rowLoan2?.priorYearRemaining).toBe(5000000);

    const rowLoan3 = summary.members.find((m) => m.loanId === 'loan-overpaid-3');
    expect(rowLoan3).toBeDefined();
    expect(rowLoan3?.principalAmount).toBe(3000000);
    expect(rowLoan3?.priorYearPaid).toBe(3500000);
    // priorYearRemaining must not be negative: Math.max(0, 3000000 - 3500000) === 0
    expect(rowLoan3?.priorYearRemaining).toBe(0);
  });

  it('excludes completed, paid_off, and all-schedules-paid loans from getLoanMatrix and KPIs', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        schedules: [
          {
            id: 'sched-comp-1',
            period_number: 1,
            due_date: '2026-01-15',
            target_amount: 1000000,
            paid_amount: 1000000,
            status: 'paid',
            loan: {
              id: 'loan-completed-x',
              loan_number: 'PINJ-COMP-001',
              principal_amount: 2000000,
              tenor: 2,
              monthly_target: 1000000,
              status: 'completed',
              member: { id: 'mem-comp-1', nrp: '112233', nama: 'Mulyono Santoso' },
            },
          },
          {
            id: 'sched-comp-2',
            period_number: 2,
            due_date: '2026-02-15',
            target_amount: 1000000,
            paid_amount: 1000000,
            status: 'paid',
            loan: {
              id: 'loan-completed-x',
              loan_number: 'PINJ-COMP-001',
              principal_amount: 2000000,
              tenor: 2,
              monthly_target: 1000000,
              status: 'completed',
              member: { id: 'mem-comp-1', nrp: '112233', nama: 'Mulyono Santoso' },
            },
          },
          {
            id: 'sched-po-1',
            period_number: 1,
            due_date: '2026-01-15',
            target_amount: 500000,
            paid_amount: 500000,
            status: 'paid',
            loan: {
              id: 'loan-paidoff-y',
              loan_number: 'PINJ-PO-002',
              principal_amount: 500000,
              tenor: 1,
              monthly_target: 500000,
              status: 'paid_off',
              member: { id: 'mem-po-1', nrp: '445566', nama: 'Guntur Sutrisno' },
            },
          },
          {
            id: 'sched-ap-1',
            period_number: 1,
            due_date: '2026-01-15',
            target_amount: 750000,
            paid_amount: 750000,
            status: 'paid',
            loan: {
              id: 'loan-allpaid-z',
              loan_number: 'PINJ-AP-003',
              principal_amount: 750000,
              tenor: 1,
              monthly_target: 750000,
              status: 'active',
              member: { id: 'mem-ap-1', nrp: '778899', nama: 'Sertu Lunas Penuh' },
            },
          },
          {
            id: 'sched-act-1',
            period_number: 1,
            due_date: '2026-01-15',
            target_amount: 1000000,
            paid_amount: 0,
            status: 'unpaid',
            loan: {
              id: 'loan-active-1',
              loan_number: 'PINJ-ACT-004',
              principal_amount: 2000000,
              tenor: 2,
              monthly_target: 1000000,
              status: 'active',
              member: { id: 'mem-act-1', nrp: '990011', nama: 'Kopda Berjalan' },
            },
          },
        ],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members.length).toBe(1);
    expect(summary.members[0].loanId).toBe('loan-active-1');
    expect(summary.members[0].nama).toBe('Kopda Berjalan');
    expect(summary.totalCollectedYTD).toBe(0);
    expect(summary.complianceYTD).toBe(0);
  });
});

describe('loanMatrixService - cumulativePaidAmount & getCumulativePaidUpToMonth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mengembalikan cumulativePaidAmount langsung dari targetCell jika tersedia', () => {
    const mockMember: LoanMatrixMember = {
      memberId: 'mem-001',
      nrp: 'NRP-001',
      nama: 'Kopda Suryo',
      isLoanActive: true,
      totalLoans: 1,
      complianceYTD: 100,
      months: {
        1: { month: 1, year: 2026, targetAmount: 1000000, paidAmount: 1000000, cumulativePaidAmount: 1000000, status: 'PAID', loanId: 'loan-abc' },
        2: { month: 2, year: 2026, targetAmount: 1000000, paidAmount: 1000000, cumulativePaidAmount: 2000000, status: 'PAID', loanId: 'loan-abc' },
        3: { month: 3, year: 2026, targetAmount: 1000000, paidAmount: 500000, cumulativePaidAmount: 2500000, status: 'PARTIAL', loanId: 'loan-abc' },
      },
    };

    expect(getCumulativePaidUpToMonth(mockMember, 1)).toBe(1000000);
    expect(getCumulativePaidUpToMonth(mockMember, 2)).toBe(2000000);
    expect(getCumulativePaidUpToMonth(mockMember, 3)).toBe(2500000);
  });

  it('melakukan fallback dengan menjumlahkan paidAmount dari bulan 1 s/d targetMonth jika cumulativePaidAmount belum ada', () => {
    const mockMember: LoanMatrixMember = {
      memberId: 'mem-002',
      nrp: 'NRP-002',
      nama: 'Praka Danu',
      isLoanActive: true,
      totalLoans: 1,
      complianceYTD: 80,
      months: {
        1: { month: 1, year: 2026, targetAmount: 1000000, paidAmount: 1000000, status: 'PAID', loanId: 'loan-xyz' },
        2: { month: 2, year: 2026, targetAmount: 1000000, paidAmount: 600000, status: 'PARTIAL', loanId: 'loan-xyz' },
        3: { month: 3, year: 2026, targetAmount: 1000000, paidAmount: 0, status: 'UNPAID', loanId: 'loan-xyz' },
      },
    };

    expect(getCumulativePaidUpToMonth(mockMember, 1)).toBe(1000000);
    expect(getCumulativePaidUpToMonth(mockMember, 2)).toBe(1600000);
    expect(getCumulativePaidUpToMonth(mockMember, 3)).toBe(1600000);
  });

  it('memfilter loanId yang sesuai saat fallback jika terdapat beberapa pinjaman', () => {
    const mockMember: LoanMatrixMember = {
      memberId: 'mem-003',
      nrp: 'NRP-003',
      nama: 'Letda Haris',
      isLoanActive: true,
      totalLoans: 2,
      complianceYTD: 100,
      months: {
        1: { month: 1, year: 2026, targetAmount: 500000, paidAmount: 500000, status: 'PAID', loanId: 'loan-old' },
        2: { month: 2, year: 2026, targetAmount: 800000, paidAmount: 800000, status: 'PAID', loanId: 'loan-new' },
        3: { month: 3, year: 2026, targetAmount: 800000, paidAmount: 800000, status: 'PAID', loanId: 'loan-new' },
      },
    };

    expect(getCumulativePaidUpToMonth(mockMember, 3)).toBe(1600000);
    expect(getCumulativePaidUpToMonth(mockMember, 1)).toBe(500000);
  });

  it('mengembalikan 0 secara aman jika input member null atau kosong', () => {
    expect(getCumulativePaidUpToMonth(null as any, 1)).toBe(0);
    expect(getCumulativePaidUpToMonth({} as any, 1)).toBe(0);
    expect(getCumulativePaidUpToMonth({ months: {} } as any, 5)).toBe(0);
  });

  it('getLoanMatrix mengakumulasikan paid_amount kronologis secara berurutan antar bulan pada jadwal pinjaman', async () => {
    const loan = {
      id: 'loan-multi-period',
      loan_number: 'PINJ-2026-MULTI',
      tenor: 10,
      status: 'active',
      monthly_target: 1000000,
      member: { id: 'mem-multi', nrp: 'NRP-MULTI', nama: 'Serma Joni' },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [loan],
        schedules: [
          { id: 'sched-1', loan_id: 'loan-multi-period', period_number: 1, due_date: '2026-01-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 'sched-2', loan_id: 'loan-multi-period', period_number: 2, due_date: '2026-02-15', target_amount: 1000000, paid_amount: 750000, status: 'partial' },
          { id: 'sched-3', loan_id: 'loan-multi-period', period_number: 3, due_date: '2026-03-15', target_amount: 1000000, paid_amount: 250000, status: 'partial' },
        ],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members.length).toBe(1);

    const member = summary.members[0];
    expect(member.months[1].cumulativePaidAmount).toBe(1000000);
    expect(member.months[2].cumulativePaidAmount).toBe(1750000);
    expect(member.months[3].cumulativePaidAmount).toBe(2000000);

    expect(getCumulativePaidUpToMonth(member, 1)).toBe(1000000);
    expect(getCumulativePaidUpToMonth(member, 2)).toBe(1750000);
    expect(getCumulativePaidUpToMonth(member, 3)).toBe(2000000);
  });
});

describe('loanMatrixService - Multi-Loan Support per Member', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('menghasilkan baris independen per pinjaman aktif untuk anggota yang memiliki multi-pinjaman berjalan', async () => {
    const memberYanto = {
      id: 'mem-yanto',
      nrp: '96316880',
      nama: 'Yanto Santoso',
      tanggal_lahir: '1992-04-05',
    };

    const loan1 = {
      id: 'loan-yanto-1',
      loan_number: 'PINJ-2026-YNT1',
      member_id: 'mem-yanto',
      tenor: 30,
      agreed_tenor_months: 30,
      monthly_target: 333333,
      principal_amount: 10000000,
      status: 'active',
      loan_types: { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler' },
      member: memberYanto,
    };

    const loan2 = {
      id: 'loan-yanto-2',
      loan_number: 'PINJ-2026-YNT2',
      member_id: 'mem-yanto',
      tenor: 12,
      agreed_tenor_months: 12,
      monthly_target: 166667,
      principal_amount: 2000000,
      status: 'active',
      loan_types: { id: 'lt-2', code: 'KHS', name: 'Pinjaman Khusus' },
      member: memberYanto,
    };

    const mockSchedules = [
      { id: 'sc-y1-1', loan_id: 'loan-yanto-1', period_number: 1, due_date: '2026-01-10', target_amount: 333333, paid_amount: 333333, status: 'paid' },
      { id: 'sc-y1-6', loan_id: 'loan-yanto-1', period_number: 6, due_date: '2026-06-10', target_amount: 333333, paid_amount: 333333, status: 'paid' },
      { id: 'sc-y1-7', loan_id: 'loan-yanto-1', period_number: 7, due_date: '2026-07-10', target_amount: 333333, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-y2-1', loan_id: 'loan-yanto-2', period_number: 1, due_date: '2026-01-15', target_amount: 166667, paid_amount: 166667, status: 'paid' },
      { id: 'sc-y2-6', loan_id: 'loan-yanto-2', period_number: 6, due_date: '2026-06-15', target_amount: 166667, paid_amount: 166667, status: 'paid' },
      { id: 'sc-y2-7', loan_id: 'loan-yanto-2', period_number: 7, due_date: '2026-07-15', target_amount: 166667, paid_amount: 0, status: 'unpaid' },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans: [loan1, loan2], schedules: mockSchedules })
    );

    const result = await getLoanMatrix(2026);
    expect(result.members.length).toBe(2);

    const rowLoan1: LoanMatrixRow | undefined = result.members.find((m) => m.loanId === 'loan-yanto-1');
    const rowLoan2: LoanMatrixRow | undefined = result.members.find((m) => m.loanId === 'loan-yanto-2');

    expect(rowLoan1).toBeDefined();
    expect(rowLoan2).toBeDefined();

    expect(rowLoan1?.id).toBe('loan-yanto-1');
    expect(rowLoan1?.loanNumber).toBe('PINJ-2026-YNT1');
    expect(rowLoan1?.memberId).toBe('mem-yanto');
    expect(rowLoan1?.tanggal_lahir).toBe('1992-04-05');
    expect(rowLoan1?.loanTypeName).toBe('Pinjaman Reguler');
    expect(rowLoan1?.tenor).toBe(30);
    expect(rowLoan1?.monthlyTarget).toBe(333333);
    expect(rowLoan1?.totalLoans).toBe(2);
    expect(rowLoan1?.months[1].status).toBe('PAID');
    expect(rowLoan1?.months[7].status).toBe('PROJECTED');

    expect(rowLoan2?.id).toBe('loan-yanto-2');
    expect(rowLoan2?.loanNumber).toBe('PINJ-2026-YNT2');
    expect(rowLoan2?.loanTypeName).toBe('Pinjaman Khusus');
    expect(rowLoan2?.tenor).toBe(12);
    expect(rowLoan2?.monthlyTarget).toBe(166667);
    expect(rowLoan2?.totalLoans).toBe(2);
    expect(rowLoan2?.months[1].status).toBe('PAID');
    expect(rowLoan2?.months[7].status).toBe('PROJECTED');

    expect(result.projectedNextMonth).toBe(333333 + 166667);
  });

  it('mengisolasi unpaidMembersCount per anggota unik meskipun kedua pinjaman menunggak di bulan berjalan', async () => {
    const memberYanto = { id: 'mem-yanto', nrp: '96316880', nama: 'Yanto Santoso' };
    const loans = [
      { id: 'loan-1', loan_number: 'P-1', tenor: 12, monthly_target: 500000, status: 'active', member: memberYanto },
      { id: 'loan-2', loan_number: 'P-2', tenor: 6, monthly_target: 300000, status: 'active', member: memberYanto },
    ];
    const mockSchedules = [
      { id: 'sc-1', loan_id: 'loan-1', period_number: 6, due_date: '2026-06-10', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-2', loan_id: 'loan-2', period_number: 6, due_date: '2026-06-10', target_amount: 300000, paid_amount: 0, status: 'unpaid' },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans, schedules: mockSchedules })
    );

    const result = await getLoanMatrix(2026);
    expect(result.members.length).toBe(2);
    expect(result.unpaidMembersCount).toBe(1);
  });

  it('mendukung 3 atau lebih pinjaman aktif bersamaan per anggota dengan totalLoans dan proyeksi yang terakumulasi sempurna', async () => {
    const memberBudi = {
      id: 'mem-budi',
      nrp: '12345678',
      nama: 'Budi Prasetyo',
      tanggal_lahir: '1987-01-25',
    };

    const loans = [
      { id: 'loan-budi-reg', loan_number: 'PINJ-REG-01', member_id: 'mem-budi', tenor: 24, monthly_target: 500000, status: 'active', loan_types: { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler' }, member: memberBudi },
      { id: 'loan-budi-khs', loan_number: 'PINJ-KHS-02', member_id: 'mem-budi', tenor: 12, monthly_target: 300000, status: 'active', loan_types: { id: 'lt-2', code: 'KHS', name: 'Pinjaman Khusus' }, member: memberBudi },
      { id: 'loan-budi-brg', loan_number: 'PINJ-BRG-03', member_id: 'mem-budi', tenor: 6, monthly_target: 200000, status: 'active', loan_types: { id: 'lt-3', code: 'BRG', name: 'Pinjaman Barang' }, member: memberBudi },
    ];

    const mockSchedules = loans.map((l, idx) => ({
      id: `sc-budi-${idx + 1}`,
      loan_id: l.id,
      period_number: 7,
      due_date: '2026-07-10',
      target_amount: l.monthly_target,
      paid_amount: 0,
      status: 'unpaid',
    }));

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans, schedules: mockSchedules })
    );

    const result = await getLoanMatrix(2026);
    expect(result.members.length).toBe(3);
    result.members.forEach((row) => {
      expect(row.memberId).toBe('mem-budi');
      expect(row.totalLoans).toBe(3);
      expect(row.nama).toBe('Budi Prasetyo');
    });
    expect(result.projectedNextMonth).toBe(1000000);
  });
});

describe('loanMatrixService - getLoanInteractiveGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('mengembalikan summary pinjaman, kalkulasi sisa saldo, dan mapping periods secara akurat', async () => {
    const mockLoan = {
      id: 'loan-101',
      loan_number: 'PINJ-2026-001',
      principal_amount: 6000000,
      amount: 6000000,
      tenor: 6,
      monthly_target: 1000000,
      disbursed_at: '2026-01-05T00:00:00.000Z',
      status: 'active',
      member: { id: 'mem-101', nama: 'Kopda Herman', nrp: 'NRP-5555' },
    };

    const mockSchedules = [
      { id: 'sc-1', loan_id: 'loan-101', period_number: 1, due_date: '2026-01-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      { id: 'sc-2', loan_id: 'loan-101', period_number: 2, due_date: '2026-02-15', target_amount: 1000000, paid_amount: 500000, status: 'partial' },
      { id: 'sc-3', loan_id: 'loan-101', period_number: 3, due_date: '2026-03-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-4', loan_id: 'loan-101', period_number: 4, due_date: '2026-06-10', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-5', loan_id: 'loan-101', period_number: 5, due_date: '2026-07-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-6', loan_id: 'loan-101', period_number: 6, due_date: '2026-08-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
    ];

    const mockRepayments = [
      { id: 'rep-1', loan_id: 'loan-101', schedule_id: 'sc-1', amount_paid: 1000000, payment_date: '2026-01-14T10:00:00Z', payment_method: 'transfer', notes: 'Kwitansi 001', receipt_number: 'KW-PINJ/PINJ-2026-001/B1/20260114-A1B' },
      { id: 'rep-2', loan_id: 'loan-101', schedule_id: 'sc-2', amount_paid: 500000, payment_date: '2026-02-14T10:00:00Z', payment_method: 'cash', notes: 'Sebagian', receipt_number: null },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce({
      loan: mockLoan,
      schedules: mockSchedules,
      repayments: mockRepayments,
    });

    const result = await getLoanInteractiveGrid('loan-101');
    expect(apiFetch).toHaveBeenCalledWith('/api/loans/loan-101', { method: 'GET' });
    expect(result.loanId).toBe('loan-101');
    expect(result.loanNumber).toBe('PINJ-2026-001');
    expect(result.memberName).toBe('Kopda Herman');
    expect(result.memberNrp).toBe('NRP-5555');
    expect(result.principalAmount).toBe(6000000);
    expect(result.totalPaid).toBe(1500000);
    expect(result.sisaPinjaman).toBe(4500000);
    expect(result.isBalanced).toBe(false);
    expect(result.periods).toHaveLength(6);

    expect(result.periods[0].status).toBe('PAID');
    expect(result.periods[0].label).toBe('Bulan 1 [Jan-26]');
    expect(result.periods[0].repayments[0].receiptNumber).toBe('KW-PINJ/PINJ-2026-001/B1/20260114-A1B');
    expect(result.periods[1].status).toBe('PARTIAL');
    expect(result.periods[1].label).toBe('Bulan 2 [Feb-26]');
    expect(result.periods[1].paidAmount).toBe(500000);
    expect(result.periods[2].status).toBe('UNPAID');
    expect(result.periods[3].isCurrentMonth).toBe(true);
    expect(result.periods[3].status).toBe('UNPAID');
    expect(result.periods[4].status).toBe('PROJECTED');
    expect(result.periods[4].label).toBe('Bulan 5 [Jul-26]');
    expect(result.periods[5].status).toBe('PROJECTED');
  });

  it('menangani pinjaman lunas penuh dengan isBalanced true dan sisaPinjaman 0', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      loan: {
        id: 'loan-102',
        loan_number: 'PINJ-2026-002',
        principal_amount: 2000000,
        tenor: 2,
        monthly_target: 1000000,
        status: 'completed',
        member: { id: 'm-2', nama: 'Serma Joko', nrp: 'NRP-2222' },
      },
      schedules: [
        { id: 'sc-1', loan_id: 'loan-102', period_number: 1, due_date: '2026-01-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
        { id: 'sc-2', loan_id: 'loan-102', period_number: 2, due_date: '2026-02-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
      ],
      repayments: [
        { id: 'rep-1', loan_id: 'loan-102', schedule_id: 'sc-1', amount_paid: 1000000, payment_date: '2026-01-10', payment_method: 'transfer' },
        { id: 'rep-2', loan_id: 'loan-102', schedule_id: 'sc-2', amount_paid: 1000000, payment_date: '2026-02-10', payment_method: 'transfer' },
      ],
    });

    const result = await getLoanInteractiveGrid('loan-102');
    expect(result.totalPaid).toBe(2000000);
    expect(result.sisaPinjaman).toBe(0);
    expect(result.isBalanced).toBe(true);
    expect(result.periods.every((p) => p.status === 'PAID')).toBe(true);
  });
});

describe('loanMatrixService - toggleLoanSchedulePaid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('melunasi jadwal pinjaman (paid = true) mengirim action pay ke /api/loans/repayments', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

    await toggleLoanSchedulePaid('sched-1', true, {
      amount: 1000000,
      receiptNo: 'KW-123',
      notes: 'Lunas Transfer Bank',
      paymentMethod: 'transfer',
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        schedule_id: 'sched-1',
        amount_paid: 1000000,
        payment_method: 'transfer',
        receipt_number: 'KW-123',
        notes: 'Kwitansi: KW-123 - Lunas Transfer Bank',
      }),
    });
  });

  it('membatalkan pelunasan jadwal pinjaman (paid = false) mengirim action cancel_payment', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

    await toggleLoanSchedulePaid('sched-1', false);

    expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'cancel_payment',
        schedule_id: 'sched-1',
      }),
    });
  });

  it('melunasi sisa kekurangan parsial (paid = true) mengirim nominal riil setoran 7 dan kwitansi', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

    await toggleLoanSchedulePaid('sched-partial-1', true, {
      amount: 7,
      receiptNo: 'KW-SELISIH-02',
      notes: 'Pelunasan selisih/kekurangan pembulatan angsuran bulan ke-2',
      paymentMethod: 'potong_gaji',
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        schedule_id: 'sched-partial-1',
        amount_paid: 7,
        payment_method: 'potong_gaji',
        receipt_number: 'KW-SELISIH-02',
        notes: 'Kwitansi: KW-SELISIH-02 - Pelunasan selisih/kekurangan pembulatan angsuran bulan ke-2',
      }),
    });
  });

  it('melunasi jadwal dengan membulatkan target floating point ke Rupiah terdekat', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

    await toggleLoanSchedulePaid('sched-float-42', true, {
      amount: 238095.23809523694,
      receiptNo: 'KW-42',
      paymentMethod: 'potong_gaji',
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        schedule_id: 'sched-float-42',
        amount_paid: 238095,
        payment_method: 'potong_gaji',
        receipt_number: 'KW-42',
        notes: 'Kwitansi: KW-42',
      }),
    });
  });
});

describe('loanMatrixService - calculateRemainingInstallmentDeficit', () => {
  it('menghitung sisa kekurangan angsuran secara presisi (target - paid)', () => {
    expect(calculateRemainingInstallmentDeficit(277778, 277771)).toBe(7);
    expect(calculateRemainingInstallmentDeficit(238095.23809523694, 0)).toBe(238095);
    expect(calculateRemainingInstallmentDeficit(238095.23809523694, 238095)).toBe(0);
    expect(calculateRemainingInstallmentDeficit(500000, 0)).toBe(500000);
    expect(calculateRemainingInstallmentDeficit(500000, 200000)).toBe(300000);
    expect(calculateRemainingInstallmentDeficit(500000, 500000)).toBe(0);
    expect(calculateRemainingInstallmentDeficit(500000, 600000)).toBe(0);
    expect(calculateRemainingInstallmentDeficit(0, 0)).toBe(0);
    expect(calculateRemainingInstallmentDeficit(undefined as any, null as any)).toBe(0);
  });
});

describe('loanMatrixService - autoReconcileLoanInstallments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mereset jadwal terbayar lalu mengalokasikan saldo FIFO melalui /api/loans/repayments', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        schedules: [
          { id: 'sc-1', loan_id: 'l-1', period_number: 1, target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 'sc-2', loan_id: 'l-1', period_number: 2, target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
          { id: 'sc-3', loan_id: 'l-1', period_number: 3, target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
        ],
      })
      .mockResolvedValueOnce({ success: true }) // cancel sc-1
      .mockResolvedValueOnce({
        success: true,
        repayments: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }],
        excess_amount: 0,
      });

    const result = await autoReconcileLoanInstallments('l-1', 2500000);

    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/loans/l-1', { method: 'GET' });
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel_payment', schedule_id: 'sc-1' }),
    });
    expect(apiFetch).toHaveBeenNthCalledWith(3, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        loan_id: 'l-1',
        amount_paid: 2500000,
        payment_method: 'POTONG_GAJI',
        record_cash_flow: false,
        notes: 'Rekonsiliasi Otomatis Saldo Terangsur',
      }),
    });
    expect(result.success).toBe(true);
    expect(result.reconciledCount).toBe(3);
    expect(result.remainingAmount).toBe(0);
  });

  it('mereset jadwal dan berhenti tanpa memanggil pay bila totalPaidAvailable <= 0', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        schedules: [{ id: 'sc-1', paid_amount: 500000, status: 'partial' }],
      })
      .mockResolvedValueOnce({ success: true });

    const result = await autoReconcileLoanInstallments('l-1', 0);
    expect(result).toEqual({
      success: true,
      message: 'Jadwal angsuran berhasil direset.',
      reconciledCount: 0,
      remainingAmount: 0,
    });
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('rekonsiliasi otomatis skenario Eko Setiawan: saldo terangsur Rp 8.333.333 mengirim nominal presisi ke D1', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ schedules: [] })
      .mockResolvedValueOnce({
        success: true,
        repayments: Array.from({ length: 10 }, (_, idx) => ({ id: `rep-${idx + 1}` })),
        excess_amount: 0,
      });

    const result = await autoReconcileLoanInstallments('loan-eko', 8333333);

    expect(result.success).toBe(true);
    expect(result.reconciledCount).toBe(10);
    expect(result.remainingAmount).toBe(0);
    expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        loan_id: 'loan-eko',
        amount_paid: 8333333,
        payment_method: 'POTONG_GAJI',
        record_cash_flow: false,
        notes: 'Rekonsiliasi Otomatis Saldo Terangsur',
      }),
    });
  });
});

describe('loanMatrixService - checkAllLoanUpToCurrentMonth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('melunasi seluruh jadwal yang jatuh tempo s/d akhir bulan berjalan saat ini', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        schedules: [
          { id: 'sc-1', loan_id: 'l-1', period_number: 1, due_date: '2026-01-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 'sc-2', loan_id: 'l-1', period_number: 2, due_date: '2026-02-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
          { id: 'sc-3', loan_id: 'l-1', period_number: 3, due_date: '2026-06-25', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
          { id: 'sc-4', loan_id: 'l-1', period_number: 4, due_date: '2026-07-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
        ],
      })
      .mockResolvedValueOnce({ settledCount: 2 });

    const res = await checkAllLoanUpToCurrentMonth('l-1');
    expect(res.checkedCount).toBe(2);
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/loans/l-1', { method: 'GET' });
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'bulk_settle',
        loan_id: 'l-1',
        schedule_ids: ['sc-2', 'sc-3'],
        payment_method: 'CASH',
        record_cash_flow: true,
        notes: 'Pelunasan otomatis s/d bulan berjalan',
      }),
    });
  });
});

describe('loanMatrixService - uncheckAllLoanSchedules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mereset seluruh jadwal terbayar dengan memanggil cancel_payment hanya pada jadwal paid/partial', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        schedules: [
          { id: 'sc-1', paid_amount: 1000000, status: 'paid' },
          { id: 'sc-2', paid_amount: 300000, status: 'partial' },
          { id: 'sc-3', paid_amount: 0, status: 'unpaid' },
        ],
      })
      .mockResolvedValue({ success: true });

    await uncheckAllLoanSchedules('l-1');

    expect(apiFetch).toHaveBeenCalledTimes(3);
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/loans/l-1', { method: 'GET' });
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel_payment', schedule_id: 'sc-1' }),
    });
    expect(apiFetch).toHaveBeenNthCalledWith(3, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel_payment', schedule_id: 'sc-2' }),
    });
  });
});

describe('loanMatrixService - getImportedRepaidBalance & Bulk Actions Engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getImportedRepaidBalance', () => {
    it('returns jumlah_terangsur when present and > 0', () => {
      const balance = getImportedRepaidBalance({
        principal_amount: 10000000,
        jumlah_terangsur: 5000000,
      });
      expect(balance).toBe(5000000);
    });

    it('calculates principal - sisa_pinjaman correctly when sisa_pinjaman is provided', () => {
      const balance = getImportedRepaidBalance({
        principal_amount: 10000000,
        sisa_pinjaman: 3000000,
      });
      expect(balance).toBe(7000000);
    });

    it('falls back to totalPaid when jumlah_terangsur is absent and sisa_pinjaman exceeds principal', () => {
      const balance = getImportedRepaidBalance({
        principal_amount: 0,
        totalPaid: 3000000,
      });
      expect(balance).toBe(3000000);
    });

    it('returns 0 when loan is null or has no repaid balance', () => {
      expect(getImportedRepaidBalance(null)).toBe(0);
      expect(getImportedRepaidBalance({})).toBe(0);
    });
  });

  describe('bulkCheckAllLoansUpToCurrentMonth & bulkCheckAllLoansUpToMonth', () => {
    it('bulkCheckAllLoansUpToCurrentMonth memanggil matrix_bulk_settle dan meneruskan onProgress', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        totalLoans: 2,
        totalSuccess: 2,
        totalFailed: 0,
        successCount: 2,
        failCount: 0,
        totalInstallmentsPaid: 2,
        totalAmountCollected: 1000000,
        errors: [],
        errorMessages: [],
      });

      const progressSpy = vi.fn();
      const result = await bulkCheckAllLoansUpToCurrentMonth(progressSpy);

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'matrix_bulk_settle',
          cutoff_year: 2026,
          cutoff_month: 6,
          loan_ids: undefined,
          restrict_to_target_year: false,
          record_cash_flow: true,
          payment_method: 'POTONG_GAJI',
        }),
      });
      expect(result.totalLoans).toBe(2);
      expect(result.totalSuccess).toBe(2);
      expect(result.totalFailed).toBe(0);
      expect(progressSpy).toHaveBeenCalledWith({ processed: 2, total: 2 });

      vi.useRealTimers();
    });

    it('bulkCheckAllLoansUpToMonth meneruskan targetYear, targetMonth, loanIds, restrictToTargetYear, dan recordCashFlow', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        totalLoans: 1,
        totalSuccess: 1,
        totalFailed: 0,
        totalInstallmentsPaid: 2,
        totalAmountCollected: 2000000,
      });

      const res = await bulkCheckAllLoansUpToMonth({
        targetYear: 2026,
        targetMonth: 9,
        loanIds: ['loan-b'],
        restrictToTargetYear: true,
        recordCashFlow: false,
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'matrix_bulk_settle',
          cutoff_year: 2026,
          cutoff_month: 9,
          loan_ids: ['loan-b'],
          restrict_to_target_year: true,
          record_cash_flow: false,
          payment_method: 'POTONG_GAJI',
        }),
      });
      expect(res.totalLoans).toBe(1);
      expect(res.totalSuccess).toBe(1);
      expect(res.totalInstallmentsPaid).toBe(2);
      expect(res.totalAmountCollected).toBe(2000000);
    });

    it('menormalkan respons error parsial per pinjaman dari matrix_bulk_settle', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        totalLoans: 2,
        totalSuccess: 1,
        totalFailed: 1,
        errors: [{ loanId: 'loan-fail', error: 'Schedule lock error' }],
      });

      const res = await bulkCheckAllLoansUpToCurrentMonth();
      expect(res.totalLoans).toBe(2);
      expect(res.successCount).toBe(1);
      expect(res.failCount).toBe(1);
      expect(res.errors).toEqual([{ loanId: 'loan-fail', error: 'Schedule lock error' }]);
    });
  });

  describe('bulkAutoReconcileAllLoans & bulkAutoReconcileLoans', () => {
    it('alias bulkAutoReconcileLoansUpToImportedBalance merujuk ke bulkAutoReconcileLoans', () => {
      expect(bulkAutoReconcileLoansUpToImportedBalance).toBe(bulkAutoReconcileLoans);
    });

    it('bulkAutoReconcileAllLoans memproses pinjaman aktif via getImportedRepaidBalance dan melaporkan progress', async () => {
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          loans: [
            {
              id: 'loan-1',
              loan_number: 'LP-001',
              principal_amount: 10000000,
              jumlah_terangsur: 5000000,
              status: 'active',
              anggota: { id: 'm-1', nrp: '101', nama: 'Agus' },
            },
          ],
        })
        .mockResolvedValueOnce({ schedules: [] })
        .mockResolvedValueOnce({ success: true, repayments: [{ id: 'r1' }, { id: 'r2' }] });

      const progressSpy = vi.fn();
      const result = await bulkAutoReconcileAllLoans(progressSpy);

      expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/loans/matrix?include_paid=false', { method: 'GET' });
      expect(result.totalLoans).toBe(1);
      expect(result.totalSuccess).toBe(1);
      expect(result.totalFailed).toBe(0);
      expect(progressSpy).toHaveBeenCalledWith({
        processed: 1,
        total: 1,
        currentMemberName: 'Agus',
        currentLoanNumber: 'LP-001',
      });
    });

    it('bulkAutoReconcileLoans memanggil onProgress(current, total, loanNumber) dan merekonsiliasi setiap pinjaman', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/loans/matrix?include_paid=false') {
          return {
            loans: [
              { id: 'loan-1', loan_number: 'LP-101', principal_amount: 6000000, jumlah_terangsur: 4000000, status: 'active', anggota: { nama: 'Budi' } },
              { id: 'loan-2', loan_number: 'LP-102', principal_amount: 5000000, sisa_pinjaman: 3000000, status: 'active', anggota: { nama: 'Citra' } },
            ],
          };
        }
        if (url.startsWith('/api/loans/loan-')) {
          return { schedules: [] };
        }
        if (url === '/api/loans/repayments') {
          return { success: true, repayments: [], excess_amount: 0 };
        }
        return {};
      });

      const progressHistory: Array<{ current: number; total: number; loanNumber: string }> = [];
      const result = await bulkAutoReconcileLoans((current, total, loanNumber) => {
        progressHistory.push({ current, total, loanNumber });
      });

      expect(result.totalSuccess).toBe(2);
      expect(result.totalFailed).toBe(0);
      expect(result.errors).toEqual([]);
      expect(progressHistory).toEqual([
        { current: 1, total: 2, loanNumber: 'LP-101' },
        { current: 2, total: 2, loanNumber: 'LP-102' },
      ]);
    });

    it('isolates errors per loan and continues processing other loans', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/loans/matrix?include_paid=false') {
          return {
            loans: [
              { id: 'loan-err', loan_number: 'LP-ERR', principal_amount: 5000000, jumlah_terangsur: 1000000, status: 'active' },
              { id: 'loan-ok', loan_number: 'LP-OK', principal_amount: 2000000, jumlah_terangsur: 2000000, status: 'active' },
            ],
          };
        }
        if (url === '/api/loans/loan-err') {
          throw new Error('Schedule query timeout');
        }
        if (url === '/api/loans/loan-ok') {
          return { schedules: [] };
        }
        return { success: true, repayments: [] };
      });

      const result = await bulkAutoReconcileLoans();
      expect(result.totalSuccess).toBe(1);
      expect(result.totalFailed).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain('LP-ERR');
      expect(result.errors[0]).toContain('Schedule query timeout');
    });

    it('throws error when active loans matrix query fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Database connection failed'));

      await expect(bulkAutoReconcileLoans()).rejects.toThrow('Database connection failed');
    });
  });
});

describe('loanMatrixService - Pelacakan Jadwal Penuh Pinjaman (Full Schedule Tracking)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('getLoanMatrixAvailableYears menampilkan seluruh rentang tahun pinjaman (2023-2028) tanpa pembatasan cut-off', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      loans: [
        {
          id: 'l-cut',
          status: 'active',
          disbursed_at: '2023-01-10T00:00:00.000Z',
          created_at: '2023-01-01T00:00:00.000Z',
          first_due_period: '2023-02',
          agreed_tenor_months: 69,
        },
      ],
    });

    const years = await getLoanMatrixAvailableYears();
    expect(years).toEqual([2028, 2027, 2026, 2025, 2024, 2023]);
  });

  it('getLoanMatrix melacak seluruh jadwal angsuran tahunan secara utuh tanpa pemotongan cut-off', async () => {
    const loan = {
      id: 'loan-cut-1',
      loan_number: 'PJ-CUT-001',
      member_id: 'mem-cut-1',
      principal_amount: 12000000,
      agreed_tenor_months: 12,
      monthly_target: 1000000,
      status: 'active',
      disbursed_at: '2025-11-01T00:00:00.000Z',
      created_at: '2025-11-01T00:00:00.000Z',
      notes: 'Saldo Awal Pinjaman',
      member: { id: 'mem-cut-1', nrp: '77001122', nama: 'Mayor CutOff' },
      loan_types: { name: 'Pinjaman Reguler' },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [loan],
        schedules: [
          { id: 'sc-9', loan_id: 'loan-cut-1', period_number: 9, due_date: '2026-09-15', target_amount: 1000000, paid_amount: 5000000, status: 'paid' },
          { id: 'sc-10', loan_id: 'loan-cut-1', period_number: 10, due_date: '2026-10-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
          { id: 'sc-11', loan_id: 'loan-cut-1', period_number: 11, due_date: '2026-11-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
          { id: 'sc-12', loan_id: 'loan-cut-1', period_number: 12, due_date: '2026-12-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
        ],
      })
    );

    const matrix = await getLoanMatrix(2026);
    expect(matrix.cutoffDate).toBeNull();
    expect(matrix.cutoffYear).toBeNull();
    expect(matrix.cutoffMonth).toBeNull();
    expect(matrix.formattedCutoffDate).toBeNull();
    expect(matrix.unpaidMembersCount).toBe(0);
    expect(matrix.totalCollectedYTD).toBe(6000000);

    const row = matrix.members[0];
    expect(row.openingPaid).toBe(0);
    expect(row.openingRemaining).toBe(12000000);
    expect(row.months[9].status).toBe('PAID');
    expect(row.months[10].status).toBe('UNPAID');
    expect(row.months[11].status).toBe('PAID');
    expect(row.months[12].status).toBe('PROJECTED');
  });

  it('getLoanInteractiveGrid mengembalikan seluruh periode 1..N secara utuh dengan cutoffDate null', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      loan: {
        id: 'loan-grid-cut',
        loan_number: 'PJ-GRID-01',
        principal_amount: 6000000,
        amount: 6000000,
        tenor: 6,
        monthly_target: 1000000,
        disbursed_at: '2026-07-01T00:00:00.000Z',
        status: 'active',
        notes: 'Saldo Awal Pinjaman',
        member: { id: 'mem-grid-1', nama: 'Sertu Maju', nrp: '55443322' },
      },
      schedules: [
        { id: 'sg-1', loan_id: 'loan-grid-cut', period_number: 1, due_date: '2026-09-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
        { id: 'sg-2', loan_id: 'loan-grid-cut', period_number: 2, due_date: '2026-10-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
        { id: 'sg-3', loan_id: 'loan-grid-cut', period_number: 3, due_date: '2026-11-15', target_amount: 1000000, paid_amount: 1000000, status: 'paid' },
        { id: 'sg-4', loan_id: 'loan-grid-cut', period_number: 4, due_date: '2026-12-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
      ],
      repayments: [],
    });

    const grid = await getLoanInteractiveGrid('loan-grid-cut');
    expect(grid.cutoffDate).toBeNull();
    expect(grid.formattedCutoffDate).toBeNull();
    expect(grid.openingPaidBalance).toBe(0);
    expect(grid.openingPaidPeriodsCount).toBe(0);
    expect(grid.openingRemainingBalance).toBe(6000000);
    expect(grid.forwardPaidTotal).toBe(3000000);
    expect(grid.totalPaid).toBe(3000000);
    expect(grid.sisaPinjaman).toBe(3000000);
    expect(grid.periods.map((p) => p.periodNumber)).toEqual([1, 2, 3, 4]);
  });

  it('checkAllLoanUpToCurrentMonth & uncheckAllLoanSchedules beroperasi penuh pada seluruh jadwal tenor tanpa pemotongan cut-off', async () => {
    const schedulesUnpaid = [
      { id: 'pre-1', loan_id: 'loan-protect', period_number: 1, due_date: '2026-10-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
      { id: 'post-1', loan_id: 'loan-protect', period_number: 2, due_date: '2026-11-15', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
    ];
    const schedulesPaid = schedulesUnpaid.map((s) => ({ ...s, paid_amount: 1000000, status: 'paid' }));

    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ schedules: schedulesUnpaid })
      .mockResolvedValueOnce({ settledCount: 2 })
      .mockResolvedValueOnce({ schedules: schedulesPaid })
      .mockResolvedValue({ success: true });

    const checkRes = await checkAllLoanUpToCurrentMonth('loan-protect');
    expect(checkRes.checkedCount).toBe(2);
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'bulk_settle',
        loan_id: 'loan-protect',
        schedule_ids: ['pre-1', 'post-1'],
        payment_method: 'CASH',
        record_cash_flow: true,
        notes: 'Pelunasan otomatis s/d bulan berjalan',
      }),
    });

    await uncheckAllLoanSchedules('loan-protect');
    expect(apiFetch).toHaveBeenNthCalledWith(4, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel_payment', schedule_id: 'pre-1' }),
    });
    expect(apiFetch).toHaveBeenNthCalledWith(5, '/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel_payment', schedule_id: 'post-1' }),
    });
  });
});

describe('loanMatrixService - YTD Compliance for New Loans Without Due Schedules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sets ytdCompliance / complianceYTD to 0 (not 100) for new loan with only future projected installments and prevents summary KPI inflation', async () => {
    const fajarMember = { id: 'mem-fajar', nrp: '92117229', nama: 'Fajar Ramadhan' };
    const existingLoan = {
      id: 'loan-fajar-old',
      loan_number: 'SALDO-AWAL-92117229-GAJISIPA',
      principal_amount: 1200000,
      tenor: 12,
      monthly_target: 100000,
      status: 'active',
      member: fajarMember,
    };
    const newLoan = {
      id: 'loan-fajar-new',
      loan_number: 'LOAN-1794768578628',
      principal_amount: 1500000,
      tenor: 12,
      monthly_target: 125000,
      disbursed_at: '2026-11-10T00:00:00.000Z',
      status: 'approved',
      member: fajarMember,
    };

    const existingSchedules = Array.from({ length: 12 }, (_, idx) => {
      const m = idx + 1;
      const isPaid = m <= 10;
      return {
        id: `sched-old-${m}`,
        loan_id: 'loan-fajar-old',
        period_number: m,
        due_date: `2026-${String(m).padStart(2, '0')}-25`,
        target_amount: 100000,
        paid_amount: isPaid ? 100000 : 0,
        status: isPaid ? 'paid' : 'unpaid',
      };
    });

    const newLoanSchedules = [
      {
        id: 'sched-new-1',
        loan_id: 'loan-fajar-new',
        period_number: 1,
        due_date: '2026-12-25',
        target_amount: 125000,
        paid_amount: 0,
        status: 'unpaid',
      },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [existingLoan, newLoan],
        schedules: [...existingSchedules, ...newLoanSchedules],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members).toHaveLength(2);

    const oldRow = summary.members.find((m) => m.loanNumber === 'SALDO-AWAL-92117229-GAJISIPA');
    expect(oldRow).toBeDefined();
    expect(oldRow?.complianceYTD).toBe(91);
    expect(oldRow?.ytdCompliance).toBe(91);
    expect(oldRow?.hasDueSchedulesYTD).toBe(true);
    expect(oldRow?.dueInstallmentsYTD).toBe(11);
    expect(oldRow?.paidInstallmentsYTD).toBe(10);

    const newRow = summary.members.find((m) => m.loanNumber === 'LOAN-1794768578628');
    expect(newRow).toBeDefined();
    expect(newRow?.complianceYTD).toBe(0);
    expect(newRow?.ytdCompliance).toBe(0);
    expect(newRow?.hasDueSchedulesYTD).toBe(false);
    expect(newRow?.dueInstallmentsYTD).toBe(0);
    expect(newRow?.paidInstallmentsYTD).toBe(0);
    expect(newRow?.firstInstallmentLabel).toBe('Des 2026');
    expect(newRow?.months[12].status).toBe('PROJECTED');

    expect(summary.complianceYTD).toBeCloseTo((1000000 / 1100000) * 100, 2);
  });

  it('returns summary complianceYTD of 0 when only new loans without due schedules exist', async () => {
    const newLoan = {
      id: 'loan-only-future',
      loan_number: 'LOAN-FUTURE-001',
      principal_amount: 1500000,
      tenor: 12,
      monthly_target: 125000,
      status: 'approved',
      member: { id: 'mem-future', nrp: '99900011', nama: 'Anggota Baru' },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [newLoan],
        schedules: [
          {
            id: 'sched-f-1',
            loan_id: 'loan-only-future',
            period_number: 1,
            due_date: '2026-12-25',
            target_amount: 125000,
            paid_amount: 0,
            status: 'unpaid',
          },
        ],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members).toHaveLength(1);
    expect(summary.members[0].complianceYTD).toBe(0);
    expect(summary.members[0].hasDueSchedulesYTD).toBe(false);
    expect(summary.complianceYTD).toBe(0);
  });
});

describe('loanMatrixService - SUSPENDED (Nonaktif Sementara)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('getLoanMatrix tetap menampilkan pinjaman anggota SUSPENDED dengan sel FROZEN dan mengecualikan dari menunggak & proyeksi bulan depan', async () => {
    const suspendedLoan = {
      id: 'loan-susp-1',
      loan_number: 'PJ-SUSP-01',
      member_id: 'mem-susp-1',
      principal_amount: 1500000,
      tenor: 3,
      monthly_target: 500000,
      status: 'active',
      member: {
        id: 'mem-susp-1',
        nrp: '88001122',
        nama: 'Serda Beku',
        status: 'nonaktif',
        membership_status: 'SUSPENDED',
        suspended_at: '2026-11-01T00:00:00.000Z',
        suspension_reason: 'Tugas Khusus',
      },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [suspendedLoan],
        schedules: [
          { id: 'sc-10', loan_id: 'loan-susp-1', period_number: 1, due_date: '2026-10-15', target_amount: 500000, paid_amount: 500000, status: 'paid' },
          { id: 'sc-11', loan_id: 'loan-susp-1', period_number: 2, due_date: '2026-11-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
          { id: 'sc-12', loan_id: 'loan-susp-1', period_number: 3, due_date: '2026-12-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
        ],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members).toHaveLength(1);
    const row = summary.members[0];
    expect(row.membershipStatus).toBe('SUSPENDED');
    expect(row.months[10].status).toBe('PAID');
    expect(row.months[11].status).toBe('FROZEN');
    expect(row.months[12].status).toBe('FROZEN');
    expect(summary.unpaidMembersCount).toBe(0);
    expect(summary.projectedNextMonth).toBe(0);
    expect(row.complianceYTD).toBe(100);
  });

  it('menghitung ringkasan All-Time (totalPaidAllTime, paidInstallmentsCount, totalInstallmentsCount, repaymentProgressPct) lintas tahun secara konsisten', async () => {
    const loanObj = {
      id: 'loan-dedi',
      loan_number: 'LOAN-DEDI-01',
      member_id: 'm-dedi',
      principal_amount: 1000000,
      tenor: 8,
      agreed_tenor_months: 8,
      monthly_target: 125000,
      status: 'active',
      member: { id: 'm-dedi', nrp: '998877', nama: 'Dedi Kurnia', status: 'aktif', membership_status: 'ACTIVE' },
      loan_types: { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler' },
    };

    const allSchedules = [
      { id: 's1', loan_id: 'loan-dedi', period_number: 1, due_date: '2026-12-01', target_amount: 125000, paid_amount: 125000, status: 'paid' },
      { id: 's2', loan_id: 'loan-dedi', period_number: 2, due_date: '2027-01-01', target_amount: 125000, paid_amount: 125000, status: 'paid' },
      { id: 's3', loan_id: 'loan-dedi', period_number: 3, due_date: '2027-02-01', target_amount: 125000, paid_amount: 125000, status: 'paid' },
      { id: 's4', loan_id: 'loan-dedi', period_number: 4, due_date: '2027-03-01', target_amount: 125000, paid_amount: 0, status: 'unpaid' },
      { id: 's5', loan_id: 'loan-dedi', period_number: 5, due_date: '2027-04-01', target_amount: 125000, paid_amount: 0, status: 'unpaid' },
      { id: 's6', loan_id: 'loan-dedi', period_number: 6, due_date: '2027-05-01', target_amount: 125000, paid_amount: 0, status: 'unpaid' },
      { id: 's7', loan_id: 'loan-dedi', period_number: 7, due_date: '2027-06-01', target_amount: 125000, paid_amount: 0, status: 'unpaid' },
      { id: 's8', loan_id: 'loan-dedi', period_number: 8, due_date: '2027-07-01', target_amount: 125000, paid_amount: 0, status: 'unpaid' },
    ];

    vi.mocked(apiFetch)
      .mockResolvedValueOnce(buildMatrixPayload({ year: 2026, loans: [loanObj], schedules: allSchedules }))
      .mockResolvedValueOnce(buildMatrixPayload({ year: 2027, loans: [loanObj], schedules: allSchedules }));

    const summary2026 = await getLoanMatrix(2026);
    expect(summary2026.members).toHaveLength(1);
    const row2026 = summary2026.members[0];
    expect(row2026.totalPaidAllTime).toBe(375000);
    expect(row2026.paidInstallmentsCount).toBe(3);
    expect(row2026.totalInstallmentsCount).toBe(8);
    expect(row2026.remainingPrincipalAllTime).toBe(625000);
    expect(row2026.repaymentProgressPct).toBe(38);

    const summary2027 = await getLoanMatrix(2027);
    expect(summary2027.members).toHaveLength(1);
    const row2027 = summary2027.members[0];
    expect(row2027.totalPaidAllTime).toBe(375000);
    expect(row2027.paidInstallmentsCount).toBe(3);
    expect(row2027.totalInstallmentsCount).toBe(8);
    expect(row2027.remainingPrincipalAllTime).toBe(625000);
    expect(row2027.repaymentProgressPct).toBe(38);
  });

  it('toggleLoanSchedulePaid sends payment payload for GOODS_MARKUP loan installments', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

    await toggleLoanSchedulePaid('sched-brg-1', true, {
      amount: 460000,
      paymentMethod: 'potong_gaji',
      receiptNo: 'KW-BRG-01',
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        schedule_id: 'sched-brg-1',
        amount_paid: 460000,
        payment_method: 'potong_gaji',
        receipt_number: 'KW-BRG-01',
        notes: 'Kwitansi: KW-BRG-01',
      }),
    });
  });

  it('getLoanMatrix(year, { includeLoanSearch }) includes matching completed/paid_off loans while default getLoanMatrix excludes them', async () => {
    const completedLoan = {
      id: 'loan-1795083121561',
      loan_number: 'LOAN-1795083121561',
      member_id: 'mem-surya',
      principal_amount: 2100000,
      amount: 2100000,
      cost_price: 2000000,
      markup_amount: 100000,
      item_description: 'TV 43 Inch',
      tenor: 1,
      agreed_tenor_months: 1,
      monthly_target: 2100000,
      disbursed_at: '2026-10-19',
      status: 'completed',
      member: { id: 'mem-surya', nrp: '87010011', nama: 'Surya Pratama', tanggal_lahir: '1985-05-20' },
      loan_types: { id: 'lt-brg', code: 'PEMBIAYAAN_BARANG', name: 'Pembiayaan Barang', financing_scheme: 'GOODS_MARKUP' },
    };

    const schedulesForCompleted = [
      {
        id: 'sg-1795083121561',
        loan_id: 'loan-1795083121561',
        period_number: 1,
        due_date: '2026-11-19',
        target_amount: 2100000,
        paid_amount: 2100000,
        status: 'paid',
      },
    ];

    vi.mocked(apiFetch)
      .mockResolvedValueOnce(buildMatrixPayload({ year: 2026, loans: [completedLoan], schedules: schedulesForCompleted }))
      .mockResolvedValueOnce(buildMatrixPayload({ year: 2026, loans: [completedLoan], schedules: schedulesForCompleted }));

    const defaultMatrix = await getLoanMatrix(2026);
    expect(defaultMatrix.members).toHaveLength(0);

    const searchedMatrix = await getLoanMatrix(2026, {
      includeLoanSearch: 'LOAN-1795083121561',
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/loans/matrix?year=2026&search=LOAN-1795083121561',
      { method: 'GET' }
    );
    expect(searchedMatrix.members).toHaveLength(1);
    expect(searchedMatrix.members[0]).toMatchObject({
      loanId: 'loan-1795083121561',
      loanNumber: 'LOAN-1795083121561',
      isLoanActive: false,
      status: 'completed',
      complianceYTD: 100,
      totalPaidAllTime: 2100000,
      repaymentProgressPct: 100,
    });
  });

  it('synthesizes monthly projections in getLoanMatrix for active/berjalan loans with empty loan_schedules', async () => {
    vi.setSystemTime(new Date('2026-11-22T15:10:00.000+07:00'));

    const activeLoansWithoutSchedules = [
      {
        id: 'loan-tes-2',
        loan_number: 'LOAN-1795334228834',
        member_id: 'mem-tes-2',
        principal_amount: 3300000,
        amount: 3300000,
        tenor: 3,
        agreed_tenor_months: 3,
        monthly_target: 1100000,
        planned_installment_amount: 1100000,
        disbursed_at: '2026-11-22',
        created_at: '2026-11-22T08:00:00.000Z',
        status: 'berjalan',
        loan_types: { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler' },
        member: { id: 'mem-tes-2', nrp: '200002', nama: 'Anggota Tes 2', status: 'aktif', membership_status: 'ACTIVE' },
      },
      {
        id: 'loan-tes-1',
        loan_number: 'LOAN-1795333396946',
        member_id: 'mem-tes-1',
        principal_amount: 2200000,
        amount: 2200000,
        tenor: 11,
        agreed_tenor_months: 11,
        monthly_target: 200000,
        planned_installment_amount: 200000,
        disbursed_at: '2026-11-22',
        created_at: '2026-11-22T07:00:00.000Z',
        status: 'active',
        loan_types: { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler' },
        member: { id: 'mem-tes-1', nrp: '200001', nama: 'anggota tes 1', status: 'aktif', membership_status: 'ACTIVE' },
      },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans: activeLoansWithoutSchedules, schedules: [] })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members).toHaveLength(2);
    expect(summary.projectedNextMonth).toBe(1300000);

    const rowTes2 = summary.members.find((m) => m.loanNumber === 'LOAN-1795334228834');
    expect(rowTes2).toBeDefined();
    expect(rowTes2?.isLoanActive).toBe(true);
    expect(rowTes2?.months[12].status).toBe('PROJECTED');
    expect(rowTes2?.months[12].targetAmount).toBe(1100000);
    expect(rowTes2?.totalInstallmentsCount).toBe(3);

    const rowTes1 = summary.members.find((m) => m.loanNumber === 'LOAN-1795333396946');
    expect(rowTes1).toBeDefined();
    expect(rowTes1?.isLoanActive).toBe(true);
    expect(rowTes1?.months[12].status).toBe('PROJECTED');
    expect(rowTes1?.months[12].targetAmount).toBe(200000);
    expect(rowTes1?.totalInstallmentsCount).toBe(11);
  });

  it('supports extended D1 loan statuses such as berjalan and disbursed without enum fallback', async () => {
    vi.setSystemTime(new Date('2026-11-22T15:10:00.000+07:00'));

    const activeLoan = {
      id: 'loan-enum-safe',
      loan_number: 'LOAN-ENUM-001',
      member_id: 'mem-enum-1',
      principal_amount: 1200000,
      amount: 1200000,
      tenor: 4,
      agreed_tenor_months: 4,
      monthly_target: 300000,
      disbursed_at: '2026-11-22',
      status: 'berjalan',
      member: { id: 'mem-enum-1', nrp: '300001', nama: 'Anggota Enum', status: 'aktif', membership_status: 'ACTIVE' },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans: [activeLoan], schedules: [] })
    );

    const summary = await getLoanMatrix(2026);
    expect(summary.members).toHaveLength(1);
    expect(summary.members[0].loanNumber).toBe('LOAN-ENUM-001');
    expect(summary.members[0].months[12].targetAmount).toBe(300000);
    expect(summary.members[0].months[12].status).toBe('PROJECTED');
  });
});

describe('loanMatrixService - Sinkronisasi Realisasi Angsuran antara getLoanMatrix dan getLoanInteractiveGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-23T02:15:00.000+07:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('membaca pelunasan Bulan 1 [Des-26] untuk Anggota Tes 2 (LOAN-1795334228834) secara konsisten di getLoanMatrix dan getLoanInteractiveGrid', async () => {
    const loanObj = {
      id: 'loan-tes-2',
      loan_number: 'LOAN-1795334228834',
      member_id: 'mem-tes-2',
      principal_amount: 3300000,
      amount: 3300000,
      tenor: 3,
      agreed_tenor_months: 3,
      monthly_target: 1100000,
      planned_installment_amount: 1100000,
      disbursed_at: '2026-11-22',
      status: 'active',
      loan_types: { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler' },
      member: { id: 'mem-tes-2', nrp: '200002', nama: 'Anggota Tes 2', status: 'aktif', membership_status: 'ACTIVE' },
    };

    const schedules = [
      { id: 'sc-tes2-1', loan_id: 'loan-tes-2', period_number: 1, due_date: '2026-12-23', target_amount: 1100000, paid_amount: 1100000, status: 'paid' },
      { id: 'sc-tes2-2', loan_id: 'loan-tes-2', period_number: 2, due_date: '2027-01-23', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-tes2-3', loan_id: 'loan-tes-2', period_number: 3, due_date: '2027-02-23', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
    ];

    const repayments = [
      { id: 'rep-tes2-1', loan_id: 'loan-tes-2', schedule_id: 'sc-tes2-1', amount_paid: 1100000, payment_date: '2026-11-23T01:00:00Z', payment_method: 'potong_gaji' },
    ];

    vi.mocked(apiFetch)
      .mockResolvedValueOnce(buildMatrixPayload({ year: 2026, loans: [loanObj], schedules, repayments }))
      .mockResolvedValueOnce({ loan: loanObj, schedules, repayments });

    const matrix = await getLoanMatrix(2026);
    const grid = await getLoanInteractiveGrid('loan-tes-2');

    expect(matrix.members).toHaveLength(1);
    const row = matrix.members[0];
    expect(row.months[12].status).toBe('PAID');
    expect(row.months[12].paidAmount).toBe(1100000);
    expect(row.months[12].cumulativePaidAmount).toBe(1100000);
    expect(row.months[12].remainingBalance).toBe(2200000);
    expect(row.totalPaidAllTime).toBe(1100000);
    expect(row.paidInstallmentsCount).toBe(1);
    expect(row.totalInstallmentsCount).toBe(3);
    expect(row.complianceYTD).toBe(100);
    expect(matrix.totalCollectedYTD).toBe(1100000);

    expect(grid.totalPaid).toBe(1100000);
    expect(grid.sisaPinjaman).toBe(2200000);
    expect(grid.periods[0].status).toBe('PAID');
  });

  it('tetap membaca status Lunas dan nominal terbayar saat status lunas/is_paid atau hanya tercatat di loan_repayments', async () => {
    const loanObj = {
      id: 'loan-sync-2',
      loan_number: 'LOAN-SYNC-002',
      member_id: 'mem-sync-2',
      principal_amount: 3300000,
      amount: 3300000,
      tenor: 3,
      agreed_tenor_months: 3,
      monthly_target: 1100000,
      status: 'active',
      member: { id: 'mem-sync-2', nrp: '200099', nama: 'Anggota Sync', status: 'aktif', membership_status: 'ACTIVE' },
    };

    const schedules = [
      { id: 'sc-s-1', loan_id: 'loan-sync-2', period_number: 1, due_date: '2026-12-23', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-s-2', loan_id: 'loan-sync-2', period_number: 2, due_date: '2027-01-23', target_amount: 1100000, paid_amount: 0, status: 'lunas' },
      { id: 'sc-s-3', loan_id: 'loan-sync-2', period_number: 3, due_date: '2027-02-23', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
    ];

    const repayments = [
      { id: 'rep-s-1', loan_id: 'loan-sync-2', schedule_id: 'sc-s-1', amount_paid: 1100000, payment_date: '2026-11-23T01:00:00Z', payment_method: 'transfer' },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans: [loanObj], schedules, repayments })
    );

    const matrix = await getLoanMatrix(2026);
    const row = matrix.members[0];
    expect(row.months[12].status).toBe('PAID');
    expect(row.months[12].paidAmount).toBe(1100000);
    expect(row.months[12].remainingBalance).toBe(2200000);
    expect(row.remainingPrincipalAllTime).toBe(1100000);
    expect(row.totalPaidAllTime).toBe(2200000);
    expect(row.paidInstallmentsCount).toBe(2);
    expect(row.totalInstallmentsCount).toBe(3);
  });

  it('mengalokasikan loan_repayments tanpa schedule_id secara FIFO ke jadwal 2026-12-22 untuk Anggota Tes 2 dan anggota tes 1 tanpa double-counting', async () => {
    const loanTes2 = {
      id: 'loan-tes-2',
      loan_number: 'LOAN-1795334228834',
      member_id: 'mem-tes-2',
      principal_amount: 3300000,
      amount: 3300000,
      tenor: 3,
      agreed_tenor_months: 3,
      monthly_target: 1100000,
      status: 'active',
      member: { id: 'mem-tes-2', nrp: '200002', nama: 'Anggota Tes 2', status: 'aktif', membership_status: 'ACTIVE' },
    };
    const loanTes1 = {
      id: 'loan-tes-1',
      loan_number: 'LOAN-1795333396946',
      member_id: 'mem-tes-1',
      principal_amount: 2200000,
      amount: 2200000,
      tenor: 11,
      agreed_tenor_months: 11,
      monthly_target: 200000,
      status: 'active',
      member: { id: 'mem-tes-1', nrp: '200001', nama: 'anggota tes 1', status: 'aktif', membership_status: 'ACTIVE' },
    };

    const schedules = [
      { id: 'sc-t2-1', loan_id: 'loan-tes-2', period_number: 1, due_date: '2026-12-22', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-t2-2', loan_id: 'loan-tes-2', period_number: 2, due_date: '2027-01-22', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-t2-3', loan_id: 'loan-tes-2', period_number: 3, due_date: '2027-02-22', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-t1-1', loan_id: 'loan-tes-1', period_number: 1, due_date: '2026-12-22', target_amount: 200000, paid_amount: 0, status: 'unpaid' },
      ...Array.from({ length: 10 }, (_, idx) => ({
        id: `sc-t1-${idx + 2}`,
        loan_id: 'loan-tes-1',
        period_number: idx + 2,
        due_date: `2027-${String(idx + 1).padStart(2, '0')}-22`,
        target_amount: 200000,
        paid_amount: 0,
        status: 'unpaid',
      })),
    ];

    const repayments = [
      { id: 'rep-t2-unlinked', loan_id: 'loan-tes-2', schedule_id: null, amount_paid: 1100000, payment_date: '2026-11-23T01:00:00Z', payment_method: 'transfer' },
      { id: 'rep-t1-unlinked', loan_id: 'loan-tes-1', schedule_id: null, amount_paid: 200000, payment_date: '2026-11-23T01:00:00Z', payment_method: 'transfer' },
    ];

    vi.mocked(apiFetch)
      .mockResolvedValueOnce(buildMatrixPayload({ year: 2026, loans: [loanTes2, loanTes1], schedules, repayments }))
      .mockResolvedValueOnce({
        loan: loanTes2,
        schedules: schedules.filter((s) => s.loan_id === 'loan-tes-2'),
        repayments: repayments.filter((r) => r.loan_id === 'loan-tes-2'),
      });

    const matrix = await getLoanMatrix(2026);
    expect(matrix.totalCollectedYTD).toBe(1300000);
    expect(matrix.complianceYTD).toBe(100);

    const row2 = matrix.members.find((m) => m.loanNumber === 'LOAN-1795334228834')!;
    expect(row2.months[12].status).toBe('PAID');
    expect(row2.months[12].paidAmount).toBe(1100000);
    expect(row2.paidInstallmentsCount).toBe(1);
    expect(row2.totalInstallmentsCount).toBe(3);
    expect(row2.complianceYTD).toBe(100);
    expect(row2.totalPaidAllTime).toBe(1100000);

    const row1 = matrix.members.find((m) => m.loanNumber === 'LOAN-1795333396946')!;
    expect(row1.months[12].status).toBe('PAID');
    expect(row1.months[12].paidAmount).toBe(200000);
    expect(row1.paidInstallmentsCount).toBe(1);
    expect(row1.totalInstallmentsCount).toBe(11);
    expect(row1.complianceYTD).toBe(100);
    expect(row1.totalPaidAllTime).toBe(200000);

    const grid2 = await getLoanInteractiveGrid('loan-tes-2');
    expect(grid2.totalPaid).toBe(1100000);
    expect(grid2.periods[0].status).toBe('PAID');
    expect(grid2.periods[0].paidAmount).toBe(1100000);
    expect(grid2.periods[1].status).toBe('PROJECTED');
  });

  it('tidak melakukan double-counting ketika schedule_id sudah terisi di loan_repayments', async () => {
    const loanObj = {
      id: 'loan-no-dbl',
      loan_number: 'LOAN-NO-DBL',
      member_id: 'mem-no-dbl',
      principal_amount: 3300000,
      amount: 3300000,
      tenor: 3,
      agreed_tenor_months: 3,
      monthly_target: 1100000,
      status: 'active',
      member: { id: 'mem-no-dbl', nrp: '200088', nama: 'Anggota No Double', status: 'aktif', membership_status: 'ACTIVE' },
    };

    const schedules = [
      { id: 'sc-nd-1', loan_id: 'loan-no-dbl', period_number: 1, due_date: '2026-12-22', target_amount: 1100000, paid_amount: 1100000, status: 'paid' },
      { id: 'sc-nd-2', loan_id: 'loan-no-dbl', period_number: 2, due_date: '2027-01-22', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
      { id: 'sc-nd-3', loan_id: 'loan-no-dbl', period_number: 3, due_date: '2027-02-22', target_amount: 1100000, paid_amount: 0, status: 'unpaid' },
    ];

    const repayments = [
      { id: 'rep-nd-1', loan_id: 'loan-no-dbl', schedule_id: 'sc-nd-1', amount_paid: 1100000, payment_date: '2026-11-23T01:00:00Z', payment_method: 'transfer' },
    ];

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({ year: 2026, loans: [loanObj], schedules, repayments })
    );

    const matrix = await getLoanMatrix(2026);
    const row = matrix.members[0];
    expect(row.totalPaidAllTime).toBe(1100000);
    expect(row.paidInstallmentsCount).toBe(1);
    expect(row.months[12].paidAmount).toBe(1100000);
  });

  it('excludes paid_off / zero-remaining old loan from default getLoanMatrix while keeping new top-up loan with topupSettlementAmount', async () => {
    const oldSettledLoan = {
      id: 'loan-old-settled',
      loan_number: 'LOAN-1795333396946',
      member_id: 'mem-tes-1',
      principal_amount: 2200000,
      amount: 2200000,
      tenor: 11,
      agreed_tenor_months: 11,
      monthly_target: 200000,
      sisa_pinjaman: 0,
      status: 'paid_off',
      notes: '[LUNAS KOMPENSASI]',
      member: { id: 'mem-tes-1', nrp: '100001', nama: 'anggota tes 1', status: 'aktif', membership_status: 'ACTIVE' },
    };

    const newTopupLoan = {
      id: 'loan-new-topup',
      loan_number: 'LOAN-1795422216507',
      member_id: 'mem-tes-1',
      principal_amount: 5000000,
      amount: 5000000,
      tenor: 10,
      agreed_tenor_months: 10,
      monthly_target: 500000,
      sisa_pinjaman: 5000000,
      topup_settlement_amount: 2000000,
      refinanced_loan_id: 'loan-old-settled',
      status: 'active',
      notes: '[KOMPENSASI PELUNASAN SEJENIS]',
      member: { id: 'mem-tes-1', nrp: '100001', nama: 'anggota tes 1', status: 'aktif', membership_status: 'ACTIVE' },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [oldSettledLoan, newTopupLoan],
        schedules: [
          { id: 'sc-old-1', loan_id: 'loan-old-settled', period_number: 1, due_date: '2026-12-15', target_amount: 200000, paid_amount: 200000, status: 'paid' },
          { id: 'sc-new-1', loan_id: 'loan-new-topup', period_number: 1, due_date: '2026-12-23', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
        ],
      })
    );

    const matrix = await getLoanMatrix(2026);
    expect(matrix.members).toHaveLength(1);
    expect(matrix.members[0].loanNumber).toBe('LOAN-1795422216507');
    expect(matrix.members[0].topupSettlementAmount).toBe(2000000);
    expect(matrix.members[0].notes).toBe('[KOMPENSASI PELUNASAN SEJENIS]');
  });

  it('includes mismarked paid_off/completed loan in getLoanMatrix when unpaid schedules or sisa_pinjaman > 0 exist and auto-corrects to active', async () => {
    const mismarkedActiveLoan = {
      id: 'loan-yuswan-mismarked',
      loan_number: 'SALDO-AWAL-83010313',
      member_id: 'mem-yuswan',
      principal_amount: 64750000,
      amount: 64750000,
      tenor: 74,
      agreed_tenor_months: 74,
      monthly_target: 875000,
      sisa_pinjaman: 55125000,
      status: 'paid_off',
      notes: 'Saldo Awal Pinjaman',
      member: {
        id: 'mem-yuswan',
        nrp: '83010313',
        nama: 'YUSWAN EFENDI',
        satker: 'NGAWI',
        nomor_referensi: 'REF-83010313',
        status: 'aktif',
        membership_status: 'ACTIVE',
      },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [mismarkedActiveLoan],
        schedules: [
          { id: 'sc-y-1', loan_id: 'loan-yuswan-mismarked', period_number: 1, due_date: '2026-01-01', target_amount: 875000, paid_amount: 875000, status: 'paid' },
          { id: 'sc-y-2', loan_id: 'loan-yuswan-mismarked', period_number: 12, due_date: '2026-12-01', target_amount: 875000, paid_amount: 0, status: 'unpaid' },
        ],
      })
    );

    const matrix = await getLoanMatrix(2026);
    expect(matrix.members).toHaveLength(1);
    expect(matrix.members[0].nrp).toBe('83010313');
    expect(matrix.members[0].nama).toBe('YUSWAN EFENDI');
    expect(matrix.members[0].satker).toBe('NGAWI');
    expect(matrix.members[0].nomor_referensi).toBe('REF-83010313');
    expect(matrix.members[0].isLoanActive).toBe(true);
    expect(matrix.members[0].status).toBe('active');
  });
});

describe('loanMatrixService - Engine 1 Fast Path, Virtual Schedule, Batch FIFO & Cancel Pembayaran', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
    await masterSyncCache.clearAllMasterSyncCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses getSyncedActiveLoans + generateVirtualLoanSchedule fast path for 200-month and parallel loans without calling /api/loans/matrix', async () => {
    const syncSpy = vi.spyOn(loanService, 'getSyncedActiveLoans').mockResolvedValueOnce([
      {
        id: 'loan-e1-200',
        loan_number: 'LN-200M-01',
        member_id: 'mem-1',
        principal_amount: 20000000,
        amount: 20000000,
        tenor: 200,
        agreed_tenor_months: 200,
        first_due_period: '2026-01',
        monthly_installment: 100000,
        last_installment_amount: 100000,
        monthly_target: 100000,
        paid_terms_count: 2,
        paid_principal: 200000,
        remaining_principal: 19800000,
        sisa_pinjaman: 19800000,
        next_unpaid_period: '2026-03',
        status: 'active',
        disbursed_at: '2025-12-15',
        created_at: '2025-12-15',
        notes: 'Pinjaman Jangka Panjang 200 Bulan',
        loan_type_id: 'lt-reg',
        loan_type_code: 'REGULER',
        loan_type_name: 'Pinjaman Reguler',
        payment_history_json: JSON.stringify([
          {
            ref: 'B1-JAN',
            date: '2026-01-25',
            period: '2026-01',
            kind: 'REGULAR',
            from_term: 1,
            to_term: 2,
            amount: 200000,
          },
        ]),
        anggota: {
          id: 'mem-1',
          nrp: '87010001',
          nama: 'Serma Teguh',
          satker: 'POLRES',
          membership_status: 'ACTIVE',
        },
        loan_types: { id: 'lt-reg', code: 'REGULER', name: 'Pinjaman Reguler' },
      } as any,
      {
        id: 'loan-e1-khs',
        loan_number: 'LN-KHS-02',
        member_id: 'mem-1',
        principal_amount: 6000000,
        amount: 6000000,
        tenor: 6,
        agreed_tenor_months: 6,
        first_due_period: '2026-05',
        monthly_installment: 1000000,
        last_installment_amount: 1000000,
        monthly_target: 1000000,
        paid_terms_count: 1,
        paid_principal: 1000000,
        remaining_principal: 5000000,
        sisa_pinjaman: 5000000,
        next_unpaid_period: '2026-06',
        status: 'active',
        disbursed_at: '2026-04-10',
        created_at: '2026-04-10',
        notes: 'Pinjaman Khusus Paralel',
        loan_type_id: 'lt-khs',
        loan_type_code: 'KHUSUS',
        loan_type_name: 'Pinjaman Khusus',
        payment_history_json: JSON.stringify([
          {
            ref: 'KHS-MAY',
            date: '2026-05-25',
            period: '2026-05',
            kind: 'REGULAR',
            from_term: 1,
            to_term: 1,
            amount: 1000000,
          },
        ]),
        anggota: {
          id: 'mem-1',
          nrp: '87010001',
          nama: 'Serma Teguh',
          satker: 'POLRES',
          membership_status: 'ACTIVE',
        },
        loan_types: { id: 'lt-khs', code: 'KHUSUS', name: 'Pinjaman Khusus' },
      } as any,
    ]);

    const matrix = await getLoanMatrix(2026);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(matrix.members).toHaveLength(2);

    const row200 = matrix.members.find((m) => m.loanId === 'loan-e1-200')!;
    expect(row200.totalInstallmentsCount).toBe(200);
    expect(row200.paidInstallmentsCount).toBe(2);
    expect(row200.remainingPrincipalAllTime).toBe(19800000);
    expect(row200.months[1].status).toBe('PAID');
    expect(row200.months[2].status).toBe('PAID');
    expect(row200.months[3].status).toBe('UNPAID');
    expect(row200.months[7].status).toBe('PROJECTED');

    const rowKhs = matrix.members.find((m) => m.loanId === 'loan-e1-khs')!;
    expect(rowKhs.loanTypeName).toBe('Pinjaman Khusus');
    expect(rowKhs.totalLoans).toBe(2);
    expect(rowKhs.months[5].status).toBe('PAID');
    expect(rowKhs.months[6].status).toBe('UNPAID');
  });

  it('falls back cleanly to GET /api/loans/matrix when getSyncedActiveLoans fails or returns empty', async () => {
    vi.spyOn(loanService, 'getSyncedActiveLoans').mockRejectedValueOnce(
      new Error('IDB unavailable')
    );
    vi.mocked(apiFetch).mockResolvedValueOnce(
      buildMatrixPayload({
        year: 2026,
        loans: [
          {
            id: 'loan-srv-1',
            loan_number: 'LN-SRV-01',
            principal_amount: 1200000,
            tenor: 12,
            monthly_target: 100000,
            status: 'active',
            member: { id: 'm-srv', nrp: '111222', nama: 'Server Fallback' },
          },
        ],
        schedules: [
          {
            id: 'virt:loan-srv-1:1',
            loan_id: 'loan-srv-1',
            period_number: 1,
            due_date: '2026-06-30',
            target_amount: 100000,
            paid_amount: 100000,
            status: 'paid',
          },
        ],
      })
    );

    const summary = await getLoanMatrix(2026);
    expect(apiFetch).toHaveBeenCalledWith('/api/loans/matrix?year=2026', { method: 'GET' });
    expect(summary.members).toHaveLength(1);
    expect(summary.members[0].loanId).toBe('loan-srv-1');
  });

  it('batchPayLoansFifo sends batch_fifo payload and invalidates active_loans cache', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      action: 'batch_fifo',
      totalLoans: 2,
      totalSuccess: 2,
      totalFailed: 0,
      totalInstallmentsPaid: 3,
      totalAmountCollected: 1500000,
      cutoffDate: '2026-06-30',
      auditMode: false,
      cashFlowRefs: ['CF-BATCH-1'],
      errors: [],
    });

    const result = await batchPayLoansFifo({
      loanIds: ['loan-1', 'loan-2'],
      year: 2026,
      month: 6,
      paymentMethod: 'POTONG_GAJI',
      batchRef: 'BATCH-202606',
      recordCashFlow: true,
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'batch_fifo',
        loan_ids: ['loan-1', 'loan-2'],
        year: 2026,
        month: 6,
        payment_method: 'POTONG_GAJI',
        batch_ref: 'BATCH-202606',
        record_cash_flow: true,
      }),
    });
    expect(result.totalInstallmentsPaid).toBe(3);
    expect(result.totalAmountCollected).toBe(1500000);
    expect(invalidateSpy).toHaveBeenCalledWith('active_loans');
  });

  it('cancel_pembayaran (toggleLoanSchedulePaid, cancelLoanSchedulePayment, batchCancelLoanPayments, uncheckAllLoanSchedules) uses cancel_pembayaran terminology only and invalidates active_loans', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ success: true }) // toggleLoanSchedulePaid(virt:loan-e1:2, false)
      .mockResolvedValueOnce({
        success: true,
        action: 'cancel_pembayaran',
        cancelledCount: 1,
        reversedAmount: 500000,
        totalCancelledAmount: 500000,
        auditMode: false,
      }) // cancelLoanSchedulePayment
      .mockResolvedValueOnce({
        success: true,
        action: 'cancel_pembayaran',
        cancelledCount: 2,
        reversedAmount: 1000000,
        totalCancelledAmount: 1000000,
        auditMode: true,
      }) // batchCancelLoanPayments
      .mockResolvedValueOnce({
        loan: {
          id: 'loan-virt-uncheck',
          principal_amount: 1000000,
          agreed_tenor_months: 2,
          first_due_period: '2026-01',
          status: 'active',
        },
        schedules: [
          {
            id: 'virt:loan-virt-uncheck:1',
            loan_id: 'loan-virt-uncheck',
            period_number: 1,
            paid_amount: 500000,
            status: 'paid',
          },
        ],
      }) // uncheckAllLoanSchedules detail
      .mockResolvedValueOnce({ success: true }); // uncheckAllLoanSchedules cancel_pembayaran

    await toggleLoanSchedulePaid('virt:loan-e1:2', false, {
      recordCashFlow: true,
      auditMode: false,
    });

    await cancelLoanSchedulePayment({
      scheduleId: 'virt:loan-e1:3',
      recordCashFlow: true,
    });

    await batchCancelLoanPayments({
      items: [
        { loanId: 'loan-e1', termNumber: 1 },
        { loanId: 'loan-e2', termNumber: 2 },
      ],
      auditMode: true,
      recordCashFlow: false,
    });

    await uncheckAllLoanSchedules('loan-virt-uncheck');

    const postBodies = vi
      .mocked(apiFetch)
      .mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body ?? '{}')));

    expect(postBodies).toHaveLength(4);
    expect(postBodies[0]).toMatchObject({
      action: 'cancel_pembayaran',
      schedule_id: 'virt:loan-e1:2',
      loan_id: 'loan-e1',
      term_number: 2,
      record_cash_flow: true,
      audit_mode: false,
    });
    expect(postBodies[1]).toMatchObject({
      action: 'cancel_pembayaran',
      schedule_id: 'virt:loan-e1:3',
      loan_id: 'loan-e1',
      term_number: 3,
      record_cash_flow: true,
    });
    expect(postBodies[2]).toMatchObject({
      action: 'cancel_pembayaran',
      items: [
        { loan_id: 'loan-e1', term_number: 1 },
        { loan_id: 'loan-e2', term_number: 2 },
      ],
      audit_mode: true,
      record_cash_flow: false,
    });
    expect(postBodies[3]).toMatchObject({
      action: 'cancel_pembayaran',
      schedule_id: 'virt:loan-virt-uncheck:1',
      loan_id: 'loan-virt-uncheck',
      term_number: 1,
    });
    for (const body of postBodies) {
      expect(JSON.stringify(body)).not.toMatch(/gagal\s*debet/i);
    }
    expect(invalidateSpy).toHaveBeenCalledTimes(4);
    expect(invalidateSpy).toHaveBeenCalledWith('active_loans');
  });
});
