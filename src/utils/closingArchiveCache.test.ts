import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  MAX_CACHED_RAT_PREVIEWS,
  RAT_PREVIEW_COOLDOWN_MS,
  buildRatPreviewKey,
  buildYearEndArchiveStamp,
  clearAllClosingArchiveCache,
  getCachedRatPreview,
  hydrateRatPreviewWithCachedMembers,
  invalidateMonthlyArchiveCacheFrom,
  invalidateRatPreviewCache,
  invalidateYearEndArchiveCache,
  isRatPreviewWithinCooldown,
  loadMonthlyArchiveWithCache,
  loadYearEndArchiveWithCache,
  markRatPreviewChecked,
  mergeLocalInventoryIntoMonthlySnapshot,
  readCachedMonthlyArchive,
  readCachedYearEndArchive,
  setCachedRatPreview,
} from './closingArchiveCache';
import { markDataOrigin } from './dataOrigin';
import { clearAllMasterSyncCache } from './masterSyncCache';
import {
  calculateShuAllocation,
  distributeMemberShuRows,
} from '../services/yearEndClosingService';

describe('closingArchiveCache (TB-2 Monthly Archive & RAT-2 Year-End Archive)', () => {
  beforeEach(async () => {
    await clearAllClosingArchiveCache();
  });

  it('TB-2: serves IndexedDB cache hit (0 extra fetch, INDEXEDDB_CACHE) when updated_at matches, and refreshes on change or cascade invalidation', async () => {
    const fetcher = vi.fn(async () => [
      { member_id: 'm-1', closing_savings: 500_000 },
      { member_id: 'm-2', closing_savings: 750_000 },
    ]);

    // 1. Cold miss -> D1_LIVE
    const first = await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 10,
      closingId: 'mc-2026-10',
      expectedUpdatedAt: '2026-11-01T00:00:00.000Z',
      fetcher,
    });
    expect(first.origin).toBe('D1_LIVE');
    expect(first.fromCache).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 2. Warm hit with matching updated_at -> INDEXEDDB_CACHE, 0 extra fetch
    const second = await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 10,
      closingId: 'mc-2026-10',
      expectedUpdatedAt: '2026-11-01T00:00:00.000Z',
      fetcher,
    });
    expect(second.origin).toBe('INDEXEDDB_CACHE');
    expect(second.fromCache).toBe(true);
    expect(second.memberSummaries).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 3. Seed month 11 as well, then cascade-invalidate from month 10 -> clears 10 & 11
    await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 11,
      closingId: 'mc-2026-11',
      expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
      fetcher,
    });
    await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 9,
      closingId: 'mc-2026-09',
      expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
      fetcher,
    });

    await invalidateMonthlyArchiveCacheFrom(2026, 10);
    expect(await readCachedMonthlyArchive(2026, 9)).not.toBeNull();
    expect(await readCachedMonthlyArchive(2026, 10)).toBeNull();
    expect(await readCachedMonthlyArchive(2026, 11)).toBeNull();

    // 4. Re-load month 10 with new updated_at -> D1_LIVE
    const afterInvalidation = await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 10,
      closingId: 'mc-2026-10',
      expectedUpdatedAt: '2026-12-15T10:00:00.000Z',
      fetcher,
    });
    expect(afterInvalidation.origin).toBe('D1_LIVE');
    expect(afterInvalidation.fromCache).toBe(false);
  });

  it('TB-3: merges local products inventory valuation into MonthlyClosingSnapshot with Total Aktiva === Total Passiva (Rp 0 diff)', () => {
    const baseSnapshot = {
      fiscalYear: 2026,
      periodMonth: 12,
      inventoryValuation: 0,
      totalAssets: 15_000_000,
      totalLiabilities: 10_000_000,
      initialCapitalAndReserves: 4_000_000,
      totalEquity: 5_000_000,
      totalPassiva: 15_000_000,
    };

    const products = [
      { id: 'p-1', stock: 10, buy_price: 20_000, is_active: 1 }, // 200,000
      { id: 'p-2', stock: 5, buy_price: 60_000, is_active: true }, // 300,000
      { id: 'p-off', stock: 100, buy_price: 10_000, is_active: 0 }, // ignored
    ];

    const merged = mergeLocalInventoryIntoMonthlySnapshot(baseSnapshot, products);
    expect(merged.inventoryValuation).toBe(500_000);
    expect(merged.totalAssets).toBe(15_500_000);
    expect(merged.initialCapitalAndReserves).toBe(4_500_000);
    expect(merged.totalEquity).toBe(5_500_000);
    expect(merged.totalPassiva).toBe(15_500_000);
    expect(merged.totalAssets - merged.totalPassiva).toBe(0);
  });

  it('RAT-2: serves IndexedDB archive cache hit for CLOSED fiscal year and invalidates on adjustment or explicit invalidation', async () => {
    const closing = {
      id: 'fyc-2025',
      status: 'CLOSED',
      closing_date: '2025-12-31',
      executed_at: '2026-01-15T10:00:00.000Z',
      shu_accrued_payable: 250_000,
    };
    const stampV1 = buildYearEndArchiveStamp({
      closing,
      adjustmentsCount: 0,
      latestAdjustmentAt: null,
    });

    const fetcher = vi.fn(async () => ({
      preview: { fiscalYear: 2025, isClosed: true, netShuAmount: 12_000_000, memberRows: [] },
      adjustments: [],
    }));

    // 1. Cold miss -> D1_LIVE
    const first = await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: stampV1,
      fetcher,
    });
    expect(first.origin).toBe('D1_LIVE');
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 2. Warm hit -> INDEXEDDB_CACHE, 0 extra fetch
    const second = await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: stampV1,
      fetcher,
    });
    expect(second.origin).toBe('INDEXEDDB_CACHE');
    expect(second.fromCache).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 3. New prior-year adjustment changes stamp -> D1_LIVE refresh
    const stampV2 = buildYearEndArchiveStamp({
      closing,
      adjustmentsCount: 1,
      latestAdjustmentAt: '2026-02-01T08:00:00.000Z',
    });
    const third = await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: stampV2,
      fetcher,
    });
    expect(third.origin).toBe('D1_LIVE');
    expect(fetcher).toHaveBeenCalledTimes(2);

    // 4. Explicit invalidation removes entry
    await invalidateYearEndArchiveCache(2025);
    expect(await readCachedYearEndArchive(2025)).toBeNull();
  });

  it('clearAllMasterSyncCache() clears both TB-2 and RAT-2 closing archive caches on logout', async () => {
    await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 11,
      closingId: 'mc-2026-11',
      expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
      fetcher: async () => [{ member_id: 'm-1' }],
    });
    await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: 'fyc-2025|CLOSED|2026-01-15|0|0|',
      fetcher: async () => ({ preview: { fiscalYear: 2025 }, adjustments: [] }),
    });

    expect(await readCachedMonthlyArchive(2026, 11)).not.toBeNull();
    expect(await readCachedYearEndArchive(2025)).not.toBeNull();

    await clearAllMasterSyncCache();

    expect(await readCachedMonthlyArchive(2026, 11)).toBeNull();
    expect(await readCachedYearEndArchive(2025)).toBeNull();
  });

  it('RAT-1: manages rat_preview:${year} with LRU max 3 without evicting RAT-2 archives, 15s cooldown, invalidation, and logout purge', async () => {
    expect(MAX_CACHED_RAT_PREVIEWS).toBe(3);
    expect(RAT_PREVIEW_COOLDOWN_MS).toBe(15_000);
    expect(buildRatPreviewKey(2026)).toBe('rat_preview:2026');

    // Seed RAT-2 archive that must NOT be evicted by RAT-1 LRU pruning
    await loadYearEndArchiveWithCache({
      fiscalYear: 2020,
      expectedStamp: 'fyc-2020|CLOSED|2021-01-10|0|0|',
      fetcher: async () => ({ preview: { fiscalYear: 2020, isClosed: true }, adjustments: [] }),
    });

    const baseTime = 1_750_000_000_000;
    await setCachedRatPreview(2023, {
      payload: { fiscalYear: 2023 },
      previewStamp: 's-2023',
      syncedAt: '2026-01-01T00:00:00.000Z',
      lastCheckedAt: baseTime,
    });
    await setCachedRatPreview(2024, {
      payload: { fiscalYear: 2024 },
      previewStamp: 's-2024',
      syncedAt: '2026-01-02T00:00:00.000Z',
      lastCheckedAt: baseTime,
    });
    await setCachedRatPreview(2025, {
      payload: { fiscalYear: 2025 },
      previewStamp: 's-2025',
      syncedAt: '2026-01-03T00:00:00.000Z',
      lastCheckedAt: baseTime,
    });

    // Touch 2023 so 2024 becomes the oldest LRU entry
    const touched2023 = await getCachedRatPreview(2023);
    expect(touched2023?.previewStamp).toBe('s-2023');

    // Write 4th running year -> evicts 2024, keeps 2023, 2025, 2026 AND keeps RAT-2 2020
    await setCachedRatPreview(2026, {
      payload: { fiscalYear: 2026 },
      previewStamp: 's-2026',
      syncedAt: '2026-01-04T00:00:00.000Z',
      lastCheckedAt: baseTime,
    });

    expect(await getCachedRatPreview(2024)).toBeNull();
    expect(await getCachedRatPreview(2023)).not.toBeNull();
    expect(await getCachedRatPreview(2025)).not.toBeNull();
    expect(await getCachedRatPreview(2026)).not.toBeNull();
    expect(await readCachedYearEndArchive(2020)).not.toBeNull();

    // 15s cooldown & markRatPreviewChecked
    expect(isRatPreviewWithinCooldown(2026, baseTime + 14_999)).toBe(true);
    expect(isRatPreviewWithinCooldown(2026, baseTime + RAT_PREVIEW_COOLDOWN_MS)).toBe(false);
    markRatPreviewChecked(2026, baseTime + 20_000);
    expect(isRatPreviewWithinCooldown(2026, baseTime + 30_000)).toBe(true);

    // Targeted invalidation removes only 2026
    await invalidateRatPreviewCache(2026);
    expect(await getCachedRatPreview(2026)).toBeNull();
    expect(isRatPreviewWithinCooldown(2026, baseTime + 30_000)).toBe(false);
    expect(await getCachedRatPreview(2025)).not.toBeNull();

    // clearAllMasterSyncCache purges all rat_preview:* entries on logout
    await clearAllMasterSyncCache();
    expect(await getCachedRatPreview(2023)).toBeNull();
    expect(await getCachedRatPreview(2025)).toBeNull();
  });

  it('RAT-1: hydrateRatPreviewWithCachedMembers restores all 894 members (892 active + 2 PENDING_RAT ex-members) with Rp 0 discrepancy vs server', () => {
    const settings = {
      fiscal_year: 2026,
      reserve_fund_pct: 20,
      member_borrower_pct: 30,
      member_depositor_pct: 25,
      management_fund_pct: 10,
      employee_fund_pct: 5,
      social_fund_pct: 5,
      education_fund_pct: 5,
      member_shu_pct: 55,
      other_fund_pct: 25,
      member_business_pct: 54.55,
      member_capital_pct: 45.45,
      payout_method: 'CASH_PAYOUT' as const,
      target_deposit_type_code: 'BELANJA',
      shu_distribution_basis: 'ACCRUAL' as const,
    };

    // 892 active members (800 non-zero contributors + 92 zero-contribution active members)
    const cachedActiveMembers = Array.from({ length: 892 }, (_, idx) => {
      const num = idx + 1;
      return {
        id: `m-active-${num}`,
        nrp: `NRP-${String(num).padStart(4, '0')}`,
        nama: `Anggota Aktif ${String(num).padStart(3, '0')}`,
        nomor_referensi: String(1000 + num),
        satker: num % 2 === 0 ? 'PITU' : 'NGAWI',
        tanggal_lahir: '1985-04-12',
        status: 'aktif',
        membership_status: 'ACTIVE',
      };
    });
    markDataOrigin(cachedActiveMembers, 'INDEXEDDB_CACHE', { deep: true });

    const exMembers = [
      {
        memberId: 'm-ex-1',
        nrp: '9001',
        nama: 'Eks Anggota Lunas',
        nomor_referensi: '901',
        satker: 'PITU',
        tanggal_lahir: '1970-01-01',
        memberStatus: 'RESIGNED' as const,
        isExMember: true,
        settlementId: 'set-1',
        settlementDate: '2026-06-15',
        activeSisaKliring: 0,
        totalSavingsContribution: 5_000_000,
        totalTransactionContribution: 1_200_000,
      },
      {
        memberId: 'm-ex-2',
        nrp: '9002',
        nama: 'Eks Anggota Sisa Kliring',
        nomor_referensi: '902',
        satker: 'NGAWI',
        tanggal_lahir: '1972-03-20',
        memberStatus: 'RESIGNED_DEBT' as const,
        isExMember: true,
        settlementId: 'set-2',
        settlementDate: '2026-09-10',
        activeSisaKliring: 400_000,
        totalSavingsContribution: 8_000_000,
        totalTransactionContribution: 2_500_000,
      },
    ];

    const fullMemberInputs = [
      ...cachedActiveMembers.map((m, idx) => ({
        memberId: m.id,
        nrp: m.nrp,
        nama: m.nama,
        nomor_referensi: m.nomor_referensi,
        satker: m.satker,
        tanggal_lahir: m.tanggal_lahir,
        totalSavingsContribution: idx < 800 ? (idx + 1) * 10_000 : 0,
        totalTransactionContribution: idx < 800 ? (idx % 50) * 5_000 : 0,
      })),
      ...exMembers,
    ];

    const netShuAmount = 123_456_789;
    const closingCashBalance = 250_000_000;
    const closingMemberSavings = 900_000_000;
    const alloc = calculateShuAllocation(netShuAmount, settings);
    const serverDistributed = distributeMemberShuRows(
      fullMemberInputs,
      alloc.jasaModalPool,
      alloc.jasaUsahaPool
    );

    const serverFullRows = serverDistributed.memberRows.map((row) => {
      const ex = exMembers.find((e) => e.memberId === row.memberId);
      if (!ex) {
        return {
          ...row,
          memberStatus: 'ACTIVE' as const,
          isExMember: false,
          settlementId: null,
          settlementDate: null,
          activeSisaKliring: 0,
          sisaKliringDeduction: 0,
          remainingSisaKliringAfterShu: 0,
          netShuPayable: row.totalShuReceived,
        };
      }
      const sisaKliringDeduction =
        ex.activeSisaKliring > 0 ? Math.min(row.totalShuReceived, ex.activeSisaKliring) : 0;
      const netShuPayable = Math.max(0, row.totalShuReceived - sisaKliringDeduction);
      return {
        ...row,
        memberStatus: ex.memberStatus,
        isExMember: true,
        settlementId: ex.settlementId,
        settlementDate: ex.settlementDate,
        activeSisaKliring: ex.activeSisaKliring,
        sisaKliringDeduction,
        remainingSisaKliringAfterShu: Math.max(0, ex.activeSisaKliring - sisaKliringDeduction),
        netShuPayable,
        exMemberPayoutMode:
          sisaKliringDeduction > 0 && netShuPayable === 0
            ? ('OFFSET_TO_DEBT' as const)
            : ('ACCRUED_PAYABLE' as const),
      };
    });

    const serverExRows = serverFullRows.filter((r) => r.isExMember);
    const serverActiveRows = serverFullRows.filter((r) => !r.isExMember);
    const serverTotalSisaKliringOffset = serverExRows.reduce(
      (s, r) => s + (r.sisaKliringDeduction ?? 0),
      0
    );
    const serverShuAccruedPayable = serverExRows.reduce(
      (s, r) => s + (r.netShuPayable ?? 0),
      0
    );
    const serverActiveTotalShu = serverActiveRows.reduce((s, r) => s + r.totalShuReceived, 0);
    const serverPostShuCash = closingCashBalance - serverActiveTotalShu;

    // Compact server payload (?skip_member_profiles=1): omits 92 zero-contribution active rows and strips active profile strings
    const compactRows = serverFullRows
      .filter(
        (r) =>
          r.isExMember ||
          r.totalSavingsContribution > 0 ||
          r.totalTransactionContribution > 0
      )
      .map((r) =>
        r.isExMember
          ? r
          : {
              ...r,
              nrp: '',
              nama: '',
              nomor_referensi: null,
              satker: null,
              tanggal_lahir: null,
            }
      );

    const compactPreview = {
      fiscalYear: 2026,
      closingDate: '2026-12-31',
      openingNextYearDate: '2027-01-01',
      isClosed: false,
      closingRecord: null,
      closingCashBalance,
      postShuCashBalance: serverPostShuCash,
      closingLoanReceivable: 50_000_000,
      closingStoreReceivable: 10_000_000,
      closingMemberSavings,
      postShuMemberSavings: closingMemberSavings,
      grossSales: 400_000_000,
      cogs: 260_000_000,
      grossProfit: 140_000_000,
      goodsFinancingMargin: 15_000_000,
      opex: 31_543_211,
      netShuAmount,
      ...alloc,
      totalDistributedToMembers: serverDistributed.totalDistributedToMembers,
      totalAllMembersSavings: serverDistributed.totalAllMembersSavings,
      totalAllMembersTransactions: serverDistributed.totalAllMembersTransactions,
      memberRows: compactRows,
      deferredStoreCreditMargin: 2_000_000,
      realizedCashShu: netShuAmount - 2_000_000,
      shuDistributionBasis: 'ACCRUAL' as const,
      distributableShuBase: alloc.distributableShu,
      shuAccruedPayable: serverShuAccruedPayable,
      totalSisaKliringOffset: serverTotalSisaKliringOffset,
      exMemberCount: 2,
      exMemberShuTotal: serverExRows.reduce((s, r) => s + r.totalShuReceived, 0),
      memberProfilesSkipped: true,
    };

    const hydrated = hydrateRatPreviewWithCachedMembers(compactPreview, cachedActiveMembers, {
      previewOrigin: 'D1_LIVE',
      membersOrigin: 'INDEXEDDB_CACHE',
      settings,
      exMemberUnclaimedShuMode: 'ACCRUED_PAYABLE',
    });

    expect(hydrated.memberRows).toHaveLength(894);
    expect(hydrated.totalAllMembersSavings - serverDistributed.totalAllMembersSavings).toBe(0);
    expect(
      hydrated.totalAllMembersTransactions - serverDistributed.totalAllMembersTransactions
    ).toBe(0);
    expect(
      hydrated.totalDistributedToMembers - serverDistributed.totalDistributedToMembers
    ).toBe(0);
    expect(hydrated.memberShuTotal - alloc.memberShuTotal).toBe(0);
    expect(hydrated.jasaModalPool - alloc.jasaModalPool).toBe(0);
    expect(hydrated.jasaUsahaPool - alloc.jasaUsahaPool).toBe(0);
    expect(hydrated.reserveFundAmount - alloc.reserveFundAmount).toBe(0);
    expect(hydrated.otherFundAmount - alloc.otherFundAmount).toBe(0);
    expect(hydrated.postShuCashBalance - serverPostShuCash).toBe(0);
    expect(hydrated.postShuMemberSavings - closingMemberSavings).toBe(0);
    expect((hydrated.totalSisaKliringOffset ?? 0) - serverTotalSisaKliringOffset).toBe(0);
    expect((hydrated.shuAccruedPayable ?? 0) - serverShuAccruedPayable).toBe(0);

    const hydratedById = new Map(hydrated.memberRows.map((r: any) => [r.memberId, r]));
    for (const sRow of serverFullRows) {
      const hRow = hydratedById.get(sRow.memberId)!;
      expect(hRow).toBeDefined();
      expect(hRow.jasaModalAmount - sRow.jasaModalAmount).toBe(0);
      expect(hRow.jasaUsahaAmount - sRow.jasaUsahaAmount).toBe(0);
      expect(hRow.totalShuReceived - sRow.totalShuReceived).toBe(0);
      expect((hRow.sisaKliringDeduction ?? 0) - (sRow.sisaKliringDeduction ?? 0)).toBe(0);
      expect((hRow.netShuPayable ?? 0) - (sRow.netShuPayable ?? 0)).toBe(0);
      if (sRow.isExMember) {
        expect(hRow.memberProfileOrigin).toBe('D1_LIVE');
      } else {
        expect(hRow.memberProfileOrigin).toBe('INDEXEDDB_CACHE');
        expect(hRow.nama).toContain('Anggota Aktif');
      }
      expect(hRow.contributionOrigin).toBe('D1_LIVE');
    }

    // Verify 92 zero-contribution active members were restored cleanly
    const zeroContribRow = hydratedById.get('m-active-892')!;
    expect(zeroContribRow.totalSavingsContribution).toBe(0);
    expect(zeroContribRow.totalTransactionContribution).toBe(0);
    expect(zeroContribRow.totalShuReceived).toBe(0);
    expect(zeroContribRow.nama).toBe('Anggota Aktif 892');
    expect(zeroContribRow.memberProfileOrigin).toBe('INDEXEDDB_CACHE');
  });
});
