import React from 'react';
import { KoperasiProfile, DEFAULT_KOPERASI_PROFILE } from '../../services/settingsService';

export interface ZReportSlipProps {
  id?: string;
  className?: string;
  shiftNumber: string;
  cashierName?: string;
  openedAtText: string;
  closedAtText: string;
  statusText?: string;
  isShiftOpen?: boolean;
  transactionCount?: number;
  initialCash: number;
  cashSales: number;
  depositSales?: number;
  creditSales?: number;
  totalSales?: number;
  expectedCash: number;
  actualCash: number;
  difference: number;
  notes?: string | null;
  koperasiProfile?: Partial<KoperasiProfile>;
  footerNote?: string;
}

function formatRp(val: number): string {
  const num = Number.isFinite(val) ? Math.round(val) : 0;
  if (num < 0) {
    return `-Rp ${Math.abs(num).toLocaleString('id-ID')}`;
  }
  return `Rp ${num.toLocaleString('id-ID')}`;
}

function sanitizeAmount(val?: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 0;
  return Math.max(0, val);
}

/**
 * Reusable thermal-friendly (80mm) Z-Report slip showing both physical drawer
 * cash reconciliation and complete payment method recap (Tunai, Potong Simpanan,
 * Bon Toko, Subtotal Non-Tunai, and Total Omzet Shift).
 */
