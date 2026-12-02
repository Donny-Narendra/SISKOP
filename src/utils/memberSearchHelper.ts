export interface MemberSearchable {
  id?: string;
  nomor_referensi?: string | number | null;
  nrp?: string | null;
  nama?: string | null;
  name?: string | null;
  satker?: string | null;
}

const normalizeSearchField = (value: unknown): string =>
  String(value ?? '').trim().toLowerCase();

const getMemberDisplayName = (member: MemberSearchable): string =>
  String(member.nama ?? member.name ?? '').trim();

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
 * Checks whether a member matches the query across `nomor_referensi`, `nrp`, `nama`, or `satker`.
 */
export function matchesMemberSearchQuery<T extends MemberSearchable>(
  member: T,
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const noRef = normalizeSearchField(member.nomor_referensi);
  const nrp = normalizeSearchField(member.nrp);
  const nama = normalizeSearchField(getMemberDisplayName(member));
  const satker = normalizeSearchField(member.satker);

  return (
    noRef.includes(q) ||
    nrp.includes(q) ||
    nama.includes(q) ||
    satker.includes(q)
  );
}

/**
 * Filters members across `nomor_referensi`, `nrp`, `nama`, and `satker` (case-insensitive)
 * and ranks exact/prefix matches on `nomor_referensi` or `nrp` first.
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
      return normalizeSearchField(a.nomor_referensi).localeCompare(
        normalizeSearchField(b.nomor_referensi),
        'id',
        { numeric: true }
      );
    });
    return limit !== undefined ? sorted.slice(0, limit) : sorted;
  }

  const ranked: Array<{ member: T; rank: number; index: number }> = [];

  members.forEach((member, index) => {
    const noRef = normalizeSearchField(member.nomor_referensi);
    const nrp = normalizeSearchField(member.nrp);
    const nama = normalizeSearchField(getMemberDisplayName(member));
    const satker = normalizeSearchField(member.satker);

    const matches =
      noRef.includes(q) ||
      nrp.includes(q) ||
      nama.includes(q) ||
      satker.includes(q);

    if (!matches) return;

    let rank = 3;
    if (noRef === q || nrp === q) {
      rank = 0;
    } else if (noRef.startsWith(q) || nrp.startsWith(q)) {
      rank = 1;
    } else if (nama === q || satker === q || nama.startsWith(q) || satker.startsWith(q)) {
      rank = 2;
    }

    ranked.push({ member, rank, index });
  });

  ranked.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index));
  const result = ranked.map((item) => item.member);
  return limit !== undefined ? result.slice(0, limit) : result;
}
