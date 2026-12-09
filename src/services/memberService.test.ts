import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getMembersComprehensiveReport,
  getMembersTemplateExportData,
  MemberComprehensiveExportRow,
  createMember,
  importMembersChunked,
  resetAllMembersData,
  RESET_MEMBERS_CONFIRMATION_PHRASE,
  extractMemberTHP,
  getActiveMembersForLoan,
  getActiveMemberDepositDefaults,
  fetchAllAnggotaPaged,
  getAnggota,
  addAnggota,
  updateAnggota,
  updateMemberSuspensionStatus,
  deleteAnggota,
  getAnggotaWithSimpanan,
} from './memberService';
import { apiFetch } from '../lib/apiClient';
import { clearTierCache } from './savingsRateService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);

describe('memberService - getMembersComprehensiveReport & getMembersTemplateExportData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('should return empty array when memberIds is empty array', async () => {
    const result = await getMembersComprehensiveReport([]);
    expect(result).toEqual([]);
    expect(mockedApiFetch).not.toHaveBeenCalled();
  });

  it('should return empty array when no members found in D1', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [],
      depositTypes: [],
      memberDeposits: [],
      depositTransactions: [],
      loanTypes: [],
      loans: [],
      loanSchedules: [],
      loanRepayments: [],
    });

    const result = await getMembersComprehensiveReport();
    expect(result).toEqual([]);
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/reports/members-export', { method: 'GET' });
  });

  it('should throw descriptive error when export endpoint fails', async () => {
    mockedApiFetch.mockRejectedValueOnce(new Error('Database connection error'));

    await expect(getMembersComprehensiveReport()).rejects.toThrow(
      'Gagal memuat data anggota: Database connection error'
    );
  });

  it('should return comprehensive fields with accurate deposit & loan aggregations', async () => {
    const mockMembers = [
      {
        id: 'member-1',
        nomor_referensi: '0001',
        nrp: '123456',
        nama: 'Kopda Ahmad',
        satker: 'PITU',
        tanggal_lahir: '1988-11-10',
        bank_account_number: '0011223344',
        membership_status: 'ACTIVE',
        created_at: '2023-01-15T10:00:00.000Z',
        status: 'aktif',
      },
      {
        id: 'member-2',
        nomor_referensi: '',
        nrp: '654321',
        nama: 'Sertu Budi',
        satker: '',
        tanggal_lahir: '1985-05-20',
        bank_account_number: '5566778899',
        membership_status: 'READY_TO_RESIGN',
        created_at: '2022-05-20T08:30:00.000Z',
        status: 'aktif',
      },
    ];

    const mockDepositTypes = [
      { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok' },
      { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib Bulanan' },
      { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja Sukarela' },
      { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Hari Raya' },
    ];

    const mockMemberDeposits = [
      { id: 'dep-1', member_id: 'member-1', deposit_type_id: 'dt-pokok', balance: 100000 },
      { id: 'dep-2', member_id: 'member-1', deposit_type_id: 'dt-wajib', balance: 150000 },
      { id: 'dep-3', member_id: 'member-1', deposit_type_id: 'dt-belanja', balance: 50000 },
      { id: 'dep-4', member_id: 'member-1', deposit_type_id: 'dt-lebaran', balance: 75000 },
    ];

    const mockDepositTransactions = [
      { member_deposit_id: 'dep-1', amount: 100000, transaction_type: 'deposit' },
      { member_deposit_id: 'dep-2', amount: 200000, transaction_type: 'deposit' },
      { member_deposit_id: 'dep-2', amount: 50000, transaction_type: 'withdrawal' },
      { member_deposit_id: 'dep-3', amount: 50000, transaction_type: 'deposit' },
      { member_deposit_id: 'dep-4', amount: 75000, transaction_type: 'deposit' },
    ];

    const mockLoans = [
      {
        id: 'loan-1',
        member_id: 'member-1',
        amount: 5000000,
        principal_amount: 5000000,
        tenor: 10,
        agreed_tenor_months: 10,
        disbursed_at: '2024-02-01T00:00:00.000Z',
        created_at: '2024-02-01T00:00:00.000Z',
        status: 'active',
      },
      {
        id: 'loan-2',
        member_id: 'member-2',
        amount: 2000000,
        principal_amount: 2000000,
        tenor: 5,
        agreed_tenor_months: 5,
        disbursed_at: '2024-03-10T00:00:00.000Z',
        created_at: '2024-03-10T00:00:00.000Z',
        status: 'approved',
      },
    ];

    const mockSchedules = [
      { id: 's1', loan_id: 'loan-1', target_amount: 500000, paid_amount: 500000, status: 'paid' },
      { id: 's2', loan_id: 'loan-1', target_amount: 500000, paid_amount: 200000, status: 'partial' },
      { id: 's3', loan_id: 'loan-1', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    ];

    const mockRepayments = [{ loan_id: 'loan-2', amount_paid: 800000 }];

    mockedApiFetch.mockResolvedValueOnce({
      members: mockMembers,
      depositTypes: mockDepositTypes,
      memberDeposits: mockMemberDeposits,
      depositTransactions: mockDepositTransactions,
      loanTypes: [],
      loans: mockLoans,
      loanSchedules: mockSchedules,
      loanRepayments: mockRepayments,
    });

    const report = await getMembersComprehensiveReport();

    expect(report).toHaveLength(2);

    const m1 = report[0];
    expect(m1).toEqual<MemberComprehensiveExportRow>({
      nomor_referensi: '0001',
      nrp: '123456',
      nama: 'Kopda Ahmad',
      satker: 'PITU',
      tanggal_lahir: '1988-11-10',
      bank_account_number: '0011223344',
      membership_status: 'ACTIVE',
      tgl_awal_anggota: '2023-01-15',
      jumlah_simpanan_pokok: 100000,
      jumlah_simpanan_wajib: 150000,
      jumlah_simpanan_belanja: 50000,
      jumlah_simpanan_lebaran: 75000,
      jumlah_pinjaman: 5000000,
      tgl_awal_pinjaman: '2024-02-01',
      tenor: 10,
      sisa_pinjaman: 800000,
    });

    const m2 = report[1];
    expect(m2).toEqual<MemberComprehensiveExportRow>({
      nomor_referensi: '',
      nrp: '654321',
      nama: 'Sertu Budi',
      satker: '',
      tanggal_lahir: '1985-05-20',
      bank_account_number: '5566778899',
      membership_status: 'READY_TO_RESIGN',
      tgl_awal_anggota: '2022-05-20',
      jumlah_simpanan_pokok: 0,
      jumlah_simpanan_wajib: 0,
      jumlah_simpanan_belanja: 0,
      jumlah_simpanan_lebaran: 0,
      jumlah_pinjaman: 2000000,
      tgl_awal_pinjaman: '2024-03-10',
      tenor: 5,
      sisa_pinjaman: 1200000,
    });
  });

  it('should fallback to member_deposits.balance when no deposit_transactions exist', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [
        { id: 'm-bal', nrp: '101', nama: 'Anggota Saldo Awal', tgl_awal_anggota: '2024-01-05' },
      ],
      depositTypes: [
        { id: 'dt-1', code: 'POKOK', name: 'Simpanan Pokok' },
        { id: 'dt-2', code: 'WAJIB', name: 'Simpanan Wajib' },
      ],
      memberDeposits: [
        { id: 'dep-a', member_id: 'm-bal', deposit_type_id: 'dt-1', balance: 250000 },
        { id: 'dep-b', member_id: 'm-bal', deposit_type_id: 'dt-2', balance: 500000 },
      ],
      depositTransactions: [],
      loanTypes: [],
      loans: [],
      loanSchedules: [],
      loanRepayments: [],
    });

    const report = await getMembersComprehensiveReport();
    expect(report).toHaveLength(1);
    expect(report[0].tgl_awal_anggota).toBe('2024-01-05');
    expect(report[0].jumlah_simpanan_pokok).toBe(250000);
    expect(report[0].jumlah_simpanan_wajib).toBe(500000);
  });

  it('should safely handle members without any deposit or loan history', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [
        {
          id: 'member-clean',
          nrp: '999999',
          nama: 'Praka Charlie',
          tanggal_lahir: '1991-06-15',
          bank_account_number: null,
          membership_status: null,
          created_at: '2025-06-01',
          status: 'aktif',
        },
      ],
      depositTypes: [],
      memberDeposits: [],
      depositTransactions: [],
      loanTypes: [],
      loans: [],
      loanSchedules: [],
      loanRepayments: [],
    });

    const report = await getMembersComprehensiveReport();
    expect(report).toHaveLength(1);

    const m = report[0];
    expect(m.nrp).toBe('999999');
    expect(m.nama).toBe('Praka Charlie');
    expect(m.tanggal_lahir).toBe('1991-06-15');
    expect(m.bank_account_number).toBe('');
    expect(m.membership_status).toBe('aktif');
    expect(m.tgl_awal_anggota).toBe('2025-06-01');
    expect(m.jumlah_simpanan_pokok).toBe(0);
    expect(m.jumlah_simpanan_wajib).toBe(0);
    expect(m.jumlah_simpanan_belanja).toBe(0);
    expect(m.jumlah_simpanan_lebaran).toBe(0);
    expect(m.jumlah_pinjaman).toBe(0);
    expect(m.tgl_awal_pinjaman).toBe('');
    expect(m.tenor).toBe(0);
    expect(m.sisa_pinjaman).toBe(0);
  });

  it('should pass member_ids query param when provided as small list', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [{ id: 'm-selected', nrp: '111', nama: 'Selected Member', created_at: '2024-01-01' }],
      depositTypes: [],
      memberDeposits: [],
      depositTransactions: [],
      loanTypes: [],
      loans: [],
      loanSchedules: [],
      loanRepayments: [],
    });

    const report = await getMembersComprehensiveReport(['m-selected']);
    expect(mockedApiFetch).toHaveBeenCalledWith(
      '/api/reports/members-export?member_ids=m-selected',
      { method: 'GET' }
    );
    expect(report).toHaveLength(1);
    expect(report[0].nrp).toBe('111');
  });

  it('should NOT use oversized ?member_ids URL filter when exporting 894+ memberIds', async () => {
    const manyIds = Array.from(
      { length: 894 },
      (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`
    );
    const mockMembers = manyIds.map((id, i) => ({
      id,
      nrp: String(1000 + i),
      nama: `Anggota ${i}`,
      created_at: '2024-01-01',
    }));

    mockedApiFetch.mockResolvedValueOnce({
      members: mockMembers,
      depositTypes: [],
      memberDeposits: [],
      depositTransactions: [],
      loanTypes: [],
      loans: [],
      loanSchedules: [],
      loanRepayments: [],
    });

    const report = await getMembersComprehensiveReport(manyIds);
    expect(report).toHaveLength(894);
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/reports/members-export', { method: 'GET' });
  });

  it('should aggregate multiple active loans for the same member correctly (sum amounts, max tenor, earliest date)', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [
        {
          id: 'member-multi-loans',
          nrp: '777888',
          nama: 'Aipda Gunawan',
          tanggal_lahir: '1983-08-15',
          bank_account_number: '998877',
          membership_status: 'ACTIVE',
          created_at: '2022-01-01',
        },
      ],
      depositTypes: [],
      memberDeposits: [],
      depositTransactions: [],
      loanTypes: [],
      loans: [
        {
          id: 'loan-a',
          member_id: 'member-multi-loans',
          amount: 3000000,
          tenor: 6,
          disbursed_at: '2024-01-15T00:00:00Z',
        },
        {
          id: 'loan-b',
          member_id: 'member-multi-loans',
          amount: 2000000,
          tenor: 12,
          disbursed_at: '2024-02-01T00:00:00Z',
        },
      ],
      loanSchedules: [],
      loanRepayments: [
        { loan_id: 'loan-a', amount_paid: 1000000 },
        { loan_id: 'loan-b', amount_paid: 500000 },
      ],
    });

    const report = await getMembersComprehensiveReport();
    expect(report).toHaveLength(1);

    const m = report[0];
    expect(m.jumlah_pinjaman).toBe(5000000);
    expect(m.sisa_pinjaman).toBe(3500000);
    expect(m.tenor).toBe(12);
    expect(m.tgl_awal_pinjaman).toBe('2024-01-15');
  });

  it('should gracefully handle missing sub-arrays in members-export payload', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [
        {
          id: 'm-partial',
          nrp: '555',
          nama: 'Briptu Dian',
          created_at: '2023-05-01',
        },
      ],
    });

    const report = await getMembersComprehensiveReport();
    expect(report).toHaveLength(1);
    expect(report[0].jumlah_pinjaman).toBe(0);
    expect(report[0].sisa_pinjaman).toBe(0);
  });

  it('getMembersTemplateExportData returns 3-sheet template bundle from /api/reports/members-export', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [
        {
          id: 'm-tpl-1',
          nomor_referensi: '0007',
          nrp: '777777',
          nama: 'Kopda Template',
          satker: 'GENENG',
          tanggal_lahir: '1990-02-02',
          bank_account_number: '11223344',
          membership_status: 'ACTIVE',
          tgl_awal_anggota: '2023-03-01',
        },
      ],
      depositTypes: [{ id: 'dt-sw', code: 'SW', name: 'Simpanan Wajib' }],
      memberDeposits: [
        { id: 'md-1', member_id: 'm-tpl-1', deposit_type_id: 'dt-sw', balance: 500000 },
      ],
      depositTransactions: [
        { member_deposit_id: 'md-1', transaction_type: 'deposit', amount: 500000 },
      ],
      loanTypes: [{ id: 'lt-reg', code: 'REG', name: 'Pinjaman Reguler' }],
      loans: [
        {
          id: 'ln-1',
          member_id: 'm-tpl-1',
          loan_type_id: 'lt-reg',
          principal_amount: 6000000,
          planned_installment_amount: 500000,
          agreed_tenor_months: 12,
          disbursed_at: '2025-01-01',
          status: 'active',
        },
      ],
      loanSchedules: [],
      loanRepayments: [{ loan_id: 'ln-1', amount_paid: 1500000 }],
    });

    const bundle = await getMembersTemplateExportData();
    expect(bundle.anggota).toHaveLength(1);
    expect(bundle.simpanan[0]).toMatchObject({
      nrp: '777777',
      jumlah_simpanan_wajib: 500000,
    });
    expect(bundle.pinjaman[0]).toMatchObject({
      nrp: '777777',
      jenis_pinjaman: 'Pinjaman Reguler',
      jumlah_pinjaman: 6000000,
      nilai_angsuran: 500000,
      tenor: 12,
      total_terangsur: 1500000,
    });

    const emptyBundle = await getMembersTemplateExportData([]);
    expect(emptyBundle).toEqual({ anggota: [], simpanan: [], pinjaman: [], members: [] });
  });
});

describe('memberService - createMember', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('should create a member via POST /api/members with normalized fields', async () => {
    const mockCreatedMember = {
      id: 'member-101',
      nrp: '12345678',
      nama: 'Serma Joni',
      tanggal_lahir: '1984-04-12',
      master_thp: 6000000,
      bank_account_number: '115738953714',
      status: 'aktif',
      membership_status: 'ACTIVE' as const,
      created_at: new Date('2023-05-10').toISOString(),
    };

    mockedApiFetch.mockResolvedValueOnce({
      success: true,
      member: mockCreatedMember,
    });

    const result = await createMember({
      nrp: '12345678',
      nama: 'Serma Joni',
      tanggal_lahir: '1984-04-12',
      master_thp: 6000000,
      bank_account_number: '115738953714',
      tgl_awal_anggota: '2023-05-10',
    });

    expect(result).toEqual(mockCreatedMember);
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', {
      method: 'POST',
      body: JSON.stringify({
        nomor_referensi: null,
        nrp: '12345678',
        nama: 'Serma Joni',
        tanggal_lahir: '1984-04-12',
        master_thp: 6000000,
        bank_account_number: '115738953714',
        status: 'aktif',
        membership_status: 'ACTIVE',
        created_at: new Date('2023-05-10').toISOString(),
      }),
    });
  });

  it('should fallback to current ISO date for created_at when tgl_awal_anggota is omitted or invalid', async () => {
    const capturedPayloads: any[] = [];
    mockedApiFetch.mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      capturedPayloads.push(parsed);
      return { success: true, member: { id: 'member-fallback', ...parsed } };
    });

    const before = Date.now();
    await createMember({
      nrp: '888999',
      nama: 'Kopda Fallback',
    });
    const after = Date.now();

    const parsedDate = new Date(capturedPayloads[0].created_at).getTime();
    expect(parsedDate).toBeGreaterThanOrEqual(before - 1000);
    expect(parsedDate).toBeLessThanOrEqual(after + 1000);

    await createMember({
      nrp: '888999-invalid',
      nama: 'Invalid Date Member',
      tgl_awal_anggota: 'not-a-valid-date',
    });
    const parsedInvalid = new Date(capturedPayloads[1].created_at).getTime();
    expect(isNaN(parsedInvalid)).toBe(false);
  });

  it('should propagate error when POST /api/members fails', async () => {
    mockedApiFetch.mockRejectedValueOnce(
      new Error("Anggota dengan NRP '12345678' sudah terdaftar.")
    );

    await expect(
      createMember({
        nrp: '12345678',
        nama: 'Duplicate NRP',
      })
    ).rejects.toThrow("Anggota dengan NRP '12345678' sudah terdaftar.");
  });
});

describe('memberService - importMembersChunked', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('should split 550 members into 3 chunks (250+250+50) via POST /api/members/batch and POST /api/deposits/import', async () => {
    const batchBodies: any[] = [];
    const depositImportBodies: any[] = [];

    mockedApiFetch.mockImplementation(async (url, init) => {
      if (url === '/api/deposits?view=accounts') {
        return { accounts: [] };
      }
      if (url === '/api/members/batch') {
        const body = JSON.parse(String(init?.body || '{}'));
        batchBodies.push(body);
        return {
          success: true,
          totalProcessed: body.members.length,
          successCount: body.members.length,
          failedCount: 0,
          errors: [],
        };
      }
      if (url === '/api/deposits/import') {
        const body = JSON.parse(String(init?.body || '{}'));
        depositImportBodies.push(body);
        return { success: true, importedCount: body.rows.length };
      }
      return {};
    });

    const dummy550 = Array.from({ length: 550 }, (_, i) => ({
      nrp: `NRP-${i + 1}`,
      nama: `Anggota Massal ${i + 1}`,
      tanggal_lahir: '1985-05-20',
      bank_account_number: `112233${i + 1}`,
      status: 'aktif',
      membership_status: 'ACTIVE',
      jumlah_simpanan_pokok: 100000,
      jumlah_simpanan_wajib: 50000,
    }));

    const progressHistory: Array<{ current: number; total: number }> = [];
    const onProgress = vi.fn((current, total) => {
      progressHistory.push({ current, total });
    });

    const result = await importMembersChunked(dummy550, onProgress);

    expect(result).toEqual({
      totalProcessed: 550,
      successCount: 550,
      failedCount: 0,
      errors: [],
    });
    expect(batchBodies).toHaveLength(3);
    expect(batchBodies[0].action).toBe('import_members');
    expect(batchBodies[0].members).toHaveLength(250);
    expect(batchBodies[1].members).toHaveLength(250);
    expect(batchBodies[2].members).toHaveLength(50);

    expect(depositImportBodies).toHaveLength(3);
    expect(depositImportBodies[0].mode).toBe('matrix_overwrite');
    expect(progressHistory).toEqual([
      { current: 250, total: 550 },
      { current: 500, total: 550 },
      { current: 550, total: 550 },
    ]);
  });

  it('should return empty result immediately when given empty array', async () => {
    const result = await importMembersChunked([]);
    expect(result).toEqual({
      totalProcessed: 0,
      successCount: 0,
      failedCount: 0,
      errors: [],
    });
    expect(mockedApiFetch).not.toHaveBeenCalled();
  });
});

describe('memberService - resetAllMembersData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('successfully calls POST /api/system/reset and syncs opening cash_flow', async () => {
    const mockResult = {
      success: true,
      members_deleted: 15,
      cash_flow_deleted: 12,
      message: 'Seluruh data anggota dan mutasi terkait berhasil dikosongkan.',
    };

    mockedApiFetch.mockImplementation(async (url) => {
      if (url === '/api/system/reset') return mockResult;
      if (url === '/api/cash-flow') return { synced: true, totalOpening: 0, diff: 0 };
      return {};
    });

    const result = await resetAllMembersData(`  ${RESET_MEMBERS_CONFIRMATION_PHRASE}  `);

    expect(mockedApiFetch).toHaveBeenCalledWith('/api/system/reset', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reset_all_members',
        confirmation_phrase: 'RESET ANGGOTA',
      }),
    });
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'sync_opening_savings',
        cutOffDateStr: undefined,
        overrideTotalOpening: undefined,
      }),
    });
    expect(result).toEqual(mockResult);
  });

  it('rejects invalid confirmation phrase without calling apiFetch', async () => {
    await expect(resetAllMembersData('HAPUS')).rejects.toThrow(
      'Konfirmasi tidak valid. Ketik tepat: RESET ANGGOTA'
    );
    await expect(resetAllMembersData('')).rejects.toThrow(
      'Konfirmasi tidak valid. Ketik tepat: RESET ANGGOTA'
    );
    expect(mockedApiFetch).not.toHaveBeenCalled();
  });

  it('propagates backend error without invoking cash_flow sync', async () => {
    mockedApiFetch.mockRejectedValueOnce(new Error('Forbidden: Hanya admin yang diizinkan.'));

    await expect(resetAllMembersData()).rejects.toThrow(
      'Forbidden: Hanya admin yang diizinkan.'
    );
    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
  });

  it('still succeeds if post-reset cash_flow sync fails non-blockingly', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockedApiFetch.mockImplementation(async (url) => {
      if (url === '/api/system/reset') {
        return {
          success: true,
          members_deleted: 5,
          cash_flow_deleted: 4,
          message: 'Seluruh data anggota dan mutasi terkait berhasil dikosongkan.',
        };
      }
      if (url === '/api/cash-flow') {
        throw new Error('Network error');
      }
      return {};
    });

    const res = await resetAllMembersData();
    expect(res.success).toBe(true);
    expect(res.members_deleted).toBe(5);
    warnSpy.mockRestore();
  });
});

describe('memberService - extractMemberTHP and getActiveMembersForLoan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('extractMemberTHP returns positive number prioritizing take_home_pay over master_thp=0', () => {
    const member = {
      master_thp: 0,
      take_home_pay: 5000000,
      salary: null,
    };
    expect(extractMemberTHP(member)).toBe(5000000);
  });

  it('extractMemberTHP parses string currency values', () => {
    const member = {
      take_home_pay: 'Rp 6.750.000,00',
    };
    expect(extractMemberTHP(member)).toBe(6750000);
  });

  it('extractMemberTHP falls back to salary when others are empty or 0', () => {
    const member = {
      master_thp: 0,
      take_home_pay: 0,
      salary: 3500000,
    };
    expect(extractMemberTHP(member)).toBe(3500000);
  });

  it('extractMemberTHP returns 0 when null or empty', () => {
    expect(extractMemberTHP(null)).toBe(0);
    expect(extractMemberTHP({})).toBe(0);
  });

  it('getActiveMembersForLoan queries /api/members?status=ACTIVE and filters active members', async () => {
    const mockData = [{ id: '1', nama: 'Wawan Gunawan', take_home_pay: 5000000 }];
    mockedApiFetch.mockResolvedValueOnce({ members: mockData });

    const res = await getActiveMembersForLoan();
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/members?status=ACTIVE', { method: 'GET' });
    expect(res).toEqual(mockData);
  });
});

describe('memberService - getActiveMemberDepositDefaults', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTierCache();
  });

  it('mengambil default pokok dan wajib dari active savings rate tiers jika tersedia', async () => {
    mockedApiFetch.mockImplementation(async (url) => {
      if (url.startsWith('/api/deposits/rates?scope=tiers')) {
        return {
          tiers: [
            {
              id: 'tier-pokok-1',
              deposit_type_code: 'POKOK',
              start_year: 2024,
              start_month: 1,
              end_year: null,
              end_month: null,
              monthly_rate: 150000,
            },
            {
              id: 'tier-wajib-1',
              deposit_type_code: 'WAJIB',
              start_year: 2024,
              start_month: 1,
              end_year: null,
              end_month: null,
              monthly_rate: 200000,
            },
          ],
        };
      }
      if (url.startsWith('/api/deposits/rates?scope=lebaran_rates')) {
        return { rates: [] };
      }
      if (url === '/api/deposits/types') {
        return { types: [] };
      }
      return {};
    });

    const defaults = await getActiveMemberDepositDefaults();
    expect(defaults.pokok).toBe(150000);
    expect(defaults.wajib).toBe(200000);
  });

  it('fallback ke nominal standar jika query gagal atau kosong', async () => {
    mockedApiFetch.mockImplementation(async (url) => {
      if (url.startsWith('/api/deposits/rates?scope=tiers')) return { tiers: [] };
      if (url.startsWith('/api/deposits/rates?scope=lebaran_rates')) return { rates: [] };
      if (url === '/api/deposits/types') return { types: [] };
      return {};
    });

    const defaults = await getActiveMemberDepositDefaults();
    expect(defaults.pokok).toBe(100000);
    expect(defaults.wajib).toBe(50000);
    expect(defaults.belanja).toBe(25000);
    expect(defaults.lebaran).toBe(30000);
  });

  it('mengambil default dari master deposit_types jika savings_rate_tiers kosong', async () => {
    mockedApiFetch.mockImplementation(async (url) => {
      if (url.startsWith('/api/deposits/rates?scope=tiers')) return { tiers: [] };
      if (url.startsWith('/api/deposits/rates?scope=lebaran_rates')) return { rates: [] };
      if (url === '/api/deposits/types') {
        return {
          types: [
            { code: 'POKOK', name: 'Simpanan Pokok', default_amount: 120000, is_active: true },
            { code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 200000, is_active: true },
            { code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 300000, is_active: true },
          ],
        };
      }
      return {};
    });

    const defaults = await getActiveMemberDepositDefaults();
    expect(defaults.pokok).toBe(120000);
    expect(defaults.wajib).toBe(200000);
    expect(defaults.lebaran).toBe(300000);
  });
});

describe('memberService - CRUD and Aggregation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  describe('fetchAllAnggotaPaged & getAnggota', () => {
    it('harus memuat seluruh anggota dari D1 /api/members tanpa terpotong di 1.000', async () => {
      const allMembers = Array.from({ length: 1150 }, (_, i) => ({
        id: `member-${i + 1}`,
        nrp: `NRP-${i + 1}`,
        nama: `Anggota ${i + 1}`,
      }));

      mockedApiFetch.mockResolvedValueOnce({ members: allMembers, total: 1150 });

      const all = await fetchAllAnggotaPaged();
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(all).toHaveLength(1150);
      expect(all[0].nrp).toBe('NRP-1');
      expect(all[1149].nrp).toBe('NRP-1150');
    });

    it('getAnggota memanggil fetchAllAnggotaPaged', async () => {
      const dummy = [{ id: 'm-1', nrp: '001', nama: 'Test' }];
      mockedApiFetch.mockResolvedValueOnce({ members: dummy });

      const res = await getAnggota();
      expect(res).toEqual(dummy);
    });
  });

  describe('addAnggota, updateAnggota, deleteAnggota', () => {
    it('addAnggota menyisipkan data baru via POST /api/members dan mengembalikan record', async () => {
      const newMember = { nrp: '777', nama: 'Prajurit Baru' };
      const returned = { id: 'm-new', ...newMember, created_at: '2026-01-01' };

      mockedApiFetch.mockResolvedValueOnce({ success: true, member: returned });

      const res = await addAnggota(newMember);
      expect(res).toEqual(returned);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', {
        method: 'POST',
        body: JSON.stringify(newMember),
      });
    });

    it('updateAnggota memperbarui data anggota via PUT /api/members/:id', async () => {
      const updates = { nama: 'Prajurit Diupdate' };
      const returned = { id: 'm-new', nrp: '777', nama: 'Prajurit Diupdate' };

      mockedApiFetch.mockResolvedValueOnce({ success: true, member: returned });

      const res = await updateAnggota('m-new', updates);
      expect(res).toEqual(returned);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members/m-new', {
        method: 'PUT',
        body: JSON.stringify(updates),
      });
    });

    it('updateAnggota menyinkronkan take_home_pay saat master_thp diperbarui', async () => {
      const updatedPayloads: any[] = [];
      mockedApiFetch.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        updatedPayloads.push(body);
        return {
          success: true,
          member: { id: 'm-sync', ...body },
        };
      });

      const res1 = await updateAnggota('m-sync', { master_thp: 4000000 });
      expect(res1.master_thp).toBe(4000000);
      expect(updatedPayloads[0]).toEqual({
        master_thp: 4000000,
        take_home_pay: 4000000,
      });
    });

    it('deleteAnggota menghapus anggota via DELETE /api/members/:id', async () => {
      mockedApiFetch.mockResolvedValueOnce({ success: true });

      await expect(deleteAnggota('m-del')).resolves.toBeUndefined();
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members/m-del', {
        method: 'DELETE',
      });
    });

    it('createMember dan updateAnggota menormalisasi satker menjadi huruf kapital atau null saat kosong', async () => {
      const sentPayloads: any[] = [];

      mockedApiFetch.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        sentPayloads.push(body);
        return { success: true, member: { id: 'm-satker-1', ...body } };
      });

      const created = await createMember({
        nrp: '68080212',
        nama: 'AGUS PURWANTO',
        satker: '  pitu  ',
      });
      expect(sentPayloads[0].satker).toBe('PITU');
      expect(created.satker).toBe('PITU');

      await createMember({
        nrp: '68080213',
        nama: 'AGUS PURWANTO',
        satker: '   ',
      });
      expect(sentPayloads[1].satker).toBeNull();

      await updateAnggota('m-satker-1', { satker: ' geneng ' });
      expect(sentPayloads[2].satker).toBe('GENENG');

      await updateAnggota('m-satker-1', { satker: '  ' });
      expect(sentPayloads[3].satker).toBeNull();
    });
  });

  describe('getAnggotaWithSimpanan', () => {
    it('menggabungkan data anggota dengan saldo simpanan pokok dan wajib dari D1', async () => {
      mockedApiFetch.mockImplementation(async (url) => {
        if (url === '/api/members') {
          return {
            members: [
              { id: 'm-1', nrp: '001', nama: 'Anggota 1' },
              { id: 'm-2', nrp: '002', nama: 'Anggota 2' },
            ],
          };
        }
        if (url === '/api/deposits?view=accounts') {
          return {
            accounts: [
              {
                member_id: 'm-1',
                balance: 100000,
                deposit_types: { code: 'SP', name: 'Simpanan Pokok' },
              },
              {
                member_id: 'm-1',
                balance: 50000,
                deposit_types: { code: 'SW', name: 'Simpanan Wajib' },
              },
              {
                member_id: 'm-2',
                balance: 100000,
                deposit_types: { code: 'SP', name: 'Simpanan Pokok' },
              },
            ],
          };
        }
        return {};
      });

      const res = await getAnggotaWithSimpanan();
      expect(res).toHaveLength(2);
      expect(res[0].simpanan_pokok).toBe(100000);
      expect(res[0].simpanan_wajib).toBe(50000);
      expect(res[0].total_saldo).toBe(150000);

      expect(res[1].simpanan_pokok).toBe(100000);
      expect(res[1].simpanan_wajib).toBe(0);
      expect(res[1].total_saldo).toBe(100000);
    });
  });

  describe('SUSPENDED (Nonaktif Sementara)', () => {
    it('updateAnggota menyinkronkan status=nonaktif saat SUSPENDED dan membersihkan saat ACTIVE', async () => {
      const updatePayloads: any[] = [];
      mockedApiFetch.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        updatePayloads.push(body);
        return {
          success: true,
          member: { id: 'm-susp-1', nrp: '111', nama: 'Budi', ...body },
        };
      });

      const suspendedRes = await updateAnggota('m-susp-1', {
        membership_status: 'SUSPENDED',
        suspension_reason: 'Instruksi Pimpinan',
      });

      expect(updatePayloads[0]).toEqual({
        membership_status: 'SUSPENDED',
        status: 'nonaktif',
        suspension_reason: 'Instruksi Pimpinan',
        suspended_at: expect.any(String),
      });
      expect(suspendedRes.status).toBe('nonaktif');

      const activatedRes = await updateAnggota('m-susp-1', {
        membership_status: 'ACTIVE',
      });

      expect(updatePayloads[1]).toEqual({
        membership_status: 'ACTIVE',
        status: 'aktif',
        suspended_at: null,
        suspension_reason: null,
      });
      expect(activatedRes.status).toBe('aktif');
    });

    it('getActiveMembersForLoan hanya mengembalikan anggota ACTIVE dan mengecualikan SUSPENDED', async () => {
      const rawMembers = [
        { id: 'm-1', nama: 'Aktif', status: 'aktif', membership_status: 'ACTIVE', take_home_pay: 5000000 },
        { id: 'm-2', nama: 'Beku', status: 'aktif', membership_status: 'SUSPENDED', take_home_pay: 5000000 },
      ];
      mockedApiFetch.mockResolvedValueOnce({ members: rawMembers });

      const res = await getActiveMembersForLoan();
      expect(res).toHaveLength(1);
      expect(res[0].id).toBe('m-1');
    });

    it('updateMemberSuspensionStatus menolak alasan kosong atau spasi', async () => {
      await expect(
        updateMemberSuspensionStatus({
          memberId: 'm-1',
          memberName: 'Agus Susanto',
          memberNrp: '88010203',
          oldStatus: 'ACTIVE',
          newStatus: 'SUSPENDED',
          reason: '   ',
        })
      ).rejects.toThrow('Alasan perubahan status keanggotaan wajib diisi.');

      expect(mockedApiFetch).not.toHaveBeenCalled();
    });

    it('updateMemberSuspensionStatus membekukan anggota via PUT /api/members/:id', async () => {
      mockedApiFetch.mockResolvedValueOnce({ success: true });

      await updateMemberSuspensionStatus({
        memberId: 'm-agus',
        memberName: 'Agus Susanto',
        memberNrp: '88010203',
        oldStatus: 'ACTIVE',
        newStatus: 'SUSPENDED',
        reason: 'Nota Dinas No. ND-10/XI/2026',
        userId: 'admin-1',
      });

      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockedApiFetch.mock.calls[0];
      expect(url).toBe('/api/members/m-agus');
      expect(init?.method).toBe('PUT');
      const sentBody = JSON.parse(String(init?.body || '{}'));
      expect(sentBody).toEqual({
        membership_status: 'SUSPENDED',
        status: 'nonaktif',
        suspended_at: expect.any(String),
        suspension_reason: 'Nota Dinas No. ND-10/XI/2026',
      });
      expect(sentBody).not.toHaveProperty('nrp');
      expect(sentBody).not.toHaveProperty('nama');
      expect(sentBody).not.toHaveProperty('master_thp');
      expect(sentBody).not.toHaveProperty('bank_account_number');
    });

    it('updateMemberSuspensionStatus mengaktifkan kembali anggota via PUT /api/members/:id', async () => {
      mockedApiFetch.mockResolvedValueOnce({ success: true });

      await updateMemberSuspensionStatus({
        memberId: 'm-agus',
        memberName: 'Agus Susanto',
        memberNrp: '88010203',
        oldStatus: 'SUSPENDED',
        newStatus: 'ACTIVE',
        reason: 'Tugas Khusus Selesai',
      });

      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members/m-agus', {
        method: 'PUT',
        body: JSON.stringify({
          membership_status: 'ACTIVE',
          status: 'aktif',
          suspended_at: null,
          suspension_reason: null,
        }),
      });
    });
  });
});
