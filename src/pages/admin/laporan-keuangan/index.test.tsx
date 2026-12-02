import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import LaporanKeuangan, {
  KategoriBadge,
  getCashFlowReport,
  getShuEstimation,
  extractReceiptPeriodNumber,
  getHighlightedShuRowIds,
  getHighlightedCashFlowRowIds,
  buildCashFlowCategoryOptions,
  buildCashFlowCounterpartOptions,
  computeCounterpartAccountTotals,
  filterCashFlowTransactions,
  sortCashFlowTransactionsByDate,
  extractPeriodSortKey,
  formatTimeHhMmSs,
  buildCashFlowExportSheetRows,
  getNormalizedCategoryLabel,
  buildStartDateBoundaryIso,
  formatDateDdMmYyyy,
  resolveJumpPage,
  computeOpeningBalanceFromRows,
  filterShuRowsBySource,
  resolvePriorMonthlyClosingPeriod,
  fetchApprovedMonthlyClosingForPriorMonth,
  computeMemberSavingsLiabilityAsOf,
  computeInventoryAssetSummary,
  computeCompactBalanceSummary,
  resolveCounterpartAccount,
  getJournalCounterpartInfo,
  type CashFlowTransaction,
  type ShuReferenceRow,
} from './index';
import LaporanKeuanganReexport from '../LaporanKeuangan';
import * as cashFlowService from '../../../services/cashFlowService';
import { supabase } from '../../../lib/supabaseClient';

// Mock AdminLayout
vi.mock('../../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

// Mock FeedbackContext
vi.mock('../../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

// Mock Supabase
vi.mock('../../../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        gte: vi.fn().mockReturnValue({
          lte: vi.fn().mockReturnValue({
            order: vi.fn().mockResolvedValue({ data: [], error: null }),
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          }),
        }),
      }),
    }),
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: 'admin-test-user-id' } },
      }),
    },
    rpc: vi.fn().mockResolvedValue({
      data: {
        success: true,
        message: 'Seluruh transaksi kas keuangan berhasil di-reset.',
      },
      error: null,
    }),
  },
}));

describe('LaporanKeuangan Page Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('re-exports default component from src/pages/admin/LaporanKeuangan.tsx', () => {
    expect(LaporanKeuanganReexport).toBeDefined();
    expect(LaporanKeuanganReexport).toBe(LaporanKeuangan);
  });

  it('renders action toolbar without "Reset Transaksi Kas" button or reset modal', () => {
    const html = renderToStaticMarkup(<LaporanKeuangan />);

    expect(html).toContain('Terapkan');
    expect(html).toContain('Export Excel');
    expect(html).toContain('Download PDF');
    expect(html).not.toContain('Reset Transaksi Kas');
    expect(html).not.toContain('history_toggle_off');
    expect(html).not.toContain('Reset Transaksi Kas Keuangan');
    expect(html).not.toContain('RESET KAS KEUANGAN');
  });

  it('renders pagination controls (10/25/50/100 rows, First/Prev, jump input, Next/Last) for Mutasi Arus Kas Terperinci', () => {
    const html = renderToStaticMarkup(<LaporanKeuangan />);

    expect(html).toContain('Mutasi Arus Kas Terperinci');
    expect(html).toContain('Menampilkan');
    expect(html).toContain('10 / halaman');
    expect(html).toContain('25 / halaman');
    expect(html).toContain('50 / halaman');
    expect(html).toContain('100 / halaman');
    expect(html).toContain('title="Halaman Pertama"');
    expect(html).toContain('Prev');
    expect(html).toContain('Halaman');
    expect(html).toContain('aria-label="Nomor halaman tujuan"');
    expect(html).toContain('type="number"');
    expect(html).toContain('value="1"');
    expect(html).toContain('/ 1');
    expect(html).toContain('Next');
    expect(html).toContain('title="Halaman Terakhir"');
  });

  it('resolveJumpPage clamps out-of-range numbers and falls back on invalid input', () => {
    expect(resolveJumpPage('150', 46, 210)).toBe(150);
    expect(resolveJumpPage(' 25 ', 46, 210)).toBe(25);
    expect(resolveJumpPage('999', 46, 210)).toBe(210);
    expect(resolveJumpPage('0', 46, 210)).toBe(1);
    expect(resolveJumpPage('-5', 46, 210)).toBe(1);
    expect(resolveJumpPage('', 46, 210)).toBe(46);
    expect(resolveJumpPage('abc', 46, 210)).toBe(46);
  });

  it('renders SALDO_AWAL_SIMPANAN category badge cleanly as "Saldo Awal Simpanan (Cut-Off)" with indigo styling', () => {
    const html = renderToStaticMarkup(<KategoriBadge kategori="SALDO_AWAL_SIMPANAN" />);

    expect(html).toContain('Saldo Awal Simpanan (Cut-Off)');
    expect(html).toContain('bg-indigo-50');
    expect(html).toContain('text-indigo-700');
    expect(html).toContain('border-indigo-200');
  });

  it('getCashFlowReport syncs opening savings and maps SALDO_AWAL_SIMPANAN to inflowTotal with default description', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 'tx-open-1',
                  member_deposit_id: 'md-1',
                  transaction_type: 'deposit',
                  amount: 1250000,
                  for_year: 2026,
                  for_month: 2,
                  description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
                  created_at: '2026-03-01T00:00:00.000Z',
                },
              ],
              error: null,
            }),
          };
        }
        if (table === 'member_deposits') {
          return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        }
        if (table === 'cash_flow') {
          const cfRows = [
            {
              id: 'cf-open-1111',
              created_at: '2026-03-01T00:00:00.000Z',
              category: 'SALDO_AWAL_SIMPANAN',
              direction: 'in',
              amount: 1250000,
              reference_id: 'ref-opening-01',
            },
          ];
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({ data: cfRows, error: null }),
                };
              }
              return {
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: cfRows, error: null }),
                  }),
                }),
              };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-01-01', '2026-03-18', 'all');
      expect(report.inflowTotal).toBe(1250000);
      expect(report.outflowTotal).toBe(0);
      expect(report.netCashflow).toBe(1250000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'SALDO_AWAL_SIMPANAN',
        kas_masuk: 1250000,
        deskripsi: 'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)',
        reference_id: 'ref-opening-01',
        direction: 'in',
        created_at: '2026-03-01T00:00:00.000Z',
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getShuEstimation excludes SALDO_AWAL_SIMPANAN and deposit_transactions so SHU remains Rp 0 when sales are empty', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    const queriedTables: string[] = [];
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        queriedTables.push(table);
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({
                      // Simulasikan apabila backend/mock mengembalikan baris SALDO_AWAL_SIMPANAN bersama hasil
                      data: [
                        { amount: 50000000, category: 'SALDO_AWAL_SIMPANAN', direction: 'in' },
                        { amount: 2500000, category: 'SETORAN_ANGGOTA', direction: 'in' },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-01-01', '2026-11-19');

      expect(queriedTables).not.toContain('deposit_transactions');
      expect(shu).toEqual({
        grossSales: 0,
        cogs: 0,
        grossProfit: 0,
        goodsFinancingMargin: 0,
        opex: 0,
        estimatedShu: 0,
        marginPercentage: 0,
        marginPerKategori: [],
        shuReferenceRows: [],
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('renders CashFlowReferenceModal when initialSelectedCashFlowRef is provided', () => {
    const html = renderToStaticMarkup(
      <LaporanKeuangan
        initialSelectedCashFlowRef={{
          id: 'b27310a3-0000-0000-0000-000000000001',
          tanggal: '1/3/2026',
          referensi: 'CF-B27310A3',
          deskripsi: 'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)',
          kategori: 'SALDO_AWAL_SIMPANAN',
          unit_usaha: 'Umum',
          kas_masuk: 26840000,
          kas_keluar: 0,
          saldo_berjalan: 26840000,
          reference_id: null,
          direction: 'in',
          created_at: '2026-03-01T00:00:00.000Z',
        }}
      />
    );

    expect(html).toContain('Bukti Jurnal &amp; Buku Pembantu Referensi');
    expect(html).toContain('CF-B27310A3');
  });

  it('renders PENARIKAN_SIMPANAN and Penarikan Simpanan badges cleanly with rose styling', () => {
    const htmlUpper = renderToStaticMarkup(<KategoriBadge kategori="PENARIKAN_SIMPANAN" />);
    const htmlTitle = renderToStaticMarkup(<KategoriBadge kategori="Penarikan Simpanan" />);

    expect(htmlUpper).toContain('Penarikan Simpanan');
    expect(htmlUpper).toContain('bg-rose-50');
    expect(htmlUpper).toContain('text-rose-800');
    expect(htmlTitle).toContain('Penarikan Simpanan');
    expect(htmlTitle).toContain('bg-rose-50');
  });

  it('getCashFlowReport dynamically enriches legacy dash/null descriptions for withdrawal rows', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'cash_flow') {
          const cfRows = [
            {
              id: 'cf-wd-ind-1',
              created_at: '2026-03-10T09:00:00.000Z',
              category: 'penarikan_simpanan',
              direction: 'out',
              amount: 500000,
              description: '-',
              reference_id: 'tx-wd-1',
            },
            {
              id: 'cf-wd-bulk-1',
              created_at: '2026-03-20T10:00:00.000Z',
              category: 'penarikan_simpanan',
              direction: 'out',
              amount: 12000000,
              description: null,
              reference_id: 'cycle-thr-1',
            },
          ];
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                };
              }
              return {
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: cfRows, error: null }),
                  }),
                }),
              };
            }),
          };
        }
        if (table === 'lebaran_disbursement_cycles') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'cycle-thr-1',
                    cycle_name: 'THR Idul Fitri 2026',
                    total_members: 10,
                    total_amount: 12000000,
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockImplementation(() => ({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'tx-wd-1',
                    member_deposit_id: 'md-1',
                    transaction_type: 'withdrawal',
                    amount: 500000,
                    description: 'Penarikan Simpanan Wajib',
                    created_at: '2026-03-10T09:00:00.000Z',
                  },
                ],
                error: null,
              }),
            })),
          };
        }
        if (table === 'member_deposits') {
          return {
            select: vi.fn().mockImplementation(() => ({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'md-1', member_id: 'mem-1', deposit_type_id: 'dt-wajib' }],
                error: null,
              }),
            })),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'mem-1', nrp: '88010001', nama: 'Budi Santoso' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'deposit_types') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'dt-wajib', code: 'SW', name: 'Simpanan Wajib' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-03-01', '2026-03-31', 'all');
      expect(report.outflowTotal).toBe(12500000);
      expect(report.transactions).toHaveLength(2);
      expect(report.transactions[0].deskripsi).toBe(
        'Pencairan Simpanan Wajib — 88010001 - Budi Santoso (Rp 500.000)'
      );
      expect(report.transactions[1].deskripsi).toBe(
        'Pencairan Massal Simpanan Lebaran (THR Idul Fitri 2026) — 10 Anggota (Rp 12.000.000)'
      );
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getCashFlowReport consolidates split bulk Lebaran rows before loading cash_flow so 4 split rows appear as 1 aggregated CF-... row of Rp 10.800.000', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows: any[] = [
        {
          id: 'cf-nov-1111',
          created_at: '2026-11-19T02:00:00.000Z',
          category: 'penarikan_simpanan',
          direction: 'out',
          amount: 2400000,
          description: null,
          reference_id: 'tx-nov-1',
        },
        {
          id: 'cf-nov-2222',
          created_at: '2026-11-19T02:00:01.000Z',
          category: 'penarikan_simpanan',
          direction: 'out',
          amount: 2400000,
          description: null,
          reference_id: 'tx-nov-2',
        },
        {
          id: 'cf-nov-3333',
          created_at: '2026-11-19T02:00:02.000Z',
          category: 'penarikan_simpanan',
          direction: 'out',
          amount: 2400000,
          description: null,
          reference_id: 'tx-nov-3',
        },
        {
          id: 'cf-nov-4444',
          created_at: '2026-11-19T02:00:03.000Z',
          category: 'penarikan_simpanan',
          direction: 'out',
          amount: 3600000,
          description: null,
          reference_id: 'tx-nov-4',
        },
      ];

      const cycleRow = {
        id: 'cycle-nov-2026',
        cycle_name: 'Pencairan THR Idul Fitri 2026',
        disbursement_date: '2026-11-19',
        source_type: 'MASSAL',
        total_members: 4,
        total_amount: 10800000,
        status: 'COMPLETED',
      };

      const txRows = [
        { id: 'tx-nov-1', transaction_type: 'withdrawal', amount: 2400000, description: 'Pencairan Massal Simpanan Lebaran - Pencairan THR Idul Fitri 2026', reference_no: 'KW-THR-2026-01', transaction_date: '2026-11-19' },
        { id: 'tx-nov-2', transaction_type: 'withdrawal', amount: 2400000, description: 'Pencairan Massal Simpanan Lebaran - Pencairan THR Idul Fitri 2026', reference_no: 'KW-THR-2026-02', transaction_date: '2026-11-19' },
        { id: 'tx-nov-3', transaction_type: 'withdrawal', amount: 2400000, description: 'Pencairan Massal Simpanan Lebaran - Pencairan THR Idul Fitri 2026', reference_no: 'KW-THR-2026-03', transaction_date: '2026-11-19' },
        { id: 'tx-nov-4', transaction_type: 'withdrawal', amount: 3600000, description: 'Pencairan Massal Simpanan Lebaran - Pencairan THR Idul Fitri 2026', reference_no: 'KW-THR-2026-04', transaction_date: '2026-11-19' },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockImplementation(() => ({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              in: vi.fn(async (_col: string, ids: string[]) => ({
                data: txRows.filter((tx) => ids.includes(tx.id)),
                error: null,
              })),
            })),
          };
        }
        if (table === 'member_deposits') {
          return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        }
        if (table === 'lebaran_disbursement_cycles') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [cycleRow], error: null }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                };
              }
              return {
                range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                  data: cfRows.slice(from, to + 1),
                  error: null,
                })),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockImplementation(async () => ({
                      data: [...cfRows],
                      error: null,
                    })),
                  }),
                }),
              };
            }),
            update: vi.fn((payload: any) => ({
              eq: vi.fn(async (_col: string, id: string) => {
                const idx = cfRows.findIndex((r) => r.id === id);
                if (idx >= 0) cfRows[idx] = { ...cfRows[idx], ...payload };
                return { data: null, error: null };
              }),
            })),
            delete: vi.fn(() => ({
              in: vi.fn(async (_col: string, ids: string[]) => {
                for (const id of ids) {
                  const idx = cfRows.findIndex((r) => r.id === id);
                  if (idx >= 0) cfRows.splice(idx, 1);
                }
                return { data: null, error: null };
              }),
            })),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.outflowTotal).toBe(10800000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        referensi: 'CF-CF-NOV-1',
        kas_keluar: 10800000,
        reference_id: 'cycle-nov-2026',
        deskripsi:
          'Pencairan Massal Simpanan Lebaran (Pencairan THR Idul Fitri 2026) — 4 Anggota (Rp 10.800.000)',
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('renders Setoran Simpanan badge cleanly with emerald styling', () => {
    const html = renderToStaticMarkup(<KategoriBadge kategori="Setoran Simpanan" />);

    expect(html).toContain('Setoran Simpanan');
    expect(html).toContain('bg-emerald-50');
    expect(html).toContain('text-emerald-700');
    expect(html).toContain('border-emerald-200');
  });

  it('getCashFlowReport calls syncMatrixDepositsToCashFlow so checked matrix deposits like KW-2026/03/00050543 appear in Mutasi Arus Kas and inflowTotal', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows: any[] = [];
      const depositTxs = [
        {
          id: 'tx-bagus-mar26',
          member_deposit_id: 'md-bagus',
          transaction_type: 'deposit',
          amount: 200000,
          for_month: 3,
          for_year: 2026,
          description: 'Setoran Matriks WAJIB Mar 2026',
          reference_no: 'KW-2026/03/00050543',
          payment_method: 'tunai',
          created_at: '2026-11-19T08:30:00.000Z',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'system_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: { key: 'initial_savings_effective_date', value: '2026-03-01' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockImplementation(() => ({
              range: vi.fn().mockResolvedValue({ data: depositTxs, error: null }),
            })),
          };
        }
        if (table === 'member_deposits') {
          return {
            select: vi.fn().mockImplementation(() => ({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'md-bagus', member_id: 'm-bagus', deposit_type_id: 'dt-wajib' }],
                error: null,
              }),
            })),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'm-bagus', nrp: '00050543', nama: 'BAGUS BUDI PRASETYO' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'deposit_types') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'lebaran_disbursement_cycles') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                };
              }
              return {
                range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                  data: cfRows.slice(from, to + 1),
                  error: null,
                })),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockImplementation(async () => ({
                      data: [...cfRows],
                      error: null,
                    })),
                  }),
                }),
              };
            }),
            insert: vi.fn().mockImplementation(async (rows: any[]) => {
              const items = Array.isArray(rows) ? rows : [rows];
              for (const r of items) {
                cfRows.push({ id: `cf-bagus-${cfRows.length + 1}`, ...r });
              }
              return { data: items, error: null };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.inflowTotal).toBe(200000);
      expect(report.outflowTotal).toBe(0);
      expect(report.netCashflow).toBe(200000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'Setoran Simpanan',
        kas_masuk: 200000,
        reference_id: 'tx-bagus-mar26',
        deskripsi:
          'Setoran Simpanan Wajib [Mar 2026] — 00050543 - BAGUS BUDI PRASETYO (KW-2026/03/00050543)',
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('renders 5-column KPI grid with SISA PIUTANG PINJAMAN and SISA PIUTANG BON TOKO (POTONG GAJI) cards', () => {
    const html = renderToStaticMarkup(
      <LaporanKeuangan
        initialStoreCreditSummary={{
          totalOutstandingReceivable: 100000,
          activeDebtorsCount: 1,
          totalCreditSales: 250000,
          totalRepaid: 150000,
        }}
      />
    );

    expect(html).toContain('xl:grid-cols-5');
    expect(html).toContain('Saldo Kas Bersih Brankas');
    expect(html).toContain('SISA PIUTANG PINJAMAN');
    expect(html).toContain('SISA PIUTANG BON TOKO (POTONG GAJI)');
    expect(html).toContain('100.000');
    expect(html).toContain('1 anggota berutang aktif');
    expect(html).toContain('Lihat Buku Bon');
    expect(html).toContain('/admin/buku-besar-bon-toko');
  });

  it('renders PELUNASAN_BON_TOKO badge cleanly with emerald styling and syncs store credit payments in getCashFlowReport', async () => {
    const badgeHtml = renderToStaticMarkup(<KategoriBadge kategori="PELUNASAN_BON_TOKO" />);
    expect(badgeHtml).toContain('Pelunasan Bon Toko');
    expect(badgeHtml).toContain('bg-emerald-50');
    expect(badgeHtml).toContain('text-emerald-700');
    expect(badgeHtml).toContain('border-emerald-200');

    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows: any[] = [];
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'scp-sync-1',
                    sale_id: 'sale-sync-1',
                    amount: 100000,
                    payment_date: '2026-11-19',
                    receipt_number: 'BYR-SYNC-01',
                    notes: '[Potong Gaji] Pelunasan',
                    created_at: '2026-11-19T09:00:00.000Z',
                  },
                ],
                error: null,
              }),
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'scp-sync-1',
                    sale_id: 'sale-sync-1',
                    amount: 100000,
                    payment_date: '2026-11-19',
                    receipt_number: 'BYR-SYNC-01',
                    notes: '[Potong Gaji] Pelunasan',
                    created_at: '2026-11-19T09:00:00.000Z',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'sale-sync-1', member_id: 'm-1', paid_credit: 100000 }],
                error: null,
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'm-1', nrp: '88010001', nama: 'Budi Santoso' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'deposit_transactions' || table === 'member_deposits' || table === 'lebaran_disbursement_cycles') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === 'reference_id') {
                return { in: vi.fn().mockResolvedValue({ data: [], error: null }) };
              }
              if (cols === '*') {
                return { eq: vi.fn().mockResolvedValue({ data: [], error: null }) };
              }
              return {
                eq: vi.fn().mockReturnValue({
                  maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
                }),
                range: vi.fn().mockResolvedValue({ data: cfRows, error: null }),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockImplementation(async () => ({ data: [...cfRows], error: null })),
                  }),
                }),
              };
            }),
            insert: vi.fn().mockImplementation(async (payload: any) => {
              const items = Array.isArray(payload) ? payload : [payload];
              for (const item of items) {
                cfRows.push({ id: `cf-bon-${cfRows.length + 1}`, ...item });
              }
              return { data: items, error: null };
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.inflowTotal).toBe(100000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'PELUNASAN_BON_TOKO',
        kas_masuk: 100000,
        reference_id: 'scp-sync-1',
        deskripsi:
          'Pelunasan Bon Toko (Potong Gaji • BYR-SYNC-01) — 88010001 - Budi Santoso | Piutang -Rp 100.000 (Sisa Piutang: Rp 0)',
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getShuEstimation recognizes ONLY margin_portion from goods financing repayments and excludes principal', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'loan_repayments') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockResolvedValue({
                  data: [
                    // 1x angsuran pembiayaan barang Rp 460.000 (Pokok Rp 400.000 + Margin Rp 60.000)
                    {
                      id: 'rep-brg-1',
                      loan_id: 'loan-brg-1',
                      schedule_id: 'sch-brg-1',
                      amount_paid: 460000,
                      principal_portion: 400000,
                      margin_portion: 60000,
                      payment_date: '2026-11-19T09:00:00.000Z',
                      payment_method: 'POTONG_GAJI',
                    },
                    // 1x angsuran pinjaman tunai 0% bunga Rp 500.000 (Margin Rp 0)
                    {
                      id: 'rep-cash-1',
                      loan_id: 'loan-cash-1',
                      schedule_id: 'sch-cash-1',
                      amount_paid: 500000,
                      principal_portion: 500000,
                      margin_portion: 0,
                      payment_date: '2026-11-19T10:00:00.000Z',
                      payment_method: 'POTONG_GAJI',
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(shu.goodsFinancingMargin).toBe(60000);
      expect(shu.estimatedShu).toBe(60000);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('renders Pendapatan Margin Pembiayaan Barang card on Estimasi SHU tab and pembiayaan_barang badge', () => {
    const badgeHtml = renderToStaticMarkup(<KategoriBadge kategori="pembiayaan_barang" />);
    expect(badgeHtml).toContain('Pembiayaan Barang');
    expect(badgeHtml).toContain('bg-teal-50');

    const html = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="shu"
        initialShuData={{
          grossSales: 1000000,
          cogs: 700000,
          grossProfit: 300000,
          goodsFinancingMargin: 60000,
          opex: 50000,
          estimatedShu: 310000,
          marginPercentage: 29.2,
          marginPerKategori: [],
        }}
      />
    );

    expect(html).toContain('Pendapatan Margin Pembiayaan Barang');
    expect(html).toContain('60.000');
    expect(html).toContain('310.000');
  });

  it('getShuEstimation aggregates POS sales by reference number with payment classification, member lookup, DESC order, and line items', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const mockSales = [
        // Deliberately out of chronological order to verify JS DESC sorting
        {
          id: 'sale-3',
          sale_number: 'INV-1795063690932',
          member_id: 'mem-1',
          subtotal: 120000,
          discount: 0,
          total_amount: 120000,
          paid_cash: 0,
          paid_deposit: 0,
          paid_credit: 120000,
          payment_scheme: 'store_credit',
          created_at: '2026-11-19T10:00:00.000Z',
        },
        {
          id: 'sale-1',
          sale_number: 'INV-1795079184845',
          member_id: 'mem-1',
          subtotal: 150000,
          discount: 0,
          total_amount: 150000,
          paid_cash: 150000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          created_at: '2026-11-19T14:00:00.000Z',
        },
        {
          id: 'sale-4',
          sale_number: 'INV-1795050000999',
          member_id: null,
          subtotal: 80000,
          discount: 0,
          total_amount: 80000,
          paid_cash: 30000,
          paid_deposit: 50000,
          paid_credit: 0,
          payment_scheme: 'split',
          created_at: '2026-11-19T08:00:00.000Z',
        },
        {
          id: 'sale-2',
          sale_number: 'INV-1795078441001',
          member_id: 'mem-2',
          subtotal: 100000,
          discount: 0,
          total_amount: 100000,
          paid_cash: 0,
          paid_deposit: 100000,
          paid_credit: 0,
          payment_scheme: 'split',
          created_at: '2026-11-19T12:00:00.000Z',
        },
      ];

      const mockSaleItems = [
        {
          sale_id: 'sale-1',
          product_id: 'prod-atk',
          product_name: 'Kertas HVS A4',
          quantity: 2,
          unit_price: 75000,
        },
        {
          sale_id: 'sale-2',
          product_id: 'prod-kanebo',
          product_name: 'Kanebo Serbaguna',
          quantity: 1,
          unit_price: 100000,
        },
        {
          sale_id: 'sale-3',
          product_id: 'prod-fd',
          product_name: 'Flashdisk 32GB',
          quantity: 3,
          unit_price: 40000,
        },
        {
          sale_id: 'sale-4',
          product_id: 'prod-umum',
          product_name: 'Pulpen Gel Pack',
          quantity: 1,
          unit_price: 80000,
        },
      ];

      const mockProducts = [
        { id: 'prod-atk', name: 'Kertas HVS A4', buy_price: 60000, category_id: 'cat-1' },
        { id: 'prod-kanebo', name: 'Kanebo Serbaguna', buy_price: 80195, category_id: 'cat-2' },
        { id: 'prod-fd', name: 'Flashdisk 32GB', buy_price: 35000, category_id: 'cat-3' },
        { id: 'prod-umum', name: 'Pulpen Gel Pack', buy_price: 65000, category_id: 'cat-1' },
      ];

      const mockCategories = [
        { id: 'cat-1', name: 'ATK/HVS WARNA' },
        { id: 'cat-2', name: 'KANEBO' },
        { id: 'cat-3', name: 'FLASHDISK' },
      ];

      const mockMembers = [
        { id: 'mem-1', nrp: '88010001', nama: 'Budi Santoso' },
        { id: 'mem-2', nrp: '91020002', nama: 'Siti Aminah' },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: mockSales, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'sale_items') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockSaleItems, error: null }),
            }),
          };
        }
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockProducts, error: null }),
            }),
          };
        }
        if (table === 'product_categories') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockCategories, error: null }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockMembers, error: null }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');

      expect(shu.grossSales).toBe(450000);
      expect(shu.cogs).toBe(370195);
      expect(shu.grossProfit).toBe(79805);
      expect(shu.shuReferenceRows).toHaveLength(4);

      const rows = shu.shuReferenceRows!;
      // Sorted newest first (created_at DESC)
      expect(rows.map((r) => r.referenceNumber)).toEqual([
        'INV-1795079184845',
        'INV-1795078441001',
        'INV-1795063690932',
        'INV-1795050000999',
      ]);

      expect(rows[0]).toMatchObject({
        referenceNumber: 'INV-1795079184845',
        sourceType: 'pos_cash',
        paymentMethodLabel: 'POS • Tunai',
        memberName: 'Budi Santoso',
        memberNrp: '88010001',
        omzet: 150000,
        hpp: 120000,
        grossProfit: 30000,
        marginPercent: 20,
      });
      expect(rows[0].items).toEqual([
        {
          productName: 'Kertas HVS A4',
          categoryName: 'ATK/HVS WARNA',
          qty: 2,
          sellPrice: 75000,
          buyPrice: 60000,
          subtotalOmzet: 150000,
          subtotalHpp: 120000,
          subtotalProfit: 30000,
        },
      ]);

      expect(rows[1]).toMatchObject({
        referenceNumber: 'INV-1795078441001',
        sourceType: 'pos_deposit',
        paymentMethodLabel: 'POS • Potong Simpanan',
        memberName: 'Siti Aminah',
        memberNrp: '91020002',
        omzet: 100000,
        hpp: 80195,
        grossProfit: 19805,
      });

      expect(rows[2]).toMatchObject({
        referenceNumber: 'INV-1795063690932',
        sourceType: 'pos_credit',
        paymentMethodLabel: 'POS • Bon Toko',
        memberName: 'Budi Santoso',
        memberNrp: '88010001',
        omzet: 120000,
        hpp: 105000,
        grossProfit: 15000,
      });

      expect(rows[3]).toMatchObject({
        referenceNumber: 'INV-1795050000999',
        sourceType: 'pos_split',
        paymentMethodLabel: 'POS • Campuran',
        memberName: 'Pelanggan Umum',
        memberNrp: '',
        omzet: 80000,
        hpp: 65000,
        grossProfit: 15000,
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getShuEstimation includes both goods financing repayments (Margin Pembiayaan) and 0%-margin loan repayments (Pinjaman Reguler (0% Jasa)) in shuReferenceRows with Rp 0 profit', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'loan_repayments') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: 'rep-brg-1',
                      loan_id: 'loan-brg-1',
                      schedule_id: 'sch-brg-1',
                      amount_paid: 460000,
                      principal_portion: 400000,
                      margin_portion: 60000,
                      payment_date: '2026-11-19T09:00:00.000Z',
                      payment_method: 'POTONG_GAJI',
                      receipt_number: 'PAY-BRG-001',
                    },
                    {
                      id: 'rep-cash-1',
                      loan_id: 'loan-cash-1',
                      schedule_id: 'sch-cash-1',
                      amount_paid: 500000,
                      principal_portion: 500000,
                      margin_portion: 0,
                      payment_date: '2026-11-19T10:00:00.000Z',
                      payment_method: 'POTONG_GAJI',
                      receipt_number: 'PAY-CASH-001',
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'loans') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'loan-brg-1',
                    loan_number: 'LOAN-BRG-001',
                    member_id: 'mem-1',
                    amount: 4600000,
                    principal_amount: 4600000,
                    cost_price: 4000000,
                    markup_amount: 600000,
                    item_description: 'Kulkas 2 Pintu',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'mem-1', nrp: '88010001', nama: 'Budi Santoso' }],
                error: null,
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(shu.goodsFinancingMargin).toBe(60000);
      expect(shu.estimatedShu).toBe(60000);
      expect(shu.shuReferenceRows).toHaveLength(2);

      const brgRow = shu.shuReferenceRows!.find((r) => r.referenceNumber === 'LOAN-BRG-001');
      expect(brgRow).toMatchObject({
        referenceNumber: 'LOAN-BRG-001',
        subLabel: '1 Angsuran',
        sourceType: 'LOAN_CONTRACT',
        paymentMethodLabel: 'Margin Pembiayaan',
        memberName: 'Budi Santoso',
        memberNrp: '88010001',
        omzet: 60000,
        hpp: 0,
        grossProfit: 60000,
        marginPercent: 100,
        repaymentAmount: 460000,
        principalPortion: 400000,
        loanNumber: 'LOAN-BRG-001',
        installmentCount: 1,
      });
      expect(brgRow!.items[0].receiptNumber).toBe('PAY-BRG-001');
      expect(brgRow!.items[0].productName).toContain('Kulkas 2 Pintu');

      const cashRow = shu.shuReferenceRows!.find((r) => r.referenceNumber === 'PAY-CASH-001');
      expect(cashRow).toMatchObject({
        referenceNumber: 'PAY-CASH-001',
        subLabel: '1 Angsuran',
        sourceType: 'LOAN_CONTRACT',
        paymentMethodLabel: 'Pinjaman Reguler (0% Jasa)',
        omzet: 0,
        hpp: 0,
        grossProfit: 0,
        marginPercent: 0,
        repaymentAmount: 500000,
        principalPortion: 500000,
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('renders reference-based SHU breakdown table with clickable INV badges, TOTAL row matching KPIs, search, and pagination', () => {
    const sampleShuRows = [
      {
        id: 'pos-1',
        referenceNumber: 'INV-1795079184845',
        sourceType: 'pos_cash' as const,
        transactionDate: '19/11/2026',
        rawDate: '2026-11-19T14:00:00.000Z',
        memberName: 'Budi Santoso',
        memberNrp: '88010001',
        paymentMethodLabel: 'POS • Tunai',
        omzet: 150000,
        hpp: 120000,
        grossProfit: 30000,
        marginPercent: 20,
        items: [],
      },
      {
        id: 'pos-2',
        referenceNumber: 'INV-1795078441001',
        sourceType: 'pos_deposit' as const,
        transactionDate: '19/11/2026',
        rawDate: '2026-11-19T12:00:00.000Z',
        memberName: 'Siti Aminah',
        memberNrp: '91020002',
        paymentMethodLabel: 'POS • Potong Simpanan',
        omzet: 180000,
        hpp: 145195,
        grossProfit: 34805,
        marginPercent: 19.3,
        items: [],
      },
      {
        id: 'pos-3',
        referenceNumber: 'INV-1795063690932',
        sourceType: 'pos_credit' as const,
        transactionDate: '19/11/2026',
        rawDate: '2026-11-19T10:00:00.000Z',
        memberName: 'Andi Wijaya',
        memberNrp: '92030003',
        paymentMethodLabel: 'POS • Bon Toko',
        omzet: 120000,
        hpp: 105000,
        grossProfit: 15000,
        marginPercent: 12.5,
        items: [],
      },
    ];

    const html = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="shu"
        initialShuData={{
          grossSales: 450000,
          cogs: 370195,
          grossProfit: 79805,
          goodsFinancingMargin: 0,
          opex: 0,
          estimatedShu: 79805,
          marginPercentage: 17.7,
          marginPerKategori: [],
          shuReferenceRows: sampleShuRows,
        }}
      />
    );

    // New table heading replaces category table heading
    expect(html).toContain('Rincian Sumber Laba &amp; Margin per Nomor Referensi');
    expect(html).not.toContain('Rincian Margin Laba per Kategori Produk');

    // Columns & clickable INV-... references
    expect(html).toContain('NO. REFERENSI');
    expect(html).toContain('SUMBER / METODE');
    expect(html).toContain('ANGGOTA / PEMBELI');
    expect(html).toContain('INV-1795079184845');
    expect(html).toContain('INV-1795078441001');
    expect(html).toContain('INV-1795063690932');
    expect(html).toContain('POS • Tunai');
    expect(html).toContain('POS • Potong Simpanan');
    expect(html).toContain('POS • Bon Toko');
    expect(html).toContain('NRP: 88010001');

    // TOTAL row matches KPI cards
    expect(html).toContain('TOTAL');
    expect(html).toContain('450.000');
    expect(html).toContain('370.195');
    expect(html).toContain('79.805');

    // Search input & pagination controls
    expect(html).toContain('Cari No. Referensi (INV-...), NRP, atau Nama...');
    expect(html).toContain('10 / halaman');
    expect(html).toContain('25 / halaman');
    expect(html).toContain('50 / halaman');
    expect(html).toContain('Prev');
    expect(html).toContain('Next');
    expect(html).toContain('1-3');
  });

  it('filters SHU reference rows by initialShuSearchQuery and shows empty search message when unmatched', () => {
    const sampleShuRows = [
      {
        id: 'pos-1',
        referenceNumber: 'INV-1795079184845',
        sourceType: 'pos_cash' as const,
        transactionDate: '19/11/2026',
        rawDate: '2026-11-19T14:00:00.000Z',
        memberName: 'Budi Santoso',
        memberNrp: '88010001',
        paymentMethodLabel: 'POS • Tunai',
        omzet: 150000,
        hpp: 120000,
        grossProfit: 30000,
        marginPercent: 20,
        items: [],
      },
      {
        id: 'pos-2',
        referenceNumber: 'INV-1795078441001',
        sourceType: 'pos_deposit' as const,
        transactionDate: '19/11/2026',
        rawDate: '2026-11-19T12:00:00.000Z',
        memberName: 'Siti Aminah',
        memberNrp: '91020002',
        paymentMethodLabel: 'POS • Potong Simpanan',
        omzet: 180000,
        hpp: 145195,
        grossProfit: 34805,
        marginPercent: 19.3,
        items: [],
      },
    ];

    const matchedHtml = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="shu"
        initialShuSearchQuery="INV-1795078441001"
        initialShuData={{
          grossSales: 330000,
          cogs: 265195,
          grossProfit: 64805,
          goodsFinancingMargin: 0,
          opex: 0,
          estimatedShu: 64805,
          marginPercentage: 19.6,
          marginPerKategori: [],
          shuReferenceRows: sampleShuRows,
        }}
      />
    );

    expect(matchedHtml).toContain('INV-1795078441001');
    expect(matchedHtml).toContain('Siti Aminah');
    expect(matchedHtml).not.toContain('INV-1795079184845');
    expect(matchedHtml).not.toContain('Budi Santoso');

    const unmatchedHtml = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="shu"
        initialShuSearchQuery="TIDAK-ADA-999"
        initialShuData={{
          grossSales: 330000,
          cogs: 265195,
          grossProfit: 64805,
          goodsFinancingMargin: 0,
          opex: 0,
          estimatedShu: 64805,
          marginPercentage: 19.6,
          marginPerKategori: [],
          shuReferenceRows: sampleShuRows,
        }}
      />
    );

    expect(unmatchedHtml).toContain('Tidak ada transaksi yang cocok dengan pencarian');
  });

  it('renders ShuReferenceDetailModal when initialSelectedShuRef is provided', () => {
    const html = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="shu"
        initialSelectedShuRef={{
          id: 'pos-1',
          referenceNumber: 'INV-1795079184845',
          sourceType: 'pos_cash',
          transactionDate: '19/11/2026',
          rawDate: '2026-11-19T14:00:00.000Z',
          memberName: 'Budi Santoso',
          memberNrp: '88010001',
          paymentMethodLabel: 'POS • Tunai',
          omzet: 150000,
          hpp: 120000,
          grossProfit: 30000,
          marginPercent: 20,
          items: [
            {
              productName: 'Kertas HVS A4 70gr',
              categoryName: 'ATK/HVS WARNA',
              qty: 2,
              sellPrice: 75000,
              buyPrice: 60000,
              subtotalOmzet: 150000,
              subtotalHpp: 120000,
              subtotalProfit: 30000,
            },
          ],
        }}
      />
    );

    expect(html).toContain('Rincian Bukti Transaksi Pembentuk SHU');
    expect(html).toContain('INV-1795079184845');
    expect(html).toContain('Kertas HVS A4 70gr');
    expect(html).toContain('ATK/HVS WARNA');
  });

  it('renders Penjualan POS badge cleanly across penjualan_tunai, PENJUALAN_POS, and Penjualan POS variants', () => {
    for (const key of ['penjualan_tunai', 'PENJUALAN_TUNAI', 'PENJUALAN_POS', 'Penjualan POS']) {
      const badgeHtml = renderToStaticMarkup(<KategoriBadge kategori={key} />);
      expect(badgeHtml).toContain('Penjualan POS');
      expect(badgeHtml).toContain('bg-emerald-50');
      expect(badgeHtml).toContain('text-emerald-800');
    }
  });

  it('getCashFlowReport calls syncPosCashSalesToCashFlow and enriches CF-6D78C2A5 with "Penjualan Tunai (INV-...) — NRP - Nama (Rp ...)"', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows: any[] = [
        {
          id: '6d78c2a5-c33f-4ada-a9e1-022ca199e11e',
          created_at: '2026-11-19T08:54:02.742888+00:00',
          category: 'penjualan_tunai',
          direction: 'in',
          amount: 100000,
          description: null,
          reference_id: 'f9dec14d-7519-4195-a98d-41cc559ef386',
        },
      ];

      const salesRows = [
        {
          id: 'f9dec14d-7519-4195-a98d-41cc559ef386',
          sale_number: 'INV-1795078441001',
          member_id: 'a6f5448c-e539-4426-aeaa-4e804054b894',
          paid_cash: 100000,
          total_amount: 100000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          created_at: '2026-11-19T08:54:01.438882+00:00',
        },
      ];

      const members = [
        {
          id: 'a6f5448c-e539-4426-aeaa-4e804054b894',
          nrp: '00010062',
          nama: 'MOCH. ALIF NURSYARIFUDDIN',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'deposit_transactions' || table === 'member_deposits' || table === 'lebaran_disbursement_cycles') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn(async (_col: string, ids: string[]) => ({
                data: members.filter((m) => ids.includes(m.id)),
                error: null,
              })),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockImplementation(() => ({
              range: vi.fn(async (from: number, to: number) => ({
                data: salesRows.slice(from, to + 1),
                error: null,
              })),
              in: vi.fn(async (_col: string, ids: string[]) => ({
                data: salesRows.filter((s) => ids.includes(s.id)),
                error: null,
              })),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: salesRows, error: null }),
                  }),
                }),
              }),
            })),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return { eq: vi.fn().mockResolvedValue({ data: [], error: null }) };
              }
              return {
                range: vi.fn(async (from: number, to: number) => ({
                  data: cfRows.slice(from, to + 1),
                  error: null,
                })),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn(async () => ({ data: [...cfRows], error: null })),
                  }),
                }),
              };
            }),
            update: vi.fn((payload: any) => ({
              eq: vi.fn(async (_col: string, id: string) => {
                const idx = cfRows.findIndex((r) => r.id === id);
                if (idx >= 0) cfRows[idx] = { ...cfRows[idx], ...payload };
                return { error: null };
              }),
            })),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');

      expect(report.inflowTotal).toBe(100000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        referensi: 'CF-6D78C2A5',
        kategori: 'penjualan_tunai',
        kas_masuk: 100000,
        deskripsi:
          'Penjualan Tunai (INV-1795078441001) — 00010062 - MOCH. ALIF NURSYARIFUDDIN (Rp 100.000)',
      });
      expect(cfRows[0].description).toBe(
        'Penjualan Tunai (INV-1795078441001) — 00010062 - MOCH. ALIF NURSYARIFUDDIN (Rp 100.000)'
      );
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });
});

