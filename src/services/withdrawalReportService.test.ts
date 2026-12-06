import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getWithdrawableDepositTypes,
  DepositTypeOption,
  getWithdrawalDetailedLedger,
  getWithdrawalSummary,
  calculateWithdrawalSummary,
  exportWithdrawalReportExcel,
  categorizeDepositType,
  isLebaran,
  isBelanja,
  formatRupiah,
  sanitizeNumber,
  WithdrawalLedgerItem
} from './withdrawalReportService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn()
}));

describe('withdrawalReportService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getWithdrawableDepositTypes', () => {
    it('fetches deposit types ordered by name ascending from /api/reports/withdrawals', async () => {
      const mockTypes: DepositTypeOption[] = [
        { id: 'dt-1', code: 'BELANJA', name: 'Simpanan Belanja Bulanan', can_be_withdrawn: true },
        { id: 'dt-2', code: 'LEBARAN', name: 'Simpanan Hari Raya (Lebaran)', can_be_withdrawn: true },
        { id: 'dt-3', code: 'POKOK', name: 'Simpanan Pokok', can_be_withdrawn: false },
        { id: 'dt-4', code: 'WAJIB', name: 'Simpanan Wajib', can_be_withdrawn: false }
      ];

      (apiFetch as any).mockResolvedValue({ depositTypes: mockTypes });

      const types = await getWithdrawableDepositTypes();

      expect(apiFetch).toHaveBeenCalledWith('/api/reports/withdrawals?view=types');
      expect(types).toEqual(mockTypes);
      expect(types).toHaveLength(4);
    });

    it('returns empty array and logs error when API request fails', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      (apiFetch as any).mockRejectedValue(new Error('Database connection failed'));

      const types = await getWithdrawableDepositTypes();

      expect(types).toEqual([]);
      expect(consoleErrorSpy).toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });
  });

  describe('Utility & Helper Functions', () => {
    it('formatRupiah formats number to IDR string correctly', () => {
      const formatted = formatRupiah(1500000);
      expect(formatted).toContain('1.500.000');
      expect(formatRupiah(0)).toContain('0');
    });

    it('sanitizeNumber handles numbers, numeric strings, and invalid values with fallbacks', () => {
      expect(sanitizeNumber(250000)).toBe(250000);
      expect(sanitizeNumber('750000')).toBe(750000);
      expect(sanitizeNumber('invalid', 100)).toBe(100);
      expect(sanitizeNumber(null, 0)).toBe(0);
      expect(sanitizeNumber(undefined, 50)).toBe(50);
    });

    it('categorizeDepositType categorizes codes and names accurately', () => {
      expect(categorizeDepositType('SL', 'Simpanan Hari Raya')).toBe('lebaran');
      expect(categorizeDepositType('THR', 'Tabungan Hari Raya')).toBe('lebaran');
      expect(categorizeDepositType(undefined, 'simpanan lebaran idul fitri')).toBe('lebaran');

      expect(categorizeDepositType('SB', 'Simpanan Belanja')).toBe('belanja');
      expect(categorizeDepositType('BELANJA', 'Saldo Toko')).toBe('belanja');
      expect(categorizeDepositType(undefined, 'belanja kasir')).toBe('belanja');

      expect(categorizeDepositType('SP', 'Simpanan Pokok')).toBe('pokok_wajib');
      expect(categorizeDepositType('SW', 'Simpanan Wajib')).toBe('pokok_wajib');
      expect(categorizeDepositType(undefined, 'simpanan pokok anggota')).toBe('pokok_wajib');

      expect(categorizeDepositType('SS', 'Simpanan Sukarela')).toBe('sukarela_lainnya');
      expect(categorizeDepositType('CUSTOM', 'Tabungan Lainnya')).toBe('sukarela_lainnya');
    });

    it('isLebaran identifies variations of lebaran / THR codes, names, and notes', () => {
      expect(isLebaran('LEBARAN')).toBe(true);
      expect(isLebaran('SL')).toBe(true);
      expect(isLebaran('THR')).toBe(true);
      expect(isLebaran('SIMPANAN_LEBARAN')).toBe(true);
      expect(isLebaran(undefined, 'Simpanan Hari Raya')).toBe(true);
      expect(isLebaran(undefined, 'THR 2026')).toBe(true);
      expect(isLebaran(undefined, undefined, 'Penarikan Simpanan Lebaran - Wawan Gunawan')).toBe(true);
      expect(isLebaran(undefined, undefined, undefined, 'Pencairan THR Idul Fitri')).toBe(true);
      expect(isLebaran('SP', 'Simpanan Pokok')).toBe(false);
      expect(isLebaran('SB', 'Simpanan Belanja')).toBe(false);
    });

    it('isBelanja identifies variations of belanja codes, names, payment methods, and invoice numbers', () => {
      expect(isBelanja('BELANJA')).toBe(true);
      expect(isBelanja('SB')).toBe(true);
      expect(isBelanja(undefined, 'Simpanan Belanja Bulanan')).toBe(true);
      expect(isBelanja(undefined, undefined, 'Belanja Kasir POS (INV-1794286975137)')).toBe(true);
      expect(isBelanja(undefined, undefined, undefined, 'Transaksi belanja toko kasir')).toBe(true);
      expect(isBelanja(undefined, undefined, undefined, undefined, 'potong_simpanan_belanja')).toBe(true);
      expect(isBelanja(undefined, undefined, undefined, undefined, undefined, 'INV-1794286975137')).toBe(true);
      expect(isBelanja('SL', 'Simpanan Lebaran')).toBe(false);
      expect(isBelanja('SS', 'Simpanan Sukarela')).toBe(false);
    });
  });

  describe('getWithdrawalDetailedLedger', () => {
    const mockTxData = [
      {
        id: 'tx-1',
        amount: 1000000,
        transaction_date: '2025-04-10',
        created_at: '2025-04-10T10:00:00.000Z',
        reference_no: 'WD-2025-001',
        payment_method: 'transfer',
        notes: 'Pencairan THR Lebaran',
        description: 'Pencairan Simpanan Lebaran',
        created_by: 'user-admin-1',
        transaction_type: 'withdrawal',
        member_deposit_id: 'md-1',
        member_id: 'm-1',
        member_name: 'Budi Santoso',
        member_nrp: '123456',
        tanggal_lahir: '1982-05-10',
        bank_name: 'BRI',
        bank_account_number: '1234-01-000123-50-1',
        deposit_type_id: 'dt-1',
        deposit_type_code: 'SL',
        deposit_type_name: 'Simpanan Lebaran'
      },
      {
        id: 'tx-2',
        amount: 500000,
        transaction_date: '2025-04-11',
        created_at: '2025-04-11T14:30:00.000Z',
        reference_no: 'WD-2025-002',
        payment_method: 'tunai',
        notes: 'Pencairan saldo belanja',
        description: null,
        created_by: 'user-admin-1',
        transaction_type: 'withdrawal',
        member_deposit_id: 'md-2',
        member_id: 'm-2',
        member_name: 'Siti Aminah',
        member_nrp: '654321',
        tanggal_lahir: '1989-11-20',
        bank_name: 'Mandiri',
        bank_account_number: '137-00-1234567-8',
        deposit_type_id: 'dt-2',
        deposit_type_code: 'SB',
        deposit_type_name: 'Simpanan Belanja'
      }
    ];

    const mockActiveLoansByMember = {
      'm-1': {
        count: 1,
        totalBalance: 3000000
      }
    };

    it('successfully fetches and maps withdrawal transactions with active loan detection', async () => {
      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: mockTxData,
        activeLoansByMember: mockActiveLoansByMember
      });

      const result = await getWithdrawalDetailedLedger();

      expect(result).toHaveLength(2);
      expect(apiFetch).toHaveBeenCalledWith('/api/reports/withdrawals');

      // Member 1 has active loan (remaining 3,000,000)
      const item1 = result.find(r => r.member_id === 'm-1');
      expect(item1).toBeDefined();
      expect(item1?.has_active_loan).toBe(true);
      expect(item1?.active_loan_balance).toBe(3000000);
      expect(item1?.active_loan_count).toBe(1);
      expect(item1?.member_name).toBe('Budi Santoso');
      expect(item1?.deposit_type_name).toBe('Simpanan Lebaran');
      expect(item1?.payment_method).toBe('transfer');

      // Member 2 has no active loan
      const item2 = result.find(r => r.member_id === 'm-2');
      expect(item2).toBeDefined();
      expect(item2?.has_active_loan).toBe(false);
      expect(item2?.active_loan_balance).toBe(0);
      expect(item2?.active_loan_count).toBe(0);
      expect(item2?.member_name).toBe('Siti Aminah');
    });

    it('passes start_date and end_date query params to /api/reports/withdrawals', async () => {
      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: mockTxData,
        activeLoansByMember: mockActiveLoansByMember
      });

      await getWithdrawalDetailedLedger({
        startDate: '2025-04-01',
        endDate: '2025-04-30'
      });

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/withdrawals?start_date=2025-04-01&end_date=2025-04-30'
      );
    });

    it('applies depositTypeCode filter properly', async () => {
      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: mockTxData,
        activeLoansByMember: mockActiveLoansByMember
      });

      // Filter by category 'lebaran'
      const lebaranResult = await getWithdrawalDetailedLedger({ depositTypeCode: 'lebaran' });
      expect(lebaranResult).toHaveLength(1);
      expect(lebaranResult[0].member_id).toBe('m-1');

      // Filter by specific code 'SB'
      const belanjaResult = await getWithdrawalDetailedLedger({ depositTypeCode: 'SB' });
      expect(belanjaResult).toHaveLength(1);
      expect(belanjaResult[0].member_id).toBe('m-2');
    });

    it('filters by TERMINATION correctly querying transaction_type = termination', async () => {
      const termTxData = [
        {
          id: 'tx-term-1',
          amount: 3500000,
          transaction_date: '2025-05-01',
          created_at: '2025-05-01T08:00:00.000Z',
          reference_no: 'TRM-2025-001',
          payment_method: 'transfer',
          notes: 'Kliring Pengunduran Diri Anggota',
          description: 'Kliring Penutupan Keanggotaan',
          created_by: 'admin-1',
          transaction_type: 'termination',
          member_deposit_id: 'md-3',
          member_id: 'm-3',
          member_name: 'Agus Sutanto',
          member_nrp: '789012',
          tanggal_lahir: '1978-03-14',
          bank_name: 'BNI',
          bank_account_number: '987654321',
          deposit_type_id: 'dt-3',
          deposit_type_code: 'POKOK',
          deposit_type_name: 'Simpanan Pokok'
        }
      ];

      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: termTxData,
        activeLoansByMember: {}
      });

      const result = await getWithdrawalDetailedLedger({ depositTypeCode: 'TERMINATION' });
      expect(apiFetch).toHaveBeenCalledWith('/api/reports/withdrawals?transaction_type=termination');
      expect(result).toHaveLength(1);
      expect(result[0].member_name).toBe('Agus Sutanto');
      expect(result[0].amount).toBe(3500000);
      expect(result[0].transaction_type).toBe('termination');
    });

    it('filters by dynamic deposit codes like BELANJA, LEBARAN, custom codes, or deposit_type_id', async () => {
      const customTxData = [
        ...mockTxData,
        {
          id: 'tx-custom-1',
          amount: 750000,
          transaction_date: '2025-04-12',
          created_at: '2025-04-12T11:00:00.000Z',
          reference_no: 'WD-2025-003',
          payment_method: 'tunai',
          notes: 'Penarikan Simpanan Pendidikan Anak',
          description: null,
          created_by: 'admin-1',
          transaction_type: 'withdrawal',
          member_deposit_id: 'md-4',
          member_id: 'm-4',
          member_name: 'Dewi Lestari',
          member_nrp: '112233',
          tanggal_lahir: '1980-07-22',
          bank_name: 'BRI',
          bank_account_number: '1122-3344-55',
          deposit_type_id: 'dt-pendidikan',
          deposit_type_code: 'PENDIDIKAN',
          deposit_type_name: 'Simpanan Pendidikan'
        }
      ];

      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: customTxData,
        activeLoansByMember: {}
      });

      // Filter by dynamic code 'PENDIDIKAN'
      const pendidikanResult = await getWithdrawalDetailedLedger({ depositTypeCode: 'PENDIDIKAN' });
      expect(pendidikanResult).toHaveLength(1);
      expect(pendidikanResult[0].member_name).toBe('Dewi Lestari');
      expect(pendidikanResult[0].deposit_type_code).toBe('PENDIDIKAN');

      // Filter by deposit_type_id
      const byIdResult = await getWithdrawalDetailedLedger({ depositTypeCode: 'dt-pendidikan' });
      expect(byIdResult).toHaveLength(1);
      expect(byIdResult[0].member_name).toBe('Dewi Lestari');

      // Filter by dynamic code 'LEBARAN'
      const lebaranResult = await getWithdrawalDetailedLedger({ depositTypeCode: 'LEBARAN' });
      expect(lebaranResult).toHaveLength(1);
      expect(lebaranResult[0].member_name).toBe('Budi Santoso');

      // Filter by dynamic code 'BELANJA'
      const belanjaResult = await getWithdrawalDetailedLedger({ depositTypeCode: 'BELANJA' });
      expect(belanjaResult).toHaveLength(1);
      expect(belanjaResult[0].member_name).toBe('Siti Aminah');
    });

    it('applies paymentMethod filter properly', async () => {
      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: mockTxData,
        activeLoansByMember: mockActiveLoansByMember
      });

      const tunaiOnly = await getWithdrawalDetailedLedger({ paymentMethod: 'tunai' });
      expect(tunaiOnly).toHaveLength(1);
      expect(tunaiOnly[0].member_name).toBe('Siti Aminah');

      const transferOnly = await getWithdrawalDetailedLedger({ paymentMethod: 'transfer' });
      expect(transferOnly).toHaveLength(1);
      expect(transferOnly[0].member_name).toBe('Budi Santoso');
    });

    it('applies hasActiveLoanOnly filter properly', async () => {
      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: mockTxData,
        activeLoansByMember: mockActiveLoansByMember
      });

      const activeLoanOnly = await getWithdrawalDetailedLedger({ hasActiveLoanOnly: true });
      expect(activeLoanOnly).toHaveLength(1);
      expect(activeLoanOnly[0].member_id).toBe('m-1');
      expect(activeLoanOnly[0].has_active_loan).toBe(true);
    });

    it('applies searchQuery filter matching name, NRP, birth date, or reference number', async () => {
      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: mockTxData,
        activeLoansByMember: mockActiveLoansByMember
      });

      const byName = await getWithdrawalDetailedLedger({ searchQuery: 'Budi' });
      expect(byName).toHaveLength(1);
      expect(byName[0].member_name).toBe('Budi Santoso');

      const byNrp = await getWithdrawalDetailedLedger({ searchQuery: '654321' });
      expect(byNrp).toHaveLength(1);
      expect(byNrp[0].member_name).toBe('Siti Aminah');

      const byRef = await getWithdrawalDetailedLedger({ searchQuery: 'WD-2025-001' });
      expect(byRef).toHaveLength(1);
      expect(byRef[0].member_name).toBe('Budi Santoso');
    });

    it('returns empty array when API request returns an error', async () => {
      (apiFetch as any).mockRejectedValue(new Error('Database connection failed'));

      const result = await getWithdrawalDetailedLedger();
      expect(result).toEqual([]);
    });

    it('successfully resolves Wawan Gunawan withdrawal and falls back to Lebaran type from description/notes', async () => {
      const unlinkedTx = [
        {
          id: 'tx-wawan',
          amount: 2500000,
          created_at: '2026-10-15T09:00:00.000Z',
          reference_no: 'KW-WD-991',
          payment_method: 'Transfer (BRI - 92185332)',
          notes: 'Pencairan THR Idul Fitri',
          description: 'Penarikan Simpanan Lebaran - Wawan Gunawan',
          created_by: 'admin-1',
          transaction_type: 'withdrawal',
          member_deposit_id: 'md-wawan',
          member_id: 'm-wawan',
          member_name: 'Wawan Gunawan',
          member_nrp: '92185332',
          tanggal_lahir: '1992-03-10',
          bank_name: 'BRI',
          bank_account_number: '92185332001',
          deposit_type_code: null,
          deposit_type_name: null
        }
      ];

      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: unlinkedTx,
        activeLoansByMember: {}
      });

      const result = await getWithdrawalDetailedLedger();
      expect(result).toHaveLength(1);
      expect(result[0].member_name).toBe('Wawan Gunawan');
      expect(result[0].member_nrp).toBe('92185332');
      expect(result[0].deposit_type_name).toBe('Simpanan Lebaran');
      expect(result[0].deposit_type_code).toBe('LEBARAN');
      expect(result[0].amount).toBe(2500000);
      expect(result[0].reference_no).toBe('KW-WD-991');
    });

    it('resolves POS cashier transaction INV-1794286975137 to Yanto Santoso and Simpanan Belanja Bulanan', async () => {
      const posTx = [
        {
          id: 'tx-pos-yanto',
          amount: 41000,
          created_at: '2026-11-10T12:00:00.000Z',
          reference_no: 'INV-1794286975137',
          payment_method: 'potong_simpanan_belanja',
          notes: 'Transaksi belanja toko kasir',
          description: 'Belanja Kasir POS (INV-1794286975137)',
          created_by: 'cashier-01',
          transaction_type: 'withdrawal',
          member_deposit_id: 'md-yanto',
          member_id: 'mem-yanto',
          member_name: 'Yanto Santoso',
          member_nrp: '96316180',
          tanggal_lahir: '1986-07-15',
          bank_name: 'BRI',
          bank_account_number: '9631618001',
          deposit_type_code: null,
          deposit_type_name: null
        }
      ];

      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: posTx,
        activeLoansByMember: {}
      });

      const result = await getWithdrawalDetailedLedger();
      expect(result).toHaveLength(1);
      expect(result[0].member_name).toBe('Yanto Santoso');
      expect(result[0].member_nrp).toBe('96316180');
      expect(result[0].tanggal_lahir).toBe('1986-07-15');
      expect(result[0].deposit_type_code).toBe('BELANJA');
      expect(result[0].deposit_type_name).toBe('Simpanan Belanja Bulanan');
      expect(result[0].amount).toBe(41000);
      expect(result[0].reference_no).toBe('INV-1794286975137');
    });

    it('normalizes Simpanan Belanja name to Simpanan Belanja Bulanan when code is BELANJA', async () => {
      const txData = [
        {
          id: 'tx-md-yanto',
          amount: 41000,
          created_at: '2026-11-10T12:00:00.000Z',
          reference_no: 'INV-1794286975137',
          payment_method: 'potong_simpanan_belanja',
          notes: 'Transaksi belanja toko kasir',
          description: 'Belanja Kasir POS (INV-1794286975137)',
          created_by: 'cashier-01',
          transaction_type: 'withdrawal',
          member_deposit_id: 'md-yanto',
          member_id: 'mem-yanto',
          member_name: 'Yanto Santoso',
          member_nrp: '96316180',
          tanggal_lahir: '1986-07-15',
          bank_name: 'BRI',
          bank_account_number: '9631618001',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          deposit_type_name: 'Simpanan Belanja'
        }
      ];

      (apiFetch as any).mockResolvedValue({
        depositTypes: [],
        transactions: txData,
        activeLoansByMember: {}
      });

      const result = await getWithdrawalDetailedLedger();
      expect(result).toHaveLength(1);
      expect(result[0].member_name).toBe('Yanto Santoso');
      expect(result[0].member_nrp).toBe('96316180');
      expect(result[0].deposit_type_name).toBe('Simpanan Belanja Bulanan');
    });

    it('handles unexpected exceptions gracefully', async () => {
      (apiFetch as any).mockImplementation(() => {
        throw new Error('Fatal socket failure');
      });

      const result = await getWithdrawalDetailedLedger();
      expect(result).toEqual([]);
    });
  });

  describe('calculateWithdrawalSummary & getWithdrawalSummary', () => {
    const sampleItems: WithdrawalLedgerItem[] = [
      {
        id: 'tx-1',
        member_id: 'm-1',
        member_name: 'Budi Santoso',
        member_nrp: '123456',
        tanggal_lahir: '1982-05-10',
        bank_name: 'BRI',
        bank_account_number: '1234',
        deposit_type_id: 'dt-1',
        deposit_type_code: 'SL',
        deposit_type_name: 'Simpanan Lebaran',
        amount: 2000000,
        transaction_date: '2025-04-10T10:00:00.000Z',
        reference_no: 'WD-001',
        payment_method: 'transfer',
        notes: 'Pencairan THR',
        created_by: 'admin',
        has_active_loan: true,
        active_loan_balance: 5000000,
        active_loan_count: 1
      },
      {
        id: 'tx-2',
        member_id: 'm-1', // Same member doing another withdrawal
        member_name: 'Budi Santoso',
        member_nrp: '123456',
        tanggal_lahir: '1982-05-10',
        bank_name: 'BRI',
        bank_account_number: '1234',
        deposit_type_id: 'dt-3',
        deposit_type_code: 'SP',
        deposit_type_name: 'Simpanan Pokok',
        amount: 1000000,
        transaction_date: '2025-04-11T10:00:00.000Z',
        reference_no: 'WD-002',
        payment_method: 'tunai',
        notes: 'Pencairan Pokok',
        created_by: 'admin',
        has_active_loan: true,
        active_loan_balance: 5000000,
        active_loan_count: 1
      },
      {
        id: 'tx-3',
        member_id: 'm-2',
        member_name: 'Siti Aminah',
        member_nrp: '654321',
        tanggal_lahir: '1989-11-20',
        bank_name: 'Mandiri',
        bank_account_number: '5678',
        deposit_type_id: 'dt-2',
        deposit_type_code: 'SB',
        deposit_type_name: 'Simpanan Belanja',
        amount: 500000,
        transaction_date: '2025-04-12T10:00:00.000Z',
        reference_no: 'WD-003',
        payment_method: 'tunai',
        notes: 'Pencairan Belanja',
        created_by: 'admin',
        has_active_loan: false,
        active_loan_balance: 0,
        active_loan_count: 0
      }
    ];

    it('calculates total withdrawal amount, counts, and breakdown metrics accurately', () => {
      const summary = calculateWithdrawalSummary(sampleItems);

      expect(summary.totalWithdrawalAmount).toBe(3500000); // 2jt + 1jt + 500rb
      expect(summary.totalTransactions).toBe(3);
      expect(summary.uniqueMembers).toBe(2); // m-1 and m-2

      // Breakdown by type
      expect(summary.breakdownByType.lebaran).toBe(2000000);
      expect(summary.breakdownByType.pokok_wajib).toBe(1000000);
      expect(summary.breakdownByType.belanja).toBe(500000);
      expect(summary.breakdownByType.sukarela_lainnya).toBe(0);

      // Breakdown by method
      // Tunai: tx-2 (1jt) + tx-3 (500rb) = 1.5jt (42.9%)
      // Transfer: tx-1 (2jt) = 2jt (57.1%)
      expect(summary.breakdownByMethod.tunai.amount).toBe(1500000);
      expect(summary.breakdownByMethod.tunai.count).toBe(2);
      expect(summary.breakdownByMethod.transfer.amount).toBe(2000000);
      expect(summary.breakdownByMethod.transfer.count).toBe(1);

      // Active loan surveillance: m-1 has active loan, m-2 does not
      // Total loan obligation should not double count m-1's balance
      expect(summary.membersWithActiveLoansCount).toBe(1);
      expect(summary.totalActiveLoansObligation).toBe(5000000);
    });

    it('getWithdrawalSummary reuses preloaded items when provided', async () => {
      const summary = await getWithdrawalSummary(undefined, sampleItems);
      expect(summary.totalTransactions).toBe(3);
      expect(summary.totalWithdrawalAmount).toBe(3500000);
    });
  });

  describe('exportWithdrawalReportExcel', () => {
    const sampleData: WithdrawalLedgerItem[] = [
      {
        id: 'tx-1',
        member_id: 'm-1',
        member_name: 'Budi Santoso',
        member_nrp: '123456',
        tanggal_lahir: '1982-05-10',
        bank_name: 'BRI',
        bank_account_number: '1234-01-000123-50-1',
        deposit_type_id: 'dt-1',
        deposit_type_code: 'SL',
        deposit_type_name: 'Simpanan Lebaran',
        amount: 2500000,
        transaction_date: '2025-04-10T10:00:00.000Z',
        reference_no: 'WD-001',
        payment_method: 'transfer',
        notes: 'Pencairan THR',
        created_by: 'admin',
        has_active_loan: true,
        active_loan_balance: 4000000,
        active_loan_count: 1
      }
    ];

    const sampleSummary = calculateWithdrawalSummary(sampleData);

    it('generates Excel workbook buffer with headers, KPI box, and formatted rows without error', async () => {
      const buffer = await exportWithdrawalReportExcel(sampleData, sampleSummary, {
        startDate: '2025-04-01',
        endDate: '2025-04-30',
        filterLabel: 'Simpanan Lebaran'
      });

      expect(buffer).toBeDefined();
      expect(buffer.byteLength).toBeGreaterThan(100);
    });
  });
});
