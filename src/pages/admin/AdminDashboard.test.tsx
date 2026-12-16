import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AdminDashboard, {
  deriveAdminDashboardViewModel,
  formatDashboardUpdatedAt,
} from './AdminDashboard';
import type { DashboardSummaryResponse } from '../../services/dashboardService';

const mockUseOptionalAuth = vi.fn();

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => mockUseOptionalAuth(),
}));

vi.mock('../../services/dashboardService', () => ({
  getDashboardSummary: vi.fn(),
  syncDashboardSummary: vi.fn(),
}));

vi.mock('../../services/backupService', () => ({
  generateDatabaseBackup: vi.fn(),
}));

const sampleSummary: DashboardSummaryResponse = {
  id: 'default',
  today_date: '2026-12-11',
  today_pos_revenue: 3450000,
  active_loans_count: 22,
  active_loans_balance: 145000000,
  paid_off_loans_year_count: 8,
  critical_stock_count: 9,
  parked_notes_count: 7,
  current_period: '2026-12',
  current_year: 2026,
  wajib_paid_count: 135,
  wajib_unpaid_count: 15,
  installment_paid_count: 18,
  installment_unpaid_count: 4,
  savings_pokok_total: 15000000,
  savings_wajib_total: 92000000,
  savings_belanja_total: 48000000,
  savings_lebaran_total: 30000000,
  updated_at: '2026-12-11T02:15:00.000Z',
  updatedAt: '2026-12-11T02:15:00.000Z',
  savingsBreakdown: {
    totalAll: 185000000,
    pokok: 15000000,
    wajib: 92000000,
    belanja: 48000000,
    lebaran: 30000000,
  },
};