describe('Deep-Link Navigation (?tab=, ?ref=, ?receipt=, ?date=) & Highlighting', () => {
  it('extracts installment period from KW-PINJ/... receipts and matches SHU & Cash Flow target rows accurately', () => {
    expect(extractReceiptPeriodNumber('KW-PINJ/LOAN-1795088101742/B1/20261119-HXO')).toBe('1');
    expect(extractReceiptPeriodNumber('KW-PINJ/PINJ-MIGRASI-97109810/B24')).toBe('24');
    expect(extractReceiptPeriodNumber('INV-12345')).toBeNull();

    const shuIds = getHighlightedShuRowIds(
      [
        {
          id: 'loan-repay-1',
          referenceNumber: 'PAY-BRG-001',
          loanNumber: 'LOAN-1795083121561',
          sourceType: 'goods_financing',
          transactionDate: '19/11/2026',
          rawDate: '2026-11-19T08:00:00.000Z',
          memberName: 'Surya Pratama',
          memberNrp: '87010011',
          paymentMethodLabel: 'Margin Pembiayaan',
          omzet: 100000,
          hpp: 0,
          grossProfit: 100000,
          marginPercent: 100,
          items: [],
        },
        {
          id: 'pos-99',
          referenceNumber: 'INV-9999999',
          sourceType: 'pos_cash',
          transactionDate: '19/11/2026',
          rawDate: '2026-11-19T09:00:00.000Z',
          memberName: 'Pelanggan Umum',
          memberNrp: '',
          paymentMethodLabel: 'POS • Tunai',
          omzet: 50000,
          hpp: 40000,
          grossProfit: 10000,
          marginPercent: 20,
          items: [],
        },
      ],
      'LOAN-1795083121561',
      'KW-PINJ/LOAN-1795083121561/B1/20261119-TCD'
    );
    expect(Array.from(shuIds)).toEqual(['loan-repay-1']);

    const cfIds = getHighlightedCashFlowRowIds(
      [
        {
          id: 'cf-disb',
          tanggal: '19/10/2026',
          referensi: 'CF-11111111',
          deskripsi: 'Pencairan Pinjaman (LOAN-1795088101742) — 88010001 - Budi',
          kategori: 'pencairan_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 0,
          kas_keluar: 2000000,
          saldo_berjalan: -2000000,
          created_at: '2026-10-19T08:00:00.000Z',
        },
        {
          id: 'cf-b1',
          tanggal: '19/11/2026',
          referensi: 'CF-50196D6C',
          deskripsi: 'Angsuran Pinjaman (LOAN-1795088101742) Bln ke-1 — 88010001 - Budi',
          kategori: 'angsuran_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 1000000,
          kas_keluar: 0,
          saldo_berjalan: -1000000,
          created_at: '2026-11-19T10:15:00.000Z',
        },
        {
          id: 'cf-b2',
          tanggal: '19/12/2026',
          referensi: 'CF-60207E7D',
          deskripsi: 'Angsuran Pinjaman (LOAN-1795088101742) Bln ke-2 — 88010001 - Budi',
          kategori: 'angsuran_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 1000000,
          kas_keluar: 0,
          saldo_berjalan: 0,
          created_at: '2026-12-19T10:15:00.000Z',
        },
      ],
      'LOAN-1795088101742',
      'KW-PINJ/LOAN-1795088101742/B1/20261119-HXO',
      '2026-11-19'
    );
    expect(Array.from(cfIds)).toEqual(['cf-b1']);
  });

  it('activates Estimasi SHU Berjalan tab, expands startDate, filters by ref/loanNumber, highlights matched row, and shows Reset Filter Referensi', () => {
    const shuData = {
      grossSales: 150000,
      cogs: 120000,
      grossProfit: 30000,
      goodsFinancingMargin: 100000,
      opex: 0,
      estimatedShu: 130000,
      marginPercentage: 52,
      marginPerKategori: [],
      shuReferenceRows: [
        {
          id: 'loan-repay-goods-1',
          referenceNumber: 'PAY-GOODS-001',
          loanNumber: 'LOAN-1795083121561',
          sourceType: 'goods_financing' as const,
          transactionDate: '15/8/2026',
          rawDate: '2026-08-15T08:00:00.000Z',
          memberName: 'Surya Pratama',
          memberNrp: '87010011',
          paymentMethodLabel: 'Margin Pembiayaan',
          omzet: 100000,
          hpp: 0,
          grossProfit: 100000,
          marginPercent: 100,
          items: [],
        },
        {
          id: 'pos-other-1',
          referenceNumber: 'INV-OTHER-999',
          sourceType: 'pos_cash' as const,
          transactionDate: '19/11/2026',
          rawDate: '2026-11-19T09:00:00.000Z',
          memberName: 'Andi Wijaya',
          memberNrp: '92030003',
          paymentMethodLabel: 'POS • Tunai',
          omzet: 150000,
          hpp: 120000,
          grossProfit: 30000,
          marginPercent: 20,
          items: [],
        },
      ],
    };

    const html = renderToStaticMarkup(
      <MemoryRouter
        initialEntries={[
          '/admin/laporan-keuangan?tab=shu&ref=LOAN-1795083121561&receipt=KW-PINJ/LOAN-1795083121561/B1/20261119-TCD&date=2026-08-15',
        ]}
      >
        <LaporanKeuangan initialShuData={shuData} />
      </MemoryRouter>
    );

    expect(html).toContain('Rincian Sumber Laba &amp; Margin per Nomor Referensi');
    expect(html).toContain('value="2026-08-15"');
    expect(html).toContain('data-testid="shu-search-input"');
    expect(html).toContain('value="LOAN-1795083121561"');
    expect(html).toContain('PAY-GOODS-001');
    expect(html).toContain('Surya Pratama');
    expect(html).not.toContain('INV-OTHER-999');
    expect(html).toContain('data-highlighted-ref="true"');
    expect(html).toContain('bg-amber-50/90 ring-2 ring-amber-400/70');
    expect(html).toContain('data-testid="reset-ref-filter-btn"');
    expect(html).toContain('Reset Filter Referensi');
  });

  it('activates Arus Kas tab, populates cashflow search with ref, filters unrelated rows, and highlights only matching installment row', () => {
    const cashFlowData = {
      inflowTotal: 2150000,
      outflowTotal: 0,
      netCashflow: 2150000,
      transactions: [
        {
          id: '50196d6c-0000-0000-0000-000000000001',
          tanggal: '19/11/2026',
          referensi: 'CF-50196D6C',
          deskripsi: 'Angsuran Pinjaman (LOAN-1795088101742) Bln ke-1 — 88010001 - Budi',
          kategori: 'angsuran_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 1000000,
          kas_keluar: 0,
          saldo_berjalan: 1000000,
          created_at: '2026-11-19T10:15:00.000Z',
        },
        {
          id: '60207e7d-0000-0000-0000-000000000002',
          tanggal: '19/12/2026',
          referensi: 'CF-60207E7D',
          deskripsi: 'Angsuran Pinjaman (LOAN-1795088101742) Bln ke-2 — 88010001 - Budi',
          kategori: 'angsuran_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 1000000,
          kas_keluar: 0,
          saldo_berjalan: 2000000,
          created_at: '2026-12-19T10:15:00.000Z',
        },
        {
          id: '99999999-0000-0000-0000-000000000003',
          tanggal: '19/11/2026',
          referensi: 'CF-99999999',
          deskripsi: 'Penjualan Tunai (INV-8888) — Pelanggan Umum',
          kategori: 'penjualan_tunai',
          unit_usaha: 'Retail Toko',
          kas_masuk: 150000,
          kas_keluar: 0,
          saldo_berjalan: 2150000,
          created_at: '2026-11-19T11:00:00.000Z',
        },
      ],
    };

    const html = renderToStaticMarkup(
      <MemoryRouter
        initialEntries={[
          '/admin/laporan-keuangan?tab=cashflow&ref=LOAN-1795088101742&receipt=KW-PINJ/LOAN-1795088101742/B1/20261119-HXO&date=2026-11-19',
        ]}
      >
        <LaporanKeuangan initialCashFlowData={cashFlowData} />
      </MemoryRouter>
    );

    expect(html).toContain('Mutasi Arus Kas Terperinci');
    expect(html).toContain('data-testid="cashflow-search-input"');
    expect(html).toContain('value="LOAN-1795088101742"');
    expect(html).toContain('CF-50196D6C');
    expect(html).toContain('Angsuran Pinjaman (LOAN-1795088101742) Bln ke-1');
    expect(html).not.toContain('CF-99999999');
    expect(html).toContain('data-testid="reset-ref-filter-btn"');
    expect(html).toContain('Reset Filter Referensi');

    // Only 1 row (CF-50196D6C) should carry data-highlighted-ref="true", not Bln ke-2
    const highlightedMatches = html.match(/data-highlighted-ref="true"/g) ?? [];
    expect(highlightedMatches).toHaveLength(1);
    expect(html).toMatch(
      /data-highlighted-ref="true"[\s\S]*?CF-50196D6C/
    );
  });

  it('renders KLIRING_ANGGOTA_KELUAR category badge as "Kliring Anggota Keluar" with rose styling', () => {
    const html = renderToStaticMarkup(<KategoriBadge kategori="KLIRING_ANGGOTA_KELUAR" />);

    expect(html).toContain('Kliring Anggota Keluar');
    expect(html).toContain('bg-rose-50');
    expect(html).toContain('text-rose-700');
    expect(html).toContain('border-rose-200');
  });

  it('getCashFlowReport syncs resigned member clearance (MOCH. ALIF NURSYARIFUDDIN Rp 10.460.000) and maps it to kas_keluar and outflowTotal', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cashFlowStore: any[] = [];
      const anggotaRows = [
        {
          id: 'mem-alif',
          nrp: '(lama 1) 00010062',
          nama: 'MOCH. ALIF NURSYARIFUDDIN',
          tanggal_lahir: '1990-02-10',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
          updated_at: '2026-11-19T14:20:00.000Z',
          created_at: '2024-01-01T00:00:00.000Z',
        },
      ];
      const depositTypes = [
        { id: 'dt-w', code: 'WAJIB', name: 'Simpanan Wajib' },
        { id: 'dt-p', code: 'POKOK', name: 'Simpanan Pokok' },
        { id: 'dt-b', code: 'BELANJA', name: 'Simpanan Belanja' },
        { id: 'dt-l', code: 'LEBARAN', name: 'Simpanan Lebaran' },
      ];
      const memberDeposits = [
        { id: 'md-w', member_id: 'mem-alif', deposit_type_id: 'dt-w' },
        { id: 'md-p', member_id: 'mem-alif', deposit_type_id: 'dt-p' },
        { id: 'md-b', member_id: 'mem-alif', deposit_type_id: 'dt-b' },
        { id: 'md-l', member_id: 'mem-alif', deposit_type_id: 'dt-l' },
      ];
      const depositTransactions = [
        { id: 'tx-w', member_deposit_id: 'md-w', transaction_type: 'deposit', amount: 5000000, for_year: 2026, for_month: 2, description: 'Saldo Awal Cut-Off (s/d Feb 2026)', created_at: '2026-03-01T00:00:00.000Z' },
        { id: 'tx-p', member_deposit_id: 'md-p', transaction_type: 'deposit', amount: 10000, for_year: 2026, for_month: 2, description: 'Saldo Awal Cut-Off (s/d Feb 2026)', created_at: '2026-03-01T00:00:00.000Z' },
        { id: 'tx-b', member_deposit_id: 'md-b', transaction_type: 'deposit', amount: 1250000, for_year: 2026, for_month: 2, description: 'Saldo Awal Cut-Off (s/d Feb 2026)', created_at: '2026-03-01T00:00:00.000Z' },
        { id: 'tx-l', member_deposit_id: 'md-l', transaction_type: 'deposit', amount: 4200000, for_year: 2026, for_month: 2, description: 'Saldo Awal Cut-Off (s/d Feb 2026)', created_at: '2026-03-01T00:00:00.000Z' },
      ];
      const clearanceLogs = [
        {
          id: 'mcl-alif',
          anggota_id: 'mem-alif',
          settlement_type: 'SURPLUS_PAYOUT',
          total_savings: 10460000,
          total_loans: 0,
          net_amount: 10460000,
          payment_method: 'Transfer Bank',
          created_at: '2026-11-19T14:20:00.000Z',
        },
      ];

      const makePagedSelect = (rows: any[]) => ({
        select: vi.fn().mockReturnValue({
          in: vi.fn().mockImplementation(async (col: string, vals: any[]) => ({
            data: rows.filter((r) => vals.includes(r[col])),
            error: null,
          })),
          range: vi.fn().mockImplementation(async (from: number, to: number) => ({
            data: rows.slice(from, to + 1),
            error: null,
          })),
        }),
      });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'anggota') return makePagedSelect(anggotaRows);
        if (table === 'deposit_types') return makePagedSelect(depositTypes);
        if (table === 'member_deposits') return makePagedSelect(memberDeposits);
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockImplementation(async (col: string, vals: any[]) => ({
                data: depositTransactions.filter((r: any) => vals.includes(r[col])),
                error: null,
              })),
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: depositTransactions.slice(from, to + 1),
                error: null,
              })),
            }),
          };
        }
        if (table === 'member_clearance_logs') return makePagedSelect(clearanceLogs);
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockImplementation(async (col: string, val: any) => ({
                data: cashFlowStore.filter((r) => r[col] === val),
                error: null,
              })),
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: cashFlowStore.slice(from, to + 1),
                error: null,
              })),
              gte: vi.fn().mockImplementation((_col: string, sVal: string) => ({
                lte: vi.fn().mockImplementation((_col2: string, eVal: string) => ({
                  order: vi.fn().mockImplementation(async () => ({
                    data: cashFlowStore.filter(
                      (r) => String(r.created_at || '') >= sVal && String(r.created_at || '') <= eVal
                    ),
                    error: null,
                  })),
                })),
              })),
            }),
            insert: vi.fn().mockImplementation(async (payload: any) => {
              const items = Array.isArray(payload) ? payload : [payload];
              const created: any[] = [];
              for (const item of items) {
                const inserted = {
                  id: `cf-alif-clearance-${cashFlowStore.length + 1}`,
                  ...item,
                };
                cashFlowStore.push(inserted);
                created.push(inserted);
              }
              return { data: Array.isArray(payload) ? created : created[0], error: null };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return makePagedSelect([]);
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.outflowTotal).toBe(10460000);
      expect(report.inflowTotal).toBe(0);
      expect(report.netCashflow).toBe(-10460000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'KLIRING_ANGGOTA_KELUAR',
        kas_masuk: 0,
        kas_keluar: 10460000,
        reference_id: 'mem-alif',
        direction: 'out',
        deskripsi:
          'Kliring Pengunduran Diri — 00010062 - MOCH. ALIF NURSYARIFUDDIN | Hak Simpanan: Rp 10.460.000, Potong Utang: Rp 0, Kas Dibayarkan: Rp 10.460.000',
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getShuEstimation excludes KLIRING_ANGGOTA_KELUAR so member resignation clearance does not reduce SHU', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({
                      data: [
                        { amount: 10460000, category: 'KLIRING_ANGGOTA_KELUAR', direction: 'out' },
                        { amount: 150000, category: 'beban_operasional', direction: 'out' },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(shu.opex).toBe(150000);
      expect(shu.estimatedShu).toBe(-150000);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getCashFlowReport deduplicates duplicate CF-13BA88C2 & CF-2A2CEE11 clearance rows and ensures parallel StrictMode calls produce 1 entry', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cashFlowStore: any[] = [
        {
          id: '13ba88c2-0000-4000-8000-000000000001',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 10460000,
          reference_id: 'mem-alif',
          description:
            'Kliring Pengunduran Diri — 00010062 - MOCH. ALIF NURSYARIFUDDIN | Hak Simpanan: Rp 10.460.000, Potong Utang: Rp 0, Kas Dibayarkan: Rp 10.460.000',
          created_at: '2026-11-19T14:20:00.000Z',
        },
        {
          id: '2a2cee11-0000-4000-8000-000000000002',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 10460000,
          reference_id: 'mem-alif',
          description:
            'Kliring Pengunduran Diri — 00010062 - MOCH. ALIF NURSYARIFUDDIN | Hak Simpanan: Rp 10.460.000, Potong Utang: Rp 0, Kas Dibayarkan: Rp 10.460.000',
          created_at: '2026-11-19T14:20:00.000Z',
        },
      ];
      const anggotaRows = [
        {
          id: 'mem-alif',
          nrp: '(lama 1) 00010062',
          nama: 'MOCH. ALIF NURSYARIFUDDIN',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
          updated_at: '2026-11-19T14:20:00.000Z',
        },
      ];

      const makePagedSelect = (rows: any[]) => ({
        select: vi.fn().mockReturnValue({
          in: vi.fn().mockImplementation(async (col: string, vals: any[]) => ({
            data: rows.filter((r) => vals.includes(r[col])),
            error: null,
          })),
          range: vi.fn().mockImplementation(async (from: number, to: number) => ({
            data: rows.slice(from, to + 1),
            error: null,
          })),
        }),
      });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'anggota') return makePagedSelect(anggotaRows);
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockImplementation(async (col: string, val: any) => ({
                data: cashFlowStore.filter((r) => r[col] === val),
                error: null,
              })),
              range: vi.fn().mockImplementation(async (from: number, to: number) => {
                await new Promise((r) => setTimeout(r, 10));
                return { data: cashFlowStore.slice(from, to + 1), error: null };
              }),
              gte: vi.fn().mockImplementation((_col: string, sVal: string) => ({
                lte: vi.fn().mockImplementation((_col2: string, eVal: string) => ({
                  order: vi.fn().mockImplementation(async () => ({
                    data: cashFlowStore.filter(
                      (r) => String(r.created_at || '') >= sVal && String(r.created_at || '') <= eVal
                    ),
                    error: null,
                  })),
                })),
              })),
            }),
            delete: vi.fn().mockReturnValue({
              in: vi.fn().mockImplementation(async (_col: string, ids: string[]) => {
                for (const id of ids) {
                  const idx = cashFlowStore.findIndex((r) => r.id === id);
                  if (idx >= 0) cashFlowStore.splice(idx, 1);
                }
                return { data: null, error: null };
              }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return makePagedSelect([]);
      });

      const [reportA, reportB] = await Promise.all([
        getCashFlowReport('2026-11-01', '2026-11-30', 'all'),
        getCashFlowReport('2026-11-01', '2026-11-30', 'all'),
      ]);

      expect(cashFlowStore).toHaveLength(1);
      expect(cashFlowStore[0].id).toBe('13ba88c2-0000-4000-8000-000000000001');

      for (const report of [reportA, reportB]) {
        expect(report.transactions).toHaveLength(1);
        expect(report.transactions[0].referensi).toBe('CF-13BA88C2');
        expect(report.transactions[0].kas_keluar).toBe(10460000);
        expect(report.outflowTotal).toBe(10460000);
        expect(report.netCashflow).toBe(-10460000);
      }
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('applies in-memory deduplication guard in getCashFlowReport when DB delete fails and in LaporanKeuangan component UI', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cashFlowStore: any[] = [
        {
          id: '13ba88c2-0000-4000-8000-000000000001',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 10460000,
          reference_id: 'mem-alif',
          description:
            'Kliring Pengunduran Diri — 00010062 - MOCH. ALIF NURSYARIFUDDIN | Hak Simpanan: Rp 10.460.000, Potong Utang: Rp 0, Kas Dibayarkan: Rp 10.460.000',
          created_at: '2026-11-19T14:20:00.000Z',
        },
        {
          id: '2a2cee11-0000-4000-8000-000000000002',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 10460000,
          reference_id: 'mem-alif',
          description:
            'Kliring Pengunduran Diri — 00010062 - MOCH. ALIF NURSYARIFUDDIN | Hak Simpanan: Rp 10.460.000, Potong Utang: Rp 0, Kas Dibayarkan: Rp 10.460.000',
          created_at: '2026-11-19T14:20:00.000Z',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: cashFlowStore.slice(from, to + 1),
                error: null,
              })),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  order: vi.fn().mockResolvedValue({ data: cashFlowStore, error: null }),
                }),
              }),
            }),
            delete: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: null, error: { message: 'RLS denied' } }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0].referensi).toBe('CF-13BA88C2');
      expect(report.outflowTotal).toBe(10460000);

      const html = renderToStaticMarkup(
        <MemoryRouter>
          <LaporanKeuangan
            initialActiveTab="cashflow"
            initialCashFlowData={{
              inflowTotal: 0,
              outflowTotal: 20920000,
              netCashflow: -20920000,
              transactions: [
                {
                  id: '13ba88c2-0000-4000-8000-000000000001',
                  tanggal: '19/11/2026',
                  referensi: 'CF-13BA88C2',
                  deskripsi:
                    'Kliring Pengunduran Diri — 00010062 - MOCH. ALIF NURSYARIFUDDIN | Hak Simpanan: Rp 10.460.000, Potong Utang: Rp 0, Kas Dibayarkan: Rp 10.460.000',
                  kategori: 'KLIRING_ANGGOTA_KELUAR',
                  unit_usaha: 'Umum',
                  kas_masuk: 0,
                  kas_keluar: 10460000,
                  saldo_berjalan: -10460000,
                  reference_id: 'mem-alif',
                  direction: 'out',
                  created_at: '2026-11-19T14:20:00.000Z',
                },
                {
                  id: '2a2cee11-0000-4000-8000-000000000002',
                  tanggal: '19/11/2026',
                  referensi: 'CF-2A2CEE11',
                  deskripsi:
                    'Kliring Pengunduran Diri — 00010062 - MOCH. ALIF NURSYARIFUDDIN | Hak Simpanan: Rp 10.460.000, Potong Utang: Rp 0, Kas Dibayarkan: Rp 10.460.000',
                  kategori: 'KLIRING_ANGGOTA_KELUAR',
                  unit_usaha: 'Umum',
                  kas_masuk: 0,
                  kas_keluar: 10460000,
                  saldo_berjalan: -20920000,
                  reference_id: 'mem-alif',
                  direction: 'out',
                  created_at: '2026-11-19T14:20:00.000Z',
                },
              ],
            }}
          />
        </MemoryRouter>
      );

      expect(html).toContain('CF-13BA88C2');
      expect(html).not.toContain('CF-2A2CEE11');
      expect(html).toContain('10.460.000');
      expect(html).not.toContain('20.920.000');
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });
});

