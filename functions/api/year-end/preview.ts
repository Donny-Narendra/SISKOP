import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';
import {
  computeYearEndPreviewD1,
  type RatShuSettingsD1,
  type ShuDistributionBasis,
  type ShuPayoutMethod,
} from './index';

function parseOptionalNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawYear = url.searchParams.get('year');
  const today = getTodayJakartaIso();
  const fiscalYear =
    rawYear !== null && rawYear.trim() !== ''
      ? Math.trunc(Number(rawYear))
      : Number(today.slice(0, 4));

  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
    return jsonResponse({ error: 'Parameter year tidak valid (wajib 2000-2100).' }, 400);
  }

  const overrides: Partial<RatShuSettingsD1> = {};
  const rawBasis = url.searchParams.get('basis') || url.searchParams.get('shu_distribution_basis');
  if (rawBasis && rawBasis.trim()) {
    const norm = rawBasis.trim().toUpperCase();
    if (norm === 'ACCRUAL' || norm === 'REALIZED_CASH') {
      overrides.shu_distribution_basis = norm as ShuDistributionBasis;
    } else {
      return jsonResponse({ error: 'Parameter basis harus ACCRUAL atau REALIZED_CASH.' }, 400);
    }
  }

  const rawPayout = url.searchParams.get('payout_method');
  if (rawPayout && rawPayout.trim()) {
    const norm = rawPayout.trim().toUpperCase();
    if (norm === 'CASH_PAYOUT' || norm === 'CREDIT_SAVINGS') {
      overrides.payout_method = norm as ShuPayoutMethod;
    }
  }

  const rawTargetDeposit = url.searchParams.get('target_deposit_type_code');
  if (rawTargetDeposit && rawTargetDeposit.trim()) {
    overrides.target_deposit_type_code = rawTargetDeposit.trim();
  }

  const pctKeys = [
    'reserve_fund_pct',
    'member_borrower_pct',
    'member_depositor_pct',
    'management_fund_pct',
    'employee_fund_pct',
    'social_fund_pct',
    'education_fund_pct',
  ] as const;

  for (const key of pctKeys) {
    const val = parseOptionalNumber(url.searchParams.get(key));
    if (val !== undefined) {
      overrides[key] = val;
    }
  }

  const hasOverrides = Object.keys(overrides).length > 0;
  const preview = await computeYearEndPreviewD1(
    env.DB,
    fiscalYear,
    hasOverrides ? overrides : undefined
  );

  return jsonResponse({ preview }, 200);
};
