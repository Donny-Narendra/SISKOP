import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hookHarness = vi.hoisted(() => ({
  active: false,
  index: 0,
  states: [] as any[],
  beginRender() {
    this.index = 0;
  },
  reset() {
    this.active = false;
    this.index = 0;
    this.states = [];
  },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const useStateMock = ((initialState?: any) => {
    if (!hookHarness.active) {
      return actual.useState(initialState);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] =
        typeof initialState === 'function' ? initialState() : initialState;
    }
    const setState = (next: any) => {
      hookHarness.states[idx] =
        typeof next === 'function' ? next(hookHarness.states[idx]) : next;
    };
    return [hookHarness.states[idx], setState];
  }) as typeof actual.useState;
  const useEffectMock: typeof actual.useEffect = (effect, deps) => {
    if (!hookHarness.active) {
      return actual.useEffect(effect, deps);
    }
  };
  const useRefMock = ((initialValue?: any) => {
    if (!hookHarness.active) {
      return actual.useRef(initialValue);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] = { current: initialValue };
    }
    return hookHarness.states[idx];
  }) as typeof actual.useRef;
  const useMemoMock: typeof actual.useMemo = (factory, deps) => {
    if (!hookHarness.active) {
      return actual.useMemo(factory, deps);
    }
    return factory();
  };

  return {
    ...actual,
    useState: useStateMock,
    useEffect: useEffectMock,
    useRef: useRefMock,
    useMemo: useMemoMock,
    default: {
      ...((actual as any).default ?? actual),
      useState: useStateMock,
      useEffect: useEffectMock,
      useRef: useRefMock,
      useMemo: useMemoMock,
    },
  };
});

import ManajemenAnggota, {
  buildMemberLebaranRateMap,
  triggerMemberExportExcel,
  triggerResetAllMembers,
} from './ManajemenAnggota';
import BulkLebaranRateImportModal from '../../components/members/BulkLebaranRateImportModal';
import { fetchAllAnggotaPaged, getAnggota } from '../../services/koperasiService';
import { buildSavingsRateResolver } from '../../services/savingsRateService';
import {
  getMembersTemplateExportData,
  resetAllMembersData,
} from '../../services/memberService';
import {
  exportDataAnggotaExcel,
  exportDataAkhirSimpananExcel,
  exportDataAkhirPinjamanExcel,
  exportDataKomitmenTarifLebaranExcel,
  exportDataAkhirGajiAngsuranLainExcel,
} from '../../services/memberExporter';

// Mock layout & feedback
vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

const mockShowToast = vi.fn();
vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../services/koperasiService', () => {
  const dummyMembers = [
    {
      id: 'member-1',
      nrp: '12345678',
      nama: 'Budi Santoso',
      tanggal_lahir: '1985-05-20',
      status: 'aktif',
      master_thp: 5000000,
      bank_account_number: '1234567890',
    },
  ];
  return {
    getAnggota: vi.fn().mockResolvedValue(dummyMembers),
    fetchAllAnggotaPaged: vi.fn().mockResolvedValue(dummyMembers),
    fetchAnggota: vi.fn().mockResolvedValue(dummyMembers),
    addAnggota: vi.fn(),
    updateAnggota: vi.fn(),
  };
});

vi.mock('../../services/memberExcelService', () => ({
  exportMemberTemplate: vi.fn(),
  parseMemberUpload: vi.fn(),
  executeMigration: vi.fn(),
}));

