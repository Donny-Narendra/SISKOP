import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiFetch } from '../lib/apiClient';
import {
  clearTierCache,
  buildSavingsRateResolver,
  resolveMemberSavingsRate,
  SavingsRateTier,
  DepositTypeRateRef,
  MemberLebaranRate
} from './savingsRateService';
import { getComplianceMatrixData } from './complianceService';
import { calculateMemberCumulativeBills } from './setoranService';
import {
  getDepositTypes,
  getMonthlyDepositCommitments
} from './depositManagementService';
import { buildSavingsTemplateRows } from './batchUpdateService';
import { calculateTotalChecked, calculateFifoAllocation } from './savingsMatrixService';
import { loanService } from './loanService';

interface MockTables {
  anggota: any[];
  deposit_types: any[];
  member_deposits: any[];
  deposit_transactions: any[];
  savings_rate_tiers: SavingsRateTier[];
  member_lebaran_rates: MemberLebaranRate[];
  system_settings: any[];
  loans: any[];
  loan_schedules: any[];
  koperasi_profile: any[];
}

let mockTables: MockTables;

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

function installApiFetchRouter() {
  vi.mocked(apiFetch).mockImplementation(async (rawUrl: string, options?: RequestInit) => {
    const parsedUrl = new URL(rawUrl, 'http://localhost');
    const pathname = parsedUrl.pathname;
    const method = (options?.method || 'GET').toUpperCase();

    if (pathname.startsWith('/api/members/') && method === 'GET') {
      const memberId = decodeURIComponent(pathname.slice('/api/members/'.length));
      const member = mockTables.anggota.find((m) => m.id === memberId) || null;
      const deposits = mockTables.member_deposits
        .filter((d) => d.member_id === memberId)
        .map((d) => {
          const dt =
            (Array.isArray(d.deposit_types) ? d.deposit_types[0] : d.deposit_types) ||
            mockTables.deposit_types.find((t) => t.id === d.deposit_type_id);
          return {
            ...d,
            deposit_type_code: dt?.code ?? d.deposit_type_code,
            deposit_type_name: dt?.name ?? d.deposit_type_name,
            default_amount: dt?.default_amount ?? d.default_amount ?? 0,
            deposit_types: dt ?? d.deposit_types,
          };
        });
      return { member, deposits };
    }

    if (pathname === '/api/members' && method === 'GET') {
      return { members: mockTables.anggota };
    }

    if (pathname === '/api/deposits/types' && method === 'GET') {
      return { types: mockTables.deposit_types };
    }

    if (pathname === '/api/deposits' && method === 'GET') {
      const memberId = parsedUrl.searchParams.get('member_id') || '';
      const accounts = (
        memberId
          ? mockTables.member_deposits.filter((d) => d.member_id === memberId)
          : mockTables.member_deposits
      ).map((d) => {
        const dt =
          (Array.isArray(d.deposit_types) ? d.deposit_types[0] : d.deposit_types) ||
          mockTables.deposit_types.find((t) => t.id === d.deposit_type_id);
        return {
          ...d,
          deposit_type_code: dt?.code ?? d.deposit_type_code,
          deposit_type_name: dt?.name ?? d.deposit_type_name,
          deposit_types: dt ?? d.deposit_types,
        };
      });
      const accountIds = new Set(accounts.map((a) => a.id));
      const transactions = (
        memberId
          ? mockTables.deposit_transactions.filter((tx) => accountIds.has(tx.member_deposit_id))
          : mockTables.deposit_transactions
      ).map((tx) => {
        const acc = mockTables.member_deposits.find((d) => d.id === tx.member_deposit_id);
        return {
          ...tx,
          member_id: tx.member_id ?? acc?.member_id,
          deposit_type_id: tx.deposit_type_id ?? acc?.deposit_type_id,
        };
      });
      return {
        accounts,
        transactions,
        types: mockTables.deposit_types,
      };
    }

    if (pathname === '/api/deposits/rates' && method === 'GET') {
      const memberId = parsedUrl.searchParams.get('member_id') || '';
      const memberRates = memberId
        ? mockTables.member_lebaran_rates.filter((r) => r.member_id === memberId)
        : mockTables.member_lebaran_rates;
      return {
        tiers: mockTables.savings_rate_tiers,
        memberRates,
      };
    }

    if (pathname === '/api/deposits/lebaran-cycles' && method === 'GET') {
      return { cycles: [] };
    }

    if (pathname === '/api/system-settings' && method === 'GET') {
      const key = parsedUrl.searchParams.get('key') || '';
      if (key) {
        const found = mockTables.system_settings.find((s) => s.key === key);
        return { key, value: found?.value ?? null, setting: found ?? null };
      }
      return { settings: mockTables.system_settings };
    }

    if (pathname === '/api/loans' && method === 'GET') {
      const memberId = parsedUrl.searchParams.get('member_id') || '';
      const loans = memberId
        ? mockTables.loans.filter((l) => l.member_id === memberId)
        : mockTables.loans;
      return { loans };
    }

    if (pathname.startsWith('/api/loans/') && method === 'GET') {
      const loanId = decodeURIComponent(pathname.slice('/api/loans/'.length));
      const loan = mockTables.loans.find((l) => l.id === loanId) || null;
      const schedules = mockTables.loan_schedules.filter((s) => s.loan_id === loanId);
      return { loan, schedules, repayments: [] };
    }

    throw new Error(`Unhandled mocked apiFetch in savingsRateParity.test.ts: ${method} ${rawUrl}`);
  });
}

