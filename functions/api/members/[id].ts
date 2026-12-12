import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { normalizeSatker, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';
import type { MemberRow } from './index';

const VALID_MEMBERSHIP_STATUSES = new Set([
  'ACTIVE',
  'SUSPENDED',
  'PENDING_RESIGNED',
  'READY_TO_RESIGN',
  'RESIGNED',
  'BLOCKED',
]);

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
    }
    setClauses.push('nrp = ?');
    bindings.push(nextNrp);
  }

  if (body.nama !== undefined) {
    const nextNama = typeof body.nama === 'string' ? body.nama.trim() : '';
    if (!nextNama) {
      return jsonResponse({ error: 'Nama anggota tidak boleh kosong.' }, 400);
    }
    setClauses.push('nama = ?');
    bindings.push(nextNama);
  }

  if (body.nomor_referensi !== undefined) {
    const val =
      typeof body.nomor_referensi === 'string' && body.nomor_referensi.trim()
        ? body.nomor_referensi.trim()
        : null;
    setClauses.push('nomor_referensi = ?');
    bindings.push(val);
  }

  if (body.satker !== undefined) {
    setClauses.push('satker = ?');
    bindings.push(normalizeSatker(body.satker));
  }

  if (body.tanggal_lahir !== undefined) {
    const val =
      typeof body.tanggal_lahir === 'string' && body.tanggal_lahir.trim()
        ? body.tanggal_lahir.trim()
        : null;
    setClauses.push('tanggal_lahir = ?');
    bindings.push(val);
  }

  if (body.membership_status !== undefined) {
    const upper =
      typeof body.membership_status === 'string' ? body.membership_status.trim().toUpperCase() : '';
    if (!VALID_MEMBERSHIP_STATUSES.has(upper)) {
      return jsonResponse({ error: `Status keanggotaan '${upper}' tidak valid.` }, 400);
    }
    setClauses.push('membership_status = ?');
    bindings.push(upper);
    if (body.status === undefined) {
      setClauses.push('status = ?');
      bindings.push(upper === 'ACTIVE' ? 'aktif' : 'nonaktif');
    }
  }

  if (body.status !== undefined) {
    const lower = typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
    const resolved = lower === 'aktif' || lower === 'active' ? 'aktif' : 'nonaktif';
    setClauses.push('status = ?');
    bindings.push(resolved);
  }

  if (body.tgl_awal_anggota !== undefined) {
    setClauses.push('tgl_awal_anggota = ?');
    bindings.push(
      typeof body.tgl_awal_anggota === 'string' && body.tgl_awal_anggota.trim()
        ? body.tgl_awal_anggota.trim()
        : null
    );
  }

  if (body.tgl_keluar_anggota !== undefined) {
    setClauses.push('tgl_keluar_anggota = ?');
    bindings.push(
      typeof body.tgl_keluar_anggota === 'string' && body.tgl_keluar_anggota.trim()
        ? body.tgl_keluar_anggota.trim()
        : null
    );
  }

  if (body.suspended_at !== undefined) {
    setClauses.push('suspended_at = ?');
    bindings.push(
      typeof body.suspended_at === 'string' && body.suspended_at.trim()
        ? body.suspended_at.trim()
        : null
    );
  }

  if (body.suspension_reason !== undefined) {
    setClauses.push('suspension_reason = ?');
    bindings.push(
      typeof body.suspension_reason === 'string' && body.suspension_reason.trim()
        ? body.suspension_reason.trim()
        : null
    );
  }

  if (body.master_thp !== undefined || body.thp !== undefined) {
    setClauses.push('master_thp = ?');
    bindings.push(toIntRupiah(body.master_thp ?? body.thp, existing.master_thp));
  }

  if (body.take_home_pay !== undefined) {
    setClauses.push('take_home_pay = ?');
    bindings.push(toIntRupiah(body.take_home_pay, existing.take_home_pay));
  }

  if (body.angsuran_lain_lain !== undefined) {
    setClauses.push('angsuran_lain_lain = ?');
    bindings.push(toIntRupiah(body.angsuran_lain_lain, existing.angsuran_lain_lain));
  }

  if (body.bank_account_number !== undefined) {
    setClauses.push('bank_account_number = ?');
    bindings.push(
      typeof body.bank_account_number === 'string' && body.bank_account_number.trim()
        ? body.bank_account_number.trim()
        : null
    );
  }

  if (body.bank_name !== undefined) {
    setClauses.push('bank_name = ?');
    bindings.push(
      typeof body.bank_name === 'string' && body.bank_name.trim() ? body.bank_name.trim() : null
    );
  }

  if (setClauses.length === 0) {
    return jsonResponse({ success: true, member: existing }, 200);
  }

  const nowIso = new Date().toISOString();
  setClauses.push('updated_at = ?');
  bindings.push(nowIso, memberId);

  await context.env.DB.prepare(`UPDATE anggota SET ${setClauses.join(', ')} WHERE id = ?`)
    .bind(...bindings)
    .run();

  await bumpSyncVersion(context.env.DB, 'anggota');

  if (body.status !== undefined || body.membership_status !== undefined) {
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  const updated = await context.env.DB.prepare('SELECT * FROM anggota WHERE id = ? LIMIT 1')
    .bind(memberId)
    .first<MemberRow>();

  await writeAuditLog(context.env.DB, {
    userId: context.data.user.id,
    userEmail: context.data.user.email,
    performerName: context.data.user.full_name,
    tableName: 'anggota',
    recordId: memberId,
    action: 'UPDATE',
    oldData: existing,
    newData: updated,
    notes: `Pembaruan profil anggota ${existing.nama} (NRP: ${existing.nrp})`,
  });

  return jsonResponse({ success: true, member: updated }, 200);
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

  await context.env.DB.prepare('DELETE FROM anggota WHERE id = ?').bind(memberId).run();
  await bumpSyncVersion(context.env.DB, 'anggota');
  await safeRecalculateDashboardMetrics(context.env.DB);

  await writeAuditLog(context.env.DB, {
    userId: context.data.user!.id,
    userEmail: context.data.user!.email,
    performerName: context.data.user!.full_name,
    tableName: 'anggota',
    recordId: memberId,
    action: 'DELETE',
    oldData: existing,
    notes: `Penghapusan anggota ${existing.nama} (NRP: ${existing.nrp})`,
  });

  return jsonResponse({ success: true }, 200);
};
