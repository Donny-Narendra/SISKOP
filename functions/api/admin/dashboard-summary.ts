import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  formatDashboardSummaryResponse,
  getCurrentPeriodWib,
  recalculateDashboardMetrics,
  type DashboardMetricsRow,
} from '../../lib/dashboardMetrics';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestGet: AppPagesFunction = async (context) => {
  const { env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const now = new Date();
  const currentPeriodWib = getCurrentPeriodWib(now);

  let row = await env.DB.prepare(
    "SELECT * FROM dashboard_metrics WHERE id = 'default' LIMIT 1"
  ).first<DashboardMetricsRow>();

  if (!row || String(row.current_period || '') !== currentPeriodWib) {
    row = await recalculateDashboardMetrics(env.DB);
  }

  return jsonResponse(formatDashboardSummaryResponse(row, now), 200);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const { env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const denied = requireAdmin(context);
  if (denied) return denied;

  const row = await recalculateDashboardMetrics(env.DB);
  return jsonResponse(
    {
      success: true,
      ...formatDashboardSummaryResponse(row),
    },
    200
  );
};