describe('Multi-Category Filter on Mutasi Arus Kas Terperinci', () => {
  const sampleTransactions: CashFlowTransaction[] = [
    {
      id: 'cf-1',
      tanggal: '18/11/2026',
      referensi: 'CF-POS-001',
      deskripsi: 'Penjualan Tunai POS INV-001',
      kategori: 'penjualan_tunai',
      unit_usaha: 'Retail Toko',
      kas_masuk: 120000,
      kas_keluar: 0,
      saldo_berjalan: 120000,
      reference_id: 'sale-1',
      direction: 'in',
    },
    {
      id: 'cf-2',
      tanggal: '18/11/2026',
      referensi: 'CF-POS-002',
      deskripsi: 'Penjualan Tunai POS INV-002',
      kategori: 'PENJUALAN_POS',
      unit_usaha: 'Retail Toko',
      kas_masuk: 80000,
      kas_keluar: 0,
      saldo_berjalan: 200000,
      reference_id: 'sale-2',
      direction: 'in',
    },
    {
      id: 'cf-3',
      tanggal: '19/11/2026',
      referensi: 'CF-ANG-001',
      deskripsi: 'Angsuran Pinjaman LOAN-001 bln ke-2',
      kategori: 'angsuran_pinjaman',
      unit_usaha: 'Simpan Pinjam',
      kas_masuk: 550000,
      kas_keluar: 0,
      saldo_berjalan: 750000,
      reference_id: 'loan-1',
      direction: 'in',
    },
    {
      id: 'cf-4',
      tanggal: '19/11/2026',
      referensi: 'CF-KLR-001',
      deskripsi: 'Kliring Pengunduran Diri Anggota',
      kategori: 'KLIRING_ANGGOTA_KELUAR',
      unit_usaha: 'Simpan Pinjam',
      kas_masuk: 0,
      kas_keluar: 420000,
      saldo_berjalan: 330000,
      reference_id: 'mem-1',
      direction: 'out',
    },
  ];

  const sampleCashFlowData = {
    inflowTotal: 750000,
    outflowTotal: 420000,
    netCashflow: 330000,
    transactions: sampleTransactions,
  };

  it('merges raw category variants into normalized options with summed counts, badge styling, and alphabetical sorting', () => {
    expect(getNormalizedCategoryLabel('penjualan_tunai')).toBe('Penjualan POS');
    expect(getNormalizedCategoryLabel('PENJUALAN_POS')).toBe('Penjualan POS');
    expect(getNormalizedCategoryLabel('angsuran_pinjaman')).toBe('Angsuran Pinjaman');
    expect(getNormalizedCategoryLabel('KLIRING_ANGGOTA_KELUAR')).toBe('Kliring Anggota Keluar');

    const options = buildCashFlowCategoryOptions(sampleTransactions);

    expect(options).toEqual([
      {
        label: 'Angsuran Pinjaman',
        count: 1,
        bg: 'bg-amber-50',
        text: 'text-amber-800',
      },
      {
        label: 'Kliring Anggota Keluar',
        count: 1,
        bg: 'bg-rose-50 border border-rose-200',
        text: 'text-rose-700',
      },
      {
        label: 'Penjualan POS',
        count: 2,
        bg: 'bg-emerald-50',
        text: 'text-emerald-800',
      },
    ]);
  });

  it('filters cash flow transactions by multiple selected categories and combines with search query', () => {
    expect(filterCashFlowTransactions(sampleTransactions, '', [])).toHaveLength(4);

    const multiCategoryFiltered = filterCashFlowTransactions(sampleTransactions, '', [
      'Angsuran Pinjaman',
      'Kliring Anggota Keluar',
    ]);
    expect(multiCategoryFiltered.map((t) => t.referensi)).toEqual([
      'CF-ANG-001',
      'CF-KLR-001',
    ]);

    // Combines multi-category filter with search query matching normalized label or description
    const combinedWithDesc = filterCashFlowTransactions(
      sampleTransactions,
      'LOAN-001',
      ['Angsuran Pinjaman', 'Kliring Anggota Keluar']
    );
    expect(combinedWithDesc.map((t) => t.referensi)).toEqual(['CF-ANG-001']);

    const combinedWithNormalizedCat = filterCashFlowTransactions(
      sampleTransactions,
      'Penjualan POS',
      ['Penjualan POS', 'Angsuran Pinjaman']
    );
    expect(combinedWithNormalizedCat.map((t) => t.referensi)).toEqual([
      'CF-POS-001',
      'CF-POS-002',
    ]);
  });

  it('builds Excel export sheet rows reflecting filtered transactions, metadata row, normalized category, and filtered TOTAL', () => {
    const filtered = filterCashFlowTransactions(sampleTransactions, '', [
      'Angsuran Pinjaman',
      'Kliring Anggota Keluar',
    ]);

    const rows = buildCashFlowExportSheetRows({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      transactions: filtered,
      inflowTotal: 550000,
      outflowTotal: 420000,
      netCashflow: 130000,
      selectedCategories: ['Angsuran Pinjaman', 'Kliring Anggota Keluar'],
      searchQuery: '',
    });

    expect(rows[0]).toEqual(['LAPORAN ARUS KAS SIMKOP']);
    expect(rows[1]).toEqual(['Periode: 2026-11-01 s/d 2026-11-30']);
    expect(rows[2]).toEqual(['Filter Kategori: Angsuran Pinjaman, Kliring Anggota Keluar']);
    expect(rows[3]).toEqual([]);
    expect(rows[4]).toEqual([
      'Tanggal',
      'Referensi',
      'Deskripsi',
      'Kategori',
      'Unit',
      'Kas Masuk',
      'Kas Keluar',
      'Saldo Berjalan',
    ]);
    expect(rows[5][1]).toBe('CF-ANG-001');
    expect(rows[5][3]).toBe('Angsuran Pinjaman');
    expect(rows[6][1]).toBe('CF-KLR-001');
    expect(rows[6][3]).toBe('Kliring Anggota Keluar');
    expect(rows).toHaveLength(8);
    expect(rows[7]).toEqual(['', '', '', '', 'TOTAL', 550000, 420000, 130000]);
  });

  it('renders "Semua Kategori" dropdown trigger by default without active filter chips', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialCashFlowData={sampleCashFlowData}
        />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="cashflow-category-filter-trigger"');
    expect(html).toContain('Semua Kategori');
    expect(html).not.toContain('data-testid="cashflow-category-filter-menu"');
    expect(html).not.toContain('data-testid="cashflow-active-category-chips"');
    expect(html).toContain('4 transaksi');
    expect(html).toContain('CF-POS-001');
    expect(html).toContain('CF-POS-002');
    expect(html).toContain('CF-ANG-001');
    expect(html).toContain('CF-KLR-001');
  });

  it('renders category checkbox dropdown menu with Pilih Semua, normalized labels, and counts when open', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialCashFlowData={sampleCashFlowData}
          initialCategoryDropdownOpen={true}
          initialSelectedCategories={['Penjualan POS']}
        />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="cashflow-category-filter-menu"');
    expect(html).toContain('Pilih Kategori Mutasi');
    expect(html).toContain('Pilih Semua');
    expect(html).toContain('Reset');
    expect(html).toContain('1 Kategori Dipilih');
    expect(html).toContain('Angsuran Pinjaman');
    expect(html).toContain('Kliring Anggota Keluar');
    expect(html).toContain('Penjualan POS');
    expect(html).toContain('>2</span>');
    expect(html).toContain('>1</span>');
  });

  it('filters table rows, renders active category chips, and updates tfoot TOTAL while keeping overall KPI cards', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialCashFlowData={sampleCashFlowData}
          initialSelectedCategories={['Angsuran Pinjaman', 'Kliring Anggota Keluar']}
        />
      </MemoryRouter>
    );

    expect(html).toContain('2 Kategori Dipilih');
    expect(html).toContain('2 / 4 transaksi');
    expect(html).toContain('data-testid="cashflow-active-category-chips"');
    expect(html).toContain('Hapus Semua Filter');
    expect(html).toContain('Hapus filter kategori Angsuran Pinjaman');
    expect(html).toContain('Hapus filter kategori Kliring Anggota Keluar');

    // Only matching transactions appear in table
    expect(html).toContain('CF-ANG-001');
    expect(html).toContain('CF-KLR-001');
    expect(html).not.toContain('CF-POS-001');
    expect(html).not.toContain('CF-POS-002');

    // Top KPI cards continue displaying overall period totals
    expect(html).toContain('750.000');
    expect(html).toContain('330.000');

    // Table footer TOTAL displays filtered totals
    const tfootMatch = html.match(/<tfoot[\s\S]*?<\/tfoot>/);
    expect(tfootMatch).not.toBeNull();
    const tfootHtml = tfootMatch![0];
    expect(tfootHtml).toContain('TOTAL');
    expect(tfootHtml).toContain('(Terfilter — 2 transaksi)');
    expect(tfootHtml).toContain('550.000');
    expect(tfootHtml).toContain('420.000');
    expect(tfootHtml).toContain('130.000');
  });

  it('renders category-specific empty state and omits tfoot when selected categories match zero rows', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialCashFlowData={sampleCashFlowData}
          initialSelectedCategories={['Beban Operasional']}
        />
      </MemoryRouter>
    );

    expect(html).toContain('1 Kategori Dipilih');
    expect(html).toContain('0 / 4 transaksi');
    expect(html).toContain('Tidak ada mutasi arus kas untuk kategori yang dipilih');
    expect(html).not.toMatch(/<tfoot[\s\S]*?<\/tfoot>/);
  });
});

