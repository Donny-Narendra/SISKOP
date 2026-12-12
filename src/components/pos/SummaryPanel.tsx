import React, { useState, useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import PosMemberSearch from './PosMemberSearch';

export default function SummaryPanel({
  cart,
  onPay,
  onHold,
  onReset,
  members = [],
  selectedMember,
  onSelectMember,
  parkedCount = 0,
  onOpenParked,
  isShiftActive = true,
  memberDiscountPercentage = 5,
  selectedPaymentType,
  onPaymentTypeChange,
  memberFinancials = null,
  isLoadingFinancials = false,
  defaultMemberMode,
  onRefreshMembers,
  isRefreshingMembers = false,
}: any) {
  const [isMemberMode, setIsMemberMode] = useState<boolean>(
    defaultMemberMode ?? selectedMember !== null
  );
  const [paymentType, setPaymentType] = useState(selectedPaymentType || 'Tunai');

  // Synchronize isMemberMode when selectedMember changes from parent
  useEffect(() => {
    if (selectedMember) {
      setIsMemberMode(true);
    }
  }, [selectedMember]);

  useEffect(() => {
    if (selectedPaymentType && selectedPaymentType !== paymentType) {
      setPaymentType(selectedPaymentType);
    }
  }, [selectedPaymentType]);

  const isNonMember = !isMemberMode || !selectedMember;

  // Auto-reset paymentType to Tunai if non-member
  useEffect(() => {
    if (isNonMember && paymentType !== 'Tunai') {
      setPaymentType('Tunai');
      onPaymentTypeChange?.('Tunai');
    }
  }, [isNonMember, paymentType, onPaymentTypeChange]);

  const subtotal = cart.reduce((acc, item) => acc + (item.price * item.qty), 0);
  const discount = (isMemberMode && selectedMember) ? subtotal * (memberDiscountPercentage / 100) : 0;
  const total = subtotal - discount;

  // Sync selectedMember when switching modes
  const handleSetMemberMode = (mode: boolean) => {
    setIsMemberMode(mode);
    if (!mode) {
      onSelectMember(null);
      setPaymentType('Tunai');
      onPaymentTypeChange?.('Tunai');
    }
  };

  return (
    <aside className="lg:col-span-4 flex flex-col gap-3 sticky top-16">
      <div className="bg-surface-container-lowest border border-outline-variant/50 rounded-xl p-3.5 shadow-sm">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-secondary text-[20px]">badge</span>
            <span className="font-title-sm text-title-sm text-primary">Identitas Anggota Koperasi</span>
          </div>
          <div className="flex items-center gap-1.5">
            {isMemberMode && onRefreshMembers && (
              <button
                type="button"
                onClick={onRefreshMembers}
                disabled={isRefreshingMembers}
                title="Segarkan daftar anggota"
                aria-label="Segarkan daftar anggota"
                className="inline-flex items-center justify-center p-1.5 rounded-lg border border-outline-variant/40 bg-surface-container text-on-surface-variant hover:text-primary hover:border-secondary/60 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingMembers ? 'animate-spin' : ''}`} />
              </button>
            )}
            <div className="inline-flex rounded-lg p-0.5 bg-surface-container border border-outline-variant/30 text-label-sm font-label-sm">
              <button className={`px-2.5 py-1 rounded ${isMemberMode ? 'bg-surface-container-lowest text-primary font-bold shadow-xs' : 'text-on-surface-variant hover:text-primary'}`} onClick={() => handleSetMemberMode(true)}>Anggota</button>
              <button className={`px-2.5 py-1 rounded ${!isMemberMode ? 'bg-surface-container-lowest text-primary font-bold shadow-xs' : 'text-on-surface-variant hover:text-primary'}`} onClick={() => handleSetMemberMode(false)}>Non-Anggota</button>
            </div>
          </div>
        </div>
        <div className={`p-3 rounded-lg bg-surface-container-low border border-secondary/30 relative ${!isMemberMode ? 'opacity-40' : ''}`}>
          <div className="flex items-start justify-between">
            <div className="w-full">
              {isMemberMode ? (
                <PosMemberSearch
                  members={members}
                  selectedMember={selectedMember}
                  onSelectMember={onSelectMember}
                  memberFinancials={memberFinancials}
                  isLoadingFinancials={isLoadingFinancials}
                />
              ) : (
                <div className="text-sm italic text-on-surface-variant py-2 text-center">Pembeli Umum</div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="bg-primary-container text-surface-container-lowest rounded-xl p-4 shadow-lg border border-outline-variant/30 flex flex-col justify-between">
        <div className="my-2">
          <div className="text-label-md font-label-md tracking-widest uppercase text-secondary-fixed font-bold">TOTAL TAGIHAN</div>
          <div className="flex items-baseline gap-1 mt-1">
            <span className="font-mono text-headline-sm text-secondary-fixed">Rp</span>
            <span className="font-mono text-[42px] leading-tight font-extrabold tracking-tight text-surface-container-lowest">{total.toLocaleString('id-ID')}</span>
          </div>
          {isMemberMode && selectedMember && memberDiscountPercentage > 0 && discount > 0 && (
            <div className="text-[12px] text-on-primary-container mt-1 font-mono">
              Hemat Rp {discount.toLocaleString('id-ID')} via Diskon Anggota ({memberDiscountPercentage}%)
            </div>
          )}
        </div>
        <div className="space-y-1.5 pt-3 border-t border-surface-container-lowest/15 text-body-sm font-mono text-surface-container-lowest/90">
          <div className="flex justify-between">
            <span className="text-on-primary-container">Subtotal Kotor ({cart.length} Item):</span>
            <span>Rp {subtotal.toLocaleString('id-ID')}</span>
          </div>
          {discount > 0 && (
            <div className="flex justify-between text-secondary-fixed">
              <span>Diskon Member{memberDiscountPercentage > 0 ? ` (${memberDiscountPercentage}%)` : ''}:</span>
              <span>- Rp {discount.toLocaleString('id-ID')}</span>
            </div>
          )}
        </div>
      </div>

      <div className="bg-surface-container-lowest border border-outline-variant/50 rounded-xl p-3.5 shadow-sm">
        <div className="text-title-sm font-title-sm text-primary mb-2">Metode Pembayaran Cepat</div>
        <div className="grid grid-cols-2 gap-2">
          {['Tunai', 'Potong Simpanan', 'Bon Toko'].map(type => {
            const isNonCash = type !== 'Tunai';
            const isDisabled = isNonCash && isNonMember;

            return (
              <button
                key={type}
                type="button"
                disabled={isDisabled}
                aria-disabled={isDisabled}
                title={isDisabled ? 'Metode pembayaran ini khusus anggota koperasi' : undefined}
                className={`p-2.5 rounded-lg border flex items-center gap-2 font-title-sm text-left transition-all ${
                  isDisabled
                    ? 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700 pointer-events-none'
                    : paymentType === type
                    ? 'border-2 border-secondary bg-surface-container-low text-primary'
                    : 'border-outline-variant/60 bg-surface-container-lowest text-primary hover:border-secondary'
                }`}
                onClick={() => {
                  if (!isDisabled) {
                    setPaymentType(type);
                    onPaymentTypeChange?.(type);
                  }
                }}
              >
                <span className={`material-symbols-outlined text-[22px] ${isDisabled ? 'text-slate-400 dark:text-slate-500' : 'text-secondary'}`}>
                  {type === 'Tunai' ? 'payments' : type === 'Potong Simpanan' ? 'account_balance_wallet' : 'receipt_long'}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-bold leading-tight truncate">{type}</div>
                  {isNonCash && (
                    <div className={`text-[10px] leading-tight mt-0.5 font-medium ${
                      isDisabled 
                        ? 'text-slate-400 dark:text-slate-500 font-normal' 
                        : 'text-secondary font-semibold'
                    }`}>
                      Khusus Anggota
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2 mt-2">
        <button 
          disabled={!isShiftActive || cart.length === 0}
          className={`w-full py-4 px-6 rounded-xl font-headline-sm text-headline-sm flex items-center justify-center gap-2.5 transition-all ${
            !isShiftActive 
              ? 'bg-slate-400 text-slate-200 cursor-not-allowed opacity-60 shadow-none' 
              : cart.length === 0
              ? 'bg-emerald-600/60 text-white cursor-not-allowed shadow-none'
              : 'bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white shadow-md active:scale-[0.98]'
          }`} 
          onClick={() => {
            if (isShiftActive && cart.length > 0) {
              const effectivePaymentType = isNonMember ? 'Tunai' : paymentType;
              onPay(effectivePaymentType);
            }
          }}
        >
          <span className="material-symbols-outlined text-[26px]">point_of_sale</span>
          <span>{isShiftActive ? 'Bayar Transaksi [F9 / Space]' : 'Shift Kasir Belum Buka'}</span>
        </button>
        <div className="grid grid-cols-2 gap-2">
          <button className="py-2.5 px-3 bg-surface-container-lowest border border-outline-variant hover:bg-surface-container text-primary rounded-lg font-title-sm flex items-center justify-center gap-1.5 transition-colors" onClick={onHold}>
            <span className="material-symbols-outlined text-[18px]">pause_circle</span>
            <span>Tahan [F8]</span>
          </button>
          <button className="py-2.5 px-3 bg-surface-container-lowest border border-error/40 hover:bg-error-container/30 text-error rounded-lg font-title-sm flex items-center justify-center gap-1.5 transition-colors" onClick={onReset}>
            <span className="material-symbols-outlined text-[18px]">cancel</span>
            <span>Batal [Esc]</span>
          </button>
        </div>
        {parkedCount > 0 && onOpenParked && (
          <button
            type="button"
            className="w-full py-2.5 px-3 bg-amber-100 hover:bg-amber-200 dark:bg-amber-950/60 dark:hover:bg-amber-900/80 text-amber-950 dark:text-amber-100 font-semibold border border-amber-300 dark:border-amber-700/60 rounded-lg text-xs flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
            onClick={onOpenParked}
          >
            <span className="material-symbols-outlined text-[18px] text-amber-800 dark:text-amber-300">inventory_2</span>
            <span className="flex items-center gap-1.5">
              <span>Ada</span>
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-amber-800 text-white dark:bg-amber-400 dark:text-amber-950 font-bold text-[11px]">
                {parkedCount}
              </span>
              <span>Belanja Ditahan (Klik untuk Muat)</span>
            </span>
          </button>
        )}
      </div>
    </aside>
  );
}