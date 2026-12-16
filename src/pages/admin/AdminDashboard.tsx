import { useEffect, useRef, useState } from 'react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import {
  getDashboardSummary,
  syncDashboardSummary,
  type DashboardSavingsBreakdown,
  type DashboardSummaryResponse,
} from '../../services/dashboardService';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { generateDatabaseBackup } from '../../services/backupService';
import { useFeedback } from '../../context/FeedbackContext';
import { useOptionalAuth } from '../../contexts/AuthContext';

export interface AdminDashboardViewModel {
  currentYear: number;
  currentMonth: number;
  todayPosRevenue: number;
  activeLoansCount: number;
  activeLoansBalance: number;
  paidOffLoansYearCount: number;
  criticalStockCount: number;
  parkedNotesCount: number;
  wajibPaidCount: number;
  wajibUnpaidCount: number;
  installmentPaidCount: number;
  installmentUnpaidCount: number;
  showNoDueInstallmentNotice: boolean;
  savingsBreakdown: DashboardSavingsBreakdown;
  updatedAtLabel: string;
}

export function formatDashboardUpdatedAt(raw?: string | null): string {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return '-';
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return '-';
  }

  const formatted = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(parsed);

  return `${formatted} WIB`;
}

export function deriveAdminDashboardViewModel(
  summary: DashboardSummaryResponse | null,
  fallbackYear: number,
  fallbackMonth: number = new Date().getMonth() + 1
): AdminDashboardViewModel {
  const currentYear = summary?.current_year || fallbackYear;

  let currentMonth = fallbackMonth;
  if (summary?.current_period && /^\d{4}-\d{2}$/.test(summary.current_period)) {
    const parsedMonth = Number(summary.current_period.slice(5, 7));
    if (Number.isFinite(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12) {
      currentMonth = parsedMonth;
    }
  }

  const activeLoansCount = summary?.active_loans_count ?? 0;
  const installmentPaidCount = summary?.installment_paid_count ?? 0;
  const installmentUnpaidCount = summary?.installment_unpaid_count ?? 0;

  const pokok = summary?.savingsBreakdown?.pokok ?? summary?.savings_pokok_total ?? 0;
  const wajib = summary?.savingsBreakdown?.wajib ?? summary?.savings_wajib_total ?? 0;
  const belanja = summary?.savingsBreakdown?.belanja ?? summary?.savings_belanja_total ?? 0;
  const lebaran = summary?.savingsBreakdown?.lebaran ?? summary?.savings_lebaran_total ?? 0;
  const totalAll =
    summary?.savingsBreakdown?.totalAll ?? pokok + wajib + belanja + lebaran;

  return {
    currentYear,
    currentMonth,
    todayPosRevenue: summary?.today_pos_revenue ?? 0,
    activeLoansCount,
    activeLoansBalance: summary?.active_loans_balance ?? 0,
    paidOffLoansYearCount: summary?.paid_off_loans_year_count ?? 0,
    criticalStockCount: summary?.critical_stock_count ?? 0,
    parkedNotesCount: summary?.parked_notes_count ?? 0,
    wajibPaidCount: summary?.wajib_paid_count ?? 0,
    wajibUnpaidCount: summary?.wajib_unpaid_count ?? 0,
    installmentPaidCount,
    installmentUnpaidCount,
    showNoDueInstallmentNotice:
      installmentPaidCount === 0 && installmentUnpaidCount === 0 && activeLoansCount > 0,
    savingsBreakdown: {
      totalAll,
      pokok,
      wajib,
      belanja,
      lebaran,
    },
    updatedAtLabel: formatDashboardUpdatedAt(summary?.updated_at ?? summary?.updatedAt),
  };
}

export interface AdminDashboardProps {
  initialSummary?: DashboardSummaryResponse | null;
}

export default function AdminDashboard({ initialSummary }: AdminDashboardProps = {}) {
  const { showToast, showConfirm } = useFeedback();
  const auth = useOptionalAuth();
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(initialSummary ?? null);
  const [loading, setLoading] = useState<boolean>(initialSummary === undefined);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const currentMonth = new Date().getMonth() + 1;
  const currentYear = new Date().getFullYear();
  const canSyncSummary = !auth?.user || auth.user.role === 'admin';
  const viewModel = deriveAdminDashboardViewModel(summary, currentYear, currentMonth);

  useEffect(() => {
    if (initialSummary !== undefined) {
      return;
    }

    let active = true;
    getDashboardSummary()
      .then((data) => {
        if (!active) return;
        setSummary(data);
        setLoading(false);
      })
      .catch((error) => {
        if (!active) return;
        console.error('Failed to load dashboard summary:', error);
        showToastRef.current('Gagal memuat ringkasan dashboard.', 'error');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialSummary]);

  const handleSyncSummary = async () => {
    if (isSyncing) {
      return;
    }

    setIsSyncing(true);
    try {
      const updated = await syncDashboardSummary();
      setSummary(updated);
      showToast('Ringkasan dashboard berhasil disinkronkan!', 'success');
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Terjadi kesalahan.';
      showToast('Gagal sinkronkan ringkasan: ' + message, 'error');
    } finally {
      setIsSyncing(false);
    }
  };

  const handleBackup = async () => {
    const confirmed = await showConfirm({
      title: 'Konfirmasi Backup',
      message: 'Apakah Anda yakin ingin membackup seluruh database? Proses ini mungkin memerlukan waktu beberapa saat.',
      confirmText: 'Backup',
    });
    if (!confirmed) {
      return;
    }

    setIsBackingUp(true);
    try {
      const url = await generateDatabaseBackup();
      const a = document.createElement('a');
      a.href = url;
      a.download = `simkop_backup_${new Date().toISOString().replace(/:/g, '-')}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Backup berhasil diunduh!', 'success');
    } catch (error: any) {
      showToast('Terjadi kesalahan saat backup: ' + error.message, 'error');
    } finally {
      setIsBackingUp(false);
    }
  };

  return (
    <AdminLayout>
      <DataOriginScope origin="D1_LIVE">
      {/* DASHBOARD HEADER */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2 py-0.5 rounded text-label-sm font-label-sm bg-surface-container text-black">
              Tahun Buku <DataOriginValue>{viewModel.currentYear}</DataOriginValue>
            </span>
            <span className="text-label-sm font-label-sm text-black">• Harian Operasional</span>
          </div>
          <h1 className="text-headline-md font-headline-md text-black tracking-tight">Dashboard Operasional</h1>
          <p className="text-body-md font-body-md text-black">Ringkasan aktivitas unit Simpan Pinjam dan unit Retail (POS)</p>
          {!loading && (
            <p className="text-label-sm font-label-sm text-black mt-1">
              Terakhir diperbarui: <DataOriginValue>{viewModel.updatedAtLabel}</DataOriginValue>
            </p>
          )}
        </div>

        {/* ACTION BUTTONS */}
        <div className="flex flex-wrap items-center gap-3">
          {canSyncSummary && (
            <button
              type="button"
              onClick={handleSyncSummary}
              disabled={isSyncing || loading}
              className="flex items-center gap-2 px-4 py-2 bg-surface-container-lowest text-primary border border-outline-variant rounded-xl font-medium hover:bg-surface-container transition-colors disabled:opacity-70 disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? 'Menyinkronkan...' : 'Sinkronkan Ringkasan'}
            </button>
          )}
          <button
            type="button"
            onClick={handleBackup}
            disabled={isBackingUp}
            className="flex items-center gap-2 px-4 py-2 bg-primary text-on-primary rounded-xl font-medium hover:bg-primary/90 transition-colors disabled:opacity-70 disabled:cursor-not-allowed"
          >
            {isBackingUp ? (
              <span className="material-symbols-outlined animate-spin text-[20px]">sync</span>
            ) : (
              <span className="material-symbols-outlined text-[20px]">cloud_download</span>
            )}
            {isBackingUp ? 'Proses Backup...' : 'Backup Database'}
          </button>
        </div>
      </div>

      {/* KPI SUMMARY CARDS */}
      {loading ? (
        <div className="py-12 text-center text-on-surface-variant">Memuat data dashboard...</div>
      ) : (
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6">
          {/* Card 1: Penjualan Hari Ini */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5 shadow-sm relative overflow-hidden flex flex-col justify-between">
            <div className="absolute top-0 left-0 right-0 h-1 bg-[#10B981]"></div>
            <div>
              <div className="flex items-center justify-between text-black mb-2">
                <span className="text-label-md font-label-md text-black">Omset POS Hari Ini</span>
                <span className="p-2 rounded-lg bg-[#ECFDF5] text-[#047857]">
                  <span className="material-symbols-outlined text-[20px]">shopping_cart_checkout</span>
                </span>
              </div>
              <DataOriginValue as="div" className="text-headline-md font-headline-md font-semibold tracking-tight">
                Rp {viewModel.todayPosRevenue.toLocaleString('id-ID')}
              </DataOriginValue>
              <div className="text-label-sm font-label-sm text-black mt-0.5">Penjualan retail berjalan</div>
            </div>
            <div className="mt-4 pt-3 border-t border-outline-variant/30 flex items-center justify-between text-label-sm">
              <Link to="/admin/laporan-retail" className="text-black hover:underline flex items-center gap-1 font-medium">
                Lihat Laporan <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
              </Link>
            </div>
          </div>

          {/* Card 2: Pinjaman Aktif */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5 shadow-sm relative overflow-hidden flex flex-col justify-between">
            <div className="absolute top-0 left-0 right-0 h-1 bg-primary"></div>
            <div>
              <div className="flex items-center justify-between text-black mb-2">
                <span className="text-label-md font-label-md text-black">Pinjaman Aktif</span>
                <span className="p-2 rounded-lg bg-surface-container-low text-primary">
                  <span className="material-symbols-outlined text-[20px]">request_quote</span>
                </span>
              </div>
              <DataOriginValue as="div" className="text-headline-md font-headline-md font-semibold tracking-tight">
                {viewModel.activeLoansCount}
              </DataOriginValue>
              <div className="text-label-sm font-label-sm text-black mt-0.5">Berkas pinjaman berjalan</div>
              <div className="mt-2 pt-2 border-t border-slate-100">
                <div className="text-[11px] font-medium text-black">Sisa Piutang Aktif</div>
                <DataOriginValue as="div" className="text-sm font-bold tabular-nums">
                  Rp {viewModel.activeLoansBalance.toLocaleString('id-ID')}
                </DataOriginValue>
              </div>
            </div>
            <div className="mt-4 pt-3 border-t border-outline-variant/30 flex flex-col gap-1.5 text-label-sm">
              <Link to="/admin/approval" className="text-black hover:underline flex items-center gap-1 font-medium">
                Kelola Pinjaman <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
              </Link>
              <Link
                className="inline-flex items-center gap-1 text-xs font-semibold text-black hover:underline"
                to="/admin/laporan-pinjaman-lunas"
              >
                <span>
                  <DataOriginValue>{viewModel.paidOffLoansYearCount}</DataOriginValue> Kontrak Lunas Penuh (<DataOriginValue>{viewModel.currentYear}</DataOriginValue>)
                </span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          {/* Card 3: Stok Kritis */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5 shadow-sm relative overflow-hidden flex flex-col justify-between">
            <div className="absolute top-0 left-0 right-0 h-1 bg-error"></div>
            <div>
              <div className="flex items-center justify-between text-black mb-2">
                <span className="text-label-md font-label-md text-black">Stok Kritis</span>
                <span className="p-2 rounded-lg bg-error/10 text-error">
                  <span className="material-symbols-outlined text-[20px]">inventory_2</span>
                </span>
              </div>
              <DataOriginValue as="div" className="text-headline-md font-headline-md font-semibold tracking-tight">
                {viewModel.criticalStockCount}
              </DataOriginValue>
              <div className="text-label-sm font-label-sm text-black mt-0.5">Produk butuh restock</div>
            </div>
            <div className="mt-4 pt-3 border-t border-outline-variant/30 flex items-center justify-between text-label-sm">
              <Link to="/admin/produk" className="text-black hover:underline flex items-center gap-1 font-medium">
                Cek Inventori <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
              </Link>
            </div>
          </div>

          {/* Card 4: Transaksi Tersimpan */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5 shadow-sm relative overflow-hidden flex flex-col justify-between">
            <div className="absolute top-0 left-0 right-0 h-1 bg-secondary"></div>
            <div>
              <div className="flex items-center justify-between text-black mb-2">
                <span className="text-label-md font-label-md text-black">Transaksi Tersimpan</span>
                <span className="p-2 rounded-lg bg-secondary-container/30 text-secondary">
                  <span className="material-symbols-outlined text-[20px]">pause_circle</span>
                </span>
              </div>
              <DataOriginValue as="div" className="text-headline-md font-headline-md font-semibold tracking-tight">
                {viewModel.parkedNotesCount}
              </DataOriginValue>
              <div className="text-label-sm font-label-sm text-black mt-0.5">Catatan kasir diparkir</div>
            </div>
            <div className="mt-4 pt-3 border-t border-outline-variant/30 flex items-center justify-between text-label-sm">
              <Link to="/admin/kasir?view=parked" className="text-black hover:underline flex items-center gap-1 font-medium">
                Lihat Belanja Ditahan <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* COMMITMENT STATS (PHASE 8 Analytics) */}
      {!loading && (
        <section className="mt-8">
          <h2 className="text-title-lg font-title-lg text-black mb-4">
            Status Komitmen Bulan Ini <DataOriginValue>({viewModel.currentMonth}/{viewModel.currentYear})</DataOriginValue>
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Deposit Commitments */}
            <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5 shadow-sm">
              <h3 className="text-title-md font-title-md text-black mb-3 flex items-center gap-2">
                <span className="material-symbols-outlined text-primary">savings</span>
                Simpanan Wajib
              </h3>
              <div className="flex gap-4 items-center">
                <div className="flex-1 bg-surface-container-low rounded-lg p-4 text-center">
                  <DataOriginValue as="div" className="text-headline-sm font-semibold">
                    {viewModel.wajibPaidCount}
                  </DataOriginValue>
                  <div className="text-label-sm text-black">Sudah Lunas</div>
                </div>
                <div className="flex-1 bg-surface-container-low rounded-lg p-4 text-center">
                  <DataOriginValue as="div" className="text-headline-sm font-semibold">
                    {viewModel.wajibUnpaidCount}
                  </DataOriginValue>
                  <div className="text-label-sm text-black">Belum Lunas</div>
                </div>
              </div>
              <div className="mt-3 pt-3 border-t border-slate-100 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-black">
                      Total Saldo Bersih Simpanan Anggota
                    </div>
                    <DataOriginValue as="div" className="text-sm font-bold tabular-nums">
                      Rp {viewModel.savingsBreakdown.totalAll.toLocaleString('id-ID')}
                    </DataOriginValue>
                  </div>
                  <Link
                    className="inline-flex items-center gap-1 text-xs font-semibold text-black hover:underline"
                    to="/admin/compliance-matrix"
                  >
                    <span>Matriks Simpanan</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>

                {/* Sub-baris Rincian 4 Jenis Simpanan */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  <Link
                    className="group block rounded-lg bg-slate-50 hover:bg-slate-100/90 border border-slate-200/70 hover:border-slate-400 px-2.5 py-1.5 transition-all cursor-pointer"
                    title="Buka Matriks Simpanan (Status Simpanan Pokok)"
                    to="/admin/compliance-matrix"
                  >
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-black">
                      <span>Pokok</span>
                      <ArrowRight className="w-3 h-3 text-black opacity-75 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all" />
                    </div>
                    <DataOriginValue as="div" className="text-xs font-bold tabular-nums mt-0.5">
                      Rp {viewModel.savingsBreakdown.pokok.toLocaleString('id-ID')}
                    </DataOriginValue>
                  </Link>
                  <Link
                    className="group block rounded-lg bg-emerald-50/60 hover:bg-emerald-100/80 border border-emerald-200/70 hover:border-emerald-400 px-2.5 py-1.5 transition-all cursor-pointer"
                    title="Buka Matriks Simpanan Wajib"
                    to="/admin/compliance-matrix"
                  >
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-black">
                      <span>Wajib</span>
                      <ArrowRight className="w-3 h-3 text-black opacity-75 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all" />
                    </div>
                    <DataOriginValue as="div" className="text-xs font-bold tabular-nums mt-0.5">
                      Rp {viewModel.savingsBreakdown.wajib.toLocaleString('id-ID')}
                    </DataOriginValue>
                  </Link>
                  <Link
                    className="group block rounded-lg bg-teal-50/60 hover:bg-teal-100/80 border border-teal-200/70 hover:border-teal-400 px-2.5 py-1.5 transition-all cursor-pointer"
                    title="Buka Buku Besar Simpanan Belanja"
                    to="/admin/buku-besar-belanja"
                  >
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-black">
                      <span>Belanja</span>
                      <ArrowRight className="w-3 h-3 text-black opacity-75 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all" />
                    </div>
                    <DataOriginValue as="div" className="text-xs font-bold tabular-nums mt-0.5">
                      Rp {viewModel.savingsBreakdown.belanja.toLocaleString('id-ID')}
                    </DataOriginValue>
                  </Link>
                  <Link
                    className="group block rounded-lg bg-amber-50/60 hover:bg-amber-100/80 border border-amber-200/70 hover:border-amber-400 px-2.5 py-1.5 transition-all cursor-pointer"
                    title="Buka Matriks Simpanan Lebaran"
                    to="/admin/compliance-matrix"
                  >
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-black">
                      <span>Lebaran</span>
                      <ArrowRight className="w-3 h-3 text-black opacity-75 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all" />
                    </div>
                    <DataOriginValue as="div" className="text-xs font-bold tabular-nums mt-0.5">
                      Rp {viewModel.savingsBreakdown.lebaran.toLocaleString('id-ID')}
                    </DataOriginValue>
                  </Link>
                </div>
              </div>
            </div>

            {/* Loan Commitments */}
            <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5 shadow-sm">
              <h3 className="text-title-md font-title-md text-black mb-3 flex items-center gap-2">
                <span className="material-symbols-outlined text-primary">account_balance_wallet</span>
                Cicilan Pinjaman
              </h3>
              <div className="flex gap-4 items-center">
                <div className="flex-1 bg-surface-container-low rounded-lg p-4 text-center">
                  <DataOriginValue as="div" className="text-headline-sm font-semibold">
                    {viewModel.installmentPaidCount}
                  </DataOriginValue>
                  <div className="text-label-sm text-black">Terbayar (Bln Ini)</div>
                </div>
                <div className="flex-1 bg-surface-container-low rounded-lg p-4 text-center">
                  <DataOriginValue as="div" className="text-headline-sm font-semibold">
                    {viewModel.installmentUnpaidCount}
                  </DataOriginValue>
                  <div className="text-label-sm text-black">Belum Terbayar</div>
                </div>
              </div>
              {viewModel.showNoDueInstallmentNotice && (
                <p className="mt-3 text-label-sm text-black flex items-center gap-1.5 bg-surface-container-low/70 rounded-lg px-3 py-2">
                  <span className="material-symbols-outlined text-[16px] text-primary shrink-0">info</span>
                  <span>
                    Tidak ada tagihan jatuh tempo bulan ini (<DataOriginValue>{viewModel.activeLoansCount}</DataOriginValue> kontrak berjalan mulai tagihan bulan berikutnya)
                  </span>
                </p>
              )}
            </div>
          </div>
        </section>
      )}
          </DataOriginScope>
    </AdminLayout>
  );
}
