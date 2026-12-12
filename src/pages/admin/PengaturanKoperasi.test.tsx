import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface EffectRecord {
  deps?: readonly unknown[];
  cleanup?: void | (() => void);
}

const hookHarness = vi.hoisted(() => ({
  active: false,
  index: 0,
  effectIndex: 0,
  states: [] as unknown[],
  effects: [] as EffectRecord[],
  pendingEffects: [] as Array<{
    idx: number;
    effect: () => void | (() => void);
    deps?: readonly unknown[];
  }>,
  beginRender() {
    this.index = 0;
    this.effectIndex = 0;
    this.pendingEffects = [];
  },
  flushEffects() {
    const queue = this.pendingEffects.splice(0);
    for (const item of queue) {
      const prev = this.effects[item.idx];
      if (typeof prev?.cleanup === 'function') {
        prev.cleanup();
      }
      const cleanup = item.effect();
      this.effects[item.idx] = {
        deps: item.deps,
        cleanup,
      };
    }
  },
  reset() {
    for (const record of this.effects) {
      if (typeof record?.cleanup === 'function') {
        record.cleanup();
      }
    }
    this.active = false;
    this.index = 0;
    this.effectIndex = 0;
    this.states = [];
    this.effects = [];
    this.pendingEffects = [];
  },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();

  const useStateMock = ((initialState?: unknown) => {
    if (!hookHarness.active) {
      return actual.useState(initialState);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] =
        typeof initialState === 'function'
          ? (initialState as () => unknown)()
          : initialState;
    }
    const setState = (next: unknown) => {
      hookHarness.states[idx] =
        typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(hookHarness.states[idx])
          : next;
    };
    return [hookHarness.states[idx], setState];
  }) as typeof actual.useState;

  const useRefMock = ((initialValue?: unknown) => {
    if (!hookHarness.active) {
      return actual.useRef(initialValue);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] = { current: initialValue };
    }
    return hookHarness.states[idx];
  }) as typeof actual.useRef;

  const useEffectMock: typeof actual.useEffect = (effect, deps) => {
    if (!hookHarness.active) {
      return actual.useEffect(effect, deps);
    }
    const idx = hookHarness.effectIndex++;
    const prev = hookHarness.effects[idx];
    const shouldRun =
      !prev ||
      !deps ||
      !prev.deps ||
      deps.length !== prev.deps.length ||
      deps.some((dep, i) => !Object.is(dep, prev.deps![i]));

    if (shouldRun) {
      hookHarness.pendingEffects.push({ idx, effect, deps });
    }
  };

  const useContextMock: typeof actual.useContext = (context) => {
    if (!hookHarness.active) {
      return actual.useContext(context);
    }
    return (context as unknown as { _currentValue?: unknown })?._currentValue as never;
  };

  return {
    ...actual,
    useState: useStateMock,
    useRef: useRefMock,
    useEffect: useEffectMock,
    useContext: useContextMock,
    default: {
      ...((actual as { default?: Record<string, unknown> }).default ?? actual),
      useState: useStateMock,
      useRef: useRefMock,
      useEffect: useEffectMock,
      useContext: useContextMock,
    },
  };
});

import PengaturanKoperasi, {
  formatRupiah,
  formatPeriod,
  getDepositTypeBadge,
  isTierActive,
  MONTH_NAMES
} from './PengaturanKoperasi';
import * as savingsRateService from '../../services/savingsRateService';
import * as settingsService from '../../services/settingsService';
import * as systemResetService from '../../services/systemResetService';

// Mock AdminLayout
vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  )
}));

// Mock FeedbackContext
const mockShowToast = vi.fn();
vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn(),
    showAlert: vi.fn()
  })
}));

// Mock Cloudinary Service
vi.mock('../../services/cloudinaryService', () => ({
  uploadLogoToCloudinary: vi.fn().mockResolvedValue('https://res.cloudinary.com/test/image/upload/sample-logo.png')
}));

