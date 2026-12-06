/**
 * Shared Cloudflare D1 helpers for chunked batch writes, accounting period dates,
 * Jakarta (WIB) date formatting, and exact integer Rupiah coercion.
 */

export async function executeChunkedBatch(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = 40
): Promise<D1Result[]> {
  if (!statements.length) {
    return [];
  }

  const safeChunkSize = Math.max(1, Math.floor(chunkSize));
  const allResults: D1Result[] = [];

  for (let i = 0; i < statements.length; i += safeChunkSize) {
    const chunk = statements.slice(i, i + safeChunkSize);
    const chunkResults = await db.batch(chunk);
    allResults.push(...chunkResults);
  }

  return allResults;
}

/**
 * Returns the last calendar day of a given accounting period as 'YYYY-MM-DD'.
 * Example: getEffectivePeriodDateIso(2026, 1) -> '2026-01-31'
 */
export function getEffectivePeriodDateIso(periodYear: number, periodMonth: number): string {
  const year = Math.trunc(Number(periodYear));
  const month = Math.trunc(Number(periodMonth));

  if (!Number.isFinite(year) || year < 1900 || year > 2100 || !Number.isFinite(month) || month < 1 || month > 12) {
    return getTodayJakartaIso();
  }

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  const dd = String(lastDay).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

/**
 * Returns today's date in Asia/Jakarta (WIB, UTC+7) formatted as 'YYYY-MM-DD'.
 */
export function getTodayJakartaIso(now: Date = new Date()): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback to fixed UTC+7 offset calculation
  }

  const wibDate = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const year = wibDate.getUTCFullYear();
  const month = String(wibDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(wibDate.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Converts a numeric or string Rupiah input into a safe integer (no floating-point drift).
 */
export function toIntRupiah(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value) : fallback;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[^\d.-]/g, '');
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
}

/**
 * Normalizes a Satker value to trimmed UPPERCASE string or null when blank.
 */
export function normalizeSatker(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  return trimmed.toUpperCase();
}

export async function parseJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}
