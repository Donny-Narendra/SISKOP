import { requireAdmin, writeAuditLog } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import { getTodayJakartaIso, parseJsonBody } from '../../../lib/d1Helpers';
import { recalculateFiscalSummariesFrom } from '../../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../../lib/types';

function parseOptionalIntParam(
  raw: unknown,
  defaultValue: number
): { ok: true; value: number } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: defaultValue };
  }
  if (typeof raw === 'boolean') {
    return { ok: false };
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;

  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const denied = requireAdmin(context);
  if (denied) return denied;

  let body: Record<string, unknown> = {};
  if (typeof request.text === 'function') {
    const rawText = await request.text().catch(() => '');
    if (rawText.trim() !== '') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse({ error: 'Payload JSON harus berupa objek.' }, 400);
      }
      body = parsed as Record<string, unknown>;
    }
  } else {
    body = (await parseJsonBody(request)) ?? {};
  }

  const todayWib = getTodayJakartaIso();
  const currentWibYear = Number(todayWib.slice(0, 4));
  const currentWibMonth = Number(todayWib.slice(5, 7));

  const yearRes = parseOptionalIntParam(body.fiscalYear, currentWibYear);
  if (!yearRes.ok || yearRes.value < 2000 || yearRes.value > 2100) {
    return jsonResponse(
      { error: 'Tahun fiskal (fiscalYear) wajib bilangan bulat antara 2000 dan 2100.' },
      400
    );
  }
  const fiscalYear = yearRes.value;

  const fromRes = parseOptionalIntParam(body.fromMonth, 1);
  const defaultToMonth = fiscalYear < currentWibYear ? 12 : currentWibMonth;
  const toRes = parseOptionalIntParam(body.toMonth, defaultToMonth);

  if (
    !fromRes.ok ||
    fromRes.value < 1 ||
    fromRes.value > 12 ||
    !toRes.ok ||
    toRes.value < 1 ||
    toRes.value > 12
  ) {
    return jsonResponse(
      { error: 'Bulan awal (fromMonth) dan bulan akhir (toMonth) wajib bilangan bulat 1..12.' },
      400
    );
  }

  const fromMonth = fromRes.value;
  const toMonth = toRes.value;

  if (fromMonth > toMonth) {
    return jsonResponse(
      { error: 'Bulan awal (fromMonth) tidak boleh melebihi bulan akhir (toMonth).' },
      400
    );
  }

  const summaries = await recalculateFiscalSummariesFrom(
    env.DB,
    fiscalYear,
    fromMonth,
    toMonth
  );

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'fiscal_monthly_summaries',
    recordId: `${fiscalYear}-${fromMonth}..${toMonth}`,
    action: 'RECALCULATE_FISCAL_SUMMARIES',
    newData: {
      fiscalYear,
      fromMonth,
      toMonth,
      count: summaries.length,
    },
    notes: `Rekalkulasi manual ringkasan fiskal ${fiscalYear} bulan ${fromMonth} s/d ${toMonth} (${summaries.length} periode).`,
  });

  return jsonResponse(
    {
      success: true,
      fiscalYear,
      fromMonth,
      toMonth,
      summaries,
    },
    200
  );
};
