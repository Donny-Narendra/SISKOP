import { isPosCashSaleCategory } from './posCashFlowFormat';
import type { ReceiptPayload } from '../services/setoranService';

export type JournalSide = 'DEBET' | 'KREDIT';

export interface CashFlowJournalCounterpartInput {
  type?: 'in' | 'out';
  direction?: 'in' | 'out';
  kas_masuk?: number;
  kas_keluar?: number;
  amount?: number;
  category?: string | null;
  kategori?: string | null;
  categoryLabel?: string | null;
  description?: string | null;
  deskripsi?: string | null;
  isOpeningRow?: boolean;
  topupOldLoanNumber?: string | null;
  topupNewLoanNumber?: string | null;
}

export interface CashFlowJournalCounterpartInfo {
  type: 'in' | 'out';
  kasSide: JournalSide;
  kasPositionLabel: string;
  counterpartAccount: string;
  counterpartAccountKey: string;
  counterpartAccountLabel: string;
  counterpartNote?: string;
  counterpartSide: JournalSide;
  amount: number;
}

export interface JournalLineItem {
  accountName: string;
  side: JournalSide;
  debit: number;
  credit: number;
  note?: string;
}

export interface DoubleEntryVoucher {
  title?: string;
  lines: JournalLineItem[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
}

export interface BuildLoanVoucherJournalParams {
  kind: 'disbursement' | 'installment' | 'topup_compensation';
  amount: number;
  principalAmount?: number;
  costPrice?: number;
  loanNumber?: string | null;
  oldLoanNumber?: string | null;
  newLoanNumber?: string | null;
  settledOldLoanAmount?: number;
  netCashDisbursed?: number;
  isGoodsFinancing?: boolean;
  description?: string | null;
  isTopupCompensation?: boolean;
}

const IN_SAVINGS_CATEGORIES = new Set([
  'setoran_simpanan',
  'setoran simpanan',
  'setoran_anggota',
  'simpanan',
  'savings',
  'simpanan_wajib',
  'pokok',
]);

const IN_SAVINGS_DESC_KEYWORDS = [
  'setoran simpanan',
  'simpanan wajib',
  'simpanan pokok',
  'simpanan lebaran',
  'simpanan belanja',
];

const IN_LOAN_CATEGORIES = new Set([
  'angsuran_pinjaman',
  'angsuran pinjaman',
  'pelunasan_topup',
  'pelunasan top-up',
]);

const IN_LOAN_DESC_KEYWORDS = [
  'angsuran pinjaman',
  'pelunasan top-up',
  'pelunasan pinjaman',
];

const IN_POS_CATEGORIES = new Set([
  'penjualan_tunai',
  'penjualan_pos',
  'penjualan pos',
  'penjualan_kasir_tunai',
]);

const OUT_FINANCING_OR_LOAN_CATEGORIES = new Set([
  'pembiayaan_barang',
  'pembiayaan barang',
  'pencairan_pinjaman',
  'pencairan pinjaman',
  'loan',
]);

const OUT_SAVINGS_CATEGORIES = new Set([
  'penarikan_simpanan',
  'penarikan simpanan',
  'kliring_anggota_keluar',
  'kliring anggota keluar',
]);

const OUT_OPEX_OR_STOCK_CATEGORIES = new Set([
  'restock_supplier',
  'pembelian_barang',
  'beban_operasional',
  'selisih_kurang_kasir',
]);

const OUT_OPEX_OR_STOCK_KEYWORDS = [
  'pembelian',
  'restock',
  'beban operasional',
  'biaya operasional',
];

function createJournalLine(
  accountName: string,
  side: JournalSide,
  rawAmount: number,
  note?: string
): JournalLineItem {
  const amount = Math.max(0, Math.round(Number(rawAmount) || 0));
  return {
    accountName,
    side,
    debit: side === 'DEBET' ? amount : 0,
    credit: side === 'KREDIT' ? amount : 0,
    ...(note ? { note } : {}),
  };
}

function finalizeVoucher(lines: JournalLineItem[], title?: string): DoubleEntryVoucher {
  const totalDebit = lines.reduce((sum, line) => sum + line.debit, 0);
  const totalCredit = lines.reduce((sum, line) => sum + line.credit, 0);
  return {
    ...(title ? { title } : {}),
    lines,
    totalDebit,
    totalCredit,
    isBalanced: lines.length > 0 && totalDebit > 0 && totalDebit === totalCredit,
  };
}

function parseRupiahDigits(raw?: string | null): number {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return 0;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function extractContractCodes(text: string): string[] {
  if (!text) return [];
  const matches =
    text.match(/\b((?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}|SALDO-AWAL-[^\s—|,)\]"']+)/gi) || [];
  return Array.from(new Set(matches.map((m) => m.trim())));
}

export function extractTopupCompensationLoanNumbers(
  description?: string | null,
  fallbackOldLoanNumber?: string | null,
  fallbackNewLoanNumber?: string | null
): {
  isCompensation: boolean;
  oldLoanNumber: string | null;
  newLoanNumber: string | null;
} {
  const desc = String(description || '').trim();
  const hasPotongHutangTerbaru = /Potong\s+Hutang\s+Terbaru/i.test(desc);
  const hasKompensasiTopup = /Kompensasi\s+Top[-\s]?Up/i.test(desc);
  const hasLunasKompensasi = /LUNAS\s+KOMPENSASI/i.test(desc);
  const hasPelunasanTopupLabel = /^Pelunasan\s+Top-Up\s+Pinjaman/i.test(desc);
  const kwTopupMatch = desc.match(/\[?KW-TOPUP\/([^/\]]+)\/B(\d+)\]?/i);

  const isCompensation =
    hasPotongHutangTerbaru ||
    hasKompensasiTopup ||
    hasLunasKompensasi ||
    hasPelunasanTopupLabel ||
    Boolean(kwTopupMatch);

  let oldLoanNumber = String(fallbackOldLoanNumber || '').trim();
  if (!oldLoanNumber) {
    const parenLoanMatch = desc.match(
      /\(((?:SALDO-AWAL-[^)]+|(?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}))\)/i
    );
    if (parenLoanMatch?.[1]) {
      oldLoanNumber = parenLoanMatch[1].trim();
    } else if (kwTopupMatch?.[1]) {
      oldLoanNumber = kwTopupMatch[1].trim();
    }
  }

  let newLoanNumber = String(fallbackNewLoanNumber || '').trim();
  if (!newLoanNumber) {
    const potongNewMatch = desc.match(/Potong\s+Hutang\s+Terbaru\s+([A-Z0-9-]+)/i);
    const compNewMatch = desc.match(/\[Kompensasi\s+Top-Up\s+([A-Z0-9-]+)\]/i);
    const lunasNewMatch = desc.match(/dari\s+pencairan\s+pinjaman\s+baru\s+([A-Z0-9-]+)/i);
    if (potongNewMatch?.[1]) {
      newLoanNumber = potongNewMatch[1].trim();
    } else if (compNewMatch?.[1]) {
      newLoanNumber = compNewMatch[1].trim();
    } else if (lunasNewMatch?.[1]) {
      newLoanNumber = lunasNewMatch[1].trim();
    }
  }

  if (!oldLoanNumber && desc) {
    const codes = extractContractCodes(desc);
    const candidate = codes.find(
      (c) => !newLoanNumber || c.toUpperCase() !== newLoanNumber.toUpperCase()
    );
    if (candidate) {
      oldLoanNumber = candidate;
    }
  }

  if (
    oldLoanNumber &&
    newLoanNumber &&
    oldLoanNumber.toUpperCase() === newLoanNumber.toUpperCase()
  ) {
    newLoanNumber = '';
  }

  return {
    isCompensation,
    oldLoanNumber: oldLoanNumber || null,
    newLoanNumber: newLoanNumber || null,
  };
}

export function extractTopupDisbursementDetails(
  description?: string | null,
  fallbackNewLoanNumber?: string | null,
  fallbackOldLoanNumber?: string | null
): {
  settledOldLoanAmount: number;
  oldLoanNumber: string | null;
  newLoanNumber: string | null;
} {
  const desc = String(description || '').trim();
  let settledOldLoanAmount = 0;
  let oldLoanNumber = String(fallbackOldLoanNumber || '').trim();

  const potongPelunasanMatch = desc.match(
    /Potong\s+Pelunasan\s+(.+?)\s+Rp\s*([\d.,]+)/i
  );
  if (potongPelunasanMatch) {
    if (!oldLoanNumber && potongPelunasanMatch[1]) {
      oldLoanNumber = potongPelunasanMatch[1].trim();
    }
    settledOldLoanAmount = parseRupiahDigits(potongPelunasanMatch[2]);
  }

  if (settledOldLoanAmount <= 0) {
    const dipotongNotesMatch = desc.match(
      /dipotong\s+pelunasan\s+([A-Z0-9-]+(?:\s*,\s*[A-Z0-9-]+)*)\s+sebesar\s+Rp\s*([\d.,]+)/i
    );
    if (dipotongNotesMatch) {
      if (!oldLoanNumber && dipotongNotesMatch[1]) {
        oldLoanNumber = dipotongNotesMatch[1].trim();
      }
      settledOldLoanAmount = parseRupiahDigits(dipotongNotesMatch[2]);
    }
  }

  if (settledOldLoanAmount <= 0) {
    const potongTopupMatch = desc.match(/Potong\s+Top-?Up\s*:?\s*Rp\s*([\d.,]+)/i);
    if (potongTopupMatch?.[1]) {
      settledOldLoanAmount = parseRupiahDigits(potongTopupMatch[1]);
    }
  }

  let newLoanNumber = String(fallbackNewLoanNumber || '').trim();
  if (!newLoanNumber && desc) {
    const bracketMatch = desc.match(
      /\[((?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}|SALDO-AWAL-[^\]]+)\]/i
    );
    if (bracketMatch?.[1]) {
      newLoanNumber = bracketMatch[1].trim();
    } else {
      const codes = extractContractCodes(desc);
      const oldUpperSet = new Set(
        oldLoanNumber
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      );
      const candidate = codes.find((c) => !oldUpperSet.has(c.toUpperCase()));
      if (candidate) {
        newLoanNumber = candidate;
      }
    }
  }