describe('Pre-Period Opening Balance & Cumulative Vault Balance', () => {
  const createStatefulMockFrom = (
    allCfRows: any[],
    depositTxs: any[] = [],
    allSalesRows: any[] = []
  ) => {
    return (table: string) => {
      if (table === 'store_credit_payments') {
        return {
          select: vi.fn().mockReturnValue({
            order: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      }
      if (table === 'deposit_transactions') {
        return {
          select: vi.fn().mockImplementation(() => ({
            range: vi.fn().mockResolvedValue({ data: depositTxs, error: null }),
            in: vi.fn().mockResolvedValue({ data: [], error: null }),
          })),
        };
      }
      if (table === 'member_deposits' || table === 'lebaran_disbursement_cycles') {
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({ data: [], error: null }),
            in: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      }
      if (table === 'sales') {
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({ data: [], error: null }),
            lt: vi.fn().mockImplementation((_col: string, boundary: string) => {
              const filtered = allSalesRows.filter(
                (r) =>
                  String(r.created_at || '') < boundary &&
                  r.sale_status === 'completed' &&
                  Number(r.paid_cash || 0) > 0
              );
              const builder: any = {
                eq: vi.fn().mockReturnThis(),
                gt: vi.fn().mockReturnThis(),
                order: vi.fn().mockReturnThis(),
                range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                  data: filtered.slice(from, to + 1),
                  error: null,
                })),
              };
              return builder;
            }),
            gte: vi.fn().mockImplementation((_col: string, sVal: string) => ({
              lte: vi.fn().mockImplementation((_col2: string, eVal: string) => ({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockResolvedValue({
                    data: allSalesRows.filter(
                      (r) =>
                        String(r.created_at || '') >= sVal &&
                        String(r.created_at || '') <= eVal &&
                        r.sale_status === 'completed' &&
                        Number(r.paid_cash || 0) > 0
                    ),
                    error: null,
                  }),
                }),
              })),
            })),
          }),
        };
      }
      if (table === 'cash_flow') {
        return {
          select: vi.fn().mockImplementation((cols: string) => {
            if (cols === '*') {
              return {
                eq: vi.fn().mockImplementation((col: string, val: any) => {
                  const matched = allCfRows.filter((r) => r[col] === val);
                  return {
                    order: vi.fn().mockResolvedValue({ data: matched, error: null }),
                    then: (resolve: any) => resolve({ data: matched, error: null }),
                  };
                }),
              };
            }
            return {
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: allCfRows.slice(from, to + 1),
                error: null,
              })),
              lt: vi.fn().mockImplementation((col: string, boundary: string) => {
                const prior = allCfRows.filter((r) => {
                  const val =
                    col === 'transaction_date'
                      ? String(r.transaction_date || String(r.created_at || '').slice(0, 10))
                      : String(r[col] || r.created_at || '');
                  return val < boundary;
                });
                return {
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                      data: prior.slice(from, to + 1),
                      error: null,
                    })),
                  }),
                };
              }),
              gte: vi.fn().mockImplementation((col: string, sVal: string) => ({
                lte: vi.fn().mockImplementation((col2: string, eVal: string) => ({
                  order: vi.fn().mockImplementation(async () => ({
                    data: allCfRows.filter((r) => {
                      const v1 =
                        col === 'transaction_date'
                          ? String(r.transaction_date || String(r.created_at || '').slice(0, 10))
                          : String(r[col] || r.created_at || '');
                      const v2 =
                        col2 === 'transaction_date'
                          ? String(r.transaction_date || String(r.created_at || '').slice(0, 10))
                          : String(r[col2] || r.created_at || '');
                      return v1 >= sVal && v2 <= eVal;
                    }),
                    error: null,
                  })),
                })),
              })),
            };
          }),
        };
      }
      return {
        select: vi.fn().mockReturnValue({
          range: vi.fn().mockResolvedValue({ data: [], error: null }),
        }),
      };
    };
  };

  it('computes pure helpers buildStartDateBoundaryIso, formatDateDdMmYyyy, and computeOpeningBalanceFromRows accurately', () => {
    expect(buildStartDateBoundaryIso('2026-11-01')).toBe('2026-11-01T00:00:00.000Z');
    expect(buildStartDateBoundaryIso('2026-11-01T00:00:00.000Z')).toBe('2026-11-01T00:00:00.000Z');
    expect(buildStartDateBoundaryIso('')).toBe('');

    expect(formatDateDdMmYyyy('2026-11-01')).toBe('01/11/2026');
    expect(formatDateDdMmYyyy('2026-03-01T00:00:00.000Z')).toBe('01/03/2026');

    const opening = computeOpeningBalanceFromRows(
      [
        {
          id: 'cf-open',
          direction: 'in',
          category: 'SALDO_AWAL_SIMPANAN',
          amount: 25640000,
          created_at: '2026-03-01T00:00:00.000Z',
        },
        {
          id: 'cf-dup-1',
          direction: 'out',
          category: 'KLIRING_ANGGOTA_KELUAR',
          amount: 5000000,
          reference_id: 'mem-1',
          created_at: '2026-06-10T10:00:00.000Z',
        },
        {
          id: 'cf-dup-2',
          direction: 'out',
          category: 'KLIRING_ANGGOTA_KELUAR',
          amount: 5000000,
          reference_id: 'mem-1',
          created_at: '2026-06-10T10:00:00.000Z',
        },
      ],
      [
        { id: 'sale-unsynced', paid_cash: 150000 },
      ]
    );
    expect(opening).toBe(20790000);
  });

  it('Scenario 1 (cut-off date 2026-03-01..2026-03-01): classifies period-start SALDO_AWAL_SIMPANAN into openingBalance Rp 25.640.000 with inflowTotal 0 and closingBalance Rp 25.640.000', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: 'cf-cutoff-mar',
          created_at: '2026-03-01T00:00:00.000Z',
          category: 'SALDO_AWAL_SIMPANAN',
          direction: 'in',
          amount: 25640000,
          reference_id: null,
        },
      ];
      const depositTxs = [
        {
          id: 'tx-open-mar',
          member_deposit_id: 'md-1',
          transaction_type: 'deposit',
          amount: 25640000,
          for_year: 2026,
          for_month: 2,
          description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
          created_at: '2026-03-01T00:00:00.000Z',
        },
      ];
      (supabase.from as any).mockImplementation(createStatefulMockFrom(cfRows, depositTxs));

      const report = await getCashFlowReport('2026-03-01', '2026-03-01', 'all');
      expect(report.openingBalance).toBe(25640000);
      expect(report.prePeriodOpeningBalance).toBe(0);
      expect(report.inflowTotal).toBe(0);
      expect(report.outflowTotal).toBe(0);
      expect(report.netCashflow).toBe(0);
      expect(report.closingBalance).toBe(25640000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        isOpeningRow: true,
        kas_masuk: 0,
        kas_keluar: 0,
        saldo_berjalan: 25640000,
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('Scenario 2 (2026-11-01..2026-11-20 with empty period): carries forward Rp 25.640.000 openingBalance so closingBalance stays Rp 25.640.000', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: 'cf-cutoff-mar',
          created_at: '2026-03-01T00:00:00.000Z',
          category: 'SALDO_AWAL_SIMPANAN',
          direction: 'in',
          amount: 25640000,
          reference_id: null,
        },
      ];
      const depositTxs = [
        {
          id: 'tx-open-mar',
          member_deposit_id: 'md-1',
          transaction_type: 'deposit',
          amount: 25640000,
          for_year: 2026,
          for_month: 2,
          description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
          created_at: '2026-03-01T00:00:00.000Z',
        },
      ];
      (supabase.from as any).mockImplementation(createStatefulMockFrom(cfRows, depositTxs));

      const report = await getCashFlowReport('2026-11-01', '2026-11-20', 'all');
      expect(report.openingBalance).toBe(25640000);
      expect(report.inflowTotal).toBe(0);
      expect(report.outflowTotal).toBe(0);
      expect(report.netCashflow).toBe(0);
      expect(report.closingBalance).toBe(25640000);
      expect(report.transactions).toEqual([]);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('Scenario 3 (period mutations + prior clearance dedup): starts saldo_berjalan from deduplicated openingBalance and updates closingBalance', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: 'cf-cutoff-mar',
          created_at: '2026-03-01T00:00:00.000Z',
          category: 'SALDO_AWAL_SIMPANAN',
          direction: 'in',
          amount: 25640000,
          reference_id: null,
        },
        {
          id: 'cf-prior-kliring-1',
          created_at: '2026-06-15T10:00:00.000Z',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 5000000,
          reference_id: 'mem-resign-1',
        },
        {
          id: 'cf-prior-kliring-2',
          created_at: '2026-06-15T10:00:00.000Z',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 5000000,
          reference_id: 'mem-resign-1',
        },
        {
          id: 'cf-nov-in-1',
          created_at: '2026-11-05T09:00:00.000Z',
          category: 'angsuran_pinjaman',
          direction: 'in',
          amount: 1000000,
          description: 'Angsuran Pinjaman Nov',
          reference_id: 'loan-nov-1',
        },
        {
          id: 'cf-nov-out-1',
          created_at: '2026-11-10T11:00:00.000Z',
          category: 'beban_operasional',
          direction: 'out',
          amount: 400000,
          description: 'Listrik & Operasional Nov',
          reference_id: null,
        },
      ];
      const depositTxs = [
        {
          id: 'tx-open-mar',
          member_deposit_id: 'md-1',
          transaction_type: 'deposit',
          amount: 25640000,
          for_year: 2026,
          for_month: 2,
          description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
          created_at: '2026-03-01T00:00:00.000Z',
        },
      ];
      (supabase.from as any).mockImplementation(createStatefulMockFrom(cfRows, depositTxs));

      const report = await getCashFlowReport('2026-11-01', '2026-11-20', 'all');
      expect(report.openingBalance).toBe(20640000);
      expect(report.inflowTotal).toBe(1000000);
      expect(report.outflowTotal).toBe(400000);
      expect(report.netCashflow).toBe(600000);
      expect(report.closingBalance).toBe(21240000);
      expect(report.transactions).toHaveLength(2);
      expect(report.transactions[0].saldo_berjalan).toBe(21640000);
      expect(report.transactions[1].saldo_berjalan).toBe(21240000);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('UI SSR (empty November period): renders Rp 0 period totals alongside Rp 25.640.000 Vault Balance, opening subtext, badge, and empty-state note', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-01"
          initialEndDate="2026-11-20"
          initialCashFlowData={{
            openingBalance: 25640000,
            inflowTotal: 0,
            outflowTotal: 0,
            netCashflow: 0,
            closingBalance: 25640000,
            transactions: [],
          }}
        />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="vault-balance-value"');
    expect(html).toContain('Rp 25.640.000');
    expect(html).toContain('data-testid="vault-opening-balance-subtext"');
    expect(html).toContain('Saldo awal s/d 01/11/2026: Rp 25.640.000');
    expect(html).toContain('data-testid="cashflow-opening-balance-badge"');
    expect(html).toContain('Saldo Awal Sebelum Periode: Rp 25.640.000');
    expect(html).toContain('data-testid="cashflow-empty-vault-note"');
    expect(html).toContain('Tidak ada transaksi pada periode ini — Saldo Kas Brankas tetap Rp 25.640.000');
  });

  it('UI SSR (transactions present & negative balance styling): renders carry-forward row on page 1, cumulative tfoot, and rose colors when deficit', () => {
    const positiveHtml = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-01"
          initialEndDate="2026-11-20"
          initialCashFlowData={{
            openingBalance: 20640000,
            inflowTotal: 1000000,
            outflowTotal: 400000,
            netCashflow: 600000,
            closingBalance: 21240000,
            transactions: [
              {
                id: 'tx-nov-1',
                tanggal: '5/11/2026',
                referensi: 'CF-NOV1',
                deskripsi: 'Angsuran Pinjaman Nov',
                kategori: 'angsuran_pinjaman',
                unit_usaha: 'Umum',
                kas_masuk: 1000000,
                kas_keluar: 0,
                saldo_berjalan: 21640000,
                direction: 'in',
                created_at: '2026-11-05T09:00:00.000Z',
              },
              {
                id: 'tx-nov-2',
                tanggal: '10/11/2026',
                referensi: 'CF-NOV2',
                deskripsi: 'Listrik & Operasional Nov',
                kategori: 'beban_operasional',
                unit_usaha: 'Umum',
                kas_masuk: 0,
                kas_keluar: 400000,
                saldo_berjalan: 21240000,
                direction: 'out',
                created_at: '2026-11-10T11:00:00.000Z',
              },
            ],
          }}
        />
      </MemoryRouter>
    );

    expect(positiveHtml).toContain('data-testid="cashflow-opening-balance-row"');
    expect(positiveHtml).toContain('SALDO-AWAL');
    expect(positiveHtml).toContain('Saldo Awal Kumulatif Sebelum Periode (01/11/2026)');
    expect(positiveHtml).toContain('Rp 20.640.000');
    const tfootMatch = positiveHtml.match(/<tfoot[\s\S]*?<\/tfoot>/);
    expect(tfootMatch).not.toBeNull();
    expect(tfootMatch![0]).toContain('Rp 21.240.000');

    const negativeHtml = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-01"
          initialEndDate="2026-11-20"
          initialCashFlowData={{
            openingBalance: 1000000,
            inflowTotal: 0,
            outflowTotal: 2500000,
            netCashflow: -2500000,
            closingBalance: -1500000,
            transactions: [
              {
                id: 'tx-def-1',
                tanggal: '10/11/2026',
                referensi: 'CF-DEF1',
                deskripsi: 'Penarikan Simpanan Besar',
                kategori: 'penarikan_simpanan',
                unit_usaha: 'Umum',
                kas_masuk: 0,
                kas_keluar: 2500000,
                saldo_berjalan: -1500000,
                direction: 'out',
                created_at: '2026-11-10T11:00:00.000Z',
              },
            ],
          }}
        />
      </MemoryRouter>
    );

    expect(negativeHtml).toContain('border-rose-200');
    expect(negativeHtml).toContain('text-rose-700');
    expect(negativeHtml).toContain('text-rose-600');
    expect(negativeHtml).toContain('-1.500.000');
  });

  it('Excel export helper includes opening balance metadata and SALDO-AWAL carry-forward row when openingBalance is non-zero', () => {
    const rows = buildCashFlowExportSheetRows({
      startDate: '2026-11-01',
      endDate: '2026-11-20',
      openingBalance: 25640000,
      transactions: [
        {
          id: 'cf-nov-1',
          tanggal: '5/11/2026',
          referensi: 'CF-NOV1',
          deskripsi: 'Angsuran Pinjaman Nov',
          kategori: 'angsuran_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 1000000,
          kas_keluar: 0,
          saldo_berjalan: 26640000,
        },
      ],
      inflowTotal: 1000000,
      outflowTotal: 0,
      netCashflow: 26640000,
    });

    expect(rows[0]).toEqual(['LAPORAN ARUS KAS SIMKOP']);
    expect(rows[1]).toEqual(['Periode: 2026-11-01 s/d 2026-11-20']);
    expect(rows[2]).toEqual(['Saldo Awal Sebelum Periode (< 01/11/2026): Rp 25.640.000']);
    expect(rows[3]).toEqual([]);
    expect(rows[4]).toEqual([
      'Tanggal',
      'Referensi',
      'Deskripsi',
      'Kategori',
      'Unit',
      'Kas Masuk',
      'Kas Keluar',
      'Saldo Berjalan',
    ]);
    expect(rows[5]).toEqual([
      '< 01/11/2026',
      'SALDO-AWAL',
      'Saldo Awal Kumulatif Sebelum Periode (01/11/2026)',
      'Saldo Bawaan',
      'Semua Unit',
      0,
      0,
      25640000,
    ]);
    expect(rows[6][1]).toBe('CF-NOV1');
    expect(rows[7]).toEqual(['', '', '', '', 'TOTAL', 1000000, 0, 26640000]);
  });

  it('renders PEMBAGIAN_SHU_RAT category badge as "Pembagian SHU (RAT)"', () => {
    const html = renderToStaticMarkup(<KategoriBadge kategori="PEMBAGIAN_SHU_RAT" />);
    expect(html).toContain('Pembagian SHU (RAT)');
    expect(html).toContain('bg-purple-50');
    expect(html).toContain('text-purple-800');
  });

  it('renders CLOSED fiscal year lock badge & banner when initialClosedFiscalYear is provided', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialStartDate="2026-01-01"
          initialEndDate="2026-12-31"
          initialClosedFiscalYear={{
            id: 'close-2026',
            fiscal_year: 2026,
            closing_date: '2026-12-31',
            opening_next_year_date: '2027-01-01',
            closing_cash_balance: 50_000_000,
            closing_loan_receivable: 15_000_000,
            closing_store_receivable: 2_000_000,
            closing_member_savings: 40_000_000,
            net_shu_amount: 10_000_000,
            reserve_fund_amount: 4_000_000,
            member_shu_total: 6_000_000,
            other_fund_amount: 0,
            payout_method: 'CASH_PAYOUT',
            status: 'CLOSED',
            executed_at: '2026-12-31T23:59:00Z',
          }}
        />
      </MemoryRouter>
    );

    expect(html).toContain('Periode Fiskal: Tahun Buku 2026');
    expect(html).toContain('CLOSED');
    expect(html).toContain('data-testid="fiscal-year-closed-banner"');
    expect(html).toContain('/admin/tutup-buku');
  });

  it('renders KOREKSI_PEMBATALAN badge as "Koreksi / Pembatalan" with rose styling and integrates into multi-category filter', () => {
    const html = renderToStaticMarkup(<KategoriBadge kategori="KOREKSI_PEMBATALAN" />);
    expect(html).toContain('Koreksi / Pembatalan');
    expect(html).toContain('bg-rose-50');
    expect(html).toContain('text-rose-700');
    expect(html).toContain('border-rose-200');
    expect(getNormalizedCategoryLabel('KOREKSI_PEMBATALAN')).toBe('Koreksi / Pembatalan');
    expect(getNormalizedCategoryLabel('koreksi_pembatalan')).toBe('Koreksi / Pembatalan');

    const sampleTxs: CashFlowTransaction[] = [
      {
        id: 'cf-setoran-1',
        tanggal: '20/11/2026',
        referensi: 'CF-SET00001',
        deskripsi: 'Setoran Simpanan Wajib [Nov 2026] — 00060019 - DONNY ILHAM PAMBUDI',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 200000,
        kas_keluar: 0,
        saldo_berjalan: 17840000,
        direction: 'in',
        created_at: '2026-11-20T09:00:00.000Z',
      },
      {
        id: 'cf-batal-1',
        tanggal: '21/11/2026',
        referensi: 'CF-BAT00001',
        deskripsi:
          'Pembatalan Setoran Simpanan Wajib [Nov 2026] — 00060019 - DONNY ILHAM PAMBUDI | Alasan: "Salah input bulan" (Oleh: Admin)',
        kategori: 'KOREKSI_PEMBATALAN',
        unit_usaha: 'Umum',
        kas_masuk: 0,
        kas_keluar: 200000,
        saldo_berjalan: 17640000,
        direction: 'out',
        created_at: '2026-11-21T10:00:00.000Z',
      },
    ];

    const options = buildCashFlowCategoryOptions(sampleTxs);
    expect(options.map((o) => o.label)).toContain('Koreksi / Pembatalan');

    const filtered = filterCashFlowTransactions(sampleTxs, '', ['Koreksi / Pembatalan']);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('cf-batal-1');
  });

  it('getCashFlowReport preserves original Setoran Simpanan row alongside KOREKSI_PEMBATALAN reversal entry and updates running balance', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const priorCfRows = [
        {
          id: 'cf-open-base',
          created_at: '2026-03-01T00:00:00.000Z',
          category: 'SALDO_AWAL_SIMPANAN',
          direction: 'in',
          amount: 17640000,
          reference_id: null,
        },
      ];
      const periodCfRows = [
        {
          id: 'cf-setoran-nov26',
          created_at: '2026-11-20T08:00:00.000Z',
          category: 'Setoran Simpanan',
          direction: 'in',
          amount: 200000,
          reference_id: 'tx-donny-nov26',
          description: 'Setoran Simpanan Wajib [Nov 2026] — 00060019 - DONNY ILHAM PAMBUDI',
        },
        {
          id: 'cf-reversal-nov26',
          created_at: '2026-11-21T10:00:00.000Z',
          category: 'KOREKSI_PEMBATALAN',
          direction: 'out',
          amount: 200000,
          reference_id: 'tx-donny-nov26',
          description:
            'Pembatalan Setoran Simpanan Wajib [Nov 2026] — 00060019 - DONNY ILHAM PAMBUDI | Alasan: "Salah input bulan" (Oleh: Admin)',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return { eq: vi.fn().mockResolvedValue({ data: priorCfRows, error: null }) };
              }
              return {
                lt: vi.fn().mockReturnValue({
                  order: vi.fn().mockResolvedValue({ data: priorCfRows, error: null }),
                }),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: periodCfRows, error: null }),
                  }),
                }),
                range: vi.fn().mockResolvedValue({ data: [...priorCfRows, ...periodCfRows], error: null }),
              };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'tx-open-1',
                    member_deposit_id: 'md-1',
                    transaction_type: 'deposit',
                    amount: 17640000,
                    for_year: 2026,
                    for_month: 2,
                    description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
                    created_at: '2026-03-01T00:00:00.000Z',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.openingBalance).toBe(17640000);
      expect(report.inflowTotal).toBe(200000);
      expect(report.outflowTotal).toBe(200000);
      expect(report.closingBalance).toBe(17640000);
      expect(report.transactions).toHaveLength(2);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'Setoran Simpanan',
        kas_masuk: 200000,
        saldo_berjalan: 17840000,
      });
      expect(report.transactions[1]).toMatchObject({
        kategori: 'KOREKSI_PEMBATALAN',
        kas_keluar: 200000,
        saldo_berjalan: 17640000,
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getShuEstimation excludes KOREKSI_PEMBATALAN from opex calculation', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({
                      data: [
                        { amount: 200000, category: 'KOREKSI_PEMBATALAN', direction: 'out' },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(shu.opex).toBe(0);
      expect(shu.estimatedShu).toBe(0);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getCashFlowReport backfills SETORAN_ANGGOTA (CF-CF7E7572) with deposit type components, supports search & Excel export, and renders components cleanly without ellipsis truncation', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: 'cf7e7572-1111-4000-8000-000000000001',
          created_at: '2026-11-21T08:00:05.000Z',
          category: 'SETORAN_ANGGOTA',
          direction: 'in',
          amount: 350000,
          reference_id: 'KW-SETOR-20261121-1837',
          description:
            'Setoran Anggota ZUH RISSA NUR (00060124) - Tunai [KW-SETOR-20261121-1837]',
        },
      ];
      const depositTxs = [
        {
          id: 'tx-zuh-w',
          member_deposit_id: 'md-zuh-w',
          transaction_type: 'deposit',
          amount: 200000,
          reference_no: 'KW-SETOR-20261121-1837',
          payment_method: 'tunai',
          description: 'Setoran Simpanan Wajib (Nov 2026)',
          created_at: '2026-11-21T08:00:00.000Z',
        },
        {
          id: 'tx-zuh-b',
          member_deposit_id: 'md-zuh-b',
          transaction_type: 'deposit',
          amount: 50000,
          reference_no: 'KW-SETOR-20261121-1837',
          payment_method: 'tunai',
          description: 'Setoran Simpanan Belanja (Nov 2026)',
          created_at: '2026-11-21T08:00:01.000Z',
        },
        {
          id: 'tx-zuh-l',
          member_deposit_id: 'md-zuh-l',
          transaction_type: 'deposit',
          amount: 100000,
          reference_no: 'KW-SETOR-20261121-1837',
          payment_method: 'tunai',
          description: 'Setoran Simpanan Lebaran (Nov 2026)',
          created_at: '2026-11-21T08:00:02.000Z',
        },
      ];
      const memberDeposits = [
        { id: 'md-zuh-w', member_id: 'mem-zuh', deposit_type_id: 'dt-wajib' },
        { id: 'md-zuh-b', member_id: 'mem-zuh', deposit_type_id: 'dt-belanja' },
        { id: 'md-zuh-l', member_id: 'mem-zuh', deposit_type_id: 'dt-lebaran' },
      ];
      const depositTypes = [
        { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' },
        { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja' },
        { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran' },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return { eq: vi.fn().mockResolvedValue({ data: [], error: null }) };
              }
              return {
                range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                  data: cfRows.slice(from, to + 1),
                  error: null,
                })),
                lt: vi.fn().mockReturnValue({
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockImplementation(async () => ({
                      data: [...cfRows],
                      error: null,
                    })),
                  }),
                }),
              };
            }),
            update: vi.fn((payload: any) => ({
              eq: vi.fn(async (_col: string, id: string) => {
                const row = cfRows.find((r) => r.id === id);
                if (row && typeof payload.description === 'string') {
                  row.description = payload.description;
                }
                return { data: null, error: null };
              }),
            })),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockImplementation(() => ({
              in: vi.fn().mockImplementation(async (col: string, vals: any[]) => ({
                data: depositTxs.filter((tx: any) => vals.includes(tx[col])),
                error: null,
              })),
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: depositTxs.slice(from, to + 1),
                error: null,
              })),
            })),
          };
        }
        if (table === 'member_deposits') {
          return {
            select: vi.fn().mockImplementation(() => ({
              in: vi.fn().mockImplementation(async (col: string, vals: any[]) => ({
                data: memberDeposits.filter((md: any) => vals.includes(md[col])),
                error: null,
              })),
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: memberDeposits.slice(from, to + 1),
                error: null,
              })),
            })),
          };
        }
        if (table === 'deposit_types') {
          return {
            select: vi.fn().mockImplementation(() => ({
              in: vi.fn().mockImplementation(async (col: string, vals: any[]) => ({
                data: depositTypes.filter((dt: any) => vals.includes(dt[col])),
                error: null,
              })),
              range: vi.fn().mockResolvedValue({ data: depositTypes, error: null }),
            })),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({ data: [], error: null }),
            order: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.transactions).toHaveLength(1);
      const expectedDesc =
        'Setoran Anggota (Wajib, Belanja, Lebaran) — ZUH RISSA NUR (00060124) - Tunai [KW-SETOR-20261121-1837]';
      expect(report.transactions[0]).toMatchObject({
        referensi: 'CF-CF7E7572',
        kategori: 'SETORAN_ANGGOTA',
        deskripsi: expectedDesc,
      });

      // Search box filtering matches deposit type component keywords
      expect(filterCashFlowTransactions(report.transactions, 'Lebaran', [])).toHaveLength(1);
      expect(filterCashFlowTransactions(report.transactions, 'Belanja', [])).toHaveLength(1);
      expect(filterCashFlowTransactions(report.transactions, 'Pokok', [])).toHaveLength(0);

      // Excel export outputs full enriched description
      const sheetRows = buildCashFlowExportSheetRows({
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        transactions: report.transactions,
        inflowTotal: report.inflowTotal,
        outflowTotal: report.outflowTotal,
        netCashflow: report.netCashflow,
      });
      const txRow = sheetRows.find((r) => r[1] === 'CF-CF7E7572');
      expect(txRow?.[2]).toBe(expectedDesc);

      // UI SSR renders full description with line-clamp-2 (not truncate on td), tooltip title, and deposit component badges
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <LaporanKeuangan
            initialActiveTab="cashflow"
            initialStartDate="2026-11-01"
            initialEndDate="2026-11-30"
            initialCashFlowData={report}
          />
        </MemoryRouter>
      );

      expect(html).toContain('CF-CF7E7572');
      expect(html).toContain(`title="${expectedDesc}"`);
      expect(html).toContain('line-clamp-2');
      expect(html).toContain('data-testid="cashflow-deposit-components"');
      expect(html).toContain('Jenis Simpanan:');
      expect(html).toContain('>Wajib</span>');
      expect(html).toContain('>Belanja</span>');
      expect(html).toContain('>Lebaran</span>');
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it("getCashFlowReport('2026-01-01', '2026-12-31', 'all') backfills missed Jan-26 Rp 200.000 matrix deposit for BAGUS BUDI PRASETYO (00050543) alongside SALDO_AWAL_SIMPANAN Rp 24.040.000 totaling Rp 24.240.000", async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows: any[] = [
        {
          id: 'cf-saldo-awal-1',
          created_at: '2026-03-01T00:00:00.000Z',
          category: 'SALDO_AWAL_SIMPANAN',
          direction: 'in',
          amount: 24040000,
          reference_id: null,
          description:
            'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)',
        },
      ];
      const depositTxs = [
        {
          id: 'tx-opening-all',
          member_deposit_id: 'md-bagus-wajib',
          transaction_type: 'deposit',
          amount: 24040000,
          for_month: 2,
          for_year: 2026,
          description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
          created_at: '2026-03-01T00:00:00.000Z',
        },
        {
          id: 'tx-bagus-jan26',
          member_deposit_id: 'md-bagus-wajib',
          transaction_type: 'deposit',
          amount: 200000,
          for_month: 1,
          for_year: 2026,
          description: 'Setoran Matriks WAJIB Jan 2026',
          reference_no: null,
          payment_method: 'tunai',
          created_at: '2026-11-21T10:00:00.000Z',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'system_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: { key: 'initial_savings_effective_date', value: '2026-03-01' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({
                      data: cfRows.filter((r) => r.category === 'SALDO_AWAL_SIMPANAN'),
                      error: null,
                    }),
                  }),
                };
              }
              return {
                range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                  data: cfRows.slice(from, to + 1),
                  error: null,
                })),
                lt: vi.fn().mockReturnValue({
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockImplementation(async () => ({
                      data: [...cfRows],
                      error: null,
                    })),
                  }),
                }),
              };
            }),
            insert: vi.fn().mockImplementation(async (rows: any[]) => {
              const items = Array.isArray(rows) ? rows : [rows];
              for (const r of items) {
                cfRows.push({ id: `cf-inserted-${cfRows.length + 1}`, ...r });
              }
              return { data: items, error: null };
            }),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: depositTxs.slice(from, to + 1),
                error: null,
              })),
            }),
          };
        }
        if (table === 'member_deposits') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({
                data: [{ id: 'md-bagus-wajib', balance: 3400000 }],
                error: null,
              }),
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'md-bagus-wajib',
                    member_id: 'm-bagus',
                    deposit_type_id: 'dt-wajib',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'm-bagus', nrp: '00050543', nama: 'BAGUS BUDI PRASETYO' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'deposit_types') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({ data: [], error: null }),
            order: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      });

      const report = await getCashFlowReport('2026-01-01', '2026-12-31', 'all');
      expect(report.transactions).toHaveLength(2);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'Setoran Simpanan',
        deskripsi: 'Setoran Simpanan Wajib [Jan 2026] — 00050543 - BAGUS BUDI PRASETYO',
        transaction_date: '2026-01-31',
        kas_masuk: 200000,
        saldo_berjalan: 200000,
      });
      expect(report.transactions[1]).toMatchObject({
        kategori: 'SALDO_AWAL_SIMPANAN',
        kas_masuk: 24040000,
        saldo_berjalan: 24240000,
      });
      expect(report.inflowTotal).toBe(24240000);
      expect(report.outflowTotal).toBe(0);
      expect(report.netCashflow).toBe(24240000);
      expect(report.closingBalance).toBe(24240000);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('filters cash_flow by transaction_date so backdated Jan 2026 entry (created in Nov 2026) appears in Jan 2026 and carries into Feb 2026 openingBalance', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: 'cf-56497e2c',
          transaction_date: '2026-01-31',
          created_at: '2026-11-30T10:00:00.000Z',
          category: 'SETORAN_ANGGOTA',
          direction: 'in',
          amount: 450000,
          description: 'Setoran Anggota (Wajib, Belanja, Lebaran) — Bagus Budi [KS2611-0001]',
          reference_id: 'KS2611-0001',
        },
      ];
      (supabase.from as any).mockImplementation(createStatefulMockFrom(cfRows, []));

      const janReport = await getCashFlowReport('2026-01-01', '2026-01-31', 'all');
      expect(janReport.openingBalance).toBe(0);
      expect(janReport.inflowTotal).toBe(450000);
      expect(janReport.closingBalance).toBe(450000);
      expect(janReport.transactions).toHaveLength(1);
      expect(janReport.transactions[0]).toMatchObject({
        tanggal: '31/1/2026',
        transaction_date: '2026-01-31',
        kas_masuk: 450000,
      });

      const febReport = await getCashFlowReport('2026-02-01', '2026-02-28', 'all');
      expect(febReport.openingBalance).toBe(450000);
      expect(febReport.inflowTotal).toBe(0);
      expect(febReport.closingBalance).toBe(450000);
      expect(febReport.transactions).toHaveLength(0);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('sortCashFlowTransactionsByDate sorts ASC/DESC by timestamp and id without mutating input or changing chronological saldo_berjalan', () => {
    const baseRows: CashFlowTransaction[] = [
      {
        id: 'tx-2',
        tanggal: '10/11/2026',
        referensi: 'CF-TX02',
        deskripsi: 'Transaksi Kedua (same timestamp tie-break)',
        kategori: 'penjualan_tunai',
        unit_usaha: 'Retail Toko',
        kas_masuk: 500000,
        kas_keluar: 0,
        saldo_berjalan: 2500000,
        direction: 'in',
        created_at: '2026-11-10T09:00:00.000Z',
      },
      {
        id: 'tx-1',
        tanggal: '10/11/2026',
        referensi: 'CF-TX01',
        deskripsi: 'Transaksi Pertama (same timestamp tie-break)',
        kategori: 'penjualan_tunai',
        unit_usaha: 'Retail Toko',
        kas_masuk: 1000000,
        kas_keluar: 0,
        saldo_berjalan: 2000000,
        direction: 'in',
        created_at: '2026-11-10T09:00:00.000Z',
      },
      {
        id: 'tx-3',
        tanggal: '15/11/2026',
        referensi: 'CF-TX03',
        deskripsi: 'Transaksi Terbaru',
        kategori: 'beban_operasional',
        unit_usaha: 'Umum',
        kas_masuk: 0,
        kas_keluar: 300000,
        saldo_berjalan: 2200000,
        direction: 'out',
        created_at: '2026-11-15T14:30:00.000Z',
      },
    ];
    const snapshotIds = baseRows.map((r) => r.id);

    const asc = sortCashFlowTransactionsByDate(baseRows, 'asc');
    expect(asc.map((r) => r.id)).toEqual(['tx-1', 'tx-2', 'tx-3']);
    expect(asc.map((r) => r.saldo_berjalan)).toEqual([2000000, 2500000, 2200000]);

    const desc = sortCashFlowTransactionsByDate(baseRows, 'desc');
    expect(desc.map((r) => r.id)).toEqual(['tx-3', 'tx-2', 'tx-1']);
    expect(desc.map((r) => r.saldo_berjalan)).toEqual([2200000, 2500000, 2000000]);

    // Original array must not be mutated
    expect(baseRows.map((r) => r.id)).toEqual(snapshotIds);

    // Fallback parsing using dd/mm/yyyy tanggal when created_at is absent
    const fallbackRows: CashFlowTransaction[] = [
      {
        id: 'fb-b',
        tanggal: '20/11/2026',
        referensi: 'CF-FB2',
        deskripsi: 'Tanggal lebih baru tanpa created_at',
        kategori: 'penjualan_tunai',
        unit_usaha: 'Umum',
        kas_masuk: 100000,
        kas_keluar: 0,
        saldo_berjalan: 1100000,
      },
      {
        id: 'fb-a',
        tanggal: '5/11/2026',
        referensi: 'CF-FB1',
        deskripsi: 'Tanggal lebih lama tanpa created_at',
        kategori: 'penjualan_tunai',
        unit_usaha: 'Umum',
        kas_masuk: 1000000,
        kas_keluar: 0,
        saldo_berjalan: 1000000,
      },
    ];
    expect(sortCashFlowTransactionsByDate(fallbackRows, 'asc').map((r) => r.id)).toEqual([
      'fb-a',
      'fb-b',
    ]);
    expect(sortCashFlowTransactionsByDate(fallbackRows, 'desc').map((r) => r.id)).toEqual([
      'fb-b',
      'fb-a',
    ]);
  });

  it('UI SSR (TANGGAL sort header): renders ASC badge by default and DESC ordering with pinned SALDO-AWAL and accurate running balance', () => {
    const sampleData = {
      openingBalance: 20640000,
      inflowTotal: 1000000,
      outflowTotal: 400000,
      netCashflow: 600000,
      closingBalance: 21240000,
      transactions: [
        {
          id: 'tx-sort-1',
          tanggal: '5/11/2026',
          referensi: 'CF-SORT-1',
          deskripsi: 'Angsuran Pinjaman Awal',
          kategori: 'angsuran_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 1000000,
          kas_keluar: 0,
          saldo_berjalan: 21640000,
          direction: 'in' as const,
          created_at: '2026-11-05T09:00:00.000Z',
        },
        {
          id: 'tx-sort-2',
          tanggal: '20/11/2026',
          referensi: 'CF-SORT-2',
          deskripsi: 'Biaya Operasional Terbaru',
          kategori: 'beban_operasional',
          unit_usaha: 'Umum',
          kas_masuk: 0,
          kas_keluar: 400000,
          saldo_berjalan: 21240000,
          direction: 'out' as const,
          created_at: '2026-11-20T15:00:00.000Z',
        },
      ],
    };

    const ascHtml = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-01"
          initialEndDate="2026-11-30"
          initialCashFlowData={sampleData}
        />
      </MemoryRouter>
    );

    expect(ascHtml).toContain('data-testid="cashflow-sort-date-btn"');
    expect(ascHtml).toContain('aria-sort="ascending"');
    expect(ascHtml).toContain('TANGGAL');
    expect(ascHtml).toContain('>ASC<');
    expect(ascHtml.indexOf('CF-SORT-1')).toBeLessThan(ascHtml.indexOf('CF-SORT-2'));

    const descHtml = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-01"
          initialEndDate="2026-11-30"
          initialDateSortOrder="desc"
          initialCashFlowData={sampleData}
        />
      </MemoryRouter>
    );

    expect(descHtml).toContain('data-testid="cashflow-sort-date-btn"');
    expect(descHtml).toContain('aria-sort="descending"');
    expect(descHtml).toContain('>DESC<');

    // SALDO-AWAL remains pinned at the top above transaction rows even in DESC mode
    const idxOpening = descHtml.indexOf('SALDO-AWAL');
    const idxNewest = descHtml.indexOf('CF-SORT-2');
    const idxOldest = descHtml.indexOf('CF-SORT-1');
    expect(idxOpening).toBeGreaterThan(-1);
    expect(idxOpening).toBeLessThan(idxNewest);
    expect(idxNewest).toBeLessThan(idxOldest);

    // Chronological running balances remain attached to their respective rows
    const newestRowSegment = descHtml.slice(idxNewest, idxOldest);
    expect(newestRowSegment).toContain('Rp 21.240.000');
    const oldestRowSegment = descHtml.slice(idxOldest);
    expect(oldestRowSegment).toContain('Rp 21.640.000');
  });

  it('extractPeriodSortKey parses Indonesian and English bracketed periods and returns 0 when absent', () => {
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Jan 2026] — 00010001 - Budi')).toBe(202601);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Mei 2026] — 00010001 - Budi')).toBe(202605);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Ags 2026] — 00010001 - Budi')).toBe(202608);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Okt 2026] — 00010001 - Budi')).toBe(202610);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Des 2026] — 00010001 - Budi')).toBe(202612);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [May 2026] — 00010001 - Budi')).toBe(202605);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Aug 2026] — 00010001 - Budi')).toBe(202608);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Oct 2026] — 00010001 - Budi')).toBe(202610);
    expect(extractPeriodSortKey('Setoran Simpanan Wajib [Dec 2026] — 00010001 - Budi')).toBe(202612);
    expect(extractPeriodSortKey('Penjualan Tunai INV-20261122-001')).toBe(0);
    expect(extractPeriodSortKey(undefined)).toBe(0);
  });

  it('sortCashFlowTransactionsByDate orders same-timestamp batch deposits Jan->Nov (ASC) and Nov->Jan (DESC), plus member NRP and deposit type ties', () => {
    const sameTs = '2026-11-22T02:00:00.000Z';
    const shuffledMonths: CashFlowTransaction[] = [
      {
        id: 'uuid-sep',
        tanggal: '22/11/2026',
        referensi: 'CF-SEP',
        deskripsi: 'Setoran Simpanan Wajib [Sep 2026] — 00010001 - Budi',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 200000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
      {
        id: 'uuid-feb',
        tanggal: '22/11/2026',
        referensi: 'CF-FEB',
        deskripsi: 'Setoran Simpanan Wajib [Feb 2026] — 00010001 - Budi',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 200000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
      {
        id: 'uuid-nov',
        tanggal: '22/11/2026',
        referensi: 'CF-NOV',
        deskripsi: 'Setoran Simpanan Wajib [Nov 2026] — 00010001 - Budi',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 200000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
      {
        id: 'uuid-jan-m2',
        tanggal: '22/11/2026',
        referensi: 'CF-JAN-M2',
        deskripsi: 'Setoran Simpanan Pokok [Jan 2026] — 00010002 - Ani',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 100000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
      {
        id: 'uuid-jan-l',
        tanggal: '22/11/2026',
        referensi: 'CF-JAN-L',
        deskripsi: 'Setoran Simpanan Lebaran [Jan 2026] — 00010001 - Budi',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 200000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
      {
        id: 'uuid-jan-w',
        tanggal: '22/11/2026',
        referensi: 'CF-JAN-W',
        deskripsi: 'Setoran Simpanan Wajib [Jan 2026] — 00010001 - Budi',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 200000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
      {
        id: 'uuid-jan-b',
        tanggal: '22/11/2026',
        referensi: 'CF-JAN-B',
        deskripsi: 'Setoran Simpanan Belanja [Jan 2026] — 00010001 - Budi',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 50000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
      {
        id: 'uuid-jan-p',
        tanggal: '22/11/2026',
        referensi: 'CF-JAN-P',
        deskripsi: 'Setoran Simpanan Pokok [Jan 2026] — 00010001 - Budi',
        kategori: 'Setoran Simpanan',
        unit_usaha: 'Umum',
        kas_masuk: 100000,
        kas_keluar: 0,
        saldo_berjalan: 0,
        created_at: sameTs,
      },
    ];

    const ascIds = sortCashFlowTransactionsByDate(shuffledMonths, 'asc').map((r) => r.id);
    expect(ascIds).toEqual([
      'uuid-jan-p',
      'uuid-jan-w',
      'uuid-jan-b',
      'uuid-jan-l',
      'uuid-jan-m2',
      'uuid-feb',
      'uuid-sep',
      'uuid-nov',
    ]);

    const descIds = sortCashFlowTransactionsByDate(shuffledMonths, 'desc').map((r) => r.id);
    expect(descIds).toEqual([
      'uuid-nov',
      'uuid-sep',
      'uuid-feb',
      'uuid-jan-m2',
      'uuid-jan-l',
      'uuid-jan-b',
      'uuid-jan-w',
      'uuid-jan-p',
    ]);
  });

  it('UI SSR (TANGGAL column): displays HH:mm:ss sub-text on transaction rows and omits it on SALDO-AWAL row', () => {
    const txCreatedAt = '2026-11-22T02:15:42.000Z';
    const expectedTime = formatTimeHhMmSs(txCreatedAt);
    expect(expectedTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);

    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-01"
          initialEndDate="2026-11-30"
          initialCashFlowData={{
            openingBalance: 1000000,
            inflowTotal: 200000,
            outflowTotal: 0,
            netCashflow: 200000,
            closingBalance: 1200000,
            transactions: [
              {
                id: 'tx-time-1',
                tanggal: '22/11/2026',
                referensi: 'CF-TIME1',
                deskripsi: 'Setoran Simpanan Wajib [Nov 2026] — 00010001 - Budi',
                kategori: 'Setoran Simpanan',
                unit_usaha: 'Umum',
                kas_masuk: 200000,
                kas_keluar: 0,
                saldo_berjalan: 1200000,
                created_at: txCreatedAt,
              },
            ],
          }}
        />
      </MemoryRouter>
    );

    const openingIdx = html.indexOf('data-testid="cashflow-opening-balance-row"');
    const openingRowEndIdx = html.indexOf('</tr>', openingIdx);
    expect(openingIdx).toBeGreaterThan(-1);
    expect(openingRowEndIdx).toBeGreaterThan(openingIdx);

    const openingRowSlice = html.slice(openingIdx, openingRowEndIdx);
    expect(openingRowSlice).not.toContain('data-testid="cashflow-row-time"');

    const txRowSlice = html.slice(openingRowEndIdx);
    expect(txRowSlice).toContain('data-testid="cashflow-row-time"');
    expect(txRowSlice).toContain(expectedTime);
  });

  it("getCashFlowReport renders fallback description 'Penyerahan Modal Kas Kecil Awal Shift Kasir' for MODAL_KASIR_AWAL when description is null", async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: '34677ca3-0000-0000-0000-000000000001',
          created_at: '2026-11-22T01:00:00.000Z',
          category: 'MODAL_KASIR_AWAL',
          direction: 'out',
          amount: 100000,
          reference_id: 'shift-001',
          description: null,
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                };
              }
              return {
                range: vi.fn().mockResolvedValue({ data: cfRows, error: null }),
                lt: vi.fn().mockReturnValue({
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: cfRows, error: null }),
                  }),
                }),
              };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockReturnValue({
                      range: vi.fn().mockResolvedValue({ data: [], error: null }),
                    }),
                  }),
                }),
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'loans' || table === 'deposit_transactions' || table === 'store_credit_payments' || table === 'member_deposits' || table === 'cashier_shifts') {
          return {
            select: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: [], error: null }),
              in: vi.fn().mockResolvedValue({ data: [], error: null }),
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
      expect(report.outflowTotal).toBe(100000);
      expect(report.transactions).toHaveLength(1);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'MODAL_KASIR_AWAL',
        kas_keluar: 100000,
        deskripsi: 'Penyerahan Modal Kas Kecil Awal Shift Kasir',
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getCashFlowReport paginates cash_flow beyond 1,000 rows via .range() and includes LOAN-1795334228834 at row 1,001', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const fillerRows = Array.from({ length: 1000 }, (_, idx) => ({
        id: `cf-fill-${String(idx + 1).padStart(4, '0')}`,
        created_at: '2026-11-10T01:00:00.000Z',
        category: 'SETORAN_ANGGOTA',
        direction: 'in',
        amount: 1000,
        reference_id: `ref-fill-${idx + 1}`,
        description: `Setoran Simpanan #${idx + 1}`,
      }));

      const loanRow1001 = {
        id: 'cf-loan-1001',
        created_at: '2026-11-22T10:00:00.000Z',
        category: 'pembiayaan_barang',
        direction: 'out',
        amount: 3000000,
        reference_id: 'loan-uuid-1795334228834',
        description:
          'Pencairan Pembiayaan Barang (beli sepeda listrik) [LOAN-1795334228834] — 99999998 - Anggota Tes 2',
      };

      const allPeriodRows = [...fillerRows, loanRow1001];
      const periodRangeCalls: Array<[number, number]> = [];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                };
              }
              return {
                range: vi.fn().mockResolvedValue({ data: [], error: null }),
                lt: vi.fn().mockReturnValue({
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockReturnValue({
                      range: vi.fn().mockImplementation(async (from: number, to: number) => {
                        periodRangeCalls.push([from, to]);
                        return { data: allPeriodRows.slice(from, to + 1), error: null };
                      }),
                    }),
                  }),
                }),
              };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockReturnValue({
                      range: vi.fn().mockResolvedValue({ data: [], error: null }),
                    }),
                  }),
                }),
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockReturnValue({
                      order: vi.fn().mockReturnValue({
                        range: vi.fn().mockResolvedValue({ data: [], error: null }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: vi.fn().mockReturnValue({
            range: vi.fn().mockResolvedValue({ data: [], error: null }),
            in: vi.fn().mockResolvedValue({ data: [], error: null }),
            eq: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      });

      const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');

      expect(periodRangeCalls).toEqual([
        [0, 999],
        [1000, 1999],
      ]);
      expect(report.transactions).toHaveLength(1001);
      expect(report.inflowTotal).toBe(1000000);
      expect(report.outflowTotal).toBe(3000000);
      expect(report.netCashflow).toBe(-2000000);

      const loanTx = report.transactions.find((t) =>
        t.deskripsi.includes('LOAN-1795334228834')
      );
      expect(loanTx).toBeDefined();
      expect(loanTx).toMatchObject({
        kategori: 'pembiayaan_barang',
        kas_keluar: 3000000,
        reference_id: 'loan-uuid-1795334228834',
      });
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('renders Verifikasi Data Orphan shortcut on Arus Kas tab with optional warning badge', () => {
    const htmlDefault = renderToStaticMarkup(<LaporanKeuangan initialOrphanCount={0} />);
    expect(htmlDefault).toContain('/admin/audit-orphan');
    expect(htmlDefault).toContain('Verifikasi Data Orphan');
    expect(htmlDefault).not.toContain('data-testid="cashflow-audit-orphan-badge"');

    const htmlWithOrphans = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/laporan-keuangan']}>
        <LaporanKeuangan initialOrphanCount={2} />
      </MemoryRouter>
    );
    expect(htmlWithOrphans).toContain('/admin/audit-orphan');
    expect(htmlWithOrphans).toContain('Verifikasi Data Orphan');
    expect(htmlWithOrphans).toContain('data-testid="cashflow-audit-orphan-badge"');
    expect(htmlWithOrphans).toContain('>2<');
  });

  it('populates cashFlowSearchQuery from ?search= query parameter when navigated from CashFlowReferenceModal', () => {
    const cashFlowData = {
      inflowTotal: 875000,
      outflowTotal: 0,
      netCashflow: 875000,
      transactions: [
        {
          id: '1a22f0ff-1111-2222-3333-444455556666',
          tanggal: '1/7/2026',
          referensi: 'CF-1A22F0FF',
          deskripsi: 'Angsuran Pinjaman [SALDO-AWAL-84110801-GAJISIPA] Bln ke-7',
          kategori: 'angsuran_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 875000,
          kas_keluar: 0,
          saldo_berjalan: 875000,
          created_at: '2026-07-01T08:00:00.000Z',
        },
        {
          id: '99999999-0000-0000-0000-000000000003',
          tanggal: '19/11/2026',
          referensi: 'CF-99999999',
          deskripsi: 'Penjualan Tunai (INV-8888) — Pelanggan Umum',
          kategori: 'penjualan_tunai',
          unit_usaha: 'Retail Toko',
          kas_masuk: 150000,
          kas_keluar: 0,
          saldo_berjalan: 1025000,
          created_at: '2026-11-19T11:00:00.000Z',
        },
      ],
    };

    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/laporan-keuangan?search=CF-1A22F0FF&date=2026-07-01']}>
        <LaporanKeuangan initialCashFlowData={cashFlowData} />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="cashflow-search-input"');
    expect(html).toContain('value="CF-1A22F0FF"');
    expect(html).toContain('CF-1A22F0FF');
    expect(html).toContain('SALDO-AWAL-84110801-GAJISIPA');
    expect(html).not.toContain('CF-99999999');
  });

  it('getShuEstimation excludes repayments tied to unpaid schedules and groups realized margin per loan contract for LN2611-0002', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const mockScheduleRows = [
        { id: 'sch-1', period_number: 1, target_amount: 673334, paid_amount: 1000000, status: 'paid', principal_portion: 666667, margin_portion: 6667 },
        { id: 'sch-2', period_number: 2, target_amount: 673334, paid_amount: 0, status: 'unpaid', principal_portion: 666667, margin_portion: 6667 },
        { id: 'sch-3', period_number: 3, target_amount: 346666, paid_amount: 0, status: 'unpaid', principal_portion: 343234, margin_portion: 3432 },
      ];
      const mockRepaymentRows = [
        {
          id: 'rep-1',
          loan_id: 'loan-ln2611-0002',
          schedule_id: 'sch-1',
          amount_paid: 1000000,
          principal_portion: 993333,
          margin_portion: 6667, // stale capped margin
          payment_date: '2026-11-24T07:19:53.000Z',
          payment_method: 'CASH',
          receipt_number: 'KW2611-1578',
        },
        {
          id: 'rep-unpaid-2',
          loan_id: 'loan-ln2611-0002',
          schedule_id: 'sch-2',
          amount_paid: 673334,
          principal_portion: 666667,
          margin_portion: 6667,
          payment_date: '2026-11-24T07:20:00.000Z',
          payment_method: 'CASH',
          receipt_number: 'KW2611-1579',
        },
        {
          id: 'rep-unpaid-3',
          loan_id: 'loan-ln2611-0002',
          schedule_id: 'sch-3',
          amount_paid: 346666,
          principal_portion: 343234,
          margin_portion: 3432,
          payment_date: '2026-11-24T07:21:00.000Z',
          payment_method: 'CASH',
          receipt_number: 'KW2611-1580',
        },
      ];
      const mockLoanRow: any = {
        id: 'loan-ln2611-0002',
        loan_number: 'LN2611-0002',
        member_id: 'mem-1',
        amount: 2020000,
        principal_amount: 2020000,
        cost_price: 2000000,
        markup_amount: 20000,
        item_description: 'Kulkas mini',
        status: 'active',
      };

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'loan_repayments') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockResolvedValue({ data: mockRepaymentRows, error: null }),
              }),
            }),
          };
        }
        if (table === 'loan_schedules') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockScheduleRows, error: null }),
            }),
          };
        }
        if (table === 'loans') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [mockLoanRow],
                error: null,
              }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'mem-1', nrp: '88010001', nama: 'Budi Santoso' }],
                error: null,
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(shu.goodsFinancingMargin).toBe(9901);
      expect(shu.estimatedShu).toBe(9901);
      expect(shu.shuReferenceRows).toHaveLength(1);
      expect(shu.shuReferenceRows![0]).toMatchObject({
        referenceNumber: 'LN2611-0002',
        sourceType: 'LOAN_CONTRACT',
        subLabel: '1 Angsuran',
        omzet: 9901,
        hpp: 0,
        grossProfit: 9901,
        marginPercent: 100,
        repaymentAmount: 1000000,
        principalPortion: 990099,
      });
      expect(shu.shuReferenceRows![0].items).toHaveLength(1);
      expect(shu.shuReferenceRows![0].items[0].receiptNumber).toBe('KW2611-1578');

      // Now simulate all 3 schedules paid (1.000.000 + 900.000 + 120.000) -> 9.901 + 8.911 + 1.188 = 20.000
      mockScheduleRows[1] = { id: 'sch-2', period_number: 2, target_amount: 673334, paid_amount: 900000, status: 'paid', principal_portion: 891089, margin_portion: 8911 };
      mockScheduleRows[2] = { id: 'sch-3', period_number: 3, target_amount: 120000, paid_amount: 120000, status: 'paid', principal_portion: 118812, margin_portion: 1188 };
      mockRepaymentRows[1].amount_paid = 900000;
      mockRepaymentRows[2].amount_paid = 120000;
      mockLoanRow.status = 'paid_off';

      const shuAllPaid = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(shuAllPaid.goodsFinancingMargin).toBe(20000);
      expect(shuAllPaid.shuReferenceRows).toHaveLength(1);
      expect(shuAllPaid.shuReferenceRows![0]).toMatchObject({
        referenceNumber: 'LN2611-0002',
        sourceType: 'LOAN_CONTRACT',
        subLabel: '3 Angsuran • Lunas Penuh',
        omzet: 20000,
        hpp: 0,
        grossProfit: 20000,
        marginPercent: 100,
        repaymentAmount: 2020000,
        principalPortion: 2000000,
        rawDate: '2026-11-24T07:21:00.000Z',
        installmentCount: 3,
        isPaidOff: true,
      });
      expect(shuAllPaid.shuReferenceRows![0].items.map((it) => it.receiptNumber)).toEqual([
        'KW2611-1578',
        'KW2611-1579',
        'KW2611-1580',
      ]);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('groups multiple 0%-margin loan repayments per loan_number, renders subLabel in SHU table SSR, and matches nested receipts in getHighlightedShuRowIds', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'loan_repayments') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: 'rep-reg-1a',
                      loan_id: 'loan-reg-1',
                      schedule_id: 'sch-reg-1a',
                      amount_paid: 500000,
                      principal_portion: 500000,
                      margin_portion: 0,
                      payment_date: '2026-11-10T08:00:00.000Z',
                      payment_method: 'POTONG_GAJI',
                      receipt_number: 'KW2611-1001',
                    },
                    {
                      id: 'rep-reg-1b',
                      loan_id: 'loan-reg-1',
                      schedule_id: 'sch-reg-1b',
                      amount_paid: 500000,
                      principal_portion: 500000,
                      margin_portion: 0,
                      payment_date: '2026-11-20T08:00:00.000Z',
                      payment_method: 'POTONG_GAJI',
                      receipt_number: 'KW2611-1002',
                    },
                    {
                      id: 'rep-reg-2a',
                      loan_id: 'loan-reg-2',
                      schedule_id: 'sch-reg-2a',
                      amount_paid: 750000,
                      principal_portion: 750000,
                      margin_portion: 0,
                      payment_date: '2026-11-15T08:00:00.000Z',
                      payment_method: 'POTONG_GAJI',
                      receipt_number: 'KW2611-1003',
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'loan_schedules') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  { id: 'sch-reg-1a', period_number: 7, target_amount: 500000, paid_amount: 500000, status: 'paid' },
                  { id: 'sch-reg-1b', period_number: 8, target_amount: 500000, paid_amount: 500000, status: 'paid' },
                  { id: 'sch-reg-2a', period_number: 5, target_amount: 750000, paid_amount: 750000, status: 'paid' },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'loans') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'loan-reg-1',
                    loan_number: 'SALDO-AWAL-84121709-GAJISIPA',
                    member_id: 'mem-a',
                    amount: 5000000,
                    principal_amount: 5000000,
                    markup_amount: 0,
                    status: 'active',
                  },
                  {
                    id: 'loan-reg-2',
                    loan_number: 'SALDO-AWAL-85061460-GAJISIPA',
                    member_id: 'mem-b',
                    amount: 3000000,
                    principal_amount: 3000000,
                    markup_amount: 0,
                    status: 'paid_off',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  { id: 'mem-a', nrp: '84121709', nama: 'Anggota A' },
                  { id: 'mem-b', nrp: '85061460', nama: 'Anggota B' },
                ],
                error: null,
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(shu.shuReferenceRows).toHaveLength(2);

      const row1 = shu.shuReferenceRows!.find(
        (r) => r.referenceNumber === 'SALDO-AWAL-84121709-GAJISIPA'
      );
      expect(row1).toMatchObject({
        referenceNumber: 'SALDO-AWAL-84121709-GAJISIPA',
        sourceType: 'LOAN_CONTRACT',
        subLabel: '2 Angsuran',
        paymentMethodLabel: 'Pinjaman Reguler (0% Jasa)',
        omzet: 0,
        grossProfit: 0,
        marginPercent: 0,
        repaymentAmount: 1000000,
        rawDate: '2026-11-20T08:00:00.000Z',
      });
      expect(row1!.items).toHaveLength(2);

      const row2 = shu.shuReferenceRows!.find(
        (r) => r.referenceNumber === 'SALDO-AWAL-85061460-GAJISIPA'
      );
      expect(row2).toMatchObject({
        referenceNumber: 'SALDO-AWAL-85061460-GAJISIPA',
        sourceType: 'LOAN_CONTRACT',
        subLabel: '1 Angsuran • Lunas Penuh',
        paymentMethodLabel: 'Pinjaman Reguler (0% Jasa)',
        omzet: 0,
        grossProfit: 0,
        marginPercent: 0,
        repaymentAmount: 750000,
      });

      const highlighted = getHighlightedShuRowIds(
        shu.shuReferenceRows!,
        '',
        'KW2611-1002'
      );
      expect(Array.from(highlighted)).toEqual([row1!.id]);

      const html = renderToStaticMarkup(
        <LaporanKeuangan
          initialActiveTab="shu"
          initialShuData={{
            grossSales: 0,
            cogs: 0,
            grossProfit: 0,
            goodsFinancingMargin: 0,
            opex: 0,
            estimatedShu: 0,
            marginPercentage: 0,
            marginPerKategori: [],
            shuReferenceRows: [
              {
                id: 'loan-contract-ln2611-0002',
                referenceNumber: 'LN2611-0002',
                subLabel: '3 Angsuran • Lunas Penuh',
                sourceType: 'LOAN_CONTRACT',
                transactionDate: '24/11/2026',
                rawDate: '2026-11-24T07:21:00.000Z',
                memberName: 'anggota tes 1',
                memberNrp: '88010099',
                paymentMethodLabel: 'Margin Pembiayaan',
                omzet: 20000,
                hpp: 0,
                grossProfit: 20000,
                marginPercent: 100,
                items: [],
              },
            ],
          }}
        />
      );
      expect(html).toContain('LN2611-0002');
      expect(html).toContain('3 Angsuran • Lunas Penuh');
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('filters out active 0%-margin loans by default while keeping POS, margin-bearing loans, and paid-off loans, and supports all 3 filter modes', () => {
    const sampleRows: ShuReferenceRow[] = [
      {
        id: 'pos-1',
        referenceNumber: 'INV-POS-001',
        sourceType: 'pos_cash',
        transactionDate: '22/11/2026',
        rawDate: '2026-11-22T10:00:00.000Z',
        memberName: 'Budi POS',
        memberNrp: '88010001',
        paymentMethodLabel: 'POS • Tunai',
        omzet: 150000,
        hpp: 120000,
        grossProfit: 30000,
        marginPercent: 20,
        items: [],
      },
      {
        id: 'loan-margin-1',
        referenceNumber: 'LN-BRG-001',
        subLabel: '2 Angsuran',
        sourceType: 'LOAN_CONTRACT',
        transactionDate: '22/11/2026',
        rawDate: '2026-11-22T09:00:00.000Z',
        memberName: 'Siti Barang',
        memberNrp: '88010002',
        paymentMethodLabel: 'Margin Pembiayaan',
        omzet: 50000,
        hpp: 0,
        grossProfit: 50000,
        marginPercent: 100,
        isPaidOff: false,
        items: [],
      },
      {
        id: 'loan-paidoff-0',
        referenceNumber: 'LN-LUNAS-001',
        subLabel: '4 Angsuran • Lunas Penuh',
        sourceType: 'LOAN_CONTRACT',
        transactionDate: '22/11/2026',
        rawDate: '2026-11-22T08:00:00.000Z',
        memberName: 'Agus Lunas',
        memberNrp: '88010003',
        paymentMethodLabel: 'Pinjaman Reguler (0% Jasa)',
        omzet: 0,
        hpp: 0,
        grossProfit: 0,
        marginPercent: 0,
        isPaidOff: true,
        items: [],
      },
      {
        id: 'loan-active-0',
        referenceNumber: 'LN-AKTIF-001',
        subLabel: '1 Angsuran',
        sourceType: 'LOAN_CONTRACT',
        transactionDate: '22/11/2026',
        rawDate: '2026-11-22T07:00:00.000Z',
        memberName: 'Dedi Berjalan',
        memberNrp: '88010004',
        paymentMethodLabel: 'Pinjaman Reguler (0% Jasa)',
        omzet: 0,
        hpp: 0,
        grossProfit: 0,
        marginPercent: 0,
        isPaidOff: false,
        items: [],
      },
    ];

    expect(
      filterShuRowsBySource(sampleRows, 'default_shu_and_paid_off').map((r) => r.referenceNumber)
    ).toEqual(['INV-POS-001', 'LN-BRG-001', 'LN-LUNAS-001']);

    expect(
      filterShuRowsBySource(sampleRows, 'profit_only').map((r) => r.referenceNumber)
    ).toEqual(['INV-POS-001', 'LN-BRG-001']);

    expect(filterShuRowsBySource(sampleRows, 'all').map((r) => r.referenceNumber)).toEqual([
      'INV-POS-001',
      'LN-BRG-001',
      'LN-LUNAS-001',
      'LN-AKTIF-001',
    ]);

    const shuData = {
      grossSales: 150000,
      cogs: 120000,
      grossProfit: 30000,
      goodsFinancingMargin: 50000,
      opex: 0,
      estimatedShu: 80000,
      marginPercentage: 40,
      marginPerKategori: [],
      shuReferenceRows: sampleRows,
    };

    const defaultHtml = renderToStaticMarkup(
      <LaporanKeuangan initialActiveTab="shu" initialShuData={shuData} />
    );
    expect(defaultHtml).toContain('data-testid="shu-source-filter"');
    expect(defaultHtml).toContain('Penyumbang SHU &amp; Pinjaman Lunas (Default)');
    expect(defaultHtml).toContain('Hanya Penyumbang Laba (Omzet &gt; Rp 0)');
    expect(defaultHtml).toContain('Semua Aktivitas Angsuran (Termasuk Berjalan 0%)');
    expect(defaultHtml).toContain('INV-POS-001');
    expect(defaultHtml).toContain('LN-BRG-001');
    expect(defaultHtml).toContain('LN-LUNAS-001');
    expect(defaultHtml).not.toContain('LN-AKTIF-001');

    const profitOnlyHtml = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="shu"
        initialShuData={shuData}
        initialShuSourceFilter="profit_only"
      />
    );
    expect(profitOnlyHtml).toContain('INV-POS-001');
    expect(profitOnlyHtml).toContain('LN-BRG-001');
    expect(profitOnlyHtml).not.toContain('LN-LUNAS-001');
    expect(profitOnlyHtml).not.toContain('LN-AKTIF-001');

    const allHtml = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="shu"
        initialShuData={shuData}
        initialShuSourceFilter="all"
      />
    );
    expect(allHtml).toContain('INV-POS-001');
    expect(allHtml).toContain('LN-BRG-001');
    expect(allHtml).toContain('LN-LUNAS-001');
    expect(allHtml).toContain('LN-AKTIF-001');
  });
});

