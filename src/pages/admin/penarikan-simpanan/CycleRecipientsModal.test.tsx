import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import CycleRecipientsModal, { MemberCancelInlinePrompt } from './CycleRecipientsModal';
import { LebaranDisbursementCycle } from '../../../services/bulkWithdrawalService';

vi.mock('../../../services/bulkWithdrawalService', () => ({
  bulkWithdrawalService: {
    getCycleRecipients: vi.fn().mockResolvedValue([]),
  },
  resolveCycleEffectiveDate: (cycle?: { cut_off_date?: string; disbursement_date?: string } | null) =>
    cycle?.cut_off_date || cycle?.disbursement_date || null,
  formatCycleDisplayDate: (cycle?: { cut_off_date?: string; disbursement_date?: string } | null) =>
    cycle?.cut_off_date || cycle?.disbursement_date ? '10 April 2024' : '-',
}));

describe('CycleRecipientsModal Component', () => {
  const mockCycle: LebaranDisbursementCycle = {
    id: 'cycle-123',
    cycle_name: 'Pencairan Lebaran 1445 H',
    disbursement_date: '2024-04-10',
    cut_off_date: '2024-04-10',
    total_members: 15,
    total_amount: 15000000,
    status: 'COMPLETED',
    source_type: 'HISTORICAL_INPUT',
    created_at: '2024-04-10T00:00:00Z',
    updated_at: '2024-04-10T00:00:00Z'
  };

  it('renders modal with cycle details and export buttons when open', () => {
    const html = renderToStaticMarkup(
      <CycleRecipientsModal
        isOpen={true}
        onClose={vi.fn()}
        cycle={mockCycle}
      />
    );

    expect(html).toContain('Daftar Penerima Pencairan Simpanan Lebaran');
    expect(html).toContain('Pencairan Lebaran 1445 H');
    expect(html).toContain('Total Penerima:');
    expect(html).toContain('Total Dana:');
    expect(html).toContain('Ekspor CSV');
    expect(html).toContain('Cari NRP, Nama, atau Rekening...');
  });

  it('renders nothing when isOpen is false', () => {
    const html = renderToStaticMarkup(
      <CycleRecipientsModal
        isOpen={false}
        onClose={vi.fn()}
        cycle={mockCycle}
      />
    );

    expect(html).toBe('');
  });

  it('renders MemberCancelInlinePrompt with recipient info, reason input, and Konfirmasi Cancel Pencairan button', () => {
    const html = renderToStaticMarkup(
      <MemberCancelInlinePrompt
        recipient={{
          id: 'item-1',
          cycle_id: 'cycle-123',
          member_id: 'mem-1',
          nrp: '8501001',
          member_name: 'Budi Santoso',
          bank_account: '1234567890',
          amount_disbursed: 2400000,
          created_at: '2026-03-20T05:00:00Z',
        }}
        reason="Salah data rekening"
        isSubmitting={false}
        onReasonChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />
    );

    expect(html).toContain('Konfirmasi Cancel Pencairan Anggota: Budi Santoso (8501001)');
    expect(html).toContain('2.400.000');
    expect(html).toContain('Konfirmasi Cancel Pencairan');
    expect(html).toContain('Alasan cancel pencairan (opsional)...');
  });
});

