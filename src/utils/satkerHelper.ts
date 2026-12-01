/**
 * satkerHelper.ts
 * Utilitas murni untuk ekstraksi daftar Satker unik, pengurutan berdasarkan jumlah anggota terbanyak,
 * pemilihan default Satker otomatis, dan penyaringan data anggota berdasarkan Satker.
 */

export const SATKER_ALL = 'ALL' as const;
export const SATKER_UNASSIGNED = 'UNASSIGNED' as const;

export interface SatkerMemberLike {
  satker?: string | null;
  membership_status?: string | null;
  status?: string | null;
}

export interface SatkerOption {
  value: string;
  label: string;
  count: number;
}

export interface SatkerOptionsResult {
  options: SatkerOption[];
  defaultSatker: string;
  unassignedCount: number;
  totalCount: number;
}

export function normalizeSatker(raw?: string | null): string {
  return String(raw || '').trim().toUpperCase();
}

export function buildSatkerOptions(members: SatkerMemberLike[]): SatkerOptionsResult {
  const safeMembers = Array.isArray(members) ? members : [];
  const counts = new Map<string, number>();
  let unassignedCount = 0;

  for (const member of safeMembers) {
    const norm = normalizeSatker(member?.satker);
    if (!norm) {
      unassignedCount += 1;
      continue;
    }
    counts.set(norm, (counts.get(norm) || 0) + 1);
  }

  const options: SatkerOption[] = Array.from(counts.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0], 'id-ID');
    })
    .map(([value, count]) => ({
      value,
      label: `${value} (${count} Anggota)`,
      count,
    }));

  const defaultSatker = options.length > 0 ? options[0].value : SATKER_ALL;

  return {
    options,
    defaultSatker,
    unassignedCount,
    totalCount: safeMembers.length,
  };
}

export function matchesSatkerFilter(
  memberSatker: string | null | undefined,
  selectedSatker: string
): boolean {
  if (!selectedSatker || selectedSatker === SATKER_ALL) {
    return true;
  }

  const normMember = normalizeSatker(memberSatker);
  if (selectedSatker === SATKER_UNASSIGNED) {
    return !normMember;
  }

  return normMember === normalizeSatker(selectedSatker);
}

export function getSatkerFileSlug(selectedSatker: string): string {
  if (!selectedSatker || selectedSatker === SATKER_ALL) {
    return 'SEMUA-SATKER';
  }
  if (selectedSatker === SATKER_UNASSIGNED) {
    return 'BELUM-DIISI';
  }
  return (
    normalizeSatker(selectedSatker)
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'SATKER'
  );
}
