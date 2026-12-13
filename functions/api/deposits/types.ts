import {
  inferDepositUsageMode,
  isValidDepositUsageMode,
  type DepositUsageMode,
} from '../../../src/shared/engines/depositSummaryEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { bumpSyncVersion, bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface DepositTypeDbRow {
  id: string;
  code: string;
  name: string;
  frequency_type: string;
  default_amount: number;
  can_be_withdrawn: number;
  usage_mode?: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

function formatDepositType(row: DepositTypeDbRow) {
  const usageMode = inferDepositUsageMode(row.code, row.usage_mode);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    frequency_type: row.frequency_type,
    default_amount: Number(row.default_amount ?? 0),
    can_be_withdrawn: Number(row.can_be_withdrawn) === 1,
    usage_mode: usageMode,
    is_active: Number(row.is_active) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const VALID_FREQUENCIES = new Set(['one_time', 'once', 'monthly', 'yearly', 'voluntary']);

function toFlag(val: unknown, fallback: 0 | 1): 0 | 1 {
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return val === 0 ? 0 : 1;
  return fallback;
}

function validateExplicitUsageMode(raw: unknown): {
  provided: boolean;
  valid: boolean;
  value: DepositUsageMode | null;
} {
  if (raw === undefined || raw === null) {
    return { provided: false, valid: true, value: null };
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return { provided: false, valid: true, value: null };
  }
  if (isValidDepositUsageMode(raw)) {
    return {
      provided: true,
      valid: true,
      value: raw.trim().toUpperCase() as DepositUsageMode,
    };
  }
  return { provided: true, valid: false, value: null };
}

function syncCanBeWithdrawnWithUsageMode(
  usageMode: DepositUsageMode,
  fallbackFlag: 0 | 1,
  explicitCanBeWithdrawn?: unknown
): 0 | 1 {
  if (usageMode === 'TIDAK_DITARIK') return 0;
  if (usageMode === 'PENCAIRAN_MASSAL') return 1;
  return explicitCanBeWithdrawn !== undefined
    ? toFlag(explicitCanBeWithdrawn, fallbackFlag)
    : fallbackFlag;
}

export const onRequestGet: AppPagesFunction = async ({ env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const res = await env.DB.prepare(
    `SELECT id, code, name, frequency_type, default_amount, can_be_withdrawn, usage_mode, is_active, created_at, updated_at
     FROM deposit_types
     ORDER BY name ASC`
  ).all<DepositTypeDbRow>();

  return jsonResponse({ types: (res.results ?? []).map(formatDepositType) }, 200);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const rawFreq =
    typeof body.frequency_type === 'string' ? body.frequency_type.trim().toLowerCase() : 'monthly';

  if (!code || !name) {
    return jsonResponse({ error: 'Kode dan nama jenis simpanan wajib diisi.' }, 400);
  }
  if (!VALID_FREQUENCIES.has(rawFreq)) {
    return jsonResponse({ error: `frequency_type '${rawFreq}' tidak valid.` }, 400);
  }

  const usageModeCheck = validateExplicitUsageMode(body.usage_mode);
  if (!usageModeCheck.valid) {
    return jsonResponse(
      {
        error:
          "usage_mode tidak valid. Gunakan 'TIDAK_DITARIK', 'KHUSUS_BELANJA_POS', atau 'PENCAIRAN_MASSAL'.",
      },
      400
    );
  }

  const existing = await context.env.DB.prepare(
    'SELECT * FROM deposit_types WHERE UPPER(code) = ? LIMIT 1'
  )
    .bind(code)
    .first<DepositTypeDbRow>();

  if (existing) {
    return jsonResponse(
      { success: true, type: formatDepositType(existing), alreadyExists: true },
      200
    );
  }

  const id = crypto.randomUUID();
  const defaultAmount = toIntRupiah(body.default_amount, 0);
  const usageMode = inferDepositUsageMode(code, usageModeCheck.value);
  const canBeWithdrawn = syncCanBeWithdrawnWithUsageMode(usageMode, 0, body.can_be_withdrawn);
  const isActive = toFlag(body.is_active, 1);
  const nowIso = new Date().toISOString();

  await context.env.DB.prepare(
    `INSERT INTO deposit_types (
       id, code, name, frequency_type, default_amount, can_be_withdrawn, usage_mode, is_active, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, code, name, rawFreq, defaultAmount, canBeWithdrawn, usageMode, isActive, nowIso, nowIso)
    .run();

  await bumpSyncVersion(context.env.DB, 'deposit_types');

  const created = await context.env.DB.prepare('SELECT * FROM deposit_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<DepositTypeDbRow>();

  const formatted = created ? formatDepositType(created) : null;

  return jsonResponse({ success: true, type: formatted }, 201);
};

async function handleUpdateDepositType(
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
    return jsonResponse({ error: 'Parameter id jenis simpanan wajib diisi.' }, 400);
  }

  const usageModeCheck = validateExplicitUsageMode(body.usage_mode);
  if (!usageModeCheck.valid) {
    return jsonResponse(
      {
        error:
          "usage_mode tidak valid. Gunakan 'TIDAK_DITARIK', 'KHUSUS_BELANJA_POS', atau 'PENCAIRAN_MASSAL'.",
      },
      400
    );
  }

  const existing = await context.env.DB.prepare('SELECT * FROM deposit_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<DepositTypeDbRow>();
  if (!existing) {
    return jsonResponse({ error: 'Jenis simpanan tidak ditemukan.' }, 404);
  }

  const nextCode =
    typeof body.code === 'string' && body.code.trim()
      ? body.code.trim().toUpperCase()
      : existing.code;
  const nextName =
    typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name;
  const nextFreq =
    typeof body.frequency_type === 'string' && VALID_FREQUENCIES.has(body.frequency_type.trim().toLowerCase())
      ? body.frequency_type.trim().toLowerCase()
      : existing.frequency_type;
  const nextDefault =
    body.default_amount !== undefined
      ? toIntRupiah(body.default_amount, existing.default_amount)
      : existing.default_amount;
  const nextUsageMode = usageModeCheck.provided
    ? (usageModeCheck.value as DepositUsageMode)
    : inferDepositUsageMode(nextCode, existing.usage_mode);
  const nextCanWithdraw = syncCanBeWithdrawnWithUsageMode(
    nextUsageMode,
    existing.can_be_withdrawn === 1 ? 1 : 0,
    body.can_be_withdrawn
  );
  const nextIsActive =
    body.is_active !== undefined
      ? toFlag(body.is_active, existing.is_active === 1 ? 1 : 0)
      : existing.is_active;
  const nowIso = new Date().toISOString();

  await context.env.DB.prepare(
    `UPDATE deposit_types
     SET code = ?, name = ?, frequency_type = ?, default_amount = ?,
         can_be_withdrawn = ?, usage_mode = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      nextCode,
      nextName,
      nextFreq,
      nextDefault,
      nextCanWithdraw,
      nextUsageMode,
      nextIsActive,
      nowIso,
      id
    )
    .run();

  await bumpSyncVersion(context.env.DB, 'deposit_types');

  const updated = await context.env.DB.prepare('SELECT * FROM deposit_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<DepositTypeDbRow>();
  const formatted = updated ? formatDepositType(updated) : null;

  return jsonResponse({ success: true, type: formatted }, 200);
}

export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpdateDepositType(context);
};

export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpdateDepositType(context);
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  let id = (url.searchParams.get('id') || '').trim();
  if (!id) {
    const body = await parseJsonBody(context.request);
    if (body && typeof body.id === 'string') {
      id = body.id.trim();
    }
  }
  if (!id) {
    return jsonResponse({ error: 'Parameter id jenis simpanan wajib diisi.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM deposit_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<DepositTypeDbRow>();
  if (!existing) {
    return jsonResponse({ error: 'Jenis simpanan tidak ditemukan.' }, 404);
  }

  const conflictMessage = `Jenis simpanan '${existing.name}' tidak dapat dihapus karena sudah digunakan pada data simpanan/transaksi anggota. Ubah statusnya menjadi Nonaktif jika tidak ingin dipakai lagi.`;

  try {
    const [txRow, balanceRow] = await Promise.all([
      context.env.DB.prepare(
        `SELECT COUNT(*) AS cnt
         FROM deposit_transactions dt
         JOIN member_deposits md ON md.id = dt.member_deposit_id
         WHERE md.deposit_type_id = ?`
      )
        .bind(id)
        .first<{ cnt: number }>(),
      context.env.DB.prepare(
        `SELECT COUNT(*) AS cnt
         FROM member_deposits
         WHERE deposit_type_id = ?
           AND (balance != 0 OR COALESCE(monthly_summary_json, '{}') != '{}')`
      )
        .bind(id)
        .first<{ cnt: number }>(),
    ]);

    const txCount = Number(txRow?.cnt ?? 0);
    const activeBalanceCount = Number(balanceRow?.cnt ?? 0);

    if (txCount > 0 || activeBalanceCount > 0) {
      return jsonResponse({ error: conflictMessage }, 409);
    }

    await context.env.DB.batch([
      context.env.DB.prepare(
        `DELETE FROM member_deposits
         WHERE deposit_type_id = ?
           AND balance = 0
           AND COALESCE(monthly_summary_json, '{}') = '{}'`
      ).bind(id),
      context.env.DB.prepare('DELETE FROM deposit_types WHERE id = ?').bind(id),
      bumpSyncVersionStmt(context.env.DB, 'deposit_types'),
    ]);

    return jsonResponse({ success: true }, 200);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/FOREIGN KEY|SQLITE_CONSTRAINT/i.test(msg)) {
      return jsonResponse({ error: conflictMessage }, 409);
    }
    throw err;
  }
};
