import { jsonResponse } from '../../lib/auth';
import { normalizeSatker, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import {
  buildMemberCountDeltaUpdate,
  safeRunDashboardStatement,
} from '../../lib/dashboardMetrics';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

export interface MemberRow {
  id: string;
  nomor_referensi: string | null;
  nrp: string;
  nama: string;
  satker: string | null;
  tanggal_lahir: string | null;
  status: string;
  membership_status: string;
  tgl_awal_anggota: string | null;
  tgl_keluar_anggota: string | null;
  joined_at: string | null;
  suspended_at: string | null;
  suspension_reason: string | null;
  master_thp: number;
  take_home_pay: number;
  angsuran_lain_lain: number;
  bank_account_number: string | null;
  bank_name: string | null;
  user_id: string | null;
  created_at: string;
  updated_at: string;
}

export const VALID_MEMBERSHIP_STATUSES = new Set([
  'ACTIVE',
  'SUSPENDED',
  'PENDING_RESIGNED',
  'READY_TO_RESIGN',
  'RESIGNED_DEBT',
  'RESIGNED',
  'BLOCKED',
]);

function normalizeMembershipStatus(raw: unknown, fallback = 'ACTIVE'): string {
  if (typeof raw !== 'string') return fallback;
  const upper = raw.trim().toUpperCase();
  return VALID_MEMBERSHIP_STATUSES.has(upper) ? upper : fallback;
}

export function normalizeLegacyStatus(raw: unknown, membershipStatus: string): 'aktif' | 'nonaktif' {
  if (membershipStatus === 'RESIGNED' || membershipStatus === 'RESIGNED_DEBT') {
    return 'nonaktif';
  }
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'aktif' || lower === 'active') return 'aktif';
    if (lower === 'nonaktif' || lower === 'inactive') return 'nonaktif';
  }
  return membershipStatus === 'ACTIVE' ? 'aktif' : 'nonaktif';
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const statusFilter = (url.searchParams.get('status') || '').trim();
  const satkerFilter = (url.searchParams.get('satker') || '').trim();
  const searchFilter = (url.searchParams.get('search') || '').trim();
  const limitParam = Number(url.searchParams.get('limit') || 0);
  const pageParam = Math.max(1, Number(url.searchParams.get('page') || 1) || 1);
  const offsetParam = url.searchParams.has('offset')
    ? Math.max(0, Number(url.searchParams.get('offset') || 0) || 0)
    : null;

  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (statusFilter) {
    const upper = statusFilter.toUpperCase();
    if (VALID_MEMBERSHIP_STATUSES.has(upper)) {
      whereClauses.push('membership_status = ?');
      bindings.push(upper);
    } else {
      whereClauses.push('LOWER(status) = LOWER(?)');
      bindings.push(statusFilter);
    }
  }

  if (satkerFilter) {
    whereClauses.push('satker = ?');
    bindings.push(normalizeSatker(satkerFilter) ?? satkerFilter.toUpperCase());
  }

  if (searchFilter) {
    const likePattern = `%${searchFilter.toLowerCase()}%`;
    whereClauses.push(
      `(LOWER(COALESCE(nomor_referensi, '')) LIKE ? OR LOWER(nrp) LIKE ? OR LOWER(nama) LIKE ? OR LOWER(COALESCE(satker, '')) LIKE ?)`
    );
    bindings.push(likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const hasPagination = Number.isFinite(limitParam) && limitParam > 0;
  const limit = hasPagination ? Math.min(500, Math.max(1, Math.floor(limitParam))) : 0;
  const offset = hasPagination
    ? offsetParam !== null
      ? offsetParam
      : (pageParam - 1) * limit
    : 0;

  if (hasPagination) {
    const [countRow, res] = await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) AS total FROM anggota ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>(),
      env.DB.prepare(
        `SELECT
           id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
           status, membership_status, tgl_awal_anggota, tgl_keluar_anggota,
           joined_at, suspended_at, suspension_reason,
           master_thp, take_home_pay, angsuran_lain_lain,
           bank_account_number, bank_name, user_id, created_at, updated_at
         FROM anggota
         ${whereSql}
         ORDER BY nama ASC, created_at ASC
         LIMIT ? OFFSET ?`
      )
        .bind(...bindings, limit, offset)
        .all<MemberRow>(),
    ]);

    const members = res.results ?? [];
    return jsonResponse(
      {
        members,
        total: Number(countRow?.total ?? members.length),
        page: pageParam,
        limit,
        offset,
      },
      200
    );
  }

  const res = await env.DB.prepare(
    `SELECT
       id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
       status, membership_status, tgl_awal_anggota, tgl_keluar_anggota,
       joined_at, suspended_at, suspension_reason,
       master_thp, take_home_pay, angsuran_lain_lain,
       bank_account_number, bank_name, user_id, created_at, updated_at
     FROM anggota
     ${whereSql}
     ORDER BY nama ASC, created_at ASC`
  )
    .bind(...bindings)
    .all<MemberRow>();

  const members = res.results ?? [];
  return jsonResponse({ members, total: members.length }, 200);
};

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const nrp = typeof body.nrp === 'string' ? body.nrp.trim() : '';
  const nama = typeof body.nama === 'string' ? body.nama.trim() : '';

  if (!nrp) {
    return jsonResponse({ error: 'NRP anggota wajib diisi.' }, 400);
  }
  if (!nama) {
    return jsonResponse({ error: 'Nama anggota wajib diisi.' }, 400);
  }

  const existing = await env.DB.prepare('SELECT id FROM anggota WHERE nrp = ? LIMIT 1')
    .bind(nrp)
    .first<{ id: string }>();
  if (existing) {
    return jsonResponse({ error: `Anggota dengan NRP '${nrp}' sudah terdaftar.` }, 409);
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const membershipStatus = normalizeMembershipStatus(body.membership_status, 'ACTIVE');
  const status = normalizeLegacyStatus(body.status, membershipStatus);
  const nomorReferensi =
    typeof body.nomor_referensi === 'string' && body.nomor_referensi.trim()
      ? body.nomor_referensi.trim()
      : null;
  const satker = normalizeSatker(body.satker);
  const tanggalLahir =
    typeof body.tanggal_lahir === 'string' && body.tanggal_lahir.trim()
      ? body.tanggal_lahir.trim()
      : null;
  const tglAwalAnggota =
    typeof body.tgl_awal_anggota === 'string' && body.tgl_awal_anggota.trim()
      ? body.tgl_awal_anggota.trim()
      : null;
  const createdAt =
    typeof body.created_at === 'string' && body.created_at.trim()
      ? body.created_at.trim()
      : tglAwalAnggota || nowIso;

  const masterThp = toIntRupiah(body.master_thp ?? body.thp, 0);
  const takeHomePay = toIntRupiah(body.take_home_pay ?? body.thp ?? body.master_thp, masterThp);
  const angsuranLainLain = toIntRupiah(body.angsuran_lain_lain, 0);
  const bankAccountNumber =
    typeof body.bank_account_number === 'string' && body.bank_account_number.trim()
      ? body.bank_account_number.trim()
      : null;
  const bankName =
    typeof body.bank_name === 'string' && body.bank_name.trim() ? body.bank_name.trim() : null;
  const suspendedAt =
    membershipStatus === 'SUSPENDED'
      ? typeof body.suspended_at === 'string' && body.suspended_at.trim()
        ? body.suspended_at.trim()
        : nowIso
      : null;
  const suspensionReason =
    typeof body.suspension_reason === 'string' && body.suspension_reason.trim()
      ? body.suspension_reason.trim()
      : null;

  const insertStmt = env.DB.prepare(
    `INSERT INTO anggota (
       id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
       status, membership_status, tgl_awal_anggota, joined_at,
       suspended_at, suspension_reason,
       master_thp, take_home_pay, angsuran_lain_lain,
       bank_account_number, bank_name, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    nomorReferensi,
    nrp,
    nama,
    satker,
    tanggalLahir,
    status,
    membershipStatus,
    tglAwalAnggota,
    createdAt,
    suspendedAt,
    suspensionReason,
    masterThp,
    takeHomePay,
    angsuranLainLain,
    bankAccountNumber,
    bankName,
    createdAt,
    nowIso
  );

  const isNewMemberActive =
    String(status || '').trim().toLowerCase() === 'aktif' &&
    String(membershipStatus || 'ACTIVE').trim().toUpperCase() === 'ACTIVE';

  const batchStmts: D1PreparedStatement[] = [
    insertStmt,
    bumpSyncVersionStmt(env.DB, 'anggota'),
  ];
  if (isNewMemberActive) {
    batchStmts.push(buildMemberCountDeltaUpdate(env.DB, { wajibUnpaidDelta: 1, nowIso }));
  }

  try {
    await env.DB.batch(batchStmts);
  } catch (batchErr) {
    // Fallback jika tabel dashboard_metrics belum tersedia pada environment/mock tertentu
    if (isNewMemberActive && batchStmts.length > 2) {
      await env.DB.batch([insertStmt, bumpSyncVersionStmt(env.DB, 'anggota')]);
      await safeRunDashboardStatement(
        buildMemberCountDeltaUpdate(env.DB, { wajibUnpaidDelta: 1, nowIso })
      );
    } else {
      throw batchErr;
    }
  }

  const [created, syncRow] = await Promise.all([
    env.DB.prepare('SELECT * FROM anggota WHERE id = ? LIMIT 1')
      .bind(id)
      .first<MemberRow>(),
    env.DB.prepare("SELECT version FROM sync_versions WHERE table_name = 'anggota' LIMIT 1")
      .first<{ version: number }>()
      .catch(() => null),
  ]);

  const syncVersion =
    syncRow && Number.isFinite(Number(syncRow.version)) ? Number(syncRow.version) : undefined;

  return jsonResponse({ success: true, member: created, sync_version: syncVersion }, 201);
};