describe('AdminDashboard (/admin)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseOptionalAuth.mockReturnValue({
      user: {
        id: 'admin-1',
        email: 'admin@simkop.id',
        full_name: 'Admin Utama',
        role: 'admin',
        is_active: true,
        can_access_pos: true,
        can_access_opname: true,
        opname_only: false,
        restrictions: [],
      },
    });
  });

  describe('formatDashboardUpdatedAt & deriveAdminDashboardViewModel', () => {
    it('memformat ISO timestamp ke zona waktu Asia/Jakarta WIB dan mengembalikan "-" untuk nilai kosong/invalid', () => {
      expect(formatDashboardUpdatedAt(null)).toBe('-');
      expect(formatDashboardUpdatedAt(undefined)).toBe('-');
      expect(formatDashboardUpdatedAt('   ')).toBe('-');
      expect(formatDashboardUpdatedAt('not-a-date')).toBe('-');

      const formatted = formatDashboardUpdatedAt('2026-12-11T02:15:00.000Z');
      expect(formatted).toContain('2026');
      expect(formatted).toContain('09');
      expect(formatted).toContain('15');
      expect(formatted.endsWith(' WIB')).toBe(true);
    });

    it('memetakan seluruh field KPI, parked_notes_count, dan savingsBreakdown dengan aman', () => {
      const vm = deriveAdminDashboardViewModel(sampleSummary, 2025, 1);
      expect(vm.currentYear).toBe(2026);
      expect(vm.currentMonth).toBe(12);
      expect(vm.todayPosRevenue).toBe(3450000);
      expect(vm.activeLoansCount).toBe(22);
      expect(vm.activeLoansBalance).toBe(145000000);
      expect(vm.paidOffLoansYearCount).toBe(8);
      expect(vm.criticalStockCount).toBe(9);
      expect(vm.parkedNotesCount).toBe(7);
      expect(vm.wajibPaidCount).toBe(135);
      expect(vm.wajibUnpaidCount).toBe(15);
      expect(vm.installmentPaidCount).toBe(18);
      expect(vm.installmentUnpaidCount).toBe(4);
      expect(vm.showNoDueInstallmentNotice).toBe(false);
      expect(vm.savingsBreakdown).toEqual(sampleSummary.savingsBreakdown);
      expect(vm.updatedAtLabel).toBe(formatDashboardUpdatedAt(sampleSummary.updated_at));
    });

    it('mengaktifkan showNoDueInstallmentNotice saat cicilan bulan ini 0/0 namun terdapat pinjaman aktif', () => {
      const vm = deriveAdminDashboardViewModel(
        {
          ...sampleSummary,
          installment_paid_count: 0,
          installment_unpaid_count: 0,
          active_loans_count: 5,
        },
        2026,
        12
      );
      expect(vm.showNoDueInstallmentNotice).toBe(true);

      const emptyVm = deriveAdminDashboardViewModel(null, 2026, 12);
      expect(emptyVm.currentYear).toBe(2026);
      expect(emptyVm.parkedNotesCount).toBe(0);
      expect(emptyVm.updatedAtLabel).toBe('-');
    });
  });

  describe('renderToStaticMarkup', () => {
    it('merender seluruh kartu KPI termasuk parked_notes_count, rincian simpanan, tombol Sinkronkan Ringkasan, dan timestamp Terakhir diperbarui', () => {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <AdminDashboard initialSummary={sampleSummary} />
        </MemoryRouter>
      );

      const expectedUpdatedLabel = formatDashboardUpdatedAt(sampleSummary.updated_at);
      const plainText = html.replace(/<[^>]+>/g, '');

      expect(plainText).toContain('Tahun Buku 2026');
      expect(html).toContain('Sinkronkan Ringkasan');
      expect(html).toContain('Backup Database');
      expect(plainText).toContain(`Terakhir diperbarui: ${expectedUpdatedLabel}`);
      expect(html).toContain(`<span data-origin-value="true">${expectedUpdatedLabel}</span>`);

      // Kartu 1: Omset POS Hari Ini
      expect(html).toContain('Omset POS Hari Ini');
      expect(html).toContain('3.450.000');

      // Kartu 2: Pinjaman Aktif & Sisa Piutang & Lunas Penuh
      expect(html).toContain('Pinjaman Aktif');
      expect(html).toContain('22');
      expect(html).toContain('145.000.000');
      expect(plainText).toContain('8 Kontrak Lunas Penuh (2026)');

      // Kartu 3: Stok Kritis
      expect(html).toContain('Stok Kritis');
      expect(html).toContain('>9<');

      // Kartu 4: Transaksi Tersimpan -> harus menampilkan parked_notes_count (7), bukan 0
      expect(html).toContain('Transaksi Tersimpan');
      expect(html).toContain('>7<');

      // Komitmen Simpanan Wajib & 4 rincian saldo simpanan
      expect(plainText).toContain('Status Komitmen Bulan Ini (12/2026)');
      expect(html).toContain('<h1 class="text-headline-md font-headline-md text-black tracking-tight">Dashboard Operasional</h1>');
      expect(html).toContain('>135<');
      expect(html).toContain('>15<');
      expect(html).toContain('185.000.000');
      expect(html).toContain('15.000.000');
      expect(html).toContain('92.000.000');
      expect(html).toContain('48.000.000');
      expect(html).toContain('30.000.000');

      // Komitmen Cicilan Pinjaman
      expect(html).toContain('>18<');
      expect(html).toContain('>4<');
    });

    it('menyembunyikan tombol Sinkronkan Ringkasan untuk role non-admin (operator)', () => {
      mockUseOptionalAuth.mockReturnValue({
        user: {
          id: 'op-1',
          email: 'op@simkop.id',
          full_name: 'Operator Kasir',
          role: 'operator',
          is_active: true,
          can_access_pos: true,
          can_access_opname: false,
          opname_only: false,
          restrictions: [],
        },
      });

      const html = renderToStaticMarkup(
        <MemoryRouter>
          <AdminDashboard initialSummary={sampleSummary} />
        </MemoryRouter>
      );

      expect(html).not.toContain('Sinkronkan Ringkasan');
      expect(html).toContain('Backup Database');
    });
  });
});
