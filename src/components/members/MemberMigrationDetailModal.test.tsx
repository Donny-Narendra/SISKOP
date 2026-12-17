import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import MemberMigrationDetailModal, { extractMigrationDeposits } from './MemberMigrationDetailModal';
import { Anggota } from '../../services/koperasiService';

describe('MemberMigrationDetailModal - Snapshot Data Migrasi Awal Anggota', () => {
  const dummyMember: Anggota = {
    id: 'member-123',
    nrp: '78010234',
    nama: 'Bripka Joko Susilo',
    tanggal_lahir: '1983-08-15',
    bank_account_number: '9876543210',
    membership_status: 'ACTIVE',
    status: 'aktif',
    created_at: '2023-01-15T00:00:00.000Z'
  };

  it('renders nothing when isOpen is false', () => {
    const html = renderToStaticMarkup(
      <MemberMigrationDetailModal
        isOpen={false}
        onClose={vi.fn()}
        member={dummyMember}
      />
    );
    expect(html).toBe('');
  });

  it('renders nothing when member is null', () => {
    const html = renderToStaticMarkup(
      <MemberMigrationDetailModal
        isOpen={true}
        onClose={vi.fn()}
        member={null}
      />
    );
    expect(html).toBe('');
  });

  it('renders header with NRP, nama, and 14-kolom badge when open', () => {
    const html = renderToStaticMarkup(
      <MemberMigrationDetailModal
        isOpen={true}
        onClose={vi.fn()}
        member={dummyMember}
      />
    );

    expect(html).toContain('Rincian Data Migrasi Awal Anggota');
    expect(html).toContain('14 Kolom Snapshot');
    expect(html).toContain('78010234');
    expect(html).toContain('Bripka Joko Susilo');
  });

  it('renders Card 1 with member profile and employment details', () => {
    const html = renderToStaticMarkup(
      <MemberMigrationDetailModal
        isOpen={true}
        onClose={vi.fn()}
        member={dummyMember}
      />
    );

    expect(html).toContain('Card 1: Profil &amp; Kepegawaian');
    expect(html).toContain('78010234');
    expect(html).toContain('Bripka Joko Susilo');
    expect(html).toContain('15 Agustus 1983');
    expect(html).toContain('9876543210');
    expect(html).toContain('ACTIVE');
  });

  it('renders Card 2 with initial migration deposits and total', () => {
    const html = renderToStaticMarkup(
      <MemberMigrationDetailModal
        isOpen={true}
        onClose={vi.fn()}
        member={dummyMember}
      />
    );

    expect(html).toContain('Card 2: Simpanan Awal Migrasi');
    expect(html).toContain('Simpanan Pokok');
    expect(html).toContain('Simpanan Wajib (Utuh)');
    expect(html).toContain('Simpanan Belanja');
    expect(html).toContain('Simpanan Lebaran');
    expect(html).toContain('Total Akumulasi Simpanan Awal');
  });

  it('renders Card 3 with neutral badge when member has no loan', () => {
    const html = renderToStaticMarkup(
      <MemberMigrationDetailModal
        isOpen={true}
        onClose={vi.fn()}
        member={dummyMember}
      />
    );

    expect(html).toContain('Card 3: Pinjaman Bawaan Migrasi');
    expect(html).toContain('Tidak Memiliki Pinjaman Bawaan Migrasi');
  });

  it('renders footer with historical snapshot explanation and close button', () => {
    const html = renderToStaticMarkup(
      <MemberMigrationDetailModal
        isOpen={true}
        onClose={vi.fn()}
        member={dummyMember}
      />
    );

    expect(html).toContain('Data ini merupakan catatan historis snapshot migrasi anggota (14 Kolom Template)');
    expect(html).toContain('Tutup');
  });
});

describe('extractMigrationDeposits - Engine 2 (1 Baris + JSON) Balances Calculation', () => {
  it('extracts clean Engine 2 balances and calculates total (Joko Ramadhan clean case)', () => {
    const mockDeposits = [
      {
        deposit_types: { name: 'Simpanan Pokok', code: 'SP' },
        deposit_type_code: 'SP',
        balance: 10000,
      },
      {
        deposit_types: { name: 'Simpanan Wajib', code: 'SW' },
        deposit_type_code: 'SW',
        balance: 2000000,
      },
      {
        deposit_types: { name: 'Simpanan Belanja', code: 'SB' },
        deposit_type_code: 'SB',
        balance: 500000,
      },
      {
        deposit_types: { name: 'Simpanan Lebaran', code: 'SL' },
        deposit_type_code: 'SL',
        balance: 300000,
      },
    ];

    const result = extractMigrationDeposits(mockDeposits);
    expect(result.pokok).toBe(10000);
    expect(result.wajib).toBe(2000000);
    expect(result.belanja).toBe(500000);
    expect(result.lebaran).toBe(300000);
    expect(result.total).toBe(2810000);
  });

  it('falls back to latest monthly_summary_json end_bal when balance is 0', () => {
    const mockDeposits = [
      {
        deposit_types: { name: 'Simpanan Pokok', code: 'SP' },
        balance: 0,
        monthly_summary_json: JSON.stringify({
          '2023-01': { in: 10000, out: 0, end_bal: 10000, paid: false },
        }),
      },
      {
        deposit_types: { name: 'Simpanan Wajib', code: 'SW' },
        balance: 2000000,
      },
      {
        deposit_types: { name: 'Simpanan Belanja', code: 'SB' },
        balance: 500000,
      },
      {
        deposit_types: { name: 'Simpanan Lebaran', code: 'SL' },
        balance: 300000,
      },
    ];

    const result = extractMigrationDeposits(mockDeposits);
    expect(result.pokok).toBe(10000);
    expect(result.wajib).toBe(2000000);
    expect(result.belanja).toBe(500000);
    expect(result.lebaran).toBe(300000);
    expect(result.total).toBe(2810000);
  });

  it('recognizes canonical deposit type codes (SP, SW, SB, SHR/SL)', () => {
    const mockDeposits = [
      { deposit_type_code: 'SP', balance: 50000 },
      { deposit_type_code: 'SW', balance: 150000 },
      { deposit_type_code: 'SB', balance: 75000 },
      { deposit_type_code: 'SHR', balance: 25000 },
    ];

    const result = extractMigrationDeposits(mockDeposits);
    expect(result.pokok).toBe(50000);
    expect(result.wajib).toBe(150000);
    expect(result.belanja).toBe(75000);
    expect(result.lebaran).toBe(25000);
    expect(result.total).toBe(300000);
  });

  it('handles zero balance accounts gracefully', () => {
    const mockDeposits = [
      {
        deposit_types: { name: 'Simpanan Pokok', code: 'SP' },
        balance: 0,
      },
    ];

    const result = extractMigrationDeposits(mockDeposits);
    expect(result.pokok).toBe(0);
    expect(result.wajib).toBe(0);
    expect(result.belanja).toBe(0);
    expect(result.lebaran).toBe(0);
    expect(result.total).toBe(0);
  });

  it('reads latest period from multi-month monthly_summary_json without accumulating old months', () => {
    const mockDeposits = [
      {
        deposit_types: { name: 'Simpanan Pokok', code: 'SP' },
        balance: 0,
        monthly_summary_json: JSON.stringify({
          '2023-01': { in: 10000, out: 0, end_bal: 10000, paid: false },
          '2023-11': { in: 0, out: 0, end_bal: 10000, paid: false },
        }),
      },
    ];

    const result = extractMigrationDeposits(mockDeposits);
    expect(result.pokok).toBe(10000);
    expect(result.total).toBe(10000);
  });
});

