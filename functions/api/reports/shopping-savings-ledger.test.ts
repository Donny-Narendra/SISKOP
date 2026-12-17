import { describe, it, expect, vi } from 'vitest';
import { onRequestGet, onRequestPost } from './shopping-savings-ledger';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

function createMockDb(handlers: {
  all?: (sql: string, bindings: unknown[]) => unknown[];
  first?: (sql: string, bindings: unknown[]) => unknown | null;
}) {
  const queries: RecordedQuery[] = [];

  const prepare = (sql: string) => {
    let currentBindings: unknown[] = [];
    const stmt = {
      bind: (...args: unknown[]) => {
        currentBindings = args;
        return stmt;
      },
      all: async () => {
        queries.push({ sql, bindings: currentBindings });
        return { results: handlers.all ? handlers.all(sql, currentBindings) : [] };
      },
      first: async () => {
        queries.push({ sql, bindings: currentBindings });
        return handlers.first ? handlers.first(sql, currentBindings) : null;
      },
    };
    return stmt;
  };

  return {
    db: { prepare } as unknown as D1Database,
    queries,
  };
}

function makeContext(url: string, db: D1Database, init?: RequestInit) {
  return {
    request: new Request(url, init),
    env: { DB: db },
    data: { user: { id: 'admin-1', role: 'admin' } },
  } as any;
}

describe('functions/api/reports/shopping-savings-ledger', () => {
  it('mode=ledger membaca Mesin 2 (member_deposits) + SARGable sales dengan 0 query deposit_transactions & 0 audit_logs', async () => {
    const { db, queries } = createMockDb({
      all: (sql) => {
        if (sql.includes('FROM deposit_types')) {
          return [{ id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', usage_mode: 'KHUSUS_BELANJA_POS' }];
        }
        if (sql.includes('FROM member_deposits')) {
          return [
            {
              id: 'md-1',
              member_id: 'm-1',
              deposit_type_id: 'dt-belanja',
              deposit_type_code: 'BELANJA',
              balance: 79000,
              total_in_all_time: 100000,
              total_out_all_time: 21000,
              monthly_summary_json: JSON.stringify({
                '2026-11': { in: 100000, out: 21000, end_bal: 79000, paid: true, refs: ['SETORAN-202611'] },
              }),
              yearly_summary_json: '{}',
              created_at: '2026-11-01T00:00:00.000Z',
              updated_at: '2026-11-05T09:30:00.000Z',
              member_nama: 'Sertu Budi',
              member_nrp: '12345',
            },
          ];
        }
        if (sql.includes('FROM sales s')) {
          return [
            {
              id: 'sale-1',
              sale_number: 'INV-20261105-001',
              member_id: 'm-1',
              cashier_id: 'u-1',
              paid_deposit: 21000,
              total_amount: 21000,
              payment_scheme: 'deposit',
              sale_status: 'completed',
              transaction_date: '2026-11-05T09:30:00.000Z',
              created_at: '2026-11-05T09:30:00.000Z',
              member_nama: 'Sertu Budi',
              member_nrp: '12345',
              cashier_name: 'Kasir Andi',
            },
          ];
        }
        return [];
      },
    });

    const res = await onRequestGet(
      makeContext(
        'https://siskop.local/api/reports/shopping-savings-ledger?mode=ledger&start_date=2026-11-01&end_date=2026-11-30',
        db
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    // 0 akses tabel legacy deposit_transactions dan 0 akses audit_logs
    for (const q of queries) {
      expect(q.sql.toLowerCase()).not.toContain('deposit_transactions');
      expect(q.sql.toLowerCase()).not.toContain('audit_logs');
      expect(q.sql).not.toContain('LOWER(COALESCE(s.sale_status');
    }

    // Query sales wajib SARGable memakai s.sale_status = 'completed' dan pushdown tanggal
    const salesQuery = queries.find((q) => q.sql.includes('FROM sales s'));
    expect(salesQuery).toBeDefined();
    expect(salesQuery?.sql).toContain("s.sale_status = 'completed'");
    expect(salesQuery?.sql).toContain('s.transaction_date >= ?');
    expect(salesQuery?.sql).toContain('s.transaction_date <= ?');

    // Paritas saldo Mesin 2 & running balance kronologis
    expect(body.summary.totalDeposit).toBe(100000);
    expect(body.summary.totalWithdrawal).toBe(21000);
    expect(body.summary.currentBalance).toBe(79000);
    expect(body.summary.activeMemberCount).toBe(1);
    expect(body.items).toHaveLength(2);
    expect(body.items[0].transaction_type).toBe('deposit');
    expect(body.items[0].running_balance).toBe(100000);
    expect(body.items[1].transaction_type).toBe('withdrawal');
    expect(body.items[1].reference_no).toBe('INV-20261105-001');
    expect(body.items[1].running_balance).toBe(79000);
  });

  it('mode=sale_detail memakai WHERE s.sale_number = ? (SARGable, tanpa UPPER/TRIM di SQL)', async () => {
    const { db, queries } = createMockDb({
      first: (sql) => {
        if (sql.includes('WHERE s.sale_number = ?')) {
          return {
            id: 'sale-123',
            sale_number: 'INV-20261105-001',
            member_id: 'm-1',
            cashier_id: 'u-1',
            subtotal: 21000,
            discount: 0,
            total_amount: 21000,
            paid_cash: 0,
            paid_deposit: 21000,
            paid_credit: 0,
            payment_scheme: 'deposit',
            created_at: '2026-11-05T09:30:00.000Z',
            member_nama: 'Sertu Budi',
            member_nrp: '12345',
            cashier_name: 'Kasir Andi',
          };
        }
        return null;
      },
      all: (sql) => {
        if (sql.includes('FROM sale_items')) {
          return [
            { id: 'si-1', product_id: 'p-1', product_name: 'Kopi Sachet', qty: 3, price: 7000, subtotal: 21000 },
          ];
        }
        return [];
      },
    });

    const res = await onRequestGet(
      makeContext(
        'https://siskop.local/api/reports/shopping-savings-ledger?mode=sale_detail&sale_number=inv-20261105-001',
        db
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sale?.sale_number).toBe('INV-20261105-001');
    expect(body.sale?.items).toHaveLength(1);

    const headerQuery = queries.find((q) => q.sql.includes('FROM sales s'));
    expect(headerQuery?.sql).toContain('WHERE s.sale_number = ?');
    expect(headerQuery?.sql).not.toContain('UPPER(TRIM(s.sale_number))');
    expect(headerQuery?.bindings).toEqual(['INV-20261105-001']);
  });

  it('POST sync_orphan_sales tetap safe no-op tanpa menyentuh database', async () => {
    const db = { prepare: vi.fn() } as unknown as D1Database;
    const res = await onRequestPost(
      makeContext('https://siskop.local/api/reports/shopping-savings-ledger', db, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_orphan_sales' }),
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toEqual({ success: true, syncedCount: 0, archived: true });
    expect((db as any).prepare).not.toHaveBeenCalled();
  });
});
