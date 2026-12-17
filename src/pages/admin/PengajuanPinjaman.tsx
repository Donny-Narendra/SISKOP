import React, { useState, useEffect, useCallback } from 'react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import {
  loanService,
  getRealtimeMemberLoans,
  MIN_REMAINING_THP,
  calculateTHPEligibility,
  getLoanSettings,
  formatLoanTypeDisplayName,
  isGoodsMarkupLoanType,
  calculateGoodsMarkupScheduleSplit,
  isRunningLoanStatus,
  computeRealRemainingPrincipal,
  computeEarliestUnpaidScheduleInfo
} from '../../services/loanService';
import { getLoanTypes, LoanType, FinancingScheme } from '../../services/koperasiService';
import { extractMemberTHP, getSyncedActiveMembers, isActiveSyncedMember } from '../../services/memberService';
import {
  getMemberLebaranRates,
  loadSavingsRateConfig,
  resolveMemberSavingsRate
} from '../../services/savingsRateService';
import {
  getServerSyncVersions,
  type SyncVersionsResponse,
} from '../../utils/masterSyncCache';
import {
  addFlexibleCredit,
  cancelFlexibleCreditInstallment,
  getRealtimeMemberFlexibleCredits,
  isFlexibleCreditOverdue,
  parseFlexibleCreditOverdueError,
  payFlexibleCreditInstallment,
  type FlexibleCreditRecord,
} from '../../services/flexibleCreditService';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { useFeedback, type FeedbackContextType } from '../../context/FeedbackContext';
import {
  Loader2,
  Plus,
  Calculator,
  AlertCircle,
  CheckCircle,
  RefreshCw,
  Calendar,
  AlertTriangle,
  ShieldCheck,
  Banknote,
  RotateCcw,
} from 'lucide-react';
import MemberSelectAutosuggest from '../../components/common/MemberSelectAutosuggest';
import { DEFAULT_MAX_LOAN_AGE_YEARS, validateMaxLoanAge } from '../../utils/loanEligibility';

function useOptionalFeedback(): FeedbackContextType | null {
  try {
    return useFeedback();
  } catch {
    return null;
  }
}

function getBayarSendiriDueStatus(
  dueDate: string | null | undefined,
  remainingBalance: number,
  status: 'ACTIVE' | 'PAID',
  refDate: string
): { tone: 'paid' | 'overdue' | 'due_soon' | 'normal'; text: string } {
  if (status === 'PAID' || remainingBalance <= 0) {
    return { tone: 'paid', text: 'Lunas' };
  }
  const cleanDue = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDue)) {
    return { tone: 'normal', text: 'Aktif' };
  }
  const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(refDate) ? refDate : getTodayLocalIso();
  const [ry, rm, rd] = baseDate.split('-').map(Number);
  const [dy, dm, dd] = cleanDue.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(dy, dm - 1, dd) - Date.UTC(ry, rm - 1, rd)) / 86_400_000
  );
  if (diffDays < 0) {
    return { tone: 'overdue', text: `Overdue ${Math.abs(diffDays)} hr` };
  }
  if (diffDays <= 7) {
    return {
      tone: 'due_soon',
      text: diffDays === 0 ? 'Jatuh Tempo Hari Ini' : `Jatuh Tempo ${diffDays} hr`,
    };
  }
  return { tone: 'normal', text: 'Aktif' };
}

export const formatCurrency = (val: number) => {
  return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(val);
};

const ID_MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

export const getTodayLocalIso = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const isBackdatedLoanDate = (
  dateStr?: string | null,
  referenceDate: Date = new Date()
): boolean => {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return false;
  const [yStr, mStr] = dateStr.trim().split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m) return false;
  const refY = referenceDate.getFullYear();
  const refM = referenceDate.getMonth() + 1;
  return y < refY || (y === refY && m < refM);
};

export const formatMonthOffsetLabel = (
  loanDate: string,
  offsetMonths: number
): string | null => {
  if (!loanDate || !/^\d{4}-\d{2}-\d{2}$/.test(loanDate.trim())) return null;
  const [yStr, mStr, dStr] = loanDate.trim().split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!y || !m || !d) return null;
  const totalMonths = y * 12 + (m - 1) + offsetMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIdx = ((totalMonths % 12) + 12) % 12;
  return `${ID_MONTH_NAMES[targetMonthIdx]} ${targetYear}`;
};

export const computeInstallmentScheduleRange = (
  loanDate: string,
  tenor: number
): { firstMonthLabel: string; lastMonthLabel: string } | null => {
  const safeTenor = Math.floor(Number(tenor) || 0);
  if (safeTenor < 1) return null;
  const firstMonthLabel = formatMonthOffsetLabel(loanDate, 1);
  const lastMonthLabel = formatMonthOffsetLabel(loanDate, safeTenor);
  if (!firstMonthLabel || !lastMonthLabel) return null;
  return { firstMonthLabel, lastMonthLabel };
};

const formatDisplayLoanDate = (dateStr?: string): string => {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return '-';
  const [yStr, mStr, dStr] = dateStr.trim().split('-');
  const mIdx = Number(mStr) - 1;
  return `${dStr} ${ID_MONTH_NAMES[mIdx] || mStr} ${yStr}`;
};

export const calculateAvailableTenors = (maxTenor?: number): number[] => {
  if (typeof maxTenor !== 'number' || maxTenor <= 0) return [];
  if (maxTenor < 6) return [maxTenor];
  const tenors: number[] = [];
  for (let t = 6; t <= maxTenor; t += 6) {
    tenors.push(t);
  }
  return tenors.length > 0 ? tenors : [6];
};

export function isActiveApplicantMember(member: {
  status?: string | null;
  membership_status?: string | null;
}): boolean {
  return isActiveSyncedMember(member);
}

export async function fetchSyncedActiveLoanApplicants(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}) {
  return getSyncedActiveMembers({
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
  });
}

export async function fetchSyncedActiveLoanTypes(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}): Promise<LoanType[]> {
  const allTypes = await getLoanTypes({
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
  });
  return allTypes.filter((lt) => Boolean(lt.is_active));
}

export interface ActiveLoanBreakdownItem {
  id: string;
  loanNumber: string;
  loanTypeId?: string;
  loanTypeCode?: string;
  typeName: string;
  tenor: number;
  monthlyInstallment: number;
  remainingPrincipal: number;
  unpaidCount?: number;
  earliestUnpaidPeriodLabel?: string | null;
  minAllowedDateIso?: string | null;
  minAllowedDateLabel?: string | null;
}

export interface SimulationSelectedMember {
  nama?: string;
  name?: string;
  nrp?: string;
  nomor_referensi?: string | number | null;
  satker?: string | null;
}

export interface SimulationPanelProps {
  thpData: {
    master_thp: number;
    active_installments: number;
    angsuran_lain_lain?: number;
    savings_deduction?: number;
    remaining_thp: number;
  } | null;
  selectedMember?: SimulationSelectedMember | null;
  activeLoanBreakdown?: ActiveLoanBreakdownItem[];
  sameTypeActiveLoans?: ActiveLoanBreakdownItem[];
  selectedLoanTypeName?: string;
  newInstallment: number;
  amount?: number | '';
  tenor?: number | '';
  onSelectTenor?: (tenor: number) => void;
  maxTenor?: number;
  minRemainingThp?: number;
  isGoodsMarkup?: boolean;
  itemDescription?: string;
  costPrice?: number;
  markupAmount?: number;
  loanDate?: string;
}

