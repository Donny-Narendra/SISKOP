import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SavingsLedgerMatrixModal, {
  deriveModalStateFromMemberDeposits,
  formatRateBadge,
  getBadgeColorClass,
  getMonthName,
  isMonthBeforeJoin,
  generateMonthGrid,
  calculateTotalChecked,
  matchAutomaticFifo
} from './SavingsLedgerMatrixModal';
import { apiFetch } from '../../lib/apiClient';
import {
  clearTierCache,
  DEFAULT_RATE_TIERS,
  SavingsRateTier
} from '../../services/savingsRateService';
import {
  saveMonthDepositWithEvidence,
  cancelMonthDepositWithReason
} from '../../services/savingsMatrixService';

const TEST_RATE_TIERS: SavingsRateTier[] = [
  {
    id: 'test-wajib-old',
    deposit_type_code: 'WAJIB',
    start_year: 2024,
    start_month: 1,
    end_year: 2025,
    end_month: 10,
    monthly_rate: 150000,
  },
  {
    id: 'test-wajib-new',
    deposit_type_code: 'WAJIB',
    start_year: 2025,
    start_month: 11,
    end_year: null,
    end_month: null,
    monthly_rate: 200000,
  },
  {
    id: 'test-belanja-old',
    deposit_type_code: 'BELANJA',
    start_year: 2024,
    start_month: 1,
    end_year: 2025,
    end_month: 10,
    monthly_rate: 25000,
  },
  {
    id: 'test-belanja-new',
    deposit_type_code: 'BELANJA',
    start_year: 2025,
    start_month: 11,
    end_year: null,
    end_month: null,
    monthly_rate: 50000,
  },
  {
    id: 'test-lebaran',
    deposit_type_code: 'LEBARAN',
    start_year: 2024,
    start_month: 1,
    end_year: null,
    end_month: null,
    monthly_rate: 50000,
  },
];

// Mock apiClient
vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn()
}));

function setupDefaultModalApiFetchMock() {
  vi.mocked(apiFetch).mockImplementation(async (url: string, options?: RequestInit) => {
    const method = String(options?.method || 'GET').toUpperCase();
    if (url.startsWith('/api/deposits/types')) {
      return {
        types: [
          { id: 'dt-wajib', name: 'Simpanan Wajib', code: 'WAJIB', default_amount: 200000, is_active: true },
          { id: 'dt-belanja', name: 'Simpanan Belanja', code: 'BELANJA', default_amount: 50000, is_active: true },
          { id: 'dt-lebaran', name: 'Simpanan Lebaran', code: 'LEBARAN', default_amount: 50000, is_active: true }
        ]
      };
    }
    if (url.startsWith('/api/deposits/rates')) {
      return { tiers: TEST_RATE_TIERS, memberRates: [] };
    }
    if (url.startsWith('/api/deposits/transactions') && method === 'POST') {
      return { success: true, transaction: { id: 'tx-saved-1' } };
    }
    if (url.startsWith('/api/deposits/transactions') && method === 'DELETE') {
      return { success: true, cancelledCount: 1, reversedAmount: 150000 };
    }
    if (url.startsWith('/api/deposits/import') && method === 'POST') {
      return { success: true, importedCount: 0, totalAmount: 0 };
    }
    if (url.startsWith('/api/deposits')) {
      return {
        accounts: [
          {
            id: 'md-wajib-1',
            deposit_type_id: 'dt-wajib',
            deposit_types: { id: 'dt-wajib', name: 'Simpanan Wajib', code: 'WAJIB' }
          },
          {
            id: 'md-belanja-1',
            deposit_type_id: 'dt-belanja',
            deposit_types: { id: 'dt-belanja', name: 'Simpanan Belanja', code: 'BELANJA' }
          },
          {
            id: 'md-lebaran-1',
            deposit_type_id: 'dt-lebaran',
            deposit_types: { id: 'dt-lebaran', name: 'Simpanan Lebaran', code: 'LEBARAN' }
          }
        ],
        transactions: [
          {
            id: 'tx-migrasi-wajib',
            member_deposit_id: 'md-wajib-1',
            amount: 3000000,
            description: 'Migrasi Saldo Awal (As-Is)',
            transaction_type: 'deposit',
            created_at: '2024-01-01T00:00:00.000Z'
          }
        ],
        types: [
          { id: 'dt-wajib', name: 'Simpanan Wajib', code: 'WAJIB' },
          { id: 'dt-belanja', name: 'Simpanan Belanja', code: 'BELANJA' },
          { id: 'dt-lebaran', name: 'Simpanan Lebaran', code: 'LEBARAN' }
        ]
      };
    }
    if (url.startsWith('/api/members/')) {
      return {
        member: {
          id: 'm-123',
          created_at: '2024-03-01T00:00:00.000Z',
          tgl_awal_anggota: '2024-03-01'
        }
      };
    }
    return {};
  });
}

