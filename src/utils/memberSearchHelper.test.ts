import { describe, it, expect } from 'vitest';
import {
  filterAndRankMembers,
  formatMemberNoRef,
  formatMemberSatker,
  matchesMemberSearchQuery,
  MemberSearchable,
} from './memberSearchHelper';

const sampleMembers: MemberSearchable[] = [
  {
    id: 'm-1',
    nomor_referensi: '1933',
    nrp: '79060276',
    nama: 'Agus Setiawan',
    satker: 'NGAWI',
  },
  {
    id: 'm-2',
    nomor_referensi: 933,
    nrp: '951001',
    nama: 'Dedi Kurniawan',
    satker: 'PITU',
  },
  {
    id: 'm-3',
    nomor_referensi: '251',
    nrp: '951002',
    nama: 'Budi Santoso',
    satker: 'GENENG',
  },
  {
    id: 'm-4',
    nomor_referensi: null,
    nrp: null,
    nama: 'Candra Wijaya',
    satker: null,
  },
];

describe('memberSearchHelper', () => {
  describe('formatMemberNoRef & formatMemberSatker', () => {
    it('formats nomor_referensi and satker safely', () => {
      expect(formatMemberNoRef('933')).toBe('933');
      expect(formatMemberNoRef(933)).toBe('933');
      expect(formatMemberNoRef('  45  ')).toBe('45');
      expect(formatMemberNoRef('')).toBe('-');
      expect(formatMemberNoRef(null)).toBe('-');
      expect(formatMemberNoRef(undefined)).toBe('-');

      expect(formatMemberSatker(' PITU ')).toBe('PITU');
      expect(formatMemberSatker('')).toBe('');
      expect(formatMemberSatker(null)).toBe('');
    });
  });

  describe('matchesMemberSearchQuery', () => {
    it('matches case-insensitively on nomor_referensi, nrp, nama, and satker', () => {
      expect(matchesMemberSearchQuery(sampleMembers[1], '933')).toBe(true);
      expect(matchesMemberSearchQuery(sampleMembers[1], '951001')).toBe(true);
      expect(matchesMemberSearchQuery(sampleMembers[1], 'dedi')).toBe(true);
      expect(matchesMemberSearchQuery(sampleMembers[1], 'pitu')).toBe(true);
      expect(matchesMemberSearchQuery(sampleMembers[2], 'GENENG')).toBe(true);
      expect(matchesMemberSearchQuery(sampleMembers[0], 'ngawi')).toBe(true);
      expect(matchesMemberSearchQuery(sampleMembers[3], 'xyz')).toBe(false);
    });
  });

  describe('filterAndRankMembers', () => {
    it('returns members sorted by nama when query is empty and respects limit', () => {
      const sorted = filterAndRankMembers(sampleMembers, '');
      expect(sorted.map((m) => m.id)).toEqual(['m-1', 'm-3', 'm-4', 'm-2']);

      const limited = filterAndRankMembers(sampleMembers, '   ', 2);
      expect(limited.map((m) => m.id)).toEqual(['m-1', 'm-3']);
    });

    it('ranks exact nomor_referensi and nrp matches first', () => {
      const byRef = filterAndRankMembers(sampleMembers, '933');
      expect(byRef.map((m) => m.id)).toEqual(['m-2', 'm-1']);

      const byNrp = filterAndRankMembers(sampleMembers, '79060276');
      expect(byNrp.map((m) => m.id)).toEqual(['m-1']);
    });

    it('filters by satker and nama case-insensitively and applies limit', () => {
      expect(filterAndRankMembers(sampleMembers, 'pitu').map((m) => m.id)).toEqual(['m-2']);
      expect(filterAndRankMembers(sampleMembers, 'ngawi').map((m) => m.id)).toEqual(['m-1']);
      expect(filterAndRankMembers(sampleMembers, 'geneng').map((m) => m.id)).toEqual(['m-3']);
      expect(filterAndRankMembers(sampleMembers, '95100', 1).map((m) => m.id)).toEqual(['m-2']);
    });
  });
});
