import { ApiError, apiFetch } from '../lib/apiClient';
import { DEFAULT_MAX_LOAN_AGE_YEARS } from '../utils/loanEligibility';

export { DEFAULT_MAX_LOAN_AGE_YEARS };

export interface KoperasiProfile {
  id?: number;
  nama_koperasi: string;
  alamat: string;
  telepon: string;
  terminal_name: string;
  footer_notes: string;
  logo_url?: string | null;
  min_remaining_thp?: number;
  max_loan_age_years?: number;
  min_thp_rat_notes?: string;
  audit_logging_enabled?: boolean;
  app_short_name?: string;
  app_full_name?: string;
  app_subtitle?: string;
  app_version_text?: string;
  app_logo_url?: string | null;
  updated_at?: string;
}

export const DEFAULT_MIN_REMAINING_THP = 1500000;
export const DEFAULT_RAT_NOTES = 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000';

export interface LoanSettings {
  minRemainingThp: number;
  maxLoanAgeYears?: number;
  ratNotes?: string;
}

function normalizeMaxLoanAge(
  raw: unknown,
  fallback: number = DEFAULT_MAX_LOAN_AGE_YEARS
): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!isNaN(num) && num >= 18 && num <= 100) {
    return Math.round(num);
  }
  return fallback;
}

export const DEFAULT_KOPERASI_PROFILE: KoperasiProfile = {
  id: 1,
  nama_koperasi: 'KOPERASI PRIMKOPPOL',
  alamat: 'Jl. Jaksa Agung Suprapto No. 10, Ngawi',
  telepon: '(0354)7654321',
  terminal_name: 'POS Terminal #01',
  footer_notes: 'Barang yang sudah dibeli tidak dapat ditukar/dikembalikan',
  logo_url: null,
  min_remaining_thp: DEFAULT_MIN_REMAINING_THP,
  max_loan_age_years: DEFAULT_MAX_LOAN_AGE_YEARS,
  min_thp_rat_notes: DEFAULT_RAT_NOTES,
  audit_logging_enabled: true,
  app_short_name: 'SISKOP',
  app_full_name: 'Sistem Informasi Manajemen Koperasi',
  app_subtitle: 'Koperasi Digital Mandiri',
  app_version_text: 'SISKOP v1.0.0',
  app_logo_url: null,
};

export const KOPERASI_PROFILE_STORAGE_KEY = 'simkop_koperasi_profile';

// In-memory cache for fast access across POS & components
let cachedProfile: KoperasiProfile | null = null;

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch (err) {
    console.warn('Storage not accessible:', err);
  }
  return null;
}

export function getStoredLocalProfile(): KoperasiProfile | null {
  try {
    const storage = getStorage();
    if (storage) {
      const stored = storage.getItem(KOPERASI_PROFILE_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as KoperasiProfile;
        const rawMin = Number(parsed.min_remaining_thp);
        return {
          ...parsed,
          logo_url: parsed.logo_url ?? null,
          min_remaining_thp: !isNaN(rawMin) && rawMin > 0 ? rawMin : DEFAULT_MIN_REMAINING_THP,
          max_loan_age_years: normalizeMaxLoanAge(parsed.max_loan_age_years),
          min_thp_rat_notes: parsed.min_thp_rat_notes ?? DEFAULT_RAT_NOTES,
          audit_logging_enabled:
            parsed.audit_logging_enabled !== undefined && parsed.audit_logging_enabled !== null
              ? Boolean(parsed.audit_logging_enabled)
              : true,
          app_short_name: parsed.app_short_name || DEFAULT_KOPERASI_PROFILE.app_short_name,
          app_full_name: parsed.app_full_name || DEFAULT_KOPERASI_PROFILE.app_full_name,
          app_subtitle: parsed.app_subtitle || DEFAULT_KOPERASI_PROFILE.app_subtitle,
          app_version_text: parsed.app_version_text || DEFAULT_KOPERASI_PROFILE.app_version_text,
          app_logo_url: parsed.app_logo_url ?? null,
        };
      }
    }
  } catch (err) {
    console.warn('Gagal membaca profile dari localStorage:', err);
  }
  return null;
}

