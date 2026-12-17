import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { normalizeSatker, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';
import {
  VALID_MEMBERSHIP_STATUSES,
  normalizeLegacyStatus,
  type MemberRow,
} from './index';

function getMemberIdFromParams(params: Record<string, string | string[]>): string {
  const raw = params.id;
  return typeof raw === 'string' ? raw.trim() : '';
}

export const onRequestGet: AppPagesFunction = async ({ env, data, params }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const memberId = getMemberIdFromParams(params);
  if (!memberId) {
    return jsonResponse({ error: 'ID anggota tidak valid.' }, 400);
  }

  const [member, depositsRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM anggota WHERE id = ? LIMIT 1').bind(memberId).first<MemberRow>(),
    env.DB.prepare(
      `SELECT
         md.id,
         md.member_id,
         md.deposit_type_id,
         md.balance,
         md.is_terminated,
         md.created_at,
         md.updated_at,
         dt.code AS deposit_type_code,
         dt.name AS deposit_type_name,
         dt.frequency_type,
         dt.default_amount,
         dt.can_be_withdrawn
       FROM member_deposits md
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       WHERE md.member_id = ?
       ORDER BY dt.name ASC`
    )
      .bind(memberId)
      .all(),
  ]);

  if (!member) {
    return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
  }

  return jsonResponse({ member, deposits: depositsRes.results ?? [] }, 200);
};