export function SimulationPanel({
  thpData,
  selectedMember = null,
  activeLoanBreakdown = [],
  sameTypeActiveLoans = [],
  selectedLoanTypeName,
  newInstallment,
  amount,
  tenor,
  onSelectTenor,
  maxTenor,
  minRemainingThp = MIN_REMAINING_THP,
  isGoodsMarkup = false,
  itemDescription,
  costPrice,
  markupAmount,
  loanDate
}: SimulationPanelProps) {
  const externalInstallments = Number(thpData?.angsuran_lain_lain ?? 0);
  const sameTypeLoanIds = new Set(sameTypeActiveLoans.map((l) => l.id));
  const sameTypeSettlementTotal = sameTypeActiveLoans.reduce(
    (sum, item) => sum + Number(item.remainingPrincipal || 0),
    0
  );
  const replacedMonthlyInstallment = sameTypeActiveLoans.reduce(
    (sum, item) => sum + Number(item.monthlyInstallment || 0),
    0
  );
  const baseRemainingThp = thpData
    ? (thpData.angsuran_lain_lain !== undefined
        ? thpData.master_thp - thpData.active_installments - externalInstallments - (thpData.savings_deduction || 0)
        : thpData.remaining_thp)
    : 0;
  // Cicilan kontrak lama sejenis dikecualikan karena digantikan oleh angsuran pinjaman baru
  const currentRemainingThp = baseRemainingThp + replacedMonthlyInstallment;
  const effectiveExistingInstallments = thpData
    ? Math.max(0, thpData.active_installments - replacedMonthlyInstallment)
    : 0;
  const grossDisbursementBase = isGoodsMarkup
    ? Number(costPrice || 0)
    : Number(amount || 0);
  const netDisbursedToMember = Math.max(0, grossDisbursementBase - sameTypeSettlementTotal);
  const isTopUpValid =
    sameTypeSettlementTotal === 0 || grossDisbursementBase > sameTypeSettlementTotal;

  const eligibility = thpData 
    ? calculateTHPEligibility(currentRemainingThp, newInstallment, minRemainingThp)
    : { finalRemainingThp: 0, isEligible: false, shortfall: minRemainingThp };

  // Helper mencari tenor yang memenuhi syarat kelayakan (THP >= minRemainingThp)
  // Bersumber dinamis dari master produk pinjaman (default hingga 36 bulan jika standalone)
  const effectiveMaxTenor = typeof maxTenor === 'number' ? maxTenor : 36;
  const availableTenors = calculateAvailableTenors(effectiveMaxTenor);
  let recommendedTenor: number | null = null;
  const firstInstallmentMonth = loanDate ? formatMonthOffsetLabel(loanDate, 1) : null;
  const scheduleRange =
    loanDate && Number(tenor) > 0
      ? computeInstallmentScheduleRange(loanDate, Number(tenor))
      : null;
  const isBackdated = isBackdatedLoanDate(loanDate);

  const principal = typeof amount === 'number' && amount > 0
    ? amount
    : (newInstallment > 0 && typeof tenor === 'number' && tenor > 0 ? newInstallment * tenor : 0);

  if (!eligibility.isEligible && thpData && principal > 0) {
    const currentTenorNum = typeof tenor === 'number' ? tenor : 0;
    const viable = availableTenors.filter(t => {
      const monthly = principal / t;
      return (currentRemainingThp - monthly) >= minRemainingThp;
    });

    const higherViable = viable.find(t => t > currentTenorNum);
    recommendedTenor = higherViable || (viable.length > 0 ? viable[0] : null);
  }

  return (
    <div className="bg-gray-50 rounded-xl border border-gray-200 p-6 sticky top-6">
      <h3 data-origin-static="true" className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
        <Calculator className="w-5 h-5 text-blue-600" />
        Simulasi & Kelayakan
      </h3>

      {!thpData ? (
        <p data-origin-static="true" className="text-sm text-gray-500 text-center py-8">
          Pilih anggota terlebih dahulu untuk melihat kelayakan THP.
        </p>
      ) : (
        <div className="space-y-4 text-sm">
          {selectedMember && (
            <DataOriginScope
              source={selectedMember}
              data-testid="simulation-member-identity"
              className="p-3 rounded-lg bg-white border border-slate-200 space-y-1.5 text-xs"
            >
              <div className="font-semibold text-slate-900 text-sm truncate">
                {selectedMember.nama || selectedMember.name || '-'}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-mono font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/70 px-1.5 py-0.5 rounded">
                  No. Ref:{' '}
                  {selectedMember.nomor_referensi !== null &&
                  selectedMember.nomor_referensi !== undefined &&
                  String(selectedMember.nomor_referensi).trim() !== ''
                    ? String(selectedMember.nomor_referensi).trim()
                    : '-'}
                </span>
                <span className="font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">
                  NRP: {selectedMember.nrp || '-'}
                </span>
                {selectedMember.satker && String(selectedMember.satker).trim() ? (
                  <span className="font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70 px-2 py-0.5 rounded-full">
                    Satker: {String(selectedMember.satker).trim()}
                  </span>
                ) : (
                  <span className="text-slate-500">Satker: -</span>
                )}
              </div>
            </DataOriginScope>
          )}
          <div className="flex justify-between pb-2 border-b border-gray-200">
            <span data-origin-static="true" className="text-gray-600">Gaji Pokok (Master THP)</span>
            <DataOriginValue origin="D1_LIVE" className="font-semibold">
              {formatCurrency(thpData.master_thp)}
            </DataOriginValue>
          </div>
          <div className="py-2.5 border-b border-gray-200 space-y-1.5">
            <div className="flex items-center justify-between text-sm">
              <span data-origin-static="true" className="text-rose-600 font-medium">
                {replacedMonthlyInstallment > 0 ? 'Cicilan Berjalan (Jenis Lain)' : 'Cicilan Berjalan'}
              </span>
              <DataOriginValue origin="D1_LIVE" className="text-rose-600 font-semibold tabular-nums">
                - {formatCurrency(effectiveExistingInstallments)}
              </DataOriginValue>
            </div>

            {activeLoanBreakdown.length > 0 && (
              <DataOriginScope origin="D1_LIVE" className="pl-2.5 border-l-2 border-rose-200 space-y-1 pt-0.5">
                {activeLoanBreakdown.map((item) => {
                  const isReplaced = sameTypeLoanIds.has(item.id);
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center justify-between text-[11px] gap-2 ${
                        isReplaced ? 'text-indigo-600 line-through opacity-75' : 'text-slate-600'
                      }`}
                    >
                      <div className="truncate">
                        <span className="font-semibold">{item.typeName}</span>
                        <span className="ml-1 opacity-75">
                          ({item.loanNumber} • {item.tenor} Bln)
                        </span>
                        {isReplaced && (
                          <span data-origin-static="true" className="ml-1 no-underline inline-block font-semibold text-indigo-700">
                            [Dilunasi Top-Up]
                          </span>
                        )}
                      </div>
                      <span className="font-medium shrink-0 tabular-nums">
                        Rp {item.monthlyInstallment.toLocaleString('id-ID')}/bln
                      </span>
                    </div>
                  );
                })}
              </DataOriginScope>
            )}
          </div>
          <div className="flex items-center justify-between text-sm py-2 border-b border-slate-100">
            <span data-origin-static="true" className="text-rose-600 font-medium">Angsuran Lain-lain</span>
            <DataOriginValue origin="D1_LIVE" className="font-semibold text-rose-600 tabular-nums">
              - Rp {externalInstallments.toLocaleString('id-ID')}
            </DataOriginValue>
          </div>
          <div className="flex justify-between pb-2 border-b border-gray-200">
            <span data-origin-static="true" className="text-gray-600">Iuran Simpanan Rutin</span>
            <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-medium text-rose-600">
              - {formatCurrency(thpData.savings_deduction || 0)}
            </DataOriginValue>
          </div>
          <div className="flex justify-between pb-2 border-b border-gray-200">
            <span data-origin-static="true" className="font-medium text-gray-700">Sisa THP Saat Ini</span>
            <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold text-gray-900">
              {formatCurrency(currentRemainingThp)}
            </DataOriginValue>
          </div>

          <div className="pt-4">
            {isGoodsMarkup && Number(costPrice || 0) > 0 && (
              <div className="mb-3 p-3 rounded-lg bg-teal-50/80 border border-teal-200 text-xs space-y-1">
                <div data-origin-static="true" className="font-bold text-teal-900">
                  Skema Pembiayaan Barang (Markup Margin)
                </div>
                {itemDescription && (
                  <div className="text-teal-800 truncate">
                    <span data-origin-static="true">Barang:</span> <strong>{itemDescription}</strong>
                  </div>
                )}
                <div className="flex justify-between text-teal-700">
                  <span data-origin-static="true">Harga Modal Supplier:</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold">
                    {formatCurrency(Number(costPrice || 0))}
                  </DataOriginValue>
                </div>
                <div className="flex justify-between text-teal-700">
                  <span data-origin-static="true">Margin Keuntungan:</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold">
                    {formatCurrency(Number(markupAmount || 0))}
                  </DataOriginValue>
                </div>
                <div className="flex justify-between text-teal-900 font-bold pt-1 border-t border-teal-200">
                  <span data-origin-static="true">Harga Jual Akad:</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED">
                    {formatCurrency(Number(costPrice || 0) + Number(markupAmount || 0))}
                  </DataOriginValue>
                </div>
              </div>
            )}
            <div className="flex justify-between pb-2 border-b border-gray-200 text-orange-600 font-medium">
              <span data-origin-static="true">Estimasi Cicilan Baru</span>
              <DataOriginValue origin="VIRTUAL_COMPUTED">
                - {formatCurrency(newInstallment)}
              </DataOriginValue>
            </div>
          </div>

          <div className="flex justify-between py-2 text-base">
            <span data-origin-static="true" className="font-bold text-gray-900">Sisa THP Akhir</span>
            <DataOriginValue
              origin="VIRTUAL_COMPUTED"
              className={`font-bold font-mono ${eligibility.isEligible ? 'text-green-600' : 'text-red-600'}`}
            >
              {formatCurrency(eligibility.finalRemainingThp)}
            </DataOriginValue>
          </div>

          {sameTypeSettlementTotal > 0 && (
            <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 space-y-2 text-xs">
              <div data-origin-static="true" className="font-bold text-indigo-900">
                Mode Perpanjangan / Top-Up ({selectedLoanTypeName || sameTypeActiveLoans[0]?.typeName || 'Sejenis'})
              </div>
              <p data-origin-static="true" className="text-indigo-700 leading-relaxed">
                <strong>Pemotongan Pelunasan Pinjaman Lama Sejenis</strong> — pinjaman berjalan sejenis milik anggota akan otomatis dilunasi sampai angsuran terakhir dari pencairan pinjaman baru ini:
              </p>
              <div className="space-y-1 pt-1 border-t border-indigo-200/70">
                <div className="flex justify-between text-slate-700">
                  <span data-origin-static="true">Nilai Pencairan Pinjaman Baru:</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold">
                    Rp {grossDisbursementBase.toLocaleString('id-ID')}
                  </DataOriginValue>
                </div>
                {sameTypeActiveLoans.map((oldLoan) => (
                  <div key={oldLoan.id} className="flex justify-between text-rose-700">
                    <span data-origin-static="true">
                      Potongan Pelunasan {oldLoan.loanNumber}:
                      {Number(oldLoan.unpaidCount || 0) > 0 && (
                        <span className="ml-1 text-[11px] font-medium opacity-85">
                          ({oldLoan.unpaidCount} termin)
                        </span>
                      )}
                    </span>
                    <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold">
                      - Rp {Number(oldLoan.remainingPrincipal).toLocaleString('id-ID')}
                    </DataOriginValue>
                  </div>
                ))}
                <div className="flex justify-between text-emerald-800 font-bold pt-1 border-t border-indigo-200">
                  <span data-origin-static="true">Sisa Uang Diterima Peminjam:</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED">
                    Rp {netDisbursedToMember.toLocaleString('id-ID')}
                  </DataOriginValue>
                </div>
              </div>
              {!isTopUpValid && grossDisbursementBase > 0 && (
                <p className="text-rose-600 font-semibold pt-1">
                  {isGoodsMarkup
                    ? `Harga modal / nilai pencairan baru harus lebih besar dari sisa pinjaman lama (Rp ${sameTypeSettlementTotal.toLocaleString('id-ID')}).`
                    : `Plafon pinjaman baru harus lebih besar dari sisa pinjaman lama (Rp ${sameTypeSettlementTotal.toLocaleString('id-ID')}).`}
                </p>
              )}
            </div>
          )}

          {loanDate && firstInstallmentMonth && (
            <div className="p-3 rounded-xl bg-slate-100/80 border border-slate-200 space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span data-origin-static="true">Tgl Pengajuan / Pencairan</span>
                <span className="font-semibold text-slate-900">{formatDisplayLoanDate(loanDate)}</span>
              </div>
              {scheduleRange ? (
                <>
                  <div className="flex justify-between text-slate-600">
                    <span data-origin-static="true">Mulai Angsuran Ke-1</span>
                    <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold text-blue-700">
                      {scheduleRange.firstMonthLabel}
                    </DataOriginValue>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span data-origin-static="true">Angsuran Terakhir (Ke-{Number(tenor)})</span>
                    <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold text-slate-800">
                      {scheduleRange.lastMonthLabel}
                    </DataOriginValue>
                  </div>
                </>
              ) : (
                <div className="flex justify-between text-slate-600">
                  <span data-origin-static="true">Mulai Angsuran Ke-1</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold text-blue-700">
                    {firstInstallmentMonth}
                  </DataOriginValue>
                </div>
              )}
              {isBackdated && (
                <div className="mt-1.5 p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 leading-relaxed">
                  <strong>Mode Pendataan Susulan / Audit:</strong> Jadwal angsuran pertama akan dimulai pada{' '}
                  <strong>{firstInstallmentMonth}</strong>.
                </div>
              )}
            </div>
          )}

          {eligibility.isEligible ? (
            <div className="mt-4 p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-3 text-emerald-800 text-xs sm:text-sm">
              <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-emerald-900">Memenuhi Syarat</p>
                <p className="text-emerald-700 text-xs">
                  Sisa THP setelah pemotongan ({formatCurrency(eligibility.finalRemainingThp)}) berada di atas batas minimum {formatCurrency(minRemainingThp)}.
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-4 p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-3 text-rose-700 text-xs sm:text-sm">
              <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold text-rose-800">
                  Tidak Memenuhi Syarat Batas Minimum THP
                </p>
                <p className="text-rose-600 leading-relaxed">
                  Sisa THP setelah pemotongan diperkirakan hanya{' '}
                  <strong className="font-bold text-rose-700 font-mono">
                    {formatCurrency(eligibility.finalRemainingThp)}
                  </strong>
                  {' '}(kurang{' '}
                  <strong className="font-bold text-rose-700 font-mono">
                    {formatCurrency(eligibility.shortfall)}
                  </strong>
                  {' '}dari batas minimum {formatCurrency(minRemainingThp)}).
                </p>
                {recommendedTenor && (
                  <div className="mt-2.5 pt-2 border-t border-rose-200/80 text-rose-800">
                    <div className="font-medium text-xs sm:text-sm text-amber-900 bg-amber-50/80 p-2.5 rounded-lg border border-amber-200/70">
                      💡 <strong>Rekomendasi:</strong> Pilih tenor {recommendedTenor} bulan atau lebih agar cicilan per bulan menjadi lebih ringan dan memenuhi syarat sisa THP minimal {formatCurrency(minRemainingThp)}.
                      {onSelectTenor && (
                        <button
                          type="button"
                          onClick={() => onSelectTenor(recommendedTenor!)}
                          className="mt-1.5 block text-xs font-semibold text-blue-700 hover:text-blue-800 underline cursor-pointer"
                        >
                          Terapkan Tenor {recommendedTenor} Bulan
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {thpData.master_thp === 0 && (
                  <p className="text-[11px] text-rose-500 italic mt-1.5 pt-1 border-t border-rose-200/60">
                    * Catatan: Data Master THP anggota ini masih Rp 0 di sistem. Silakan update THP anggota terlebih dahulu melalui menu Import Gaji atau Manajemen Anggota.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export async function submitLoanApplication(
  selectedAnggota: string,
  purpose: string,
  amount: number | '',
  tenor: number | '',
  selectedLoanTypeId: string,
  maxTenor: number,
  minThreshold?: number,
  topUpOptions?: {
    refinancedLoanId?: string | null;
    topupSettlementAmount?: number;
    replacedMonthlyInstallment?: number;
    minAllowedDateIso?: string | null;
    prevalidatedRemainingThp?: number;
  },
  goodsOptions?: {
    financingScheme?: FinancingScheme;
    itemDescription?: string;
    costPrice?: number;
    markupAmount?: number;
  },
  transactionDate?: string,
  loanTypeCode?: string
) {
  const cleanLoanTypeCode =
    typeof loanTypeCode === 'string' && loanTypeCode.trim()
      ? loanTypeCode.trim().toUpperCase()
      : undefined;

  if (
    cleanLoanTypeCode === 'BAYAR_SENDIRI' ||
    String(selectedLoanTypeId || '').trim().toUpperCase() === 'BAYAR_SENDIRI'
  ) {
    throw new Error(
      'Pinjaman BAYAR_SENDIRI diproses melalui Mesin 3 (Piutang Bergulir) via flexibleCreditService, bukan melalui /api/loans.'
    );
  }

  const isGoodsMarkup = goodsOptions?.financingScheme === 'GOODS_MARKUP';

  if (isGoodsMarkup) {
    const itemDesc = String(goodsOptions?.itemDescription || '').trim();
    const cost = Math.round(Number(goodsOptions?.costPrice || 0));
    const margin = Math.round(Number(goodsOptions?.markupAmount ?? 0));
    if (!selectedAnggota || !selectedLoanTypeId || !tenor || !itemDesc || cost <= 0 || margin < 0) {
      throw new Error('Silakan lengkapi nama barang, harga modal supplier, margin, dan tenor pembiayaan barang.');
    }
  } else if (!selectedAnggota || !purpose || !amount || !tenor || !selectedLoanTypeId) {
    throw new Error('Silakan lengkapi seluruh kolom formulir termasuk jenis pinjaman.');
  }

  if (Number(tenor) < 1) {
    throw new Error('Masukkan minimal 1 bulan tenor pinjaman.');
  }

  if (Number(tenor) > maxTenor) {
    throw new Error(`Tenor yang dipilih (${tenor} bulan) melebihi batas maksimal ${maxTenor} bulan untuk jenis pinjaman ini.`);
  }

  const trimmedTxDate = typeof transactionDate === 'string' ? transactionDate.trim() : '';

  if (isGoodsMarkup) {
    const totalAkad = Math.round(Number(goodsOptions?.costPrice || 0)) + Math.round(Number(goodsOptions?.markupAmount ?? 0));
    const effectivePurpose = purpose.trim() || `Pembiayaan Barang: ${String(goodsOptions?.itemDescription || '').trim()}`;
    if (cleanLoanTypeCode) {
      return await loanService.applyLoan(
        selectedAnggota,
        effectivePurpose,
        totalAkad,
        Number(tenor),
        selectedLoanTypeId,
        minThreshold ?? MIN_REMAINING_THP,
        topUpOptions,
        goodsOptions,
        trimmedTxDate || undefined,
        cleanLoanTypeCode
      );
    }
    return trimmedTxDate
      ? await loanService.applyLoan(
          selectedAnggota,
          effectivePurpose,
          totalAkad,
          Number(tenor),
          selectedLoanTypeId,
          minThreshold ?? MIN_REMAINING_THP,
          topUpOptions,
          goodsOptions,
          trimmedTxDate
        )
      : await loanService.applyLoan(
          selectedAnggota,
          effectivePurpose,
          totalAkad,
          Number(tenor),
          selectedLoanTypeId,
          minThreshold ?? MIN_REMAINING_THP,
          topUpOptions,
          goodsOptions
        );
  }

  if (cleanLoanTypeCode) {
    return await loanService.applyLoan(
      selectedAnggota,
      purpose,
      Number(amount),
      Number(tenor),
      selectedLoanTypeId,
      minThreshold ?? MIN_REMAINING_THP,
      topUpOptions,
      undefined,
      trimmedTxDate || undefined,
      cleanLoanTypeCode
    );
  }

  if (trimmedTxDate) {
    return await loanService.applyLoan(
      selectedAnggota,
      purpose,
      Number(amount),
      Number(tenor),
      selectedLoanTypeId,
      minThreshold ?? MIN_REMAINING_THP,
      topUpOptions,
      undefined,
      trimmedTxDate
    );
  }

  if (topUpOptions) {
    return await loanService.applyLoan(
      selectedAnggota,
      purpose,
      Number(amount),
      Number(tenor),
      selectedLoanTypeId,
      minThreshold ?? MIN_REMAINING_THP,
      topUpOptions
    );
  }

  return minThreshold !== undefined
    ? await loanService.applyLoan(selectedAnggota, purpose, Number(amount), Number(tenor), selectedLoanTypeId, minThreshold)
    : await loanService.applyLoan(selectedAnggota, purpose, Number(amount), Number(tenor), selectedLoanTypeId);
}

export interface PengajuanPinjamanProps {
  initialAnggotaList?: any[];
  initialSelectedAnggota?: string;
  initialThpData?: {
    master_thp: number;
    active_installments: number;
    angsuran_lain_lain?: number;
    savings_deduction?: number;
    remaining_thp: number;
  } | null;
  initialAmount?: number | '';
  initialTenor?: number | '';
  initialTenorMode?: 'PRESET' | 'CUSTOM';
  initialCustomTenorInput?: string;
  initialPurpose?: string;
  initialLoanTypes?: LoanType[];
  initialSelectedLoanTypeId?: string;
  initialMinRemainingThp?: number;
  initialMaxLoanAgeYears?: number;
  initialItemDescription?: string;
  initialCostPrice?: number | '';
  initialMarkupMode?: 'AMOUNT' | 'PERCENT';
  initialMarkupAmount?: number | '';
  initialMarkupPercent?: number | '';
  initialActiveLoanBreakdown?: ActiveLoanBreakdownItem[];
  initialLoanDate?: string;
  initialBayarSendiriCredits?: FlexibleCreditRecord[];
}

export default function PengajuanPinjaman({
  initialAnggotaList,
  initialSelectedAnggota,
  initialThpData,
  initialAmount,
  initialTenor,
  initialTenorMode,
  initialCustomTenorInput,
  initialPurpose,
  initialLoanTypes,
  initialSelectedLoanTypeId,
  initialMinRemainingThp,
  initialMaxLoanAgeYears,
  initialItemDescription,
  initialCostPrice,
  initialMarkupMode,
  initialMarkupAmount,
  initialMarkupPercent,
  initialActiveLoanBreakdown,
  initialLoanDate,
  initialBayarSendiriCredits
}: PengajuanPinjamanProps = {}) {
  const auth = useOptionalAuth();
  const feedback = useOptionalFeedback();
  const isCallerAdmin = auth?.user?.role === 'admin';

  const [loanTypes, setLoanTypes] = useState<LoanType[]>(initialLoanTypes || []);
  const [selectedLoanTypeId, setSelectedLoanTypeId] = useState<string>(initialSelectedLoanTypeId || '');
  const [anggotaList, setAnggotaList] = useState<any[]>(initialAnggotaList || []);
  const [isRefreshingMembers, setIsRefreshingMembers] = useState<boolean>(false);
  const [selectedAnggota, setSelectedAnggota] = useState<string>(initialSelectedAnggota || '');
  const [loanDate, setLoanDate] = useState<string>(() => initialLoanDate || getTodayLocalIso());
  
  const [purpose, setPurpose] = useState(initialPurpose || '');
  const [amount, setAmount] = useState<number | ''>(initialAmount ?? '');
  const [tenor, setTenor] = useState<number | ''>(initialTenor ?? '');
  const [tenorMode, setTenorMode] = useState<'PRESET' | 'CUSTOM'>(initialTenorMode || 'PRESET');
  const [customTenorInput, setCustomTenorInput] = useState<string>(initialCustomTenorInput || '');
  const [minRemainingThp, setMinRemainingThp] = useState<number>(initialMinRemainingThp ?? MIN_REMAINING_THP);
  const [maxLoanAgeYears, setMaxLoanAgeYears] = useState<number>(initialMaxLoanAgeYears ?? DEFAULT_MAX_LOAN_AGE_YEARS);

  const [itemDescription, setItemDescription] = useState<string>(initialItemDescription || '');
  const [costPrice, setCostPrice] = useState<number | ''>(initialCostPrice ?? '');
  const [markupMode, setMarkupMode] = useState<'AMOUNT' | 'PERCENT'>(initialMarkupMode || 'AMOUNT');
  const [markupAmount, setMarkupAmount] = useState<number | ''>(initialMarkupAmount ?? '');
  const [markupPercent, setMarkupPercent] = useState<number | ''>(initialMarkupPercent ?? '');

  // State Mesin 3: Pinjaman Bayar Sendiri (Piutang Bergulir)
  const [bayarSendiriCredits, setBayarSendiriCredits] = useState<FlexibleCreditRecord[]>(
    initialBayarSendiriCredits || []
  );
  const [loadingBayarSendiri, setLoadingBayarSendiri] = useState<boolean>(false);
  const [bayarSendiriError, setBayarSendiriError] = useState<string | null>(null);
  const [lastBayarSendiriSyncedAt, setLastBayarSendiriSyncedAt] = useState<string | null>(null);
  const [bayarSendiriDueDate, setBayarSendiriDueDate] = useState<string>('');
  const [bayarSendiriNotes, setBayarSendiriNotes] = useState<string>('');
  const [bayarSendiriOverdueReason, setBayarSendiriOverdueReason] = useState<string>('');
  const [bayarSendiriAdminEmail, setBayarSendiriAdminEmail] = useState<string>('');
  const [bayarSendiriAdminPassword, setBayarSendiriAdminPassword] = useState<string>('');
  const [bayarSendiriOverdueError, setBayarSendiriOverdueError] = useState<string | null>(null);
  const [showOverdueOverrideFromServer, setShowOverdueOverrideFromServer] = useState<boolean>(false);

  // State pembayaran Angsuran ke-n & pembatalan siklus BAYAR_SENDIRI
  const [bsPayAmount, setBsPayAmount] = useState<string>('');
  const [bsPayDate, setBsPayDate] = useState<string>(() => getTodayLocalIso());
  const [bsPayMethod, setBsPayMethod] = useState<'tunai' | 'transfer_bank' | 'potong_gaji'>('tunai');
  const [bsPayNotes, setBsPayNotes] = useState<string>('');
  const [submittingBsPayment, setSubmittingBsPayment] = useState<boolean>(false);
  const [cancelingInstallmentKey, setCancelingInstallmentKey] = useState<string | null>(null);
  const [pendingInlineCancel, setPendingInlineCancel] = useState<{
    creditId: string;
    installmentNumber: number;
    amount: number;
    ref?: string;
  } | null>(null);

  const selectedLoanType = loanTypes.find(lt => String(lt.id) === String(selectedLoanTypeId));
  const selectedLoanTypeCode = selectedLoanType?.code
    ? String(selectedLoanType.code).trim().toUpperCase()
    : selectedLoanTypeId && String(selectedLoanTypeId).trim().toUpperCase() === 'BAYAR_SENDIRI'
      ? 'BAYAR_SENDIRI'
      : '';
  const isBayarSendiriMode = selectedLoanTypeCode === 'BAYAR_SENDIRI';
  const isGoodsMarkup = !isBayarSendiriMode && isGoodsMarkupLoanType(selectedLoanType);
  const maxTenor = Number(selectedLoanType?.max_duration_months || 12);
  const availableTenors = calculateAvailableTenors(selectedLoanType?.max_duration_months);

  const effectiveTenor =
    tenorMode === 'CUSTOM'
      ? Math.floor(Number(customTenorInput) || 0)
      : Number(tenor || 0);

  const isTenorValid =
    Boolean(selectedLoanTypeId) &&
    effectiveTenor >= 1 &&
    effectiveTenor <= maxTenor;

  const numericCostPrice = Math.max(0, Number(costPrice || 0));
  const computedMarkupAmount = isGoodsMarkup
    ? markupMode === 'PERCENT'
      ? Math.round((numericCostPrice * Math.max(0, Number(markupPercent || 0))) / 100)
      : Math.max(0, Math.round(Number(markupAmount || 0)))
    : 0;
  const computedMarkupPercent =
    numericCostPrice > 0 ? (computedMarkupAmount / numericCostPrice) * 100 : 0;
  const totalCreditPrice = numericCostPrice + computedMarkupAmount;
  const effectiveAmount = isGoodsMarkup ? totalCreditPrice : Number(amount || 0);
  const isGoodsFormValid =
    !isGoodsMarkup ||
    (itemDescription.trim().length > 0 && numericCostPrice > 0 && computedMarkupAmount >= 0);

  const handleLoanTypeChange = (newTypeId: string) => {
    const normalized = String(newTypeId || '').trim().toUpperCase();
    if (normalized === 'BAYAR_SENDIRI') {
      setSelectedLoanTypeId('BAYAR_SENDIRI');
      setTenor('');
      setError(null);
      setSuccess(null);
      setBayarSendiriOverdueError(null);
      setShowOverdueOverrideFromServer(false);
      return;
    }
    const matched = loanTypes.find(lt => String(lt.id) === String(newTypeId));
    if (matched && String(matched.code || '').trim().toUpperCase() === 'BAYAR_SENDIRI') {
      setSelectedLoanTypeId('BAYAR_SENDIRI');
      setTenor('');
      setError(null);
      setSuccess(null);
      return;
    }

    setSelectedLoanTypeId(newTypeId);
    if (!newTypeId) {
      setTenor('');
      return;
    }
    const newType = matched;
    const newMaxTenor = Number(newType?.max_duration_months || 12);
    const newAvailableTenors = calculateAvailableTenors(newType?.max_duration_months);
    if (tenorMode === 'PRESET' && typeof tenor === 'number' && (tenor > newMaxTenor || !newAvailableTenors.includes(tenor))) {
      setTenor('');
    }
    if (
      isGoodsMarkupLoanType(newType) &&
      Number(newType?.default_markup_percent || 0) > 0 &&
      markupAmount === '' &&
      markupPercent === ''
    ) {
      setMarkupMode('PERCENT');
      setMarkupPercent(Number(newType!.default_markup_percent));
    }
    // In CUSTOM mode, if Number(customTenorInput) > newMaxTenor, keep customTenorInput so the max-limit warning shows and submit stays locked.
  };
  
  const [masterThp, setMasterThp] = useState<number>(() => {
    if (initialThpData) return initialThpData.master_thp;
    if (initialSelectedAnggota && initialAnggotaList) {
      const sel = initialAnggotaList.find(a => String(a.id) === String(initialSelectedAnggota));
      if (sel) return extractMemberTHP(sel);
    }
    return 0;
  });

  const [thpData, setThpData] = useState<{
    master_thp: number;
    active_installments: number;
    angsuran_lain_lain?: number;
    savings_deduction?: number;
    remaining_thp: number;
  } | null>(() => {
    if (initialThpData) return initialThpData;
    if (initialSelectedAnggota && initialAnggotaList) {
      const sel = initialAnggotaList.find(a => String(a.id) === String(initialSelectedAnggota));
      if (sel) {
        const num = extractMemberTHP(sel);
        const externalInstallments = Number(sel.angsuran_lain_lain ?? 0);
        const defaultSavings = 200000;
        return {
          master_thp: num,
          active_installments: 0,
          angsuran_lain_lain: externalInstallments,
          savings_deduction: defaultSavings,
          remaining_thp: num - externalInstallments - defaultSavings
        };
      }
    }
    return null;
  });
  
  const [activeLoanBreakdown, setActiveLoanBreakdown] = useState<ActiveLoanBreakdownItem[]>(
    initialActiveLoanBreakdown || []
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const prefetchedVersions = await getServerSyncVersions([
        'anggota',
        'loan_types',
        'deposit_types',
        'savings_rate_tiers',
      ]).catch(() => null);
      if (!active) return;

      void loadAnggota({ prefetchedVersions });
      if (initialLoanTypes === undefined) {
        void loadLoanTypes({ prefetchedVersions });
      }
      if (initialMinRemainingThp === undefined || initialMaxLoanAgeYears === undefined) {
        void loadLoanSettings();
      }
      void loadSavingsRateConfig(false, {
        useSyncedDepositTypes: true,
        prefetchedVersions,
      }).catch(() => null);
    })();
    return () => {
      active = false;
    };
  }, []);

  async function loadLoanSettings() {
    try {
      const settings = await getLoanSettings();
      if (initialMinRemainingThp === undefined && settings && typeof settings.minRemainingThp === 'number') {
        setMinRemainingThp(settings.minRemainingThp);
      }
      if (initialMaxLoanAgeYears === undefined && settings && typeof settings.maxLoanAgeYears === 'number') {
        setMaxLoanAgeYears(settings.maxLoanAgeYears);
      }
    } catch (err) {
      console.error('Gagal memuat pengaturan pinjaman:', err);
    }
  }

  async function loadLoanTypes(options?: { prefetchedVersions?: SyncVersionsResponse | null }) {
    try {
      const types = await fetchSyncedActiveLoanTypes({
        prefetchedVersions: options?.prefetchedVersions,
      });
      if (types) setLoanTypes(types);
    } catch (err) {
      console.error('Gagal memuat jenis pinjaman:', err);
    }
  }

  const loadBayarSendiriCredits = useCallback(
    async (memberId: string, options?: { showFeedback?: boolean }) => {
      if (!memberId) {
        setBayarSendiriCredits([]);
        setBayarSendiriError(null);
        setLastBayarSendiriSyncedAt(null);
        return;
      }
      setLoadingBayarSendiri(true);
      setBayarSendiriError(null);
      try {
        const list = await getRealtimeMemberFlexibleCredits(memberId, 'BAYAR_SENDIRI', {
          status: 'ACTIVE',
        });
        const sorted = [...list].sort((a, b) => {
          if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
          return String(b.last_addition_date || '').localeCompare(String(a.last_addition_date || ''));
        });
        setBayarSendiriCredits(sorted);
        setLastBayarSendiriSyncedAt(
          new Date().toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        );
        if (options?.showFeedback) {
          feedback?.showToast?.(
            'Saldo Pinjaman Bayar Sendiri berhasil disegarkan secara realtime.',
            'success'
          );
        }
      } catch (err: any) {
        const message = err?.message || 'Gagal memuat saldo Pinjaman Bayar Sendiri anggota.';
        setBayarSendiriError(message);
        feedback?.showToast?.(message, 'error');
      } finally {
        setLoadingBayarSendiri(false);
      }
    },
    [feedback]
  );

  useEffect(() => {
    if (selectedAnggota && isBayarSendiriMode) {
      void loadBayarSendiriCredits(selectedAnggota);
    } else if (!isBayarSendiriMode && initialBayarSendiriCredits === undefined) {
      setBayarSendiriCredits([]);
      setBayarSendiriError(null);
      setShowOverdueOverrideFromServer(false);
      setBayarSendiriOverdueError(null);
      setPendingInlineCancel(null);
    }
  }, [selectedAnggota, isBayarSendiriMode, loadBayarSendiriCredits, initialBayarSendiriCredits]);

  useEffect(() => {
    if (selectedAnggota) {
      checkTHP(selectedAnggota);
    } else {
      setMasterThp(0);
      setThpData(null);
      setActiveLoanBreakdown([]);
    }
  }, [selectedAnggota]);

  async function loadAnggota(options?: {
    forceRefresh?: boolean;
    prefetchedVersions?: SyncVersionsResponse | null;
  }) {
    if (options?.forceRefresh) {
      setIsRefreshingMembers(true);
    }
    try {
      const activeOnly = await fetchSyncedActiveLoanApplicants({
        forceRefresh: options?.forceRefresh,
        prefetchedVersions: options?.prefetchedVersions,
      });
      if (Array.isArray(activeOnly)) {
        setAnggotaList(activeOnly);
      }
    } catch (err) {
      console.error('Gagal memuat daftar anggota:', err);
    } finally {
      if (options?.forceRefresh) {
        setIsRefreshingMembers(false);
      }
    }
  }

  const handleSelectMember = (memberId: string) => {
    setSelectedAnggota(memberId);
    setActiveLoanBreakdown([]);
    if (!memberId) {
      setMasterThp(0);
      setThpData(null);
      return;
    }

    const selectedMember = anggotaList.find(a => String(a.id) === String(memberId));
    if (selectedMember) {
      const numericThp = extractMemberTHP(selectedMember);
      setMasterThp(numericThp);

      // Langsung render di panel Simulasi & Kelayakan
      const externalInstallments = Number(selectedMember.angsuran_lain_lain ?? 0);
      const defaultSavings = 200000;
      setThpData({
        master_thp: numericThp,
        active_installments: 0,
        angsuran_lain_lain: externalInstallments,
        savings_deduction: defaultSavings,
        remaining_thp: numericThp - externalInstallments - defaultSavings
      });
    }
  };

  async function checkTHP(memberId: string) {
    try {
      const now = new Date();
      const currentYear = now.getFullYear();
      const currentMonth = now.getMonth() + 1;
      const fetchRealtimeLoansWithFallback = async (): Promise<any[]> => {
        try {
          if (typeof getRealtimeMemberLoans === 'function') {
            return await getRealtimeMemberLoans(memberId);
          }
        } catch (err) {
          console.warn('Gagal memuat pinjaman real-time anggota, beralih ke fallback:', err);
        }
        if (typeof loanService.getActiveLoansWithSchedulesByMember === 'function') {
          return loanService.getActiveLoansWithSchedulesByMember(memberId).catch((err) => {
            console.error('Gagal memuat rincian pinjaman aktif:', err);
            return [];
          });
        }
        return [];
      };

      const [rateConfig, personalLebaranRates, runningLoans] = await Promise.all([
        loadSavingsRateConfig(false, { useSyncedDepositTypes: true }).catch(() => null),
        getMemberLebaranRates(memberId, false).catch(() => []),
        fetchRealtimeLoansWithFallback(),
      ]);

      const breakdown: ActiveLoanBreakdownItem[] = (runningLoans || [])
        .filter((loan: any) => !loan?.status || isRunningLoanStatus(loan.status))
        .map((loan: any) => {
          const principal = Number(loan.principal_amount ?? loan.amount ?? 0);
          const months = Math.max(1, Number(loan.agreed_tenor_months ?? loan.tenor ?? 1));
          const actualRemainingPrincipal = computeRealRemainingPrincipal(loan);
          const scheduleInfo = computeEarliestUnpaidScheduleInfo(loan);

          const resolvedTypeCode =
            String(loan.loan_type_code || loan.loan_types?.code || loan.lt_code || '')
              .trim()
              .toUpperCase() || undefined;

          let minAllowedDateIso = scheduleInfo.minAllowedDateIso;
          let earliestUnpaidPeriodLabel = scheduleInfo.earliestUnpaidPeriodLabel;
          let minAllowedDateLabel = scheduleInfo.minAllowedDateLabel;
          let unpaidCount = scheduleInfo.unpaidCount;

          const nextUnpaid =
            typeof loan.next_unpaid_period === 'string' &&
            /^\d{4}-(0[1-9]|1[0-2])$/.test(loan.next_unpaid_period.trim())
              ? loan.next_unpaid_period.trim()
              : null;

          if (nextUnpaid) {
            const y = Number(nextUnpaid.slice(0, 4));
            const m = Number(nextUnpaid.slice(5, 7));
            const monthName = ID_MONTH_NAMES[m - 1];
            const monthPadded = String(m).padStart(2, '0');
            minAllowedDateIso = `${y}-${monthPadded}-01`;
            earliestUnpaidPeriodLabel = `${monthName} ${y}`;
            minAllowedDateLabel = `01 ${monthName} ${y}`;
          }

          if (
            (!Array.isArray(loan.loan_schedules) || loan.loan_schedules.length === 0) &&
            loan.paid_terms_count !== undefined &&
            loan.paid_terms_count !== null
          ) {
            unpaidCount = Math.max(0, months - Math.max(0, Number(loan.paid_terms_count) || 0));
          }

          const monthlyInstallment = Math.round(
            Number(
              loan.monthly_installment ??
                loan.planned_installment_amount ??
                loan.monthly_target ??
                (months > 0 ? principal / months : 0)
            )
          );
          const typeName =
            formatLoanTypeDisplayName({
              code: resolvedTypeCode,
              name: loan.loan_types?.name || loan.loan_type_name,
            }) ||
            resolvedTypeCode ||
            'Pinjaman Koperasi';

          return {
            id: String(loan.id),
            loanNumber: loan.loan_number || '-',
            loanTypeId: loan.loan_type_id
              ? String(loan.loan_type_id)
              : loan.loan_types?.id
                ? String(loan.loan_types.id)
                : undefined,
            loanTypeCode: resolvedTypeCode,
            typeName,
            tenor: months,
            monthlyInstallment,
            remainingPrincipal: actualRemainingPrincipal,
            unpaidCount,
            earliestUnpaidPeriodLabel,
            minAllowedDateIso,
            minAllowedDateLabel,
          };
        })
        .filter((item) => item.remainingPrincipal > 0);

      setActiveLoanBreakdown(breakdown);
      const totalExistingInstallment = breakdown.reduce(
        (sum, item) => sum + item.monthlyInstallment,
        0
      );

      const selectedMember = anggotaList.find((a) => String(a.id) === String(memberId));
      const fallbackThpData = selectedMember ? null : await loanService.getMemberTHP(memberId);
      const numericThp = selectedMember
        ? extractMemberTHP(selectedMember)
        : Number(fallbackThpData?.master_thp || 0);

      setMasterThp(numericThp);
      const currentInstallments = selectedMember
        ? totalExistingInstallment
        : Number(fallbackThpData?.active_installments || 0) || totalExistingInstallment;
      const externalInstallments = Number(
        selectedMember?.angsuran_lain_lain ?? (fallbackThpData as any)?.angsuran_lain_lain ?? 0
      );
      const memberLebaranRate = resolveMemberSavingsRate(
        selectedMember?.id || memberId,
        'LEBARAN',
        currentYear,
        currentMonth,
        {
          globalTiers: rateConfig?.tiers,
          depositTypes: rateConfig?.depositTypes,
          memberLebaranRates:
            personalLebaranRates.length > 0
              ? personalLebaranRates
              : rateConfig?.memberLebaranRates,
        }
      );
      const routineSavingsDeduction =
        fallbackThpData?.savings_deduction ||
        200000 + (memberLebaranRate > 0 ? memberLebaranRate : 0);
      const currentRemainingThp =
        numericThp - currentInstallments - externalInstallments - routineSavingsDeduction;

      setThpData({
        master_thp: numericThp,
        active_installments: currentInstallments,
        angsuran_lain_lain: externalInstallments,
        savings_deduction: routineSavingsDeduction,
        remaining_thp: currentRemainingThp
      });
    } catch (err: any) {
      console.error(err);
    }
  }

  const calculateCicilan = () => {
    if (!effectiveAmount || effectiveTenor <= 0) return 0;
    return Math.round(Number(effectiveAmount) / effectiveTenor);
  };

  const monthlySplitPreview =
    isGoodsMarkup && effectiveTenor > 0 && numericCostPrice > 0
      ? calculateGoodsMarkupScheduleSplit(numericCostPrice, computedMarkupAmount, effectiveTenor)[0]
      : null;

  const activeBayarSendiriCycle =
    bayarSendiriCredits.find((c) => c.status === 'ACTIVE' && c.remaining_balance > 0) || null;
  const activeBayarSendiriRemaining = activeBayarSendiriCycle?.remaining_balance ?? 0;
  const numericBayarSendiriAmount = isBayarSendiriMode
    ? Math.max(0, Math.round(Number(amount || 0)))
    : 0;
  const simulatedBayarSendiriTotal = activeBayarSendiriRemaining + numericBayarSendiriAmount;
  const effectiveBayarSendiriTxDate =
    loanDate && /^\d{4}-\d{2}-\d{2}$/.test(loanDate.trim())
      ? loanDate.trim()
      : getTodayLocalIso();
  const isActiveBayarSendiriOverdue = Boolean(
    isBayarSendiriMode &&
      activeBayarSendiriCycle &&
      isFlexibleCreditOverdue(activeBayarSendiriCycle, effectiveBayarSendiriTxDate)
  );
  const needsBayarSendiriOverdueOverride =
    isBayarSendiriMode && (isActiveBayarSendiriOverdue || showOverdueOverrideFromServer);
  const activeCycleDueStatus = activeBayarSendiriCycle
    ? getBayarSendiriDueStatus(
        activeBayarSendiriCycle.due_date,
        activeBayarSendiriCycle.remaining_balance,
        activeBayarSendiriCycle.status,
        effectiveBayarSendiriTxDate
      )
    : null;

  const isSameTypeActiveItem = (item: ActiveLoanBreakdownItem): boolean => {
    if (isBayarSendiriMode) return false;
    if (!selectedLoanTypeId && !selectedLoanTypeCode) return false;
    if (Number(item.remainingPrincipal || 0) <= 0) return false;
    if (selectedLoanTypeCode && item.loanTypeCode) {
      return item.loanTypeCode.toUpperCase() === selectedLoanTypeCode;
    }
    return Boolean(item.loanTypeId && String(item.loanTypeId) === String(selectedLoanTypeId));
  };

  const sameTypeActiveLoans =
    selectedLoanTypeId || selectedLoanTypeCode
      ? activeLoanBreakdown.filter(isSameTypeActiveItem)
      : [];
  const parallelOtherTypeLoans = activeLoanBreakdown.filter(
    (item) => Number(item.remainingPrincipal || 0) > 0 && !isSameTypeActiveItem(item)
  );
  const sameTypeSettlementTotal = sameTypeActiveLoans.reduce(
    (sum, item) => sum + Number(item.remainingPrincipal || 0),
    0
  );
  const sameTypeUnpaidCount = sameTypeActiveLoans.reduce(
    (sum, item) => sum + Number(item.unpaidCount || 0),
    0
  );
  const replacedMonthlyInstallment = sameTypeActiveLoans.reduce(
    (sum, item) => sum + Number(item.monthlyInstallment || 0),
    0
  );
  const floorLoanItem = sameTypeActiveLoans.reduce<ActiveLoanBreakdownItem | null>((latest, item) => {
    if (!item.minAllowedDateIso) return latest;
    if (!latest?.minAllowedDateIso || item.minAllowedDateIso > latest.minAllowedDateIso) {
      return item;
    }
    return latest;
  }, null);
  const minAllowedLoanDate = floorLoanItem?.minAllowedDateIso || null;
  const earliestUnpaidPeriodLabel = floorLoanItem?.earliestUnpaidPeriodLabel || null;
  const minAllowedDateLabel =
    floorLoanItem?.minAllowedDateLabel ||
    (minAllowedLoanDate ? formatDisplayLoanDate(minAllowedLoanDate) : null);
  const isLoanDateBeforeFloor = Boolean(
    minAllowedLoanDate && loanDate && loanDate < minAllowedLoanDate
  );

  useEffect(() => {
    if (minAllowedLoanDate && loanDate && loanDate < minAllowedLoanDate) {
      setLoanDate(minAllowedLoanDate);
    }
  }, [minAllowedLoanDate, selectedAnggota, selectedLoanTypeId]);

  const grossDisbursementBase = isGoodsMarkup ? numericCostPrice : Number(amount || 0);
  const isTopUpValid =
    sameTypeSettlementTotal === 0 || grossDisbursementBase > sameTypeSettlementTotal;

  const baseThpRemainingForEligibility = thpData
    ? (thpData.angsuran_lain_lain !== undefined
        ? thpData.master_thp - thpData.active_installments - Number(thpData.angsuran_lain_lain ?? 0) - (thpData.savings_deduction || 0)
        : thpData.remaining_thp)
    : 0;
  const thpRemainingForEligibility = baseThpRemainingForEligibility + replacedMonthlyInstallment;

  const eligibility = thpData 
    ? calculateTHPEligibility(thpRemainingForEligibility, calculateCicilan(), minRemainingThp)
    : { finalRemainingThp: 0, isEligible: false, shortfall: minRemainingThp };

  const isTHPEligible = () => eligibility.isEligible;

  const selectedMemberObj = anggotaList.find((a) => String(a.id) === String(selectedAnggota));
  const ageEligibility = validateMaxLoanAge(
    selectedMemberObj?.tanggal_lahir,
    effectiveTenor,
    maxLoanAgeYears
  );

  const isBayarSendiriFormValid =
    Boolean(selectedAnggota) &&
    numericBayarSendiriAmount > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(bayarSendiriDueDate.trim()) &&
    /^\d{4}-\d{2}-\d{2}$/.test(effectiveBayarSendiriTxDate) &&
    (!needsBayarSendiriOverdueOverride ||
      (isCallerAdmin
        ? bayarSendiriOverdueReason.trim().length > 0
        : bayarSendiriAdminEmail.trim().length > 0 &&
          bayarSendiriAdminPassword.length > 0 &&
          bayarSendiriOverdueReason.trim().length > 0));

  const handlePayBayarSendiriInstallment = async (
    e: React.FormEvent,
    cycle: FlexibleCreditRecord
  ) => {
    e.preventDefault();
    if (!selectedAnggota) return;
    const numericPay = Math.round(Number(bsPayAmount.replace(/[^0-9]/g, '') || 0));
    if (numericPay < 1 || numericPay > cycle.remaining_balance) {
      const msg = `Nominal angsuran harus di antara Rp 1 s/d ${formatCurrency(cycle.remaining_balance)}.`;
      setError(msg);
      feedback?.showToast?.(msg, 'error');
      return;
    }
    setSubmittingBsPayment(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await payFlexibleCreditInstallment(cycle.id, {
        amount: numericPay,
        transactionDate: bsPayDate || getTodayLocalIso(),
        method: bsPayMethod,
        notes: bsPayNotes.trim() || undefined,
      });
      const msg = res.isCycleClosed
        ? `Angsuran ke-${res.installmentNumber} sebesar ${formatCurrency(numericPay)} dicatat. Siklus Bayar Sendiri LUNAS!`
        : `Angsuran ke-${res.installmentNumber} sebesar ${formatCurrency(numericPay)} berhasil dicatat.`;
      setSuccess(msg);
      feedback?.showToast?.(msg, 'success');
      setBsPayAmount('');
      setBsPayNotes('');
      await loadBayarSendiriCredits(selectedAnggota);
    } catch (err: any) {
      const msg = err?.message || 'Gagal mencatat angsuran Bayar Sendiri.';
      setError(msg);
      feedback?.showToast?.(msg, 'error');
    } finally {
      setSubmittingBsPayment(false);
    }
  };

  const executeCancelBayarSendiriInstallment = async (
    creditId: string,
    installmentNumber: number,
    ref?: string
  ) => {
    const key = `${creditId}:${installmentNumber}`;
    setCancelingInstallmentKey(key);
    setError(null);
    setSuccess(null);
    try {
      await cancelFlexibleCreditInstallment(creditId, {
        installmentNumber,
        ref,
      });
      const msg = `Angsuran ke-${installmentNumber} berhasil dibatalkan dan saldo dipulihkan.`;
      setSuccess(msg);
      feedback?.showToast?.(msg, 'success');
      setPendingInlineCancel(null);
      if (selectedAnggota) {
        await loadBayarSendiriCredits(selectedAnggota);
      }
    } catch (err: any) {
      const msg = err?.message || 'Gagal membatalkan angsuran Bayar Sendiri.';
      setError(msg);
      feedback?.showToast?.(msg, 'error');
    } finally {
      setCancelingInstallmentKey(null);
    }
  };

  const handleCancelBayarSendiriInstallment = async (
    cycle: FlexibleCreditRecord,
    inst: FlexibleCreditRecord['installments'][number]
  ) => {
    if (feedback?.showConfirm) {
      const confirmed = await feedback.showConfirm({
        title: `Batalkan Angsuran ke-${inst.installment_number}?`,
        message: `Angsuran ke-${inst.installment_number} sebesar ${formatCurrency(inst.amount)} (${inst.date}) akan dibatalkan, sisa utang siklus dipulihkan, dan arus kas masuk terkait dikoreksi.`,
        confirmText: 'Ya, Batalkan Angsuran',
        cancelText: 'Batal',
        variant: 'danger',
      });
      if (!confirmed) return;
      await executeCancelBayarSendiriInstallment(cycle.id, inst.installment_number, inst.ref);
      return;
    }

    setPendingInlineCancel({
      creditId: cycle.id,
      installmentNumber: inst.installment_number,
      amount: inst.amount,
      ref: inst.ref,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (isBayarSendiriMode) {
      if (!selectedAnggota) {
        setError('Silakan pilih anggota pemohon terlebih dahulu.');
        return;
      }
      if (numericBayarSendiriAmount <= 0) {
        setError('Nominal pencairan Pinjaman Bayar Sendiri harus lebih besar dari Rp 0.');
        return;
      }
      const cleanDueDate = bayarSendiriDueDate.trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDueDate)) {
        setError('Batas Waktu Pelunasan (due_date) wajib diisi secara manual.');
        return;
      }
      if (needsBayarSendiriOverdueOverride) {
        if (!bayarSendiriOverdueReason.trim()) {
          setError('Alasan persetujuan overdue wajib diisi.');
          return;
        }
        if (!isCallerAdmin && (!bayarSendiriAdminEmail.trim() || !bayarSendiriAdminPassword)) {
          setError('Email Admin dan Password Admin wajib diisi untuk persetujuan overdue.');
          return;
        }
      }

      setError(null);
      setSuccess(null);
      setBayarSendiriOverdueError(null);
      setSubmitting(true);
      try {
        const result = await addFlexibleCredit({
          memberId: selectedAnggota,
          creditType: 'BAYAR_SENDIRI',
          amount: numericBayarSendiriAmount,
          dueDate: cleanDueDate,
          transactionDate: effectiveBayarSendiriTxDate,
          notes: bayarSendiriNotes.trim() || undefined,
          overdueOverride:
            needsBayarSendiriOverdueOverride && isCallerAdmin
              ? { approved: true, reason: bayarSendiriOverdueReason.trim() }
              : undefined,
          adminOverrideAuth:
            needsBayarSendiriOverdueOverride && !isCallerAdmin
              ? {
                  email: bayarSendiriAdminEmail.trim(),
                  password: bayarSendiriAdminPassword,
                  reason: bayarSendiriOverdueReason.trim(),
                }
              : undefined,
        });

        const msg =
          result.mode === 'accumulate'
            ? `Penambahan Pinjaman Bayar Sendiri sebesar ${formatCurrency(numericBayarSendiriAmount)} berhasil diakumulasikan ke siklus aktif (Total sisa: ${formatCurrency(result.credit.remaining_balance)}).`
            : `Pencairan Pinjaman Bayar Sendiri sebesar ${formatCurrency(numericBayarSendiriAmount)} berhasil dicatat di Mesin 3 (Batas waktu: ${cleanDueDate}).`;
        setSuccess(msg);
        feedback?.showToast?.(msg, 'success');

        setAmount('');
        setBayarSendiriDueDate('');
        setBayarSendiriNotes('');
        setBayarSendiriOverdueReason('');
        setBayarSendiriAdminEmail('');
        setBayarSendiriAdminPassword('');
        setBayarSendiriOverdueError(null);
        setShowOverdueOverrideFromServer(false);
        await loadBayarSendiriCredits(selectedAnggota);
      } catch (err: any) {
        const overdueErr = parseFlexibleCreditOverdueError(err);
        if (overdueErr) {
          setShowOverdueOverrideFromServer(true);
          setBayarSendiriOverdueError(overdueErr.message);
          setError(overdueErr.message);
        } else {
          const msg = err?.message || 'Gagal mencatat Pinjaman Bayar Sendiri.';
          setError(msg);
          if (needsBayarSendiriOverdueOverride) {
            setBayarSendiriOverdueError(msg);
          }
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!isGoodsFormValid) {
      setError('Silakan lengkapi Nama Barang dan Harga Beli / Modal Supplier yang valid.');
      return;
    }
    if (!isTenorValid) {
      setError(`Tenor pinjaman harus berada di antara 1 hingga ${maxTenor} bulan.`);
      return;
    }
    if (!ageEligibility.eligible) {
      setError(
        ageEligibility.errorMessage ||
          `Pengajuan ditolak: Proyeksi usia anggota saat lunas melebihi batas maksimal ${maxLoanAgeYears} tahun.`
      );
      return;
    }
    if (!isTopUpValid) {
      setError(
        isGoodsMarkup
          ? `Harga modal / nilai pencairan baru harus lebih besar dari sisa pinjaman lama (Rp ${sameTypeSettlementTotal.toLocaleString('id-ID')}).`
          : `Plafon pinjaman baru harus lebih besar dari sisa pinjaman lama (Rp ${sameTypeSettlementTotal.toLocaleString('id-ID')}).`
      );
      return;
    }
    if (isLoanDateBeforeFloor && minAllowedLoanDate) {
      setError(
        `Tanggal pengajuan/pencairan tidak boleh lebih awal dari ${minAllowedDateLabel || minAllowedLoanDate} (periode tunggakan pertama pinjaman sejenis: ${earliestUnpaidPeriodLabel || minAllowedLoanDate}).`
      );
      return;
    }
    if (thpData !== null && !isTHPEligible()) {
      setError(`Pengajuan ditolak: Sisa THP setelah pemotongan (${formatCurrency(eligibility.finalRemainingThp)}) kurang dari batas minimal ${formatCurrency(minRemainingThp)}.`);
      return;
    }
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const prevalidatedRemainingThp =
        thpData !== null && typeof thpData.remaining_thp === 'number'
          ? thpData.remaining_thp
          : undefined;
      const topUpOptions =
        sameTypeSettlementTotal > 0
          ? {
              refinancedLoanId: sameTypeActiveLoans[0]?.id || null,
              topupSettlementAmount: sameTypeSettlementTotal,
              replacedMonthlyInstallment,
              minAllowedDateIso: minAllowedLoanDate || undefined,
              ...(prevalidatedRemainingThp !== undefined ? { prevalidatedRemainingThp } : {}),
            }
          : prevalidatedRemainingThp !== undefined
            ? { prevalidatedRemainingThp }
            : undefined;
      const settlementSummary = sameTypeActiveLoans
        .map((l) => `${l.loanNumber} (Rp ${Number(l.remainingPrincipal).toLocaleString('id-ID')})`)
        .join(', ');
      const netDisbursed = Math.max(0, grossDisbursementBase - sameTypeSettlementTotal);
      const basePurpose = isGoodsMarkup
        ? (purpose.trim() || `Pembiayaan Barang: ${itemDescription.trim()}`)
        : purpose;
      const effectivePurpose = sameTypeSettlementTotal > 0
        ? `${basePurpose} [Top-Up Kompensasi: ${settlementSummary} | Cair Bersih: Rp ${netDisbursed.toLocaleString('id-ID')}]`
        : basePurpose;
      const goodsOptions = isGoodsMarkup
        ? {
            financingScheme: 'GOODS_MARKUP' as FinancingScheme,
            itemDescription: itemDescription.trim(),
            costPrice: numericCostPrice,
            markupAmount: computedMarkupAmount,
          }
        : undefined;
      await submitLoanApplication(
        selectedAnggota,
        effectivePurpose,
        isGoodsMarkup ? totalCreditPrice : amount,
        effectiveTenor,
        selectedLoanTypeId,
        maxTenor,
        minRemainingThp,
        topUpOptions,
        goodsOptions,
        loanDate,
        selectedLoanTypeCode || undefined
      );
      setSuccess(
        isGoodsMarkup
          ? 'Pengajuan pembiayaan barang berhasil dibuat dan menunggu persetujuan.'
          : 'Pengajuan pinjaman berhasil dibuat dan menunggu persetujuan.'
      );
      
      // Reset form
      setSelectedLoanTypeId('');
      setLoanDate(getTodayLocalIso());
      setPurpose('');
      setAmount('');
      setTenor('');
      setTenorMode('PRESET');
      setCustomTenorInput('');
      setItemDescription('');
      setCostPrice('');
      setMarkupMode('AMOUNT');
      setMarkupAmount('');
      setMarkupPercent('');
      if (selectedAnggota) checkTHP(selectedAnggota);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AdminLayout>
      <div className="mb-6">
        <h1 data-origin-static="true" className="text-2xl font-bold text-gray-900">Pengajuan Pinjaman Baru</h1>
        <p data-origin-static="true" className="text-gray-500">Ajukan pinjaman dengan validasi sisa THP otomatis.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
            {error && (
              <div className="mb-6 p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg flex items-start gap-3">
                <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" />
                <div>
                  <h3 className="font-medium">Pengajuan Gagal</h3>
                  <p className="text-sm">{error}</p>
                </div>
              </div>
            )}
            
            {success && (
              <div className="mb-6 p-4 bg-green-50 border border-green-200 text-green-700 rounded-lg flex items-start gap-3">
                <CheckCircle className="w-5 h-5 mt-0.5 shrink-0" />
                <div>
                  <h3 className="font-medium">Berhasil</h3>
                  <p className="text-sm">{success}</p>
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-6">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label data-origin-static="true" className="block text-sm font-semibold text-slate-700">
                    Anggota Pemohon <span className="text-rose-500">*</span>
                  </label>
                  <button
                    type="button"
                    data-origin-static="true"
                    onClick={() => void loadAnggota({ forceRefresh: true })}
                    disabled={isRefreshingMembers}
                    title="Segarkan daftar anggota"
                    aria-label="Segarkan daftar anggota"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-emerald-50 hover:border-emerald-300 text-xs font-semibold text-slate-600 hover:text-emerald-700 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isRefreshingMembers ? 'animate-spin' : ''}`}
                    />
                    <span>Segarkan</span>
                  </button>
                </div>
                <DataOriginScope source={anggotaList}>
                  <MemberSelectAutosuggest
                    members={anggotaList}
                    selectedMemberId={selectedAnggota}
                    onSelectMember={(member) => handleSelectMember(member ? member.id : '')}
                    placeholder="Cari No. Referensi, NRP, Nama, atau Satker Anggota..."
                  />
                </DataOriginScope>
                {selectedMemberObj && (
                  <DataOriginScope
                    source={selectedMemberObj}
                    data-testid="selected-member-summary"
                    className="mt-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/70 px-2 py-0.5 rounded">
                        No. Ref:{' '}
                        {selectedMemberObj.nomor_referensi !== null &&
                        selectedMemberObj.nomor_referensi !== undefined &&
                        String(selectedMemberObj.nomor_referensi).trim() !== ''
                          ? String(selectedMemberObj.nomor_referensi).trim()
                          : '-'}
                      </span>
                      <span className="font-mono bg-white text-slate-700 border border-slate-200 px-2 py-0.5 rounded">
                        NRP: {selectedMemberObj.nrp || '-'}
                      </span>
                      <span className="font-semibold text-slate-900">
                        {selectedMemberObj.nama || selectedMemberObj.name || '-'}
                      </span>
                    </div>
                    <div>
                      {selectedMemberObj.satker && String(selectedMemberObj.satker).trim() ? (
                        <span className="inline-flex items-center font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70 px-2.5 py-0.5 rounded-full">
                          Satker: {String(selectedMemberObj.satker).trim()}
                        </span>
                      ) : (
                        <span className="text-slate-500">Satker: -</span>
                      )}
                    </div>
                  </DataOriginScope>
                )}

                {selectedAnggota && activeLoanBreakdown.length > 0 && (
                  <DataOriginScope
                    origin="D1_LIVE"
                    data-testid="parallel-active-loans-panel"
                    className="mt-3 p-4 rounded-xl bg-sky-50/80 border border-sky-200 text-xs space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div data-origin-static="true" className="font-bold text-sky-900">
                        Pinjaman Aktif Paralel Anggota ({activeLoanBreakdown.length} Akad Aktif)
                      </div>
                      {selectedLoanType && !isBayarSendiriMode && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            sameTypeActiveLoans.length > 0
                              ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                              : 'bg-emerald-100 text-emerald-800 border-emerald-200'
                          }`}
                        >
                          {sameTypeActiveLoans.length > 0
                            ? 'Jenis Sama: Mode Top-Up Kompensasi'
                            : `Paralel dengan ${parallelOtherTypeLoans.length} Akad Jenis Lain`}
                        </span>
                      )}
                    </div>
                    <p className="text-sky-800 leading-relaxed">
                      Anggota <strong>tetap dapat mengajukan jenis pinjaman lain secara paralel</strong>{' '}
                      (berdasarkan kode jenis <code className="font-mono text-[11px] bg-white/80 px-1 rounded">loan_type_code</code> berbeda) selama sisa THP memenuhi syarat. Pengajuan pada jenis pinjaman yang sama otomatis menggunakan mode <strong>Top-Up Kompensasi</strong>.
                    </p>
                    <div className="space-y-1.5 pt-1">
                      {activeLoanBreakdown.map((item) => {
                        const isSameType = isSameTypeActiveItem(item);
                        return (
                          <div
                            key={item.id}
                            className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border ${
                              isSameType
                                ? 'bg-indigo-50 border-indigo-200 text-indigo-900'
                                : 'bg-white border-sky-200/80 text-slate-700'
                            }`}
                          >
                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                              <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                                {item.loanTypeCode || item.typeName}
                              </span>
                              <span className="font-semibold text-slate-900">{item.typeName}</span>
                              <span className="font-mono text-[11px] text-slate-500">({item.loanNumber})</span>
                              {isSameType ? (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-bold">
                                  Top-Up Kompensasi
                                </span>
                              ) : selectedLoanType || isBayarSendiriMode ? (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                  Paralel Tetap Berjalan
                                </span>
                              ) : null}
                            </div>
                            <div className="flex items-center gap-3 text-[11px] shrink-0">
                              <span>
                                <span data-origin-static="true">Sisa Pokok:</span>{' '}
                                <DataOriginValue origin="D1_LIVE" as="strong" className="text-slate-900 tabular-nums">
                                  {formatCurrency(item.remainingPrincipal)}
                                </DataOriginValue>
                              </span>
                              {Number(item.unpaidCount || 0) > 0 && (
                                <span className="text-slate-500">
                                  ({item.unpaidCount} termin tersisa)
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </DataOriginScope>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label data-origin-static="true" className="block text-sm font-medium text-gray-700 mb-1">
                    Jenis Pinjaman <span className="text-red-500">*</span>
                  </label>
                  <select 
                    required
                    value={isBayarSendiriMode ? 'BAYAR_SENDIRI' : selectedLoanTypeId}
                    onChange={e => handleLoanTypeChange(e.target.value)}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  >
                    <option value="">-- Pilih Jenis Pinjaman --</option>
                    {loanTypes
                      .filter((lt) => String(lt.code || '').trim().toUpperCase() !== 'BAYAR_SENDIRI')
                      .map(lt => (
                        <option key={lt.id} value={lt.id}>
                          {formatLoanTypeDisplayName(lt)} (Maks. {lt.max_duration_months} Bulan)
                        </option>
                      ))}
                    <option value="BAYAR_SENDIRI">
                      Pinjaman Bayar Sendiri (Piutang Bergulir)
                    </option>
                  </select>
                  {isBayarSendiriMode ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span
                        data-testid="badge-bayar-sendiri"
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-800 border border-teal-200"
                      >
                        Pinjaman Bayar Sendiri (Piutang Bergulir — Mesin 3, 0% Bunga)
                      </span>
                    </div>
                  ) : selectedLoanType ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {isGoodsMarkup ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-800 border border-teal-200">
                          Pembiayaan Barang (Markup Margin) — 0% Bunga (Murabahah)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                          0% Bunga — Tanpa Biaya Tambahan
                        </span>
                      )}
                    </div>
                  ) : null}
                  {!isBayarSendiriMode && sameTypeSettlementTotal > 0 && (
                    <div
                      data-testid="same-type-active-loan-alert"
                      className="mt-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1"
                    >
                      <div className="font-semibold">
                        Pinjaman Sejenis Aktif Terdeteksi ({sameTypeActiveLoans.map((l) => l.loanNumber).join(', ')})
                      </div>
                      <p className="text-amber-800 leading-relaxed">
                        Sisa kewajiban sebesar{' '}
                        <strong className="font-bold">
                          {formatCurrency(sameTypeSettlementTotal)}
                        </strong>
                        {sameTypeUnpaidCount > 0 ? (
                          <> ({sameTypeUnpaidCount} termin tersisa)</>
                        ) : null}{' '}
                        akan otomatis dilunasi dari pencairan pengajuan baru ini.
                      </p>
                    </div>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="loan-effective-date"
                    data-origin-static="true"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    {isBayarSendiriMode
                      ? 'Tanggal Transaksi / Pencairan'
                      : 'Tanggal Pengajuan / Pencairan'}{' '}
                    <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="loan-effective-date"
                    data-testid="input-loan-date"
                    type="date"
                    required
                    min={!isBayarSendiriMode ? minAllowedLoanDate || undefined : undefined}
                    value={loanDate}
                    onChange={(e) => setLoanDate(e.target.value || getTodayLocalIso())}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                  <p className="mt-1.5 text-xs text-slate-500">
                    {isBayarSendiriMode
                      ? 'Tanggal pembukuan transaksi pencairan di Mesin 3.'
                      : 'Default hari ini. Ubah ke tanggal lampau jika sedang mendata ulang pinjaman audit.'}
                  </p>
                  {!isBayarSendiriMode && minAllowedLoanDate && (
                    <div
                      data-testid="loan-date-floor-notice"
                      className="mt-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed"
                    >
                      Anggota masih memiliki pinjaman sejenis aktif dengan tunggakan mulai{' '}
                      <strong>{earliestUnpaidPeriodLabel || minAllowedLoanDate}</strong>. Tanggal pengajuan/pencairan paling awal adalah{' '}
                      <strong>{minAllowedDateLabel || minAllowedLoanDate}</strong>.
                    </div>
                  )}
                  {!isBayarSendiriMode && isLoanDateBeforeFloor && (
                    <p
                      data-testid="loan-date-floor-error"
                      className="mt-1.5 text-xs font-semibold text-rose-600"
                    >
                      Tanggal pengajuan/pencairan tidak boleh lebih awal dari {minAllowedDateLabel || minAllowedLoanDate}.
                    </p>
                  )}
                  {!isBayarSendiriMode && isBackdatedLoanDate(loanDate) && (
                    <div
                      data-testid="badge-backdate-audit"
                      className="mt-2 inline-flex items-start gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200"
                    >
                      <span>
                        Mode Pendataan Susulan / Audit: Jadwal angsuran pertama akan dimulai pada{' '}
                        <strong>{formatMonthOffsetLabel(loanDate, 1)}</strong>
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {isBayarSendiriMode ? (
                <div
                  data-testid="bayar-sendiri-mesin3-form"
                  className="space-y-5 p-4 sm:p-5 rounded-xl bg-teal-50/40 border border-teal-200"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-teal-200/70 pb-3">
                    <div>
                      <h3 className="text-sm font-bold text-teal-900">
                        Pencairan &amp; Akumulasi Piutang Bergulir (Mesin 3)
                      </h3>
                      <p className="text-xs text-teal-700 mt-0.5">
                        Tanpa tenor bulanan — batas waktu pelunasan wajib diisi manual setiap pencairan/penambahan.
                      </p>
                    </div>
                    {selectedAnggota && (
                      <button
                        type="button"
                        onClick={() =>
                          void loadBayarSendiriCredits(selectedAnggota, { showFeedback: true })
                        }
                        disabled={loadingBayarSendiri}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-teal-300 bg-white hover:bg-teal-50 text-xs font-semibold text-teal-800 disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${loadingBayarSendiri ? 'animate-spin' : ''}`}
                        />
                        <span>Refresh Saldo</span>
                      </button>
                    )}
                  </div>

                  {selectedAnggota && (
                    <DataOriginScope
                      origin="D1_LIVE"
                      data-testid="bayar-sendiri-accumulation-box"
                      className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                        activeCycleDueStatus?.tone === 'overdue'
                          ? 'bg-red-50 border-red-300 text-red-900'
                          : activeCycleDueStatus?.tone === 'due_soon'
                          ? 'bg-yellow-50 border-yellow-300 text-yellow-900'
                          : 'bg-white border-teal-200 text-slate-800'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span data-origin-static="true" className="font-bold">
                          {activeBayarSendiriCycle
                            ? 'Siklus Aktif Berjalan (Mode Akumulasi)'
                            : 'Belum Ada Siklus Aktif (Buka Siklus Baru)'}
                        </span>
                        {activeBayarSendiriCycle && activeCycleDueStatus && (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                              activeCycleDueStatus.tone === 'overdue'
                                ? 'bg-red-100 text-red-800 border-red-300'
                                : activeCycleDueStatus.tone === 'due_soon'
                                ? 'bg-yellow-100 text-yellow-800 border-yellow-300'
                                : 'bg-teal-100 text-teal-800 border-teal-200'
                            }`}
                          >
                            <Calendar className="w-3 h-3" />
                            Batas Waktu: {activeBayarSendiriCycle.due_date} ({activeCycleDueStatus.text})
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                        <div className="bg-white/80 border border-black/5 rounded-lg p-2">
                          <div data-origin-static="true" className="text-[11px] text-slate-500">Sisa Lama</div>
                          <DataOriginValue origin="D1_LIVE" as="div" className="font-mono font-bold text-slate-900">
                            {formatCurrency(activeBayarSendiriRemaining)}
                          </DataOriginValue>
                        </div>
                        <div className="bg-white/80 border border-black/5 rounded-lg p-2">
                          <div data-origin-static="true" className="text-[11px] text-slate-500">Pencairan Baru</div>
                          <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="font-mono font-bold text-teal-700">
                            + {formatCurrency(numericBayarSendiriAmount)}
                          </DataOriginValue>
                        </div>
                        <div className="bg-white/80 border border-black/5 rounded-lg p-2">
                          <div data-origin-static="true" className="text-[11px] text-slate-500">Total Baru</div>
                          <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="font-mono font-extrabold text-slate-900">
                            {formatCurrency(simulatedBayarSendiriTotal)}
                          </DataOriginValue>
                        </div>
                      </div>
                    </DataOriginScope>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="bayar-sendiri-amount"
                        className="block text-sm font-medium text-gray-700 mb-1"
                      >
                        Nominal Pencairan (Rp) <span className="text-red-500">*</span>
                      </label>
                      <input
                        id="bayar-sendiri-amount"
                        data-testid="input-bayar-sendiri-amount"
                        type="number"
                        min="1"
                        required
                        value={amount}
                        onChange={(e) =>
                          setAmount(e.target.value === '' ? '' : Number(e.target.value))
                        }
                        placeholder="Contoh: 2000000"
                        className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg font-mono font-semibold focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="bayar-sendiri-due-date"
                        className="block text-sm font-medium text-gray-700 mb-1"
                      >
                        Batas Waktu Pelunasan (due_date) <span className="text-red-500">*</span>
                      </label>
                      <input
                        id="bayar-sendiri-due-date"
                        data-testid="input-bayar-sendiri-due-date"
                        type="date"
                        required
                        value={bayarSendiriDueDate}
                        onChange={(e) => {
                          setBayarSendiriDueDate(e.target.value);
                          setBayarSendiriOverdueError(null);
                        }}
                        className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg font-mono focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                      />
                      {!bayarSendiriDueDate && (
                        <p className="mt-1 text-[11px] text-amber-700">
                          Wajib diisi manual oleh petugas (tanpa tanggal bawaan).
                        </p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="bayar-sendiri-notes"
                      className="block text-sm font-medium text-gray-700 mb-1"
                    >
                      Catatan / Keterangan (Opsional)
                    </label>
                    <input
                      id="bayar-sendiri-notes"
                      type="text"
                      value={bayarSendiriNotes}
                      onChange={(e) => setBayarSendiriNotes(e.target.value)}
                      placeholder="Contoh: Pinjaman Bayar Sendiri kebutuhan mendesak"
                      className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                    />
                  </div>

                  {needsBayarSendiriOverdueOverride && (
                    <div
                      data-testid="bayar-sendiri-overdue-override-panel"
                      className="p-4 rounded-xl bg-red-50 border-2 border-red-300 space-y-3 text-red-950"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <p className="text-xs font-extrabold uppercase tracking-wide text-red-800">
                            Persetujuan Overdue Admin Diperlukan
                          </p>
                          <p className="text-xs text-red-900 leading-relaxed">
                            Siklus aktif Pinjaman Bayar Sendiri telah melewati batas waktu{' '}
                            <strong className="font-mono">
                              {activeBayarSendiriCycle?.due_date || '-'}
                            </strong>
                            . Penambahan baru wajib disertai batas waktu baru, alasan, dan otorisasi Admin.
                          </p>
                        </div>
                      </div>

                      {bayarSendiriOverdueError && (
                        <div className="p-2.5 rounded-lg bg-red-100 border border-red-300 text-xs font-semibold text-red-900">
                          {bayarSendiriOverdueError}
                        </div>
                      )}

                      {isCallerAdmin ? (
                        <div className="space-y-2 pt-2 border-t border-red-200">
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-red-800">
                            <ShieldCheck className="w-4 h-4 text-red-600" />
                            <span>Persetujuan Admin Aktif (tanpa ganti sesi)</span>
                          </div>
                          <div>
                            <label
                              htmlFor="bs-overdue-reason"
                              className="block text-xs font-semibold text-red-950 mb-1"
                            >
                              Alasan Persetujuan Overdue <span className="text-red-600">*</span>
                            </label>
                            <input
                              id="bs-overdue-reason"
                              type="text"
                              required
                              value={bayarSendiriOverdueReason}
                              onChange={(e) => {
                                setBayarSendiriOverdueReason(e.target.value);
                                setBayarSendiriOverdueError(null);
                              }}
                              placeholder="Contoh: Disetujui Admin dengan janji pelunasan baru"
                              className="w-full px-3 py-2 bg-white border border-red-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-red-500"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2.5 pt-2 border-t border-red-200">
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-red-800">
                            <ShieldCheck className="w-4 h-4 text-red-600" />
                            <span>Otorisasi Admin di Tempat (sesi operator tetap aktif)</span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label
                                htmlFor="bs-admin-override-email"
                                className="block text-xs font-semibold text-red-950 mb-1"
                              >
                                Email Admin <span className="text-red-600">*</span>
                              </label>
                              <input
                                id="bs-admin-override-email"
                                type="email"
                                required
                                autoComplete="off"
                                value={bayarSendiriAdminEmail}
                                onChange={(e) => {
                                  setBayarSendiriAdminEmail(e.target.value);
                                  setBayarSendiriOverdueError(null);
                                }}
                                placeholder="admin@koperasi.id"
                                className="w-full px-3 py-2 bg-white border border-red-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-red-500"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor="bs-admin-override-password"
                                className="block text-xs font-semibold text-red-950 mb-1"
                              >
                                Password Admin <span className="text-red-600">*</span>
                              </label>
                              <input
                                id="bs-admin-override-password"
                                type="password"
                                required
                                autoComplete="new-password"
                                value={bayarSendiriAdminPassword}
                                onChange={(e) => {
                                  setBayarSendiriAdminPassword(e.target.value);
                                  setBayarSendiriOverdueError(null);
                                }}
                                placeholder="Password Admin"
                                className="w-full px-3 py-2 bg-white border border-red-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-red-500"
                              />
                            </div>
                          </div>
                          <div>
                            <label
                              htmlFor="bs-overdue-reason"
                              className="block text-xs font-semibold text-red-950 mb-1"
                            >
                              Alasan Persetujuan Overdue <span className="text-red-600">*</span>
                            </label>
                            <input
                              id="bs-overdue-reason"
                              type="text"
                              required
                              value={bayarSendiriOverdueReason}
                              onChange={(e) => {
                                setBayarSendiriOverdueReason(e.target.value);
                                setBayarSendiriOverdueError(null);
                              }}
                              placeholder="Contoh: Disetujui Admin untuk penambahan siklus overdue"
                              className="w-full px-3 py-2 bg-white border border-red-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-red-500"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="pt-3 border-t border-teal-200/70 flex justify-end">
                    <button
                      type="submit"
                      data-testid="submit-bayar-sendiri"
                      disabled={submitting || !isBayarSendiriFormValid}
                      className="flex items-center gap-2 px-6 py-2.5 bg-teal-600 text-white rounded-lg hover:bg-teal-700 font-medium disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
                      {activeBayarSendiriCycle
                        ? 'Tambah Akumulasi Bayar Sendiri'
                        : 'Catat Pencairan Bayar Sendiri'}
                    </button>
                  </div>
                </div>
              ) : isGoodsMarkup ? (
                <div className="p-4 sm:p-5 rounded-xl bg-teal-50/50 border border-teal-200 space-y-5">
                  <div className="flex items-center justify-between border-b border-teal-200/70 pb-3">
                    <div>
                      <h3 className="text-sm font-bold text-teal-900">
                        Rincian Pengadaan &amp; Markup Harga Barang
                      </h3>
                      <p className="text-xs text-teal-700 mt-0.5">
                        Kas koperasi dicairkan ke supplier sebesar Harga Modal; anggota mengangsur berdasarkan Harga Jual Akad tanpa bunga.
                      </p>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Nama / Spesifikasi Barang <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={itemDescription}
                      onChange={e => setItemDescription(e.target.value)}
                      placeholder="Contoh: Sepeda Motor Honda Beat / Kulkas 2 Pintu"
                      className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Harga Beli / Modal Supplier (Rp) <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="number"
                        min="1"
                        required
                        value={costPrice}
                        onChange={e => setCostPrice(e.target.value === '' ? '' : Number(e.target.value))}
                        placeholder="Contoh: 2000000"
                        className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-sm font-medium text-gray-700">
                          Margin Keuntungan Koperasi
                        </label>
                        <div className="inline-flex rounded-lg border border-teal-200 bg-white p-0.5 text-[11px] font-semibold">
                          <button
                            type="button"
                            onClick={() => setMarkupMode('AMOUNT')}
                            className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                              markupMode === 'AMOUNT' ? 'bg-teal-600 text-white' : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Rp
                          </button>
                          <button
                            type="button"
                            onClick={() => setMarkupMode('PERCENT')}
                            className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                              markupMode === 'PERCENT' ? 'bg-teal-600 text-white' : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            %
                          </button>
                        </div>
                      </div>
                      {markupMode === 'AMOUNT' ? (
                        <input
                          type="number"
                          min="0"
                          value={markupAmount}
                          onChange={e => setMarkupAmount(e.target.value === '' ? '' : Number(e.target.value))}
                          placeholder="Contoh: 300000"
                          className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                        />
                      ) : (
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            step="0.1"
                            value={markupPercent}
                            onChange={e => setMarkupPercent(e.target.value === '' ? '' : Number(e.target.value))}
                            placeholder="Contoh: 15"
                            className="w-full px-4 py-2 pr-10 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">%</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Kotak Ringkasan Otomatis Akad Pembiayaan Barang */}
                  <div className="bg-white rounded-xl border border-teal-200 p-4 space-y-2 text-sm">
                    <div className="flex justify-between text-slate-600">
                      <span data-origin-static="true">Harga Beli / Modal Supplier</span>
                      <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold tabular-nums">
                        {formatCurrency(numericCostPrice)}
                      </DataOriginValue>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span data-origin-static="true">
                        Margin Markup Koperasi ({computedMarkupPercent.toFixed(1)}%)
                      </span>
                      <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold text-teal-700 tabular-nums">
                        + {formatCurrency(computedMarkupAmount)}
                      </DataOriginValue>
                    </div>
                    <div className="flex justify-between pt-2 border-t border-slate-200 text-slate-900 font-bold">
                      <span data-origin-static="true">Harga Jual Kredit (Total Akad)</span>
                      <DataOriginValue origin="VIRTUAL_COMPUTED" className="text-teal-800 tabular-nums">
                        {formatCurrency(totalCreditPrice)}
                      </DataOriginValue>
                    </div>
                    <div className="flex justify-between text-xs text-slate-600 pt-1">
                      <span data-origin-static="true">Angsuran Tetap per Bulan {effectiveTenor > 0 ? `(${effectiveTenor} Bln)` : ''}</span>
                      <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold text-slate-900 tabular-nums">
                        {effectiveTenor > 0 ? `${formatCurrency(calculateCicilan())}/bln` : '-'}
                      </DataOriginValue>
                    </div>
                    {monthlySplitPreview && (
                      <div className="text-[11px] text-slate-500 flex justify-end">
                        <span data-origin-static="true">Rincian bln ke-1:</span>{' '}
                        <DataOriginValue origin="VIRTUAL_COMPUTED">
                          Pokok {formatCurrency(monthlySplitPreview.principal_portion)} + Margin {formatCurrency(monthlySplitPreview.margin_portion)}
                        </DataOriginValue>
                      </div>
                    )}
                    {sameTypeSettlementTotal > 0 && (
                      <div className="pt-2 border-t border-indigo-100 space-y-1.5">
                        <div className="flex justify-between text-rose-700">
                          <span data-origin-static="true">Potongan Pelunasan Pinjaman Lama</span>
                          <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold tabular-nums">
                            - {formatCurrency(sameTypeSettlementTotal)}
                          </DataOriginValue>
                        </div>
                        <div className="flex justify-between text-emerald-800 font-bold">
                          <span data-origin-static="true">Sisa Bersih Pencairan / Diterima</span>
                          <DataOriginValue origin="VIRTUAL_COMPUTED" className="tabular-nums">
                            {formatCurrency(Math.max(0, numericCostPrice - sameTypeSettlementTotal))}
                          </DataOriginValue>
                        </div>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Catatan Tambahan / Supplier (Opsional)
                    </label>
                    <input
                      type="text"
                      value={purpose}
                      onChange={e => setPurpose(e.target.value)}
                      placeholder="Contoh: Pengadaan via Toko Elektronik Jaya"
                      className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label data-origin-static="true" className="block text-sm font-medium text-gray-700 mb-1">Keperluan Pinjaman (Tujuan Pembelian)</label>
                  <input 
                    type="text"
                    required
                    value={purpose}
                    onChange={e => setPurpose(e.target.value)}
                    placeholder="Contoh: Pembelian Sepeda Motor"
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
              )}

              {!isBayarSendiriMode && (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {!isGoodsMarkup && (
                      <div>
                        <label data-origin-static="true" className="block text-sm font-medium text-gray-700 mb-1">Plafon Pinjaman (Rp)</label>
                        <input 
                          type="number"
                          min="1"
                          required
                          value={amount}
                          onChange={e => setAmount(Number(e.target.value) || '')}
                          className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                        />
                      </div>
                    )}
                    <div className="space-y-2">
                      <label data-origin-static="true" className="block text-sm font-semibold text-slate-700">
                        Tenor (Bulan) <span className="text-rose-500">*</span>
                      </label>
                      <select
                        value={tenorMode === 'CUSTOM' ? 'CUSTOM' : tenor}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === 'CUSTOM') {
                            setTenorMode('CUSTOM');
                            setTenor('');
                            if (!customTenorInput) setCustomTenorInput('3');
                          } else {
                            setTenorMode('PRESET');
                            setTenor(val ? Number(val) : '');
                          }
                        }}
                        disabled={!selectedLoanTypeId}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
                        required
                      >
                        <option value="">
                          {selectedLoanTypeId ? '-- Pilih Tenor --' : '-- Pilih Jenis Pinjaman Terlebih Dahulu --'}
                        </option>
                        {availableTenors.map((t) => (
                          <option key={t} value={t}>
                            {t} Bulan
                          </option>
                        ))}
                        {selectedLoanTypeId && (
                          <option value="CUSTOM">
                            Custom (Tentukan Sendiri: 1 – {maxTenor} Bulan)
                          </option>
                        )}
                      </select>

                      {tenorMode === 'CUSTOM' && selectedLoanTypeId && (
                        <div className="pt-1 space-y-1">
                          <div className="relative">
                            <input
                              type="number"
                              min={1}
                              max={maxTenor}
                              step={1}
                              value={customTenorInput}
                              onChange={(e) => setCustomTenorInput(e.target.value)}
                              placeholder={`Masukkan jumlah bulan (1 - ${maxTenor})`}
                              className={`w-full px-3.5 py-2.5 pr-16 rounded-xl border text-sm font-semibold focus:outline-none focus:ring-2 ${
                                effectiveTenor < 1 || effectiveTenor > maxTenor
                                  ? 'border-rose-300 bg-rose-50/40 text-rose-800 focus:ring-rose-500'
                                  : 'border-blue-300 bg-blue-50/30 text-slate-900 focus:ring-blue-500'
                              }`}
                              required
                            />
                            <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">
                              Bulan
                            </span>
                          </div>
                          {effectiveTenor > maxTenor ? (
                            <p className="text-xs text-rose-600 font-medium">
                              Tenor custom tidak boleh melebihi batas maksimal jenis pinjaman ini ({maxTenor} Bulan).
                            </p>
                          ) : effectiveTenor < 1 ? (
                            <p className="text-xs text-rose-600 font-medium">
                              Masukkan minimal 1 bulan tenor pinjaman.
                            </p>
                          ) : (
                            <p className="text-[11px] text-slate-500">
                              Batas tenor yang diizinkan untuk <strong>{selectedLoanType?.name}</strong>: 1 s/d {maxTenor} Bulan.
                            </p>
                          )}
                        </div>
                      )}

                      {selectedAnggota && effectiveTenor > 0 && (
                        ageEligibility.hasBirthDate && ageEligibility.projectedEndAgeYears !== null ? (
                          <div
                            className={`mt-2 p-3 rounded-xl border text-xs flex items-start gap-2 ${
                              ageEligibility.eligible
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-rose-50 border-rose-200 text-rose-700'
                            }`}
                          >
                            {ageEligibility.eligible ? (
                              <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                            ) : (
                              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                            )}
                            <div className="space-y-0.5">
                              <div className="font-semibold">
                                {ageEligibility.formattedSummary} (Batas Maks: {maxLoanAgeYears} Thn)
                              </div>
                              {!ageEligibility.eligible && ageEligibility.errorMessage && (
                                <p className="text-rose-700 font-medium leading-relaxed">
                                  {ageEligibility.errorMessage}
                                </p>
                              )}
                            </div>
                          </div>
                        ) : (
                          <p className="mt-1.5 text-[11px] text-slate-500">
                            Tanggal lahir anggota belum diisi (validasi usia dilewati).
                          </p>
                        )
                      )}
                    </div>
                  </div>

                  <div className="pt-4 border-t border-gray-100 flex justify-end">
                    <button
                      type="submit"
                      disabled={submitting || !selectedAnggota || !selectedLoanTypeId || !isGoodsFormValid || !isTenorValid || !isTopUpValid || isLoanDateBeforeFloor || !ageEligibility.eligible || (thpData !== null && !isTHPEligible())}
                      className="flex items-center gap-2 px-6 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium disabled:opacity-50 transition-colors"
                    >
                      {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
                      Ajukan Pinjaman
                    </button>
                  </div>
                </>
              )}
            </form>
          </div>
        </div>

        <div className="lg:col-span-1">
          {isBayarSendiriMode ? (
            <div
              data-testid="bayar-sendiri-simulation-panel"
              className="bg-white rounded-xl shadow-sm border border-teal-200 p-6 space-y-4"
            >
              <div className="flex items-center gap-2 text-teal-900 border-b border-teal-100 pb-3">
                <Calculator className="w-5 h-5 text-teal-600" />
                <h2 data-origin-static="true" className="font-bold text-base">Simulasi Piutang Bergulir</h2>
              </div>

              <div className="space-y-2.5 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span data-origin-static="true">Sisa Lama</span>
                  <DataOriginValue origin="D1_LIVE" className="font-mono font-bold text-slate-900">
                    {formatCurrency(activeBayarSendiriRemaining)}
                  </DataOriginValue>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span data-origin-static="true">Pencairan Baru</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-mono font-bold text-teal-700">
                    + {formatCurrency(numericBayarSendiriAmount)}
                  </DataOriginValue>
                </div>
                <div className="flex justify-between pt-2.5 border-t border-slate-200 text-slate-900 font-bold">
                  <span data-origin-static="true">Total Baru</span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-mono text-base text-teal-800">
                    {formatCurrency(simulatedBayarSendiriTotal)}
                  </DataOriginValue>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-500">Batas Waktu Sebelumnya</span>
                  <span className="font-mono font-semibold text-slate-800">
                    {activeBayarSendiriCycle?.due_date || '-'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Batas Waktu Baru</span>
                  <span className="font-mono font-semibold text-teal-800">
                    {bayarSendiriDueDate || 'Wajib diisi manual'}
                  </span>
                </div>
                {lastBayarSendiriSyncedAt && (
                  <div className="flex justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-200">
                    <span>Realtime Sync</span>
                    <span className="font-mono">{lastBayarSendiriSyncedAt}</span>
                  </div>
                )}
              </div>

              <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900 leading-relaxed">
                Mesin 3 (0% bunga): Arus kas keluar hanya dicatat sebesar{' '}
                <strong>Pencairan Baru ({formatCurrency(numericBayarSendiriAmount)})</strong>, dan
                anggota dapat mengangsur nominal bebas (<strong>Angsuran ke-n</strong>).
              </div>
            </div>
          ) : (
            <SimulationPanel
              thpData={thpData}
              selectedMember={selectedMemberObj || null}
              activeLoanBreakdown={activeLoanBreakdown}
              sameTypeActiveLoans={sameTypeActiveLoans}
              selectedLoanTypeName={selectedLoanType?.name}
              newInstallment={calculateCicilan()}
              amount={isGoodsMarkup ? totalCreditPrice : amount}
              tenor={effectiveTenor || ''}
              onSelectTenor={(t) => {
                setTenorMode('PRESET');
                setTenor(t);
              }}
              maxTenor={selectedLoanType ? selectedLoanType.max_duration_months : undefined}
              minRemainingThp={minRemainingThp}
              isGoodsMarkup={isGoodsMarkup}
              itemDescription={itemDescription}
              costPrice={numericCostPrice}
              markupAmount={computedMarkupAmount}
              loanDate={loanDate}
            />
          )}
        </div>
      </div>

      {isBayarSendiriMode && selectedAnggota && (
        <DataOriginScope
          origin="D1_LIVE"
          data-testid="bayar-sendiri-manage-panel"
          className="mt-6 bg-white rounded-xl shadow-sm border border-teal-200 p-6 space-y-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-teal-50 text-teal-700 border border-teal-200">
                <Banknote className="w-5 h-5" />
              </div>
              <div>
                <h2 data-origin-static="true" className="text-lg font-bold text-slate-900">
                  Kelola &amp; Angsuran ke-n Piutang Bayar Sendiri
                </h2>
                <p data-origin-static="true" className="text-xs text-slate-500">
                  Riwayat pencairan, batas waktu pelunasan, pembayaran nominal bebas, dan pembatalan angsuran Mesin 3.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                void loadBayarSendiriCredits(selectedAnggota, { showFeedback: true })
              }
              disabled={loadingBayarSendiri}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-teal-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingBayarSendiri ? 'animate-spin' : ''}`}
              />
              <span>Muat Ulang Siklus</span>
            </button>
          </div>

          {pendingInlineCancel && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-300 flex flex-wrap items-center justify-between gap-3 text-xs text-red-950">
              <div>
                Konfirmasi pembatalan{' '}
                <strong>Angsuran ke-{pendingInlineCancel.installmentNumber}</strong> sebesar{' '}
                <strong className="font-mono">
                  {formatCurrency(pendingInlineCancel.amount)}
                </strong>
                ?
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPendingInlineCancel(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={Boolean(cancelingInstallmentKey)}
                  onClick={() =>
                    void executeCancelBayarSendiriInstallment(
                      pendingInlineCancel.creditId,
                      pendingInlineCancel.installmentNumber,
                      pendingInlineCancel.ref
                    )
                  }
                  className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 cursor-pointer"
                >
                  Ya, Batalkan Angsuran
                </button>
              </div>
            </div>
          )}

          {loadingBayarSendiri ? (
            <div className="py-8 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
              Memuat siklus Pinjaman Bayar Sendiri...
            </div>
          ) : bayarSendiriError ? (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
              {bayarSendiriError}
            </div>
          ) : bayarSendiriCredits.length === 0 ? (
            <div className="p-6 rounded-xl bg-slate-50 border border-dashed border-slate-300 text-center text-xs text-slate-500">
              Belum ada siklus Pinjaman Bayar Sendiri (Mesin 3) untuk anggota ini.
            </div>
          ) : (
            <div className="space-y-6">
              {activeBayarSendiriCycle && (
                <form
                  onSubmit={(e) => void handlePayBayarSendiriInstallment(e, activeBayarSendiriCycle)}
                  className="p-4 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-emerald-950">
                        Bayar Angsuran ke-{(activeBayarSendiriCycle.installment_count || 0) + 1} (Nominal Bebas)
                      </h3>
                      <p className="text-xs text-emerald-800">
                        Sisa utang siklus aktif:{' '}
                        <strong className="font-mono">
                          {formatCurrency(activeBayarSendiriCycle.remaining_balance)}
                        </strong>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setBsPayAmount(String(activeBayarSendiriCycle.remaining_balance))
                      }
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      Lunasi Penuh ({formatCurrency(activeBayarSendiriCycle.remaining_balance)})
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Nominal Bayar (Rp) *
                      </label>
                      <input
                        type="number"
                        min="1"
                        max={activeBayarSendiriCycle.remaining_balance}
                        required
                        value={bsPayAmount}
                        onChange={(e) => setBsPayAmount(e.target.value)}
                        placeholder="Nominal bebas..."
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Tanggal Pembayaran *
                      </label>
                      <input
                        type="date"
                        required
                        value={bsPayDate}
                        onChange={(e) => setBsPayDate(e.target.value || getTodayLocalIso())}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Metode Pembayaran
                      </label>
                      <select
                        value={bsPayMethod}
                        onChange={(e) =>
                          setBsPayMethod(
                            e.target.value as 'tunai' | 'transfer_bank' | 'potong_gaji'
                          )
                        }
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
                      >
                        <option value="tunai">Tunai</option>
                        <option value="transfer_bank">Transfer Bank</option>
                        <option value="potong_gaji">Potong Gaji</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Catatan (Opsional)
                      </label>
                      <input
                        type="text"
                        value={bsPayNotes}
                        onChange={(e) => setBsPayNotes(e.target.value)}
                        placeholder="Keterangan angsuran..."
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={submittingBsPayment || !bsPayAmount}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      {submittingBsPayment ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle className="w-4 h-4" />
                      )}
                      Catat Angsuran ke-{(activeBayarSendiriCycle.installment_count || 0) + 1}
                    </button>
                  </div>
                </form>
              )}

              {bayarSendiriCredits.map((cycle) => {
                const dueStatus = getBayarSendiriDueStatus(
                  cycle.due_date,
                  cycle.remaining_balance,
                  cycle.status,
                  effectiveBayarSendiriTxDate
                );
                return (
                  <div
                    key={cycle.id}
                    className="rounded-xl border border-slate-200 p-4 space-y-4 bg-slate-50/40"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-700 bg-white border border-slate-200 px-2 py-0.5 rounded">
                          {cycle.id}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            cycle.status === 'PAID'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-teal-50 text-teal-800 border-teal-200'
                          }`}
                        >
                          {cycle.status === 'PAID' ? 'LUNAS' : 'AKTIF'}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            dueStatus.tone === 'overdue'
                              ? 'bg-red-50 text-red-800 border-red-300'
                              : dueStatus.tone === 'due_soon'
                              ? 'bg-yellow-50 text-yellow-800 border-yellow-300'
                              : dueStatus.tone === 'paid'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          <Calendar className="w-3 h-3" />
                          Batas Waktu: {cycle.due_date} ({dueStatus.text})
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-4 text-xs">
                        <span>
                          Akumulasi:{' '}
                          <strong className="font-mono">
                            {formatCurrency(cycle.total_principal_accumulated)}
                          </strong>
                        </span>
                        <span>
                          Terbayar:{' '}
                          <strong className="font-mono text-emerald-700">
                            {formatCurrency(cycle.total_paid)}
                          </strong>
                        </span>
                        <span>
                          Sisa:{' '}
                          <strong className="font-mono text-slate-900">
                            {formatCurrency(cycle.remaining_balance)}
                          </strong>
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                      <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2">
                        <div className="font-bold text-slate-800">
                          Riwayat Pencairan / Penambahan ({cycle.additions.length})
                        </div>
                        {cycle.additions.length === 0 ? (
                          <p className="text-slate-400 italic">Belum ada data pencairan.</p>
                        ) : (
                          <div className="space-y-2">
                            {cycle.additions.map((add, idx) => (
                              <div
                                key={`${cycle.id}-add-${idx}`}
                                className="p-2 rounded-lg bg-slate-50 border border-slate-200 space-y-1"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-mono font-semibold text-slate-800">
                                    {add.date} • Tempo: {add.due_date}
                                  </span>
                                  <span className="font-mono font-bold text-teal-700">
                                    + {formatCurrency(add.amount)}
                                  </span>
                                </div>
                                {add.notes && (
                                  <div className="text-slate-600">{add.notes}</div>
                                )}
                                {add.overdue_override && (
                                  <div className="p-1.5 rounded bg-red-50 border border-red-200 text-[11px] text-red-900">
                                    <strong>Overdue Override:</strong> {add.prev_due} →{' '}
                                    {add.new_due} | Disetujui oleh:{' '}
                                    <strong>{add.approved_by}</strong> | Alasan: {add.reason}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2">
                        <div className="font-bold text-slate-800">
                          Riwayat Angsuran ({cycle.installments.length})
                        </div>
                        {cycle.installments.length === 0 ? (
                          <p className="text-slate-400 italic">Belum ada pembayaran angsuran.</p>
                        ) : (
                          <div className="space-y-2">
                            {cycle.installments.map((inst) => {
                              const cancelKey = `${cycle.id}:${inst.installment_number}`;
                              return (
                                <div
                                  key={cancelKey}
                                  className="p-2 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                                >
                                  <div className="space-y-0.5">
                                    <div className="font-semibold text-slate-900">
                                      Angsuran ke-{inst.installment_number} •{' '}
                                      <span className="font-mono">{inst.date}</span>
                                    </div>
                                    <div className="text-[11px] text-slate-600">
                                      Bayar:{' '}
                                      <strong className="font-mono text-emerald-700">
                                        {formatCurrency(inst.amount)}
                                      </strong>{' '}
                                      • Sisa:{' '}
                                      <strong className="font-mono">
                                        {formatCurrency(inst.balance_after)}
                                      </strong>
                                      {inst.method ? ` • ${inst.method}` : ''}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={cancelingInstallmentKey === cancelKey}
                                    onClick={() =>
                                      void handleCancelBayarSendiriInstallment(cycle, inst)
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-700 disabled:opacity-50 cursor-pointer shrink-0"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    Batalkan Angsuran
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </DataOriginScope>
      )}
    </AdminLayout>
  );
}