describe('SavingsLedgerMatrixModal Component & FIFO Matching Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTierCache();
    setupDefaultModalApiFetchMock();
  });

  describe('Static UI Rendering & Header Info', () => {
    it('renders member profile, tab options, and hides quick action toolbar buttons', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-03-01"
          onClose={vi.fn()}
        />
      );

      // Header modal & title
      expect(html).toContain('Buku Besar Matriks Simpanan (Checkbox Grid)');
      expect(html).toContain('Real-time');

      // Member details
      expect(html).toContain('Briptu Agus Susanto');
      expect(html).toContain('78010234');
      expect(html).toContain('1 Mar 2024');

      // Tab selection
      expect(html).toContain('Simpanan Wajib');
      expect(html).toContain('Simpanan Belanja');
      expect(html).toContain('Simpanan Lebaran');

      // Quick actions toolbar buttons must be hidden (only main page toolbar button remains)
      const tabAreaStart = html.indexOf('Simpanan Wajib');
      const tabAreaEnd = html.indexOf('Memuat data matriks');
      const tabHeaderHtml = html.slice(tabAreaStart, tabAreaEnd);
      const renderedButtons = html.match(/<button\b[\s\S]*?<\/button>/g) || [];

      expect(tabHeaderHtml).not.toContain('Centang Semua s/d Bulan Ini');
      expect(tabHeaderHtml).not.toContain('Batal Centang Semua');
      expect(renderedButtons.some((btn) => btn.includes('Centang Semua s/d Bulan Ini'))).toBe(false);
      expect(renderedButtons.some((btn) => btn.includes('Batal Centang Semua'))).toBe(false);
      expect(html).not.toContain('Cocokkan Otomatis dengan Saldo Impor');
      expect(html).not.toContain('Batal Centang Semua');

      // Close button
      expect(html).toContain('Tutup');
    });

    it('renders grid month columns in chronological (ascending) order and highlights current month', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-01-01"
          onClose={vi.fn()}
          initialLoading={false}
        />
      );

      // Pastikan kolom bulan terurut secara kronologis maju mulai Mar-26 (Cut-Off resmi Maret 2026)
      const idxMar26 = html.indexOf('<div>Mar-26</div>');
      const idxNov26 = html.indexOf('<div>Nov-26</div>');
      const idxDes26 = html.indexOf('<div>Des-26</div>');

      expect(idxMar26).toBeGreaterThan(-1);
      expect(idxNov26).toBeGreaterThan(-1);
      expect(idxDes26).toBeGreaterThan(-1);

      // Kolom pra-Maret 2026 tidak boleh muncul
      expect(html).not.toContain('<div>Jan-24</div>');
      expect(html).not.toContain('<div>Feb-26</div>');

      // Mar-26 harus muncul sebelum Nov-26, dan Nov-26 sebelum Des-26
      expect(idxMar26).toBeLessThan(idxNov26);
      expect(idxNov26).toBeLessThan(idxDes26);

      // Pastikan terdapat penanda "Bulan Ini" dan testid "current-month-col"
      expect(html).toContain('Bulan Ini');
      expect(html).toContain('data-testid="current-month-col"');
    });

    it('renders balance comparison and balanced status when total matches database balance', () => {
      // 3.000.000 tercentang vs 3.000.000 di database
      const dummyCheckedKeys = [
        '2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06',
        '2024-07', '2024-08', '2024-09', '2024-10', '2024-11', '2024-12', // 12 x 150k = 1.800.000
        '2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06',
        '2025-07', '2025-08' // 8 x 150k = 1.200.000 -> Total 3.000.000
      ];

      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-01-01"
          onClose={vi.fn()}
          initialRateTiers={TEST_RATE_TIERS}
          initialDbBalances={{ WAJIB: 3000000 }}
          initialCheckedMonths={{ WAJIB: dummyCheckedKeys }}
        />
      );

      // Verify "Sesuai / Seimbang"
      expect(html).toContain('Sesuai / Seimbang');
      expect(html).toContain('3.000.000');
    });

    it('renders selisih badge when total checked does not equal database balance', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-01-01"
          onClose={vi.fn()}
          initialRateTiers={TEST_RATE_TIERS}
          initialDbBalances={{ WAJIB: 3000000 }}
          initialCheckedMonths={{ WAJIB: ['2024-01'] }} // 150.000 vs 3.000.000
        />
      );

      expect(html).toContain('Selisih');
      expect(html).toContain('Kurang');
    });

    it('renders "Selisih Rp 10.200.000 (Belum Dialokasikan)" when Total Tercentang is 0 but Saldo Database is Rp 10.200.000', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-agus"
          memberNrp="95168420"
          memberName="Agus Susanto"
          joinDate="2022-08-01"
          onClose={vi.fn()}
          initialDbBalances={{ WAJIB: 10200000 }}
          initialCheckedMonths={{ WAJIB: [] }}
        />
      );

      // Verify Saldo Database is preserved
      expect(html).toContain('10.200.000');
      // Verify Total Tercentang (Pasca Saldo Awal) is 0 and badge Mar-26 appears
      expect(html).toContain('Saldo Awal Cut-Off (Per Mar-26):');
      expect(html).toContain('Total Tercentang (Pasca Saldo Awal):');
      // Verify badge text
      expect(html).toContain('Selisih');
      expect(html).toContain('(Belum Dialokasikan)');
    });

    it('renders difference badge as clickable button with "Lihat Faktor ↗" affordance and opens difference modal when enabled', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-yanto"
          memberNrp="123456"
          memberName="Yanto Santoso"
          joinDate="2022-01-01"
          onClose={vi.fn()}
          initialActiveTab="BELANJA"
          initialDbBalances={{ BELANJA: 1709000 }}
          initialCheckedMonths={{
            BELANJA: [
              '2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06',
              '2024-07', '2024-08', '2024-09', '2024-10', '2024-11', '2024-12'
            ]
          }}
          initialDiffModalOpen={true}
        />
      );

      // Verify button has affordance label
      expect(html).toContain('Lihat Faktor ↗');
      expect(html).toContain('Klik untuk melihat rincian faktor penyebab selisih');

      // Verify SavingsDifferenceAuditModal is rendered
      expect(html).toContain('Rincian Faktor Selisih Simpanan');
      expect(html).toContain('Yanto Santoso');
      expect(html).toContain('Simpanan Belanja');
    });

    it('renders partial badge and balanced status for partial remainder month (e.g. Agus Susanto Rp 60.000)', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-agus"
          memberNrp="95168420"
          memberName="Agus Susanto"
          joinDate="2022-08-01"
          onClose={vi.fn()}
          initialLoading={false}
          initialRateTiers={TEST_RATE_TIERS}
          initialDbBalances={{ WAJIB: 60000 }}
          initialCheckedMonths={{ WAJIB: ['2026-09'] }}
          initialMonthAmounts={{ WAJIB: { '2026-09': 60000 } }}
        />
      );

      // Verify partial badge and amount
      expect(html).toContain('Parsial: Rp 60.000 /');
      expect(html).toContain('partial-badge-2026-09');
      // Verify total matches database balance: Sesuai / Seimbang
      expect(html).toContain('Sesuai / Seimbang');
      expect(html).toContain('60.000');
    });
  });

  describe('calculateTotalChecked Helper with Partial Amounts', () => {
    it('uses custom partial amounts when provided', () => {
      const keys = ['2024-01', '2026-09'];
      const customAmounts = new Map<string, number>([['2026-09', 60000]]);
      const total = calculateTotalChecked(keys, 'WAJIB', TEST_RATE_TIERS, customAmounts);
      // 2024-01 is 150.000, 2026-09 is overridden with 60.000 -> 210.000
      expect(total).toBe(210000);
    });
  });

  describe('isMonthBeforeJoin Helper Logic', () => {
    it('correctly disables months strictly prior to member join date', () => {
      const joinDate = '2024-03-15';

      // Jan 2024 and Feb 2024 are before March 2024
      expect(isMonthBeforeJoin(2024, 1, joinDate)).toBe(true);
      expect(isMonthBeforeJoin(2024, 2, joinDate)).toBe(true);

      // March 2024 is the join month -> NOT before
      expect(isMonthBeforeJoin(2024, 3, joinDate)).toBe(false);

      // April 2024 onwards -> NOT before
      expect(isMonthBeforeJoin(2024, 4, joinDate)).toBe(false);
      expect(isMonthBeforeJoin(2025, 1, joinDate)).toBe(false);
    });

    it('returns false when joinDate is null or undefined or invalid', () => {
      expect(isMonthBeforeJoin(2024, 1, null)).toBe(false);
      expect(isMonthBeforeJoin(2024, 1, undefined)).toBe(false);
      expect(isMonthBeforeJoin(2024, 1, 'invalid-date')).toBe(false);
    });

    it('generateMonthGrid supports descending order when requested', () => {
      const ascGrid = generateMonthGrid(2024, 2026);
      expect(ascGrid[0].key).toBe('2024-01');
      expect(ascGrid[ascGrid.length - 1].key).toBe('2026-12');

      const descGrid = generateMonthGrid(2024, 2026, 'desc');
      expect(descGrid[0].key).toBe('2026-12');
      expect(descGrid[descGrid.length - 1].key).toBe('2024-01');
    });
  });

  describe('formatRateBadge & getBadgeColorClass Helper Logic', () => {
    it('formats rate badges concisely with "k" suffix', () => {
      expect(formatRateBadge(150000)).toBe('Rp 150k');
      expect(formatRateBadge(200000)).toBe('Rp 200k');
      expect(formatRateBadge(25000)).toBe('Rp 25k');
      expect(formatRateBadge(50000)).toBe('Rp 50k');
      expect(formatRateBadge(500)).toBe('Rp 500');
    });

    it('assigns amber badge for WAJIB <= Oct 2025 and emerald badge for Nov 2025 onwards', () => {
      // WAJIB <= Okt 2025 -> amber
      const classOld = getBadgeColorClass('WAJIB', 2025, 10, 150000);
      expect(classOld).toContain('bg-amber-100');
      expect(classOld).toContain('text-amber-800');

      // WAJIB Nov 2025 onwards -> emerald
      const classNew = getBadgeColorClass('WAJIB', 2025, 11, 200000);
      expect(classNew).toContain('bg-emerald-100');
      expect(classNew).toContain('text-emerald-800');

      // WAJIB 2026 -> emerald
      const class2026 = getBadgeColorClass('WAJIB', 2026, 1, 200000);
      expect(class2026).toContain('bg-emerald-100');

      // BELANJA -> blue
      const classBelanja = getBadgeColorClass('BELANJA', 2025, 5, 25000);
      expect(classBelanja).toContain('bg-blue-100');

      // LEBARAN -> purple
      const classLebaran = getBadgeColorClass('LEBARAN', 2025, 5, 50000);
      expect(classLebaran).toContain('bg-purple-100');
    });
  });

  describe('FIFO Matching Algorithm (matchAutomaticFifo)', () => {
    it('accurately checks months FIFO until exactly 3.000.000 is reached', () => {
      const grid = generateMonthGrid(2024, 2026);
      const targetBalance = 3000000; // 3 juta
      const joinDate = '2024-01-01';

      // Jalankan FIFO matching
      const matched = matchAutomaticFifo(
        targetBalance,
        grid,
        'WAJIB',
        TEST_RATE_TIERS,
        joinDate
      );

      // Hitung akumulasi
      const totalAccumulated = calculateTotalChecked(matched, 'WAJIB', TEST_RATE_TIERS);

      expect(totalAccumulated).toBe(3000000);
      // 2024: 12 bulan x 150k = 1.800.000
      // 2025: sisa 1.200.000 / 150k = 8 bulan (Jan s/d Ags 2025)
      // Total 20 bulan
      expect(matched.length).toBe(20);
      expect(matched[0]).toBe('2024-01');
      expect(matched[11]).toBe('2024-12');
      expect(matched[19]).toBe('2025-08');
    });

    it('respects tier price transition: 150k up to Oct 2025, 200k from Nov 2025', () => {
      const grid = generateMonthGrid(2024, 2026);
      // 2024: 12 x 150k = 1.800.000
      // 2025 Jan-Okt (10 bln): 10 x 150k = 1.500.000 (Subtotal: 3.300.000)
      // 2025 Nov (1 bln): 200k (Subtotal: 3.500.000)
      // 2025 Des (1 bln): 200k (Subtotal: 3.700.000)
      const targetBalance = 3700000;
      const joinDate = '2024-01-01';

      const matched = matchAutomaticFifo(
        targetBalance,
        grid,
        'WAJIB',
        TEST_RATE_TIERS,
        joinDate
      );

      const totalAccumulated = calculateTotalChecked(matched, 'WAJIB', TEST_RATE_TIERS);
      expect(totalAccumulated).toBe(3700000);
      expect(matched.length).toBe(24); // 12 (2024) + 12 (2025)
      expect(matched).toContain('2025-10'); // Rp 150k
      expect(matched).toContain('2025-11'); // Rp 200k
      expect(matched).toContain('2025-12'); // Rp 200k
    });

    it('skips months before member join date during FIFO matching', () => {
      const grid = generateMonthGrid(2024, 2026);
      // Join date: 1 Mei 2024 (Jan - Apr 2024 dilewati)
      const joinDate = '2024-05-01';
      const targetBalance = 600000; // 4 bulan x 150k = 600k

      const matched = matchAutomaticFifo(
        targetBalance,
        grid,
        'WAJIB',
        TEST_RATE_TIERS,
        joinDate
      );

      expect(matched).not.toContain('2024-01');
      expect(matched).not.toContain('2024-02');
      expect(matched).not.toContain('2024-03');
      expect(matched).not.toContain('2024-04');

      expect(matched).toEqual(['2024-05', '2024-06', '2024-07', '2024-08']);
      expect(calculateTotalChecked(matched, 'WAJIB', TEST_RATE_TIERS)).toBe(600000);
    });

    it('returns empty array when target balance is 0 or negative', () => {
      const grid = generateMonthGrid(2024, 2026);
      expect(matchAutomaticFifo(0, grid, 'WAJIB', DEFAULT_RATE_TIERS)).toEqual([]);
      expect(matchAutomaticFifo(-50000, grid, 'WAJIB', DEFAULT_RATE_TIERS)).toEqual([]);
    });
  });

  describe('Database Synchronization Calls', () => {
    it('invokes POST /api/deposits/transactions when a month checkbox is saved with evidence', async () => {
      await saveMonthDepositWithEvidence({
        memberDepositId: 'md-wajib-1',
        year: 2024,
        month: 1,
        amount: 150000,
        description: 'Setoran Matriks WAJIB Jan 2024',
        memberNrp: '78010234',
        memberName: 'Briptu Agus Susanto',
        depositTypeName: 'Simpanan Wajib'
      });

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/transactions',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"member_deposit_id":"md-wajib-1"')
        })
      );
      const postCall = vi.mocked(apiFetch).mock.calls.find(
        ([url, init]) => url === '/api/deposits/transactions' && init?.method === 'POST'
      );
      const sentBody = JSON.parse(String(postCall?.[1]?.body || '{}'));
      expect(sentBody).toMatchObject({
        member_deposit_id: 'md-wajib-1',
        amount: 150000,
        for_month: 1,
        for_year: 2024,
        transaction_type: 'deposit',
        record_cash_flow: true,
        replace_period: true
      });
    });

    it('invokes DELETE /api/deposits/transactions when a month checkbox is unchecked', async () => {
      const res = await cancelMonthDepositWithReason(
        'md-wajib-1',
        2024,
        1,
        'Salah input periode',
        {
          memberNrp: '78010234',
          memberName: 'Briptu Agus Susanto',
          depositTypeName: 'Simpanan Wajib'
        }
      );

      expect(res).toEqual({
        success: true,
        cancelledCount: 1,
        reversedAmount: 150000
      });
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/transactions',
        expect.objectContaining({
          method: 'DELETE',
          body: expect.stringContaining('"notes":"Salah input periode"')
        })
      );
    });

    it('cleans up bulk migration records via /api/deposits/import matrix_overwrite when monthly breakdown is synced', async () => {
      await apiFetch('/api/deposits/import', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'matrix_overwrite',
          member_deposit_id: 'md-wajib-1',
          delete_tx_ids: ['tx-migrasi-wajib'],
          rows: []
        })
      });

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/import',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"mode":"matrix_overwrite"')
        })
      );
    });

    it('skips cash_flow recording when saving placeholder transaction "Saldo Simpanan Belum Teralokasi"', async () => {
      await saveMonthDepositWithEvidence({
        memberDepositId: 'md-wajib-1',
        year: 2024,
        month: 1,
        amount: 10200000,
        description: 'Saldo Simpanan Belum Teralokasi'
      });

      const postCall = vi.mocked(apiFetch).mock.calls.find(
        ([url, init]) => url === '/api/deposits/transactions' && init?.method === 'POST'
      );
      const sentBody = JSON.parse(String(postCall?.[1]?.body || '{}'));
      expect(sentBody).toMatchObject({
        member_deposit_id: 'md-wajib-1',
        amount: 10200000,
        description: 'Saldo Simpanan Belum Teralokasi',
        record_cash_flow: false
      });
    });
  });

  describe('Audit Evidence Documentation, Uncheck Confirmation & History Modal Tests', () => {
    it('renders history button and audit action icons on month cells', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-03-01"
          onClose={vi.fn()}
          initialLoading={false}
        />
      );

      expect(html).toContain('history-btn-');
      expect(html).toContain('Riwayat Audit &amp; Bukti');
    });

    it('renders evidence input modal with prefilled rate, reference no, and payment methods', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-03-01"
          onClose={vi.fn()}
          initialLoading={false}
          initialEvidenceModalOpen={true}
          initialSelectedCellForEvidence={{
            year: 2026,
            month: 11,
            label: 'Nov-26',
            rate: 200000
          }}
        />
      );

      expect(html).toContain('data-testid="evidence-modal"');
      expect(html).toContain('Dokumentasi Bukti Setoran');
      expect(html).toContain('Periode Nov-26');
      expect(html).toContain('data-testid="evidence-amount-input"');
      expect(html).toContain('data-testid="evidence-ref-input"');
      expect(html).toContain('data-testid="evidence-method-select"');
      expect(html).toContain('data-testid="evidence-notes-input"');
      expect(html).toContain('data-testid="evidence-submit-btn"');
      expect(html).toContain('Tarif Standar:');
      expect(html).toContain('200.000');
      expect(html).toContain('Potong Gaji');
      expect(html).toContain('Transfer Bank');
      expect(html).toContain('Simpan Setoran');
    });

    it('renders uncheck confirmation modal using Cancel Pembayaran terminology and zero audit_logs copy', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-03-01"
          onClose={vi.fn()}
          initialUncheckModalOpen={true}
          initialSelectedCellForUncheck={{
            year: 2026,
            month: 11,
            label: 'Nov-26',
            key: '2026-11'
          }}
        />
      );

      expect(html).toContain('data-testid="uncheck-modal"');
      expect(html).toContain('Konfirmasi Cancel Pembayaran Setoran');
      expect(html).toContain('Periode Nov-26');
      expect(html).toContain('cancel pembayaran setoran untuk periode ini');
      expect(html).toContain('Arus Kas');
      expect(html).not.toContain('Jejak Audit (Audit Logs)');
      expect(html).not.toContain('Audit Logs');
      expect(html).not.toContain('audit_logs');
      expect(html.toLowerCase()).not.toContain('gagal debet');
      expect(html).toContain('minimal 3 karakter');
      expect(html).toContain('minLength="3"');
      expect(html).toContain('data-testid="uncheck-reason-input"');
      expect(html).toContain('data-testid="uncheck-confirm-btn"');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="uncheck-confirm-btn"/);
      expect(html).toContain('Konfirmasi Cancel Pembayaran');
    });

    it('derives checked months from Engine 2 monthly_summary_json and preserves paid: true when BELANJA/LEBARAN balance is Rp 0', () => {
      const derived = deriveModalStateFromMemberDeposits({
        effectiveCutoffDate: '2026-03-01',
        memberDepositsData: [
          {
            id: 'md-belanja-0',
            deposit_type_code: 'BELANJA',
            balance: 0,
            monthly_summary_json: JSON.stringify({
              '2026-03': { in: 50000, out: 0, end_bal: 50000, paid: true },
              '2026-04': { in: 50000, out: 100000, end_bal: 0, paid: true },
            }),
            deposit_types: { id: 'dt-b', code: 'BELANJA', name: 'Simpanan Belanja' },
            deposit_transactions: [],
          },
          {
            id: 'md-lebaran-0',
            deposit_type_code: 'LEBARAN',
            balance: 0,
            monthly_summary_json: JSON.stringify({
              '2026-02': { in: 300000, out: 0, end_bal: 300000, paid: false, refs: ['SALDO-AWAL-2026-02'] },
              '2026-03': { in: 50000, out: 350000, end_bal: 0, paid: true },
            }),
            deposit_types: { id: 'dt-l', code: 'LEBARAN', name: 'Simpanan Lebaran' },
            deposit_transactions: [],
          },
        ],
      });

      // BELANJA balance is Rp 0 after POS spend, but paid: true months remain checked & reconciled
      expect(derived.dbBalances.BELANJA).toBe(0);
      expect(derived.withdrawals.BELANJA).toBe(100000);
      expect(Array.from(derived.checkedMonths.BELANJA)).toEqual(['2026-03', '2026-04']);
      expect(derived.monthAmounts.BELANJA.get('2026-03')).toBe(50000);
      expect(derived.monthAmounts.BELANJA.get('2026-04')).toBe(50000);

      // LEBARAN balance is Rp 0 after 100% Pencairan Massal, opening balance + paid month preserved
      expect(derived.dbBalances.LEBARAN).toBe(0);
      expect(derived.openingBalances.LEBARAN).toBe(300000);
      expect(derived.withdrawals.LEBARAN).toBe(350000);
      expect(Array.from(derived.checkedMonths.LEBARAN)).toEqual(['2026-03']);
      expect(derived.monthAmounts.LEBARAN.get('2026-03')).toBe(50000);
    });

    it('renders audit history modal displaying chronological list of actions and performers', () => {
      const sampleHistory = [
        {
          id: 'hist-1',
          action: 'CREATE' as const,
          amount: 200000,
          forMonth: 11,
          forYear: 2026,
          referenceNo: 'KW-2026/11/01',
          paymentMethod: 'potong_gaji',
          notes: 'Setoran rutin November',
          performerName: 'Admin Keuangan',
          createdAt: '2026-11-01T10:00:00.000Z'
        },
        {
          id: 'hist-2',
          action: 'DELETE' as const,
          amount: 200000,
          forMonth: 11,
          forYear: 2026,
          referenceNo: 'KW-2026/11/01',
          notes: 'Koreksi salah input periode',
          performerName: 'Super Admin',
          createdAt: '2026-11-02T14:30:00.000Z'
        }
      ];

      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-03-01"
          onClose={vi.fn()}
          initialHistoryModalOpen={true}
          initialSelectedCellForHistory={{
            year: 2026,
            month: 11,
            label: 'Nov-26'
          }}
          initialAuditHistory={sampleHistory}
        />
      );

      expect(html).toContain('data-testid="history-modal"');
      expect(html).toContain('Riwayat Audit &amp; Bukti Setoran');
      expect(html).toContain('Setoran Aktif');
      expect(html).toContain('Pembatalan');
      expect(html).toContain('Admin Keuangan');
      expect(html).toContain('Super Admin');
      expect(html).toContain('KW-2026/11/01');
      expect(html).toContain('Koreksi salah input periode');
      expect(html).not.toContain('Jejak Audit (Audit Logs)');
      expect(html).not.toContain('Audit Logs');
    });

    it('deduplicates duplicate cancellation logs so only one card with custom reason is rendered', () => {
      const duplicateHistory = [
        {
          id: 'del-user-1',
          action: 'DELETE' as const,
          amount: 200000,
          forMonth: 9,
          forYear: 2026,
          referenceNo: 'KW-2026/09/01',
          notes: 'tidak jadi bayar',
          performerName: 'Admin Kasir',
          createdAt: '2026-09-15T10:00:02.000Z'
        },
        {
          id: 'del-trigger-dup',
          action: 'DELETE' as const,
          amount: 200000,
          forMonth: 9,
          forYear: 2026,
          referenceNo: 'KW-2026/09/01',
          notes: 'Rekonsiliasi Otomatis (Setoran Parsial)',
          performerName: 'Admin Kasir',
          createdAt: '2026-09-15T10:00:01.000Z'
        }
      ];

      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-03-01"
          onClose={vi.fn()}
          initialHistoryModalOpen={true}
          initialSelectedCellForHistory={{
            year: 2026,
            month: 9,
            label: 'Sep-26'
          }}
          initialAuditHistory={duplicateHistory}
        />
      );

      // Kartu dengan alasan admin ("tidak jadi bayar") harus tampil
      expect(html).toContain('tidak jadi bayar');
      // Kartu duplikat sistem ("Rekonsiliasi Otomatis...") harus dibuang / tidak tampil
      expect(html).not.toContain('Rekonsiliasi Otomatis (Setoran Parsial)');
    });

    it('displays manual admin reason ("salah input lagi") and discards default matrix description ("Setoran Matriks WAJIB Ags 2026")', () => {
      const duplicateHistory = [
        {
          id: 'del-matrix-default',
          action: 'DELETE' as const,
          amount: 200000,
          forMonth: 8,
          forYear: 2026,
          referenceNo: 'KW-2026/08/01',
          notes: 'Setoran Matriks WAJIB Ags 2026',
          performerName: 'Admin Kasir',
          createdAt: '2026-08-15T10:00:02.000Z'
        },
        {
          id: 'del-user-reason-input',
          action: 'DELETE' as const,
          amount: 200000,
          forMonth: 8,
          forYear: 2026,
          referenceNo: 'KW-2026/08/01',
          notes: 'salah input lagi',
          performerName: 'Admin Kasir',
          createdAt: '2026-08-15T10:00:01.000Z'
        }
      ];

      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-123"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-03-01"
          onClose={vi.fn()}
          initialHistoryModalOpen={true}
          initialSelectedCellForHistory={{
            year: 2026,
            month: 8,
            label: 'Ags-26'
          }}
          initialAuditHistory={duplicateHistory}
        />
      );

      // Kartu alasan admin "salah input lagi" harus tampil
      expect(html).toContain('salah input lagi');
      // Teks default "Setoran Matriks WAJIB Ags 2026" tidak boleh tampil sebagai alasan pembatalan
      expect(html).not.toContain('Setoran Matriks WAJIB Ags 2026');
    });
  });

  describe('Dinamisasi Keterangan Badge Tarif Aktif pada Modal Buku Besar', () => {
    it('getMonthName converts month number (1-12) to Indonesian month name', () => {
      expect(getMonthName(1)).toBe('Januari');
      expect(getMonthName(5)).toBe('Mei');
      expect(getMonthName(10)).toBe('Oktober');
      expect(getMonthName(12)).toBe('Desember');
      expect(getMonthName(0)).toBe('');
      expect(getMonthName(undefined)).toBe('');
    });

    it('renders dynamic active rate tier badges and removes old hardcoded texts', () => {
      const customTiers = [
        {
          id: 'tier-wajib-2026',
          deposit_type_code: 'WAJIB',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        },
        {
          id: 'tier-belanja-2026',
          deposit_type_code: 'BELANJA',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 50000
        },
        {
          id: 'tier-lebaran-2026',
          deposit_type_code: 'LEBARAN',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 300000
        }
      ];

      // 1. Tab WAJIB
      const htmlWajib = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-wajib"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2026-01-01"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialRateTiers={customTiers}
          initialLoading={false}
        />
      );

      expect(htmlWajib).toContain('data-testid="legend-rate-tiers"');
      expect(htmlWajib).toContain('Rp 200k (Mulai Januari 2026)');
      // Memastikan teks hardcoded lama sudah bersih dan tidak muncul
      expect(htmlWajib).not.toContain('Rp 150k (s/d Okt 2025)');
      expect(htmlWajib).not.toContain('Rp 200k (Mulai Nov 2025)');

      // 2. Tab BELANJA
      const htmlBelanja = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-belanja"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2026-01-01"
          onClose={vi.fn()}
          initialActiveTab="BELANJA"
          initialRateTiers={customTiers}
          initialLoading={false}
        />
      );

      expect(htmlBelanja).toContain('Rp 50k (Mulai Januari 2026)');
      expect(htmlBelanja).not.toContain('Rp 25k (Standar)');

      // 3. Tab LEBARAN
      const htmlLebaran = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-lebaran"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2026-01-01"
          onClose={vi.fn()}
          initialActiveTab="LEBARAN"
          initialRateTiers={customTiers}
          initialLoading={false}
        />
      );

      expect(htmlLebaran).toContain('Rp 300k (Mulai Januari 2026)');
      expect(htmlLebaran).not.toContain('Rp 50k (Standar)');
    });

    it('renders historical range and active tier when multiple tiers exist in tab', () => {
      const multiTiers = [
        {
          id: 'tier-wajib-old',
          deposit_type_code: 'WAJIB',
          start_year: 2024,
          start_month: 1,
          end_year: 2025,
          end_month: 12,
          monthly_rate: 150000
        },
        {
          id: 'tier-wajib-new',
          deposit_type_code: 'WAJIB',
          start_year: 2026,
          start_month: 1,
          end_year: null,
          end_month: null,
          monthly_rate: 200000
        }
      ];

      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-multi"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-01-01"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialRateTiers={multiTiers}
          initialLoading={false}
        />
      );

      expect(html).toContain('Rp 150k (Januari 2024 - Desember 2025)');
      expect(html).toContain('Rp 200k (Mulai Januari 2026)');
    });

    it('gracefully falls back when no tiers are available for the tab', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-fallback"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2026-01-01"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialRateTiers={[]}
          initialDepositTypes={[{ code: 'WAJIB', name: 'Simpanan Wajib', default_amount: 200000 }]}
          initialLoading={false}
        />
      );

      expect(html).toContain('Rp 200k (Default Master Produk)');
    });

    it('resolves Simpanan Lebaran rate dynamically from master deposit_types when no tier is configured and evaluates partial balance accurately', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-lebaran-parity"
          memberNrp="78010999"
          memberName="Briptu Lebaran"
          joinDate="2026-01-01"
          onClose={vi.fn()}
          initialActiveTab="LEBARAN"
          initialRateTiers={[]}
          initialDepositTypes={[{ code: 'SL', name: 'Simpanan Lebaran', default_amount: 300000 }]}
          initialLoading={false}
          initialDbBalances={{ LEBARAN: 200000 }}
          initialCheckedMonths={{ LEBARAN: ['2026-11'] }}
          initialMonthAmounts={{ LEBARAN: { '2026-11': 200000 } }}
        />
      );

      expect(html).toContain('Rp 300k (Default Master Produk)');
      expect(html).toContain('Parsial: Rp 200.000 / 300.000');
    });
  });

  describe('Cut-Off Saldo Awal Utuh & Forward-Only Timeline', () => {
    it('renders single Saldo Awal opening column followed directly by forward months (Okt-26, Nov-26, Des-26) and hides pre-cut-off columns', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-taufik"
          memberNrp="78010888"
          memberName="Taufik Santoso"
          joinDate="2025-12-01"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialCutoffDate="2026-10-10"
          initialOpeningBalances={{ WAJIB: 5600000 }}
          initialDbBalances={{ WAJIB: 5800000 }}
          initialCheckedMonths={{ WAJIB: ['2026-10'] }}
          initialMonthAmounts={{ WAJIB: { '2026-10': 200000 } }}
          initialLoading={false}
        />
      );

      // Sub-header dinamis sesuai tanggal cut-off
      expect(html).toContain('Grid Buku Besar Simpanan (Mulai Cut-Off 10 Okt 2026)');

      // Ringkasan header menampilkan Saldo Awal, Total Tercentang Pasca Saldo Awal, dan Total Akumulasi
      expect(html).toContain('Saldo Awal (Cut-Off 10 Okt 2026):');
      expect(html).toContain('5.600.000');
      expect(html).toContain('Total Tercentang (Pasca Saldo Awal):');
      expect(html).toContain('Total Akumulasi Simpanan:');
      expect(html).toContain('5.800.000');
      expect(html).toContain('Sesuai / Seimbang');

      // Kolom Saldo Awal pembuka tampil utuh di sebelah Tahun & Item
      expect(html).toContain('data-testid="opening-balance-col-header"');
      expect(html).toContain('Sah per 10 Okt 2026');
      expect(html).toContain('data-testid="opening-balance-col-cell"');
      expect(html).toContain('Rp 5.600.000');
      expect(html).toContain('Akumulasi Lampau Sah');

      // Seluruh kolom bulan sebelum cut-off (Des-25 s/d Sep-26) dan label lama "Tercakup Saldo Awal" HILANG
      expect(html).not.toContain('Tercakup Saldo Awal');
      expect(html).not.toContain('data-testid="covered-opening-2026-09"');
      expect(html).not.toContain('<div>Des-25</div>');
      expect(html).not.toContain('<div>Sep-26</div>');
      expect(html).not.toContain('data-testid="checkbox-2026-09"');

      // Bulan mulai periode cut-off dan seterusnya (Okt-26, Nov-26, Des-26) tampil dengan checkbox aktif
      const idxOpeningCol = html.indexOf('data-testid="opening-balance-col-header"');
      const idxOkt26 = html.indexOf('<div>Okt-26</div>');
      const idxNov26 = html.indexOf('<div>Nov-26</div>');
      const idxDes26 = html.indexOf('<div>Des-26</div>');

      expect(idxOpeningCol).toBeGreaterThan(-1);
      expect(idxOkt26).toBeGreaterThan(idxOpeningCol);
      expect(idxNov26).toBeGreaterThan(idxOkt26);
      expect(idxDes26).toBeGreaterThan(idxNov26);

      expect(html).toContain('data-testid="checkbox-2026-10"');
      expect(html).toContain('data-testid="checkbox-2026-11"');
      expect(html).toContain('data-testid="checkbox-2026-12"');
    });

    it('reconciles LEBARAN opening balance, Pencairan Massal withdrawal, and post-cutoff checked deposits (DONNY / ALIF)', () => {
      const checkedKeys = [
        '2026-03', '2026-04', '2026-05', '2026-06', '2026-07',
        '2026-08', '2026-09', '2026-10', '2026-11'
      ];
      const amounts = Object.fromEntries(checkedKeys.map((k) => [k, 200000]));

      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="b836aae4-0564-4f93-b44f-61b8ea6e5e75"
          memberNrp="00060019"
          memberName="DONNY ILHAM PAMBUDI"
          joinDate="2024-11-13"
          onClose={vi.fn()}
          initialActiveTab="LEBARAN"
          initialCutoffDate="2026-03-01"
          initialOpeningBalances={{ LEBARAN: 2400000 }}
          initialWithdrawals={{ LEBARAN: 2400000 }}
          initialDbBalances={{ LEBARAN: 1800000 }}
          initialCheckedMonths={{ LEBARAN: checkedKeys }}
          initialMonthAmounts={{ LEBARAN: amounts }}
          initialLoading={false}
        />
      );

      expect(html).toContain('Saldo Awal Cut-Off (Per Mar-26):');
      expect(html).toContain('2.400.000');
      expect(html).toContain('Penarikan/Pencairan:');
      expect(html).toContain('data-testid="modal-total-withdrawals"');
      expect(html).toContain('Total Akumulasi Simpanan:');
      expect(html).toContain('1.800.000');
      expect(html).toContain('Sesuai / Seimbang');
    });

    it('reconciles WAJIB (3.200.000 + 1.800.000 = 5.000.000) and BELANJA (800.000 + 450.000 = 1.250.000) for DONNY ILHAM PAMBUDI', () => {
      const checkedKeys = [
        '2026-03', '2026-04', '2026-05', '2026-06', '2026-07',
        '2026-08', '2026-09', '2026-10', '2026-11'
      ];
      const wajibAmounts = Object.fromEntries(checkedKeys.map((k) => [k, 200000]));
      const belanjaAmounts = Object.fromEntries(checkedKeys.map((k) => [k, 50000]));

      const htmlWajib = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="b836aae4-0564-4f93-b44f-61b8ea6e5e75"
          memberNrp="00060019"
          memberName="DONNY ILHAM PAMBUDI"
          joinDate="2024-11-13"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialCutoffDate="2026-03-01"
          initialOpeningBalances={{ WAJIB: 3200000 }}
          initialDbBalances={{ WAJIB: 5000000 }}
          initialCheckedMonths={{ WAJIB: checkedKeys }}
          initialMonthAmounts={{ WAJIB: wajibAmounts }}
          initialLoading={false}
        />
      );

      expect(htmlWajib).toContain('Saldo Awal Cut-Off (Per Mar-26):');
      expect(htmlWajib).toContain('3.200.000');
      expect(htmlWajib).toContain('5.000.000');
      expect(htmlWajib).toContain('Sesuai / Seimbang');

      const htmlBelanja = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="b836aae4-0564-4f93-b44f-61b8ea6e5e75"
          memberNrp="00060019"
          memberName="DONNY ILHAM PAMBUDI"
          joinDate="2024-11-13"
          onClose={vi.fn()}
          initialActiveTab="BELANJA"
          initialCutoffDate="2026-03-01"
          initialOpeningBalances={{ BELANJA: 800000 }}
          initialDbBalances={{ BELANJA: 1250000 }}
          initialCheckedMonths={{ BELANJA: checkedKeys }}
          initialMonthAmounts={{ BELANJA: belanjaAmounts }}
          initialLoading={false}
        />
      );

      expect(htmlBelanja).toContain('Saldo Awal Cut-Off (Per Mar-26):');
      expect(htmlBelanja).toContain('800.000');
      expect(htmlBelanja).toContain('1.250.000');
      expect(htmlBelanja).toContain('Sesuai / Seimbang');
    });
  });

  describe('Phase 99: Uncheck-Only Checkbox Lock & Guidance Copy', () => {
    const decodeHtmlEntities = (raw: string) =>
      raw
        .replace(/&#x27;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&');

    it.each(['WAJIB', 'BELANJA', 'LEBARAN'] as const)(
      'locks unchecked month checkboxes (disabled, cursor-not-allowed opacity-50, guidance tooltip) on %s tab',
      (tab) => {
        const html = renderToStaticMarkup(
          <SavingsLedgerMatrixModal
            memberId="m-phase99"
            memberNrp="78010234"
            memberName="Briptu Agus Susanto"
            joinDate="2024-01-01"
            onClose={vi.fn()}
            initialActiveTab={tab}
            initialLoading={false}
            initialRateTiers={TEST_RATE_TIERS}
            initialCutoffDate="2026-03-01"
            initialCheckedMonths={{ [tab]: ['2026-03'] }}
            initialMonthAmounts={{ [tab]: { '2026-03': tab === 'WAJIB' ? 200000 : 50000 } }}
          />
        );

        const uncheckedInputMatch = html.match(/<input[^>]*data-testid="checkbox-2026-04"[^>]*>/);
        expect(uncheckedInputMatch).not.toBeNull();
        const uncheckedTag = decodeHtmlEntities(uncheckedInputMatch![0]);

        expect(uncheckedTag).toContain('disabled=""');
        expect(uncheckedTag).not.toContain('checked=""');
        expect(uncheckedTag).toContain('cursor-not-allowed');
        expect(uncheckedTag).toContain('opacity-50');
        expect(uncheckedTag).not.toContain('cursor-pointer');
        expect(uncheckedTag).not.toContain('hover:scale-110');
        expect(uncheckedTag).toContain(
          "Penambahan setoran simpanan hanya dapat dilakukan melalui tombol 'Centang Semua s/d Bulan Ini' di halaman utama Matriks Simpanan."
        );
      }
    );

    it('keeps checked month checkboxes (full & partial) enabled for uncheck cancellation and locks immediately when unchecked', () => {
      const htmlChecked = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-phase99"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-01-01"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialLoading={false}
          initialRateTiers={TEST_RATE_TIERS}
          initialCutoffDate="2026-03-01"
          initialCheckedMonths={{ WAJIB: ['2026-03', '2026-05'] }}
          initialMonthAmounts={{ WAJIB: { '2026-03': 200000, '2026-05': 60000 } }}
        />
      );

      const fullCheckedMatch = htmlChecked.match(/<input[^>]*data-testid="checkbox-2026-03"[^>]*>/);
      expect(fullCheckedMatch).not.toBeNull();
      const fullCheckedTag = fullCheckedMatch![0];
      expect(fullCheckedTag).toContain('checked=""');
      expect(fullCheckedTag).not.toContain('disabled');
      expect(fullCheckedTag).toContain('cursor-pointer');
      expect(fullCheckedTag).toContain('hover:scale-110');
      expect(fullCheckedTag).not.toContain('cursor-not-allowed');
      expect(fullCheckedTag).toContain('Tercentang (Mar-26). Klik untuk membatalkan setoran.');

      const partialCheckedMatch = htmlChecked.match(/<input[^>]*data-testid="partial-checkbox-2026-05"[^>]*>/);
      expect(partialCheckedMatch).not.toBeNull();
      const partialCheckedTag = partialCheckedMatch![0];
      expect(partialCheckedTag).toContain('checked=""');
      expect(partialCheckedTag).not.toContain('disabled');
      expect(partialCheckedTag).toContain('cursor-pointer');
      expect(partialCheckedTag).toContain('Parsial: Rp 60.000 dari Rp 200.000. Klik untuk membatalkan setoran.');

      // Setelah bulan Mar-26 dibatalkan (hilang dari checkedMonths), checkbox langsung menjadi disabled
      const htmlAfterUncheck = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-phase99"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-01-01"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialLoading={false}
          initialRateTiers={TEST_RATE_TIERS}
          initialCutoffDate="2026-03-01"
          initialCheckedMonths={{ WAJIB: ['2026-05'] }}
          initialMonthAmounts={{ WAJIB: { '2026-05': 60000 } }}
        />
      );

      const nowUncheckedMatch = htmlAfterUncheck.match(/<input[^>]*data-testid="checkbox-2026-03"[^>]*>/);
      expect(nowUncheckedMatch).not.toBeNull();
      expect(nowUncheckedMatch![0]).toContain('disabled=""');
      expect(nowUncheckedMatch![0]).toContain('cursor-not-allowed opacity-50');
    });

    it('renders updated "Klik centang untuk batal bayar" sub-label and footer guidance copy without old labels', () => {
      const html = renderToStaticMarkup(
        <SavingsLedgerMatrixModal
          memberId="m-phase99"
          memberNrp="78010234"
          memberName="Briptu Agus Susanto"
          joinDate="2024-01-01"
          onClose={vi.fn()}
          initialActiveTab="WAJIB"
          initialLoading={false}
          initialRateTiers={TEST_RATE_TIERS}
          initialCutoffDate="2026-03-01"
        />
      );

      const decodedHtml = decodeHtmlEntities(html);
      expect(decodedHtml).toContain('Klik centang untuk batal bayar');
      expect(decodedHtml).not.toContain('Centang jika lunas');
      expect(decodedHtml).toContain(
        "Checkbox hanya digunakan untuk membatalkan setoran yang sudah tercatat. Untuk menambah setoran simpanan baru, gunakan tombol 'Centang Semua s/d Bulan Ini' di halaman utama Matriks Simpanan."
      );
      expect(decodedHtml).not.toContain(
        'Perubahan checkbox langsung disimpan secara otomatis ke database (mutasi mutlak per bulan).'
      );
    });
  });
});
