import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { mockApiFetch, mockShowToast } = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockShowToast: vi.fn(),
}));

vi.mock('../lib/apiClient', () => ({
  apiFetch: mockApiFetch,
}));

vi.mock('../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn(),
  }),
}));

import { batchUpdateMemberSatker } from './koperasiService';
import BatchUpdateSatkerModal from '../components/admin/BatchUpdateSatkerModal';

describe('batchUpdateMemberSatker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns zero counts without calling API when updates is empty', async () => {
    const result = await batchUpdateMemberSatker([]);
    expect(result).toEqual({ updatedCount: 0, errors: [] });
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('normalizes satker, deduplicates by id, and chunks updates in 100-item batches via /api/members/batch', async () => {
    const batchRequests: Array<{ action: string; items: any[] }> = [];

    mockApiFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      expect(url).toBe('/api/members/batch');
      expect(options?.method).toBe('POST');
      const parsed = JSON.parse(String(options?.body || '{}'));
      batchRequests.push(parsed);
      return {
        success: true,
        updatedCount: parsed.items.length,
        errors: [],
      };
    });

    const items = [
      // Duplicate id: last write ('  ngawi  ') should win over 'pitu'
      { id: 'm-1', satker: 'pitu' },
      { id: 'm-1', satker: '  ngawi  ' },
      // 120 items for GENENG
      ...Array.from({ length: 120 }, (_, i) => ({
        id: `g-${i}`,
        satker: 'geneng',
      })),
      // NRP fallback with '-' -> normalized to null
      { nrp: ' 12345 ', satker: '-' },
    ];

    const progressEvents: Array<[number, number]> = [];
    const result = await batchUpdateMemberSatker(items, (processed, total) => {
      progressEvents.push([processed, total]);
    });

    expect(result.errors).toEqual([]);
    expect(result.updatedCount).toBe(122);

    // 122 unique items split into 2 batches (100 + 22)
    expect(batchRequests).toHaveLength(2);
    expect(batchRequests[0].action).toBe('update_satker');
    expect(batchRequests[0].items).toHaveLength(100);
    expect(batchRequests[0].items[0]).toEqual({ id: 'm-1', nrp: undefined, satker: 'NGAWI' });
    expect(batchRequests[1].action).toBe('update_satker');
    expect(batchRequests[1].items).toHaveLength(22);
    expect(batchRequests[1].items[21]).toEqual({ id: undefined, nrp: '12345', satker: null });

    expect(progressEvents).toEqual([
      [100, 122],
      [122, 122],
    ]);
  });

  it('collects chunk errors without throwing and reports partial updatedCount', async () => {
    let callIdx = 0;
    mockApiFetch.mockImplementation(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return { success: true, updatedCount: 100, errors: [] };
      }
      throw new Error('Unauthorized batch update');
    });

    const items = Array.from({ length: 105 }, (_, i) => ({
      id: `m-${i}`,
      satker: 'NGAWI',
    }));

    const result = await batchUpdateMemberSatker(items);

    expect(result.updatedCount).toBe(100);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('5 data');
    expect(result.errors[0]).toContain('Unauthorized batch update');
  });
});

describe('BatchUpdateSatkerModal UI Structure', () => {
  it('renders nothing when closed and renders both tabs when open', () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(BatchUpdateSatkerModal, {
        isOpen: false,
        onClose: () => {},
        members: [],
        onSuccess: () => {},
      })
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      React.createElement(BatchUpdateSatkerModal, {
        isOpen: true,
        onClose: () => {},
        members: [
          { id: '1', nrp: '111', nama: 'Budi', satker: null },
          { id: '2', nrp: '222', nama: 'Sari', satker: 'NGAWI' },
        ],
        onSuccess: () => {},
      })
    );

    expect(openHtml).toContain('Update Massal Satker Anggota');
    expect(openHtml).toContain('Unggah Excel Satker (.xlsx)');
    expect(openHtml).toContain('Pilih Cepat di Layar');
    expect(openHtml).toContain('1 kosong');
    expect(openHtml).toContain('Unduh Daftar Anggota (.xlsx)');
    expect(openHtml).toContain('Simpan Perubahan Satker');
  });
});
