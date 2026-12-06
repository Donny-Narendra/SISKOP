import { jsonResponse } from '../../lib/auth';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  toIntRupiah,
} from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

// ─── Pure Date & Classification Helpers ──────────────────────────────────────

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function extractValidYmd(raw?: string | null): string | null {
  if (!raw) return null;
  const match = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function formatYmdToLocaleId(ymd: string): string {
  const valid = extractValidYmd(ymd);
  if (!valid) return ymd;
  const [y, m, d] = valid.split('-').map(Number);
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

function formatDisplayDateId(raw?: string | null): string {
  const valid = extractValidYmd(raw);
  if (valid) return formatYmdToLocaleId(valid);
  return raw ? String(raw) : '-';
}

function isOpeningCashFlowCategory(category?: string | null): boolean {
  const norm = String(category || '').toUpperCase().trim();
  return norm === 'SALDO_AWAL_SIMPANAN' || norm.startsWith('SALDO_AWAL');
}

function isPosCashSaleCategory(category?: string | null): boolean {
  const norm = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return (
    norm === 'PENJUALAN_TUNAI' ||
    norm === 'PENJUALAN_KASIR_TUNAI' ||
    norm === 'POS_TUNAI' ||
    norm === 'PENJUALAN_POS'
  );
}

function isMemberClearanceCategory(category?: string | null): boolean {
  const norm = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return norm === 'KLIRING_ANGGOTA_KELUAR';
}

function normalizeCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

function isDisbursementCategory(category?: string | null): boolean {
  const key = normalizeCategoryKey(category);
  return key === 'PENCAIRAN_PINJAMAN' || key === 'PEMBIAYAAN_BARANG';
}

function isLoanInstallmentCategory(category?: string | null): boolean {
  const key = normalizeCategoryKey(category);
  if (
    key === 'ANGSURAN_PINJAMAN' ||
    key === 'ANGSURAN_PEMBIAYAAN' ||
    key === 'ANGSURAN_PEMBIAYAAN_BARANG' ||
    key === 'PEMBAYARAN_PINJAMAN' ||
    key === 'PELUNASAN_PINJAMAN' ||
    key === 'PELUNASAN_TOPUP'
  ) {
    return true;
  }
  return (
    (key.includes('ANGSURAN') || key.includes('PELUNASAN')) &&
    (key.includes('PINJAMAN') || key.includes('PEMBIAYAAN') || key.includes('TOPUP'))
  );
}

function isTopupCompensationPaymentMethod(method?: string | null): boolean {
  const norm = String(method ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  return (
    norm === 'TOPUP_COMPENSATION' ||
    norm === 'KOMPENSASI TOP-UP' ||
    norm === 'KOMPENSASI_TOP_UP' ||
    norm === 'KOMPENSASI_TOPUP'
  );
}

function filterRedundantLegacyRepayments<T extends { schedule_id?: unknown; payment_method?: unknown; receipt_number?: unknown; notes?: unknown }>(
  repayments: T[]
): T[] {
  if (!Array.isArray(repayments) || repayments.length === 0) return [];
  const hasPerPeriodMigrasi = repayments.some((r) => {
    const m = String(r.payment_method || '').trim().toUpperCase();
    const rec = String(r.receipt_number || '').trim().toUpperCase();
    return m === 'SALDO_AWAL_MIGRASI' || rec.startsWith('KW-MIGRASI/');
  });
  const hasPerPeriodTopup = repayments.some(
    (r) => Boolean(r.schedule_id) && isTopupCompensationPaymentMethod(String(r.payment_method || ''))
  );

  return repayments.filter((r) => {
    const methodUpper = String(r.payment_method || '').trim().toUpperCase();
    const receiptUpper = String(r.receipt_number || '').trim().toUpperCase();
    const notesLower = String(r.notes || '').trim().toLowerCase();
    const hasScheduleId = Boolean(r.schedule_id);

    if (
      hasPerPeriodMigrasi &&
      methodUpper !== 'SALDO_AWAL_MIGRASI' &&
      !receiptUpper.startsWith('KW-MIGRASI/') &&
      (notesLower.includes('total terangsur saldo awal') ||
        (!hasScheduleId && (methodUpper === 'SALDO_AWAL' || methodUpper === 'MIGRASI_AWAL')))
    ) {
      return false;
    }

    if (hasPerPeriodTopup && !hasScheduleId && isTopupCompensationPaymentMethod(methodUpper)) {
      return false;
    }

    return true;
  });
}

// ─── Clearance Deduplication ─────────────────────────────────────────────────

function extractNrpFromClearanceDescription(description?: string | null): string | null {
  const raw = String(description || '').trim();
  if (!raw || raw === '-') return null;
  const header = raw.split('|')[0] || raw;
  const structuredMatch = header.match(
    /(?:—|–|-)\s*(?:\(lama\s*\d+\)\s*)?([A-Za-z0-9./-]*\d{3,}[A-Za-z0-9./-]*)\s*-\s+/i
  );
  if (structuredMatch?.[1]) return structuredMatch[1].trim();
  const fallbackMatch = header.match(/\b(\d{6,})\b/);
  return fallbackMatch?.[1] ? fallbackMatch[1].trim() : null;
}

interface ClearanceRowLike {
  id?: string | null;
  category?: string | null;
  kategori?: string | null;
  reference_id?: string | null;
  description?: string | null;
  deskripsi?: string | null;
  created_at?: string | null;
}

function deduplicateClearanceRows<T extends ClearanceRowLike>(rows: T[]): T[] {
  if (!Array.isArray(rows) || rows.length <= 1) return rows;
  const clearanceRows = rows.filter((r) => isMemberClearanceCategory(r.category ?? r.kategori));
  if (clearanceRows.length <= 1) return rows;

  const sorted = [...clearanceRows].sort((a, b) => {
    const rawA = String(a.created_at || '').trim();
    const rawB = String(b.created_at || '').trim();
    const ta = rawA ? Date.parse(rawA) : NaN;
    const tb = rawB ? Date.parse(rawB) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    if (rawA !== rawB) return rawA < rawB ? -1 : 1;
    const idA = String(a.id || '').toLowerCase();
    const idB = String(b.id || '').toLowerCase();
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });

  const duplicates = new Set<T>();
  const seenRefIds = new Set<string>();
  const seenNrps = new Set<string>();
  const seenDescs = new Set<string>();

  for (const row of sorted) {
    const refKey = String(row.reference_id || '').trim().toLowerCase();
    const rawDesc = String(row.description ?? row.deskripsi ?? '').trim();
    const nrpKey = (extractNrpFromClearanceDescription(rawDesc) || '').toLowerCase();
    const normDesc = rawDesc && rawDesc !== '-' ? rawDesc.toLowerCase() : '';

    const isDup =
      (refKey !== '' && seenRefIds.has(refKey)) ||
      (nrpKey !== '' && seenNrps.has(nrpKey)) ||
      (refKey === '' && nrpKey === '' && normDesc !== '' && seenDescs.has(normDesc));

    if (isDup) {
      duplicates.add(row);
      continue;
    }
    if (refKey) seenRefIds.add(refKey);
    if (nrpKey) seenNrps.add(nrpKey);
    if (normDesc) seenDescs.add(normDesc);
  }

  return duplicates.size === 0 ? rows : rows.filter((r) => !duplicates.has(r));
}

// ─── Top-Up Consolidation ────────────────────────────────────────────────────

interface TopupLoanRelationMeta {
  oldLoanId: string;
  oldLoanNumber: string;
  newLoanId: string;
  newLoanNumber: string;
  topupDate: string;
  settlementAmount: number;
}

interface CashFlowItem {
  id: string;
  tanggal: string;
  transaction_date: string | null;
  referensi: string;
  deskripsi: string;
  kategori: string;
  unit_usaha: string;
  kas_masuk: number;
  kas_keluar: number;
  saldo_berjalan: number;
  reference_id: string | null;
  direction: 'in' | 'out';
  created_at: string;
  isOpeningRow?: boolean;
  opening_amount?: number;
  isTopupGroup?: boolean;
  topupOldLoanNumber?: string;
  topupNewLoanNumber?: string;
  subRows?: CashFlowItem[];
}

function extractContractCodes(text: string): string[] {
  if (!text) return [];
  const matches =
    text.match(/\b((?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}|SALDO-AWAL-[^\s—|,)\]"']+)/gi) || [];
  return Array.from(new Set(matches.map((m) => m.trim())));
}

function extractTopupRelationsFromLoans(
  loans: Array<{
    id: string;
    loan_number: string | null;
    refinanced_loan_id: string | null;
    topup_settlement_amount: number | null;
    transaction_date: string | null;
    disbursed_at: string | null;
    approved_at: string | null;
    created_at: string;
    notes: string | null;
  }>
): TopupLoanRelationMeta[] {
  const loanById = new Map<string, (typeof loans)[number]>();
  const loanByNumber = new Map<string, (typeof loans)[number]>();
  for (const loan of loans) {
    loanById.set(loan.id, loan);
    if (loan.loan_number) {
      loanByNumber.set(loan.loan_number.trim().toUpperCase(), loan);
    }
  }

  const relations: TopupLoanRelationMeta[] = [];
  const seenPairs = new Set<string>();

  const pushRel = (oldLoan: (typeof loans)[number], newLoan: (typeof loans)[number]) => {
    if (oldLoan.id === newLoan.id) return;
    const key = `${oldLoan.id}::${newLoan.id}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);

    relations.push({
      oldLoanId: oldLoan.id,
      oldLoanNumber: (oldLoan.loan_number || `LOAN-${oldLoan.id.slice(0, 8).toUpperCase()}`).trim(),
      newLoanId: newLoan.id,
      newLoanNumber: (newLoan.loan_number || `LOAN-${newLoan.id.slice(0, 8).toUpperCase()}`).trim(),
      topupDate:
        extractValidYmd(newLoan.transaction_date) ||
        extractValidYmd(newLoan.disbursed_at) ||
        extractValidYmd(newLoan.approved_at) ||
        extractValidYmd(newLoan.created_at) ||
        '',
      settlementAmount: Math.max(0, toIntRupiah(newLoan.topup_settlement_amount, 0)),
    });
  };

  for (const newLoan of loans) {
    if (newLoan.refinanced_loan_id) {
      const oldLoan = loanById.get(newLoan.refinanced_loan_id);
      if (oldLoan) pushRel(oldLoan, newLoan);
    }
    const notes = String(newLoan.notes || '');
    if (notes.toUpperCase().includes('[KOMPENSASI PELUNASAN SEJENIS]')) {
      for (const code of extractContractCodes(notes)) {
        const matchedOld = loanByNumber.get(code.toUpperCase());
        if (matchedOld) pushRel(matchedOld, newLoan);
      }
    }
  }

  for (const oldLoan of loans) {
    const oldNotes = String(oldLoan.notes || '');
    if (!oldNotes.toUpperCase().includes('[LUNAS KOMPENSASI]')) continue;
    for (const code of extractContractCodes(oldNotes)) {
      const matchedNew = loanByNumber.get(code.toUpperCase());
      if (matchedNew) pushRel(oldLoan, matchedNew);
    }
  }

  return relations;
}

function cleanMemberSegment(rawSegment: string): string {
  return rawSegment
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s*\((?:Ref:|Rp\s|Kompensasi|Tenor)[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTopupSettlementRowInfo(
  tx: CashFlowItem,
  byOldLoanNumber: Map<string, TopupLoanRelationMeta>
) {
  if (tx.isOpeningRow || tx.isTopupGroup) return null;
  if (tx.direction === 'out' || tx.kas_keluar > 0 || tx.kas_masuk <= 0) return null;
  if (!isLoanInstallmentCategory(tx.kategori)) return null;

  const desc = tx.deskripsi.trim();
  if (!desc) return null;

  const hasPotongHutangTerbaru = /Potong\s+Hutang\s+Terbaru\s+[A-Z0-9-]+/i.test(desc);
  const hasKompensasiTopup = /Kompensasi\s+Top[-\s]?Up/i.test(desc);
  const hasLunasKompensasi = /LUNAS\s+KOMPENSASI/i.test(desc);
  const hasPelunasanTopupLabel = /^Pelunasan\s+Top-Up\s+Pinjaman/i.test(desc);
  const kwTopupMatch = desc.match(/\[KW-TOPUP\/([^/\]]+)\/B(\d+)\]/i);
  const kwMigrasiMatch = desc.match(/\[KW-MIGRASI\/([^/\]]+)\/B(\d+)\]/i);

  const hasExplicitTopupMarker =
    hasPotongHutangTerbaru ||
    hasKompensasiTopup ||
    hasLunasKompensasi ||
    hasPelunasanTopupLabel ||
    Boolean(kwTopupMatch) ||
    normalizeCategoryKey(tx.kategori) === 'PELUNASAN_TOPUP';

  const isKwMigrasi = Boolean(kwMigrasiMatch);

  let oldLoanNumber = '';
  const parenLoanMatch = desc.match(
    /\(((?:SALDO-AWAL-[^)]+|(?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}))\)/i
  );
  if (parenLoanMatch?.[1]) oldLoanNumber = parenLoanMatch[1].trim();
  else if (kwTopupMatch?.[1]) oldLoanNumber = kwTopupMatch[1].trim();
  else if (kwMigrasiMatch?.[1]) oldLoanNumber = kwMigrasiMatch[1].trim();
  else {
    const codes = extractContractCodes(desc);
    if (codes.length > 0) oldLoanNumber = codes[0];
  }
  if (!oldLoanNumber) return null;

  let newLoanNumber = '';
  const potongNewMatch = desc.match(/Potong\s+Hutang\s+Terbaru\s+([A-Z0-9-]+)/i);
  const compNewMatch = desc.match(/\[Kompensasi\s+Top-Up\s+([A-Z0-9-]+)\]/i);
  if (potongNewMatch?.[1]) newLoanNumber = potongNewMatch[1].trim();
  else if (compNewMatch?.[1]) newLoanNumber = compNewMatch[1].trim();
  else {
    const meta = byOldLoanNumber.get(oldLoanNumber.toUpperCase());
    if (meta?.newLoanNumber) newLoanNumber = meta.newLoanNumber;
  }
  if (newLoanNumber && newLoanNumber.toUpperCase() === oldLoanNumber.toUpperCase()) {
    newLoanNumber = '';
  }

  let periodNumber: number | null = null;
  const periodMatch = desc.match(/(?:\b(?:bln|bulan|angsuran)\s*ke[-\s]*|\/B)(\d+)\b/i);
  if (periodMatch?.[1]) {
    const parsed = Number.parseInt(periodMatch[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) periodNumber = parsed;
  }

  let memberSegment = '';
  const dashIdx = desc.indexOf('—');
  if (dashIdx !== -1) {
    memberSegment = cleanMemberSegment(desc.slice(dashIdx + 1));
  } else {
    const nrpNameMatch = desc.match(/\b(\d{5,18}\s*-\s*[^|[\]()•\n]+)/);
    if (nrpNameMatch?.[1]) memberSegment = cleanMemberSegment(nrpNameMatch[1]);
  }

  const effectiveYmd = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at) || '';

  return {
    oldLoanNumber,
    newLoanNumber,
    periodNumber,
    memberSegment,
    hasExplicitTopupMarker,
    isKwMigrasi,
    effectiveYmd,
  };
}

function enrichDisbursementDescription(
  tx: CashFlowItem,
  relations: TopupLoanRelationMeta[]
): CashFlowItem {
  if (tx.isOpeningRow || tx.direction !== 'out' || !isDisbursementCategory(tx.kategori)) return tx;
  if (relations.length === 0) return tx;

  const oldLoanNumbers = Array.from(new Set(relations.map((r) => r.oldLoanNumber).filter(Boolean)));
  if (oldLoanNumbers.length === 0) return tx;

  const desc = tx.deskripsi;
  const descUpper = desc.toUpperCase();
  if (
    descUpper.includes('POTONG PELUNASAN') &&
    oldLoanNumbers.every((n) => descUpper.includes(n.toUpperCase()))
  ) {
    return tx;
  }

  const totalSettlement = relations.reduce((s, r) => s + r.settlementAmount, 0);
  const oldLabel = oldLoanNumbers.join(', ');
  const potongTopupRegex = /Potong\s+Top-Up:?\s*Rp\s*([\d.,]+)/i;
  const existingMatch = desc.match(potongTopupRegex);
  if (existingMatch) {
    const parsedAmt = Number.parseInt(existingMatch[1].replace(/[^\d]/g, ''), 10);
    const effectiveAmt = totalSettlement > 0 ? totalSettlement : Number.isFinite(parsedAmt) ? parsedAmt : 0;
    const replacement =
      effectiveAmt > 0
        ? `Potong Pelunasan ${oldLabel} Rp ${Math.round(effectiveAmt).toLocaleString('id-ID')}`
        : `Potong Pelunasan ${oldLabel}`;
    return { ...tx, deskripsi: desc.replace(potongTopupRegex, replacement) };
  }

  if (totalSettlement <= 0) return tx;
  const cutText = `Potong Pelunasan ${oldLabel} Rp ${Math.round(totalSettlement).toLocaleString('id-ID')}`;
  if (/Tenor\s+\d+\s+Bln\)$/i.test(desc)) {
    return { ...tx, deskripsi: desc.replace(/\)$/, `, ${cutText})`) };
  }
  return { ...tx, deskripsi: `${desc} • ${cutText}` };
}

function consolidateTopupRows(
  transactions: CashFlowItem[],
  relations: TopupLoanRelationMeta[]
): CashFlowItem[] {
  if (transactions.length === 0) return [];

  const byOldLoanNumber = new Map<string, TopupLoanRelationMeta>();
  const byNewLoanId = new Map<string, TopupLoanRelationMeta[]>();
  const byNewLoanNumber = new Map<string, TopupLoanRelationMeta[]>();

  for (const rel of relations) {
    if (rel.oldLoanNumber) byOldLoanNumber.set(rel.oldLoanNumber.toUpperCase(), rel);
    if (rel.newLoanId) {
      const list = byNewLoanId.get(rel.newLoanId) ?? [];
      list.push(rel);
      byNewLoanId.set(rel.newLoanId, list);
    }
    if (rel.newLoanNumber) {
      const key = rel.newLoanNumber.toUpperCase();
      const list = byNewLoanNumber.get(key) ?? [];
      list.push(rel);
      byNewLoanNumber.set(key, list);
    }
  }

  const disbursementDates = new Set<string>();
  for (const tx of transactions) {
    if ((tx.direction === 'out' || tx.kas_keluar > 0) && isDisbursementCategory(tx.kategori)) {
      const ymd = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at);
      if (ymd) disbursementDates.add(ymd);
    }
  }

  const migrasiDateCounts = new Map<string, number>();
  for (const tx of transactions) {
    const info = parseTopupSettlementRowInfo(tx, byOldLoanNumber);
    if (info && info.isKwMigrasi && info.effectiveYmd) {
      const key = `${info.oldLoanNumber.toUpperCase()}::${info.effectiveYmd}`;
      migrasiDateCounts.set(key, (migrasiDateCounts.get(key) ?? 0) + 1);
    }
  }

  type CandidateEntry = {
    tx: CashFlowItem;
    info: NonNullable<ReturnType<typeof parseTopupSettlementRowInfo>>;
    groupDateYmd: string;
  };

  const processedRows: Array<
    | { kind: 'passthrough'; tx: CashFlowItem }
    | { kind: 'group'; groupKey: string }
  > = [];
  const groups = new Map<string, CandidateEntry[]>();

  for (const rawTx of transactions) {
    if ((rawTx.direction === 'out' || rawTx.kas_keluar > 0) && isDisbursementCategory(rawTx.kategori)) {
      const matchedRels: TopupLoanRelationMeta[] = [];
      if (rawTx.reference_id && byNewLoanId.has(rawTx.reference_id)) {
        matchedRels.push(...(byNewLoanId.get(rawTx.reference_id) ?? []));
      }
      if (matchedRels.length === 0) {
        for (const code of extractContractCodes(rawTx.deskripsi)) {
          const list = byNewLoanNumber.get(code.toUpperCase());
          if (list) matchedRels.push(...list);
        }
      }
      processedRows.push({
        kind: 'passthrough',
        tx: matchedRels.length > 0 ? enrichDisbursementDescription(rawTx, matchedRels) : rawTx,
      });
      continue;
    }

    const info = parseTopupSettlementRowInfo(rawTx, byOldLoanNumber);
    if (!info) {
      processedRows.push({ kind: 'passthrough', tx: rawTx });
      continue;
    }

    const meta = byOldLoanNumber.get(info.oldLoanNumber.toUpperCase());
    let isTopupSettlement = info.hasExplicitTopupMarker;

    if (!isTopupSettlement && info.isKwMigrasi) {
      if (meta) {
        if (!meta.topupDate || !info.effectiveYmd || info.effectiveYmd >= meta.topupDate) {
          isTopupSettlement = true;
        }
      } else if (info.effectiveYmd) {
        const countOnDate =
          migrasiDateCounts.get(`${info.oldLoanNumber.toUpperCase()}::${info.effectiveYmd}`) ?? 0;
        if (countOnDate >= 2 && disbursementDates.has(info.effectiveYmd)) {
          isTopupSettlement = true;
        }
      }
    }

    if (!isTopupSettlement) {
      processedRows.push({ kind: 'passthrough', tx: rawTx });
      continue;
    }

    const resolvedNewLoanNumber = info.newLoanNumber || meta?.newLoanNumber || '';
    const groupDateYmd =
      meta?.topupDate && info.effectiveYmd > meta.topupDate
        ? meta.topupDate
        : info.effectiveYmd || meta?.topupDate || '';
    const groupKey = `${info.oldLoanNumber.toUpperCase()}::${(
      resolvedNewLoanNumber || 'TOPUP'
    ).toUpperCase()}::${groupDateYmd}`;

    const entry: CandidateEntry = {
      tx: rawTx,
      info: { ...info, newLoanNumber: resolvedNewLoanNumber },
      groupDateYmd,
    };

    const existing = groups.get(groupKey);
    if (existing) existing.push(entry);
    else {
      groups.set(groupKey, [entry]);
      processedRows.push({ kind: 'group', groupKey });
    }
  }

  const result: CashFlowItem[] = [];
  for (const item of processedRows) {
    if (item.kind === 'passthrough') {
      result.push(item.tx);
      continue;
    }
    const entries = groups.get(item.groupKey);
    if (!entries || entries.length === 0) continue;

    if (entries.length === 1) {
      const single = entries[0];
      const normalizedTx: CashFlowItem = {
        ...single.tx,
        kategori:
          single.info.hasExplicitTopupMarker || single.info.newLoanNumber
            ? 'pelunasan_topup'
            : single.tx.kategori,
      };
      if (single.groupDateYmd && extractValidYmd(single.tx.transaction_date) !== single.groupDateYmd) {
        normalizedTx.transaction_date = single.groupDateYmd;
        normalizedTx.tanggal = formatYmdToLocaleId(single.groupDateYmd);
      }
      result.push(normalizedTx);
      continue;
    }

    const sortedEntries = [...entries].sort((a, b) => {
      const pA = a.info.periodNumber ?? Number.MAX_SAFE_INTEGER;
      const pB = b.info.periodNumber ?? Number.MAX_SAFE_INTEGER;
      if (pA !== pB) return pA - pB;
      return a.tx.id.localeCompare(b.tx.id);
    });

    const first = sortedEntries[0];
    const oldLoanNumber = first.info.oldLoanNumber;
    const newLoanNumber =
      sortedEntries.find((e) => e.info.newLoanNumber)?.info.newLoanNumber || '';
    const memberSegment =
      sortedEntries.find((e) => e.info.memberSegment)?.info.memberSegment || '';
    const validPeriods = sortedEntries
      .map((e) => e.info.periodNumber)
      .filter((p): p is number => typeof p === 'number' && p > 0);

    let terminSuffix = `(${sortedEntries.length} Termin)`;
    if (validPeriods.length > 0) {
      const minBln = Math.min(...validPeriods);
      const maxBln = Math.max(...validPeriods);
      terminSuffix =
        minBln === maxBln
          ? `(${sortedEntries.length} Termin: Bln ke-${minBln})`
          : `(${sortedEntries.length} Termin: Bln ke-${minBln} s/d ke-${maxBln})`;
    }

    const memberPart = memberSegment ? ` • ${memberSegment}` : '';
    const consolidatedDescription = newLoanNumber
      ? `Pelunasan Pinjaman (${oldLoanNumber}) Potong Hutang Terbaru ${newLoanNumber}${memberPart} ${terminSuffix}`
      : `Pelunasan Pinjaman (${oldLoanNumber}) Kompensasi Top-Up${memberPart} ${terminSuffix}`;
    const totalKasMasuk = sortedEntries.reduce((s, e) => s + e.tx.kas_masuk, 0);
    const groupDateYmd = first.groupDateYmd;

    result.push({
      ...first.tx,
      id: `topup-group-${first.tx.id}`,
      tanggal: groupDateYmd ? formatYmdToLocaleId(groupDateYmd) : first.tx.tanggal,
      transaction_date: groupDateYmd || first.tx.transaction_date,
      deskripsi: consolidatedDescription,
      kategori: 'pelunasan_topup',
      kas_masuk: totalKasMasuk,
      kas_keluar: 0,
      saldo_berjalan: 0,
      isTopupGroup: true,
      topupOldLoanNumber: oldLoanNumber,
      topupNewLoanNumber: newLoanNumber || undefined,
      subRows: sortedEntries.map((e) => e.tx),
    });
  }

  return result;
}

function compareChronological(a: CashFlowItem, b: CashFlowItem): number {
  if (a.isOpeningRow && !b.isOpeningRow) return -1;
  if (!a.isOpeningRow && b.isOpeningRow) return 1;
  const dateA = extractValidYmd(a.transaction_date) || extractValidYmd(a.created_at) || '';
  const dateB = extractValidYmd(b.transaction_date) || extractValidYmd(b.created_at) || '';
  if (dateA !== dateB) return dateA < dateB ? -1 : 1;
  const crA = String(a.created_at || '');
  const crB = String(b.created_at || '');
  if (crA !== crB) return crA < crB ? -1 : 1;
  return a.id.localeCompare(b.id);
}

function calculateRepaymentPortions(params: {
  amountPaid: number;
  targetAmount: number;
  scheduleMarginPortion?: number | null;
  loanCostPrice?: number | null;
  loanMarkupAmount?: number | null;
  loanTotalAmount?: number | null;
}): { principalPortion: number; marginPortion: number } {
  const paid = Math.max(0, Math.round(params.amountPaid || 0));
  if (paid <= 0) return { principalPortion: 0, marginPortion: 0 };

  const target = Math.max(0, Math.round(params.targetAmount || 0));
  const schedMargin = Math.max(0, Math.round(params.scheduleMarginPortion || 0));
  const loanMarkup = Math.max(0, Math.round(params.loanMarkupAmount || 0));
  const loanTotal = Math.max(
    0,
    Math.round(params.loanTotalAmount || 0) ||
      Math.round(params.loanCostPrice || 0) + loanMarkup
  );

  if (target > 0 && paid > target + 5) {
    if (loanMarkup > 0 && loanTotal > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
    if (schedMargin > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * schedMargin) / target));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
  }

  if (schedMargin > 0 && target > 0) {
    const isExactOrFull = paid >= target || Math.abs(target - paid) <= 5;
    const marginPortion = isExactOrFull
      ? Math.min(paid, schedMargin)
      : Math.min(paid, Math.round((paid * schedMargin) / target));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }

  if (loanMarkup > 0 && loanTotal > 0) {
    const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }

  return { principalPortion: paid, marginPortion: 0 };
}

function classifyPosPaymentSource(sale: {
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
}): { sourceType: 'pos_cash' | 'pos_deposit' | 'pos_credit' | 'pos_split'; paymentMethodLabel: string } {
  const count = [sale.paid_cash > 0, sale.paid_deposit > 0, sale.paid_credit > 0].filter(Boolean).length;
  if (count > 1) return { sourceType: 'pos_split', paymentMethodLabel: 'POS • Campuran' };
  if (sale.paid_credit > 0 || sale.payment_scheme === 'store_credit') {
    return { sourceType: 'pos_credit', paymentMethodLabel: 'POS • Bon Toko' };
  }
  if (sale.paid_deposit > 0) {
    return { sourceType: 'pos_deposit', paymentMethodLabel: 'POS • Potong Simpanan' };
  }
  return { sourceType: 'pos_cash', paymentMethodLabel: 'POS • Tunai' };
}

function extractReceiptPeriodNumber(receipt?: string | null): number | null {
  if (!receipt) return null;
  const m = String(receipt).match(/\/B(\d+)(?:\/|$)/i);
  if (!m?.[1]) return null;
  const num = Number.parseInt(m[1], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const today = getTodayJakartaIso();
  const defaultStart = `${today.slice(0, 7)}-01`;
  const rawStart = (url.searchParams.get('startDate') || url.searchParams.get('start_date') || defaultStart).trim();
  const rawEnd = (url.searchParams.get('endDate') || url.searchParams.get('end_date') || today).trim();
  const unit = (url.searchParams.get('unit') || 'all').trim() || 'all';

  if (!isValidYmd(rawStart) || !isValidYmd(rawEnd)) {
    return jsonResponse({ error: 'Format startDate dan endDate wajib YYYY-MM-DD.' }, 400);
  }
  if (rawStart > rawEnd) {
    return jsonResponse({ error: 'startDate tidak boleh melebihi endDate.' }, 400);
  }

  const startDate = rawStart;
  const endDate = rawEnd;
  const db = env.DB;

  // 1. Cek arsip M-1 bila startDate berakhiran '-01'
  let priorArchive: {
    fiscal_year: number;
    period_month: number;
    cutoff_date: string;
    closing_cash_balance: number;
  } | null = null;
  const monthStartMatch = /^(\d{4})-(\d{2})-01$/.exec(startDate);
  if (monthStartMatch) {
    const sy = Number(monthStartMatch[1]);
    const sm = Number(monthStartMatch[2]);
    const prevYear = sm === 1 ? sy - 1 : sy;
    const prevMonth = sm === 1 ? 12 : sm - 1;
    priorArchive = await db
      .prepare(
        `SELECT fiscal_year, period_month, cutoff_date, closing_cash_balance
         FROM monthly_closings
         WHERE fiscal_year = ? AND period_month = ?
         LIMIT 1`
      )
      .bind(prevYear, prevMonth)
      .first();
  }

  const endYearNum = Number(endDate.slice(0, 4));
  const [
    priorCfRes,
    priorSalesRes,
    periodCfRes,
    periodSalesRes,
    topupLoansRes,
    periodSaleItemsRes,
    allRepaymentsRes,
    opnameAdjRes,
    allLoansAsOfRes,
    allDepositTxRes,
    allMemberDepositsRes,
    allActiveProductsRes,
    storeCreditSalesRes,
    storeCreditPayRes,
    unpaidSupplierRow,
    failedDebitTxRes,
    failedDebitsRes,
    closedFiscalRow,
  ] = await Promise.all([
    priorArchive
      ? Promise.resolve({ results: [] as Array<{ id: string; direction: string; amount: number; category: string; reference_id: string | null; description: string | null; created_at: string }> })
      : db
          .prepare(
            `SELECT id, direction, amount, category, reference_id, description, created_at
             FROM cash_flow
             WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?`
          )
          .bind(startDate)
          .all<{ id: string; direction: string; amount: number; category: string; reference_id: string | null; description: string | null; created_at: string }>(),
    priorArchive
      ? Promise.resolve({ results: [] as Array<{ id: string; paid_cash: number }> })
      : db
          .prepare(
            `SELECT id, paid_cash
             FROM sales
             WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
               AND paid_cash > 0
               AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?`
          )
          .bind(startDate)
          .all<{ id: string; paid_cash: number }>(),
    db
      .prepare(
        `SELECT
           id, direction, amount, category, reference_id, description,
           COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date,
           created_at
         FROM cash_flow
         WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) BETWEEN ? AND ?
         ORDER BY eff_date ASC, created_at ASC, id ASC`
      )
      .bind(startDate, endDate)
      .all<{
        id: string;
        direction: string;
        amount: number;
        category: string;
        reference_id: string | null;
        description: string | null;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT
           s.id, s.sale_number, s.member_id, s.subtotal, s.discount, s.total_amount,
           s.paid_cash, s.paid_deposit, s.paid_credit, s.payment_scheme,
           COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) AS eff_date,
           s.created_at,
           a.nrp AS member_nrp,
           a.nama AS member_nama
         FROM sales s
         LEFT JOIN anggota a ON a.id = s.member_id
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) BETWEEN ? AND ?
         ORDER BY eff_date ASC, s.created_at ASC, s.id ASC`
      )
      .bind(startDate, endDate)
      .all<{
        id: string;
        sale_number: string;
        member_id: string | null;
        subtotal: number;
        discount: number;
        total_amount: number;
        paid_cash: number;
        paid_deposit: number;
        paid_credit: number;
        payment_scheme: string;
        eff_date: string;
        created_at: string;
        member_nrp: string | null;
        member_nama: string | null;
      }>(),
    db
      .prepare(
        `SELECT id, loan_number, refinanced_loan_id, topup_settlement_amount,
                transaction_date, disbursed_at, approved_at, created_at, notes
         FROM loans`
      )
      .all<{
        id: string;
        loan_number: string | null;
        refinanced_loan_id: string | null;
        topup_settlement_amount: number | null;
        transaction_date: string | null;
        disbursed_at: string | null;
        approved_at: string | null;
        created_at: string;
        notes: string | null;
      }>(),
    db
      .prepare(
        `SELECT
           si.sale_id,
           si.product_id,
           si.product_name,
           si.qty,
           si.price,
           si.buy_price AS item_buy_price,
           p.name AS product_master_name,
           p.buy_price AS master_buy_price,
           COALESCE(pc.name, 'Lainnya') AS category_name
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) BETWEEN ? AND ?`
      )
      .bind(startDate, endDate)
      .all<{
        sale_id: string;
        product_id: string | null;
        product_name: string;
        qty: number;
        price: number;
        item_buy_price: number;
        product_master_name: string | null;
        master_buy_price: number | null;
        category_name: string;
      }>(),
    db
      .prepare(
        `SELECT
           lr.id, lr.loan_id, lr.schedule_id, lr.amount_paid, lr.principal_portion,
           lr.margin_portion, lr.period_year, lr.period_month, lr.transaction_date,
           lr.payment_date, lr.payment_method, lr.receipt_number, lr.notes, lr.created_at,
           ls.period_number AS sched_period_number,
           ls.target_amount AS sched_target_amount,
           ls.principal_portion AS sched_principal_portion,
           ls.margin_portion AS sched_margin_portion,
           ls.paid_amount AS sched_paid_amount,
           ls.status AS sched_status,
           l.loan_number, l.member_id, l.amount AS loan_amount,
           l.principal_amount AS loan_principal_amount,
           l.cost_price AS loan_cost_price,
           l.markup_amount AS loan_markup_amount,
           l.item_description AS loan_item_description,
           l.status AS loan_status,
           a.nrp AS member_nrp,
           a.nama AS member_nama
         FROM loan_repayments lr
         LEFT JOIN loan_schedules ls ON ls.id = lr.schedule_id
         LEFT JOIN loans l ON l.id = lr.loan_id
         LEFT JOIN anggota a ON a.id = l.member_id`
      )
      .all<{
        id: string;
        loan_id: string;
        schedule_id: string | null;
        amount_paid: number;
        principal_portion: number;
        margin_portion: number;
        period_year: number | null;
        period_month: number | null;
        transaction_date: string | null;
        payment_date: string | null;
        payment_method: string | null;
        receipt_number: string | null;
        notes: string | null;
        created_at: string;
        sched_period_number: number | null;
        sched_target_amount: number | null;
        sched_principal_portion: number | null;
        sched_margin_portion: number | null;
        sched_paid_amount: number | null;
        sched_status: string | null;
        loan_number: string | null;
        member_id: string | null;
        loan_amount: number | null;
        loan_principal_amount: number | null;
        loan_cost_price: number | null;
        loan_markup_amount: number | null;
        loan_item_description: string | null;
        loan_status: string | null;
        member_nrp: string | null;
        member_nama: string | null;
      }>(),
    db
      .prepare(
        `SELECT
           soa.id, soa.product_id, soa.reference_no, soa.qty_in, soa.qty_out,
           soa.unit_cost, soa.total_value, soa.notes, soa.created_at,
           p.name AS product_name
         FROM stock_opname_adjustments soa
         LEFT JOIN products p ON p.id = soa.product_id
         WHERE substr(soa.created_at, 1, 10) BETWEEN ? AND ?`
      )
      .bind(startDate, endDate)
      .all<{
        id: string;
        product_id: string;
        reference_no: string;
        qty_in: number;
        qty_out: number;
        unit_cost: number;
        total_value: number;
        notes: string | null;
        created_at: string;
        product_name: string | null;
      }>(),
    db
      .prepare(
        `SELECT id, member_id, amount, principal_amount, sisa_pinjaman, status,
                transaction_date, disbursed_at, start_date, created_at
         FROM loans`
      )
      .all<{
        id: string;
        member_id: string;
        amount: number;
        principal_amount: number;
        sisa_pinjaman: number;
        status: string;
        transaction_date: string | null;
        disbursed_at: string | null;
        start_date: string | null;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT member_deposit_id, transaction_type, amount, for_year, for_month, transaction_date, created_at
         FROM deposit_transactions`
      )
      .all<{
        member_deposit_id: string;
        transaction_type: string;
        amount: number;
        for_year: number | null;
        for_month: number | null;
        transaction_date: string | null;
        created_at: string;
      }>(),
    db.prepare('SELECT id, balance, created_at FROM member_deposits').all<{
      id: string;
      balance: number;
      created_at: string;
    }>(),
    db
      .prepare('SELECT id, stock, buy_price, is_active FROM products WHERE is_active = 1 AND stock > 0')
      .all<{ id: string; stock: number; buy_price: number; is_active: number }>(),
    db
      .prepare(
        `SELECT id, member_id, paid_credit
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND paid_credit > 0
           AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{ id: string; member_id: string | null; paid_credit: number }>(),
    db
      .prepare(
        `SELECT scp.sale_id, scp.member_id, scp.amount, s.member_id AS sale_member_id
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id
         WHERE COALESCE(NULLIF(scp.transaction_date, ''), NULLIF(scp.payment_date, ''), substr(scp.created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{
        sale_id: string | null;
        member_id: string | null;
        amount: number;
        sale_member_id: string | null;
      }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(total_amount), 0) AS unpaid_debt
         FROM purchases
         WHERE LOWER(COALESCE(payment_status, 'paid')) != 'paid'
           AND COALESCE(NULLIF(purchase_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .first<{ unpaid_debt: number }>(),
    db
      .prepare(
        `SELECT failed_debit_id, tx_type, amount
         FROM failed_debit_transactions
         WHERE COALESCE(NULLIF(transaction_date, ''), NULLIF(tx_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{ failed_debit_id: string; tx_type: string; amount: number }>(),
    db
      .prepare(
        `SELECT id, total_principal, total_paid, remaining_balance
         FROM failed_debits
         WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{ id: string; total_principal: number; total_paid: number; remaining_balance: number }>(),
    db
      .prepare(
        `SELECT * FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1`
      )
      .bind(endYearNum)
      .first<Record<string, unknown>>(),
  ]);

  // ── A. Arus Kas (Opening Balance + Period Rows + Top-Up Consolidation) ──
  let prePeriodOpeningBalance = 0;
  let openingBalanceSource: 'monthly_closing' | 'live_scan' = 'live_scan';
  let openingBalanceArchive: {
    fiscalYear: number;
    periodMonth: number;
    cutoffDate: string;
  } | null = null;

  if (priorArchive && priorArchive.closing_cash_balance !== null && priorArchive.closing_cash_balance !== undefined) {
    prePeriodOpeningBalance = toIntRupiah(priorArchive.closing_cash_balance, 0);
    openingBalanceSource = 'monthly_closing';
    openingBalanceArchive = {
      fiscalYear: toIntRupiah(priorArchive.fiscal_year, 0),
      periodMonth: toIntRupiah(priorArchive.period_month, 0),
      cutoffDate: String(priorArchive.cutoff_date || ''),
    };
  } else {
    const dedupedPriorCf = deduplicateClearanceRows(priorCfRes.results ?? []);
    let bal = 0;
    const priorPosCfRefs = new Set<string>();
    let hasPriorPosWithoutRef = false;
    for (const r of dedupedPriorCf) {
      const amt = toIntRupiah(r.amount, 0);
      bal += String(r.direction || '').toLowerCase() === 'out' ? -amt : amt;
      if (isPosCashSaleCategory(r.category)) {
        if (r.reference_id) priorPosCfRefs.add(String(r.reference_id));
        else hasPriorPosWithoutRef = true;
      }
    }
    if (!hasPriorPosWithoutRef) {
      for (const s of priorSalesRes.results ?? []) {
        const cash = Math.max(0, toIntRupiah(s.paid_cash, 0));
        if (cash > 0 && !priorPosCfRefs.has(s.id)) bal += cash;
      }
    }
    prePeriodOpeningBalance = bal;
  }

  const dedupedPeriodCf = deduplicateClearanceRows(periodCfRes.results ?? []);
  const rawPeriodItems: CashFlowItem[] = [];
  let periodStartOpeningDelta = 0;
  let opex = 0;

  const periodPosCfRefs = new Set<string>();
  let hasPeriodPosWithoutRef = false;

  for (const r of dedupedPeriodCf) {
    const dir: 'in' | 'out' = String(r.direction || '').toLowerCase() === 'out' ? 'out' : 'in';
    const rawAmt = Math.max(0, toIntRupiah(r.amount, 0));
    const cat = String(r.category || 'lainnya');
    const effYmd = extractValidYmd(r.eff_date) || extractValidYmd(r.created_at);
    const isPeriodStartOpeningRow = Boolean(effYmd === startDate && isOpeningCashFlowCategory(cat));

    if (isPeriodStartOpeningRow) {
      periodStartOpeningDelta += dir === 'out' ? -rawAmt : rawAmt;
    }

    if (dir === 'out' && cat.trim().toLowerCase() === 'beban_operasional') {
      opex += rawAmt;
    }

    if (isPosCashSaleCategory(cat)) {
      if (r.reference_id) periodPosCfRefs.add(String(r.reference_id));
      else hasPeriodPosWithoutRef = true;
    }

    const rawDesc = String(r.description || '').trim();
    const catUpper = cat.trim().toUpperCase();
    const desc =
      rawDesc !== ''
        ? rawDesc
        : catUpper === 'SALDO_AWAL_SIMPANAN'
          ? 'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)'
          : catUpper === 'MODAL_KASIR_AWAL'
            ? 'Penyerahan Modal Kas Kecil Awal Shift Kasir'
            : '-';

    rawPeriodItems.push({
      id: r.id,
      tanggal: effYmd ? formatYmdToLocaleId(effYmd) : formatDisplayDateId(r.created_at),
      transaction_date: effYmd,
      referensi: `CF-${r.id.slice(0, 8).toUpperCase()}`,
      deskripsi: desc,
      kategori: cat,
      unit_usaha: 'Umum',
      kas_masuk: isPeriodStartOpeningRow ? 0 : dir === 'in' ? rawAmt : 0,
      kas_keluar: isPeriodStartOpeningRow ? 0 : dir === 'out' ? rawAmt : 0,
      saldo_berjalan: 0,
      reference_id: r.reference_id ?? null,
      direction: dir,
      created_at: r.created_at,
      ...(isPeriodStartOpeningRow ? { isOpeningRow: true, opening_amount: rawAmt } : {}),
    });
  }

  const openingBalance = prePeriodOpeningBalance + periodStartOpeningDelta;

  if (!hasPeriodPosWithoutRef) {
    for (const s of periodSalesRes.results ?? []) {
      const cash = Math.max(0, toIntRupiah(s.paid_cash, 0));
      if (cash > 0 && !periodPosCfRefs.has(s.id)) {
        const effYmd = extractValidYmd(s.eff_date) || extractValidYmd(s.created_at);
        const amtLabel = Math.round(cash).toLocaleString('id-ID');
        rawPeriodItems.push({
          id: s.id,
          tanggal: effYmd ? formatYmdToLocaleId(effYmd) : formatDisplayDateId(s.created_at),
          transaction_date: effYmd,
          referensi: `POS-${s.id.slice(0, 8).toUpperCase()}`,
          deskripsi: s.member_nama
            ? `Penjualan Tunai POS (${s.sale_number}) — ${s.member_nrp || '-'} - ${s.member_nama} (Rp ${amtLabel})`
            : `Penjualan Tunai POS (${s.sale_number}) - Pelanggan Umum (Rp ${amtLabel})`,
          kategori: 'penjualan_tunai',
          unit_usaha: 'Retail Toko',
          kas_masuk: cash,
          kas_keluar: 0,
          saldo_berjalan: 0,
          reference_id: s.id,
          direction: 'in',
          created_at: s.created_at,
        });
      }
    }
  }

  rawPeriodItems.sort(compareChronological);
  const topupRelations = extractTopupRelationsFromLoans(topupLoansRes.results ?? []);
  const consolidatedRows = consolidateTopupRows(rawPeriodItems, topupRelations).sort(
    compareChronological
  );

  let runningSaldo = openingBalance;
  const finalTransactions = consolidatedRows.map((tx) => {
    runningSaldo += tx.kas_masuk - tx.kas_keluar;
    return { ...tx, saldo_berjalan: runningSaldo };
  });

  const inflowTotal = finalTransactions.reduce((s, r) => s + r.kas_masuk, 0);
  const outflowTotal = finalTransactions.reduce((s, r) => s + r.kas_keluar, 0);
  const netCashflow = inflowTotal - outflowTotal;
  const closingBalance = openingBalance + netCashflow;

  // ── B. Estimasi SHU (POS + Pembiayaan Barang + Opname - OPEX) ──
  const salesList = periodSalesRes.results ?? [];
  const grossSales = salesList.reduce((s, r) => s + toIntRupiah(r.total_amount, 0), 0);

  let cogs = 0;
  const marginMap: Record<string, { omzet: number; hpp: number; kategori: string }> = {};
  const itemsBySaleId = new Map<
    string,
    Array<{
      productName: string;
      categoryName: string;
      qty: number;
      sellPrice: number;
      buyPrice: number;
      subtotalOmzet: number;
      subtotalHpp: number;
      subtotalProfit: number;
    }>
  >();

  for (const si of periodSaleItemsRes.results ?? []) {
    const qty = Math.max(0, toIntRupiah(si.qty, 0));
    const sellPrice = Math.max(0, toIntRupiah(si.price, 0));
    const buyPrice =
      toIntRupiah(si.item_buy_price, 0) > 0
        ? toIntRupiah(si.item_buy_price, 0)
        : Math.max(0, toIntRupiah(si.master_buy_price, 0));
    const subtotalOmzet = qty * sellPrice;
    const subtotalHpp = qty * buyPrice;
    const subtotalProfit = subtotalOmzet - subtotalHpp;
    const categoryName = si.category_name || 'Lainnya';
    const productName = si.product_name || si.product_master_name || 'Produk';

    cogs += subtotalHpp;

    if (!marginMap[categoryName]) {
      marginMap[categoryName] = { omzet: 0, hpp: 0, kategori: categoryName };
    }
    marginMap[categoryName].omzet += subtotalOmzet;
    marginMap[categoryName].hpp += subtotalHpp;

    const arr = itemsBySaleId.get(si.sale_id) ?? [];
    arr.push({
      productName,
      categoryName,
      qty,
      sellPrice,
      buyPrice,
      subtotalOmzet,
      subtotalHpp,
      subtotalProfit,
    });
    itemsBySaleId.set(si.sale_id, arr);
  }

  const shuReferenceRows: Array<Record<string, unknown> & { rawDate: string }> = [];

  for (const sale of salesList) {
    const lineItems = itemsBySaleId.get(sale.id) ?? [];
    const itemsHpp = lineItems.reduce((s, it) => s + it.subtotalHpp, 0);
    const omzet = toIntRupiah(sale.total_amount, 0);
    const grossProfitRow = omzet - itemsHpp;
    const marginPctRow = omzet > 0 ? (grossProfitRow / omzet) * 100 : 0;
    const { sourceType, paymentMethodLabel } = classifyPosPaymentSource(sale);
    const effYmd = extractValidYmd(sale.eff_date) || extractValidYmd(sale.created_at) || '';

    shuReferenceRows.push({
      id: `pos-${sale.id}`,
      referenceNumber: sale.sale_number || `INV-${sale.id.slice(0, 8).toUpperCase()}`,
      sourceType,
      transactionDate: formatDisplayDateId(effYmd || sale.created_at),
      rawDate: effYmd || sale.created_at,
      memberName: sale.member_nama || 'Pelanggan Umum',
      memberNrp: sale.member_nrp || '',
      paymentMethodLabel,
      omzet,
      hpp: itemsHpp,
      grossProfit: grossProfitRow,
      marginPercent: marginPctRow,
      discount: toIntRupiah(sale.discount, 0),
      items: lineItems,
    });
  }

  // Realisasi margin pembiayaan barang
  const repaymentsByLoan = new Map<string, typeof allRepaymentsRes.results>();
  for (const r of allRepaymentsRes.results ?? []) {
    if (!r.loan_id) continue;
    const bucket = repaymentsByLoan.get(r.loan_id) ?? [];
    bucket.push(r);
    repaymentsByLoan.set(r.loan_id, bucket);
  }

  const cleanedAllRepayments: NonNullable<typeof allRepaymentsRes.results> = [];
  for (const bucket of repaymentsByLoan.values()) {
    cleanedAllRepayments.push(...filterRedundantLegacyRepayments(bucket));
  }

  const resolveRepaymentEffectiveYmd = (r: (typeof cleanedAllRepayments)[number]): string | null => {
    const method = String(r.payment_method || '').trim().toUpperCase();
    if (method !== 'POTONG_SIMPANAN_KLIRING' && !isTopupCompensationPaymentMethod(method)) {
      const py = Number(r.period_year);
      const pm = Number(r.period_month);
      if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
        return getEffectivePeriodDateIso(py, pm);
      }
    }
    return extractValidYmd(r.transaction_date) || extractValidYmd(r.payment_date);
  };

  let goodsFinancingMargin = 0;
  const groupedLoanMap = new Map<
    string,
    {
      loanNumber: string | null;
      loanStatus: string | null;
      memberName: string;
      memberNrp: string;
      totalRealizedMargin: number;
      totalPaidInPeriod: number;
      totalPrincipalInPeriod: number;
      installmentCount: number;
      latestRawDate: string;
      items: Array<Record<string, unknown>>;
    }
  >();

  for (const r of cleanedAllRepayments) {
    const methodUpper = String(r.payment_method || '').trim().toUpperCase();
    if (methodUpper === 'SALDO_AWAL' || isTopupCompensationPaymentMethod(methodUpper)) continue;
    const paidAmt = Math.max(0, toIntRupiah(r.amount_paid, 0));
    if (paidAmt <= 0) continue;

    const pDate = resolveRepaymentEffectiveYmd(r);
    if (!pDate || pDate < startDate || pDate > endDate) continue;

    if (r.schedule_id && r.sched_status) {
      const schedSt = String(r.sched_status).trim().toLowerCase();
      if (toIntRupiah(r.sched_paid_amount, 0) <= 0 || schedSt === 'unpaid') continue;
    }

    const totalAkad = Math.max(
      0,
      toIntRupiah(r.loan_principal_amount, 0) > 0
        ? toIntRupiah(r.loan_principal_amount, 0)
        : toIntRupiah(r.loan_amount, 0)
    );
    const totalMargin = Math.max(0, toIntRupiah(r.loan_markup_amount, 0));
    const explicitMargin = Math.max(0, toIntRupiah(r.margin_portion, 0));

    let marginPortion = 0;
    let principalPortion = 0;

    if (totalAkad > 0 && totalMargin > 0) {
      marginPortion = Math.min(paidAmt, Math.round((paidAmt / totalAkad) * totalMargin));
      principalPortion = Math.max(0, paidAmt - marginPortion);
    } else if (explicitMargin > 0) {
      marginPortion = explicitMargin;
      principalPortion = Math.max(0, paidAmt - marginPortion);
    } else {
      const portions = calculateRepaymentPortions({
        amountPaid: paidAmt,
        targetAmount: toIntRupiah(r.sched_target_amount, paidAmt),
        scheduleMarginPortion: r.sched_margin_portion,
        loanCostPrice: r.loan_cost_price,
        loanMarkupAmount: r.loan_markup_amount,
        loanTotalAmount: totalAkad,
      });
      marginPortion = portions.marginPortion;
      principalPortion = portions.principalPortion;
    }

    goodsFinancingMargin += marginPortion;

    const groupKey = r.loan_id || r.loan_number || r.receipt_number || r.id;
    const receiptNumber = r.receipt_number || `PAY-${r.id.slice(0, 8).toUpperCase()}`;
    const periodNumber =
      r.sched_period_number !== null && r.sched_period_number !== undefined
        ? Number(r.sched_period_number)
        : extractReceiptPeriodNumber(receiptNumber);

    const lineItem = {
      productName: r.loan_item_description ? `${receiptNumber} — ${r.loan_item_description}` : receiptNumber,
      categoryName: marginPortion > 0 ? 'Pembiayaan Barang' : 'Pinjaman Reguler (0% Jasa)',
      qty: 1,
      sellPrice: marginPortion,
      buyPrice: 0,
      subtotalOmzet: marginPortion,
      subtotalHpp: 0,
      subtotalProfit: marginPortion,
      receiptNumber,
      periodNumber,
      paymentDate: formatDisplayDateId(pDate),
      rawPaymentDate: pDate,
      paidAmt,
      principalPortion,
      realizedMargin: marginPortion,
    };

    const existing = groupedLoanMap.get(groupKey);
    if (existing) {
      existing.totalRealizedMargin += marginPortion;
      existing.totalPaidInPeriod += paidAmt;
      existing.totalPrincipalInPeriod += principalPortion;
      existing.installmentCount += 1;
      if (!existing.latestRawDate || pDate > existing.latestRawDate) {
        existing.latestRawDate = pDate;
      }
      existing.items.push(lineItem);
    } else {
      groupedLoanMap.set(groupKey, {
        loanNumber: r.loan_number,
        loanStatus: r.loan_status,
        memberName: r.member_nama || 'Pelanggan Umum',
        memberNrp: r.member_nrp || '',
        totalRealizedMargin: marginPortion,
        totalPaidInPeriod: paidAmt,
        totalPrincipalInPeriod: principalPortion,
        installmentCount: 1,
        latestRawDate: pDate,
        items: [lineItem],
      });
    }
  }

  for (const [groupKey, group] of groupedLoanMap.entries()) {
    const hasMargin = group.totalRealizedMargin > 0;
    const isPaidOff = ['paid_off', 'lunas', 'completed', 'settled'].includes(
      String(group.loanStatus || '').trim().toLowerCase()
    );
    shuReferenceRows.push({
      id: `loan-contract-${groupKey}`,
      referenceNumber: group.loanNumber || `LOAN-${groupKey.slice(0, 8).toUpperCase()}`,
      subLabel: `${group.installmentCount} Angsuran${isPaidOff ? ' • Lunas Penuh' : ''}`,
      sourceType: 'LOAN_CONTRACT',
      transactionDate: formatDisplayDateId(group.latestRawDate),
      rawDate: group.latestRawDate,
      memberName: group.memberName,
      memberNrp: group.memberNrp,
      paymentMethodLabel: hasMargin ? 'Margin Pembiayaan' : 'Pinjaman Reguler (0% Jasa)',
      omzet: group.totalRealizedMargin,
      hpp: 0,
      grossProfit: group.totalRealizedMargin,
      marginPercent: hasMargin ? 100 : 0,
      repaymentAmount: group.totalPaidInPeriod,
      principalPortion: group.totalPrincipalInPeriod,
      loanNumber: group.loanNumber,
      installmentCount: group.installmentCount,
      isPaidOff,
      items: group.items,
    });
  }

  // Stock opname impact
  let opnameShrinkageLoss = 0;
  let opnameSurplusGain = 0;
  for (const adj of opnameAdjRes.results ?? []) {
    const qtyIn = Math.max(0, toIntRupiah(adj.qty_in, 0));
    const qtyOut = Math.max(0, toIntRupiah(adj.qty_out, 0));
    const unitCost = Math.max(0, toIntRupiah(adj.unit_cost, 0));
    const surplusVal = qtyIn * unitCost;
    const shrinkageVal = qtyOut * unitCost;
    const netVal = surplusVal - shrinkageVal;
    opnameSurplusGain += surplusVal;
    opnameShrinkageLoss += shrinkageVal;

    shuReferenceRows.push({
      id: `opname-${adj.id}`,
      referenceNumber: adj.reference_no || `OPN-${adj.id.slice(0, 8).toUpperCase()}`,
      sourceType: 'stock_opname',
      transactionDate: formatDisplayDateId(adj.created_at),
      rawDate: adj.created_at,
      memberName: 'Audit Inventori Gudang',
      memberNrp: '',
      paymentMethodLabel: qtyIn > 0 ? 'Surplus Stock Opname' : 'Selisih Kurang Opname',
      omzet: surplusVal,
      hpp: shrinkageVal,
      grossProfit: netVal,
      marginPercent: 0,
      items: [
        {
          productName: adj.product_name || adj.notes || 'Penyesuaian Opname',
          categoryName: 'Stock Opname',
          qty: qtyIn > 0 ? qtyIn : qtyOut,
          sellPrice: qtyIn > 0 ? unitCost : 0,
          buyPrice: unitCost,
          subtotalOmzet: surplusVal,
          subtotalHpp: shrinkageVal,
          subtotalProfit: netVal,
        },
      ],
    });
  }

  const opnameNetImpact = opnameSurplusGain - opnameShrinkageLoss;
  shuReferenceRows.sort((a, b) => (b.rawDate > a.rawDate ? 1 : b.rawDate < a.rawDate ? -1 : 0));

  const grossProfit = grossSales - cogs;
  const estimatedShu = grossProfit + goodsFinancingMargin + opnameNetImpact - opex;
  const totalRevenue = grossSales + goodsFinancingMargin;
  const marginPercentage = totalRevenue > 0 ? (estimatedShu / totalRevenue) * 100 : 0;

  const marginPerKategori = Object.values(marginMap).map((m) => ({
    kategori: m.kategori,
    omzet: m.omzet,
    hpp: m.hpp,
    laba_kotor: m.omzet - m.hpp,
    gross_margin_pct: m.omzet > 0 ? ((m.omzet - m.hpp) / m.omzet) * 100 : 0,
  }));

  // ── C. Ringkasan Neraca As-Of endDate ──
  // C1. Loan receivable as-of endDate
  let totalLoanReceivable = 0;
  let activeLoanCount = 0;
  const activeBorrowerIds = new Set<string>();

  for (const loan of allLoansAsOfRes.results ?? []) {
    const statusLower = String(loan.status || '').trim().toLowerCase();
    if (['pending', 'rejected', 'draft', 'ditolak', 'cancelled'].includes(statusLower)) continue;
    const effDate =
      extractValidYmd(loan.transaction_date) ||
      extractValidYmd(loan.disbursed_at) ||
      extractValidYmd(loan.start_date) ||
      extractValidYmd(loan.created_at);
    if (effDate && effDate > endDate) continue;

    const principal = Math.max(
      0,
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0)
    );
    const loanRepays = filterRedundantLegacyRepayments(repaymentsByLoan.get(loan.id) ?? []);
    let paidUpToEnd = 0;
    let paidAfterEnd = 0;
    for (const r of loanRepays) {
      const amt = Math.max(0, toIntRupiah(r.amount_paid, 0));
      if (amt <= 0) continue;
      const repayEff = resolveRepaymentEffectiveYmd(r) || extractValidYmd(r.created_at);
      if (repayEff && repayEff > endDate) paidAfterEnd += amt;
      else paidUpToEnd += amt;
    }

    const isClosedStatus = ['paid_off', 'completed', 'lunas', 'paid'].includes(statusLower);
    let remainingAtEnd = 0;
    if (loan.sisa_pinjaman !== null && loan.sisa_pinjaman !== undefined) {
      const currentRem = isClosedStatus ? 0 : Math.max(0, toIntRupiah(loan.sisa_pinjaman, 0));
      remainingAtEnd = Math.min(principal || currentRem + paidAfterEnd, currentRem + paidAfterEnd);
    } else {
      remainingAtEnd = isClosedStatus && paidAfterEnd === 0 ? 0 : Math.max(0, principal - paidUpToEnd);
    }

    if (remainingAtEnd > 0) {
      totalLoanReceivable += remainingAtEnd;
      activeLoanCount += 1;
      activeBorrowerIds.add(loan.member_id || loan.id);
    }
  }

  const loanReceivableSummary = {
    totalLoanReceivable,
    activeBorrowersCount: activeBorrowerIds.size,
    activeLoanCount,
  };

  // C2. Member savings liability as-of endDate
  const endYear = Number(endDate.slice(0, 4));
  const endMonth = Number(endDate.slice(5, 7));
  const mdIdsWithAnyTx = new Set<string>();
  let totalDepositsIn = 0;
  let totalWithdrawalsOut = 0;

  for (const tx of allDepositTxRes.results ?? []) {
    if (tx.member_deposit_id) mdIdsWithAnyTx.add(tx.member_deposit_id);
    const txType = String(tx.transaction_type || 'deposit').toLowerCase();
    if (txType === 'deposit' && tx.for_year !== null && tx.for_month !== null) {
      const fy = Number(tx.for_year);
      const fm = Number(tx.for_month);
      if (Number.isInteger(fy) && Number.isInteger(fm) && (fy > endYear || (fy === endYear && fm > endMonth))) {
        continue;
      }
    } else {
      const eff = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at);
      if (eff && eff > endDate) continue;
    }

    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    if (amt <= 0) continue;
    if (txType === 'withdrawal' || txType === 'termination') totalWithdrawalsOut += amt;
    else totalDepositsIn += amt;
  }

  for (const md of allMemberDepositsRes.results ?? []) {
    if (mdIdsWithAnyTx.has(md.id)) continue;
    const mdDate = extractValidYmd(md.created_at);
    if (!mdDate || mdDate <= endDate) {
      const bal = Math.max(0, toIntRupiah(md.balance, 0));
      if (bal > 0) totalDepositsIn += bal;
    }
  }

  const memberSavingsSummary = {
    totalMemberSavings: Math.max(0, totalDepositsIn - totalWithdrawalsOut),
    totalDepositsIn,
    totalWithdrawalsOut,
  };

  // C3. Inventory asset summary
  let totalInventoryAssetValue = 0;
  let activeSkuCount = 0;
  let totalStockUnits = 0;
  for (const p of allActiveProductsRes.results ?? []) {
    const stock = Math.max(0, toIntRupiah(p.stock, 0));
    if (stock <= 0) continue;
    activeSkuCount += 1;
    totalStockUnits += stock;
    totalInventoryAssetValue += stock * Math.max(0, toIntRupiah(p.buy_price, 0));
  }
  const inventoryAssetSummary = {
    totalInventoryAssetValue,
    activeSkuCount,
    totalStockUnits,
  };

  // C4. Store credit summary as-of endDate
  const creditByMember = new Map<string, number>();
  const paidByMember = new Map<string, number>();
  let totalCreditSales = 0;
  let totalRepaid = 0;
  let unlinkedRepaid = 0;

  for (const sc of storeCreditSalesRes.results ?? []) {
    const amt = Math.max(0, toIntRupiah(sc.paid_credit, 0));
    totalCreditSales += amt;
    const key = sc.member_id || `sale:${sc.id}`;
    creditByMember.set(key, (creditByMember.get(key) || 0) + amt);
  }
  for (const sp of storeCreditPayRes.results ?? []) {
    const amt = Math.max(0, toIntRupiah(sp.amount, 0));
    totalRepaid += amt;
    const key = sp.member_id || sp.sale_member_id || (sp.sale_id ? `sale:${sp.sale_id}` : '');
    if (key) paidByMember.set(key, (paidByMember.get(key) || 0) + amt);
    else unlinkedRepaid += amt;
  }

  let totalOutstandingReceivable = 0;
  let activeDebtorsCount = 0;
  for (const [key, credit] of creditByMember.entries()) {
    const rem = Math.max(0, credit - (paidByMember.get(key) || 0));
    if (rem > 0) {
      totalOutstandingReceivable += rem;
      activeDebtorsCount += 1;
    }
  }
  totalOutstandingReceivable = Math.max(0, totalOutstandingReceivable - unlinkedRepaid);
  const storeCreditSummary = {
    totalOutstandingReceivable,
    activeDebtorsCount,
    totalCreditSales,
    totalRepaid,
  };

  // C5. Unpaid supplier debt & failed debit receivable as-of endDate
  const unpaidSupplierDebt = Math.max(0, toIntRupiah(unpaidSupplierRow?.unpaid_debt, 0));

  const fdIdsWithTx = new Set<string>();
  let fdDisbTotal = 0;
  let fdPaidTotal = 0;
  for (const tx of failedDebitTxRes.results ?? []) {
    fdIdsWithTx.add(tx.failed_debit_id);
    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    const txType = String(tx.tx_type || '').toLowerCase();
    if (txType === 'disbursement' || txType === 'topup') fdDisbTotal += amt;
    else if (txType === 'payment') fdPaidTotal += amt;
  }
  let fdFallbackNet = 0;
  for (const fd of failedDebitsRes.results ?? []) {
    if (fdIdsWithTx.has(fd.id)) continue;
    fdFallbackNet += Math.max(
      0,
      toIntRupiah(fd.total_principal, 0) - toIntRupiah(fd.total_paid, 0)
    );
  }
  const totalFailedDebitReceivable = Math.max(0, fdDisbTotal - fdPaidTotal + fdFallbackNet);

  // C6. 2-Sided Balance Sheet (Aktiva = Passiva)
  const totalCurrentAssets =
    closingBalance +
    loanReceivableSummary.totalLoanReceivable +
    storeCreditSummary.totalOutstandingReceivable +
    totalFailedDebitReceivable +
    inventoryAssetSummary.totalInventoryAssetValue;
  const totalLiabilities = memberSavingsSummary.totalMemberSavings + unpaidSupplierDebt;
  const initialCapitalAndReserves = totalCurrentAssets - totalLiabilities - estimatedShu;
  const totalEquity = initialCapitalAndReserves + estimatedShu;
  const totalPassiva = totalLiabilities + totalEquity;

  const balanceSheet = {
    netCashBalance: closingBalance,
    totalLoanReceivable: loanReceivableSummary.totalLoanReceivable,
    totalStoreCreditReceivable: storeCreditSummary.totalOutstandingReceivable,
    totalFailedDebitReceivable,
    totalInventoryAssetValue: inventoryAssetSummary.totalInventoryAssetValue,
    totalCurrentAssets,
    totalAssets: totalCurrentAssets,
    totalMemberSavings: memberSavingsSummary.totalMemberSavings,
    unpaidSupplierDebt,
    totalLiabilities,
    currentPeriodNetShu: estimatedShu,
    initialCapitalAndReserves,
    totalEquity,
    totalPassiva,
    isBalanced: totalCurrentAssets === totalPassiva,
    netAssetVsSavingsDiff: totalCurrentAssets - memberSavingsSummary.totalMemberSavings,
  };

  return jsonResponse(
    {
      startDate,
      endDate,
      unit,
      openingBalance,
      prePeriodOpeningBalance,
      openingBalanceSource,
      openingBalanceArchive,
      totalCashIn: inflowTotal,
      totalCashOut: outflowTotal,
      inflowTotal,
      outflowTotal,
      netCashflow,
      closingBalance,
      cashFlow: {
        openingBalance,
        prePeriodOpeningBalance,
        openingBalanceSource,
        openingBalanceArchive,
        inflowTotal,
        outflowTotal,
        netCashflow,
        closingBalance,
        transactions: finalTransactions,
      },
      shu: {
        grossSales,
        cogs,
        grossProfit,
        goodsFinancingMargin,
        opnameShrinkageLoss,
        opnameSurplusGain,
        opnameNetImpact,
        opex,
        estimatedShu,
        marginPercentage,
        marginPerKategori,
        shuReferenceRows,
      },
      loanReceivableSummary,
      memberSavingsSummary,
      inventoryAssetSummary,
      storeCreditSummary,
      unpaidSupplierDebt,
      totalFailedDebitReceivable,
      balanceSheet,
      closedFiscalYear: closedFiscalRow ?? null,
    },
    200
  );
};
