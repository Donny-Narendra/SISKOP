import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockFrom,
  mockGetUser,
  mockInsertAuditLog,
} = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockGetUser: vi.fn(),
  mockInsertAuditLog: vi.fn(),
}));

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: mockFrom,
    auth: {
      getUser: mockGetUser,
    },
  },
}));

vi.mock('./auditService', () => ({
  insertAuditLog: mockInsertAuditLog,
}));

import {
  buildSnapshotFromClosingRecord,
  calculateMonthlySnapshot,
  computeMonthlyBalanceSheet,
  getMonthlyClosingsByYear,
  getMonthlyMemberSummaries,
  saveMonthlyClosing,
  type MonthlyClosingRecord,
} from './monthlyClosingService';

interface RecordedTableOps {
  upserts: Array<{ payload: any; options?: any }>;
  deletes: Array<{ filters: Array<{ op: string; col: string; val: any }> }>;
  selects: Array<{ columns: string; filters: Array<{ op: string; col: string; val: any }> }>;
}

function createTableMock(rows: any[], extra: Record<string, any> = {}) {
  const ops: RecordedTableOps = { upserts: [], deletes: [], selects: [] };
  const result = { data: rows, error: null };
  const builder: any = {
    __ops: ops,
    select: vi.fn((columns = '*') => {
      ops.selects.push({ columns, filters: [] });
      return builder;
    }),
    eq: vi.fn(() => builder),
    neq: vi.fn(() => builder),
    in: vi.fn(() => builder),
    not: vi.fn(() => builder),
    lt: vi.fn(() => builder),
    lte: vi.fn(() => builder),
    gt: vi.fn(() => builder),
    gte: vi.fn(() => builder),
    order: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({
      data: rows[0] ?? null,
      error: null,
    })),
    single: vi.fn(async () => ({
      data: rows[0] ?? null,
      error: null,
    })),
    delete: vi.fn(() => {
      const delEntry = { filters: [] as Array<{ op: string; col: string; val: any }> };
      ops.deletes.push(delEntry);
      const delBuilder: any = {
        eq: vi.fn((col: string, val: any) => {
          delEntry.filters.push({ op: 'eq', col, val });
          return delBuilder;
        }),
        in: vi.fn((col: string, val: any) => {
          delEntry.filters.push({ op: 'in', col, val });
          return delBuilder;
        }),
        neq: vi.fn((col: string, val: any) => {
          delEntry.filters.push({ op: 'neq', col, val });
          return delBuilder;
        }),
        not: vi.fn((col: string, op: string, val: any) => {
          delEntry.filters.push({ op: `not:${op}`, col, val });
          return delBuilder;
        }),
        then: (resolve: any, reject?: any) =>
          Promise.resolve({ data: [], error: null }).then(resolve, reject),
      };
      return delBuilder;
    }),
    upsert: vi.fn((payload: any, options?: any) => {
      ops.upserts.push({ payload, options });
      const list = Array.isArray(payload) ? payload : [payload];
      const firstWithId = { id: list[0]?.id || 'closing-1', ...list[0] };
      return {
        select: vi.fn(() => ({
          single: vi.fn(async () => ({
            data: firstWithId,
            error: null,
          })),
        })),
        then: (resolve: any, reject?: any) =>
          Promise.resolve({
            data: list.map((item, idx) => ({ id: item.id || `row-${idx + 1}`, ...item })),
            error: null,
          }).then(resolve, reject),
      };
    }),
    then: (resolve: any, reject?: any) => Promise.resolve(result).then(resolve, reject),
    ...extra,
  };
  return builder;
}

