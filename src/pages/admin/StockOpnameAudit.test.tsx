import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import StockOpnameAudit from './StockOpnameAudit';
import sourceCode from './StockOpnameAudit.tsx?raw';

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
  }),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', role: 'admin', full_name: 'Admin' },
  }),
}));

describe('StockOpnameAudit Option B & Request Deduplication', () => {

  it('renders initial markup with Option B static labels, VIRTUAL_COMPUTED cards, and no global D1_LIVE wrapper', () => {
    const html = renderToStaticMarkup(<StockOpnameAudit />);

    // No global data-origin="D1_LIVE" wrapping the page
    expect(html).not.toContain('<div data-origin="D1_LIVE">');

    // Static headings & tabs carry data-origin-static="true"
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('Audit Stock Opname Harian, Re-Count &amp; KPI Operator');

    // Summary cards carry VIRTUAL_COMPUTED
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
  });

  it('uses per-row DataOriginScope on comparison, KPI, and access tables and VIRTUAL_COMPUTED on variance/HPP/KPI scores', () => {
    // No global D1_LIVE scope wrapper
    expect(sourceCode).not.toContain('<DataOriginScope origin="D1_LIVE">');

    // Per-row DataOriginScope as="tr" for all 3 tables (comparison, KPI, access)
    const trScopes = sourceCode.match(/<DataOriginScope[\s\S]*?as="tr"/g) ?? [];
    expect(trScopes.length).toBeGreaterThanOrEqual(3);

    // Table headers carry data-origin-static="true"
    const staticHeaders = sourceCode.match(/<th\s+data-origin-static="true"/g) ?? [];
    expect(staticHeaders.length).toBeGreaterThanOrEqual(20);

    // VIRTUAL_COMPUTED used on summary cards, variance, HPP impact, and KPI scores
    const virtualValues = sourceCode.match(/<DataOriginValue[\s\S]*?origin="VIRTUAL_COMPUTED"/g) ?? [];
    expect(virtualValues.length).toBeGreaterThanOrEqual(14);

    // Zero native browser dialogs
    expect(sourceCode).not.toMatch(/window\.(alert|confirm)/);
  });

  it('deduplicates mount calls to 3 endpoints, lazy-loads KPI tab, and filters status/operator locally in memory', () => {
    // Single combined operator bundle call (not 2x getOpnameOperators + 1x getOperatorAccessConfigs)
    expect(sourceCode).toContain('getOperatorAccessBundle({ forceRefresh })');
    expect(sourceCode).not.toContain('getOpnameOperators(');
    expect(sourceCode).not.toContain('getOperatorAccessConfigs(');

    // KPI fetch is lazy-loaded only when activeTab === 'kpi'
    expect(sourceCode).toMatch(/if \(activeTab === 'kpi'\)\s*\{\s*fetchKpis\(false\);/);

    // statusFilter & operatorFilter are applied in useMemo (local memory) instead of triggering comparison_list refetch
    expect(sourceCode).toContain("if (statusFilter !== 'all' && r.status !== statusFilter)");
    expect(sourceCode).toContain(
      "if (operatorFilter !== 'all' && r.assigned_operator_id !== operatorFilter)"
    );
    expect(sourceCode).not.toContain('status: statusFilter');
    expect(sourceCode).not.toContain('operatorId: operatorFilter');
  });
});
