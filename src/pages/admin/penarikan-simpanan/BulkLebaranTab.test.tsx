import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BulkLebaranTab, {
  computeCheckedLebaranSummary,
  filterLebaranSimulationMembers,
  getDefaultCheckedLebaranMemberIds,
} from './BulkLebaranTab';
import type { LebaranSimulationMember } from '../../../services/bulkWithdrawalService';

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-001', role: 'admin', full_name: 'Admin' },
    loading: false,
  }),
}));

vi.mock('../../../lib/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({}),
}));

describe('BulkLebaranTab Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders clean focused UI: banner, metrics, action buttons, and nominatif recipient table', () => {
    const html = renderToStaticMarkup(<BulkLebaranTab />);

    // Top Banner
    expect(html).toContain('Status Siklus Terakhir');
    expect(html).toContain('Segarkan');

    // Metric Cards
    expect(html).toContain('Total Anggota Penerima');
    expect(html).toContain('Total Dana Lebaran Siap Cair');
    expect(html).toContain('Rata-Rata Tabungan / Anggota');

    // Filters & Actions
    expect(html).toContain('id="lebaran-satker-filter"');
    expect(html).toContain('Semua Satker');
    expect(html).toContain('Cari No. Ref, NRP, Nama, Satker, atau Rekening...');
    expect(html).toContain('Tanggal Pencairan / Cut-Off');
    expect(html).toContain('id="mass-cutoff-date-input"');
    expect(html).toContain('Refresh Simulasi');
    expect(html).toContain('Ekspor Nominatif');
    expect(html).toContain('Eksekusi Pencairan Massal');

    // Table Headers & checklist header
    expect(html).toContain('aria-label="Pilih semua anggota"');
    expect(html).toContain('Daftar Nominatif Penerima Pencairan Simpanan Lebaran');
    expect(html).toContain('Saldo Saat Ini');
    expect(html).toContain('Saldo Hak Cair (s/d Cut-Off)');
    expect(html).toContain('Sisa Tabungan Pasca-Cair');
    expect(html).toContain('Rincian Komponen Cair');

    // Verify Tab 2 is clean: historical date form & replay controls are moved out
    expect(html).not.toContain('Tambah Tanggal Pencairan Terlewat / Historis');
    expect(html).not.toContain('Kosongkan Ulang Sesuai Semua Tanggal');
    expect(html).not.toContain('Riwayat Tanggal Pencairan &amp; Simulasi Pengosongan Ulang');
  });

  it('filters by Satker and searches across No. Ref, NRP, Nama, Satker, while defaulting all balance > 0 checked', () => {
    const members: LebaranSimulationMember[] = [
      {
        memberId: 'm-1',
        nomor_referensi: 'REF-001',
        nrp: '8501001',
        nama: 'Budi Santoso',
        satker: 'POLRES METRO',
        tanggal_lahir: null,
        bankAccount: '111222',
        bankName: 'BRI',
        saldoLebaran: 1200000,
        currentTotalBalance: 1200000,
        eligibleAmount: 1200000,
        remainingAfterDisbursement: 0,
        breakdownSummary: '(6x200k)',
        hasActiveLoan: false,
        activeLoanRemaining: 0,
        depositHistorySummary: '(6x200k)',
        depositHistorySegments: [],
      },
      {
        memberId: 'm-2',
        nomor_referensi: 'REF-002',
        nrp: '8602002',
        nama: 'Siti Aminah',
        satker: 'POLDA METRO',
        tanggal_lahir: null,
        bankAccount: '333444',
        bankName: 'BRI',
        saldoLebaran: 800000,
        currentTotalBalance: 800000,
        eligibleAmount: 800000,
        remainingAfterDisbursement: 0,
        breakdownSummary: '(4x200k)',
        hasActiveLoan: true,
        activeLoanRemaining: 500000,
        depositHistorySummary: '(4x200k)',
        depositHistorySegments: [],
      },
      {
        memberId: 'm-0',
        nomor_referensi: 'REF-003',
        nrp: '8703003',
        nama: 'Saldo Nol',
        satker: 'POLRES METRO',
        tanggal_lahir: null,
        bankAccount: '555666',
        bankName: 'BRI',
        saldoLebaran: 0,
        currentTotalBalance: 0,
        eligibleAmount: 0,
        remainingAfterDisbursement: 0,
        breakdownSummary: '-',
        hasActiveLoan: false,
        activeLoanRemaining: 0,
        depositHistorySummary: '-',
        depositHistorySegments: [],
      },
    ];

    const defaultChecked = getDefaultCheckedLebaranMemberIds(members);
    expect(Array.from(defaultChecked)).toEqual(['m-1', 'm-2']);

    expect(
      filterLebaranSimulationMembers(members, { satkerFilter: 'POLRES METRO' }).map(
        (m) => m.memberId
      )
    ).toEqual(['m-1', 'm-0']);

    expect(
      filterLebaranSimulationMembers(members, { searchQuery: 'REF-002' }).map((m) => m.memberId)
    ).toEqual(['m-2']);
    expect(
      filterLebaranSimulationMembers(members, { searchQuery: '8501001' }).map((m) => m.memberId)
    ).toEqual(['m-1']);
    expect(
      filterLebaranSimulationMembers(members, { searchQuery: 'POLDA' }).map((m) => m.memberId)
    ).toEqual(['m-2']);

    const fullSummary = computeCheckedLebaranSummary(members, defaultChecked, 'all');
    expect(fullSummary.checkedMembers).toHaveLength(2);
    expect(fullSummary.totalAmount).toBe(2000000);

    const satkerSummary = computeCheckedLebaranSummary(members, defaultChecked, 'POLRES METRO');
    expect(satkerSummary.checkedMembers).toHaveLength(1);
    expect(satkerSummary.totalAmount).toBe(1200000);

    const uncheckedSet = new Set(['m-2']);
    const partialSummary = computeCheckedLebaranSummary(members, uncheckedSet, 'all');
    expect(partialSummary.checkedMembers).toHaveLength(1);
    expect(partialSummary.totalAmount).toBe(800000);
  });
});
