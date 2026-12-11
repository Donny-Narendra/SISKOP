import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildMarkAllFiscalMonthsDirtyStmt,
  buildMarkFiscalMonthDirtyStmt,
  markAllFiscalMonthsDirtySafe,
  markFiscalMonthDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface InitialLoanInputRow {
  member_id?: unknown;
  nrp?: unknown;
  nama?: unknown;
  loan_type_id?: unknown;
  jenis_pinjaman?: unknown;
  loan_type_code?: unknown;
  loan_type_name?: unknown;
  jumlah_pinjaman?: unknown;
  principal_amount?: unknown;
  amount?: unknown;
  tenor?: unknown;
  nilai_angsuran?: unknown;
  monthly_target?: unknown;
  total_terangsur?: unknown;
  tgl_awal_pinjaman?: unknown;
  disbursed_at?: unknown;
  transaction_date?: unknown;
  notes?: unknown;
  isValid?: unknown;
  errorMessage?: unknown;
}

interface MemberRow {
  id: string;
  nrp: string;
  nama: string;
}

interface LoanTypeRow {
  id: string;
  code: string;
  name: string;
  financing_scheme: string;
}

interface ExistingInitialLoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  notes: string | null;
  transaction_date: string | null;
  disbursed_at: string | null;
  start_date: string | null;
  created_at: string | null;
}