describe('getShuEstimation Full Pagination & ID Chunking', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('paginates loan_repayments beyond 1,000 rows, chunks ID lookups by <=80, deduplicates legacy SALDO_AWAL rows, and retains second-page SALDO_AWAL_MIGRASI paid-off contract', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const repayRows: any[] = [];
      const scheduleRows: any[] = [];
      const loanRows: any[] = [];
      const memberRows: any[] = [];

      // 100 active margin contracts on page 1 (100 * 10 = 1,000 rows -> fills range 0..999)
      for (let c = 1; c <= 100; c++) {
        const lid = `loan-p1-${String(c).padStart(3, '0')}`;
        const mid = `mem-p1-${String(c).padStart(3, '0')}`;
        loanRows.push({
          id: lid,
          loan_number: `LN-P1-${String(c).padStart(3, '0')}`,
          member_id: mid,
          amount: 1010000,
          principal_amount: 1010000,
          cost_price: 1000000,
          markup_amount: 10000,
          item_description: 'Barang P1',
          status: 'active',
        });
        memberRows.push({
          id: mid,
          nrp: `8801${String(c).padStart(4, '0')}`,
          nama: `Anggota P1 ${c}`,
        });
        for (let p = 1; p <= 10; p++) {
          const sid = `sch-p1-${c}-${p}`;
          scheduleRows.push({
            id: sid,
            period_number: p,
            target_amount: 101000,
            paid_amount: 101000,
            status: 'paid',
            principal_portion: 100000,
            margin_portion: 1000,
          });
          repayRows.push({
            id: `rep-p1-${c}-${p}`,
            loan_id: lid,
            schedule_id: sid,
            amount_paid: 101000,
            principal_portion: 100000,
            margin_portion: 1000,
            payment_date: `2026-11-${String((p % 28) + 1).padStart(2, '0')}T08:00:00.000Z`,
            payment_method: 'POTONG_GAJI',
            receipt_number: `KW-P1-${c}-B${p}`,
          });
        }
      }

      // Page 2 (1000..1999): 4 more active contracts (40 rows) + 1 paid-off SALDO_AWAL_MIGRASI contract (10 rows + 1 legacy lump-sum)
      for (let c = 1; c <= 4; c++) {
        const lid = `loan-p2-${String(c).padStart(3, '0')}`;
        const mid = `mem-p2-${String(c).padStart(3, '0')}`;
        loanRows.push({
          id: lid,
          loan_number: `LN-P2-${String(c).padStart(3, '0')}`,
          member_id: mid,
          amount: 1010000,
          principal_amount: 1010000,
          cost_price: 1000000,
          markup_amount: 10000,
          item_description: 'Barang P2',
          status: 'active',
        });
        memberRows.push({
          id: mid,
          nrp: `8802${String(c).padStart(4, '0')}`,
          nama: `Anggota P2 ${c}`,
        });
        for (let p = 1; p <= 10; p++) {
          const sid = `sch-p2-${c}-${p}`;
          scheduleRows.push({
            id: sid,
            period_number: p,
            target_amount: 101000,
            paid_amount: 101000,
            status: 'paid',
            principal_portion: 100000,
            margin_portion: 1000,
          });
          repayRows.push({
            id: `rep-p2-${c}-${p}`,
            loan_id: lid,
            schedule_id: sid,
            amount_paid: 101000,
            principal_portion: 100000,
            margin_portion: 1000,
            payment_date: `2026-11-${String((p % 28) + 1).padStart(2, '0')}T09:00:00.000Z`,
            payment_method: 'POTONG_GAJI',
            receipt_number: `KW-P2-${c}-B${p}`,
          });
        }
      }

      const paidOffLoanId = 'loan-p2-paidoff';
      const paidOffMemberId = 'mem-p2-paidoff';
      loanRows.push({
        id: paidOffLoanId,
        loan_number: 'SALDO-AWAL-99010001-GAJISIPA',
        member_id: paidOffMemberId,
        amount: 2500000,
        principal_amount: 2500000,
        cost_price: 2500000,
        markup_amount: 0,
        status: 'paid_off',
      });
      memberRows.push({
        id: paidOffMemberId,
        nrp: '99010001',
        nama: 'Purnomo Migrasi',
      });
      for (let p = 1; p <= 10; p++) {
        const sid = `sch-p2-paidoff-${p}`;
        scheduleRows.push({
          id: sid,
          period_number: p,
          target_amount: 250000,
          paid_amount: 250000,
          status: 'paid',
          principal_portion: 250000,
          margin_portion: 0,
        });
        repayRows.push({
          id: `rep-p2-paidoff-${p}`,
          loan_id: paidOffLoanId,
          schedule_id: sid,
          amount_paid: 250000,
          principal_portion: 250000,
          margin_portion: 0,
          payment_date: `2026-11-${String(p).padStart(2, '0')}T10:00:00.000Z`,
          payment_method: 'SALDO_AWAL_MIGRASI',
          receipt_number: `KW-MIGRASI/SALDO-AWAL-99010001-GAJISIPA/B${p}`,
        });
      }
      // Redundant legacy lump-sum row on page 2 for the same contract (must not double-count)
      repayRows.push({
        id: 'rep-p2-paidoff-legacy',
        loan_id: paidOffLoanId,
        schedule_id: null,
        amount_paid: 2500000,
        principal_portion: 2500000,
        margin_portion: 0,
        payment_date: '2026-11-01T00:00:00.000Z',
        payment_method: 'MIGRASI_AWAL',
        receipt_number: 'LEGACY-LUMP-01',
        notes: 'Total terangsur saldo awal',
      });

      const repayRangeCalls: Array<[number, number]> = [];
      const schedInSizes: number[] = [];
      const loanInSizes: number[] = [];
      const memberInSizes: number[] = [];

      const makeInPaginatedMock = (rows: any[], sizesSpy: number[]) => ({
        select: vi.fn().mockImplementation(() => {
          let filtered = rows;
          const chain: any = {
            in: vi.fn((col: string, ids: string[]) => {
              sizesSpy.push(ids.length);
              const set = new Set(ids.map(String));
              filtered = rows.filter((r) => set.has(String(r[col])));
              return chain;
            }),
            order: vi.fn(() => chain),
            range: vi.fn(async (from: number, to: number) => ({
              data: filtered.slice(from, to + 1),
              error: null,
            })),
          };
          return chain;
        }),
      });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          const chain: any = {
            gte: vi.fn(() => chain),
            lte: vi.fn(() => chain),
            eq: vi.fn(() => chain),
            order: vi.fn(() => chain),
            range: vi.fn(async () => ({ data: [], error: null })),
          };
          return { select: vi.fn(() => chain) };
        }
        if (table === 'cash_flow') {
          const chain: any = {
            gte: vi.fn(() => chain),
            lte: vi.fn(() => chain),
            eq: vi.fn(() => chain),
            order: vi.fn(() => chain),
            range: vi.fn(async () => ({ data: [], error: null })),
          };
          return { select: vi.fn(() => chain) };
        }
        if (table === 'loan_repayments') {
          return {
            select: vi.fn().mockImplementation(() => {
              const chain: any = {
                gte: vi.fn(() => chain),
                lte: vi.fn(() => chain),
                order: vi.fn(() => chain),
                range: vi.fn(async (from: number, to: number) => {
                  repayRangeCalls.push([from, to]);
                  return { data: repayRows.slice(from, to + 1), error: null };
                }),
              };
              return chain;
            }),
          };
        }
        if (table === 'loan_schedules') {
          return makeInPaginatedMock(scheduleRows, schedInSizes);
        }
        if (table === 'loans') {
          return makeInPaginatedMock(loanRows, loanInSizes);
        }
        if (table === 'anggota') {
          return makeInPaginatedMock(memberRows, memberInSizes);
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');

      expect(repayRangeCalls).toEqual([
        [0, 999],
        [1000, 1999],
      ]);
      expect(schedInSizes.length).toBeGreaterThan(1);
      expect(schedInSizes.every((len) => len <= 80)).toBe(true);
      expect(loanInSizes).toEqual([80, 25]);
      expect(memberInSizes).toEqual([80, 25]);

      expect(shu.goodsFinancingMargin).toBe(1040000);
      expect(shu.shuReferenceRows).toHaveLength(105);

      const paidOffRow = shu.shuReferenceRows!.find(
        (r) => r.referenceNumber === 'SALDO-AWAL-99010001-GAJISIPA'
      );
      expect(paidOffRow).toBeDefined();
      expect(paidOffRow).toMatchObject({
        id: 'loan-contract-loan-p2-paidoff',
        referenceNumber: 'SALDO-AWAL-99010001-GAJISIPA',
        subLabel: '10 Angsuran • Lunas Penuh',
        sourceType: 'LOAN_CONTRACT',
        memberName: 'Purnomo Migrasi',
        memberNrp: '99010001',
        repaymentAmount: 2500000,
        principalPortion: 2500000,
        installmentCount: 10,
        isPaidOff: true,
      });
      expect(paidOffRow!.items).toHaveLength(10);
      expect(paidOffRow!.items.map((it) => it.receiptNumber)).not.toContain('LEGACY-LUMP-01');

      const defaultVisible = filterShuRowsBySource(
        shu.shuReferenceRows!,
        'default_shu_and_paid_off'
      );
      expect(defaultVisible).toHaveLength(105);
      expect(
        defaultVisible.some((r) => r.referenceNumber === 'SALDO-AWAL-99010001-GAJISIPA')
      ).toBe(true);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('paginates sales, chunked sale_items, and cash_flow opex beyond 1,000 rows in getShuEstimation', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const salesRows: any[] = [];
      const saleItemRows: any[] = [];
      const memberRows: any[] = [];
      const opexRows: any[] = [];

      for (let m = 1; m <= 90; m++) {
        memberRows.push({
          id: `mem-s-${m}`,
          nrp: `7700${String(m).padStart(4, '0')}`,
          nama: `Pembeli ${m}`,
        });
      }

      for (let i = 1; i <= 1020; i++) {
        const sid = `sale-${String(i).padStart(4, '0')}`;
        const mid = `mem-s-${((i - 1) % 90) + 1}`;
        salesRows.push({
          id: sid,
          sale_number: `INV-PAG-${String(i).padStart(4, '0')}`,
          member_id: mid,
          subtotal: 10000,
          discount: 0,
          total_amount: 10000,
          paid_cash: 10000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          created_at: '2026-11-15T10:00:00.000Z',
        });
        saleItemRows.push({
          sale_id: sid,
          product_id: 'prod-1',
          product_name: 'Air Mineral',
          quantity: 1,
          unit_price: 10000,
        });
      }

      for (let i = 1; i <= 1010; i++) {
        opexRows.push({
          amount: 1000,
          category: 'beban_operasional',
          direction: 'out',
        });
      }

      const salesRangeCalls: Array<[number, number]> = [];
      const opexRangeCalls: Array<[number, number]> = [];
      const saleItemInSizes: number[] = [];
      const memberInSizes: number[] = [];

      const makeInPaginatedMock = (rows: any[], sizesSpy?: number[]) => ({
        select: vi.fn().mockImplementation(() => {
          let filtered = rows;
          const chain: any = {
            in: vi.fn((col: string, ids: string[]) => {
              if (sizesSpy) sizesSpy.push(ids.length);
              const set = new Set(ids.map(String));
              filtered = rows.filter((r) => set.has(String(r[col])));
              return chain;
            }),
            order: vi.fn(() => chain),
            range: vi.fn(async (from: number, to: number) => ({
              data: filtered.slice(from, to + 1),
              error: null,
            })),
          };
          return chain;
        }),
      });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockImplementation(() => {
              const chain: any = {
                gte: vi.fn(() => chain),
                lte: vi.fn(() => chain),
                eq: vi.fn(() => chain),
                order: vi.fn(() => chain),
                range: vi.fn(async (from: number, to: number) => {
                  salesRangeCalls.push([from, to]);
                  return { data: salesRows.slice(from, to + 1), error: null };
                }),
              };
              return chain;
            }),
          };
        }
        if (table === 'sale_items') {
          return makeInPaginatedMock(saleItemRows, saleItemInSizes);
        }
        if (table === 'products') {
          return makeInPaginatedMock([
            { id: 'prod-1', name: 'Air Mineral', buy_price: 7000, category_id: 'cat-1' },
          ]);
        }
        if (table === 'product_categories') {
          return makeInPaginatedMock([{ id: 'cat-1', name: 'Minuman' }]);
        }
        if (table === 'anggota') {
          return makeInPaginatedMock(memberRows, memberInSizes);
        }
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation(() => {
              const chain: any = {
                gte: vi.fn(() => chain),
                lte: vi.fn(() => chain),
                eq: vi.fn(() => chain),
                order: vi.fn(() => chain),
                range: vi.fn(async (from: number, to: number) => {
                  opexRangeCalls.push([from, to]);
                  return { data: opexRows.slice(from, to + 1), error: null };
                }),
              };
              return chain;
            }),
          };
        }
        if (table === 'loan_repayments') {
          const chain: any = {
            gte: vi.fn(() => chain),
            lte: vi.fn(() => chain),
            order: vi.fn(() => chain),
            range: vi.fn(async () => ({ data: [], error: null })),
          };
          return { select: vi.fn(() => chain) };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const shu = await getShuEstimation('2026-11-01', '2026-11-30');

      expect(salesRangeCalls).toEqual([
        [0, 999],
        [1000, 1999],
      ]);
      expect(opexRangeCalls).toEqual([
        [0, 999],
        [1000, 1999],
      ]);
      expect(saleItemInSizes.length).toBe(13);
      expect(saleItemInSizes.every((len) => len <= 80)).toBe(true);
      expect(memberInSizes).toEqual([80, 10]);

      expect(shu.grossSales).toBe(10200000);
      expect(shu.cogs).toBe(7140000);
      expect(shu.grossProfit).toBe(3060000);
      expect(shu.opex).toBe(1010000);
      expect(shu.estimatedShu).toBe(2050000);
      expect(shu.shuReferenceRows).toHaveLength(1020);
      expect(shu.shuReferenceRows!.some((r) => r.referenceNumber === 'INV-PAG-1020')).toBe(true);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('normalizes TALANGAN_GAGAL_DEBET and PELUNASAN_GAGAL_DEBET category badges', () => {
    expect(getNormalizedCategoryLabel('TALANGAN_GAGAL_DEBET')).toBe('Talangan Gagal Debet');
    expect(getNormalizedCategoryLabel('PELUNASAN_GAGAL_DEBET')).toBe('Pelunasan Gagal Debet');
  });
});

