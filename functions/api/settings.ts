import { requireAdmin, writeAuditLog } from '../lib/audit';
import { jsonResponse } from '../lib/auth';
import type { AppPagesFunction } from '../lib/types';

export interface CooperativeSettingsRow {
  id: number;
  nama_koperasi: string;
  alamat: string;
  telepon: string | null;
  terminal_name: string | null;
  footer_notes: string | null;
  logo_url: string | null;
  min_remaining_thp: number;
  max_loan_age_years: number;
  min_thp_rat_notes: string | null;
  audit_logging_enabled: number;
  app_short_name: string;
  app_full_name: string;
  app_subtitle: string;
  app_version_text: string;
  app_logo_url: string | null;
  updated_at: string;
}

const DEFAULT_SETTINGS: Omit<CooperativeSettingsRow, 'updated_at'> = {
  id: 1,
  nama_koperasi: 'KOPERASI PRIMKOPPOL',
  alamat: 'Jl. Jaksa Agung Suprapto No. 10, Ngawi',
  telepon: '(0354)7654321',
  terminal_name: 'POS Terminal #01',
  footer_notes: 'Barang yang sudah dibeli tidak dapat ditukar/dikembalikan',
  logo_url: null,
  min_remaining_thp: 1500000,
  max_loan_age_years: 58,
  min_thp_rat_notes: 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000',
  audit_logging_enabled: 1,
  app_short_name: 'SISKOP',
  app_full_name: 'Sistem Informasi Manajemen Koperasi',
  app_subtitle: 'Koperasi Digital Mandiri',
  app_version_text: 'SISKOP v1.0.0',
  app_logo_url: null,
};

function normalizeAuditFlag(value: unknown, fallback: 0 | 1): 0 | 1 {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value === 0 ? 0 : 1;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === '0' || lower === 'false') return 0;
    if (lower === '1' || lower === 'true') return 1;
  }
  return fallback;
}

async function readSettings(db: D1Database): Promise<CooperativeSettingsRow> {
  const row = await db
    .prepare(
      `SELECT
         id,
         nama_koperasi,
         alamat,
         telepon,
         terminal_name,
         footer_notes,
         logo_url,
         min_remaining_thp,
         max_loan_age_years,
         min_thp_rat_notes,
         audit_logging_enabled,
         app_short_name,
         app_full_name,
         app_subtitle,
         app_version_text,
         app_logo_url,
         updated_at
       FROM cooperative_settings
       WHERE id = 1
       LIMIT 1`
    )
    .first<CooperativeSettingsRow>();

  if (!row) {
    return {
      ...DEFAULT_SETTINGS,
      updated_at: new Date().toISOString(),
    };
  }

  return {
    id: 1,
    nama_koperasi: row.nama_koperasi || DEFAULT_SETTINGS.nama_koperasi,
    alamat: row.alamat || DEFAULT_SETTINGS.alamat,
    telepon: row.telepon ?? DEFAULT_SETTINGS.telepon,
    terminal_name: row.terminal_name ?? DEFAULT_SETTINGS.terminal_name,
    footer_notes: row.footer_notes ?? DEFAULT_SETTINGS.footer_notes,
    logo_url: row.logo_url ?? null,
    min_remaining_thp: Number(row.min_remaining_thp ?? DEFAULT_SETTINGS.min_remaining_thp),
    max_loan_age_years: Number(row.max_loan_age_years ?? DEFAULT_SETTINGS.max_loan_age_years),
    min_thp_rat_notes: row.min_thp_rat_notes ?? DEFAULT_SETTINGS.min_thp_rat_notes,
    audit_logging_enabled: Number(row.audit_logging_enabled) === 0 ? 0 : 1,
    app_short_name: row.app_short_name || DEFAULT_SETTINGS.app_short_name,
    app_full_name: row.app_full_name || DEFAULT_SETTINGS.app_full_name,
    app_subtitle: row.app_subtitle || DEFAULT_SETTINGS.app_subtitle,
    app_version_text: row.app_version_text || DEFAULT_SETTINGS.app_version_text,
    app_logo_url: row.app_logo_url ?? null,
    updated_at: row.updated_at,
  };
}

export const onRequestGet: AppPagesFunction = async ({ env }) => {
  const settings = await readSettings(env.DB);
  return jsonResponse({ settings }, 200);
};