  return {
    settledOldLoanAmount,
    oldLoanNumber: oldLoanNumber || null,
    newLoanNumber: newLoanNumber || null,
  };
}

/**
 * Resolves the double-entry General Journal counterpart account and side
 * for a cash flow mutation based on cash direction, category, and description.
 */
export function resolveCounterpartAccount(params: {
  type: 'in' | 'out';
  category?: string | null;
  categoryLabel?: string | null;
  description?: string | null;
}): {
  counterpartAccount: string;
  counterpartAccountKey: string;
  counterpartAccountLabel: string;
  counterpartNote?: string;
  counterpartSide: JournalSide;
} {
  const cat = String(params.category || '').trim().toLowerCase();
  const catLabel = String(params.categoryLabel || params.category || 'Lainnya').trim() || 'Lainnya';
  const desc = String(params.description || '').trim().toLowerCase();
  const fallbackKey = `LAINNYA_${
    catLabel
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'UMUM'
  }`;

  if (params.type === 'in') {
    if (
      IN_SAVINGS_CATEGORIES.has(cat) ||
      IN_SAVINGS_DESC_KEYWORDS.some((kw) => desc.includes(kw))
    ) {
      return {
        counterpartAccount: 'Kewajiban Simpanan Anggota (Hutang Bertambah)',
        counterpartAccountKey: 'KEWAJIBAN_SIMPANAN',
        counterpartAccountLabel: 'Kewajiban Simpanan Anggota',
        counterpartNote: 'Hutang Bertambah',
        counterpartSide: 'KREDIT',
      };
    }

    if (
      cat === 'pelunasan_gagal_debet' ||
      cat === 'pelunasan gagal debet' ||
      (desc.includes('pelunasan') && desc.includes('gagal debet'))
    ) {
      return {
        counterpartAccount: 'Piutang Talangan Gagal Debet (Berkurang)',
        counterpartAccountKey: 'PIUTANG_TALANGAN',
        counterpartAccountLabel: 'Piutang Talangan Gagal Debet',
        counterpartNote: 'Berkurang',
        counterpartSide: 'KREDIT',
      };
    }

    if (
      IN_LOAN_CATEGORIES.has(cat) ||
      IN_LOAN_DESC_KEYWORDS.some((kw) => desc.includes(kw))
    ) {
      return {
        counterpartAccount: 'Piutang Pinjaman Anggota (Berkurang)',
        counterpartAccountKey: 'PIUTANG_PINJAMAN',
        counterpartAccountLabel: 'Piutang Pinjaman Anggota',
        counterpartNote: 'Berkurang',
        counterpartSide: 'KREDIT',
      };
    }

    if (
      cat === 'pelunasan_bon_toko' ||
      cat === 'pelunasan bon toko' ||
      desc.includes('bon toko') ||
      desc.includes('pelunasan bon')
    ) {
      return {
        counterpartAccount: 'Piutang Bon Toko Anggota (Berkurang)',
        counterpartAccountKey: 'PIUTANG_BON',
        counterpartAccountLabel: 'Piutang Bon Toko Anggota',
        counterpartNote: 'Berkurang',
        counterpartSide: 'KREDIT',
      };
    }

    if (
      isPosCashSaleCategory(params.category) ||
      IN_POS_CATEGORIES.has(cat) ||
      desc.includes('penjualan tunai') ||
      desc.includes('penjualan pos')
    ) {
      return {
        counterpartAccount: 'Pendapatan Penjualan Retail (Bertambah)',
        counterpartAccountKey: 'PENDAPATAN_RETAIL',
        counterpartAccountLabel: 'Pendapatan Penjualan Retail',
        counterpartNote: 'Bertambah',
        counterpartSide: 'KREDIT',
      };
    }

    if (cat === 'pengembalian_modal_kasir' || desc.includes('pengembalian modal kasir')) {
      return {
        counterpartAccount: 'Kas Kecil / Laci Kasir (Berkurang)',
        counterpartAccountKey: 'KAS_KECIL',
        counterpartAccountLabel: 'Kas Kecil / Laci Kasir',
        counterpartNote: 'Berkurang',
        counterpartSide: 'KREDIT',
      };
    }

    if (cat === 'selisih_lebih_kasir' || desc.includes('selisih lebih kasir')) {
      return {
        counterpartAccount: 'Pendapatan Selisih Kasir (Bertambah)',
        counterpartAccountKey: 'PENDAPATAN_SELISIH_KASIR',
        counterpartAccountLabel: 'Pendapatan Selisih Kasir',
        counterpartNote: 'Bertambah',
        counterpartSide: 'KREDIT',
      };
    }

    return {
      counterpartAccount: `Akun Lawan ${catLabel} (Kredit)`,
      counterpartAccountKey: fallbackKey,
      counterpartAccountLabel: `Akun Lawan ${catLabel}`,
      counterpartNote: 'Kredit',
      counterpartSide: 'KREDIT',
    };
  }

  if (
    cat === 'talangan_gagal_debet' ||
    cat === 'talangan gagal debet' ||
    desc.includes('talangan gagal debet') ||
    desc.includes('dana talangan')
  ) {
    return {
      counterpartAccount: 'Piutang Talangan Gagal Debet (Bertambah)',
      counterpartAccountKey: 'PIUTANG_TALANGAN',
      counterpartAccountLabel: 'Piutang Talangan Gagal Debet',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    };
  }

  if (
    OUT_FINANCING_OR_LOAN_CATEGORIES.has(cat) ||
    desc.includes('pembiayaan barang') ||
    desc.includes('pencairan pinjaman')
  ) {
    return {
      counterpartAccount: 'Piutang Pembiayaan / Pinjaman Anggota (Bertambah)',
      counterpartAccountKey: 'PIUTANG_PINJAMAN',
      counterpartAccountLabel: 'Piutang Pinjaman Anggota',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    };
  }

  if (
    OUT_SAVINGS_CATEGORIES.has(cat) ||
    desc.includes('penarikan simpanan') ||
    desc.includes('kliring anggota keluar')
  ) {
    return {
      counterpartAccount: 'Kewajiban Simpanan Anggota (Hutang Berkurang)',
      counterpartAccountKey: 'KEWAJIBAN_SIMPANAN',
      counterpartAccountLabel: 'Kewajiban Simpanan Anggota',
      counterpartNote: 'Hutang Berkurang',
      counterpartSide: 'DEBET',
    };
  }

  if (
    cat === 'modal_kasir_awal' ||
    desc.includes('modal kas kecil') ||
    desc.includes('modal kasir')
  ) {
    return {
      counterpartAccount: 'Kas Kecil / Laci Kasir (Bertambah)',
      counterpartAccountKey: 'KAS_KECIL',
      counterpartAccountLabel: 'Kas Kecil / Laci Kasir',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    };
  }

  if (
    OUT_OPEX_OR_STOCK_CATEGORIES.has(cat) ||
    OUT_OPEX_OR_STOCK_KEYWORDS.some((kw) => desc.includes(kw))
  ) {
    return {
      counterpartAccount: 'Persediaan Barang / Beban Operasional (Bertambah)',
      counterpartAccountKey: 'PERSEDIAAN_BEBAN',
      counterpartAccountLabel: 'Persediaan Barang / Beban Operasional',
      counterpartNote: 'Bertambah',
      counterpartSide: 'DEBET',
    };
  }

  if (
    cat === 'pembagian_shu_rat' ||
    cat === 'pembagian shu (rat)' ||
    desc.includes('pembagian shu')
  ) {
    return {
      counterpartAccount: 'Kewajiban Pembagian SHU / Ekuitas (Berkurang)',
      counterpartAccountKey: 'KEWAJIBAN_SHU',
      counterpartAccountLabel: 'Kewajiban Pembagian SHU / Ekuitas',
      counterpartNote: 'Berkurang',
      counterpartSide: 'DEBET',
    };
  }

  return {
    counterpartAccount: `Akun Lawan ${catLabel} (Debet)`,
    counterpartAccountKey: fallbackKey,
    counterpartAccountLabel: `Akun Lawan ${catLabel}`,
    counterpartNote: 'Debet',
    counterpartSide: 'DEBET',
  };
}

