import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../lib/apiClient';
import * as masterSyncCache from '../utils/masterSyncCache';
import { getNextCompactRegister } from '../utils/receiptGenerator';

interface MockTables {
  anggota: any[];
  deposit_types: any[];
  member_deposits: any[];
  deposit_transactions: any[];
  savings_rate_tiers: any[];
  loans: any[];
  loan_schedules: any[];
  loan_repayments: any[];
  flexible_credits: any[];
  cash_flow: any[];
  system_settings: any[];
  koperasi_profile: any[];
}

const insertedLog: { table: string; payload: any }[] = [];
const updatedLog: { table: string; payload: any; filters: Record<string, any> }[] = [];
const depositBatchCalls: any[] = [];
const loanRepaymentCalls: any[] = [];
const flexibleCreditInstallmentCalls: any[] = [];
const flexibleCreditCancelCalls: any[] = [];
let directCashFlowPostCount = 0;

let tables: MockTables;

function resetTables(overrides: Partial<MockTables> = {}) {
  insertedLog.length = 0;
  updatedLog.length = 0;
  depositBatchCalls.length = 0;
  loanRepaymentCalls.length = 0;
  flexibleCreditInstallmentCalls.length = 0;
  flexibleCreditCancelCalls.length = 0;
  directCashFlowPostCount = 0;
  tables = {
    anggota: [
      {
        id: 'mem-1',
        nama: 'Budi Santoso',
        nrp: '88010023',
        tanggal_lahir: '1985-05-20',
        created_at: '2026-11-05T08:00:00Z',
      },
    ],
    deposit_types: [
      { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 500000, is_active: true },
      { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 200000, is_active: true },
      { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', default_amount: 25000, is_active: true },
      { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 50000, is_active: true },
    ],
    member_deposits: [
      { id: 'md-pokok', member_id: 'mem-1', deposit_type_id: 'dt-pokok', balance: 200000 },
      { id: 'md-wajib', member_id: 'mem-1', deposit_type_id: 'dt-wajib', balance: 50000 },
      { id: 'md-belanja', member_id: 'mem-1', deposit_type_id: 'dt-belanja', balance: 25000 },
      { id: 'md-lebaran', member_id: 'mem-1', deposit_type_id: 'dt-lebaran', balance: 50000 },
    ],
    deposit_transactions: [
      {
        id: 'tx-pokok-init',
        member_deposit_id: 'md-pokok',
        transaction_type: 'deposit',
        amount: 200000,
        for_month: null,
        for_year: null,
        description: 'Saldo Awal Simpanan (Aktif sejak 2026-10-01)',
      },
      {
        id: 'tx-wajib-okt-partial',
        member_deposit_id: 'md-wajib',
        transaction_type: 'deposit',
        amount: 50000,
        for_month: 10,
        for_year: 2026,
        description: 'Setoran Simpanan Wajib (Okt 2026)',
      },
      {
        id: 'tx-belanja-okt',
        member_deposit_id: 'md-belanja',
        transaction_type: 'deposit',
        amount: 25000,
        for_month: 10,
        for_year: 2026,
        description: 'Setoran Simpanan Belanja (Okt 2026)',
      },
      {
        id: 'tx-lebaran-okt',
        member_deposit_id: 'md-lebaran',
        transaction_type: 'deposit',
        amount: 50000,
        for_month: 10,
        for_year: 2026,
        description: 'Setoran Simpanan Lebaran (Okt 2026)',
      },
    ],
    savings_rate_tiers: [
      {
        id: 'tier-wajib',
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 11,
        end_year: null,
        end_month: null,
        monthly_rate: 200000,
      },
      {
        id: 'tier-belanja',
        deposit_type_code: 'BELANJA',
        start_year: 2020,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 25000,
      },
      {
        id: 'tier-lebaran',
        deposit_type_code: 'LEBARAN',
        start_year: 2020,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 50000,
      },
    ],
    loans: [
      {
        id: 'loan-1',
        member_id: 'mem-1',
        loan_type_name: 'Pinjaman Reguler',
        status: 'active',
        tenor: 6,
        sisa_pinjaman: 3000000,
      },
    ],
    loan_schedules: [
      {
        id: 'sched-sep-precutoff',
        loan_id: 'loan-1',
        period_number: 1,
        due_date: '2026-09-15',
        total_amount: 1000000,
        paid_amount: 0,
        status: 'unpaid',
      },
      {
        id: 'sched-okt',
        loan_id: 'loan-1',
        period_number: 2,
        due_date: '2026-10-15',
        total_amount: 1000000,
        paid_amount: 0,
        status: 'unpaid',
      },
      {
        id: 'sched-nov',
        loan_id: 'loan-1',
        period_number: 3,
        due_date: '2026-11-15',
        total_amount: 1000000,
        paid_amount: 200000,
        status: 'partial',
      },
      {
        id: 'sched-des-future',
        loan_id: 'loan-1',
        period_number: 4,
        due_date: '2026-12-15',
        total_amount: 1000000,
        paid_amount: 0,
        status: 'unpaid',
      },
    ],
    loan_repayments: [],
    flexible_credits: [],
    cash_flow: [],
    system_settings: [
      { setting_key: 'initial_savings_effective_date', setting_value: '2026-10-01' },
      { setting_key: 'initial_loans_effective_date', setting_value: '2026-10-01' },
    ],
    koperasi_profile: [
      {
        id: 1,
        nama_koperasi: 'PRIMKOPPOL RESOR KUPANG',
        alamat: 'Jl. Bhayangkara No. 1 Kupang',
        telepon: '0380-123456',
        terminal_name: 'KASIR-01',
        footer_notes: 'Terima kasih atas partisipasi Anda',
      },
    ],
    ...overrides,
  };
}

function installApiFetchRouter() {
  vi.mocked(apiFetch).mockImplementation(async (rawUrl: string, options?: RequestInit) => {
    const parsedUrl = new URL(rawUrl, 'http://localhost');
    const pathname = parsedUrl.pathname;
    const method = (options?.method || 'GET').toUpperCase();
    const body =
      typeof options?.body === 'string' && options.body ? JSON.parse(options.body) : null;

    if (pathname.startsWith('/api/members/') && method === 'GET') {
      const memberId = decodeURIComponent(pathname.slice('/api/members/'.length));
      const member = tables.anggota.find((m) => m.id === memberId) || null;
      if (!member) {
        throw new Error('Data anggota tidak ditemukan');
      }
      return { member, deposits: tables.member_deposits.filter((d) => d.member_id === memberId) };
    }

    if (pathname === '/api/members' && method === 'GET') {
      return { members: tables.anggota };
    }

    if (pathname === '/api/deposits/types' && method === 'GET') {
      return { types: tables.deposit_types };
    }

    if (pathname === '/api/deposits' && method === 'GET') {
      const memberId = parsedUrl.searchParams.get('member_id') || '';
      const accounts = memberId
        ? tables.member_deposits.filter((a) => a.member_id === memberId)
        : tables.member_deposits;
      const accountIds = new Set(accounts.map((a) => a.id));
      const transactions = memberId
        ? tables.deposit_transactions.filter((t) => accountIds.has(t.member_deposit_id))
        : tables.deposit_transactions;
      return {
        accounts,
        transactions,
        types: tables.deposit_types,
      };
    }

    if (pathname === '/api/deposits/rates' && method === 'GET') {
      return {
        tiers: tables.savings_rate_tiers,
        memberRates: [],
      };
    }

    if (pathname === '/api/system-settings' && method === 'GET') {
      const key = parsedUrl.searchParams.get('key') || '';
      const matched = tables.system_settings.find(
        (s) => (s.key ?? s.setting_key) === key
      );
      const val = matched ? (matched.value ?? matched.setting_value ?? null) : null;
      return { key, value: val, setting: matched ? { key, value: val } : null };
    }

    if (pathname === '/api/loans' && method === 'GET') {
      const memberId = parsedUrl.searchParams.get('member_id') || '';
      const statusParam = (parsedUrl.searchParams.get('status') || '').toUpperCase();
      let loans = [...tables.loans];
      if (memberId) {
        loans = loans.filter((l) => l.member_id === memberId);
      }
      if (statusParam === 'ACTIVE') {
        loans = loans.filter((l) =>
          ['active', 'approved', 'berjalan', 'disbursed'].includes(
            String(l.status || '').toLowerCase()
          )
        );
      }
      return { loans };
    }

    if (pathname.startsWith('/api/loans/') && pathname !== '/api/loans/repayments' && method === 'GET') {
      const loanId = decodeURIComponent(pathname.slice('/api/loans/'.length));
      const loan = tables.loans.find((l) => l.id === loanId) || null;
      const schedules = tables.loan_schedules
        .filter((s) => s.loan_id === loanId)
        .sort((a, b) => Number(a.period_number || 0) - Number(b.period_number || 0));
      const repayments = tables.loan_repayments.filter((r) => r.loan_id === loanId);
      return { loan, schedules, repayments };
    }

    if (pathname === '/api/registers/next' && method === 'GET') {
      const prefix = (parsedUrl.searchParams.get('prefix') || 'KS') as any;
      const dateParam = parsedUrl.searchParams.get('date') || undefined;
      const existing = tables.deposit_transactions.map((t) => t.reference_no);
      return { code: getNextCompactRegister(prefix, existing, dateParam) };
    }

    if (pathname === '/api/deposits/transactions' && method === 'POST') {
      depositBatchCalls.push(body);
      const entries: any[] = Array.isArray(body?.items) ? body.items : [body];
      const createdTxs: any[] = [];
      for (const entry of entries) {
        let accountId = entry.member_deposit_id;
        if (!accountId && entry.member_id && entry.deposit_type_id) {
          let acc = tables.member_deposits.find(
            (a) => a.member_id === entry.member_id && a.deposit_type_id === entry.deposit_type_id
          );
          if (!acc) {
            acc = {
              id: `md-auto-${tables.member_deposits.length + 1}`,
              member_id: entry.member_id,
              deposit_type_id: entry.deposit_type_id,
              balance: 0,
            };
            tables.member_deposits.push(acc);
          }
          accountId = acc.id;
        }

        const txId = `deposit_transactions-${tables.deposit_transactions.length + 1}`;
        const txRow = {
          id: txId,
          ...entry,
          member_deposit_id: accountId,
          created_by: entry.created_by ?? 'cashier-1',
        };
        tables.deposit_transactions.push(txRow);
        createdTxs.push(txRow);
        insertedLog.push({ table: 'deposit_transactions', payload: txRow });

        const acc = tables.member_deposits.find((a) => a.id === accountId);
        if (acc) {
          acc.balance = Number(acc.balance || 0) + Number(entry.amount || 0);
        }

        if (body?.record_cash_flow !== false && entry.record_cash_flow !== false) {
          const cfRow = {
            id: `cf-${tables.cash_flow.length + 1}`,
            direction: 'in',
            amount: Number(entry.amount || 0),
            category: entry.category || 'SIMPANAN',
            reference_id: txId,
            description: entry.cash_flow_description || entry.description,
            transaction_date: entry.transaction_date,
          };
          tables.cash_flow.push(cfRow);
          insertedLog.push({ table: 'cash_flow', payload: cfRow });
        }
      }
      return { success: true, transactions: createdTxs };
    }

    if (pathname === '/api/loans/repayments' && method === 'POST') {
      loanRepaymentCalls.push(body);
      const loan = tables.loans.find((l) => l.id === body.loan_id);
      const sched = tables.loan_schedules.find((s) => s.id === body.schedule_id);
      const amountPaid = Number(body.amount_paid || 0);

      if (sched) {
        const targetAmt = Number(sched.target_amount ?? sched.total_amount ?? 0);
        sched.paid_amount = Number(sched.paid_amount || 0) + amountPaid;
        sched.status = sched.paid_amount >= targetAmt ? 'paid' : 'partial';
        updatedLog.push({
          table: 'loan_schedules',
          payload: { paid_amount: sched.paid_amount, status: sched.status },
          filters: { id: sched.id },
        });
      }

      const dueDateStr = String(sched?.due_date || body.transaction_date || '');
      const ymMatch = dueDateStr.match(/^(\d{4})-(\d{1,2})/);
      const periodYear = ymMatch ? Number(ymMatch[1]) : null;
      const periodMonth = ymMatch ? Number(ymMatch[2]) : null;
      const repId = `loan_repayments-${tables.loan_repayments.length + 1}`;
      const repRow = {
        id: repId,
        loan_id: body.loan_id,
        schedule_id: body.schedule_id,
        amount_paid: amountPaid,
        payment_method: body.payment_method || 'tunai',
        receipt_number: body.receipt_number || null,
        period_year: periodYear,
        period_month: periodMonth,
        transaction_date: body.transaction_date,
        notes: body.notes || null,
      };
      tables.loan_repayments.push(repRow);
      insertedLog.push({ table: 'loan_repayments', payload: repRow });

      if (loan) {
        const allScheds = tables.loan_schedules.filter((s) => s.loan_id === loan.id);
        const allPaid = allScheds.length > 0 && allScheds.every((s) => s.status === 'paid');
        loan.sisa_pinjaman = allPaid
          ? 0
          : Math.max(0, Number(loan.sisa_pinjaman || 0) - amountPaid);
        loan.status = allPaid ? 'paid' : 'active';
      }

      if (body.record_cash_flow !== false) {
        const cfRow = {
          id: `cf-${tables.cash_flow.length + 1}`,
          direction: 'in',
          amount: amountPaid,
          category: 'loan_repayment',
          reference_id: repId,
          description: `Angsuran Pinjaman — ${body.notes || ''}`,
          transaction_date: body.transaction_date,
        };
        tables.cash_flow.push(cfRow);
        insertedLog.push({ table: 'cash_flow', payload: cfRow });
      }

      return { success: true, repaymentId: repId };
    }

    if (pathname === '/api/flexible-credits' && method === 'GET') {
      const memberId = parsedUrl.searchParams.get('member_id') || '';
      const creditType = (parsedUrl.searchParams.get('credit_type') || '').toUpperCase();
      const statusParam = (parsedUrl.searchParams.get('status') || '').toUpperCase();
      const scope = (parsedUrl.searchParams.get('scope') || '').toLowerCase();

      let credits = [...tables.flexible_credits];
      if (memberId) {
        credits = credits.filter((c) => c.member_id === memberId);
      }
      if (creditType) {
        credits = credits.filter((c) => String(c.credit_type || '').toUpperCase() === creditType);
      }
      if (scope === 'active' || statusParam === 'ACTIVE') {
        credits = credits.filter((c) => String(c.status || '').toUpperCase() === 'ACTIVE');
      } else if (statusParam === 'PAID') {
        credits = credits.filter((c) => String(c.status || '').toUpperCase() === 'PAID');
      }
      return { credits };
    }

    if (
      pathname === '/api/flexible-credits/installments' &&
      method === 'POST' &&
      body?.action === 'cancel_installment'
    ) {
      flexibleCreditCancelCalls.push(body);
      const row = tables.flexible_credits.find((c) => c.id === body.credit_id);
      if (!row) {
        throw new Error(`Siklus piutang bergulir tidak ditemukan: ${body.credit_id}`);
      }
      const targetNo = Number(body.installment_number || 0);
      const existingInsts: any[] = Array.isArray(row.installments) ? row.installments : [];
      const cancelled = existingInsts.find((i) => i.installment_number === targetNo) ?? null;
      if (cancelled) {
        row.installments = existingInsts.filter((i) => i.installment_number !== targetNo);
        row.installment_count = row.installments.length;
        row.total_paid = Math.max(0, Number(row.total_paid || 0) - Number(cancelled.amount || 0));
        row.remaining_balance = Number(row.remaining_balance || 0) + Number(cancelled.amount || 0);
        row.status = 'ACTIVE';
        row.closed_at = null;
      }
      return {
        success: true,
        credit: { ...row },
        cancelledInstallment: cancelled,
        cashFlowAction: 'decremented',
      };
    }

    if (
      pathname.startsWith('/api/flexible-credits/') &&
      pathname.endsWith('/installments') &&
      method === 'POST'
    ) {
      const creditId = decodeURIComponent(
        pathname.slice('/api/flexible-credits/'.length, -'/installments'.length)
      );
      flexibleCreditInstallmentCalls.push({ creditId, body });
      const row = tables.flexible_credits.find((c) => c.id === creditId);
      if (!row) {
        throw new Error(`Siklus piutang bergulir tidak ditemukan: ${creditId}`);
      }
      const amt = Math.round(Number(body?.amount || 0));
      const nextInstallmentNo = Number(row.installment_count || 0) + 1;
      const nextRem = Math.max(0, Number(row.remaining_balance || 0) - amt);
      const txDate = String(body?.transaction_date || '2026-11-30');
      const instEntry = {
        installment_number: nextInstallmentNo,
        date: txDate,
        period: txDate.slice(0, 7),
        amount: amt,
        balance_after: nextRem,
        method: body?.method || 'tunai',
        ref: body?.ref || `ANG-${nextInstallmentNo}`,
        notes: body?.notes,
      };
      row.installments = [...(Array.isArray(row.installments) ? row.installments : []), instEntry];
      row.installment_count = nextInstallmentNo;
      row.total_paid = Number(row.total_paid || 0) + amt;
      row.remaining_balance = nextRem;
      row.status = nextRem === 0 ? 'PAID' : 'ACTIVE';
      row.closed_at = nextRem === 0 ? txDate : null;

      if (body?.record_cash_flow !== false) {
        const cfRow = {
          id: `cf-${tables.cash_flow.length + 1}`,
          direction: 'in',
          amount: amt,
          category:
            row.credit_type === 'BON_TOKO'
              ? 'Pelunasan Bon Toko'
              : row.credit_type === 'DANA_TALANGAN'
                ? 'PELUNASAN_GAGAL_DEBET'
                : 'flexible_credit_repayment',
          reference_id: instEntry.ref,
          description: `Angsuran ke-${nextInstallmentNo} ${row.credit_type}`,
          transaction_date: txDate,
        };
        tables.cash_flow.push(cfRow);
        insertedLog.push({ table: 'cash_flow', payload: cfRow });
      }

      return {
        success: true,
        installmentNumber: nextInstallmentNo,
        isCycleClosed: row.status === 'PAID',
        cashFlowRecorded: body?.record_cash_flow !== false,
        credit: { ...row },
      };
    }

    if (pathname === '/api/cash-flow' && method === 'POST') {
      directCashFlowPostCount += 1;
      return { success: true };
    }

    throw new Error(`Unhandled mocked apiFetch: ${method} ${rawUrl}`);
  });
}

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('./depositManagementService', async () => {
  const actual = await vi.importActual<typeof import('./depositManagementService')>(
    './depositManagementService'
  );
  return {
    ...actual,
    ensureMandatoryDepositsAndEnroll: vi.fn(async () => undefined),
  };
});

vi.mock('./savingsRateService', async () => {
  const actual = await vi.importActual<typeof import('./savingsRateService')>('./savingsRateService');
  return {
    ...actual,
    getActivePokokTariff: vi.fn(async () => 500000),
    getRateTiers: vi.fn(async () => tables.savings_rate_tiers),
  };
});

vi.mock('./loanMatrixService', async () => {
  const actual = await vi.importActual<typeof import('./loanMatrixService')>('./loanMatrixService');
  return {
    ...actual,
    getInitialLoansCutOffDate: vi.fn(async () => '2026-10-01'),
  };
});

vi.mock('./settingsService', async () => {
  const actual = await vi.importActual<typeof import('./settingsService')>('./settingsService');
  return {
    ...actual,
    getKoperasiProfile: vi.fn(async () => tables.koperasi_profile[0]),
  };
});

import {
  calculateMemberCumulativeBills,
  cancelSetoranFlexibleCreditInstallment,
  getSetoranPaymentMethodLabel,
  processMemberPayment,
} from './setoranService';

describe('setoranService — Cumulative Arrears & FIFO Settlement', () => {
  beforeEach(async () => {
    resetTables();
    vi.clearAllMocks();
    await masterSyncCache.clearAllMasterSyncCache();
    installApiFetchRouter();
  });

  it('aggregates post-cut-off arrears (Oct 2026) and current period (Nov 2026) accurately despite Nov created_at', async () => {
    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);

    expect(summary.savingsCutoffDate).toBe('2026-10-01');
    expect(summary.loansCutoffDate).toBe('2026-10-01');

    // 1. Pokok deficit: 500k - 200k = 300k
    const pokok = summary.items.find((i) => i.code === 'POKOK');
    expect(pokok).toBeDefined();
    expect(pokok!.totalDue).toBe(300000);

    // 2. Wajib: Oct 2026 remaining (200k - 50k = 150k Tunggakan) + Nov 2026 (200k Bulan Ini) = 350k
    const wajib = summary.items.find((i) => i.code === 'WAJIB');
    expect(wajib).toBeDefined();
    expect(wajib!.totalDue).toBe(350000);
    expect(wajib!.arrearsAmount).toBe(150000);
    expect(wajib!.currentMonthAmount).toBe(200000);
    expect(wajib!.unpaidMonths).toHaveLength(2);
    expect(wajib!.unpaidMonths[0]).toMatchObject({
      year: 2026,
      month: 10,
      label: 'Okt 2026',
      remaining: 150000,
      isArrears: true,
      statusLabel: 'Tunggakan',
    });
    expect(wajib!.unpaidMonths[1]).toMatchObject({
      year: 2026,
      month: 11,
      label: 'Nov 2026',
      remaining: 200000,
      isArrears: false,
      statusLabel: 'Bulan Ini',
    });

    // 3. Belanja (25k Nov) & Lebaran (50k Nov)
    const belanja = summary.items.find((i) => i.code === 'BELANJA');
    expect(belanja!.totalDue).toBe(25000);
    expect(belanja!.arrearsAmount).toBe(0);

    const lebaran = summary.items.find((i) => i.code === 'LEBARAN');
    expect(lebaran!.totalDue).toBe(50000);

    // 4. Loan: excludes Sep 2026 pre-cutoff and Dec 2026 future; includes Oct (1.0M) + Nov partial (800k) = 1.8M
    const loan = summary.items.find((i) => i.category === 'loan');
    expect(loan).toBeDefined();
    expect(loan!.totalDue).toBe(1800000);
    expect(loan!.arrearsAmount).toBe(1000000);
    expect(loan!.currentMonthAmount).toBe(800000);
    expect(loan!.unpaidMonths.map((m) => m.scheduleId)).toEqual(['sched-okt', 'sched-nov']);
  });

  it('allocates partial savings payment chronologically (FIFO) and records transfer_bank payment_method & cash_flow', async () => {
    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const wajib = summary.items.find((i) => i.code === 'WAJIB')!;

    // Pay Rp 250.000 against Okt (150k remaining) + Nov (200k remaining)
    const receipt = await processMemberPayment({
      member: summary.member,
      items: [{ item: wajib, payAmount: 250000 }],
      paymentMethod: 'transfer_bank',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(receipt.receiptNo).toMatch(/^KS\d{4}-\d{4}$/);
    expect(receipt.paymentMethod).toBe('transfer_bank');
    expect(receipt.paymentMethodLabel).toBe('Transfer Bank');
    expect(receipt.totalPaid).toBe(250000);
    expect(receipt.koperasiProfile.nama_koperasi).toBe('PRIMKOPPOL RESOR KUPANG');

    // Should split across 2 rows: Oct 2026 (150k) first, then Nov 2026 (100k) via POST /api/deposits/transactions
    expect(depositBatchCalls).toHaveLength(1);
    const txInserts = insertedLog.filter((l) => l.table === 'deposit_transactions');
    expect(txInserts).toHaveLength(2);

    expect(txInserts[0].payload).toMatchObject({
      member_deposit_id: 'md-wajib',
      transaction_type: 'deposit',
      amount: 150000,
      for_month: 10,
      for_year: 2026,
      reference_no: receipt.receiptNo,
      payment_method: 'transfer_bank',
      created_by: 'cashier-1',
    });

    expect(txInserts[1].payload).toMatchObject({
      member_deposit_id: 'md-wajib',
      transaction_type: 'deposit',
      amount: 100000,
      for_month: 11,
      for_year: 2026,
      reference_no: receipt.receiptNo,
      payment_method: 'transfer_bank',
      created_by: 'cashier-1',
    });

    expect(receipt.lines).toHaveLength(2);
    expect(receipt.lines[0]).toMatchObject({
      periodLabel: 'Okt 2026',
      allocationTag: 'Tunggakan',
      amount: 150000,
      remainingAfter: 0,
    });
    expect(receipt.lines[1]).toMatchObject({
      periodLabel: 'Nov 2026',
      allocationTag: 'Bulan Ini',
      amount: 100000,
      remainingAfter: 100000,
    });

    expect(directCashFlowPostCount).toBe(0);
    const cashFlowInserts = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(cashFlowInserts).toHaveLength(2);
    expect(cashFlowInserts[0].payload).toMatchObject({
      direction: 'in',
      amount: 150000,
      category: 'SETORAN_ANGGOTA',
      transaction_date: '2026-10-31',
    });
    expect(cashFlowInserts[0].payload.description).toBe(
      `Setoran Anggota (Wajib) — Budi Santoso (88010023) - Transfer Bank [${receipt.receiptNo}]`
    );
    expect(cashFlowInserts[1].payload).toMatchObject({
      direction: 'in',
      amount: 100000,
      category: 'SETORAN_ANGGOTA',
      transaction_date: '2026-11-30',
    });
    expect(cashFlowInserts[1].payload.description).toBe(
      `Setoran Anggota (Wajib) — Budi Santoso (88010023) - Transfer Bank [${receipt.receiptNo}]`
    );
  });

  it('allocates FIFO loan schedules with tunai payment method, updates loan_schedules & sisa_pinjaman, and suffixes multi-row receipt_number', async () => {
    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const loanItem = summary.items.find((i) => i.category === 'loan')!;

    // Pay Rp 1.300.000 against Okt (1.000.000 due) + Nov (800.000 remaining due)
    const receipt = await processMemberPayment({
      member: summary.member,
      items: [{ item: loanItem, payAmount: 1300000 }],
      paymentMethod: 'tunai',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(receipt.paymentMethod).toBe('tunai');
    expect(receipt.paymentMethodLabel).toBe('Tunai');
    expect(receipt.totalPaid).toBe(1300000);

    // Check loan_schedules statuses after update
    const schedOkt = tables.loan_schedules.find((s) => s.id === 'sched-okt');
    const schedNov = tables.loan_schedules.find((s) => s.id === 'sched-nov');
    expect(schedOkt.paid_amount).toBe(1000000);
    expect(schedOkt.status).toBe('paid');
    expect(schedNov.paid_amount).toBe(500000); // 200k previously + 300k now
    expect(schedNov.status).toBe('partial');

    // Check loan_repayments inserts have unique receipt_number suffix, payment_method: 'tunai', and paid-period dates
    const repaymentInserts = insertedLog.filter((l) => l.table === 'loan_repayments');
    expect(repaymentInserts).toHaveLength(2);
    expect(repaymentInserts[0].payload).toMatchObject({
      loan_id: 'loan-1',
      schedule_id: 'sched-okt',
      amount_paid: 1000000,
      payment_method: 'tunai',
      receipt_number: `${receipt.receiptNo}-L1`,
      period_year: 2026,
      period_month: 10,
      transaction_date: '2026-10-31',
    });
    expect(repaymentInserts[1].payload).toMatchObject({
      loan_id: 'loan-1',
      schedule_id: 'sched-nov',
      amount_paid: 300000,
      payment_method: 'tunai',
      receipt_number: `${receipt.receiptNo}-L2`,
      period_year: 2026,
      period_month: 11,
      transaction_date: '2026-11-30',
    });

    // Check loan remains active because Dec future schedule is still unpaid
    const loanRow = tables.loans.find((l) => l.id === 'loan-1');
    expect(loanRow.sisa_pinjaman).toBe(1700000); // 3.000.000 - 1.300.000
    expect(loanRow.status).toBe('active');

    const cashFlowInserts = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(cashFlowInserts).toHaveLength(2);
    expect(cashFlowInserts[0].payload).toMatchObject({
      amount: 1000000,
      transaction_date: '2026-10-31',
      category: 'loan_repayment',
    });
    expect(cashFlowInserts[1].payload).toMatchObject({
      amount: 300000,
      transaction_date: '2026-11-30',
      category: 'loan_repayment',
    });
    expect(directCashFlowPostCount).toBe(0);
  });

  it('embeds canonical Setoran Anggota cash_flow_description per paid deposit type and omits zero-amount items without duplicate cash_flow POSTs', async () => {
    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const pokok = summary.items.find((i) => i.code === 'POKOK')!;
    const wajib = summary.items.find((i) => i.code === 'WAJIB')!;
    const belanja = summary.items.find((i) => i.code === 'BELANJA')!;
    const lebaran = summary.items.find((i) => i.code === 'LEBARAN')!;

    const receipt1 = await processMemberPayment({
      member: summary.member,
      items: [
        { item: lebaran, payAmount: lebaran.totalDue },
        { item: belanja, payAmount: belanja.totalDue },
        { item: wajib, payAmount: wajib.totalDue },
      ],
      paymentMethod: 'tunai',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(directCashFlowPostCount).toBe(0);
    const cf1Nov = insertedLog.filter((l) => l.table === 'cash_flow' && l.payload.transaction_date === '2026-11-30');
    expect(cf1Nov.map((c) => c.payload.description)).toEqual([
      `Setoran Anggota (Lebaran) — Budi Santoso (88010023) - Tunai [${receipt1.receiptNo}]`,
      `Setoran Anggota (Belanja) — Budi Santoso (88010023) - Tunai [${receipt1.receiptNo}]`,
      `Setoran Anggota (Wajib) — Budi Santoso (88010023) - Tunai [${receipt1.receiptNo}]`,
    ]);

    // Reset and submit all four types plus a zero payAmount Pokok duplicate
    resetTables();
    installApiFetchRouter();
    const summary2 = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const receipt2 = await processMemberPayment({
      member: summary2.member,
      items: [
        { item: summary2.items.find((i) => i.code === 'LEBARAN')!, payAmount: 50000 },
        { item: summary2.items.find((i) => i.code === 'BELANJA')!, payAmount: 25000 },
        { item: summary2.items.find((i) => i.code === 'WAJIB')!, payAmount: 200000 },
        { item: summary2.items.find((i) => i.code === 'POKOK')!, payAmount: 300000 },
        { item: pokok, payAmount: 0 }, // Zero payAmount must not duplicate Pokok
      ],
      paymentMethod: 'transfer_bank',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(directCashFlowPostCount).toBe(0);
    const txInserts2 = insertedLog.filter((l) => l.table === 'deposit_transactions');
    expect(txInserts2).toHaveLength(5); // Lebaran Nov + Belanja Nov + Wajib (Okt arrears + Nov partial) + Pokok
    expect(txInserts2.filter((t) => t.payload.transaction_date === '2026-11-30')).toHaveLength(4);
    expect(txInserts2.filter((t) => t.payload.deposit_type_code === 'POKOK')).toHaveLength(1);
    const cf2Nov = insertedLog.filter((l) => l.table === 'cash_flow' && l.payload.transaction_date === '2026-11-30');
    expect(cf2Nov.map((c) => c.payload.description)).toEqual([
      `Setoran Anggota (Lebaran) — Budi Santoso (88010023) - Transfer Bank [${receipt2.receiptNo}]`,
      `Setoran Anggota (Belanja) — Budi Santoso (88010023) - Transfer Bank [${receipt2.receiptNo}]`,
      `Setoran Anggota (Wajib) — Budi Santoso (88010023) - Transfer Bank [${receipt2.receiptNo}]`,
      `Setoran Anggota (Pokok) — Budi Santoso (88010023) - Transfer Bank [${receipt2.receiptNo}]`,
    ]);
  });

  it('rejects empty/zero payment amounts cleanly', async () => {
    await expect(
      processMemberPayment({
        member: { id: 'mem-1', nama: 'Budi Santoso', nrp: '88010023' },
        items: [],
        paymentMethod: 'tunai',
      })
    ).rejects.toThrow(/nominal pembayaran lebih dari Rp 0/i);
  });

  it('excludes matrix-settled pre-paid future month (12/2026) from billing queue even if rate changed', async () => {
    tables.deposit_transactions.push({
      id: 'tx-dec-matrix',
      member_deposit_id: 'md-wajib',
      amount: 100000, // less than 200000 tariff, but settled via matrix
      transaction_type: 'deposit',
      for_month: 12,
      for_year: 2026,
      description: 'Setoran Matriks WAJIB Des 2026',
      created_at: '2026-11-16T08:00:00Z',
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 12);
    const wajibItem = summary.items.find((i) => i.code === 'WAJIB');
    expect(wajibItem).toBeDefined();
    expect(wajibItem!.unpaidMonths.some((m) => m.year === 2026 && m.month === 12)).toBe(false);
  });

  it('sends atomic batch deposit payload with SETORAN_ANGGOTA category to /api/deposits/transactions without duplicate /api/cash-flow POSTs', async () => {
    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const wajib = summary.items.find((i) => i.code === 'WAJIB')!;

    const receipt = await processMemberPayment({
      member: summary.member,
      items: [{ item: wajib, payAmount: 150000 }],
      paymentMethod: 'tunai',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(directCashFlowPostCount).toBe(0);
    expect(depositBatchCalls).toHaveLength(1);
    expect(depositBatchCalls[0].items[0]).toMatchObject({
      member_deposit_id: 'md-wajib',
      member_id: 'mem-1',
      deposit_type_code: 'WAJIB',
      amount: 150000,
      category: 'SETORAN_ANGGOTA',
      reference_no: receipt.receiptNo,
    });
    expect(depositBatchCalls[0].items[0].cash_flow_description).toContain(`[${receipt.receiptNo}]`);

    const cashFlowInserts = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(cashFlowInserts).toHaveLength(1);
    expect(cashFlowInserts[0].payload.reference_id).toBe('deposit_transactions-5');
    expect(cashFlowInserts[0].payload.description).toContain(`[${receipt.receiptNo}]`);
  });

  it('resolves 2026-01-01 fiscal cut-off from system_settings without clamping to 2026-03-01 and surfaces Jan & Feb 2026 arrears', async () => {
    const wajibPaidJanNov = Array.from({ length: 11 }, (_, idx) => ({
      id: `tx-wajib-${idx + 1}`,
      member_deposit_id: 'md-wajib',
      transaction_type: 'deposit',
      amount: 200000,
      for_month: idx + 1,
      for_year: 2026,
      description: `Setoran Simpanan Wajib (${idx + 1}/2026)`,
    }));
    const belanjaPaidMarNov = Array.from({ length: 9 }, (_, idx) => ({
      id: `tx-belanja-${idx + 3}`,
      member_deposit_id: 'md-belanja',
      transaction_type: 'deposit',
      amount: 50000,
      for_month: idx + 3,
      for_year: 2026,
      description: `Setoran Simpanan Belanja (${idx + 3}/2026)`,
    }));
    const lebaranPaidMarNov = Array.from({ length: 9 }, (_, idx) => ({
      id: `tx-lebaran-${idx + 3}`,
      member_deposit_id: 'md-lebaran',
      transaction_type: 'deposit',
      amount: 200000,
      for_month: idx + 3,
      for_year: 2026,
      description: `Setoran Simpanan Lebaran (${idx + 3}/2026)`,
    }));

    resetTables({
      system_settings: [{ key: 'initial_savings_effective_date', value: '2026-01-01' }],
      loans: [],
      loan_schedules: [],
      savings_rate_tiers: [
        {
          id: 'tier-wajib',
          deposit_type_code: 'WAJIB',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000,
        },
        {
          id: 'tier-belanja',
          deposit_type_code: 'BELANJA',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 50000,
        },
        {
          id: 'tier-lebaran',
          deposit_type_code: 'LEBARAN',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000,
        },
      ],
      deposit_transactions: [
        {
          id: 'tx-pokok-full',
          member_deposit_id: 'md-pokok',
          transaction_type: 'deposit',
          amount: 500000,
          for_month: null,
          for_year: null,
          description: 'Saldo Awal Simpanan (Per 1 Jan 2026)',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        ...wajibPaidJanNov,
        ...belanjaPaidMarNov,
        ...lebaranPaidMarNov,
      ],
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);

    expect(summary.savingsCutoffDate).toBe('2026-01-01');

    const belanja = summary.items.find((i) => i.code === 'BELANJA');
    expect(belanja).toBeDefined();
    expect(belanja!.totalDue).toBe(100000);
    expect(belanja!.arrearsAmount).toBe(100000);
    expect(belanja!.unpaidMonths.map((m) => m.label)).toEqual(['Jan 2026', 'Feb 2026']);

    const lebaran = summary.items.find((i) => i.code === 'LEBARAN');
    expect(lebaran).toBeDefined();
    expect(lebaran!.totalDue).toBe(400000);
    expect(lebaran!.arrearsAmount).toBe(400000);
    expect(lebaran!.unpaidMonths.map((m) => m.label)).toEqual(['Jan 2026', 'Feb 2026']);

    expect(summary.totalTunggakan).toBe(500000);
  });

  it('resolves 2026-01-01 cut-off from Saldo Awal Cut-Off transaction created_at when system_settings is empty', async () => {
    resetTables({
      system_settings: [],
      loans: [],
      loan_schedules: [],
      deposit_transactions: [
        {
          id: 'tx-pokok-cutoff',
          member_deposit_id: 'md-pokok',
          transaction_type: 'deposit',
          amount: 500000,
          for_month: null,
          for_year: null,
          description: 'Saldo Awal Cut-Off',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    expect(summary.savingsCutoffDate).toBe('2026-01-01');
  });

  it('falls back to start of active fiscal year (2026-01-01) when system_settings and opening-balance transactions are absent', async () => {
    resetTables({
      system_settings: [],
      loans: [],
      loan_schedules: [],
      deposit_transactions: [],
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    expect(summary.savingsCutoffDate).toBe('2026-01-01');
  });

  it('maps SetoranPaymentMethod values to display labels cleanly', () => {
    expect(getSetoranPaymentMethodLabel('potong_gaji')).toBe('Potong Gaji');
    expect(getSetoranPaymentMethodLabel('tunai')).toBe('Tunai');
    expect(getSetoranPaymentMethodLabel('transfer_bank')).toBe('Transfer Bank');
  });

  it('persists potong_gaji across deposit_transactions, loan_repayments, cash_flow, and receipt payload', async () => {
    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const wajib = summary.items.find((i) => i.code === 'WAJIB')!;
    const loan = summary.items.find((i) => i.category === 'loan')!;

    const receipt = await processMemberPayment({
      member: summary.member,
      items: [
        { item: wajib, payAmount: 150000 },
        { item: loan, payAmount: 500000 },
      ],
      paymentMethod: 'potong_gaji',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(receipt.paymentMethod).toBe('potong_gaji');
    expect(receipt.paymentMethodLabel).toBe('Potong Gaji');

    const depositInserts = insertedLog.filter((l) => l.table === 'deposit_transactions');
    expect(depositInserts.length).toBeGreaterThan(0);
    for (const d of depositInserts) {
      expect(d.payload.payment_method).toBe('potong_gaji');
      expect(d.payload.notes).toContain('Metode: Potong Gaji');
    }

    const loanRepaymentInserts = insertedLog.filter((l) => l.table === 'loan_repayments');
    expect(loanRepaymentInserts.length).toBeGreaterThan(0);
    for (const lr of loanRepaymentInserts) {
      expect(lr.payload.payment_method).toBe('potong_gaji');
      expect(lr.payload.notes).toContain('Metode: Potong Gaji');
    }

    const cashFlowInserts = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(cashFlowInserts).toHaveLength(2);
    expect(cashFlowInserts[0].payload.description).toContain('Potong Gaji');
    expect(cashFlowInserts[0].payload.category).toBe('SETORAN_ANGGOTA');
    expect(cashFlowInserts[1].payload.category).toBe('loan_repayment');
  });

  it('stamps Jan 2026 effective transaction_date (2026-01-31) on deposit_transactions and cash_flow for single-period Jan 2026 payment', async () => {
    resetTables({
      system_settings: [
        { setting_key: 'initial_savings_effective_date', setting_value: '2026-01-01' },
      ],
      savings_rate_tiers: [
        { id: 'tier-wajib', deposit_type_code: 'WAJIB', start_year: 2025, start_month: 11, end_year: null, end_month: null, monthly_rate: 200000 },
        { id: 'tier-belanja', deposit_type_code: 'BELANJA', start_year: 2020, start_month: 1, end_year: null, end_month: null, monthly_rate: 25000 },
        { id: 'tier-lebaran', deposit_type_code: 'LEBARAN', start_year: 2020, start_month: 1, end_year: null, end_month: null, monthly_rate: 225000 },
      ],
      deposit_transactions: [],
      loans: [],
      loan_schedules: [],
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 1);
    const wajib = summary.items.find((i) => i.code === 'WAJIB')!;
    const belanja = summary.items.find((i) => i.code === 'BELANJA')!;
    const lebaran = summary.items.find((i) => i.code === 'LEBARAN')!;

    await processMemberPayment({
      member: summary.member,
      items: [
        { item: wajib, payAmount: 200000 },
        { item: belanja, payAmount: 25000 },
        { item: lebaran, payAmount: 225000 },
      ],
      paymentMethod: 'tunai',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 1,
    });

    const depositInserts = insertedLog.filter((l) => l.table === 'deposit_transactions');
    expect(depositInserts).toHaveLength(3);
    for (const d of depositInserts) {
      expect(d.payload.for_year).toBe(2026);
      expect(d.payload.for_month).toBe(1);
      expect(d.payload.transaction_date).toBe('2026-01-31');
    }

    const cashFlowInserts = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(cashFlowInserts).toHaveLength(3);
    expect(cashFlowInserts.reduce((s, c) => s + c.payload.amount, 0)).toBe(450000);
    for (const cf of cashFlowInserts) {
      expect(cf.payload.direction).toBe('in');
      expect(cf.payload.transaction_date).toBe('2026-01-31');
    }
  });

  it('splits multi-month Jan 2026 + Feb 2026 savings payment into 2026-01-31 and 2026-02-28 cash_flow entries', async () => {
    resetTables({
      system_settings: [
        { setting_key: 'initial_savings_effective_date', setting_value: '2026-01-01' },
      ],
      deposit_transactions: [],
      loans: [],
      loan_schedules: [],
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 2);
    const wajib = summary.items.find((i) => i.code === 'WAJIB')!;

    await processMemberPayment({
      member: summary.member,
      items: [{ item: wajib, payAmount: 400000 }],
      paymentMethod: 'transfer_bank',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 2,
    });

    const cashFlowInserts = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(cashFlowInserts).toHaveLength(2);
    expect(cashFlowInserts[0].payload).toMatchObject({
      amount: 200000,
      transaction_date: '2026-01-31',
    });
    expect(cashFlowInserts[1].payload).toMatchObject({
      amount: 200000,
      transaction_date: '2026-02-28',
    });
  });

  it('fetches realtime=1, resolves POKOK and BELANJA (paid: true even when balance/end_bal === 0) from monthly_summary_json, and invalidates member_deposits cache after payment', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    resetTables({
      system_settings: [
        { setting_key: 'initial_savings_effective_date', setting_value: '2026-10-01' },
      ],
      member_deposits: [
        {
          id: 'md-pokok',
          member_id: 'mem-1',
          deposit_type_id: 'dt-pokok',
          balance: 500000,
          total_in_all_time: 500000,
          monthly_summary_json: JSON.stringify({
            '2026-10': { in: 500000, out: 0, end_bal: 500000, paid: true },
          }),
        },
        {
          id: 'md-wajib',
          member_id: 'mem-1',
          deposit_type_id: 'dt-wajib',
          balance: 200000,
          total_in_all_time: 200000,
          monthly_summary_json: JSON.stringify({
            '2026-10': { in: 200000, out: 0, end_bal: 200000, paid: true },
          }),
        },
        {
          id: 'md-belanja',
          member_id: 'mem-1',
          deposit_type_id: 'dt-belanja',
          balance: 0,
          total_in_all_time: 50000,
          total_out_all_time: 50000,
          monthly_summary_json: JSON.stringify({
            '2026-10': { in: 25000, out: 25000, end_bal: 0, paid: true },
            '2026-11': { in: 25000, out: 25000, end_bal: 0, paid: true },
          }),
        },
        {
          id: 'md-lebaran',
          member_id: 'mem-1',
          deposit_type_id: 'dt-lebaran',
          balance: 50000,
          total_in_all_time: 50000,
          monthly_summary_json: JSON.stringify({
            '2026-10': { in: 50000, out: 0, end_bal: 50000, paid: true },
          }),
        },
      ],
      deposit_transactions: [],
      loans: [],
      loan_schedules: [],
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);

    const depositGetCall = vi
      .mocked(apiFetch)
      .mock.calls.find(([url]) => String(url).includes('/api/deposits?view=accounts&member_id=mem-1'));
    expect(depositGetCall?.[0]).toContain('realtime=1');
    const legacyViewAllCall = vi
      .mocked(apiFetch)
      .mock.calls.find(([url]) => String(url).includes('view=all'));
    expect(legacyViewAllCall).toBeUndefined();

    expect(summary.settledItems.some((s) => s.code === 'POKOK')).toBe(true);
    expect(summary.settledItems.some((s) => s.code === 'BELANJA')).toBe(true);
    expect(summary.items.find((i) => i.code === 'POKOK')).toBeUndefined();
    expect(summary.items.find((i) => i.code === 'BELANJA')).toBeUndefined();

    const wajib = summary.items.find((i) => i.code === 'WAJIB')!;
    expect(wajib.totalDue).toBe(200000);
    expect(wajib.unpaidMonths.map((m) => m.label)).toEqual(['Nov 2026']);

    await processMemberPayment({
      member: summary.member,
      items: [{ item: wajib, payAmount: 200000 }],
      paymentMethod: 'tunai',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(invalidateSpy).toHaveBeenCalledWith('member_deposits');
  });

  it('computes Engine 1 loan dues from first_due_period, monthly_installment, and next_unpaid_period even when loan_schedules is empty', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

    resetTables({
      system_settings: [
        { setting_key: 'initial_savings_effective_date', setting_value: '2026-10-01' },
        { setting_key: 'initial_loans_effective_date', setting_value: '2026-10-01' },
      ],
      loans: [
        {
          id: 'loan-e1-reg',
          member_id: 'mem-1',
          loan_number: 'LN-E1-REG',
          loan_type_code: 'REGULER',
          loan_type_name: 'Pinjaman Reguler',
          principal_amount: 6000000,
          agreed_tenor_months: 12,
          first_due_period: '2026-10',
          monthly_installment: 500000,
          last_installment_amount: 500000,
          paid_terms_count: 0,
          paid_principal: 0,
          remaining_principal: 6000000,
          next_unpaid_period: '2026-10',
          status: 'active',
          payment_history_json: '[]',
        },
        {
          id: 'loan-e1-khs',
          member_id: 'mem-1',
          loan_number: 'LN-E1-KHS',
          loan_type_code: 'KHUSUS',
          loan_type_name: 'Pinjaman Khusus',
          principal_amount: 1500000,
          agreed_tenor_months: 5,
          first_due_period: '2026-10',
          monthly_installment: 300000,
          last_installment_amount: 300000,
          paid_terms_count: 1,
          paid_principal: 300000,
          remaining_principal: 1200000,
          next_unpaid_period: '2026-11',
          status: 'active',
          payment_history_json: JSON.stringify([
            {
              ref: 'KW-OLD-1',
              date: '2026-10-25',
              period: '2026-10',
              kind: 'REGULAR',
              from_term: 1,
              to_term: 1,
              amount: 300000,
            },
          ]),
        },
      ],
      loan_schedules: [],
      loan_repayments: [],
    });

    const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);

    // Must not perform N+1 GET /api/loans/:id calls when Engine 1 fields are present
    const loanDetailCalls = vi
      .mocked(apiFetch)
      .mock.calls.filter(([url]) => String(url).startsWith('/api/loans/loan-e1-'));
    expect(loanDetailCalls).toHaveLength(0);

    const regLoanItem = summary.items.find((i) => i.loanId === 'loan-e1-reg');
    expect(regLoanItem).toBeDefined();
    expect(regLoanItem!.loanTypeCode).toBe('REGULER');
    expect(regLoanItem!.arrearsAmount).toBe(500000);
    expect(regLoanItem!.currentMonthAmount).toBe(500000);
    expect(regLoanItem!.totalDue).toBe(1000000);
    expect(regLoanItem!.unpaidMonths.map((m) => m.scheduleId)).toEqual([
      'virt:loan-e1-reg:1',
      'virt:loan-e1-reg:2',
    ]);

    const khsLoanItem = summary.items.find((i) => i.loanId === 'loan-e1-khs');
    expect(khsLoanItem).toBeDefined();
    expect(khsLoanItem!.loanTypeCode).toBe('KHUSUS');
    expect(khsLoanItem!.arrearsAmount).toBe(0);
    expect(khsLoanItem!.currentMonthAmount).toBe(300000);
    expect(khsLoanItem!.totalDue).toBe(300000);
    expect(khsLoanItem!.unpaidMonths.map((m) => m.scheduleId)).toEqual(['virt:loan-e1-khs:2']);

    await processMemberPayment({
      member: summary.member,
      items: [{ item: khsLoanItem!, payAmount: 300000 }],
      paymentMethod: 'potong_gaji',
      cashierId: 'cashier-1',
      cashierName: 'Siti Kasir',
      selectedYear: 2026,
      selectedMonth: 11,
    });

    expect(loanRepaymentCalls).toHaveLength(1);
    expect(loanRepaymentCalls[0]).toMatchObject({
      action: 'pay',
      loan_id: 'loan-e1-khs',
      schedule_id: 'virt:loan-e1-khs:2',
      term_number: 2,
      period: '2026-11',
      amount_paid: 300000,
      payment_method: 'potong_gaji',
    });
    expect(invalidateSpy).toHaveBeenCalledWith('active_loans');
  });

  describe('Mesin 3 flexible_credits (BON_TOKO, DANA_TALANGAN, BAYAR_SENDIRI, SISA_KLIRING)', () => {
    it('loads realtime flexible_credits via ?member_id=...&realtime=1 and maps BON_TOKO, Gagal Debet (Dana Talangan), BAYAR_SENDIRI, & SISA_KLIRING cleanly', async () => {
      resetTables({
        loans: [],
        loan_schedules: [],
        flexible_credits: [
          {
            id: 'fc-bon-1',
            member_id: 'mem-1',
            credit_type: 'BON_TOKO',
            opened_date: '2026-11-01',
            last_addition_date: '2026-11-10',
            due_date: '2099-12-31',
            total_principal_accumulated: 200000,
            total_paid: 50000,
            remaining_balance: 150000,
            addition_count: 2,
            installment_count: 1,
            status: 'ACTIVE',
          },
          {
            id: 'fc-dana-1',
            member_id: 'mem-1',
            credit_type: 'DANA_TALANGAN',
            opened_date: '2026-01-05',
            last_addition_date: '2026-01-05',
            due_date: '2026-01-10',
            total_principal_accumulated: 400000,
            total_paid: 0,
            remaining_balance: 400000,
            addition_count: 1,
            installment_count: 0,
            status: 'ACTIVE',
          },
          {
            id: 'fc-bs-1',
            member_id: 'mem-1',
            credit_type: 'BAYAR_SENDIRI',
            opened_date: '2026-10-15',
            last_addition_date: '2026-11-01',
            due_date: '2099-12-31',
            total_principal_accumulated: 2000000,
            total_paid: 1000000,
            remaining_balance: 1000000,
            addition_count: 1,
            installment_count: 2,
            status: 'ACTIVE',
          },
          {
            id: 'fc-kliring-1',
            member_id: 'mem-1',
            credit_type: 'SISA_KLIRING',
            opened_date: '2026-01-02',
            last_addition_date: '2026-01-02',
            due_date: '2026-01-05',
            total_principal_accumulated: 75000,
            total_paid: 0,
            remaining_balance: 75000,
            addition_count: 1,
            installment_count: 0,
            status: 'ACTIVE',
          },
          {
            id: 'fc-bon-paid',
            member_id: 'mem-1',
            credit_type: 'BON_TOKO',
            opened_date: '2026-09-01',
            last_addition_date: '2026-09-01',
            due_date: '2026-09-30',
            total_principal_accumulated: 90000,
            total_paid: 90000,
            remaining_balance: 0,
            addition_count: 1,
            installment_count: 1,
            status: 'PAID',
          },
        ],
      });

      const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);

      const fcCalls = vi
        .mocked(apiFetch)
        .mock.calls.filter(([url]) => String(url).includes('/api/flexible-credits'));
      expect(fcCalls).toHaveLength(1);
      expect(fcCalls[0]?.[0]).toBe('/api/flexible-credits?member_id=mem-1&realtime=1');

      const fcItems = summary.items.filter((i) => i.category === 'flexible_credit');
      expect(fcItems).toHaveLength(4);

      const bonItem = fcItems.find((i) => i.code === 'BON_TOKO');
      expect(bonItem).toMatchObject({
        id: 'fc:fc-bon-1',
        flexibleCreditId: 'fc-bon-1',
        creditType: 'BON_TOKO',
        name: 'Bon Toko POS',
        totalDue: 150000,
        isOverdue: false,
        arrearsAmount: 0,
        currentMonthAmount: 150000,
        installmentCount: 1,
        additionCount: 2,
        canPayPartial: true,
      });

      const danaItem = fcItems.find((i) => i.code === 'DANA_TALANGAN');
      expect(danaItem).toMatchObject({
        id: 'fc:fc-dana-1',
        flexibleCreditId: 'fc-dana-1',
        creditType: 'DANA_TALANGAN',
        name: 'Gagal Debet (Dana Talangan)',
        totalDue: 400000,
        isOverdue: true,
        arrearsAmount: 400000,
        currentMonthAmount: 0,
        installmentCount: 0,
        canPayPartial: true,
      });

      const bsItem = fcItems.find((i) => i.code === 'BAYAR_SENDIRI');
      expect(bsItem).toMatchObject({
        id: 'fc:fc-bs-1',
        flexibleCreditId: 'fc-bs-1',
        creditType: 'BAYAR_SENDIRI',
        name: 'Pinjaman Bayar Sendiri (Piutang Bergulir)',
        totalDue: 1000000,
        isOverdue: false,
        installmentCount: 2,
        canPayPartial: true,
      });

      const kliringItem = fcItems.find((i) => i.code === 'SISA_KLIRING');
      expect(kliringItem).toMatchObject({
        id: 'fc:fc-kliring-1',
        flexibleCreditId: 'fc-kliring-1',
        creditType: 'SISA_KLIRING',
        name: 'Sisa Kliring Anggota',
        totalDue: 75000,
        isOverdue: true,
        arrearsAmount: 75000,
        canPayPartial: true,
      });
    });

    it('processMemberPayment posts free-amount installments to /api/flexible-credits/:id/installments, emits Angsuran ke-n receipt lines, and invalidates flexible_credits cache', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      resetTables({
        loans: [],
        loan_schedules: [],
        flexible_credits: [
          {
            id: 'fc-dana-1',
            member_id: 'mem-1',
            credit_type: 'DANA_TALANGAN',
            opened_date: '2026-01-05',
            last_addition_date: '2026-01-05',
            due_date: '2026-01-10',
            total_principal_accumulated: 400000,
            total_paid: 0,
            remaining_balance: 400000,
            addition_count: 1,
            installment_count: 0,
            status: 'ACTIVE',
            installments: [],
          },
          {
            id: 'fc-bs-1',
            member_id: 'mem-1',
            credit_type: 'BAYAR_SENDIRI',
            opened_date: '2026-10-15',
            last_addition_date: '2026-11-01',
            due_date: '2099-12-31',
            total_principal_accumulated: 2000000,
            total_paid: 1000000,
            remaining_balance: 1000000,
            addition_count: 1,
            installment_count: 2,
            status: 'ACTIVE',
            installments: [
              { installment_number: 1, date: '2026-10-20', period: '2026-10', amount: 500000, balance_after: 1500000 },
              { installment_number: 2, date: '2026-11-05', period: '2026-11', amount: 500000, balance_after: 1000000 },
            ],
          },
        ],
      });

      const summary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
      const danaItem = summary.items.find((i) => i.code === 'DANA_TALANGAN')!;
      const bsItem = summary.items.find((i) => i.code === 'BAYAR_SENDIRI')!;

      const receipt = await processMemberPayment({
        member: summary.member,
        items: [
          { item: danaItem, payAmount: 150000 },
          { item: bsItem, payAmount: 1000000 },
        ],
        paymentMethod: 'transfer_bank',
        cashierId: 'cashier-1',
        cashierName: 'Siti Kasir',
        selectedYear: 2026,
        selectedMonth: 11,
      });

      expect(receipt.totalPaid).toBe(1150000);
      expect(flexibleCreditInstallmentCalls).toHaveLength(2);
      expect(flexibleCreditInstallmentCalls[0]).toMatchObject({
        creditId: 'fc-dana-1',
        body: {
          credit_id: 'fc-dana-1',
          amount: 150000,
          transaction_date: '2026-11-30',
          method: 'transfer_bank',
          ref: `${receipt.receiptNo}-FC1`,
        },
      });
      expect(flexibleCreditInstallmentCalls[1]).toMatchObject({
        creditId: 'fc-bs-1',
        body: {
          credit_id: 'fc-bs-1',
          amount: 1000000,
          transaction_date: '2026-11-30',
          method: 'transfer_bank',
          ref: `${receipt.receiptNo}-FC2`,
        },
      });

      expect(receipt.lines).toHaveLength(2);
      expect(receipt.lines[0]).toMatchObject({
        category: 'flexible_credit',
        itemName: 'Gagal Debet (Dana Talangan)',
        code: 'DANA_TALANGAN',
        periodLabel: 'Angsuran ke-1',
        isArrears: true,
        allocationTag: 'Tunggakan',
        amount: 150000,
        remainingAfter: 250000,
      });
      expect(receipt.lines[1]).toMatchObject({
        category: 'flexible_credit',
        itemName: 'Pinjaman Bayar Sendiri (Piutang Bergulir)',
        code: 'BAYAR_SENDIRI',
        periodLabel: 'Angsuran ke-3',
        isArrears: false,
        allocationTag: 'Bulan Ini',
        amount: 1000000,
        remainingAfter: 0,
      });

      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');

      // Also verify cancellation delegates to /api/flexible-credits/installments & invalidates flexible_credits
      const cancelRes = await cancelSetoranFlexibleCreditInstallment('fc-bs-1', {
        installmentNumber: 3,
      });
      expect(flexibleCreditCancelCalls).toHaveLength(1);
      expect(cancelRes.credit.status).toBe('ACTIVE');
      expect(cancelRes.credit.remaining_balance).toBe(1000000);
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    });

    it('patches member_deposits, active_loans, flexible_credits, and anggota in place without invalidateMasterCache when backend returns patch payloads', async () => {
      const patchSpy = vi
        .spyOn(masterSyncCache, 'patchCachedMasterData')
        .mockImplementation(async (tableName, updater, overrideVersion) => ({
          data: updater([] as any),
          version: overrideVersion ?? 1,
          source: 'cache',
          syncedAt: new Date().toISOString(),
        }));
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      const baseImpl = vi.mocked(apiFetch).getMockImplementation()!;
      vi.mocked(apiFetch).mockImplementation(async (rawUrl: string, options?: RequestInit) => {
        const parsedUrl = new URL(rawUrl, 'http://localhost');
        const method = (options?.method || 'GET').toUpperCase();
        if (parsedUrl.pathname === '/api/deposits/transactions' && method === 'POST') {
          return {
            success: true,
            updated_deposits: [
              { id: 'md-wajib', member_id: 'mem-1', deposit_type_id: 'dt-wajib', balance: 250000 },
            ],
            sync_version: 11,
          };
        }
        if (parsedUrl.pathname === '/api/loans/repayments' && method === 'POST') {
          return {
            success: true,
            updated_loan: {
              id: 'loan-1',
              member_id: 'mem-1',
              status: 'active',
              remaining_principal: 4000000,
              sisa_pinjaman: 4000000,
            },
            sync_version: 22,
          };
        }
        if (
          parsedUrl.pathname === '/api/flexible-credits/fc-sk-1/installments' &&
          method === 'POST'
        ) {
          return {
            success: true,
            updated_credit: {
              id: 'fc-sk-1',
              member_id: 'mem-1',
              credit_type: 'SISA_KLIRING',
              status: 'PAID',
              total_principal: 500000,
              paid_amount: 500000,
              remaining_balance: 0,
              installment_count: 1,
            },
            sync_version: 33,
            updated_member: {
              id: 'mem-1',
              nama: 'Budi Santoso',
              nrp: '88010023',
              membership_status: 'RESIGNED',
              status: 'nonaktif',
            },
            anggota_sync_version: 44,
            installmentNumber: 1,
            isCycleClosed: true,
          };
        }
        return baseImpl(rawUrl, options);
      });

      await processMemberPayment({
        member: {
          id: 'mem-1',
          nama: 'Budi Santoso',
          nrp: '88010023',
        },
        items: [
          {
            item: {
              id: 'dep:dt-wajib',
              category: 'savings',
              code: 'WAJIB',
              name: 'Simpanan Wajib',
              depositTypeId: 'dt-wajib',
              memberDepositId: 'md-wajib',
              arrearsAmount: 0,
              currentMonthAmount: 200000,
              totalDue: 200000,
              canPayPartial: true,
              unpaidMonths: [
                {
                  year: 2026,
                  month: 11,
                  periodIndex: 2026 * 12 + 11,
                  label: 'Nov 2026',
                  fullLabel: 'November 2026',
                  expectedAmount: 200000,
                  paidAmount: 0,
                  remaining: 200000,
                  isArrears: false,
                  statusLabel: 'Bulan Ini',
                },
              ],
            },
            payAmount: 200000,
          },
          {
            item: {
              id: 'loan:loan-1',
              category: 'loan',
              code: 'REGULER',
              name: 'Pinjaman Reguler',
              loanId: 'loan-1',
              arrearsAmount: 0,
              currentMonthAmount: 500000,
              totalDue: 500000,
              canPayPartial: true,
              unpaidMonths: [
                {
                  year: 2026,
                  month: 11,
                  periodIndex: 2026 * 12 + 11,
                  label: 'Nov 2026',
                  fullLabel: 'November 2026',
                  expectedAmount: 500000,
                  paidAmount: 0,
                  remaining: 500000,
                  isArrears: false,
                  statusLabel: 'Bulan Ini',
                  scheduleId: 'sched-1',
                },
              ],
            },
            payAmount: 500000,
          },
          {
            item: {
              id: 'fc:fc-sk-1',
              category: 'flexible_credit',
              code: 'SISA_KLIRING',
              creditType: 'SISA_KLIRING',
              flexibleCreditId: 'fc-sk-1',
              name: 'Sisa Kliring',
              arrearsAmount: 500000,
              currentMonthAmount: 0,
              totalDue: 500000,
              canPayPartial: true,
              unpaidMonths: [],
              installmentCount: 0,
            },
            payAmount: 500000,
          },
        ],
        paymentMethod: 'tunai',
        selectedYear: 2026,
        selectedMonth: 11,
      });

      const patchedTables = patchSpy.mock.calls.map(([tableName]) => tableName);
      expect(patchedTables).toContain('member_deposits');
      expect(patchedTables).toContain('active_loans');
      expect(patchedTables).toContain('flexible_credits');
      expect(patchedTables).toContain('anggota');
      expect(invalidateSpy).not.toHaveBeenCalled();

      patchSpy.mockRestore();
      invalidateSpy.mockRestore();
    });
  });
});
