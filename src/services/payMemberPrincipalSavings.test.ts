import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiFetch } from '../lib/apiClient';
import { getActivePokokTariff, payMemberPrincipalSavings } from './complianceService';
import * as savingsRateService from './savingsRateService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('payMemberPrincipalSavings and getActivePokokTariff', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    savingsRateService.clearTierCache();
  });

  describe('getActivePokokTariff', () => {
    it('mengembalikan tarif dari savings_rate_tiers jika tier aktif ditemukan', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url.startsWith('/api/deposits/rates')) {
          return {
            tiers: [
              {
                id: 'tier-pokok-1',
                deposit_type_code: 'POKOK',
                start_year: 2024,
                start_month: 1,
                end_year: null,
                end_month: null,
                monthly_rate: 15000,
              },
            ],
          } as any;
        }
        return {} as any;
      });

      const tariff = await getActivePokokTariff();
      expect(tariff).toBe(15000);
    });

    it('fallback ke default_amount di deposit_types jika tidak ada tier aktif', async () => {
      vi.spyOn(savingsRateService, 'getRateTiers').mockResolvedValue([]);
      vi.mocked(apiFetch).mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return {
            types: [
              { id: 'dt-1', code: 'POKOK', name: 'Simpanan Pokok', default_amount: 20000 },
            ],
          } as any;
        }
        return {} as any;
      });

      const tariff = await getActivePokokTariff();
      expect(tariff).toBe(20000);
    });

    it('fallback ke default Rp 10.000 jika database kosong atau error', async () => {
      vi.spyOn(savingsRateService, 'getRateTiers').mockRejectedValue(new Error('Network error'));
      vi.mocked(apiFetch).mockRejectedValue(new Error('Query error'));

      const tariff = await getActivePokokTariff();
      expect(tariff).toBe(10000);
    });
  });

  describe('payMemberPrincipalSavings', () => {
    it('gagal jika memberId kosong atau amount <= 0', async () => {
      const res1 = await payMemberPrincipalSavings({ memberId: '', amount: 10000 });
      expect(res1.success).toBe(false);
      expect(res1.error).toContain('Member ID');

      const res2 = await payMemberPrincipalSavings({ memberId: 'm-1', amount: 0 });
      expect(res2.success).toBe(false);
      expect(res2.error).toContain('Nominal');
    });

    it('berhasil membuat rekening baru jika belum ada dan menyisipkan transaksi pelunasan simpanan pokok', async () => {
      const postedPayloads: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/deposits/types') {
          return {
            types: [{ id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok' }],
          } as any;
        }
        if (url.startsWith('/api/deposits?view=accounts&member_id=')) {
          return {
            accounts: [],
          } as any;
        }
        if (url.startsWith('/api/registers/next')) {
          return { code: 'KS2612-0001' } as any;
        }
        if (url === '/api/deposits/transactions' && init?.method === 'POST') {
          const payload = JSON.parse(String(init.body || '{}'));
          postedPayloads.push(payload);
          return {
            success: true,
            transaction: {
              id: 'tx-1',
              member_deposit_id: 'md-new-123',
              ...payload,
            },
          } as any;
        }
        return {} as any;
      });

      const res = await payMemberPrincipalSavings({
        memberId: 'm-101',
        amount: 10000,
        paymentMethod: 'cash',
        notes: 'Pelunasan Simpanan Pokok Baru',
      });

      expect(res.success).toBe(true);
      expect(postedPayloads).toHaveLength(1);
      expect(postedPayloads[0].member_id).toBe('m-101');
      expect(postedPayloads[0].deposit_type_id).toBe('dt-pokok');
      expect(postedPayloads[0].amount).toBe(10000);
      expect(postedPayloads[0].transaction_type).toBe('deposit');
      expect(postedPayloads[0].payment_method).toBe('cash');
      expect(postedPayloads[0].reference_no).toMatch(/^KS\d{4}-\d{4}$/);
      expect(postedPayloads[0].description).toBe('Pelunasan Simpanan Pokok Baru');
    });

    it('menggunakan rekening yang sudah ada jika member_deposits telah tersedia', async () => {
      const postedPayloads: any[] = [];

      vi.mocked(apiFetch).mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/deposits/types') {
          return {
            types: [{ id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok' }],
          } as any;
        }
        if (url.startsWith('/api/deposits?view=accounts&member_id=')) {
          return {
            accounts: [
              {
                id: 'md-existing-999',
                member_id: 'm-102',
                deposit_type_id: 'dt-pokok',
              },
            ],
          } as any;
        }
        if (url.startsWith('/api/registers/next')) {
          return { code: 'KS2612-0002' } as any;
        }
        if (url === '/api/deposits/transactions' && init?.method === 'POST') {
          const payload = JSON.parse(String(init.body || '{}'));
          postedPayloads.push(payload);
          return {
            success: true,
            transaction: {
              id: 'tx-2',
              ...payload,
            },
          } as any;
        }
        return {} as any;
      });

      const res = await payMemberPrincipalSavings({
        memberId: 'm-102',
        amount: 25000,
        paymentMethod: 'transfer',
      });

      expect(res.success).toBe(true);
      expect(postedPayloads).toHaveLength(1);
      expect(postedPayloads[0].member_deposit_id).toBe('md-existing-999');
      expect(postedPayloads[0].amount).toBe(25000);
      expect(postedPayloads[0].payment_method).toBe('transfer');
      expect(postedPayloads[0].description).toBe('Pelunasan Simpanan Pokok Anggota');
    });
  });
});