function normalizeName(val: unknown): string {
  return String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function isValidYmd(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function clampToMaxYmd(candidate: string, maxDate: string): string {
  return candidate > maxDate ? maxDate : candidate;
}

function extractYearMonth(dueDate: string): { year: number; month: number } | null {
  const m = dueDate.trim().match(/^(\d{4})-(\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
}

/**
 * POST /api/loans/import
 * Impor batch saldo awal pinjaman (Clean Overwrite + pembuatan jadwal angsuran + histori angsuran pra-cutoff).
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawEffective = body.effective_date ?? body.effectiveDate;
  if (
    rawEffective !== undefined &&
    rawEffective !== null &&
    rawEffective !== '' &&
    !isValidYmd(rawEffective)
  ) {
    return jsonResponse(
      {
        error:
          'Tanggal aktif saldo awal pinjaman wajib diisi dengan format YYYY-MM-DD yang valid.',
      },
      400
    );
  }

  const todayDate = getTodayJakartaIso();
  const trimmedEffectiveDate = isValidYmd(rawEffective) ? rawEffective.trim() : todayDate;
  const recordCashFlow =
    body.record_cash_flow !== false && body.recordCashFlow !== false;
  const skipNameCheck = body.skip_name_check === true;
  const importMode = String(body.mode ?? '').trim().toLowerCase();
  const isFullReplaceMode = importMode === 'replace' || importMode === 'full';

  const rawRows = Array.isArray(body.rows)
    ? (body.rows as InitialLoanInputRow[])
    : Array.isArray(body.items)
      ? (body.items as InitialLoanInputRow[])
      : null;

  if (!rawRows || rawRows.length === 0) {
    return jsonResponse(
      { error: 'Tidak ada data baris saldo awal pinjaman untuk disimpan.' },
      400
    );
  }

  const [membersRes, loanTypesRes, existingInitialLoansRes] = await Promise.all([
    context.env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<MemberRow>(),
    context.env.DB.prepare(
      'SELECT id, code, name, financing_scheme FROM loan_types'
    ).all<LoanTypeRow>(),
    context.env.DB.prepare(
      `SELECT id, loan_number, member_id, loan_type_id, notes,
              transaction_date, disbursed_at, start_date, created_at
       FROM loans
       WHERE loan_number LIKE 'SALDO-AWAL-%'
          OR notes LIKE '%Saldo Awal Pinjaman%'`
    ).all<ExistingInitialLoanRow>(),
  ]);

  const memberById = new Map<string, MemberRow>();
  const memberByNrp = new Map<string, MemberRow>();
  for (const m of membersRes.results ?? []) {
    memberById.set(m.id, m);
    memberByNrp.set(String(m.nrp || '').trim(), m);
  }

  const loanTypeById = new Map<string, LoanTypeRow>();
  const loanTypeByKey = new Map<string, LoanTypeRow>();
  for (const lt of loanTypesRes.results ?? []) {
    loanTypeById.set(lt.id, lt);
    if (lt.code) loanTypeByKey.set(lt.code.trim().toLowerCase(), lt);
    if (lt.name) loanTypeByKey.set(lt.name.trim().toLowerCase(), lt);
  }

  const existingByMember = new Map<string, ExistingInitialLoanRow[]>();
  for (const l of existingInitialLoansRes.results ?? []) {
    const arr = existingByMember.get(l.member_id) ?? [];
    arr.push(l);
    existingByMember.set(l.member_id, arr);
  }

  interface PreparedImportLoan {
    loanNumber: string;
    member: MemberRow;
    loanType: LoanTypeRow;
    principalAmount: number;
    tenor: number;
    monthlyInstallment: number;
    totalTerangsur: number;
    disbursedDateStr: string;
    notes: string;
  }

  const skippedNrps: string[] = [];
  let skippedCount = 0;
  const preparedByLoanNumber = new Map<string, PreparedImportLoan>();

  for (const row of rawRows) {
    const nrpKey = String(row.nrp || '').trim();
    const memberIdInput = typeof row.member_id === 'string' ? row.member_id.trim() : '';
    const principalAmount = toIntRupiah(
      row.jumlah_pinjaman ?? row.principal_amount ?? row.amount,
      0
    );

    if (principalAmount <= 0) {
      skippedCount += 1;
      if (nrpKey) skippedNrps.push(nrpKey);
      continue;
    }

    if (row.isValid === false) {
      return jsonResponse(
        {
          error:
            typeof row.errorMessage === 'string' && row.errorMessage.trim()
              ? row.errorMessage.trim()
              : `Data saldo awal pinjaman untuk NRP ${nrpKey || '-'} tidak valid.`,
        },
        400
      );
    }

    const member =
      (memberIdInput ? memberById.get(memberIdInput) : undefined) ??
      (nrpKey ? memberByNrp.get(nrpKey) : undefined);

    if (!member) {
      return jsonResponse(
        {
          error: `NRP ${nrpKey || memberIdInput || '-'} (${String(row.nama || '-')}) belum terdaftar di sistem. Silakan isi/impor data anggotanya terlebih dahulu!`,
        },
        400
      );
    }

    const inputNama = typeof row.nama === 'string' ? row.nama.trim() : '';
    if (
      !skipNameCheck &&
      inputNama &&
      member.nama &&
      normalizeName(inputNama) !== normalizeName(member.nama)
    ) {
      return jsonResponse(
        {
          error: `Nama tidak cocok! Di berkas tertulis '${inputNama}', sedangkan di sistem untuk NRP ${member.nrp} terdaftar atas nama '${member.nama}'.`,
        },
        400
      );
    }

    const ltIdInput =
      typeof row.loan_type_id === 'string' ? row.loan_type_id.trim() : '';
    const ltKeyInput = String(
      row.jenis_pinjaman ?? row.loan_type_code ?? row.loan_type_name ?? ''
    )
      .trim()
      .toLowerCase();
    const loanType =
      (ltIdInput ? loanTypeById.get(ltIdInput) : undefined) ??
      (ltKeyInput ? loanTypeByKey.get(ltKeyInput) : undefined);

    if (!loanType) {
      return jsonResponse(
        {
          error: `Jenis pinjaman '${String(row.jenis_pinjaman ?? row.loan_type_code ?? ltIdInput ?? '-')}' untuk NRP ${member.nrp} tidak ditemukan di Master Produk.`,
        },
        400
      );
    }

    const tenor = Math.max(1, Math.trunc(Number(row.tenor || 1)));
    const rawMonthly = toIntRupiah(row.nilai_angsuran ?? row.monthly_target, 0);
    const monthlyInstallment =
      rawMonthly > 0 ? rawMonthly : Math.round(principalAmount / tenor);
    const totalTerangsur = Math.max(0, toIntRupiah(row.total_terangsur, 0));

    const rawDisbursed =
      row.tgl_awal_pinjaman ?? row.disbursed_at ?? row.transaction_date;
    const disbursedDateStr = isValidYmd(rawDisbursed)
      ? rawDisbursed.trim()
      : trimmedEffectiveDate;

    const cleanTypeCode = String(
      row.jenis_pinjaman || row.loan_type_code || loanType.code || loanType.name || 'PINJ'
    )
      .toUpperCase()
      .replace(/\s+/g, '');
    const loanNumber = `SALDO-AWAL-${member.nrp.trim()}-${cleanTypeCode}`;
    const notes =
      typeof row.notes === 'string' && row.notes.trim()
        ? row.notes.trim()
        : 'Saldo Awal Pinjaman';

    preparedByLoanNumber.set(loanNumber, {
      loanNumber,
      member,
      loanType,
      principalAmount,
      tenor,
      monthlyInstallment,
      totalTerangsur,
      disbursedDateStr,
      notes,
    });
  }

  const preparedItems = Array.from(preparedByLoanNumber.values());
  const oldLoanIdsToDelete = new Set<string>();
  let minDate: string | null = null;

  for (const item of preparedItems) {
    const memberExisting = existingByMember.get(item.member.id) ?? [];
    for (const old of memberExisting) {
      const sameNumber = old.loan_number === item.loanNumber;
      const sameInitialType =
        old.loan_type_id === item.loanType.id &&
        String(old.notes || '').includes('Saldo Awal Pinjaman');
      if (sameNumber || sameInitialType) {
        oldLoanIdsToDelete.add(old.id);
        minDate = pickEarliestDate(
          minDate,
          old.transaction_date,
          old.disbursed_at,
          old.start_date,
          old.created_at
        );
      }
    }
  }

  // Clean Overwrite: bersihkan cash_flow, loan_repayments, loan_schedules, & loans saldo awal lama
  if (oldLoanIdsToDelete.size > 0) {
    const oldLoanIds = Array.from(oldLoanIdsToDelete);
    const deleteStatements: D1PreparedStatement[] = [];

    for (const oldId of oldLoanIds) {
      deleteStatements.push(
        context.env.DB.prepare(
          `DELETE FROM cash_flow
           WHERE reference_id = ?
              OR reference_id IN (SELECT id FROM loan_schedules WHERE loan_id = ?)
              OR reference_id IN (SELECT id FROM loan_repayments WHERE loan_id = ?)`
        ).bind(oldId, oldId, oldId),
        context.env.DB.prepare('DELETE FROM loan_repayments WHERE loan_id = ?').bind(oldId),
        context.env.DB.prepare('DELETE FROM loan_schedules WHERE loan_id = ?').bind(oldId),
        context.env.DB.prepare('DELETE FROM loans WHERE id = ?').bind(oldId)
      );
    }

    await executeChunkedBatch(context.env.DB, deleteStatements, 60);
  }

  const nowIso = new Date().toISOString();
  const insertStatements: D1PreparedStatement[] = [];
  let insertedCount = 0;

  for (const item of preparedItems) {
    const loanId = crypto.randomUUID();
    const {
      loanNumber,
      member,
      loanType,
      principalAmount,
      tenor,
      monthlyInstallment,
      totalTerangsur,
      disbursedDateStr,
      notes,
    } = item;
    minDate = pickEarliestDate(minDate, disbursedDateStr);

    const sisaPinjaman = Math.max(0, principalAmount - totalTerangsur);
    const useExplicitMonthly =
      monthlyInstallment > 0 && monthlyInstallment * (tenor - 1) <= principalAmount;
    const baseAuto = Math.floor(principalAmount / tenor);
    const remAuto = principalAmount - baseAuto * tenor;

    const [disbYear, disbMonth] = disbursedDateStr.split('-').map(Number);
    let remainingPaid = totalTerangsur;
    let paidPeriodsCount = 0;

    const preparedSchedules: Array<{
      id: string;
      periodNumber: number;
      dueDate: string;
      targetAmount: number;
      paidAmount: number;
      status: 'paid' | 'partial' | 'unpaid';
    }> = [];

    for (let period = 1; period <= tenor; period++) {
      const totalMonths = disbYear * 12 + (disbMonth - 1) + period;
      const schedYear = Math.floor(totalMonths / 12);
      const schedMonth = (totalMonths % 12) + 1;
      const dueDate = getEffectivePeriodDateIso(schedYear, schedMonth);

      const targetAmount = useExplicitMonthly
        ? period < tenor
          ? monthlyInstallment
          : Math.max(0, principalAmount - monthlyInstallment * (tenor - 1))
        : period < tenor
          ? baseAuto
          : baseAuto + remAuto;

      let paidAmount = 0;
      let status: 'paid' | 'partial' | 'unpaid' = 'unpaid';

      if (remainingPaid >= targetAmount && targetAmount > 0) {
        status = 'paid';
        paidAmount = targetAmount;
        remainingPaid = Math.max(0, remainingPaid - targetAmount);
        paidPeriodsCount += 1;
      } else if (remainingPaid > 0) {
        status = 'partial';
        paidAmount = remainingPaid;
        remainingPaid = 0;
      }

      preparedSchedules.push({
        id: crypto.randomUUID(),
        periodNumber: period,
        dueDate,
        targetAmount,
        paidAmount,
        status,
      });
    }

    const allPeriodsPaid = paidPeriodsCount >= tenor;
    const isFullySettled =
      principalAmount > 0 &&
      totalTerangsur >= principalAmount &&
      sisaPinjaman <= 0 &&
      allPeriodsPaid;
    const loanStatus = isFullySettled ? 'paid' : 'active';

    insertStatements.push(
      context.env.DB.prepare(
        `INSERT INTO loans (
           id, loan_number, member_id, loan_type_id, refinanced_loan_id, topup_settlement_amount,
           purpose, item_description, amount, principal_amount, cost_price, markup_amount,
           tenor, agreed_tenor_months, monthly_target, planned_installment_amount,
           sisa_pinjaman, status, start_date, transaction_date, disbursed_at,
           approved_by, approved_at, applied_at, notes, created_at, updated_at
         ) VALUES (?, ?, ?, ?, NULL, 0, NULL, NULL, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        loanId,
        loanNumber,
        member.id,
        loanType.id,
        principalAmount,
        principalAmount,
        principalAmount,
        tenor,
        tenor,
        monthlyInstallment,
        monthlyInstallment,
        sisaPinjaman,
        loanStatus,
        disbursedDateStr,
        disbursedDateStr,
        `${disbursedDateStr}T08:00:00.000Z`,
        context.data.user!.id,
        nowIso,
        nowIso,
        notes,
        nowIso,
        nowIso
      )
    );

    const memberSeg = [member.nrp, member.nama].filter(Boolean).join(' - ');

    for (const sched of preparedSchedules) {
      insertStatements.push(
        context.env.DB.prepare(
          `INSERT INTO loan_schedules (
             id, loan_id, period_number, due_date, target_amount,
             principal_portion, margin_portion, paid_amount, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
        ).bind(
          sched.id,
          loanId,
          sched.periodNumber,
          sched.dueDate,
          sched.targetAmount,
          sched.targetAmount,
          sched.paidAmount,
          sched.status,
          nowIso,
          nowIso
        )
      );

      if (sched.paidAmount > 0) {
        const repaymentId = crypto.randomUUID();
        const receiptNo = `KW-MIGRASI/${loanNumber}/B${sched.periodNumber}`;
        const safePaymentDate = clampToMaxYmd(sched.dueDate, todayDate);
        const ym = extractYearMonth(sched.dueDate);
        const effectiveTxDate = ym
          ? getEffectivePeriodDateIso(ym.year, ym.month)
          : safePaymentDate;
        minDate = pickEarliestDate(minDate, effectiveTxDate);
        const paymentIso = `${safePaymentDate}T08:00:00.000Z`;

        insertStatements.push(
          context.env.DB.prepare(
            `INSERT INTO loan_repayments (
               id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
               period_year, period_month, transaction_date, payment_date,
               payment_method, receipt_number, notes, created_by, created_at
             ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'SALDO_AWAL_MIGRASI', ?, ?, ?, ?)`
          ).bind(
            repaymentId,
            loanId,
            sched.id,
            sched.paidAmount,
            sched.paidAmount,
            ym?.year ?? null,
            ym?.month ?? null,
            effectiveTxDate,
            paymentIso,
            receiptNo,
            `Angsuran Saldo Awal Migrasi (${loanNumber}) Bln ke-${sched.periodNumber}`,
            context.data.user!.id,
            paymentIso
          )
        );

        if (recordCashFlow) {
          insertStatements.push(
            context.env.DB.prepare(
              `INSERT INTO cash_flow (
                 id, direction, amount, category, reference_id, description,
                 transaction_date, created_by, created_at
               ) VALUES (?, 'in', ?, 'loan_repayment', ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              sched.paidAmount,
              repaymentId,
              `Angsuran Pinjaman (${loanNumber}) Bln ke-${sched.periodNumber}${memberSeg ? ` — ${memberSeg}` : ''} [${receiptNo}]`,
              effectiveTxDate,
              context.data.user!.id,
              paymentIso
            )
          );
        }
      }
    }

    insertedCount += 1;
  }

  if (insertStatements.length > 0) {
    const dirtyStmt = isFullReplaceMode
      ? buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso)
      : buildMarkFiscalMonthDirtyStmt(context.env.DB, minDate, nowIso);
    if (dirtyStmt) {
      insertStatements.push(dirtyStmt);
    }
    await executeChunkedBatch(context.env.DB, insertStatements, 60);
  } else if (oldLoanIdsToDelete.size > 0) {
    if (isFullReplaceMode) {
      await markAllFiscalMonthsDirtySafe(context.env.DB, nowIso);
    } else {
      await markFiscalMonthDirtySafe(context.env.DB, minDate, nowIso);
    }
  }

  if (oldLoanIdsToDelete.size > 0 || insertStatements.length > 0) {
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  return jsonResponse(
    {
      success: true,
      insertedCount,
      skippedCount,
      skippedNrps,
      effectiveDate: trimmedEffectiveDate,
    },
    200
  );
};
