import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockNavigate,
  mockShowToast,
  mockApiFetch,
  mockGetSyncedActiveMembers,
  mockGetMemberFinancials,
} = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockShowToast: vi.fn(),
  mockApiFetch: vi.fn(),
  mockGetSyncedActiveMembers: vi.fn(),
  mockGetMemberFinancials: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: '/admin/kasir', search: '', state: null }),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => ({
    user: { id: 'admin-pos-01', role: 'admin', full_name: 'Admin Kasir' },
    loading: false,
  }),
}));

vi.mock('../../lib/apiClient', () => ({
  apiFetch: mockApiFetch,
}));

vi.mock('../../services/koperasiService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/koperasiService')>();
  return {
    ...actual,
    getSyncedActiveMembers: mockGetSyncedActiveMembers,
  };
});

vi.mock('../../services/posCreditService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/posCreditService')>();
  mockGetMemberFinancials.mockImplementation(actual.getMemberFinancials);
  return {
    ...actual,
    getMemberFinancials: mockGetMemberFinancials,
  };
});

vi.mock('../../services/posSettingsService', () => ({
  getPosSettings: vi.fn().mockResolvedValue({ member_discount_percentage: 5 }),
}));

vi.mock('../../services/cashierShiftService', () => ({
  getActiveShift: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../services/posParkedService', () => ({
  holdTransaction: vi.fn(),
  getParkedSales: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../services/settingsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/settingsService')>();
  return {
    ...actual,
    getKoperasiProfile: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('../../services/posPrinterService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/posPrinterService')>();
  return {
    ...actual,
    loadPrinterConfig: vi.fn(() => actual.DEFAULT_POS_PRINTER_CONFIG),
    getBluetoothConnectionStatus: vi.fn(() => ({
      connected: false,
      deviceName: null,
    })),
    subscribeBluetoothStatus: vi.fn(() => () => {}),
  };
});

import POSPage, { fetchSyncedActivePosMembers } from './index';
import { getMemberFinancials } from '../../services/posCreditService';

describe('POSPage (/admin/kasir) - Synced Active Members & Live Financials', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApiFetch.mockResolvedValue({});
  });

  it('fetchSyncedActivePosMembers delegates to getSyncedActiveMembers without direct /api/members?status=aktif call', async () => {
    const sampleMembers = [
      {
        id: 'mem-001',
        nomor_referensi: 'REF-001',
        nrp: '85020954',
        nama: 'HARIYANTO',
        satker: 'PITU',
        status: 'aktif',
        membership_status: 'ACTIVE' as const,
      },
    ];
    mockGetSyncedActiveMembers.mockResolvedValue(sampleMembers);

    const initialResult = await fetchSyncedActivePosMembers();
    expect(initialResult).toEqual(sampleMembers);
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(1, {
      forceRefresh: undefined,
    });

    const refreshedResult = await fetchSyncedActivePosMembers({ forceRefresh: true });
    expect(refreshedResult).toEqual(sampleMembers);
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(2, {
      forceRefresh: true,
    });

    expect(mockApiFetch).not.toHaveBeenCalledWith(
      '/api/members?status=aktif',
      expect.anything()
    );
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('renders Identitas Anggota Koperasi section and Segarkan daftar anggota button in POSPage', () => {
    const html = renderToStaticMarkup(<POSPage />);

    expect(html).toContain('Identitas Anggota Koperasi');
    expect(html).toContain('title="Segarkan daftar anggota"');
    expect(html).toContain('aria-label="Segarkan daftar anggota"');
    expect(html).toContain('lucide-refresh-cw');
  });

  it('keeps getMemberFinancials uncached and live from D1 for a selected member', async () => {
    mockApiFetch.mockResolvedValueOnce({
      belanjaBalance: 250000,
      remainingCreditLimit: 1100000,
      thpSafetyThreshold: 1500000,
    });

    const financials = await getMemberFinancials('mem-001');

    expect(mockGetMemberFinancials).toHaveBeenCalledWith('mem-001');
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/store-credit?mode=member-financials&member_id=mem-001',
      { method: 'GET' }
    );
    expect(financials).toEqual({
      belanjaBalance: 250000,
      remainingCreditLimit: 1100000,
      thpSafetyThreshold: 1500000,
    });
  });
});
