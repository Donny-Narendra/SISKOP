import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import LebaranDatesTab, { CancelCycleConfirmModal } from './LebaranDatesTab';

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

