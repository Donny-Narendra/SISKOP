import { describe, it, expect } from 'vitest';
import {
  SATKER_ALL,
  SATKER_UNASSIGNED,
  normalizeSatker,
  buildSatkerOptions,
  matchesSatkerFilter,
  getSatkerFileSlug,
} from './satkerHelper';

describe('satkerHelper', () => {
  it('normalizes satker values cleanly', () => {
    expect(normalizeSatker('  ngawi  ')).toBe('NGAWI');
    expect(normalizeSatker('Pitu')).toBe('PITU');
    expect(normalizeSatker(null)).toBe('');
    expect(normalizeSatker(undefined)).toBe('');
    expect(normalizeSatker('   ')).toBe('');
  });

  it('builds options sorted by member count DESC then alphabetically ASC and picks most populous default', () => {
    const result = buildSatkerOptions([
      { satker: 'PITU' },
      { satker: ' ngawi ' },
      { satker: 'GENENG' },
      { satker: 'NGAWI' },
      { satker: 'Ngawi' },
      { satker: 'Pitu' },
      { satker: 'KWADUNGAN' },
      { satker: 'GENENG' },
      { satker: '' },
      { satker: null },
    ]);

    expect(result.defaultSatker).toBe('NGAWI');
    expect(result.unassignedCount).toBe(2);
    expect(result.totalCount).toBe(10);
    expect(result.options).toEqual([
      { value: 'NGAWI', label: 'NGAWI (3 Anggota)', count: 3 },
      { value: 'GENENG', label: 'GENENG (2 Anggota)', count: 2 },
      { value: 'PITU', label: 'PITU (2 Anggota)', count: 2 },
      { value: 'KWADUNGAN', label: 'KWADUNGAN (1 Anggota)', count: 1 },
    ]);
  });

  it('falls back defaultSatker to ALL when no member has a satker value', () => {
    const emptyResult = buildSatkerOptions([]);
    expect(emptyResult.defaultSatker).toBe(SATKER_ALL);
    expect(emptyResult.options).toEqual([]);
    expect(emptyResult.unassignedCount).toBe(0);

    const nullOnly = buildSatkerOptions([{ satker: null }, { satker: '  ' }]);
    expect(nullOnly.defaultSatker).toBe(SATKER_ALL);
    expect(nullOnly.unassignedCount).toBe(2);
    expect(nullOnly.totalCount).toBe(2);
  });

  it('filters members accurately across ALL, UNASSIGNED, and specific satker', () => {
    expect(matchesSatkerFilter('NGAWI', SATKER_ALL)).toBe(true);
    expect(matchesSatkerFilter(null, SATKER_ALL)).toBe(true);

    expect(matchesSatkerFilter('', SATKER_UNASSIGNED)).toBe(true);
    expect(matchesSatkerFilter(null, SATKER_UNASSIGNED)).toBe(true);
    expect(matchesSatkerFilter('PITU', SATKER_UNASSIGNED)).toBe(false);

    expect(matchesSatkerFilter(' ngawi ', 'NGAWI')).toBe(true);
    expect(matchesSatkerFilter('PITU', 'NGAWI')).toBe(false);
    expect(matchesSatkerFilter(null, 'NGAWI')).toBe(false);
  });

  it('produces safe filename slugs for satker selections', () => {
    expect(getSatkerFileSlug(SATKER_ALL)).toBe('SEMUA-SATKER');
    expect(getSatkerFileSlug(SATKER_UNASSIGNED)).toBe('BELUM-DIISI');
    expect(getSatkerFileSlug('Polsek Ngawi Kota')).toBe('POLSEK-NGAWI-KOTA');
  });
});
