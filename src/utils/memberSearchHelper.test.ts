import { describe, it, expect } from 'vitest';
import type { Anggota } from '../services/memberService';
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

    it('works seamlessly with Anggota objects from getSyncedActiveMembers(), supports REF- prefix & no_referensi, ignores member.id, and preserves all fields', () => {
      type SyncedAndLegacyMember = Anggota & { no_referensi?: string | number | null };

      const syncedMembers: SyncedAndLegacyMember[] = [
        {
          id: 'uuid-999-internal',
          nomor_referensi: 'REF-001',
          nrp: '810001',
          nama: 'Sertu Ahmad Yani',
          satker: 'PITU',
          thp: 6100000,
          master_thp: 6200000,
          take_home_pay: 6100000,
          angsuran_lain_lain: 150000,
          membership_status: 'ACTIVE',
          status: 'aktif',
          bank_account_number: '1122334455',
        },
        {
          id: 'uuid-001-noise',
          nomor_referensi: '0015',
          nrp: '810002',
          nama: 'Kopda Budi Pratama',
          satker: 'NGAWI',
          master_thp: 5000000,
          take_home_pay: 5000000,
          membership_status: 'ACTIVE',
          status: 'aktif',
          bank_account_number: null,
        },
        {
          id: 'uuid-legacy-ref',
          nomor_referensi: null,
          no_referensi: 'REF-77',
          nrp: '810003',
          nama: 'Serka Cahyo Wibowo',
          satker: 'GENENG',
          thp: 5500000,
          master_thp: 5500000,
          take_home_pay: 5500000,
          membership_status: 'ACTIVE',
          status: 'aktif',
          bank_account_number: '5544332211',
        },
      ];

      // Searching '001' ranks exact bare ref 'REF-001' ahead of prefix '0015'
      const byBareRef = filterAndRankMembers(syncedMembers, '001');
      expect(byBareRef.map((m) => m.id)).toEqual(['uuid-999-internal', 'uuid-001-noise']);

      // Preserves all required Anggota fields untouched on returned objects
      expect(byBareRef[0]).toEqual(syncedMembers[0]);
      expect(byBareRef[0].thp).toBe(6100000);
      expect(byBareRef[0].master_thp).toBe(6200000);
      expect(byBareRef[0].take_home_pay).toBe(6100000);
      expect(byBareRef[0].angsuran_lain_lain).toBe(150000);
      expect(byBareRef[0].bank_account_number).toBe('1122334455');
      expect(byBareRef[0].membership_status).toBe('ACTIVE');
      expect(byBareRef[0].status).toBe('aktif');

      // Searching with 'REF-' prefix matches both nomor_referensi and legacy no_referensi and preserves ranking
      expect(filterAndRankMembers(syncedMembers, 'ref-001').map((m) => m.id)).toEqual([
        'uuid-999-internal',
        'uuid-001-noise',
      ]);
      expect(filterAndRankMembers(syncedMembers, 'ref-77').map((m) => m.id)).toEqual([
        'uuid-legacy-ref',
      ]);
      expect(filterAndRankMembers(syncedMembers, '77').map((m) => m.id)).toEqual([
        'uuid-legacy-ref',
      ]);
      expect(matchesMemberSearchQuery(syncedMembers[2], 'REF-77')).toBe(true);
      expect(matchesMemberSearchQuery(syncedMembers[1], 'REF-0015')).toBe(true);

      // Searching by satker works case-insensitively
      expect(filterAndRankMembers(syncedMembers, 'geneng').map((m) => m.id)).toEqual([
        'uuid-legacy-ref',
      ]);

      // Does NOT match on member.id UUID strings
      expect(filterAndRankMembers(syncedMembers, 'uuid-999')).toEqual([]);
      expect(matchesMemberSearchQuery(syncedMembers[0], 'uuid-999')).toBe(false);
    });
  });
});
