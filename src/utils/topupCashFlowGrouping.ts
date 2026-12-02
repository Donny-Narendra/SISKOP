export interface TopupLoanRelationMeta {
  oldLoanId: string;
  oldLoanNumber: string;
  newLoanId: string;
  newLoanNumber: string;
  topupDate: string;
  settlementAmount: number;
  memberSegment?: string;
}

export interface CashFlowTransactionLike {
  id: string;
  tanggal: string;
  transaction_date?: string | null;
  referensi: string;
  deskripsi: string;
  kategori: string;
  unit_usaha: string;
  kas_masuk: number;
  kas_keluar: number;
  saldo_berjalan: number;
  reference_id?: string | null;
  direction?: 'in' | 'out';
  created_at?: string;
  isOpeningRow?: boolean;
  opening_amount?: number;
  isTopupGroup?: boolean;
  topupOldLoanNumber?: string;
  topupNewLoanNumber?: string;
  subRows?: CashFlowTransactionLike[];
}

export interface ParsedTopupSettlementRowInfo {
  oldLoanNumber: string;
  newLoanNumber: string;
  periodNumber: number | null;
  memberSegment: string;
  hasExplicitTopupMarker: boolean;
  isKwMigrasi: boolean;
  effectiveYmd: string;
}

const LOAN_REPAYMENT_CATEGORY_KEYS = new Set<string>([
  'ANGSURAN_PINJAMAN',
  'ANGSURAN_PEMBIAYAAN',
  'ANGSURAN_PEMBIAYAAN_BARANG',
  'PEMBAYARAN_PINJAMAN',
  'PELUNASAN_PINJAMAN',
  'PELUNASAN_TOPUP',
]);

function normalizeCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

function formatRupiahPlain(val: number): string {
  return Math.round(Number(val) || 0).toLocaleString('id-ID');
}

