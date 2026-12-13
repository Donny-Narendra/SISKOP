import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatShortPeriod,
  formatUnpaidMonthsSummary,
  getAggregateSavingsBills,
  paySavingsBillArrears,
} from './savingsBillingService';
import { clearTierCache } from './savingsRateService';
import { apiFetch } from '../lib/apiClient';
import * as masterSyncCache from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

interface MockTables {
  anggota: any[];
  deposit_types: any[];
  member_deposits: any[];
  deposit_transactions: any[];
  savings_rate_tiers: any[];
  member_lebaran_rates: any[];
  system_settings: any[];
  cash_flow: any[];
  audit_logs: any[];
}

const insertedLog: { table: string; payload: any }[] = [];
let tables: MockTables;

function resetTables(overrides: Partial<MockTables> = {}) {
  insertedLog.length = 0;
  tables = {
    anggota: [
      {
        id: 'mem-1',
        nama: 'Budi Santoso',
        nrp: '88010023',
        tanggal_lahir: '1985-05-20',
        status: 'aktif',
        membership_status: 'ACTIVE',
        created_at: '2026-11-05T08:00:00Z',
        joined_at: null,
      },
    ],
    deposit_types: [
      {
        id: 'dt-pokok',
        code: 'SP',
        name: 'Simpanan Pokok',
        frequency_type: 'one_time',
        default_amount: 100000,
        is_active: true,
      },
      {
        id: 'dt-wajib',
        code: 'SW',
        name: 'Simpanan Wajib',
        frequency_type: 'monthly',
        default_amount: 200000,
        is_active: true,
      },
      {
        id: 'dt-belanja',
        code: 'SB',
        name: 'Simpanan Belanja',
        frequency_type: 'monthly',
        default_amount: 50000,
        is_active: true,
      },
      {
        id: 'dt-lebaran',
        code: 'SL',
        name: 'Simpanan Hari Raya (Lebaran)',
        frequency_type: 'monthly',
        default_amount: 100000,
        is_active: true,
      },
      {
        id: 'dt-sukarela',
        code: 'SS',
        name: 'Simpanan Sukarela',
        frequency_type: 'voluntary',
        default_amount: 0,
        is_active: true,
      },
    ],
    member_deposits: [
      { id: 'md-pokok-1', member_id: 'mem-1', deposit_type_id: 'dt-pokok' },
      { id: 'md-wajib-1', member_id: 'mem-1', deposit_type_id: 'dt-wajib' },
      { id: 'md-belanja-1', member_id: 'mem-1', deposit_type_id: 'dt-belanja' },
      { id: 'md-lebaran-1', member_id: 'mem-1', deposit_type_id: 'dt-lebaran' },
    ],
    deposit_transactions: [],
    savings_rate_tiers: [
      {
        id: 'tier-wajib-2026',
        deposit_type_code: 'WAJIB',
        start_year: 2026,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 200000,
      },
      {
        id: 'tier-belanja-2026',
        deposit_type_code: 'BELANJA',
        start_year: 2026,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 50000,
      },
      {
        id: 'tier-lebaran-2026',
        deposit_type_code: 'LEBARAN',
        start_year: 2026,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 100000,
      },
    ],
    member_lebaran_rates: [],
    system_settings: [{ key: 'initial_savings_effective_date', value: '2026-03-01' }],
    cash_flow: [],
    audit_logs: [],
    ...overrides,
  };
}

