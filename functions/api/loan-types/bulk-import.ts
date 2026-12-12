import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody } from '../../lib/d1Helpers';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

const VALID_FINANCING_SCHEMES = new Set(['CASH_ZERO_INTEREST', 'GOODS_MARKUP']);
const SUB_BATCH_SIZE = 60;

interface BulkLoanTypeInput {
  code: string;
  name: string;
  financing_scheme?: string;
  max_duration_months: number;
  default_markup_percent?: number;
  is_active?: boolean | number;
}

interface NormalizedLoanTypeItem {
  code: string;
  name: string;
  financing_scheme: 'CASH_ZERO_INTEREST' | 'GOODS_MARKUP';
  max_duration_months: number;
  default_markup_percent: number;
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

  const rawItems = body.items as BulkLoanTypeInput[];
  if (rawItems.length === 0) {
    return jsonResponse({ success: true, imported: 0, updated: 0, skipped: 0, total: 0 }, 200);
  }

  // Deduplikasi berdasarkan code uppercase (entri terakhir menang)
  const deduped = new Map<string, NormalizedLoanTypeItem>();
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    const code = typeof item?.code === 'string' ? item.code.trim().toUpperCase() : '';
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const rawScheme =
      typeof item?.financing_scheme === 'string' && item.financing_scheme.trim()
        ? item.financing_scheme.trim().toUpperCase()
        : 'CASH_ZERO_INTEREST';

    if (!code || !name) {
      return jsonResponse(
        { error: `Baris ke-${i + 1}: kode dan nama jenis pinjaman wajib diisi.` },
        400
      );
    }
    if (!VALID_FINANCING_SCHEMES.has(rawScheme)) {
      return jsonResponse(
        {
          error: `Baris ke-${i + 1} (${code}): financing_scheme '${rawScheme}' tidak valid.`,
        },
        400
      );
    }

    const maxDurationMonths = Math.trunc(Number(item.max_duration_months));
    if (!Number.isFinite(maxDurationMonths) || maxDurationMonths < 1) {
      return jsonResponse(
        { error: `Baris ke-${i + 1} (${code}): max_duration_months harus bilangan bulat >= 1.` },
        400
      );
    }

    const scheme = rawScheme as 'CASH_ZERO_INTEREST' | 'GOODS_MARKUP';
    let defaultMarkupPercent = 0;
    if (scheme === 'GOODS_MARKUP' && item.default_markup_percent !== undefined) {
      const parsedMarkup = Number(item.default_markup_percent);
      if (!Number.isFinite(parsedMarkup) || parsedMarkup < 0) {
        return jsonResponse(
          { error: `Baris ke-${i + 1} (${code}): default_markup_percent tidak boleh negatif.` },
          400
        );
      }
      defaultMarkupPercent = Number(parsedMarkup.toFixed(2));
    }

    const isActive = toFlag(item.is_active, 1);

    deduped.set(code, {
      code,
      name,
      financing_scheme: scheme,
      max_duration_months: maxDurationMonths,
      default_markup_percent: defaultMarkupPercent,
      is_active: isActive,
    });
  }

  const items = Array.from(deduped.values());
  const codes = items.map((item) => item.code);

  // Cek kode yang sudah ada dalam batch <= 60 parameter untuk menghitung imported vs updated
  const existingCodes = new Set<string>();
  for (let i = 0; i < codes.length; i += SUB_BATCH_SIZE) {
    const codeChunk = codes.slice(i, i + SUB_BATCH_SIZE);
    const placeholders = codeChunk.map(() => '?').join(', ');
    const res = await context.env.DB.prepare(
      `SELECT UPPER(code) AS code FROM loan_types WHERE UPPER(code) IN (${placeholders})`
    )
      .bind(...codeChunk)
      .all<{ code: string }>();

    for (const row of res.results ?? []) {
      if (row.code) existingCodes.add(row.code.toUpperCase());
    }
  }

  const nowIso = new Date().toISOString();
  const upsertSql = `
    INSERT INTO loan_types (
      id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name = excluded.name,
      max_duration_months = excluded.max_duration_months,
      financing_scheme = excluded.financing_scheme,
      default_markup_percent = excluded.default_markup_percent,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at
    WHERE
      loan_types.name IS NOT excluded.name
      OR loan_types.max_duration_months IS NOT excluded.max_duration_months
      OR loan_types.financing_scheme IS NOT excluded.financing_scheme
      OR loan_types.default_markup_percent IS NOT excluded.default_markup_percent
      OR loan_types.is_active IS NOT excluded.is_active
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
        item.max_duration_months,
        item.financing_scheme,
        item.default_markup_percent,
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
    await bumpSyncVersion(context.env.DB, 'loan_types');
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