describe('Phase 98: Monthly Closings Carry-Forward & Archive Sync Badge', () => {
  let savedDefaultFromImpl: any;

  beforeEach(() => {
    savedDefaultFromImpl = (supabase.from as any).getMockImplementation();
  });

  afterEach(() => {
    if (savedDefaultFromImpl) {
      (supabase.from as any).mockImplementation(savedDefaultFromImpl);
    }
  });

  function buildCarryForwardMock(options: {
    monthlyClosingsRows?: any[];
    partialMonthlyClosingsMock?: boolean;
    cfRows?: any[];
    salesRows?: any[];
    onMonthlyClosingsSelect?: () => void;
    onMonthlyClosingsEq?: (col: string, val: any) => void;
    onCashFlowLt?: (col: string, boundary: string) => void;
    onSalesLt?: (col: string, boundary: string) => void;
  }) {
    const cfRows = options.cfRows ?? [];
    const salesRows = options.salesRows ?? [];
    const monthlyClosingsRows = options.monthlyClosingsRows ?? [];

    return (table: string) => {
      if (table === 'monthly_closings') {
        if (options.partialMonthlyClosingsMock) {
          return {
            select: vi.fn().mockImplementation(() => {
              options.onMonthlyClosingsSelect?.();
              return {
                range: vi.fn().mockResolvedValue({ data: monthlyClosingsRows, error: null }),
              };
            }),
          };
        }

        return {
          select: vi.fn().mockImplementation(() => {
            options.onMonthlyClosingsSelect?.();
            const filters: Record<string, any> = {};
            const chain: any = {
              eq: vi.fn().mockImplementation((col: string, val: any) => {
                options.onMonthlyClosingsEq?.(col, val);
                filters[col] = val;
                return chain;
              }),
              maybeSingle: vi.fn().mockImplementation(async () => {
                const matched =
                  monthlyClosingsRows.find((r) =>
                    Object.entries(filters).every(([k, v]) => Number(r[k]) === Number(v))
                  ) ?? null;
                return { data: matched, error: null };
              }),
            };
            return chain;
          }),
        };
      }

      if (table === 'cash_flow') {
        return {
          select: vi.fn().mockImplementation((cols: string) => {
            if (cols === '*') {
              return {
                eq: vi.fn().mockImplementation((col: string, val: any) => {
                  const matched = cfRows.filter((r) => r[col] === val);
                  return {
                    order: vi.fn().mockResolvedValue({ data: matched, error: null }),
                    then: (resolve: any) => resolve({ data: matched, error: null }),
                  };
                }),
              };
            }

            return {
              range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                data: cfRows.slice(from, to + 1),
                error: null,
              })),
              lt: vi.fn().mockImplementation((col: string, boundary: string) => {
                options.onCashFlowLt?.(col, boundary);
                const prior = cfRows.filter((r) => String(r.created_at || '') < boundary);
                return {
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                      data: prior.slice(from, to + 1),
                      error: null,
                    })),
                  }),
                };
              }),
              gte: vi.fn().mockImplementation((_col: string, sVal: string) => ({
                lte: vi.fn().mockImplementation((_col2: string, eVal: string) => ({
                  order: vi.fn().mockImplementation(async () => ({
                    data: cfRows.filter(
                      (r) =>
                        String(r.created_at || '') >= sVal &&
                        String(r.created_at || '') <= eVal
                    ),
                    error: null,
                  })),
                })),
              })),
            };
          }),
        };
      }

      if (table === 'sales') {
        return {
          select: vi.fn().mockImplementation(() => ({
            lt: vi.fn().mockImplementation((col: string, boundary: string) => {
              options.onSalesLt?.(col, boundary);
              const prior = salesRows.filter((r) => String(r.created_at || '') < boundary);
              return {
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockReturnValue({
                      range: vi.fn().mockImplementation(async (from: number, to: number) => ({
                        data: prior.slice(from, to + 1),
                        error: null,
                      })),
                    }),
                  }),
                }),
              };
            }),
            gte: vi.fn().mockImplementation((_col: string, sVal: string) => ({
              lte: vi.fn().mockImplementation((_col2: string, eVal: string) => ({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockImplementation(async () => ({
                      data: salesRows.filter(
                        (r) =>
                          String(r.created_at || '') >= sVal &&
                          String(r.created_at || '') <= eVal
                      ),
                      error: null,
                    })),
                  }),
                }),
              })),
            })),
          })),
        };
      }

      return {
        select: vi.fn().mockReturnValue({
          range: vi.fn().mockResolvedValue({ data: [], error: null }),
        }),
      };
    };
  }

  it('resolvePriorMonthlyClosingPeriod resolves M-1 and cross-year Jan -> Dec while bypassing non-day-1 dates', () => {
    expect(resolvePriorMonthlyClosingPeriod('2026-11-01')).toEqual({
      fiscalYear: 2026,
      periodMonth: 10,
    });
    expect(resolvePriorMonthlyClosingPeriod('2027-01-01')).toEqual({
      fiscalYear: 2026,
      periodMonth: 12,
    });
    expect(resolvePriorMonthlyClosingPeriod('2026-11-15')).toBeNull();
    expect(resolvePriorMonthlyClosingPeriod('')).toBeNull();
  });

  it('Carry-Forward Hit (2026-11-01..2026-11-30): reads closing_cash_balance from Oct 2026 monthly_closings and skips pre-period cash_flow/sales scan', async () => {
    const cashFlowLtSpy = vi.fn();
    const salesLtSpy = vi.fn();
    const eqCalls: Array<[string, any]> = [];

    (supabase.from as any).mockImplementation(
      buildCarryForwardMock({
        monthlyClosingsRows: [
          {
            fiscal_year: 2026,
            period_month: 10,
            cutoff_date: '2026-10-31',
            closing_cash_balance: 18500000,
          },
        ],
        cfRows: [
          {
            id: 'cf-oct-old',
            created_at: '2026-10-12T08:00:00.000Z',
            category: 'SALDO_AWAL_SIMPANAN',
            direction: 'in',
            amount: 9999999,
            reference_id: null,
          },
          {
            id: 'cf-nov-in-1',
            created_at: '2026-11-05T09:00:00.000Z',
            category: 'angsuran_pinjaman',
            direction: 'in',
            amount: 500000,
            description: 'Angsuran Pinjaman Nov',
            reference_id: 'loan-1',
          },
        ],
        onMonthlyClosingsEq: (col, val) => eqCalls.push([col, val]),
        onCashFlowLt: cashFlowLtSpy,
        onSalesLt: salesLtSpy,
      })
    );

    const report = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');

    expect(eqCalls).toEqual([
      ['fiscal_year', 2026],
      ['period_month', 10],
    ]);
    expect(report.openingBalance).toBe(18500000);
    expect(report.openingBalanceSource).toBe('monthly_closing');
    expect(report.openingBalanceArchive).toEqual({
      fiscalYear: 2026,
      periodMonth: 10,
      cutoffDate: '2026-10-31',
    });
    expect(report.inflowTotal).toBe(500000);
    expect(report.closingBalance).toBe(19000000);
    expect(report.transactions[0].saldo_berjalan).toBe(19000000);
    expect(cashFlowLtSpy).not.toHaveBeenCalled();
    expect(salesLtSpy).not.toHaveBeenCalled();
  });

  it('Cross-Year Januari Hit (2027-01-01..2027-01-31): looks up (fiscal_year=2026, period_month=12) archive', async () => {
    const eqCalls: Array<[string, any]> = [];
    const cashFlowLtSpy = vi.fn();

    (supabase.from as any).mockImplementation(
      buildCarryForwardMock({
        monthlyClosingsRows: [
          {
            fiscal_year: 2026,
            period_month: 12,
            cutoff_date: '2026-12-31',
            closing_cash_balance: 42000000,
          },
        ],
        cfRows: [],
        onMonthlyClosingsEq: (col, val) => eqCalls.push([col, val]),
        onCashFlowLt: cashFlowLtSpy,
      })
    );

    const report = await getCashFlowReport('2027-01-01', '2027-01-31', 'all');

    expect(eqCalls).toEqual([
      ['fiscal_year', 2026],
      ['period_month', 12],
    ]);
    expect(report.openingBalance).toBe(42000000);
    expect(report.openingBalanceSource).toBe('monthly_closing');
    expect(report.openingBalanceArchive).toEqual({
      fiscalYear: 2026,
      periodMonth: 12,
      cutoffDate: '2026-12-31',
    });
    expect(cashFlowLtSpy).not.toHaveBeenCalled();
  });

  it('Non-Day-1 Bypass & Missing/Partial Archive Fallback: falls back cleanly to live_scan without throwing', async () => {
    const monthlySelectSpy = vi.fn();
    const cashFlowLtSpy = vi.fn();

    // 1) Non-day-1 startDate (2026-11-15) must bypass monthly_closings lookup
    (supabase.from as any).mockImplementation(
      buildCarryForwardMock({
        monthlyClosingsRows: [
          {
            fiscal_year: 2026,
            period_month: 10,
            cutoff_date: '2026-10-31',
            closing_cash_balance: 18500000,
          },
        ],
        cfRows: [
          {
            id: 'cf-prior-1',
            created_at: '2026-11-05T10:00:00.000Z',
            category: 'SALDO_AWAL_SIMPANAN',
            direction: 'in',
            amount: 12000000,
            reference_id: null,
          },
        ],
        onMonthlyClosingsSelect: monthlySelectSpy,
        onCashFlowLt: cashFlowLtSpy,
      })
    );

    const midMonthReport = await getCashFlowReport('2026-11-15', '2026-11-30', 'all');
    expect(monthlySelectSpy).not.toHaveBeenCalled();
    expect(cashFlowLtSpy).toHaveBeenCalledTimes(1);
    expect(midMonthReport.openingBalance).toBe(12000000);
    expect(midMonthReport.openingBalanceSource).toBe('live_scan');
    expect(midMonthReport.openingBalanceArchive).toBeNull();

    // 2) Day-1 startDate with empty monthly_closings falls back to live_scan
    const emptyFallbackLtSpy = vi.fn();
    (supabase.from as any).mockImplementation(
      buildCarryForwardMock({
        monthlyClosingsRows: [],
        cfRows: [
          {
            id: 'cf-prior-oct',
            created_at: '2026-10-20T10:00:00.000Z',
            category: 'SALDO_AWAL_SIMPANAN',
            direction: 'in',
            amount: 7500000,
            reference_id: null,
          },
        ],
        onCashFlowLt: emptyFallbackLtSpy,
      })
    );

    const emptyArchiveReport = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
    expect(emptyFallbackLtSpy).toHaveBeenCalledTimes(1);
    expect(emptyArchiveReport.openingBalance).toBe(7500000);
    expect(emptyArchiveReport.openingBalanceSource).toBe('live_scan');
    expect(emptyArchiveReport.openingBalanceArchive).toBeNull();

    // 3) Partial mock without .eq() or .maybeSingle() (mirrors createStatefulMockFrom)
    const partialMockLtSpy = vi.fn();
    (supabase.from as any).mockImplementation(
      buildCarryForwardMock({
        partialMonthlyClosingsMock: true,
        monthlyClosingsRows: [],
        cfRows: [
          {
            id: 'cf-prior-partial',
            created_at: '2026-10-25T10:00:00.000Z',
            category: 'SALDO_AWAL_SIMPANAN',
            direction: 'in',
            amount: 9100000,
            reference_id: null,
          },
        ],
        onCashFlowLt: partialMockLtSpy,
      })
    );

    const partialMockReport = await getCashFlowReport('2026-11-01', '2026-11-30', 'all');
    expect(partialMockLtSpy).toHaveBeenCalledTimes(1);
    expect(partialMockReport.openingBalance).toBe(9100000);
    expect(partialMockReport.openingBalanceSource).toBe('live_scan');
    expect(partialMockReport.openingBalanceArchive).toBeNull();

    // 4) fetchApprovedMonthlyClosingForPriorMonth also reads safely from .select().range() when rows exist
    (supabase.from as any).mockImplementation(
      buildCarryForwardMock({
        partialMonthlyClosingsMock: true,
        monthlyClosingsRows: [
          {
            fiscal_year: 2026,
            period_month: 10,
            cutoff_date: '2026-10-31',
            closing_cash_balance: 18500000,
          },
        ],
      })
    );
    const rangeMatched = await fetchApprovedMonthlyClosingForPriorMonth('2026-11-01');
    expect(rangeMatched).toEqual({
      fiscal_year: 2026,
      period_month: 10,
      cutoff_date: '2026-10-31',
      closing_cash_balance: 18500000,
    });
  });

  it('UI SSR: renders Tersinkron Arsip badge in vault KPI card and SALDO-AWAL row when openingBalanceSource is monthly_closing', () => {
    const syncedHtml = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-01"
          initialEndDate="2026-11-30"
          initialCashFlowData={{
            openingBalance: 18500000,
            openingBalanceSource: 'monthly_closing',
            openingBalanceArchive: {
              fiscalYear: 2026,
              periodMonth: 10,
              cutoffDate: '2026-10-31',
            },
            inflowTotal: 500000,
            outflowTotal: 0,
            netCashflow: 500000,
            closingBalance: 19000000,
            transactions: [
              {
                id: 'tx-sync-1',
                tanggal: '5/11/2026',
                referensi: 'CF-SYNC1',
                deskripsi: 'Angsuran Pinjaman Nov',
                kategori: 'angsuran_pinjaman',
                unit_usaha: 'Umum',
                kas_masuk: 500000,
                kas_keluar: 0,
                saldo_berjalan: 19000000,
                direction: 'in',
                created_at: '2026-11-05T09:00:00.000Z',
              },
            ],
          }}
        />
      </MemoryRouter>
    );

    expect(syncedHtml).toContain('data-testid="vault-archive-sync-badge"');
    expect(syncedHtml).toContain('Tersinkron Arsip Oktober 2026');
    expect(syncedHtml).toContain('data-testid="cashflow-opening-archive-badge"');
    expect(syncedHtml).toContain('Arsip Oktober 2026');

    const liveScanHtml = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-11-15"
          initialEndDate="2026-11-30"
          initialCashFlowData={{
            openingBalance: 18500000,
            openingBalanceSource: 'live_scan',
            openingBalanceArchive: null,
            inflowTotal: 0,
            outflowTotal: 0,
            netCashflow: 0,
            closingBalance: 18500000,
            transactions: [],
          }}
        />
      </MemoryRouter>
    );

    expect(liveScanHtml).not.toContain('data-testid="vault-archive-sync-badge"');
    expect(liveScanHtml).not.toContain('data-testid="cashflow-opening-archive-badge"');
  });

  it('separates period-start SALDO_AWAL_SIMPANAN (2026-01-01 Rp 3.610.000) into openingBalance and excludes it from inflowTotal (Rp 450.000) while keeping closingBalance Rp 4.060.000 and clean Excel export', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: 'cf-open-jan-1',
          transaction_date: '2026-01-01',
          created_at: '2026-01-01T00:00:00.000Z',
          category: 'SALDO_AWAL_SIMPANAN',
          direction: 'in',
          amount: 3610000,
          reference_id: null,
          description: 'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)',
        },
        {
          id: 'cf-setor-jan-31',
          transaction_date: '2026-01-31',
          created_at: '2026-01-31T09:00:00.000Z',
          category: 'SETORAN_SIMPANAN',
          direction: 'in',
          amount: 450000,
          reference_id: null,
          description: 'Setoran Simpanan Wajib Jan 2026',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({
                    data: cfRows.filter((r) => r.category === 'SALDO_AWAL_SIMPANAN'),
                    error: null,
                  }),
                };
              }
              return {
                lt: vi.fn().mockReturnValue({
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
                gte: vi.fn().mockReturnValue({
                  lte: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: cfRows, error: null }),
                  }),
                }),
              };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'monthly_closings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({ data: [], error: null }),
              }),
            }),
          };
        }
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const report = await getCashFlowReport('2026-01-01', '2026-01-31', 'all');
      expect(report.openingBalance).toBe(3610000);
      expect(report.prePeriodOpeningBalance).toBe(0);
      expect(report.inflowTotal).toBe(450000);
      expect(report.outflowTotal).toBe(0);
      expect(report.netCashflow).toBe(450000);
      expect(report.closingBalance).toBe(4060000);
      expect(report.transactions).toHaveLength(2);
      expect(report.transactions[0]).toMatchObject({
        kategori: 'SALDO_AWAL_SIMPANAN',
        isOpeningRow: true,
        kas_masuk: 0,
        kas_keluar: 0,
        saldo_berjalan: 3610000,
      });
      expect(report.transactions[1]).toMatchObject({
        kategori: 'SETORAN_SIMPANAN',
        kas_masuk: 450000,
        kas_keluar: 0,
        saldo_berjalan: 4060000,
      });

      const exportRows = buildCashFlowExportSheetRows({
        startDate: '2026-01-01',
        endDate: '2026-01-31',
        transactions: report.transactions,
        inflowTotal: report.inflowTotal,
        outflowTotal: report.outflowTotal,
        netCashflow: report.closingBalance ?? 4060000,
        openingBalance: report.openingBalance,
        prePeriodOpeningBalance: report.prePeriodOpeningBalance,
      });
      expect(exportRows[2]).toEqual(['Saldo Awal s/d 01/01/2026: Rp 3.610.000']);
      expect(exportRows.some((r) => r[1] === 'SALDO-AWAL')).toBe(false);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('realizes goodsFinancingMargin in Jan 2026 (not Nov 2026) when loan_repayment has paid-period Jan 2026 even though payment_date is Nov 2026', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const repayRows = [
        {
          id: 'rep-jan-backdated',
          loan_id: 'loan-brg-jan',
          schedule_id: 'sch-jan-1',
          amount_paid: 460000,
          principal_portion: 400000,
          margin_portion: 60000,
          period_year: 2026,
          period_month: 1,
          transaction_date: '2026-01-31',
          payment_date: '2026-11-15T10:00:00.000Z',
          payment_method: 'POTONG_GAJI',
          receipt_number: 'KW2601-0001',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'loan_repayments') {
          return {
            select: vi.fn().mockImplementation(() => {
              let gteVal = '';
              let lteVal = '';
              const chain: any = {
                gte: vi.fn((_col: string, val: string) => {
                  gteVal = val;
                  return chain;
                }),
                lte: vi.fn((_col: string, val: string) => {
                  lteVal = val;
                  return chain;
                }),
                order: vi.fn(() => chain),
                range: vi.fn(async () => ({
                  data: repayRows.filter(
                    (r) => r.transaction_date >= gteVal && r.transaction_date <= lteVal
                  ),
                  error: null,
                })),
              };
              return chain;
            }),
          };
        }
        if (table === 'loan_schedules') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: 'sch-jan-1',
                      period_number: 1,
                      target_amount: 460000,
                      paid_amount: 460000,
                      status: 'paid',
                      principal_portion: 400000,
                      margin_portion: 60000,
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'loans') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: 'loan-brg-jan',
                      loan_number: 'LN2601-0001',
                      member_id: 'mem-1',
                      amount: 2300000,
                      principal_amount: 2300000,
                      cost_price: 2000000,
                      markup_amount: 300000,
                      item_description: 'Laptop',
                      status: 'active',
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({
                  data: [{ id: 'mem-1', nrp: '0001', nama: 'Andi' }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'sales' || table === 'cash_flow' || table === 'stock_opname_adjustments') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: [], error: null }),
                    eq: vi.fn().mockReturnValue({
                      order: vi.fn().mockResolvedValue({ data: [], error: null }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const janShu = await getShuEstimation('2026-01-01', '2026-01-31');
      expect(janShu.goodsFinancingMargin).toBe(60000);
      expect(janShu.estimatedShu).toBe(60000);
      expect(janShu.shuReferenceRows).toHaveLength(1);
      expect(janShu.shuReferenceRows![0].rawDate).toBe('2026-01-31');

      const novShu = await getShuEstimation('2026-11-01', '2026-11-30');
      expect(novShu.goodsFinancingMargin).toBe(0);
      expect(novShu.estimatedShu).toBe(0);
      expect(novShu.shuReferenceRows).toHaveLength(0);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getShuEstimation filters POS sales by transaction_date so backdated Jan 2026 sales (created_at in Feb) appear in Jan and not Feb', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const janBackdatedSale = {
        id: 'sale-jan-bd',
        sale_number: 'POS2601-0099',
        member_id: null,
        subtotal: 120000,
        discount: 0,
        total_amount: 120000,
        paid_cash: 120000,
        paid_deposit: 0,
        paid_credit: 0,
        payment_scheme: 'cash',
        transaction_date: '2026-01-31',
        period_year: 2026,
        period_month: 1,
        created_at: '2026-02-05T10:00:00.000Z',
      };

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          let gteVal = '';
          let lteVal = '';
          const chain: any = {
            select: vi.fn(() => chain),
            gte: vi.fn((_col: string, val: string) => {
              gteVal = val;
              return chain;
            }),
            lte: vi.fn((_col: string, val: string) => {
              lteVal = val;
              return chain;
            }),
            eq: vi.fn(() => {
              const matches =
                janBackdatedSale.transaction_date >= gteVal &&
                janBackdatedSale.transaction_date <= lteVal;
              return Promise.resolve({
                data: matches ? [janBackdatedSale] : [],
                error: null,
              });
            }),
          };
          return chain;
        }
        if (table === 'sale_items') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    sale_id: 'sale-jan-bd',
                    product_id: 'prod-jan',
                    product_name: 'Kopi Susu',
                    quantity: 2,
                    unit_price: 60000,
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'prod-jan', name: 'Kopi Susu', buy_price: 45000, category_id: null }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'cash_flow' || table === 'loan_repayments' || table === 'stock_opname_adjustments') {
          return {
            select: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const janShu = await getShuEstimation('2026-01-01', '2026-01-31');
      expect(janShu.grossSales).toBe(120000);
      expect(janShu.cogs).toBe(90000);
      expect(janShu.grossProfit).toBe(30000);
      expect(janShu.shuReferenceRows).toHaveLength(1);
      expect(janShu.shuReferenceRows![0].rawDate).toBe('2026-01-31');

      const febShu = await getShuEstimation('2026-02-01', '2026-02-28');
      expect(febShu.grossSales).toBe(0);
      expect(febShu.cogs).toBe(0);
      expect(febShu.shuReferenceRows).toHaveLength(0);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('getCashFlowReport routes backdated Jan 2026 TALANGAN_GAGAL_DEBET and PELUNASAN_GAGAL_DEBET (created_at in Feb) into Jan report and Feb openingBalance', async () => {
    const defaultFromImpl = (supabase.from as any).getMockImplementation();
    try {
      const cfRows = [
        {
          id: 'cf-fd-out-jan',
          transaction_date: '2026-01-31',
          created_at: '2026-02-05T09:00:00.000Z',
          category: 'TALANGAN_GAGAL_DEBET',
          direction: 'out',
          amount: 500000,
          reference_id: 'fd-jan-1',
          description: 'Dana Talangan Gagal Debet — 05040232 - ADITYA YUDHA (Jan 2026)',
        },
        {
          id: 'cf-fd-in-jan',
          transaction_date: '2026-01-31',
          created_at: '2026-02-10T09:00:00.000Z',
          category: 'PELUNASAN_GAGAL_DEBET',
          direction: 'in',
          amount: 200000,
          reference_id: 'fd-jan-1',
          description: 'Pelunasan Gagal Debet (KW-GD-001) — 05040232 - ADITYA YUDHA (Sisa: Rp 300.000)',
        },
      ];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') {
          return {
            select: vi.fn().mockImplementation((cols: string) => {
              if (cols === '*') {
                return {
                  eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                };
              }
              return {
                lt: vi.fn((col: string, val: string) => ({
                  order: vi.fn().mockReturnValue({
                    range: vi.fn().mockResolvedValue({
                      data: cfRows.filter((r) =>
                        col === 'transaction_date' ? r.transaction_date < val : r.created_at < val
                      ),
                      error: null,
                    }),
                  }),
                })),
                gte: vi.fn((col: string, startVal: string) => ({
                  lte: vi.fn((_col2: string, endVal: string) => ({
                    order: vi.fn().mockResolvedValue({
                      data: cfRows.filter((r) => {
                        const d = col === 'transaction_date' ? r.transaction_date : r.created_at;
                        return d >= startVal && d <= endVal;
                      }),
                      error: null,
                    }),
                  })),
                })),
              };
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  gt: vi.fn().mockReturnValue({
                    order: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    gt: vi.fn().mockResolvedValue({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'monthly_closings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({ data: [], error: null }),
              }),
            }),
          };
        }
        if (table === 'store_credit_payments') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const janReport = await getCashFlowReport('2026-01-01', '2026-01-31', 'all');
      expect(janReport.openingBalance).toBe(0);
      expect(janReport.inflowTotal).toBe(200000);
      expect(janReport.outflowTotal).toBe(500000);
      expect(janReport.closingBalance).toBe(-300000);
      expect(janReport.transactions).toHaveLength(2);
      expect(janReport.transactions.every((t) => t.transaction_date === '2026-01-31')).toBe(true);

      const febReport = await getCashFlowReport('2026-02-01', '2026-02-28', 'all');
      expect(febReport.openingBalance).toBe(-300000);
      expect(febReport.inflowTotal).toBe(0);
      expect(febReport.outflowTotal).toBe(0);
      expect(febReport.transactions).toHaveLength(0);
    } finally {
      if (defaultFromImpl) {
        (supabase.from as any).mockImplementation(defaultFromImpl);
      }
    }
  });

  it('computes member savings liability up to endDate including deposits, withdrawals, and legacy fallback', () => {
    const txs = [
      {
        id: 'tx-1',
        member_deposit_id: 'md-1',
        transaction_type: 'deposit',
        amount: 5000000,
        for_year: 2026,
        for_month: 11,
        transaction_date: '2026-11-10',
      },
      {
        id: 'tx-2',
        member_deposit_id: 'md-2',
        transaction_type: 'deposit',
        amount: 4500000,
        for_year: 2026,
        for_month: 12,
        transaction_date: '2026-12-05',
      },
      {
        id: 'tx-3',
        member_deposit_id: 'md-1',
        transaction_type: 'withdrawal',
        amount: 500000,
        transaction_date: '2026-12-20',
      },
      {
        id: 'tx-4',
        member_deposit_id: 'md-2',
        transaction_type: 'deposit',
        amount: 1000000,
        for_year: 2027,
        for_month: 1,
        transaction_date: '2027-01-05',
      },
      {
        id: 'tx-5',
        member_deposit_id: 'md-1',
        transaction_type: 'termination',
        amount: 200000,
        transaction_date: '2027-01-10',
      },
    ];
    const memberDeposits = [
      { id: 'md-1', balance: 4500000, created_at: '2026-01-01T00:00:00Z' },
      { id: 'md-2', balance: 4500000, created_at: '2026-01-01T00:00:00Z' },
      { id: 'md-legacy', balance: 250000, created_at: '2026-06-01T00:00:00Z' },
      { id: 'md-future', balance: 999000, created_at: '2027-02-01T00:00:00Z' },
    ];

    const summary = computeMemberSavingsLiabilityAsOf(txs, '2026-12-31', memberDeposits);
    expect(summary.totalDepositsIn).toBe(5000000 + 4500000 + 250000);
    expect(summary.totalWithdrawalsOut).toBe(500000);
    expect(summary.totalMemberSavings).toBe(9250000);
  });

  it('computes inventory asset valuation (stock * buy_price) only for active stocked products', () => {
    const summary = computeInventoryAssetSummary([
      { id: 'p1', stock: 10, buy_price: 15000, is_active: true },
      { id: 'p2', stock: 5, buy_price: 20000, is_active: null },
      { id: 'p3', stock: 8, buy_price: 50000, is_active: false }, // inactive ignored
      { id: 'p4', stock: 0, buy_price: 30000, is_active: true }, // zero stock ignored
      { id: 'p5', stock: -2, buy_price: 10000, is_active: true }, // negative stock ignored
      { id: 'p6', stock: 3, buy_price: 0, is_active: true }, // counted in SKU/units, 0 valuation
    ]);

    expect(summary.totalInventoryAssetValue).toBe(10 * 15000 + 5 * 20000);
    expect(summary.activeSkuCount).toBe(3);
    expect(summary.totalStockUnits).toBe(18);
  });

  it('computes compact balance sheet summary with balanced Aktiva = Passiva breakdown (including benchmark, supplier debt, and negative equity)', () => {
    const benchmarkSummary = computeCompactBalanceSummary({
      netCashBalance: 100000000,
      totalLoanReceivable: 500000000,
      totalStoreCreditReceivable: 196073,
      totalInventoryAssetValue: 869000000,
      totalMemberSavings: 3650000,
      unpaidSupplierDebt: 0,
      currentPeriodNetShu: 9734,
    });
    expect(benchmarkSummary.totalCurrentAssets).toBe(1469196073);
    expect(benchmarkSummary.totalMemberSavings).toBe(3650000);
    expect(benchmarkSummary.unpaidSupplierDebt).toBe(0);
    expect(benchmarkSummary.totalLiabilities).toBe(3650000);
    expect(benchmarkSummary.currentPeriodNetShu).toBe(9734);
    expect(benchmarkSummary.initialCapitalAndReserves).toBe(1465536339);
    expect(benchmarkSummary.totalEquity).toBe(1465546073);
    expect(benchmarkSummary.totalPassiva).toBe(1469196073);
    expect(benchmarkSummary.isBalanced).toBe(true);
    expect(benchmarkSummary.totalCurrentAssets).toBe(benchmarkSummary.totalPassiva);

    const supplierDebtSummary = computeCompactBalanceSummary({
      netCashBalance: 3591000,
      totalLoanReceivable: 7000000,
      totalStoreCreditReceivable: 18000,
      totalInventoryAssetValue: 1250000,
      totalMemberSavings: 9500000,
      unpaidSupplierDebt: 450000,
      currentPeriodNetShu: 350000,
    });
    expect(supplierDebtSummary.totalCurrentAssets).toBe(11859000);
    expect(supplierDebtSummary.totalLiabilities).toBe(9950000);
    expect(supplierDebtSummary.initialCapitalAndReserves).toBe(1559000);
    expect(supplierDebtSummary.totalEquity).toBe(1909000);
    expect(supplierDebtSummary.totalPassiva).toBe(11859000);
    expect(supplierDebtSummary.isBalanced).toBe(true);
    expect(supplierDebtSummary.netAssetVsSavingsDiff).toBe(2359000);

    const deficitSummary = computeCompactBalanceSummary({
      netCashBalance: 1000000,
      totalLoanReceivable: 2000000,
      totalStoreCreditReceivable: 0,
      totalMemberSavings: 4500000,
      unpaidSupplierDebt: 0,
      currentPeriodNetShu: 0,
    });
    expect(deficitSummary.totalInventoryAssetValue).toBe(0);
    expect(deficitSummary.totalCurrentAssets).toBe(3000000);
    expect(deficitSummary.initialCapitalAndReserves).toBe(-1500000);
    expect(deficitSummary.totalEquity).toBe(-1500000);
    expect(deficitSummary.totalPassiva).toBe(3000000);
    expect(deficitSummary.isBalanced).toBe(true);
    expect(deficitSummary.netAssetVsSavingsDiff).toBe(-1500000);
  });

  it('renders Rekap Posisi Neraca Lancar panel as balanced two-sided Aktiva vs Passiva layout with positive and negative equity states', () => {
    const balancedHtml = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="cashflow"
        initialStartDate="2026-12-01"
        initialEndDate="2026-12-31"
        initialCashFlowData={{
          openingBalance: 0,
          inflowTotal: 100000000,
          outflowTotal: 0,
          netCashflow: 100000000,
          closingBalance: 100000000,
          transactions: [],
        }}
        initialLoanReceivableSummary={{
          totalLoanReceivable: 500000000,
          activeBorrowersCount: 10,
          activeLoanCount: 10,
        }}
        initialStoreCreditSummary={{
          totalOutstandingReceivable: 196073,
          activeDebtorsCount: 2,
          totalCreditSales: 196073,
          totalRepaid: 0,
        }}
        initialInventoryAssetSummary={{
          totalInventoryAssetValue: 869000000,
          activeSkuCount: 14,
          totalStockUnits: 120,
        }}
        initialMemberSavingsSummary={{
          totalMemberSavings: 3650000,
          totalDepositsIn: 3650000,
          totalWithdrawalsOut: 0,
        }}
        initialShuData={{
          grossSales: 500000,
          cogs: 490266,
          grossProfit: 9734,
          goodsFinancingMargin: 0,
          opex: 0,
          estimatedShu: 9734,
          marginPercentage: 1.9,
          marginPerKategori: [],
          shuReferenceRows: [],
        }}
      />
    );

    expect(balancedHtml).toContain('data-testid="compact-balance-sheet-panel"');
    expect(balancedHtml).toContain('Rekap Posisi Neraca Lancar');
    expect(balancedHtml).toContain('per 31/12/2026');
    expect(balancedHtml).toContain('BALANCE • Aktiva = Passiva');
    expect(balancedHtml).toContain('SISI AKTIVA (Harta Lancar)');
    expect(balancedHtml).toContain('Kas Bersih Brankas');
    expect(balancedHtml).toContain('Rp 100.000.000');
    expect(balancedHtml).toContain('Piutang Pinjaman Anggota');
    expect(balancedHtml).toContain('Rp 500.000.000');
    expect(balancedHtml).toContain('Piutang Bon Toko');
    expect(balancedHtml).toContain('Rp 196.073');
    expect(balancedHtml).toContain('Persediaan Stok Barang');
    expect(balancedHtml).toContain('Rp 869.000.000');
    expect(balancedHtml).toContain('14 SKU tersedia (120 unit)');
    expect(balancedHtml).toContain('href="/admin/produk"');
    expect(balancedHtml).toContain('TOTAL AKTIVA');
    expect(balancedHtml).toContain('Rp 1.469.196.073');
    expect(balancedHtml).toContain('SISI PASSIVA (Kewajiban &amp; Ekuitas Modal)');
    expect(balancedHtml).toContain('A. Kewajiban / Hutang');
    expect(balancedHtml).toContain('Kewajiban Simpanan Anggota');
    expect(balancedHtml).toContain('Rp 3.650.000');
    expect(balancedHtml).toContain('Hutang Dagang Supplier');
    expect(balancedHtml).toContain('Rp 0');
    expect(balancedHtml).toContain('B. Modal &amp; Ekuitas Koperasi');
    expect(balancedHtml).toContain('Modal Awal &amp; Cadangan Koperasi');
    expect(balancedHtml).toContain('Rp 1.465.536.339');
    expect(balancedHtml).toContain('SHU Tahun Berjalan');
    expect(balancedHtml).toContain('Rp 9.734');
    expect(balancedHtml).toContain('TOTAL PASSIVA');
    expect(balancedHtml).toContain('data-testid="info-tooltip-neraca-ringkas"');

    const negativeEquityHtml = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="cashflow"
        initialStartDate="2026-12-01"
        initialEndDate="2026-12-31"
        initialCashFlowData={{
          openingBalance: 0,
          inflowTotal: 1000000,
          outflowTotal: 0,
          netCashflow: 1000000,
          closingBalance: 1000000,
          transactions: [],
        }}
        initialLoanReceivableSummary={{
          totalLoanReceivable: 2000000,
          activeBorrowersCount: 1,
          activeLoanCount: 1,
        }}
        initialStoreCreditSummary={{
          totalOutstandingReceivable: 0,
          activeDebtorsCount: 0,
          totalCreditSales: 0,
          totalRepaid: 0,
        }}
        initialInventoryAssetSummary={{
          totalInventoryAssetValue: 0,
          activeSkuCount: 0,
          totalStockUnits: 0,
        }}
        initialMemberSavingsSummary={{
          totalMemberSavings: 4500000,
          totalDepositsIn: 4500000,
          totalWithdrawalsOut: 0,
        }}
      />
    );

    expect(negativeEquityHtml).toContain('BALANCE • Aktiva = Passiva');
    expect(negativeEquityHtml).toContain('Rp 3.000.000');
    expect(negativeEquityHtml).toContain('- Rp 1.500.000');
    expect(negativeEquityHtml).toContain('text-rose-700');
  });

  it('appends balanced Aktiva = Passiva breakdown rows in buildCashFlowExportSheetRows when balanceSummary is provided', () => {
    const balanceSummary = computeCompactBalanceSummary({
      netCashBalance: 3591000,
      totalLoanReceivable: 7000000,
      totalStoreCreditReceivable: 18000,
      totalInventoryAssetValue: 1250000,
      totalMemberSavings: 9500000,
      unpaidSupplierDebt: 0,
      currentPeriodNetShu: 359000,
    });

    const rows = buildCashFlowExportSheetRows({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      transactions: [],
      inflowTotal: 3591000,
      outflowTotal: 0,
      netCashflow: 3591000,
      balanceSummary,
    });

    expect(rows).toContainEqual([
      'REKAP POSISI NERACA LANCAR (PER 31/12/2026)',
      'STATUS: BALANCE (Aktiva = Passiva)',
    ]);
    expect(rows).toContainEqual(['Kas Bersih Brankas', 3591000]);
    expect(rows).toContainEqual(['Piutang Pinjaman Anggota', 7000000]);
    expect(rows).toContainEqual(['Piutang Bon Toko', 18000]);
    expect(rows).toContainEqual(['Persediaan Stok Barang (Stok × Harga Beli)', 1250000]);
    expect(rows).toContainEqual(['TOTAL AKTIVA', 11859000]);
    expect(rows).toContainEqual(['A. Kewajiban / Hutang', 9500000]);
    expect(rows).toContainEqual(['  - Kewajiban Simpanan Anggota', 9500000]);
    expect(rows).toContainEqual(['  - Hutang Dagang Supplier', 0]);
    expect(rows).toContainEqual(['B. Modal & Ekuitas Koperasi', 2359000]);
    expect(rows).toContainEqual(['  - Modal Awal & Cadangan Koperasi (Cut-Off)', 2000000]);
    expect(rows).toContainEqual(['  - SHU Tahun Berjalan', 359000]);
    expect(rows).toContainEqual(['TOTAL PASSIVA', 11859000]);
  });

  it('consolidates 13 top-up installments into 1 collapsible row, supports searching by LN2612-0001 or child CF ref, and keeps export totals exact', () => {
    const rawInstallments: CashFlowTransaction[] = Array.from({ length: 13 }, (_, idx) => {
      const period = idx + 2;
      return {
        id: `cf-topup-${period}`,
        tanggal: '02/12/2026',
        transaction_date: '2026-12-02',
        referensi: `CF-TOPUP${String(period).padStart(2, '0')}`,
        deskripsi: `Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 (Bln ke-${period}) — 79060276 - ANWARUL MUSTOFA [KW2612-00${String(period).padStart(2, '0')}]`,
        kategori: 'angsuran_pinjaman',
        unit_usaha: 'Umum',
        kas_masuk: 500000,
        kas_keluar: 0,
        saldo_berjalan: (idx + 1) * 500000,
        reference_id: `rep-${period}`,
        direction: 'in',
        created_at: `2026-12-02T08:00:${String(period).padStart(2, '0')}.000Z`,
      };
    });

    const disbursementRow: CashFlowTransaction = {
      id: 'cf-disb-ln2612',
      tanggal: '02/12/2026',
      transaction_date: '2026-12-02',
      referensi: 'CF-DISBLN01',
      deskripsi:
        'Pencairan Pinjaman [LN2612-0001] — 79060276 - ANWARUL MUSTOFA (Tenor 20 Bln, Potong Pelunasan SALDO-AWAL-79060276-PINJAMANREGULER Rp 6.500.000)',
      kategori: 'pencairan_pinjaman',
      unit_usaha: 'Umum',
      kas_masuk: 0,
      kas_keluar: 10000000,
      saldo_berjalan: -3500000,
      reference_id: 'loan-ln2612-0001',
      direction: 'out',
      created_at: '2026-12-02T08:01:00.000Z',
    };

    const html = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="cashflow"
        initialStartDate="2026-12-01"
        initialEndDate="2026-12-31"
        initialCashFlowData={{
          openingBalance: 0,
          inflowTotal: 6500000,
          outflowTotal: 10000000,
          netCashflow: -3500000,
          closingBalance: -3500000,
          transactions: [...rawInstallments, disbursementRow],
        }}
      />
    );

    expect(html).toContain(
      'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 • 79060276 - ANWARUL MUSTOFA (13 Termin: Bln ke-2 s/d ke-14)'
    );
    expect(html).toContain('Rincian (13)');
    expect(html).toContain('Pelunasan Top-Up');
    expect(html).toContain('+12');
    expect(html).toContain('data-topup-group="true"');
    expect(html).toContain('2 transaksi');

    // Searching by LN2612-0001 or child CF ref matches consolidated row
    const htmlWithSearchNewLoan = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="cashflow"
        initialStartDate="2026-12-01"
        initialEndDate="2026-12-31"
        initialCashFlowSearchQuery="LN2612-0001"
        initialCashFlowData={{
          openingBalance: 0,
          inflowTotal: 6500000,
          outflowTotal: 10000000,
          netCashflow: -3500000,
          closingBalance: -3500000,
          transactions: [...rawInstallments, disbursementRow],
        }}
      />
    );
    expect(htmlWithSearchNewLoan).toContain('2 / 2 transaksi');

    const htmlWithChildRefSearch = renderToStaticMarkup(
      <LaporanKeuangan
        initialActiveTab="cashflow"
        initialStartDate="2026-12-01"
        initialEndDate="2026-12-31"
        initialCashFlowSearchQuery="CF-TOPUP14"
        initialCashFlowData={{
          openingBalance: 0,
          inflowTotal: 6500000,
          outflowTotal: 10000000,
          netCashflow: -3500000,
          closingBalance: -3500000,
          transactions: [...rawInstallments, disbursementRow],
        }}
      />
    );
    expect(htmlWithChildRefSearch).toContain('1 / 2 transaksi');
    expect(htmlWithChildRefSearch).toContain('Rp 6.500.000');

    // Export sheet rows match consolidated view
    const groupedForExport = sortCashFlowTransactionsByDate(
      filterCashFlowTransactions(
        [
          {
            ...rawInstallments[0],
            id: 'topup-group-cf-topup-2',
            deskripsi:
              'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 • 79060276 - ANWARUL MUSTOFA (13 Termin: Bln ke-2 s/d ke-14)',
            kategori: 'pelunasan_topup',
            kas_masuk: 6500000,
            saldo_berjalan: 6500000,
            isTopupGroup: true,
            subRows: rawInstallments,
          },
          disbursementRow,
        ],
        'LN2612-0001',
        []
      ),
      'asc'
    );
    const sheetRows = buildCashFlowExportSheetRows({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      transactions: groupedForExport,
      inflowTotal: 6500000,
      outflowTotal: 10000000,
      netCashflow: -3500000,
    });
    expect(sheetRows).toContainEqual([
      '02/12/2026',
      'CF-TOPUP02',
      'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 • 79060276 - ANWARUL MUSTOFA (13 Termin: Bln ke-2 s/d ke-14)',
      'Pelunasan Top-Up',
      'Umum',
      6500000,
      0,
      6500000,
    ]);
  });
});