export function saveStoredLocalProfile(profile: KoperasiProfile): void {
  try {
    const storage = getStorage();
    if (storage) {
      storage.setItem(KOPERASI_PROFILE_STORAGE_KEY, JSON.stringify(profile));
    }
  } catch (err) {
    console.warn('Gagal menyimpan profile ke localStorage:', err);
  }
}

function normalizeServerSettings(
  data: Record<string, any>,
  fallback: KoperasiProfile = DEFAULT_KOPERASI_PROFILE
): KoperasiProfile {
  const rawMin = Number(data.min_remaining_thp);
  return {
    id: Number(data.id ?? 1),
    nama_koperasi: data.nama_koperasi || fallback.nama_koperasi,
    alamat: data.alamat || fallback.alamat,
    telepon: data.telepon ?? fallback.telepon,
    terminal_name: data.terminal_name ?? fallback.terminal_name,
    footer_notes:
      data.footer_notes !== undefined && data.footer_notes !== null
        ? String(data.footer_notes)
        : fallback.footer_notes,
    logo_url: data.logo_url !== undefined ? data.logo_url : fallback.logo_url,
    min_remaining_thp: !isNaN(rawMin) && rawMin > 0 ? rawMin : (fallback.min_remaining_thp ?? DEFAULT_MIN_REMAINING_THP),
    max_loan_age_years: normalizeMaxLoanAge(
      data.max_loan_age_years,
      fallback.max_loan_age_years ?? DEFAULT_MAX_LOAN_AGE_YEARS
    ),
    min_thp_rat_notes:
      data.min_thp_rat_notes !== undefined && data.min_thp_rat_notes !== null
        ? String(data.min_thp_rat_notes)
        : (fallback.min_thp_rat_notes ?? DEFAULT_RAT_NOTES),
    audit_logging_enabled:
      data.audit_logging_enabled !== undefined && data.audit_logging_enabled !== null
        ? Number(data.audit_logging_enabled) !== 0
        : (fallback.audit_logging_enabled ?? true),
    app_short_name:
      typeof data.app_short_name === 'string' && data.app_short_name.trim()
        ? data.app_short_name.trim()
        : (fallback.app_short_name ?? DEFAULT_KOPERASI_PROFILE.app_short_name),
    app_full_name:
      typeof data.app_full_name === 'string' && data.app_full_name.trim()
        ? data.app_full_name.trim()
        : (fallback.app_full_name ?? DEFAULT_KOPERASI_PROFILE.app_full_name),
    app_subtitle:
      typeof data.app_subtitle === 'string' && data.app_subtitle.trim()
        ? data.app_subtitle.trim()
        : (fallback.app_subtitle ?? DEFAULT_KOPERASI_PROFILE.app_subtitle),
    app_version_text:
      typeof data.app_version_text === 'string' && data.app_version_text.trim()
        ? data.app_version_text.trim()
        : (fallback.app_version_text ?? DEFAULT_KOPERASI_PROFILE.app_version_text),
    app_logo_url: data.app_logo_url !== undefined ? data.app_logo_url : fallback.app_logo_url,
    updated_at: data.updated_at,
  };
}

/**
 * Mengambil profil & pengaturan koperasi dari `GET /api/settings` (Cloudflare D1)
 * dengan fallback aman ke localStorage dan nilai default.
 */
export async function getKoperasiProfile(forceRefresh: boolean = false): Promise<KoperasiProfile> {
  if (!forceRefresh && cachedProfile) {
    return cachedProfile;
  }

  try {
    const res = await apiFetch<{ settings?: Record<string, any> }>('/api/settings', {
      method: 'GET',
    });

    if (res?.settings) {
      cachedProfile = normalizeServerSettings(res.settings);
      saveStoredLocalProfile(cachedProfile);
      return cachedProfile;
    }

    const local = getStoredLocalProfile();
    cachedProfile = local || cachedProfile || DEFAULT_KOPERASI_PROFILE;
    return cachedProfile;
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401)) {
      console.warn('Gagal mengambil /api/settings, menggunakan fallback localStorage/default:', err);
    }
    const local = getStoredLocalProfile();
    cachedProfile = local || cachedProfile || DEFAULT_KOPERASI_PROFILE;
    return cachedProfile;
  }
}

