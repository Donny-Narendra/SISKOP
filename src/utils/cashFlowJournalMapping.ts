import { isPosCashSaleCategory } from './posCashFlowFormat';

export type JournalSide = 'DEBET' | 'KREDIT';

export interface CashFlowJournalCounterpartInput {
  type?: 'in' | 'out';
  direction?: 'in' | 'out';
  kas_masuk?: number;
  kas_keluar?: number;
  category?: string | null;
  kategori?: string | null;
  categoryLabel?: string | null;
  description?: string | null;
  deskripsi?: string | null;
  isOpeningRow?: boolean;
}

export interface CashFlowJournalCounterpartInfo {
  type: 'in' | 'out';
  kasSide: JournalSide;
  kasPositionLabel: string;
  counterpartAccount: string;
  counterpartSide: JournalSide;
  amount: number;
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

/**
 * Resolves the double-entry General Journal counterpart account and side
 * for a cash flow mutation based on cash direction, category, and description.
 */
export function resolveCounterpartAccount(params: {
  type: 'in' | 'out';
  category?: string | null;
  categoryLabel?: string | null;
  description?: string | null;
}): { counterpartAccount: string; counterpartSide: JournalSide } {
  const cat = String(params.category || '').trim().toLowerCase();
  const catLabel = String(params.categoryLabel || params.category || 'Lainnya').trim() || 'Lainnya';
  const desc = String(params.description || '').trim().toLowerCase();

  if (params.type === 'in') {
    if (
      IN_SAVINGS_CATEGORIES.has(cat) ||
      IN_SAVINGS_DESC_KEYWORDS.some((kw) => desc.includes(kw))
    ) {
      return {
        counterpartAccount: 'Kewajiban Simpanan Anggota (Hutang Bertambah)',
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
        counterpartSide: 'KREDIT',
      };
    }

    if (
      IN_LOAN_CATEGORIES.has(cat) ||
      IN_LOAN_DESC_KEYWORDS.some((kw) => desc.includes(kw))
    ) {
      return {
        counterpartAccount: 'Piutang Pinjaman Anggota (Berkurang)',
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
        counterpartSide: 'KREDIT',
      };
    }

    if (cat === 'pengembalian_modal_kasir' || desc.includes('pengembalian modal kasir')) {
      return {
        counterpartAccount: 'Kas Kecil / Laci Kasir (Berkurang)',
        counterpartSide: 'KREDIT',
      };
    }

    if (cat === 'selisih_lebih_kasir' || desc.includes('selisih lebih kasir')) {
      return {
        counterpartAccount: 'Pendapatan Selisih Kasir (Bertambah)',
        counterpartSide: 'KREDIT',
      };
    }

    return {
      counterpartAccount: `Akun Lawan ${catLabel} (Kredit)`,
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
      counterpartSide: 'DEBET',
    };
  }

  if (
    OUT_OPEX_OR_STOCK_CATEGORIES.has(cat) ||
    OUT_OPEX_OR_STOCK_KEYWORDS.some((kw) => desc.includes(kw))
  ) {
    return {
      counterpartAccount: 'Persediaan Barang / Beban Operasional (Bertambah)',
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
      counterpartSide: 'DEBET',
    };
  }

  return {
    counterpartAccount: `Akun Lawan ${catLabel} (Debet)`,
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

  const { counterpartAccount, counterpartSide } = resolveCounterpartAccount({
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
    counterpartSide,
    amount,
  };
}