describe('Pasangan Ayat Jurnal Umum (Debet / Kredit) pada Mutasi Arus Kas Terperinci', () => {
  it('resolveCounterpartAccount maps all cooperative cash inflow and outflow categories accurately', () => {
    // Inflows -> counterpart KREDIT
    expect(
      resolveCounterpartAccount({
        type: 'in',
        category: 'SETORAN_SIMPANAN',
        description: 'Setoran Simpanan Wajib Anggota',
      })
    ).toEqual({
      counterpartAccount: 'Kewajiban Simpanan Anggota (Hutang Bertambah)',
      counterpartAccountKey: 'KEWAJIBAN_SIMPANAN',
      counterpartAccountLabel: 'Kewajiban Simpanan Anggota',
      counterpartNote: 'Hutang Bertambah',
      counterpartSide: 'KREDIT',
    });

    expect(
      resolveCounterpartAccount({
        type: 'in',
        category: 'angsuran_pinjaman',
        description: 'Angsuran Pinjaman Pokok & Jasa',
      })
    ).toEqual({
      counterpartAccount: 'Piutang Pinjaman Anggota (Berkurang)',
      counterpartAccountKey: 'PIUTANG_PINJAMAN',
      counterpartAccountLabel: 'Piutang Pinjaman Anggota',
      counterpartNote: 'Berkurang',
      counterpartSide: 'KREDIT',
    });

    expect(
      resolveCounterpartAccount({
        type: 'in',
        category: 'PELUNASAN_TOPUP',
        description: 'Pelunasan Top-Up Pinjaman',
      })
    ).toEqual({
      counterpartAccount: 'Piutang Pinjaman Anggota (Berkurang)',
      counterpartAccountKey: 'PIUTANG_PINJAMAN',
      counterpartAccountLabel: 'Piutang Pinjaman Anggota',
      counterpartNote: 'Berkurang',
      counterpartSide: 'KREDIT',
    });

    expect(
      resolveCounterpartAccount({
        type: 'in',
        category: 'PELUNASAN_BON_TOKO',
        description: 'Pelunasan Bon Toko Anggota',
      })
    ).toEqual({
      counterpartAccount: 'Piutang Bon Toko Anggota (Berkurang)',
      counterpartAccountKey: 'PIUTANG_BON',
      counterpartAccountLabel: 'Piutang Bon Toko Anggota',
      counterpartNote: 'Berkurang',
      counterpartSide: 'KREDIT',
    });

    expect(
      resolveCounterpartAccount({
        type: 'in',
        category: 'penjualan_tunai',
        description: 'Penjualan Tunai INV-001',
      })
    ).toEqual({
      counterpartAccount: 'Pendapatan Penjualan Retail (Bertambah)',
      counterpartAccountKey: 'PENDAPATAN_RETAIL',
      counterpartAccountLabel: 'Pendapatan Penjualan Retail',
      counterpartNote: 'Bertambah',
      counterpartSide: 'KREDIT',
    });

    expect(
      resolveCounterpartAccount({
        type: 'in',
        category: 'PELUNASAN_GAGAL_DEBET',
        description: 'Pelunasan Gagal Debet Anggota',
      })
    ).toEqual({
      counterpartAccount: 'Piutang Talangan Gagal Debet (Berkurang)',
      counterpartAccountKey: 'PIUTANG_TALANGAN',
      counterpartAccountLabel: 'Piutang Talangan Gagal Debet',
      counterpartNote: 'Berkurang',
      counterpartSide: 'KREDIT',
    });

    expect(
      resolveCounterpartAccount({
        type: 'in',
        category: 'KATEGORI_KHUSUS_IN',
        categoryLabel: 'Hibah Lainnya',
        description: 'Penerimaan Khusus',
      })
    ).toEqual({
      counterpartAccount: 'Akun Lawan Hibah Lainnya (Kredit)',
      counterpartAccountKey: 'LAINNYA_HIBAH_LAINNYA',
      counterpartAccountLabel: 'Akun Lawan Hibah Lainnya',
      counterpartNote: 'Kredit',
      counterpartSide: 'KREDIT',
    });

    // Outflows -> counterpart DEBET
    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'pembiayaan_barang',
        description: 'Pembiayaan Barang Anggota',
      })
    ).toEqual({
      counterpartAccount: 'Piutang Pembiayaan / Pinjaman Anggota (Bertambah)',
      counterpartAccountKey: 'PIUTANG_PINJAMAN',
      counterpartAccountLabel: 'Piutang Pinjaman Anggota',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'pencairan_pinjaman',
        description: 'Pencairan Pinjaman Anggota',
      })
    ).toEqual({
      counterpartAccount: 'Piutang Pembiayaan / Pinjaman Anggota (Bertambah)',
      counterpartAccountKey: 'PIUTANG_PINJAMAN',
      counterpartAccountLabel: 'Piutang Pinjaman Anggota',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'TALANGAN_GAGAL_DEBET',
        description: 'Dana Talangan Gagal Debet',
      })
    ).toEqual({
      counterpartAccount: 'Piutang Talangan Gagal Debet (Bertambah)',
      counterpartAccountKey: 'PIUTANG_TALANGAN',
      counterpartAccountLabel: 'Piutang Talangan Gagal Debet',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'penarikan_simpanan',
        description: 'Penarikan Simpanan Sukarela',
      })
    ).toEqual({
      counterpartAccount: 'Kewajiban Simpanan Anggota (Hutang Berkurang)',
      counterpartAccountKey: 'KEWAJIBAN_SIMPANAN',
      counterpartAccountLabel: 'Kewajiban Simpanan Anggota',
      counterpartNote: 'Hutang Berkurang',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'KLIRING_ANGGOTA_KELUAR',
        description: 'Kliring Anggota Keluar',
      })
    ).toEqual({
      counterpartAccount: 'Kewajiban Simpanan Anggota (Hutang Berkurang)',
      counterpartAccountKey: 'KEWAJIBAN_SIMPANAN',
      counterpartAccountLabel: 'Kewajiban Simpanan Anggota',
      counterpartNote: 'Hutang Berkurang',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'MODAL_KASIR_AWAL',
        description: 'Penyerahan Modal Kas Kecil Awal Shift Kasir',
      })
    ).toEqual({
      counterpartAccount: 'Kas Kecil / Laci Kasir (Bertambah)',
      counterpartAccountKey: 'KAS_KECIL',
      counterpartAccountLabel: 'Kas Kecil / Laci Kasir',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'restock_supplier',
        description: 'Pembelian Stok Supplier',
      })
    ).toEqual({
      counterpartAccount: 'Persediaan Barang / Beban Operasional (Bertambah)',
      counterpartAccountKey: 'PERSEDIAAN_BEBAN',
      counterpartAccountLabel: 'Persediaan Barang / Beban Operasional',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'beban_operasional',
        description: 'Biaya Listrik Kantor',
      })
    ).toEqual({
      counterpartAccount: 'Persediaan Barang / Beban Operasional (Bertambah)',
      counterpartAccountKey: 'PERSEDIAAN_BEBAN',
      counterpartAccountLabel: 'Persediaan Barang / Beban Operasional',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    });

    expect(
      resolveCounterpartAccount({
        type: 'out',
        category: 'KATEGORI_KHUSUS_OUT',
        categoryLabel: 'Lainnya Out',
        description: 'Pengeluaran Khusus',
      })
    ).toEqual({
      counterpartAccount: 'Akun Lawan Lainnya Out (Debet)',
      counterpartAccountKey: 'LAINNYA_LAINNYA_OUT',
      counterpartAccountLabel: 'Akun Lawan Lainnya Out',
      counterpartNote: 'Debet',
      counterpartSide: 'DEBET',
    });
  });

  it('getJournalCounterpartInfo returns null for opening rows and zero-amount rows', () => {
    expect(
      getJournalCounterpartInfo({
        isOpeningRow: true,
        kas_masuk: 3660000,
        kas_keluar: 0,
        kategori: 'SALDO_AWAL_SIMPANAN',
      })
    ).toBeNull();

    expect(
      getJournalCounterpartInfo({
        kas_masuk: 0,
        kas_keluar: 0,
        kategori: 'setoran_simpanan',
      })
    ).toBeNull();

    expect(
      getJournalCounterpartInfo({
        kas_masuk: 200000,
        kas_keluar: 0,
        kategori: 'SETORAN_SIMPANAN',
        deskripsi: 'Setoran Simpanan Wajib',
      })
    ).toEqual({
      type: 'in',
      kasSide: 'DEBET',
      kasPositionLabel: 'Debet: Kas Brankas',
      counterpartAccount: 'Kewajiban Simpanan Anggota (Hutang Bertambah)',
      counterpartAccountKey: 'KEWAJIBAN_SIMPANAN',
      counterpartAccountLabel: 'Kewajiban Simpanan Anggota',
      counterpartNote: 'Hutang Bertambah',
      counterpartSide: 'KREDIT',
      amount: 200000,
    });
  });

  it('UI SSR renders paired General Journal rows by default without altering Saldo Berjalan or TOTAL', () => {
    const sampleData = {
      openingBalance: 3660000,
      inflowTotal: 200000,
      outflowTotal: 13500000,
      netCashflow: -13300000,
      closingBalance: -9640000,
      transactions: [
        {
          id: 'open-1',
          tanggal: '01/12/2026',
          referensi: 'CF-OPEN001',
          deskripsi: 'Saldo Awal Simpanan Anggota (Cut-Off)',
          kategori: 'SALDO_AWAL_SIMPANAN',
          unit_usaha: 'Umum',
          kas_masuk: 0,
          kas_keluar: 0,
          saldo_berjalan: 3660000,
          isOpeningRow: true,
          opening_amount: 3660000,
        },
        {
          id: 'tx-in-1',
          tanggal: '02/12/2026',
          referensi: 'CF-A7B0BCF7',
          deskripsi: 'Setoran Simpanan Wajib Anggota [Des 2026]',
          kategori: 'SETORAN_SIMPANAN',
          unit_usaha: 'Umum',
          kas_masuk: 200000,
          kas_keluar: 0,
          saldo_berjalan: 3860000,
          direction: 'in' as const,
        },
        {
          id: 'tx-out-1',
          tanggal: '02/12/2026',
          referensi: 'CF-7EF2CF37',
          deskripsi: 'Pencairan Pinjaman Anggota LN-001',
          kategori: 'pencairan_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 0,
          kas_keluar: 13500000,
          saldo_berjalan: -9640000,
          direction: 'out' as const,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-12-01"
          initialEndDate="2026-12-31"
          initialCashFlowData={sampleData}
        />
      </MemoryRouter>
    );

    // Toggle present and active by default
    expect(html).toContain('data-testid="cashflow-journal-pairs-toggle"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('Kas Masuk / Debet (Rp)');
    expect(html).toContain('Kas Keluar / Kredit (Rp)');

    // Opening row must NOT have a counterpart row
    expect(html).not.toContain('data-testid="cashflow-journal-pair-row-open-1"');

    // Inflow transaction pair
    expect(html).toContain('Debet: Kas Brankas');
    expect(html).toContain('data-testid="cashflow-journal-pair-row-tx-in-1"');
    const inPairStart = html.indexOf('data-testid="cashflow-journal-pair-row-tx-in-1"');
    const inPairSlice = html.slice(inPairStart, html.indexOf('</tr>', inPairStart));
    expect(inPairSlice).toContain('Kewajiban Simpanan Anggota (Hutang Bertambah)');
    expect(inPairSlice).toContain('KREDIT');
    expect(inPairSlice).toContain('Rp 200.000');
    expect(inPairSlice).toContain('(Jurnal Lawan)');

    // Outflow transaction pair
    expect(html).toContain('Kredit: Kas Brankas');
    expect(html).toContain('data-testid="cashflow-journal-pair-row-tx-out-1"');
    const outPairStart = html.indexOf('data-testid="cashflow-journal-pair-row-tx-out-1"');
    const outPairSlice = html.slice(outPairStart, html.indexOf('</tr>', outPairStart));
    expect(outPairSlice).toContain('Piutang Pembiayaan / Pinjaman Anggota (Bertambah)');
    expect(outPairSlice).toContain('DEBET');
    expect(outPairSlice).toContain('Rp 13.500.000');
    expect(outPairSlice).toContain('(Jurnal Lawan)');

    // Running balances & undoubled TOTAL in footer
    expect(html).toContain('Rp 3.860.000');
    const tfootStart = html.indexOf('<tfoot');
    const tfootSlice = html.slice(tfootStart);
    expect(tfootSlice).toContain('Rp 200.000');
    expect(tfootSlice).toContain('Rp 13.500.000');
    expect(tfootSlice).not.toContain('Rp 400.000');
    expect(tfootSlice).not.toContain('Rp 27.000.000');
  });

  it('UI SSR omits counterpart rows when initialShowJournalPairs is false while preserving running balance and TOTAL', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-12-01"
          initialEndDate="2026-12-31"
          initialShowJournalPairs={false}
          initialCashFlowData={{
            openingBalance: 0,
            inflowTotal: 200000,
            outflowTotal: 13500000,
            netCashflow: -13300000,
            closingBalance: -13300000,
            transactions: [
              {
                id: 'tx-in-off',
                tanggal: '02/12/2026',
                referensi: 'CF-A7B0BCF7',
                deskripsi: 'Setoran Simpanan Wajib Anggota',
                kategori: 'SETORAN_SIMPANAN',
                unit_usaha: 'Umum',
                kas_masuk: 200000,
                kas_keluar: 0,
                saldo_berjalan: 200000,
                direction: 'in' as const,
              },
            ],
          }}
        />
      </MemoryRouter>
    );

    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain('data-journal-counterpart="true"');
    expect(html).not.toContain('Debet: Kas Brankas');
    expect(html).toContain('Rp 200.000');
  });

  it('buildCashFlowExportSheetRows appends counterpart rows when showJournalPairs is true without doubling TOTAL', () => {
    const rows = buildCashFlowExportSheetRows({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      showJournalPairs: true,
      inflowTotal: 200000,
      outflowTotal: 13500000,
      netCashflow: -13300000,
      transactions: [
        {
          id: 'tx-1',
          tanggal: '02/12/2026',
          referensi: 'CF-A7B0BCF7',
          deskripsi: 'Setoran Simpanan Wajib Anggota',
          kategori: 'SETORAN_SIMPANAN',
          unit_usaha: 'Umum',
          kas_masuk: 200000,
          kas_keluar: 0,
          saldo_berjalan: 200000,
        },
        {
          id: 'tx-2',
          tanggal: '02/12/2026',
          referensi: 'CF-7EF2CF37',
          deskripsi: 'Pencairan Pinjaman Anggota',
          kategori: 'pencairan_pinjaman',
          unit_usaha: 'Umum',
          kas_masuk: 0,
          kas_keluar: 13500000,
          saldo_berjalan: -13300000,
        },
      ],
    });

    expect(rows).toContainEqual([
      'Tanggal',
      'Referensi',
      'Deskripsi',
      'Kategori',
      'Unit',
      'Kas Masuk / Debet',
      'Kas Keluar / Kredit',
      'Saldo Berjalan',
    ]);
    expect(rows).toContainEqual([
      '',
      '',
      '↳ Kewajiban Simpanan Anggota (Hutang Bertambah) [KREDIT]',
      'Jurnal Lawan (KREDIT)',
      'Umum',
      0,
      200000,
      '-',
    ]);
    expect(rows).toContainEqual([
      '',
      '',
      '↳ Piutang Pembiayaan / Pinjaman Anggota (Bertambah) [DEBET]',
      'Jurnal Lawan (DEBET)',
      'Umum',
      13500000,
      0,
      '-',
    ]);
    expect(rows[rows.length - 1]).toEqual([
      '',
      '',
      '',
      '',
      'TOTAL',
      200000,
      13500000,
      -13300000,
    ]);
  });

  it('buildCashFlowCounterpartOptions groups inflow and outflow mutations by canonical account key and ignores opening rows', () => {
    const sampleTxs: CashFlowTransaction[] = [
      {
        id: 'open-1',
        tanggal: '01/12/2026',
        referensi: 'CF-OPEN',
        deskripsi: 'Saldo Awal Simpanan Anggota',
        kategori: 'SALDO_AWAL_SIMPANAN',
        unit_usaha: 'Umum',
        kas_masuk: 0,
        kas_keluar: 0,
        saldo_berjalan: 5000000,
        isOpeningRow: true,
      },
      {
        id: 'sav-in',
        tanggal: '02/12/2026',
        referensi: 'CF-SAV-IN',
        deskripsi: 'Setoran Simpanan Wajib',
        kategori: 'SETORAN_SIMPANAN',
        unit_usaha: 'Simpan Pinjam',
        kas_masuk: 250000,
        kas_keluar: 0,
        saldo_berjalan: 5250000,
      },
      {
        id: 'sav-out',
        tanggal: '03/12/2026',
        referensi: 'CF-SAV-OUT',
        deskripsi: 'Penarikan Simpanan Sukarela',
        kategori: 'penarikan_simpanan',
        unit_usaha: 'Simpan Pinjam',
        kas_masuk: 0,
        kas_keluar: 100000,
        saldo_berjalan: 5150000,
      },
      {
        id: 'loan-out',
        tanggal: '04/12/2026',
        referensi: 'CF-LOAN-OUT',
        deskripsi: 'Pencairan Pinjaman Anggota',
        kategori: 'pencairan_pinjaman',
        unit_usaha: 'Simpan Pinjam',
        kas_masuk: 0,
        kas_keluar: 3000000,
        saldo_berjalan: 2150000,
      },
      {
        id: 'loan-in',
        tanggal: '05/12/2026',
        referensi: 'CF-LOAN-IN',
        deskripsi: 'Angsuran Pinjaman Pokok',
        kategori: 'angsuran_pinjaman',
        unit_usaha: 'Simpan Pinjam',
        kas_masuk: 750000,
        kas_keluar: 0,
        saldo_berjalan: 2900000,
      },
    ];

    expect(buildCashFlowCounterpartOptions(sampleTxs)).toEqual([
      {
        key: 'KEWAJIBAN_SIMPANAN',
        label: 'Kewajiban Simpanan Anggota',
        count: 2,
      },
      {
        key: 'PIUTANG_PINJAMAN',
        label: 'Piutang Pinjaman Anggota',
        count: 2,
      },
    ]);
  });

  it('filterCashFlowTransactions and computeCounterpartAccountTotals filter accurately by counterpartAccountKey and combine with search/category', () => {
    const sampleTxs: CashFlowTransaction[] = [
      {
        id: 'sav-in',
        tanggal: '02/12/2026',
        referensi: 'CF-SAV-IN',
        deskripsi: 'Setoran Simpanan Wajib Budi',
        kategori: 'SETORAN_SIMPANAN',
        unit_usaha: 'Simpan Pinjam',
        kas_masuk: 250000,
        kas_keluar: 0,
        saldo_berjalan: 250000,
      },
      {
        id: 'sav-out',
        tanggal: '03/12/2026',
        referensi: 'CF-SAV-OUT',
        deskripsi: 'Penarikan Simpanan Sukarela Ani',
        kategori: 'penarikan_simpanan',
        unit_usaha: 'Simpan Pinjam',
        kas_masuk: 0,
        kas_keluar: 100000,
        saldo_berjalan: 150000,
      },
      {
        id: 'pos-in',
        tanggal: '04/12/2026',
        referensi: 'CF-POS-IN',
        deskripsi: 'Penjualan Tunai INV-101',
        kategori: 'penjualan_tunai',
        unit_usaha: 'Retail Toko',
        kas_masuk: 50000,
        kas_keluar: 0,
        saldo_berjalan: 200000,
      },
    ];

    const savingsOnly = filterCashFlowTransactions(sampleTxs, '', [], 'KEWAJIBAN_SIMPANAN');
    expect(savingsOnly.map((t) => t.id)).toEqual(['sav-in', 'sav-out']);

    expect(computeCounterpartAccountTotals(savingsOnly)).toEqual({
      count: 2,
      totalDebit: 100000,
      totalCredit: 250000,
    });

    const combinedSearch = filterCashFlowTransactions(
      sampleTxs,
      'budi',
      [],
      'KEWAJIBAN_SIMPANAN'
    );
    expect(combinedSearch.map((t) => t.id)).toEqual(['sav-in']);
  });

  it('buildCashFlowExportSheetRows includes Filter Akun Lawan metadata row when selectedCounterpartAccountLabel is provided', () => {
    const rows = buildCashFlowExportSheetRows({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      inflowTotal: 250000,
      outflowTotal: 100000,
      netCashflow: 150000,
      selectedCounterpartAccountLabel: 'Kewajiban Simpanan Anggota',
      showJournalPairs: true,
      transactions: [
        {
          id: 'sav-in',
          tanggal: '02/12/2026',
          referensi: 'CF-SAV-IN',
          deskripsi: 'Setoran Simpanan Wajib',
          kategori: 'SETORAN_SIMPANAN',
          unit_usaha: 'Simpan Pinjam',
          kas_masuk: 250000,
          kas_keluar: 0,
          saldo_berjalan: 250000,
        },
      ],
    });

    expect(rows).toContainEqual(['Filter Akun Lawan: Kewajiban Simpanan Anggota']);
  });

  it('UI SSR renders active counterpart filter banner, filtered rows, updated TOTAL, and clickable counterpart buttons', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LaporanKeuangan
          initialActiveTab="cashflow"
          initialStartDate="2026-12-01"
          initialEndDate="2026-12-31"
          initialSelectedCounterpartAccount={{
            key: 'KEWAJIBAN_SIMPANAN',
            label: 'Kewajiban Simpanan Anggota',
          }}
          initialCashFlowData={{
            openingBalance: 0,
            inflowTotal: 250000,
            outflowTotal: 13600000,
            netCashflow: -13350000,
            closingBalance: -13350000,
            transactions: [
              {
                id: 'tx-sav-in',
                tanggal: '02/12/2026',
                referensi: 'CF-SAV-01',
                deskripsi: 'Setoran Simpanan Wajib',
                kategori: 'SETORAN_SIMPANAN',
                unit_usaha: 'Simpan Pinjam',
                kas_masuk: 250000,
                kas_keluar: 0,
                saldo_berjalan: 250000,
                direction: 'in',
              },
              {
                id: 'tx-sav-out',
                tanggal: '03/12/2026',
                referensi: 'CF-SAV-02',
                deskripsi: 'Penarikan Simpanan Sukarela',
                kategori: 'penarikan_simpanan',
                unit_usaha: 'Simpan Pinjam',
                kas_masuk: 0,
                kas_keluar: 100000,
                saldo_berjalan: 150000,
                direction: 'out',
              },
              {
                id: 'tx-loan-out',
                tanggal: '04/12/2026',
                referensi: 'CF-LOAN-01',
                deskripsi: 'Pencairan Pinjaman Anggota',
                kategori: 'pencairan_pinjaman',
                unit_usaha: 'Simpan Pinjam',
                kas_masuk: 0,
                kas_keluar: 13500000,
                saldo_berjalan: -13350000,
                direction: 'out',
              },
            ],
          }}
        />
      </MemoryRouter>
    );

    expect(html).toContain('data-testid="cashflow-counterpart-filter-trigger"');
    expect(html).toContain('data-testid="cashflow-active-counterpart-banner"');
    expect(html).toContain('Filter Akun Lawan:');
    expect(html).toContain('Kewajiban Simpanan Anggota');
    expect(html).toContain('(2 transaksi)');
    expect(html).toContain('Total Sisi Debet: Rp 100.000');
    expect(html).toContain('Total Sisi Kredit: Rp 250.000');
    expect(html).toContain('data-testid="cashflow-reset-counterpart-filter"');

    // Filtered rows included & active clickable button marked aria-pressed="true"
    expect(html).toContain('CF-SAV-01');
    expect(html).toContain('CF-SAV-02');
    expect(html).toContain('data-testid="cashflow-counterpart-filter-btn-tx-sav-in"');
    expect(html).toContain('aria-pressed="true"');

    // Non-matching loan row excluded
    expect(html).not.toContain('CF-LOAN-01');

    // Footer TOTAL reflects filtered rows only (250k in, 100k out, 150k net)
    const tfootStart = html.indexOf('<tfoot');
    const tfootSlice = html.slice(tfootStart);
    expect(tfootSlice).toContain('(Terfilter — 2 transaksi)');
    expect(tfootSlice).toContain('Rp 250.000');
    expect(tfootSlice).toContain('Rp 100.000');
    expect(tfootSlice).toContain('Rp 150.000');
  });
});
