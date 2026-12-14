import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../lib/apiClient';
import * as masterSyncCache from '../../utils/masterSyncCache';
import {
  Anggota,
  getSyncedActiveMembers,
  getSyncedSetoranEligibleMembers,
  isActiveSyncedMember,
} from '../memberService';
import {
  calculateMemberCumulativeBills,
  processMemberPayment,
} from '../setoranService';

vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);

describe('Phase 119.13 - Active Member Filter & RESIGNED_DEBT Setoran SISA_KLIRING Rules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('isActiveSyncedMember returns false for RESIGNED_DEBT, RESIGNED, SUSPENDED, BLOCKED, and true for ACTIVE', () => {
    expect(isActiveSyncedMember({ status: 'aktif', membership_status: 'ACTIVE' })).toBe(true);
    expect(isActiveSyncedMember({ status: 'nonaktif', membership_status: 'RESIGNED_DEBT' })).toBe(false);
    expect(isActiveSyncedMember({ status: 'aktif', membership_status: 'RESIGNED_DEBT' })).toBe(false);
    expect(isActiveSyncedMember({ status: 'nonaktif', membership_status: 'RESIGNED' })).toBe(false);
    expect(isActiveSyncedMember({ status: 'nonaktif', membership_status: 'SUSPENDED' })).toBe(false);
    expect(isActiveSyncedMember({ status: 'nonaktif', membership_status: 'BLOCKED' })).toBe(false);
    expect(isActiveSyncedMember({ status: 'nonaktif', membership_status: 'ACTIVE' })).toBe(false);
  });

  it('getSyncedActiveMembers excludes RESIGNED_DEBT while getSyncedSetoranEligibleMembers includes ACTIVE + RESIGNED_DEBT and excludes RESIGNED & SUSPENDED', async () => {
    const sampleMembers: Anggota[] = [
      { id: 'm-active', nrp: '100001', nama: 'Anggota Aktif', status: 'aktif', membership_status: 'ACTIVE' },
      { id: 'm-debt', nrp: '100002', nama: 'Eks Anggota Sisa Kliring', status: 'nonaktif', membership_status: 'RESIGNED_DEBT' },
      { id: 'm-resigned', nrp: '100003', nama: 'Eks Anggota Lunas', status: 'nonaktif', membership_status: 'RESIGNED' },
      { id: 'm-suspended', nrp: '100004', nama: 'Anggota Beku', status: 'nonaktif', membership_status: 'SUSPENDED' },
      { id: 'm-blocked', nrp: '100005', nama: 'Anggota Diblokir', status: 'nonaktif', membership_status: 'BLOCKED' },
    ];

    vi.spyOn(masterSyncCache, 'loadSyncedMasterData').mockImplementation(async (params: any) => {
      const data = await params.fetcher();
      return {
        data,
        version: 1,
        source: 'network',
        syncedAt: '2026-12-14T10:00:00Z',
      };
    });

    mockedApiFetch.mockResolvedValue({ members: sampleMembers });

    const activeMembers = await getSyncedActiveMembers({ forceRefresh: true });
    expect(activeMembers.map((m) => m.id)).toEqual(['m-active']);

    const setoranEligibleMembers = await getSyncedSetoranEligibleMembers({ forceRefresh: true });
    expect(setoranEligibleMembers.map((m) => m.id)).toEqual(['m-active', 'm-debt']);
  });

  it('calculateMemberCumulativeBills for RESIGNED_DEBT returns ONLY SISA_KLIRING items (zero Simpanan, zero Scheduled Loans, zero BON_TOKO/DANA_TALANGAN)', async () => {
    mockedApiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/flexible-credits')) {
        return {
          credits: [
            {
              id: 'fc-kliring-1',
              member_id: 'm-debt',
              credit_type: 'SISA_KLIRING',
              opened_date: '2026-11-15',
              last_addition_date: '2026-11-15',
              due_date: '2026-12-31',
              total_principal_accumulated: 750000,
              total_paid: 250000,
              remaining_balance: 500000,
              addition_count: 1,
              installment_count: 1,
              status: 'ACTIVE',
              installments: [],
            },
            {
              id: 'fc-bon-1',
              member_id: 'm-debt',
              credit_type: 'BON_TOKO',
              opened_date: '2026-10-01',
              last_addition_date: '2026-10-01',
              due_date: '2026-11-01',
              total_principal_accumulated: 100000,
              total_paid: 0,
              remaining_balance: 100000,
              addition_count: 1,
              installment_count: 0,
              status: 'ACTIVE',
              installments: [],
            },
            {
              id: 'fc-dana-1',
              member_id: 'm-debt',
              credit_type: 'DANA_TALANGAN',
              opened_date: '2026-10-05',
              last_addition_date: '2026-10-05',
              due_date: '2026-10-20',
              total_principal_accumulated: 200000,
              total_paid: 0,
              remaining_balance: 200000,
              addition_count: 1,
              installment_count: 0,
              status: 'ACTIVE',
              installments: [],
            },
          ],
        };
      }
      throw new Error(`Unexpected endpoint call for RESIGNED_DEBT: ${path}`);
    });

    const summary = await calculateMemberCumulativeBills(
      {
        id: 'm-debt',
        nama: 'Eks Anggota Sisa Kliring',
        nrp: '100002',
        status: 'nonaktif',
        membership_status: 'RESIGNED_DEBT',
      },
      2026,
      12
    );

    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({
      id: 'fc:fc-kliring-1',
      category: 'flexible_credit',
      code: 'SISA_KLIRING',
      creditType: 'SISA_KLIRING',
      totalDue: 500000,
    });
    expect(summary.totalTagihan).toBe(500000);
    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
    expect(mockedApiFetch).toHaveBeenCalledWith(
      '/api/flexible-credits?member_id=m-debt&realtime=1',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('processMemberPayment invalidates both flexible_credits and anggota caches when SISA_KLIRING is paid off', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache').mockResolvedValue();

    mockedApiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/registers/next')) {
        return { code: 'KS-261214-001' };
      }
      if (path === '/api/flexible-credits/fc-kliring-1/installments') {
        return {
          installmentNumber: 2,
          credit: {
            id: 'fc-kliring-1',
            member_id: 'm-debt',
            credit_type: 'SISA_KLIRING',
            total_principal_accumulated: 750000,
            total_paid: 750000,
            remaining_balance: 0,
            status: 'PAID',
          },
        };
      }
      if (path === '/api/settings/koperasi-profile') {
        return {
          profile: {
            nama_koperasi: 'PRIMKOPPOL TEST',
            alamat: 'Jl. Test',
            telepon: '0812345',
          },
        };
      }
      return {};
    });

    const receipt = await processMemberPayment({
      member: {
        id: 'm-debt',
        nama: 'Eks Anggota Sisa Kliring',
        nrp: '100002',
      },
      items: [
        {
          item: {
            id: 'fc:fc-kliring-1',
            category: 'flexible_credit',
            code: 'SISA_KLIRING',
            name: 'Sisa Kliring Anggota',
            flexibleCreditId: 'fc-kliring-1',
            creditType: 'SISA_KLIRING',
            totalDue: 500000,
            arrearsAmount: 0,
            currentMonthAmount: 500000,
            unpaidMonths: [],
            canPayPartial: true,
          },
          payAmount: 500000,
        },
      ],
      paymentMethod: 'tunai',
      cashierId: 'cashier-1',
      cashierName: 'Kasir Uji',
      selectedYear: 2026,
      selectedMonth: 12,
    });

    expect(receipt.totalPaid).toBe(500000);
    expect(receipt.lines[0]).toMatchObject({
      code: 'SISA_KLIRING',
      remainingAfter: 0,
    });
    expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    expect(invalidateSpy).toHaveBeenCalledWith('anggota');
  });
});
