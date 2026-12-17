import { describe, it, expect } from 'vitest';
import {
  getTodayWib,
  getCurrentPeriodWib,
  getCurrentYearWib,
  isProductCritical,
  computeCriticalStockDelta,
  buildPosSaleMetricUpdate,
  buildCriticalStockDeltaUpdate,
  buildParkedNotesDeltaUpdate,
  buildSavingsMetricDeltaUpdate,
  buildLoanMetricDeltaUpdate,
  buildMemberCountDeltaUpdate,
  computeSavingsMetricDelta,
  computeLoanMetricDelta,
  isWajibPaidInPeriodFromSummary,
  recalculateDashboardMetrics,
  safeRecalculateDashboardMetrics,
  formatDashboardSummaryResponse,
  type DashboardMetricsRow,
  type LoanMetricSnapshotInput,
} from '../functions/lib/dashboardMetrics';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

function createMockDb(options?: {
  firstResolver?: (sql: string, bindings: unknown[]) => unknown;
  allResolver?: (sql: string, bindings: unknown[]) => unknown[];
  throwOnPrepare?: boolean;
}) {
  const queries: RecordedQuery[] = [];
  const runCalls: RecordedQuery[] = [];

  const db = {
    prepare(sql: string) {
      if (options?.throwOnPrepare) {
        throw new Error('Simulated D1 failure');
      }

      const entry: RecordedQuery = { sql, bindings: [] };
      queries.push(entry);

      const stmt = {
        bind(...args: unknown[]) {
          entry.bindings = args;
          return stmt;
        },
        async first<T = unknown>(): Promise<T | null> {
          if (options?.firstResolver) {
            return options.firstResolver(sql, entry.bindings) as T | null;
          }
          return null;
        },
        async run() {
          runCalls.push({ sql, bindings: [...entry.bindings] });
          return { success: true, meta: { changes: 1 } };
        },
        async all<T = unknown>() {
          const results = options?.allResolver
            ? options.allResolver(sql, entry.bindings)
            : [];
          return { results: results as T[], success: true };
        },
      };

      return stmt;
    },
  };

  return {
    db: db as unknown as Parameters<typeof recalculateDashboardMetrics>[0],
    queries,
    runCalls,
  };
}

