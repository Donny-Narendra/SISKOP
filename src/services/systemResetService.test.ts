import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  PRESERVED_MASTER_TABLES,
  RESET_CONFIRMATION_PHRASE,
  TRANSACTIONAL_PREVIEW_TABLES,
  clearTransactionalLocalCaches,
  executeSystemTransactionalReset,
  getTransactionalResetPreview,
} from './systemResetService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const mockStorage: Record<string, string> = {};
const localStorageMock = {
  getItem: vi.fn((key: string) => mockStorage[key] ?? null),
  setItem: vi.fn((key: string, value: string) => {
    mockStorage[key] = value.toString();
  }),
  removeItem: vi.fn((key: string) => {
    delete mockStorage[key];
  }),
  clear: vi.fn(() => {
    for (const key of Object.keys(mockStorage)) {
      delete mockStorage[key];
    }
  }),
};

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

describe('systemResetService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
  });

  it('defines the exact 9 whitelisted master tables matching D1 schema', () => {
    const tableNames = PRESERVED_MASTER_TABLES.map((item) => item.name);
    expect(tableNames).toEqual([
      'anggota',
      'deposit_types',
      'cooperative_settings',
      'loan_types',
      'users',
      'pos_settings',
      'product_categories',
      'products',
      'savings_rate_tiers',
    ]);
    expect(tableNames).toHaveLength(9);
  });

  it('rejects empty, invalid, and lowercase confirmation phrases without calling apiFetch', async () => {
    await expect(executeSystemTransactionalReset('')).rejects.toThrow(
      `Frasa konfirmasi tidak valid. Ketik tepat: ${RESET_CONFIRMATION_PHRASE}`
    );
    await expect(executeSystemTransactionalReset('RESET DATA')).rejects.toThrow(
      `Frasa konfirmasi tidak valid. Ketik tepat: ${RESET_CONFIRMATION_PHRASE}`
    );
    await expect(executeSystemTransactionalReset('reset data transaksi')).rejects.toThrow(
      `Frasa konfirmasi tidak valid. Ketik tepat: ${RESET_CONFIRMATION_PHRASE}`
    );

    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('calls POST /api/system/reset, normalizes result, and clears transactional localStorage', async () => {
    mockStorage.simkop_active_shift_id = 'shift-1';
    mockStorage.simkop_active_shift_data = '{"id":"shift-1"}';
    mockStorage.simkop_pos_cart = '[{"id":"p1"}]';
    mockStorage.simkop_parked_sales_local = '[{"id":"park-1"}]';
    mockStorage.simkop_koperasi_profile = '{"nama_koperasi":"UTUH"}';

    (apiFetch as any).mockResolvedValue({
      success: true,
      truncated_count: 14,
      truncated_tables: ['cash_flow', 'deposit_transactions', 'sales'],
      preserved_tables: PRESERVED_MASTER_TABLES.map((t) => t.name),
      restored_members_count: 2,
    });

    const result = await executeSystemTransactionalReset('  RESET DATA TRANSAKSI  ');

    expect(apiFetch).toHaveBeenCalledWith('/api/system/reset', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reset_transactional',
        confirmation_phrase: 'RESET DATA TRANSAKSI',
      }),
    });
    expect(result).toEqual({
      success: true,
      truncatedCount: 14,
      truncatedTables: ['cash_flow', 'deposit_transactions', 'sales'],
      preservedTables: PRESERVED_MASTER_TABLES.map((t) => t.name),
      restoredMembersCount: 2,
    });

    expect(mockStorage.simkop_active_shift_id).toBeUndefined();
    expect(mockStorage.simkop_active_shift_data).toBeUndefined();
    expect(mockStorage.simkop_pos_cart).toBeUndefined();
    expect(mockStorage.simkop_parked_sales_local).toBeUndefined();
    expect(mockStorage.simkop_koperasi_profile).toBe('{"nama_koperasi":"UTUH"}');
  });

  it('propagates unauthorized or backend execution errors from /api/system/reset without clearing caches', async () => {
    mockStorage.simkop_active_shift_id = 'shift-1';

    (apiFetch as any).mockRejectedValue(
      new Error('Forbidden: Hanya admin yang diizinkan mengakses sumber daya ini.')
    );

    await expect(executeSystemTransactionalReset('RESET DATA TRANSAKSI')).rejects.toThrow(
      'Forbidden: Hanya admin yang diizinkan mengakses sumber daya ini.'
    );
    expect(mockStorage.simkop_active_shift_id).toBe('shift-1');
  });

  it('getTransactionalResetPreview calls GET /api/system/reset and aggregates row counts safely', async () => {
    (apiFetch as any).mockResolvedValue({
      totalRows: 180,
      tables: [
        { table: 'cash_flow', label: 'Arus Kas', count: 42 },
        { table: 'deposit_transactions', label: 'Mutasi Simpanan', count: 120 },
        { table: 'sales', label: 'Penjualan POS', count: 18 },
      ],
    });

    const preview = await getTransactionalResetPreview();

    expect(apiFetch).toHaveBeenCalledWith('/api/system/reset');
    expect(preview.tables).toHaveLength(TRANSACTIONAL_PREVIEW_TABLES.length);
    expect(preview.totalRows).toBe(180);
    expect(preview.tables.find((t) => t.table === 'cash_flow')?.count).toBe(42);
    expect(preview.tables.find((t) => t.table === 'fiscal_year_closings')?.count).toBe(0);
    expect(preview.tables.find((t) => t.table === 'purchase_returns')?.count).toBe(0);
  });

  it('getTransactionalResetPreview falls back to zero counts when API fails', async () => {
    (apiFetch as any).mockRejectedValue(new Error('Network timeout'));

    const preview = await getTransactionalResetPreview();

    expect(preview.tables).toHaveLength(TRANSACTIONAL_PREVIEW_TABLES.length);
    expect(preview.totalRows).toBe(0);
    expect(preview.tables.every((t) => t.count === 0)).toBe(true);
  });

  it('clearTransactionalLocalCaches safely handles localStorage errors', () => {
    localStorageMock.removeItem.mockImplementationOnce(() => {
      throw new Error('SecurityError');
    });

    expect(() => clearTransactionalLocalCaches()).not.toThrow();
  });
});
