import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';
  const nowIso = new Date().toISOString();

  // --------------------------------------------------------------------------
  // 1. BATCH UPDATE SATKER (In-memory dedup, dirty-check WHERE, zero audit_logs)
  // --------------------------------------------------------------------------
  if (action === 'update_satker') {
    const rawItems = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.updates)
        ? body.updates
        : null;

    if (!rawItems) {
      return jsonResponse({ error: 'Field items/updates harus berupa array.' }, 400);
    }

    const deduped = new Map<string, { id: string; nrp: string; satker: string | null }>();
    const errors: string[] = [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as { id?: unknown; nrp?: unknown; satker?: unknown };
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const nrp = typeof item.nrp === 'string' ? item.nrp.trim() : '';
      const satker = normalizeSatker(item.satker);

      if (!id && !nrp) {
        errors.push('Baris tanpa id atau nrp dilewati.');
        continue;
      }

      const key = id ? `id:${id}` : `nrp:${nrp}`;
      deduped.set(key, { id, nrp, satker });
    }

    const statements: D1PreparedStatement[] = [];
    for (const entry of deduped.values()) {
      if (entry.id) {
        statements.push(
          env.DB.prepare(
            "UPDATE anggota SET satker = ?, updated_at = ? WHERE id = ? AND COALESCE(satker, '') != COALESCE(?, '')"
          ).bind(entry.satker, nowIso, entry.id, entry.satker)
        );
      } else {
        statements.push(
          env.DB.prepare(
            "UPDATE anggota SET satker = ?, updated_at = ? WHERE nrp = ? AND COALESCE(satker, '') != COALESCE(?, '')"
          ).bind(entry.satker, nowIso, entry.nrp, entry.satker)
        );
      }
    }

    const results = await executeChunkedBatch(env.DB, statements, 60);
    const updatedCount = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);

    if (updatedCount > 0) {
      await bumpSyncVersion(env.DB, 'anggota');
    }

    return jsonResponse({ success: true, updatedCount, errors }, 200);
  }

  // --------------------------------------------------------------------------
  // 2. BATCH UPDATE SALARY / THP (In-memory dedup, dirty-check WHERE, zero audit_logs)
  // --------------------------------------------------------------------------
  if (action === 'update_salary') {
    const rawItems = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.updates)
        ? body.updates
        : null;

    if (!rawItems) {
      return jsonResponse({ error: 'Field items/updates harus berupa array.' }, 400);
    }

    type NormalizedSalaryItem = {
      id: string;
      nrp: string;
      hasThp: boolean;
      thpValue: number;
      hasAngsuran: boolean;
      angsuranValue: number;
      bankAccountNumber: string;
    };

    const deduped = new Map<string, NormalizedSalaryItem>();
    const errors: string[] = [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as {
        id?: unknown;
        nrp?: unknown;
        master_thp?: unknown;
        take_home_pay?: unknown;
        thp?: unknown;
        angsuran_lain_lain?: unknown;
        bank_account_number?: unknown;
        rekening_baru?: unknown;
        final_account_number?: unknown;
      };
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const nrp = typeof item.nrp === 'string' ? item.nrp.trim() : '';
      const hasThp =
        (item.master_thp !== undefined && item.master_thp !== null && String(item.master_thp).trim() !== '') ||
        (item.take_home_pay !== undefined && item.take_home_pay !== null && String(item.take_home_pay).trim() !== '') ||
        (item.thp !== undefined && item.thp !== null && String(item.thp).trim() !== '');
      const thpValue = toIntRupiah(item.master_thp ?? item.take_home_pay ?? item.thp, 0);
      const hasAngsuran =
        item.angsuran_lain_lain !== undefined &&
        item.angsuran_lain_lain !== null &&
        String(item.angsuran_lain_lain).trim() !== '';
      const angsuranValue = toIntRupiah(item.angsuran_lain_lain, 0);
      const rawBankAccount =
        item.bank_account_number ?? item.rekening_baru ?? item.final_account_number;
      const bankAccountNumber =
        typeof rawBankAccount === 'string' && rawBankAccount.trim()
          ? rawBankAccount.trim()
          : '';

      if (!id && !nrp) {
        errors.push('Baris gaji tanpa id atau nrp dilewati.');
        continue;
      }

      if (!hasThp && !hasAngsuran && !bankAccountNumber) {
        continue;
      }

      const key = id ? `id:${id}` : `nrp:${nrp}`;
      deduped.set(key, {
        id,
        nrp,
        hasThp,
        thpValue,
        hasAngsuran,
        angsuranValue,
        bankAccountNumber,
      });
    }

    const statements: D1PreparedStatement[] = [];
    for (const entry of deduped.values()) {
      const setClauses: string[] = [];
      const bindings: unknown[] = [];
      const dirtyConditions: string[] = [];
      const dirtyBindings: unknown[] = [];

      if (entry.hasThp) {
        setClauses.push('master_thp = ?', 'take_home_pay = ?');
        bindings.push(entry.thpValue, entry.thpValue);
        dirtyConditions.push('COALESCE(master_thp, 0) != ?', 'COALESCE(take_home_pay, 0) != ?');
        dirtyBindings.push(entry.thpValue, entry.thpValue);
      }
      if (entry.hasAngsuran) {
        setClauses.push('angsuran_lain_lain = ?');
        bindings.push(entry.angsuranValue);
        dirtyConditions.push('COALESCE(angsuran_lain_lain, 0) != ?');
        dirtyBindings.push(entry.angsuranValue);
      }
      if (entry.bankAccountNumber) {
        setClauses.push('bank_account_number = ?');
        bindings.push(entry.bankAccountNumber);
        dirtyConditions.push("COALESCE(bank_account_number, '') != ?");
        dirtyBindings.push(entry.bankAccountNumber);
      }

      if (setClauses.length === 0) {
        continue;
      }

      setClauses.push('updated_at = ?');
      bindings.push(nowIso);

      const dirtyClause = `AND (${dirtyConditions.join(' OR ')})`;

      if (entry.id) {
        bindings.push(entry.id, ...dirtyBindings);
        statements.push(
          env.DB.prepare(
            `UPDATE anggota SET ${setClauses.join(', ')} WHERE id = ? ${dirtyClause}`
          ).bind(...bindings)
        );
      } else {
        bindings.push(entry.nrp, ...dirtyBindings);
        statements.push(
          env.DB.prepare(
            `UPDATE anggota SET ${setClauses.join(', ')} WHERE nrp = ? ${dirtyClause}`
          ).bind(...bindings)
        );
      }
    }

    const results = await executeChunkedBatch(env.DB, statements, 60);
    const updatedCount = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);

    if (updatedCount > 0) {
      await bumpSyncVersion(env.DB, 'anggota');
    }

    return jsonResponse({ success: true, updatedCount, errors }, 200);
  }

  // --------------------------------------------------------------------------
  // 3. BATCH UPDATE LEBARAN RATE (Skip anggota SELECT when member_id supplied)
  // --------------------------------------------------------------------------
  if (action === 'update_lebaran_rate') {
    const rawItems = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.rates)
        ? body.rates
        : null;

    if (!rawItems) {
      return jsonResponse({ error: 'Field items/rates harus berupa array.' }, 400);
    }

    const needsNrpLookup = rawItems.some((raw) => {
      if (!raw || typeof raw !== 'object') return false;
      const item = raw as { member_id?: unknown };
      return !(typeof item.member_id === 'string' && item.member_id.trim());
    });

    const nrpToId = new Map<string, string>();
    if (needsNrpLookup) {
      const allMembersRes = await env.DB.prepare('SELECT id, nrp FROM anggota').all<{
        id: string;
        nrp: string;
      }>();
      for (const row of allMembersRes.results ?? []) {
        nrpToId.set(row.nrp.trim(), row.id);
      }
    }

    const deduped = new Map<
      string,
      {
        memberId: string;
        effectiveYear: number;
        effectiveMonth: number;
        monthlyRate: number;
        cycleLabel: string | null;
        notes: string | null;
      }
    >();
    const errors: string[] = [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as {
        member_id?: unknown;
        nrp?: unknown;
        effective_year?: unknown;
        effective_month?: unknown;
        monthly_rate?: unknown;
        cycle_label?: unknown;
        notes?: unknown;
      };

      const nrp = typeof item.nrp === 'string' ? item.nrp.trim() : '';
      const memberId =
        typeof item.member_id === 'string' && item.member_id.trim()
          ? item.member_id.trim()
          : nrpToId.get(nrp) || '';
      const effectiveYear = Math.trunc(Number(item.effective_year));
      const effectiveMonth = Math.trunc(Number(item.effective_month));
      const monthlyRate = toIntRupiah(item.monthly_rate, 0);

      if (!memberId) {
        errors.push(`Anggota tidak ditemukan untuk NRP '${nrp || '-'}'.`);
        continue;
      }
      if (!Number.isFinite(effectiveYear) || effectiveMonth < 1 || effectiveMonth > 12 || monthlyRate <= 0) {
        errors.push(`Tarif lebaran tidak valid untuk member ${memberId}.`);
        continue;
      }

      const cycleLabel =
        typeof item.cycle_label === 'string' && item.cycle_label.trim()
          ? item.cycle_label.trim()
          : null;
      const notes =
        typeof item.notes === 'string' && item.notes.trim() ? item.notes.trim() : null;

      deduped.set(`${memberId}:${effectiveYear}:${effectiveMonth}`, {
        memberId,
        effectiveYear,
        effectiveMonth,
        monthlyRate,
        cycleLabel,
        notes,
      });
    }

    const statements: D1PreparedStatement[] = Array.from(deduped.values()).map((entry) =>
      env.DB.prepare(
        `INSERT INTO member_lebaran_rates (
           id, member_id, effective_year, effective_month, monthly_rate,
           cycle_label, notes, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(member_id, effective_year, effective_month) DO UPDATE SET
           monthly_rate = excluded.monthly_rate,
           cycle_label = COALESCE(excluded.cycle_label, member_lebaran_rates.cycle_label),
           notes = COALESCE(excluded.notes, member_lebaran_rates.notes),
           updated_at = excluded.updated_at
         WHERE COALESCE(member_lebaran_rates.monthly_rate, 0) != excluded.monthly_rate
           OR COALESCE(member_lebaran_rates.cycle_label, '') != COALESCE(excluded.cycle_label, member_lebaran_rates.cycle_label, '')
           OR COALESCE(member_lebaran_rates.notes, '') != COALESCE(excluded.notes, member_lebaran_rates.notes, '')`
      ).bind(
        crypto.randomUUID(),
        entry.memberId,
        entry.effectiveYear,
        entry.effectiveMonth,
        entry.monthlyRate,
        entry.cycleLabel,
        entry.notes,
        data.user!.id,
        nowIso,
        nowIso
      )
    );

    const results = await executeChunkedBatch(env.DB, statements, 60);
    const updatedCount = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);

    if (updatedCount > 0) {
      await bumpSyncVersion(env.DB, 'savings_rate_tiers');
    }

    return jsonResponse({ success: true, updatedCount, errors }, 200);
  }

  // --------------------------------------------------------------------------
  // 4. BATCH IMPORT MEMBERS (True Upsert ON CONFLICT(nrp) + dirty-check, 0 SELECT, 0 audit_logs)
  // --------------------------------------------------------------------------
  if (action === 'import_members') {
    const rawItems = Array.isArray(body.members)
      ? body.members
      : Array.isArray(body.items)
        ? body.items
        : null;

    if (!rawItems) {
      return jsonResponse({ error: 'Field members/items harus berupa array.' }, 400);
    }

    type NormalizedMemberImport = {
      nrp: string;
      nama: string;
      nomorReferensi: string | null;
      satker: string | null;
      tanggalLahir: string | null;
      bankAccountNumber: string | null;
      hasThp: number;
      thp: number;
      tglAwal: string | null;
      createdAt: string;
    };

    const deduped = new Map<string, NormalizedMemberImport>();
    const errors: string[] = [];

    for (let idx = 0; idx < rawItems.length; idx++) {
      const raw = rawItems[idx];
      if (!raw || typeof raw !== 'object') {
        errors.push(`Baris #${idx + 1}: Format data tidak valid.`);
        continue;
      }

      const item = raw as Record<string, unknown>;
      const nrp = typeof item.nrp === 'string' ? item.nrp.trim() : '';
      const nama = typeof item.nama === 'string' ? item.nama.trim() : '';

      if (!nrp || !nama) {
        errors.push(`Baris #${idx + 1}: NRP dan Nama wajib diisi.`);
        continue;
      }

      const nomorReferensi =
        item.nomor_referensi !== undefined &&
        item.nomor_referensi !== null &&
        String(item.nomor_referensi).trim()
          ? String(item.nomor_referensi).trim()
          : null;
      const satker =
        item.satker !== undefined && item.satker !== null && String(item.satker).trim()
          ? normalizeSatker(item.satker)
          : null;
      const tanggalLahir =
        item.tanggal_lahir !== undefined &&
        item.tanggal_lahir !== null &&
        String(item.tanggal_lahir).trim()
          ? String(item.tanggal_lahir).trim()
          : null;
      const bankAccountNumber =
        item.bank_account_number !== undefined &&
        item.bank_account_number !== null &&
        String(item.bank_account_number).trim()
          ? String(item.bank_account_number).trim()
          : null;
      const hasThp = item.master_thp !== undefined || item.thp !== undefined ? 1 : 0;
      const thp = hasThp ? toIntRupiah(item.master_thp ?? item.thp, 0) : 0;
      const tglAwal =
        typeof item.tgl_awal_anggota === 'string' && item.tgl_awal_anggota.trim()
          ? item.tgl_awal_anggota.trim()
          : null;
      const createdAt =
        typeof item.created_at === 'string' && item.created_at.trim()
          ? item.created_at.trim()
          : tglAwal || nowIso;

      deduped.set(nrp, {
        nrp,
        nama,
        nomorReferensi,
        satker,
        tanggalLahir,
        bankAccountNumber,
        hasThp,
        thp,
        tglAwal,
        createdAt,
      });
    }

    const upsertSql = `INSERT INTO anggota (
         id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
         status, membership_status, tgl_awal_anggota, joined_at,
         master_thp, take_home_pay, bank_account_number, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'aktif', 'ACTIVE', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(nrp) DO UPDATE SET
         nama = excluded.nama,
         nomor_referensi = COALESCE(excluded.nomor_referensi, anggota.nomor_referensi),
         satker = COALESCE(excluded.satker, anggota.satker),
         tanggal_lahir = COALESCE(excluded.tanggal_lahir, anggota.tanggal_lahir),
         bank_account_number = COALESCE(excluded.bank_account_number, anggota.bank_account_number),
         master_thp = CASE WHEN ? = 1 THEN excluded.master_thp ELSE anggota.master_thp END,
         take_home_pay = CASE WHEN ? = 1 THEN excluded.take_home_pay ELSE anggota.take_home_pay END,
         updated_at = excluded.updated_at
       WHERE COALESCE(anggota.nama, '') != excluded.nama
         OR COALESCE(anggota.nomor_referensi, '') != COALESCE(excluded.nomor_referensi, anggota.nomor_referensi, '')
         OR COALESCE(anggota.satker, '') != COALESCE(excluded.satker, anggota.satker, '')
         OR COALESCE(anggota.tanggal_lahir, '') != COALESCE(excluded.tanggal_lahir, anggota.tanggal_lahir, '')
         OR COALESCE(anggota.bank_account_number, '') != COALESCE(excluded.bank_account_number, anggota.bank_account_number, '')
         OR (? = 1 AND (COALESCE(anggota.master_thp, 0) != excluded.master_thp OR COALESCE(anggota.take_home_pay, 0) != excluded.take_home_pay))`;

    const uniqueMembers = Array.from(deduped.values());
    const statements: D1PreparedStatement[] = uniqueMembers.map((m) =>
      env.DB.prepare(upsertSql).bind(
        crypto.randomUUID(),
        m.nomorReferensi,
        m.nrp,
        m.nama,
        m.satker,
        m.tanggalLahir,
        m.tglAwal,
        m.createdAt,
        m.thp,
        m.thp,
        m.bankAccountNumber,
        m.createdAt,
        nowIso,
        m.hasThp,
        m.hasThp,
        m.hasThp
      )
    );

    if (statements.length > 0) {
      const results = await executeChunkedBatch(env.DB, statements, 60);
      const totalChanges = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);
      if (totalChanges > 0) {
        await bumpSyncVersion(env.DB, 'anggota');
      }
      await safeRecalculateDashboardMetrics(env.DB);
    }

    const successCount = uniqueMembers.length;

    return jsonResponse(
      {
        success: true,
        totalProcessed: rawItems.length,
        successCount,
        failedCount: errors.length,
        errors,
      },
      200
    );
  }

  return jsonResponse(
    {
      error: `Action '${action}' tidak dikenal. Gunakan 'update_satker', 'update_salary', 'update_lebaran_rate', atau 'import_members'.`,
    },
    400
  );
};
