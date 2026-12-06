import { describe, it, expect, vi, beforeEach } from 'vitest';
import { withdrawSavings, getWithdrawableSavings } from './savingsWithdrawalService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('savingsWithdrawalService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getWithdrawableSavings queries GET /api/deposits?view=accounts and filters withdrawable accounts with positive balance', async () => {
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
          },
        },
      ],
    });

    const result = await getWithdrawableSavings('mem-1');

    expect(apiFetch).toHaveBeenCalledWith(
      '/api/deposits?view=accounts&member_id=mem-1',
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

  it('withdrawSavings posts withdrawal payload with explicit reference_no and description to /api/deposits/transactions', async () => {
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
  });
});