export interface UpdateKoperasiProfileResult {
  success: boolean;
  data?: KoperasiProfile;
  error?: string;
  isLocalFallback?: boolean;
  message?: string;
}

/**
 * Memperbarui profil & pengaturan koperasi melalui `PUT /api/settings` (Cloudflare D1).
 */
export async function updateKoperasiProfile(
  payload: Partial<KoperasiProfile>
): Promise<UpdateKoperasiProfileResult> {
  const normalizedData: KoperasiProfile = {
    id: 1,
    nama_koperasi:
      payload.nama_koperasi !== undefined
        ? payload.nama_koperasi.trim()
        : (cachedProfile?.nama_koperasi ?? DEFAULT_KOPERASI_PROFILE.nama_koperasi),
    alamat:
      payload.alamat !== undefined
        ? payload.alamat.trim()
        : (cachedProfile?.alamat ?? DEFAULT_KOPERASI_PROFILE.alamat),
    telepon:
      payload.telepon !== undefined
        ? payload.telepon.trim()
        : (cachedProfile?.telepon ?? DEFAULT_KOPERASI_PROFILE.telepon),
    terminal_name:
      payload.terminal_name !== undefined
        ? payload.terminal_name.trim()
        : (cachedProfile?.terminal_name ?? DEFAULT_KOPERASI_PROFILE.terminal_name),
    footer_notes:
      payload.footer_notes !== undefined
        ? payload.footer_notes.trim()
        : (cachedProfile?.footer_notes ?? DEFAULT_KOPERASI_PROFILE.footer_notes),
    logo_url:
      payload.logo_url !== undefined
        ? payload.logo_url
        : (cachedProfile?.logo_url ?? DEFAULT_KOPERASI_PROFILE.logo_url),
    min_remaining_thp:
      payload.min_remaining_thp !== undefined
        ? Number(payload.min_remaining_thp) > 0
          ? Number(payload.min_remaining_thp)
          : DEFAULT_MIN_REMAINING_THP
        : (cachedProfile?.min_remaining_thp ?? DEFAULT_MIN_REMAINING_THP),
    max_loan_age_years:
      payload.max_loan_age_years !== undefined
        ? normalizeMaxLoanAge(payload.max_loan_age_years)
        : normalizeMaxLoanAge(cachedProfile?.max_loan_age_years),
    min_thp_rat_notes:
      payload.min_thp_rat_notes !== undefined
        ? payload.min_thp_rat_notes.trim()
        : (cachedProfile?.min_thp_rat_notes ?? DEFAULT_RAT_NOTES),
    audit_logging_enabled:
      payload.audit_logging_enabled !== undefined
        ? Boolean(payload.audit_logging_enabled)
        : (cachedProfile?.audit_logging_enabled ?? true),
    app_short_name:
      payload.app_short_name !== undefined
        ? payload.app_short_name.trim() || DEFAULT_KOPERASI_PROFILE.app_short_name
        : (cachedProfile?.app_short_name ?? DEFAULT_KOPERASI_PROFILE.app_short_name),
    app_full_name:
      payload.app_full_name !== undefined
        ? payload.app_full_name.trim() || DEFAULT_KOPERASI_PROFILE.app_full_name
        : (cachedProfile?.app_full_name ?? DEFAULT_KOPERASI_PROFILE.app_full_name),
    app_subtitle:
      payload.app_subtitle !== undefined
        ? payload.app_subtitle.trim() || DEFAULT_KOPERASI_PROFILE.app_subtitle
        : (cachedProfile?.app_subtitle ?? DEFAULT_KOPERASI_PROFILE.app_subtitle),
    app_version_text:
      payload.app_version_text !== undefined
        ? payload.app_version_text.trim() || DEFAULT_KOPERASI_PROFILE.app_version_text
        : (cachedProfile?.app_version_text ?? DEFAULT_KOPERASI_PROFILE.app_version_text),
    app_logo_url:
      payload.app_logo_url !== undefined
        ? (typeof payload.app_logo_url === 'string' ? payload.app_logo_url.trim() || null : payload.app_logo_url)
        : (cachedProfile?.app_logo_url ?? DEFAULT_KOPERASI_PROFILE.app_logo_url),
    updated_at: new Date().toISOString(),
  };

  saveStoredLocalProfile(normalizedData);
  cachedProfile = normalizedData;

  try {
    const res = await apiFetch<{ success?: boolean; settings?: Record<string, any> }>(
      '/api/settings',
      {
        method: 'PUT',
        body: JSON.stringify({
          nama_koperasi: normalizedData.nama_koperasi,
          alamat: normalizedData.alamat,
          telepon: normalizedData.telepon,
          terminal_name: normalizedData.terminal_name,
          footer_notes: normalizedData.footer_notes,
          logo_url: normalizedData.logo_url,
          min_remaining_thp: normalizedData.min_remaining_thp,
          max_loan_age_years: normalizedData.max_loan_age_years,
          min_thp_rat_notes: normalizedData.min_thp_rat_notes,
          audit_logging_enabled: normalizedData.audit_logging_enabled ? 1 : 0,
          app_short_name: normalizedData.app_short_name,
          app_full_name: normalizedData.app_full_name,
          app_subtitle: normalizedData.app_subtitle,
          app_version_text: normalizedData.app_version_text,
          app_logo_url: normalizedData.app_logo_url,
        }),
      }
    );

    const updatedData = res?.settings
      ? normalizeServerSettings(res.settings, normalizedData)
      : normalizedData;

    saveStoredLocalProfile(updatedData);
    cachedProfile = updatedData;

    return {
      success: true,
      data: updatedData,
      isLocalFallback: false,
      message: 'Profil koperasi berhasil diperbarui ke database Cloudflare D1.',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal menyimpan profil koperasi ke server.',
    };
  }
}

