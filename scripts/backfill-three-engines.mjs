#!/usr/bin/env node
/**
 * Utilitas Backfill Idempoten (--local ONLY) & Gerbang Rekonsiliasi Rp 0
 * Arsitektur 3 Mesin "1 Baris + JSON" SISKOP — Fase 1
 *
 * Aturan Ketat:
 * - HANYA menargetkan Cloudflare D1 lokal (`siskop-db --local`). Menolak keras `--remote`.
 * - 0 query & 0 row writes ke `audit_logs`.
 * - Menggunakan dirty-check WHERE pada setiap UPDATE dan ON CONFLICT DO UPDATE WHERE (dilarang INSERT OR REPLACE).
 * - Exit code 0 HANYA jika seluruh selisih agregat tepat Rp 0.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DB_NAME = 'siskop-db';

// ============================================================================
// 1. STRICT --local GUARD
// ============================================================================
const cliArgs = process.argv.slice(2);
if (
  cliArgs.some((arg) => arg.toLowerCase().includes('--remote') || arg.toLowerCase() === 'remote') ||
  process.env.WRANGLER_REMOTE === '1'
) {
  console.error('❌ DIBLOKIR: Skrip backfill Fase 1 HANYA diizinkan berjalan pada mode --local.');
  process.exit(1);
}

// ============================================================================
// 2. WRANGLER D1 LOCAL HELPERS
// ============================================================================
function sqlQuote(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '0';
    return String(Math.trunc(val));
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

function runD1LocalJson(sql) {
  const tmpFile = path.join(os.tmpdir(), `siskop-d1-query-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`);
  fs.writeFileSync(tmpFile, sql, 'utf8');
  try {
    const res = spawnSync(
      'npx',
      ['wrangler', 'd1', 'execute', DB_NAME, '--local', '--json', '--file', tmpFile],
      {
        encoding: 'utf8',
        shell: process.platform === 'win32',
        maxBuffer: 50 * 1024 * 1024,
      }
    );

    if (res.status !== 0) {
      throw new Error(
        `Wrangler D1 --local gagal (exit ${res.status}):\n${res.stderr || res.stdout}`
      );
    }

    const stdout = (res.stdout || '').trim();
    const jsonStart = stdout.indexOf('[');
    if (jsonStart === -1) {
      throw new Error(`Output JSON Wrangler tidak ditemukan:\n${stdout}`);
    }
    return JSON.parse(stdout.slice(jsonStart));
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
}

function queryRows(sql) {
  const parsed = runD1LocalJson(sql);
  return parsed[0]?.results ?? [];
}

function executeStatementsChunked(statements, chunkSize = 40) {
  let totalChanges = 0;
  for (let i = 0; i < statements.length; i += chunkSize) {
    const chunk = statements.slice(i, i + chunkSize);
    if (chunk.length === 0) continue;
    const parsed = runD1LocalJson(chunk.join('\n'));
    for (const item of parsed) {
      totalChanges += Number(item?.meta?.changes ?? 0);
    }
  }
  return totalChanges;
}

// ============================================================================
// 3. SHARED PERIOD / MATH HELPERS (SELARAS DENGAN src/shared/engines/)
// ============================================================================
function toPeriodKey(year, month, fallbackDate) {
  const y = Number(year);
  const m = Number(month);
  if (Number.isInteger(y) && y >= 1900 && Number.isInteger(m) && m >= 1 && m <= 12) {
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
  }
  if (typeof fallbackDate === 'string' && /^\d{4}-\d{2}/.test(fallbackDate)) {
    return fallbackDate.slice(0, 7);
  }
  return '2026-01';
}

function addMonths(period, offset) {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const total = y * 12 + (m - 1) + offset;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`;
}

function isWithdrawalTxType(txType) {
  const normalized = String(txType || '').toLowerCase().trim();
  return [
    'withdrawal',
    'withdraw',
    'out',
    'debit',
    'pos_spend',
    'lebaran_payout',
    'clearance',
    'tarik',
  ].includes(normalized);
}

function safeParseJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function summarizeDepositMonthlyJson(raw) {
  const obj = safeParseJsonObject(raw);
  let totalIn = 0;
  let totalOut = 0;
  let keyCount = 0;
  for (const bucket of Object.values(obj)) {
    if (!bucket || typeof bucket !== 'object') continue;
    keyCount += 1;
    totalIn += Math.max(0, Math.trunc(Number(bucket.in ?? 0)));
    totalOut += Math.max(0, Math.trunc(Number(bucket.out ?? 0)));
  }
  return { totalIn, totalOut, keyCount };
}

function isPostCutoverLoanRow(loan, loanSchedsCount, loanRepaysCount) {
  const closedReasonUpper = String(loan.closed_reason || '').trim().toUpperCase();
  if (
    ['RESIGNATION_SETTLED', 'CONVERTED_TO_SETTLEMENT_DEBT', 'TOPUP_COMPENSATION', 'LUNAS_NORMAL'].includes(
      closedReasonUpper
    )
  ) {
    return true;
  }
  const existingHistory = safeParseJsonArray(loan.payment_history_json);
  if (existingHistory.length > loanRepaysCount) {
    return true;
  }
  if (
    loanSchedsCount === 0 &&
    loanRepaysCount === 0 &&
    (existingHistory.length > 0 ||
      Boolean(loan.updated_at && loan.created_at && loan.updated_at !== loan.created_at))
  ) {
    return true;
  }
  return false;
}

// ============================================================================
// 4. BACKFILL MESIN 1 — PINJAMAN BERJADWAL (`loans`)
// ============================================================================
function backfillLoans() {
  const loans = queryRows(`
    SELECT l.*, COALESCE(lt.code, 'REGULER') AS resolved_type_code
    FROM loans l
    LEFT JOIN loan_types lt ON l.loan_type_id = lt.id
    ORDER BY l.created_at ASC;
  `);

  if (loans.length === 0) {
    return { scanned: 0, updatedRows: 0, skippedPostCutover: 0 };
  }

  const schedules = queryRows(`
    SELECT * FROM loan_schedules ORDER BY loan_id ASC, period_number ASC;
  `);
  const repayments = queryRows(`
    SELECT * FROM loan_repayments ORDER BY loan_id ASC, transaction_date ASC, created_at ASC;
  `);

  const schedulesByLoan = new Map();
  for (const s of schedules) {
    const arr = schedulesByLoan.get(s.loan_id) || [];
    arr.push(s);
    schedulesByLoan.set(s.loan_id, arr);
  }

  const repaymentsByLoan = new Map();
  for (const r of repayments) {
    const arr = repaymentsByLoan.get(r.loan_id) || [];
    arr.push(r);
    repaymentsByLoan.set(r.loan_id, arr);
  }

  const statements = [];
  let skippedPostCutover = 0;

  for (const loan of loans) {
    const loanScheds = schedulesByLoan.get(loan.id) || [];
    const loanRepays = repaymentsByLoan.get(loan.id) || [];

    if (isPostCutoverLoanRow(loan, loanScheds.length, loanRepays.length)) {
      skippedPostCutover += 1;
      continue;
    }

    const principal = Math.max(0, Math.trunc(Number(loan.principal_amount || loan.amount || 0)));
    const tenor = Math.max(1, Math.trunc(Number(loan.agreed_tenor_months || loan.tenor || 1)));
    const monthlyInstallment = principal > 0 ? Math.floor(principal / tenor) : 0;
    const lastInstallmentAmount =
      principal > 0 ? principal - monthlyInstallment * (tenor - 1) : 0;

    const approvalDate = String(
      loan.approved_at || loan.disbursed_at || loan.transaction_date || '2026-01-01'
    ).slice(0, 10);
    const firstDuePeriod =
      loanScheds.length > 0 && loanScheds[0].due_date
        ? String(loanScheds[0].due_date).slice(0, 7)
        : approvalDate.slice(0, 7);

    const isClosedLegacy = ['paid', 'paid_off', 'completed', 'rejected'].includes(
      String(loan.status || '').toLowerCase()
    );

    const paymentHistory = [];
    let termCursor = 1;
    for (const r of loanRepays) {
      const amt = Math.max(0, Math.trunc(Number(r.amount_paid || 0)));
      if (amt <= 0) continue;
      const dateStr = String(r.transaction_date || approvalDate).slice(0, 10);
      const period = toPeriodKey(r.period_year, r.period_month, dateStr);
      const termNo = Math.min(tenor, termCursor);
      paymentHistory.push({
        ref: r.receipt_number || r.id,
        date: dateStr,
        period,
        kind: 'REGULAR',
        from_term: termNo,
        to_term: termNo,
        amount: amt,
        method: r.payment_method || 'tunai',
      });
      termCursor += 1;
    }

    const legacyRemaining = isClosedLegacy
      ? 0
      : Math.max(0, Math.trunc(Number(loan.sisa_pinjaman ?? principal)));
    const paidPrincipal = Math.max(0, principal - legacyRemaining);
    const paidTermsCount =
      loanScheds.length > 0
        ? loanScheds.filter((s) => String(s.status).toLowerCase() === 'paid').length
        : Math.min(tenor, paymentHistory.length);

    let nextUnpaidPeriod = null;
    if (legacyRemaining > 0) {
      const firstUnpaid = loanScheds.find((s) => String(s.status).toLowerCase() !== 'paid');
      nextUnpaidPeriod = firstUnpaid?.due_date
        ? String(firstUnpaid.due_date).slice(0, 7)
        : addMonths(firstDuePeriod, Math.min(tenor - 1, paidTermsCount));
    }

    const monthlySummary = {};
    const yearlySummary = {};
    const approvalPeriod = approvalDate.slice(0, 7);
    const approvalYear = approvalPeriod.slice(0, 4);

    let runningRem = principal;
    const paidByPeriod = new Map();
    for (const entry of paymentHistory) {
      const cur = paidByPeriod.get(entry.period) || { paid: 0, terms: 0 };
      cur.paid += entry.amount;
      cur.terms += entry.to_term - entry.from_term + 1;
      paidByPeriod.set(entry.period, cur);
    }

    const allPeriods = Array.from(new Set([approvalPeriod, ...paidByPeriod.keys()])).sort();
    for (const p of allPeriods) {
      const act = paidByPeriod.get(p) || { paid: 0, terms: 0 };
      runningRem = Math.max(0, runningRem - act.paid);
      monthlySummary[p] = {
        paid: act.paid,
        remaining: runningRem,
        terms_paid: act.terms,
      };
      const y = p.slice(0, 4);
      const yb = yearlySummary[y] || {
        disbursed: y === approvalYear ? principal : 0,
        paid: 0,
        end_remaining: runningRem,
        terms_paid: 0,
      };
      yb.paid += act.paid;
      yb.terms_paid += act.terms;
      yb.end_remaining = runningRem;
      yearlySummary[y] = yb;
    }

    const loanTypeCode = String(loan.resolved_type_code || 'REGULER').toUpperCase();
    const paymentHistoryJson = JSON.stringify(paymentHistory);
    const monthlySummaryJson = JSON.stringify(monthlySummary);
    const yearlySummaryJson = JSON.stringify(yearlySummary);
    const closedAt = isClosedLegacy ? loan.closed_at || approvalDate : null;
    const closedReason = isClosedLegacy ? loan.closed_reason || 'BACKFILL_PAID' : null;

    // Dirty-check WHERE agar 0 row writes jika nilai sudah identik
    statements.push(`
UPDATE loans
SET
  loan_type_code = ${sqlQuote(loanTypeCode)},
  first_due_period = ${sqlQuote(firstDuePeriod)},
  monthly_installment = ${monthlyInstallment},
  last_installment_amount = ${lastInstallmentAmount},
  paid_terms_count = ${paidTermsCount},
  paid_principal = ${paidPrincipal},
  remaining_principal = ${legacyRemaining},
  next_unpaid_period = ${sqlQuote(nextUnpaidPeriod)},
  closed_at = ${sqlQuote(closedAt)},
  closed_reason = ${sqlQuote(closedReason)},
  payment_history_json = ${sqlQuote(paymentHistoryJson)},
  monthly_summary_json = ${sqlQuote(monthlySummaryJson)},
  yearly_summary_json = ${sqlQuote(yearlySummaryJson)}
WHERE id = ${sqlQuote(loan.id)}
  AND (
    COALESCE(loan_type_code, '') != ${sqlQuote(loanTypeCode)}
    OR COALESCE(first_due_period, '') != ${sqlQuote(firstDuePeriod)}
    OR monthly_installment != ${monthlyInstallment}
    OR last_installment_amount != ${lastInstallmentAmount}
    OR paid_terms_count != ${paidTermsCount}
    OR paid_principal != ${paidPrincipal}
    OR remaining_principal != ${legacyRemaining}
    OR COALESCE(next_unpaid_period, '') != COALESCE(${sqlQuote(nextUnpaidPeriod)}, '')
    OR payment_history_json != ${sqlQuote(paymentHistoryJson)}
    OR monthly_summary_json != ${sqlQuote(monthlySummaryJson)}
    OR yearly_summary_json != ${sqlQuote(yearlySummaryJson)}
  );`);
  }

  const updatedRows = executeStatementsChunked(statements);
  return { scanned: loans.length, updatedRows, skippedPostCutover };
}

// ============================================================================
// 5. BACKFILL MESIN 2 — SIMPANAN (`member_deposits`)
// ============================================================================
function backfillMemberDeposits() {
  const deposits = queryRows(`
    SELECT md.*, UPPER(dt.code) AS resolved_type_code
    FROM member_deposits md
    INNER JOIN deposit_types dt ON md.deposit_type_id = dt.id
    ORDER BY md.created_at ASC;
  `);

  if (deposits.length === 0) {
    return { scanned: 0, updatedRows: 0, skippedPostCutover: 0 };
  }

  const transactions = queryRows(`
    SELECT * FROM deposit_transactions
    ORDER BY member_deposit_id ASC, transaction_date ASC, created_at ASC;
  `);

  const txByDeposit = new Map();
  for (const tx of transactions) {
    const arr = txByDeposit.get(tx.member_deposit_id) || [];
    arr.push(tx);
    txByDeposit.set(tx.member_deposit_id, arr);
  }

  const statements = [];
  let skippedPostCutover = 0;

  for (const dep of deposits) {
    const txs = txByDeposit.get(dep.id) || [];
    const monthlyMap = new Map();

    for (const tx of txs) {
      const amt = Math.abs(Math.trunc(Number(tx.amount || 0)));
      if (amt <= 0) continue;
      const periodKey = toPeriodKey(
        tx.for_year ?? tx.period_year,
        tx.for_month ?? tx.period_month,
        tx.transaction_date
      );
      const bucket = monthlyMap.get(periodKey) || { in: 0, out: 0, end_bal: 0, paid: false };
      if (isWithdrawalTxType(tx.transaction_type)) {
        bucket.out += amt;
      } else {
        bucket.in += amt;
        bucket.paid = true;
      }
      monthlyMap.set(periodKey, bucket);
    }

    const sortedPeriods = Array.from(monthlyMap.keys()).sort();
    const monthlySummary = {};
    const yearlySummary = {};
    let runningBalance = 0;
    let totalIn = 0;
    let totalOut = 0;
    let lastPaidPeriod = null;

    for (const p of sortedPeriods) {
      const b = monthlyMap.get(p);
      runningBalance += b.in - b.out;
      totalIn += b.in;
      totalOut += b.out;
      if (b.paid) lastPaidPeriod = p;

      monthlySummary[p] = {
        in: b.in,
        out: b.out,
        end_bal: runningBalance,
        paid: b.paid,
      };

      const y = p.slice(0, 4);
      const yb = yearlySummary[y] || { in: 0, out: 0, end_bal: runningBalance, paid_months: 0 };
      yb.in += b.in;
      yb.out += b.out;
      yb.end_bal = runningBalance;
      if (b.paid) yb.paid_months += 1;
      yearlySummary[y] = yb;
    }

    // Lindungi baris simpanan pasca-cutover (Engine 2 / Kliring Fase 5 CLOSED)
    const isClosedDep =
      String(dep.status || '').trim().toUpperCase() === 'CLOSED' ||
      Number(dep.is_terminated || 0) === 1;
    const existingMon = summarizeDepositMonthlyJson(dep.monthly_summary_json);
    const hasEngine2Divergence =
      (txs.length === 0 && existingMon.keyCount > 0) ||
      (txs.length > 0 &&
        (existingMon.totalIn !== totalIn ||
          existingMon.totalOut !== totalOut ||
          Math.trunc(Number(dep.total_in_all_time ?? 0)) !== totalIn ||
          Math.trunc(Number(dep.total_out_all_time ?? 0)) !== totalOut));

    if (isClosedDep || hasEngine2Divergence) {
      skippedPostCutover += 1;
      continue;
    }

    // Jika tidak ada baris transaksi tapi saldo kolom balance > 0, pertahankan saldo aktual
    const finalBalance = txs.length > 0 ? runningBalance : Math.trunc(Number(dep.balance || 0));
    const typeCode = String(dep.resolved_type_code || '').toUpperCase();
    const status = Number(dep.is_terminated || 0) === 1 ? 'CLOSED' : 'ACTIVE';
    const monthlySummaryJson = JSON.stringify(monthlySummary);
    const yearlySummaryJson = JSON.stringify(yearlySummary);

    statements.push(`
UPDATE member_deposits
SET
  deposit_type_code = ${sqlQuote(typeCode)},
  balance = ${finalBalance},
  total_in_all_time = ${totalIn},
  total_out_all_time = ${totalOut},
  last_paid_period = ${sqlQuote(lastPaidPeriod)},
  status = ${sqlQuote(status)},
  monthly_summary_json = ${sqlQuote(monthlySummaryJson)},
  yearly_summary_json = ${sqlQuote(yearlySummaryJson)}
WHERE id = ${sqlQuote(dep.id)}
  AND (
    COALESCE(deposit_type_code, '') != ${sqlQuote(typeCode)}
    OR balance != ${finalBalance}
    OR total_in_all_time != ${totalIn}
    OR total_out_all_time != ${totalOut}
    OR COALESCE(last_paid_period, '') != COALESCE(${sqlQuote(lastPaidPeriod)}, '')
    OR COALESCE(status, '') != ${sqlQuote(status)}
    OR monthly_summary_json != ${sqlQuote(monthlySummaryJson)}
    OR yearly_summary_json != ${sqlQuote(yearlySummaryJson)}
  );`);
  }

  const updatedRows = executeStatementsChunked(statements);
  return { scanned: deposits.length, updatedRows, skippedPostCutover };
}

// ============================================================================
// 6. BACKFILL MESIN 3 — PIUTANG BERGULIR (`flexible_credits`)
// ============================================================================
function buildFlexibleCreditPeriodSummaries(rawAdditions, rawInstallments) {
  const sortedAdditions = [...rawAdditions].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (typeof a.seq === 'number' && typeof b.seq === 'number' && a.seq !== b.seq) {
      return a.seq - b.seq;
    }
    return 0;
  });
  const sortedInstallments = [...rawInstallments].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return (a.installment_number || 0) - (b.installment_number || 0);
  });

  const events = [];
  sortedAdditions.forEach((a, i) => {
    events.push({ kind: 'ADD', date: a.date, period: a.period, amount: a.amount, order: i });
  });
  sortedInstallments.forEach((p, i) => {
    events.push({ kind: 'PAY', date: p.date, period: p.period, amount: p.amount, order: i, idx: i });
  });

  events.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.kind !== b.kind) return a.kind === 'ADD' ? -1 : 1;
    return a.order - b.order;
  });

  const additionMetricsByIdx = new Map();
  const balanceAfterByIdx = new Map();
  const periodTotals = new Map();
  let running = 0;

  for (const ev of events) {
    const bucket = periodTotals.get(ev.period) ?? { added: 0, paid: 0 };
    if (ev.kind === 'ADD') {
      const prevRem = running;
      running += ev.amount;
      additionMetricsByIdx.set(ev.order, {
        seq: ev.order + 1,
        prev_rem: prevRem,
        new_rem: running,
      });
      bucket.added += ev.amount;
    } else {
      running = Math.max(0, running - ev.amount);
      bucket.paid += ev.amount;
      balanceAfterByIdx.set(ev.idx, running);
    }
    periodTotals.set(ev.period, bucket);
  }

  const normalizedAdditions = sortedAdditions.map((item, i) => {
    const metrics = additionMetricsByIdx.get(i);
    return {
      ...item,
      seq: metrics ? metrics.seq : i + 1,
      prev_rem: metrics ? metrics.prev_rem : item.prev_rem ?? 0,
      new_rem: metrics ? metrics.new_rem : item.new_rem ?? item.amount,
    };
  });

  const normalizedInstallments = sortedInstallments.map((item, i) => ({
    ...item,
    installment_number: i + 1,
    balance_after: balanceAfterByIdx.has(i) ? balanceAfterByIdx.get(i) : Math.max(0, running),
  }));

  const sortedPeriods = Array.from(periodTotals.keys()).sort();
  const monthlySummary = {};
  const yearlySummary = {};
  let runningEndBal = 0;

  for (const period of sortedPeriods) {
    const t = periodTotals.get(period);
    runningEndBal = Math.max(0, runningEndBal + t.added - t.paid);
    monthlySummary[period] = {
      added: t.added,
      paid: t.paid,
      end_bal: runningEndBal,
    };

    const yearKey = period.slice(0, 4);
    const yb = yearlySummary[yearKey] ?? {
      added: 0,
      paid: 0,
      end_bal: runningEndBal,
    };
    yb.added += t.added;
    yb.paid += t.paid;
    yb.end_bal = runningEndBal;
    yearlySummary[yearKey] = yb;
  }

  return {
    additions: normalizedAdditions,
    installments: normalizedInstallments,
    monthlySummary,
    yearlySummary,
  };
}

function safeParseJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function backfillFlexibleCredits() {
  const statements = [];
  let scanned = 0;
  let skippedPostCutover = 0;

  // Catat seluruh baris eksisting & siklus ACTIVE agar backfill tidak menimpa baris pasca-cutover
  // maupun melanggar indeks unik `uq_flexible_credits_active`.
  const existingFcRows = queryRows(`
    SELECT id, member_id, credit_type, status, created_at, updated_at
    FROM flexible_credits;
  `);
  const existingById = new Map();
  const activeByMemberType = new Map();
  for (const row of existingFcRows) {
    existingById.set(row.id, row);
    if (String(row.status || '').toUpperCase() === 'ACTIVE') {
      activeByMemberType.set(
        `${row.member_id}::${String(row.credit_type || '').toUpperCase()}`,
        row
      );
    }
  }

  // 6A. BON_TOKO dari store_credit_installment_plans + store_credit_schedules
  const scPlans = queryRows(`
    SELECT * FROM store_credit_installment_plans
    WHERE status IN ('active', 'paid_off')
    ORDER BY created_at ASC;
  `);
  const scSchedules = queryRows(`
    SELECT * FROM store_credit_schedules ORDER BY plan_id ASC, period_number ASC;
  `);

  const schedByPlan = new Map();
  for (const s of scSchedules) {
    const arr = schedByPlan.get(s.plan_id) || [];
    arr.push(s);
    schedByPlan.set(s.plan_id, arr);
  }

  for (const plan of scPlans) {
    scanned += 1;
    const fcId = `fc-bon-${plan.id}`;
    const scheds = schedByPlan.get(plan.id) || [];
    const totalPrincipal = Math.max(0, Math.trunc(Number(plan.total_consolidated_debt || 0)));
    const totalPaid = scheds.reduce((sum, s) => sum + Math.trunc(Number(s.paid_amount || 0)), 0);
    const remaining = Math.max(0, totalPrincipal - totalPaid);
    const openedDate = String(plan.created_at || '2026-01-01').slice(0, 10);
    const dueDate =
      scheds.length > 0 && scheds[scheds.length - 1].due_date
        ? String(scheds[scheds.length - 1].due_date).slice(0, 10)
        : openedDate;
    const status = remaining === 0 || plan.status === 'paid_off' ? 'PAID' : 'ACTIVE';

    const existingRow = existingById.get(fcId);
    const wasMutatedPostCutover = Boolean(
      existingRow &&
        existingRow.updated_at &&
        existingRow.created_at &&
        existingRow.updated_at !== existingRow.created_at
    );
    const activeCollision =
      status === 'ACTIVE' ? activeByMemberType.get(`${plan.member_id}::BON_TOKO`) : null;

    if (wasMutatedPostCutover || (activeCollision && activeCollision.id !== fcId)) {
      skippedPostCutover += 1;
      continue;
    }

    const rawAdditions = [
      {
        date: openedDate,
        period: openedDate.slice(0, 7),
        amount: totalPrincipal,
        due_date: dueDate,
        ref: plan.latest_sale_id || plan.id,
      },
    ];
    const rawInstallments = [];
    let instNo = 0;
    for (const s of scheds) {
      const paid = Math.trunc(Number(s.paid_amount || 0));
      if (paid <= 0) continue;
      instNo += 1;
      const d = String(s.transaction_date || s.paid_at || s.due_date || openedDate).slice(0, 10);
      rawInstallments.push({
        installment_number: instNo,
        date: d,
        period: d.slice(0, 7),
        amount: paid,
        balance_after: 0,
        ref: s.receipt_number || s.id,
      });
    }

    const { additions, installments, monthlySummary, yearlySummary } =
      buildFlexibleCreditPeriodSummaries(rawAdditions, rawInstallments);

    if (status === 'ACTIVE') {
      activeByMemberType.set(`${plan.member_id}::BON_TOKO`, {
        id: fcId,
        member_id: plan.member_id,
        credit_type: 'BON_TOKO',
        status: 'ACTIVE',
      });
    }

    const closedAt =
      status === 'PAID'
        ? installments[installments.length - 1]?.date || dueDate
        : null;
    const addJson = JSON.stringify(additions);
    const instJson = JSON.stringify(installments);
    const monJson = JSON.stringify(monthlySummary);
    const yrJson = JSON.stringify(yearlySummary);

    statements.push(`
INSERT INTO flexible_credits (
  id, member_id, credit_type, opened_date, last_addition_date, due_date,
  total_principal_accumulated, total_paid, remaining_balance,
  addition_count, installment_count, status, closed_at,
  additions_json, installments_json, monthly_summary_json, yearly_summary_json
) VALUES (
  ${sqlQuote(fcId)}, ${sqlQuote(plan.member_id)}, 'BON_TOKO', ${sqlQuote(openedDate)}, ${sqlQuote(openedDate)}, ${sqlQuote(dueDate)},
  ${totalPrincipal}, ${totalPaid}, ${remaining},
  ${additions.length}, ${installments.length}, ${sqlQuote(status)}, ${sqlQuote(closedAt)},
  ${sqlQuote(addJson)}, ${sqlQuote(instJson)}, ${sqlQuote(monJson)}, ${sqlQuote(yrJson)}
)
ON CONFLICT(id) DO UPDATE SET
  total_principal_accumulated = excluded.total_principal_accumulated,
  total_paid = excluded.total_paid,
  remaining_balance = excluded.remaining_balance,
  addition_count = excluded.addition_count,
  installment_count = excluded.installment_count,
  status = excluded.status,
  closed_at = excluded.closed_at,
  additions_json = excluded.additions_json,
  installments_json = excluded.installments_json,
  monthly_summary_json = excluded.monthly_summary_json,
  yearly_summary_json = excluded.yearly_summary_json
WHERE flexible_credits.remaining_balance IS NOT excluded.remaining_balance
   OR flexible_credits.total_paid IS NOT excluded.total_paid
   OR flexible_credits.addition_count IS NOT excluded.addition_count
   OR flexible_credits.installment_count IS NOT excluded.installment_count
   OR flexible_credits.status IS NOT excluded.status
   OR flexible_credits.additions_json IS NOT excluded.additions_json
   OR flexible_credits.installments_json IS NOT excluded.installments_json
   OR flexible_credits.monthly_summary_json IS NOT excluded.monthly_summary_json
   OR flexible_credits.yearly_summary_json IS NOT excluded.yearly_summary_json;`);
  }

  // 6B. DANA_TALANGAN (Gagal Debet) dari failed_debits + failed_debit_transactions
  const failedDebits = queryRows(`SELECT * FROM failed_debits ORDER BY created_at ASC;`);
  const failedDebitTxs = queryRows(`
    SELECT * FROM failed_debit_transactions
    ORDER BY failed_debit_id ASC, transaction_date ASC, created_at ASC;
  `);

  const txByFd = new Map();
  for (const tx of failedDebitTxs) {
    const arr = txByFd.get(tx.failed_debit_id) || [];
    arr.push(tx);
    txByFd.set(tx.failed_debit_id, arr);
  }

  for (const fd of failedDebits) {
    scanned += 1;
    const fcId = `fc-fd-${fd.id}`;
    const txs = txByFd.get(fd.id) || [];
    const openedDate = String(fd.transaction_date || fd.created_at || '2026-01-01').slice(0, 10);
    const totalPrincipal = Math.max(0, Math.trunc(Number(fd.total_principal || 0)));
    const totalPaid = Math.max(0, Math.trunc(Number(fd.total_paid || 0)));
    const remaining = Math.max(0, Math.trunc(Number(fd.remaining_balance || 0)));
    const status = remaining === 0 || String(fd.status).toLowerCase() === 'paid_off' ? 'PAID' : 'ACTIVE';

    const existingRow = existingById.get(fcId);
    const wasMutatedPostCutover = Boolean(
      existingRow &&
        existingRow.updated_at &&
        existingRow.created_at &&
        existingRow.updated_at !== existingRow.created_at
    );
    const activeCollision =
      status === 'ACTIVE' ? activeByMemberType.get(`${fd.member_id}::DANA_TALANGAN`) : null;

    if (wasMutatedPostCutover || (activeCollision && activeCollision.id !== fcId)) {
      skippedPostCutover += 1;
      continue;
    }

    const rawAdditions = [];
    const rawInstallments = [];
    let instNo = 0;
    for (const tx of txs) {
      const d = String(tx.transaction_date || tx.tx_date || openedDate).slice(0, 10);
      const amt = Math.trunc(Number(tx.amount || 0));
      if (tx.tx_type === 'payment') {
        if (amt <= 0) continue;
        instNo += 1;
        rawInstallments.push({
          installment_number: instNo,
          date: d,
          period: d.slice(0, 7),
          amount: amt,
          balance_after: Math.trunc(Number(tx.balance_after || 0)),
          method: tx.payment_method || 'tunai',
          ref: tx.receipt_number || tx.id,
        });
      } else {
        if (tx.tx_type === 'note_adjustment' && amt <= 0) continue;
        if (amt <= 0) continue;
        rawAdditions.push({
          date: d,
          period: d.slice(0, 7),
          amount: amt,
          due_date: d,
          ref: tx.receipt_number || tx.id,
          notes: tx.description,
        });
      }
    }

    if (rawAdditions.length === 0 && totalPrincipal > 0) {
      rawAdditions.push({
        date: openedDate,
        period: openedDate.slice(0, 7),
        amount: totalPrincipal,
        due_date: openedDate,
        ref: fd.id,
      });
    }
    if (rawInstallments.length === 0 && totalPaid > 0) {
      rawInstallments.push({
        installment_number: 1,
        date: openedDate,
        period: openedDate.slice(0, 7),
        amount: totalPaid,
        balance_after: remaining,
        ref: fd.id,
      });
    }

    const { additions, installments, monthlySummary, yearlySummary } =
      buildFlexibleCreditPeriodSummaries(rawAdditions, rawInstallments);

    if (status === 'ACTIVE') {
      activeByMemberType.set(`${fd.member_id}::DANA_TALANGAN`, {
        id: fcId,
        member_id: fd.member_id,
        credit_type: 'DANA_TALANGAN',
        status: 'ACTIVE',
      });
    }

    const lastAddDate = additions[additions.length - 1]?.date || openedDate;
    const closedAt =
      status === 'PAID'
        ? installments[installments.length - 1]?.date || lastAddDate
        : null;
    const addJson = JSON.stringify(additions);
    const instJson = JSON.stringify(installments);
    const monJson = JSON.stringify(monthlySummary);
    const yrJson = JSON.stringify(yearlySummary);

    statements.push(`
INSERT INTO flexible_credits (
  id, member_id, credit_type, opened_date, last_addition_date, due_date,
  total_principal_accumulated, total_paid, remaining_balance,
  addition_count, installment_count, status, closed_at,
  additions_json, installments_json, monthly_summary_json, yearly_summary_json
) VALUES (
  ${sqlQuote(fcId)}, ${sqlQuote(fd.member_id)}, 'DANA_TALANGAN', ${sqlQuote(openedDate)}, ${sqlQuote(lastAddDate)}, ${sqlQuote(lastAddDate)},
  ${totalPrincipal}, ${totalPaid}, ${remaining},
  ${additions.length}, ${installments.length}, ${sqlQuote(status)}, ${sqlQuote(closedAt)},
  ${sqlQuote(addJson)}, ${sqlQuote(instJson)}, ${sqlQuote(monJson)}, ${sqlQuote(yrJson)}
)
ON CONFLICT(id) DO UPDATE SET
  total_principal_accumulated = excluded.total_principal_accumulated,
  total_paid = excluded.total_paid,
  remaining_balance = excluded.remaining_balance,
  addition_count = excluded.addition_count,
  installment_count = excluded.installment_count,
  status = excluded.status,
  closed_at = excluded.closed_at,
  additions_json = excluded.additions_json,
  installments_json = excluded.installments_json,
  monthly_summary_json = excluded.monthly_summary_json,
  yearly_summary_json = excluded.yearly_summary_json
WHERE flexible_credits.remaining_balance IS NOT excluded.remaining_balance
   OR flexible_credits.total_paid IS NOT excluded.total_paid
   OR flexible_credits.addition_count IS NOT excluded.addition_count
   OR flexible_credits.installment_count IS NOT excluded.installment_count
   OR flexible_credits.status IS NOT excluded.status
   OR flexible_credits.additions_json IS NOT excluded.additions_json
   OR flexible_credits.installments_json IS NOT excluded.installments_json
   OR flexible_credits.monthly_summary_json IS NOT excluded.monthly_summary_json
   OR flexible_credits.yearly_summary_json IS NOT excluded.yearly_summary_json;`);
  }

  const updatedRows = executeStatementsChunked(statements);
  return { scanned, updatedRows, skippedPostCutover };
}

// ============================================================================
// 7. GERBANG REKONSILIASI OTOMATIS (SELISIH WAJIB Rp 0)
// ============================================================================
function runReconciliationGate() {
  const checks = [];

  // 1A. Mesin 1: loans.remaining_principal vs legacy sisa_pinjaman (termasuk status 'paid' kliring = 0)
  const [loanRec] = queryRows(`
    SELECT
      COALESCE(SUM(remaining_principal), 0) AS new_total,
      COALESCE(SUM(
        CASE WHEN LOWER(status) IN ('paid', 'paid_off', 'completed', 'rejected')
             THEN 0 ELSE COALESCE(sisa_pinjaman, 0) END
      ), 0) AS legacy_total
    FROM loans;
  `);
  checks.push({
    engine: 'Mesin 1 (loans.remaining_principal)',
    legacyTotal: Number(loanRec?.legacy_total ?? 0),
    newTotal: Number(loanRec?.new_total ?? 0),
    diff: Number(loanRec?.new_total ?? 0) - Number(loanRec?.legacy_total ?? 0),
  });

  // 1B. Mesin 1: Konsistensi Internal JSON & Status Kliring Fase 5 (`RESIGNATION_SETTLED`, `CONVERTED_TO_SETTLEMENT_DEBT`)
  const allLoanRows = queryRows(`
    SELECT id, principal_amount, amount, paid_principal, remaining_principal,
           status, closed_reason, payment_history_json
    FROM loans
    ORDER BY id ASC;
  `);
  let loanExpectedRemainingTotal = 0;
  let loanStoredRemainingTotal = 0;
  let loanMismatchPenalty = 0;

  for (const row of allLoanRows) {
    const statusLower = String(row.status || '').trim().toLowerCase();
    if (['draft', 'pending', 'rejected', 'ditolak'].includes(statusLower)) {
      continue;
    }
    const principal = Math.max(0, Math.trunc(Number(row.principal_amount || row.amount || 0)));
    const paidPrincipal = Math.max(0, Math.trunc(Number(row.paid_principal ?? 0)));
    const storedRemaining = Math.max(0, Math.trunc(Number(row.remaining_principal ?? 0)));
    const expectedRemaining = Math.max(0, principal - paidPrincipal);
    const isPaidStatus = ['paid', 'paid_off', 'completed'].includes(statusLower);
    const closedReasonUpper = String(row.closed_reason || '').trim().toUpperCase();
    const isClearanceClosed = ['RESIGNATION_SETTLED', 'CONVERTED_TO_SETTLEMENT_DEBT'].includes(
      closedReasonUpper
    );
    const history = safeParseJsonArray(row.payment_history_json);
    const sumHistory = history.reduce(
      (sum, entry) => sum + Math.max(0, Math.trunc(Number(entry?.amount ?? 0))),
      0
    );

    loanExpectedRemainingTotal += isPaidStatus ? 0 : expectedRemaining;
    loanStoredRemainingTotal += storedRemaining;

    const rowMismatches = [];
    if (isPaidStatus && storedRemaining !== 0) {
      rowMismatches.push(`status=${statusLower} namun remaining_principal=${storedRemaining}`);
      loanMismatchPenalty += storedRemaining || 1;
    }
    if (isClearanceClosed && (!isPaidStatus || storedRemaining !== 0)) {
      rowMismatches.push(
        `closed_reason=${closedReasonUpper} wajib status=paid & remaining_principal=0`
      );
      loanMismatchPenalty += Math.abs(storedRemaining) || 1;
    }
    if (principal > 0 && expectedRemaining !== storedRemaining) {
      rowMismatches.push(
        `principal-paid=${expectedRemaining} != remaining_principal=${storedRemaining}`
      );
      loanMismatchPenalty += Math.abs(expectedRemaining - storedRemaining) || 1;
    }
    if (history.length > 0 && sumHistory !== paidPrincipal) {
      rowMismatches.push(`SUM(payment_history)=${sumHistory} != paid_principal=${paidPrincipal}`);
      loanMismatchPenalty += Math.abs(sumHistory - paidPrincipal) || 1;
    }
    if (rowMismatches.length > 0) {
      console.error(
        `   ⚠️ Inkonsistensi internal Mesin 1 [loans] id=${row.id}: ${rowMismatches.join('; ')}`
      );
    }
  }

  checks.push({
    engine: 'Mesin 1 (loans:INTERNAL)',
    legacyTotal: loanExpectedRemainingTotal,
    newTotal: loanStoredRemainingTotal,
    diff:
      loanStoredRemainingTotal - loanExpectedRemainingTotal !== 0
        ? loanStoredRemainingTotal - loanExpectedRemainingTotal
        : loanMismatchPenalty,
  });

  // 2A. Mesin 2: Konsistensi Internal `member_deposits` (termasuk status='CLOSED' & balance=0 pasca-kliring)
  const allDepositRows = queryRows(`
    SELECT
      md.id,
      COALESCE(md.deposit_type_code, UPPER(dt.code)) AS type_code,
      md.balance,
      md.total_in_all_time,
      md.total_out_all_time,
      md.status,
      md.is_terminated,
      md.monthly_summary_json,
      COALESCE((
        SELECT SUM(
          CASE WHEN LOWER(t.transaction_type) IN ('withdrawal','withdraw','out','debit','pos_spend','lebaran_payout','clearance','tarik')
               THEN 0 ELSE ABS(t.amount) END
        ) FROM deposit_transactions t WHERE t.member_deposit_id = md.id
      ), 0) AS legacy_in,
      COALESCE((
        SELECT SUM(
          CASE WHEN LOWER(t.transaction_type) IN ('withdrawal','withdraw','out','debit','pos_spend','lebaran_payout','clearance','tarik')
               THEN ABS(t.amount) ELSE 0 END
        ) FROM deposit_transactions t WHERE t.member_deposit_id = md.id
      ), 0) AS legacy_out,
      (SELECT COUNT(*) FROM deposit_transactions t WHERE t.member_deposit_id = md.id) AS legacy_tx_count
    FROM member_deposits md
    INNER JOIN deposit_types dt ON md.deposit_type_id = dt.id
    ORDER BY type_code ASC, md.id ASC;
  `);

  let depExpectedInternalTotal = 0;
  let depStoredInternalTotal = 0;
  let depMismatchPenalty = 0;
  const preCutoverByType = new Map();
  let hasPostCutoverDeposits = false;

  for (const row of allDepositRows) {
    const typeCode = String(row.type_code || 'OTHER').toUpperCase();
    const balance = Math.trunc(Number(row.balance ?? 0));
    const totalIn = Math.trunc(Number(row.total_in_all_time ?? 0));
    const totalOut = Math.trunc(Number(row.total_out_all_time ?? 0));
    const isClosed =
      String(row.status || '').trim().toUpperCase() === 'CLOSED' ||
      Number(row.is_terminated || 0) === 1;
    const mon = summarizeDepositMonthlyJson(row.monthly_summary_json);

    const expectedBal =
      isClosed
        ? 0
        : mon.keyCount > 0
          ? Math.max(0, mon.totalIn - mon.totalOut)
          : totalIn > 0 || totalOut > 0
            ? Math.max(0, totalIn - totalOut)
            : balance;

    depExpectedInternalTotal += expectedBal;
    depStoredInternalTotal += balance;

    const rowMismatches = [];
    if (isClosed && balance !== 0) {
      rowMismatches.push(`status=CLOSED namun balance=${balance}`);
      depMismatchPenalty += Math.abs(balance) || 1;
    }
    if (mon.keyCount > 0) {
      if (mon.totalIn !== totalIn) {
        rowMismatches.push(`SUM(monthly.in)=${mon.totalIn} != total_in_all_time=${totalIn}`);
        depMismatchPenalty += Math.abs(mon.totalIn - totalIn) || 1;
      }
      if (mon.totalOut !== totalOut) {
        rowMismatches.push(`SUM(monthly.out)=${mon.totalOut} != total_out_all_time=${totalOut}`);
        depMismatchPenalty += Math.abs(mon.totalOut - totalOut) || 1;
      }
      if (Math.max(0, mon.totalIn - mon.totalOut) !== balance) {
        rowMismatches.push(
          `monthly(in-out)=${Math.max(0, mon.totalIn - mon.totalOut)} != balance=${balance}`
        );
        depMismatchPenalty += Math.abs(Math.max(0, mon.totalIn - mon.totalOut) - balance) || 1;
      }
    } else if (totalIn > 0 || totalOut > 0) {
      if (Math.max(0, totalIn - totalOut) !== balance) {
        rowMismatches.push(`in-out=${Math.max(0, totalIn - totalOut)} != balance=${balance}`);
        depMismatchPenalty += Math.abs(Math.max(0, totalIn - totalOut) - balance) || 1;
      }
    }

    if (rowMismatches.length > 0) {
      console.error(
        `   ⚠️ Inkonsistensi internal Mesin 2 [member_deposits:${typeCode}] id=${row.id}: ${rowMismatches.join('; ')}`
      );
    }

    const legacyTxCount = Number(row.legacy_tx_count ?? 0);
    const legacyIn = Number(row.legacy_in ?? 0);
    const legacyOut = Number(row.legacy_out ?? 0);
    const isPostCutoverDep =
      isClosed ||
      (legacyTxCount === 0 && mon.keyCount > 0) ||
      (legacyTxCount > 0 && (mon.totalIn !== legacyIn || mon.totalOut !== legacyOut));

    if (isPostCutoverDep) {
      hasPostCutoverDeposits = true;
    } else {
      const legacyBal = legacyTxCount > 0 ? legacyIn - legacyOut : balance;
      const bucket = preCutoverByType.get(typeCode) || { legacyTotal: 0, newTotal: 0 };
      bucket.legacyTotal += legacyBal;
      bucket.newTotal += balance;
      preCutoverByType.set(typeCode, bucket);
    }
  }

  checks.push({
    engine: 'Mesin 2 (member_deposits:INTERNAL)',
    legacyTotal: depExpectedInternalTotal,
    newTotal: depStoredInternalTotal,
    diff:
      depStoredInternalTotal - depExpectedInternalTotal !== 0
        ? depStoredInternalTotal - depExpectedInternalTotal
        : depMismatchPenalty,
  });

  // 2B. Mesin 2: Parity Legacy Pre-Cutover per `deposit_type_code`
  if (preCutoverByType.size === 0 && !hasPostCutoverDeposits) {
    checks.push({
      engine: 'Mesin 2 (member_deposits — ALL)',
      legacyTotal: 0,
      newTotal: 0,
      diff: 0,
    });
  } else {
    for (const [typeCode, totals] of Array.from(preCutoverByType.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      checks.push({
        engine: hasPostCutoverDeposits
          ? `Mesin 2 (member_deposits:${typeCode}:PRE_CUTOVER)`
          : `Mesin 2 (member_deposits:${typeCode})`,
        legacyTotal: totals.legacyTotal,
        newTotal: totals.newTotal,
        diff: totals.newTotal - totals.legacyTotal,
      });
    }
  }

  // 3A. Mesin 3: Gerbang Konsistensi Internal seluruh 4 tipe di `flexible_credits`
  const allFcRows = queryRows(`
    SELECT id, member_id, credit_type, total_principal_accumulated, total_paid, remaining_balance,
           addition_count, installment_count, status, additions_json, installments_json,
           created_at, updated_at
    FROM flexible_credits
    ORDER BY credit_type ASC, id ASC;
  `);

  const fcTypes = ['BON_TOKO', 'DANA_TALANGAN', 'BAYAR_SENDIRI', 'SISA_KLIRING'];
  for (const creditType of fcTypes) {
    const rows = allFcRows.filter(
      (r) => String(r.credit_type || '').toUpperCase() === creditType
    );
    let expectedBalanceTotal = 0;
    let storedBalanceTotal = 0;
    let mismatchPenalty = 0;

    for (const row of rows) {
      const additions = safeParseJsonArray(row.additions_json);
      const installments = safeParseJsonArray(row.installments_json);
      const sumAdditions = additions.reduce(
        (sum, item) => sum + Math.trunc(Number(item?.amount ?? item?.amt ?? 0)),
        0
      );
      const sumInstallments = installments.reduce(
        (sum, item) => sum + Math.trunc(Number(item?.amount ?? item?.amt ?? 0)),
        0
      );
      const rowPrincipal = Math.trunc(Number(row.total_principal_accumulated ?? 0));
      const rowPaid = Math.trunc(Number(row.total_paid ?? 0));
      const rowRemaining = Math.trunc(Number(row.remaining_balance ?? 0));
      const expectedRowRemaining = Math.max(0, rowPrincipal - rowPaid);
      const rowAddCount = Math.trunc(Number(row.addition_count ?? 0));
      const rowInstCount = Math.trunc(Number(row.installment_count ?? 0));

      expectedBalanceTotal += Math.max(0, sumAdditions - sumInstallments);
      storedBalanceTotal += rowRemaining;

      const rowMismatches = [];
      if (sumAdditions !== rowPrincipal) {
        rowMismatches.push(`SUM(additions)=${sumAdditions} != total_principal_accumulated=${rowPrincipal}`);
        mismatchPenalty += Math.abs(sumAdditions - rowPrincipal) || 1;
      }
      if (sumInstallments !== rowPaid) {
        rowMismatches.push(`SUM(installments)=${sumInstallments} != total_paid=${rowPaid}`);
        mismatchPenalty += Math.abs(sumInstallments - rowPaid) || 1;
      }
      if (expectedRowRemaining !== rowRemaining) {
        rowMismatches.push(`principal-paid=${expectedRowRemaining} != remaining_balance=${rowRemaining}`);
        mismatchPenalty += Math.abs(expectedRowRemaining - rowRemaining) || 1;
      }
      if (additions.length !== rowAddCount) {
        rowMismatches.push(`additions.length=${additions.length} != addition_count=${rowAddCount}`);
        mismatchPenalty += Math.abs(additions.length - rowAddCount) || 1;
      }
      if (installments.length !== rowInstCount) {
        rowMismatches.push(`installments.length=${installments.length} != installment_count=${rowInstCount}`);
        mismatchPenalty += Math.abs(installments.length - rowInstCount) || 1;
      }
      const fcStatusUpper = String(row.status || '').trim().toUpperCase();
      if (fcStatusUpper === 'PAID' && rowRemaining !== 0) {
        rowMismatches.push(`status=PAID namun remaining_balance=${rowRemaining}`);
        mismatchPenalty += Math.abs(rowRemaining) || 1;
      }
      if (fcStatusUpper === 'ACTIVE' && rowRemaining <= 0) {
        rowMismatches.push(`status=ACTIVE namun remaining_balance=${rowRemaining}`);
        mismatchPenalty += 1;
      }

      if (rowMismatches.length > 0) {
        console.error(
          `   ⚠️ Inkonsistensi internal Mesin 3 [${creditType}] id=${row.id}: ${rowMismatches.join('; ')}`
        );
      }
    }

    const rawDiff = storedBalanceTotal - expectedBalanceTotal;
    checks.push({
      engine: `Mesin 3 (flexible_credits:INTERNAL:${creditType})`,
      legacyTotal: expectedBalanceTotal,
      newTotal: storedBalanceTotal,
      diff: rawDiff !== 0 ? rawDiff : mismatchPenalty,
    });
  }

  // 3B. Mesin 3 Parity Legacy (HANYA untuk baris backfill pra-cutover yang belum termutasi pasca-cutover)
  const bonRows = allFcRows.filter(
    (r) => String(r.credit_type || '').toUpperCase() === 'BON_TOKO'
  );
  const bonHasPostCutoverRows = bonRows.some(
    (r) =>
      !String(r.id).startsWith('fc-bon-') ||
      Boolean(r.updated_at && r.created_at && r.updated_at !== r.created_at)
  );

  if (!bonHasPostCutoverRows) {
    const [bonNew] = queryRows(`
      SELECT COALESCE(SUM(remaining_balance), 0) AS total
      FROM flexible_credits WHERE credit_type = 'BON_TOKO';
    `);
    const [bonLegacy] = queryRows(`
      SELECT COALESCE(SUM(
        CASE WHEN p.status = 'paid_off' THEN 0
             ELSE MAX(0, p.total_consolidated_debt - COALESCE((SELECT SUM(s.paid_amount) FROM store_credit_schedules s WHERE s.plan_id = p.id), 0))
        END
      ), 0) AS total
      FROM store_credit_installment_plans p
      WHERE p.status IN ('active', 'paid_off');
    `);
    checks.push({
      engine: 'Mesin 3 (flexible_credits:BON_TOKO)',
      legacyTotal: Number(bonLegacy?.total ?? 0),
      newTotal: Number(bonNew?.total ?? 0),
      diff: Number(bonNew?.total ?? 0) - Number(bonLegacy?.total ?? 0),
    });
  } else {
    const [bonScoped] = queryRows(`
      SELECT
        COALESCE(SUM(fc.remaining_balance), 0) AS new_total,
        COALESCE(SUM(
          CASE WHEN p.status = 'paid_off' THEN 0
               ELSE MAX(0, p.total_consolidated_debt - COALESCE((SELECT SUM(s.paid_amount) FROM store_credit_schedules s WHERE s.plan_id = p.id), 0))
          END
        ), 0) AS legacy_total
      FROM flexible_credits fc
      INNER JOIN store_credit_installment_plans p ON fc.id = 'fc-bon-' || p.id
      WHERE fc.credit_type = 'BON_TOKO'
        AND p.status IN ('active', 'paid_off')
        AND COALESCE(fc.updated_at, '') = COALESCE(fc.created_at, '');
    `);
    checks.push({
      engine: 'Mesin 3 (flexible_credits:BON_TOKO:PRE_CUTOVER)',
      legacyTotal: Number(bonScoped?.legacy_total ?? 0),
      newTotal: Number(bonScoped?.new_total ?? 0),
      diff: Number(bonScoped?.new_total ?? 0) - Number(bonScoped?.legacy_total ?? 0),
    });
  }

  const fdRows = allFcRows.filter(
    (r) => String(r.credit_type || '').toUpperCase() === 'DANA_TALANGAN'
  );
  const fdHasPostCutoverRows = fdRows.some(
    (r) =>
      !String(r.id).startsWith('fc-fd-') ||
      Boolean(r.updated_at && r.created_at && r.updated_at !== r.created_at)
  );

  if (!fdHasPostCutoverRows) {
    const [fdNew] = queryRows(`
      SELECT COALESCE(SUM(remaining_balance), 0) AS total
      FROM flexible_credits WHERE credit_type = 'DANA_TALANGAN';
    `);
    const [fdLegacy] = queryRows(`
      SELECT COALESCE(SUM(remaining_balance), 0) AS total
      FROM failed_debits;
    `);
    checks.push({
      engine: 'Mesin 3 (flexible_credits:DANA_TALANGAN)',
      legacyTotal: Number(fdLegacy?.total ?? 0),
      newTotal: Number(fdNew?.total ?? 0),
      diff: Number(fdNew?.total ?? 0) - Number(fdLegacy?.total ?? 0),
    });
  } else {
    const [fdScoped] = queryRows(`
      SELECT
        COALESCE(SUM(fc.remaining_balance), 0) AS new_total,
        COALESCE(SUM(fd.remaining_balance), 0) AS legacy_total
      FROM flexible_credits fc
      INNER JOIN failed_debits fd ON fc.id = 'fc-fd-' || fd.id
      WHERE fc.credit_type = 'DANA_TALANGAN'
        AND COALESCE(fc.updated_at, '') = COALESCE(fc.created_at, '');
    `);
    checks.push({
      engine: 'Mesin 3 (flexible_credits:DANA_TALANGAN:PRE_CUTOVER)',
      legacyTotal: Number(fdScoped?.legacy_total ?? 0),
      newTotal: Number(fdScoped?.new_total ?? 0),
      diff: Number(fdScoped?.new_total ?? 0) - Number(fdScoped?.legacy_total ?? 0),
    });
  }

  return checks;
}

// ============================================================================
// 8. MAIN EXECUTION
// ============================================================================
function main() {
  console.log('🚀 Memulai Backfill 3 Mesin SISKOP (Target: siskop-db --local ONLY)...');

  const loanStats = backfillLoans();
  console.log(`   • Mesin 1 (loans):           scanned=${loanStats.scanned}, updated=${loanStats.updatedRows}, skippedPostCutover=${loanStats.skippedPostCutover}`);

  const depStats = backfillMemberDeposits();
  console.log(`   • Mesin 2 (member_deposits): scanned=${depStats.scanned}, updated=${depStats.updatedRows}, skippedPostCutover=${depStats.skippedPostCutover}`);

  const fcStats = backfillFlexibleCredits();
  console.log(`   • Mesin 3 (flexible_credits): scanned=${fcStats.scanned}, updated=${fcStats.updatedRows}, skippedPostCutover=${fcStats.skippedPostCutover}`);

  console.log('\n🔍 Menjalankan Gerbang Rekonsiliasi Otomatis (Selisih Wajib Rp 0)...');
  const checks = runReconciliationGate();

  let hasDiscrepancy = false;
  for (const c of checks) {
    const icon = c.diff === 0 ? '✅' : '❌';
    console.log(
      `   ${icon} ${c.engine.padEnd(50)} | Legacy: Rp ${c.legacyTotal.toLocaleString('id-ID')} | New: Rp ${c.newTotal.toLocaleString('id-ID')} | Diff: Rp ${c.diff.toLocaleString('id-ID')}`
    );
    if (c.diff !== 0) {
      hasDiscrepancy = true;
    }
  }

  if (hasDiscrepancy) {
    console.error('\n❌ GERBANG REKONSILIASI GAGAL: Ditemukan selisih != Rp 0.');
    process.exit(1);
  }

  console.log('\n✅ GERBANG REKONSILIASI LULUS: Seluruh selisih = Rp 0 (0 row writes ke audit_logs).');
  process.exit(0);
}

main();
