import { describe, expect, it, vi } from 'vitest';
import { onRequestPatch } from './[id]';

function createMockContext(opts: {
  id: string;
  body: unknown;
  existing: Record<string, unknown> | null;
}) {
  const executedSql: string[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(..._args: unknown[]) {
          return {
            first: async () => (sql.includes('FROM purchases') ? opts.existing : null),
            all: async () => ({ results: [] }),
            run: async () => ({ success: true, meta: { changes: 1 } }),
            _sql: sql,
          };
        },
        _sql: sql,
      };
    },
    batch: vi.fn(async (stmts: Array<{ _sql?: string }>) => {
      for (const s of stmts) {
        if (s._sql) executedSql.push(s._sql);
      }
      return stmts.map(() => ({ success: true, meta: { changes: 1 } }));
    }),
  };

  return {
    executedSql,
    db,
    context: {
      env: { DB: db },
      params: { id: opts.id },
      request: new Request(`https://example.com/api/purchases/${opts.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts.body),
      }),
      data: {
        user: {
          id: 'admin-1',
          email: 'admin@test.local',
          full_name: 'Admin Test',
          role: 'admin',
        },
      },
    } as any,
  };
}

describe('PATCH /api/purchases/:id (F12 supplier payable settlement)', () => {
  it('returns 404 when purchase invoice does not exist', async () => {
    const { context } = createMockContext({
      id: 'missing-id',
      body: { payment_status: 'paid', paid_amount: 400000, payment_date: '2026-03-04' },
      existing: null,
    });
    const res = await onRequestPatch(context);
    expect(res.status).toBe(404);
  });

  it('returns 409 when purchase invoice is already paid', async () => {
    const { context } = createMockContext({
      id: 'pur-1',
      body: { payment_status: 'paid', paid_amount: 400000, payment_date: '2026-03-04' },
      existing: {
        id: 'pur-1',
        invoice_number: 'INV-SUP-002',
        supplier_name: 'Supplier Uji S2 (Kredit)',
        purchase_date: '2026-02-05',
        total_amount: 500000,
        payment_status: 'paid',
        notes: null,
      },
    });
    const res = await onRequestPatch(context);
    expect(res.status).toBe(409);
  });

  it('atomically settles unpaid invoice, records cash_flow out, and avoids audit_logs', async () => {
    const { context, executedSql, db } = createMockContext({
      id: 'pur-2',
      body: {
        payment_status: 'paid',
        paid_amount: 400000,
        payment_date: '2026-03-04',
        record_cash_flow: true,
      },
      existing: {
        id: 'pur-2',
        invoice_number: 'INV-SUP-002',
        supplier_name: 'Supplier Uji S2 (Kredit)',
        purchase_date: '2026-02-05',
        total_amount: 500000,
        payment_status: 'unpaid',
        notes: null,
      },
    });

    const res = await onRequestPatch(context);
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.success).toBe(true);
    expect(json.settled_amount).toBe(400000);
    expect(json.payment_date).toBe('2026-03-04');
    expect(json.purchase.payment_status).toBe('paid');
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(executedSql.some((s) => s.includes('UPDATE purchases'))).toBe(true);
    expect(executedSql.some((s) => s.includes('INSERT INTO cash_flow'))).toBe(true);
    expect(executedSql.some((s) => s.toLowerCase().includes('audit_logs'))).toBe(false);
  });
});
