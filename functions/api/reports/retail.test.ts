import { describe, it, expect, afterEach, vi } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestGet } from './retail';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MockSaleRecord {
  id: string;
  sale_number: string;
  member_id: string | null;
  cashier_id: string | null;
  shift_id: string | null;
  subtotal: number;
  discount: number;
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
  sale_status: string;
  transaction_date: string;
  period_year: number | null;
  period_month: number | null;
  notes: string | null;
  created_at: string;
}

interface MockSaleItemRecord {
  id: string;
  sale_id: string;
  product_id: string | null;
  product_name: string;
  qty: number;
  price: number;
  buy_price: number;
  subtotal: number;
  created_at: string;
}

interface MockProductRecord {
  id: string;
  sku: string;
  name: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  unit: string;
  category_id: string | null;
  is_active: number;
}

interface MockShiftRecord {
  id: string;
  cashier_id: string;
  shift_number: string;
  opened_at: string;
  closed_at: string | null;
  initial_cash: number;
  cash_sales: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  status: 'open' | 'closed';
  notes: string | null;
  created_at: string;
}

const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function makeAdminUser(): AuthUser {
  return {
    id: 'admin-1',
    email: 'admin@siskop.test',
    full_name: 'Admin Koperasi',
    role: 'admin',
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
    is_active: true,
  };
}

