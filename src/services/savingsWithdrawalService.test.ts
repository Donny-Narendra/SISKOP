import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  withdrawSavings,
  getWithdrawableSavings,
  getLockedSavings,
  resolveEffectiveUsageMode,
} from './savingsWithdrawalService';
import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('../utils/masterSyncCache', () => ({
  invalidateMasterCache: vi.fn().mockResolvedValue(undefined),
}));

describe('savingsWithdrawalService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolveEffectiveUsageMode enforces KHUSUS_BELANJA_POS over legacy can_be_withdrawn and maps non-withdrawable custom types to TIDAK_DITARIK', () => {
    expect(resolveEffectiveUsageMode({ code: 'BELANJA', can_be_withdrawn: true })).toBe(
      'KHUSUS_BELANJA_POS'
    );
    expect(
      resolveEffectiveUsageMode({
        code: 'CUSTOM_POS',
        usage_mode: 'KHUSUS_BELANJA_POS',
        can_be_withdrawn: true,
      })
    ).toBe('KHUSUS_BELANJA_POS');
    expect(resolveEffectiveUsageMode({ code: 'LEBARAN', can_be_withdrawn: true })).toBe(
      'PENCAIRAN_MASSAL'
    );
    expect(
      resolveEffectiveUsageMode({
        code: 'CUSTOM_MASS',
        usage_mode: 'PENCAIRAN_MASSAL',
        can_be_withdrawn: false,
      })
    ).toBe('TIDAK_DITARIK');
  });

  it('getWithdrawableSavings queries GET /api/deposits?view=accounts&member_id=...&realtime=1 and blocks BELANJA and TIDAK_DITARIK even if can_be_withdrawn=true', async () => {
    (apiFetch as any).mockResolvedValue({
      accounts: [
        {
          id: 'md-leb-01',
          member_id: 'mem-1',
          deposit_type_id: 'dt-leb',
          balance: 1500000,
          deposit_types: {
            id: 'dt-leb',
            code: 'LEBARAN',
            name: 'Simpanan Lebaran',
            can_be_withdrawn: true,
          },
        },
        {
          id: 'md-bel-01',
          member_id: 'mem-1',
          deposit_type_id: 'dt-bel',
          balance: 750000,
          deposit_types: {
            id: 'dt-bel',
            code: 'BELANJA',
            name: 'Simpanan Belanja',
            can_be_withdrawn: true, // legacy flag must still be blocked
          },
        },
        {
          id: 'md-custom-pos',
          member_id: 'mem-1',
          deposit_type_id: 'dt-cpos',
          balance: 300000,
          deposit_types: {
            id: 'dt-cpos',
            code: 'VOUCHER',
            name: 'Simpanan Voucher POS',
            can_be_withdrawn: true,
            usage_mode: 'KHUSUS_BELANJA_POS',
          },
        },
        {
          id: 'md-ss-01',
          member_id: 'mem-1',
          deposit_type_id: 'dt-ss',
          balance: 0,
          deposit_types: {
            id: 'dt-ss',
            code: 'SS',
            name: 'Simpanan Sukarela',
            can_be_withdrawn: true,
          },
        },
        {
          id: 'md-sw-01',
          member_id: 'mem-1',
          deposit_type_id: 'dt-sw',
          balance: 2000000,
          deposit_types: {
            id: 'dt-sw',
            code: 'SW',
            name: 'Simpanan Wajib',
            can_be_withdrawn: false,
            usage_mode: 'TIDAK_DITARIK',
          },
        },
        {
          id: 'md-wajib-legacy',
          member_id: 'mem-1',
          deposit_type_id: 'dt-wajib2',
          balance: 500000,
          deposit_types: {
            id: 'dt-wajib2',
            code: 'WAJIB',
            name: 'Simpanan Wajib II',
            can_be_withdrawn: true,
            usage_mode: 'TIDAK_DITARIK',
          },
        },
      ],
    });

    const result = await getWithdrawableSavings('mem-1');

    expect(apiFetch).toHaveBeenCalledWith(
      '/api/deposits?view=accounts&member_id=mem-1&realtime=1',
      { method: 'GET' }
    );
    expect(result).toEqual([
      {
        member_deposit_id: 'md-leb-01',
        deposit_type_id: 'dt-leb',
        deposit_name: 'Simpanan Lebaran',
        deposit_code: 'LEBARAN',
        saldo: 1500000,
      },
    ]);
  });

  it('getLockedSavings queries realtime=1 and classifies BELANJA (KHUSUS_BELANJA_POS) and TIDAK_DITARIK with Indonesian lock_reason', async () => {
    (apiFetch as any).mockResolvedValue({
      accounts: [
        { id: 'md-pokok', member_id: 'mem-1', deposit_type_id: 'dt-pokok', balance: 500000 },
        { id: 'md-belanja', member_id: 'mem-1', deposit_type_id: 'dt-belanja', balance: 250000 },
        { id: 'md-lebaran', member_id: 'mem-1', deposit_type_id: 'dt-lebaran', balance: 1200000 },
      ],
      types: [
        {
          id: 'dt-pokok',
          code: 'POKOK',
          name: 'Simpanan Pokok',
          can_be_withdrawn: false,
          usage_mode: 'TIDAK_DITARIK',
          is_active: true,
        },
        {
          id: 'dt-belanja',
          code: 'BELANJA',
          name: 'Simpanan Belanja',
          can_be_withdrawn: true,
          usage_mode: 'KHUSUS_BELANJA_POS',
          is_active: true,
        },
        {
          id: 'dt-lebaran',
          code: 'LEBARAN',
          name: 'Simpanan Lebaran',
          can_be_withdrawn: true,
          usage_mode: 'PENCAIRAN_MASSAL',
          is_active: true,
        },
      ],
    });

    const locked = await getLockedSavings('mem-1');

    expect(apiFetch).toHaveBeenCalledWith(
      '/api/deposits?view=all&member_id=mem-1&realtime=1',
      { method: 'GET' }
    );
    expect(locked).toEqual([
      {
        deposit_type_id: 'dt-pokok',
        deposit_name: 'Simpanan Pokok',
        deposit_code: 'POKOK',
        saldo: 500000,
        usage_mode: 'TIDAK_DITARIK',
        lock_reason:
          'Tidak dapat ditarik tunai secara reguler (hanya dapat dicairkan saat kliring pengunduran diri).',
      },
      {
        deposit_type_id: 'dt-belanja',
        deposit_name: 'Simpanan Belanja',
        deposit_code: 'BELANJA',
        saldo: 250000,
        usage_mode: 'KHUSUS_BELANJA_POS',
        lock_reason:
          'Khusus Belanja di Kasir POS (tidak dapat ditarik tunai reguler, kecuali saat kliring pengunduran diri).',
      },
    ]);
  });

  it('withdrawSavings posts withdrawal payload with explicit reference_no and description to /api/deposits/transactions and invalidates member_deposits cache', async () => {
    (apiFetch as any).mockResolvedValue({
      success: true,
      transaction: {
        id: 'tx-atomic-1',
        reference_no: 'KW-WD-WAWAN-01',
      },
    });

    const res = await withdrawSavings({
      member_deposit_id: 'md-leb-01',
      amount: 1500000,
      payment_method: 'transfer',
      description: 'Penarikan Simpanan Lebaran - Wawan Gunawan',
      reference_no: 'KW-WD-WAWAN-01',
      notes: 'Pencairan Simpanan Lebaran (Transfer)',
      created_by: 'user-admin-1',
      jenisSimpananLabel: 'Simpanan Lebaran',
      namaAnggota: 'Wawan Gunawan',
    });

    expect(apiFetch).toHaveBeenCalledTimes(1);
    const [url, options] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/deposits/transactions');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({
      member_deposit_id: 'md-leb-01',
      amount: 1500000,
      transaction_type: 'withdrawal',
      payment_method: 'transfer',
      reference_no: 'KW-WD-WAWAN-01',
      description: 'Penarikan Simpanan Lebaran - Wawan Gunawan',
      notes: 'Pencairan Simpanan Lebaran (Transfer)',
    });

    expect(res.id).toBe('tx-atomic-1');
    expect(res.reference_no).toBe('KW-WD-WAWAN-01');
    expect(invalidateMasterCache).toHaveBeenCalledWith('member_deposits');
  });

  it('withdrawSavings formats individual Lebaran cash flow description and generates KS reference_no when omitted', async () => {
    (apiFetch as any).mockImplementation(async (_url: string, opts: RequestInit) => {
      const parsed = JSON.parse(String(opts.body));
      return {
        success: true,
        transaction: {
          id: 'tx-leb-auto',
          reference_no: parsed.reference_no,
        },
      };
    });

    const res = await withdrawSavings({
      member_deposit_id: 'md-leb-01',
      amount: 1500000,
      payment_method: 'transfer',
      jenisSimpananLabel: 'Simpanan Hari Raya (Lebaran)',
      depositTypeCode: 'LEBARAN',
      nrpAnggota: '88010001',
      namaAnggota: 'Wawan Gunawan',
    });

    const [, options] = (apiFetch as any).mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body.transaction_type).toBe('withdrawal');
    expect(body.reference_no).toMatch(/^KS-\d{8}$/);
    expect(body.description).toBe(
      'Pencairan Simpanan Hari Raya (Lebaran) (Personal) — 88010001 - Wawan Gunawan (Rp 1.500.000)'
    );
    expect(body.notes).toBe('Pencairan simpanan anggota');
    expect(res.id).toBe('tx-leb-auto');
    expect(res.reference_no).toBe(body.reference_no);
  });

  it('withdrawSavings formats individual non-Lebaran description correctly', async () => {
    (apiFetch as any).mockResolvedValue({
      success: true,
      transaction: { id: 'tx-wajib-1', reference_no: 'KS-99990001' },
    });

    await withdrawSavings({
      member_deposit_id: 'md-wajib-01',
      amount: 500000,
      payment_method: 'tunai',
      reference_no: 'KS-99990001',
      jenisSimpananLabel: 'Simpanan Wajib',
      depositTypeCode: 'SW',
      namaAnggota: 'Budi Santoso',
      nrpAnggota: '88010001',
    });

    const [, options] = (apiFetch as any).mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body.description).toBe(
      'Pencairan Simpanan Wajib — 88010001 - Budi Santoso (Rp 500.000)'
    );
    expect(body.transaction_type).toBe('withdrawal');
    expect(body.payment_method).toBe('tunai');
  });

  it('withdrawSavings throws insufficient balance error when backend rejects withdrawal', async () => {
    (apiFetch as any).mockRejectedValue(
      new Error('Saldo tidak mencukupi untuk penarikan')
    );

    await expect(
      withdrawSavings({
        member_deposit_id: 'md-leb-01',
        amount: 1000000,
        payment_method: 'tunai',
        description: 'Tarik simpanan',
      })
    ).rejects.toThrow('Saldo tidak mencukupi untuk penarikan');

    expect(apiFetch).toHaveBeenCalledWith(
      '/api/deposits/transactions',
      expect.objectContaining({ method: 'POST' })
    );
    expect(invalidateMasterCache).not.toHaveBeenCalled();
  });

  it('excludes CLOSED/terminated PENCAIRAN_MASSAL accounts from getWithdrawableSavings and resolves fallback deposit_types in getLockedSavings', async () => {
    (apiFetch as any).mockResolvedValueOnce({
      accounts: [
        {
          id: 'md-leb-closed',
          member_id: 'mem-2',
          deposit_type_id: 'dt-leb',
          balance: 500000,
          status: 'CLOSED',
          deposit_types: {
            id: 'dt-leb',
            code: 'LEBARAN',
            name: 'Simpanan Lebaran',
            can_be_withdrawn: true,
            usage_mode: 'PENCAIRAN_MASSAL',
          },
        },
        {
          id: 'md-leb-terminated',
          member_id: 'mem-2',
          deposit_type_id: 'dt-leb2',
          balance: 250000,
          is_terminated: true,
          deposit_types: {
            id: 'dt-leb2',
            code: 'LEBARAN_2',
            name: 'Simpanan Lebaran II',
            can_be_withdrawn: true,
            usage_mode: 'PENCAIRAN_MASSAL',
          },
        },
        {
          id: 'md-ss-active',
          member_id: 'mem-2',
          deposit_type_id: 'dt-ss',
          balance: 300000,
          status: 'ACTIVE',
          deposit_types: {
            id: 'dt-ss',
            code: 'SUKARELA',
            name: 'Simpanan Sukarela',
            can_be_withdrawn: true,
            usage_mode: 'PENCAIRAN_MASSAL',
          },
        },
      ],
    });

    const withdrawable = await getWithdrawableSavings('mem-2');
    expect(withdrawable).toEqual([
      {
        member_deposit_id: 'md-ss-active',
        deposit_type_id: 'dt-ss',
        deposit_name: 'Simpanan Sukarela',
        deposit_code: 'SUKARELA',
        saldo: 300000,
      },
    ]);

    (apiFetch as any).mockResolvedValueOnce({
      accounts: [
        {
          id: 'md-bel-zero',
          member_id: 'mem-2',
          deposit_type_id: 'dt-bel',
          balance: 0,
          deposit_types: {
            id: 'dt-bel',
            code: 'BELANJA',
            name: 'Simpanan Belanja',
            can_be_withdrawn: true,
            is_active: true,
          },
        },
        {
          id: 'md-inactive',
          member_id: 'mem-2',
          deposit_type_id: 'dt-old',
          balance: 100000,
          deposit_types: {
            id: 'dt-old',
            code: 'OLD',
            name: 'Produk Lama',
            can_be_withdrawn: false,
            is_active: false,
          },
        },
      ],
    });

    const locked = await getLockedSavings('mem-2');
    expect(locked).toEqual([
      {
        deposit_type_id: 'dt-bel',
        deposit_name: 'Simpanan Belanja',
        deposit_code: 'BELANJA',
        saldo: 0,
        usage_mode: 'KHUSUS_BELANJA_POS',
        lock_reason:
          'Khusus Belanja di Kasir POS (tidak dapat ditarik tunai reguler, kecuali saat kliring pengunduran diri).',
      },
    ]);
  });
});