function createStatefulMockDb(initialTables: Record<string, any[]>) {
  const db: Record<string, any[]> = {};
  for (const [k, v] of Object.entries(initialTables)) {
    db[k] = v.map((row) => ({ ...row }));
  }
  const opsByTable: Record<string, RecordedTableOps> = {};
  const ensureOps = (table: string): RecordedTableOps => {
    if (!opsByTable[table]) {
      opsByTable[table] = { upserts: [], deletes: [], selects: [] };
    }
    return opsByTable[table];
  };

  const applyFilterList = (
    rows: any[],
    filters: Array<{ op: string; col: string; val: any }>
  ) => {
    return rows.filter((row) =>
      filters.every((f) => {
        const rv =
          f.col === 'transaction_date' && row?.[f.col] === undefined
            ? String(row?.created_at || '').slice(0, 10)
            : row?.[f.col];
        if (f.op === 'eq') return rv === f.val;
        if (f.op === 'neq') return rv !== f.val;
        if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(rv);
        if (f.op === 'gte') return String(rv || '') >= String(f.val);
        if (f.op === 'lte') return String(rv || '') <= String(f.val);
        if (f.op === 'gt') return String(rv || '') > String(f.val);
        if (f.op === 'lt') return String(rv || '') < String(f.val);
        return true;
      })
    );
  };

  const fromImpl = (tableName: string) => {
    if (!db[tableName]) db[tableName] = [];
    const ops = ensureOps(tableName);

    const makeQuery = (columns = '*') => {
      const filters: Array<{ op: string; col: string; val: any }> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      ops.selects.push({ columns, filters });

      const execute = () => {
        let filtered = applyFilterList(db[tableName], filters);
        if (orderCol) {
          const col = orderCol;
          filtered = [...filtered].sort((a, b) => {
            const av = a?.[col];
            const bv = b?.[col];
            if (typeof av === 'number' && typeof bv === 'number') {
              return orderAsc ? av - bv : bv - av;
            }
            const cmp = String(av || '').localeCompare(String(bv || ''), undefined, {
              numeric: true,
              sensitivity: 'base',
            });
            return orderAsc ? cmp : -cmp;
          });
        }
        return filtered.map((r) => ({ ...r }));
      };

      const q: any = {
        select: vi.fn((cols = '*') => {
          ops.selects.push({ columns: cols, filters });
          return q;
        }),
        eq: vi.fn((col: string, val: any) => {
          filters.push({ op: 'eq', col, val });
          return q;
        }),
        neq: vi.fn((col: string, val: any) => {
          filters.push({ op: 'neq', col, val });
          return q;
        }),
        in: vi.fn((col: string, val: any) => {
          filters.push({ op: 'in', col, val });
          return q;
        }),
        not: vi.fn((col: string, op: string, val: any) => {
          filters.push({ op: `not:${op}`, col, val });
          return q;
        }),
        lt: vi.fn((col: string, val: any) => {
          filters.push({ op: 'lt', col, val });
          return q;
        }),
        lte: vi.fn((col: string, val: any) => {
          filters.push({ op: 'lte', col, val });
          return q;
        }),
        gt: vi.fn((col: string, val: any) => {
          filters.push({ op: 'gt', col, val });
          return q;
        }),
        gte: vi.fn((col: string, val: any) => {
          filters.push({ op: 'gte', col, val });
          return q;
        }),
        order: vi.fn((col: string, opts?: { ascending?: boolean }) => {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return q;
        }),
        range: vi.fn(async (from: number, to: number) => ({
          data: execute().slice(from, to + 1),
          error: null,
        })),
        maybeSingle: vi.fn(async () => ({
          data: execute()[0] ?? null,
          error: null,
        })),
        single: vi.fn(async () => ({
          data: execute()[0] ?? null,
          error: null,
        })),
        then: (resolve: any, reject?: any) =>
          Promise.resolve({ data: execute(), error: null }).then(resolve, reject),
      };
      return q;
    };

    return {
      select: vi.fn((columns = '*') => makeQuery(columns)),
      upsert: vi.fn((payload: any, options?: any) => {
        ops.upserts.push({ payload, options });
        const rowsToUpsert = Array.isArray(payload) ? payload : [payload];
        const conflictCols = String(options?.onConflict || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

        const savedRows: any[] = [];
        for (const row of rowsToUpsert) {
          let existingIdx = -1;
          if (conflictCols.length > 0) {
            existingIdx = db[tableName].findIndex((cur) =>
              conflictCols.every((c) => cur?.[c] === row?.[c])
            );
          }
          if (existingIdx >= 0) {
            const merged = { ...db[tableName][existingIdx], ...row };
            db[tableName][existingIdx] = merged;
            savedRows.push({ ...merged });
          } else {
            const inserted = {
              id: row.id || `${tableName}-${db[tableName].length + 1}`,
              ...row,
            };
            db[tableName].push(inserted);
            savedRows.push({ ...inserted });
          }
        }

        return {
          select: vi.fn(() => ({
            single: vi.fn(async () => ({
              data: savedRows[0] ?? null,
              error: null,
            })),
          })),
          then: (resolve: any, reject?: any) =>
            Promise.resolve({ data: savedRows, error: null }).then(resolve, reject),
        };
      }),
      delete: vi.fn(() => {
        const filters: Array<{ op: string; col: string; val: any }> = [];
        ops.deletes.push({ filters });
        const delQ: any = {
          eq: vi.fn((col: string, val: any) => {
            filters.push({ op: 'eq', col, val });
            return delQ;
          }),
          in: vi.fn((col: string, val: any) => {
            filters.push({ op: 'in', col, val });
            return delQ;
          }),
          neq: vi.fn((col: string, val: any) => {
            filters.push({ op: 'neq', col, val });
            return delQ;
          }),
          then: (resolve: any, reject?: any) => {
            const toDelete = new Set(applyFilterList(db[tableName], filters));
            db[tableName] = db[tableName].filter((r) => !toDelete.has(r));
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          },
        };
        return delQ;
      }),
    };
  };

  return { db, opsByTable, fromImpl };
}

describe('monthlyClosingService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'admin-user-1' } } });
    mockInsertAuditLog.mockResolvedValue({ data: null, error: null });
  });

  it('computes cash continuity, savings P/W/B/L, receivables, inventory, and monthly vs YTD SHU', async () => {
    const tables: Record<string, any[]> = {
      cash_flow: [
        {
          id: 'cf-1',
          created_at: '2026-10-15T10:00:00.000Z',
          category: 'SETORAN_SIMPANAN',
          direction: 'in',
          amount: 5000000,
          reference_id: 'dep-1',
        },
        {
          id: 'cf-2',
          created_at: '2026-10-20T10:00:00.000Z',
          category: 'beban_operasional',
          direction: 'out',
          amount: 200000,
          reference_id: null,
        },
        {
          id: 'cf-3',
          created_at: '2026-11-10T10:00:00.000Z',
          category: 'penjualan_tunai',
          direction: 'in',
          amount: 1000000,
          reference_id: 'sale-nov',
        },
        {
          id: 'cf-4',
          created_at: '2026-11-12T10:00:00.000Z',
          category: 'beban_operasional',
          direction: 'out',
          amount: 150000,
          reference_id: null,
        },
      ],
      sales: [
        {
          id: 'sale-oct',
          member_id: 'm-1',
          total_amount: 500000,
          paid_cash: 500000,
          paid_credit: 0,
          sale_status: 'completed',
          created_at: '2026-10-05T09:00:00.000Z',
        },
        {
          id: 'sale-nov',
          member_id: 'm-1',
          total_amount: 1400000,
          paid_cash: 1000000,
          paid_credit: 400000,
          sale_status: 'completed',
          created_at: '2026-11-10T10:00:00.000Z',
        },
      ],
      sale_items: [
        { sale_id: 'sale-oct', product_id: 'prod-1', quantity: 2 },
        { sale_id: 'sale-nov', product_id: 'prod-1', quantity: 5 },
      ],
      products: [
        { id: 'prod-1', buy_price: 150000, stock: 10, is_active: true },
        { id: 'prod-inactive', buy_price: 50000, stock: 5, is_active: false },
      ],
      anggota: [
        { id: 'm-1', nrp: '001', nama: 'Anggota Satu', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'm-resigned', nrp: '(lama 1) 002', nama: 'Eks Anggota', status: 'nonaktif', membership_status: 'RESIGNED' },
      ],
      deposit_types: [
        { id: 'dt-p', code: 'POKOK', name: 'Simpanan Pokok' },
        { id: 'dt-w', code: 'WAJIB', name: 'Simpanan Wajib' },
        { id: 'dt-b', code: 'BELANJA', name: 'Simpanan Belanja' },
        { id: 'dt-l', code: 'LEBARAN', name: 'Simpanan Lebaran' },
      ],
      member_deposits: [
        { id: 'md-p', member_id: 'm-1', deposit_type_id: 'dt-p', balance: 0 },
        { id: 'md-w', member_id: 'm-1', deposit_type_id: 'dt-w', balance: 0 },
        { id: 'md-b', member_id: 'm-1', deposit_type_id: 'dt-b', balance: 0 },
        { id: 'md-l', member_id: 'm-1', deposit_type_id: 'dt-l', balance: 0 },
        { id: 'md-resigned', member_id: 'm-resigned', deposit_type_id: 'dt-p', balance: 999999 },
      ],
      deposit_transactions: [
        {
          id: 'tx-1',
          member_deposit_id: 'md-p',
          transaction_type: 'deposit',
          amount: 100000,
          created_at: '2026-01-10T00:00:00.000Z',
        },
        {
          id: 'tx-2',
          member_deposit_id: 'md-w',
          transaction_type: 'deposit',
          amount: 250000,
          created_at: '2026-11-01T00:00:00.000Z',
        },
        {
          id: 'tx-3',
          member_deposit_id: 'md-b',
          transaction_type: 'deposit',
          amount: 300000,
          created_at: '2026-11-05T00:00:00.000Z',
        },
        {
          id: 'tx-4',
          member_deposit_id: 'md-b',
          transaction_type: 'withdrawal',
          amount: 50000,
          created_at: '2026-11-15T00:00:00.000Z',
        },
        {
          id: 'tx-5',
          member_deposit_id: 'md-l',
          transaction_type: 'deposit',
          amount: 400000,
          created_at: '2026-11-20T00:00:00.000Z',
        },
        {
          id: 'tx-dec',
          member_deposit_id: 'md-l',
          transaction_type: 'deposit',
          amount: 900000,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
      loans: [
        {
          id: 'loan-1',
          member_id: 'm-1',
          amount: 2000000,
          principal_amount: 2000000,
          sisa_pinjaman: 1200000,
          status: 'active',
          disbursed_at: '2026-09-01',
        },
      ],
      loan_repayments: [
        {
          id: 'rep-oct',
          loan_id: 'loan-1',
          amount_paid: 300000,
          margin_portion: 40000,
          payment_date: '2026-10-25',
          payment_method: 'POTONG_GAJI',
        },
        {
          id: 'rep-nov',
          loan_id: 'loan-1',
          amount_paid: 300000,
          margin_portion: 50000,
          payment_date: '2026-11-25',
          payment_method: 'POTONG_GAJI',
        },
        {
          id: 'rep-dec',
          loan_id: 'loan-1',
          amount_paid: 200000,
          margin_portion: 30000,
          payment_date: '2026-12-10',
          payment_method: 'POTONG_GAJI',
        },
      ],
      store_credit_payments: [
        {
          id: 'scp-1',
          sale_id: 'sale-nov',
          amount: 100000,
          payment_date: '2026-11-22',
        },
      ],
      stock_opname_adjustments: [
        {
          id: 'op-1',
          qty_in: 1,
          qty_out: 0,
          unit_cost: 20000,
          created_at: '2026-11-18T10:00:00.000Z',
        },
      ],
    };

    mockFrom.mockImplementation((tableName: string) =>
      createTableMock(tables[tableName] || [])
    );

    const snap = await calculateMonthlySnapshot(2026, 11);

    expect(snap.openingCashBalance).toBe(5300000);
    expect(snap.monthlyCashIn).toBe(1000000);
    expect(snap.monthlyCashOut).toBe(150000);
    expect(snap.closingCashBalance).toBe(6150000);

    expect(snap.savingsPokok).toBe(100000);
    expect(snap.savingsWajib).toBe(250000);
    expect(snap.savingsBelanja).toBe(250000);
    expect(snap.savingsLebaran).toBe(400000);
    expect(snap.totalSavingsBalance).toBe(1000000);

    expect(snap.activeLoanCount).toBe(1);
    expect(snap.totalLoanReceivable).toBe(1400000);

    expect(snap.totalStoreCreditReceivable).toBe(300000);
    expect(snap.inventoryValuation).toBe(1500000);

    expect(snap.monthlyRevenue).toBe(1400000);
    expect(snap.monthlyCogs).toBe(750000);
    expect(snap.monthlyFinancingMargin).toBe(50000);
    expect(snap.monthlyOpnameImpact).toBe(20000);
    expect(snap.monthlyOpex).toBe(150000);
    expect(snap.monthlyNetShu).toBe(570000);

    expect(snap.ytdRevenue).toBe(1900000);
    expect(snap.ytdCogs).toBe(1050000);
    expect(snap.ytdFinancingMargin).toBe(90000);
    expect(snap.ytdOpex).toBe(350000);
    expect(snap.ytdNetShu).toBe(610000);

    // Bootstrap member summaries reconcile 100% with aggregates
    expect(snap.rollForwardSource).toEqual({
      fiscalYear: 2026,
      periodMonth: 11,
      mode: 'bootstrap',
    });
    expect(snap.memberSummaries).toHaveLength(1);
    expect(snap.memberSummaries?.[0]).toMatchObject({
      memberId: 'm-1',
      memberStatus: 'ACTIVE',
      closingPokok: 100000,
      closingWajib: 250000,
      closingBelanja: 250000,
      closingLebaran: 400000,
      closingSavingsTotal: 1000000,
      openingLoan: 1700000,
      newLoan: 0,
      paidLoan: 300000,
      closingLoan: 1400000,
      openingStoreCredit: 0,
      newStoreCredit: 400000,
      paidStoreCredit: 100000,
      closingStoreCredit: 300000,
      monthlyShopping: 1400000,
      ytdShopping: 1900000,
      monthlyLoanMargin: 50000,
      ytdLoanMargin: 90000,
    });
  });

  it('upserts monthly closing archive + member summaries in chunk-250 batches and NEVER writes to audit_logs', async () => {
    const monthlyClosingsBuilder = createTableMock([]);
    const mmsBuilder = createTableMock([]);

    mockFrom.mockImplementation((tableName: string) => {
      if (tableName === 'monthly_closings') return monthlyClosingsBuilder;
      if (tableName === 'monthly_member_summaries') return mmsBuilder;
      return createTableMock([]);
    });

    const bulkMembers = Array.from({ length: 260 }, (_, idx) => ({
      memberId: `m-${idx + 1}`,
      memberNrp: String(idx + 1).padStart(4, '0'),
      memberName: `Anggota ${idx + 1}`,
      memberStatus: 'ACTIVE' as const,
      openingPokok: 100000,
      inPokok: 0,
      outPokok: 0,
      closingPokok: 100000,
      openingWajib: 50000,
      inWajib: 25000,
      outWajib: 0,
      closingWajib: 75000,
      openingBelanja: 0,
      inBelanja: 0,
      outBelanja: 0,
      closingBelanja: 0,
      openingLebaran: 0,
      inLebaran: 0,
      outLebaran: 0,
      closingLebaran: 0,
      closingSavingsTotal: 175000,
      openingLoan: 0,
      newLoan: 0,
      paidLoan: 0,
      closingLoan: 0,
      openingStoreCredit: 0,
      newStoreCredit: 0,
      paidStoreCredit: 0,
      closingStoreCredit: 0,
      monthlyShopping: 0,
      ytdShopping: 0,
      monthlyLoanMargin: 0,
      ytdLoanMargin: 0,
    }));

    const saved = await saveMonthlyClosing({
      snapshot: {
        fiscalYear: 2026,
        periodMonth: 11,
        cutoffDate: '2026-11-30',
        openingCashBalance: 5300000,
        monthlyCashIn: 1000000,
        monthlyCashOut: 150000,
        closingCashBalance: 6150000,
        totalSavingsBalance: 260 * 175000,
        savingsPokok: 260 * 100000,
        savingsWajib: 260 * 75000,
        savingsBelanja: 0,
        savingsLebaran: 0,
        activeLoanCount: 0,
        totalLoanReceivable: 0,
        totalStoreCreditReceivable: 0,
        inventoryValuation: 1500000,
        monthlyRevenue: 1400000,
        monthlyCogs: 750000,
        monthlyGrossProfit: 650000,
        monthlyFinancingMargin: 50000,
        monthlyOpnameImpact: 20000,
        monthlyOpex: 150000,
        monthlyNetShu: 570000,
        ytdRevenue: 1900000,
        ytdCogs: 1050000,
        ytdGrossProfit: 850000,
        ytdFinancingMargin: 90000,
        ytdOpnameImpact: 20000,
        ytdOpex: 350000,
        ytdNetShu: 610000,
        memberSummaries: bulkMembers,
      },
      minutesNumber: 'BA-EVAL/2026/11',
      meetingDate: '2026-11-30',
      attendees: 'Ketua, Bendahara, Pengawas',
      evaluationNotes: 'Kas brankas sesuai fisik.',
    });

    expect(monthlyClosingsBuilder.upsert).toHaveBeenCalledTimes(1);
    expect(monthlyClosingsBuilder.__ops.upserts[0].payload).toMatchObject({
      monthly_opname_impact: 20000,
      ytd_revenue: 1900000,
      ytd_cogs: 1050000,
      ytd_financing_margin: 90000,
      ytd_opname_impact: 20000,
      ytd_opex: 350000,
    });
    expect(saved.fiscal_year).toBe(2026);
    expect(saved.period_month).toBe(11);
    expect(saved.minutes_number).toBe('BA-EVAL/2026/11');

    // Batch upsert 260 rows into chunks of 250 + 10
    expect(mmsBuilder.upsert).toHaveBeenCalledTimes(2);
    expect(mmsBuilder.__ops.upserts[0].payload).toHaveLength(250);
    expect(mmsBuilder.__ops.upserts[1].payload).toHaveLength(10);
    expect(mmsBuilder.__ops.upserts[0].options).toEqual({
      onConflict: 'fiscal_year,period_month,member_id',
    });

    // NO audit_logs writes whatsoever
    expect(mockInsertAuditLog).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalledWith('audit_logs');
  });

  it('fetches and sorts monthly closings for a fiscal year', async () => {
    mockFrom.mockImplementation((tableName: string) => {
      if (tableName === 'monthly_closings') {
        return createTableMock([
          { id: 'c-11', fiscal_year: 2026, period_month: 11, closing_cash_balance: 6150000 },
          { id: 'c-10', fiscal_year: 2026, period_month: 10, closing_cash_balance: 5300000 },
        ]);
      }
      return createTableMock([]);
    });

    const rows = await getMonthlyClosingsByYear(2026);
    expect(rows.map((r) => r.period_month)).toEqual([10, 11]);
  });

  it('performs month-to-month Roll-Forward (Oct -> Nov) and resets YTD on January (Dec Y-1 -> Jan Y)', async () => {
    const stateful = createStatefulMockDb({
      monthly_closings: [
        {
          id: 'c-2025-12',
          fiscal_year: 2025,
          period_month: 12,
          cutoff_date: '2025-12-31',
          opening_cash_balance: 7000000,
          monthly_cash_in: 1200000,
          monthly_cash_out: 200000,
          closing_cash_balance: 8000000,
          total_savings_balance: 1500000,
          savings_pokok: 500000,
          savings_wajib: 1000000,
          savings_belanja: 0,
          savings_lebaran: 0,
          active_loan_count: 1,
          total_loan_receivable: 600000,
          total_store_credit_receivable: 200000,
          inventory_valuation: 1000000,
          monthly_revenue: 400000,
          monthly_cogs: 250000,
          monthly_financing_margin: 30000,
          monthly_opname_impact: 0,
          monthly_opex: 50000,
          monthly_net_shu: 130000,
          ytd_revenue: 5000000,
          ytd_cogs: 3200000,
          ytd_financing_margin: 300000,
          ytd_opname_impact: 50000,
          ytd_opex: 650000,
          ytd_net_shu: 1500000,
        },
        {
          id: 'c-2026-10',
          fiscal_year: 2026,
          period_month: 10,
          cutoff_date: '2026-10-31',
          opening_cash_balance: 4000000,
          monthly_cash_in: 1500000,
          monthly_cash_out: 200000,
          closing_cash_balance: 5300000,
          total_savings_balance: 600000,
          savings_pokok: 100000,
          savings_wajib: 500000,
          savings_belanja: 0,
          savings_lebaran: 0,
          active_loan_count: 1,
          total_loan_receivable: 1700000,
          total_store_credit_receivable: 100000,
          inventory_valuation: 1500000,
          monthly_revenue: 500000,
          monthly_cogs: 300000,
          monthly_financing_margin: 40000,
          monthly_opname_impact: 0,
          monthly_opex: 200000,
          monthly_net_shu: 40000,
          ytd_revenue: 2500000,
          ytd_cogs: 1500000,
          ytd_financing_margin: 200000,
          ytd_opname_impact: 10000,
          ytd_opex: 400000,
          ytd_net_shu: 810000,
        },
      ],
      monthly_member_summaries: [
        {
          id: 'mms-2025-12-m1',
          fiscal_year: 2025,
          period_month: 12,
          member_id: 'm-1',
          member_nrp: '0001',
          member_name: 'Budi Santoso',
          member_status: 'ACTIVE',
          closing_pokok: 500000,
          closing_wajib: 1000000,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 1500000,
          closing_loan: 600000,
          closing_store_credit: 200000,
          ytd_shopping: 3000000,
          ytd_loan_margin: 200000,
        },
        {
          id: 'mms-2026-10-m1',
          fiscal_year: 2026,
          period_month: 10,
          member_id: 'm-1',
          member_nrp: '0001',
          member_name: 'Budi Santoso',
          member_status: 'ACTIVE',
          closing_pokok: 100000,
          closing_wajib: 500000,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 600000,
          closing_loan: 1700000,
          closing_store_credit: 100000,
          ytd_shopping: 2000000,
          ytd_loan_margin: 200000,
        },
      ],
      anggota: [
        { id: 'm-1', nrp: '0001', nama: 'Budi Santoso', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [
        { id: 'dt-w', code: 'WAJIB', name: 'Simpanan Wajib' },
      ],
      member_deposits: [
        { id: 'md-w', member_id: 'm-1', deposit_type_id: 'dt-w', balance: 0 },
      ],
      deposit_transactions: [
        {
          id: 'tx-jan',
          member_deposit_id: 'md-w',
          transaction_type: 'deposit',
          amount: 100000,
          created_at: '2026-01-15T00:00:00.000Z',
        },
        {
          id: 'tx-nov',
          member_deposit_id: 'md-w',
          transaction_type: 'deposit',
          amount: 150000,
          created_at: '2026-11-05T00:00:00.000Z',
        },
      ],
      cash_flow: [
        // Stale prior cash flow should NOT be added to Nov opening when Oct archive exists
        { id: 'cf-old', created_at: '2026-10-10T00:00:00.000Z', category: 'SETORAN_SIMPANAN', direction: 'in', amount: 9999999 },
        { id: 'cf-jan', created_at: '2026-01-20T00:00:00.000Z', category: 'penjualan_tunai', direction: 'in', amount: 500000, reference_id: 's-jan' },
        { id: 'cf-nov', created_at: '2026-11-10T00:00:00.000Z', category: 'penjualan_tunai', direction: 'in', amount: 1000000, reference_id: 's-nov' },
        { id: 'cf-nov-opex', created_at: '2026-11-12T00:00:00.000Z', category: 'beban_operasional', direction: 'out', amount: 150000 },
      ],
      sales: [
        { id: 's-jan', member_id: 'm-1', total_amount: 500000, paid_cash: 500000, paid_credit: 0, sale_status: 'completed', created_at: '2026-01-20T00:00:00.000Z' },
        { id: 's-nov', member_id: 'm-1', total_amount: 1400000, paid_cash: 1000000, paid_credit: 400000, sale_status: 'completed', created_at: '2026-11-10T00:00:00.000Z' },
      ],
      sale_items: [
        { sale_id: 's-jan', product_id: 'p-1', quantity: 2 },
        { sale_id: 's-nov', product_id: 'p-1', quantity: 5 },
      ],
      products: [{ id: 'p-1', buy_price: 150000, stock: 10, is_active: true }],
      loans: [
        { id: 'l-2025', member_id: 'm-1', principal_amount: 600000, sisa_pinjaman: 0, status: 'paid_off', disbursed_at: '2025-10-01' },
        { id: 'l-1', member_id: 'm-1', principal_amount: 2000000, sisa_pinjaman: 1400000, status: 'active', disbursed_at: '2026-06-01' },
      ],
      loan_repayments: [
        { id: 'r-jan', loan_id: 'l-2025', amount_paid: 100000, margin_portion: 10000, payment_date: '2026-01-25', payment_method: 'POTONG_GAJI' },
        { id: 'r-nov', loan_id: 'l-1', amount_paid: 300000, margin_portion: 50000, payment_date: '2026-11-25', payment_method: 'POTONG_GAJI' },
      ],
      store_credit_payments: [
        { id: 'scp-nov', sale_id: 's-nov', amount: 50000, payment_date: '2026-11-22' },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    // 1. Oct -> Nov Roll-Forward
    const novSnap = await calculateMonthlySnapshot(2026, 11);
    expect(novSnap.rollForwardSource).toEqual({
      fiscalYear: 2026,
      periodMonth: 10,
      mode: 'roll_forward',
    });
    expect(novSnap.openingCashBalance).toBe(5300000);
    expect(novSnap.monthlyCashIn).toBe(1000000);
    expect(novSnap.monthlyCashOut).toBe(150000);
    expect(novSnap.closingCashBalance).toBe(6150000);
    expect(novSnap.ytdRevenue).toBe(2500000 + 1400000);
    expect(novSnap.ytdCogs).toBe(1500000 + 750000);
    expect(novSnap.ytdFinancingMargin).toBe(200000 + 50000);
    expect(novSnap.ytdOpex).toBe(400000 + 150000);
    expect(novSnap.monthlyNetShu).toBe(550000);
    expect(novSnap.ytdNetShu).toBe(1360000);
    expect(novSnap.memberSummaries?.[0]).toMatchObject({
      openingPokok: 100000,
      openingWajib: 500000,
      inWajib: 150000,
      closingWajib: 650000,
      closingSavingsTotal: 750000,
      openingLoan: 1700000,
      paidLoan: 300000,
      closingLoan: 1400000,
      openingStoreCredit: 100000,
      newStoreCredit: 400000,
      paidStoreCredit: 50000,
      closingStoreCredit: 450000,
      monthlyShopping: 1400000,
      ytdShopping: 3400000,
      monthlyLoanMargin: 50000,
      ytdLoanMargin: 250000,
    });

    // 2. Dec 2025 -> Jan 2026 Roll-Forward with YTD Reset
    const janSnap = await calculateMonthlySnapshot(2026, 1);
    expect(janSnap.rollForwardSource).toEqual({
      fiscalYear: 2025,
      periodMonth: 12,
      mode: 'roll_forward',
    });
    expect(janSnap.openingCashBalance).toBe(8000000);
    expect(janSnap.closingCashBalance).toBe(8500000);
    // Aggregate YTD resets to Month 1
    expect(janSnap.ytdRevenue).toBe(janSnap.monthlyRevenue);
    expect(janSnap.ytdCogs).toBe(janSnap.monthlyCogs);
    expect(janSnap.ytdFinancingMargin).toBe(janSnap.monthlyFinancingMargin);
    expect(janSnap.ytdNetShu).toBe(janSnap.monthlyNetShu);
    // Member opening comes from Dec 2025 closing, while member YTD resets to Jan
    expect(janSnap.memberSummaries?.[0]).toMatchObject({
      openingPokok: 500000,
      openingWajib: 1000000,
      inWajib: 100000,
      closingWajib: 1100000,
      openingLoan: 600000,
      paidLoan: 100000,
      closingLoan: 500000,
      openingStoreCredit: 200000,
      ytdShopping: 500000,
      ytdLoanMargin: 10000,
    });
  });

  it('falls back safely when M-1 archive is legacy pre-Phase-98 (zeroed YTD cols & empty member summaries)', async () => {
    const stateful = createStatefulMockDb({
      monthly_closings: [
        {
          id: 'legacy-oct',
          fiscal_year: 2026,
          period_month: 10,
          cutoff_date: '2026-10-31',
          closing_cash_balance: 5300000,
          monthly_revenue: 500000,
          monthly_cogs: 300000,
          monthly_financing_margin: 40000,
          monthly_opex: 200000,
          monthly_net_shu: 40000,
          ytd_net_shu: 40000,
          // Legacy pre-Phase-98 columns default to 0
          ytd_revenue: 0,
          ytd_cogs: 0,
          ytd_financing_margin: 0,
          ytd_opname_impact: 0,
          ytd_opex: 0,
        },
      ],
      monthly_member_summaries: [],
      anggota: [
        { id: 'm-1', nrp: '0001', nama: 'Anggota Legacy', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [{ id: 'dt-p', code: 'POKOK', name: 'Simpanan Pokok' }],
      member_deposits: [{ id: 'md-p', member_id: 'm-1', deposit_type_id: 'dt-p', balance: 0 }],
      deposit_transactions: [
        { id: 'tx-1', member_deposit_id: 'md-p', transaction_type: 'deposit', amount: 100000, created_at: '2026-01-10T00:00:00.000Z' },
      ],
      cash_flow: [
        { id: 'cf-opex-oct', created_at: '2026-10-20T00:00:00.000Z', category: 'beban_operasional', direction: 'out', amount: 200000 },
        { id: 'cf-nov', created_at: '2026-11-10T00:00:00.000Z', category: 'penjualan_tunai', direction: 'in', amount: 1400000, reference_id: 's-nov' },
        { id: 'cf-opex-nov', created_at: '2026-11-12T00:00:00.000Z', category: 'beban_operasional', direction: 'out', amount: 150000 },
      ],
      sales: [
        { id: 's-oct', member_id: 'm-1', total_amount: 500000, paid_cash: 500000, paid_credit: 0, sale_status: 'completed', created_at: '2026-10-05T00:00:00.000Z' },
        { id: 's-nov', member_id: 'm-1', total_amount: 1400000, paid_cash: 1400000, paid_credit: 0, sale_status: 'completed', created_at: '2026-11-10T00:00:00.000Z' },
      ],
      sale_items: [
        { sale_id: 's-oct', product_id: 'p-1', quantity: 2 },
        { sale_id: 's-nov', product_id: 'p-1', quantity: 5 },
      ],
      products: [{ id: 'p-1', buy_price: 150000, stock: 10, is_active: true }],
      loans: [],
      loan_repayments: [],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const snap = await calculateMonthlySnapshot(2026, 11);

    expect(snap.rollForwardSource).toEqual({
      fiscalYear: 2026,
      periodMonth: 11,
      mode: 'bootstrap',
    });
    expect(snap.openingCashBalance).toBe(5300000);
    expect(snap.totalSavingsBalance).toBe(100000);
    // Full YTD recovered via 1 Jan..Nov 30 scan instead of adding onto 0
    expect(snap.ytdRevenue).toBe(1900000);
    expect(snap.ytdCogs).toBe(1050000);
    expect(snap.ytdOpex).toBe(350000);
    expect(snap.ytdNetShu).toBe(500000);
    expect(snap.memberSummaries?.[0]).toMatchObject({
      openingPokok: 100000,
      closingPokok: 100000,
      ytdShopping: 1900000,
    });
  });

  it('synthesizes clearance outflows for RESIGNED members in clearing month (zero closing) and omits them in M+1', async () => {
    const stateful = createStatefulMockDb({
      monthly_closings: [
        {
          id: 'c-oct',
          fiscal_year: 2026,
          period_month: 10,
          cutoff_date: '2026-10-31',
          closing_cash_balance: 2000000,
          ytd_revenue: 100000,
          ytd_cogs: 0,
          ytd_financing_margin: 0,
          ytd_opname_impact: 0,
          ytd_opex: 0,
          ytd_net_shu: 100000,
        },
      ],
      monthly_member_summaries: [
        {
          id: 'mms-oct-keluar',
          fiscal_year: 2026,
          period_month: 10,
          member_id: 'm-keluar',
          member_nrp: '00010062',
          member_name: 'Budi Keluar',
          member_status: 'ACTIVE',
          closing_pokok: 100000,
          closing_wajib: 200000,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 300000,
          closing_loan: 150000,
          closing_store_credit: 50000,
          ytd_shopping: 200000,
          ytd_loan_margin: 0,
        },
        {
          id: 'mms-oct-future',
          fiscal_year: 2026,
          period_month: 10,
          member_id: 'm-future',
          member_nrp: '00020001',
          member_name: 'Sari Keluar Desember',
          member_status: 'ACTIVE',
          closing_pokok: 100000,
          closing_wajib: 100000,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 200000,
          closing_loan: 0,
          closing_store_credit: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        },
      ],
      anggota: [
        {
          id: 'm-keluar',
          nrp: '(lama 1) 00010062',
          nama: 'Budi Keluar',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
          updated_at: '2026-11-20T10:00:00.000Z',
        },
        {
          id: 'm-future',
          nrp: '(lama 1) 00020001',
          nama: 'Sari Keluar Desember',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
          updated_at: '2026-12-10T10:00:00.000Z',
        },
      ],
      member_clearance_logs: [
        { anggota_id: 'm-keluar', created_at: '2026-11-20T10:00:00.000Z' },
        { anggota_id: 'm-future', created_at: '2026-12-10T10:00:00.000Z' },
      ],
      cash_flow: [
        {
          id: 'cf-klr-nov',
          created_at: '2026-11-20T10:00:00.000Z',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 100000,
          reference_id: 'm-keluar',
        },
      ],
      loans: [
        {
          id: 'l-keluar',
          member_id: 'm-keluar',
          principal_amount: 150000,
          sisa_pinjaman: 0,
          status: 'completed',
          disbursed_at: '2026-09-01',
        },
      ],
      loan_repayments: [
        {
          id: 'rep-klr',
          loan_id: 'l-keluar',
          amount_paid: 150000,
          payment_date: '2026-11-20',
          payment_method: 'POTONG_SIMPANAN_KLIRING',
        },
      ],
      deposit_transactions: [],
      member_deposits: [],
      deposit_types: [],
      sales: [],
      store_credit_payments: [],
      products: [],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const novSnap = await calculateMonthlySnapshot(2026, 11);
    const novKeluar = novSnap.memberSummaries?.find((m) => m.memberId === 'm-keluar');
    const novFuture = novSnap.memberSummaries?.find((m) => m.memberId === 'm-future');

    // m-keluar cleared in Nov -> RESIGNED row with synthesized out & 0 closing
    expect(novKeluar).toMatchObject({
      memberNrp: '00010062',
      memberStatus: 'RESIGNED',
      openingPokok: 100000,
      outPokok: 100000,
      closingPokok: 0,
      openingWajib: 200000,
      outWajib: 200000,
      closingWajib: 0,
      closingSavingsTotal: 0,
      openingLoan: 150000,
      paidLoan: 150000,
      closingLoan: 0,
      openingStoreCredit: 50000,
      paidStoreCredit: 50000,
      closingStoreCredit: 0,
    });

    // m-future clears in Dec -> still ACTIVE in Nov
    expect(novFuture).toMatchObject({
      memberNrp: '00020001',
      memberStatus: 'ACTIVE',
      closingSavingsTotal: 200000,
    });
    expect(novSnap.totalSavingsBalance).toBe(200000);
    expect(novSnap.totalLoanReceivable).toBe(0);
    expect(novSnap.totalStoreCreditReceivable).toBe(0);

    await saveMonthlyClosing({ snapshot: novSnap });

    // M+1 (December): m-keluar (already cleared with 0 closing in Nov) is omitted; m-future clears in Dec
    const decSnap = await calculateMonthlySnapshot(2026, 12);
    expect(decSnap.memberSummaries?.find((m) => m.memberId === 'm-keluar')).toBeUndefined();
    expect(decSnap.memberSummaries?.find((m) => m.memberId === 'm-future')).toMatchObject({
      memberStatus: 'RESIGNED',
      outPokok: 100000,
      outWajib: 100000,
      closingSavingsTotal: 0,
    });
    expect(decSnap.totalSavingsBalance).toBe(0);
  });

  it('reconciles TOPUP_COMPENSATION, historical paid_off loans, SALDO_AWAL_MIGRASI deduplication, and cross-month store_credit_payments', async () => {
    const stateful = createStatefulMockDb({
      monthly_closings: [
        {
          id: 'c-oct',
          fiscal_year: 2026,
          period_month: 10,
          cutoff_date: '2026-10-31',
          closing_cash_balance: 3000000,
          total_store_credit_receivable: 400000,
          ytd_revenue: 400000,
          ytd_cogs: 200000,
          ytd_financing_margin: 50000,
          ytd_opname_impact: 0,
          ytd_opex: 0,
          ytd_net_shu: 250000,
        },
      ],
      monthly_member_summaries: [
        {
          id: 'mms-oct-m1',
          fiscal_year: 2026,
          period_month: 10,
          member_id: 'm-1',
          member_nrp: '0001',
          member_name: 'Debitur Topup',
          member_status: 'ACTIVE',
          closing_pokok: 100000,
          closing_wajib: 0,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 100000,
          closing_loan: 2650000, // Loan A (800k) + Loan B (600k) + Loan C (1,250k)
          closing_store_credit: 400000,
          ytd_shopping: 400000,
          ytd_loan_margin: 50000,
        },
      ],
      anggota: [
        { id: 'm-1', nrp: '0001', nama: 'Debitur Topup', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      loans: [
        // Loan A: paid_off in Nov via TOPUP_COMPENSATION (800k) while Loan D (1,500k) disbursed
        {
          id: 'loan-a',
          member_id: 'm-1',
          principal_amount: 1000000,
          sisa_pinjaman: 0,
          status: 'paid_off',
          disbursed_at: '2026-09-01',
        },
        // Loan B: still active in Nov (600k), paid off later in Dec
        {
          id: 'loan-b',
          member_id: 'm-1',
          principal_amount: 600000,
          sisa_pinjaman: 0,
          status: 'paid_off',
          disbursed_at: '2026-10-01',
        },
        // Loan C: has redundant legacy SALDO_AWAL lump sum + per-period SALDO_AWAL_MIGRASI
        {
          id: 'loan-c',
          member_id: 'm-1',
          principal_amount: 1500000,
          sisa_pinjaman: 1000000,
          status: 'active',
          disbursed_at: '2026-08-01',
        },
        // Loan D: new top-up loan in Nov
        {
          id: 'loan-d',
          member_id: 'm-1',
          principal_amount: 1500000,
          sisa_pinjaman: 1500000,
          status: 'active',
          disbursed_at: '2026-11-10',
        },
      ],
      loan_repayments: [
        {
          id: 'rep-a-oct',
          loan_id: 'loan-a',
          amount_paid: 200000,
          margin_portion: 20000,
          payment_date: '2026-10-15',
          payment_method: 'POTONG_GAJI',
        },
        {
          id: 'rep-a-topup',
          loan_id: 'loan-a',
          amount_paid: 800000,
          margin_portion: 80000, // MUST be excluded from SHU margin!
          transaction_date: '2026-11-10',
          payment_date: '2026-11-10',
          payment_method: 'Kompensasi Top-Up',
        },
        {
          id: 'rep-b-dec',
          loan_id: 'loan-b',
          amount_paid: 600000,
          margin_portion: 30000,
          payment_date: '2026-12-05',
          payment_method: 'POTONG_GAJI',
        },
        {
          id: 'rep-c-legacy-lump',
          loan_id: 'loan-c',
          schedule_id: null,
          amount_paid: 500000,
          payment_date: '2026-11-01',
          payment_method: 'SALDO_AWAL',
          notes: 'Total terangsur saldo awal',
        },
        {
          id: 'rep-c-mig-1',
          loan_id: 'loan-c',
          amount_paid: 250000,
          margin_portion: 0,
          payment_date: '2026-09-25',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: 'KW-MIGRASI/LN-C/B1',
        },
        {
          id: 'rep-c-mig-2',
          loan_id: 'loan-c',
          amount_paid: 250000,
          margin_portion: 15000,
          payment_date: '2026-11-25',
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: 'KW-MIGRASI/LN-C/B2',
        },
      ],
      // Old credit sale from Sep resolved via fetchInChunks when Nov sales query only returns Nov
      sales: [
        {
          id: 'sale-sep-old',
          member_id: 'm-1',
          total_amount: 400000,
          paid_cash: 0,
          paid_credit: 400000,
          sale_status: 'completed',
          created_at: '2026-09-10T10:00:00.000Z',
        },
      ],
      store_credit_payments: [
        {
          id: 'scp-nov-cross',
          sale_id: 'sale-sep-old',
          amount: 150000,
          payment_date: '2026-11-18',
        },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const snap = await calculateMonthlySnapshot(2026, 11);
    const m1 = snap.memberSummaries?.[0];

    expect(m1).toBeDefined();
    // opening (2,650k) + new (1,500k Loan D) - paid (800k TOPUP + 250k SALDO_AWAL_MIGRASI = 1,050k) = 3,100k
    expect(m1?.openingLoan).toBe(2650000);
    expect(m1?.newLoan).toBe(1500000);
    expect(m1?.paidLoan).toBe(1050000);
    expect(m1?.closingLoan).toBe(3100000);
    expect((m1?.openingLoan || 0) + (m1?.newLoan || 0) - (m1?.paidLoan || 0)).toBe(
      m1?.closingLoan
    );
    expect(snap.totalLoanReceivable).toBe(3100000);
    // Active loans at Nov 30: Loan B (600k) + Loan C (1,000k) + Loan D (1,500k) = 3
    expect(snap.activeLoanCount).toBe(3);

    // TOPUP_COMPENSATION margin (80k) must NOT be counted in SHU margin; only rep-c-mig-2 (15k) counts
    expect(snap.monthlyFinancingMargin).toBe(15000);
    expect(m1?.monthlyLoanMargin).toBe(15000);

    // Cross-month store_credit_payments resolved sale-sep-old -> m-1
    expect(m1?.openingStoreCredit).toBe(400000);
    expect(m1?.paidStoreCredit).toBe(150000);
    expect(m1?.closingStoreCredit).toBe(250000);
    expect(snap.totalStoreCreditReceivable).toBe(250000);
  });

  it('rejects out-of-sequence month approval with exact Indonesian validation message', async () => {
    const stateful = createStatefulMockDb({
      monthly_closings: [
        {
          id: 'c-jan',
          fiscal_year: 2026,
          period_month: 1,
          cutoff_date: '2026-01-31',
          closing_cash_balance: 1000000,
        },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    await expect(
      saveMonthlyClosing({
        snapshot: {
          fiscalYear: 2026,
          periodMonth: 3,
          cutoffDate: '2026-03-31',
          openingCashBalance: 1000000,
          monthlyCashIn: 0,
          monthlyCashOut: 0,
          closingCashBalance: 1000000,
          totalSavingsBalance: 0,
          savingsPokok: 0,
          savingsWajib: 0,
          savingsBelanja: 0,
          savingsLebaran: 0,
          activeLoanCount: 0,
          totalLoanReceivable: 0,
          totalStoreCreditReceivable: 0,
          inventoryValuation: 0,
          monthlyRevenue: 0,
          monthlyCogs: 0,
          monthlyGrossProfit: 0,
          monthlyFinancingMargin: 0,
          monthlyOpnameImpact: 0,
          monthlyOpex: 0,
          monthlyNetShu: 0,
          ytdRevenue: 0,
          ytdCogs: 0,
          ytdGrossProfit: 0,
          ytdFinancingMargin: 0,
          ytdOpnameImpact: 0,
          ytdOpex: 0,
          ytdNetShu: 0,
          memberSummaries: [],
        },
      })
    ).rejects.toThrow(
      'Harap sahkan Rekap Akhir Bulan Februari terlebih dahulu agar estafet saldo awal berurutan.'
    );
  });

  it('runs Soft Archive Cascade Refresh for subsequent months M+1..12 while preserving their minutes metadata', async () => {
    const stateful = createStatefulMockDb({
      monthly_closings: [
        {
          id: 'c-oct',
          fiscal_year: 2026,
          period_month: 10,
          cutoff_date: '2026-10-31',
          opening_cash_balance: 0,
          monthly_cash_in: 1000000,
          monthly_cash_out: 0,
          closing_cash_balance: 1000000,
          total_savings_balance: 1000000,
          savings_pokok: 1000000,
          savings_wajib: 0,
          savings_belanja: 0,
          savings_lebaran: 0,
          active_loan_count: 0,
          total_loan_receivable: 0,
          total_store_credit_receivable: 0,
          inventory_valuation: 0,
          monthly_revenue: 0,
          monthly_cogs: 0,
          monthly_financing_margin: 0,
          monthly_opname_impact: 0,
          monthly_opex: 0,
          monthly_net_shu: 0,
          ytd_revenue: 0,
          ytd_cogs: 0,
          ytd_financing_margin: 0,
          ytd_opname_impact: 0,
          ytd_opex: 0,
          ytd_net_shu: 0,
          minutes_number: 'BA-OKT',
        },
        {
          id: 'c-nov',
          fiscal_year: 2026,
          period_month: 11,
          cutoff_date: '2026-11-30',
          opening_cash_balance: 1000000,
          monthly_cash_in: 0,
          monthly_cash_out: 0,
          closing_cash_balance: 1000000,
          total_savings_balance: 1000000,
          savings_pokok: 1000000,
          savings_wajib: 0,
          savings_belanja: 0,
          savings_lebaran: 0,
          active_loan_count: 0,
          total_loan_receivable: 0,
          total_store_credit_receivable: 0,
          inventory_valuation: 0,
          monthly_revenue: 0,
          monthly_cogs: 0,
          monthly_financing_margin: 0,
          monthly_opname_impact: 0,
          monthly_opex: 0,
          monthly_net_shu: 0,
          ytd_revenue: 0,
          ytd_cogs: 0,
          ytd_financing_margin: 0,
          ytd_opname_impact: 0,
          ytd_opex: 0,
          ytd_net_shu: 0,
          minutes_number: 'BA-NOV-ASLI',
        },
        {
          id: 'c-dec',
          fiscal_year: 2026,
          period_month: 12,
          cutoff_date: '2026-12-31',
          opening_cash_balance: 1000000,
          monthly_cash_in: 200000,
          monthly_cash_out: 0,
          closing_cash_balance: 1200000,
          total_savings_balance: 1200000,
          savings_pokok: 1000000,
          savings_wajib: 200000,
          savings_belanja: 0,
          savings_lebaran: 0,
          active_loan_count: 0,
          total_loan_receivable: 0,
          total_store_credit_receivable: 0,
          inventory_valuation: 0,
          monthly_revenue: 0,
          monthly_cogs: 0,
          monthly_financing_margin: 0,
          monthly_opname_impact: 0,
          monthly_opex: 0,
          monthly_net_shu: 0,
          ytd_revenue: 0,
          ytd_cogs: 0,
          ytd_financing_margin: 0,
          ytd_opname_impact: 0,
          ytd_opex: 0,
          ytd_net_shu: 0,
          minutes_number: 'BA-DES-2026',
          meeting_date: '2026-12-31',
          attendees: 'Pengurus Lengkap',
          evaluation_notes: 'Catatan Khusus Desember',
        },
      ],
      monthly_member_summaries: [
        {
          id: 'mms-oct-m1',
          fiscal_year: 2026,
          period_month: 10,
          member_id: 'm-1',
          member_nrp: '0001',
          member_name: 'Anggota Cascade',
          member_status: 'ACTIVE',
          closing_pokok: 1000000,
          closing_wajib: 0,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 1000000,
          closing_loan: 0,
          closing_store_credit: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        },
        {
          id: 'mms-nov-m1',
          fiscal_year: 2026,
          period_month: 11,
          member_id: 'm-1',
          member_nrp: '0001',
          member_name: 'Anggota Cascade',
          member_status: 'ACTIVE',
          closing_pokok: 1000000,
          closing_wajib: 0,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 1000000,
          closing_loan: 0,
          closing_store_credit: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        },
        {
          id: 'mms-dec-m1',
          fiscal_year: 2026,
          period_month: 12,
          member_id: 'm-1',
          member_nrp: '0001',
          member_name: 'Anggota Cascade',
          member_status: 'ACTIVE',
          closing_pokok: 1000000,
          closing_wajib: 200000,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 1200000,
          closing_loan: 0,
          closing_store_credit: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        },
        {
          id: 'mms-dec-stale',
          fiscal_year: 2026,
          period_month: 12,
          member_id: 'm-stale',
          member_nrp: '9999',
          member_name: 'Eks Anggota Basi',
          member_status: 'RESIGNED',
          closing_pokok: 0,
          closing_wajib: 0,
          closing_belanja: 0,
          closing_lebaran: 0,
          closing_savings_total: 0,
          closing_loan: 0,
          closing_store_credit: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        },
      ],
      anggota: [
        { id: 'm-1', nrp: '0001', nama: 'Anggota Cascade', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [{ id: 'dt-w', code: 'WAJIB', name: 'Simpanan Wajib' }],
      member_deposits: [{ id: 'md-w', member_id: 'm-1', deposit_type_id: 'dt-w', balance: 0 }],
      deposit_transactions: [
        // Late-posted deposit in November (+500k) and regular deposit in December (+200k)
        { id: 'tx-nov-late', member_deposit_id: 'md-w', transaction_type: 'deposit', amount: 500000, created_at: '2026-11-28T10:00:00.000Z' },
        { id: 'tx-dec', member_deposit_id: 'md-w', transaction_type: 'deposit', amount: 200000, created_at: '2026-12-15T10:00:00.000Z' },
      ],
      cash_flow: [
        { id: 'cf-nov-late', created_at: '2026-11-28T10:00:00.000Z', category: 'SETORAN_SIMPANAN', direction: 'in', amount: 500000 },
        { id: 'cf-dec', created_at: '2026-12-15T10:00:00.000Z', category: 'SETORAN_SIMPANAN', direction: 'in', amount: 200000 },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const updatedNovSnap = await calculateMonthlySnapshot(2026, 11);
    expect(updatedNovSnap.closingCashBalance).toBe(1500000);
    expect(updatedNovSnap.savingsWajib).toBe(500000);

    await saveMonthlyClosing({
      snapshot: updatedNovSnap,
      minutesNumber: 'BA-NOV-REVISI',
      meetingDate: '2026-11-30',
      attendees: 'Tim Revisi',
      evaluationNotes: 'Koreksi setoran Nov.',
    });

    const yearClosings = await getMonthlyClosingsByYear(2026);
    const decArchive = yearClosings.find((c) => c.period_month === 12);
    expect(decArchive).toBeDefined();
    // Cascaded balances updated (+500k carried from Nov into Dec)
    expect(decArchive?.opening_cash_balance).toBe(1500000);
    expect(decArchive?.closing_cash_balance).toBe(1700000);
    expect(decArchive?.savings_wajib).toBe(700000);
    expect(decArchive?.total_savings_balance).toBe(1700000);
    // Original December minutes metadata MUST stay intact
    expect(decArchive?.minutes_number).toBe('BA-DES-2026');
    expect(decArchive?.meeting_date).toBe('2026-12-31');
    expect(decArchive?.attendees).toBe('Pengurus Lengkap');
    expect(decArchive?.evaluation_notes).toBe('Catatan Khusus Desember');

    const decMembers = await getMonthlyMemberSummaries(2026, 12);
    expect(decMembers).toHaveLength(1);
    expect(decMembers[0]).toMatchObject({
      member_id: 'm-1',
      opening_wajib: 500000,
      in_wajib: 200000,
      closing_wajib: 700000,
      closing_savings_total: 1700000,
    });
    expect(stateful.opsByTable.monthly_member_summaries.deletes.length).toBeGreaterThan(0);
    expect(mockInsertAuditLog).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalledWith('audit_logs');
  });

  it('books backdated Jan 2026 savings & cash_flow (created_at in Nov 2026) into Jan 2026 snapshot and excludes them from Nov 2026', async () => {
    const stateful = createStatefulMockDb({
      anggota: [
        { id: 'm-1', nrp: '00050543', nama: 'Bagus Budi', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [{ id: 'dt-w', code: 'WAJIB', name: 'Simpanan Wajib' }],
      member_deposits: [{ id: 'md-w', member_id: 'm-1', deposit_type_id: 'dt-w', balance: 450000 }],
      deposit_transactions: [
        {
          id: 'tx-jan-backdated',
          member_deposit_id: 'md-w',
          transaction_type: 'deposit',
          amount: 450000,
          for_year: 2026,
          for_month: 1,
          transaction_date: '2026-01-31',
          created_at: '2026-11-30T10:00:00.000Z',
        },
      ],
      cash_flow: [
        {
          id: 'cf-56497e2c',
          category: 'SETORAN_ANGGOTA',
          direction: 'in',
          amount: 450000,
          transaction_date: '2026-01-31',
          created_at: '2026-11-30T10:00:00.000Z',
        },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const janSnap = await calculateMonthlySnapshot(2026, 1);
    expect(janSnap.monthlyCashIn).toBe(450000);
    expect(janSnap.closingCashBalance).toBe(450000);
    expect(janSnap.savingsWajib).toBe(450000);
    expect(janSnap.memberSummaries?.[0]).toMatchObject({
      openingWajib: 0,
      inWajib: 450000,
      closingWajib: 450000,
    });

    const novSnap = await calculateMonthlySnapshot(2026, 11);
    expect(novSnap.openingCashBalance).toBe(450000);
    expect(novSnap.monthlyCashIn).toBe(0);
    expect(novSnap.closingCashBalance).toBe(450000);
    expect(novSnap.savingsWajib).toBe(450000);
    expect(novSnap.memberSummaries?.[0]).toMatchObject({
      openingWajib: 450000,
      inWajib: 0,
      closingWajib: 450000,
    });
  });

  it('routes SALDO_AWAL_SIMPANAN on month start into openingCashBalance instead of monthlyCashIn', async () => {
    const stateful = createStatefulMockDb({
      anggota: [
        { id: 'm-1', nrp: '00050543', nama: 'Bagus Budi', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [{ id: 'dt-w', code: 'WAJIB', name: 'Simpanan Wajib' }],
      member_deposits: [{ id: 'md-w', member_id: 'm-1', deposit_type_id: 'dt-w', balance: 4060000 }],
      deposit_transactions: [],
      cash_flow: [
        {
          id: 'cf-open-jan',
          category: 'SALDO_AWAL_SIMPANAN',
          direction: 'in',
          amount: 3610000,
          transaction_date: '2026-01-01',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'cf-setoran-jan',
          category: 'SETORAN_SIMPANAN',
          direction: 'in',
          amount: 450000,
          transaction_date: '2026-01-31',
          created_at: '2026-01-31T09:00:00.000Z',
        },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const janSnap = await calculateMonthlySnapshot(2026, 1);
    expect(janSnap.openingCashBalance).toBe(3610000);
    expect(janSnap.monthlyCashIn).toBe(450000);
    expect(janSnap.monthlyCashOut).toBe(0);
    expect(janSnap.closingCashBalance).toBe(4060000);
  });

  it('books backdated Jan 2026 loan repayment (payment_date in Nov 2026) and opening-balance loan into Jan 2026 instead of Nov 2026', async () => {
    const stateful = createStatefulMockDb({
      anggota: [
        { id: 'm-1', nrp: '00050543', nama: 'Bagus Budi', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [],
      member_deposits: [],
      deposit_transactions: [],
      loans: [
        {
          id: 'loan-opening-jan',
          loan_number: 'SALDO-AWAL-00050543-BRG',
          member_id: 'm-1',
          principal_amount: 2200000,
          cost_price: 2000000,
          markup_amount: 200000,
          sisa_pinjaman: 1650000,
          status: 'active',
          disbursed_at: '2026-01-01',
          transaction_date: '2026-01-01',
          notes: 'Saldo Awal Pinjaman',
        },
      ],
      loan_repayments: [
        {
          id: 'rep-jan-backdated',
          loan_id: 'loan-opening-jan',
          amount_paid: 550000,
          principal_portion: 500000,
          margin_portion: 50000,
          period_year: 2026,
          period_month: 1,
          transaction_date: '2026-01-31',
          payment_date: '2026-11-15T09:00:00.000Z',
          payment_method: 'POTONG_GAJI',
        },
      ],
      cash_flow: [
        {
          id: 'cf-angsuran-jan',
          category: 'angsuran_pinjaman',
          direction: 'in',
          amount: 550000,
          reference_id: 'rep-jan-backdated',
          transaction_date: '2026-01-31',
          created_at: '2026-11-15T09:00:00.000Z',
        },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const janSnap = await calculateMonthlySnapshot(2026, 1);
    expect(janSnap.monthlyCashIn).toBe(550000);
    expect(janSnap.closingCashBalance).toBe(550000);
    expect(janSnap.monthlyFinancingMargin).toBe(50000);
    expect(janSnap.totalLoanReceivable).toBe(1650000);
    expect(janSnap.memberSummaries?.[0]).toMatchObject({
      openingLoan: 2200000,
      newLoan: 0,
      paidLoan: 550000,
      closingLoan: 1650000,
      monthlyLoanMargin: 50000,
    });

    const novSnap = await calculateMonthlySnapshot(2026, 11);
    expect(novSnap.openingCashBalance).toBe(550000);
    expect(novSnap.monthlyCashIn).toBe(0);
    expect(novSnap.monthlyFinancingMargin).toBe(0);
    expect(novSnap.totalLoanReceivable).toBe(1650000);
    expect(novSnap.memberSummaries?.[0]).toMatchObject({
      openingLoan: 1650000,
      newLoan: 0,
      paidLoan: 0,
      closingLoan: 1650000,
      monthlyLoanMargin: 0,
    });
  });

  it('books backdated Jan 2026 POS sale & store credit repayment (created_at in Feb 2026) into Jan 2026 snapshot instead of Feb 2026', async () => {
    const stateful = createStatefulMockDb({
      anggota: [
        { id: 'm-1', nrp: '00050543', nama: 'Bagus Budi', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [],
      member_deposits: [],
      deposit_transactions: [],
      products: [{ id: 'p-1', buy_price: 80000, stock: 10, is_active: true }],
      sales: [
        {
          id: 'sale-jan-backdated',
          sale_number: 'POS2601-0001',
          member_id: 'm-1',
          total_amount: 100000,
          paid_cash: 40000,
          paid_deposit: 0,
          paid_credit: 60000,
          sale_status: 'completed',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          created_at: '2026-02-05T10:00:00.000Z',
        },
      ],
      sale_items: [
        { sale_id: 'sale-jan-backdated', product_id: 'p-1', quantity: 1 },
      ],
      store_credit_payments: [
        {
          id: 'scp-jan-backdated',
          sale_id: 'sale-jan-backdated',
          amount: 25000,
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          payment_date: '2026-01-31',
          created_at: '2026-02-06T10:00:00.000Z',
        },
      ],
      cash_flow: [
        {
          id: 'cf-pos-jan',
          category: 'penjualan_tunai',
          direction: 'in',
          amount: 40000,
          reference_id: 'sale-jan-backdated',
          transaction_date: '2026-01-31',
          created_at: '2026-02-05T10:00:00.000Z',
        },
        {
          id: 'cf-bon-jan',
          category: 'PELUNASAN_BON_TOKO',
          direction: 'in',
          amount: 25000,
          reference_id: 'scp-jan-backdated',
          transaction_date: '2026-01-31',
          created_at: '2026-02-06T10:00:00.000Z',
        },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const janSnap = await calculateMonthlySnapshot(2026, 1);
    expect(janSnap.monthlyRevenue).toBe(100000);
    expect(janSnap.monthlyCogs).toBe(80000);
    expect(janSnap.monthlyGrossProfit).toBe(20000);
    expect(janSnap.monthlyCashIn).toBe(65000); // 40k POS cash + 25k Bon repayment
    expect(janSnap.totalStoreCreditReceivable).toBe(35000); // 60k bon - 25k repayment
    expect(janSnap.memberSummaries?.[0]).toMatchObject({
      monthlyShopping: 100000,
      ytdShopping: 100000,
      newStoreCredit: 60000,
      paidStoreCredit: 25000,
      closingStoreCredit: 35000,
    });

    await saveMonthlyClosing({ snapshot: janSnap });

    const febSnap = await calculateMonthlySnapshot(2026, 2);
    expect(febSnap.openingCashBalance).toBe(65000);
    expect(febSnap.monthlyRevenue).toBe(0);
    expect(febSnap.monthlyCogs).toBe(0);
    expect(febSnap.monthlyGrossProfit).toBe(0);
    expect(febSnap.monthlyCashIn).toBe(0);
    expect(febSnap.totalStoreCreditReceivable).toBe(35000);
    expect(febSnap.memberSummaries?.[0]).toMatchObject({
      monthlyShopping: 0,
      ytdShopping: 100000,
      openingStoreCredit: 35000,
      newStoreCredit: 0,
      paidStoreCredit: 0,
      closingStoreCredit: 35000,
    });
  });

  it('books backdated Jan 2026 failed debit disbursement & repayment (created_at in Feb 2026) into Jan 2026 snapshot and rolls forward to Feb 2026', async () => {
    const stateful = createStatefulMockDb({
      anggota: [
        { id: 'm-fd-1', nrp: '05040232', nama: 'Aditya Yudha', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      deposit_types: [],
      member_deposits: [],
      deposit_transactions: [],
      products: [],
      sales: [],
      sale_items: [],
      store_credit_payments: [],
      failed_debits: [
        {
          id: 'fd-jan-1',
          member_id: 'm-fd-1',
          total_principal: 500000,
          total_paid: 200000,
          remaining_balance: 300000,
          status: 'active',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          created_at: '2026-02-05T09:00:00.000Z',
          updated_at: '2026-02-10T09:00:00.000Z',
        },
      ],
      failed_debit_transactions: [
        {
          id: 'fdtx-jan-1',
          failed_debit_id: 'fd-jan-1',
          member_id: 'm-fd-1',
          tx_type: 'disbursement',
          amount: 500000,
          tx_date: '2026-01-31',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          created_at: '2026-02-05T09:00:00.000Z',
        },
        {
          id: 'fdtx-jan-2',
          failed_debit_id: 'fd-jan-1',
          member_id: 'm-fd-1',
          tx_type: 'payment',
          amount: 200000,
          tx_date: '2026-01-31',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          created_at: '2026-02-10T09:00:00.000Z',
        },
      ],
      cash_flow: [
        {
          id: 'cf-fd-out-jan',
          category: 'TALANGAN_GAGAL_DEBET',
          direction: 'out',
          amount: 500000,
          reference_id: 'fd-jan-1',
          transaction_date: '2026-01-31',
          created_at: '2026-02-05T09:00:00.000Z',
        },
        {
          id: 'cf-fd-in-jan',
          category: 'PELUNASAN_GAGAL_DEBET',
          direction: 'in',
          amount: 200000,
          reference_id: 'fd-jan-1',
          transaction_date: '2026-01-31',
          created_at: '2026-02-10T09:00:00.000Z',
        },
      ],
    });
    mockFrom.mockImplementation(stateful.fromImpl);

    const janSnap = await calculateMonthlySnapshot(2026, 1);
    expect(janSnap.monthlyCashOut).toBe(500000);
    expect(janSnap.monthlyCashIn).toBe(200000);
    expect(janSnap.closingCashBalance).toBe(-300000);
    expect(janSnap.totalFailedDebitReceivable).toBe(300000);
    expect(janSnap.memberSummaries?.[0]).toMatchObject({
      openingFailedDebit: 0,
      newFailedDebit: 500000,
      paidFailedDebit: 200000,
      closingFailedDebit: 300000,
    });

    await saveMonthlyClosing({ snapshot: janSnap });

    const febSnap = await calculateMonthlySnapshot(2026, 2);
    expect(febSnap.openingCashBalance).toBe(-300000);
    expect(febSnap.monthlyCashIn).toBe(0);
    expect(febSnap.monthlyCashOut).toBe(0);
    expect(febSnap.totalFailedDebitReceivable).toBe(300000);
    expect(febSnap.memberSummaries?.[0]).toMatchObject({
      openingFailedDebit: 300000,
      newFailedDebit: 0,
      paidFailedDebit: 0,
      closingFailedDebit: 300000,
    });
  });

  it('computes Aktiva = Passiva balance sheet (including failed debit, supplier debt, and negative initial capital) and persists balance columns with graceful missing-column fallback', async () => {
    const positiveBalance = computeMonthlyBalanceSheet({
      closingCashBalance: 13_700_000,
      totalLoanReceivable: 5_000_000,
      totalStoreCreditReceivable: 700_000,
      totalFailedDebitReceivable: 300_000,
      inventoryValuation: 6_500_000,
      totalSavingsBalance: 7_750_000,
      unpaidSupplierDebt: 450_000,
      ytdNetShu: 13_000_000,
    });
    expect(positiveBalance.totalAssets).toBe(26_200_000);
    expect(positiveBalance.totalLiabilities).toBe(8_200_000);
    expect(positiveBalance.initialCapitalAndReserves).toBe(5_000_000);
    expect(positiveBalance.totalEquity).toBe(18_000_000);
    expect(positiveBalance.totalPassiva).toBe(26_200_000);
    expect(positiveBalance.isBalanced).toBe(true);

    const negativeEquityBalance = computeMonthlyBalanceSheet({
      closingCashBalance: -300_000,
      totalLoanReceivable: 0,
      totalStoreCreditReceivable: 0,
      totalFailedDebitReceivable: 300_000,
      inventoryValuation: 0,
      totalSavingsBalance: 500_000,
      unpaidSupplierDebt: 0,
      ytdNetShu: 100_000,
    });
    expect(negativeEquityBalance.totalAssets).toBe(0);
    expect(negativeEquityBalance.totalLiabilities).toBe(500_000);
    expect(negativeEquityBalance.initialCapitalAndReserves).toBe(-600_000);
    expect(negativeEquityBalance.totalEquity).toBe(-500_000);
    expect(negativeEquityBalance.totalPassiva).toBe(0);
    expect(negativeEquityBalance.isBalanced).toBe(true);

    // Legacy MonthlyClosingRecord reconstruction balances automatically
    const legacyRecord: MonthlyClosingRecord = {
      id: 'mc-legacy-1',
      fiscal_year: 2026,
      period_month: 6,
      cutoff_date: '2026-06-30',
      opening_cash_balance: 10_000_000,
      monthly_cash_in: 2_000_000,
      monthly_cash_out: 1_000_000,
      closing_cash_balance: 11_000_000,
      total_savings_balance: 6_000_000,
      savings_pokok: 1_000_000,
      savings_wajib: 3_000_000,
      savings_belanja: 1_000_000,
      savings_lebaran: 1_000_000,
      active_loan_count: 1,
      total_loan_receivable: 4_000_000,
      total_store_credit_receivable: 500_000,
      inventory_valuation: 3_500_000,
      monthly_revenue: 3_000_000,
      monthly_cogs: 2_000_000,
      monthly_financing_margin: 200_000,
      monthly_opex: 300_000,
      monthly_net_shu: 900_000,
      ytd_net_shu: 4_500_000,
      minutes_number: 'BA/06/2026',
      meeting_date: '2026-06-30',
      attendees: null,
      evaluation_notes: null,
      approved_by: null,
      approved_at: '2026-06-30T10:00:00Z',
      updated_at: '2026-06-30T10:00:00Z',
    };
    const rebuiltSnap = buildSnapshotFromClosingRecord(legacyRecord);
    expect(rebuiltSnap.totalAssets).toBe(19_000_000);
    expect(rebuiltSnap.totalLiabilities).toBe(6_000_000);
    expect(rebuiltSnap.initialCapitalAndReserves).toBe(8_500_000);
    expect(rebuiltSnap.totalEquity).toBe(13_000_000);
    expect(rebuiltSnap.totalPassiva).toBe(19_000_000);

    // saveMonthlyClosing persists balance columns AND falls back cleanly when DB lacks new balance columns
    let upsertCallCount = 0;
    const recordedPayloads: any[] = [];
    const fallbackClosingsBuilder: any = {
      select: vi.fn(() => fallbackClosingsBuilder),
      eq: vi.fn(() => fallbackClosingsBuilder),
      order: vi.fn(() => fallbackClosingsBuilder),
      upsert: vi.fn((payload: any) => {
        recordedPayloads.push(payload);
        upsertCallCount += 1;
        return fallbackClosingsBuilder;
      }),
      single: vi.fn(async () => {
        if (upsertCallCount === 1) {
          return {
            data: null,
            error: {
              code: 'PGRST204',
              message: "Could not find the 'total_assets' column of 'monthly_closings'",
            },
          };
        }
        return {
          data: { id: 'mc-2026-01', ...recordedPayloads[recordedPayloads.length - 1] },
          error: null,
        };
      }),
      then: (resolve: any) => resolve({ data: [], error: null }),
    };

    mockFrom.mockImplementation((tableName: string) => {
      if (tableName === 'monthly_closings') return fallbackClosingsBuilder;
      return createTableMock([]);
    });

    const saved = await saveMonthlyClosing({
      snapshot: {
        ...rebuiltSnap,
        periodMonth: 1,
        cutoffDate: '2026-01-31',
        memberSummaries: [],
      },
      minutesNumber: 'BA-EVAL/2026/01',
    });

    expect(recordedPayloads).toHaveLength(2);
    expect(recordedPayloads[0]).toMatchObject({
      unpaid_supplier_debt: 0,
      total_assets: 19_000_000,
      total_liabilities: 6_000_000,
      initial_capital_and_reserves: 8_500_000,
      total_equity: 13_000_000,
      total_passiva: 19_000_000,
    });
    expect(recordedPayloads[1]).not.toHaveProperty('total_assets');
    expect(recordedPayloads[1]).toHaveProperty('ytd_revenue');
    expect(saved.total_assets).toBe(19_000_000);
    expect(saved.total_passiva).toBe(19_000_000);
    expect(saved.initial_capital_and_reserves).toBe(8_500_000);
  });
});
