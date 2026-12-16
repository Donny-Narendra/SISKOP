import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  clearSourceOrigin,
  detectDbEnvironmentFromHostname,
  getDataOrigin,
  getDataOriginClass,
  getDbEnvironment,
  getSourceOrigin,
  markDataOrigin,
  parseDbEnvironmentHeader,
  resetDbEnvironmentForTest,
  setDbEnvironment,
  setSourceOrigin,
  subscribeDbEnvironment,
} from './dataOrigin';
import {
  DataOriginLegend,
  DataOriginScope,
  DataOriginValue,
  DbEnvironmentBadge,
} from '../components/common/DataOriginScope';
import {
  createLoanEngineState,
  generateVirtualLoanSchedule,
  parseLoanMonthlySummaryJson,
} from '../shared/engines/loanScheduleEngine';
import {
  createDepositEngineState,
  parseDepositSummaryJson,
  rebuildDepositSummaries,
} from '../shared/engines/depositSummaryEngine';
import {
  createFlexibleCreditCycle,
  parseFlexibleCreditMonthlySummaryJson,
  rebuildFlexibleCreditSummaries,
} from '../shared/engines/flexibleCreditEngine';
import {
  clearAllMasterSyncCache,
  loadSyncedMasterData,
  patchCachedMasterData,
} from './masterSyncCache';

