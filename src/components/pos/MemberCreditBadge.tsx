import React, { useEffect, useState } from 'react';
import { getMemberFinancials, type MemberFinancials } from '../../services/posCreditService';
import { formatCurrency } from '../../utils/formatCurrency';

interface Props {
  memberId: string;
  onFinancialsLoaded?: (data: MemberFinancials) => void;
  initialFinancials?: MemberFinancials | null;
  referenceDate?: string | null;
}

function isValidYmd(value: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function normalizeYmd(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 10);
  return isValidYmd(trimmed) ? trimmed : null;
}

function getTodayJakartaYmd(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (isValidYmd(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback ke tanggal lokal
  }
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeDiffDays(fromYmd: string, toYmd: string): number | null {
  if (!isValidYmd(fromYmd) || !isValidYmd(toYmd)) return null;
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  const fromMs = Date.UTC(fy, fm - 1, fd);
  const toMs = Date.UTC(ty, tm - 1, td);
  return Math.round((toMs - fromMs) / 86_400_000);
}

export default function MemberCreditBadge({
  memberId,
  onFinancialsLoaded,
  initialFinancials = null,
  referenceDate = null,
}: Props) {
  const [loading, setLoading] = useState(!initialFinancials);
  const [financials, setFinancials] = useState<MemberFinancials | null>(initialFinancials);

  useEffect(() => {
    if (initialFinancials) {
      setFinancials(initialFinancials);
      setLoading(false);
    }
  }, [initialFinancials]);

  useEffect(() => {
    if (!memberId) return;
    let cancelled = false;
    if (!initialFinancials) {
      setLoading(true);
    }
    getMemberFinancials(memberId)
      .then((data) => {
        if (cancelled) return;
        setFinancials(data);
        if (onFinancialsLoaded) onFinancialsLoaded(data);
      })
      .catch((err) => {
        console.error(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [memberId]);

  if (loading && !financials) {
    return <div className="text-xs text-slate-400 animate-pulse">Memuat limit kredit...</div>;
  }

  if (!financials) return null;

  const bonBerjalan = Math.max(
    0,
    Math.round(
      Number(
        financials.bonBerjalan ??
          financials.activeFlexibleCredit?.remaining_balance ??
          0
      ) || 0
    )
  );
  const bonDueDate = normalizeYmd(
    financials.bonDueDate ?? financials.activeFlexibleCredit?.due_date ?? null
  );
  const effectiveRefDate = normalizeYmd(referenceDate) || getTodayJakartaYmd();
  const diffDays = bonDueDate ? computeDiffDays(effectiveRefDate, bonDueDate) : null;
  const isOverdue =
    bonBerjalan > 0 &&
    (normalizeYmd(referenceDate)
      ? bonDueDate
        ? effectiveRefDate > bonDueDate
        : Boolean(financials.isBonOverdue)
      : Boolean(financials.isBonOverdue) || (Boolean(bonDueDate) && effectiveRefDate > bonDueDate));
  const isDueSoon =
    bonBerjalan > 0 &&
    !isOverdue &&
    diffDays !== null &&
    diffDays >= 0 &&
    diffDays <= 7;

  return (
    <div className="bg-surface-container-low p-3 rounded-lg border border-outline-variant/30 mt-2 space-y-2.5">
      <div className="flex flex-wrap gap-4 items-center">
        <div className="flex flex-col">
          <span className="text-[11px] text-on-surface-variant font-medium">
            Saldo Simpanan Belanja
          </span>
          <span className="text-sm font-bold text-primary">
            {formatCurrency(financials.belanjaBalance)}
          </span>
        </div>
        <div className="hidden sm:block w-px h-8 bg-outline-variant/30" />
        <div className="flex flex-col">
          <span className="text-[11px] text-on-surface-variant font-medium">
            Sisa Limit Bon Aman (THP &gt; 1.5jt)
          </span>
          <span
            className={`text-sm font-bold ${
              financials.remainingCreditLimit > 0 ? 'text-emerald-600' : 'text-error'
            }`}
          >
            {formatCurrency(financials.remainingCreditLimit)}
          </span>
        </div>
      </div>

      {bonBerjalan > 0 && (
        <div
          className={`pt-2.5 border-t border-outline-variant/30 rounded-lg px-2.5 py-2 text-xs ${
            isOverdue
              ? 'bg-rose-50 border border-rose-300 text-rose-900'
              : isDueSoon
                ? 'bg-amber-50 border border-amber-300 text-amber-900'
                : 'bg-surface border border-outline-variant/30 text-on-surface'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                <span className="font-medium">Bon Toko Berjalan:</span>{' '}
                <strong className="font-mono">{formatCurrency(bonBerjalan)}</strong>
              </span>
              <span>
                <span className="font-medium">Batas Waktu:</span>{' '}
                <strong className="font-mono">{bonDueDate || '-'}</strong>
              </span>
            </div>

            {isOverdue ? (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-rose-600 text-white">
                TERLAMBAT / OVERDUE
              </span>
            ) : isDueSoon ? (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500 text-white">
                {diffDays === 0
                  ? 'Jatuh Tempo Hari Ini'
                  : `Jatuh Tempo ${diffDays} Hari`}
              </span>
            ) : null}
          </div>

          {isOverdue && (
            <p className="mt-1 text-[11px] font-medium text-rose-700">
              Bon Toko melewati batas waktu — penambahan bon baru memerlukan persetujuan Admin.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