export const ZReportSlip: React.FC<ZReportSlipProps> = ({
  id,
  className = '',
  shiftNumber,
  cashierName,
  openedAtText,
  closedAtText,
  statusText,
  isShiftOpen = false,
  transactionCount,
  initialCash,
  cashSales,
  depositSales = 0,
  creditSales = 0,
  totalSales,
  expectedCash,
  actualCash,
  difference,
  notes,
  koperasiProfile,
  footerNote = 'Dicetak dari Sistem SIMKOP',
}) => {
  const profile = {
    ...DEFAULT_KOPERASI_PROFILE,
    ...koperasiProfile,
  };

  const safeInitialCash = sanitizeAmount(initialCash);
  const safeCashSales = sanitizeAmount(cashSales);
  const safeDepositSales = sanitizeAmount(depositSales);
  const safeCreditSales = sanitizeAmount(creditSales);
  const nonCashSales = safeDepositSales + safeCreditSales;
  const computedTotalSales =
    typeof totalSales === 'number' && Number.isFinite(totalSales)
      ? Math.max(0, totalSales)
      : safeCashSales + nonCashSales;
  const safeExpectedCash = Number.isFinite(expectedCash) ? expectedCash : safeInitialCash + safeCashSales;
  const safeActualCash = Number.isFinite(actualCash) ? actualCash : 0;
  const safeDifference = Number.isFinite(difference) ? difference : 0;

  const diffLabel =
    safeDifference === 0
      ? 'Rp 0 (SEIMBANG)'
      : `${safeDifference > 0 ? '+' : ''}${formatRp(safeDifference)}`;

  return (
    <div id={id} className={className}>
      {/* Header Koperasi & Judul */}
      <div className="text-center pb-2.5 border-b border-dashed border-black space-y-1">
        <div className="font-bold text-[14px] uppercase">
          {profile.nama_koperasi || 'KOPERASI SIMKOP'}
        </div>
        <div className="text-[10px]">
          {profile.alamat || 'Unit Usaha Pertokoan Retail'}
        </div>
        {profile.telepon && <div className="text-[10px]">Telp: {profile.telepon}</div>}
        <div className="font-bold text-[11px] pt-1 uppercase">
          STRUK TUTUP KASIR (Z-REPORT)
        </div>
      </div>

      {/* Meta Shift */}
      <div className="py-2 border-b border-dashed border-black space-y-0.5 text-[10px]">
        <div className="flex justify-between gap-2">
          <span>No. Shift:</span>
          <span className="font-bold">{shiftNumber}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Kasir:</span>
          <span>{cashierName || 'Kasir POS'}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Waktu Buka:</span>
          <span>{openedAtText}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Waktu Tutup:</span>
          <span>{closedAtText}</span>
        </div>
        {statusText && (
          <div className="flex justify-between gap-2">
            <span>Status:</span>
            <span className="uppercase font-bold">{statusText}</span>
          </div>
        )}
        {typeof transactionCount === 'number' && (
          <div className="flex justify-between gap-2">
            <span>Jml Transaksi:</span>
            <span>{transactionCount} Transaksi</span>
          </div>
        )}
      </div>

      {/* Section 1: Rekonsiliasi Kas Laci (Tunai) */}
      <div className="py-2 border-b border-dashed border-black space-y-1 text-[10px]">
        <div className="font-bold uppercase">Rekonsiliasi Kas Laci (Tunai)</div>
        <div className="flex justify-between gap-2">
          <span>Modal Awal Kas:</span>
          <span>{formatRp(safeInitialCash)}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>{isShiftOpen ? 'Penjualan Tunai Berjalan (+):' : 'Penjualan Tunai (+):'}</span>
          <span>+{formatRp(safeCashSales)}</span>
        </div>
        <div className="flex justify-between gap-2 font-bold pt-1 border-t border-dotted border-black">
          <span>Estimasi Kas Laci (Expected):</span>
          <span>{formatRp(safeExpectedCash)}</span>
        </div>
        <div className="flex justify-between gap-2 font-bold">
          <span>Uang Fisik Laci (Actual):</span>
          {isShiftOpen ? (
            <span className="italic font-normal">Belum Tutup Kasir</span>
          ) : (
            <span>{formatRp(safeActualCash)}</span>
          )}
        </div>
        <div className="flex justify-between gap-2 font-bold pt-1 border-t border-dotted border-black">
          <span>SELISIH KAS:</span>
          {isShiftOpen ? (
            <span className="font-normal">- (Sesi Aktif)</span>
          ) : (
            <span className={safeDifference < 0 ? 'text-red-700 print:text-black' : ''}>
              {diffLabel}
            </span>
          )}
        </div>
      </div>

      {/* Section 2: Rekap Metode Bayar & Omzet Shift (Selalu Ditampilkan) */}
      <div className="py-2 border-b border-dashed border-black space-y-1 text-[10px]">
        <div className="font-bold uppercase">Rekap Metode Bayar &amp; Omzet Shift</div>
        <div className="flex justify-between gap-2">
          <span>Tunai:</span>
          <span>{formatRp(safeCashSales)}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Potong Simpanan:</span>
          <span>{formatRp(safeDepositSales)}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Bon Toko:</span>
          <span>{formatRp(safeCreditSales)}</span>
        </div>
        <div className="flex justify-between gap-2 pt-1 border-t border-dotted border-black">
          <span>Subtotal Non-Tunai:</span>
          <span>{formatRp(nonCashSales)}</span>
        </div>
        <div className="flex justify-between gap-2 font-bold pt-1 border-t border-dotted border-black text-[11px]">
          <span>TOTAL OMZET SHIFT:</span>
          <span>{formatRp(computedTotalSales)}</span>
        </div>
      </div>

      {/* Catatan Shift */}
      {notes && notes.trim().length > 0 && (
        <div className="py-2 border-b border-dashed border-black text-[10px]">
          <span className="font-bold">Catatan:</span> {notes}
        </div>
      )}

      {/* Tanda Tangan */}
      <div className="pt-4 grid grid-cols-2 text-center text-[10px] gap-4">
        <div>
          <p>Kasir Bertugas,</p>
          <div className="h-10"></div>
          <p className="border-t border-black pt-1">({cashierName || 'Kasir POS'})</p>
        </div>
        <div>
          <p>Supervisor / Pengurus,</p>
          <div className="h-10"></div>
          <p className="border-t border-black pt-1">( ........................... )</p>
        </div>
      </div>

      <div className="text-center pt-3 text-[9px] italic">
        {footerNote}
      </div>
    </div>
  );
};

export default ZReportSlip;