/**
 * Returns double-entry counterpart metadata for a cash flow row, or null for
 * opening balance rows and zero-amount rows.
 */
export function getJournalCounterpartInfo(
  row: CashFlowJournalCounterpartInput
): CashFlowJournalCounterpartInfo | null {
  if (row.isOpeningRow) {
    return null;
  }

  const kasMasuk = Number(row.kas_masuk ?? 0);
  const kasKeluar = Number(row.kas_keluar ?? 0);
  if (kasMasuk <= 0 && kasKeluar <= 0) {
    return null;
  }

  const type: 'in' | 'out' =
    kasMasuk > 0 ? 'in' : kasKeluar > 0 ? 'out' : (row.type ?? row.direction ?? 'in');
  const amount = type === 'in' ? kasMasuk : kasKeluar;

  const {
    counterpartAccount,
    counterpartAccountKey,
    counterpartAccountLabel,
    counterpartNote,
    counterpartSide,
  } = resolveCounterpartAccount({
    type,
    category: row.category ?? row.kategori,
    categoryLabel: row.categoryLabel,
    description: row.description ?? row.deskripsi,
  });

  return {
    type,
    kasSide: type === 'in' ? 'DEBET' : 'KREDIT',
    kasPositionLabel: type === 'in' ? 'Debet: Kas Brankas' : 'Kredit: Kas Brankas',
    counterpartAccount,
    counterpartAccountKey,
    counterpartAccountLabel,
    counterpartNote,
    counterpartSide,
    amount,
  };
}

