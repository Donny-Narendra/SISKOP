import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import AdminLayout from '../../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../../components/common/DataOriginScope';
import { useAuth } from '../../../contexts/AuthContext';
import { Search, Wallet, Lock, AlertCircle, ArrowRight, CheckCircle2, Banknote, Landmark, Users, Calendar, X, RefreshCw } from 'lucide-react';
import { getWithdrawableSavings, getLockedSavings, withdrawSavings, WithdrawableDeposit, LockedDeposit } from '../../../services/withdrawal.service';
import { inferDepositUsageMode } from '../../../shared/engines/depositSummaryEngine';
import { bulkWithdrawalService } from '../../../services/bulkWithdrawalService';
import { getSyncedActiveMembers, type Anggota } from '../../../services/koperasiService';
import WithdrawalReceiptModal from '../../../components/withdrawal/WithdrawalReceiptModal';
import BulkLebaranTab from './BulkLebaranTab';
import LebaranDatesTab from './LebaranDatesTab';
import { formatTanggalLahirWithAge } from '../../../utils/dateUtils';
import { generateNextCompactRegister } from '../../../utils/receiptGenerator';
import {
  filterAndRankMembers,
  formatMemberNoRef,
  formatMemberSatker,
} from '../../../utils/memberSearchHelper';

