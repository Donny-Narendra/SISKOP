import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  simulateLebaranDisbursement,
  createDisbursementDraft,
  approveAndExecuteDisbursement,
  executeLebaranMassPayout,
  cancelLebaranPayoutCycle,
  cancelCompletedDisbursement,
  cancelCompletedLebaranPayout,
  cancelMemberLebaranPayout,
  rejectDisbursementDraft,
  getLebaranDisbursementCycles,
  getLastCompletedLebaranCycle,
  isLebaranDepositType,
  normalizeCutOffDateOnly,
  buildEffectiveDisbursementTimestamp,
  resolveCycleEffectiveDate,
  formatCycleDisplayDate,
  formatCompactK,
  buildDepositBreakdownSummary,
  isOpeningBalanceDeposit,
  isTransactionEligibleForCutOff,
  buildCutOffBreakdownSummary,
  bulkWithdrawalService,
} from './bulkWithdrawalService';
import { ApiError, apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', async (importActual) => {
  const actual = await importActual<typeof import('../lib/apiClient')>();
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

vi.mock('../utils/masterSyncCache', () => ({
  invalidateMasterCache: vi.fn().mockResolvedValue(undefined),
}));

describe('bulkWithdrawalService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('isLebaranDepositType', () => {
    it('detects Lebaran and Hari Raya variations properly', () => {
      expect(isLebaranDepositType('LEBARAN', 'Simpanan Lebaran')).toBe(true);
      expect(isLebaranDepositType('SL', 'Simpanan Lebaran')).toBe(true);
      expect(isLebaranDepositType('THR', 'Tabungan Hari Raya')).toBe(true);
      expect(isLebaranDepositType(null, 'Simpanan Hari Raya Idul Fitri')).toBe(true);
      expect(isLebaranDepositType('SW', 'Simpanan Wajib')).toBe(false);
      expect(isLebaranDepositType('SB', 'Simpanan Belanja')).toBe(false);
      expect(isLebaranDepositType('SP', 'Simpanan Pokok')).toBe(false);
    });
  });

  describe('formatCompactK & buildDepositBreakdownSummary', () => {
    it('formats amounts into compact k notation', () => {
      expect(formatCompactK(200000)).toBe('200k');
      expect(formatCompactK(1000000)).toBe('1000k');
      expect(formatCompactK(1500)).toBe('1.5k');
      expect(formatCompactK(500)).toBe('500');
    });

    it('groups consecutive equal amounts using run-length encoding', () => {
      const twelveEqual = Array(12).fill(200000);
      expect(buildDepositBreakdownSummary(twelveEqual, 2400000).summaryText).toBe('(12x200k)');

      const varied = [350000, 1000000, 1000000, 450000];
      expect(buildDepositBreakdownSummary(varied, 2800000).summaryText).toBe(
        '(1x350k, 2x1000k, 1x450k)'
      );

      expect(buildDepositBreakdownSummary([], 500000).summaryText).toBe('(1x500k)');
      expect(buildDepositBreakdownSummary([], 0).summaryText).toBe('-');
    });
  });

  describe('simulateLebaranDisbursement', () => {
    it('fetches simulation summary from D1 endpoint without cut-off date', async () => {
      const mockSimulation = {
        totalMembers: 2,
        totalAmount: 2000000,
        averageAmount: 1000000,
        cutOffDate: null,
        totalCurrentBalance: 2000000,
        totalRemainingAfterDisbursement: 0,
        members: [
          {
            memberId: 'mem-02',
            memberDepositId: 'md-leb-02',
            nrp: '445566',
            nama: 'Agus Setiawan',
            tanggal_lahir: '1988-11-10',
            bankAccount: '0987654321',
            bankName: 'Bank BRI',
            saldoLebaran: 1000000,
            currentTotalBalance: 1000000,
            eligibleAmount: 1000000,
            remainingAfterDisbursement: 0,
            breakdownSummary: '(1x1000k)',
            hasActiveLoan: false,
            activeLoanRemaining: 0,
            depositHistorySummary: '(1x1000k)',
            depositHistorySegments: [{ count: 1, amount: 1000000, label: '1x1000k' }],
          },
          {
            memberId: 'mem-01',
            memberDepositId: 'md-leb-01',
            nrp: '112233',
            nama: 'Budi Santoso',
            tanggal_lahir: '1984-03-22',
            bankAccount: '1234567890',
            bankName: 'Bank BRI',
            saldoLebaran: 1000000,
            currentTotalBalance: 1000000,
            eligibleAmount: 1000000,
            remainingAfterDisbursement: 0,
            breakdownSummary: '(2x500k)',
            hasActiveLoan: true,
            activeLoanRemaining: 2000000,
            depositHistorySummary: '(2x500k)',
            depositHistorySegments: [{ count: 2, amount: 500000, label: '2x500k' }],
          },
        ],
      };

      vi.mocked(apiFetch).mockResolvedValue({ simulation: mockSimulation });

      const result = await simulateLebaranDisbursement();

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles?action=simulation', {
        method: 'GET',
      });
      expect(result.totalMembers).toBe(2);
      expect(result.totalAmount).toBe(2000000);
      expect(result.averageAmount).toBe(1000000);
      expect(result.members[0].nama).toBe('Agus Setiawan');
      expect(result.members[1].hasActiveLoan).toBe(true);
      expect(result.members[1].activeLoanRemaining).toBe(2000000);
      expect(result.members[1].depositHistorySummary).toBe('(2x500k)');
    });

    it('passes normalized cut_off_date query param when cutOffDate is provided', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        simulation: {
          totalMembers: 1,
          totalAmount: 2400000,
          averageAmount: 2400000,
          cutOffDate: '2026-03-12',
          totalCurrentBalance: 4200000,
          totalRemainingAfterDisbursement: 1800000,
          members: [],
        },
      });

      const sim = await simulateLebaranDisbursement('2026-03-12T12:00:00+07:00');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/lebaran-cycles?action=simulation&cut_off_date=2026-03-12',
        { method: 'GET' }
      );
      expect(sim.cutOffDate).toBe('2026-03-12');
      expect(sim.totalCurrentBalance).toBe(4200000);
      expect(sim.totalRemainingAfterDisbursement).toBe(1800000);
    });

    it('returns empty summary when endpoint returns empty simulation', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        simulation: {
          totalMembers: 0,
          totalAmount: 0,
          averageAmount: 0,
          cutOffDate: null,
          totalCurrentBalance: 0,
          totalRemainingAfterDisbursement: 0,
          members: [],
        },
      });

      const res = await simulateLebaranDisbursement();
      expect(res.totalMembers).toBe(0);
      expect(res.totalAmount).toBe(0);
      expect(res.members).toEqual([]);
    });
  });

  describe('createDisbursementDraft', () => {
    it('creates a new draft cycle via /api/deposits/lebaran-cycles', async () => {
      const mockCycle = {
        id: 'cycle-uuid-01',
        cycle_name: 'Pencairan THR Idul Fitri 1447H',
        disbursement_date: '2026-03-15',
        cut_off_date: '2026-03-15T12:00:00+07:00',
        total_members: 1,
        total_amount: 2500000,
        status: 'DRAFT',
        notes: 'Draf Siklus Pencairan',
        created_by: 'admin-user',
        created_at: '2026-03-15T12:00:00+07:00',
        updated_at: '2026-03-01T10:00:00Z',
      };

      vi.mocked(apiFetch).mockResolvedValue({ success: true, cycle: mockCycle });

      const cycle = await createDisbursementDraft({
        cycleName: 'Pencairan THR Idul Fitri 1447H',
        cutOffDate: '2026-03-15T00:00:00Z',
        notes: 'Draf Siklus Pencairan',
        createdBy: 'admin-user',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create_draft',
          cycle_name: 'Pencairan THR Idul Fitri 1447H',
          cut_off_date: '2026-03-15T00:00:00Z',
          notes: 'Draf Siklus Pencairan',
          created_by: 'admin-user',
        }),
      });
      expect(cycle.id).toBe('cycle-uuid-01');
      expect(cycle.status).toBe('DRAFT');
      expect(cycle.total_members).toBe(1);
      expect(cycle.total_amount).toBe(2500000);
    });

    it('throws error when cycleName or cutOffDate is missing', async () => {
      await expect(
        createDisbursementDraft({ cycleName: '', cutOffDate: '2026-03-15' })
      ).rejects.toThrow('Nama siklus pencairan wajib diisi.');

      await expect(
        createDisbursementDraft({ cycleName: 'THR', cutOffDate: '' })
      ).rejects.toThrow('Tanggal cut-off wajib diisi.');
    });
  });

  describe('approveAndExecuteDisbursement', () => {
    it('executes disbursement atomically via /api/deposits/lebaran-cycles/execute', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        cycleId: 'cycle-01',
        totalMembers: 42,
        totalAmount: 105000000,
        executionMode: 'rpc',
      });

      const res = await approveAndExecuteDisbursement('cycle-01', 'admin-uid', '2026-03-12');

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles/execute', {
        method: 'POST',
        body: JSON.stringify({
          cycle_id: 'cycle-01',
          approver_id: 'admin-uid',
          cut_off_date: '2026-03-12',
        }),
      });
      expect(res.success).toBe(true);
      expect(res.executionMode).toBe('rpc');
      expect(res.totalMembers).toBe(42);
      expect(res.totalAmount).toBe(105000000);
      expect(invalidateMasterCache).toHaveBeenCalledWith('member_deposits');
    });

    it('propagates API error when cycle is already COMPLETED or REJECTED without invalidating cache', async () => {
      vi.mocked(apiFetch).mockRejectedValue(
        new ApiError(
          400,
          'Siklus pencairan lebaran tidak dapat dieksekusi karena berstatus COMPLETED.'
        )
      );

      await expect(
        approveAndExecuteDisbursement('cycle-02', 'admin-id')
      ).rejects.toThrow('tidak dapat dieksekusi karena berstatus COMPLETED');
      expect(invalidateMasterCache).not.toHaveBeenCalled();
    });
  });

  describe('executeLebaranMassPayout & cancelLebaranPayoutCycle (cancel pencairan)', () => {
    it('executeLebaranMassPayout posts action execute to /api/deposits/lebaran-payout and invalidates member_deposits', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        cycleId: 'cycle-lbr-2026',
        payoutDate: '2026-03-20',
        payoutRef: 'LBR-2026-03-20-POLRES',
        satker: 'POLRES',
        totalMembers: 18,
        totalAmount: 36000000,
        executionMode: 'rpc',
      });

      const res = await executeLebaranMassPayout({
        cycleName: 'THR 2026 Satker POLRES',
        payoutDate: '2026-03-20',
        satker: 'POLRES',
        notes: 'Batch 1',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-payout', {
        method: 'POST',
        body: JSON.stringify({
          action: 'execute',
          cycle_name: 'THR 2026 Satker POLRES',
          payout_date: '2026-03-20',
          satker: 'POLRES',
          notes: 'Batch 1',
        }),
      });
      expect(res).toEqual({
        success: true,
        cycleId: 'cycle-lbr-2026',
        payoutDate: '2026-03-20',
        payoutRef: 'LBR-2026-03-20-POLRES',
        satker: 'POLRES',
        totalMembers: 18,
        totalAmount: 36000000,
        executionMode: 'rpc',
      });
      expect(invalidateMasterCache).toHaveBeenCalledWith('member_deposits');
    });

    it('cancelLebaranPayoutCycle posts action cancel_pencairan for full cycle, maps restored fields, and invalidates member_deposits', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        cycleId: 'cycle-01',
        cancelledMembers: 42,
        restoredAmount: 105000000,
        cycleStatus: 'REJECTED',
      });

      const res = await cancelLebaranPayoutCycle({
        cycleId: 'cycle-01',
        reason: '  Koreksi tanggal cut-off  ',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-payout', {
        method: 'POST',
        body: JSON.stringify({
          action: 'cancel_pencairan',
          cycle_id: 'cycle-01',
          reason: 'Koreksi tanggal cut-off',
        }),
      });
      expect(res).toEqual({
        success: true,
        cycleId: 'cycle-01',
        cancelledCount: 42,
        reversedAmount: 105000000,
        cycleStatus: 'REJECTED',
      });
      expect(invalidateMasterCache).toHaveBeenCalledWith('member_deposits');
    });

    it('cancelMemberLebaranPayout and cancelCompletedDisbursement support per-member cancellation and string signature', async () => {
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          success: true,
          cycle_id: 'cycle-02',
          cancelledCount: 1,
          reversedAmount: 2400000,
          cycleStatus: 'COMPLETED',
        })
        .mockResolvedValueOnce({
          success: true,
          cycleId: 'cycle-03',
          cancelledMembers: 5,
          restoredAmount: 10000000,
          cycleStatus: 'REJECTED',
        });

      const memberRes = await cancelMemberLebaranPayout({
        cycleId: 'cycle-02',
        memberId: 'mem-99',
        reason: 'Salah rekening',
      });

      expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/deposits/lebaran-payout', {
        method: 'POST',
        body: JSON.stringify({
          action: 'cancel_pencairan',
          cycle_id: 'cycle-02',
          member_id: 'mem-99',
          reason: 'Salah rekening',
        }),
      });
      expect(memberRes).toEqual({
        success: true,
        cycleId: 'cycle-02',
        cancelledCount: 1,
        reversedAmount: 2400000,
        cycleStatus: 'COMPLETED',
      });

      const cycleRes = await cancelCompletedLebaranPayout('cycle-03', 'Batal massal');
      expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/deposits/lebaran-payout', {
        method: 'POST',
        body: JSON.stringify({
          action: 'cancel_pencairan',
          cycle_id: 'cycle-03',
          reason: 'Batal massal',
        }),
      });
      expect(cycleRes.cancelledCount).toBe(5);
      expect(cycleRes.reversedAmount).toBe(10000000);
      expect(invalidateMasterCache).toHaveBeenCalledTimes(2);
    });

    it('throws validation errors when cycleId or memberId is missing', async () => {
      await expect(cancelLebaranPayoutCycle({ cycleId: '' })).rejects.toThrow(
        'ID siklus pencairan wajib diisi.'
      );
      await expect(cancelCompletedDisbursement('')).rejects.toThrow(
        'ID siklus pencairan wajib diisi.'
      );
      await expect(
        cancelMemberLebaranPayout({ cycleId: 'cycle-1', memberId: '' })
      ).rejects.toThrow('ID anggota wajib diisi.');
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('cancelLebaranPayoutCycle supports optional memberId directly and skips cache invalidation on API error', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        cycleId: 'cycle-09',
        cancelledCount: 1,
        reversedAmount: 1800000,
        cycleStatus: 'COMPLETED',
      });

      const directMemberCancel = await cancelLebaranPayoutCycle({
        cycleId: 'cycle-09',
        memberId: 'mem-19',
        reason: '   ',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-payout', {
        method: 'POST',
        body: JSON.stringify({
          action: 'cancel_pencairan',
          cycle_id: 'cycle-09',
          member_id: 'mem-19',
          reason: undefined,
        }),
      });
      expect(directMemberCancel).toEqual({
        success: true,
        cycleId: 'cycle-09',
        cancelledCount: 1,
        reversedAmount: 1800000,
        cycleStatus: 'COMPLETED',
      });
      expect(invalidateMasterCache).toHaveBeenCalledWith('member_deposits');

      vi.clearAllMocks();
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(400, 'Siklus belum selesai dicairkan.')
      );

      await expect(
        cancelLebaranPayoutCycle({ cycleId: 'cycle-draft', reason: 'Batal' })
      ).rejects.toThrow('Siklus belum selesai dicairkan.');
      expect(invalidateMasterCache).not.toHaveBeenCalled();
    });
  });

  describe('rejectDisbursementDraft', () => {
    it('updates cycle status to REJECTED with notes via PATCH', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        cycle: {
          id: 'cycle-draft-01',
          status: 'REJECTED',
          notes: 'Dibatalkan oleh Pengurus',
          updated_at: '2026-03-01T10:00:00Z',
        },
      });

      const res = await rejectDisbursementDraft('cycle-draft-01', 'Dibatalkan oleh Pengurus');

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles', {
        method: 'PATCH',
        body: JSON.stringify({
          id: 'cycle-draft-01',
          status: 'REJECTED',
          notes: 'Dibatalkan oleh Pengurus',
        }),
      });
      expect(res.id).toBe('cycle-draft-01');
      expect(res.status).toBe('REJECTED');
      expect(res.notes).toBe('Dibatalkan oleh Pengurus');
    });
  });

  describe('getLebaranDisbursementCycles & getLastCompletedLebaranCycle', () => {
    it('retrieves all disbursement cycles ordered by effective date DESC', async () => {
      const mockCycles = [
        { id: 'c-1', cycle_name: 'THR 2025', status: 'COMPLETED', created_at: '2025-03-01' },
        { id: 'c-2', cycle_name: 'THR 2026', status: 'DRAFT', created_at: '2026-03-01' },
      ];

      vi.mocked(apiFetch).mockResolvedValue({ cycles: mockCycles });

      const list = await getLebaranDisbursementCycles();
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles?action=list', {
        method: 'GET',
      });
      expect(list.length).toBe(2);
      expect(list[0].id).toBe('c-2');
    });

    it('retrieves the last completed cycle for cut-off date reference', async () => {
      const mockLastCompleted = {
        id: 'c-1',
        cycle_name: 'THR 2025',
        cut_off_date: '2025-03-25T00:00:00Z',
        status: 'COMPLETED',
      };

      vi.mocked(apiFetch).mockResolvedValue({ cycle: mockLastCompleted });

      const last = await getLastCompletedLebaranCycle();
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/lebaran-cycles?action=last_completed',
        { method: 'GET' }
      );
      expect(last).not.toBeNull();
      expect(last?.id).toBe('c-1');
      expect(last?.status).toBe('COMPLETED');
    });

    it('returns null gracefully when getLastCompletedLebaranCycle request fails', async () => {
      vi.mocked(apiFetch).mockRejectedValue(new Error('Network error'));
      const last = await getLastCompletedLebaranCycle();
      expect(last).toBeNull();
    });
  });

  describe('bulkWithdrawalService instance export', () => {
    it('exposes all core methods on default object instance', () => {
      expect(typeof bulkWithdrawalService.simulateLebaranDisbursement).toBe('function');
      expect(typeof bulkWithdrawalService.createDisbursementDraft).toBe('function');
      expect(typeof bulkWithdrawalService.approveAndExecuteDisbursement).toBe('function');
      expect(typeof bulkWithdrawalService.executeLebaranMassPayout).toBe('function');
      expect(typeof bulkWithdrawalService.cancelLebaranPayoutCycle).toBe('function');
      expect(typeof bulkWithdrawalService.cancelCompletedDisbursement).toBe('function');
      expect(typeof bulkWithdrawalService.cancelCompletedLebaranPayout).toBe('function');
      expect(typeof bulkWithdrawalService.cancelMemberLebaranPayout).toBe('function');
      expect(typeof bulkWithdrawalService.rejectDisbursementDraft).toBe('function');
      expect(typeof bulkWithdrawalService.getLebaranDisbursementCycles).toBe('function');
      expect(typeof bulkWithdrawalService.getLastCompletedLebaranCycle).toBe('function');
      expect(typeof bulkWithdrawalService.getCycleRecipients).toBe('function');
      expect(typeof bulkWithdrawalService.addHistoricalDisbursementDate).toBe('function');
      expect(typeof bulkWithdrawalService.addHistoricalDisbursementDates).toBe('function');
      expect(typeof bulkWithdrawalService.deleteHistoricalDisbursementDate).toBe('function');
      expect(typeof bulkWithdrawalService.executeReplayAllCycles).toBe('function');
      expect(typeof bulkWithdrawalService.recordManualLebaranWithdrawal).toBe('function');
    });
  });

  describe('Historical Dates, Recipients and Replay', () => {
    it('getCycleRecipients retrieves recipient details', async () => {
      const mockItems = [
        {
          id: 'i-1',
          cycle_id: 'c-1',
          member_id: 'm-1',
          nrp: '111',
          member_name: 'Budi',
          amount_disbursed: 500000,
        },
        {
          id: 'i-2',
          cycle_id: 'c-1',
          member_id: 'm-2',
          nrp: '222',
          member_name: 'Agus',
          amount_disbursed: 750000,
        },
      ];

      vi.mocked(apiFetch).mockResolvedValue({ recipients: mockItems });

      const recipients = await bulkWithdrawalService.getCycleRecipients('c-1');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/lebaran-cycles?action=recipients&cycle_id=c-1',
        { method: 'GET' }
      );
      expect(recipients.length).toBe(2);
      expect(recipients[0].member_name).toBe('Budi');
    });

    it('addHistoricalDisbursementDate posts historical cycle request', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        cycle: {
          id: 'c-hist-1',
          disbursement_date: '2024-04-10',
          source_type: 'HISTORICAL_INPUT',
          status: 'COMPLETED',
        },
      });

      const res = await bulkWithdrawalService.addHistoricalDisbursementDate(
        '2024-04-10',
        'Lebaran 2024'
      );

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles', {
        method: 'POST',
        body: JSON.stringify({
          action: 'add_historical',
          date: '2024-04-10',
          cycle_name: 'Lebaran 2024',
          notes: undefined,
        }),
      });
      expect(res.id).toBe('c-hist-1');
      expect(res.source_type).toBe('HISTORICAL_INPUT');
      expect(res.status).toBe('COMPLETED');
    });

    it('addHistoricalDisbursementDates handles multiple dates and returns server errors list', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        added: 2,
        errors: ['Format tanggal tidak valid: "invalid-date" (harus YYYY-MM-DD)'],
      });

      const result = await bulkWithdrawalService.addHistoricalDisbursementDates([
        '2023-04-20',
        'invalid-date',
        '2024-04-10',
      ]);

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles', {
        method: 'POST',
        body: JSON.stringify({
          action: 'add_historical',
          dates: ['2023-04-20', 'invalid-date', '2024-04-10'],
          default_prefix: undefined,
        }),
      });
      expect(result.added).toBe(2);
      expect(result.errors.length).toBe(1);
      expect(result.errors[0]).toContain('Format tanggal tidak valid');
    });

    it('addHistoricalDisbursementDates handles 409 duplicate dates cleanly', async () => {
      vi.mocked(apiFetch).mockRejectedValue(
        new ApiError(409, 'Tanggal pencairan sudah terdaftar', {
          added: 0,
          errors: ['2024-04-10: Tanggal pencairan 2024-04-10 sudah terdaftar dalam siklus.'],
        })
      );

      const result = await bulkWithdrawalService.addHistoricalDisbursementDates(['2024-04-10']);
      expect(result.added).toBe(0);
      expect(result.errors).toEqual([
        '2024-04-10: Tanggal pencairan 2024-04-10 sudah terdaftar dalam siklus.',
      ]);
    });

    it('deleteHistoricalDisbursementDate deletes a cycle via DELETE', async () => {
      vi.mocked(apiFetch).mockResolvedValue({ success: true, deletedId: 'c-to-delete' });

      const success = await bulkWithdrawalService.deleteHistoricalDisbursementDate('c-to-delete');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/deposits/lebaran-cycles?id=c-to-delete',
        { method: 'DELETE' }
      );
      expect(success).toBe(true);
    });

    it('executeReplayAllCycles calls /api/deposits/lebaran-cycles/replay', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        success: true,
        totalCycles: 5,
        totalRecipients: 100,
        totalAmount: 50000000,
        mode: 'rpc',
      });

      const result = await bulkWithdrawalService.executeReplayAllCycles();
      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles/replay', {
        method: 'POST',
      });
      expect(result.success).toBe(true);
      expect(result.mode).toBe('rpc');
      expect(result.totalCycles).toBe(5);
      expect(result.totalRecipients).toBe(100);
      expect(result.totalAmount).toBe(50000000);
      expect(invalidateMasterCache).toHaveBeenCalledWith('member_deposits');
    });

    it('recordManualLebaranWithdrawal posts record_manual action', async () => {
      vi.mocked(apiFetch).mockResolvedValue({ success: true });

      await bulkWithdrawalService.recordManualLebaranWithdrawal({
        memberId: 'mem-10',
        memberName: 'Sertu Bambang',
        nrp: '998877',
        amount: 500000,
        transactionDate: '2026-03-15',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/deposits/lebaran-cycles', {
        method: 'POST',
        body: JSON.stringify({
          action: 'record_manual',
          member_id: 'mem-10',
          member_name: 'Sertu Bambang',
          nrp: '998877',
          bank_account: undefined,
          amount: 500000,
          transaction_date: '2026-03-15',
          cycle_name: undefined,
          notes: undefined,
        }),
      });
    });
  });

  describe('Cut-Off Date Enforcement & Pure Breakdown Helpers', () => {
    it('prioritizes cut_off_date over disbursement_date and formats Indonesian date without timezone shift', () => {
      expect(normalizeCutOffDateOnly('2026-03-01T12:00:00+07:00')).toBe('2026-03-01');
      expect(buildEffectiveDisbursementTimestamp('2026-03-01')).toBe('2026-03-01T12:00:00+07:00');
      expect(
        resolveCycleEffectiveDate({
          cut_off_date: '2026-03-01T00:00:00+00:00',
          disbursement_date: '2026-11-20',
          created_at: '2026-11-20T09:34:54Z',
        })
      ).toBe('2026-03-01');
      expect(
        formatCycleDisplayDate({
          cut_off_date: '2026-03-01T00:00:00+00:00',
          disbursement_date: '2026-11-20',
        })
      ).toBe('1 Maret 2026');
    });

    it('identifies opening balance deposits and cut-off eligible transactions accurately', () => {
      const openingTx = {
        amount: 2000000,
        transaction_type: 'deposit',
        for_year: 2026,
        for_month: 2,
        transaction_date: '2026-03-01',
        description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
      };
      const janTx = {
        amount: 200000,
        transaction_type: 'deposit',
        for_year: 2026,
        for_month: 1,
        transaction_date: '2026-01-10',
        description: 'Setoran Rutin Bulan 01/2026',
      };
      const febTx = {
        amount: 200000,
        transaction_type: 'deposit',
        for_year: 2026,
        for_month: 2,
        transaction_date: '2026-02-10',
        description: 'Setoran Rutin Bulan 02/2026',
      };
      const marTx = {
        amount: 200000,
        transaction_type: 'deposit',
        for_year: 2026,
        for_month: 3,
        transaction_date: '2026-03-10',
        description: 'Setoran Rutin Bulan 03/2026',
      };

      expect(isOpeningBalanceDeposit(openingTx)).toBe(true);
      expect(isOpeningBalanceDeposit(janTx)).toBe(false);

      expect(isTransactionEligibleForCutOff(openingTx, '2026-03-12')).toBe(true);
      expect(isTransactionEligibleForCutOff(janTx, '2026-03-12')).toBe(true);
      expect(isTransactionEligibleForCutOff(febTx, '2026-03-12')).toBe(true);
      expect(isTransactionEligibleForCutOff(marTx, '2026-03-12')).toBe(false);

      const summary = buildCutOffBreakdownSummary([openingTx, janTx, febTx], 2400000);
      expect(summary).toContain('Saldo Awal');
      expect(summary).toContain('2 bln');
      expect(summary).toContain('Jan–Feb 2026');
    });
  });
});
