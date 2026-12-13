import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import LebaranDatesTab, { CancelCycleConfirmModal } from './LebaranDatesTab';

const { consumeSeededCycles, setSeededCycles } = vi.hoisted(() => {
  let cycles: any[] | null = null;
  return {
    consumeSeededCycles: () => {
      const next = cycles;
      cycles = null;
      return next;
    },
    setSeededCycles: (next: any[] | null) => {
      cycles = next;
    },
  };
});

vi.mock('react', async (importActual) => {
  const actual = await importActual<typeof import('react')>();
  return {
    ...actual,
    useState: ((initialState: unknown) => {
      if (Array.isArray(initialState) && initialState.length === 0) {
        const seeded = consumeSeededCycles();
        if (seeded !== null) {
          return [seeded, vi.fn()] as any;
        }
      }
      return actual.useState(initialState as any);
    }) as typeof actual.useState,
  };
});

vi.mock('../../../services/bulkWithdrawalService', () => ({
  bulkWithdrawalService: {
    getLebaranDisbursementCycles: vi.fn().mockResolvedValue([]),
    getCycleRecipients: vi.fn().mockResolvedValue([]),
  },
  resolveCycleEffectiveDate: (cycle?: { cut_off_date?: string; disbursement_date?: string } | null) =>
    cycle?.cut_off_date || cycle?.disbursement_date || null,
  formatCycleDisplayDate: (cycle?: { cut_off_date?: string; disbursement_date?: string } | null) =>
    cycle?.cut_off_date || cycle?.disbursement_date ? '10 April 2024' : '-',
}));

describe('LebaranDatesTab Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setSeededCycles(null);
  });

  afterEach(() => {
    setSeededCycles(null);
  });

  it('renders automatic cycle history table without manual date input form or replay button', () => {
    const html = renderToStaticMarkup(<LebaranDatesTab />);

    // Confirm manual date form and replay button are NOT present
    expect(html).not.toContain('Daftar Tanggal Pencairan Simpanan Lebaran');
    expect(html).not.toContain('Kosongkan Ulang Sesuai Semua Tanggal');
    expect(html).not.toContain('Tambah Tanggal Pencairan (1 per 1)');
    expect(html).not.toContain('+ Tambah Tanggal');
    expect(html).not.toContain('Input Banyak Sekaligus (Bulk)');
    expect(html).not.toContain('Tempel Daftar Tanggal');

    // History Table
    expect(html).toContain('Riwayat Seluruh Tanggal Pencairan Lebaran');
    expect(html).toContain('Tanggal pencairan tercatat secara otomatis');
    expect(html).toContain('Refresh Riwayat');
  });

  it('renders Cancel Pencairan action button exclusively on COMPLETED cycles while keeping manual date input and replay buttons absent', () => {
    setSeededCycles([
      {
        id: 'cycle-completed-1',
        cycle_name: 'Pencairan THR 2026',
        disbursement_date: '2026-03-20',
        cut_off_date: '2026-03-20',
        source_type: 'MASSAL',
        total_members: 24,
        total_amount: 48000000,
        status: 'COMPLETED',
        notes: 'Batch 1',
        created_at: '2026-03-20T05:00:00Z',
        updated_at: '2026-03-20T05:00:00Z',
      },
      {
        id: 'cycle-rejected-1',
        cycle_name: 'Pencairan THR 2025 (Dibatalkan)',
        disbursement_date: '2025-03-25',
        cut_off_date: '2025-03-25',
        source_type: 'MASSAL',
        total_members: 10,
        total_amount: 20000000,
        status: 'REJECTED',
        notes: 'Sudah dibatalkan',
        created_at: '2025-03-25T05:00:00Z',
        updated_at: '2025-03-26T05:00:00Z',
      },
    ]);

    const html = renderToStaticMarkup(<LebaranDatesTab />);

    expect(html).toContain('Pencairan THR 2026');
    expect(html).toContain('24 Anggota');
    expect(html).toContain('48.000.000');
    expect(html).toContain('Selesai');
    expect(html).toContain('Dibatalkan');
    expect(html).toContain('Lihat Penerima');
    expect(html).toContain('Cancel Pencairan');
    expect(html.match(/Cancel Pencairan/g)).toHaveLength(1);

    // Manual date input and replay buttons must remain absent
    expect(html).not.toContain('Daftar Tanggal Pencairan Simpanan Lebaran');
    expect(html).not.toContain('Kosongkan Ulang Sesuai Semua Tanggal');
    expect(html).not.toContain('Tambah Tanggal Pencairan (1 per 1)');
    expect(html).not.toContain('Input Banyak Sekaligus (Bulk)');
  });

  it('renders CancelCycleConfirmModal with cycle details, member_deposits & cash_flow warning, and confirm button', () => {
    const html = renderToStaticMarkup(
      <CancelCycleConfirmModal
        cycle={{
          id: 'cycle-comp-1',
          cycle_name: 'Pencairan THR 2026',
          disbursement_date: '2026-03-20',
          cut_off_date: '2026-03-20',
          source_type: 'MASSAL',
          total_members: 12,
          total_amount: 24000000,
          status: 'COMPLETED',
          created_at: '2026-03-20T05:00:00Z',
          updated_at: '2026-03-20T05:00:00Z',
        }}
        reason="Koreksi tanggal"
        isSubmitting={false}
        error={null}
        onReasonChange={vi.fn()}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />
    );

    expect(html).toContain('Konfirmasi Cancel Pencairan');
    expect(html).toContain('Pencairan THR 2026');
    expect(html).toContain('12 Anggota');
    expect(html).toContain('24.000.000');
    expect(html).toContain('member_deposits');
    expect(html).toContain('cash_flow');
    expect(html).toContain('Ya, Cancel Pencairan');
  });
});