export function LockedSavingsCard({
  locked,
}: {
  locked: Pick<
    LockedDeposit,
    'deposit_type_id' | 'deposit_name' | 'deposit_code' | 'usage_mode' | 'lock_reason'
  > & {
    saldo: number | null;
  };
}) {
  const usageMode = inferDepositUsageMode(locked.deposit_code, locked.usage_mode);
  const isPosOnly = usageMode === 'KHUSUS_BELANJA_POS';

  return (
    <div
      className={`rounded-2xl p-5 flex flex-col justify-between border ${
        isPosOnly
          ? 'bg-amber-50/70 border-amber-200'
          : 'bg-slate-50/80 border-slate-200'
      }`}
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-slate-700 font-bold text-sm">
            <Lock className={`w-4 h-4 ${isPosOnly ? 'text-amber-600' : 'text-slate-400'}`} />
            <span>{locked.deposit_name}</span>
          </div>
          {isPosOnly ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-semibold shrink-0">
              <Lock className="w-3 h-3" />
              <span>Khusus Belanja POS</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-200/80 text-slate-600 text-[11px] font-semibold shrink-0">
              <Lock className="w-3 h-3" />
              <span>Terkunci</span>
            </span>
          )}
        </div>

        {locked.saldo !== null && (
          <div>
            <div className="text-xs text-slate-500">Saldo Tersimpan</div>
            <div className="text-xl font-black text-slate-700">
              Rp {locked.saldo.toLocaleString('id-ID')}
            </div>
          </div>
        )}

        <div>
          <div className="text-xs text-slate-500">Status Penarikan</div>
          {isPosOnly ? (
            <p className="text-xs font-medium text-amber-900 mt-1 leading-relaxed">
              {locked.lock_reason ||
                'Khusus Belanja di Kasir POS (tidak dapat ditarik tunai reguler, kecuali saat kliring pengunduran diri).'}
            </p>
          ) : (
            <p className="text-xs font-medium text-slate-600 mt-1 leading-relaxed">
              {locked.lock_reason ? (
                locked.lock_reason
              ) : (
                <>
                  Tidak dapat ditarik reguler (Bisa Ditarik: Tidak di Master Produk). Hanya dapat dicairkan saat pengunduran diri melalui menu{' '}
                  <span className="font-semibold text-slate-800">Kliring &amp; Clearance Anggota</span>.
                </>
              )}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export async function fetchSyncedActiveWithdrawalMembers(options?: {
  forceRefresh?: boolean;
}): Promise<Anggota[]> {
  return getSyncedActiveMembers({ forceRefresh: options?.forceRefresh });
}

export default function PenarikanSimpanan() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<'regular' | 'bulk_lebaran' | 'lebaran_dates'>('regular');
  const [cyclesCount, setCyclesCount] = useState<number>(0);
  const [members, setMembers] = useState<Anggota[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [isRefreshingMembers, setIsRefreshingMembers] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [selectedAnggota, setSelectedAnggota] = useState<Anggota | null>(null);
  const memberDropdownRef = useRef<HTMLDivElement | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  
  const [withdrawableSavings, setWithdrawableSavings] = useState<WithdrawableDeposit[]>([]);
  const [lockedSavings, setLockedSavings] = useState<LockedDeposit[]>([]);
  const [isLoadingSavings, setIsLoadingSavings] = useState(false);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedDeposit, setSelectedDeposit] = useState<WithdrawableDeposit | null>(null);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [isFullWithdrawal, setIsFullWithdrawal] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'transfer' | 'tunai'>('transfer');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Receipt Modal State
  const [receiptData, setReceiptData] = useState<any>(null);

  const loadCycleHistory = async () => {
    try {
      const history = await bulkWithdrawalService.getLebaranDisbursementCycles();
      setCyclesCount(history.length);
    } catch (err) {
      console.error('Error fetching cycles history count:', err);
    }
  };

  useEffect(() => {
    loadCycleHistory();
  }, []);

  const loadActiveMembers = useCallback(async (options?: { forceRefresh?: boolean }) => {
    if (options?.forceRefresh) {
      setIsRefreshingMembers(true);
    } else {
      setIsLoadingMembers(true);
    }
    try {
      const activeOnly = await fetchSyncedActiveWithdrawalMembers({
        forceRefresh: options?.forceRefresh,
      });
      if (!isMountedRef.current) return;
      setMembers(activeOnly);
    } catch (err) {
      console.error('Error loading anggota:', err);
    } finally {
      if (isMountedRef.current) {
        if (options?.forceRefresh) {
          setIsRefreshingMembers(false);
        } else {
          setIsLoadingMembers(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (active) {
      void loadActiveMembers();
    }
    return () => {
      active = false;
    };
  }, [loadActiveMembers]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        memberDropdownRef.current &&
        !memberDropdownRef.current.contains(event.target as Node)
      ) {
        setIsDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const searchResults = useMemo(
    () => filterAndRankMembers(members, searchQuery, 20),
    [members, searchQuery]
  );

  const handleSelectAnggota = async (anggota: Anggota) => {
    setSelectedAnggota(anggota);
    setSearchQuery('');
    setIsDropdownOpen(false);
    
    setIsLoadingSavings(true);
    try {
      const [savings, locked] = await Promise.all([
        getWithdrawableSavings(anggota.id),
        getLockedSavings(anggota.id),
      ]);
      setWithdrawableSavings(savings);
      setLockedSavings(locked);
    } catch (err) {
      console.error('Error fetching savings:', err);
    } finally {
      setIsLoadingSavings(false);
    }
  };

  const handleOpenWithdraw = (deposit: WithdrawableDeposit, isFull: boolean = false) => {
    setSelectedDeposit(deposit);
    setIsFullWithdrawal(isFull);
    setWithdrawAmount(isFull ? deposit.saldo.toString() : '');
    setError('');
    setIsModalOpen(true);
  };

  const handleSubmitWithdrawal = async () => {
    if (!selectedDeposit || !selectedAnggota) return;
    
    const amountNum = parseFloat(withdrawAmount);
    if (isNaN(amountNum) || amountNum <= 0) {
      setError('Nominal tidak valid');
      return;
    }
    if (amountNum > selectedDeposit.saldo) {
      setError('Nominal melebihi saldo tersedia');
      return;
    }

    setIsSubmitting(true);
    setError('');
    
    try {
      const currentUserId = user?.id || null;

      const receiptNumber = await generateNextCompactRegister({
        table: 'deposit_transactions',
        column: 'reference_no',
        prefix: 'KS',
      });
      const methodText = paymentMethod === 'transfer' 
        ? `Transfer (${selectedAnggota.bank_name || 'Bank'} - ${selectedAnggota.bank_account_number || '-'})` 
        : 'Tunai Kasir';
        
      const tx = await withdrawSavings({
        member_deposit_id: selectedDeposit.member_deposit_id,
        amount: amountNum,
        payment_method: paymentMethod,
        description: `Penarikan Simpanan ${selectedDeposit.deposit_name} - ${selectedAnggota.nama}`,
        reference_no: receiptNumber,
        notes: `Pencairan ${selectedDeposit.deposit_name} (${methodText})`,
        created_by: currentUserId,
        jenisSimpananLabel: selectedDeposit.deposit_name,
        depositTypeCode: selectedDeposit.deposit_code,
        namaAnggota: selectedAnggota.nama,
        nrpAnggota: selectedAnggota.nrp
      });

      // Jika penarikan simpanan lebaran, auto-sync ke siklus & item historis
      if (bulkWithdrawalService.isLebaranDepositType(selectedDeposit.deposit_code, selectedDeposit.deposit_name)) {
        await bulkWithdrawalService.recordManualLebaranWithdrawal({
          memberId: selectedAnggota.id,
          memberName: selectedAnggota.nama,
          nrp: selectedAnggota.nrp,
          bankAccount: selectedAnggota.bank_account_number ?? undefined,
          amount: amountNum,
          transactionDate: new Date().toISOString().slice(0, 10),
          notes: `Pencairan Manual ${selectedDeposit.deposit_name} (${methodText})`
        });
        await loadCycleHistory();
      }

      // Show receipt
      setReceiptData({
        transactionId: tx.reference_no || tx.id || receiptNumber,
        member: selectedAnggota,
        depositName: selectedDeposit.deposit_name,
        amount: amountNum,
        paymentMethod: methodText,
        date: new Date().toISOString()
      });

      setIsModalOpen(false);
      
      // Refresh savings (withdrawable & locked realtime balances)
      const [savings, locked] = await Promise.all([
        getWithdrawableSavings(selectedAnggota.id),
        getLockedSavings(selectedAnggota.id),
      ]);
      setWithdrawableSavings(savings);
      setLockedSavings(locked);
      
    } catch (err: any) {
      setError(err.message || 'Terjadi kesalahan saat penarikan');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AdminLayout>
      <div className="space-y-6">
        {/* Header & Breadcrumb */}
        <div>
          <div className="flex items-center gap-2 text-sm text-slate-500 mb-2">
            <span>SIMKOP</span>
            <span className="material-symbols-outlined text-sm">chevron_right</span>
            <span>Simpan Pinjam</span>
            <span className="material-symbols-outlined text-sm">chevron_right</span>
            <span className="text-emerald-600 font-medium">Penarikan Simpanan</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">Pencairan Simpanan</h1>
          <p className="text-slate-500">Cairkan simpanan sukarela / berkala perorangan atau eksekusi pencairan massal simpanan lebaran.</p>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center gap-2 border-b border-slate-200">
          <button
            type="button"
            onClick={() => setActiveTab('regular')}
            className={`flex items-center gap-2 px-5 py-3 text-sm font-bold border-b-2 transition-all ${
              activeTab === 'regular'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50 rounded-t-xl'
                : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-50 rounded-t-xl'
            }`}
          >
            <Wallet className="w-4 h-4" />
            <span>Pencairan Perorangan 3 jenis Simpanan</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('bulk_lebaran')}
            className={`flex items-center gap-2 px-5 py-3 text-sm font-bold border-b-2 transition-all relative ${
              activeTab === 'bulk_lebaran'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50 rounded-t-xl'
                : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-50 rounded-t-xl'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Pencairan Massal Simpanan Lebaran</span>
            <span className="px-2 py-0.5 text-[10px] uppercase font-black bg-emerald-100 text-emerald-800 rounded-full">
              THR
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('lebaran_dates')}
            className={`flex items-center gap-2 px-5 py-3 text-sm font-bold border-b-2 transition-all relative cursor-pointer ${
              activeTab === 'lebaran_dates'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50 rounded-t-xl'
                : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-50 rounded-t-xl'
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span>Tanggal Pencairan Lebaran</span>
            <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-slate-100 text-slate-600">
              {cyclesCount}
            </span>
          </button>
        </div>

        {activeTab === 'regular' ? (
          <div className="space-y-6">
            {/* Search Bar */}
            <div ref={memberDropdownRef} className="relative z-10 max-w-2xl">
              <div className="flex items-center gap-2">
                <div className="relative flex-1 flex items-center">
                  <Search className="absolute left-4 text-slate-400 w-5 h-5 pointer-events-none" />
                  <input
                    type="text"
                    placeholder={
                      isLoadingMembers
                        ? 'Memuat daftar anggota...'
                        : 'Cari No. Referensi, NRP, Nama, atau Satker Anggota...'
                    }
                    value={searchQuery}
                    onFocus={() => setIsDropdownOpen(true)}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setIsDropdownOpen(true);
                    }}
                    className="w-full pl-12 pr-10 py-3 bg-white border border-slate-200 rounded-xl shadow-sm focus:ring-2 focus:ring-emerald-500 focus:border-transparent outline-none transition-all"
                  />
                  {isLoadingMembers ? (
                    <div className="absolute right-4 w-5 h-5 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                  ) : searchQuery ? (
                    <button
                      type="button"
                      aria-label="Hapus pencarian anggota"
                      onClick={() => {
                        setSearchQuery('');
                        setIsDropdownOpen(true);
                      }}
                      className="absolute right-3 p-1 text-slate-400 hover:text-slate-600 rounded-md hover:bg-slate-100 transition-colors cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => void loadActiveMembers({ forceRefresh: true })}
                  disabled={isLoadingMembers || isRefreshingMembers}
                  title="Segarkan daftar anggota"
                  aria-label="Segarkan daftar anggota"
                  className="inline-flex items-center justify-center p-3 bg-white border border-slate-200 rounded-xl shadow-sm text-slate-600 hover:text-emerald-700 hover:border-emerald-300 hover:bg-emerald-50/60 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-5 h-5 ${isRefreshingMembers ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {isDropdownOpen && !isLoadingMembers && (
                <DataOriginScope
                  source={members}
                  fallback="INDEXEDDB_CACHE"
                  className="absolute top-full left-0 w-full mt-2 bg-white border border-slate-200 rounded-xl shadow-xl max-h-72 overflow-y-auto divide-y divide-slate-100"
                >
                  {searchResults.length === 0 ? (
                    <div className="px-4 py-3 text-sm text-slate-500 text-center">
                      {searchQuery.trim()
                        ? `Anggota dengan kata kunci '${searchQuery.trim()}' tidak ditemukan.`
                        : 'Belum ada data anggota aktif.'}
                    </div>
                  ) : (
                    searchResults.map((anggota) => {
                      const noRefText = formatMemberNoRef(anggota.nomor_referensi);
                      const satkerText = formatMemberSatker(anggota.satker);
                      return (
                        <button
                          key={anggota.id}
                          type="button"
                          onClick={() => handleSelectAnggota(anggota)}
                          className="w-full flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 transition-colors text-left cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/70 px-1.5 py-0.5 rounded shrink-0">
                                No. Ref: {noRefText}
                              </span>
                              <span className="font-semibold text-slate-800 truncate">
                                {anggota.nama}
                              </span>
                              {satkerText && (
                                <span className="text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70 px-2 py-0.5 rounded-full shrink-0">
                                  {satkerText}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-slate-500">
                              <span className="font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">
                                NRP: {anggota.nrp || '-'}
                              </span>
                              {anggota.tanggal_lahir && (
                                <span>
                                  Tgl Lahir: {formatTanggalLahirWithAge(anggota.tanggal_lahir)}
                                </span>
                              )}
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                        </button>
                      );
                    })
                  )}
                </DataOriginScope>
              )}
            </div>

            {/* Member Profile & Cards */}
            {selectedAnggota && (
              <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                {/* Member Profile Card */}
                <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center font-bold text-xl shrink-0">
                      {selectedAnggota.nama.charAt(0)}
                    </div>
                    <div>
                      <h2 className="text-xl font-bold text-slate-800">{selectedAnggota.nama}</h2>
                      <div className="flex items-center gap-1.5 flex-wrap mt-1">
                        <span className="font-mono text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/70 px-1.5 py-0.5 rounded shrink-0">
                          No. Ref: {formatMemberNoRef(selectedAnggota.nomor_referensi)}
                        </span>
                        {formatMemberSatker(selectedAnggota.satker) && (
                          <span className="text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70 px-2 py-0.5 rounded-full shrink-0">
                            {formatMemberSatker(selectedAnggota.satker)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 flex-wrap text-sm text-slate-500 mt-1.5">
                        <span className="font-mono text-xs bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">
                          NRP: {selectedAnggota.nrp || '-'}
                        </span>
                        {selectedAnggota.tanggal_lahir ? (
                          <span className="text-xs">
                            Tgl Lahir: {formatTanggalLahirWithAge(selectedAnggota.tanggal_lahir)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 flex items-center gap-3">
                    <Landmark className="text-slate-400 w-5 h-5" />
                    <div>
                      <div className="text-xs text-slate-500 font-medium uppercase">Rekening Bank</div>
                      <div className="font-semibold text-slate-700">
                        {selectedAnggota.bank_name || 'Belum diisi'} - {selectedAnggota.bank_account_number || '-'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Savings Grid */}
                <DataOriginScope source={withdrawableSavings} fallback="D1_LIVE" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {isLoadingSavings ? (
                    <div className="col-span-full py-12 flex justify-center">
                      <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                    </div>
                  ) : (
                    <>
                      {withdrawableSavings.map((deposit) => (
                        <div key={deposit.member_deposit_id} className="bg-white rounded-2xl border border-emerald-100 shadow-sm overflow-hidden flex flex-col">
                          <div className="p-5 flex-1">
                            <div className="flex justify-between items-start mb-4">
                              <div className="flex items-center gap-2">
                                <Wallet className="text-emerald-500 w-5 h-5" />
                                <h3 className="font-bold text-slate-800">{deposit.deposit_name}</h3>
                              </div>
                              <span className="px-2 py-1 bg-emerald-100 text-emerald-700 text-xs font-bold rounded-md">
                                Bisa Ditarik
                              </span>
                            </div>
                            <p className="text-sm text-black mb-1">Saldo Tersedia</p>
                            <DataOriginValue as="p" className="text-2xl font-black">
                              Rp {deposit.saldo.toLocaleString('id-ID')}
                            </DataOriginValue>
                          </div>
                          <div className="p-3 bg-emerald-50/50 border-t border-emerald-100 grid grid-cols-2 gap-2">
                            <button 
                              onClick={() => handleOpenWithdraw(deposit, false)}
                              className="px-4 py-2 text-sm font-medium text-emerald-700 bg-white border border-emerald-200 rounded-lg hover:bg-emerald-50 transition-colors"
                            >
                              Tarik Sebagian
                            </button>
                            <button 
                              onClick={() => handleOpenWithdraw(deposit, true)}
                              className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors shadow-sm shadow-emerald-200"
                            >
                              Cairkan Penuh
                            </button>
                          </div>
                        </div>
                      ))}
                      
                      {/* Locked Savings Cards (TIDAK_DITARIK & KHUSUS_BELANJA_POS) */}
                      {(lockedSavings.length > 0
                        ? lockedSavings
                        : [
                            {
                              deposit_type_id: 'pokok-default',
                              deposit_name: 'Simpanan Pokok',
                              deposit_code: 'POKOK',
                              usage_mode: 'TIDAK_DITARIK' as const,
                              saldo: null as number | null,
                            },
                          ]
                      ).map((locked) => (
                        <LockedSavingsCard key={locked.deposit_type_id} locked={locked} />
                      ))}
                    </>
                  )}
                </DataOriginScope>
              </div>
            )}
          </div>
        ) : activeTab === 'bulk_lebaran' ? (
          <BulkLebaranTab onCyclesUpdated={loadCycleHistory} />
        ) : (
          <LebaranDatesTab onCyclesUpdated={(count) => setCyclesCount(count)} />
        )}
      </div>

      {/* Withdrawal Modal */}
      {isModalOpen && selectedDeposit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-slate-100">
              <h2 className="text-xl font-bold text-slate-800">Tarik Simpanan</h2>
              <p className="text-slate-500 text-sm mt-1">{selectedDeposit.deposit_name}</p>
            </div>
            <div className="p-6 space-y-5">
              {error && (
                <div className="p-3 bg-red-50 text-red-600 text-sm rounded-lg flex items-start gap-2">
                  <AlertCircle className="w-5 h-5 shrink-0" />
                  <p>{error}</p>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-2">Nominal Penarikan</label>
                <div className="relative">
                  <span className="absolute left-4 top-3 text-slate-500 font-medium">Rp</span>
                  <input
                    type="number"
                    value={withdrawAmount}
                    onChange={(e) => {
                      setWithdrawAmount(e.target.value);
                      setIsFullWithdrawal(parseFloat(e.target.value) === selectedDeposit.saldo);
                    }}
                    className="w-full pl-12 pr-4 py-3 bg-white border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-emerald-500 font-bold text-lg"
                    placeholder="0"
                  />
                </div>
                <div className="mt-2 flex justify-between items-center text-sm">
                  <span className="text-slate-500">Saldo Maksimal: Rp {selectedDeposit.saldo.toLocaleString('id-ID')}</span>
                  <button 
                    onClick={() => {
                      setWithdrawAmount(selectedDeposit.saldo.toString());
                      setIsFullWithdrawal(true);
                    }}
                    className="text-emerald-600 font-medium hover:underline"
                  >
                    Tarik Semua
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-2">Metode Penyaluran Dana</label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={() => setPaymentMethod('transfer')}
                    className={`flex flex-col items-center justify-center p-3 rounded-xl border-2 transition-all ${
                      paymentMethod === 'transfer' ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-slate-200 text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <Landmark className="w-6 h-6 mb-2" />
                    <span className="font-medium text-sm">Transfer Bank</span>
                  </button>
                  <button
                    onClick={() => setPaymentMethod('tunai')}
                    className={`flex flex-col items-center justify-center p-3 rounded-xl border-2 transition-all ${
                      paymentMethod === 'tunai' ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-slate-200 text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <Banknote className="w-6 h-6 mb-2" />
                    <span className="font-medium text-sm">Tunai Kasir</span>
                  </button>
                </div>
                
                {paymentMethod === 'transfer' && (
                  <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm">
                    <span className="text-slate-500 block mb-1">Transfer ke Rekening:</span>
                    {selectedAnggota?.bank_account_number ? (
                      <span className="font-semibold text-slate-800">{selectedAnggota.bank_name} - {selectedAnggota.bank_account_number}</span>
                    ) : (
                      <span className="text-red-500 font-medium flex items-center gap-1"><AlertCircle className="w-4 h-4" /> Anggota belum mendaftarkan rekening bank</span>
                    )}
                  </div>
                )}
              </div>
            </div>
            
            <div className="p-6 bg-slate-50 border-t border-slate-100 flex gap-3">
              <button
                onClick={() => setIsModalOpen(false)}
                className="flex-1 px-4 py-3 text-slate-600 font-medium hover:bg-slate-200 rounded-xl transition-colors"
                disabled={isSubmitting}
              >
                Batal
              </button>
              <button
                onClick={handleSubmitWithdrawal}
                disabled={isSubmitting || (paymentMethod === 'transfer' && !selectedAnggota?.bank_account_number)}
                className="flex-[2] px-4 py-3 bg-emerald-600 text-white font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-sm flex justify-center items-center gap-2"
              >
                {isSubmitting ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>Proses Penarikan <ArrowRight className="w-4 h-4" /></>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Receipt Modal */}
      {receiptData && (
        <WithdrawalReceiptModal 
          data={receiptData}
          onClose={() => setReceiptData(null)}
        />
      )}
    </AdminLayout>
  );
}