/**
 * Builds a balanced multi-line Double-Entry General Journal voucher for loan
 * disbursements (regular or top-up deduction), top-up compensation settlements,
 * and regular loan installments.
 */
export function buildLoanVoucherJournal(
  params: BuildLoanVoucherJournalParams
): DoubleEntryVoucher {
  const settledOld = Math.max(0, Math.round(Number(params.settledOldLoanAmount ?? 0)));

  if (params.kind === 'topup_compensation' || params.isTopupCompensation === true) {
    const nominal = Math.max(0, Math.round(Number(params.amount || 0)));
    if (nominal <= 0) {
      return finalizeVoucher([], 'Jurnal Kompensasi Pelunasan Top-Up');
    }

    const newLoanNo = String(params.newLoanNumber || '').trim();
    const oldLoanNo = String(params.oldLoanNumber || params.loanNumber || '').trim();

    const debitAccount = newLoanNo
      ? `Piutang Pinjaman Baru (${newLoanNo})`
      : 'Potongan Pencairan Pinjaman Baru';
    const creditAccount = oldLoanNo
      ? `Piutang Pinjaman Lama (${oldLoanNo}) — Lunas Kompensasi`
      : 'Piutang Pinjaman Anggota (Berkurang)';

    return finalizeVoucher(
      [
        createJournalLine(debitAccount, 'DEBET', nominal),
        createJournalLine(creditAccount, 'KREDIT', nominal),
      ],
      'Jurnal Kompensasi Pelunasan Top-Up'
    );
  }

  if (params.kind === 'disbursement') {
    if (settledOld > 0) {
      const baseGross =
        params.principalAmount !== undefined && params.principalAmount !== null
          ? Number(params.principalAmount)
          : Number(params.amount || 0);
      const netCash =
        params.netCashDisbursed !== undefined && params.netCashDisbursed !== null
          ? Math.max(0, Math.round(Number(params.netCashDisbursed)))
          : Math.max(0, Math.round(baseGross - settledOld));
      // Keep Debet === Kredit even when caller passes net disbursement as `amount` without `principalAmount`
      const totalNewLoan = settledOld + netCash;

      const newLoanNo = String(params.newLoanNumber || params.loanNumber || '').trim();
      const oldLoanNo = String(params.oldLoanNumber || '').trim();

      const debitAccount = newLoanNo
        ? `Piutang Pinjaman Baru (${newLoanNo})`
        : 'Piutang Pembiayaan / Pinjaman Anggota (Bertambah)';
      const creditOldLoanAccount = oldLoanNo
        ? `Piutang Pinjaman Lama (${oldLoanNo})`
        : 'Piutang Pinjaman Lama — Lunas Kompensasi';

      const lines: JournalLineItem[] = [
        createJournalLine(debitAccount, 'DEBET', totalNewLoan),
        createJournalLine(creditOldLoanAccount, 'KREDIT', settledOld),
      ];
      if (netCash > 0) {
        lines.push(createJournalLine('Kas Brankas (Pencairan Bersih)', 'KREDIT', netCash));
      }

      return finalizeVoucher(lines, 'Jurnal Pencairan Pinjaman Top-Up');
    }

    const baseCostOrAmount =
      params.costPrice !== undefined && params.costPrice !== null && Number(params.costPrice) > 0
        ? Number(params.costPrice)
        : Number(params.amount || 0);
    const nominal = Math.max(0, Math.round(baseCostOrAmount));
    if (nominal <= 0) {
      return finalizeVoucher([], 'Jurnal Pencairan Pinjaman');
    }

    return finalizeVoucher(
      [
        createJournalLine('Piutang Pembiayaan / Pinjaman Anggota (Bertambah)', 'DEBET', nominal),
        createJournalLine('Kas Brankas', 'KREDIT', nominal),
      ],
      params.isGoodsFinancing
        ? 'Jurnal Pencairan Pembiayaan Barang'
        : 'Jurnal Pencairan Pinjaman'
    );
  }

  // Regular loan installment
  const nominal = Math.max(0, Math.round(Number(params.amount || 0)));
  if (nominal <= 0) {
    return finalizeVoucher([], 'Jurnal Angsuran Pinjaman');
  }

  return finalizeVoucher(
    [
      createJournalLine('Kas Brankas', 'DEBET', nominal),
      createJournalLine('Piutang Pinjaman Anggota (Berkurang)', 'KREDIT', nominal),
    ],
    'Jurnal Angsuran Pinjaman'
  );
}