async function handleUpsertSettings(
  context: Parameters<AppPagesFunction>[0]
): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;

  let body: Record<string, unknown>;
  try {
    const parsed = await context.request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const current = await readSettings(context.env.DB);

  const namaKoperasi =
    typeof body.nama_koperasi === 'string' && body.nama_koperasi.trim()
      ? body.nama_koperasi.trim()
      : current.nama_koperasi;

  const alamat =
    typeof body.alamat === 'string' && body.alamat.trim()
      ? body.alamat.trim()
      : current.alamat;

  const telepon =
    body.telepon === null
      ? null
      : typeof body.telepon === 'string'
        ? body.telepon.trim()
        : current.telepon;

  const terminalName =
    body.terminal_name === null
      ? null
      : typeof body.terminal_name === 'string'
        ? body.terminal_name.trim()
        : current.terminal_name;

  const footerNotes =
    body.footer_notes === null
      ? null
      : typeof body.footer_notes === 'string'
        ? body.footer_notes.trim()
        : current.footer_notes;

  const logoUrl =
    body.logo_url === null
      ? null
      : typeof body.logo_url === 'string'
        ? body.logo_url.trim() || null
        : current.logo_url;

  let minRemainingThp = current.min_remaining_thp;
  if (body.min_remaining_thp !== undefined && body.min_remaining_thp !== null) {
    const parsed = Number(body.min_remaining_thp);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return jsonResponse({ error: 'Nilai min_remaining_thp tidak valid.' }, 400);
    }
    minRemainingThp = parsed;
  }

  let maxLoanAgeYears = current.max_loan_age_years;
  if (body.max_loan_age_years !== undefined && body.max_loan_age_years !== null) {
    const parsed = Number(body.max_loan_age_years);
    if (!Number.isInteger(parsed) || parsed < 18 || parsed > 100) {
      return jsonResponse({ error: 'Nilai max_loan_age_years harus antara 18 hingga 100.' }, 400);
    }
    maxLoanAgeYears = parsed;
  }

  const minThpRatNotes =
    body.min_thp_rat_notes === null
      ? null
      : typeof body.min_thp_rat_notes === 'string'
        ? body.min_thp_rat_notes.trim()
        : current.min_thp_rat_notes;

  const auditLoggingEnabled =
    body.audit_logging_enabled !== undefined
      ? normalizeAuditFlag(body.audit_logging_enabled, current.audit_logging_enabled === 0 ? 0 : 1)
      : current.audit_logging_enabled === 0
        ? 0
        : 1;

  const appShortName =
    typeof body.app_short_name === 'string' && body.app_short_name.trim()
      ? body.app_short_name.trim()
      : current.app_short_name;

  const appFullName =
    typeof body.app_full_name === 'string' && body.app_full_name.trim()
      ? body.app_full_name.trim()
      : current.app_full_name;

  const appSubtitle =
    typeof body.app_subtitle === 'string' && body.app_subtitle.trim()
      ? body.app_subtitle.trim()
      : current.app_subtitle;

  const appVersionText =
    typeof body.app_version_text === 'string' && body.app_version_text.trim()
      ? body.app_version_text.trim()
      : current.app_version_text;

  let appLogoUrl = current.app_logo_url;
  if (body.app_logo_url === null) {
    appLogoUrl = null;
  } else if (typeof body.app_logo_url === 'string') {
    const trimmedLogo = body.app_logo_url.trim();
    if (!trimmedLogo) {
      appLogoUrl = null;
    } else if (trimmedLogo.length > 500_000) {
      return jsonResponse(
        { error: 'Ukuran logo aplikasi terlalu besar (maksimal 500.000 karakter).' },
        400
      );
    } else {
      appLogoUrl = trimmedLogo;
    }
  }

  const nowIso = new Date().toISOString();

  await context.env.DB.prepare(
    `INSERT INTO cooperative_settings (
       id,
       nama_koperasi,
       alamat,
       telepon,
       terminal_name,
       footer_notes,
       logo_url,
       min_remaining_thp,
       max_loan_age_years,
       min_thp_rat_notes,
       audit_logging_enabled,
       app_short_name,
       app_full_name,
       app_subtitle,
       app_version_text,
       app_logo_url,
       updated_at
     ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       nama_koperasi = excluded.nama_koperasi,
       alamat = excluded.alamat,
       telepon = excluded.telepon,
       terminal_name = excluded.terminal_name,
       footer_notes = excluded.footer_notes,
       logo_url = excluded.logo_url,
       min_remaining_thp = excluded.min_remaining_thp,
       max_loan_age_years = excluded.max_loan_age_years,
       min_thp_rat_notes = excluded.min_thp_rat_notes,
       audit_logging_enabled = excluded.audit_logging_enabled,
       app_short_name = excluded.app_short_name,
       app_full_name = excluded.app_full_name,
       app_subtitle = excluded.app_subtitle,
       app_version_text = excluded.app_version_text,
       app_logo_url = excluded.app_logo_url,
       updated_at = excluded.updated_at
     WHERE app_settings.nama_koperasi IS NOT excluded.nama_koperasi
       OR app_settings.alamat IS NOT excluded.alamat
       OR app_settings.telepon IS NOT excluded.telepon
       OR app_settings.terminal_name IS NOT excluded.terminal_name
       OR app_settings.footer_notes IS NOT excluded.footer_notes
       OR app_settings.logo_url IS NOT excluded.logo_url
       OR app_settings.min_remaining_thp IS NOT excluded.min_remaining_thp
       OR app_settings.max_loan_age_years IS NOT excluded.max_loan_age_years
       OR app_settings.min_thp_rat_notes IS NOT excluded.min_thp_rat_notes
       OR app_settings.audit_logging_enabled IS NOT excluded.audit_logging_enabled
       OR app_settings.app_short_name IS NOT excluded.app_short_name
       OR app_settings.app_full_name IS NOT excluded.app_full_name
       OR app_settings.app_subtitle IS NOT excluded.app_subtitle
       OR app_settings.app_version_text IS NOT excluded.app_version_text
       OR app_settings.app_logo_url IS NOT excluded.app_logo_url`
  )
    .bind(
      namaKoperasi,
      alamat,
      telepon,
      terminalName,
      footerNotes,
      logoUrl,
      minRemainingThp,
      maxLoanAgeYears,
      minThpRatNotes,
      auditLoggingEnabled,
      appShortName,
      appFullName,
      appSubtitle,
      appVersionText,
      appLogoUrl,
      nowIso
    )
    .run();

  const updated = await readSettings(context.env.DB);

  // Skip audit write if audit logging is currently disabled (0)
  if (auditLoggingEnabled === 1) {
    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'cooperative_settings',
      recordId: '1',
      action: 'UPDATE',
      oldData: current,
      newData: updated,
      notes: 'Pembaruan pengaturan koperasi',
    });
  }

  return jsonResponse({ success: true, settings: updated }, 200);
}

export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpsertSettings(context);
};

export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpsertSettings(context);
};
