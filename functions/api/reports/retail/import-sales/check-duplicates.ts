import { jsonResponse } from '../../../../lib/auth';
import { parseJsonBody } from '../../../../lib/d1Helpers';
import type { AppPagesFunction } from '../../../../lib/types';

const IN_CLAUSE_BATCH_SIZE = 80;

/**
 * Read-only endpoint to check which invoice numbers (`sales.sale_number`)
 * already exist in D1 before importing historical retail sales.
 * Queries in sub-batches of <= 80 bound parameters to stay within D1 limits.
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body || !Array.isArray(body.invoiceNumbers)) {
    return jsonResponse(
      { error: 'Payload tidak valid: invoiceNumbers harus berupa array.' },
      400
    );
  }

  // Optional date range metadata accepted for API forward-compatibility
  void body.minDate;
  void body.maxDate;

  const seen = new Set<string>();
  const uniqueInvoices: string[] = [];
  for (const raw of body.invoiceNumbers) {
    const normalized =
      typeof raw === 'string'
        ? raw.trim()
        : typeof raw === 'number' && Number.isFinite(raw)
          ? String(raw).trim()
          : '';
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    uniqueInvoices.push(normalized);
  }

  if (uniqueInvoices.length === 0) {
    return jsonResponse({ existingInvoices: [], existingCount: 0 }, 200);
  }

  const matchedSet = new Set<string>();

  for (let i = 0; i < uniqueInvoices.length; i += IN_CLAUSE_BATCH_SIZE) {
    const chunk = uniqueInvoices.slice(i, i + IN_CLAUSE_BATCH_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await env.DB.prepare(
      `SELECT sale_number FROM sales WHERE sale_number IN (${placeholders})`
    )
      .bind(...chunk)
      .all<{ sale_number: string | null }>();

    for (const row of res.results ?? []) {
      const saleNumber = String(row.sale_number ?? '').trim();
      if (saleNumber) {
        matchedSet.add(saleNumber);
      }
    }
  }

  const existingInvoices = uniqueInvoices.filter((invoiceNo) => matchedSet.has(invoiceNo));

  return jsonResponse(
    {
      existingInvoices,
      existingCount: existingInvoices.length,
    },
    200
  );
};