/**
 * Resolves a balanced Double-Entry General Journal voucher for any cash_flow row,
 * returning null for opening balance rows or non-positive amounts.
 */
export function resolveDoubleEntryJournal(
  row: CashFlowJournalCounterpartInput
): DoubleEntryVoucher | null {
  if (row.isOpeningRow) {
    return null;
  }

  const kasMasuk = Number(row.kas_masuk ?? 0);
  const kasKeluar = Number(row.kas_keluar ?? 0);
  const rawAmount = Number(row.amount ?? 0);
  const hasDirectionalAmounts = kasMasuk > 0 || kasKeluar > 0;

  const type: 'in' | 'out' =
    kasMasuk > 0
      ? 'in'
      : kasKeluar > 0
        ? 'out'
        : (row.type ?? row.direction ?? 'in');

  const amount = Math.round(
    hasDirectionalAmounts ? (type === 'in' ? kasMasuk : kasKeluar) : rawAmount
  );
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }

  const category = row.category ?? row.kategori;
  const cat = String(category || '').trim().toLowerCase();
  const desc = String(row.description ?? row.deskripsi ?? '').trim();
  const descLower = desc.toLowerCase();

  if (type === 'in') {
    const compInfo = extractTopupCompensationLoanNumbers(
      desc,
      row.topupOldLoanNumber,
      row.topupNewLoanNumber
    );
    const isTopupCategory = cat === 'pelunasan_topup' || cat === 'pelunasan top-up';

    if (isTopupCategory || compInfo.isCompensation) {
      return buildLoanVoucherJournal({
        kind: 'topup_compensation',
        amount,
        oldLoanNumber: compInfo.oldLoanNumber,
        newLoanNumber: compInfo.newLoanNumber,
        description: desc,
        isTopupCompensation: true,
      });
    }
  } else {
    const isOutLoan =
      OUT_FINANCING_OR_LOAN_CATEGORIES.has(cat) ||
      descLower.includes('pembiayaan barang') ||
      descLower.includes('pencairan pinjaman');

    if (isOutLoan) {
      const disbInfo = extractTopupDisbursementDetails(
        desc,
        row.topupNewLoanNumber,
        row.topupOldLoanNumber
      );
      if (disbInfo.settledOldLoanAmount > 0) {
        return buildLoanVoucherJournal({
          kind: 'disbursement',
          amount,
          netCashDisbursed: amount,
          settledOldLoanAmount: disbInfo.settledOldLoanAmount,
          newLoanNumber: disbInfo.newLoanNumber,
          oldLoanNumber: disbInfo.oldLoanNumber,
          isGoodsFinancing: cat.includes('barang') || descLower.includes('pembiayaan barang'),
          description: desc,
        });
      }

      return buildLoanVoucherJournal({
        kind: 'disbursement',
        amount,
        loanNumber: disbInfo.newLoanNumber,
        isGoodsFinancing: cat.includes('barang') || descLower.includes('pembiayaan barang'),
        description: desc,
      });
    }
  }

  const { counterpartAccount, counterpartSide } = resolveCounterpartAccount({
    type,
    category,
    categoryLabel: row.categoryLabel,
    description: desc,
  });

  if (type === 'in') {
    return finalizeVoucher([
      createJournalLine('Kas Brankas', 'DEBET', amount),
      createJournalLine(counterpartAccount, counterpartSide, amount),
    ]);
  }

  return finalizeVoucher([
    createJournalLine(counterpartAccount, counterpartSide, amount),
    createJournalLine('Kas Brankas', 'KREDIT', amount),
  ]);
}

