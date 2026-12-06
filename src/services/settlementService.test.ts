import { describe, it, expect, vi, beforeEach } from 'vitest';
import { settlementService } from './settlementService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('settlementService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getSettlementByMember - Pencegahan Double Negation & Normalisasi Nilai', () => {
    it('menormalkan remaining_balance negatif dari API (Asep Saputra: -6.666.680 & simpanan 15.960.000 -> surplus 9.293.320)', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        member_id: 'member-asep-uuid',
        total_hak: 15960000,
        total_kewajiban: -6666680,
        net_settlement: 22626680, // simulasi angka mentah sebelum normalisasi klien
        deposit_details: [
          { deposit_name: 'Simpanan Pokok', can_be_withdrawn: false, total_amount: 1000000 },
          { deposit_name: 'Simpanan Wajib', can_be_withdrawn: false, total_amount: 14960000 },
        ],
        loan_details: [
          {
            loan_id: 'loan-asep-1',
            loan_number: 'PJ-2026-001',
            purpose: 'Pinjaman Renovasi',
            principal_amount: 10000000,
            tenor: 12,
            total_paid: 3333320,
            // Simulasi anomali backend yang mengembalikan sisa bertanda minus
            remaining_balance: -6666680,
          },
        ],
      });

      const result = await settlementService.getSettlementByMember('member-asep-uuid');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/settlements/preview?member_id=member-asep-uuid',
        { method: 'GET' }
      );
      // Total Hak: 1.000.000 + 14.960.000 = 15.960.000
      expect(result.total_hak).toBe(15960000);
      // Total Kewajiban harus bernilai positif absolut 6.666.680 (BUKAN -6.666.680)
      expect(result.total_kewajiban).toBe(6666680);
      // Detail pinjaman juga harus dinormalisasi menjadi positif absolut
      expect(result.loan_details[0].remaining_balance).toBe(6666680);
      expect(result.loan_details[0].principal_amount).toBe(10000000);
      expect(result.loan_details[0].total_paid).toBe(3333320);
      // Net Settlement: 15.960.000 - 6.666.680 = 9.293.320 (Surplus Kas Keluar ke Anggota)
      expect(result.net_settlement).toBe(9293320);
    });

    it('menghitung defisit dengan benar saat total kewajiban lebih besar dari total simpanan', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        member_id: 'member-deficit-uuid',
        deposit_details: [
          { deposit_name: 'Simpanan Sukarela', can_be_withdrawn: true, total_amount: 5000000 },
        ],
        loan_details: [
          {
            loan_id: 'loan-deficit-1',
            loan_number: 'PJ-2026-DEF',
            purpose: 'Pinjaman Usaha',
            principal_amount: 20000000,
            tenor: 24,
            total_paid: 8000000,
            remaining_balance: 12000000,
          },
        ],
      });

      const result = await settlementService.getSettlementByMember('member-deficit-uuid');

      expect(result.total_hak).toBe(5000000);
      expect(result.total_kewajiban).toBe(12000000);
      // Net settlement defisit: 5.000.000 - 12.000.000 = -7.000.000
      expect(result.net_settlement).toBe(-7000000);
    });

    it('menangani pinjaman paralel aktif dengan banyak baris dan memastikan semua sisa dinormalisasi positif', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        member_id: 'member-multi',
        deposit_details: [
          { deposit_name: 'Simpanan Pokok', can_be_withdrawn: false, total_amount: 2000000 },
        ],
        loan_details: [
          {
            loan_id: 'loan-p1',
            loan_number: 'PJ-01',
            purpose: 'Pinjaman 1',
            principal_amount: 5000000,
            tenor: 10,
            total_paid: 2000000,
            remaining_balance: -3000000,
          },
          {
            loan_id: 'loan-p2',
            loan_number: 'PJ-02',
            purpose: 'Pinjaman 2',
            principal_amount: 4000000,
            tenor: 10,
            total_paid: 3000000,
            remaining_balance: 1000000,
          },
        ],
      });

      const result = await settlementService.getSettlementByMember('member-multi');

      expect(result.total_kewajiban).toBe(4000000); // 3.000.000 + 1.000.000
      expect(result.net_settlement).toBe(-2000000); // 2.000.000 - 4.000.000
    });

    it('menormalisasi rincian saldo simpanan produk termasuk Lebaran 0 dan produk tambahan DD', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        member_id: 'member-agus-95168420',
        deposit_details: [
          { deposit_name: 'Simpanan Belanja', can_be_withdrawn: true, total_amount: 2550000 },
          { deposit_name: 'Simpanan Wajib', can_be_withdrawn: false, total_amount: 10200000 },
          { deposit_name: 'Simpanan Pokok', can_be_withdrawn: false, total_amount: 10000 },
          { deposit_name: 'Simpanan Hari Raya (Lebaran)', can_be_withdrawn: true, total_amount: 0 },
          { deposit_name: 'Dana Darurat', can_be_withdrawn: true, total_amount: 500000 },
        ],
        loan_details: [],
      });

      const result = await settlementService.getSettlementByMember('member-agus-95168420');

      const lebaran = result.deposit_details.find((d) => d.deposit_name.includes('Lebaran'));
      const dd = result.deposit_details.find((d) => d.deposit_name === 'Dana Darurat');
      expect(lebaran?.total_amount).toBe(0);
      expect(dd?.total_amount).toBe(500000);
      // 2.550.000 + 10.200.000 + 10.000 + 0 + 500.000 = 13.260.000
      expect(result.total_hak).toBe(13260000);
    });

    it('menghindari total_hak negatif saat deposit_details berisi angka negatif anomali', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        member_id: 'member-clamp',
        deposit_details: [
          { deposit_name: 'Simpanan Sukarela', can_be_withdrawn: true, total_amount: -50000 },
        ],
        loan_details: [],
      });

      const result = await settlementService.getSettlementByMember('member-clamp');
      expect(result.deposit_details[0].total_amount).toBe(0);
      expect(result.total_hak).toBe(0);
      expect(result.net_settlement).toBe(0);
    });
  });

  describe('Backward-compatibility Wrappers', () => {
    it('_getManualLoanSettlement dan _getManualDepositSettlement mendelegasikan ke /api/settlements/preview', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        member_id: 'member-manual',
        deposit_details: [
          { deposit_name: 'Simpanan Sukarela', can_be_withdrawn: true, total_amount: 750000 },
        ],
        loan_details: [
          {
            loan_id: 'overpaid-loan',
            loan_number: 'PJ-OVER',
            notes: 'Pinjaman Kelebihan Bayar',
            amount: 5000000,
            tenor: 5,
            total_paid: 6000000,
            remaining_balance: 0,
          },
        ],
      });

      const loans = await settlementService._getManualLoanSettlement('member-manual');
      const deposits = await settlementService._getManualDepositSettlement('member-manual');

      expect(loans).toHaveLength(1);
      expect(loans[0].principal_amount).toBe(5000000);
      expect(loans[0].total_paid).toBe(6000000);
      expect(loans[0].remaining_balance).toBe(0);
      expect(deposits).toEqual([
        { deposit_name: 'Simpanan Sukarela', can_be_withdrawn: true, total_amount: 750000 },
      ]);
    });

    it('settleRemainingLoanSchedules dan recordClearanceCashFlow menjadi no-op aman karena ditangani atomik di server', async () => {
      await expect(
        settlementService.settleRemainingLoanSchedules('member-test-1')
      ).resolves.toBeUndefined();

      const recorded = await settlementService.recordClearanceCashFlow({
        memberId: 'mem-alif-id',
        memberNrp: '00010062',
        memberName: 'MOCH. ALIF NURSYARIFUDDIN',
        totalSavings: 10460000,
        totalDebtOffset: 0,
        netSettlement: 10460000,
      });

      expect(recorded).toBe(false);
      expect(apiFetch).not.toHaveBeenCalled();
    });
  });

  describe('processInstantPayoff, processDebtorTransition, processClearance & getClearanceLogs', () => {
    it('processInstantPayoff memanggil POST /api/settlements/process dengan mode instant_payoff', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const res = await settlementService.processInstantPayoff(
        'member-1',
        'Transfer Bank',
        'Pelunasan transfer'
      );

      expect(apiFetch).toHaveBeenCalledWith('/api/settlements/process', {
        method: 'POST',
        body: JSON.stringify({
          member_id: 'member-1',
          mode: 'instant_payoff',
          payment_method: 'Transfer Bank',
          notes: 'Pelunasan transfer',
        }),
      });
      expect(res).toBe(true);
    });

    it('processInstantPayoff melempar error jika /api/settlements/process gagal', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Defisit belum dilunasi'));

      await expect(
        settlementService.processInstantPayoff('member-1', 'Tunai', 'Notes')
      ).rejects.toThrow('Defisit belum dilunasi');
    });

    it('processDebtorTransition memanggil POST /api/settlements/process dengan mode debtor_transition', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const res = await settlementService.processDebtorTransition('member-2', 'Transisi cicilan sisa');

      expect(apiFetch).toHaveBeenCalledWith('/api/settlements/process', {
        method: 'POST',
        body: JSON.stringify({
          member_id: 'member-2',
          mode: 'debtor_transition',
          notes: 'Transisi cicilan sisa',
        }),
      });
      expect(res).toBe(true);
    });

    it('processClearance memanggil POST /api/settlements/process dengan metode POTONG_SIMPANAN_KLIRING', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const res = await settlementService.processClearance('member-legacy-id');

      expect(apiFetch).toHaveBeenCalledWith('/api/settlements/process', {
        method: 'POST',
        body: JSON.stringify({
          member_id: 'member-legacy-id',
          mode: 'instant_payoff',
          payment_method: 'POTONG_SIMPANAN_KLIRING',
          notes: 'Pelunasan otomatis melalui kliring anggota keluar',
        }),
      });
      expect(res).toBe(true);
    });

    it('getClearanceLogs mengambil log kliring dari GET /api/settlements dengan atau tanpa member_id', async () => {
      const mockLogs = [
        {
          id: 'clr-1',
          anggota_id: 'member-1',
          settlement_type: 'SURPLUS_PAYOUT',
          total_savings: 10460000,
          total_loans: 0,
          net_amount: 10460000,
          payment_method: 'Transfer Bank',
          notes: 'Kliring keluar',
          processed_by: 'admin-1',
          created_at: '2026-11-19T15:00:00.000Z',
        },
      ];

      vi.mocked(apiFetch).mockResolvedValueOnce({ logs: mockLogs });
      const allLogs = await settlementService.getClearanceLogs();
      expect(apiFetch).toHaveBeenCalledWith('/api/settlements', { method: 'GET' });
      expect(allLogs).toEqual(mockLogs);

      vi.mocked(apiFetch).mockResolvedValueOnce({ logs: mockLogs });
      const memberLogs = await settlementService.getClearanceLogs('member-1');
      expect(apiFetch).toHaveBeenCalledWith('/api/settlements?member_id=member-1', { method: 'GET' });
      expect(memberLogs).toEqual(mockLogs);
    });
  });
});
