import React, { useState, useEffect, useMemo, useRef } from 'react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import {
  ShoppingBag,
  Receipt,
  FileSpreadsheet,
  Printer,
  RotateCw,
  Search,
  Filter,
  ArrowDownLeft,
  ShoppingCart,
  Users,
  Coins,
  X,
  Eye,
  Loader2,
  Calendar,
  AlertCircle
} from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { useFeedback } from '../../context/FeedbackContext';
import {
  getShoppingSavingsLedgerBundle,
  getSaleDetailByInvoice,
  exportShoppingLedgerToExcel,
  ShoppingSavingsSummary,
  ShoppingLedgerItem,
  SaleDetail
} from '../../services/shoppingSavingsLedgerService';
import { getSyncedMembers } from '../../services/memberService';

interface MemberOption {
  id: string;
  nama: string;
  nrp: string;
}

const getInitialMonthRange = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);

  const formatYMD = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  return {
    startDate: formatYMD(firstDay),
    endDate: formatYMD(lastDay)
  };
};

export default function BukuBesarBelanja() {
  const { showToast } = useFeedback();

  // Summary State
  const [summary, setSummary] = useState<ShoppingSavingsSummary>({
    totalDeposit: 0,
    totalWithdrawal: 0,
    currentBalance: 0,
    activeMemberCount: 0,
    totalTransactions: 0
  });

  // Master Data & Filter States (Default: hanya belanja kasir POS (-) pada batasan bulan ini)
  const defaultMonthRange = getInitialMonthRange();
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>('all');
  const [startDate, setStartDate] = useState<string>(defaultMonthRange.startDate);
  const [endDate, setEndDate] = useState<string>(defaultMonthRange.endDate);
  const [transactionType, setTransactionType] = useState<'all' | 'deposit' | 'withdrawal'>('withdrawal');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Ledger Items & Loading States
  const [ledgerItems, setLedgerItems] = useState<ShoppingLedgerItem[]>([]);
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isExporting, setIsExporting] = useState<boolean>(false);

  // Pagination State
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  // Modal Detail Struk POS State
  const [selectedSaleDetail, setSelectedSaleDetail] = useState<SaleDetail | null>(null);
  const [isLoadingSaleDetail, setIsLoadingSaleDetail] = useState<boolean>(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState<boolean>(false);

  // Ref untuk Cetak
  const printAreaRef = useRef<HTMLDivElement>(null);

  // Load members on mount
  useEffect(() => {
    fetchMembers();
  }, []);

  // Fetch ledger data whenever server-scoped filters change (transactionType & searchQuery berjalan 100% di memori)
  useEffect(() => {
    loadLedgerData(false);
  }, [selectedMemberId, startDate, endDate]);

  const fetchMembers = async () => {
    try {
      const syncedMembers = await getSyncedMembers();

      setMembers(
        (syncedMembers || []).map(m => ({
          id: m.id,
          nama: m.nama || 'Tanpa Nama',
          nrp: m.nrp || '-'
        }))
      );
    } catch (err: any) {
      console.warn('Exception fetchMembers:', err?.message || err);
    }
  };

  const loadLedgerData = async (forceRefresh = false) => {
    setIsLoading(true);
    try {
      const bundle = await getShoppingSavingsLedgerBundle(
        {
          memberId: selectedMemberId !== 'all' ? selectedMemberId : undefined,
          startDate: startDate ? startDate : undefined,
          endDate: endDate ? endDate : undefined
        },
        { forceRefresh }
      );

      setSummary(bundle.summary);
      setLedgerItems(bundle.items);
      setOpeningBalance(bundle.openingBalance);
      setCurrentPage(1);
    } catch (err: any) {
      console.error('Gagal memuat buku besar belanja:', err);
      showToast('Gagal memuat buku besar simpanan belanja', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  // Client-side transactionType & text search filtering (0 D1 reads)
  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return ledgerItems.filter(item => {
      if (transactionType !== 'all' && item.transaction_type !== transactionType) {
        return false;
      }
      if (!q) return true;
      return (
        item.member_name.toLowerCase().includes(q) ||
        item.member_nrp.toLowerCase().includes(q) ||
        item.reference_no.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.cashier_name && item.cashier_name.toLowerCase().includes(q))
      );
    });
  }, [ledgerItems, transactionType, searchQuery]);

  // Reset to page 1 when local filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, transactionType]);

  // Pagination calculation
  const totalItems = filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const startIndex = (safeCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalItems);
  const paginatedItems = useMemo(() => {
    return filteredItems.slice(startIndex, endIndex);
  }, [filteredItems, startIndex, endIndex]);

  // Aggregate totals for visible filtered items
  const aggregatedTotals = useMemo(() => {
    let totalMasuk = 0;
    let totalKeluar = 0;
    filteredItems.forEach(item => {
      totalMasuk += item.debit;
      totalKeluar += item.credit;
    });
    return {
      totalMasuk,
      totalKeluar,
      netChange: totalMasuk - totalKeluar
    };
  }, [filteredItems]);

  // Handle Export Excel
  const handleExportExcel = async () => {
    if (filteredItems.length === 0) {
      showToast('Tidak ada data mutasi untuk diekspor', 'warning');
      return;
    }

    setIsExporting(true);
    try {
      const selectedMember = members.find(m => m.id === selectedMemberId);
      const memberName = selectedMember
        ? `${selectedMember.nama} (${selectedMember.nrp})`
        : 'Semua Anggota';

      let txLabel = 'Semua Mutasi';
      if (transactionType === 'deposit') txLabel = 'Hanya Setoran Masuk';
      if (transactionType === 'withdrawal') txLabel = 'Hanya Belanja POS';

      await exportShoppingLedgerToExcel(filteredItems, {
        memberName,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        transactionTypeLabel: txLabel
      });

      showToast('Buku besar belanja berhasil diekspor ke Excel', 'success');
    } catch (err: any) {
      console.error('Gagal ekspor Excel:', err);
      showToast('Terjadi kesalahan saat mengekspor ke Excel', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  // Handle Print Rekening Koran
  const handlePrint = () => {
    window.print();
  };

  // Handle click on POS Receipt
  const handleOpenReceipt = async (invoiceNo: string) => {
    setIsReceiptModalOpen(true);
    setIsLoadingSaleDetail(true);
    setSelectedSaleDetail(null);
    try {
      const detail = await getSaleDetailByInvoice(invoiceNo);
      if (detail) {
        setSelectedSaleDetail(detail);
      } else {
        showToast('Data rincian struk tidak ditemukan', 'warning');
      }
    } catch (err: any) {
      console.error('Error fetching sale detail:', err);
      showToast('Gagal memuat rincian struk POS', 'error');
    } finally {
      setIsLoadingSaleDetail(false);
    }
  };

  // Quick Date Helpers
  const handleSetToday = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const today = `${y}-${m}-${d}`;
    setStartDate(today);
    setEndDate(today);
  };

  const handleSetThisMonth = () => {
    const range = getInitialMonthRange();
    setStartDate(range.startDate);
    setEndDate(range.endDate);
  };

  const handleResetFilters = () => {
    const range = getInitialMonthRange();
    setSelectedMemberId('all');
    setStartDate(range.startDate);
    setEndDate(range.endDate);
    setTransactionType('withdrawal');
    setSearchQuery('');
  };

  const handleShowAll = () => {
    setSelectedMemberId('all');
    setStartDate('');
    setEndDate('');
    setTransactionType('all');
    setSearchQuery('');
  };

  return (
    <AdminLayout>
      <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto print:p-0 print:m-0">
        {/* ========================================================
            HEADER HALAMAN
        ======================================================== */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-200 pb-5 print:hidden">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-emerald-100 text-emerald-800 rounded-xl shadow-sm">
                <ShoppingBag className="w-6 h-6" />
              </div>
              <div>
                <h1 data-origin-static="true" className="text-2xl font-bold text-black tracking-tight">
                  Buku Besar Simpanan Belanja
                </h1>
                <p data-origin-static="true" className="text-sm text-black">
                  Buku pembantu mutasi saldo simpanan belanja & audit pemakaian belanja kasir retail (POS)
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              data-origin-static="true"
              onClick={() => loadLedgerData(true)}
              disabled={isLoading}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-black bg-white border border-gray-300 rounded-lg shadow-sm hover:bg-gray-50 transition-colors disabled:opacity-60"
              title="Muat ulang data langsung dari server"
            >
              <RotateCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Segarkan</span>
            </button>

            <button
              data-origin-static="true"
              onClick={handlePrint}
              disabled={isLoading || filteredItems.length === 0}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-black bg-white border border-gray-300 rounded-lg shadow-sm hover:bg-gray-50 transition-colors disabled:opacity-60"
            >
              <Printer className="w-4 h-4 text-gray-600" />
              <span>Cetak Rekening Koran</span>
            </button>

            <button
              data-origin-static="true"
              onClick={handleExportExcel}
              disabled={isExporting || isLoading || filteredItems.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 rounded-lg shadow-sm transition-colors disabled:opacity-60"
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4" />
              )}
              <span>Ekspor Excel (.xlsx)</span>
            </button>
          </div>
        </div>

        {/* ========================================================
            PRINT ONLY HEADER (Hanya muncul saat cetak kertas)
        ======================================================== */}
        <div className="hidden print:block mb-6 border-b-2 border-gray-800 pb-4">
          <div className="text-center space-y-1">
            <h2 className="text-2xl font-bold uppercase tracking-wider text-black">
              Koperasi Pegawai Republik Indonesia (KPRI)
            </h2>
            <h3 className="text-lg font-semibold text-gray-800">
              BUKU BESAR PEMBANTU SIMPANAN BELANJA ANGGOTA
            </h3>
            <p className="text-xs text-gray-600">
              Dicetak pada: {new Date().toLocaleString('id-ID')} | Filter Anggota: {selectedMemberId !== 'all' ? members.find(m => m.id === selectedMemberId)?.nama : 'Semua Anggota'}
            </p>
          </div>
        </div>

        {/* ========================================================
            TOP KPI CARDS (Metrik Ringkasan Simpanan Belanja)
        ======================================================== */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 print:hidden">
          {/* Card 1: Total Setoran Terkumpul */}
          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Total Setoran Masuk
              </span>
              <div className="p-2 bg-green-50 text-green-600 rounded-lg">
                <ArrowDownLeft className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="text-2xl font-bold">
                {formatCurrency(summary.totalDeposit)}
              </DataOriginValue>
              <p data-origin-static="true" className="text-xs text-black mt-1">
                Akumulasi seluruh iuran & setoran belanja
              </p>
            </div>
          </div>

          {/* Card 2: Total Belanja di Kasir POS */}
          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Total Belanja Kasir POS
              </span>
              <div className="p-2 bg-blue-50 text-blue-600 rounded-lg">
                <ShoppingCart className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="text-2xl font-bold">
                {formatCurrency(summary.totalWithdrawal)}
              </DataOriginValue>
              <p data-origin-static="true" className="text-xs text-black mt-1">
                Total pemakaian saldo belanja di kasir toko
              </p>
            </div>
          </div>

          {/* Card 3: Sisa Saldo Mengendap */}
          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Sisa Saldo Mengendap
              </span>
              <div className="p-2 bg-emerald-50 text-emerald-600 rounded-lg">
                <Coins className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="text-2xl font-bold">
                {formatCurrency(summary.currentBalance)}
              </DataOriginValue>
              <p data-origin-static="true" className="text-xs text-black mt-1">
                Dana simpanan belanja siap digunakan
              </p>
            </div>
          </div>

          {/* Card 4: Jumlah Anggota Pengguna */}
          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Anggota Pemilik Rekening
              </span>
              <div className="p-2 bg-purple-50 text-purple-600 rounded-lg">
                <Users className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold">
                <DataOriginValue origin="VIRTUAL_COMPUTED">
                  {summary.activeMemberCount}
                </DataOriginValue>{' '}
                <span data-origin-static="true" className="text-sm font-normal text-black">Anggota</span>
              </div>
              <p className="text-xs text-black mt-1">
                <DataOriginValue origin="VIRTUAL_COMPUTED">
                  {summary.totalTransactions}
                </DataOriginValue>{' '}
                <span data-origin-static="true">transaksi mutasi tercatat</span>
              </p>
            </div>
          </div>
        </div>

        {/* ========================================================
            FILTER & SEARCH BAR
        ======================================================== */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 sm:p-5 space-y-4 print:hidden">
          <div data-origin-static="true" className="flex items-center gap-2 text-sm font-semibold text-black">
            <Filter className="w-4 h-4 text-emerald-600" />
            <span>Filter Mutasi Buku Besar</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Filter 1: Pilih Anggota */}
            <div>
              <label data-origin-static="true" className="block text-xs font-medium text-black mb-1">
                Pilih Anggota
              </label>
              <select
                value={selectedMemberId}
                onChange={e => setSelectedMemberId(e.target.value)}
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
              >
                <option value="all">Semua Anggota</option>
                {members.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.nama} ({m.nrp})
                  </option>
                ))}
              </select>
            </div>

            {/* Filter 2: Jenis Mutasi */}
            <div>
              <label data-origin-static="true" className="block text-xs font-medium text-black mb-1">
                Jenis Mutasi
              </label>
              <select
                value={transactionType}
                onChange={e => setTransactionType(e.target.value as any)}
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
              >
                <option value="all">Semua Mutasi (Masuk & Keluar)</option>
                <option value="deposit">Hanya Setoran Masuk (+)</option>
                <option value="withdrawal">Hanya Belanja Kasir POS (-)</option>
              </select>
            </div>

            {/* Filter 3: Tanggal Mulai */}
            <div>
              <label data-origin-static="true" className="block text-xs font-medium text-black mb-1">
                Tanggal Mulai
              </label>
              <div className="relative">
                <input
                  type="date"
                  value={startDate}
                  onChange={e => setStartDate(e.target.value)}
                  className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                />
              </div>
            </div>

            {/* Filter 4: Tanggal Selesai */}
            <div>
              <label data-origin-static="true" className="block text-xs font-medium text-black mb-1">
                Tanggal Selesai
              </label>
              <div className="relative">
                <input
                  type="date"
                  value={endDate}
                  onChange={e => setEndDate(e.target.value)}
                  className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          {/* Quick Date Presets & Text Search */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2 border-t border-gray-100">
            <div className="flex flex-wrap items-center gap-2">
              <span data-origin-static="true" className="text-xs text-black">Rentang Cepat:</span>
              <button
                data-origin-static="true"
                type="button"
                onClick={handleSetToday}
                className="px-2.5 py-1 text-xs font-medium text-black bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
              >
                Hari Ini
              </button>
              <button
                data-origin-static="true"
                type="button"
                onClick={handleSetThisMonth}
                className="px-2.5 py-1 text-xs font-medium text-black bg-emerald-100/70 hover:bg-emerald-200 rounded-md transition-colors font-semibold"
              >
                Bulan Ini
              </button>
              <button
                data-origin-static="true"
                type="button"
                onClick={handleShowAll}
                className="px-2.5 py-1 text-xs font-medium text-black bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
                title="Tampilkan semua transaksi mutasi masuk dan keluar dari seluruh periode"
              >
                Semua Riwayat
              </button>
              {(selectedMemberId !== 'all' || startDate !== defaultMonthRange.startDate || endDate !== defaultMonthRange.endDate || transactionType !== 'withdrawal' || searchQuery) && (
                <button
                  data-origin-static="true"
                  type="button"
                  onClick={handleResetFilters}
                  className="px-2.5 py-1 text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 rounded-md transition-colors ml-1"
                  title="Kembalikan ke filter default: Hanya Belanja Kasir POS (-) Bulan Ini"
                >
                  Reset ke Default
                </button>
              )}
            </div>

            {/* Search Box */}
            <div className="relative sm:w-80">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Cari nama, NRP, no. struk..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ========================================================
            TABEL BUKU BESAR MUTASI
        ======================================================== */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden" ref={printAreaRef}>
          {/* Table Header Info */}
          <div className="px-5 py-4 border-b border-gray-200 bg-gray-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 data-origin-static="true" className="text-base font-semibold text-black">
                Mutasi Simpanan Belanja
              </h2>
              <p data-origin-static="true" className="text-xs text-black">
                Menampilkan {filteredItems.length} baris transaksi mutasi
                {selectedMemberId !== 'all' && (
                  <span className="font-medium text-emerald-700 ml-1">
                    (Anggota: {members.find(m => m.id === selectedMemberId)?.nama})
                  </span>
                )}
              </p>
            </div>

            {/* Subtotal ringkasan baris terfilter */}
            <div className="flex items-center gap-4 text-xs">
              <span className="text-black">
                <span data-origin-static="true">Masuk:</span>{' '}
                <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                  {formatCurrency(aggregatedTotals.totalMasuk)}
                </DataOriginValue>
              </span>
              <span className="text-gray-300">|</span>
              <span className="text-black">
                <span data-origin-static="true">Keluar:</span>{' '}
                <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                  {formatCurrency(aggregatedTotals.totalKeluar)}
                </DataOriginValue>
              </span>
              <span className="text-gray-300">|</span>
              <span className="text-black">
                <span data-origin-static="true">Sisa:</span>{' '}
                <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                  {formatCurrency(filteredItems[filteredItems.length - 1]?.running_balance ?? aggregatedTotals.netChange)}
                </DataOriginValue>
              </span>
            </div>
          </div>

          {/* Table Body */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-gray-600 border-collapse">
              <thead className="bg-gray-100/75 text-black font-semibold text-xs uppercase tracking-wider border-b border-gray-200">
                <tr>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-center w-12 text-black">No</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 whitespace-nowrap text-black">Tanggal & Jam</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-black">Anggota</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-center text-black">Jenis Mutasi</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-black">No. Bukti / Struk</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-black">Kasir / Petugas</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-right text-black">Masuk (+)</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-right text-black">Keluar (-)</th>
                  <th data-origin-static="true" scope="col" className="px-4 py-3 text-right text-black">Saldo Berjalan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {isLoading ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-12 text-center text-gray-500">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <Loader2 className="w-8 h-8 text-emerald-600 animate-spin" />
                        <span className="text-sm font-medium">Memuat mutasi buku besar belanja...</span>
                      </div>
                    </td>
                  </tr>
                ) : filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-12 text-center text-gray-500">
                      <div className="flex flex-col items-center justify-center gap-2 max-w-sm mx-auto">
                        <div className="p-3 bg-gray-100 rounded-full text-gray-400">
                          <AlertCircle className="w-8 h-8" />
                        </div>
                        <span className="text-base font-semibold text-gray-800">
                          Tidak Ada Transaksi Ditemukan
                        </span>
                        <p className="text-xs text-gray-500">
                          Tidak ada mutasi simpanan belanja yang sesuai dengan kriteria filter atau pencarian Anda.
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                          <button
                            onClick={handleShowAll}
                            className="px-3 py-1.5 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
                          >
                            Tampilkan Semua Riwayat
                          </button>
                          {(selectedMemberId !== 'all' || startDate !== defaultMonthRange.startDate || endDate !== defaultMonthRange.endDate || transactionType !== 'withdrawal' || searchQuery) && (
                            <button
                              onClick={handleResetFilters}
                              className="px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors"
                            >
                              Reset ke Default (Bulan Ini)
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : (
                  paginatedItems.map((item, idx) => {
                    const rowNumber = startIndex + idx + 1;
                    const isDeposit = item.transaction_type === 'deposit';

                    return (
                      <DataOriginScope
                        as="tr"
                        key={item.id}
                        source={item}
                        className="hover:bg-gray-50/75 transition-colors text-xs sm:text-sm"
                      >
                        {/* No */}
                        <td className="px-4 py-3.5 text-center text-gray-500 font-medium">
                          {rowNumber}
                        </td>

                        {/* Tanggal & Jam */}
                        <td className="px-4 py-3.5 whitespace-nowrap text-gray-900">
                          <div className="font-medium">
                            {new Date(item.transaction_date).toLocaleDateString('id-ID', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric'
                            })}
                          </div>
                          <div className="text-xs text-gray-500">
                            {new Date(item.transaction_date).toLocaleTimeString('id-ID', {
                              hour: '2-digit',
                              minute: '2-digit'
                            })} WIB
                          </div>
                        </td>

                        {/* Anggota (NRP & Nama) */}
                        <td className="px-4 py-3.5">
                          <div className="font-semibold text-gray-900">
                            {item.member_name}
                          </div>
                          <div className="text-xs text-gray-500">
                            NRP: {item.member_nrp}
                          </div>
                        </td>

                        {/* Jenis Mutasi Badge */}
                        <td className="px-4 py-3.5 text-center whitespace-nowrap">
                          {isDeposit ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-green-50 text-green-700 border border-green-200">
                              <ArrowDownLeft className="w-3 h-3 text-green-600" />
                              Setoran Masuk
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                              <ShoppingCart className="w-3 h-3 text-blue-600" />
                              Belanja Kasir POS
                            </span>
                          )}
                        </td>

                        {/* No. Bukti / Struk Kasir */}
                        <td className="px-4 py-3.5">
                          {item.is_pos_sale ? (
                            <button
                              type="button"
                              onClick={() => handleOpenReceipt(item.reference_no)}
                              className="group inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-emerald-50 text-emerald-800 hover:bg-emerald-100 hover:text-emerald-900 border border-emerald-200 transition-colors text-xs font-medium cursor-pointer"
                              title="Klik untuk melihat rincian barang belanjaan"
                            >
                              <Receipt className="w-3.5 h-3.5 text-emerald-600 group-hover:scale-110 transition-transform" />
                              <span className="underline decoration-emerald-300 underline-offset-2">
                                {item.reference_no}
                              </span>
                              <Eye className="w-3 h-3 text-emerald-500 opacity-60 group-hover:opacity-100" />
                            </button>
                          ) : (
                            <div className="flex flex-col">
                              <span className="text-xs font-medium text-gray-800">
                                {item.reference_no}
                              </span>
                              <span className="text-[11px] text-gray-500 truncate max-w-[200px]" title={item.description}>
                                {item.description}
                              </span>
                            </div>
                          )}
                        </td>

                        {/* Kasir / Petugas */}
                        <td className="px-4 py-3.5 whitespace-nowrap text-gray-700">
                          {item.cashier_name || 'Sistem / Admin'}
                        </td>

                        {/* Masuk (+) */}
                        <td className="px-4 py-3.5 text-right font-medium text-emerald-700 whitespace-nowrap">
                          {item.debit > 0 ? `+${formatCurrency(item.debit)}` : '-'}
                        </td>

                        {/* Keluar (-) */}
                        <td className="px-4 py-3.5 text-right font-medium text-blue-700 whitespace-nowrap">
                          {item.credit > 0 ? `-${formatCurrency(item.credit)}` : '-'}
                        </td>

                        {/* Saldo Berjalan */}
                        <td className="px-4 py-3.5 text-right font-bold whitespace-nowrap bg-gray-50/50">
                          <DataOriginValue origin="VIRTUAL_COMPUTED">
                            {formatCurrency(item.running_balance)}
                          </DataOriginValue>
                        </td>
                      </DataOriginScope>
                    );
                  })
                )}
              </tbody>

              {/* Table Footer: Total Akuntansi */}
              {filteredItems.length > 0 && !isLoading && (
                <tfoot className="bg-gray-100 font-semibold text-gray-900 border-t-2 border-gray-300">
                  <tr>
                    <td data-origin-static="true" colSpan={6} className="px-4 py-3 text-right uppercase text-xs tracking-wider text-black">
                      Total Periode Ini:
                    </td>
                    <td className="px-4 py-3 text-right text-sm">
                      <DataOriginValue origin="VIRTUAL_COMPUTED">
                        {formatCurrency(aggregatedTotals.totalMasuk)}
                      </DataOriginValue>
                    </td>
                    <td className="px-4 py-3 text-right text-sm">
                      <DataOriginValue origin="VIRTUAL_COMPUTED">
                        {formatCurrency(aggregatedTotals.totalKeluar)}
                      </DataOriginValue>
                    </td>
                    <td className="px-4 py-3 text-right text-sm font-bold bg-emerald-50/50">
                      <DataOriginValue origin="VIRTUAL_COMPUTED">
                        {formatCurrency(filteredItems[filteredItems.length - 1]?.running_balance || 0)}
                      </DataOriginValue>
                    </td>
                  </tr>
                  <tr className="bg-emerald-50/40 text-xs text-gray-600 border-t border-gray-200">
                    <td colSpan={9} className="px-4 py-2 text-right">
                      <span data-origin-static="true" className="text-black mr-2">Ringkasan Mutasi:</span>
                      <span>
                        <span data-origin-static="true" className="text-black">Masuk:</span>{' '}
                        <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                          {formatCurrency(aggregatedTotals.totalMasuk)}
                        </DataOriginValue>
                      </span>
                      <span className="mx-2 text-gray-300">|</span>
                      <span>
                        <span data-origin-static="true" className="text-black">Keluar:</span>{' '}
                        <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                          {formatCurrency(aggregatedTotals.totalKeluar)}
                        </DataOriginValue>
                      </span>
                      <span className="mx-2 text-gray-300">|</span>
                      <span>
                        <span data-origin-static="true" className="text-black">Sisa:</span>{' '}
                        <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                          {formatCurrency(filteredItems[filteredItems.length - 1]?.running_balance || 0)}
                        </DataOriginValue>
                      </span>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          {/* Pagination Controls */}
          {totalItems > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 border-t border-slate-100 bg-slate-50/70 rounded-b-2xl text-xs sm:text-sm text-slate-600 print:hidden">
              <div className="flex items-center gap-3">
                <span>
                  Menampilkan{' '}
                  <strong className="font-semibold text-slate-800">
                    {totalItems > 0 ? startIndex + 1 : 0}-{endIndex}
                  </strong>{' '}
                  dari <strong className="font-semibold text-slate-800">{totalItems}</strong> mutasi
                </span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value={10}>10 / halaman</option>
                  <option value={25}>25 / halaman</option>
                  <option value={50}>50 / halaman</option>
                  <option value={100}>100 / halaman</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                  disabled={safeCurrentPage <= 1}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  Prev
                </button>
                <span className="px-3 py-1.5 text-xs font-semibold text-slate-800">
                  Halaman {safeCurrentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
                  disabled={safeCurrentPage >= totalPages}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ========================================================
            MODAL RINCIAN STRUK KASIR POS
        ======================================================== */}
        {isReceiptModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150">
            <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-200">
              {/* Modal Header */}
              <div className="px-6 py-4 bg-emerald-800 text-white flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 bg-emerald-700/60 rounded-lg">
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-bold text-base">Rincian Struk Pembelian Kasir</h3>
                    <p className="text-xs text-emerald-200">Bukti Pembelanjaan Simpanan Belanja</p>
                  </div>
                </div>
                <button
                  onClick={() => setIsReceiptModalOpen(false)}
                  className="text-emerald-200 hover:text-white p-1 rounded-lg hover:bg-emerald-700/50 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-6 max-h-[75vh] overflow-y-auto space-y-5">
                {isLoadingSaleDetail ? (
                  <div className="py-12 flex flex-col items-center justify-center gap-2 text-gray-500">
                    <Loader2 className="w-8 h-8 text-emerald-600 animate-spin" />
                    <span className="text-sm font-medium">Memuat data struk kasir...</span>
                  </div>
                ) : !selectedSaleDetail ? (
                  <div className="py-8 text-center text-gray-500">
                    <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
                    <p className="text-sm">Rincian struk kasir tidak ditemukan di database.</p>
                  </div>
                ) : (
                  <DataOriginScope source={selectedSaleDetail} className="space-y-5">
                    {/* Invoice Metadata Info */}
                    <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 text-xs space-y-1.5">
                      <div className="flex justify-between">
                        <span className="text-gray-500">No. Struk Kasir:</span>
                        <span className="font-bold text-gray-900">{selectedSaleDetail.sale_number}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Waktu Transaksi:</span>
                        <span className="text-gray-900">
                          {new Date(selectedSaleDetail.created_at).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Pembeli (Anggota):</span>
                        <span className="font-semibold text-emerald-800">
                          {selectedSaleDetail.member_name} ({selectedSaleDetail.member_nrp || '-'})
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Petugas Kasir:</span>
                        <span className="text-gray-900">{selectedSaleDetail.cashier_name}</span>
                      </div>
                    </div>

                    {/* Table of Items */}
                    <div>
                      <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                        Daftar Barang Belanjaan
                      </h4>
                      <div className="border border-gray-200 rounded-lg overflow-hidden">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-gray-100 text-black font-semibold border-b border-gray-200">
                            <tr>
                              <th data-origin-static="true" className="px-3 py-2 text-black">Nama Barang</th>
                              <th data-origin-static="true" className="px-2 py-2 text-center w-14 text-black">Qty</th>
                              <th data-origin-static="true" className="px-3 py-2 text-right text-black">Harga</th>
                              <th data-origin-static="true" className="px-3 py-2 text-right text-black">Subtotal</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {selectedSaleDetail.items.map((item, idx) => (
                              <tr key={idx} className="hover:bg-gray-50">
                                <td className="px-3 py-2 font-medium text-gray-900">
                                  {item.product_name}
                                </td>
                                <td className="px-2 py-2 text-center text-gray-600">
                                  {item.quantity}
                                </td>
                                <td className="px-3 py-2 text-right text-gray-600">
                                  {formatCurrency(item.unit_price)}
                                </td>
                                <td className="px-3 py-2 text-right font-semibold text-gray-900">
                                  {formatCurrency(item.subtotal)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Financial Summary */}
                    <div className="bg-emerald-50/60 p-4 rounded-xl border border-emerald-200/60 space-y-2 text-xs">
                      <div className="flex justify-between text-gray-600">
                        <span>Subtotal Belanja:</span>
                        <span>{formatCurrency(selectedSaleDetail.subtotal)}</span>
                      </div>
                      {selectedSaleDetail.discount > 0 && (
                        <div className="flex justify-between text-red-600">
                          <span>Diskon Toko:</span>
                          <span>-{formatCurrency(selectedSaleDetail.discount)}</span>
                        </div>
                      )}
                      <div className="flex justify-between font-bold text-gray-900 text-sm border-t border-emerald-200 pt-1.5">
                        <span>Total Belanja:</span>
                        <span>{formatCurrency(selectedSaleDetail.total_amount)}</span>
                      </div>

                      {/* Payment Breakdown */}
                      <div className="pt-2 border-t border-emerald-200/80 space-y-1">
                        <div className="flex justify-between text-emerald-800 font-semibold">
                          <span>Dipotong Simpanan Belanja:</span>
                          <span>{formatCurrency(selectedSaleDetail.paid_deposit)}</span>
                        </div>
                        {selectedSaleDetail.paid_cash > 0 && (
                          <div className="flex justify-between text-gray-600">
                            <span>Dibayar Tunai:</span>
                            <span>{formatCurrency(selectedSaleDetail.paid_cash)}</span>
                          </div>
                        )}
                        {selectedSaleDetail.paid_credit > 0 && (
                          <div className="flex justify-between text-blue-700">
                            <span>Sisa Piutang / Kasbon:</span>
                            <span>{formatCurrency(selectedSaleDetail.paid_credit)}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </DataOriginScope>
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-6 py-3.5 bg-gray-50 border-t border-gray-200 flex justify-end gap-2">
                <button
                  data-origin-static="true"
                  type="button"
                  onClick={() => setIsReceiptModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-black bg-white border border-gray-300 rounded-lg hover:bg-gray-100 transition-colors"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}

