import { writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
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
  // 1. BATCH UPDATE SATKER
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

    const statements: D1PreparedStatement[] = [];
    const errors: string[] = [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as { id?: unknown; nrp?: unknown; satker?: unknown };
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const nrp = typeof item.nrp === 'string' ? item.nrp.trim() : '';
      const satker = normalizeSatker(item.satker);

      if (id) {
        statements.push(
          env.DB.prepare(
            "UPDATE anggota SET satker = ?, updated_at = ? WHERE id = ? AND COALESCE(satker, '') != COALESCE(?, '')"
          ).bind(satker, nowIso, id, satker)
        );
      } else if (nrp) {
        statements.push(
          env.DB.prepare(
            "UPDATE anggota SET satker = ?, updated_at = ? WHERE nrp = ? AND COALESCE(satker, '') != COALESCE(?, '')"
          ).bind(satker, nowIso, nrp, satker)
        );
      } else {
        errors.push('Baris tanpa id atau nrp dilewati.');
      }
    }

    const results = await executeChunkedBatch(env.DB, statements, 40);
    const updatedCount = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'anggota',
      recordId: 'batch-satker',
      action: 'BATCH_UPDATE_SATKER',
      newData: { requestedCount: statements.length, updatedCount },
      notes: `Update massal satker untuk ${updatedCount} anggota`,
    });

    return jsonResponse({ success: true, updatedCount, errors }, 200);
  }

  // --------------------------------------------------------------------------
  // 2. BATCH UPDATE SALARY / THP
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

    const statements: D1PreparedStatement[] = [];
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

      const setClauses: string[] = [];
      const bindings: unknown[] = [];
      const dirtyConditions: string[] = [];
      const dirtyBindings: unknown[] = [];

      if (hasThp) {
        setClauses.push('master_thp = ?', 'take_home_pay = ?');
        bindings.push(thpValue, thpValue);
        dirtyConditions.push('COALESCE(master_thp, 0) != ?', 'COALESCE(take_home_pay, 0) != ?');
        dirtyBindings.push(thpValue, thpValue);
      }
      if (hasAngsuran) {
        setClauses.push('angsuran_lain_lain = ?');
        bindings.push(angsuranValue);
        dirtyConditions.push('COALESCE(angsuran_lain_lain, 0) != ?');
        dirtyBindings.push(angsuranValue);
      }
      if (bankAccountNumber) {
        setClauses.push('bank_account_number = ?');
        bindings.push(bankAccountNumber);
        dirtyConditions.push("COALESCE(bank_account_number, '') != ?");
        dirtyBindings.push(bankAccountNumber);
      }

      if (setClauses.length === 0) {
        continue;
      }

      setClauses.push('updated_at = ?');
      bindings.push(nowIso);

      const dirtyClause = `AND (${dirtyConditions.join(' OR ')})`;

      if (id) {
        bindings.push(id, ...dirtyBindings);
        statements.push(
          env.DB.prepare(
            `UPDATE anggota SET ${setClauses.join(', ')} WHERE id = ? ${dirtyClause}`
          ).bind(...bindings)
        );
      } else {
        bindings.push(nrp, ...dirtyBindings);
        statements.push(
          env.DB.prepare(
            `UPDATE anggota SET ${setClauses.join(', ')} WHERE nrp = ? ${dirtyClause}`
          ).bind(...bindings)
        );
      }
    }

    const results = await executeChunkedBatch(env.DB, statements, 40);
    const updatedCount = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'anggota',
      recordId: 'batch-salary',
      action: 'BATCH_UPDATE_SALARY',
      newData: { requestedCount: statements.length, updatedCount },
      notes: `Update massal gaji/THP untuk ${updatedCount} anggota`,
    });

    return jsonResponse({ success: true, updatedCount, errors }, 200);
  }

  // --------------------------------------------------------------------------
  // 3. BATCH UPDATE LEBARAN RATE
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

    // Build NRP -> member_id map for items that only supply nrp
    const allMembersRes = await env.DB.prepare('SELECT id, nrp FROM anggota').all<{
      id: string;
      nrp: string;
    }>();
    const nrpToId = new Map<string, string>();
    for (const row of allMembersRes.results ?? []) {
      nrpToId.set(row.nrp.trim(), row.id);
    }

    const statements: D1PreparedStatement[] = [];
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

      statements.push(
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
          memberId,
          effectiveYear,
          effectiveMonth,
          monthlyRate,
          cycleLabel,
          notes,
          data.user.id,
          nowIso,
          nowIso
        )
      );
    }

    const results = await executeChunkedBatch(env.DB, statements, 40);
    const updatedCount = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'member_lebaran_rates',
      recordId: 'batch-lebaran-rate',
      action: 'BATCH_UPDATE_LEBARAN_RATE',
      newData: { updatedCount },
      notes: `Update massal tarif simpanan lebaran untuk ${updatedCount} anggota`,
    });

    return jsonResponse({ success: true, updatedCount, errors }, 200);
  }

  // --------------------------------------------------------------------------
  // 4. BATCH IMPORT MEMBERS (UPSERT WITHOUT OVERWRITING OMITTED FIELDS)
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

    const existingRes = await env.DB.prepare('SELECT id, nrp FROM anggota').all<{
      id: string;
      nrp: string;
    }>();
    const existingByNrp = new Map<string, string>();
    for (const row of existingRes.results ?? []) {
      existingByNrp.set(row.nrp.trim(), row.id);
    }

    const statements: D1PreparedStatement[] = [];
    const errors: string[] = [];
    let successCount = 0;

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

      const existingId = existingByNrp.get(nrp);

      if (existingId) {
        // Update ONLY explicitly provided fields so omitted columns are preserved
        const setClauses: string[] = ['nama = ?', 'updated_at = ?'];
        const bindings: unknown[] = [nama, nowIso];
        const dirtyConditions: string[] = ["COALESCE(nama, '') != ?"];
        const dirtyBindings: unknown[] = [nama];

        if (item.nomor_referensi !== undefined && item.nomor_referensi !== null && String(item.nomor_referensi).trim()) {
          const val = String(item.nomor_referensi).trim();
          setClauses.push('nomor_referensi = ?');
          bindings.push(val);
          dirtyConditions.push("COALESCE(nomor_referensi, '') != ?");
          dirtyBindings.push(val);
        }
        if (item.satker !== undefined && item.satker !== null && String(item.satker).trim()) {
          const val = normalizeSatker(item.satker);
          setClauses.push('satker = ?');
          bindings.push(val);
          dirtyConditions.push("COALESCE(satker, '') != COALESCE(?, '')");
          dirtyBindings.push(val);
        }
        if (item.tanggal_lahir !== undefined && item.tanggal_lahir !== null && String(item.tanggal_lahir).trim()) {
          const val = String(item.tanggal_lahir).trim();
          setClauses.push('tanggal_lahir = ?');
          bindings.push(val);
          dirtyConditions.push("COALESCE(tanggal_lahir, '') != ?");
          dirtyBindings.push(val);
        }
        if (item.bank_account_number !== undefined && item.bank_account_number !== null && String(item.bank_account_number).trim()) {
          const val = String(item.bank_account_number).trim();
          setClauses.push('bank_account_number = ?');
          bindings.push(val);
          dirtyConditions.push("COALESCE(bank_account_number, '') != ?");
          dirtyBindings.push(val);
        }
        if (item.master_thp !== undefined || item.thp !== undefined) {
          const thp = toIntRupiah(item.master_thp ?? item.thp, 0);
          setClauses.push('master_thp = ?', 'take_home_pay = ?');
          bindings.push(thp, thp);
          dirtyConditions.push('COALESCE(master_thp, 0) != ?', 'COALESCE(take_home_pay, 0) != ?');
          dirtyBindings.push(thp, thp);
        }

        bindings.push(existingId, ...dirtyBindings);
        statements.push(
          env.DB.prepare(
            `UPDATE anggota SET ${setClauses.join(', ')} WHERE id = ? AND (${dirtyConditions.join(' OR ')})`
          ).bind(...bindings)
        );
      } else {
        const newId = crypto.randomUUID();
        existingByNrp.set(nrp, newId);
        const nomorReferensi =
          typeof item.nomor_referensi === 'string' && item.nomor_referensi.trim()
            ? item.nomor_referensi.trim()
            : null;
        const satker = normalizeSatker(item.satker);
        const tanggalLahir =
          typeof item.tanggal_lahir === 'string' && item.tanggal_lahir.trim()
            ? item.tanggal_lahir.trim()
            : null;
        const bankAccountNumber =
          typeof item.bank_account_number === 'string' && item.bank_account_number.trim()
            ? item.bank_account_number.trim()
            : null;
        const thp = toIntRupiah(item.master_thp ?? item.thp, 0);
        const tglAwal =
          typeof item.tgl_awal_anggota === 'string' && item.tgl_awal_anggota.trim()
            ? item.tgl_awal_anggota.trim()
            : null;
        const createdAt =
          typeof item.created_at === 'string' && item.created_at.trim()
            ? item.created_at.trim()
            : tglAwal || nowIso;

        statements.push(
          env.DB.prepare(
            `INSERT INTO anggota (
               id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
               status, membership_status, tgl_awal_anggota, joined_at,
               master_thp, take_home_pay, bank_account_number, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'aktif', 'ACTIVE', ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            newId,
            nomorReferensi,
            nrp,
            nama,
            satker,
            tanggalLahir,
            tglAwal,
            createdAt,
            thp,
            thp,
            bankAccountNumber,
            createdAt,
            nowIso
          )
        );
      }
      successCount += 1;
    }

    await executeChunkedBatch(env.DB, statements, 40);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'anggota',
      recordId: 'batch-import',
      action: 'BATCH_IMPORT_MEMBERS',
      newData: { totalProcessed: rawItems.length, successCount, failedCount: errors.length },
      notes: `Impor massal ${successCount} anggota ke Cloudflare D1`,
    });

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
