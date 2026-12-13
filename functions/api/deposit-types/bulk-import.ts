import {
  inferDepositUsageMode,
  isValidDepositUsageMode,
  type DepositUsageMode,
} from '../../../src/shared/engines/depositSummaryEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

const VALID_FREQUENCIES = new Set(['one_time', 'once', 'monthly', 'yearly', 'voluntary']);
const SUB_BATCH_SIZE = 60;

interface BulkDepositTypeInput {
  code: string;
  name: string;
  frequency_type: string;
  default_amount?: number;
  can_be_withdrawn?: boolean | number;
  usage_mode?: string;
  is_active?: boolean | number;
}

interface NormalizedDepositTypeItem {
  code: string;
  name: string;
  frequency_type: string;
  default_amount: number;
  can_be_withdrawn: 0 | 1;
  usage_mode: DepositUsageMode;
  is_active: 0 | 1;
}

function toFlag(val: unknown, fallback: 0 | 1): 0 | 1 {
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return val === 0 ? 0 : 1;
  return fallback;
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body || !Array.isArray(body.items)) {
    return jsonResponse({ error: 'Payload harus berisi array items.' }, 400);
  }

  const rawItems = body.items as BulkDepositTypeInput[];
  if (rawItems.length === 0) {
    return jsonResponse({ success: true, imported: 0, updated: 0, skipped: 0, total: 0 }, 200);
  }

  // Deduplikasi berdasarkan code uppercase (entri terakhir menang)
  const deduped = new Map<string, NormalizedDepositTypeItem>();
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    const code = typeof item?.code === 'string' ? item.code.trim().toUpperCase() : '';
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const freq =
      typeof item?.frequency_type === 'string'
        ? item.frequency_type.trim().toLowerCase()
        : '';

    if (!code || !name) {
      return jsonResponse(
        { error: `Baris ke-${i + 1}: kode dan nama jenis simpanan wajib diisi.` },
        400
      );
    }
    if (!VALID_FREQUENCIES.has(freq)) {
      return jsonResponse(
        { error: `Baris ke-${i + 1} (${code}): frequency_type '${freq}' tidak valid.` },
        400
      );
    }

    const hasExplicitUsageMode =
      item?.usage_mode !== undefined &&
      item?.usage_mode !== null &&
      !(typeof item.usage_mode === 'string' && item.usage_mode.trim() === '');

    if (hasExplicitUsageMode && !isValidDepositUsageMode(item.usage_mode)) {
      return jsonResponse(
        {
          error: `Baris ke-${i + 1} (${code}): usage_mode '${String(item.usage_mode)}' tidak valid.`,
        },
        400
      );
    }

    const usageMode = inferDepositUsageMode(
      code,
      typeof item?.usage_mode === 'string' ? item.usage_mode : null
    );
    const defaultAmount = Math.max(0, toIntRupiah(item.default_amount, 0));
    const canBeWithdrawn: 0 | 1 = hasExplicitUsageMode
      ? usageMode === 'TIDAK_DITARIK'
        ? 0
        : usageMode === 'PENCAIRAN_MASSAL'
          ? 1
          : toFlag(item.can_be_withdrawn, 0)
      : toFlag(item.can_be_withdrawn, usageMode === 'PENCAIRAN_MASSAL' ? 1 : 0);
    const isActive = toFlag(item.is_active, 1);

    deduped.set(code, {
      code,
      name,
      frequency_type: freq,
      default_amount: defaultAmount,
      can_be_withdrawn: canBeWithdrawn,
      usage_mode: usageMode,
      is_active: isActive,
    });
  }

  const items = Array.from(deduped.values());
  const codes = items.map((item) => item.code);

  // Cek kode yang sudah ada dalam batch <= 80 parameter untuk menghitung imported vs updated secara akurat
  const existingCodes = new Set<string>();
  for (let i = 0; i < codes.length; i += SUB_BATCH_SIZE) {
    const codeChunk = codes.slice(i, i + SUB_BATCH_SIZE);
    const placeholders = codeChunk.map(() => '?').join(', ');
    const res = await context.env.DB.prepare(
      `SELECT UPPER(code) AS code FROM deposit_types WHERE UPPER(code) IN (${placeholders})`
    )
      .bind(...codeChunk)
      .all<{ code: string }>();

    for (const row of res.results ?? []) {
      if (row.code) existingCodes.add(row.code.toUpperCase());
    }
  }

  const nowIso = new Date().toISOString();
  const upsertSql = `
    INSERT INTO deposit_types (
      id, code, name, frequency_type, default_amount, can_be_withdrawn, usage_mode, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name = excluded.name,
      frequency_type = excluded.frequency_type,
      default_amount = excluded.default_amount,
      can_be_withdrawn = excluded.can_be_withdrawn,
      usage_mode = excluded.usage_mode,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at
    WHERE
      deposit_types.name IS NOT excluded.name
      OR deposit_types.frequency_type IS NOT excluded.frequency_type
      OR deposit_types.default_amount IS NOT excluded.default_amount
      OR deposit_types.can_be_withdrawn IS NOT excluded.can_be_withdrawn
      OR COALESCE(deposit_types.usage_mode, 'TIDAK_DITARIK') IS NOT excluded.usage_mode
      OR deposit_types.is_active IS NOT excluded.is_active
  `;

  let imported = 0;
  let updated = 0;
  let skipped = 0;

  for (let i = 0; i < items.length; i += SUB_BATCH_SIZE) {
    const chunk = items.slice(i, i + SUB_BATCH_SIZE);
    const statements = chunk.map((item) =>
      context.env.DB.prepare(upsertSql).bind(
        crypto.randomUUID(),
        item.code,
        item.name,
        item.frequency_type,
        item.default_amount,
        item.can_be_withdrawn,
        item.usage_mode,
        item.is_active,
        nowIso,
        nowIso
      )
    );

    const results = await context.env.DB.batch(statements);
    results.forEach((res, idx) => {
      const item = chunk[idx];
      const changes = Number(res?.meta?.changes ?? 0);
      if (changes === 0) {
        skipped += 1;
      } else if (existingCodes.has(item.code)) {
        updated += 1;
      } else {
        imported += 1;
      }
    });
  }

  if (imported + updated > 0) {
    await bumpSyncVersion(context.env.DB, 'deposit_types');
  }

  return jsonResponse(
    {
      success: true,
      imported,
      updated,
      skipped,
      total: items.length,
    },
    200
  );
};
