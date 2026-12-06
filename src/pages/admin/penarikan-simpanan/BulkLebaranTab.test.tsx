import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BulkLebaranTab from './BulkLebaranTab';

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
    expect(html).toContain('Tanggal Pencairan / Cut-Off');
    expect(html).toContain('id="mass-cutoff-date-input"');
    expect(html).toContain('Refresh Simulasi');
    expect(html).toContain('Ekspor Nominatif');
    expect(html).toContain('Eksekusi Pencairan Massal');

    // Table Headers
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
});
