import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getAllFailedDebits,
  computeFailedDebitSummary,
  recordOrTopupFailedDebit,
  recordFailedDebitPayment,
  getFailedDebitHistory,
  getAllFailedDebitDataForExport,
  importFailedDebitsBatch,
  resetAllFailedDebitsData,
  type FailedDebitRecord,
} from './failedDebitService';
import { supabase } from '../lib/supabaseClient';

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
  },
}));

interface MockDbState {
  anggota: any[];
  failed_debits: any[];
  failed_debit_transactions: any[];
  cash_flow: any[];
}

function createInMemorySupabaseMock(initial?: Partial<MockDbState>) {
  const db: MockDbState = {
    anggota: initial?.anggota ?? [
      { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso', tanggal_lahir: '1985-04-12' },
      { id: 'mem-2', nrp: '445566', nama: 'Siti Aminah', tanggal_lahir: '1990-08-20' },
    ],
    failed_debits: initial?.failed_debits ?? [],
    failed_debit_transactions: initial?.failed_debit_transactions ?? [],
    cash_flow: initial?.cash_flow ?? [],
  };

  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}-${idSeq++}`;

  (supabase.from as any).mockImplementation((table: keyof MockDbState) => {
    const applySelectRelation = (row: any) => {
      if (table === 'failed_debits') {
        const member = db.anggota.find((m) => m.id === row.member_id) || null;
        const txs = db.failed_debit_transactions.filter((t) => t.failed_debit_id === row.id);
        return { ...row, anggota: member, transactions: txs };
      }
      return { ...row };
    };

    const buildQueryChain = (initialRows: any[]) => {
      let rows = [...initialRows];
      const filters: Array<(r: any) => boolean> = [];
      const orderSpecs: Array<{ col: string; ascending: boolean }> = [];

      const execute = () => {
        let out = rows.filter((r) => filters.every((fn) => fn(r))).map(applySelectRelation);
        if (orderSpecs.length > 0) {
          out.sort((a, b) => {
            for (const spec of orderSpecs) {
              const av = String(a[spec.col] ?? '');
              const bv = String(b[spec.col] ?? '');
              const cmp = av.localeCompare(bv);
              if (cmp !== 0) return spec.ascending ? cmp : -cmp;
            }
            return 0;
          });
        }
        return out;
      };

      const chain: any = {
        eq(col: string, val: any) {
          filters.push((r) => r[col] === val);
          return chain;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderSpecs.push({ col, ascending: opts?.ascending !== false });
          return chain;
        },
        range: async (from: number, to: number) => {
          const out = execute();
          return { data: out.slice(from, to + 1), error: null };
        },
        maybeSingle: async () => {
          const out = execute();
          return { data: out[0] ?? null, error: null };
        },
        single: async () => {
          const out = execute();
          if (!out[0]) {
            return { data: null, error: { message: 'Row not found' } };
          }
          return { data: out[0], error: null };
        },
        then: (resolve: any, reject: any) => {
          return Promise.resolve({ data: execute(), error: null }).then(resolve, reject);
        },
      };
      return chain;
    };

    return {
      select: (_cols?: string) => buildQueryChain(db[table] || []),
      insert: (payload: any) => {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted = items.map((item) => {
          const row = {
            id: item.id || nextId(table),
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...item,
          };
          db[table].push(row);
          return { ...row };
        });

        const resultObj = {
          data: inserted,
          error: null,
          select: (_cols?: string) => ({
            single: async () => ({ data: inserted[0], error: null }),
          }),
          then: (resolve: any, reject: any) =>
            Promise.resolve({ data: inserted, error: null }).then(resolve, reject),
        };
        return resultObj;
      },
      update: (patch: Record<string, any>) => {
        const filters: Array<(r: any) => boolean> = [];
        const updChain: any = {
          eq(col: string, val: any) {
            filters.push((r) => r[col] === val);
            return updChain;
          },
          select: (_cols?: string) => ({
            single: async () => {
              const target = db[table].find((r) => filters.every((fn) => fn(r)));
              if (!target) return { data: null, error: { message: 'Not found' } };
              Object.assign(target, patch);
              return { data: { ...target }, error: null };
            },
          }),
        };
        return updChain;
      },
      delete: () => {
        const filters: Array<(r: any) => boolean> = [];
        const delChain: any = {
          eq(col: string, val: any) {
            filters.push((r) => r[col] === val);
            return delChain;
          },
          neq(col: string, val: any) {
            filters.push((r) => r[col] !== val);
            return delChain;
          },
          in(col: string, vals: any[]) {
            filters.push((r) => Array.isArray(vals) && vals.includes(r[col]));
            return delChain;
          },
          then: (resolve: any, reject: any) => {
            db[table] = db[table].filter((r) => !filters.every((fn) => fn(r)));
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          },
        };
        return delChain;
      },
    };
  });

  return db;
}

describe('failedDebitService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a new failed debit account (disbursement) and records cash_flow out', async () => {
    const db = createInMemorySupabaseMock();

    const result = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 500000,
      txDate: '2026-11-29',
      description: 'Talangan Angsuran Simpanan & Pihak Luar',
      userId: 'admin-1',
    });

    expect(result.mode).toBe('created');
    expect(result.cashFlowRecorded).toBe(true);
    expect(result.record.total_principal).toBe(500000);
    expect(result.record.total_paid).toBe(0);
    expect(result.record.remaining_balance).toBe(500000);
    expect(result.record.status).toBe('active');
    expect(result.transaction.tx_type).toBe('disbursement');
    expect(result.transaction.balance_after).toBe(500000);

    expect(db.failed_debits).toHaveLength(1);
    expect(db.failed_debit_transactions).toHaveLength(1);
    expect(db.cash_flow).toHaveLength(1);
    expect(db.cash_flow[0]).toMatchObject({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: 500000,
      reference_id: result.record.id,
    });
    expect(db.cash_flow[0].description).toContain('112233 - Budi Santoso');
  });

  it('accumulates top-up into existing active account without creating a duplicate active row', async () => {
    const db = createInMemorySupabaseMock();

    const first = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 500000,
      txDate: '2026-11-01',
      description: 'Talangan Angsuran Simpanan',
    });

    const second = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 250000,
      txDate: '2026-11-15',
      description: 'Tambahan Talangan Bulan Berikutnya',
    });

    expect(second.mode).toBe('topup');
    expect(second.record.id).toBe(first.record.id);
    expect(second.record.total_principal).toBe(750000);
    expect(second.record.remaining_balance).toBe(750000);
    expect(second.transaction.tx_type).toBe('topup');
    expect(second.transaction.balance_after).toBe(750000);

    expect(db.failed_debits).toHaveLength(1);
    expect(db.failed_debit_transactions).toHaveLength(2);
    expect(db.cash_flow).toHaveLength(2);
  });

  it('records note-only adjustment (amount = 0) on active account without cash_flow entry', async () => {
    const db = createInMemorySupabaseMock();

    await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 400000,
      txDate: '2026-11-01',
      description: 'Talangan Awal',
    });

    const noteRes = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 0,
      txDate: '2026-11-10',
      description: 'Catatan: anggota minta penjadwalan ulang bulan depan',
    });

    expect(noteRes.mode).toBe('note_adjustment');
    expect(noteRes.transaction.tx_type).toBe('note_adjustment');
    expect(noteRes.transaction.amount).toBe(0);
    expect(noteRes.transaction.balance_after).toBe(400000);
    expect(noteRes.cashFlowRecorded).toBe(false);
    expect(db.cash_flow).toHaveLength(1);
  });

  it('always records cash_flow out on disbursement even when recordCashOut is false', async () => {
    const db = createInMemorySupabaseMock();

    const res = await recordOrTopupFailedDebit({
      memberId: 'mem-2',
      amount: 300000,
      txDate: '2026-11-05',
      description: 'Saldo historis gagal debet',
      recordCashOut: false,
    });

    expect(res.mode).toBe('created');
    expect(res.cashFlowRecorded).toBe(true);
    expect(db.cash_flow).toHaveLength(1);
    expect(db.cash_flow[0]).toMatchObject({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: 300000,
    });
  });

  it('processes partial payments and transitions to paid_off when remaining reaches 0', async () => {
    const db = createInMemorySupabaseMock();

    const created = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 750000,
      txDate: '2026-11-01',
      description: 'Talangan Pinjaman',
    });

    const pay1 = await recordFailedDebitPayment({
      failedDebitId: created.record.id,
      amount: 300000,
      paymentDate: '2026-11-12',
      paymentMethod: 'tunai',
      notes: 'Cicilan 1',
    });

    expect(pay1.isPaidOff).toBe(false);
    expect(pay1.receiptNumber).toMatch(/^KW-GD-\d{6}$/);
    expect(pay1.record.total_paid).toBe(300000);
    expect(pay1.record.remaining_balance).toBe(450000);
    expect(pay1.record.status).toBe('active');
    expect(pay1.cashFlowRecorded).toBe(true);

    const pay2 = await recordFailedDebitPayment({
      failedDebitId: created.record.id,
      amount: 450000,
      paymentDate: '2026-11-20',
      paymentMethod: 'transfer',
    });

    expect(pay2.isPaidOff).toBe(true);
    expect(pay2.record.total_paid).toBe(750000);
    expect(pay2.record.remaining_balance).toBe(0);
    expect(pay2.record.status).toBe('paid_off');

    const inflowEntries = db.cash_flow.filter((c) => c.direction === 'in');
    expect(inflowEntries).toHaveLength(2);
    expect(inflowEntries[0].category).toBe('PELUNASAN_GAGAL_DEBET');
    expect(inflowEntries[1].category).toBe('PELUNASAN_GAGAL_DEBET');

    const history = await getFailedDebitHistory(created.record.id);
    expect(history).toHaveLength(3);
    expect(history.map((h) => h.tx_type)).toEqual(['disbursement', 'payment', 'payment']);
    expect(history.map((h) => h.balance_after)).toEqual([750000, 450000, 0]);
  });

  it('rejects invalid inputs and overpayments', async () => {
    const db = createInMemorySupabaseMock();

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: 0,
        txDate: '2026-11-29',
        description: 'Harus gagal karena belum ada akun aktif',
      })
    ).rejects.toThrow(/lebih besar dari Rp 0/i);

    const created = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 200000,
      txDate: '2026-11-29',
      description: 'Talangan',
    });

    await expect(
      recordFailedDebitPayment({
        failedDebitId: created.record.id,
        amount: 0,
        paymentDate: '2026-11-29',
        paymentMethod: 'tunai',
      })
    ).rejects.toThrow(/lebih besar dari Rp 0/i);

    await expect(
      recordFailedDebitPayment({
        failedDebitId: created.record.id,
        amount: 250000,
        paymentDate: '2026-11-29',
        paymentMethod: 'tunai',
      })
    ).rejects.toThrow(/melebihi sisa hutang/i);

    // Bayar lunas lalu pastikan pembayaran ulang ditolak
    await recordFailedDebitPayment({
      failedDebitId: created.record.id,
      amount: 200000,
      paymentDate: '2026-11-29',
      paymentMethod: 'tunai',
    });

    await expect(
      recordFailedDebitPayment({
        failedDebitId: created.record.id,
        amount: 10000,
        paymentDate: '2026-11-30',
        paymentMethod: 'tunai',
      })
    ).rejects.toThrow(/sudah berstatus lunas/i);

    const allList = await getAllFailedDebits('all');
    expect(allList).toHaveLength(1);
    expect(allList[0].anggota?.nama).toBe('Budi Santoso');
    expect(db.failed_debits[0].status).toBe('paid_off');
  });

  it('computes KPI summary accurately', () => {
    const sample: FailedDebitRecord[] = [
      {
        id: '1',
        member_id: 'm1',
        total_principal: 750000,
        total_paid: 300000,
        remaining_balance: 450000,
        status: 'active',
        created_at: '',
        updated_at: '',
      },
      {
        id: '2',
        member_id: 'm2',
        total_principal: 500000,
        total_paid: 500000,
        remaining_balance: 0,
        status: 'paid_off',
        created_at: '',
        updated_at: '',
      },
    ];

    expect(computeFailedDebitSummary(sample)).toEqual({
      totalActiveBalance: 450000,
      activeMemberCount: 1,
      totalPaidAmount: 800000,
      paidOffCount: 1,
    });
  });

  it('always records cash_flow in on payment even when recordCashIn is false', async () => {
    const db = createInMemorySupabaseMock();

    const created = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 500000,
      txDate: '2026-11-01',
      description: 'Migrasi saldo awal',
      recordCashOut: false,
    });

    const pay = await recordFailedDebitPayment({
      failedDebitId: created.record.id,
      amount: 200000,
      paymentDate: '2026-11-15',
      paymentMethod: 'potong_gaji',
      recordCashIn: false,
    });

    expect(pay.cashFlowRecorded).toBe(true);
    expect(pay.record.remaining_balance).toBe(300000);
    expect(db.cash_flow).toHaveLength(2);
    expect(db.cash_flow[1]).toMatchObject({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 200000,
    });
  });

  it('fetches full paginated export records and transactions', async () => {
    createInMemorySupabaseMock();

    await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 400000,
      txDate: '2026-11-01',
      description: 'Talangan 1',
    });

    const exportData = await getAllFailedDebitDataForExport('active');
    expect(exportData.records).toHaveLength(1);
    expect(exportData.transactions).toHaveLength(1);
    expect(exportData.transactions[0]).toMatchObject({
      nrp: '112233',
      nama: 'Budi Santoso',
      amount: 400000,
    });
  });

  it('exports all failed debit records (both active and paid_off) and all transactions when scope is all or omitted', async () => {
    createInMemorySupabaseMock();

    // Active record for mem-1
    await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 400000,
      txDate: '2026-11-01',
      description: 'Talangan Aktif',
    });

    // Paid-off record for mem-2
    const created2 = await recordOrTopupFailedDebit({
      memberId: 'mem-2',
      amount: 300000,
      txDate: '2026-11-02',
      description: 'Talangan Lunas',
    });
    await recordFailedDebitPayment({
      failedDebitId: created2.record.id,
      amount: 300000,
      paymentDate: '2026-11-10',
      paymentMethod: 'potong_gaji',
      notes: 'Pelunasan Penuh',
    });

    const exportAllDefault = await getAllFailedDebitDataForExport();
    expect(exportAllDefault.records).toHaveLength(2);
    expect(exportAllDefault.records.map((r) => r.status).sort()).toEqual(['active', 'paid_off']);
    expect(exportAllDefault.transactions).toHaveLength(3);

    const exportAllExplicit = await getAllFailedDebitDataForExport('all');
    expect(exportAllExplicit.records).toHaveLength(2);
    expect(exportAllExplicit.transactions).toHaveLength(3);
  });

  it('overwrites existing failed_debits cleanly in overwrite mode and records mandatory cash_flow idempotently', async () => {
    const db = createInMemorySupabaseMock();
    const progressCalls: Array<{ current: number; total: number; label: string }> = [];

    // Seed data lama milik mem-1 (sekaligus menghasilkan 1 entri cash_flow lama sebesar 900000)
    await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 900000,
      txDate: '2026-10-01',
      description: 'Saldo Lama',
      recordCashOut: false,
    });
    expect(db.cash_flow).toHaveLength(1);

    const importRows = [
      {
        rowNumber: 2,
        memberId: 'mem-1',
        nrp: '112233',
        nama: 'Budi Santoso',
        pangkat: 'AIPDA',
        totalTalangan: 500000,
        sudahDibayar: 150000,
        sisaHutang: 350000,
        status: 'active' as const,
        catatan: 'Hasil Rekonsiliasi Export',
      },
      {
        rowNumber: 3,
        memberId: 'mem-1',
        nrp: '112233',
        nama: 'Budi Santoso',
        pangkat: 'AIPDA',
        totalTalangan: 200000,
        sudahDibayar: 200000,
        sisaHutang: 0,
        status: 'paid_off' as const,
        catatan: 'Riwayat Lunas',
      },
      {
        rowNumber: 4,
        memberId: 'mem-2',
        nrp: '445566',
        nama: 'Siti Aminah',
        totalTalangan: 400000,
        sudahDibayar: 0,
        sisaHutang: 400000,
        status: 'active' as const,
        catatan: 'Talangan Baru',
      },
    ];

    const result = await importFailedDebitsBatch(
      importRows,
      { importMode: 'overwrite', recordCashFlow: false, userId: 'admin-1' },
      (current, total, label) => {
        progressCalls.push({ current, total, label });
      }
    );

    expect(progressCalls).toHaveLength(3);
    expect(result.successCount).toBe(3);
    expect(result.failedCount).toBe(0);

    expect(db.failed_debits).toHaveLength(3);
    const mem1Records = db.failed_debits.filter((r) => r.member_id === 'mem-1');
    expect(mem1Records).toHaveLength(2);
    expect(mem1Records[0]).toMatchObject({
      total_principal: 500000,
      total_paid: 150000,
      remaining_balance: 350000,
      status: 'active',
      notes: 'Hasil Rekonsiliasi Export',
    });
    expect(mem1Records[1]).toMatchObject({
      total_principal: 200000,
      total_paid: 200000,
      remaining_balance: 0,
      status: 'paid_off',
      notes: 'Riwayat Lunas',
    });

    // 2 tx untuk baris 1 mem-1 (disbursement + payment), 2 tx untuk baris 2 mem-1, 1 tx untuk mem-2
    expect(db.failed_debit_transactions).toHaveLength(5);

    const row1Txs = db.failed_debit_transactions.filter(
      (t) => t.failed_debit_id === mem1Records[0].id
    );
    expect(row1Txs.map((t) => ({ tx_type: t.tx_type, amount: t.amount, balance_after: t.balance_after }))).toEqual([
      { tx_type: 'disbursement', amount: 500000, balance_after: 500000 },
      { tx_type: 'payment', amount: 150000, balance_after: 350000 },
    ]);

    const row2Txs = db.failed_debit_transactions.filter(
      (t) => t.failed_debit_id === mem1Records[1].id
    );
    expect(row2Txs.map((t) => ({ tx_type: t.tx_type, amount: t.amount, balance_after: t.balance_after }))).toEqual([
      { tx_type: 'disbursement', amount: 200000, balance_after: 200000 },
      { tx_type: 'payment', amount: 200000, balance_after: 0 },
    ]);

    // Entri cash_flow lama milik mem-1 (900000) terhapus dan diganti 5 entri wajib dari 3 baris impor
    expect(db.cash_flow).toHaveLength(5);
    expect(db.cash_flow.find((c) => c.amount === 900000)).toBeUndefined();

    const outEntries = db.cash_flow.filter((c) => c.direction === 'out');
    const inEntries = db.cash_flow.filter((c) => c.direction === 'in');
    expect(outEntries).toHaveLength(3);
    expect(outEntries.map((e) => e.amount)).toEqual([500000, 200000, 400000]);
    expect(outEntries.every((e) => e.category === 'TALANGAN_GAGAL_DEBET')).toBe(true);

    expect(inEntries).toHaveLength(2);
    expect(inEntries[0]).toMatchObject({
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 150000,
    });
    expect(inEntries[0].description).toContain('Pelunasan Gagal Debet (Import)');
    expect(inEntries[0].description).toContain('Sisa: Rp 350.000');
    expect(inEntries[1]).toMatchObject({
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 200000,
    });
    expect(inEntries[1].description).toContain('Sisa: Rp 0');

    // Re-import dengan mode overwrite harus tetap idempoten (tidak menggandakan cash_flow)
    const reimportResult = await importFailedDebitsBatch(importRows, {
      importMode: 'overwrite',
      recordCashFlow: false,
      userId: 'admin-1',
    });
    expect(reimportResult.successCount).toBe(3);
    expect(db.cash_flow).toHaveLength(5);
  });

  it('accumulates balances into active record in append mode, transitions to paid_off, and always records cash_flow', async () => {
    const db = createInMemorySupabaseMock();

    await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 500000,
      txDate: '2026-11-01',
      description: 'Talangan Awal',
      recordCashOut: false,
    });

    const result = await importFailedDebitsBatch(
      [
        {
          rowNumber: 2,
          memberId: 'mem-1',
          nrp: '112233',
          nama: 'Budi Santoso',
          totalTalangan: 200000,
          sudahDibayar: 700000,
          sisaHutang: 0,
          status: 'paid_off',
          catatan: 'Top-up & Pelunasan Sekaligus',
        },
        {
          rowNumber: 3,
          memberId: 'mem-2',
          nrp: '445566',
          nama: 'Siti Aminah',
          totalTalangan: 300000,
          sudahDibayar: 100000,
          sisaHutang: 200000,
          status: 'active',
          catatan: 'Anggota Belum Punya Rekening Aktif',
        },
      ],
      { importMode: 'append', recordCashFlow: false, userId: 'admin-1' }
    );

    expect(result.successCount).toBe(2);
    expect(result.failedCount).toBe(0);

    expect(db.failed_debits).toHaveLength(2);
    expect(db.failed_debits[0]).toMatchObject({
      member_id: 'mem-1',
      total_principal: 700000,
      total_paid: 700000,
      remaining_balance: 0,
      status: 'paid_off',
    });
    expect(db.failed_debits[1]).toMatchObject({
      member_id: 'mem-2',
      total_principal: 300000,
      total_paid: 100000,
      remaining_balance: 200000,
      status: 'active',
    });

    const mem1Txs = db.failed_debit_transactions.filter(
      (t) => t.failed_debit_id === db.failed_debits[0].id
    );
    expect(mem1Txs.map((t) => ({ tx_type: t.tx_type, amount: t.amount, balance_after: t.balance_after }))).toEqual([
      { tx_type: 'disbursement', amount: 500000, balance_after: 500000 },
      { tx_type: 'topup', amount: 200000, balance_after: 700000 },
      { tx_type: 'payment', amount: 700000, balance_after: 0 },
    ]);

    const mem2Txs = db.failed_debit_transactions.filter(
      (t) => t.failed_debit_id === db.failed_debits[1].id
    );
    expect(mem2Txs.map((t) => ({ tx_type: t.tx_type, amount: t.amount, balance_after: t.balance_after }))).toEqual([
      { tx_type: 'disbursement', amount: 300000, balance_after: 300000 },
      { tx_type: 'payment', amount: 100000, balance_after: 200000 },
    ]);

    // 1 entri seed mem-1 (500000 out) + 2 entri append mem-1 (200000 out, 700000 in) + 2 entri mem-2 (300000 out, 100000 in)
    expect(db.cash_flow).toHaveLength(5);
    expect(db.cash_flow[1]).toMatchObject({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: 200000,
    });
    expect(db.cash_flow[2]).toMatchObject({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 700000,
    });
    expect(db.cash_flow[3]).toMatchObject({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: 300000,
    });
    expect(db.cash_flow[4]).toMatchObject({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 100000,
    });
  });

  it('throws an error when cash_flow insert fails during disbursement', async () => {
    createInMemorySupabaseMock();
    const originalFrom = (supabase.from as any).getMockImplementation();

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'cash_flow') {
        return {
          insert: async () => ({
            data: null,
            error: { message: 'RLS policy violation on cash_flow' },
          }),
        };
      }
      return originalFrom(table);
    });

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: 250000,
        txDate: '2026-11-29',
        description: 'Talangan gagal insert kas',
      })
    ).rejects.toThrow(/RLS policy violation on cash_flow/i);
  });

  it('resetAllFailedDebitsData clears failed_debits, failed_debit_transactions, and Gagal Debet cash_flow entries while preserving other cash_flow categories', async () => {
    const db = createInMemorySupabaseMock({
      cash_flow: [
        {
          id: 'cf-other-1',
          direction: 'in',
          category: 'SIMPANAN_WAJIB',
          amount: 100000,
          description: 'Setoran Simpanan Wajib',
        },
      ],
    });

    const created = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 500000,
      txDate: '2026-11-01',
      description: 'Talangan untuk direset',
    });

    await recordFailedDebitPayment({
      failedDebitId: created.record.id,
      amount: 200000,
      paymentDate: '2026-11-10',
      paymentMethod: 'tunai',
    });

    expect(db.failed_debits).toHaveLength(1);
    expect(db.failed_debit_transactions).toHaveLength(2);
    expect(db.cash_flow).toHaveLength(3);

    const res = await resetAllFailedDebitsData();
    expect(res).toEqual({ success: true });
    expect(db.failed_debit_transactions).toHaveLength(0);
    expect(db.failed_debits).toHaveLength(0);
    expect(db.cash_flow).toHaveLength(1);
    expect(db.cash_flow[0]).toMatchObject({
      id: 'cf-other-1',
      category: 'SIMPANAN_WAJIB',
    });
  });

  it('stamps effective period end-of-month transaction_date (2026-01-31) on disbursement, payment, multi-period split, and import while keeping real created_at', async () => {
    const db = createInMemorySupabaseMock();

    const created = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 700000,
      periodYear: 2026,
      periodMonth: 1,
      description: 'Talangan Periode Januari 2026',
      userId: 'admin-1',
    });

    expect(created.record.transaction_date).toBe('2026-01-31');
    expect(created.record.period_year).toBe(2026);
    expect(created.record.period_month).toBe(1);
    expect(created.transaction).toMatchObject({
      tx_date: '2026-01-31',
      transaction_date: '2026-01-31',
      period_year: 2026,
      period_month: 1,
    });
    expect(db.cash_flow[0]).toMatchObject({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: 700000,
      transaction_date: '2026-01-31',
    });
    expect(db.cash_flow[0].created_at).not.toBe('2026-01-31T12:00:00.000Z');

    // Single-period payment for Jan 2026
    const singlePay = await recordFailedDebitPayment({
      failedDebitId: created.record.id,
      amount: 200000,
      periodYear: 2026,
      periodMonth: 1,
      paymentMethod: 'tunai',
      notes: 'Cicilan Jan 2026',
    });
    expect(singlePay.transaction).toMatchObject({
      tx_date: '2026-01-31',
      transaction_date: '2026-01-31',
      period_year: 2026,
      period_month: 1,
    });
    expect(db.cash_flow[1]).toMatchObject({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 200000,
      transaction_date: '2026-01-31',
    });

    // Multi-period payment split across Jan 2026 and Feb 2026
    const multiPay = await recordFailedDebitPayment({
      failedDebitId: created.record.id,
      amount: 500000,
      paymentMethod: 'potong_gaji',
      notes: 'Pelunasan 2 periode',
      periodAllocations: [
        { periodYear: 2026, periodMonth: 1, amount: 200000 },
        { periodYear: 2026, periodMonth: 2, amount: 300000 },
      ],
    });
    expect(multiPay.isPaidOff).toBe(true);
    expect(multiPay.transactions).toHaveLength(2);
    expect(multiPay.transactions?.[0]).toMatchObject({
      amount: 200000,
      transaction_date: '2026-01-31',
      period_year: 2026,
      period_month: 1,
      balance_after: 300000,
    });
    expect(multiPay.transactions?.[1]).toMatchObject({
      amount: 300000,
      transaction_date: '2026-02-28',
      period_year: 2026,
      period_month: 2,
      balance_after: 0,
    });
    expect(db.cash_flow[2]).toMatchObject({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 200000,
      transaction_date: '2026-01-31',
    });
    expect(db.cash_flow[3]).toMatchObject({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: 300000,
      transaction_date: '2026-02-28',
    });

    // Batch import with effective period Jan 2026
    const importRes = await importFailedDebitsBatch(
      [
        {
          rowNumber: 2,
          memberId: 'mem-2',
          nrp: '445566',
          nama: 'Siti Aminah',
          totalTalangan: 400000,
          sudahDibayar: 150000,
          sisaHutang: 250000,
          status: 'active',
          catatan: 'Import Jan 2026',
        },
      ],
      {
        importMode: 'overwrite',
        periodYear: 2026,
        periodMonth: 1,
        userId: 'admin-1',
      }
    );
    expect(importRes.successCount).toBe(1);
    const mem2Fd = db.failed_debits.find((r) => r.member_id === 'mem-2');
    expect(mem2Fd).toMatchObject({
      transaction_date: '2026-01-31',
      period_year: 2026,
      period_month: 1,
    });
    const mem2CfRows = db.cash_flow.filter((c) => c.reference_id === mem2Fd.id);
    expect(mem2CfRows).toHaveLength(2);
    expect(mem2CfRows[0]).toMatchObject({
      direction: 'out',
      amount: 400000,
      transaction_date: '2026-01-31',
    });
    expect(mem2CfRows[1]).toMatchObject({
      direction: 'in',
      amount: 150000,
      transaction_date: '2026-01-31',
    });
  });
});
