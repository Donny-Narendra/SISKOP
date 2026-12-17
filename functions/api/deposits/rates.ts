import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface SavingsRateTierRow {
  id: string;
  deposit_type_code: string;
  start_year: number;
  start_month: number;
  end_year: number | null;
  end_month: number | null;
  monthly_rate: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface MemberLebaranRateRow {
  id: string;
  member_id: string;
  effective_year: number;
  effective_month: number;
  monthly_rate: number;
  cycle_label: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function formatRateTier(row: SavingsRateTierRow) {
  return {
    id: row.id,
    deposit_type_code: row.deposit_type_code,
    start_year: Number(row.start_year),
    start_month: Number(row.start_month),
    end_year: row.end_year !== null && row.end_year !== undefined ? Number(row.end_year) : null,
    end_month: row.end_month !== null && row.end_month !== undefined ? Number(row.end_month) : null,
    monthly_rate: Number(row.monthly_rate),
    notes: row.notes ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function formatMemberLebaranRate(row: MemberLebaranRateRow) {
  return {
    id: row.id,
    member_id: row.member_id,
    effective_year: Number(row.effective_year),
    effective_month: Number(row.effective_month),
    monthly_rate: Number(row.monthly_rate),
    cycle_label: row.cycle_label ?? null,
    notes: row.notes ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Math.trunc(Number(value));
  return Number.isFinite(num) ? num : null;
}

function isValidYear(year: number | null): year is number {
  return year !== null && Number.isInteger(year) && year >= 1900 && year <= 2100;
}

function isValidMonth(month: number | null): month is number {
  return month !== null && Number.isInteger(month) && month >= 1 && month <= 12;
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const scope = (url.searchParams.get('scope') || 'all').trim().toLowerCase();
  const depositTypeCode = (url.searchParams.get('deposit_type_code') || '').trim().toUpperCase();
  const memberId = (url.searchParams.get('member_id') || '').trim();

  if (scope !== 'all' && scope !== 'tiers' && scope !== 'member_lebaran') {
    return jsonResponse(
      { error: "Parameter scope tidak valid. Gunakan 'tiers', 'member_lebaran', atau 'all'." },
      400
    );
  }

  let tiers: ReturnType<typeof formatRateTier>[] = [];
  let memberRates: ReturnType<typeof formatMemberLebaranRate>[] = [];

  if (scope === 'all' || scope === 'tiers') {
    const tierWhere: string[] = [];
    const tierBindings: unknown[] = [];

    if (depositTypeCode) {
      tierWhere.push('UPPER(deposit_type_code) = ?');
      tierBindings.push(depositTypeCode);
    }

    const whereSql = tierWhere.length > 0 ? `WHERE ${tierWhere.join(' AND ')}` : '';
    const tiersRes = await env.DB.prepare(
      `SELECT id, deposit_type_code, start_year, start_month, end_year, end_month, monthly_rate, notes, created_at, updated_at
       FROM savings_rate_tiers
       ${whereSql}
       ORDER BY start_year ASC, start_month ASC`
    )
      .bind(...tierBindings)
      .all<SavingsRateTierRow>();

    tiers = (tiersRes.results ?? []).map(formatRateTier);
  }

  if (scope === 'all' || scope === 'member_lebaran') {
    const mlrWhere: string[] = [];
    const mlrBindings: unknown[] = [];

    if (memberId) {
      mlrWhere.push('member_id = ?');
      mlrBindings.push(memberId);
    }

    const whereSql = mlrWhere.length > 0 ? `WHERE ${mlrWhere.join(' AND ')}` : '';
    const mlrRes = await env.DB.prepare(
      `SELECT id, member_id, effective_year, effective_month, monthly_rate, cycle_label, notes, created_by, created_at, updated_at
       FROM member_lebaran_rates
       ${whereSql}
       ORDER BY effective_year DESC, effective_month DESC`
    )
      .bind(...mlrBindings)
      .all<MemberLebaranRateRow>();

    memberRates = (mlrRes.results ?? []).map(formatMemberLebaranRate);
  }

  return jsonResponse({ tiers, memberRates }, 200);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const target =
    typeof body.target === 'string' && body.target.trim()
      ? body.target.trim().toLowerCase()
      : 'tier';
  const nowIso = new Date().toISOString();

  if (target === 'tier') {
    const depositTypeCode =
      typeof body.deposit_type_code === 'string'
        ? body.deposit_type_code.trim().toUpperCase()
        : '';
    const startYear = parseOptionalInt(body.start_year);
    const startMonth = parseOptionalInt(body.start_month);
    const endYear = parseOptionalInt(body.end_year);
    const endMonth = parseOptionalInt(body.end_month);
    const monthlyRate = toIntRupiah(body.monthly_rate, 0);
    const notes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

    if (!depositTypeCode) {
      return jsonResponse({ error: 'deposit_type_code wajib diisi.' }, 400);
    }
    if (!isValidYear(startYear)) {
      return jsonResponse({ error: 'start_year tidak valid.' }, 400);
    }
    if (!isValidMonth(startMonth)) {
      return jsonResponse({ error: 'start_month harus bernilai 1 sampai 12.' }, 400);
    }
    if ((endYear === null) !== (endMonth === null)) {
      return jsonResponse(
        { error: 'end_year dan end_month harus diisi keduanya atau dikosongkan keduanya.' },
        400
      );
    }
    if (endYear !== null && !isValidYear(endYear)) {
      return jsonResponse({ error: 'end_year tidak valid.' }, 400);
    }
    if (endMonth !== null && !isValidMonth(endMonth)) {
      return jsonResponse({ error: 'end_month harus bernilai 1 sampai 12.' }, 400);
    }
    if (endYear !== null && endMonth !== null) {
      if (endYear * 12 + endMonth < startYear * 12 + startMonth) {
        return jsonResponse(
          { error: 'Periode akhir tier tidak boleh lebih awal dari periode mulai.' },
          400
        );
      }
    }
    if (monthlyRate <= 0) {
      return jsonResponse({ error: 'monthly_rate harus lebih besar dari 0.' }, 400);
    }

    const id =
      typeof body.id === 'string' && body.id.trim() ? body.id.trim() : crypto.randomUUID();

    const insertStmt = context.env.DB.prepare(
      `INSERT INTO savings_rate_tiers (
         id, deposit_type_code, start_year, start_month, end_year, end_month, monthly_rate, notes, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      depositTypeCode,
      startYear,
      startMonth,
      endYear,
      endMonth,
      monthlyRate,
      notes,
      nowIso,
      nowIso
    );

    await context.env.DB.batch([
      insertStmt,
      bumpSyncVersionStmt(context.env.DB, 'savings_rate_tiers'),
    ]);

    const created = await context.env.DB.prepare(
      'SELECT * FROM savings_rate_tiers WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<SavingsRateTierRow>();

    const formatted = created ? formatRateTier(created) : null;

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'savings_rate_tiers',
      recordId: id,
      action: 'INSERT',
      newData: formatted,
      notes: `Penambahan tier tarif ${depositTypeCode} Rp ${monthlyRate.toLocaleString('id-ID')} mulai ${startMonth}/${startYear}`,
    });

    return jsonResponse({ success: true, tier: formatted }, 201);
  }

  if (target === 'member_lebaran') {
    const memberId = typeof body.member_id === 'string' ? body.member_id.trim() : '';
    const effectiveYear = parseOptionalInt(body.effective_year);
    const effectiveMonth = parseOptionalInt(body.effective_month);
    const monthlyRate = toIntRupiah(body.monthly_rate, 0);
    const cycleLabel =
      typeof body.cycle_label === 'string' && body.cycle_label.trim()
        ? body.cycle_label.trim()
        : null;
    const notes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

    if (!memberId) {
      return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
    }
    if (!isValidYear(effectiveYear)) {
      return jsonResponse({ error: 'effective_year tidak valid.' }, 400);
    }
    if (!isValidMonth(effectiveMonth)) {
      return jsonResponse({ error: 'effective_month harus bernilai 1 sampai 12.' }, 400);
    }
    if (monthlyRate <= 0) {
      return jsonResponse({ error: 'monthly_rate harus lebih besar dari 0.' }, 400);
    }

    const memberExists = await context.env.DB.prepare(
      'SELECT id FROM anggota WHERE id = ? LIMIT 1'
    )
      .bind(memberId)
      .first<{ id: string }>();
    if (!memberExists) {
      return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
    }

    const existing = await context.env.DB.prepare(
      'SELECT * FROM member_lebaran_rates WHERE member_id = ? AND effective_year = ? AND effective_month = ? LIMIT 1'
    )
      .bind(memberId, effectiveYear, effectiveMonth)
      .first<MemberLebaranRateRow>();

    const id = existing?.id || crypto.randomUUID();

    const upsertLebaranStmt = context.env.DB.prepare(
      `INSERT INTO member_lebaran_rates (
         id, member_id, effective_year, effective_month, monthly_rate,
         cycle_label, notes, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(member_id, effective_year, effective_month) DO UPDATE SET
         monthly_rate = excluded.monthly_rate,
         cycle_label = excluded.cycle_label,
         notes = excluded.notes,
         updated_at = excluded.updated_at
       WHERE member_lebaran_rates.monthly_rate IS NOT excluded.monthly_rate
         OR member_lebaran_rates.cycle_label IS NOT excluded.cycle_label
         OR member_lebaran_rates.notes IS NOT excluded.notes`
    ).bind(
      id,
      memberId,
      effectiveYear,
      effectiveMonth,
      monthlyRate,
      cycleLabel,
      notes,
      actor.id,
      nowIso,
      nowIso
    );

    await context.env.DB.batch([
      upsertLebaranStmt,
      bumpSyncVersionStmt(context.env.DB, 'savings_rate_tiers'),
    ]);

    const saved = await context.env.DB.prepare(
      'SELECT * FROM member_lebaran_rates WHERE member_id = ? AND effective_year = ? AND effective_month = ? LIMIT 1'
    )
      .bind(memberId, effectiveYear, effectiveMonth)
      .first<MemberLebaranRateRow>();

    const formatted = saved ? formatMemberLebaranRate(saved) : null;

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'member_lebaran_rates',
      recordId: memberId,
      entityName: 'member_lebaran_rates',
      entityId: formatted?.id ?? id,
      action: 'SET_MEMBER_LEBARAN_RATE',
      oldData: existing ? formatMemberLebaranRate(existing) : null,
      newData: formatted,
      notes:
        notes ||
        cycleLabel ||
        `Penetapan Simpanan Lebaran pribadi Rp ${monthlyRate.toLocaleString('id-ID')} mulai ${effectiveMonth}/${effectiveYear}`,
    });

    return jsonResponse({ success: true, memberRate: formatted }, existing ? 200 : 201);
  }

  return jsonResponse(
    { error: "Target tidak valid. Gunakan 'tier' atau 'member_lebaran'." },
    400
  );
};

async function handleUpdateRate(
  context: Parameters<AppPagesFunction>[0]
): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const url = new URL(context.request.url);
  const rawId = body.id ?? url.searchParams.get('id');
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id) {
    return jsonResponse({ error: 'Parameter id wajib diisi.' }, 400);
  }

  const rawTarget = body.target ?? url.searchParams.get('target') ?? 'tier';
  const target = typeof rawTarget === 'string' ? rawTarget.trim().toLowerCase() : 'tier';
  const nowIso = new Date().toISOString();

  if (target === 'tier') {
    const existing = await context.env.DB.prepare(
      'SELECT * FROM savings_rate_tiers WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<SavingsRateTierRow>();

    if (!existing) {
      return jsonResponse({ error: 'Tier tarif simpanan tidak ditemukan.' }, 404);
    }

    const nextCode =
      typeof body.deposit_type_code === 'string' && body.deposit_type_code.trim()
        ? body.deposit_type_code.trim().toUpperCase()
        : existing.deposit_type_code;

    const nextStartYear =
      body.start_year !== undefined ? parseOptionalInt(body.start_year) : existing.start_year;
    const nextStartMonth =
      body.start_month !== undefined ? parseOptionalInt(body.start_month) : existing.start_month;

    const hasEndYear = Object.prototype.hasOwnProperty.call(body, 'end_year');
    const hasEndMonth = Object.prototype.hasOwnProperty.call(body, 'end_month');
    const nextEndYear = hasEndYear ? parseOptionalInt(body.end_year) : existing.end_year;
    const nextEndMonth = hasEndMonth ? parseOptionalInt(body.end_month) : existing.end_month;

    const nextMonthlyRate =
      body.monthly_rate !== undefined
        ? toIntRupiah(body.monthly_rate, 0)
        : Number(existing.monthly_rate);

    const nextNotes = Object.prototype.hasOwnProperty.call(body, 'notes')
      ? typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : null
      : existing.notes;

    if (!isValidYear(nextStartYear)) {
      return jsonResponse({ error: 'start_year tidak valid.' }, 400);
    }
    if (!isValidMonth(nextStartMonth)) {
      return jsonResponse({ error: 'start_month harus bernilai 1 sampai 12.' }, 400);
    }
    if ((nextEndYear === null) !== (nextEndMonth === null)) {
      return jsonResponse(
        { error: 'end_year dan end_month harus diisi keduanya atau dikosongkan keduanya.' },
        400
      );
    }
    if (nextEndYear !== null && !isValidYear(nextEndYear)) {
      return jsonResponse({ error: 'end_year tidak valid.' }, 400);
    }
    if (nextEndMonth !== null && !isValidMonth(nextEndMonth)) {
      return jsonResponse({ error: 'end_month harus bernilai 1 sampai 12.' }, 400);
    }
    if (nextEndYear !== null && nextEndMonth !== null) {
      if (nextEndYear * 12 + nextEndMonth < nextStartYear * 12 + nextStartMonth) {
        return jsonResponse(
          { error: 'Periode akhir tier tidak boleh lebih awal dari periode mulai.' },
          400
        );
      }
    }
    if (nextMonthlyRate <= 0) {
      return jsonResponse({ error: 'monthly_rate harus lebih besar dari 0.' }, 400);
    }

    const updateStmt = context.env.DB.prepare(
      `UPDATE savings_rate_tiers
       SET deposit_type_code = ?, start_year = ?, start_month = ?,
           end_year = ?, end_month = ?, monthly_rate = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      nextCode,
      nextStartYear,
      nextStartMonth,
      nextEndYear,
      nextEndMonth,
      nextMonthlyRate,
      nextNotes,
      nowIso,
      id
    );

    await context.env.DB.batch([
      updateStmt,
      bumpSyncVersionStmt(context.env.DB, 'savings_rate_tiers'),
    ]);

    const updated = await context.env.DB.prepare(
      'SELECT * FROM savings_rate_tiers WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<SavingsRateTierRow>();

    const formatted = updated ? formatRateTier(updated) : null;

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'savings_rate_tiers',
      recordId: id,
      action: 'UPDATE',
      oldData: formatRateTier(existing),
      newData: formatted,
      notes: `Pembaruan tier tarif ${nextCode} (${nextStartMonth}/${nextStartYear})`,
    });

    return jsonResponse({ success: true, tier: formatted }, 200);
  }

  if (target === 'member_lebaran') {
    const existing = await context.env.DB.prepare(
      'SELECT * FROM member_lebaran_rates WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<MemberLebaranRateRow>();

    if (!existing) {
      return jsonResponse({ error: 'Ketentuan tarif Lebaran anggota tidak ditemukan.' }, 404);
    }

    const nextYear =
      body.effective_year !== undefined
        ? parseOptionalInt(body.effective_year)
        : existing.effective_year;
    const nextMonth =
      body.effective_month !== undefined
        ? parseOptionalInt(body.effective_month)
        : existing.effective_month;
    const nextRate =
      body.monthly_rate !== undefined
        ? toIntRupiah(body.monthly_rate, 0)
        : Number(existing.monthly_rate);
    const nextCycleLabel = Object.prototype.hasOwnProperty.call(body, 'cycle_label')
      ? typeof body.cycle_label === 'string' && body.cycle_label.trim()
        ? body.cycle_label.trim()
        : null
      : existing.cycle_label;
    const nextNotes = Object.prototype.hasOwnProperty.call(body, 'notes')
      ? typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : null
      : existing.notes;

    if (!isValidYear(nextYear)) {
      return jsonResponse({ error: 'effective_year tidak valid.' }, 400);
    }
    if (!isValidMonth(nextMonth)) {
      return jsonResponse({ error: 'effective_month harus bernilai 1 sampai 12.' }, 400);
    }
    if (nextRate <= 0) {
      return jsonResponse({ error: 'monthly_rate harus lebih besar dari 0.' }, 400);
    }

    const duplicate = await context.env.DB.prepare(
      'SELECT id FROM member_lebaran_rates WHERE member_id = ? AND effective_year = ? AND effective_month = ? AND id != ? LIMIT 1'
    )
      .bind(existing.member_id, nextYear, nextMonth, id)
      .first<{ id: string }>();

    if (duplicate) {
      return jsonResponse(
        { error: `Sudah ada ketentuan tarif untuk periode ${nextMonth}/${nextYear}.` },
        409
      );
    }

    const updateLebaranStmt = context.env.DB.prepare(
      `UPDATE member_lebaran_rates
       SET effective_year = ?, effective_month = ?, monthly_rate = ?,
           cycle_label = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    ).bind(nextYear, nextMonth, nextRate, nextCycleLabel, nextNotes, nowIso, id);

    await context.env.DB.batch([
      updateLebaranStmt,
      bumpSyncVersionStmt(context.env.DB, 'savings_rate_tiers'),
    ]);

    const updated = await context.env.DB.prepare(
      'SELECT * FROM member_lebaran_rates WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<MemberLebaranRateRow>();

    const formatted = updated ? formatMemberLebaranRate(updated) : null;

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'member_lebaran_rates',
      recordId: existing.member_id,
      entityName: 'member_lebaran_rates',
      entityId: id,
      action: 'UPDATE',
      oldData: formatMemberLebaranRate(existing),
      newData: formatted,
      notes: `Pembaruan tarif Simpanan Lebaran pribadi (${nextMonth}/${nextYear})`,
    });

    return jsonResponse({ success: true, memberRate: formatted }, 200);
  }

  return jsonResponse(
    { error: "Target tidak valid. Gunakan 'tier' atau 'member_lebaran'." },
    400
  );
}

export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpdateRate(context);
};

export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpdateRate(context);
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const url = new URL(context.request.url);
  const queryId = (url.searchParams.get('id') || '').trim();
  const queryTarget = (url.searchParams.get('target') || '').trim().toLowerCase();

  let body: Record<string, unknown> | null = null;
  if (!queryId || !queryTarget) {
    body = await parseJsonBody(context.request);
  }

  const rawId = queryId || body?.id;
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id) {
    return jsonResponse({ error: 'Parameter id wajib diisi.' }, 400);
  }

  const rawTarget = queryTarget || body?.target || 'tier';
  const target = typeof rawTarget === 'string' ? rawTarget.trim().toLowerCase() : 'tier';

  if (target === 'tier') {
    const existing = await context.env.DB.prepare(
      'SELECT * FROM savings_rate_tiers WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<SavingsRateTierRow>();

    if (!existing) {
      return jsonResponse({ error: 'Tier tarif simpanan tidak ditemukan.' }, 404);
    }

    const deleteStmt = context.env.DB.prepare(
      'DELETE FROM savings_rate_tiers WHERE id = ?'
    ).bind(id);

    await context.env.DB.batch([
      deleteStmt,
      bumpSyncVersionStmt(context.env.DB, 'savings_rate_tiers'),
    ]);

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'savings_rate_tiers',
      recordId: id,
      action: 'DELETE',
      oldData: formatRateTier(existing),
      notes: `Penghapusan tier tarif ${existing.deposit_type_code} (${existing.start_month}/${existing.start_year})`,
    });

    return jsonResponse({ success: true }, 200);
  }

  if (target === 'member_lebaran') {
    const existing = await context.env.DB.prepare(
      'SELECT * FROM member_lebaran_rates WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<MemberLebaranRateRow>();

    if (!existing) {
      return jsonResponse({ error: 'Ketentuan tarif Lebaran anggota tidak ditemukan.' }, 404);
    }

    await context.env.DB.batch([
      context.env.DB.prepare('DELETE FROM member_lebaran_rates WHERE id = ?').bind(id),
      bumpSyncVersionStmt(context.env.DB, 'savings_rate_tiers'),
    ]);

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'member_lebaran_rates',
      recordId: existing.member_id,
      entityName: 'member_lebaran_rates',
      entityId: id,
      action: 'DELETE',
      oldData: formatMemberLebaranRate(existing),
      notes: `Penghapusan ketentuan tarif Lebaran anggota (${existing.effective_month}/${existing.effective_year})`,
    });

    return jsonResponse({ success: true }, 200);
  }

  return jsonResponse(
    { error: "Target tidak valid. Gunakan 'tier' atau 'member_lebaran'." },
    400
  );
};
