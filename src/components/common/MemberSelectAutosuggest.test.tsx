import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import MemberSelectAutosuggest, {
  MemberAutosuggestOption,
  filterAndSortMemberSuggestions
} from './MemberSelectAutosuggest';

const sampleMembers: MemberAutosuggestOption[] = [
  {
    id: 'm-1',
    nomor_referensi: '933',
    nrp: '951001',
    nama: 'Dedi Kurniawan',
    satker: 'PITU',
    tanggal_lahir: '1985-05-20',
    take_home_pay: 5500000
  },
  {
    id: 'm-2',
    nomor_referensi: '251',
    nrp: '951002',
    nama: 'Budi Santoso',
    satker: 'GENENG',
    tanggal_lahir: '1988-11-10',
    master_thp: 4200000
  },
  {
    id: 'm-3',
    nomor_referensi: '1933',
    nrp: '79060276',
    nama: 'Agus Setiawan',
    satker: 'NGAWI',
    tanggal_lahir: '1979-06-12',
    master_thp: 6100000
  }
];

describe('MemberSelectAutosuggest', () => {
  it('renders combobox input with placeholder and search icon when no member is selected', () => {
    const html = renderToStaticMarkup(
      <MemberSelectAutosuggest
        members={sampleMembers}
        selectedMemberId=""
        onSelectMember={vi.fn()}
      />
    );

    expect(html).toContain('role="combobox"');
    expect(html).toContain('placeholder="Cari No. Referensi, NRP, Nama, atau Satker Anggota..."');
    expect(html).toContain('value=""');
    expect(html).not.toContain('Hapus pilihan anggota');
  });

  it('pre-fills input value with "NRP - Nama" and renders clear button when selectedMemberId is provided', () => {
    const html = renderToStaticMarkup(
      <MemberSelectAutosuggest
        members={sampleMembers}
        selectedMemberId="m-1"
        onSelectMember={vi.fn()}
      />
    );

    expect(html).toContain('value="951001 - Dedi Kurniawan"');
    expect(html).toContain('aria-label="Hapus pilihan anggota"');
  });

  it('hides clear button and disables input when disabled is true', () => {
    const html = renderToStaticMarkup(
      <MemberSelectAutosuggest
        members={sampleMembers}
        selectedMemberId="m-2"
        onSelectMember={vi.fn()}
        disabled
      />
    );

    expect(html).toContain('disabled=""');
    expect(html).toContain('value="951002 - Budi Santoso"');
    expect(html).not.toContain('Hapus pilihan anggota');
  });

  describe('filterAndSortMemberSuggestions', () => {
    it('matches members case-insensitively by nomor_referensi, nrp, nama, and satker', () => {
      expect(filterAndSortMemberSuggestions(sampleMembers, '251').map(m => m.id)).toEqual(['m-2']);
      expect(filterAndSortMemberSuggestions(sampleMembers, '79060276').map(m => m.id)).toEqual(['m-3']);
      expect(filterAndSortMemberSuggestions(sampleMembers, 'dedi').map(m => m.id)).toEqual(['m-1']);
      expect(filterAndSortMemberSuggestions(sampleMembers, 'pitu').map(m => m.id)).toEqual(['m-1']);
      expect(filterAndSortMemberSuggestions(sampleMembers, 'geneng').map(m => m.id)).toEqual(['m-2']);
    });

    it('prioritizes exact nomor_referensi and nrp matches before substring matches', () => {
      const reorderedMembers = [sampleMembers[2], sampleMembers[1], sampleMembers[0]];
      const byRef = filterAndSortMemberSuggestions(reorderedMembers, '933');
      expect(byRef[0].id).toBe('m-1');
      expect(byRef.map(m => m.id)).toEqual(['m-1', 'm-3']);

      const byNrp = filterAndSortMemberSuggestions(reorderedMembers, '79060276');
      expect(byNrp[0].id).toBe('m-3');
    });
  });
});