describe('functions/lib/dashboardMetrics helpers', () => {
  describe('WIB date helpers', () => {
    it('mengonversi batas UTC malam menjadi tanggal WIB (UTC+7) yang akurat', () => {
      // 2026-12-10T18:00:00Z = 2026-12-11 01:00:00 WIB
      const lateUtc = new Date('2026-12-10T18:00:00.000Z');
      expect(getTodayWib(lateUtc)).toBe('2026-12-11');
      expect(getCurrentPeriodWib(lateUtc)).toBe('2026-12');
      expect(getCurrentYearWib(lateUtc)).toBe(2026);

      // 2026-12-10T16:59:59Z = 2026-12-10 23:59:59 WIB
      const beforeMidnightWib = new Date('2026-12-10T16:59:59.000Z');
      expect(getTodayWib(beforeMidnightWib)).toBe('2026-12-10');

      // Pergantian tahun di WIB: 2026-12-31T17:00:00Z = 2027-01-01 00:00:00 WIB
      const newYearWib = new Date('2026-12-31T17:00:00.000Z');
      expect(getTodayWib(newYearWib)).toBe('2027-01-01');
      expect(getCurrentPeriodWib(newYearWib)).toBe('2027-01');
      expect(getCurrentYearWib(newYearWib)).toBe(2027);
    });
  });

  describe('isProductCritical & computeCriticalStockDelta', () => {
    it('mengabaikan produk non-aktif (is_active = 0) meskipun stok 0', () => {
      expect(isProductCritical(0, 0, 5)).toBe(false);
      expect(isProductCritical(false, 0, 10)).toBe(false);
    });

    it('menghormati min_stock_alert = 0 dan fallback 5 saat null/undefined', () => {
      expect(isProductCritical(1, 0, 0)).toBe(true);
      expect(isProductCritical(1, 1, 0)).toBe(false);

      expect(isProductCritical(1, 5, null)).toBe(true);
      expect(isProductCritical(1, 6, null)).toBe(false);
      expect(isProductCritical(1, 5, undefined)).toBe(true);
    });

    it('menghitung delta stok kritis secara akurat saat transisi status atau stok', () => {
      // Normal -> Kritis (+1)
      expect(
        computeCriticalStockDelta(
          { isActive: 1, stock: 10, minStockAlert: 5 },
          { isActive: 1, stock: 4, minStockAlert: 5 }
        )
      ).toBe(1);

      // Kritis -> Normal (-1)
      expect(
        computeCriticalStockDelta(
          { isActive: 1, stock: 3, minStockAlert: 5 },
          { isActive: 1, stock: 8, minStockAlert: 5 }
        )
      ).toBe(-1);

      // Kritis -> Non-aktif (-1)
      expect(
        computeCriticalStockDelta(
          { isActive: 1, stock: 2, minStockAlert: 5 },
          { isActive: 0, stock: 2, minStockAlert: 5 }
        )
      ).toBe(-1);

      // Kritis -> Tetap Kritis (0)
      expect(
        computeCriticalStockDelta(
          { isActive: 1, stock: 2, minStockAlert: 5 },
          { isActive: 1, stock: 0, minStockAlert: 5 }
        )
      ).toBe(0);
    });
  });

  describe('zero-scan incremental SQL builders', () => {
    it('buildPosSaleMetricUpdate menggunakan CASE rollover, MAX(0, ...), tanpa INSERT OR REPLACE, dan delta 0 saat backdated', () => {
      const { db, queries } = createMockDb();

      buildPosSaleMetricUpdate(db, {
        saleTotal: 150000,
        txDateWib: '2026-12-11',
        todayWib: '2026-12-11',
        criticalStockDelta: 2,
        savingsBelanjaDelta: -50000,
        nowIso: '2026-12-11T02:00:00.000Z',
      });

      expect(queries).toHaveLength(1);
      const sameDayQuery = queries[0];
      expect(sameDayQuery.sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
      expect(sameDayQuery.sql).toContain('today_date = ?');
      expect(sameDayQuery.sql).toContain('MAX(0, today_pos_revenue + ?)');
      expect(sameDayQuery.sql).toContain('MAX(0, critical_stock_count + ?)');
      expect(sameDayQuery.sql).toContain('MAX(0, savings_belanja_total + ?)');
      expect(sameDayQuery.bindings).toEqual([
        '2026-12-11',
        150000,
        150000,
        '2026-12-11',
        2,
        -50000,
        '2026-12-11T02:00:00.000Z',
      ]);

      // Transaksi backdated: revenue delta hari ini harus 0
      buildPosSaleMetricUpdate(db, {
        saleTotal: 250000,
        txDateWib: '2026-12-10',
        todayWib: '2026-12-11',
        criticalStockDelta: 0,
        savingsBelanjaDelta: 0,
        nowIso: '2026-12-11T02:05:00.000Z',
      });

      expect(queries[1].bindings[1]).toBe(0);
      expect(queries[1].bindings[2]).toBe(0);
    });

    it('buildCriticalStockDeltaUpdate & buildParkedNotesDeltaUpdate menjaga nilai >= 0 tanpa INSERT OR REPLACE', () => {
      const { db, queries } = createMockDb();

      buildCriticalStockDeltaUpdate(db, -3, '2026-12-11T02:00:00.000Z');
      expect(queries[0].sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
      expect(queries[0].sql).toContain('MAX(0, critical_stock_count + ?)');
      expect(queries[0].bindings).toEqual([-3, '2026-12-11T02:00:00.000Z']);

      buildParkedNotesDeltaUpdate(db, {
        parkedDelta: -1,
        criticalStockDelta: -2,
        nowIso: '2026-12-11T02:10:00.000Z',
      });
      expect(queries[1].sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
      expect(queries[1].sql).toContain('MAX(0, parked_notes_count + ?)');
      expect(queries[1].sql).toContain('MAX(0, critical_stock_count + ?)');
      expect(queries[1].bindings).toEqual([-1, -2, '2026-12-11T02:10:00.000Z']);
    });

    it('buildSavingsMetricDeltaUpdate, buildLoanMetricDeltaUpdate, dan buildMemberCountDeltaUpdate menjaga CASE period/year dan MAX(0, ...)', () => {
      const { db, queries } = createMockDb();

      buildSavingsMetricDeltaUpdate(db, {
        pokokDelta: 100000,
        wajibDelta: 50000,
        belanjaDelta: -25000,
        lebaranDelta: 75000,
        wajibPaidDelta: 1,
        wajibUnpaidDelta: -1,
        periodWib: '2026-12',
        nowIso: '2026-12-17T08:00:00.000Z',
      });
      expect(queries[0].sql).toContain('savings_pokok_total = MAX(0, savings_pokok_total + ?)');
      expect(queries[0].sql).toContain('WHEN current_period = ? THEN MAX(0, wajib_paid_count + ?)');
      expect(queries[0].bindings).toEqual([
        100000,
        50000,
        -25000,
        75000,
        '2026-12',
        1,
        '2026-12',
        -1,
        '2026-12-17T08:00:00.000Z',
      ]);

      buildLoanMetricDeltaUpdate(db, {
        activeLoansCountDelta: -1,
        activeLoansBalanceDelta: -1000000,
        paidOffLoansYearCountDelta: 1,
        installmentPaidDelta: 0,
        installmentUnpaidDelta: -1,
        periodWib: '2026-12',
        yearWib: 2026,
        nowIso: '2026-12-17T08:05:00.000Z',
      });
      expect(queries[1].sql).toContain('WHEN current_year = ? THEN MAX(0, paid_off_loans_year_count + ?)');
      expect(queries[1].sql).toContain('WHEN current_period = ? THEN MAX(0, installment_paid_count + ?)');
      expect(queries[1].bindings).toEqual([
        -1,
        -1000000,
        2026,
        1,
        '2026-12',
        0,
        '2026-12',
        -1,
        '2026-12-17T08:05:00.000Z',
      ]);

      buildMemberCountDeltaUpdate(db, {
        wajibUnpaidDelta: 1,
        periodWib: '2026-12',
        nowIso: '2026-12-17T08:10:00.000Z',
      });
      expect(queries[2].sql).toContain('WHEN current_period = ? THEN MAX(0, wajib_unpaid_count + ?)');
      expect(queries[2].bindings).toEqual(['2026-12', 1, '2026-12-17T08:10:00.000Z']);
    });

    it('paritas inkremental: serangkaian mutasi simpanan, pinjaman, dan anggota menghasilkan metrik identik (selisih Rp 0) dengan recalculateDashboardMetrics', async () => {
      const now = new Date();
      const todayWib = getTodayWib(now);
      const currentPeriodWib = getCurrentPeriodWib(now);
      const currentYearWib = getCurrentYearWib(now);

      // Initial state: 2 active members, 1 wajib account unpaid, 1 active loan unpaid in currentPeriodWib
      let activeMembersCount = 2;
      const deposits = [
        {
          id: 'md-w-1',
          member_id: 'm1',
          md_deposit_type_code: 'WAJIB',
          dt_code: 'WAJIB',
          dt_name: 'Simpanan Wajib',
          balance: 500000,
          total_in_all_time: 500000,
          last_paid_period: '2026-01',
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
        },
      ];
      const activeLoans: LoanMetricSnapshotInput[] = [
        {
          id: 'loan-1',
          loan_number: 'LN-001',
          member_id: 'm1',
          loan_type_id: 'lt-1',
          loan_type_code: 'REGULER',
          lt_code: 'REGULER',
          principal_amount: 2000000,
          amount: 2000000,
          tenor: 2,
          agreed_tenor_months: 2,
          monthly_target: 1000000,
          planned_installment_amount: 1000000,
          monthly_installment: 1000000,
          last_installment_amount: 1000000,
          first_due_period: currentPeriodWib,
          paid_terms_count: 0,
          paid_principal: 0,
          remaining_principal: 2000000,
          sisa_pinjaman: 2000000,
          status: 'active',
          member_status: 'aktif',
          member_membership_status: 'ACTIVE',
          payment_history_json: '[]',
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          closed_at: null,
          updated_at: null,
          disbursed_at: `${currentPeriodWib}-01`,
          approved_at: `${currentPeriodWib}-01`,
          created_at: `${currentPeriodWib}-01`,
        },
      ];
      const paidOffLoans: Array<{
        id: string;
        closed_at: string | null;
        payment_history_json: string | null;
        updated_at: string | null;
        disbursed_at: string | null;
        approved_at: string | null;
        created_at: string | null;
      }> = [];

      const runRecalc = async () => {
        const { db } = createMockDb({
          firstResolver: (sql) => {
            if (sql.includes('FROM anggota')) return { cnt: activeMembersCount };
            if (sql.includes('FROM sales')) return { total_today: 0 };
            if (sql.includes('FROM products')) return { cnt: 0 };
            if (sql.includes('FROM parked_notes')) return { cnt: 0 };
            return null;
          },
          allResolver: (sql) => {
            if (sql.includes('FROM member_deposits md')) return deposits;
            if (sql.includes('FROM loans l')) return activeLoans;
            if (sql.includes("IN ('completed', 'COMPLETED'")) return paidOffLoans;
            return [];
          },
        });
        return recalculateDashboardMetrics(db);
      };

      const inc = await runRecalc();

      // Mutation 1: Member m1 pays Simpanan Wajib +100,000 for currentPeriodWib
      const prevDep = { ...deposits[0] };
      deposits[0].balance = 600000;
      deposits[0].last_paid_period = currentPeriodWib;
      deposits[0].monthly_summary_json = JSON.stringify({
        [currentPeriodWib]: { in: 100000, out: 0, end_bal: 600000, paid: true },
      });
      const savDelta = computeSavingsMetricDelta({
        bucket: 'WAJIB',
        prevBalance: prevDep.balance,
        nextBalance: deposits[0].balance,
        prevWajibPaidInPeriod: isWajibPaidInPeriodFromSummary(
          prevDep.monthly_summary_json,
          prevDep.last_paid_period,
          currentPeriodWib
        ),
        nextWajibPaidInPeriod: isWajibPaidInPeriodFromSummary(
          deposits[0].monthly_summary_json,
          deposits[0].last_paid_period,
          currentPeriodWib
        ),
        isMemberActive: true,
        periodWib: currentPeriodWib,
      });
      inc.savings_wajib_total += savDelta.wajibDelta ?? 0;
      inc.wajib_paid_count += savDelta.wajibPaidDelta ?? 0;
      inc.wajib_unpaid_count += savDelta.wajibUnpaidDelta ?? 0;

      // Mutation 2: Member m1 pays installment #1 (1,000,000) -> still active, current period becomes paid
      const prevLoan1 = { ...activeLoans[0] };
      const nextLoan1: LoanMetricSnapshotInput = {
        ...activeLoans[0],
        paid_terms_count: 1,
        paid_principal: 1000000,
        remaining_principal: 1000000,
        sisa_pinjaman: 1000000,
        payment_history_json: JSON.stringify([
          {
            ref: 'PAY-1',
            date: todayWib,
            period: currentPeriodWib,
            kind: 'REGULAR',
            from_term: 1,
            to_term: 1,
            amount: 1000000,
          },
        ]),
      };
      activeLoans[0] = nextLoan1;
      const loanDelta1 = computeLoanMetricDelta(prevLoan1, nextLoan1, {
        todayWib,
        currentPeriodWib,
        currentYearWib,
      });
      inc.active_loans_count += loanDelta1.activeLoansCountDelta ?? 0;
      inc.active_loans_balance += loanDelta1.activeLoansBalanceDelta ?? 0;
      inc.paid_off_loans_year_count += loanDelta1.paidOffLoansYearCountDelta ?? 0;
      inc.installment_paid_count += loanDelta1.installmentPaidDelta ?? 0;
      inc.installment_unpaid_count += loanDelta1.installmentUnpaidDelta ?? 0;

      // Mutation 3: Member m1 pays off remaining 1,000,000 -> status becomes 'paid'
      const prevLoan2 = { ...activeLoans[0] };
      const paidLoan: LoanMetricSnapshotInput = {
        ...prevLoan2,
        status: 'paid',
        paid_terms_count: 2,
        paid_principal: 2000000,
        remaining_principal: 0,
        sisa_pinjaman: 0,
        closed_at: todayWib,
      };
      activeLoans.length = 0;
      paidOffLoans.push({
        id: paidLoan.id,
        closed_at: paidLoan.closed_at ?? null,
        payment_history_json: paidLoan.payment_history_json ?? null,
        updated_at: null,
        disbursed_at: null,
        approved_at: null,
        created_at: null,
      });
      const loanDelta2 = computeLoanMetricDelta(prevLoan2, paidLoan, {
        todayWib,
        currentPeriodWib,
        currentYearWib,
      });
      inc.active_loans_count += loanDelta2.activeLoansCountDelta ?? 0;
      inc.active_loans_balance += loanDelta2.activeLoansBalanceDelta ?? 0;
      inc.paid_off_loans_year_count += loanDelta2.paidOffLoansYearCountDelta ?? 0;
      inc.installment_paid_count += loanDelta2.installmentPaidDelta ?? 0;
      inc.installment_unpaid_count += loanDelta2.installmentUnpaidDelta ?? 0;

      // Mutation 4: Add 1 new active member
      activeMembersCount += 1;
      inc.wajib_unpaid_count += 1;

      const recalced = await runRecalc();

      expect(inc.savings_wajib_total).toBe(recalced.savings_wajib_total);
      expect(inc.wajib_paid_count).toBe(recalced.wajib_paid_count);
      expect(inc.wajib_unpaid_count).toBe(recalced.wajib_unpaid_count);
      expect(inc.active_loans_count).toBe(recalced.active_loans_count);
      expect(inc.active_loans_balance).toBe(recalced.active_loans_balance);
      expect(inc.paid_off_loans_year_count).toBe(recalced.paid_off_loans_year_count);
      expect(inc.installment_paid_count).toBe(recalced.installment_paid_count);
      expect(inc.installment_unpaid_count).toBe(recalced.installment_unpaid_count);
    });
  });

  describe('recalculateDashboardMetrics & safeRecalculateDashboardMetrics', () => {
    it('menjalankan agregasi SQL dengan ON CONFLICT(id) DO UPDATE dan status lunas completed/paid_off/paid', async () => {
      const now = new Date();
      const currentPeriodWib = getCurrentPeriodWib(now);
      const currentYearWib = getCurrentYearWib(now);

      const paidActiveLoans = Array.from({ length: 10 }, (_, idx) => ({
        id: `loan-paid-cur-${idx + 1}`,
        loan_number: `LN-PAID-${idx + 1}`,
        member_id: `mem-p-${idx + 1}`,
        loan_type_id: 'lt-reg',
        loan_type_code: 'REGULER',
        principal_amount: 12000000,
        amount: 12000000,
        tenor: 12,
        agreed_tenor_months: 12,
        monthly_target: 1000000,
        planned_installment_amount: 1000000,
        monthly_installment: 1000000,
        last_installment_amount: 1000000,
        first_due_period: currentPeriodWib,
        paid_terms_count: 6,
        paid_principal: 6000000,
        remaining_principal: 6000000,
        sisa_pinjaman: 6000000,
        status: 'active',
        member_membership_status: 'ACTIVE',
        payment_history_json: JSON.stringify([
          {
            ref: `PAY-${idx + 1}`,
            date: `${currentPeriodWib}-10`,
            period: currentPeriodWib,
            kind: 'REGULAR',
            from_term: 1,
            to_term: 6,
            amount: 6000000,
          },
        ]),
        monthly_summary_json: '{}',
        yearly_summary_json: '{}',
      }));

      const unpaidActiveLoans = Array.from({ length: 4 }, (_, idx) => ({
        id: `loan-unpaid-cur-${idx + 1}`,
        loan_number: `LN-UNPAID-${idx + 1}`,
        member_id: `mem-u-${idx + 1}`,
        loan_type_id: 'lt-reg',
        loan_type_code: 'REGULER',
        principal_amount: 6000000,
        amount: 6000000,
        tenor: 12,
        agreed_tenor_months: 12,
        monthly_target: 500000,
        planned_installment_amount: 500000,
        monthly_installment: 500000,
        last_installment_amount: 500000,
        first_due_period: currentPeriodWib,
        paid_terms_count: 0,
        paid_principal: 0,
        remaining_principal: 6000000,
        sisa_pinjaman: 6000000,
        status: 'active',
        member_membership_status: 'ACTIVE',
        payment_history_json: '[]',
        monthly_summary_json: '{}',
        yearly_summary_json: '{}',
      }));

      const paidOffYearLoans = [
        ...Array.from({ length: 9 }, (_, idx) => ({
          id: `loan-closed-${idx + 1}`,
          closed_at: `${currentYearWib}-05-15`,
          payment_history_json: '[]',
          updated_at: null,
          disbursed_at: null,
          approved_at: null,
          created_at: null,
        })),
        {
          id: 'loan-closed-prev-year',
          closed_at: `${currentYearWib - 1}-12-20`,
          payment_history_json: '[]',
          updated_at: null,
          disbursed_at: null,
          approved_at: null,
          created_at: null,
        },
      ];

      const engine2DepositRows = [
        ...Array.from({ length: 112 }, (_, idx) => ({
          id: `md-wajib-${idx + 1}`,
          member_id: `mem-wajib-${idx + 1}`,
          md_deposit_type_code: 'WAJIB',
          dt_code: 'WAJIB',
          dt_name: 'Simpanan Wajib',
          balance: idx === 0 ? 1200000 : 800000, // 1,200,000 + 111 * 800,000 = 90,000,000
          total_in_all_time: idx === 0 ? 1200000 : 800000,
          last_paid_period: currentPeriodWib,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            [currentPeriodWib]: {
              in: 100000,
              out: 0,
              end_bal: idx === 0 ? 1200000 : 800000,
              paid: true,
            },
          }),
        })),
        {
          id: 'md-pokok-all',
          member_id: 'mem-wajib-1',
          md_deposit_type_code: 'POKOK',
          dt_code: 'POKOK',
          dt_name: 'Simpanan Pokok',
          balance: 15000000,
          total_in_all_time: 15000000,
          last_paid_period: currentPeriodWib,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            [currentPeriodWib]: { in: 15000000, out: 0, end_bal: 15000000, paid: true },
          }),
        },
        {
          id: 'md-belanja-all',
          member_id: 'mem-wajib-1',
          md_deposit_type_code: 'BELANJA',
          dt_code: 'BELANJA',
          dt_name: 'Simpanan Belanja',
          balance: 45000000,
          total_in_all_time: 45000000,
          last_paid_period: currentPeriodWib,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            [currentPeriodWib]: { in: 45000000, out: 0, end_bal: 45000000, paid: true },
          }),
        },
        {
          id: 'md-lebaran-all',
          member_id: 'mem-wajib-1',
          md_deposit_type_code: 'LEBARAN',
          dt_code: 'LEBARAN',
          dt_name: 'Simpanan Lebaran',
          balance: 25000000,
          total_in_all_time: 25000000,
          last_paid_period: currentPeriodWib,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            [currentPeriodWib]: { in: 25000000, out: 0, end_bal: 25000000, paid: true },
          }),
        },
      ];

      const { db, queries, runCalls } = createMockDb({
        firstResolver: (sql) => {
          if (sql.includes('FROM anggota')) {
            return { cnt: 150 };
          }
          if (sql.includes('FROM sales')) {
            return { total_today: 1750000 };
          }
          if (sql.includes('FROM products')) {
            return { cnt: 6 };
          }
          if (sql.includes('FROM parked_notes')) {
            return { cnt: 4 };
          }
          return null;
        },
        allResolver: (sql) => {
          if (sql.includes('FROM member_deposits md')) {
            return engine2DepositRows;
          }
          if (sql.includes('FROM loans l')) {
            return [...paidActiveLoans, ...unpaidActiveLoans];
          }
          if (sql.includes("IN ('completed', 'COMPLETED'")) {
            return paidOffYearLoans;
          }
          return [];
        },
      });

      const result = await recalculateDashboardMetrics(db);

      expect(result.id).toBe('default');
      expect(result.today_pos_revenue).toBe(1750000);
      expect(result.active_loans_count).toBe(14);
      expect(result.active_loans_balance).toBe(84000000);
      expect(result.paid_off_loans_year_count).toBe(9);
      expect(result.critical_stock_count).toBe(6);
      expect(result.parked_notes_count).toBe(4);
      expect(result.wajib_paid_count).toBe(112);
      expect(result.wajib_unpaid_count).toBe(38);
      expect(result.installment_paid_count).toBe(10);
      expect(result.installment_unpaid_count).toBe(4);
      expect(result.savings_pokok_total).toBe(15000000);
      expect(result.savings_wajib_total).toBe(90000000);
      expect(result.savings_belanja_total).toBe(45000000);
      expect(result.savings_lebaran_total).toBe(25000000);

      const paidOffQuery = queries.find((q) =>
        q.sql.includes("IN ('completed', 'COMPLETED'")
      );
      expect(paidOffQuery?.sql).toContain("IN ('completed', 'COMPLETED', 'paid_off', 'PAID_OFF', 'paid', 'PAID')");
      const salesQuery = queries.find((q) => q.sql.includes('FROM sales'));
      expect(salesQuery?.sql).toContain("WHERE sale_status = 'completed'");
      expect(salesQuery?.sql).toContain('AND transaction_date = ?');
      expect(salesQuery?.sql).not.toContain('LOWER(');
      expect(salesQuery?.bindings).toHaveLength(1);
      expect(queries.some((q) => q.sql.includes('loan_schedules'))).toBe(false);
      expect(queries.some((q) => q.sql.includes('deposit_transactions'))).toBe(false);

      expect(runCalls).toHaveLength(1);
      expect(runCalls[0].sql).toContain('ON CONFLICT(id) DO UPDATE SET');
      expect(runCalls[0].sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
    });

    it('safeRecalculateDashboardMetrics mengembalikan null tanpa melempar error saat D1 gagal', async () => {
      const { db } = createMockDb({ throwOnPrepare: true });
      const res = await safeRecalculateDashboardMetrics(db);
      expect(res).toBeNull();
    });
  });

  describe('formatDashboardSummaryResponse', () => {
    const baseRow: DashboardMetricsRow = {
      id: 'default',
      today_date: '2026-12-10',
      today_pos_revenue: 999000,
      active_loans_count: 10,
      active_loans_balance: 50000000,
      paid_off_loans_year_count: 3,
      critical_stock_count: 2,
      parked_notes_count: 7,
      current_period: '2026-12',
      current_year: 2026,
      wajib_paid_count: 80,
      wajib_unpaid_count: 20,
      installment_paid_count: 6,
      installment_unpaid_count: 4,
      savings_pokok_total: 10000000,
      savings_wajib_total: 50000000,
      savings_belanja_total: 20000000,
      savings_lebaran_total: 15000000,
      updated_at: '2026-12-10T10:00:00.000Z',
    };

    it('mereset today_pos_revenue menjadi 0 jika today_date pada baris singleton berbeda dengan hari ini WIB', () => {
      const nextDayWib = new Date('2026-12-11T01:00:00.000Z'); // 2026-12-11 08:00 WIB
      const formatted = formatDashboardSummaryResponse(baseRow, nextDayWib);

      expect(formatted.today_date).toBe('2026-12-11');
      expect(formatted.today_pos_revenue).toBe(0);
      expect(formatted.parked_notes_count).toBe(7);
      expect(formatted.savingsBreakdown).toEqual({
        totalAll: 95000000,
        pokok: 10000000,
        wajib: 50000000,
        belanja: 20000000,
        lebaran: 15000000,
      });
    });

    it('mempertahankan today_pos_revenue jika today_date sama dengan hari ini WIB', () => {
      const sameDayWib = new Date('2026-12-10T10:00:00.000Z'); // 2026-12-10 17:00 WIB
      const formatted = formatDashboardSummaryResponse(baseRow, sameDayWib);

      expect(formatted.today_date).toBe('2026-12-10');
      expect(formatted.today_pos_revenue).toBe(999000);
      expect(formatted.updatedAt).toBe('2026-12-10T10:00:00.000Z');
    });
  });
});
