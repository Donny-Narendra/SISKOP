import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import LaporanMutasiBarang from './LaporanMutasiBarang';
import laporanMutasiRawSource from './LaporanMutasiBarang.tsx?raw';
import {
  filterInventoryMutationsLocally,
  type InventoryMutation,
} from '../../services/inventoryMutationService';
import { getDataOrigin, markDataOrigin } from '../../utils/dataOrigin';

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

describe('LaporanMutasiBarang (Cache, Filter Lokal, & Opsi B)', () => {
  it('merender struktur halaman dengan label data-origin-static dan nilai KPI VIRTUAL_COMPUTED (Opsi B)', () => {
    const html = renderToStaticMarkup(<LaporanMutasiBarang />);

    expect(html).toContain('Laporan Mutasi Barang Gudang');
    expect(html).toContain('Sinkronkan');
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
    // Tidak ada hardcode wrapper global <DataOriginScope origin="D1_LIVE">
    expect(html).not.toContain('data-testid="admin-layout"><div data-origin="D1_LIVE"');
  });

  it('tidak lagi memanggil ?mode=products maupun menembak D1 saat mengetik searchQuery atau mengganti mutationType', () => {
    const src = laporanMutasiRawSource;
    expect(src).not.toContain('?mode=products');
    expect(src).not.toContain('<DataOriginScope origin="D1_LIVE">');
    expect(src).toContain('<DataOriginScope');
    expect(src).toContain('as="tr"');
    expect(src).toContain('source={item}');
    expect(src).toContain('filterInventoryMutationsLocally');
    expect(src).toContain('origin="VIRTUAL_COMPUTED"');
  });

  it('filterInventoryMutationsLocally menyaring jenis mutasi & kata kunci di memori sambil mempertahankan DataOrigin baris', () => {
    const rowCache = markDataOrigin<InventoryMutation>(
      {
        mutation_id: 'mut-1',
        mutation_date: '2026-12-16T08:00:00.000Z',
        product_id: 'prod-1',
        product_name: 'Beras 5kg',
        sku: 'BRS-01',
        unit: 'karung',
        mutation_type: 'MASUK_PEMBELIAN',
        type_label: 'Restock Pembelian',
        reference_number: 'PO-001',
        qty_in: 10,
        qty_out: 0,
        unit_price: 50000,
        notes: 'Restock Supplier',
        balance_after: 10,
      },
      'INDEXEDDB_CACHE'
    );
    const rowLive = markDataOrigin<InventoryMutation>(
      {
        mutation_id: 'mut-2',
        mutation_date: '2026-12-16T10:00:00.000Z',
        product_id: 'prod-1',
        product_name: 'Beras 5kg',
        sku: 'BRS-01',
        unit: 'karung',
        mutation_type: 'KELUAR_PENJUALAN',
        type_label: 'Penjualan Kasir',
        reference_number: 'SL-002',
        qty_in: 0,
        qty_out: 3,
        unit_price: 60000,
        notes: 'Penjualan Kasir',
        balance_after: 7,
      },
      'D1_LIVE'
    );

    const byType = filterInventoryMutationsLocally([rowCache, rowLive], {
      mutationType: 'MASUK_PEMBELIAN',
    });
    expect(byType.mutations).toHaveLength(1);
    expect(byType.mutations[0].reference_number).toBe('PO-001');
    expect(getDataOrigin(byType.mutations[0])).toBe('INDEXEDDB_CACHE');
    expect(byType.kpi.totalMasuk).toBe(10);

    const bySearch = filterInventoryMutationsLocally([rowCache, rowLive], {
      search: 'SL-002',
    });
    expect(bySearch.mutations).toHaveLength(1);
    expect(bySearch.mutations[0].mutation_id).toBe('mut-2');
    expect(getDataOrigin(bySearch.mutations[0])).toBe('D1_LIVE');
    expect(bySearch.kpi.totalKeluar).toBe(3);
  });
});