export function extractValidYmd(raw?: string | null): string | null {
  if (!raw) return null;
  const match = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function formatYmdToLocaleId(ymd: string): string {
  const valid = extractValidYmd(ymd);
  if (!valid) return ymd;
  const [y, m, d] = valid.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('id-ID');
}

function extractContractCodes(text: string): string[] {
  if (!text) return [];
  const matches =
    text.match(/\b((?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}|SALDO-AWAL-[^\s—|,)\]"']+)/gi) || [];
  return Array.from(new Set(matches.map((m) => m.trim())));
}

function isDisbursementCategory(category?: string | null): boolean {
  const key = normalizeCategoryKey(category);
  return key === 'PENCAIRAN_PINJAMAN' || key === 'PEMBIAYAAN_BARANG';
}

export function isLoanInstallmentCategory(category?: string | null): boolean {
  const key = normalizeCategoryKey(category);
  if (LOAN_REPAYMENT_CATEGORY_KEYS.has(key)) return true;
  return (
    (key.includes('ANGSURAN') || key.includes('PELUNASAN')) &&
    (key.includes('PINJAMAN') || key.includes('PEMBIAYAAN') || key.includes('TOPUP'))
  );
}

function cleanMemberSegment(rawSegment: string): string {
  return rawSegment
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s*\((?:Ref:|Rp\s|Kompensasi|Tenor)[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseTopupSettlementRowInfo(
  tx: CashFlowTransactionLike,
  byOldLoanNumber?: Map<string, TopupLoanRelationMeta>
): ParsedTopupSettlementRowInfo | null {
  if (!tx || tx.isOpeningRow || tx.isTopupGroup) return null;
  if (tx.direction === 'out' || Number(tx.kas_keluar || 0) > 0) return null;
  if (Number(tx.kas_masuk || 0) <= 0) return null;
  if (!isLoanInstallmentCategory(tx.kategori)) return null;

  const desc = String(tx.deskripsi || '').trim();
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
  if (parenLoanMatch?.[1]) {
    oldLoanNumber = parenLoanMatch[1].trim();
  } else if (kwTopupMatch?.[1]) {
    oldLoanNumber = kwTopupMatch[1].trim();
  } else if (kwMigrasiMatch?.[1]) {
    oldLoanNumber = kwMigrasiMatch[1].trim();
  } else {
    const codes = extractContractCodes(desc);
    if (codes.length > 0) {
      oldLoanNumber = codes[0];
    }
  }

  if (!oldLoanNumber) return null;

  let newLoanNumber = '';
  const potongNewMatch = desc.match(/Potong\s+Hutang\s+Terbaru\s+([A-Z0-9-]+)/i);
  const compNewMatch = desc.match(/\[Kompensasi\s+Top-Up\s+([A-Z0-9-]+)\]/i);
  if (potongNewMatch?.[1]) {
    newLoanNumber = potongNewMatch[1].trim();
  } else if (compNewMatch?.[1]) {
    newLoanNumber = compNewMatch[1].trim();
  } else if (byOldLoanNumber) {
    const meta = byOldLoanNumber.get(oldLoanNumber.toUpperCase());
    if (meta?.newLoanNumber) {
      newLoanNumber = meta.newLoanNumber;
    }
  }

  if (newLoanNumber && newLoanNumber.toUpperCase() === oldLoanNumber.toUpperCase()) {
    newLoanNumber = '';
  }

  let periodNumber: number | null = null;
  const periodMatch = desc.match(
    /(?:\b(?:bln|bulan|angsuran)\s*ke[-\s]*|\/B)(\d+)\b/i
  );
  if (periodMatch?.[1]) {
    const parsed = Number.parseInt(periodMatch[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      periodNumber = parsed;
    }
  }

  let memberSegment = '';
  const dashIdx = desc.indexOf('—');
  if (dashIdx !== -1) {
    memberSegment = cleanMemberSegment(desc.slice(dashIdx + 1));
  } else {
    const nrpNameMatch = desc.match(/\b(\d{5,18}\s*-\s*[^|[\]()•\n]+)/);
    if (nrpNameMatch?.[1]) {
      memberSegment = cleanMemberSegment(nrpNameMatch[1]);
    }
  }
  if (!memberSegment && byOldLoanNumber) {
    const meta = byOldLoanNumber.get(oldLoanNumber.toUpperCase());
    if (meta?.memberSegment) {
      memberSegment = meta.memberSegment;
    }
  }

  const effectiveYmd =
    extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at) || '';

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

/**
 * Membangun metadata relasi pelunasan top-up dari daftar baris kontrak pinjaman.
 */
export function extractTopupRelationsFromLoans(loans: any[]): TopupLoanRelationMeta[] {
  if (!Array.isArray(loans) || loans.length === 0) return [];

  const loanById = new Map<string, any>();
  const loanByNumber = new Map<string, any>();
  for (const loan of loans) {
    if (!loan?.id) continue;
    loanById.set(String(loan.id), loan);
    if (loan.loan_number) {
      loanByNumber.set(String(loan.loan_number).trim().toUpperCase(), loan);
    }
  }

  const relations: TopupLoanRelationMeta[] = [];
  const seenPairs = new Set<string>();

  const pushRelation = (oldLoan: any, newLoan: any) => {
    if (!oldLoan?.id || !newLoan?.id || String(oldLoan.id) === String(newLoan.id)) return;
    const pairKey = `${oldLoan.id}::${newLoan.id}`;
    if (seenPairs.has(pairKey)) return;
    seenPairs.add(pairKey);

    const oldLoanNumber = String(
      oldLoan.loan_number || `LOAN-${String(oldLoan.id).slice(0, 8).toUpperCase()}`
    ).trim();
    const newLoanNumber = String(
      newLoan.loan_number || `LOAN-${String(newLoan.id).slice(0, 8).toUpperCase()}`
    ).trim();
    const topupDate =
      extractValidYmd(newLoan.transaction_date) ||
      extractValidYmd(newLoan.disbursed_at) ||
      extractValidYmd(newLoan.approved_at) ||
      extractValidYmd(newLoan.created_at) ||
      '';
    const settlementAmount = Math.max(
      0,
      Math.round(Number(newLoan.topup_settlement_amount || 0))
    );

    relations.push({
      oldLoanId: String(oldLoan.id),
      oldLoanNumber,
      newLoanId: String(newLoan.id),
      newLoanNumber,
      topupDate,
      settlementAmount,
    });
  };

  for (const newLoan of loans) {
    if (!newLoan?.id) continue;
    if (newLoan.refinanced_loan_id) {
      const oldLoan = loanById.get(String(newLoan.refinanced_loan_id));
      if (oldLoan) {
        pushRelation(oldLoan, newLoan);
      }
    }
    const notesStr = String(newLoan.notes || '');
    if (notesStr.toUpperCase().includes('[KOMPENSASI PELUNASAN SEJENIS]')) {
      for (const code of extractContractCodes(notesStr)) {
        const matchedOld = loanByNumber.get(code.toUpperCase());
        if (matchedOld) {
          pushRelation(matchedOld, newLoan);
        }
      }
    }
  }

  for (const oldLoan of loans) {
    if (!oldLoan?.id) continue;
    const oldNotes = String(oldLoan.notes || '');
    if (!oldNotes.toUpperCase().includes('[LUNAS KOMPENSASI]')) continue;
    for (const code of extractContractCodes(oldNotes)) {
      const matchedNew = loanByNumber.get(code.toUpperCase());
      if (matchedNew) {
        pushRelation(oldLoan, matchedNew);
      }
    }
  }

  return relations;
}

function enrichDisbursementDescription(
  tx: CashFlowTransactionLike,
  relations: TopupLoanRelationMeta[]
): CashFlowTransactionLike {
  if (!tx || tx.isOpeningRow) return tx;
  if (tx.direction !== 'out' && Number(tx.kas_keluar || 0) <= 0) return tx;
  if (!isDisbursementCategory(tx.kategori)) return tx;
  if (relations.length === 0) return tx;

  const desc = String(tx.deskripsi || '');
  const oldLoanNumbers = Array.from(
    new Set(relations.map((r) => r.oldLoanNumber).filter(Boolean))
  );
  if (oldLoanNumbers.length === 0) return tx;

  // Sudah mencantumkan semua nomor pinjaman lama yang dilunasi
  const descUpper = desc.toUpperCase();
  if (
    descUpper.includes('POTONG PELUNASAN') &&
    oldLoanNumbers.every((num) => descUpper.includes(num.toUpperCase()))
  ) {
    return tx;
  }

  const totalSettlement = relations.reduce(
    (sum, r) => sum + Math.max(0, Math.round(Number(r.settlementAmount || 0))),
    0
  );
  const oldLabel = oldLoanNumbers.join(', ');

  // Jika deskripsi sudah memiliki "Potong Top-Up: Rp ...", ganti dengan label eksplisit nomor pinjaman lama
  const potongTopupRegex = /Potong\s+Top-Up:?\s*Rp\s*([\d.,]+)/i;
  const existingMatch = desc.match(potongTopupRegex);
  if (existingMatch) {
    const amountDigits = existingMatch[1].replace(/[^\d]/g, '');
    const parsedAmt = Number.parseInt(amountDigits, 10);
    const effectiveAmt =
      totalSettlement > 0
        ? totalSettlement
        : Number.isFinite(parsedAmt) && parsedAmt > 0
          ? parsedAmt
          : 0;
    const replacement =
      effectiveAmt > 0
        ? `Potong Pelunasan ${oldLabel} Rp ${formatRupiahPlain(effectiveAmt)}`
        : `Potong Pelunasan ${oldLabel}`;
    return {
      ...tx,
      deskripsi: desc.replace(potongTopupRegex, replacement),
    };
  }

  if (totalSettlement <= 0) return tx;

  const cutText = `Potong Pelunasan ${oldLabel} Rp ${formatRupiahPlain(totalSettlement)}`;
  if (/Tenor\s+\d+\s+Bln\)$/i.test(desc)) {
    return {
      ...tx,
      deskripsi: desc.replace(/\)$/, `, ${cutText})`),
    };
  }
  return {
    ...tx,
    deskripsi: `${desc} • ${cutText}`,
  };
}

/**
 * Mengelompokkan beberapa baris pelunasan top-up (Kompensasi Top-Up / Potong Hutang Terbaru)
 * yang berasal dari pinjaman lama yang sama ke dalam 1 baris ringkasan konsolidasi
 * dengan rincian termin yang dapat dibuka/tutup di UI tanpa mengubah total arus kas.
 */
export function consolidateTopupCashFlowTransactions<T extends CashFlowTransactionLike>(
  transactions: T[],
  relations: TopupLoanRelationMeta[] = []
): T[] {
  if (!Array.isArray(transactions) || transactions.length === 0) {
    return Array.isArray(transactions) ? transactions : [];
  }

  const byOldLoanNumber = new Map<string, TopupLoanRelationMeta>();
  const byNewLoanId = new Map<string, TopupLoanRelationMeta[]>();
  const byNewLoanNumber = new Map<string, TopupLoanRelationMeta[]>();

  for (const rel of relations) {
    if (rel.oldLoanNumber) {
      byOldLoanNumber.set(rel.oldLoanNumber.toUpperCase(), rel);
    }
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

  // Kumpulkan tanggal pencairan pinjaman baru dari baris pengeluaran untuk heuristik fallback
  const disbursementDates = new Set<string>();
  for (const tx of transactions) {
    if (
      (tx.direction === 'out' || Number(tx.kas_keluar || 0) > 0) &&
      isDisbursementCategory(tx.kategori)
    ) {
      const ymd = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at);
      if (ymd) disbursementDates.add(ymd);
    }
  }

  // Hitung jumlah baris KW-MIGRASI per (oldLoanNumber, effectiveYmd) untuk fallback tanpa metadata loans
  const migrasiDateCounts = new Map<string, number>();
  for (const tx of transactions) {
    const info = parseTopupSettlementRowInfo(tx, byOldLoanNumber);
    if (info && info.isKwMigrasi && info.effectiveYmd) {
      const key = `${info.oldLoanNumber.toUpperCase()}::${info.effectiveYmd}`;
      migrasiDateCounts.set(key, (migrasiDateCounts.get(key) ?? 0) + 1);
    }
  }

  interface CandidateEntry {
    tx: T;
    info: ParsedTopupSettlementRowInfo;
    groupDateYmd: string;
    meta?: TopupLoanRelationMeta;
  }

  const processedRows: Array<
    | { kind: 'passthrough'; tx: T }
    | { kind: 'group'; groupKey: string; firstIndex: number }
  > = [];
  const groups = new Map<string, CandidateEntry[]>();

  for (const rawTx of transactions) {
    if (rawTx.isTopupGroup) {
      processedRows.push({ kind: 'passthrough', tx: rawTx });
      continue;
    }

    // Pass A: Enrich baris pencairan pinjaman baru jika memiliki relasi pelunasan pinjaman lama
    if (
      (rawTx.direction === 'out' || Number(rawTx.kas_keluar || 0) > 0) &&
      isDisbursementCategory(rawTx.kategori)
    ) {
      const matchedRels: TopupLoanRelationMeta[] = [];
      if (rawTx.reference_id && byNewLoanId.has(String(rawTx.reference_id))) {
        matchedRels.push(...(byNewLoanId.get(String(rawTx.reference_id)) ?? []));
      }
      if (matchedRels.length === 0) {
        for (const code of extractContractCodes(String(rawTx.deskripsi || ''))) {
          const list = byNewLoanNumber.get(code.toUpperCase());
          if (list && list.length > 0) {
            matchedRels.push(...list);
          }
        }
      }
      const enrichedOut =
        matchedRels.length > 0
          ? (enrichDisbursementDescription(rawTx, matchedRels) as T)
          : rawTx;
      processedRows.push({ kind: 'passthrough', tx: enrichedOut });
      continue;
    }

    // Pass B: Deteksi baris angsuran pelunasan top-up
    const info = parseTopupSettlementRowInfo(rawTx, byOldLoanNumber);
    if (!info) {
      processedRows.push({ kind: 'passthrough', tx: rawTx });
      continue;
    }

    const meta = byOldLoanNumber.get(info.oldLoanNumber.toUpperCase());
    let isTopupSettlement = info.hasExplicitTopupMarker;

    if (!isTopupSettlement && info.isKwMigrasi) {
      if (meta) {
        // Hanya kelompokkan KW-MIGRASI yang tidak bertanggal sebelum tanggal top-up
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

    const existing = groups.get(groupKey);
    const entry: CandidateEntry = {
      tx: rawTx,
      info: {
        ...info,
        newLoanNumber: resolvedNewLoanNumber,
      },
      groupDateYmd,
      meta,
    };

    if (existing) {
      existing.push(entry);
    } else {
      groups.set(groupKey, [entry]);
      processedRows.push({
        kind: 'group',
        groupKey,
        firstIndex: processedRows.length,
      });
    }
  }

  const result: T[] = [];
  for (const item of processedRows) {
    if (item.kind === 'passthrough') {
      result.push(item.tx);
      continue;
    }

    const entries = groups.get(item.groupKey);
    if (!entries || entries.length === 0) continue;

    if (entries.length === 1) {
      const single = entries[0];
      const normalizedTx: T = {
        ...single.tx,
        kategori:
          single.info.hasExplicitTopupMarker || single.info.newLoanNumber
            ? 'pelunasan_topup'
            : single.tx.kategori,
      };
      if (
        single.groupDateYmd &&
        extractValidYmd(single.tx.transaction_date) !== single.groupDateYmd
      ) {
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
      return String(a.tx.id).localeCompare(String(b.tx.id));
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

    const totalKasMasuk = sortedEntries.reduce(
      (sum, e) => sum + Number(e.tx.kas_masuk || 0),
      0
    );
    const groupDateYmd = first.groupDateYmd;
    const displayTanggal = groupDateYmd
      ? formatYmdToLocaleId(groupDateYmd)
      : first.tx.tanggal;

    const consolidatedRow: T = {
      ...first.tx,
      id: `topup-group-${first.tx.id}`,
      tanggal: displayTanggal,
      transaction_date: groupDateYmd || first.tx.transaction_date || null,
      deskripsi: consolidatedDescription,
      kategori: 'pelunasan_topup',
      kas_masuk: totalKasMasuk,
      kas_keluar: 0,
      saldo_berjalan: 0,
      isTopupGroup: true,
      topupOldLoanNumber: oldLoanNumber,
      topupNewLoanNumber: newLoanNumber || undefined,
      subRows: sortedEntries.map((e) => e.tx),
    };

    result.push(consolidatedRow);
  }

  return result;
}
