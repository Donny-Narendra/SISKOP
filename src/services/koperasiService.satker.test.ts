import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { mockFrom, mockInsertAuditLog, mockShowToast } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockInsertAuditLog: vi.fn(),
  mockShowToast: vi.fn(),
}));

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: mockFrom,
  },
}));

vi.mock('./auditService', () => ({
  insertAuditLog: mockInsertAuditLog,
  isAuditLoggingEnabled: vi.fn().mockResolvedValue(true),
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
    mockInsertAuditLog.mockResolvedValue({ data: null, error: null });
  });

  it('returns zero counts without querying Supabase when updates is empty', async () => {
    const result = await batchUpdateMemberSatker([]);
    expect(result).toEqual({ updatedCount: 0, errors: [] });
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockInsertAuditLog).not.toHaveBeenCalled();
  });

  it('normalizes satker, deduplicates by id, groups by satker, and chunks updates in 100-item batches', async () => {
    const updateCalls: Array<{ payload: any; col: string; values: string[] }> = [];

    mockFrom.mockImplementation((table: string) => {
      expect(table).toBe('anggota');
      return {
        update: (payload: any) => ({
          in: (col: string, values: string[]) => ({
            select: async () => {
              updateCalls.push({ payload, col, values });
              return {
                data: values.map((v) => ({ id: v })),
                error: null,
              };
            },
          }),
        }),
      };
    });

    const items = [
      // Duplicate id: last write ('  ngawi  ') should win over 'pitu'
      { id: 'm-1', satker: 'pitu' },
      { id: 'm-1', satker: '  ngawi  ' },
      // 120 items for GENENG -> should split into 100 + 20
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

    // 1 request for NGAWI (1), 2 requests for GENENG (100 + 20), 1 request for null via nrp (1)
    expect(updateCalls).toHaveLength(4);
    expect(updateCalls[0]).toEqual({ payload: { satker: 'NGAWI' }, col: 'id', values: ['m-1'] });
    expect(updateCalls[1].payload).toEqual({ satker: 'GENENG' });
    expect(updateCalls[1].values).toHaveLength(100);
    expect(updateCalls[2].payload).toEqual({ satker: 'GENENG' });
    expect(updateCalls[2].values).toHaveLength(20);
    expect(updateCalls[3]).toEqual({ payload: { satker: null }, col: 'nrp', values: ['12345'] });

    expect(progressEvents[progressEvents.length - 1]).toEqual([122, 122]);
    expect(mockInsertAuditLog).toHaveBeenCalledTimes(1);
    expect(mockInsertAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        table_name: 'anggota',
        action: 'BATCH_UPDATE_SATKER',
      })
    );
  });

  it('collects chunk errors without throwing and reports partial updatedCount', async () => {
    mockFrom.mockImplementation(() => ({
      update: (payload: any) => ({
        in: (_col: string, values: string[]) => ({
          select: async () => {
            if (payload.satker === 'PITU') {
              return { data: null, error: { message: 'RLS denied' } };
            }
            return { data: values.map((v) => ({ id: v })), error: null };
          },
        }),
      }),
    }));

    const result = await batchUpdateMemberSatker([
      { id: 'm-1', satker: 'NGAWI' },
      { id: 'm-2', satker: 'PITU' },
    ]);

    expect(result.updatedCount).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('PITU');
    expect(result.errors[0]).toContain('RLS denied');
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