function makeRetailMockDb(options?: {
  sales?: MockSaleRecord[];
  saleItems?: MockSaleItemRecord[];
  products?: MockProductRecord[];
  shifts?: MockShiftRecord[];
  members?: Array<{
    id: string;
    nomor_referensi: string | null;
    nrp: string | null;
    nama: string;
    satker: string | null;
  }>;
  users?: Array<{ id: string; full_name: string }>;
}) {
  const executedSql: RecordedStatement[] = [];
  const salesList = (options?.sales ?? []).map((s) => ({ ...s }));
  const saleItemsList = (options?.saleItems ?? []).map((si) => ({ ...si }));
  const shiftsList = (options?.shifts ?? []).map((sh) => ({ ...sh }));

  const productMap = new Map<string, MockProductRecord>();
  for (const p of options?.products ?? []) {
    productMap.set(p.id, { ...p });
  }

  const memberMap = new Map(
    (
      options?.members ?? [
        {
          id: 'member-1',
          nomor_referensi: 'ANG-001',
          nrp: '8801001',
          nama: 'Budi Santoso',
          satker: 'SATKER A',
        },
      ]
    ).map((m) => [m.id, { ...m }])
  );

  const userMap = new Map(
    (
      options?.users ?? [
        { id: 'cashier-1', full_name: 'Kasir Ani' },
        { id: 'cashier-2', full_name: 'Kasir Doni' },
      ]
    ).map((u) => [u.id, { ...u }])
  );

  const filterSalesEod = (sql: string, bindings: unknown[]) => {
    let idx = 0;
    let createdAfter: string | null = null;
    if (sql.includes('s.created_at > ?')) {
      createdAfter = String(bindings[idx++] ?? '');
    }
    const startDate = String(bindings[idx++] ?? '');
    const endDate = String(bindings[idx++] ?? '');
    const cashierId = sql.includes('s.cashier_id = ?') ? String(bindings[idx++] ?? '') : null;

    let rows = salesList.filter((s) => {
      const status = (s.sale_status || 'completed').toLowerCase();
      if (status === 'cancelled' || status === 'parked') return false;
      if (createdAfter !== null && !(s.created_at > createdAfter)) return false;
      if (s.transaction_date < startDate || s.transaction_date > endDate) return false;
      if (cashierId && s.cashier_id !== cashierId) return false;
      return true;
    });

    if (sql.includes('ORDER BY s.created_at ASC')) {
      rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
    } else {
      rows.sort((a, b) =>
        a.transaction_date !== b.transaction_date
          ? b.transaction_date.localeCompare(a.transaction_date)
          : b.created_at.localeCompare(a.created_at)
      );
    }

    return rows.map((s) => {
      const member = s.member_id ? memberMap.get(s.member_id) : undefined;
      const user = s.cashier_id ? userMap.get(s.cashier_id) : undefined;
      return {
        ...s,
        member_nomor_referensi: member?.nomor_referensi ?? null,
        member_nrp: member?.nrp ?? null,
        member_nama: member?.nama ?? null,
        member_satker: member?.satker ?? null,
        cashier_name: user?.full_name ?? null,
      };
    });
  };

  const filterShifts = (sql: string, bindings: unknown[]) => {
    let idx = 0;
    let deltaAfter: string | null = null;
    if (sql.includes("cs.status = 'open' OR cs.opened_at > ?")) {
      deltaAfter = String(bindings[idx++] ?? '');
      idx++; // second binding for cs.closed_at > ?
    }
    const startIso = String(bindings[idx++] ?? '');
    const endIso = String(bindings[idx++] ?? '');
    idx += 2; // closed_at >= startIso AND closed_at <= endIso
    const startDate = String(bindings[idx++] ?? '');
    const endDate = String(bindings[idx++] ?? '');
    const cashierId = sql.includes('cs.cashier_id = ?') ? String(bindings[idx++] ?? '') : null;

    const rows = shiftsList.filter((cs) => {
      if (deltaAfter !== null) {
        const matchesDelta =
          cs.status === 'open' ||
          cs.opened_at > deltaAfter ||
          (cs.closed_at !== null && cs.closed_at > deltaAfter);
        if (!matchesDelta) return false;
      }

      const openedInRange = cs.opened_at >= startIso && cs.opened_at <= endIso;
      const closedInRange =
        cs.closed_at !== null && cs.closed_at >= startIso && cs.closed_at <= endIso;
      const hasPeriodSale = salesList.some(
        (sx) =>
          sx.shift_id === cs.id &&
          sx.transaction_date >= startDate &&
          sx.transaction_date <= endDate &&
          !['cancelled', 'parked'].includes((sx.sale_status || 'completed').toLowerCase())
      );
      if (!openedInRange && !closedInRange && !hasPeriodSale) return false;
      if (cashierId && cs.cashier_id !== cashierId) return false;
      return true;
    });

    rows.sort((a, b) => b.opened_at.localeCompare(a.opened_at));

    return rows.map((cs) => ({
      ...cs,
      cashier_name: userMap.get(cs.cashier_id)?.full_name ?? null,
    }));
  };

  const createStatement = (sql: string, bindings: unknown[]) => ({
    sql,
    bindings,
    async all<T = unknown>() {
      executedSql.push({ sql, bindings });

      if (sql.includes('FROM sales s') && sql.includes('LEFT JOIN anggota a')) {
        return { results: filterSalesEod(sql, bindings) as unknown as T[], success: true };
      }

      if (sql.includes('FROM cashier_shifts cs')) {
        return { results: filterShifts(sql, bindings) as unknown as T[], success: true };
      }

      if (sql.includes('FROM sales') && sql.includes('WHERE shift_id IN')) {
        const shiftIds = new Set(bindings.map((b) => String(b)));
        const rows = salesList
          .filter(
            (s) =>
              s.shift_id !== null &&
              shiftIds.has(s.shift_id) &&
              !['cancelled', 'parked'].includes((s.sale_status || 'completed').toLowerCase())
          )
          .map((s) => ({
            shift_id: s.shift_id,
            total_amount: s.total_amount,
            paid_cash: s.paid_cash,
            paid_deposit: s.paid_deposit,
            paid_credit: s.paid_credit,
            payment_scheme: s.payment_scheme,
          }));
        return { results: rows as unknown as T[], success: true };
      }

      if (sql.includes('FROM sale_items si') && sql.includes('GROUP BY si.sale_id')) {
        const saleIds = new Set(bindings.map((b) => String(b)));
        const sumBySale = new Map<string, number>();
        for (const it of saleItemsList) {
          if (!saleIds.has(it.sale_id)) continue;
          const qty = Math.max(0, Number(it.qty ?? 0));
          const masterBuy = it.product_id ? Number(productMap.get(it.product_id)?.buy_price ?? 0) : 0;
          const unitBuy = Number(it.buy_price ?? 0) > 0 ? Number(it.buy_price) : Math.max(0, masterBuy);
          sumBySale.set(it.sale_id, (sumBySale.get(it.sale_id) ?? 0) + qty * unitBuy);
        }
        const rows = Array.from(sumBySale.entries()).map(([sale_id, total_cogs]) => ({
          sale_id,
          total_cogs,
        }));
        return { results: rows as unknown as T[], success: true };
      }

      if (sql.includes('FROM sale_items si') && sql.includes('WHERE si.sale_id IN')) {
        const saleIds = new Set(bindings.map((b) => String(b)));
        const rows = saleItemsList
          .filter((it) => saleIds.has(it.sale_id))
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .map((it) => ({
            ...it,
            master_buy_price: it.product_id ? (productMap.get(it.product_id)?.buy_price ?? null) : null,
          }));
        return { results: rows as unknown as T[], success: true };
      }

      return { results: [] as T[], success: true };
    },
    async first<T = unknown>() {
      executedSql.push({ sql, bindings });
      return null as T;
    },
    async run() {
      executedSql.push({ sql, bindings });
      return { success: true, meta: { changes: 0 } };
    },
  });

  return {
    prepare(sql: string) {
      const base = createStatement(sql, []);
      return {
        ...base,
        bind(...bindings: unknown[]) {
          return createStatement(sql, bindings);
        },
      };
    },
    executedSql,
    getSaleItemsQueries() {
      return executedSql.filter((q) => q.sql.includes('sale_items'));
    },
    getShiftSalesQueries() {
      return executedSql.filter((q) => q.sql.includes('FROM sales') && q.sql.includes('WHERE shift_id IN'));
    },
    getWriteOrAuditQueries() {
      return executedSql.filter((q) => {
        const upper = q.sql.trim().toUpperCase();
        return (
          q.sql.toLowerCase().includes('audit_logs') ||
          upper.startsWith('INSERT') ||
          upper.startsWith('UPDATE') ||
          upper.startsWith('DELETE')
        );
      });
    },
  };
}

