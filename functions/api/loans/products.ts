import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody } from '../../lib/d1Helpers';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface LoanTypeDbRow {
  id: string;
  code: string;
  name: string;
  max_duration_months: number;
  financing_scheme: string;
  default_markup_percent: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

const VALID_FINANCING_SCHEMES = new Set(['CASH_ZERO_INTEREST', 'GOODS_MARKUP']);

function formatLoanType(row: LoanTypeDbRow) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    max_duration_months: Number(row.max_duration_months ?? 24),
    financing_scheme:
      row.financing_scheme === 'GOODS_MARKUP' ? 'GOODS_MARKUP' : 'CASH_ZERO_INTEREST',
    default_markup_percent: Number(row.default_markup_percent ?? 0),
    is_active: Number(row.is_active) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toFlag(val: unknown, fallback: 0 | 1): 0 | 1 {
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return val === 0 ? 0 : 1;
  if (typeof val === 'string') {
    const norm = val.trim().toLowerCase();
    if (norm === 'true' || norm === '1') return 1;
    if (norm === 'false' || norm === '0') return 0;
  }
  return fallback;
}

/**
 * GET /api/loans/products
 * Mengembalikan daftar jenis/produk pinjaman dari tabel `loan_types`.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const activeOnlyParam = (url.searchParams.get('active_only') || '').trim().toLowerCase();
  const activeOnly = activeOnlyParam === 'true' || activeOnlyParam === '1';

  const sql = activeOnly
    ? `SELECT id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at
       FROM loan_types
       WHERE is_active = 1
       ORDER BY code ASC, name ASC`
    : `SELECT id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at
       FROM loan_types
       ORDER BY code ASC, name ASC`;

  const res = await env.DB.prepare(sql).all<LoanTypeDbRow>();
  const formatted = (res.results ?? []).map(formatLoanType);

  return jsonResponse({ products: formatted, loan_types: formatted }, 200);
};

/**
 * POST /api/loans/products
 * Membuat jenis/produk pinjaman baru pada tabel `loan_types` (khusus admin).
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const rawScheme =
    typeof body.financing_scheme === 'string' && body.financing_scheme.trim()
      ? body.financing_scheme.trim().toUpperCase()
      : 'CASH_ZERO_INTEREST';

  if (!code || !name) {
    return jsonResponse({ error: 'Kode dan nama jenis pinjaman wajib diisi.' }, 400);
  }

  if (!VALID_FINANCING_SCHEMES.has(rawScheme)) {
    return jsonResponse(
      { error: `financing_scheme '${rawScheme}' tidak valid. Gunakan CASH_ZERO_INTEREST atau GOODS_MARKUP.` },
      400
    );
  }

  let maxDurationMonths = 24;
  if (body.max_duration_months !== undefined && body.max_duration_months !== null && body.max_duration_months !== '') {
    const parsedMax = Math.trunc(Number(body.max_duration_months));
    if (!Number.isFinite(parsedMax) || parsedMax < 1) {
      return jsonResponse({ error: 'max_duration_months harus berupa bilangan bulat >= 1.' }, 400);
    }
    maxDurationMonths = parsedMax;
  }

  let defaultMarkupPercent = 0;
  if (body.default_markup_percent !== undefined && body.default_markup_percent !== null && body.default_markup_percent !== '') {
    const parsedMarkup = Number(body.default_markup_percent);
    if (!Number.isFinite(parsedMarkup) || parsedMarkup < 0) {
      return jsonResponse({ error: 'default_markup_percent tidak boleh bernilai negatif.' }, 400);
    }
    defaultMarkupPercent = parsedMarkup;
  }

  const isActive = toFlag(body.is_active, 1);

  const existing = await context.env.DB.prepare(
    'SELECT * FROM loan_types WHERE UPPER(code) = ? LIMIT 1'
  )
    .bind(code)
    .first<LoanTypeDbRow>();

  if (existing) {
    if (body.idempotent === true || body.allow_existing === true) {
      const formattedExisting = formatLoanType(existing);
      return jsonResponse(
        {
          success: true,
          product: formattedExisting,
          loan_type: formattedExisting,
          alreadyExists: true,
        },
        200
      );
    }
    return jsonResponse(
      { error: `Kode jenis pinjaman '${code}' sudah terdaftar.` },
      409
    );
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await context.env.DB.prepare(
    `INSERT INTO loan_types (
       id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      code,
      name,
      maxDurationMonths,
      rawScheme,
      defaultMarkupPercent,
      isActive,
      nowIso,
      nowIso
    )
    .run();

  await bumpSyncVersion(context.env.DB, 'loan_types');

  const created = await context.env.DB.prepare('SELECT * FROM loan_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<LoanTypeDbRow>();

  const formatted = created ? formatLoanType(created) : null;

  await writeAuditLog(context.env.DB, {
    userId: context.data.user!.id,
    userEmail: context.data.user!.email,
    performerName: context.data.user!.full_name,
    tableName: 'loan_types',
    recordId: id,
    action: 'INSERT',
    newData: formatted,
    notes: `Penambahan produk pinjaman ${name} (${code})`,
  });

  return jsonResponse({ success: true, product: formatted, loan_type: formatted }, 201);
};

async function handleUpdateLoanType(
  context: Parameters<AppPagesFunction>[0]
): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const url = new URL(context.request.url);
  const rawId = body.id ?? url.searchParams.get('id');
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id) {
    return jsonResponse({ error: 'Parameter id jenis pinjaman wajib diisi.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM loan_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<LoanTypeDbRow>();
  if (!existing) {
    return jsonResponse({ error: 'Jenis pinjaman tidak ditemukan.' }, 404);
  }

  let nextCode = existing.code;
  if (body.code !== undefined) {
    const trimmedCode = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!trimmedCode) {
      return jsonResponse({ error: 'Kode jenis pinjaman tidak boleh kosong.' }, 400);
    }
    if (trimmedCode !== existing.code.toUpperCase()) {
      const duplicate = await context.env.DB.prepare(
        'SELECT id FROM loan_types WHERE UPPER(code) = ? AND id != ? LIMIT 1'
      )
        .bind(trimmedCode, id)
        .first<{ id: string }>();
      if (duplicate) {
        return jsonResponse(
          { error: `Kode jenis pinjaman '${trimmedCode}' sudah digunakan.` },
          409
        );
      }
    }
    nextCode = trimmedCode;
  }

  let nextName = existing.name;
  if (body.name !== undefined) {
    const trimmedName = typeof body.name === 'string' ? body.name.trim() : '';
    if (!trimmedName) {
      return jsonResponse({ error: 'Nama jenis pinjaman tidak boleh kosong.' }, 400);
    }
    nextName = trimmedName;
  }

  let nextScheme = existing.financing_scheme;
  if (body.financing_scheme !== undefined) {
    const rawScheme =
      typeof body.financing_scheme === 'string' ? body.financing_scheme.trim().toUpperCase() : '';
    if (!VALID_FINANCING_SCHEMES.has(rawScheme)) {
      return jsonResponse(
        { error: `financing_scheme '${rawScheme}' tidak valid.` },
        400
      );
    }
    nextScheme = rawScheme;
  }

  let nextMaxDuration = existing.max_duration_months;
  if (body.max_duration_months !== undefined && body.max_duration_months !== null && body.max_duration_months !== '') {
    const parsedMax = Math.trunc(Number(body.max_duration_months));
    if (!Number.isFinite(parsedMax) || parsedMax < 1) {
      return jsonResponse({ error: 'max_duration_months harus berupa bilangan bulat >= 1.' }, 400);
    }
    nextMaxDuration = parsedMax;
  }

  let nextMarkup = existing.default_markup_percent;
  if (body.default_markup_percent !== undefined && body.default_markup_percent !== null && body.default_markup_percent !== '') {
    const parsedMarkup = Number(body.default_markup_percent);
    if (!Number.isFinite(parsedMarkup) || parsedMarkup < 0) {
      return jsonResponse({ error: 'default_markup_percent tidak boleh bernilai negatif.' }, 400);
    }
    nextMarkup = parsedMarkup;
  }

  const nextIsActive =
    body.is_active !== undefined
      ? toFlag(body.is_active, existing.is_active === 1 ? 1 : 0)
      : existing.is_active;
  const nowIso = new Date().toISOString();

  await context.env.DB.prepare(
    `UPDATE loan_types
     SET code = ?, name = ?, max_duration_months = ?, financing_scheme = ?,
         default_markup_percent = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      nextCode,
      nextName,
      nextMaxDuration,
      nextScheme,
      nextMarkup,
      nextIsActive,
      nowIso,
      id
    )
    .run();

  await bumpSyncVersion(context.env.DB, 'loan_types');

  const updated = await context.env.DB.prepare('SELECT * FROM loan_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<LoanTypeDbRow>();
  const formatted = updated ? formatLoanType(updated) : null;

  await writeAuditLog(context.env.DB, {
    userId: context.data.user!.id,
    userEmail: context.data.user!.email,
    performerName: context.data.user!.full_name,
    tableName: 'loan_types',
    recordId: id,
    action: 'UPDATE',
    oldData: formatLoanType(existing),
    newData: formatted,
    notes: `Pembaruan produk pinjaman ${nextName} (${nextCode})`,
  });

  return jsonResponse({ success: true, product: formatted, loan_type: formatted }, 200);
}

export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpdateLoanType(context);
};

export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpdateLoanType(context);
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  let id = (url.searchParams.get('id') || '').trim();
  const softQuery = (url.searchParams.get('soft') || '').trim().toLowerCase();
  let softDeactivate = softQuery === 'true' || softQuery === '1';

  const body = await parseJsonBody(context.request);
  if (body) {
    if (!id && typeof body.id === 'string') {
      id = body.id.trim();
    }
    if (body.soft === true || body.soft === 'true') {
      softDeactivate = true;
    }
  }

  if (!id) {
    return jsonResponse({ error: 'Parameter id jenis pinjaman wajib diisi.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM loan_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<LoanTypeDbRow>();
  if (!existing) {
    return jsonResponse({ error: 'Jenis pinjaman tidak ditemukan.' }, 404);
  }

  const codeUpper = String(existing.code || '').trim().toUpperCase();
  const buildConflictPayload = (usageCount?: number) => ({
    error:
      usageCount && usageCount > 0
        ? `Jenis pinjaman "${existing.name} (${existing.code})" tidak dapat dihapus karena sudah digunakan pada ${usageCount} kontrak pinjaman aktif/historis. Ubah statusnya menjadi NONAKTIF agar riwayat kontrak pinjaman dan laporan keuangan tetap utuh.`
        : `Jenis pinjaman "${existing.name} (${existing.code})" tidak dapat dihapus karena sudah digunakan pada kontrak pinjaman aktif/historis. Ubah statusnya menjadi NONAKTIF agar riwayat kontrak pinjaman dan laporan keuangan tetap utuh.`,
    code: 'LOAN_TYPE_IN_USE',
    ...(usageCount !== undefined ? { usageCount } : {}),
  });

  try {
    const usageRow = await context.env.DB.prepare(
      `SELECT COUNT(*) AS cnt
       FROM loans
       WHERE loan_type_id = ?
          OR (? != '' AND UPPER(COALESCE(loan_type_id, '')) = ?)`
    )
      .bind(id, codeUpper, codeUpper)
      .first<{ cnt: number }>();

    const usageCount = Number(usageRow?.cnt ?? 0);
    if (usageCount > 0) {
      if (softDeactivate) {
        const nowIso = new Date().toISOString();
        await context.env.DB.prepare(
          'UPDATE loan_types SET is_active = 0, updated_at = ? WHERE id = ?'
        )
          .bind(nowIso, id)
          .run();

        await bumpSyncVersion(context.env.DB, 'loan_types');

        return jsonResponse({ success: true, deactivated: true }, 200);
      }

      return jsonResponse(buildConflictPayload(usageCount), 409);
    }

    await context.env.DB.prepare('DELETE FROM loan_types WHERE id = ?').bind(id).run();

    await bumpSyncVersion(context.env.DB, 'loan_types');

    return jsonResponse({ success: true }, 200);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/FOREIGN KEY|SQLITE_CONSTRAINT/i.test(msg)) {
      return jsonResponse(buildConflictPayload(), 409);
    }
    throw err;
  }
};