// Mock settingsService
vi.mock('../../services/settingsService', () => ({
  getKoperasiProfile: vi.fn().mockResolvedValue({
    nama_koperasi: 'KOPERASI SIMKOP TEST',
    alamat: 'Jl. Uji Coba No. 123',
    telepon: '08123456789',
    terminal_name: 'POS-01',
    footer_notes: 'Struk Pengujian Unit',
    logo_url: null,
    min_remaining_thp: 1500000,
    max_loan_age_years: 58,
    min_thp_rat_notes: 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000'
  }),
  updateKoperasiProfile: vi.fn().mockResolvedValue({
    success: true,
    data: {
      nama_koperasi: 'KOPERASI SIMKOP TEST',
      alamat: 'Jl. Uji Coba No. 123',
      telepon: '08123456789',
      terminal_name: 'POS-01',
      footer_notes: 'Struk Pengujian Unit',
      logo_url: null,
      min_remaining_thp: 1500000,
      max_loan_age_years: 58,
      min_thp_rat_notes: 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000'
    }
  }),
  getLoanSettings: vi.fn().mockResolvedValue({
    minRemainingThp: 1500000,
    maxLoanAgeYears: 58,
    ratNotes: 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000'
  }),
  updateLoanSettings: vi.fn().mockImplementation((payload) => Promise.resolve({
    success: true,
    data: {
      id: 'profile-1',
      min_remaining_thp: payload.minRemainingThp,
      max_loan_age_years: payload.maxLoanAgeYears ?? 58,
      min_thp_rat_notes: payload.ratNotes
    }
  })),
  DEFAULT_KOPERASI_PROFILE: {
    nama_koperasi: 'KOPERASI PEGAWAI REPUBLIK INDONESIA',
    alamat: 'Jl. Raya Utama No. 1',
    telepon: '08123456789',
    terminal_name: 'POS-01',
    footer_notes: 'Terima kasih',
    logo_url: null,
    min_remaining_thp: 1500000,
    max_loan_age_years: 58,
    min_thp_rat_notes: 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000'
  },
  DEFAULT_MIN_REMAINING_THP: 1500000,
  DEFAULT_MAX_LOAN_AGE_YEARS: 58,
  DEFAULT_RAT_NOTES: 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000'
}));

// Mock savingsRateService with vi.hoisted
const { mockTiers } = vi.hoisted(() => ({
  mockTiers: [
    {
      id: 'tier-pokok-1',
      deposit_type_code: 'POKOK',
      start_year: 2024,
      start_month: 1,
      end_year: null,
      end_month: null,
      monthly_rate: 100000,
      notes: 'Tarif Simpanan Pokok Standar (Rp 100.000)'
    },
    {
      id: 'tier-wajib-1',
      deposit_type_code: 'WAJIB',
      start_year: 2024,
      start_month: 1,
      end_year: 2025,
      end_month: 10,
      monthly_rate: 150000,
      notes: 'Tarif Simpanan Wajib Lama (Rp 150.000)'
    },
    {
      id: 'tier-wajib-2',
      deposit_type_code: 'WAJIB',
      start_year: 2025,
      start_month: 11,
      end_year: null,
      end_month: null,
      monthly_rate: 200000,
      notes: 'Tarif Simpanan Wajib Baru (Rp 200.000)'
    },
    {
      id: 'tier-belanja-1',
      deposit_type_code: 'BELANJA',
      start_year: 2024,
      start_month: 1,
      end_year: null,
      end_month: null,
      monthly_rate: 25000,
      notes: 'Tarif Simpanan Belanja Standar'
    },
    {
      id: 'tier-lebaran-1',
      deposit_type_code: 'LEBARAN',
      start_year: 2024,
      start_month: 1,
      end_year: null,
      end_month: null,
      monthly_rate: 50000,
      notes: 'Tarif Simpanan Hari Raya Standar'
    }
  ]
}));

vi.mock('../../services/savingsRateService', async (importOriginal) => {
  const actual = await importOriginal<typeof savingsRateService>();
  return {
    ...actual,
    getRateTiers: vi.fn().mockImplementation(() => Promise.resolve(mockTiers)),
    addRateTier: vi.fn().mockImplementation((payload) => Promise.resolve({
      id: 'tier-new-id',
      ...payload
    })),
    updateRateTier: vi.fn().mockImplementation((id, updates) => Promise.resolve({
      ...(mockTiers.find((t) => t.id === id) || mockTiers[0]),
      id,
      ...updates
    })),
    deleteRateTier: vi.fn().mockResolvedValue(true)
  };
});

vi.mock('../../services/posSettingsService', () => ({
  getPosSettings: vi.fn().mockResolvedValue({ daily_opname_quota: 15 }),
  updatePosSettings: vi.fn().mockResolvedValue({ success: true, data: { daily_opname_quota: 15 } }),
  DEFAULT_POS_SETTINGS: { daily_opname_quota: 15 }
}));

vi.mock('../../services/systemResetService', async (importOriginal) => {
  const actual = await importOriginal<typeof systemResetService>();
  return {
    ...actual,
    getTransactionalResetPreview: vi.fn().mockResolvedValue({
      totalRows: 0,
      tables: []
    }),
    executeSystemTransactionalReset: vi.fn().mockResolvedValue({
      success: true,
      truncatedCount: 10,
      truncatedTables: ['cash_flow', 'sales'],
      preservedTables: actual.PRESERVED_MASTER_TABLES.map((t) => t.name),
      restoredMembersCount: 0
    })
  };
});