function setupApiMock() {
  vi.mocked(apiFetch).mockImplementation(async (url: string, options?: RequestInit) => {
    const method = (options?.method || 'GET').toUpperCase();
    const parsedUrl = new URL(url, 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/members' && method === 'GET') {
      const statusParam = (parsedUrl.searchParams.get('status') || '').trim().toUpperCase();
      const members =
        statusParam === 'ACTIVE'
          ? tables.anggota.filter(
              (m) => String(m.membership_status || 'ACTIVE').toUpperCase() === 'ACTIVE'
            )
          : tables.anggota;
      return { members, total: members.length };
    }

    if (pathname === '/api/deposits' && method === 'GET') {
      return {
        accounts: tables.member_deposits,
        transactions: tables.deposit_transactions,
        types: tables.deposit_types,
      };
    }

    if (pathname === '/api/deposits/types' && method === 'GET') {
      return { types: tables.deposit_types };
    }

    if (pathname === '/api/deposits/rates' && method === 'GET') {
      const scope = (parsedUrl.searchParams.get('scope') || 'all').toLowerCase();
      const depositTypeCode = (parsedUrl.searchParams.get('deposit_type_code') || '').toUpperCase();
      const memberId = parsedUrl.searchParams.get('member_id') || '';

      const tiers =
        scope === 'all' || scope === 'tiers'
          ? tables.savings_rate_tiers.filter(
              (t) =>
                !depositTypeCode ||
                String(t.deposit_type_code || '').toUpperCase() === depositTypeCode
            )
          : [];
      const memberRates =
        scope === 'all' || scope === 'member_lebaran'
          ? tables.member_lebaran_rates.filter(
              (r) => !memberId || r.member_id === memberId
            )
          : [];

      return { tiers, memberRates };
    }

    if (pathname === '/api/system-settings' && method === 'GET') {
      const key = parsedUrl.searchParams.get('key') || '';
      const found = tables.system_settings.find((s) => s.key === key) || null;
      return {
        key,
        value: found ? found.value ?? null : null,
        setting: found,
      };
    }

    if (pathname === '/api/registers/next' && method === 'GET') {
      const prefix = (parsedUrl.searchParams.get('prefix') || 'KS').toUpperCase();
      const dateStr = parsedUrl.searchParams.get('date') || '2026-11-19';
      const yymm = dateStr.slice(2, 4) + dateStr.slice(5, 7);
      const seq = String(tables.deposit_transactions.length + 1).padStart(4, '0');
      return { code: `${prefix}${yymm}-${seq}` };
    }

    if (pathname === '/api/deposits/transactions' && method === 'POST') {
      const body = JSON.parse(String(options?.body || '{}'));
      const entries = Array.isArray(body.items) ? body.items : [body];
      const createdTxs: any[] = [];

      for (const entry of entries) {
        let memberDepositId = entry.member_deposit_id;
        if (!memberDepositId && entry.member_id && entry.deposit_type_id) {
          let existingAcc = tables.member_deposits.find(
            (md) => md.member_id === entry.member_id && md.deposit_type_id === entry.deposit_type_id
          );
          if (!existingAcc) {
            existingAcc = {
              id: `md-${tables.member_deposits.length + 1}`,
              member_id: entry.member_id,
              deposit_type_id: entry.deposit_type_id,
              balance: 0,
            };
            tables.member_deposits.push(existingAcc);
          }
          memberDepositId = existingAcc.id;
        }

        const txId = `deposit_transactions-${tables.deposit_transactions.length + 1}`;
        const tx = {
          id: txId,
          member_deposit_id: memberDepositId,
          amount: entry.amount,
          transaction_type: entry.transaction_type || 'deposit',
          for_month: entry.for_month ?? null,
          for_year: entry.for_year ?? null,
          period_month: entry.period_month ?? entry.for_month ?? null,
          period_year: entry.period_year ?? entry.for_year ?? null,
          transaction_date: entry.transaction_date || '2026-11-19',
          payment_method: entry.payment_method || 'tunai',
          reference_no: entry.reference_no || null,
          description: entry.description || '',
          notes: entry.notes || null,
          created_at: '2026-11-19T04:15:00.000Z',
        };
        tables.deposit_transactions.push(tx);
        insertedLog.push({ table: 'deposit_transactions', payload: tx });
        createdTxs.push(tx);

        const cf = {
          id: `cash_flow-${tables.cash_flow.length + 1}`,
          direction: 'in',
          category: entry.category || 'Setoran Simpanan',
          amount: entry.amount,
          reference_id: txId,
          description: entry.description || '',
          created_at: tx.created_at,
        };
        tables.cash_flow.push(cf);
        insertedLog.push({ table: 'cash_flow', payload: cf });
      }

      return {
        success: true,
        transaction: createdTxs[0] || null,
        transactions: createdTxs,
      };
    }

    throw new Error(`Unexpected apiFetch call in test: ${method} ${url}`);
  });
}