describe('dataOrigin WeakMap registry & Option B color mapping', () => {
  afterEach(async () => {
    clearSourceOrigin();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
  });

  it('maps each DataOrigin to its permanent Option B color class', () => {
    expect(getDataOriginClass('D1_LIVE')).toBe('text-emerald-700');
    expect(getDataOriginClass('INDEXEDDB_CACHE')).toBe('text-black');
    expect(getDataOriginClass('VIRTUAL_COMPUTED')).toBe('text-violet-700');
  });

  it('tags objects and nested children non-destructively without altering Object.keys, JSON.stringify, or structuredClone', () => {
    const payload = {
      id: 'm-1',
      name: 'Budi',
      items: [{ code: 'WAJIB', amount: 50000 }],
    };

    const keysBefore = Object.keys(payload);
    const jsonBefore = JSON.stringify(payload);

    const tagged = markDataOrigin(payload, 'INDEXEDDB_CACHE', { deep: true });

    expect(tagged).toBe(payload);
    expect(Object.keys(tagged)).toEqual(keysBefore);
    expect(JSON.stringify(tagged)).toBe(jsonBefore);
    expect(structuredClone(tagged)).toEqual(payload);

    expect(getDataOrigin(tagged)).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(tagged.items)).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(tagged.items[0])).toBe('INDEXEDDB_CACHE');
  });

  it('handles circular references safely during deep tagging', () => {
    const node: Record<string, unknown> = { id: 1 };
    node.self = node;

    expect(() => markDataOrigin(node, 'D1_LIVE', { deep: true })).not.toThrow();
    expect(getDataOrigin(node)).toBe('D1_LIVE');
  });

  it('tracks named source origins via setSourceOrigin and getSourceOrigin', () => {
    expect(getSourceOrigin('anggota')).toBe('D1_LIVE');
    setSourceOrigin('anggota', 'INDEXEDDB_CACHE');
    expect(getSourceOrigin('anggota')).toBe('INDEXEDDB_CACHE');
    setSourceOrigin('anggota', 'D1_LIVE');
    expect(getSourceOrigin('anggota')).toBe('D1_LIVE');
  });

  it('auto-tags virtual outputs from all 3 calculation engines as VIRTUAL_COMPUTED', () => {
    const loan = createLoanEngineState({
      id: 'loan-1',
      member_id: 'm-1',
      loan_type_code: 'REGULER',
      principal_amount: 1200000,
      tenor_months: 12,
      first_due_period: '2026-01',
      approval_date: '2025-12-15',
    });

    const schedule = generateVirtualLoanSchedule(loan);
    expect(schedule).toHaveLength(12);
    expect(getDataOrigin(schedule)).toBe('VIRTUAL_COMPUTED');
    expect(getDataOrigin(schedule[0])).toBe('VIRTUAL_COMPUTED');
    expect(getDataOriginClass(schedule)).toBe('text-violet-700');

    const loanMonthly = parseLoanMonthlySummaryJson('{"2026-01":{"paid":100000,"remaining":1100000,"terms_paid":1}}');
    expect(getDataOrigin(loanMonthly)).toBe('VIRTUAL_COMPUTED');

    const depositState = createDepositEngineState({
      id: 'dep-1',
      member_id: 'm-1',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });
    const rebuiltDeposit = rebuildDepositSummaries(depositState);
    expect(getDataOrigin(rebuiltDeposit)).toBe('VIRTUAL_COMPUTED');
    expect(getDataOrigin(parseDepositSummaryJson('{"2026-01":{"in":50000,"out":0,"end_bal":50000,"paid":true}}'))).toBe(
      'VIRTUAL_COMPUTED'
    );

    const creditState = createFlexibleCreditCycle({
      id: 'fc-1',
      member_id: 'm-1',
      credit_type: 'BON_TOKO',
      initial_amount: 150000,
      opened_date: '2026-01-10',
      due_date: '2026-02-10',
      ref: 'POS-1',
    });
    const rebuiltCredit = rebuildFlexibleCreditSummaries(creditState);
    expect(getDataOrigin(rebuiltCredit)).toBe('VIRTUAL_COMPUTED');
    expect(getDataOrigin(parseFlexibleCreditMonthlySummaryJson('{"2026-01":{"added":150000,"paid":0,"end_bal":150000}}'))).toBe(
      'VIRTUAL_COMPUTED'
    );
  });

  it('auto-tags masterSyncCache fresh network fetch as D1_LIVE and subsequent cache hit as INDEXEDDB_CACHE', async () => {
    const fetcher = vi.fn().mockResolvedValue([
      { id: 'm-1', name: 'Andi' },
      { id: 'm-2', name: 'Budi' },
    ]);

    const prefetchedVersions = {
      versions: { anggota: 5 },
      updatedAt: { anggota: '2026-01-01T00:00:00.000Z' },
    };

    const first = await loadSyncedMasterData({
      tableName: 'anggota',
      fetcher,
      prefetchedVersions,
    });

    expect(first.source).toBe('network');
    expect(getDataOrigin(first.data)).toBe('D1_LIVE');
    expect(getDataOrigin(first.data[0])).toBe('D1_LIVE');
    expect(getSourceOrigin('anggota')).toBe('D1_LIVE');

    const second = await loadSyncedMasterData({
      tableName: 'anggota',
      fetcher,
      prefetchedVersions,
    });

    expect(second.source).toBe('cache');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(getDataOrigin(second.data)).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(second.data[0])).toBe('INDEXEDDB_CACHE');
    expect(getSourceOrigin('anggota')).toBe('INDEXEDDB_CACHE');

    const patched = await patchCachedMasterData<{ id: string; name: string }[]>(
      'anggota',
      (rows) => [...rows, { id: 'm-3', name: 'Citra' }],
      6
    );
    expect(patched).not.toBeNull();
    expect(getDataOrigin(patched?.data)).toBe('INDEXEDDB_CACHE');
    expect(getSourceOrigin('anggota')).toBe('INDEXEDDB_CACHE');
  });

  it('keeps DataOriginScope container free of value coloring while DataOriginValue opts in with data-origin-value', () => {
    const scopeHtml = renderToStaticMarkup(
      React.createElement(
        DataOriginScope,
        { origin: 'D1_LIVE' },
        React.createElement('h1', { className: 'text-black' }, 'Dashboard Operasional'),
        React.createElement(DataOriginValue, null, 'Rp 1.459.651')
      )
    );

    expect(scopeHtml).toContain('data-origin="D1_LIVE"');
    expect(scopeHtml).not.toContain('text-emerald-700');
    expect(scopeHtml).not.toContain('text-violet-700');
    expect(scopeHtml).toContain('<div data-origin="D1_LIVE">');
    expect(scopeHtml).toContain('<span data-origin-value="true">Rp 1.459.651</span>');

    const localValueHtml = renderToStaticMarkup(
      React.createElement(DataOriginValue, { origin: 'VIRTUAL_COMPUTED', as: 'strong' }, 'Rp 500.000')
    );
    expect(localValueHtml).toContain('<strong data-origin-value="true" data-origin="VIRTUAL_COMPUTED">Rp 500.000</strong>');

    const spanScopeHtml = renderToStaticMarkup(
      React.createElement(DataOriginScope, { origin: 'INDEXEDDB_CACHE', as: 'span' }, 'Cached')
    );
    expect(spanScopeHtml).toContain('<span data-origin="INDEXEDDB_CACHE" data-origin-value="true">Cached</span>');
  });

  it('enforces value-only CSS in src/index.css without cascading color to headings, labels, or links', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const css = fsModule.readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\[data-origin="D1_LIVE"\]\s*\{\s*--data-origin-color:\s*#047857;\s*\}/);
    expect(css).toMatch(/\[data-origin="INDEXEDDB_CACHE"\]\s*\{\s*--data-origin-color:\s*#000000;\s*\}/);
    expect(css).toMatch(/\[data-origin="VIRTUAL_COMPUTED"\]\s*\{\s*--data-origin-color:\s*#6d28d9;\s*\}/);
    expect(css).not.toContain('h1, h2, h3, h4, h5, h6');
    expect(css).toContain('[data-origin-value="true"]');
    expect(css).toContain('[data-origin] tbody td:not([data-origin-static="true"])');
    expect(css).toContain('[data-origin] thead th:not([data-origin-value="true"])');
  });
});

describe('DbEnvironment detection & reactive store (D1_LOCAL vs D1_REMOTE)', () => {
  afterEach(() => {
    resetDbEnvironmentForTest('D1_LOCAL');
  });

  it('detects D1_LOCAL for localhost, loopback, and private LAN hostnames', () => {
    expect(detectDbEnvironmentFromHostname('127.0.0.1')).toBe('D1_LOCAL');
    expect(detectDbEnvironmentFromHostname('localhost')).toBe('D1_LOCAL');
    expect(detectDbEnvironmentFromHostname('[::1]')).toBe('D1_LOCAL');
    expect(detectDbEnvironmentFromHostname('::1')).toBe('D1_LOCAL');
    expect(detectDbEnvironmentFromHostname('192.168.1.10')).toBe('D1_LOCAL');
    expect(detectDbEnvironmentFromHostname('10.0.0.5')).toBe('D1_LOCAL');
    expect(detectDbEnvironmentFromHostname('172.16.0.1')).toBe('D1_LOCAL');
    expect(detectDbEnvironmentFromHostname('devbox.local')).toBe('D1_LOCAL');
  });

  it('detects D1_REMOTE for Cloudflare Pages and public production domains', () => {
    expect(detectDbEnvironmentFromHostname('siskop.pages.dev')).toBe('D1_REMOTE');
    expect(detectDbEnvironmentFromHostname('koperasi.contoh.id')).toBe('D1_REMOTE');
    expect(detectDbEnvironmentFromHostname('172.32.0.1')).toBe('D1_REMOTE');
  });

  it('parses X-Siskop-Db-Env header values safely', () => {
    expect(parseDbEnvironmentHeader('local')).toBe('D1_LOCAL');
    expect(parseDbEnvironmentHeader('LOCAL')).toBe('D1_LOCAL');
    expect(parseDbEnvironmentHeader('remote')).toBe('D1_REMOTE');
    expect(parseDbEnvironmentHeader('REMOTE')).toBe('D1_REMOTE');
    expect(parseDbEnvironmentHeader('invalid')).toBeNull();
    expect(parseDbEnvironmentHeader(null)).toBeNull();
    expect(parseDbEnvironmentHeader(undefined)).toBeNull();
  });

  it('notifies subscribers when DbEnvironment changes and skips redundant updates', () => {
    resetDbEnvironmentForTest('D1_LOCAL');
    const listener = vi.fn();
    const unsubscribe = subscribeDbEnvironment(listener);

    expect(getDbEnvironment()).toBe('D1_LOCAL');

    setDbEnvironment('D1_LOCAL');
    expect(listener).not.toHaveBeenCalled();

    setDbEnvironment('D1_REMOTE');
    expect(getDbEnvironment()).toBe('D1_REMOTE');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    setDbEnvironment('D1_LOCAL');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('renders DbEnvironmentBadge inside DataOriginLegend with print:hidden and data-origin-ignore', () => {
    resetDbEnvironmentForTest('D1_LOCAL');
    const localHtml = renderToStaticMarkup(React.createElement(DataOriginLegend));
    expect(localHtml).toContain('D1 LOCAL');
    expect(localHtml).toContain('data-origin-ignore="true"');
    expect(localHtml).toContain('print:hidden');
    expect(localHtml).toContain('bg-amber-50');

    const remoteHtml = renderToStaticMarkup(
      React.createElement(DbEnvironmentBadge, { env: 'D1_REMOTE' })
    );
    expect(remoteHtml).toContain('D1 REMOTE');
    expect(remoteHtml).toContain('data-origin-ignore="true"');
    expect(remoteHtml).toContain('print:hidden');
    expect(remoteHtml).toContain('bg-rose-50');
  });
});
