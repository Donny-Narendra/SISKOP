import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import PengajuanPinjaman, {
  SimulationPanel,
  formatCurrency,
  calculateAvailableTenors,
  submitLoanApplication,
  getTodayLocalIso,
  isBackdatedLoanDate,
  computeInstallmentScheduleRange,
  isActiveApplicantMember,
  fetchSyncedActiveLoanApplicants,
  fetchSyncedActiveLoanTypes,
} from './PengajuanPinjaman';
import {
  loanService,
  getRealtimeMemberLoans,
  computeRealRemainingPrincipal,
  computeEarliestUnpaidScheduleInfo,
  MIN_REMAINING_THP,
} from '../../services/loanService';
import { LoanType } from '../../services/koperasiService';
import {
  getRealtimeMemberFlexibleCredits,
  type FlexibleCreditRecord,
} from '../../services/flexibleCreditService';
import { apiFetch } from '../../lib/apiClient';
import { clearAllMasterSyncCache } from '../../utils/masterSyncCache';

// Mock AdminLayout
vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

// Mock apiClient
vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({}),
}));

describe('PengajuanPinjaman Page & SimulationPanel Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('formatCurrency helper', () => {
    it('formats positive, zero, and negative values to IDR currency format', () => {
      const formattedPositive = formatCurrency(1500000);
      expect(formattedPositive).toContain('1.500.000');

      const formattedZero = formatCurrency(0);
      expect(formattedZero).toContain('0');

      const formattedNegative = formatCurrency(-500000);
      expect(formattedNegative).toContain('500.000');
    });
  });

  describe('Full Page Initial Rendering', () => {
    it('renders page layout, title, form inputs, and prompt to select member', () => {
      const html = renderToStaticMarkup(<PengajuanPinjaman />);

      expect(html).toContain('Pengajuan Pinjaman Baru');
      expect(html).toContain('Ajukan pinjaman dengan validasi sisa THP otomatis.');
      expect(html).toContain('Anggota Pemohon');
      expect(html).toContain('Cari No. Referensi, NRP, Nama, atau Satker Anggota...');
      expect(html).toContain('Keperluan Pinjaman (Tujuan Pembelian)');
      expect(html).toContain('Plafon Pinjaman (Rp)');
      expect(html).toContain('Tenor (Bulan)');
      expect(html).toContain('Simulasi &amp; Kelayakan');
      expect(html).toContain('Pilih anggota terlebih dahulu untuk melihat kelayakan THP.');
      expect(html).toContain('Ajukan Pinjaman');
    });

    it('renders with populated member and pre-calculated loan input values', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialPurpose="Beli Laptop"
          initialAmount={12000000}
          initialTenor={12}
          initialThpData={{
            master_thp: 5000000,
            active_installments: 1000000,
            remaining_thp: 4000000
          }}
        />
      );

      expect(html).toContain('Sertu Bambang');
      expect(html).toContain('Beli Laptop');
      expect(html).toContain('Memenuhi Syarat');
      expect(html).toContain('Sisa THP Akhir');
    });

    it('renders imported THP member (e.g. Wawan Gunawan) with Rp 5.000.000 THP and active status', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-wawan"
          initialAnggotaList={[
            {
              id: 'm-wawan',
              nrp: '123456',
              nama: 'Wawan Gunawan',
              master_thp: 0,
              take_home_pay: 5000000,
              salary: null
            }
          ]}
        />
      );

      // Anggota terpilih
      expect(html).toContain('Wawan Gunawan');
      // Gaji Pokok (Master THP) langsung menampilkan Rp 5.000.000
      expect(html).toContain('5.000.000');
      // Memenuhi syarat & Sisa THP Akhir menampilkan Rp 5.000.000
      expect(html).toContain('Memenuhi Syarat');
      // Kotak merah tidak muncul
      expect(html).not.toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).not.toContain('Data Master THP anggota ini masih Rp 0 di sistem');
    });

    it('renders member with formatted string salary and cleans non-numeric characters', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-str"
          initialAnggotaList={[
            {
              id: 'm-str',
              nrp: '99999',
              nama: 'Prajurit Teguh',
              master_thp: 0,
              take_home_pay: null,
              salary: 'Rp 4.500.000'
            }
          ]}
        />
      );

      expect(html).toContain('Prajurit Teguh');
      expect(html).toContain('4.500.000');
      expect(html).toContain('Memenuhi Syarat');
      expect(html).not.toContain('Tidak Memenuhi Syarat Batas Minimum THP');
    });
  });

  describe('SimulationPanel Component Tests', () => {
    it('renders empty guide state when thpData is null', () => {
      const html = renderToStaticMarkup(<SimulationPanel thpData={null} newInstallment={0} />);

      expect(html).toContain('Simulasi &amp; Kelayakan');
      expect(html).toContain('Pilih anggota terlebih dahulu untuk melihat kelayakan THP.');
      expect(html).not.toContain('Sisa THP Akhir');
    });

    it('renders Memenuhi Syarat banner when remaining THP after deduction exceeds MIN_REMAINING_THP', () => {
      const thpData = {
        master_thp: 6000000,
        active_installments: 1000000,
        remaining_thp: 5000000
      };
      // Monthly installment = 1,000,000 -> final remaining = 4,000,000 (>= 1,500,000)
      const html = renderToStaticMarkup(<SimulationPanel thpData={thpData} newInstallment={1000000} />);

      expect(html).toContain('Gaji Pokok (Master THP)');
      expect(html).toContain('Cicilan Berjalan');
      expect(html).toContain('Sisa THP Saat Ini');
      expect(html).toContain('Estimasi Cicilan Baru');
      expect(html).toContain('Sisa THP Akhir');
      expect(html).toContain('text-green-600');
      expect(html).toContain('Memenuhi Syarat');
      expect(html).toContain('berada di atas batas minimum');
      expect(html).not.toContain('Tidak Memenuhi Syarat Batas Minimum THP');
    });

    it('renders Tidak Memenuhi Syarat banner with exact shortfall deficit when remaining THP is below threshold', () => {
      const thpData = {
        master_thp: 4000000,
        active_installments: 1500000,
        remaining_thp: 2500000
      };
      // Monthly installment = 1,500,000 -> final remaining = 1,000,000 (shortfall = 500,000)
      const html = renderToStaticMarkup(<SimulationPanel thpData={thpData} newInstallment={1500000} />);

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).toContain('Sisa THP setelah pemotongan diperkirakan hanya');
      expect(html).toContain('kurang');
      expect(html).toContain('dari batas minimum');
      expect(html).toContain('text-red-600');
      // Master THP is 4,000,000 > 0, so zero THP advisory note must NOT be shown
      expect(html).not.toContain('Data Master THP anggota ini masih Rp 0 di sistem');
    });

    it('renders zero-THP advisory note when member master_thp is Rp 0', () => {
      const zeroThpData = {
        master_thp: 0,
        active_installments: 0,
        remaining_thp: 0
      };
      // Monthly installment = 500,000 -> final remaining = -500,000 (shortfall = 2,000,000)
      const html = renderToStaticMarkup(<SimulationPanel thpData={zeroThpData} newInstallment={500000} />);

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).toContain('kurang');
      expect(html).toContain('* Catatan: Data Master THP anggota ini masih Rp 0 di sistem. Silakan update THP anggota terlebih dahulu melalui menu Import Gaji atau Manajemen Anggota.');
    });

    it('renders zero-THP advisory note when master_thp is Rp 0 even before loan amount/tenor is filled', () => {
      const zeroThpData = {
        master_thp: 0,
        active_installments: 0,
        remaining_thp: 0
      };
      // Installment = 0 -> final remaining = 0 (shortfall = 1,500,000)
      const html = renderToStaticMarkup(<SimulationPanel thpData={zeroThpData} newInstallment={0} />);

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).toContain('* Catatan: Data Master THP anggota ini masih Rp 0 di sistem. Silakan update THP anggota terlebih dahulu melalui menu Import Gaji atau Manajemen Anggota.');
    });

    it('renders Iuran Simpanan Rutin line in simulation breakdown', () => {
      const thpData = {
        master_thp: 5000000,
        active_installments: 1000000,
        savings_deduction: 225000,
        remaining_thp: 3775000
      };
      const html = renderToStaticMarkup(<SimulationPanel thpData={thpData} newInstallment={1000000} />);

      expect(html).toContain('Iuran Simpanan Rutin');
      expect(html).toContain('225.000');
      expect(html).toContain('text-rose-600');
      expect(html).toContain('3.775.000');
    });

    it('renders tenor recommendation when current tenor causes THP deficit but longer tenor is viable', () => {
      const thpData = {
        master_thp: 5000000,
        active_installments: 2000000,
        savings_deduction: 200000,
        remaining_thp: 2800000
      };
      // Plafon 20M, Tenor 10 Bulan -> Cicilan 2M -> Sisa THP akhir 800k (Defisit 700k)
      // Tenor 18 Bulan -> Cicilan 1.11M -> Sisa THP akhir 1.68M (>= 1.5M, Memenuhi Syarat!)
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={2000000}
          amount={20000000}
          tenor={10}
        />
      );

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).toContain('Rekomendasi:');
      expect(html).toContain('Pilih tenor 18 bulan atau lebih agar cicilan per bulan menjadi lebih ringan');
      expect(html).toContain('memenuhi syarat sisa THP minimal');
    });

    it('renders interactive apply recommendation button when onSelectTenor is provided', () => {
      const thpData = {
        master_thp: 5000000,
        active_installments: 2000000,
        savings_deduction: 200000,
        remaining_thp: 2800000
      };
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={2000000}
          amount={20000000}
          tenor={10}
          onSelectTenor={() => {}}
        />
      );

      expect(html).toContain('Terapkan Tenor 18 Bulan');
    });

    it('does not render recommendation when loan is already eligible', () => {
      const thpData = {
        master_thp: 5000000,
        active_installments: 1000000,
        savings_deduction: 200000,
        remaining_thp: 3800000
      };
      // Plafon 12M, Tenor 12 -> Cicilan 1M -> Sisa 2.8M (Memenuhi Syarat)
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={1000000}
          amount={12000000}
          tenor={12}
        />
      );

      expect(html).toContain('Memenuhi Syarat');
      expect(html).not.toContain('Rekomendasi:');
    });

    it('does not render recommendation when loan principal is too large for any tenor to qualify', () => {
      const thpData = {
        master_thp: 4000000,
        active_installments: 2000000,
        savings_deduction: 200000,
        remaining_thp: 1800000
      };
      // Plafon 50M -> at tenor 36 = 1.38M/bln -> Sisa = 411k (< 1.5M, no tenor viable)
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={5000000}
          amount={50000000}
          tenor={10}
        />
      );

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).not.toContain('Rekomendasi:');
    });

    it('respects maxTenor limit and does not recommend tenor exceeding maxTenor', () => {
      const thpData = {
        master_thp: 5000000,
        active_installments: 2000000,
        savings_deduction: 200000,
        remaining_thp: 2800000
      };
      // Plafon 20M, Tenor 10 Bulan -> cicilan 2M -> sisa 800k (< 1.5M).
      // Normal recommendation would be 18 Bulan, but maxTenor is 12 Bulan.
      // Since no tenor <= 12 can satisfy THP >= 1.5M, no recommendation should be rendered.
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={2000000}
          amount={20000000}
          tenor={10}
          maxTenor={12}
        />
      );

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).not.toContain('Rekomendasi:');
      expect(html).not.toContain('18 bulan');
    });

    it('renders itemized active loan breakdown under Cicilan Berjalan when provided', () => {
      const thpData = {
        master_thp: 6000000,
        active_installments: 325000,
        savings_deduction: 200000,
        remaining_thp: 5475000
      };
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          activeLoanBreakdown={[
            {
              id: 'loan-1',
              loanNumber: 'LN-2026-001',
              typeName: 'Pinjaman Reguler',
              tenor: 12,
              monthlyInstallment: 125000,
              remainingPrincipal: 1000000,
            },
            {
              id: 'loan-2',
              loanNumber: 'LN-2026-002',
              typeName: 'Pinjaman Khusus',
              tenor: 6,
              monthlyInstallment: 200000,
              remainingPrincipal: 800000,
            },
          ]}
          newInstallment={500000}
        />
      );

      expect(html).toContain('Cicilan Berjalan');
      expect(html).toContain('Pinjaman Reguler');
      expect(html).toContain('LN-2026-001 • 12 Bln');
      expect(html).toContain('125.000/bln');
      expect(html).toContain('Pinjaman Khusus');
      expect(html).toContain('LN-2026-002 • 6 Bln');
      expect(html).toContain('200.000/bln');
    });

    it('does not render active loan breakdown list when activeLoanBreakdown is empty', () => {
      const thpData = {
        master_thp: 6000000,
        active_installments: 0,
        savings_deduction: 200000,
        remaining_thp: 5800000
      };
      const html = renderToStaticMarkup(
        <SimulationPanel thpData={thpData} activeLoanBreakdown={[]} newInstallment={500000} />
      );

      expect(html).toContain('Cicilan Berjalan');
      expect(html).not.toContain('border-rose-200');
      expect(html).not.toContain('/bln');
    });
  });

  describe('calculateAvailableTenors helper', () => {
    it('returns empty array when maxTenor is undefined', () => {
      expect(calculateAvailableTenors()).toEqual([]);
    });

    it('filters tenor list up to 6 months for emergency loan (multiples of 6)', () => {
      expect(calculateAvailableTenors(6)).toEqual([6]);
    });

    it('filters tenor list up to 12 months for regular loan (multiples of 6)', () => {
      expect(calculateAvailableTenors(12)).toEqual([6, 12]);
    });

    it('filters tenor list up to 36 months for long term loan (multiples of 6)', () => {
      expect(calculateAvailableTenors(36)).toEqual([6, 12, 18, 24, 30, 36]);
    });
  });

  describe('Dynamic Loan Types & Tenor Filtering Form Integration', () => {
    const mockLoanTypes: LoanType[] = [
      {
        id: 'lt-darurat',
        code: 'DARURAT',
        name: 'Pinjaman Darurat',
        max_duration_months: 6,
        is_active: true
      },
      {
        id: 'lt-reguler',
        code: 'REGULER',
        name: 'Pinjaman Reguler',
        max_duration_months: 12,
        is_active: true
      },
      {
        id: 'lt-konsumtif',
        code: 'KONSUMTIF',
        name: 'Pinjaman Konsumtif',
        max_duration_months: 36,
        is_active: true
      }
    ];

    it('renders loan types dropdown with correct options', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman initialLoanTypes={mockLoanTypes} />
      );

      expect(html).toContain('Jenis Pinjaman');
      expect(html).toContain('-- Pilih Jenis Pinjaman --');
      expect(html).toContain('Pinjaman Darurat (Maks. 6 Bulan)');
      expect(html).toContain('Pinjaman Reguler (Maks. 12 Bulan)');
      expect(html).toContain('Pinjaman Konsumtif (Maks. 36 Bulan)');
    });

    it('disables tenor dropdown and prompts to select loan type when no loan type is selected', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman initialLoanTypes={mockLoanTypes} initialSelectedLoanTypeId="" />
      );

      expect(html).toContain('-- Pilih Jenis Pinjaman Terlebih Dahulu --');
      expect(html).toMatch(/<select[^>]*disabled=""[^>]*>/);
    });

    it('enables tenor dropdown and restricts options to max 6 months when DARURAT loan type is selected', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-darurat"
        />
      );

      expect(html).toContain('-- Pilih Tenor --');
      expect(html).not.toContain('-- Pilih Jenis Pinjaman Terlebih Dahulu --');
      expect(html).toContain('<option value="6">6 Bulan</option>');
      expect(html).not.toContain('<option value="1">1 Bulan</option>');
      expect(html).not.toContain('<option value="2">2 Bulan</option>');
      expect(html).not.toContain('<option value="3">3 Bulan</option>');
      expect(html).not.toContain('<option value="4">4 Bulan</option>');
      expect(html).not.toContain('<option value="5">5 Bulan</option>');
      expect(html).not.toContain('<option value="7">7 Bulan</option>');
      expect(html).not.toContain('<option value="10">10 Bulan</option>');
      expect(html).not.toContain('<option value="12">12 Bulan</option>');
      expect(html).not.toContain('<option value="18">18 Bulan</option>');
      expect(html).not.toContain('<option value="24">24 Bulan</option>');
      expect(html).not.toContain('<option value="36">36 Bulan</option>');
    });

    it('restricts options to max 12 months when REGULER loan type is selected (multiples of 6 only: 6, 12)', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
        />
      );

      expect(html).toContain('-- Pilih Tenor --');
      expect(html).toContain('<option value="6">6 Bulan</option>');
      expect(html).toContain('<option value="12">12 Bulan</option>');
      expect(html).not.toContain('<option value="1">1 Bulan</option>');
      expect(html).not.toContain('<option value="2">2 Bulan</option>');
      expect(html).not.toContain('<option value="3">3 Bulan</option>');
      expect(html).not.toContain('<option value="4">4 Bulan</option>');
      expect(html).not.toContain('<option value="5">5 Bulan</option>');
      expect(html).not.toContain('<option value="7">7 Bulan</option>');
      expect(html).not.toContain('<option value="8">8 Bulan</option>');
      expect(html).not.toContain('<option value="9">9 Bulan</option>');
      expect(html).not.toContain('<option value="10">10 Bulan</option>');
      expect(html).not.toContain('<option value="11">11 Bulan</option>');
      expect(html).not.toContain('<option value="18">18 Bulan</option>');
      expect(html).not.toContain('<option value="24">24 Bulan</option>');
      expect(html).not.toContain('<option value="30">30 Bulan</option>');
      expect(html).not.toContain('<option value="36">36 Bulan</option>');
    });

    it('ensures simulation panel does not recommend tenor exceeding selected product maxTenor', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-darurat"
          initialAmount={20000000}
          initialTenor={4}
          initialThpData={{
            master_thp: 5000000,
            active_installments: 2000000,
            savings_deduction: 200000,
            remaining_thp: 2800000
          }}
        />
      );

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).not.toContain('Rekomendasi:');
      expect(html).not.toContain('18 bulan');
    });

    it('disables submit button if loan type is not selected', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId=""
          initialPurpose="Beli Laptop"
          initialAmount={5000000}
          initialTenor={5}
          initialThpData={{
            master_thp: 5000000,
            active_installments: 0,
            remaining_thp: 4800000
          }}
        />
      );

      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });

    it('enables submit button when all fields including loan type are valid and THP eligible', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-darurat"
          initialPurpose="Beli Laptop"
          initialAmount={5000000}
          initialTenor={5}
          initialThpData={{
            master_thp: 5000000,
            active_installments: 0,
            remaining_thp: 4800000
          }}
        />
      );

      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
      expect(html).toContain('Ajukan Pinjaman');
    });

    it('submits loan application with selected loan_type_id via submitLoanApplication', async () => {
      const spyApplyLoan = vi.spyOn(loanService, 'applyLoan').mockResolvedValueOnce({
        id: 'loan-xyz',
        loan_number: 'LOAN-123',
        status: 'draft'
      } as any);

      const result = await submitLoanApplication(
        'm-1',
        'Beli Komputer',
        6000000,
        6,
        'lt-darurat',
        6
      );

      expect(spyApplyLoan).toHaveBeenCalledWith(
        'm-1',
        'Beli Komputer',
        6000000,
        6,
        'lt-darurat'
      );
      expect(result.id).toBe('loan-xyz');
    });

    it('rejects submitLoanApplication when loan_type_id is missing', async () => {
      await expect(
        submitLoanApplication('m-1', 'Beli Komputer', 6000000, 6, '', 6)
      ).rejects.toThrow('Silakan lengkapi seluruh kolom formulir termasuk jenis pinjaman.');
    });

    it('rejects submitLoanApplication when tenor exceeds maxTenor', async () => {
      await expect(
        submitLoanApplication('m-1', 'Beli Komputer', 6000000, 10, 'lt-darurat', 6)
      ).rejects.toThrow('Tenor yang dipilih (10 bulan) melebihi batas maksimal 6 bulan untuk jenis pinjaman ini.');
    });
  });

  describe('Dynamic Minimum Remaining THP Configuration & Eligibility Integration', () => {
    const mockLoanTypes: LoanType[] = [
      {
        id: 'lt-darurat',
        code: 'DARURAT',
        name: 'Pinjaman Darurat',
        max_duration_months: 6,
        is_active: true
      },
      {
        id: 'lt-reguler',
        code: 'REGULER',
        name: 'Pinjaman Reguler',
        max_duration_months: 12,
        is_active: true
      }
    ];

    it('SimulationPanel respects custom minRemainingThp (e.g. Rp 2.000.000) when rendering Memenuhi Syarat', () => {
      const thpData = {
        master_thp: 5000000,
        active_installments: 0,
        savings_deduction: 200000,
        remaining_thp: 4800000
      };
      // Installment 2,000,000 -> final remaining = 2,800,000 (>= 2,000,000)
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={2000000}
          minRemainingThp={2000000}
        />
      );

      expect(html).toContain('Memenuhi Syarat');
      expect(html).toContain('berada di atas batas minimum');
      expect(html).toContain('2.000.000');
      expect(html).not.toContain('Tidak Memenuhi Syarat Batas Minimum THP');
    });

    it('SimulationPanel marks loan as Tidak Memenuhi Syarat when remaining THP is between default 1.5M and RAT threshold 2.0M', () => {
      const thpData = {
        master_thp: 4000000,
        active_installments: 500000,
        savings_deduction: 200000,
        remaining_thp: 3300000
      };
      // Installment 1,550,000 -> final remaining = 1,750,000.
      // Under old default 1.500.000, this was eligible.
      // Under RAT threshold 2.000.000, it is INELIGIBLE with shortfall 250.000.
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={1550000}
          minRemainingThp={2000000}
        />
      );

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).toContain('250.000');
      expect(html).toContain('2.000.000');
      expect(html).toContain('text-red-600');
      expect(html).not.toContain('text-green-600');
      expect(html).not.toContain('Memenuhi Syarat</p>');
    });

    it('SimulationPanel adjusts recommendation tenor to satisfy custom threshold (e.g. Rp 1.750.000)', () => {
      const thpData = {
        master_thp: 4500000,
        active_installments: 1000000,
        savings_deduction: 200000,
        remaining_thp: 3300000
      };
      // Principal 18,000,000, Tenor 6 -> Monthly = 3,000,000 -> Final THP = 300,000 (< 1,750,000)
      // Tenor 10 -> Monthly = 1,800,000 -> Final THP = 1,500,000 (Passes 1.5M, but FAILS 1.75M)
      // Tenor 12 -> Monthly = 1,500,000 -> Final THP = 1,800,000 (>= 1,750,000 -> VIABLE!)
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={3000000}
          amount={18000000}
          tenor={6}
          minRemainingThp={1750000}
          onSelectTenor={() => {}}
        />
      );

      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).toContain('Rekomendasi:');
      expect(html).toContain('Pilih tenor 12 bulan atau lebih agar cicilan per bulan menjadi lebih ringan');
      expect(html).toContain('1.750.000');
      expect(html).toContain('Terapkan Tenor 12 Bulan');
    });

    it('PengajuanPinjaman page disables submit button when remaining THP fails custom threshold (Rp 2.000.000)', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
          initialPurpose="Renovasi Dapur"
          initialAmount={12000000}
          initialTenor={12}
          initialMinRemainingThp={2000000}
          initialThpData={{
            master_thp: 4000000,
            active_installments: 1200000,
            savings_deduction: 200000,
            remaining_thp: 2600000
          }}
        />
      );

      // Monthly installment = 1,000,000 -> Final THP = 1,600,000
      // 1,600,000 < 2,000,000 -> Ineligible, shortfall 400,000
      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
      expect(html).toContain('400.000');
      expect(html).toContain('2.000.000');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });

    it('PengajuanPinjaman page enables submit button when remaining THP meets custom threshold (Rp 2.000.000)', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
          initialPurpose="Renovasi Dapur"
          initialAmount={6000000}
          initialTenor={12}
          initialMinRemainingThp={2000000}
          initialThpData={{
            master_thp: 4000000,
            active_installments: 1200000,
            savings_deduction: 200000,
            remaining_thp: 2600000
          }}
        />
      );

      // Monthly installment = 500,000 -> Final THP = 2,100,000 >= 2,000,000
      expect(html).toContain('Memenuhi Syarat');
      expect(html).toContain('2.000.000');
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
      expect(html).toContain('Ajukan Pinjaman');
    });

    it('submitLoanApplication forwards custom dynamic threshold to loanService.applyLoan', async () => {
      const spyApplyLoan = vi.spyOn(loanService, 'applyLoan').mockResolvedValueOnce({
        id: 'loan-dynamic-1',
        loan_number: 'LOAN-DYN-001',
        status: 'draft'
      } as any);

      const result = await submitLoanApplication(
        'm-1',
        'Beli Kebutuhan RAT',
        5000000,
        5,
        'lt-darurat',
        6,
        2000000
      );

      expect(spyApplyLoan).toHaveBeenCalledWith(
        'm-1',
        'Beli Kebutuhan RAT',
        5000000,
        5,
        'lt-darurat',
        2000000
      );
      expect(result.id).toBe('loan-dynamic-1');
    });
  });

  describe('Angsuran Lain-lain Integration in Simulasi & Kelayakan', () => {
    it('deducts Angsuran Lain-lain and renders red deduction row for Agus Susanto scenario', () => {
      const thpData = {
        master_thp: 6000000,
        active_installments: 0,
        angsuran_lain_lain: 1000000,
        savings_deduction: 460000,
        remaining_thp: 4540000
      };

      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={0}
          minRemainingThp={1500000}
        />
      );

      expect(html).toContain('Gaji Pokok (Master THP)');
      expect(html).toContain('6.000.000');
      expect(html).toContain('Cicilan Berjalan');
      expect(html).toContain('Angsuran Lain-lain');
      expect(html).toContain('- Rp 1.000.000');
      expect(html).toContain('text-rose-600');
      expect(html).toContain('Iuran Simpanan Rutin');
      expect(html).toContain('460.000');
      expect(html).toContain('Sisa THP Saat Ini');
      expect(html).toContain('4.540.000');
      expect(html).toContain('Memenuhi Syarat');
    });

    it('recalculates Sisa THP Saat Ini and marks ineligible when Angsuran Lain-lain reduces remaining THP below minimum threshold', () => {
      const thpData = {
        master_thp: 6000000,
        active_installments: 0,
        angsuran_lain_lain: 1000000,
        savings_deduction: 460000,
        remaining_thp: 5540000 // Even if remaining_thp wasn't pre-deducted, SimulationPanel recalculates 6M - 0 - 1M - 460k = 4.54M
      };

      // Cicilan baru 3.500.000 -> Sisa THP Akhir = 4.540.000 - 3.500.000 = 1.040.000 (< 1.500.000, shortfall 460.000)
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={thpData}
          newInstallment={3500000}
          minRemainingThp={1500000}
        />
      );

      expect(html).toContain('4.540.000');
      expect(html).toContain('1.040.000');
      expect(html).toContain('Tidak Memenuhi Syarat Batas Minimum THP');
    });

    it('initializes PengajuanPinjaman with member angsuran_lain_lain from dropdown list', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-agus"
          initialAnggotaList={[
            {
              id: 'm-agus',
              nrp: '95168420',
              nama: 'Agus Susanto',
              master_thp: 6000000,
              take_home_pay: 6000000,
              angsuran_lain_lain: 1000000,
            }
          ]}
        />
      );

      expect(html).toContain('95168420 - Agus Susanto');
      expect(html).toContain('Angsuran Lain-lain');
      expect(html).toContain('- Rp 1.000.000');
      // 6.000.000 - 1.000.000 - 200.000 (default savings) = 4.800.000
      expect(html).toContain('4.800.000');
    });
  });

  describe('Custom Tenor Mode & Bound Validation', () => {
    const mockLoanTypes: LoanType[] = [
      {
        id: 'lt-reguler',
        code: 'REGULER',
        name: 'Pinjaman Reguler',
        max_duration_months: 12,
        is_active: true
      }
    ];

    it('renders Custom tenor option in dropdown when a loan type is selected', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
        />
      );

      expect(html).toContain('<option value="6">6 Bulan</option>');
      expect(html).toContain('<option value="12">12 Bulan</option>');
      expect(html).toContain('<option value="CUSTOM">Custom (Tentukan Sendiri: 1 – 12 Bulan)</option>');
    });

    it('renders custom input, calculates real-time installment, and enables submit when custom tenor is valid', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
          initialPurpose="Renovasi Rumah"
          initialAmount={5000000}
          initialTenorMode="CUSTOM"
          initialCustomTenorInput="5"
          initialThpData={{
            master_thp: 6000000,
            active_installments: 0,
            savings_deduction: 200000,
            remaining_thp: 5800000
          }}
        />
      );

      expect(html).toContain('type="number"');
      expect(html).toContain('value="5"');
      expect(html).toContain('Batas tenor yang diizinkan untuk <strong>Pinjaman Reguler</strong>: 1 s/d 12 Bulan.');
      expect(html).toMatch(/Estimasi Cicilan Baru.*?1\.000\.000/s);
      expect(html).toContain('Memenuhi Syarat');
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });

    it('shows max-limit warning and disables submit button when custom tenor exceeds product maxTenor', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
          initialPurpose="Renovasi Rumah"
          initialAmount={5000000}
          initialTenorMode="CUSTOM"
          initialCustomTenorInput="15"
          initialThpData={{
            master_thp: 6000000,
            active_installments: 0,
            savings_deduction: 200000,
            remaining_thp: 5800000
          }}
        />
      );

      expect(html).toContain('Tenor custom tidak boleh melebihi batas maksimal jenis pinjaman ini (12 Bulan).');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });

    it('shows min-month warning and disables submit button when custom tenor is below 1 month', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={mockLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
          initialPurpose="Renovasi Rumah"
          initialAmount={5000000}
          initialTenorMode="CUSTOM"
          initialCustomTenorInput="0"
          initialThpData={{
            master_thp: 6000000,
            active_installments: 0,
            savings_deduction: 200000,
            remaining_thp: 5800000
          }}
        />
      );

      expect(html).toContain('Masukkan minimal 1 bulan tenor pinjaman.');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });
  });

  describe('SimulationPanel - Top-Up Same-Type Loan', () => {
    const oldSameTypeLoan = {
      id: 'loan-old-1',
      loanNumber: 'LOAN-1794788414918',
      loanTypeId: 'lt-bon-barang',
      typeName: 'Bon Barang',
      tenor: 4,
      monthlyInstallment: 250000,
      remainingPrincipal: 625000,
    };

    it('renders top-up compensation breakdown and excludes replaced installment from double-counting', () => {
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={{
            master_thp: 5000000,
            active_installments: 250000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 4550000,
          }}
          activeLoanBreakdown={[oldSameTypeLoan]}
          sameTypeActiveLoans={[oldSameTypeLoan]}
          selectedLoanTypeName="Bon Barang"
          newInstallment={500000}
          amount={2000000}
          tenor={4}
        />
      );

      expect(html).toContain('Mode Perpanjangan / Top-Up (Bon Barang)');
      expect(html).toContain('LOAN-1794788414918');
      expect(html).toContain('625.000');
      expect(html).toContain('Sisa Uang Diterima Peminjam');
      expect(html).toContain('1.375.000');
      // Sisa THP Akhir: 5.000.000 - 0 (other types) - 200.000 (savings) - 500.000 (new installment) = 4.300.000
      expect(html).toContain('4.300.000');
    });

    it('shows validation warning when new plafon is not greater than existing remaining principal', () => {
      const html = renderToStaticMarkup(
        <SimulationPanel
          thpData={{
            master_thp: 5000000,
            active_installments: 250000,
            savings_deduction: 200000,
            remaining_thp: 4550000,
          }}
          activeLoanBreakdown={[oldSameTypeLoan]}
          sameTypeActiveLoans={[oldSameTypeLoan]}
          selectedLoanTypeName="Bon Barang"
          newInstallment={125000}
          amount={500000}
          tenor={4}
        />
      );

      expect(html).toContain('Plafon pinjaman baru harus lebih besar dari sisa pinjaman lama');
    });

    it('computes net cash payout using costPrice for GOODS_MARKUP same-type top-up and warns when costPrice <= settlement', () => {
      const oldGoodsLoan = {
        id: 'loan-old-brg',
        loanNumber: 'LOAN-OLD-BRG-01',
        loanTypeId: 'lt-barang',
        typeName: 'Pembiayaan Barang',
        tenor: 10,
        monthlyInstallment: 250000,
        remainingPrincipal: 2000000,
      };

      const validHtml = renderToStaticMarkup(
        <SimulationPanel
          thpData={{
            master_thp: 6000000,
            active_installments: 250000,
            savings_deduction: 200000,
            remaining_thp: 5550000,
          }}
          activeLoanBreakdown={[oldGoodsLoan]}
          sameTypeActiveLoans={[oldGoodsLoan]}
          selectedLoanTypeName="Pembiayaan Barang"
          newInstallment={575000}
          amount={5750000}
          tenor={10}
          isGoodsMarkup={true}
          itemDescription="Motor Listrik"
          costPrice={5000000}
          markupAmount={750000}
        />
      );

      expect(validHtml).toContain('Nilai Pencairan Pinjaman Baru:');
      expect(validHtml).toContain('5.000.000');
      expect(validHtml).toContain('Potongan Pelunasan LOAN-OLD-BRG-01:');
      expect(validHtml).toContain('2.000.000');
      expect(validHtml).toContain('Sisa Uang Diterima Peminjam:');
      expect(validHtml).toContain('3.000.000');

      const invalidHtml = renderToStaticMarkup(
        <SimulationPanel
          thpData={{
            master_thp: 6000000,
            active_installments: 250000,
            savings_deduction: 200000,
            remaining_thp: 5550000,
          }}
          activeLoanBreakdown={[oldGoodsLoan]}
          sameTypeActiveLoans={[oldGoodsLoan]}
          selectedLoanTypeName="Pembiayaan Barang"
          newInstallment={230000}
          amount={2300000}
          tenor={10}
          isGoodsMarkup={true}
          itemDescription="Kulkas"
          costPrice={2000000}
          markupAmount={300000}
        />
      );

      expect(invalidHtml).toContain('Harga modal / nilai pencairan baru harus lebih besar dari sisa pinjaman lama');
    });

    it('renders full page simulation for anggota tes 1 with running Pinjaman Reguler (Rp 2.000.000 remaining) and locks submit if plafon <= 2.000.000', () => {
      const loanTypes: LoanType[] = [
        {
          id: 'lt-reg',
          code: 'REGULER',
          name: 'Pinjaman Reguler',
          max_duration_months: 12,
          is_active: true,
        },
      ];
      const existingBreakdown = [
        {
          id: 'loan-old-tes1',
          loanNumber: 'LOAN-1795333396946',
          loanTypeId: 'lt-reg',
          typeName: 'Pinjaman Reguler',
          tenor: 11,
          monthlyInstallment: 200000,
          remainingPrincipal: 2000000,
        },
      ];

      const validPageHtml = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-tes-1"
          initialAnggotaList={[{ id: 'm-tes-1', nrp: '100001', nama: 'anggota tes 1' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-reg"
          initialPurpose="Top-Up Reguler"
          initialAmount={5000000}
          initialTenor={10}
          initialActiveLoanBreakdown={existingBreakdown}
          initialThpData={{
            master_thp: 5000000,
            active_installments: 200000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 4600000,
          }}
        />
      );

      expect(validPageHtml).toContain('LOAN-1795333396946');
      expect(validPageHtml).toContain('[Dilunasi Top-Up]');
      expect(validPageHtml).toContain('Potongan Pelunasan LOAN-1795333396946:');
      expect(validPageHtml).toContain('3.000.000');
      expect(validPageHtml).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);

      const lockedPageHtml = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-tes-1"
          initialAnggotaList={[{ id: 'm-tes-1', nrp: '100001', nama: 'anggota tes 1' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-reg"
          initialPurpose="Top-Up Reguler"
          initialAmount={2000000}
          initialTenor={10}
          initialActiveLoanBreakdown={existingBreakdown}
          initialThpData={{
            master_thp: 5000000,
            active_installments: 200000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 4600000,
          }}
        />
      );

      expect(lockedPageHtml).toContain('Plafon pinjaman baru harus lebih besar dari sisa pinjaman lama');
      expect(lockedPageHtml).toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });
  });

  describe('Goods Markup Financing (Murabahah) & Zero-Interest Badge', () => {
    const dualLoanTypes: LoanType[] = [
      {
        id: 'lt-tunai',
        code: 'REGULER',
        name: 'Pinjaman Reguler',
        max_duration_months: 12,
        is_active: true,
        financing_scheme: 'CASH_ZERO_INTEREST',
      },
      {
        id: 'lt-barang',
        code: 'PEMBIAYAAN_BARANG',
        name: 'Pembiayaan Barang (Markup Margin)',
        max_duration_months: 24,
        is_active: true,
        financing_scheme: 'GOODS_MARKUP',
        default_markup_percent: 15,
      },
    ];

    it('renders "0% Bunga — Tanpa Biaya Tambahan" badge for CASH_ZERO_INTEREST loan types without markup panel', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialLoanTypes={dualLoanTypes}
          initialSelectedLoanTypeId="lt-tunai"
        />
      );

      expect(html).toContain('0% Bunga — Tanpa Biaya Tambahan');
      expect(html).toContain('Plafon Pinjaman (Rp)');
      expect(html).not.toContain('Harga Beli / Modal Supplier (Rp)');
    });

    it('renders goods markup fields, computes Harga Jual Kredit (2.3M) & cicilan (460k/bln), and validates remaining THP >= 1.5M', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={dualLoanTypes}
          initialSelectedLoanTypeId="lt-barang"
          initialItemDescription="Kulkas 2 Pintu"
          initialCostPrice={2000000}
          initialMarkupMode="AMOUNT"
          initialMarkupAmount={300000}
          initialTenorMode="CUSTOM"
          initialCustomTenorInput="5"
          initialThpData={{
            master_thp: 5000000,
            active_installments: 0,
            savings_deduction: 200000,
            remaining_thp: 4800000,
          }}
        />
      );

      expect(html).toContain('Pembiayaan Barang (Markup Margin) — 0% Bunga (Murabahah)');
      expect(html).toContain('Nama / Spesifikasi Barang');
      expect(html).toContain('Harga Beli / Modal Supplier (Rp)');
      expect(html).toContain('Margin Keuntungan Koperasi');
      expect(html).toContain('Kulkas 2 Pintu');
      expect(html).toContain('2.000.000');
      expect(html).toContain('300.000');
      expect(html).toContain('2.300.000');
      expect(html).toContain('460.000');
      expect(html).toContain('Memenuhi Syarat');
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });
  });

  describe('Max Loan Age Eligibility Validation', () => {
    const fiftySevenYearsAgoIso = new Date(
      Date.now() - 57 * 365.2425 * 24 * 60 * 60 * 1000
    )
      .toISOString()
      .slice(0, 10);

    const ageTestLoanTypes: LoanType[] = [
      {
        id: 'lt-reguler',
        code: 'REGULER',
        name: 'Pinjaman Reguler',
        max_duration_months: 36,
        is_active: true,
        financing_scheme: 'CASH_ZERO_INTEREST',
      },
    ];

    it('allows 57-year-old member with 6 months tenor when max age is 58', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-57"
          initialAnggotaList={[
            {
              id: 'm-57',
              nrp: '57001',
              nama: 'Aiptu Senior',
              tanggal_lahir: fiftySevenYearsAgoIso,
            },
          ]}
          initialLoanTypes={ageTestLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
          initialPurpose="Kebutuhan Keluarga"
          initialAmount={3000000}
          initialTenor={6}
          initialMaxLoanAgeYears={58}
          initialThpData={{
            master_thp: 6000000,
            active_installments: 0,
            savings_deduction: 200000,
            remaining_thp: 5800000,
          }}
        />
      );

      expect(html).toContain('Batas Maks: 58 Thn');
      expect(html).toContain('Tenor 6 Bln (0,5 Thn)');
      expect(html).not.toContain('Pengajuan ditolak:');
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });

    it('blocks 57-year-old member with 24 months tenor when max age is 58', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-57"
          initialAnggotaList={[
            {
              id: 'm-57',
              nrp: '57001',
              nama: 'Aiptu Senior',
              tanggal_lahir: fiftySevenYearsAgoIso,
            },
          ]}
          initialLoanTypes={ageTestLoanTypes}
          initialSelectedLoanTypeId="lt-reguler"
          initialPurpose="Kebutuhan Keluarga"
          initialAmount={6000000}
          initialTenor={24}
          initialMaxLoanAgeYears={58}
          initialThpData={{
            master_thp: 6000000,
            active_installments: 0,
            savings_deduction: 200000,
            remaining_thp: 5800000,
          }}
        />
      );

      expect(html).toContain('Pengajuan ditolak:');
      expect(html).toContain('melebihi batas usia maksimal 58 tahun');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });
  });

  describe('Effective Application / Disbursement Date (Default Today & Backdate Audit)', () => {
    it('defaults loanDate input to local today YYYY-MM-DD when initialLoanDate is not passed', () => {
      const html = renderToStaticMarkup(<PengajuanPinjaman />);
      const todayIso = getTodayLocalIso();
      expect(html).toContain('data-testid="input-loan-date"');
      expect(html).toContain(`value="${todayIso}"`);
      expect(html).not.toContain('data-testid="badge-backdate-audit"');
    });

    it('computes installment schedule range starting month + 1 (e.g. 2026-01-15 tenor 12 -> Februari 2026 to Januari 2027)', () => {
      const range = computeInstallmentScheduleRange('2026-01-15', 12);
      expect(range).toEqual({
        firstMonthLabel: 'Februari 2026',
        lastMonthLabel: 'Januari 2027',
      });
      expect(isBackdatedLoanDate('2026-01-15', new Date(2026, 11, 1))).toBe(true);
      expect(isBackdatedLoanDate('2026-12-01', new Date(2026, 11, 1))).toBe(false);
    });

    it('renders backdate audit badge and installment start/end preview when initialLoanDate is in a past month', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={[
            {
              id: 'lt-brg',
              code: 'PEMBIAYAAN_BARANG',
              name: 'Pembiayaan Barang',
              max_duration_months: 24,
              is_active: true,
              financing_scheme: 'GOODS_MARKUP',
            },
          ]}
          initialSelectedLoanTypeId="lt-brg"
          initialItemDescription="Laptop"
          initialCostPrice={6000000}
          initialMarkupAmount={600000}
          initialTenor={12}
          initialLoanDate="2026-01-15"
          initialThpData={{
            master_thp: 8000000,
            active_installments: 0,
            savings_deduction: 200000,
            remaining_thp: 7800000,
          }}
        />
      );

      expect(html).toContain('data-testid="badge-backdate-audit"');
      expect(html).toContain('Mode Pendataan Susulan / Audit:');
      expect(html).toContain('Februari 2026');
      expect(html).toContain('Januari 2027');
    });

    it('submitLoanApplication forwards transactionDate when provided', async () => {
      const spyApplyLoan = vi.spyOn(loanService, 'applyLoan').mockResolvedValueOnce({
        id: 'loan-backdate-1',
        loan_number: 'LN2601-0001',
        status: 'draft',
        transaction_date: '2026-01-15',
      } as any);

      const result = await submitLoanApplication(
        'm-1',
        'Pembiayaan Barang Audit',
        6600000,
        12,
        'lt-brg',
        24,
        MIN_REMAINING_THP,
        undefined,
        {
          financingScheme: 'GOODS_MARKUP',
          itemDescription: 'Kulkas',
          costPrice: 6000000,
          markupAmount: 600000,
        },
        '2026-01-15'
      );

      expect(spyApplyLoan).toHaveBeenCalledWith(
        'm-1',
        'Pembiayaan Barang Audit',
        6600000,
        12,
        'lt-brg',
        MIN_REMAINING_THP,
        undefined,
        {
          financingScheme: 'GOODS_MARKUP',
          itemDescription: 'Kulkas',
          costPrice: 6000000,
          markupAmount: 600000,
        },
        '2026-01-15'
      );
      expect(result.id).toBe('loan-backdate-1');
    });
  });

  describe('Top-Up Date Floor & Active Same-Type Alert', () => {
    const loanTypes: LoanType[] = [
      {
        id: 'lt-reg',
        code: 'REGULER',
        name: 'Pinjaman Reguler',
        max_duration_months: 12,
        is_active: true,
      },
    ];

    const sameTypeLoanWithFloor = [
      {
        id: 'loan-reg-old',
        loanNumber: 'LN2601-0010',
        loanTypeId: 'lt-reg',
        typeName: 'Pinjaman Reguler',
        tenor: 12,
        monthlyInstallment: 500000,
        remainingPrincipal: 1500000,
        unpaidCount: 3,
        earliestUnpaidPeriodLabel: 'Oktober 2026',
        minAllowedDateIso: '2026-10-01',
        minAllowedDateLabel: '01 Oktober 2026',
      },
    ];

    it('sets min="2026-10-01" on loan date input and shows date floor notice and active loan alert', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-reg"
          initialPurpose="Top-Up Reguler"
          initialAmount={5000000}
          initialTenor={10}
          initialLoanDate="2026-10-05"
          initialActiveLoanBreakdown={sameTypeLoanWithFloor}
          initialThpData={{
            master_thp: 6000000,
            active_installments: 500000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 5300000,
          }}
        />
      );

      expect(html).toContain('data-testid="input-loan-date"');
      expect(html).toContain('min="2026-10-01"');
      expect(html).toContain('data-testid="loan-date-floor-notice"');
      expect(html).toContain('Oktober 2026');
      expect(html).toContain('01 Oktober 2026');
      expect(html).toContain('data-testid="same-type-active-loan-alert"');
      expect(html).toContain('3 termin tersisa');
      expect(html).toContain('3 termin');
    });

    it('omits min attribute on loan date input when there is no active same-type loan', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-reg"
          initialPurpose="Pinjaman Audit"
          initialAmount={5000000}
          initialTenor={10}
          initialLoanDate="2026-01-15"
          initialActiveLoanBreakdown={[]}
          initialThpData={{
            master_thp: 6000000,
            active_installments: 0,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 5800000,
          }}
        />
      );

      expect(html).toContain('data-testid="input-loan-date"');
      expect(html).not.toMatch(/<input[^>]*data-testid="input-loan-date"[^>]*\bmin="/);
      expect(html).not.toContain('data-testid="loan-date-floor-notice"');
    });

    it('disables submit button when initialLoanDate is earlier than minAllowedDateIso', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '11111', nama: 'Sertu Bambang' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-reg"
          initialPurpose="Top-Up Reguler"
          initialAmount={5000000}
          initialTenor={10}
          initialLoanDate="2026-09-15"
          initialActiveLoanBreakdown={sameTypeLoanWithFloor}
          initialThpData={{
            master_thp: 6000000,
            active_installments: 500000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 5300000,
          }}
        />
      );

      expect(html).toContain('data-testid="loan-date-floor-error"');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*<svg[^>]*>.*?<\/svg>\s*Ajukan Pinjaman/s);
    });
  });

  describe('isActiveApplicantMember & Member Identity Display', () => {
    it('accepts ACTIVE/AKTIF/aktif/empty statuses and rejects RESIGNED/KELUAR/NONAKTIF/SUSPENDED', () => {
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'ACTIVE' })).toBe(true);
      expect(isActiveApplicantMember({ status: 'ACTIVE', membership_status: 'AKTIF' })).toBe(true);
      expect(isActiveApplicantMember({ status: null, membership_status: null })).toBe(true);
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'RESIGNED' })).toBe(false);
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'KELUAR' })).toBe(false);
      expect(isActiveApplicantMember({ status: 'nonaktif', membership_status: 'ACTIVE' })).toBe(false);
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'SUSPENDED' })).toBe(false);
    });

    it('displays No. Ref, NRP, Nama, and Satker in both selected member summary and SimulationPanel', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-933"
          initialAnggotaList={[
            {
              id: 'm-933',
              nomor_referensi: '933',
              nrp: '79060276',
              nama: 'Sertu Agus',
              satker: 'PITU',
              take_home_pay: 5200000,
            },
          ]}
          initialThpData={{
            master_thp: 5200000,
            active_installments: 0,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 5000000,
          }}
        />
      );

      expect(html).toContain('data-testid="selected-member-summary"');
      expect(html).toContain('data-testid="simulation-member-identity"');
      expect(html).toContain('No. Ref:');
      expect(html).toContain('933');
      expect(html).toContain('79060276');
      expect(html).toContain('Sertu Agus');
      expect(html).toContain('Satker: PITU');
    });
  });

  describe('Phase 112 Sync Integration & Manual Refresh', () => {
    const mockedApiFetch = vi.mocked(apiFetch);

    beforeEach(async () => {
      await clearAllMasterSyncCache();
      mockedApiFetch.mockReset();
      mockedApiFetch.mockResolvedValue({});
      vi.unstubAllGlobals();
    });

    afterEach(async () => {
      await clearAllMasterSyncCache();
      mockedApiFetch.mockReset();
      mockedApiFetch.mockResolvedValue({});
      vi.unstubAllGlobals();
    });

    it('renders Segarkan daftar anggota RefreshCw button inside Anggota Pemohon header', () => {
      const html = renderToStaticMarkup(<PengajuanPinjaman />);

      expect(html).toContain('Anggota Pemohon');
      expect(html).toContain('title="Segarkan daftar anggota"');
      expect(html).toContain('aria-label="Segarkan daftar anggota"');
      expect(html).toMatch(
        /Anggota Pemohon[\s\S]*title="Segarkan daftar anggota"[\s\S]*aria-label="Segarkan daftar anggota"/
      );
    });

    it('rejects BLOCKED alongside RESIGNED, KELUAR, NONAKTIF, and SUSPENDED in isActiveApplicantMember', () => {
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'ACTIVE' })).toBe(true);
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'BLOCKED' })).toBe(false);
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'RESIGNED' })).toBe(false);
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'KELUAR' })).toBe(false);
      expect(isActiveApplicantMember({ status: 'nonaktif', membership_status: 'ACTIVE' })).toBe(false);
      expect(isActiveApplicantMember({ status: 'aktif', membership_status: 'SUSPENDED' })).toBe(false);
    });

    it('shares single anggota cache via masterSyncCache within 15s cooldown and re-fetches on forceRefresh', async () => {
      let version = 5;
      const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('/api/sync/versions')) {
          return new Response(
            JSON.stringify({
              versions: { anggota: version, loan_types: 1 },
              updatedAt: { anggota: '2026-12-12T03:00:00.000Z' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchSpy);

      mockedApiFetch.mockImplementation(async (endpoint) => {
        if (endpoint === '/api/members') {
          return {
            members: [
              { id: 'm-1', nrp: '1001', nama: 'Aktif Satu', status: 'aktif', membership_status: 'ACTIVE' },
              { id: 'm-2', nrp: '1002', nama: 'Diblokir', status: 'aktif', membership_status: 'BLOCKED' },
              { id: 'm-3', nrp: '1003', nama: 'Resign', status: 'nonaktif', membership_status: 'RESIGNED' },
            ],
          };
        }
        return {};
      });

      const first = await fetchSyncedActiveLoanApplicants();
      expect(first.map((m) => m.id)).toEqual(['m-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const warm = await fetchSyncedActiveLoanApplicants();
      expect(warm.map((m) => m.id)).toEqual(['m-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      version = 6;
      mockedApiFetch.mockResolvedValueOnce({
        members: [
          { id: 'm-1', nrp: '1001', nama: 'Aktif Satu', status: 'aktif', membership_status: 'ACTIVE' },
          { id: 'm-4', nrp: '1004', nama: 'Aktif Baru', status: 'aktif', membership_status: 'ACTIVE' },
          { id: 'm-5', nrp: '1005', nama: 'Suspended', status: 'aktif', membership_status: 'SUSPENDED' },
        ],
      });

      const refreshed = await fetchSyncedActiveLoanApplicants({ forceRefresh: true });
      expect(refreshed.map((m) => m.id)).toEqual(['m-1', 'm-4']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
    });

    it('populates loan_types cache, filters inactive rows in memory, and hits warm cache within 15s', async () => {
      const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('/api/sync/versions')) {
          return new Response(
            JSON.stringify({
              versions: { anggota: 1, loan_types: 3 },
              updatedAt: { loan_types: '2026-12-12T03:00:00.000Z' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchSpy);

      mockedApiFetch.mockImplementation(async (endpoint) => {
        if (endpoint === '/api/loans/products') {
          return {
            loan_types: [
              { id: 'lt-1', name: 'Pinjaman Reguler', max_duration_months: 24, is_active: true },
              { id: 'lt-2', name: 'Pinjaman Nonaktif', max_duration_months: 12, is_active: false },
              { id: 'lt-3', name: 'Pembiayaan Barang', max_duration_months: 18, is_active: 1 },
            ],
          };
        }
        return {};
      });

      const firstTypes = await fetchSyncedActiveLoanTypes();
      expect(firstTypes.map((lt) => lt.id)).toEqual(['lt-3', 'lt-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/loans/products', { method: 'GET' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const secondTypes = await fetchSyncedActiveLoanTypes();
      expect(secondTypes.map((lt) => lt.id)).toEqual(['lt-3', 'lt-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Phase 117/118: Parallel Multi-Type Loans, BSSIPA (Mesin 1) vs BAYAR_SENDIRI (Mesin 3)', () => {
    it('labels BSSIPA as Bayar Sendiri (Berjadwal/Markup) on Mesin 1 and renders BAYAR_SENDIRI as Mesin 3 Piutang Bergulir without calling /api/loans', async () => {
      const mockedApiFetch = vi.mocked(apiFetch);
      mockedApiFetch.mockClear();

      const loanTypes: LoanType[] = [
        { id: 'lt-reg', code: 'REGULER', name: 'Pinjaman Reguler', max_duration_months: 24, is_active: true },
        { id: 'lt-khusus', code: 'KHUSUS', name: 'Pinjaman Khusus', max_duration_months: 12, is_active: true },
        { id: 'lt-bssipa', code: 'BSSIPA', name: 'Bayar Sendiri', max_duration_months: 100, is_active: true },
        { id: 'lt-bs', code: 'BAYAR_SENDIRI', name: 'Bayar Sendiri (Legacy)', max_duration_months: 12, is_active: true },
      ];
      const activeRegulerBreakdown = [
        {
          id: 'loan-reg-1',
          loanNumber: 'LN-REG-001',
          loanTypeId: 'lt-reg',
          loanTypeCode: 'REGULER',
          typeName: 'Pinjaman Reguler',
          tenor: 12,
          monthlyInstallment: 500000,
          remainingPrincipal: 4000000,
          unpaidCount: 8,
          earliestUnpaidPeriodLabel: 'September 2026',
          minAllowedDateIso: '2026-09-01',
          minAllowedDateLabel: '01 September 2026',
        },
      ];

      // 1. Parallel Mesin 1 + dropdown label verification (BSSIPA vs BAYAR_SENDIRI)
      const parallelHtml = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '1001', nama: 'Budi Paralel' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-khusus"
          initialAmount={3000000}
          initialTenor={6}
          initialActiveLoanBreakdown={activeRegulerBreakdown}
          initialThpData={{
            master_thp: 6000000,
            active_installments: 500000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 5300000,
          }}
        />
      );

      expect(parallelHtml).toContain('data-testid="parallel-active-loans-panel"');
      expect(parallelHtml).toContain('tetap dapat mengajukan jenis pinjaman lain secara paralel');
      expect(parallelHtml).toContain('Paralel Tetap Berjalan');
      expect(parallelHtml).toContain('REGULER');
      expect(parallelHtml).not.toContain('data-testid="same-type-active-loan-alert"');
      expect(parallelHtml).toContain('Bayar Sendiri (Berjadwal/Markup) (Maks. 100 Bulan)');
      expect(parallelHtml).toContain('<option value="BAYAR_SENDIRI">Pinjaman Bayar Sendiri (Piutang Bergulir)</option>');
      expect(parallelHtml).not.toContain('Bayar Sendiri (Legacy)');
      expect(parallelHtml).not.toContain('Gagal Debet');

      // 2. BSSIPA tetap berjalan di Mesin 1 (tidak masuk mode Mesin 3)
      const bssipaHtml = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '1001', nama: 'Budi Paralel' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-bssipa"
          initialAmount={3000000}
          initialTenor={6}
        />
      );
      expect(bssipaHtml).toContain('Bayar Sendiri (Berjadwal/Markup)');
      expect(bssipaHtml).not.toContain('data-testid="bayar-sendiri-mesin3-form"');
      expect(bssipaHtml).toContain('Tenor (Bulan)');
      expect(bssipaHtml).toContain('Simulasi &amp; Kelayakan');
      expect(bssipaHtml).not.toContain('Gagal Debet');

      // 3. BAYAR_SENDIRI berjalan penuh di Mesin 3 (saldo berjalan, manual due_date, simulasi akumulasi, Angsuran ke-n)
      const existingBayarSendiriCycle: FlexibleCreditRecord = {
        id: 'fc-bs-001',
        member_id: 'm-1',
        credit_type: 'BAYAR_SENDIRI',
        opened_date: '2026-06-01',
        last_addition_date: '2026-06-01',
        due_date: '2026-07-15',
        total_principal_accumulated: 2000000,
        total_paid: 500000,
        remaining_balance: 1500000,
        addition_count: 1,
        installment_count: 1,
        status: 'ACTIVE',
        closed_at: null,
        additions: [
          {
            seq: 1,
            date: '2026-06-01',
            period: '2026-06',
            amount: 2000000,
            due_date: '2026-07-15',
            ref: 'BS-001',
            notes: 'Pencairan awal Bayar Sendiri',
          },
        ],
        installments: [
          {
            installment_number: 1,
            date: '2026-06-10',
            period: '2026-06',
            amount: 500000,
            balance_after: 1500000,
            method: 'tunai',
            ref: 'ANG-BS-001',
          },
        ],
        monthly_summary: {},
        yearly_summary: {},
        created_at: '2026-06-01T00:00:00.000Z',
        updated_at: '2026-06-10T00:00:00.000Z',
      };

      const bayarSendiriHtml = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '1001', nama: 'Budi Paralel' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="BAYAR_SENDIRI"
          initialAmount={1000000}
          initialLoanDate="2026-06-20"
          initialBayarSendiriCredits={[existingBayarSendiriCycle]}
        />
      );

      expect(bayarSendiriHtml).toContain('data-testid="badge-bayar-sendiri"');
      expect(bayarSendiriHtml).toContain('Pinjaman Bayar Sendiri (Piutang Bergulir — Mesin 3, 0% Bunga)');
      expect(bayarSendiriHtml).toContain('data-testid="bayar-sendiri-mesin3-form"');
      expect(bayarSendiriHtml).toContain('Pencairan &amp; Akumulasi Piutang Bergulir (Mesin 3)');
      expect(bayarSendiriHtml).toContain('data-testid="bayar-sendiri-accumulation-box"');
      expect(bayarSendiriHtml).toContain('Siklus Aktif Berjalan (Mode Akumulasi)');
      expect(bayarSendiriHtml).toContain('1.500.000');
      expect(bayarSendiriHtml).toContain('1.000.000');
      expect(bayarSendiriHtml).toContain('2.500.000');
      expect(bayarSendiriHtml).toContain('data-testid="input-bayar-sendiri-due-date"');
      expect(bayarSendiriHtml).toContain('Wajib diisi manual oleh petugas (tanpa tanggal bawaan).');
      expect(bayarSendiriHtml).toContain('data-testid="bayar-sendiri-simulation-panel"');
      expect(bayarSendiriHtml).toContain('Simulasi Piutang Bergulir');
      expect(bayarSendiriHtml).toContain('Batas Waktu Sebelumnya');
      expect(bayarSendiriHtml).toContain('2026-07-15');
      expect(bayarSendiriHtml).toContain('data-testid="bayar-sendiri-manage-panel"');
      expect(bayarSendiriHtml).toContain('Kelola &amp; Angsuran ke-n Piutang Bayar Sendiri');
      expect(bayarSendiriHtml).toContain('Bayar Angsuran ke-2 (Nominal Bebas)');
      expect(bayarSendiriHtml).toContain('Lunasi Penuh');
      expect(bayarSendiriHtml).toContain('Angsuran ke-1');
      expect(bayarSendiriHtml).toContain('Batalkan Angsuran');
      expect(bayarSendiriHtml).toContain('Tambah Akumulasi Bayar Sendiri');
      // Tidak memakai kontrol tenor terjadwal Mesin 1 dan bebas istilah Gagal Debet
      expect(bayarSendiriHtml).not.toContain('Tenor (Bulan)');
      expect(bayarSendiriHtml).not.toContain('Simulasi &amp; Kelayakan');
      expect(bayarSendiriHtml).not.toContain('data-testid="same-type-active-loan-alert"');
      expect(bayarSendiriHtml).not.toContain('Gagal Debet');

      // 4. Overdue BAYAR_SENDIRI memunculkan panel persetujuan overdue React (tanpa native dialog)
      const overdueCycle: FlexibleCreditRecord = {
        ...existingBayarSendiriCycle,
        due_date: '2026-06-10',
      };
      const overdueBayarSendiriHtml = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-1"
          initialAnggotaList={[{ id: 'm-1', nrp: '1001', nama: 'Budi Paralel' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="BAYAR_SENDIRI"
          initialAmount={500000}
          initialLoanDate="2026-06-20"
          initialBayarSendiriCredits={[overdueCycle]}
        />
      );
      expect(overdueBayarSendiriHtml).toContain('data-testid="bayar-sendiri-overdue-override-panel"');
      expect(overdueBayarSendiriHtml).toContain('Persetujuan Overdue Admin Diperlukan');
      expect(overdueBayarSendiriHtml).toContain('Email Admin');
      expect(overdueBayarSendiriHtml).toContain('Password Admin');
      expect(overdueBayarSendiriHtml).toContain('Alasan Persetujuan Overdue');
      expect(overdueBayarSendiriHtml).not.toContain('Gagal Debet');

      // 5. Guard submitLoanApplication menolak BAYAR_SENDIRI tanpa memanggil POST /api/loans
      await expect(
        submitLoanApplication(
          'm-1',
          'Bayar Sendiri',
          2000000,
          12,
          'BAYAR_SENDIRI',
          12,
          undefined,
          undefined,
          undefined,
          '2026-06-20',
          'BAYAR_SENDIRI'
        )
      ).rejects.toThrow('Mesin 3');
      expect(mockedApiFetch).not.toHaveBeenCalledWith('/api/loans', expect.anything());
    });

    it('loads realtime parallel and same-type loans via getRealtimeMemberLoans without loan_schedules and renders both panels simultaneously', async () => {
      const mockedApiFetch = vi.mocked(apiFetch);
      mockedApiFetch.mockResolvedValueOnce({
        loans: [
          {
            id: 'loan-rt-reg',
            loan_number: 'LN-RT-REG',
            member_id: 'm-rt-1',
            loan_type_id: 'lt-reg',
            loan_type_code: 'REGULER',
            loan_type_name: 'Pinjaman Reguler',
            principal_amount: 6000000,
            agreed_tenor_months: 12,
            first_due_period: '2026-08',
            monthly_installment: 500000,
            last_installment_amount: 500000,
            paid_terms_count: 2,
            paid_principal: 1000000,
            remaining_principal: 5000000,
            next_unpaid_period: '2026-10',
            status: 'active',
            payment_history_json: JSON.stringify([
              {
                ref: 'RT-PAY-1',
                date: '2026-08-25',
                period: '2026-08',
                kind: 'REGULAR',
                from_term: 1,
                to_term: 2,
                amount: 1000000,
              },
            ]),
          },
          {
            id: 'loan-rt-khs',
            loan_number: 'LN-RT-KHS',
            member_id: 'm-rt-1',
            loan_type_id: 'lt-khusus',
            loan_type_code: 'KHUSUS',
            loan_type_name: 'Pinjaman Khusus',
            principal_amount: 3000000,
            agreed_tenor_months: 6,
            first_due_period: '2026-09',
            monthly_installment: 500000,
            last_installment_amount: 500000,
            paid_terms_count: 1,
            paid_principal: 500000,
            remaining_principal: 2500000,
            next_unpaid_period: '2026-10',
            status: 'active',
            payment_history_json: JSON.stringify([
              {
                ref: 'RT-KHS-1',
                date: '2026-09-25',
                period: '2026-09',
                kind: 'REGULAR',
                from_term: 1,
                to_term: 1,
                amount: 500000,
              },
            ]),
          },
        ],
      });

      const rtLoans = await getRealtimeMemberLoans('m-rt-1');
      expect(mockedApiFetch).toHaveBeenCalledWith(
        '/api/loans?member_id=m-rt-1&realtime=1',
        { method: 'GET', cache: 'no-store' }
      );
      expect(rtLoans).toHaveLength(2);
      expect(computeRealRemainingPrincipal(rtLoans[0])).toBe(5000000);
      expect(computeEarliestUnpaidScheduleInfo(rtLoans[0]).minAllowedDateIso).toBe('2026-10-01');

      const loanTypes: LoanType[] = [
        { id: 'lt-reg', code: 'REGULER', name: 'Pinjaman Reguler', max_duration_months: 24, is_active: true },
        { id: 'lt-khusus', code: 'KHUSUS', name: 'Pinjaman Khusus', max_duration_months: 12, is_active: true },
      ];

      const mixedBreakdown = rtLoans.map((l) => {
        const info = computeEarliestUnpaidScheduleInfo(l);
        return {
          id: l.id,
          loanNumber: l.loan_number || l.id,
          loanTypeId: l.loan_type_id,
          loanTypeCode: l.loan_type_code || undefined,
          typeName: l.loan_type_name || 'Pinjaman',
          tenor: Number(l.agreed_tenor_months ?? l.tenor ?? 1),
          monthlyInstallment: Number(l.monthly_installment ?? 0),
          remainingPrincipal: computeRealRemainingPrincipal(l),
          unpaidCount: info.unpaidCount,
          earliestUnpaidPeriodLabel: info.earliestUnpaidPeriodLabel,
          minAllowedDateIso: info.minAllowedDateIso,
          minAllowedDateLabel: info.minAllowedDateLabel,
        };
      });

      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-rt-1"
          initialAnggotaList={[{ id: 'm-rt-1', nrp: '778899', nama: 'Sertu Realtime' }]}
          initialLoanTypes={loanTypes}
          initialSelectedLoanTypeId="lt-reg"
          initialPurpose="Top-Up Reguler + Paralel Khusus"
          initialAmount={10000000}
          initialTenor={12}
          initialLoanDate="2026-10-10"
          initialActiveLoanBreakdown={mixedBreakdown}
          initialThpData={{
            master_thp: 8000000,
            active_installments: 1000000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 6800000,
          }}
        />
      );

      expect(html).toContain('data-testid="same-type-active-loan-alert"');
      expect(html).toContain('LN-RT-REG');
      expect(html).toContain('min="2026-10-01"');
      expect(html).toContain('data-testid="parallel-active-loans-panel"');
      expect(html).toContain('LN-RT-KHS');
      expect(html).toContain('Paralel Tetap Berjalan');
      expect(html).toContain('[Dilunasi Top-Up]');
      expect(html).not.toContain('Gagal Debet');
    });

    it('getRealtimeMemberFlexibleCredits includes status=ACTIVE when requested for BAYAR_SENDIRI', async () => {
      const mockedApiFetch = vi.mocked(apiFetch);
      mockedApiFetch.mockResolvedValueOnce({ credits: [] });

      await getRealtimeMemberFlexibleCredits('m-bs-1', 'BAYAR_SENDIRI', { status: 'ACTIVE' });

      expect(mockedApiFetch).toHaveBeenCalledWith(
        '/api/flexible-credits?member_id=m-bs-1&realtime=1&credit_type=BAYAR_SENDIRI&status=ACTIVE',
        { method: 'GET', cache: 'no-store' }
      );
    });

    it('renders Option B 3-layer coloring without global D1_LIVE wrapper, with data-origin-static on headings/labels and VIRTUAL_COMPUTED on simulations', () => {
      const html = renderToStaticMarkup(
        <PengajuanPinjaman
          initialSelectedAnggota="m-optb"
          initialAnggotaList={[{ id: 'm-optb', nrp: '991122', nama: 'Kopda Opsi B', master_thp: 7000000 }]}
          initialLoanTypes={[
            { id: 'lt-reg', code: 'REGULER', name: 'Pinjaman Reguler', max_duration_months: 24, is_active: true },
          ]}
          initialSelectedLoanTypeId="lt-reg"
          initialPurpose="Uji Opsi B"
          initialAmount={6000000}
          initialTenor={6}
          initialLoanDate="2026-12-10"
          initialActiveLoanBreakdown={[
            {
              id: 'l-act-1',
              loanNumber: 'LN2610-0001',
              loanTypeId: 'lt-khs',
              loanTypeCode: 'KHUSUS',
              typeName: 'Pinjaman Khusus',
              tenor: 12,
              monthlyInstallment: 500000,
              remainingPrincipal: 4000000,
              unpaidCount: 8,
            },
          ]}
          initialThpData={{
            master_thp: 7000000,
            active_installments: 500000,
            angsuran_lain_lain: 0,
            savings_deduction: 200000,
            remaining_thp: 6300000,
          }}
        />
      );

      // No global D1_LIVE wrapper directly inside admin-layout
      expect(html).not.toMatch(/data-testid="admin-layout"><div data-origin="D1_LIVE"/);
      // Static page heading & labels marked data-origin-static="true"
      expect(html).toContain('<h1 data-origin-static="true"');
      expect(html).toContain('data-origin-static="true"');
      // Real-time panel scoped to D1_LIVE
      expect(html).toMatch(/data-origin="D1_LIVE"[^>]*data-testid="parallel-active-loans-panel"/);
      // Simulated values marked VIRTUAL_COMPUTED
      expect(html).toContain('data-origin-value="true" data-origin="VIRTUAL_COMPUTED"');
    });
  });
});