describe('savingsBillingService — Aggregate Arrears & Billing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTierCache();
    resetTables();
    setupApiMock();
  });

  it('calculates full 9-month arrears (Mar-26 s/d Nov-26 = Rp 1.800.000) for unpaid Simpanan Wajib', async () => {
    const dataset = await getAggregateSavingsBills(11, 2026);
    const wajibRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    );

    expect(wajibRow).toBeDefined();
    expect(wajibRow!.previousArrearsMonthsCount).toBe(8);
    expect(wajibRow!.previousArrearsAmount).toBe(1600000);
    expect(wajibRow!.currentMonthDue).toBe(200000);
    expect(wajibRow!.currentMonthPaid).toBe(0);
    expect(wajibRow!.totalAggregateBill).toBe(1800000);
    expect(wajibRow!.remainingArrears).toBe(1800000);
    expect(wajibRow!.unpaidMonthsCount).toBe(9);
    expect(wajibRow!.unpaidMonthsSummary).toBe('Mar-26 s/d Nov-26');
    expect(wajibRow!.status).toBe('MENUNGGAK');

    // Voluntary savings should NOT be billed
    const sukarelaRow = dataset.rows.find((r) => r.deposit_code === 'SS');
    expect(sukarelaRow).toBeUndefined();
  });

  it('keeps Mar-26 cut-off for bulk-imported members (recent created_at) and uses explicit joined_at when post-cutoff', async () => {
    resetTables({
      anggota: [
        {
          id: 'mem-bulk',
          nama: 'Anggota Impor',
          nrp: '111111',
          status: 'aktif',
          membership_status: 'ACTIVE',
          created_at: '2026-11-10T00:00:00Z',
          joined_at: null,
        },
        {
          id: 'mem-new',
          nama: 'Anggota Baru Sep',
          nrp: '222222',
          status: 'aktif',
          membership_status: 'ACTIVE',
          created_at: '2026-09-05T00:00:00Z',
          joined_at: '2026-09-05',
        },
      ],
      member_deposits: [],
    });

    const dataset = await getAggregateSavingsBills(11, 2026);
    const bulkWajib = dataset.rows.find(
      (r) => r.member_id === 'mem-bulk' && r.deposit_code === 'WAJIB'
    );
    const newWajib = dataset.rows.find(
      (r) => r.member_id === 'mem-new' && r.deposit_code === 'WAJIB'
    );

    expect(bulkWajib!.unpaidMonthsCount).toBe(9);
    expect(bulkWajib!.remainingArrears).toBe(1800000);

    // mem-new joined Sep-26 -> only Sep, Okt, Nov (3 months)
    expect(newWajib!.unpaidMonthsCount).toBe(3);
    expect(newWajib!.previousArrearsMonthsCount).toBe(2);
    expect(newWajib!.previousArrearsAmount).toBe(400000);
    expect(newWajib!.remainingArrears).toBe(600000);
    expect(newWajib!.unpaidMonthsSummary).toBe('Sep-26, Okt-26, Nov-26');
  });

  it('marks fully paid member (Mar-26 s/d Nov-26) as LUNAS with Rp 0 remaining', async () => {
    const txs = [];
    for (let m = 3; m <= 11; m++) {
      txs.push({
        id: `tx-w-${m}`,
        member_deposit_id: 'md-wajib-1',
        transaction_type: 'deposit',
        amount: 200000,
        for_year: 2026,
        for_month: m,
        description: `Setoran Wajib ${m}/2026`,
      });
    }
    resetTables({ deposit_transactions: txs });

    const dataset = await getAggregateSavingsBills(11, 2026);
    const wajibRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    );

    expect(wajibRow!.currentMonthDue).toBe(200000);
    expect(wajibRow!.currentMonthPaid).toBe(200000);
    expect(wajibRow!.previousArrearsAmount).toBe(0);
    expect(wajibRow!.remainingArrears).toBe(0);
    expect(wajibRow!.status).toBe('LUNAS');
  });

  it('detects partial payments accurately as PARSIAL and computes exact shortfall', async () => {
    const txs = [];
    for (let m = 3; m <= 10; m++) {
      txs.push({
        id: `tx-w-${m}`,
        member_deposit_id: 'md-wajib-1',
        transaction_type: 'deposit',
        amount: 200000,
        for_year: 2026,
        for_month: m,
        description: `Setoran Wajib ${m}/2026`,
      });
    }
    txs.push({
      id: 'tx-w-11-partial',
      member_deposit_id: 'md-wajib-1',
      transaction_type: 'deposit',
      amount: 50000,
      for_year: 2026,
      for_month: 11,
      description: 'Cicilan Wajib Nov 2026',
    });
    resetTables({ deposit_transactions: txs });

    const dataset = await getAggregateSavingsBills(11, 2026);
    const wajibRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    );

    expect(wajibRow!.status).toBe('PARSIAL');
    expect(wajibRow!.currentMonthDue).toBe(200000);
    expect(wajibRow!.currentMonthPaid).toBe(50000);
    expect(wajibRow!.remainingArrears).toBe(150000);
    expect(wajibRow!.unpaidMonthsSummary).toBe('Nov-26');
  });

  it('treats historical matrix-settled months as settled even if current tariff is higher', async () => {
    const txs = [
      {
        id: 'tx-matriks-mar',
        member_deposit_id: 'md-wajib-1',
        transaction_type: 'deposit',
        amount: 100000, // old lower tariff before hike to 200000
        for_year: 2026,
        for_month: 3,
        description: 'Setoran Matriks WAJIB Mar 2026',
      },
    ];
    resetTables({ deposit_transactions: txs });

    const dataset = await getAggregateSavingsBills(4, 2026);
    const wajibRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    );

    // Mar-26 is matrix-settled so previousArrearsAmount is 0; only Apr-26 (200k) is due -> BELUM_BAYAR
    expect(wajibRow!.previousArrearsAmount).toBe(0);
    expect(wajibRow!.currentMonthDue).toBe(200000);
    expect(wajibRow!.remainingArrears).toBe(200000);
    expect(wajibRow!.status).toBe('BELUM_BAYAR');
  });

  it('applies personal member_lebaran_rates overrides for Lebaran billing', async () => {
    resetTables({
      anggota: [
        {
          id: 'mem-agus',
          nama: 'Agus Personal',
          nrp: '1001',
          status: 'aktif',
          membership_status: 'ACTIVE',
        },
        {
          id: 'mem-budi',
          nama: 'Budi Global',
          nrp: '1002',
          status: 'aktif',
          membership_status: 'ACTIVE',
        },
      ],
      member_lebaran_rates: [
        {
          id: 'mlr-1',
          member_id: 'mem-agus',
          effective_year: 2026,
          effective_month: 3,
          monthly_rate: 400000,
        },
      ],
    });

    const dataset = await getAggregateSavingsBills(4, 2026);
    const agusLebaran = dataset.rows.find(
      (r) => r.member_id === 'mem-agus' && r.deposit_code === 'LEBARAN'
    );
    const budiLebaran = dataset.rows.find(
      (r) => r.member_id === 'mem-budi' && r.deposit_code === 'LEBARAN'
    );

    expect(agusLebaran!.currentMonthDue).toBe(400000);
    expect(agusLebaran!.remainingArrears).toBe(800000); // Mar + Apr @ 400k
    expect(budiLebaran!.currentMonthDue).toBe(100000);
    expect(budiLebaran!.remainingArrears).toBe(200000); // Mar + Apr @ 100k
  });

  it('calculates POKOK obligation (unpaid, partial, settled with withdrawals netted)', async () => {
    resetTables({
      anggota: [
        { id: 'm-unpaid', nama: 'A Unpaid', nrp: '1', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'm-partial', nama: 'B Partial', nrp: '2', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'm-paid', nama: 'C Paid', nrp: '3', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      member_deposits: [
        { id: 'md-p-1', member_id: 'm-unpaid', deposit_type_id: 'dt-pokok' },
        { id: 'md-p-2', member_id: 'm-partial', deposit_type_id: 'dt-pokok' },
        { id: 'md-p-3', member_id: 'm-paid', deposit_type_id: 'dt-pokok' },
      ],
      deposit_transactions: [
        {
          id: 'tx-p-2',
          member_deposit_id: 'md-p-2',
          transaction_type: 'deposit',
          amount: 40000,
          description: 'Cicilan Pokok',
        },
        {
          id: 'tx-p-3a',
          member_deposit_id: 'md-p-3',
          transaction_type: 'deposit',
          amount: 100000,
          description: 'Setoran Pokok',
        },
      ],
    });

    const dataset = await getAggregateSavingsBills(11, 2026);
    const pUnpaid = dataset.rows.find((r) => r.member_id === 'm-unpaid' && r.isPokok);
    const pPartial = dataset.rows.find((r) => r.member_id === 'm-partial' && r.isPokok);
    const pPaid = dataset.rows.find((r) => r.member_id === 'm-paid' && r.isPokok);

    expect(pUnpaid!.remainingArrears).toBe(100000);
    expect(pUnpaid!.status).toBe('MENUNGGAK');
    expect(pUnpaid!.unpaidMonthsSummary).toBe('Kewajiban Awal Keanggotaan');

    expect(pPartial!.remainingArrears).toBe(60000);
    expect(pPartial!.status).toBe('PARSIAL');

    expect(pPaid!.remainingArrears).toBe(0);
    expect(pPaid!.status).toBe('LUNAS');
  });

  it('excludes SUSPENDED, RESIGNED, and nonaktif members and sorts by remainingArrears DESC then nama ASC', async () => {
    resetTables({
      anggota: [
        { id: 'm-active-z', nama: 'Zainal', nrp: '1', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'm-active-a', nama: 'Andi', nrp: '2', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'm-susp', nama: 'Beku', nrp: '3', status: 'aktif', membership_status: 'SUSPENDED' },
        { id: 'm-nonaktif', nama: 'Keluar', nrp: '4', status: 'nonaktif', membership_status: 'RESIGNED' },
      ],
      deposit_types: [
        {
          id: 'dt-wajib',
          code: 'SW',
          name: 'Simpanan Wajib',
          frequency_type: 'monthly',
          default_amount: 200000,
          is_active: true,
        },
      ],
      member_deposits: [{ id: 'md-w-z', member_id: 'm-active-z', deposit_type_id: 'dt-wajib' }],
      deposit_transactions: [
        // Zainal pays Mar-26 (200k), so Zainal owes 200k in Apr-26 while Andi owes 400k
        {
          id: 'tx-z-3',
          member_deposit_id: 'md-w-z',
          transaction_type: 'deposit',
          amount: 200000,
          for_year: 2026,
          for_month: 3,
          description: 'Setoran Wajib Mar 2026',
        },
      ],
    });

    const dataset = await getAggregateSavingsBills(4, 2026);
    expect(dataset.totalActiveMembersCount).toBe(2);
    expect(dataset.rows.map((r) => r.anggota.nama)).toEqual(['Andi', 'Zainal']);
    expect(dataset.rows[0].remainingArrears).toBe(400000);
    expect(dataset.rows[1].remainingArrears).toBe(200000);
  });

  it('paySavingsBillArrears records FIFO deposit_transactions + cash_flow rows and auto-enrolls missing member_deposit', async () => {
    resetTables({
      member_deposits: [], // Force auto-creation on payment
    });

    const dataset = await getAggregateSavingsBills(11, 2026);
    const wajibRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    )!;
    expect(wajibRow.member_deposit_id).toBeNull();

    // Pay Rp 300.000 across selected Mar-26 (200k) and Apr-26 (100k partial)
    const payRes = await paySavingsBillArrears({
      bill: wajibRow,
      paymentAmount: 300000,
      selectedMonths: [
        { year: 2026, month: 3 },
        { year: 2026, month: 4 },
      ],
      paymentMethod: 'transfer_bank',
      notes: 'Cicilan 2 bulan',
    });

    expect(payRes.success).toBe(true);
    expect(payRes.totalAllocated).toBe(300000);
    expect(payRes.insertedCount).toBe(2);
    expect(payRes.allocations[0]).toMatchObject({ year: 2026, month: 3, amount: 200000 });
    expect(payRes.allocations[1]).toMatchObject({ year: 2026, month: 4, amount: 100000 });

    const depTxLogs = insertedLog.filter((l) => l.table === 'deposit_transactions');
    const cfLogs = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(depTxLogs).toHaveLength(2);
    expect(cfLogs).toHaveLength(2);
    expect(cfLogs[0].payload.direction).toBe('in');
    expect(cfLogs[0].payload.category).toBe('Setoran Simpanan');
    expect(cfLogs[0].payload.reference_id).toBe(payRes.allocations[0].txId);
    expect(cfLogs[0].payload.description).toContain('Budi Santoso');

    // Re-querying aggregate bills reflects the partial payment immediately
    const afterDataset = await getAggregateSavingsBills(11, 2026);
    const afterWajib = afterDataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    )!;
    expect(afterWajib.remainingArrears).toBe(1500000); // 1.800.000 - 300.000
    expect(afterWajib.status).toBe('PARSIAL');
    expect(afterWajib.unpaidMonthsCount).toBe(8); // Apr-26 (partial) s/d Nov-26
  });

  it('formats short period labels and non-contiguous unpaid month summaries cleanly', () => {
    expect(formatShortPeriod(2026, 3)).toBe('Mar-26');
    expect(formatShortPeriod(2026, 8)).toBe('Ags-26');

    const nonContiguous = formatUnpaidMonthsSummary([
      {
        year: 2026,
        month: 3,
        periodIndex: 2026 * 12 + 3,
        label: 'Mar-26',
        fullLabel: 'Maret 2026',
        expectedAmount: 200000,
        paidAmount: 0,
        remaining: 200000,
        isArrears: true,
      },
      {
        year: 2026,
        month: 4,
        periodIndex: 2026 * 12 + 4,
        label: 'Apr-26',
        fullLabel: 'April 2026',
        expectedAmount: 200000,
        paidAmount: 0,
        remaining: 200000,
        isArrears: true,
      },
      {
        year: 2026,
        month: 11,
        periodIndex: 2026 * 12 + 11,
        label: 'Nov-26',
        fullLabel: 'November 2026',
        expectedAmount: 200000,
        paidAmount: 0,
        remaining: 200000,
        isArrears: false,
      },
    ]);
    expect(nonContiguous.summary).toBe('Mar-26, Apr-26, Nov-26');

    const fourNonContiguous = formatUnpaidMonthsSummary([
      {
        year: 2026,
        month: 3,
        periodIndex: 2026 * 12 + 3,
        label: 'Mar-26',
        fullLabel: 'Maret 2026',
        expectedAmount: 200000,
        paidAmount: 0,
        remaining: 200000,
        isArrears: true,
      },
      {
        year: 2026,
        month: 5,
        periodIndex: 2026 * 12 + 5,
        label: 'Mei-26',
        fullLabel: 'Mei 2026',
        expectedAmount: 200000,
        paidAmount: 0,
        remaining: 200000,
        isArrears: true,
      },
      {
        year: 2026,
        month: 7,
        periodIndex: 2026 * 12 + 7,
        label: 'Jul-26',
        fullLabel: 'Juli 2026',
        expectedAmount: 200000,
        paidAmount: 0,
        remaining: 200000,
        isArrears: true,
      },
      {
        year: 2026,
        month: 11,
        periodIndex: 2026 * 12 + 11,
        label: 'Nov-26',
        fullLabel: 'November 2026',
        expectedAmount: 200000,
        paidAmount: 0,
        remaining: 200000,
        isArrears: false,
      },
    ]);
    expect(fourNonContiguous.summary).toBe('Mar-26, Mei-26, Jul-26 (+1 bln)');
  });

  it('paySavingsBillArrears for POKOK records for_month: null, for_year: null and matching cash_flow', async () => {
    resetTables();
    const dataset = await getAggregateSavingsBills(11, 2026);
    const pokokRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.isPokok
    )!;

    expect(pokokRow).toBeDefined();
    expect(pokokRow.remainingArrears).toBe(100000);

    const res = await paySavingsBillArrears({
      bill: pokokRow,
      paymentAmount: 100000,
      paymentMethod: 'tunai',
      notes: 'Pelunasan Pokok',
    });

    expect(res.success).toBe(true);
    expect(res.totalAllocated).toBe(100000);
    expect(res.allocations[0]).toMatchObject({
      year: null,
      month: null,
      amount: 100000,
    });

    const depTxLogs = insertedLog.filter((l) => l.table === 'deposit_transactions');
    const cfLogs = insertedLog.filter((l) => l.table === 'cash_flow');
    expect(depTxLogs).toHaveLength(1);
    expect(depTxLogs[0].payload.for_month).toBeNull();
    expect(depTxLogs[0].payload.for_year).toBeNull();
    expect(cfLogs).toHaveLength(1);
    expect(cfLogs[0].payload.category).toBe('Setoran Simpanan');
    expect(cfLogs[0].payload.direction).toBe('in');
  });

  it('resolves Jan-2026 cut-off from system_settings and calculates 11-month arrears (Jan-26 s/d Nov-26)', async () => {
    resetTables({
      anggota: [
        {
          id: 'mem-bagus',
          nama: 'BAGUS BUDI PRASETYO',
          nrp: '00050543',
          status: 'aktif',
          membership_status: 'ACTIVE',
          created_at: '2026-01-01T00:00:00Z',
          joined_at: null,
        },
      ],
      member_deposits: [
        { id: 'md-bagus-lebaran', member_id: 'mem-bagus', deposit_type_id: 'dt-lebaran' },
        { id: 'md-bagus-belanja', member_id: 'mem-bagus', deposit_type_id: 'dt-belanja' },
      ],
      member_lebaran_rates: [
        {
          id: 'mlr-bagus',
          member_id: 'mem-bagus',
          effective_year: 2026,
          effective_month: 1,
          monthly_rate: 200000,
        },
      ],
      system_settings: [{ key: 'initial_savings_effective_date', value: '2026-01-01' }],
    });

    const dataset = await getAggregateSavingsBills(11, 2026);
    expect(dataset.cutoffYear).toBe(2026);
    expect(dataset.cutoffMonth).toBe(1);
    expect(dataset.cutoffDate).toBe('2026-01-01');

    const lebaranRow = dataset.rows.find(
      (r) => r.member_id === 'mem-bagus' && r.deposit_code === 'LEBARAN'
    );
    const belanjaRow = dataset.rows.find(
      (r) => r.member_id === 'mem-bagus' && r.deposit_code === 'BELANJA'
    );

    expect(lebaranRow).toBeDefined();
    expect(lebaranRow!.unpaidMonthsCount).toBe(11);
    expect(lebaranRow!.previousArrearsMonthsCount).toBe(10);
    expect(lebaranRow!.previousArrearsAmount).toBe(2000000);
    expect(lebaranRow!.currentMonthDue).toBe(200000);
    expect(lebaranRow!.remainingArrears).toBe(2200000);
    expect(lebaranRow!.unpaidMonthsSummary).toBe('Jan-26 s/d Nov-26');
    expect(lebaranRow!.status).toBe('MENUNGGAK');

    expect(belanjaRow).toBeDefined();
    expect(belanjaRow!.unpaidMonthsCount).toBe(11);
    expect(belanjaRow!.previousArrearsMonthsCount).toBe(10);
    expect(belanjaRow!.previousArrearsAmount).toBe(500000);
    expect(belanjaRow!.currentMonthDue).toBe(50000);
    expect(belanjaRow!.remainingArrears).toBe(550000);
    expect(belanjaRow!.unpaidMonthsSummary).toBe('Jan-26 s/d Nov-26');
    expect(belanjaRow!.status).toBe('MENUNGGAK');
  });

  it('resolves Jan-2026 cut-off from opening balance transaction description when system_settings is empty', async () => {
    resetTables({
      system_settings: [],
      deposit_transactions: [
        {
          id: 'tx-opening-jan',
          member_deposit_id: 'md-wajib-1',
          transaction_type: 'deposit',
          amount: 1000000,
          for_year: null,
          for_month: null,
          description: 'Saldo Awal Cut-Off per 2026-01-01',
        },
      ],
    });

    const dataset = await getAggregateSavingsBills(11, 2026);
    expect(dataset.cutoffYear).toBe(2026);
    expect(dataset.cutoffMonth).toBe(1);
    expect(dataset.cutoffDate).toBe('2026-01-01');

    const wajibRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    );
    expect(wajibRow!.unpaidMonthsCount).toBe(11);
    expect(wajibRow!.previousArrearsMonthsCount).toBe(10);
    expect(wajibRow!.unpaidMonthsSummary).toBe('Jan-26 s/d Nov-26');
  });

  it('falls back to January of selectedYear when neither system_settings nor opening transactions exist', async () => {
    resetTables({
      system_settings: [],
      deposit_transactions: [],
    });

    const dataset = await getAggregateSavingsBills(11, 2026);
    expect(dataset.cutoffYear).toBe(2026);
    expect(dataset.cutoffMonth).toBe(1);
    expect(dataset.cutoffDate).toBe('2026-01-01');

    const wajibRow = dataset.rows.find(
      (r) => r.member_id === 'mem-1' && r.deposit_code === 'WAJIB'
    );
    expect(wajibRow!.unpaidMonthsCount).toBe(11);
    expect(wajibRow!.unpaidMonthsSummary).toBe('Jan-26 s/d Nov-26');
  });

  it('resolves Engine 2 monthly_summary_json and total_in_all_time via synced cache (keeping BELANJA paid: true at balance 0) and invalidates member_deposits on paySavingsBillArrears', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    resetTables({
      system_settings: [
        { key: 'initial_savings_effective_date', value: '2026-10-01' },
      ],
      member_deposits: [
        {
          id: 'md-pokok-e2',
          member_id: 'mem-1',
          deposit_type_id: 'dt-pokok',
          balance: 500000,
          total_in_all_time: 500000,
          monthly_summary_json: JSON.stringify({
            '2026-10': { in: 500000, out: 0, end_bal: 500000, paid: true },
          }),
        },
        {
          id: 'md-wajib-e2',
          member_id: 'mem-1',
          deposit_type_id: 'dt-wajib',
          balance: 200000,
          total_in_all_time: 200000,
          monthly_summary_json: JSON.stringify({
            '2026-10': { in: 200000, out: 0, end_bal: 200000, paid: true },
          }),
        },
        {
          id: 'md-belanja-e2',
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
          id: 'md-lebaran-e2',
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
    });

    const prevImpl = vi.mocked(apiFetch).getMockImplementation()!;
    const calledUrls: string[] = [];
    vi.mocked(apiFetch).mockImplementation(async (rawUrl: string, options?: RequestInit) => {
      calledUrls.push(rawUrl);
      if (rawUrl === '/api/deposits?view=accounts&scope=active') {
        return { accounts: tables.member_deposits };
      }
      return prevImpl(rawUrl, options);
    });

    const dataset = await getAggregateSavingsBills(11, 2026);
    expect(calledUrls.some((u) => u === '/api/deposits?view=all')).toBe(false);

    const pokokRow = dataset.rows.find((r) => r.deposit_code === 'POKOK');
    const belanjaRow = dataset.rows.find((r) => r.deposit_code === 'BELANJA');
    const wajibRow = dataset.rows.find((r) => r.deposit_code === 'WAJIB');

    expect(pokokRow?.status).toBe('LUNAS');
    expect(belanjaRow?.status).toBe('LUNAS');
    expect(wajibRow?.remainingArrears).toBe(200000);

    const payRes = await paySavingsBillArrears({
      bill: wajibRow!,
      paymentAmount: 200000,
      paymentMethod: 'tunai',
      referenceNo: 'KS2611-0099',
    });

    expect(payRes.success).toBe(true);
    const postTxCall = vi
      .mocked(apiFetch)
      .mock.calls.find(([u, o]) => u === '/api/deposits/transactions' && o?.method === 'POST');
    const postBody = JSON.parse((postTxCall?.[1] as RequestInit).body as string);
    expect(postBody.batch_ref).toBe('KS2611-0099');
    expect(postBody.reference_no).toBe('KS2611-0099');
    expect(invalidateSpy).toHaveBeenCalledWith('member_deposits');
  });
});
