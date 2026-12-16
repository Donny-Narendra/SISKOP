import { describe, it, expect, afterEach, vi } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import { onRequestGet } from './[id]';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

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

function makeReceiptMockDb(options?: {
  sales?: Array<{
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
    transaction_date: string | null;
    period_year: number | null;
    period_month: number | null;
    notes: string | null;
    created_at: string;
  }>;
  saleItems?: Array<{
    id: string;
    sale_id: string;
    product_id: string | null;
    product_name: string;
    qty: number;
    price: number;
    buy_price: number;
    subtotal: number;
    product_sku: string | null;
    product_unit: string | null;
    product_master_name: string | null;
    created_at: string;
  }>;
  members?: Array<{
    id: string;
    nomor_referensi: string | null;
    nrp: string | null;
    nama: string;
    satker: string | null;
  }>;
  users?: Array<{ id: string; full_name: string }>;
  flexibleCredits?: Array<{
    id: string;
    member_id: string;
    credit_type: string;
    status: string;
    due_date: string | null;
    additions_json: string | null;
  }>;
}) {
  const executedSql: RecordedStatement[] = [];
  const salesMap = new Map((options?.sales ?? []).map((s) => [s.id, { ...s }]));
  const saleItemsList = (options?.saleItems ?? []).map((it) => ({ ...it }));
  const memberMap = new Map((options?.members ?? []).map((m) => [m.id, { ...m }]));
  const userMap = new Map((options?.users ?? []).map((u) => [u.id, { ...u }]));
  const creditsList = (options?.flexibleCredits ?? []).map((c) => ({ ...c }));

  const createStatement = (sql: string, bindings: unknown[]) => ({
    sql,
    bindings,
    async first<T = unknown>() {
      executedSql.push({ sql, bindings });
      const targetId = String(bindings[0] ?? '');

      if (sql.includes('FROM sales WHERE id = ?')) {
        return (salesMap.get(targetId) ?? null) as T;
      }
      if (sql.includes('FROM anggota WHERE id = ?')) {
        return (memberMap.get(targetId) ?? null) as T;
      }
      if (sql.includes('FROM users WHERE id = ?')) {
        return (userMap.get(targetId) ?? null) as T;
      }
      return null as T;
    },
    async all<T = unknown>() {
      executedSql.push({ sql, bindings });

      if (sql.includes('FROM sale_items si') && sql.includes('WHERE si.sale_id = ?')) {
        const saleId = String(bindings[0] ?? '');
        const rows = saleItemsList
          .filter((it) => it.sale_id === saleId)
          .sort((a, b) => a.created_at.localeCompare(b.created_at));
        return { results: rows as unknown as T[], success: true };
      }

      if (sql.includes('FROM flexible_credits') && sql.includes('WHERE member_id = ?')) {
        const memberId = String(bindings[0] ?? '');
        const rows = creditsList.filter(
          (c) => c.member_id === memberId && c.credit_type === 'BON_TOKO'
        );
        return { results: rows as unknown as T[], success: true };
      }

      return { results: [] as T[], success: true };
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
    getSaleItemQueries() {
      return executedSql.filter((q) => q.sql.includes('FROM sale_items si'));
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
  saleId: string,
  db: ReturnType<typeof makeReceiptMockDb>,
  user: AuthUser | null = makeAdminUser()
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(`https://example.com/api/pos/sales/${encodeURIComponent(saleId)}`, {
      method: 'GET',
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: {
      user: user ?? undefined,
      sessionId: user ? 'sess-1' : undefined,
    },
    params: { id: saleId },
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/pos/sales/[id]',
  };
}

describe('Phase 122 GET /api/pos/sales/:id (lazy receipt detail contract)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 401 when unauthenticated and executes zero DB queries', async () => {
    const db = makeReceiptMockDb();
    const res = await onRequestGet(makeContext('sale-1', db, null));
    expect(res.status).toBe(401);
    expect(db.executedSql).toHaveLength(0);
  });

  it('returns 400 when params.id is blank and executes zero DB queries', async () => {
    const db = makeReceiptMockDb();
    const res = await onRequestGet(makeContext('   ', db));
    expect(res.status).toBe(400);
    expect(db.executedSql).toHaveLength(0);
  });

  it('returns 404 when sale is not found and executes zero sale_items queries', async () => {
    const db = makeReceiptMockDb();
    const res = await onRequestGet(makeContext('missing-sale', db));
    expect(res.status).toBe(404);
    expect(db.executedSql).toHaveLength(1);
    expect(db.getSaleItemQueries()).toHaveLength(0);
    expect(db.getWriteOrAuditQueries()).toHaveLength(0);
  });

  it('returns 200 receipt with items scoped by WHERE si.sale_id = ?, member, cashier_name, credit_due_date, and 0 audit_logs writes', async () => {
    const db = makeReceiptMockDb({
      sales: [
        {
          id: 'sale-bon-1',
          sale_number: 'POS-20260510-001',
          member_id: 'member-1',
          cashier_id: 'cashier-1',
          shift_id: 'shift-1',
          subtotal: 55000,
          discount: 5000,
          total_amount: 50000,
          paid_cash: 20000,
          paid_deposit: 0,
          paid_credit: 30000,
          payment_scheme: 'split',
          sale_status: 'completed',
          transaction_date: '2026-05-10',
          period_year: 2026,
          period_month: 5,
          notes: null,
          created_at: '2026-05-10T04:15:00.000Z',
        },
      ],
      saleItems: [
        {
          id: 'si-1',
          sale_id: 'sale-bon-1',
          product_id: 'prod-1',
          product_name: 'Minyak Goreng 2L',
          qty: 1,
          price: 35000,
          buy_price: 29000,
          subtotal: 35000,
          product_sku: 'BRG-001',
          product_unit: 'botol',
          product_master_name: 'Minyak Goreng 2L',
          created_at: '2026-05-10T04:15:00.000Z',
        },
        {
          id: 'si-2',
          sale_id: 'sale-bon-1',
          product_id: 'prod-2',
          product_name: 'Gula Pasir 1kg',
          qty: 1,
          price: 20000,
          buy_price: 15000,
          subtotal: 20000,
          product_sku: 'BRG-002',
          product_unit: 'kg',
          product_master_name: 'Gula Pasir 1kg',
          created_at: '2026-05-10T04:15:01.000Z',
        },
      ],
      members: [
        {
          id: 'member-1',
          nomor_referensi: 'ANG-001',
          nrp: '8801001',
          nama: 'Siti Aminah',
          satker: 'BIRO SDM',
        },
      ],
      users: [{ id: 'cashier-1', full_name: 'Kasir Budi' }],
      flexibleCredits: [
        {
          id: 'fc-1',
          member_id: 'member-1',
          credit_type: 'BON_TOKO',
          status: 'ACTIVE',
          due_date: '2026-06-10',
          additions_json: JSON.stringify([
            {
              date: '2026-05-10',
              period: '2026-05',
              amount: 30000,
              due_date: '2026-06-15',
              ref: 'POS-20260510-001',
            },
          ]),
        },
      ],
    });

    const res = await onRequestGet(makeContext('sale-bon-1', db));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.id).toBe('sale-bon-1');
    expect(body.sale_number).toBe('POS-20260510-001');
    expect(body.invoice_number).toBe('POS-20260510-001');
    expect(body.cashier_name).toBe('Kasir Budi');
    expect(body.member).toEqual({
      id: 'member-1',
      nomor_referensi: 'ANG-001',
      nrp: '8801001',
      nama: 'Siti Aminah',
      satker: 'BIRO SDM',
    });
    expect(body.credit_due_date).toBe('2026-06-15');
    expect(body.receipt.credit_due_date).toBe('2026-06-15');
    expect(body.items).toEqual([
      {
        id: 'si-1',
        product_id: 'prod-1',
        product_name: 'Minyak Goreng 2L',
        barcode: 'BRG-001',
        unit: 'botol',
        qty: 1,
        unit_price: 35000,
        subtotal: 35000,
      },
      {
        id: 'si-2',
        product_id: 'prod-2',
        product_name: 'Gula Pasir 1kg',
        barcode: 'BRG-002',
        unit: 'kg',
        qty: 1,
        unit_price: 20000,
        subtotal: 20000,
      },
    ]);

    const itemQueries = db.getSaleItemQueries();
    expect(itemQueries).toHaveLength(1);
    expect(itemQueries[0].sql).toContain('WHERE si.sale_id = ?');
    expect(itemQueries[0].bindings).toEqual(['sale-bon-1']);
    expect(db.getWriteOrAuditQueries()).toHaveLength(0);
  });
});
