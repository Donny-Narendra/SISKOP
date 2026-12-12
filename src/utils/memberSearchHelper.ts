export interface MemberSearchable {
  id?: string;
  nomor_referensi?: string | number | null;
  no_referensi?: string | number | null;
  nrp?: string | null;
  nama?: string | null;
  name?: string | null;
  satker?: string | null;
}

const normalizeSearchField = (value: unknown): string =>
  String(value ?? '').trim().toLowerCase();

const getMemberDisplayName = (member: MemberSearchable): string =>
  String(member.nama ?? member.name ?? '').trim();

const getRawMemberNoRef = (member: MemberSearchable): string =>
  normalizeSearchField(member.nomor_referensi ?? member.no_referensi);

const stripRefPrefix = (val: string): string => val.replace(/^ref[-\s]?/i, '').trim();

interface NormalizedMemberSearchFields {
  noRef: string;
  noRefBare: string;
  nrp: string;
  nama: string;
  satker: string;
}

const extractNormalizedSearchFields = (member: MemberSearchable): NormalizedMemberSearchFields => {
  const noRef = getRawMemberNoRef(member);
  return {
    noRef,
    noRefBare: stripRefPrefix(noRef),
    nrp: normalizeSearchField(member.nrp),
    nama: normalizeSearchField(getMemberDisplayName(member)),
    satker: normalizeSearchField(member.satker),
  };
};

const matchesNormalizedSearchFields = (
  fields: NormalizedMemberSearchFields,
  q: string,
  qBare: string
): boolean => {
  const noRefMatches =
    fields.noRef.includes(q) ||
    (qBare.length > 0 && fields.noRefBare.length > 0 && fields.noRefBare.includes(qBare));

  return (
    noRefMatches ||
    fields.nrp.includes(q) ||
    fields.nama.includes(q) ||
    fields.satker.includes(q)
  );
};

/**
 * Formats member `nomor_referensi` for display; returns `'-'` when empty.
 */
export function formatMemberNoRef(value?: string | number | null): string {
  if (value === null || value === undefined) return '-';
  const trimmed = String(value).trim();
  return trimmed !== '' ? trimmed : '-';
}

/**
 * Formats member `satker` for display; returns `''` when empty.
 */
export function formatMemberSatker(value?: string | null): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/**
 * Checks whether a member matches the query across `nomor_referensi`/`no_referensi`, `nrp`, `nama`, or `satker`.
 */
export function matchesMemberSearchQuery<T extends MemberSearchable>(
  member: T,
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const qBare = stripRefPrefix(q);
  const fields = extractNormalizedSearchFields(member);
  return matchesNormalizedSearchFields(fields, q, qBare);
}

/**
 * Filters members across `nomor_referensi`/`no_referensi`, `nrp`, `nama`, and `satker` (case-insensitive)
 * and ranks exact/prefix matches on `nomor_referensi` (with or without `REF-` prefix) or `nrp` first.
 * When query is empty, returns members sorted cleanly by `nama` and `nomor_referensi`.
 */
export function filterAndRankMembers<T extends MemberSearchable>(
  members: T[],
  query: string,
  limit?: number
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    const sorted = [...members].sort((a, b) => {
      const nameCompare = getMemberDisplayName(a).localeCompare(getMemberDisplayName(b), 'id');
      if (nameCompare !== 0) return nameCompare;
      return getRawMemberNoRef(a).localeCompare(getRawMemberNoRef(b), 'id', { numeric: true });
    });
    return limit !== undefined ? sorted.slice(0, limit) : sorted;
  }

  const qBare = stripRefPrefix(q);
  const ranked: Array<{ member: T; rank: number; index: number }> = [];

  members.forEach((member, index) => {
    const fields = extractNormalizedSearchFields(member);
    if (!matchesNormalizedSearchFields(fields, q, qBare)) return;

    let rank = 3;
    if (
      fields.noRef === q ||
      (qBare.length > 0 && fields.noRefBare === qBare) ||
      fields.nrp === q
    ) {
      rank = 0;
    } else if (
      fields.noRef.startsWith(q) ||
      (qBare.length > 0 && fields.noRefBare.startsWith(qBare)) ||
      fields.nrp.startsWith(q)
    ) {
      rank = 1;
    } else if (
      fields.nama === q ||
      fields.satker === q ||
      fields.nama.startsWith(q) ||
      fields.satker.startsWith(q)
    ) {
      rank = 2;
    }

    ranked.push({ member, rank, index });
  });

  ranked.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index));
  const result = ranked.map((item) => item.member);
  return limit !== undefined ? result.slice(0, limit) : result;
}
