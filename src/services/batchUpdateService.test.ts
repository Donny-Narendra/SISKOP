import { describe, it, expect, vi, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import * as masterSyncCache from '../utils/masterSyncCache';
import {
  isPokokDepositType,
  getDepositTypeSortOrder,
  buildSavingsTemplateRows,
  generateSavingsBatchTemplate,
  parseBatchUpdateFile,
  executeBatchUpdate,
  MemberBatchItem,
  MemberDepositItem,
  DepositTypeItem,
  DepositTransactionItem,
} from './batchUpdateService';
import * as savingsRateService from './savingsRateService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('batchUpdateService - Conditional Pokok Logic & Template Generation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });
  describe('isPokokDepositType', () => {
    it('mengidentifikasi POKOK dari kode dan nama', () => {
      expect(isPokokDepositType({ code: 'POKOK' })).toBe(true);
      expect(isPokokDepositType({ code: 'SP' })).toBe(true);
      expect(isPokokDepositType({ code: 'pokok' })).toBe(true);
      expect(isPokokDepositType({ name: 'Simpanan Pokok Anggota' })).toBe(true);
      expect(isPokokDepositType({ code: 'WAJIB', name: 'Simpanan Wajib' })).toBe(false);
      expect(isPokokDepositType({ code: 'BELANJA' })).toBe(false);
      expect(isPokokDepositType(null)).toBe(false);
      expect(isPokokDepositType(undefined)).toBe(false);
    });
  });

  describe('getDepositTypeSortOrder', () => {
    it('mengurutkan sesuai prioritas: WAJIB (1), LEBARAN (2), BELANJA (3), Lainnya (10)', () => {
      expect(getDepositTypeSortOrder({ code: 'WAJIB' })).toBe(1);
      expect(getDepositTypeSortOrder({ code: 'SW' })).toBe(1);
      expect(getDepositTypeSortOrder({ code: 'LEBARAN' })).toBe(2);
      expect(getDepositTypeSortOrder({ code: 'SL' })).toBe(2);
      expect(getDepositTypeSortOrder({ name: 'Simpanan Hari Raya' })).toBe(2);
      expect(getDepositTypeSortOrder({ code: 'BELANJA' })).toBe(3);
      expect(getDepositTypeSortOrder({ code: 'SB' })).toBe(3);
      expect(getDepositTypeSortOrder({ code: 'SUKARELA' })).toBe(10);
      expect(getDepositTypeSortOrder(null)).toBe(99);
    });
  });

  describe('buildSavingsTemplateRows', () => {
    const mockDepositTypes: DepositTypeItem[] = [
      { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 100000, frequency_type: 'one_time' },
      { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 200000, frequency_type: 'monthly' },
      { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Hari Raya', default_amount: 50000, frequency_type: 'monthly' },
      { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', default_amount: 25000, frequency_type: 'monthly' },
    ];

    it('menghasilkan HANYA 3 baris (WAJIB, LEBARAN, BELANJA) untuk anggota yang Simpanan Pokoknya sudah lunas', () => {
      const memberA: MemberBatchItem = {
        id: 'm-1',
        nrp: '10001',
        nama: 'Budi Santoso',
        bank_account_number: '1234567890',
        status: 'aktif',
      };

      const deposits: MemberDepositItem[] = [
        { id: 'dep-p-1', member_id: 'm-1', deposit_types: mockDepositTypes[0] }, // POKOK
        { id: 'dep-w-1', member_id: 'm-1', deposit_types: mockDepositTypes[1] }, // WAJIB
        { id: 'dep-l-1', member_id: 'm-1', deposit_types: mockDepositTypes[2] }, // LEBARAN
        { id: 'dep-b-1', member_id: 'm-1', deposit_types: mockDepositTypes[3] }, // BELANJA
      ];

      // Pokok sudah disetor 100.000 (target: 100.000)
      const allPokokTxs: DepositTransactionItem[] = [
        { member_deposit_id: 'dep-p-1', amount: 100000, transaction_type: 'deposit' },
      ];

      const rows = buildSavingsTemplateRows(
        [memberA],
        deposits,
        mockDepositTypes,
        [], // belum ada bayar bulan ini
        allPokokTxs,
        100000,
        11,
        2026
      );

      expect(rows).toHaveLength(3);
      expect(rows.map(r => r.kode_simpanan)).toEqual(['WAJIB', 'LEBARAN', 'BELANJA']);
      expect(rows[0].nrp).toBe('10001');
      expect(rows[0].kode_simpanan).toBe('WAJIB');
      expect(rows[0].telah_dibayar).toBe(0);
      expect(rows[0].jumlah_bayar).toBe(200000);

      expect(rows[1].kode_simpanan).toBe('LEBARAN');
      expect(rows[1].jumlah_bayar).toBe(50000);

      expect(rows[2].kode_simpanan).toBe('BELANJA');
      expect(rows[2].jumlah_bayar).toBe(25000);
    });

    it('menghasilkan 4 baris termasuk baris POKOK untuk anggota yang Simpanan Pokoknya belum pernah disetor', () => {
      const memberB: MemberBatchItem = {
        id: 'm-2',
        nrp: '10002',
        nama: 'Siti Aminah',
        bank_account_number: '9876543210',
        status: 'aktif',
      };

      const deposits: MemberDepositItem[] = [
        { id: 'dep-p-2', member_id: 'm-2', deposit_types: mockDepositTypes[0] }, // POKOK
        { id: 'dep-w-2', member_id: 'm-2', deposit_types: mockDepositTypes[1] }, // WAJIB
        { id: 'dep-l-2', member_id: 'm-2', deposit_types: mockDepositTypes[2] }, // LEBARAN
        { id: 'dep-b-2', member_id: 'm-2', deposit_types: mockDepositTypes[3] }, // BELANJA
      ];

      // Tidak ada riwayat transaksi pokok
      const allPokokTxs: DepositTransactionItem[] = [];

      const rows = buildSavingsTemplateRows(
        [memberB],
        deposits,
        mockDepositTypes,
        [],
        allPokokTxs,
        100000,
        11,
        2026
      );

      expect(rows).toHaveLength(4);
      expect(rows.map(r => r.kode_simpanan)).toEqual(['WAJIB', 'LEBARAN', 'BELANJA', 'POKOK']);

      const pokokRow = rows[3];
      expect(pokokRow.nrp).toBe('10002');
      expect(pokokRow.nama).toBe('Siti Aminah');
      expect(pokokRow.nomor_rekening).toBe('9876543210');
      expect(pokokRow.bulan).toBe(11);
      expect(pokokRow.tahun).toBe(2026);
      expect(pokokRow.kode_simpanan).toBe('POKOK');
      expect(pokokRow.telah_dibayar).toBe(0);
      expect(pokokRow.jumlah_bayar).toBe(100000);
    });

    it('menghitung sisa tagihan pokok secara akurat jika anggota baru mencicil sebagian pokok', () => {
      const memberC: MemberBatchItem = {
        id: 'm-3',
        nrp: '10003',
        nama: 'Ahmad Fauzi',
        bank_account_number: '5551234567',
        status: 'aktif',
      };

      const deposits: MemberDepositItem[] = [
        { id: 'dep-p-3', member_id: 'm-3', deposit_types: mockDepositTypes[0] }, // POKOK
        { id: 'dep-w-3', member_id: 'm-3', deposit_types: mockDepositTypes[1] }, // WAJIB
        { id: 'dep-l-3', member_id: 'm-3', deposit_types: mockDepositTypes[2] }, // LEBARAN
        { id: 'dep-b-3', member_id: 'm-3', deposit_types: mockDepositTypes[3] }, // BELANJA
      ];

      // Anggota sudah bayar 40.000 dari total 100.000 target pokok
      const allPokokTxs: DepositTransactionItem[] = [
        { member_deposit_id: 'dep-p-3', amount: 40000, transaction_type: 'deposit' },
      ];

      const rows = buildSavingsTemplateRows(
        [memberC],
        deposits,
        mockDepositTypes,
        [],
        allPokokTxs,
        100000,
        11,
        2026
      );

      expect(rows).toHaveLength(4);
      const pokokRow = rows[3];
      expect(pokokRow.kode_simpanan).toBe('POKOK');
      expect(pokokRow.telah_dibayar).toBe(40000);
      expect(pokokRow.jumlah_bayar).toBe(60000); // 100.000 - 40.000
    });

    it('mengelompokkan baris per anggota secara berurutan dan konsisten untuk multi-anggota', () => {
      const memberLunas: MemberBatchItem = {
        id: 'm-lunas',
        nrp: '001',
        nama: 'Member Lunas',
        bank_account_number: 'rek-1',
      };
      const memberBelumLunas: MemberBatchItem = {
        id: 'm-belum',
        nrp: '002',
        nama: 'Member Belum Lunas',
        bank_account_number: 'rek-2',
      };

      const deposits: MemberDepositItem[] = [
        // Member Lunas
        { id: 'dep-p-1', member_id: 'm-lunas', deposit_types: mockDepositTypes[0] },
        { id: 'dep-w-1', member_id: 'm-lunas', deposit_types: mockDepositTypes[1] },
        { id: 'dep-l-1', member_id: 'm-lunas', deposit_types: mockDepositTypes[2] },
        { id: 'dep-b-1', member_id: 'm-lunas', deposit_types: mockDepositTypes[3] },
        // Member Belum Lunas
        { id: 'dep-p-2', member_id: 'm-belum', deposit_types: mockDepositTypes[0] },
        { id: 'dep-w-2', member_id: 'm-belum', deposit_types: mockDepositTypes[1] },
        { id: 'dep-l-2', member_id: 'm-belum', deposit_types: mockDepositTypes[2] },
        { id: 'dep-b-2', member_id: 'm-belum', deposit_types: mockDepositTypes[3] },
      ];

      const allPokokTxs: DepositTransactionItem[] = [
        { member_deposit_id: 'dep-p-1', amount: 100000, transaction_type: 'deposit' }, // Lunas
        { member_deposit_id: 'dep-p-2', amount: 25000, transaction_type: 'deposit' },  // Belum lunas
      ];

      const rows = buildSavingsTemplateRows(
        [memberLunas, memberBelumLunas],
        deposits,
        mockDepositTypes,
        [],
        allPokokTxs,
        100000,
        11,
        2026
      );

      // Member Lunas: 3 baris
      // Member Belum Lunas: 4 baris
      // Total: 7 baris
      expect(rows).toHaveLength(7);

      // 3 baris pertama milik Member Lunas
      expect(rows[0].nrp).toBe('001');
      expect(rows[0].kode_simpanan).toBe('WAJIB');
      expect(rows[1].nrp).toBe('001');
      expect(rows[1].kode_simpanan).toBe('LEBARAN');
      expect(rows[2].nrp).toBe('001');
      expect(rows[2].kode_simpanan).toBe('BELANJA');

      // 4 baris berikutnya milik Member Belum Lunas
      expect(rows[3].nrp).toBe('002');
      expect(rows[3].kode_simpanan).toBe('WAJIB');
      expect(rows[4].nrp).toBe('002');
      expect(rows[4].kode_simpanan).toBe('LEBARAN');
      expect(rows[5].nrp).toBe('002');
      expect(rows[5].kode_simpanan).toBe('BELANJA');
      expect(rows[6].nrp).toBe('002');
      expect(rows[6].kode_simpanan).toBe('POKOK');
      expect(rows[6].telah_dibayar).toBe(25000);
      expect(rows[6].jumlah_bayar).toBe(75000);
    });

    it('memperhitungkan pembayaran simpanan rutin yang sudah dibayar pada bulan bersangkutan', () => {
      const member: MemberBatchItem = {
        id: 'm-1',
        nrp: '10001',
        nama: 'Budi Santoso',
      };

      const deposits: MemberDepositItem[] = [
        { id: 'dep-p-1', member_id: 'm-1', deposit_types: mockDepositTypes[0] },
        { id: 'dep-w-1', member_id: 'm-1', deposit_types: mockDepositTypes[1] },
        { id: 'dep-l-1', member_id: 'm-1', deposit_types: mockDepositTypes[2] },
        { id: 'dep-b-1', member_id: 'm-1', deposit_types: mockDepositTypes[3] },
      ];

      const txsForMonth: DepositTransactionItem[] = [
        { member_deposit_id: 'dep-w-1', amount: 50000, transaction_type: 'deposit' }, // bayar 50rb dari 200rb
        { member_deposit_id: 'dep-l-1', amount: 50000, transaction_type: 'deposit' }, // bayar lunas 50rb dari 50rb
      ];

      const rows = buildSavingsTemplateRows(
        [member],
        deposits,
        mockDepositTypes,
        txsForMonth,
        [{ member_deposit_id: 'dep-p-1', amount: 100000, transaction_type: 'deposit' }], // pokok lunas
        100000,
        11,
        2026
      );

      expect(rows).toHaveLength(3);
      // WAJIB: telah dibayar 50.000, sisa 150.000
      expect(rows[0].kode_simpanan).toBe('WAJIB');
      expect(rows[0].telah_dibayar).toBe(50000);
      expect(rows[0].jumlah_bayar).toBe(150000);

      // LEBARAN: telah dibayar 50.000, sisa 0
      expect(rows[1].kode_simpanan).toBe('LEBARAN');
      expect(rows[1].telah_dibayar).toBe(50000);
      expect(rows[1].jumlah_bayar).toBe(0);

      // BELANJA: belum dibayar, sisa 25.000
      expect(rows[2].kode_simpanan).toBe('BELANJA');
      expect(rows[2].telah_dibayar).toBe(0);
      expect(rows[2].jumlah_bayar).toBe(25000);
    });

    it('memberikan fallback 3 baris simpanan standar jika anggota belum terdaftar memiliki rekening member_deposits rutin', () => {
      const memberFresh: MemberBatchItem = {
        id: 'm-fresh',
        nrp: '99999',
        nama: 'Anggota Baru',
      };

      const rows = buildSavingsTemplateRows(
        [memberFresh],
        [], // belum ada rekening member_deposits sama sekali
        mockDepositTypes,
        [],
        [],
        100000,
        11,
        2026
      );

      // 3 simpanan standar + 1 pokok (karena belum lunas) = 4 baris
      expect(rows).toHaveLength(4);
      expect(rows.map(r => r.kode_simpanan)).toEqual(['WAJIB', 'LEBARAN', 'BELANJA', 'POKOK']);
      expect(rows[3].kode_simpanan).toBe('POKOK');
      expect(rows[3].telah_dibayar).toBe(0);
      expect(rows[3].jumlah_bayar).toBe(100000);
    });

    it('mengakui pelunasan Simpanan Pokok seumur hidup dari saldo awal profil anggota (jumlah_simpanan_pokok) tanpa transaksi di tabel deposit_transactions', () => {
      const memberProfilLunas: MemberBatchItem = {
        id: 'm-profil-lunas',
        nrp: '10009',
        nama: 'Kusuma Wardani',
        bank_account_number: '111222333',
        status: 'aktif',
        jumlah_simpanan_pokok: 100000,
      };

      const deposits: MemberDepositItem[] = [
        { id: 'dep-p-9', member_id: 'm-profil-lunas', deposit_types: mockDepositTypes[0] }, // POKOK
        { id: 'dep-w-9', member_id: 'm-profil-lunas', deposit_types: mockDepositTypes[1] }, // WAJIB
        { id: 'dep-l-9', member_id: 'm-profil-lunas', deposit_types: mockDepositTypes[2] }, // LEBARAN
        { id: 'dep-b-9', member_id: 'm-profil-lunas', deposit_types: mockDepositTypes[3] }, // BELANJA
      ];

      // Tidak ada mutasi di tabel deposit_transactions
      const rows = buildSavingsTemplateRows(
        [memberProfilLunas],
        deposits,
        mockDepositTypes,
        [],
        [],
        100000,
        11,
        2026
      );

      // Karena profil anggota sudah mencatat 100.000 (>= target 100.000), baris POKOK tidak boleh muncul
      expect(rows).toHaveLength(3);
      expect(rows.map(r => r.kode_simpanan)).toEqual(['WAJIB', 'LEBARAN', 'BELANJA']);
    });

    it('menggunakan fallback batas tarif Simpanan Pokok default 10.000 jika pokokTargetAmount tidak dispesifikasi / 0', () => {
      const member1: MemberBatchItem = {
        id: 'm-f1',
        nrp: '20001',
        nama: 'Dedi Sutrisno',
      };
      const member2: MemberBatchItem = {
        id: 'm-f2',
        nrp: '20002',
        nama: 'Eko Prasetyo',
      };

      const deposits: MemberDepositItem[] = [
        { id: 'dep-p-f1', member_id: 'm-f1', deposit_types: { id: 'dt-p', code: 'POKOK' } },
        { id: 'dep-p-f2', member_id: 'm-f2', deposit_types: { id: 'dt-p', code: 'POKOK' } },
      ];

      // Dedi sudah bayar 10.000 (lunas pada tarif default 10.000)
      // Eko baru bayar 3.000 (sisa 7.000 pada tarif default 10.000)
      const allPokokTxs: DepositTransactionItem[] = [
        { member_deposit_id: 'dep-p-f1', amount: 10000, transaction_type: 'deposit' },
        { member_deposit_id: 'dep-p-f2', amount: 3000, transaction_type: 'deposit' },
      ];

      const rows = buildSavingsTemplateRows(
        [member1, member2],
        deposits,
        [], // tidak ada depositTypes dengan default_amount
        [],
        allPokokTxs,
        0, // pokokTargetAmount = 0 -> memicu fallback default 10.000
        11,
        2026
      );

      // Dedi: 3 baris rutin standar (lunas pokok, jadi tidak ada baris POKOK)
      const dediRows = rows.filter(r => r.nrp === '20001');
      expect(dediRows).toHaveLength(3);
      expect(dediRows.map(r => r.kode_simpanan)).toEqual(['WAJIB', 'LEBARAN', 'BELANJA']);

      // Eko: 3 baris rutin standar + 1 baris POKOK (telah_dibayar: 3000, jumlah_bayar: 7000)
      const ekoRows = rows.filter(r => r.nrp === '20002');
      expect(ekoRows).toHaveLength(4);
      expect(ekoRows.map(r => r.kode_simpanan)).toEqual(['WAJIB', 'LEBARAN', 'BELANJA', 'POKOK']);
      const ekoPokok = ekoRows.find(r => r.kode_simpanan === 'POKOK');
      expect(ekoPokok?.telah_dibayar).toBe(3000);
      expect(ekoPokok?.jumlah_bayar).toBe(7000);
    });

    it('menggunakan ambang batas tarif Simpanan Pokok aktif dari rateTiers jika pokokTargetAmount = 0', () => {
      const customRateTiers = [
        {
          id: 'tier-p-1',
          deposit_type_code: 'POKOK',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 250000,
        },
      ];

      const member: MemberBatchItem = {
        id: 'm-tier',
        nrp: '30001',
        nama: 'Hendra Gunawan',
      };

      const deposits: MemberDepositItem[] = [
        { id: 'dep-p-tier', member_id: 'm-tier', deposit_types: { id: 'dt-p', code: 'POKOK' } },
      ];

      // Hendra baru bayar 100.000 (belum lunas karena tarif aktif = 250.000)
      const allPokokTxs: DepositTransactionItem[] = [
        { member_deposit_id: 'dep-p-tier', amount: 100000, transaction_type: 'deposit' },
      ];

      const rows = buildSavingsTemplateRows(
        [member],
        deposits,
        [],
        [],
        allPokokTxs,
        0,
        11,
        2026,
        customRateTiers
      );

      const pokokRow = rows.find(r => r.kode_simpanan === 'POKOK');
      expect(pokokRow).toBeDefined();
      expect(pokokRow?.telah_dibayar).toBe(100000);
      expect(pokokRow?.jumlah_bayar).toBe(150000); // 250.000 - 100.000
    });
  });

  describe('generateSavingsBatchTemplate', () => {
    it('membuat workbook Excel dengan header lengkap dan baris sesuai data database', async () => {
      vi.spyOn(savingsRateService, 'getRateTiers').mockResolvedValue([]);
      vi.spyOn(savingsRateService, 'getMemberLebaranRates').mockResolvedValue([]);
      vi.spyOn(savingsRateService, 'getActivePokokTariff').mockResolvedValue(100000);

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/members?status=aktif') {
          return {
            members: [{ id: 'm-1', nrp: '1001', nama: 'Budi Santoso', bank_account_number: '123' }],
          };
        }
        if (url === '/api/deposits?view=all') {
          return {
            accounts: [
              {
                id: 'md-1',
                member_id: 'm-1',
                deposit_types: { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 50000 },
              },
              {
                id: 'md-pokok',
                member_id: 'm-1',
                deposit_types: { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 100000 },
              },
            ],
            types: [
              { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 50000 },
              { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 100000 },
            ],
            transactions: [],
          };
        }
        return {};
      });

      const { workbook, rows } = await generateSavingsBatchTemplate(11, 2026);

      expect(workbook).toBeDefined();
      const sheet = workbook.getWorksheet('Template Simpanan 11-2026');
      expect(sheet).toBeDefined();
      expect(sheet?.actualRowCount).toBe(3); // 1 header + 2 baris (WAJIB + POKOK)
      expect(rows).toHaveLength(2);
      expect(rows[1].kode_simpanan).toBe('POKOK');
      expect(rows[1].jumlah_bayar).toBe(100000);
    });

    it('menyaring keluar baris POKOK ketika simpanan pokok anggota telah lunas seumur hidup di database', async () => {
      vi.spyOn(savingsRateService, 'getRateTiers').mockResolvedValue([]);
      vi.spyOn(savingsRateService, 'getMemberLebaranRates').mockResolvedValue([]);
      vi.spyOn(savingsRateService, 'getActivePokokTariff').mockResolvedValue(10000);

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/members?status=aktif') {
          return {
            members: [{ id: 'm-lunas', nrp: '1002', nama: 'Siti Rahma', bank_account_number: '456', status: 'aktif' }],
          };
        }
        if (url === '/api/deposits?view=all') {
          return {
            accounts: [
              {
                id: 'md-wajib-2',
                member_id: 'm-lunas',
                deposit_types: { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 50000 },
              },
              {
                id: 'md-pokok-2',
                member_id: 'm-lunas',
                deposit_types: { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 10000 },
              },
            ],
            types: [
              { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 50000 },
              { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 10000 },
            ],
            transactions: [
              // Riwayat pembayaran pokok sudah lunas (10.000 >= target 10.000)
              { id: 'tx-p-1', member_deposit_id: 'md-pokok-2', amount: 10000, transaction_type: 'deposit', for_month: null, for_year: null },
            ],
          };
        }
        return {};
      });

      const { workbook, rows } = await generateSavingsBatchTemplate(11, 2026);

      expect(workbook).toBeDefined();
      // Anggota sudah lunas pokok, jadi HANYA menghasilkan 1 baris (WAJIB), tanpa baris POKOK
      expect(rows).toHaveLength(1);
      expect(rows[0].kode_simpanan).toBe('WAJIB');
      expect(rows.some(r => r.kode_simpanan === 'POKOK')).toBe(false);
    });
  });

  describe('parseBatchUpdateFile', () => {
    it('mem-parsing baris POKOK menjadi status READY baik jika deposit_types ada atau belum ada', async () => {
      // Buat file Excel in-memory dengan ExcelJS
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sheet1');
      ws.addRow(['NRP', 'Nama', 'Nomor Rekening', 'Bulan', 'Tahun', 'Kode Simpanan', 'Telah Dibayar', 'Jumlah Bayar']);
      // Baris 1: WAJIB (terdaftar)
      ws.addRow(['1001', 'Budi Santoso', '123', 11, 2026, 'WAJIB', 0, 50000]);
      // Baris 2: POKOK (anggota punya akun simpanan pokok)
      ws.addRow(['1001', 'Budi Santoso', '123', 11, 2026, 'POKOK', 0, 100000]);
      // Baris 3: POKOK (anggota Siti belum punya akun simpanan pokok di DB)
      ws.addRow(['1002', 'Siti Rahma', '456', 11, 2026, 'POKOK', 0, 100000]);
      // Baris 4: Simpanan rutin yang tidak terdaftar -> MISMATCH
      ws.addRow(['1002', 'Siti Rahma', '456', 11, 2026, 'SUKARELA', 0, 20000]);
      // Baris 5: NRP tidak dikenal -> ERROR
      ws.addRow(['9999', 'Orang Asing', '000', 11, 2026, 'POKOK', 0, 100000]);

      const buffer = await wb.xlsx.writeBuffer();
      const mockFile = {
        arrayBuffer: async () => buffer,
      } as unknown as File;

      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/members') {
          return {
            members: [
              { id: 'm-1', nrp: '1001', nama: 'Budi Santoso' },
              { id: 'm-2', nrp: '1002', nama: 'Siti Rahma' },
            ],
          };
        }
        if (url === '/api/deposits?view=accounts') {
          return {
            accounts: [
              {
                id: 'md-budi-wajib',
                member_id: 'm-1',
                deposit_types: { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' },
              },
              {
                id: 'md-budi-pokok',
                member_id: 'm-1',
                deposit_types: { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok' },
              },
            ],
          };
        }
        return {};
      });

      const parsed = await parseBatchUpdateFile(mockFile, 'savings', 11, 2026);

      expect(parsed).toHaveLength(5);

      // Budi WAJIB
      expect(parsed[0].status).toBe('READY');
      expect(parsed[0].ref_id).toBe('md-budi-wajib');

      // Budi POKOK (terdaftar)
      expect(parsed[1].status).toBe('READY');
      expect(parsed[1].ref_id).toBe('md-budi-pokok');
      expect(parsed[1].nominal_baru).toBe(100000);

      // Siti POKOK (tidak punya akun pokok, tapi tetap READY)
      expect(parsed[2].status).toBe('READY');
      expect(parsed[2].ref_id).toBeUndefined();
      expect(parsed[2].member_id).toBe('m-2');

      // Siti SUKARELA (tidak punya akun simpanan sukarela -> MISMATCH)
      expect(parsed[3].status).toBe('MISMATCH');

      // Unknown NRP -> ERROR
      expect(parsed[4].status).toBe('ERROR');
    });
  });

  describe('executeBatchUpdate', () => {
    it('melempar error jika tidak ada baris valid dengan nominal > 0', async () => {
      await expect(
        executeBatchUpdate(
          [
            {
              nrp: '1001',
              nama: 'Budi',
              nomor_rekening: '123',
              periode: '11/2026',
              jenis_tagihan: 'WAJIB',
              nominal_lama: 0,
              nominal_baru: 0,
              status: 'READY',
            },
          ],
          'savings',
          11,
          2026
        )
      ).rejects.toThrow('Tidak ada data dengan nominal pembayaran > 0 yang valid untuk diproses.');
    });

    it('memproses batch simpanan pokok dan simpanan rutin via POST /api/deposits/import secara benar', async () => {
      vi.mocked(apiFetch).mockResolvedValue({ success: true, importedCount: 3 });

      const payload = [
        {
          nrp: '1001',
          nama: 'Budi Santoso',
          nomor_rekening: '123',
          periode: '11/2026',
          jenis_tagihan: 'WAJIB',
          nominal_lama: 0,
          nominal_baru: 50000,
          status: 'READY' as const,
          ref_id: 'md-budi-wajib',
          member_id: 'm-1',
        },
        {
          nrp: '1001',
          nama: 'Budi Santoso',
          nomor_rekening: '123',
          periode: '11/2026',
          jenis_tagihan: 'POKOK',
          nominal_lama: 0,
          nominal_baru: 100000,
          status: 'READY' as const,
          ref_id: 'md-budi-pokok',
          member_id: 'm-1',
        },
        {
          nrp: '1002',
          nama: 'Siti Rahma',
          nomor_rekening: '456',
          periode: '11/2026',
          jenis_tagihan: 'POKOK',
          nominal_lama: 0,
          nominal_baru: 100000,
          status: 'READY' as const,
          ref_id: undefined, // Belum punya member_deposit_id
          member_id: 'm-2',
        },
      ];

      const result = await executeBatchUpdate(payload, 'savings', 11, 2026);

      expect(result.success).toBe(true);
      expect(result.totalProcessed).toBe(3);
      expect(result.recurringCount).toBe(1);
      expect(result.pokokCount).toBe(2);

      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/import', {
        method: 'POST',
        body: expect.any(String),
      });

      const body = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(body.mode).toBe('salary_deduction');
      expect(body.rows).toHaveLength(3);

      expect(body.rows[0]).toMatchObject({
        member_id: 'm-1',
        nrp: '1001',
        deposit_type_code: 'WAJIB',
        amount: 50000,
        period_month: 11,
        period_year: 2026,
        transaction_date: '2026-11-30',
        payment_method: 'potong_gaji',
        description: 'Batch Update 11/2026',
      });

      expect(body.rows[1]).toMatchObject({
        member_id: 'm-1',
        nrp: '1001',
        deposit_type_code: 'POKOK',
        amount: 100000,
        description: 'Setoran Simpanan Pokok via Update Massal Bulanan',
      });

      expect(body.rows[2]).toMatchObject({
        member_id: 'm-2',
        nrp: '1002',
        deposit_type_code: 'POKOK',
        amount: 100000,
        description: 'Setoran Simpanan Pokok via Update Massal Bulanan',
      });
    });

    it('memproses batch angsuran pinjaman via GET /api/loans/:id dan POST /api/loans/repayments', async () => {
      const repaymentCalls: any[] = [];
      vi.mocked(apiFetch).mockImplementation(async (url: string, options?: RequestInit) => {
        if (url === '/api/loans/loan-101') {
          return {
            loan: { id: 'loan-101' },
            schedules: [
              {
                id: 'sch-nov',
                loan_id: 'loan-101',
                due_date: '2026-11-15',
                target_amount: 1000000,
                paid_amount: 200000,
                status: 'partial',
              },
            ],
          };
        }
        if (url === '/api/loans/repayments' && options?.method === 'POST') {
          const parsed = JSON.parse(options.body as string);
          repaymentCalls.push(parsed);
          return { success: true };
        }
        return {};
      });

      const result = await executeBatchUpdate(
        [
          {
            nrp: '1001',
            nama: 'Budi Santoso',
            nomor_rekening: '123',
            periode: '11/2026',
            jenis_tagihan: 'Pinjaman: loan-101',
            nominal_lama: 200000,
            nominal_baru: 1000000,
            status: 'READY',
            ref_id: 'loan-101',
          },
        ],
        'loans',
        11,
        2026
      );

      expect(result.success).toBe(true);
      expect(result.loansCount).toBe(1);
      expect(repaymentCalls).toHaveLength(1);
      expect(repaymentCalls[0]).toMatchObject({
        action: 'pay',
        loan_id: 'loan-101',
        schedule_id: 'sch-nov',
        amount_paid: 800000,
        payment_method: 'batch_transfer',
        transaction_date: '2026-11-30',
        notes: 'Batch Update Correction 11/2026',
      });
    });

    it('buildSavingsTemplateRows reads Engine 2 monthly_summary_json and executeBatchUpdate sends batch_ref & invalidates member_deposits cache', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      const rows = buildSavingsTemplateRows(
        [{ id: 'm-e2', nrp: '2001', nama: 'Engine2 User', bank_account_number: '999' }],
        [
          {
            id: 'md-pokok',
            member_id: 'm-e2',
            deposit_type_id: 'dt-pokok',
            balance: 100000,
            total_in_all_time: 100000,
            monthly_summary_json: JSON.stringify({ '2026-01': { in: 100000, out: 0, end_bal: 100000, paid: true } }),
          },
          {
            id: 'md-wajib',
            member_id: 'm-e2',
            deposit_type_id: 'dt-wajib',
            balance: 200000,
            total_in_all_time: 200000,
            monthly_summary_json: JSON.stringify({ '2026-11': { in: 200000, out: 0, end_bal: 200000, paid: true } }),
          },
          {
            id: 'md-belanja',
            member_id: 'm-e2',
            deposit_type_id: 'dt-belanja',
            balance: 0,
            total_in_all_time: 50000,
            monthly_summary_json: JSON.stringify({ '2026-11': { in: 20000, out: 20000, end_bal: 0, paid: false } }),
          },
        ],
        [
          { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 100000, frequency_type: 'one_time' },
          { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 200000, frequency_type: 'monthly' },
          { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', default_amount: 50000, frequency_type: 'monthly' },
        ],
        [],
        [],
        100000,
        11,
        2026
      );

      expect(rows.find((r) => r.kode_simpanan === 'POKOK')).toBeUndefined();
      expect(rows.find((r) => r.kode_simpanan === 'WAJIB')).toMatchObject({
        telah_dibayar: 200000,
        jumlah_bayar: 0,
      });
      expect(rows.find((r) => r.kode_simpanan === 'BELANJA')).toMatchObject({
        telah_dibayar: 20000,
        jumlah_bayar: 30000,
      });

      vi.mocked(apiFetch).mockResolvedValue({ success: true, importedCount: 1 });
      await executeBatchUpdate(
        [
          {
            nrp: '2001',
            nama: 'Engine2 User',
            nomor_rekening: '999',
            periode: '11/2026',
            jenis_tagihan: 'BELANJA',
            nominal_lama: 20000,
            nominal_baru: 30000,
            status: 'READY',
            member_id: 'm-e2',
          },
        ],
        'savings',
        11,
        2026
      );

      const postBody = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(postBody.batch_ref).toBe('BATCH-2026-11');
      expect(invalidateSpy).toHaveBeenCalledWith('member_deposits');
    });
  });
});