vi.mock('../../services/memberService', () => ({
  createMember: vi.fn().mockResolvedValue({
    id: 'member-created-1',
    nrp: '12345678',
    nama: 'Budi Santoso',
    tanggal_lahir: '1985-05-20',
    status: 'aktif',
    master_thp: 5000000,
    bank_account_number: '1234567890',
  }),
  getMembersComprehensiveReport: vi.fn().mockResolvedValue([
    {
      nrp: '12345678',
      nama: 'Budi Santoso',
      tanggal_lahir: '1985-05-20',
      bank_account_number: '1234567890',
      membership_status: 'ACTIVE',
      tgl_awal_anggota: '2023-01-01',
      jumlah_simpanan_pokok: 100000,
      jumlah_simpanan_wajib: 200000,
      jumlah_simpanan_belanja: 50000,
      jumlah_simpanan_lebaran: 75000,
      jumlah_pinjaman: 5000000,
      tgl_awal_pinjaman: '2024-01-01',
      tenor: 10,
      sisa_pinjaman: 2500000,
    },
  ]),
  getMembersTemplateExportData: vi.fn().mockResolvedValue({
    anggota: [
      {
        id: 'member-1',
        nomor_referensi: 'REF-001',
        nrp: '12345678',
        nama: 'Budi Santoso',
        tanggal_lahir: '1985-05-20',
        bank_account_number: '1234567890',
        membership_status: 'ACTIVE',
        tgl_awal_anggota: '2023-01-01',
      },
    ],
    simpanan: [
      {
        nomor_referensi: 'REF-001',
        nrp: '12345678',
        nama: 'Budi Santoso',
        jumlah_simpanan_pokok: 100000,
        jumlah_simpanan_wajib: 200000,
        jumlah_simpanan_belanja: 50000,
        jumlah_simpanan_lebaran: 75000,
      },
    ],
    pinjaman: [
      {
        nomor_referensi: 'REF-001',
        nrp: '12345678',
        nama: 'Budi Santoso',
        jenis_pinjaman: 'Pinjaman Reguler',
        jumlah_pinjaman: 5000000,
        tgl_awal_pinjaman: '2024-01-01',
        nilai_angsuran: 500000,
        tenor: 10,
        total_terangsur: 2500000,
      },
    ],
  }),
  RESET_MEMBERS_CONFIRMATION_PHRASE: 'RESET ANGGOTA',
  resetAllMembersData: vi.fn().mockResolvedValue({
    success: true,
    members_deleted: 1,
    cash_flow_deleted: 0,
    message: 'Seluruh data anggota dan mutasi terkait berhasil dikosongkan.',
  }),
  syncInitialSavingsBalances: vi.fn().mockResolvedValue({
    updatedCount: 1,
    skippedNrps: [],
    effectiveDate: '2026-01-01',
  }),
  updateMemberSuspensionStatus: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../services/loanService', () => ({
  getActiveLoanTypes: vi.fn().mockResolvedValue([
    { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler', max_duration_months: 12, is_active: true },
  ]),
  syncInitialLoanBalances: vi.fn().mockResolvedValue({
    insertedCount: 1,
    skippedCount: 0,
    skippedNrps: [],
    effectiveDate: '2026-03-01',
  }),
}));

vi.mock('../../services/memberExporter', () => ({
  exportMembersToExcel: vi.fn().mockResolvedValue({}),
  exportDataAnggotaExcel: vi.fn().mockResolvedValue({}),
  exportDataAkhirSimpananExcel: vi.fn().mockResolvedValue({}),
  exportDataAkhirPinjamanExcel: vi.fn().mockResolvedValue({}),
  exportDataKomitmenTarifLebaranExcel: vi.fn().mockResolvedValue({}),
  exportDataAkhirGajiAngsuranLainExcel: vi.fn().mockResolvedValue({}),
}));

describe('ManajemenAnggota Page - Component & Comprehensive Export Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hookHarness.reset();
  });

  afterEach(() => {
    hookHarness.reset();
  });

  describe('Static UI Structure & Toolbar Buttons', () => {
    it('renders page layout, table headers, and action column without Delete button', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota />);

      // Basic structure
      expect(html).toContain('Manajemen Anggota');
      expect(html).toContain('Kelola data induk anggota koperasi');
      expect(html).toContain('No. Referensi');
      expect(html).toContain('NRP');
      expect(html.indexOf('No. Referensi')).toBeLessThan(html.indexOf('>NRP<'));
      expect(html).toContain('Nama');
      expect(html).toContain('Satker');
      expect(html.indexOf('>Nama<')).toBeLessThan(html.indexOf('>Satker<'));
      expect(html).toContain('Tanggal Lahir');
      expect(html).toContain('Nomor Rekening');
      expect(html).toContain('Komitmen Tarif Lebaran');
      expect(html).toContain('Status');
      expect(html.indexOf('Nomor Rekening')).toBeLessThan(html.indexOf('Komitmen Tarif Lebaran'));
      expect(html.indexOf('Komitmen Tarif Lebaran')).toBeLessThan(html.indexOf('>Status<'));
      expect(html).toContain('Terdaftar');
      expect(html).toContain('Aksi');
      expect(html).toContain('Cari anggota (No. Ref / Nama / NRP / Satker)...');

      // Verification: Hapus button is completely removed
      expect(html).not.toContain('title="Hapus"');
      expect(html).not.toContain('title="Hapus Anggota"');
      expect(html).not.toContain('handleDelete');
      expect(html).not.toContain('lucide-trash');
    });

    it('contains Import Data Anggota, Tambah Anggota, and Ekspor Excel toolbar buttons without Ekspor PDF or standalone Template button', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota />);

      // Verification: Toolbar buttons present and standalone Template & Ekspor PDF buttons removed
      expect(html).not.toContain('Template</button>');
      expect(html).not.toContain('Ekspor PDF');
      expect(html).toContain('Impor Anggota (.xlsx)');
      expect(html).toContain('whitespace-nowrap');
      expect(html).toContain('Impor Saldo Simpanan');
      expect(html).toContain('Impor Saldo Pinjaman');
      expect(html).toContain('border-amber-300');
      expect(html).toContain('bg-amber-50');
      expect(html).toContain('text-amber-800');
      expect(html).toContain('Tambah Anggota');
      expect(html).toContain('Ekspor Excel');

      // Check button styling and icons
      expect(html).toContain('bg-emerald-600');
      expect(html).toContain('lucide-download');
    });

    it('contains Reset Data toolbar button with rose styling and rotate-ccw icon', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota />);

      expect(html).toContain('Reset Data');
      expect(html).toContain('lucide-rotate-ccw');
      expect(html).toContain('bg-rose-50');
      expect(html).toContain('border-rose-200');
      expect(html).toContain('text-rose-700');
      expect(html).toContain('title="Kosongkan seluruh data anggota, simpanan, dan pinjaman"');
    });
  });

  describe('Add Member Modal Form Fields', () => {
    it('renders Add Member modal with bank_account_number and tgl_awal_anggota fields', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota initialShowModal={true} />);

      // Modal title
      expect(html).toContain('Tambah Anggota Baru');

      // Bank Account Number input & label
      expect(html).toContain('Nomor Rekening Bank (Opsional)');
      expect(html).toContain('placeholder="Contoh: 115738953714"');

      // Join Date input & label
      expect(html).toContain('Tanggal Bergabung');
      expect(html).toContain('type="date"');

      // Existing required fields remain intact
      expect(html).toContain('Nomor Referensi (Opsional)');
      expect(html).toContain('placeholder="Contoh: REF-001"');
      expect(html).toContain('NRP');
      expect(html).toContain('Nama Lengkap');
      expect(html).toContain('Satker / Tempat Tugas (Opsional)');
      expect(html).toContain('list="satker-options"');
      expect(html).toContain('id="satker-options"');
      expect(html).toContain('placeholder="Contoh: PITU, NGAWI, GENENG"');
      expect(html).toContain('Tanggal Lahir');
      expect(html).toContain('Gaji Pokok (Master THP)');

      // Simpanan Pokok info banner
      expect(html).toContain('Inisialisasi Simpanan Anggota');
      expect(html).toContain('Simpanan Pokok');
    });

    it('renders Add Member modal with active Pokok rate when initialActivePokokRate is supplied', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota initialShowModal={true} initialActivePokokRate={150000} />
      );

      expect(html).toContain('Inisialisasi Simpanan Anggota');
      expect(html).toContain('150.000');
    });
  });

  describe('Excel Export Flow (5 File Terpisah Sesuai Template Impor)', () => {
    it('triggers Excel export (all): fetches template export bundle and downloads 5 separate files with success toast', async () => {
      const showToast = vi.fn();
      const setIsExporting = vi.fn();
      const targetMemberIds = ['member-1', 'member-2'];

      await triggerMemberExportExcel(targetMemberIds, showToast, setIsExporting, 'all');

      // Verify loading state cycle
      expect(setIsExporting).toHaveBeenCalledWith(true);
      expect(setIsExporting).toHaveBeenLastCalledWith(false);

      // Verify data fetcher called with selected member IDs
      expect(getMembersTemplateExportData).toHaveBeenCalledTimes(1);
      expect(getMembersTemplateExportData).toHaveBeenCalledWith(targetMemberIds);

      // Verify all 5 separate exporters called
      expect(exportDataAnggotaExcel).toHaveBeenCalledTimes(1);
      expect(exportDataAkhirSimpananExcel).toHaveBeenCalledTimes(1);
      expect(exportDataAkhirPinjamanExcel).toHaveBeenCalledTimes(1);
      expect(exportDataKomitmenTarifLebaranExcel).toHaveBeenCalledTimes(1);
      expect(exportDataAkhirGajiAngsuranLainExcel).toHaveBeenCalledTimes(1);

      // Verify success toast
      expect(showToast).toHaveBeenCalledWith(
        '5 berkas Excel (Data Anggota, Simpanan, Pinjaman, Tarif Lebaran, Gaji & Angsuran Lain-lain) berhasil diunduh.',
        'success'
      );
    });

    it('triggers single Excel export when specific type is selected', async () => {
      const showToast = vi.fn();
      const setIsExporting = vi.fn();

      await triggerMemberExportExcel(['member-1'], showToast, setIsExporting, 'simpanan');

      expect(exportDataAkhirSimpananExcel).toHaveBeenCalledTimes(1);
      expect(exportDataAnggotaExcel).not.toHaveBeenCalled();
      expect(exportDataAkhirPinjamanExcel).not.toHaveBeenCalled();
      expect(exportDataKomitmenTarifLebaranExcel).not.toHaveBeenCalled();
      expect(exportDataAkhirGajiAngsuranLainExcel).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledWith(
        'File 2: Data Akhir Simpanan (.xlsx) berhasil diunduh.',
        'success'
      );
    });

    it('triggers File 4 (tarif_lebaran) and File 5 (gaji_angsuran) individually', async () => {
      const showToast = vi.fn();
      const setIsExporting = vi.fn();

      await triggerMemberExportExcel(['member-1'], showToast, setIsExporting, 'tarif_lebaran');
      expect(exportDataKomitmenTarifLebaranExcel).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith(
        'File 4: Data Komitmen Tarif Simpanan Lebaran (.xlsx) berhasil diunduh.',
        'success'
      );

      await triggerMemberExportExcel(['member-1'], showToast, setIsExporting, 'gaji_angsuran');
      expect(exportDataAkhirGajiAngsuranLainExcel).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith(
        'File 5: Data Akhir Gaji & Angsuran Lain-lain (.xlsx) berhasil diunduh.',
        'success'
      );
    });

    it('enriches Data Anggota export rows with Komitmen Tarif Lebaran when memberLebaranRateMap is provided', async () => {
      const showToast = vi.fn();
      const setIsExporting = vi.fn();

      await triggerMemberExportExcel(
        ['member-1'],
        showToast,
        setIsExporting,
        'anggota',
        {
          'member-1': {
            amount: 200000,
            isCustom: true,
            effectiveLabel: 'Mulai Apr 2026',
          },
        }
      );

      expect(exportDataAnggotaExcel).toHaveBeenCalledTimes(1);
      expect(exportDataAnggotaExcel).toHaveBeenCalledWith([
        expect.objectContaining({
          nrp: '12345678',
          komitmen_tarif_lebaran: 200000,
          keterangan_tarif_lebaran: 'Khusus • Mulai Apr 2026',
        }),
      ]);
    });

    it('handles Excel export failure: shows error toast and resets exporting state', async () => {
      const showToast = vi.fn();
      const setIsExporting = vi.fn();
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      (getMembersTemplateExportData as any).mockRejectedValueOnce(
        new Error('Network timeout during query')
      );

      await triggerMemberExportExcel(['m-1'], showToast, setIsExporting);

      expect(setIsExporting).toHaveBeenCalledWith(true);
      expect(setIsExporting).toHaveBeenLastCalledWith(false);
      expect(showToast).toHaveBeenCalledWith(
        'Network timeout during query',
        'error'
      );

      consoleErrorSpy.mockRestore();
    });
  });

  describe('Reset Data Modal UI Structure', () => {
    it('renders DangerConfirmModal when initialResetModalOpen is true', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota initialResetModalOpen={true} />);

      expect(html).toContain('Reset Seluruh Data Anggota');
      expect(html).toContain('TRUNCATE CASCADE');
      expect(html).toContain('RESET ANGGOTA');
      expect(html).toContain('Ya, Kosongkan Sekarang');
      expect(html).toContain('Batal');
    });
  });

  describe('Reset All Members Flow (triggerResetAllMembers)', () => {
    it('triggers reset: calls resetAllMembersData, shows success toast, and executes onSuccess callback', async () => {
      const showToast = vi.fn();
      const setIsResetting = vi.fn();
      const onSuccess = vi.fn();

      const result = await triggerResetAllMembers(showToast, setIsResetting, onSuccess);

      expect(setIsResetting).toHaveBeenCalledWith(true);
      expect(setIsResetting).toHaveBeenLastCalledWith(false);
      expect(resetAllMembersData).toHaveBeenCalledTimes(1);
      expect(resetAllMembersData).toHaveBeenCalledWith('RESET ANGGOTA');
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith(
        'Seluruh data anggota dan mutasi terkait berhasil dikosongkan.',
        'success'
      );
      expect(result.success).toBe(true);
    });

    it('handles reset failure: shows error toast, resets loading state, and throws error', async () => {
      const showToast = vi.fn();
      const setIsResetting = vi.fn();
      const onSuccess = vi.fn();
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      (resetAllMembersData as any).mockRejectedValueOnce(
        new Error('Database RPC timeout error')
      );

      await expect(
        triggerResetAllMembers(showToast, setIsResetting, onSuccess)
      ).rejects.toThrow('Database RPC timeout error');

      expect(setIsResetting).toHaveBeenCalledWith(true);
      expect(setIsResetting).toHaveBeenLastCalledWith(false);
      expect(onSuccess).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledWith(
        'Database RPC timeout error',
        'error'
      );

      consoleErrorSpy.mockRestore();
    });
  });

  describe('Import Data Induk Anggota Modal UI Structure', () => {
    it('renders Import Data Induk Anggota modal with Indigo palette, 8-column description, template button, and disabled submit button', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota initialMemberImportModalOpen={true} />);

      expect(html).toContain('Import Data Induk Anggota');
      expect(html).toContain('Unduh Template Data Anggota (.xlsx)');
      expect(html).toContain('8 kolom:');
      expect(html).toContain('Data Induk Anggota (8 kolom');
      expect(html).toContain('nomor_referensi');
      expect(html).toContain('nrp');
      expect(html).toContain('satker');
      expect(html).toContain('bank_account_number');
      expect(html).toContain('membership_status');
      expect(html).toContain('tgl_awal_anggota');
      expect(html).toContain('Saldo Awal: Rp 0 (Default Anggota Baru)');
      expect(html).toContain('Simpan &amp; Impor Data Anggota');
      expect(html).toContain('bg-indigo-600');
      expect(html).toContain('disabled=""');
    });
  });

  describe('Upload Saldo Awal Simpanan Modal UI Structure', () => {
    it('renders Upload Saldo Awal Simpanan modal with template button, effective date input, verification checkbox, and disabled submit button', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota initialSavingsModalOpen={true} />);

      expect(html).toContain('Upload Saldo Awal Simpanan');
      expect(html).toContain('Unduh Template Saldo Awal (.xlsx)');
      expect(html).toContain('Rangkuman Saldo Simpanan Akhir Bulan');
      expect(html).toContain('Saldo Simpanan Awal Bulan');
      expect(html).toContain('type="date"');
      expect(html).toContain('Pernyataan Verifikasi Saldo Awal:');
      expect(html).toContain('type="checkbox"');
      expect(html).toContain('Simpan &amp; Aktifkan Saldo Awal');
      expect(html).toContain('disabled=""');
    });
  });

  describe('Upload Saldo Awal Pinjaman Modal UI Structure', () => {
    it('renders Upload Saldo Awal Pinjaman modal without active cut-off date input, with template button, confirmation checkbox, and disabled submit button', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota initialLoansModalOpen={true} />);

      expect(html).toContain('Upload Saldo Awal Pinjaman');
      expect(html).toContain('Unduh Template Saldo Awal Pinjaman (.xlsx)');
      expect(html).toContain('Pilih File Excel Saldo Awal Pinjaman');
      expect(html).not.toContain('Tanggal Saldo Awal Pinjaman Dinyatakan Aktif');
      expect(html).not.toContain('type="date"');
      expect(html).toContain('Pernyataan Konfirmasi Saldo Awal Pinjaman:');
      expect(html).toContain('saldo awal pinjaman serta jadwal angsuran berjalan');
      expect(html).toContain('type="checkbox"');
      expect(html).toContain('Simpan &amp; Aktifkan Saldo Awal Pinjaman');
      expect(html).toContain('bg-amber-600');
      expect(html).toContain('disabled=""');
    });
  });

  describe('MemberSuspensionModal UI Structure (Bekukan / Aktifkan Sementara)', () => {
    it('renders focused suspension modal for ACTIVE member with read-only identity, 2 editable inputs, and BEKUKAN confirmation guardrail', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota
          initialSuspensionMember={{
            id: 'm-agus',
            nomor_referensi: 'REF-088',
            nrp: '88010203',
            nama: 'Agus Susanto',
            tanggal_lahir: '1985-05-20',
            status: 'aktif',
            membership_status: 'ACTIVE',
            master_thp: 6000000,
            bank_account_number: '9988776655',
          }}
        />
      );

      expect(html).toContain('Status Keaktifan Anggota');
      expect(html).toContain('Identitas Anggota (Read-Only)');
      expect(html).toContain('Agus Susanto');
      expect(html).toContain('88010203');
      expect(html).toContain('REF-088');
      expect(html).toContain('Aktif');

      // Only 2 editable inputs (Status Keanggotaan & Alasan) + confirmation input; NO edit-profile inputs
      expect(html).toContain('id="member-suspension-status-select"');
      expect(html).toContain('id="member-suspension-reason"');
      expect(html).toContain('id="member-suspension-confirm-input"');
      expect(html).not.toContain('Gaji Pokok (Master THP)');
      expect(html).not.toContain('Nomor Rekening Bank (Opsional)');
      expect(html).not.toContain('Tanggal Bergabung');

      // Type-to-confirm phrase BEKUKAN & disabled submit button initially
      expect(html).toContain('BEKUKAN');
      expect(html).toContain('Ketik BEKUKAN di sini');
      expect(html).toContain('Simpan Pembekuan Sementara');
      expect(html).toContain('disabled=""');
    });

    it('renders focused reactivation modal for SUSPENDED member with AKTIFKAN confirmation guardrail', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota
          initialSuspensionMember={{
            id: 'm-agus',
            nomor_referensi: 'REF-088',
            nrp: '88010203',
            nama: 'Agus Susanto',
            status: 'nonaktif',
            membership_status: 'SUSPENDED',
            suspension_reason: 'Surat Tugas Khusus No. 12',
          }}
        />
      );

      expect(html).toContain('Status Keaktifan Anggota');
      expect(html).toContain('Nonaktif Sementara');
      expect(html).toContain('Surat Tugas Khusus No. 12');
      expect(html).toContain('AKTIFKAN');
      expect(html).toContain('Ketik AKTIFKAN di sini');
      expect(html).toContain('Simpan Aktivasi Anggota');
      expect(html).toContain('disabled=""');
    });
  });

  describe('Edit Member Modal Read-Only Status Notification', () => {
    it('renders read-only Status Keanggotaan notification card for ACTIVE member without editable select or suspension textarea', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota
          initialShowModal={true}
          initialEditingAnggota={{
            id: 'm-edit-active',
            nomor_referensi: 'REF-101',
            nrp: '87010203',
            nama: 'Bripka Dani',
            tanggal_lahir: '1985-05-20',
            status: 'aktif',
            membership_status: 'ACTIVE',
            master_thp: 5500000,
            bank_account_number: '1122334455',
          }}
        />
      );

      expect(html).toContain('Edit Anggota');
      expect(html).toContain('Status Keanggotaan');
      expect(html).toContain('Status Saat Ini:');
      expect(html).toContain('Aktif');
      expect(html).toContain('Bekukan / Aktifkan Sementara');
      expect(html).toContain('Kliring &amp; Clearance Anggota');
      expect(html).not.toContain('id="edit-membership-status"');
      expect(html).not.toContain('id="edit-suspension-reason"');
    });

    it('renders read-only Status Keanggotaan notification card for SUSPENDED member without editable select or suspension textarea', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota
          initialShowModal={true}
          initialEditingAnggota={{
            id: 'm-edit-suspended',
            nomor_referensi: 'REF-102',
            nrp: '87010204',
            nama: 'Sertu Eko',
            tanggal_lahir: '1986-07-14',
            status: 'nonaktif',
            membership_status: 'SUSPENDED',
            suspension_reason: 'Tugas Khusus',
            master_thp: 5500000,
            bank_account_number: '5544332211',
          }}
        />
      );

      expect(html).toContain('Edit Anggota');
      expect(html).toContain('Status Keanggotaan');
      expect(html).toContain('Status Saat Ini:');
      expect(html).toContain('Nonaktif Sementara (Beku)');
      expect(html).toContain('Bekukan / Aktifkan Sementara');
      expect(html).toContain('Kliring &amp; Clearance Anggota');
      expect(html).not.toContain('id="edit-membership-status"');
      expect(html).not.toContain('id="edit-suspension-reason"');
    });
  });

  describe('buildMemberLebaranRateMap (Komitmen Tarif Lebaran Resolution)', () => {
    it('resolves latest effective personal commitment (ignoring future rows) and falls back to global tier/default_amount', () => {
      const resolver = buildSavingsRateResolver(
        [
          {
            id: 'tier-leb-1',
            deposit_type_code: 'LEBARAN',
            start_year: 2026,
            start_month: 1,
            end_year: null,
            end_month: null,
            monthly_rate: 75000,
          },
        ],
        [{ code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 50000 }],
        [
          {
            id: 'mlr-old',
            member_id: 'm-custom',
            effective_year: 2026,
            effective_month: 2,
            monthly_rate: 120000,
          },
          {
            id: 'mlr-active',
            member_id: 'm-custom',
            effective_year: 2026,
            effective_month: 4,
            monthly_rate: 175000,
          },
          {
            id: 'mlr-future',
            member_id: 'm-custom',
            effective_year: 2027,
            effective_month: 1,
            monthly_rate: 300000,
          },
        ]
      );

      const map = buildMemberLebaranRateMap(
        [{ id: 'm-custom' }, { id: 'm-global' }],
        resolver,
        new Date(2026, 10, 30) // November 2026
      );

      expect(map['m-custom']).toEqual({
        amount: 175000,
        isCustom: true,
        effectiveLabel: 'Mulai Apr 2026',
      });
      expect(map['m-global']).toEqual({
        amount: 75000,
        isCustom: false,
        effectiveLabel: 'Tarif Global',
      });
    });

    it('falls back to deposit_types default_amount when no global tier exists', () => {
      const resolver = buildSavingsRateResolver(
        [],
        [{ code: 'LEBARAN', name: 'Simpanan Lebaran', default_amount: 60000 }],
        []
      );

      const map = buildMemberLebaranRateMap(
        [{ id: 'm-default' }],
        resolver,
        new Date(2026, 10, 30)
      );

      expect(map['m-default']).toEqual({
        amount: 60000,
        isCustom: false,
        effectiveLabel: 'Tarif Global',
      });
    });
  });

  describe('Audit Logging Suspend Banner', () => {
    it('hides audit-suspended-banner when audit logging is enabled', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota initialAuditLoggingEnabled={true} />
      );

      expect(html).not.toContain('data-testid="audit-suspended-banner"');
    });

    it('renders audit-suspended-banner with link to /admin/pengaturan when audit logging is suspended', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota initialAuditLoggingEnabled={false} />
      );

      expect(html).toContain('data-testid="audit-suspended-banner"');
      expect(html).toContain('Mode Suspend Audit Aktif:');
      expect(html).toContain('href="/admin/pengaturan"');
    });
  });

  describe('Online Hostname Regression (No isLocalhost Lock)', () => {
    const getElementText = (node: React.ReactNode): string => {
      if (node == null || typeof node === 'boolean') return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(getElementText).join('');
      if (React.isValidElement(node)) {
        return getElementText((node.props as any)?.children);
      }
      return '';
    };

    const findElements = (
      node: React.ReactNode,
      predicate: (el: React.ReactElement<any>) => boolean
    ): React.ReactElement<any>[] => {
      const results: React.ReactElement<any>[] = [];
      const visit = (current: React.ReactNode) => {
        if (current == null || typeof current === 'boolean') return;
        if (Array.isArray(current)) {
          current.forEach(visit);
          return;
        }
        if (React.isValidElement(current)) {
          if (predicate(current)) {
            results.push(current);
          }
          visit((current.props as any)?.children);
        }
      };
      visit(node);
      return results;
    };

    const findButtonByLabel = (tree: React.ReactNode, label: string) => {
      const matches = findElements(
        tree,
        (el) => el.type === 'button' && getElementText(el).includes(label)
      );
      expect(matches.length).toBeGreaterThan(0);
      return matches[0];
    };

    it('renders Impor Saldo Simpanan, Atur Tarif Lebaran, and Impor Saldo Pinjaman enabled on online hostname with empty member list', () => {
      const origWindow = globalThis.window;
      (getAnggota as any).mockResolvedValueOnce([]);
      (fetchAllAnggotaPaged as any).mockResolvedValueOnce([]);
      globalThis.window = {
        location: { hostname: 'siskop.pages.dev' },
      } as unknown as Window & typeof globalThis;

      try {
        const html = renderToStaticMarkup(<ManajemenAnggota />);

        expect(html).not.toContain('Sementara dinonaktifkan');

        const allButtonsHtml = Array.from(
          html.matchAll(/<button\b[\s\S]*?<\/button>/g)
        ).map((m) => m[0]);

        const buttonSpecs = [
          {
            label: 'Impor Saldo Simpanan',
            title: 'Impor Saldo Simpanan (.xlsx)',
          },
          {
            label: 'Atur Tarif Lebaran',
            title: 'Atur Tarif Lebaran Massal',
          },
          {
            label: 'Impor Saldo Pinjaman',
            title: 'Impor Saldo Pinjaman (.xlsx)',
          },
        ];

        for (const spec of buttonSpecs) {
          const btnHtml = allButtonsHtml.find((b) => b.includes(spec.label));
          expect(btnHtml, `Button "${spec.label}" harus dirender`).toBeDefined();
          expect(btnHtml!).not.toMatch(/\bdisabled(?:=|[\s>])/);
          expect(btnHtml!).not.toContain('disabled:opacity-50');
          expect(btnHtml!).not.toContain('disabled:cursor-not-allowed');
          expect(btnHtml!).toContain(`title="${spec.title}"`);
        }
      } finally {
        globalThis.window = origWindow;
      }
    });

    it('allows clicking Impor Saldo Simpanan, Atur Tarif Lebaran, and Impor Saldo Pinjaman to open their modals on siskop.pages.dev', async () => {
      const origWindow = globalThis.window;
      (getAnggota as any).mockResolvedValueOnce([]);
      (fetchAllAnggotaPaged as any).mockResolvedValueOnce([]);
      globalThis.window = {
        location: { hostname: 'siskop.pages.dev' },
      } as unknown as Window & typeof globalThis;

      try {
        hookHarness.active = true;
        const renderTree = () => {
          hookHarness.beginRender();
          return ManajemenAnggota({});
        };

        let tree = renderTree();

        const savingsBtn = findButtonByLabel(tree, 'Impor Saldo Simpanan');
        const lebaranBtn = findButtonByLabel(tree, 'Atur Tarif Lebaran');
        const loansBtn = findButtonByLabel(tree, 'Impor Saldo Pinjaman');

        expect(Boolean(savingsBtn.props.disabled)).toBe(false);
        expect(Boolean(lebaranBtn.props.disabled)).toBe(false);
        expect(Boolean(loansBtn.props.disabled)).toBe(false);

        // 1. Klik "Impor Saldo Simpanan" -> modal Upload Saldo Awal Simpanan terbuka
        expect(getElementText(tree)).not.toContain('Upload Saldo Awal Simpanan');
        savingsBtn.props.onClick();
        tree = renderTree();
        expect(getElementText(tree)).toContain('Upload Saldo Awal Simpanan');

        // 2. Klik "Atur Tarif Lebaran" -> BulkLebaranRateImportModal isOpen = true
        const lebaranModalBefore = findElements(
          tree,
          (el) => el.type === BulkLebaranRateImportModal
        )[0];
        expect(lebaranModalBefore.props.isOpen).toBe(false);
        findButtonByLabel(tree, 'Atur Tarif Lebaran').props.onClick();
        tree = renderTree();
        const lebaranModalAfter = findElements(
          tree,
          (el) => el.type === BulkLebaranRateImportModal
        )[0];
        expect(lebaranModalAfter.props.isOpen).toBe(true);

        // 3. Klik "Impor Saldo Pinjaman" -> modal Upload Saldo Awal Pinjaman terbuka
        expect(getElementText(tree)).not.toContain('Upload Saldo Awal Pinjaman');
        await findButtonByLabel(tree, 'Impor Saldo Pinjaman').props.onClick();
        tree = renderTree();
        expect(getElementText(tree)).toContain('Upload Saldo Awal Pinjaman');
      } finally {
        hookHarness.reset();
        globalThis.window = origWindow;
      }
    });
  });

  describe('Master Sync Status Badge & Manual Resync Button', () => {
    it('always renders Sinkronkan Ulang button in the header and omits sync badge when initialSyncStatus is null', () => {
      const html = renderToStaticMarkup(<ManajemenAnggota />);

      expect(html).toContain('data-testid="manual-resync-button"');
      expect(html).toContain('Sinkronkan Ulang');
      expect(html).not.toContain('data-testid="sync-status-badge"');
    });

    it('renders Cache Lokal v3 badge when initialSyncStatus source is cache', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota
          initialSyncStatus={{
            version: 3,
            source: 'cache',
            syncedAt: '2026-12-12T00:00:00.000Z',
          }}
        />
      );

      expect(html).toContain('data-testid="sync-status-badge"');
      expect(html).toContain('Cache Lokal v3');
      expect(html).toContain('bg-emerald-50');
      expect(html).toContain('data-testid="manual-resync-button"');
      expect(html).toContain('Sinkronkan Ulang');
    });

    it('renders Tersinkron Online v4 badge when initialSyncStatus source is network', () => {
      const html = renderToStaticMarkup(
        <ManajemenAnggota
          initialSyncStatus={{
            version: 4,
            source: 'network',
            syncedAt: '2026-12-12T00:00:00.000Z',
          }}
        />
      );

      expect(html).toContain('data-testid="sync-status-badge"');
      expect(html).toContain('Tersinkron Online v4');
      expect(html).toContain('bg-sky-50');
      expect(html).toContain('data-testid="manual-resync-button"');
    });
  });
});