function makeContext(
  url: string,
  db: ReturnType<typeof makeRetailMockDb>,
  user: AuthUser | null = makeAdminUser()
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, { method: 'GET' }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: {
      user: user ?? undefined,
      sessionId: user ? 'sess-1' : undefined,
    },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/reports/retail',
  };
}

describe('Phase 122 GET /api/reports/retail (?section=eod lightweight & created_after delta sync)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 401 when unauthenticated and executes zero DB queries', async () => {
    const db = makeRetailMockDb();
    const res = await onRequestGet(
      makeContext('https://example.com/api/reports/retail?section=eod', db, null)
    );
    expect(res.status).toBe(401);
    expect(db.executedSql).toHaveLength(0);
  });

  it('returns 400 when created_after is malformed or purely numeric, executing zero DB queries', async () => {
    const db = makeRetailMockDb();

    const badTextRes = await onRequestGet(
      makeContext(
        'https://example.com/api/reports/retail?section=eod&created_after=not-a-timestamp',
        db
      )
    );
    expect(badTextRes.status).toBe(400);

    const badNumRes = await onRequestGet(
      makeContext(
        'https://example.com/api/reports/retail?section=eod&created_after=1700000000',
        db
      )
    );
    expect(badNumRes.status).toBe(400);
    expect(db.executedSql).toHaveLength(0);
  });

  it('returns lightweight full EOD with total_cogs/gross_profit, omits sale_items by default, preserves savingsMatrixService fields, and writes 0 audit_logs', async () => {
    const db = makeRetailMockDb({
      products: [
        {
          id: 'prod-1',
          sku: 'SKU-1',
          name: 'Kopi',
          buy_price: 3000,
          sell_price: 5000,
          stock: 10,
          min_stock_alert: 2,
          unit: 'pcs',
          category_id: 'cat-1',
          is_active: 1,
        },
        {
          id: 'prod-2',
          sku: 'SKU-2',
          name: 'Gula',
          buy_price: 11000,
          sell_price: 15000,
          stock: 5,
          min_stock_alert: 2,
          unit: 'kg',
          category_id: 'cat-1',
          is_active: 1,
        },
      ],
      sales: [
        {
          id: 'sale-1',
          sale_number: 'POS-001',
          member_id: 'member-1',
          cashier_id: 'cashier-1',
          shift_id: 'shift-1',
          subtotal: 25000,
          discount: 0,
          total_amount: 25000,
          paid_cash: 10000,
          paid_deposit: 15000,
          paid_credit: 0,
          payment_scheme: 'split',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T03:00:00.000Z',
        },
        {
          id: 'sale-2',
          sale_number: 'POS-002',
          member_id: null,
          cashier_id: 'cashier-1',
          shift_id: 'shift-1',
          subtotal: 15000,
          discount: 0,
          total_amount: 15000,
          paid_cash: 15000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T04:00:00.000Z',
        },
        {
          id: 'sale-cancelled',
          sale_number: 'POS-CAN',
          member_id: null,
          cashier_id: 'cashier-1',
          shift_id: 'shift-1',
          subtotal: 99000,
          discount: 0,
          total_amount: 99000,
          paid_cash: 99000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'cancelled',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T05:00:00.000Z',
        },
      ],
      saleItems: [
        {
          id: 'si-1',
          sale_id: 'sale-1',
          product_id: 'prod-1',
          product_name: 'Kopi',
          qty: 2,
          price: 5000,
          buy_price: 3500, // overrides master buy_price
          subtotal: 10000,
          created_at: '2026-05-10T03:00:00.000Z',
        },
        {
          id: 'si-2',
          sale_id: 'sale-1',
          product_id: 'prod-2',
          product_name: 'Gula',
          qty: 1,
          price: 15000,
          buy_price: 0, // falls back to prod-2 master buy_price 11000
          subtotal: 15000,
          created_at: '2026-05-10T03:00:01.000Z',
        },
        {
          id: 'si-3',
          sale_id: 'sale-2',
          product_id: 'prod-2',
          product_name: 'Gula',
          qty: 1,
          price: 15000,
          buy_price: 11000,
          subtotal: 15000,
          created_at: '2026-05-10T04:00:00.000Z',
        },
      ],
      shifts: [
        {
          id: 'shift-1',
          cashier_id: 'cashier-1',
          shift_number: 'SHF-001',
          opened_at: '2026-05-10T01:00:00.000Z',
          closed_at: null,
          initial_cash: 100000,
          cash_sales: 0,
          expected_cash: 100000,
          actual_cash: 0,
          difference: 0,
          status: 'open',
          notes: null,
          created_at: '2026-05-10T01:00:00.000Z',
        },
      ],
    });

    const res = await onRequestGet(
      makeContext(
        'https://example.com/api/reports/retail?section=eod&start_date=2026-05-10&end_date=2026-05-10',
        db
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.sync_mode).toBe('full');
    expect(body.delta).toBe(false);
    expect(body.server_max_created_at).toBe('2026-05-10T04:00:00.000Z');
    expect(body.server_now).toMatch(ISO_TIMESTAMP_REGEX);
    expect(body.totalOmzet).toBe(40000);
    expect(body.paidCash).toBe(25000);
    expect(body.paidDeposit).toBe(15000);
    expect(body.paidCredit).toBe(0);
    // sale-1 COGS = 2*3500 + 1*11000 = 18000; sale-2 COGS = 1*11000 = 11000
    expect(body.totalHpp).toBe(29000);
    expect(body.labaKotor).toBe(11000);

    expect(body.transactions).toHaveLength(2);
    // Sorted DESC in full mode: sale-2 first, sale-1 second
    const tx2 = body.transactions[0];
    const tx1 = body.transactions[1];
    expect(tx1.id).toBe('sale-1');
    expect(tx1.member_id).toBe('member-1');
    expect(tx1.paid_deposit).toBe(15000);
    expect(tx1.sale_number).toBe('POS-001');
    expect(tx1.cashier_id).toBe('cashier-1');
    expect(tx1.cashier_name).toBe('Kasir Ani');
    expect(tx1.pengelola).toEqual({ id: 'cashier-1', nama: 'Kasir Ani' });
    expect(tx1.anggota).toEqual({
      id: 'member-1',
      nomor_referensi: 'ANG-001',
      nrp: '8801001',
      nama: 'Budi Santoso',
      satker: 'SATKER A',
    });
    expect(tx1.total_cogs).toBe(18000);
    expect(tx1.gross_profit).toBe(7000);
    expect('sale_items' in tx1).toBe(false);

    expect(tx2.total_cogs).toBe(11000);
    expect(tx2.gross_profit).toBe(4000);
    expect('sale_items' in tx2).toBe(false);

    // Lightweight COGS query scoped by sale_id IN (...) + GROUP BY si.sale_id
    const saleItemsQueries = db.getSaleItemsQueries();
    expect(saleItemsQueries).toHaveLength(1);
    expect(saleItemsQueries[0].sql).toContain('WHERE si.sale_id IN');
    expect(saleItemsQueries[0].sql).toContain('GROUP BY si.sale_id');
    expect(saleItemsQueries[0].bindings).toHaveLength(2);

    expect(body.shifts).toHaveLength(1);
    expect(body.shifts[0].cash_sales).toBe(25000);
    expect(body.shifts[0].deposit_sales).toBe(15000);

    expect(db.getWriteOrAuditQueries()).toHaveLength(0);
  });

  it('chunks sale_items COGS queries at <= 80 bind params when more than 80 sales match', async () => {
    const sales: MockSaleRecord[] = [];
    const saleItems: MockSaleItemRecord[] = [];
    for (let i = 1; i <= 85; i++) {
      const id = `sale-${i}`;
      sales.push({
        id,
        sale_number: `POS-${String(i).padStart(3, '0')}`,
        member_id: null,
        cashier_id: 'cashier-1',
        shift_id: null,
        subtotal: 10000,
        discount: 0,
        total_amount: 10000,
        paid_cash: 10000,
        paid_deposit: 0,
        paid_credit: 0,
        payment_scheme: 'cash',
        sale_status: 'completed',
        transaction_date: '2026-05-10',
        period_year: 2026,
        period_month: 5,
        notes: null,
        created_at: `2026-05-10T01:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      });
      saleItems.push({
        id: `si-${i}`,
        sale_id: id,
        product_id: null,
        product_name: 'Item',
        qty: 1,
        price: 10000,
        buy_price: 7000,
        subtotal: 10000,
        created_at: '2026-05-10T01:00:00.000Z',
      });
    }

    const db = makeRetailMockDb({ sales, saleItems });
    const res = await onRequestGet(
      makeContext(
        'https://example.com/api/reports/retail?section=eod&start_date=2026-05-10&end_date=2026-05-10',
        db
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.transactions).toHaveLength(85);
    expect(body.totalHpp).toBe(85 * 7000);
    expect(body.labaKotor).toBe(85 * 3000);

    const saleItemsQueries = db.getSaleItemsQueries();
    expect(saleItemsQueries).toHaveLength(2);
    expect(saleItemsQueries[0].bindings.length).toBe(80);
    expect(saleItemsQueries[1].bindings.length).toBe(5);
    expect(db.getWriteOrAuditQueries()).toHaveLength(0);
  });

  it('includes raw sale_items array when ?include_items=1 is explicitly requested', async () => {
    const db = makeRetailMockDb({
      sales: [
        {
          id: 'sale-1',
          sale_number: 'POS-001',
          member_id: null,
          cashier_id: 'cashier-1',
          shift_id: null,
          subtotal: 10000,
          discount: 0,
          total_amount: 10000,
          paid_cash: 10000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T03:00:00.000Z',
        },
      ],
      saleItems: [
        {
          id: 'si-1',
          sale_id: 'sale-1',
          product_id: null,
          product_name: 'Kopi',
          qty: 2,
          price: 5000,
          buy_price: 3000,
          subtotal: 10000,
          created_at: '2026-05-10T03:00:00.000Z',
        },
      ],
    });

    const res = await onRequestGet(
      makeContext(
        'https://example.com/api/reports/retail?section=eod&start_date=2026-05-10&end_date=2026-05-10&include_items=1',
        db
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.transactions[0].total_cogs).toBe(6000);
    expect(body.transactions[0].gross_profit).toBe(4000);
    expect(Array.isArray(body.transactions[0].sale_items)).toBe(true);
    expect(body.transactions[0].sale_items).toHaveLength(1);
    expect(body.transactions[0].sale_items[0].product_name).toBe('Kopi');
    expect(db.getWriteOrAuditQueries()).toHaveLength(0);
  });

  it('executes zero sale_items and zero shift-sales queries when delta sync matches 0 sales and 0 open/changed shifts', async () => {
    const cursor = '2026-05-10T10:00:00.000Z';
    const db = makeRetailMockDb({
      sales: [
        {
          id: 'sale-old',
          sale_number: 'POS-OLD',
          member_id: null,
          cashier_id: 'cashier-1',
          shift_id: 'shift-closed-old',
          subtotal: 20000,
          discount: 0,
          total_amount: 20000,
          paid_cash: 20000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T08:00:00.000Z',
        },
      ],
      shifts: [
        {
          id: 'shift-closed-old',
          cashier_id: 'cashier-1',
          shift_number: 'SHF-OLD',
          opened_at: '2026-05-10T01:00:00.000Z',
          closed_at: '2026-05-10T09:00:00.000Z',
          initial_cash: 50000,
          cash_sales: 20000,
          expected_cash: 70000,
          actual_cash: 70000,
          difference: 0,
          status: 'closed',
          notes: null,
          created_at: '2026-05-10T01:00:00.000Z',
        },
      ],
    });

    const res = await onRequestGet(
      makeContext(
        `https://example.com/api/reports/retail?section=eod&start_date=2026-05-10&end_date=2026-05-10&created_after=${encodeURIComponent(cursor)}`,
        db
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.sync_mode).toBe('delta');
    expect(body.delta).toBe(true);
    expect(body.server_max_created_at).toBe(cursor);
    expect(body.server_now).toMatch(ISO_TIMESTAMP_REGEX);
    expect(body.transactions).toEqual([]);
    expect(body.shifts).toEqual([]);
    expect(db.getSaleItemsQueries()).toHaveLength(0);
    expect(db.getShiftSalesQueries()).toHaveLength(0);

    const salesDeltaQuery = db.executedSql.find((q) => q.sql.includes('FROM sales s'));
    expect(salesDeltaQuery).toBeDefined();
    expect(salesDeltaQuery!.sql).toContain('s.created_at > ?');
    expect(salesDeltaQuery!.sql).toContain('+s.transaction_date BETWEEN ? AND ?');
    expect(salesDeltaQuery!.sql).toContain('ORDER BY s.created_at ASC');

    const shiftsDeltaQuery = db.executedSql.find((q) => q.sql.includes('FROM cashier_shifts cs'));
    expect(shiftsDeltaQuery).toBeDefined();
    expect(shiftsDeltaQuery!.sql).toContain(
      "(cs.status = 'open' OR cs.opened_at > ? OR (cs.closed_at IS NOT NULL AND cs.closed_at > ?))"
    );
    expect(shiftsDeltaQuery!.sql).toContain('ORDER BY +cs.opened_at DESC');

    expect(db.getWriteOrAuditQueries()).toHaveLength(0);
  });

  it('delta sync returns only new sales and open or newly closed shifts within period', async () => {
    const cursor = '2026-05-10T09:00:00.000Z';
    const db = makeRetailMockDb({
      sales: [
        {
          id: 'sale-old',
          sale_number: 'POS-001',
          member_id: null,
          cashier_id: 'cashier-1',
          shift_id: 'shift-old',
          subtotal: 10000,
          discount: 0,
          total_amount: 10000,
          paid_cash: 10000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T08:00:00.000Z',
        },
        {
          id: 'sale-new-1',
          sale_number: 'POS-002',
          member_id: null,
          cashier_id: 'cashier-1',
          shift_id: 'shift-open',
          subtotal: 25000,
          discount: 0,
          total_amount: 25000,
          paid_cash: 25000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T09:30:00.000Z',
        },
        {
          id: 'sale-new-2',
          sale_number: 'POS-003',
          member_id: 'member-1',
          cashier_id: 'cashier-2',
          shift_id: 'shift-just-closed',
          subtotal: 30000,
          discount: 0,
          total_amount: 30000,
          paid_cash: 0,
          paid_deposit: 30000,
          paid_credit: 0,
          payment_scheme: 'split',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T10:15:00.000Z',
        },
      ],
      saleItems: [
        {
          id: 'si-new-1',
          sale_id: 'sale-new-1',
          product_id: null,
          product_name: 'Teh',
          qty: 5,
          price: 5000,
          buy_price: 3000,
          subtotal: 25000,
          created_at: '2026-05-10T09:30:00.000Z',
        },
        {
          id: 'si-new-2',
          sale_id: 'sale-new-2',
          product_id: null,
          product_name: 'Beras',
          qty: 2,
          price: 15000,
          buy_price: 12000,
          subtotal: 30000,
          created_at: '2026-05-10T10:15:00.000Z',
        },
      ],
      shifts: [
        {
          id: 'shift-old',
          cashier_id: 'cashier-1',
          shift_number: 'SHF-OLD',
          opened_at: '2026-05-10T01:00:00.000Z',
          closed_at: '2026-05-10T08:30:00.000Z',
          initial_cash: 50000,
          cash_sales: 10000,
          expected_cash: 60000,
          actual_cash: 60000,
          difference: 0,
          status: 'closed',
          notes: null,
          created_at: '2026-05-10T01:00:00.000Z',
        },
        {
          id: 'shift-open',
          cashier_id: 'cashier-1',
          shift_number: 'SHF-OPEN',
          opened_at: '2026-05-10T08:35:00.000Z',
          closed_at: null,
          initial_cash: 100000,
          cash_sales: 0,
          expected_cash: 100000,
          actual_cash: 0,
          difference: 0,
          status: 'open',
          notes: null,
          created_at: '2026-05-10T08:35:00.000Z',
        },
        {
          id: 'shift-just-closed',
          cashier_id: 'cashier-2',
          shift_number: 'SHF-CLOSED',
          opened_at: '2026-05-10T07:00:00.000Z',
          closed_at: '2026-05-10T10:20:00.000Z',
          initial_cash: 50000,
          cash_sales: 0,
          expected_cash: 50000,
          actual_cash: 50000,
          difference: 0,
          status: 'closed',
          notes: null,
          created_at: '2026-05-10T07:00:00.000Z',
        },
      ],
    });

    const res = await onRequestGet(
      makeContext(
        `https://example.com/api/reports/retail?section=eod&start_date=2026-05-10&end_date=2026-05-10&created_after=${encodeURIComponent(cursor)}`,
        db
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.sync_mode).toBe('delta');
    expect(body.delta).toBe(true);
    expect(body.server_max_created_at).toBe('2026-05-10T10:15:00.000Z');
    expect(body.transactions.map((t: any) => t.id)).toEqual(['sale-new-1', 'sale-new-2']);
    expect(body.transactions[0].total_cogs).toBe(15000);
    expect(body.transactions[0].gross_profit).toBe(10000);
    expect(body.transactions[1].total_cogs).toBe(24000);
    expect(body.transactions[1].gross_profit).toBe(6000);
    expect('sale_items' in body.transactions[0]).toBe(false);

    const shiftIds = body.shifts.map((s: any) => s.id).sort();
    expect(shiftIds).toEqual(['shift-just-closed', 'shift-open']);
    expect(db.getWriteOrAuditQueries()).toHaveLength(0);
  });
});