async function handleUpdateMember(context: Parameters<AppPagesFunction>[0]): Promise<Response> {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const memberId = getMemberIdFromParams(context.params);
  if (!memberId) {
    return jsonResponse({ error: 'ID anggota tidak valid.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM anggota WHERE id = ? LIMIT 1')
    .bind(memberId)
    .first<MemberRow>();
  if (!existing) {
    return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
  }

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const setClauses: string[] = [];
  const bindings: unknown[] = [];
  let hasEffectiveChange = false;

  const normalizeNullStr = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v.trim() : null;

  if (body.nrp !== undefined) {
    const nextNrp = typeof body.nrp === 'string' ? body.nrp.trim() : '';
    if (!nextNrp) {
      return jsonResponse({ error: 'NRP tidak boleh kosong.' }, 400);
    }
    if (nextNrp !== existing.nrp) {
      const conflict = await context.env.DB.prepare(
        'SELECT id FROM anggota WHERE nrp = ? AND id != ? LIMIT 1'
      )
        .bind(nextNrp, memberId)
        .first<{ id: string }>();
      if (conflict) {
        return jsonResponse({ error: `NRP '${nextNrp}' sudah digunakan anggota lain.` }, 409);
      }
      hasEffectiveChange = true;
      setClauses.push('nrp = ?');
      bindings.push(nextNrp);
    }
  }

  if (body.nama !== undefined) {
    const nextNama = typeof body.nama === 'string' ? body.nama.trim() : '';
    if (!nextNama) {
      return jsonResponse({ error: 'Nama anggota tidak boleh kosong.' }, 400);
    }
    if (nextNama !== existing.nama) {
      hasEffectiveChange = true;
      setClauses.push('nama = ?');
      bindings.push(nextNama);
    }
  }

  if (body.nomor_referensi !== undefined) {
    const val = normalizeNullStr(body.nomor_referensi);
    if (val !== (existing.nomor_referensi ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('nomor_referensi = ?');
      bindings.push(val);
    }
  }

  if (body.satker !== undefined) {
    const val = normalizeSatker(body.satker);
    if (val !== (existing.satker ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('satker = ?');
      bindings.push(val);
    }
  }

  if (body.tanggal_lahir !== undefined) {
    const val = normalizeNullStr(body.tanggal_lahir);
    if (val !== (existing.tanggal_lahir ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('tanggal_lahir = ?');
      bindings.push(val);
    }
  }

  let nextMembershipStatus = existing.membership_status;
  let nextLegacyStatus = existing.status;
  if (body.membership_status !== undefined) {
    const upper =
      typeof body.membership_status === 'string' ? body.membership_status.trim().toUpperCase() : '';
    if (!VALID_MEMBERSHIP_STATUSES.has(upper)) {
      return jsonResponse({ error: `Status keanggotaan '${upper}' tidak valid.` }, 400);
    }
    nextMembershipStatus = upper;
    if (upper !== existing.membership_status) {
      hasEffectiveChange = true;
      setClauses.push('membership_status = ?');
      bindings.push(upper);
    }
    if (body.status === undefined) {
      nextLegacyStatus = normalizeLegacyStatus(undefined, upper);
      if (nextLegacyStatus !== existing.status) {
        hasEffectiveChange = true;
        setClauses.push('status = ?');
        bindings.push(nextLegacyStatus);
      }
    }
  }

  if (body.status !== undefined) {
    nextLegacyStatus = normalizeLegacyStatus(body.status, nextMembershipStatus);
    if (nextLegacyStatus !== existing.status) {
      hasEffectiveChange = true;
      setClauses.push('status = ?');
      bindings.push(nextLegacyStatus);
    }
  }

  if (body.tgl_awal_anggota !== undefined) {
    const val = normalizeNullStr(body.tgl_awal_anggota);
    if (val !== (existing.tgl_awal_anggota ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('tgl_awal_anggota = ?');
      bindings.push(val);
    }
  }

  if (body.tgl_keluar_anggota !== undefined) {
    const val = normalizeNullStr(body.tgl_keluar_anggota);
    if (val !== (existing.tgl_keluar_anggota ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('tgl_keluar_anggota = ?');
      bindings.push(val);
    }
  }

  if (body.suspended_at !== undefined) {
    const val = normalizeNullStr(body.suspended_at);
    if (val !== (existing.suspended_at ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('suspended_at = ?');
      bindings.push(val);
    }
  }

  if (body.suspension_reason !== undefined) {
    const val = normalizeNullStr(body.suspension_reason);
    if (val !== (existing.suspension_reason ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('suspension_reason = ?');
      bindings.push(val);
    }
  }

  if (body.master_thp !== undefined || body.thp !== undefined) {
    const val = toIntRupiah(body.master_thp ?? body.thp, existing.master_thp);
    if (val !== Number(existing.master_thp ?? 0)) {
      hasEffectiveChange = true;
      setClauses.push('master_thp = ?');
      bindings.push(val);
    }
  }

  if (body.take_home_pay !== undefined) {
    const val = toIntRupiah(body.take_home_pay, existing.take_home_pay);
    if (val !== Number(existing.take_home_pay ?? 0)) {
      hasEffectiveChange = true;
      setClauses.push('take_home_pay = ?');
      bindings.push(val);
    }
  }

  if (body.angsuran_lain_lain !== undefined) {
    const val = toIntRupiah(body.angsuran_lain_lain, existing.angsuran_lain_lain);
    if (val !== Number(existing.angsuran_lain_lain ?? 0)) {
      hasEffectiveChange = true;
      setClauses.push('angsuran_lain_lain = ?');
      bindings.push(val);
    }
  }

  if (body.bank_account_number !== undefined) {
    const val = normalizeNullStr(body.bank_account_number);
    if (val !== (existing.bank_account_number ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('bank_account_number = ?');
      bindings.push(val);
    }
  }

  if (body.bank_name !== undefined) {
    const val = normalizeNullStr(body.bank_name);
    if (val !== (existing.bank_name ?? null)) {
      hasEffectiveChange = true;
      setClauses.push('bank_name = ?');
      bindings.push(val);
    }
  }

  if (!hasEffectiveChange || setClauses.length === 0) {
    const syncRow = await context.env.DB.prepare(
      "SELECT version FROM sync_versions WHERE table_name = 'anggota' LIMIT 1"
    )
      .first<{ version: number }>()
      .catch(() => null);
    const syncVersion =
      syncRow && Number.isFinite(Number(syncRow.version)) ? Number(syncRow.version) : undefined;
    return jsonResponse(
      { success: true, member: existing, sync_version: syncVersion, unchanged: true },
      200
    );
  }

  const nowIso = new Date().toISOString();
  setClauses.push('updated_at = ?');
  bindings.push(nowIso, memberId);

  const updateStmt = context.env.DB.prepare(
    `UPDATE anggota SET ${setClauses.join(', ')} WHERE id = ?`
  ).bind(...bindings);

  await context.env.DB.batch([
    updateStmt,
    bumpSyncVersionStmt(context.env.DB, 'anggota'),
  ]);

  const prevIsActive =
    String(existing.status || '').trim().toLowerCase() === 'aktif' &&
    String(existing.membership_status || 'ACTIVE').trim().toUpperCase() === 'ACTIVE';
  const nextIsActive =
    String(nextLegacyStatus || '').trim().toLowerCase() === 'aktif' &&
    String(nextMembershipStatus || 'ACTIVE').trim().toUpperCase() === 'ACTIVE';
  if (prevIsActive !== nextIsActive) {
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  const [updated, syncRow] = await Promise.all([
    context.env.DB.prepare('SELECT * FROM anggota WHERE id = ? LIMIT 1')
      .bind(memberId)
      .first<MemberRow>(),
    context.env.DB.prepare("SELECT version FROM sync_versions WHERE table_name = 'anggota' LIMIT 1")
      .first<{ version: number }>()
      .catch(() => null),
  ]);

  const syncVersion =
    syncRow && Number.isFinite(Number(syncRow.version)) ? Number(syncRow.version) : undefined;

  return jsonResponse({ success: true, member: updated, sync_version: syncVersion }, 200);
}

export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpdateMember(context);
};

export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpdateMember(context);
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const memberId = getMemberIdFromParams(context.params);
  if (!memberId) {
    return jsonResponse({ error: 'ID anggota tidak valid.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM anggota WHERE id = ? LIMIT 1')
    .bind(memberId)
    .first<MemberRow>();
  if (!existing) {
    return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
  }

  await context.env.DB.batch([
    context.env.DB.prepare('DELETE FROM anggota WHERE id = ?').bind(memberId),
    bumpSyncVersionStmt(context.env.DB, 'anggota'),
  ]);
  const wasActive =
    String(existing.status || '').trim().toLowerCase() === 'aktif' &&
    String(existing.membership_status || 'ACTIVE').trim().toUpperCase() === 'ACTIVE';
  if (wasActive) {
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  const syncRow = await context.env.DB.prepare(
    "SELECT version FROM sync_versions WHERE table_name = 'anggota' LIMIT 1"
  )
    .first<{ version: number }>()
    .catch(() => null);
  const syncVersion =
    syncRow && Number.isFinite(Number(syncRow.version)) ? Number(syncRow.version) : undefined;

  return jsonResponse({ success: true, deletedId: memberId, sync_version: syncVersion }, 200);
};