export async function getLoanSettings(forceRefresh: boolean = false): Promise<LoanSettings> {
  const profile = await getKoperasiProfile(forceRefresh);
  const rawMin = Number(profile.min_remaining_thp);
  const minRemainingThp = !isNaN(rawMin) && rawMin > 0 ? rawMin : DEFAULT_MIN_REMAINING_THP;
  const maxLoanAgeYears = normalizeMaxLoanAge(profile.max_loan_age_years);
  const ratNotes = profile.min_thp_rat_notes || DEFAULT_RAT_NOTES;

  return {
    minRemainingThp,
    maxLoanAgeYears,
    ratNotes,
  };
}

export async function updateLoanSettings(
  payload: LoanSettings
): Promise<UpdateKoperasiProfileResult> {
  const currentProfile = await getKoperasiProfile(false);
  const rawMin = Number(payload.minRemainingThp);
  const minRemainingThp = !isNaN(rawMin) && rawMin > 0 ? rawMin : DEFAULT_MIN_REMAINING_THP;
  const maxLoanAgeYears = normalizeMaxLoanAge(
    payload.maxLoanAgeYears,
    normalizeMaxLoanAge(currentProfile.max_loan_age_years)
  );
  const ratNotes =
    payload.ratNotes !== undefined
      ? payload.ratNotes.trim()
      : (currentProfile.min_thp_rat_notes || DEFAULT_RAT_NOTES);

  return updateKoperasiProfile({
    ...currentProfile,
    min_remaining_thp: minRemainingThp,
    max_loan_age_years: maxLoanAgeYears,
    min_thp_rat_notes: ratNotes,
  });
}

export function clearProfileCache(): void {
  cachedProfile = null;
}