/**
 * Alias for resolveDoubleEntryJournal to build a DoubleEntryVoucher from a cash_flow row.
 */
export function buildCashFlowJournalEntry(
  row: CashFlowJournalCounterpartInput
): DoubleEntryVoucher | null {
  return resolveDoubleEntryJournal(row);
}

/**
 * Builds a balanced Double-Entry General Journal voucher for a member Setoran receipt
 * (`KS...`), grouping savings/pokok items and loan installment items cleanly.
 */
export function buildReceiptVoucherJournal(
  receipt: Pick<ReceiptPayload, 'totalPaid' | 'paymentMethodLabel' | 'lines'>
): DoubleEntryVoucher {
  const lines = Array.isArray(receipt.lines) ? receipt.lines : [];
  let savingsTotal = 0;
  let loanTotal = 0;
  const savingsLabels: string[] = [];
  const loanLabels: string[] = [];

  for (const line of lines) {
    const lineAmount = Math.max(0, Math.round(Number(line.amount || 0)));
    if (lineAmount <= 0) continue;

    const itemLabel = String(line.itemName || line.code || '').trim();
    if (line.category === 'savings' || line.category === 'pokok') {
      savingsTotal += lineAmount;
      if (itemLabel && !savingsLabels.includes(itemLabel)) {
        savingsLabels.push(itemLabel);
      }
    } else if (line.category === 'loan') {
      loanTotal += lineAmount;
      if (itemLabel && !loanLabels.includes(itemLabel)) {
        loanLabels.push(itemLabel);
      }
    }
  }

  const allocatedCreditTotal = savingsTotal + loanTotal;
  const paymentNote = receipt.paymentMethodLabel
    ? `Via ${receipt.paymentMethodLabel}`
    : undefined;

  if (allocatedCreditTotal <= 0) {
    const fallbackTotal = Math.max(0, Math.round(Number(receipt.totalPaid || 0)));
    if (fallbackTotal <= 0) {
      return finalizeVoucher([], 'Jurnal Penerimaan Setoran');
    }

    return finalizeVoucher(
      [
        createJournalLine('Kas Brankas', 'DEBET', fallbackTotal, paymentNote),
        createJournalLine(
          'Kewajiban Simpanan Anggota (Hutang Bertambah)',
          'KREDIT',
          fallbackTotal,
          'Setoran Kwitansi Anggota'
        ),
      ],
      'Jurnal Penerimaan Setoran'
    );
  }

  const journalLines: JournalLineItem[] = [
    createJournalLine('Kas Brankas', 'DEBET', allocatedCreditTotal, paymentNote),
  ];

  if (savingsTotal > 0) {
    journalLines.push(
      createJournalLine(
        'Kewajiban Simpanan Anggota (Hutang Bertambah)',
        'KREDIT',
        savingsTotal,
        savingsLabels.length > 0 ? savingsLabels.join(', ') : undefined
      )
    );
  }

  if (loanTotal > 0) {
    journalLines.push(
      createJournalLine(
        'Piutang Pinjaman Anggota (Berkurang)',
        'KREDIT',
        loanTotal,
        loanLabels.length > 0 ? loanLabels.join(', ') : undefined
      )
    );
  }

  return finalizeVoucher(journalLines, 'Jurnal Penerimaan Setoran');
}