function resetScenario(tiers: SavingsRateTier[], lebaranMasterDefault: number, paidLebaranNov2026: number) {
  mockTables = {
    anggota: [
      {
        id: 'mem-1',
        nama: 'Briptu Uji Lebaran',
        nrp: 'NRP-2026',
        status: 'aktif',
        membership_status: 'ACTIVE',
        tgl_awal_anggota: '2026-11-01',
        created_at: '2026-11-01T00:00:00Z',
      },
    ],
    deposit_types: [
      { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', frequency_type: 'one_time', default_amount: 100000, can_be_withdrawn: false, is_active: true },
      { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 200000, can_be_withdrawn: false, is_active: true },
      { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', frequency_type: 'monthly', default_amount: 50000, can_be_withdrawn: true, is_active: true },
      { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran', frequency_type: 'monthly', default_amount: lebaranMasterDefault, can_be_withdrawn: true, is_active: true },
    ],
    member_deposits: [
      { id: 'md-pokok', member_id: 'mem-1', deposit_type_id: 'dt-pokok' },
      { id: 'md-wajib', member_id: 'mem-1', deposit_type_id: 'dt-wajib' },
      { id: 'md-belanja', member_id: 'mem-1', deposit_type_id: 'dt-belanja' },
      { id: 'md-lebaran', member_id: 'mem-1', deposit_type_id: 'dt-lebaran' },
    ],
    deposit_transactions: [
      {
        id: 'tx-pokok',
        member_deposit_id: 'md-pokok',
        amount: 100000,
        transaction_type: 'deposit',
        for_year: 2026,
        for_month: 11,
        description: 'Setoran Pokok Lunas',
        member_deposits: { member_id: 'mem-1', deposit_type_id: 'dt-pokok' },
      },
      ...(paidLebaranNov2026 > 0
        ? [
            {
              id: 'tx-lebaran-nov',
              member_deposit_id: 'md-lebaran',
              amount: paidLebaranNov2026,
              transaction_type: 'deposit',
              for_year: 2026,
              for_month: 11,
              description: 'Setoran Lebaran Nov 2026',
              member_deposits: { member_id: 'mem-1', deposit_type_id: 'dt-lebaran' },
            },
          ]
        : []),
    ],
    savings_rate_tiers: tiers,
    member_lebaran_rates: [],
    system_settings: [
      { key: 'initial_savings_effective_date', value: '2026-10-01' },
    ],
    loans: [],
    loan_schedules: [],
    koperasi_profile: [],
  };
}

describe('Cross-Module Simpanan Lebaran Rate Parity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTierCache();
    installApiFetchRouter();
  });

  it('Case A: prioritizes active savings_rate_tiers (300k) over master deposit_types.default_amount (200k) identically across all modules', async () => {
    const tiers: SavingsRateTier[] = [
      {
        id: 'tier-leb-2026',
        deposit_type_code: 'LEBARAN',
        start_year: 2026,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 300000,
      },
    ];
    resetScenario(tiers, 200000, 200000);

    // 1. Direct resolver
    const resolver = buildSavingsRateResolver(
      tiers,
      mockTables.deposit_types as DepositTypeRateRef[]
    );
    expect(resolver.getRateForPeriod('LEBARAN', 2026, 11)).toBe(300000);

    // 2. /admin/master-simpan-pinjam (getDepositTypes) & /admin/simpanan (getMonthlyDepositCommitments)
    const masterTypes = await getDepositTypes();
    const lebaranMaster = masterTypes.find((dt) => dt.code === 'LEBARAN');
    expect(lebaranMaster?.effective_amount).toBe(300000);
    expect(lebaranMaster?.rate_source).toBe('tier');

    const commitments = await getMonthlyDepositCommitments(11, 2026);
    const lebaranComm = commitments.find((c) => c.deposit_type_id === 'dt-lebaran');
    expect(lebaranComm?.commitment_amount).toBe(300000);
    expect(lebaranComm?.remaining_balance).toBe(100000); // 300k - 200k paid
    expect(lebaranComm?.status).toBe('belum_lunas');

    // 3. /admin/compliance-matrix (getComplianceMatrixData)
    const matrix = await getComplianceMatrixData(2026);
    const novCell = matrix.rows[0].months[10]; // index 10 = November
    expect(novCell?.lebaran).toEqual({
      status: 'partial',
      amount: 200000,
      targetAmount: 300000,
    });

    // 4. /admin/setoran (calculateMemberCumulativeBills)
    const setoranSummary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const lebaranBill = setoranSummary.items.find((i) => i.code === 'LEBARAN');
    expect(lebaranBill?.totalDue).toBe(100000); // 300k target - 200k paid
    expect(lebaranBill?.unpaidMonths[0].expectedAmount).toBe(300000);

    // 5. /admin/batch-update (buildSavingsTemplateRows)
    const batchRows = buildSavingsTemplateRows(
      mockTables.anggota,
      mockTables.member_deposits,
      mockTables.deposit_types,
      mockTables.deposit_transactions,
      [],
      100000,
      11,
      2026,
      tiers
    );
    const batchLebaran = batchRows.find((r) => r.kode_simpanan === 'LEBARAN');
    expect(batchLebaran?.telah_dibayar).toBe(200000);
    expect(batchLebaran?.jumlah_bayar).toBe(100000); // 300k target - 200k paid
  });

  it('Case B: falls back to master deposit_types.default_amount (250k) identically across all modules when no tier covers 2026-11', async () => {
    const oldTiers: SavingsRateTier[] = [
      {
        id: 'tier-leb-old',
        deposit_type_code: 'LEBARAN',
        start_year: 2024,
        start_month: 1,
        end_year: 2025,
        end_month: 12,
        monthly_rate: 50000,
      },
    ];
    resetScenario(oldTiers, 250000, 100000);

    // 1. Direct resolver
    const resolver = buildSavingsRateResolver(
      oldTiers,
      mockTables.deposit_types as DepositTypeRateRef[]
    );
    expect(resolver.getRateForPeriod('LEBARAN', 2026, 11)).toBe(250000);

    // 2. /admin/master-simpan-pinjam & /admin/simpanan
    const masterTypes = await getDepositTypes();
    const lebaranMaster = masterTypes.find((dt) => dt.code === 'LEBARAN');
    expect(lebaranMaster?.effective_amount).toBe(250000);
    expect(lebaranMaster?.rate_source).toBe('master');

    const commitments = await getMonthlyDepositCommitments(11, 2026);
    const lebaranComm = commitments.find((c) => c.deposit_type_id === 'dt-lebaran');
    expect(lebaranComm?.commitment_amount).toBe(250000);
    expect(lebaranComm?.remaining_balance).toBe(150000); // 250k - 100k paid
    expect(lebaranComm?.status).toBe('belum_lunas');

    // 3. /admin/compliance-matrix
    const matrix = await getComplianceMatrixData(2026);
    const novCell = matrix.rows[0].months[10];
    expect(novCell?.lebaran).toEqual({
      status: 'partial',
      amount: 100000,
      targetAmount: 250000,
    });

    // 4. /admin/setoran
    const setoranSummary = await calculateMemberCumulativeBills('mem-1', 2026, 11);
    const lebaranBill = setoranSummary.items.find((i) => i.code === 'LEBARAN');
    expect(lebaranBill?.totalDue).toBe(150000); // 250k target - 100k paid
    expect(lebaranBill?.unpaidMonths[0].expectedAmount).toBe(250000);

    // 5. /admin/batch-update
    const batchRows = buildSavingsTemplateRows(
      mockTables.anggota,
      mockTables.member_deposits,
      mockTables.deposit_types,
      mockTables.deposit_transactions,
      [],
      100000,
      11,
      2026,
      oldTiers
    );
    const batchLebaran = batchRows.find((r) => r.kode_simpanan === 'LEBARAN');
    expect(batchLebaran?.telah_dibayar).toBe(100000);
    expect(batchLebaran?.jumlah_bayar).toBe(150000); // 250k target - 100k paid
  });

  it('Case C: differentiates personal Lebaran rate (Agus Susanto 400k) vs global rate (Budi Saputra 200k) across all modules', async () => {
    const globalTiers: SavingsRateTier[] = [
      {
        id: 'tier-wajib-global',
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 200000,
      },
      {
        id: 'tier-belanja-global',
        deposit_type_code: 'BELANJA',
        start_year: 2025,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 50000,
      },
      {
        id: 'tier-leb-global',
        deposit_type_code: 'LEBARAN',
        start_year: 2025,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 200000,
      },
    ];

    const personalRates: MemberLebaranRate[] = [
      {
        id: 'mlr-agus-2026',
        member_id: 'mem-agus',
        effective_year: 2026,
        effective_month: 4,
        monthly_rate: 400000,
        cycle_label: 'Awal Siklus Lebaran 2026',
      },
    ];

    mockTables = {
      anggota: [
        {
          id: 'mem-agus',
          nama: 'Agus Susanto',
          nrp: 'NRP-AGUS',
          status: 'aktif',
          membership_status: 'ACTIVE',
          master_thp: 6000000,
          tgl_awal_anggota: '2026-11-01',
          created_at: '2026-11-01T00:00:00Z',
        },
        {
          id: 'mem-budi',
          nama: 'Budi Saputra',
          nrp: 'NRP-BUDI',
          status: 'aktif',
          membership_status: 'ACTIVE',
          master_thp: 6000000,
          tgl_awal_anggota: '2026-11-01',
          created_at: '2026-11-01T00:00:00Z',
        },
      ],
      deposit_types: [
        { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', frequency_type: 'one_time', default_amount: 100000, can_be_withdrawn: false, is_active: true },
        { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 200000, can_be_withdrawn: false, is_active: true },
        { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', frequency_type: 'monthly', default_amount: 50000, can_be_withdrawn: true, is_active: true },
        { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran', frequency_type: 'monthly', default_amount: 200000, can_be_withdrawn: true, is_active: true },
      ],
      member_deposits: [
        { id: 'md-agus-pokok', member_id: 'mem-agus', deposit_type_id: 'dt-pokok', is_terminated: false, deposit_types: { code: 'POKOK', name: 'Simpanan Pokok', default_amount: 100000 } },
        { id: 'md-agus-wajib', member_id: 'mem-agus', deposit_type_id: 'dt-wajib', is_terminated: false, deposit_types: { code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 200000 } },
        { id: 'md-agus-belanja', member_id: 'mem-agus', deposit_type_id: 'dt-belanja', is_terminated: false, deposit_types: { code: 'BELANJA', name: 'Simpanan Belanja', default_amount: 50000 } },
        { id: 'md-agus-lebaran', member_id: 'mem-agus', deposit_type_id: 'dt-lebaran', is_terminated: false, deposit_types: { code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 200000 } },
        { id: 'md-budi-pokok', member_id: 'mem-budi', deposit_type_id: 'dt-pokok', is_terminated: false, deposit_types: { code: 'POKOK', name: 'Simpanan Pokok', default_amount: 100000 } },
        { id: 'md-budi-wajib', member_id: 'mem-budi', deposit_type_id: 'dt-wajib', is_terminated: false, deposit_types: { code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 200000 } },
        { id: 'md-budi-belanja', member_id: 'mem-budi', deposit_type_id: 'dt-belanja', is_terminated: false, deposit_types: { code: 'BELANJA', name: 'Simpanan Belanja', default_amount: 50000 } },
        { id: 'md-budi-lebaran', member_id: 'mem-budi', deposit_type_id: 'dt-lebaran', is_terminated: false, deposit_types: { code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 200000 } },
      ],
      deposit_transactions: [
        {
          id: 'tx-agus-pokok',
          member_deposit_id: 'md-agus-pokok',
          amount: 100000,
          transaction_type: 'deposit',
          for_year: 2026,
          for_month: 11,
          description: 'Setoran Pokok Lunas',
          member_deposits: { member_id: 'mem-agus', deposit_type_id: 'dt-pokok' },
        },
        {
          id: 'tx-budi-pokok',
          member_deposit_id: 'md-budi-pokok',
          amount: 100000,
          transaction_type: 'deposit',
          for_year: 2026,
          for_month: 11,
          description: 'Setoran Pokok Lunas',
          member_deposits: { member_id: 'mem-budi', deposit_type_id: 'dt-pokok' },
        },
        {
          id: 'tx-agus-leb-nov',
          member_deposit_id: 'md-agus-lebaran',
          amount: 200000,
          transaction_type: 'deposit',
          for_year: 2026,
          for_month: 11,
          description: 'Setoran Lebaran Nov 2026 Agus',
          member_deposits: { member_id: 'mem-agus', deposit_type_id: 'dt-lebaran' },
        },
        {
          id: 'tx-budi-leb-nov',
          member_deposit_id: 'md-budi-lebaran',
          amount: 200000,
          transaction_type: 'deposit',
          for_year: 2026,
          for_month: 11,
          description: 'Setoran Lebaran Nov 2026 Budi',
          member_deposits: { member_id: 'mem-budi', deposit_type_id: 'dt-lebaran' },
        },
      ],
      savings_rate_tiers: globalTiers,
      member_lebaran_rates: personalRates,
      system_settings: [
        { key: 'initial_savings_effective_date', value: '2026-10-01' },
      ],
      loans: [],
      loan_schedules: [],
      koperasi_profile: [],
    };

    // 1. Direct resolver
    expect(
      resolveMemberSavingsRate('mem-agus', 'LEBARAN', 2026, 11, {
        globalTiers,
        depositTypes: mockTables.deposit_types,
        memberLebaranRates: personalRates,
      })
    ).toBe(400000);
    expect(
      resolveMemberSavingsRate('mem-budi', 'LEBARAN', 2026, 11, {
        globalTiers,
        depositTypes: mockTables.deposit_types,
        memberLebaranRates: personalRates,
      })
    ).toBe(200000);

    // 2. /admin/simpanan (getMonthlyDepositCommitments)
    const commitments = await getMonthlyDepositCommitments(11, 2026);
    const agusComm = commitments.find(
      (c) => c.member_id === 'mem-agus' && c.deposit_type_id === 'dt-lebaran'
    );
    const budiComm = commitments.find(
      (c) => c.member_id === 'mem-budi' && c.deposit_type_id === 'dt-lebaran'
    );
    expect(agusComm?.commitment_amount).toBe(400000);
    expect(agusComm?.remaining_balance).toBe(200000);
    expect(agusComm?.status).toBe('belum_lunas');
    expect(budiComm?.commitment_amount).toBe(200000);
    expect(budiComm?.remaining_balance).toBe(0);
    expect(budiComm?.status).toBe('lunas');

    // 3. /admin/compliance-matrix (getComplianceMatrixData)
    const matrix = await getComplianceMatrixData(2026);
    const agusRow = matrix.rows.find((r) => r.member_id === 'mem-agus');
    const budiRow = matrix.rows.find((r) => r.member_id === 'mem-budi');
    expect(agusRow?.months[10]?.lebaran).toEqual({
      status: 'partial',
      amount: 200000,
      targetAmount: 400000,
    });
    expect(budiRow?.months[10]?.lebaran).toEqual({
      status: 'paid',
      amount: 200000,
    });

    // 4. /admin/setoran (calculateMemberCumulativeBills)
    const agusBills = await calculateMemberCumulativeBills('mem-agus', 2026, 11);
    const agusLebaranBill = agusBills.items.find((i) => i.code === 'LEBARAN');
    expect(agusLebaranBill?.totalDue).toBe(200000); // 400k - 200k paid
    expect(agusLebaranBill?.unpaidMonths[0].expectedAmount).toBe(400000);

    const budiBills = await calculateMemberCumulativeBills('mem-budi', 2026, 11);
    const budiLebaranBill = budiBills.items.find((i) => i.code === 'LEBARAN');
    expect(budiLebaranBill).toBeUndefined(); // 200k - 200k paid -> settled

    // 5. /admin/batch-update (buildSavingsTemplateRows)
    const batchRows = buildSavingsTemplateRows(
      mockTables.anggota,
      mockTables.member_deposits,
      mockTables.deposit_types,
      mockTables.deposit_transactions,
      [],
      100000,
      11,
      2026,
      globalTiers,
      personalRates
    );
    const agusBatchLeb = batchRows.find((r) => r.nrp === 'NRP-AGUS' && r.kode_simpanan === 'LEBARAN');
    const budiBatchLeb = batchRows.find((r) => r.nrp === 'NRP-BUDI' && r.kode_simpanan === 'LEBARAN');
    expect(agusBatchLeb?.jumlah_bayar).toBe(200000); // 400k target - 200k paid
    expect(budiBatchLeb?.jumlah_bayar).toBe(0); // 200k target - 200k paid

    // 6. Buku Besar Matriks helpers (calculateTotalChecked & calculateFifoAllocation)
    expect(
      calculateTotalChecked(
        ['2026-11'],
        'LEBARAN',
        globalTiers,
        undefined,
        mockTables.deposit_types,
        'mem-agus',
        personalRates
      )
    ).toBe(400000);
    expect(
      calculateTotalChecked(
        ['2026-11'],
        'LEBARAN',
        globalTiers,
        undefined,
        mockTables.deposit_types,
        'mem-budi',
        personalRates
      )
    ).toBe(200000);

    const fifoAgus = calculateFifoAllocation(
      800000,
      [
        { year: 2026, month: 11, key: '2026-11' },
        { year: 2026, month: 12, key: '2026-12' },
        { year: 2027, month: 1, key: '2027-01' },
      ],
      'LEBARAN',
      globalTiers,
      '2026-11-01',
      'md-agus-lebaran',
      undefined,
      '2026-10-01',
      mockTables.deposit_types,
      'mem-agus',
      personalRates
    );
    expect(fifoAgus.matchedKeys).toEqual(['2026-11', '2026-12']); // 800k / 400k = 2 months

    // 7. /admin/pengajuan-pinjaman (loanService.getMemberTHP)
    const agusThp = await loanService.getMemberTHP('mem-agus');
    const budiThp = await loanService.getMemberTHP('mem-budi');
    // Agus: WAJIB (200k) + BELANJA (50k) + LEBARAN personal (400k) = 650k
    expect(agusThp.savings_deduction).toBe(650000);
    expect(agusThp.remaining_thp).toBe(5350000);
    // Budi: WAJIB (200k) + BELANJA (50k) + LEBARAN global (200k) = 450k
    expect(budiThp.savings_deduction).toBe(450000);
    expect(budiThp.remaining_thp).toBe(5550000);
  });
});