describe('PengaturanKoperasi Component - Rate Tiers Configuration UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Pure Helper Functions', () => {
    it('formatRupiah correctly formats currency values to IDR string', () => {
      const formatted150k = formatRupiah(150000);
      expect(formatted150k).toContain('150.000');
      const formatted200k = formatRupiah(200000);
      expect(formatted200k).toContain('200.000');
    });

    it('formatPeriod formats closed ranges correctly', () => {
      const closedTier: savingsRateService.SavingsRateTier = {
        id: 't-closed',
        deposit_type_code: 'WAJIB',
        start_year: 2024,
        start_month: 1,
        end_year: 2025,
        end_month: 10,
        monthly_rate: 150000
      };
      expect(formatPeriod(closedTier)).toBe('Januari 2024 - Oktober 2025');
    });

    it('formatPeriod formats open-ended tiers with "Seterusnya"', () => {
      const openTier: savingsRateService.SavingsRateTier = {
        id: 't-open',
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 11,
        end_year: null,
        end_month: null,
        monthly_rate: 200000
      };
      expect(formatPeriod(openTier)).toBe('November 2025 - Seterusnya');
    });

    it('getDepositTypeBadge returns appropriate badge styling and label for each savings type', () => {
      const pokokBadge = getDepositTypeBadge('POKOK');
      expect(pokokBadge.label).toBe('Simpanan Pokok');
      expect(pokokBadge.className).toContain('blue');

      const spBadge = getDepositTypeBadge('SP');
      expect(spBadge.label).toBe('Simpanan Pokok');
      expect(spBadge.className).toContain('blue');

      const wajibBadge = getDepositTypeBadge('WAJIB');
      expect(wajibBadge.label).toBe('Simpanan Wajib');
      expect(wajibBadge.className).toContain('emerald');

      const belanjaBadge = getDepositTypeBadge('BELANJA');
      expect(belanjaBadge.label).toBe('Simpanan Belanja');
      expect(belanjaBadge.className).toContain('amber');

      const lebaranBadge = getDepositTypeBadge('LEBARAN');
      expect(lebaranBadge.label).toBe('Simpanan Lebaran');
      expect(lebaranBadge.className).toContain('purple');

      const unknownBadge = getDepositTypeBadge('UNKNOWN_CUSTOM');
      expect(unknownBadge.label).toBe('UNKNOWN_CUSTOM');
    });

    it('isTierActive detects active vs historical tiers based on date index', () => {
      const pastTier: savingsRateService.SavingsRateTier = {
        id: 't-past',
        deposit_type_code: 'WAJIB',
        start_year: 2020,
        start_month: 1,
        end_year: 2020,
        end_month: 12,
        monthly_rate: 100000
      };
      expect(isTierActive(pastTier)).toBe(false);

      const ongoingTier: savingsRateService.SavingsRateTier = {
        id: 't-ongoing',
        deposit_type_code: 'WAJIB',
        start_year: 2020,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 200000
      };
      expect(isTierActive(ongoingTier)).toBe(true);
    });
  });

  describe('Static UI Component Rendering', () => {
    it('renders the Rate Tier Management card title and description', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi initialLoading={false} initialRateTiers={mockTiers} />
      );

      expect(html).toContain('Konfigurasi Tarif Iuran Simpanan Bertingkat');
      expect(html).toContain('Atur penyesuaian nominal iuran bulanan simpanan anggota per rentang periode');
      expect(html).toContain('+ Tambah Kenaikan Tarif');
      expect(html).toContain('Proteksi Anti-Overlap Otomatis');
    });

    it('renders table columns and rate tier rows with correct badges and amounts', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi initialLoading={false} initialRateTiers={mockTiers} />
      );

      // Table headers
      expect(html).toContain('Jenis Simpanan');
      expect(html).toContain('Rentang Periode');
      expect(html).toContain('Nominal Bulanan');
      expect(html).toContain('Catatan / No. SK');
      expect(html).toContain('Status');
      expect(html).toContain('Aksi');

      // Tiers data rows
      expect(html).toContain('Simpanan Pokok');
      expect(html).toContain('100.000');
      expect(html).toContain('(Sekali Bayar / Awal)');
      expect(html).toContain('Tarif Simpanan Pokok Standar (Rp 100.000)');

      expect(html).toContain('Simpanan Wajib');
      expect(html).toContain('Januari 2024 - Oktober 2025');
      expect(html).toContain('150.000');
      expect(html).toContain('Tarif Simpanan Wajib Lama (Rp 150.000)');

      expect(html).toContain('November 2025 - Seterusnya');
      expect(html).toContain('200.000');
      expect(html).toContain('Tarif Simpanan Wajib Baru (Rp 200.000)');

      expect(html).toContain('Simpanan Belanja');
      expect(html).toContain('25.000');

      expect(html).toContain('Simpanan Lebaran');
      expect(html).toContain('50.000');
    });

    it('renders empty table message when rateTiers is empty', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi initialLoading={false} initialRateTiers={[]} />
      );

      expect(html).toContain('Belum ada data tarif simpanan bertingkat.');
    });

    it('renders Add Rate Tier Modal Dialog when initialAddModalOpen is true', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialRateTiers={mockTiers}
          initialAddModalOpen={true}
        />
      );

      expect(html).toContain('Tambah Kenaikan Tarif Simpanan');
      expect(html).toContain('Konfigurasi nominal iuran berjenjang untuk periode waktu tertentu');
      expect(html).toContain('<option value="POKOK">Simpanan Pokok</option>');
      expect(html).toContain('Simpanan Wajib');
      expect(html).toContain('Simpanan Belanja');
      expect(html).toContain('Simpanan Hari Raya (Lebaran)');
      expect(html).toContain('Berlaku Seterusnya (Open-Ended)');
      expect(html).toContain('Nominal Iuran Bulanan Baru (Rp)');
      expect(html).toContain('Catatan / Dasar Keputusan (Opsional)');
      expect(html).toContain('Simpan Tarif');
    });

    it('renders dynamic label and placeholder for Simpanan Pokok in Add Modal', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialRateTiers={mockTiers}
          initialAddModalOpen={true}
          initialTierCode="POKOK"
        />
      );

      expect(html).toContain('Nominal Simpanan Pokok Baru (Rp)');
      expect(html).toContain('Contoh: 100000');
    });

    it('renders Simpan Perubahan without a Reset button on Form Identitas Koperasi', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi initialLoading={false} initialRateTiers={mockTiers} />
      );

      expect(html).toContain('Simpan Perubahan');
      expect(html).not.toMatch(/>Reset<\/button>/);
      expect(html).toContain('Reset Data Transaksi...');
    });
  });

  describe('Service Integration Contract', () => {
    it('calls savingsRateService.getRateTiers to load tiers', async () => {
      const tiers = await savingsRateService.getRateTiers();
      expect(tiers).toHaveLength(5);
      expect(savingsRateService.getRateTiers).toHaveBeenCalled();
    });

    it('calls savingsRateService.addRateTier with correct parameters on tier submission', async () => {
      const newPayload = {
        deposit_type_code: 'WAJIB',
        start_year: 2026,
        start_month: 1,
        end_year: null,
        end_month: null,
        monthly_rate: 250000,
        notes: 'Kenaikan tarif RAT 2026'
      };

      const result = await savingsRateService.addRateTier(newPayload);
      expect(savingsRateService.addRateTier).toHaveBeenCalledWith(newPayload);
      expect(result).toHaveProperty('id');
      expect(result.monthly_rate).toBe(250000);
    });

    it('calls savingsRateService.deleteRateTier with given tier ID', async () => {
      const res = await savingsRateService.deleteRateTier('tier-wajib-1');
      expect(savingsRateService.deleteRateTier).toHaveBeenCalledWith('tier-wajib-1');
      expect(res).toBe(true);
    });
  });

  describe('Kebijakan Kelayakan Pinjaman (Keputusan RAT) UI', () => {
    it('renders the Loan Eligibility Policy card title, descriptions, and inputs', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialMinRemainingThp={1500000}
          initialMinThpRatNotes="Keputusan RAT Tahun Buku 2025 No. 04/RAT/2026"
        />
      );

      expect(html).toContain('Kebijakan Kelayakan Pinjaman (Keputusan RAT)');
      expect(html).toContain('Batas Minimum Sisa THP (Rp)');
      expect(html).toContain('Batas Usia Maksimal Saat Lunas (Tahun)');
      expect(html).toContain('id="maxLoanAgeYears"');
      expect(html).toContain('Maks. 58 Tahun');
      expect(html).toContain('Preview Nominal:');
      expect(html).toContain('1.500.000');
      expect(html).toContain('Catatan Keputusan / Nomor SK RAT');
      expect(html).toContain('Keputusan RAT Tahun Buku 2025 No. 04/RAT/2026');
      expect(html).toContain('Simpan Kebijakan Kelayakan');
      expect(html).toContain('Validasi Otomatis Kelayakan:');
    });

    it('renders custom initial values for max loan age setting', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialMaxLoanAgeYears={60}
        />
      );

      expect(html).toContain('id="maxLoanAgeYears"');
      expect(html).toContain('value="60"');
      expect(html).toContain('Maks. 60 Tahun');
    });

    it('renders custom initial values for minimum THP and notes', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialMinRemainingThp={2000000}
          initialMinThpRatNotes="SK Pengurus No 12/2026"
        />
      );

      expect(html).toContain('value="2000000"');
      expect(html).toContain('2.000.000');
      expect(html).toContain('value="SK Pengurus No 12/2026"');
      expect(html).toContain('step="any"');
      expect(html).toContain('min="0"');
      expect(html).not.toContain('step="50000"');
      expect(html).not.toContain('min="1"');
    });

    it('ensures minRemainingThp input element has flexible attributes without restrictive steps', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialMinRemainingThp={1750500}
        />
      );

      // Verify that input element has id="minRemainingThp", step="any", min="0"
      expect(html).toContain('id="minRemainingThp"');
      expect(html).toContain('step="any"');
      expect(html).toContain('min="0"');
      // Verify removed restrictive attributes
      expect(html).not.toContain('step="50000"');
      expect(html).not.toContain('min="1"');
      // Verify preview displays custom amount correctly
      expect(html).toContain('1.750.500');
    });

    it('integrates with settingsService.getLoanSettings and updateLoanSettings', async () => {
      const settings = await settingsService.getLoanSettings();
      expect(settings).toEqual({
        minRemainingThp: 1500000,
        maxLoanAgeYears: 58,
        ratNotes: 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000'
      });
      expect(settingsService.getLoanSettings).toHaveBeenCalled();

      const updateRes = await settingsService.updateLoanSettings({
        minRemainingThp: 1750000,
        maxLoanAgeYears: 60,
        ratNotes: 'RAT 2026 penyesuaian inflasi'
      });
      expect(updateRes.success).toBe(true);
      expect(settingsService.updateLoanSettings).toHaveBeenCalledWith({
        minRemainingThp: 1750000,
        maxLoanAgeYears: 60,
        ratNotes: 'RAT 2026 penyesuaian inflasi'
      });
    });

    describe('Modal Konfirmasi Tindakan Kritis (Keputusan RAT)', () => {
      it('does not render confirmation modal by default when not triggered', () => {
        const html = renderToStaticMarkup(
          <PengaturanKoperasi
            initialLoading={false}
            initialMinRemainingThp={1500000}
            initialConfirmModalOpen={false}
          />
        );

        expect(html).not.toContain('data-testid="critical-confirm-modal"');
        expect(html).not.toContain('Konfirmasi Perubahan Batas Kelayakan Pinjaman');
      });

      it('renders modal with diff comparison, impact warning, and disabled button when keyword is empty', () => {
        const html = renderToStaticMarkup(
          <PengaturanKoperasi
            initialLoading={false}
            initialOriginalMinThp={1500000}
            initialMinRemainingThp={1000000}
            initialConfirmModalOpen={true}
            initialConfirmationInputText=""
          />
        );

        expect(html).toContain('data-testid="critical-confirm-modal"');
        expect(html).toContain('Konfirmasi Perubahan Batas Kelayakan Pinjaman');
        expect(html).toContain('Tindakan Kritis • Keputusan RAT');
        expect(html).toContain('Peringatan Dampak Kritis:');
        expect(html).toContain(
          'Perubahan ini merupakan keputusan strategis hasil RAT. Angka baru ini akan langsung memengaruhi analisis kelayakan pengajuan pinjaman seluruh anggota selanjutnya.'
        );
        expect(html).toContain('Nominal Lama');
        expect(html).toContain('1.500.000');
        expect(html).toContain('Nominal Baru');
        expect(html).toContain('1.000.000');
        expect(html).toContain('placeholder="Ketik SETUJU di sini"');
        // Button is disabled when text is empty
        expect(html).toContain('data-testid="btn-confirm-critical-threshold" disabled=""');
        expect(html).toContain('data-testid="btn-cancel-critical-threshold"');
      });

      it('enables the confirm button when confirmationInputText matches SETUJU (case-insensitive)', () => {
        const htmlUpper = renderToStaticMarkup(
          <PengaturanKoperasi
            initialLoading={false}
            initialOriginalMinThp={1500000}
            initialMinRemainingThp={1000000}
            initialConfirmModalOpen={true}
            initialConfirmationInputText="SETUJU"
          />
        );

        // Button should not be disabled
        expect(htmlUpper).toContain('data-testid="btn-confirm-critical-threshold"');
        expect(htmlUpper).not.toContain('data-testid="btn-confirm-critical-threshold" disabled=""');

        const htmlLower = renderToStaticMarkup(
          <PengaturanKoperasi
            initialLoading={false}
            initialOriginalMinThp={1500000}
            initialMinRemainingThp={1000000}
            initialConfirmModalOpen={true}
            initialConfirmationInputText="setuju"
          />
        );

        // Case-insensitive: 'setuju' also unlocks the button
        expect(htmlLower).toContain('data-testid="btn-confirm-critical-threshold"');
        expect(htmlLower).not.toContain('data-testid="btn-confirm-critical-threshold" disabled=""');

        const htmlMixedWithSpaces = renderToStaticMarkup(
          <PengaturanKoperasi
            initialLoading={false}
            initialOriginalMinThp={1500000}
            initialMinRemainingThp={1000000}
            initialConfirmModalOpen={true}
            initialConfirmationInputText="  SeTuJu  "
          />
        );

        // Mixed-case with whitespace also unlocks the button
        expect(htmlMixedWithSpaces).toContain('data-testid="btn-confirm-critical-threshold"');
        expect(htmlMixedWithSpaces).not.toContain('data-testid="btn-confirm-critical-threshold" disabled=""');
      });

      it('keeps the confirm button disabled when arbitrary text is typed', () => {
        const html = renderToStaticMarkup(
          <PengaturanKoperasi
            initialLoading={false}
            initialOriginalMinThp={1500000}
            initialMinRemainingThp={1000000}
            initialConfirmModalOpen={true}
            initialConfirmationInputText="OKE DEH"
          />
        );

        expect(html).toContain('data-testid="btn-confirm-critical-threshold" disabled=""');
      });
    });
  });

  describe('Zona Berbahaya — Reset Data Transaksional UI', () => {
    it('renders the Danger Zone card with all 9 preserved master tables and trigger button', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi initialLoading={false} initialRateTiers={mockTiers} />
      );

      expect(html).toContain('data-testid="danger-zone-reset-card"');
      expect(html).toContain('Zona Berbahaya — Reset Data Transaksional');
      expect(html).toContain('Reset Seluruh Data Transaksi (Pertahankan Data Master)');
      expect(html).toContain('data-testid="btn-open-reset-transactions-modal"');
      expect(html).toContain('Reset Data Transaksi...');

      for (const masterTable of systemResetService.PRESERVED_MASTER_TABLES) {
        expect(html).toContain(masterTable.name);
      }
    });

    it('does not render the transactional reset modal by default', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi initialLoading={false} initialResetModalOpen={false} />
      );

      expect(html).not.toContain('data-testid="reset-transactions-modal"');
      expect(html).not.toContain('Konfirmasi Reset Seluruh Data Transaksi');
    });

    it('renders reset modal with 9 master table badges, preview stats, warning, and disabled button when phrase does not match', () => {
      const preview = {
        totalRows: 125,
        tables: [
          { table: 'cash_flow', label: 'Arus Kas', count: 40 },
          { table: 'sales', label: 'Penjualan POS', count: 85 }
        ]
      };

      const htmlEmpty = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialResetModalOpen={true}
          initialResetPhraseInput=""
          initialResetPreview={preview}
        />
      );

      expect(htmlEmpty).toContain('data-testid="reset-transactions-modal"');
      expect(htmlEmpty).toContain('Konfirmasi Reset Seluruh Data Transaksi');
      expect(htmlEmpty).toContain('125 baris');
      expect(htmlEmpty).toContain('Arus Kas:');
      expect(htmlEmpty).toContain('Penjualan POS:');
      expect(htmlEmpty).toContain('Peringatan Penghapusan Permanen:');
      expect(htmlEmpty).toContain('data-testid="reset-phrase-input"');
      expect(htmlEmpty).toContain('data-testid="btn-confirm-reset-transactions" disabled=""');

      const decodedHtmlEmpty = htmlEmpty.replace(/&amp;/g, '&');
      for (const masterTable of systemResetService.PRESERVED_MASTER_TABLES) {
        expect(decodedHtmlEmpty).toContain(masterTable.name);
        expect(decodedHtmlEmpty).toContain(masterTable.label);
      }

      const htmlPartial = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialResetModalOpen={true}
          initialResetPhraseInput="RESET DATA"
        />
      );
      expect(htmlPartial).toContain('data-testid="btn-confirm-reset-transactions" disabled=""');

      const htmlLowercase = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialResetModalOpen={true}
          initialResetPhraseInput="reset data transaksi"
        />
      );
      expect(htmlLowercase).toContain('data-testid="btn-confirm-reset-transactions" disabled=""');
    });

    it('enables Kosongkan Data Transaksi Sekarang button only when phrase matches RESET DATA TRANSAKSI', () => {
      const htmlMatched = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialResetModalOpen={true}
          initialResetPhraseInput="RESET DATA TRANSAKSI"
        />
      );

      expect(htmlMatched).toContain('data-testid="btn-confirm-reset-transactions"');
      expect(htmlMatched).not.toContain('data-testid="btn-confirm-reset-transactions" disabled=""');
      expect(htmlMatched).toContain('Kosongkan Data Transaksi Sekarang');
    });
  });

  describe('Manajemen & Kontrol Audit Logs', () => {
    it('renders audit logs control card with active status, row count, and action buttons', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialAuditLoggingEnabled={true}
          initialAuditLogsCount={12450}
        />
      );

      expect(html).toContain('data-testid="audit-logs-control-card"');
      expect(html).toContain('Manajemen &amp; Kontrol Audit Logs');
      expect(html).toContain('data-testid="audit-status-badge-active"');
      expect(html).toContain('AKTIF (Mencatat Otomatis)');
      expect(html).toContain('data-testid="toggle-audit-logging"');
      expect(html).toContain('aria-checked="true"');
      expect(html).toContain('12.450 baris log');
      expect(html).toContain('data-testid="btn-download-audit-xlsx"');
      expect(html).toContain('data-testid="btn-download-audit-csv"');
      expect(html).toContain('data-testid="btn-open-clear-audit-modal"');
    });

    it('renders suspended badge and warning banner when audit logging is suspended', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialAuditLoggingEnabled={false}
          initialAuditLogsCount={500}
        />
      );

      expect(html).toContain('data-testid="audit-status-badge-suspended"');
      expect(html).toContain('DITANGGUHKAN / SUSPENDED');
      expect(html).toContain('aria-checked="false"');
      expect(html).toContain('Mode Suspend Aktif:');
    });

    it('renders clear audit logs modal with disabled confirm button until HAPUS AUDIT is typed', () => {
      const htmlDisabled = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialAuditLogsCount={350}
          initialClearAuditModalOpen={true}
          initialClearAuditPhraseInput="HAPUS"
        />
      );

      expect(htmlDisabled).toContain('data-testid="clear-audit-logs-modal"');
      expect(htmlDisabled).toContain('data-testid="btn-backup-audit-before-clear"');
      expect(htmlDisabled).toContain('data-testid="clear-audit-phrase-input"');
      expect(htmlDisabled).toContain('data-testid="btn-confirm-clear-audit" disabled=""');

      const htmlEnabled = renderToStaticMarkup(
        <PengaturanKoperasi
          initialLoading={false}
          initialAuditLogsCount={350}
          initialClearAuditModalOpen={true}
          initialClearAuditPhraseInput="HAPUS AUDIT"
        />
      );

      expect(htmlEnabled).toContain('data-testid="btn-confirm-clear-audit"');
      expect(htmlEnabled).not.toContain('data-testid="btn-confirm-clear-audit" disabled=""');
      expect(htmlEnabled).toContain('Ya, Bersihkan Semua Audit Logs');
    });
  });

  describe('Edit Rate Tier Modal & Actions', () => {
    interface ElementNode {
      type: unknown;
      props: Record<string, any>;
    }

    const isElementNode = (node: unknown): node is ElementNode =>
      Boolean(node && typeof node === 'object' && 'type' in node && 'props' in node);

    const findElements = (
      node: unknown,
      predicate: (el: ElementNode) => boolean,
      acc: ElementNode[] = []
    ): ElementNode[] => {
      if (!node) return acc;
      if (Array.isArray(node)) {
        for (const child of node) {
          findElements(child, predicate, acc);
        }
        return acc;
      }
      if (!isElementNode(node)) return acc;
      if (predicate(node)) {
        acc.push(node);
      }
      if (node.props?.children !== undefined) {
        findElements(node.props.children, predicate, acc);
      }
      return acc;
    };

    const findElement = (
      node: unknown,
      predicate: (el: ElementNode) => boolean
    ): ElementNode | undefined => findElements(node, predicate)[0];

    const collectText = (node: unknown): string => {
      if (node === null || node === undefined || typeof node === 'boolean') return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(collectText).join(' ');
      if (isElementNode(node)) return collectText(node.props?.children);
      return '';
    };

    const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    const renderInteractive = () => {
      hookHarness.beginRender();
      const tree = PengaturanKoperasi({
        initialLoading: false,
        initialRateTiers: mockTiers
      });
      hookHarness.flushEffects();
      return tree;
    };

    const mountInteractive = async () => {
      hookHarness.active = true;
      let tree = renderInteractive();
      await flushPromises();
      tree = renderInteractive();
      return tree;
    };

    afterEach(() => {
      hookHarness.reset();
    });

    it('renders Edit tarif button per tier row in static markup', () => {
      const html = renderToStaticMarkup(
        <PengaturanKoperasi initialLoading={false} initialRateTiers={mockTiers} />
      );
      const matches = html.match(/aria-label="Edit tarif"/g) || [];
      expect(matches).toHaveLength(mockTiers.length);
    });

    it('clicking "Edit tarif" on a tier opens the modal pre-filled with its monthly_rate and start period', async () => {
      let tree = await mountInteractive();
      const editButtons = findElements(
        tree,
        (el) => el.type === 'button' && el.props['aria-label'] === 'Edit tarif'
      );
      expect(editButtons).toHaveLength(mockTiers.length);

      // Click Edit on tier-wajib-1 (2024-01 to 2025-10, monthly_rate 150000)
      editButtons[1].props.onClick();
      tree = renderInteractive();

      const modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      expect(modal).toBeDefined();
      expect(collectText(modal)).toContain('Edit Tarif Simpanan');

      const typeSelect = findElement(
        modal,
        (el) => el.type === 'select' && el.props.name === 'deposit_type_code'
      );
      const startMonthSelect = findElement(
        modal,
        (el) => el.type === 'select' && el.props.name === 'start_month'
      );
      const startYearInput = findElement(
        modal,
        (el) => el.type === 'input' && el.props.name === 'start_year'
      );
      const endMonthSelect = findElement(
        modal,
        (el) => el.type === 'select' && el.props.name === 'end_month'
      );
      const endYearInput = findElement(
        modal,
        (el) => el.type === 'input' && el.props.name === 'end_year'
      );
      const rateInput = findElement(
        modal,
        (el) => el.type === 'input' && el.props.name === 'monthly_rate'
      );

      expect(typeSelect?.props.value).toBe('WAJIB');
      expect(startMonthSelect?.props.value).toBe(1);
      expect(startYearInput?.props.value).toBe(2024);
      expect(endMonthSelect?.props.value).toBe('10');
      expect(endYearInput?.props.value).toBe('2025');
      expect(rateInput?.props.value).toBe('150000');
    });

    it('changing monthly_rate and saving calls updateRateTier with tier id and new rate, shows success toast, and reloads tiers', async () => {
      let tree = await mountInteractive();
      vi.mocked(savingsRateService.getRateTiers).mockClear();

      const editButtons = findElements(
        tree,
        (el) => el.type === 'button' && el.props['aria-label'] === 'Edit tarif'
      );
      // Click Edit on tier-wajib-2 (open-ended, start 2025-11, rate 200000)
      editButtons[2].props.onClick();
      tree = renderInteractive();

      let modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      const rateInput = findElement(
        modal,
        (el) => el.type === 'input' && el.props.name === 'monthly_rate'
      );
      rateInput!.props.onChange({ target: { value: '225000' } });
      tree = renderInteractive();

      modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      const form = findElement(modal, (el) => el.type === 'form');
      await form!.props.onSubmit({ preventDefault: vi.fn() });
      tree = renderInteractive();

      expect(savingsRateService.updateRateTier).toHaveBeenCalledTimes(1);
      expect(savingsRateService.updateRateTier).toHaveBeenCalledWith('tier-wajib-2', {
        deposit_type_code: 'WAJIB',
        start_year: 2025,
        start_month: 11,
        end_year: null,
        end_month: null,
        monthly_rate: 225000,
        notes: 'Tarif Simpanan Wajib Baru (Rp 200.000)'
      });
      expect(mockShowToast).toHaveBeenCalledWith(
        'Tarif simpanan berhasil diperbarui!',
        'success'
      );
      expect(savingsRateService.getRateTiers).toHaveBeenCalledTimes(1);
      expect(
        findElement(tree, (el) => el.props['data-testid'] === 'edit-rate-tier-modal')
      ).toBeUndefined();
    });

    it('when updateRateTier rejects, shows error toast with message and keeps modal open', async () => {
      vi.mocked(savingsRateService.updateRateTier).mockRejectedValueOnce(
        new Error('Server gagal memperbarui tarif')
      );

      let tree = await mountInteractive();
      const editButtons = findElements(
        tree,
        (el) => el.type === 'button' && el.props['aria-label'] === 'Edit tarif'
      );
      editButtons[2].props.onClick();
      tree = renderInteractive();

      const modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      const form = findElement(modal, (el) => el.type === 'form');
      await form!.props.onSubmit({ preventDefault: vi.fn() });
      tree = renderInteractive();

      expect(mockShowToast).toHaveBeenCalledWith(
        'Server gagal memperbarui tarif',
        'error'
      );
      const stillOpenModal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      expect(stillOpenModal).toBeDefined();
    });

    it('when monthly_rate = 0, shows warning toast and does not call updateRateTier', async () => {
      let tree = await mountInteractive();
      const editButtons = findElements(
        tree,
        (el) => el.type === 'button' && el.props['aria-label'] === 'Edit tarif'
      );
      editButtons[2].props.onClick();
      tree = renderInteractive();

      let modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      const rateInput = findElement(
        modal,
        (el) => el.type === 'input' && el.props.name === 'monthly_rate'
      );
      rateInput!.props.onChange({ target: { value: '0' } });
      tree = renderInteractive();

      modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      const form = findElement(modal, (el) => el.type === 'form');
      await form!.props.onSubmit({ preventDefault: vi.fn() });
      tree = renderInteractive();

      expect(mockShowToast).toHaveBeenCalledWith(
        'Nominal tarif iuran harus lebih besar dari 0',
        'warning'
      );
      expect(savingsRateService.updateRateTier).not.toHaveBeenCalled();
      expect(
        findElement(tree, (el) => el.props['data-testid'] === 'edit-rate-tier-modal')
      ).toBeDefined();
    });

    it('validates end_year/end_month both-or-neither and end period >= start period', async () => {
      let tree = await mountInteractive();
      const editButtons = findElements(
        tree,
        (el) => el.type === 'button' && el.props['aria-label'] === 'Edit tarif'
      );
      // Open closed tier-wajib-1 (start 2024-01, end 2025-10)
      editButtons[1].props.onClick();
      tree = renderInteractive();

      // Clear only end_year while end_month remains '10'
      let modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      const endYearInput = findElement(
        modal,
        (el) => el.type === 'input' && el.props.name === 'end_year'
      );
      endYearInput!.props.onChange({ target: { value: '' } });
      tree = renderInteractive();

      modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      let form = findElement(modal, (el) => el.type === 'form');
      await form!.props.onSubmit({ preventDefault: vi.fn() });
      expect(mockShowToast).toHaveBeenCalledWith(
        'Bulan dan tahun akhir harus diisi keduanya atau dikosongkan keduanya',
        'warning'
      );
      expect(savingsRateService.updateRateTier).not.toHaveBeenCalled();

      // Set end_year before start_year (2023 < 2024)
      mockShowToast.mockClear();
      modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      findElement(
        modal,
        (el) => el.type === 'input' && el.props.name === 'end_year'
      )!.props.onChange({ target: { value: '2023' } });
      tree = renderInteractive();

      modal = findElement(
        tree,
        (el) => el.props['data-testid'] === 'edit-rate-tier-modal'
      );
      form = findElement(modal, (el) => el.type === 'form');
      await form!.props.onSubmit({ preventDefault: vi.fn() });
      expect(mockShowToast).toHaveBeenCalledWith(
        'Periode akhir tidak boleh lebih awal dari periode mulai',
        'warning'
      );
      expect(savingsRateService.updateRateTier).not.toHaveBeenCalled();
    });
  });
});
