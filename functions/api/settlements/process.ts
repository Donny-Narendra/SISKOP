import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { buildMarkFiscalMonthDirtyStmt } from '../../lib/fiscalMonthlySummary';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface MemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  status: string;
  membership_status: string;
  tgl_keluar_anggota: string | null;
}

interface MemberDepositJoinRow {
  member_deposit_id: string;
  cached_balance: number;
  deposit_code: string;
  deposit_name: string;
  can_be_withdrawn: number;
  is_active: number;
}

interface DepositTxMiniRow {
  member_deposit_id: string;
  transaction_type: string;
  amount: number;
}

interface ActiveLoanAggregateRow {
  id: string;
  loan_number: string | null;
  amount: number;
  principal_amount: number;
  total_paid: number;
}

interface UnpaidScheduleRow {
  id: string;
  loan_id: string;
  period_number: number;
  target_amount: number;
  principal_portion: number;
  margin_portion: number;
  paid_amount: number;
  status: string;
}

interface ExistingClearanceCfRow {
  id: string;
  reference_id: string | null;
  description: string | null;
}

function stripResignedNrpPrefix(nrp?: string | null): string {
  return String(nrp || '')
    .trim()
    .replace(/^\(lama\s*\d+\)\s*/i, '')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function descriptionContainsMemberNrp(
  description?: string | null,
  cleanNrp?: string | null
): boolean {
  const target = String(cleanNrp || '').trim();
  if (!target || target === '-') return false;
  const raw = String(description || '').trim();
  if (!raw || raw === '-') return false;
  const header = raw.split('|')[0] || raw;
  const boundaryRegex = new RegExp(
    `(?:^|[^0-9A-Za-z])${escapeRegExp(target)}(?:$|[^0-9A-Za-z])`,
    'i'
  );
  return boundaryRegex.test(header);
}

function formatClearanceCashFlowDescription(params: {
  memberNrp?: string | null;
  memberName?: string | null;
  totalSavings: number;
  totalDebtOffset: number;
  netSettlement: number;
}): string {
  const fmtId = (n: number) => new Intl.NumberFormat('id-ID').format(Math.round(n));
  const fmtSavings = fmtId(Math.max(0, params.totalSavings));
  const fmtDebt = fmtId(Math.max(0, params.totalDebtOffset));
  const fmtNet = fmtId(Math.abs(params.netSettlement));

  const cleanNrp = stripResignedNrpPrefix(params.memberNrp);
  const cleanName = String(params.memberName || '').trim();
  const hasValidNrp = cleanNrp !== '' && cleanNrp !== '-';
  const hasValidName = cleanName !== '' && cleanName !== '-';

  let memberSegment = 'Anggota';
  if (hasValidNrp && hasValidName) {
    memberSegment = `${cleanNrp} - ${cleanName}`;
  } else if (hasValidName) {
    memberSegment = cleanName;
  } else if (hasValidNrp) {
    memberSegment = cleanNrp;
  }

  const actionLabel =
    params.netSettlement >= 0
      ? `Kas Dibayarkan: Rp ${fmtNet}`
      : `Kekurangan Disetor Anggota: Rp ${fmtNet}`;

  return `Kliring Pengunduran Diri — ${memberSegment} | Hak Simpanan: Rp ${fmtSavings}, Potong Utang: Rp ${fmtDebt}, ${actionLabel}`;
}

async function resolveNextResignedNrp(db: D1Database, currentNrp: string): Promise<string> {
  const trimmed = currentNrp.trim();
  if (/^\(lama\s+\d+\)\s+/i.test(trimmed)) {
    return trimmed;
  }

  const baseNrp = stripResignedNrpPrefix(trimmed);
  if (!baseNrp) {
    return trimmed;
  }

  const existingNrps = await db
    .prepare('SELECT nrp FROM anggota WHERE nrp = ? OR nrp LIKE ?')
    .bind(baseNrp, `(lama %) ${baseNrp}`)
    .all<{ nrp: string }>();

  let maxNum = 0;
  for (const row of existingNrps.results ?? []) {
    const match = String(row.nrp || '').match(/^\(lama\s+(\d+)\)\s+/i);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }

  return `(lama ${maxNum + 1}) ${baseNrp}`;
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { request, env, data } = context;
  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const memberId = String(body.member_id ?? body.memberId ?? '').trim();
  if (!memberId) {
    return jsonResponse({ error: 'Parameter member_id wajib diisi.' }, 400);
  }

  const mode = String(body.mode ?? 'instant_payoff').trim().toLowerCase();
  if (mode !== 'instant_payoff' && mode !== 'debtor_transition') {
    return jsonResponse(
      { error: 'Mode kliring harus bernilai "instant_payoff" atau "debtor_transition".' },
      400
    );
  }

  const rawPaymentMethod = body.payment_method ?? body.paymentMethod;
  const cleanPaymentMethod =
    typeof rawPaymentMethod === 'string' && rawPaymentMethod.trim()
      ? rawPaymentMethod.trim()
      : 'POTONG_SIMPANAN_KLIRING';
  const cleanNotes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

  const [member, depositsRes, depositTxRes, loansRes, existingCfRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, nrp, nama, satker, status, membership_status, tgl_keluar_anggota
       FROM anggota
       WHERE id = ?
       LIMIT 1`
    )
      .bind(memberId)
      .first<MemberRow>(),
    env.DB.prepare(
      `SELECT
         md.id AS member_deposit_id,
         md.balance AS cached_balance,
         dt.code AS deposit_code,
         dt.name AS deposit_name,
         dt.can_be_withdrawn,
         dt.is_active
       FROM member_deposits md
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       WHERE md.member_id = ?`
    )
      .bind(memberId)
      .all<MemberDepositJoinRow>(),
    env.DB.prepare(
      `SELECT dt.member_deposit_id, dt.transaction_type, dt.amount
       FROM deposit_transactions dt
       JOIN member_deposits md ON md.id = dt.member_deposit_id
       WHERE md.member_id = ?`
    )
      .bind(memberId)
      .all<DepositTxMiniRow>(),
    env.DB.prepare(
      `SELECT
         l.id,
         l.loan_number,
         l.amount,
         l.principal_amount,
         COALESCE(SUM(CASE WHEN lr.amount_paid > 0 THEN lr.amount_paid ELSE 0 END), 0) AS total_paid
       FROM loans l
       LEFT JOIN loan_repayments lr ON lr.loan_id = l.id
       WHERE l.member_id = ?
         AND LOWER(l.status) IN ('approved', 'active', 'berjalan', 'disbursed')
       GROUP BY l.id, l.loan_number, l.amount, l.principal_amount`
    )
      .bind(memberId)
      .all<ActiveLoanAggregateRow>(),
    env.DB.prepare(
      `SELECT id, reference_id, description
       FROM cash_flow
       WHERE UPPER(REPLACE(TRIM(category), ' ', '_')) = 'KLIRING_ANGGOTA_KELUAR'`
    ).all<ExistingClearanceCfRow>(),
  ]);

  if (!member) {
    return jsonResponse({ error: 'Data anggota tidak ditemukan.' }, 404);
  }

  const currentMembershipStatus = String(member.membership_status || '')
    .trim()
    .toUpperCase();
  if (currentMembershipStatus === 'RESIGNED') {
    return jsonResponse(
      {
        error:
          'Anggota ini sudah berstatus keluar final (RESIGNED) dan tidak dapat diproses kliring ulang.',
      },
      409
    );
  }

  if (mode === 'debtor_transition' && currentMembershipStatus === 'PENDING_RESIGNED') {
    return jsonResponse(
      {
        error:
          'Anggota ini sudah berada pada status transisi piutang (PENDING_RESIGNED).',
      },
      409
    );
  }

  const txStatsByDepositId = new Map<string, { count: number; net: number }>();
  for (const tx of depositTxRes.results ?? []) {
    const stat = txStatsByDepositId.get(tx.member_deposit_id) ?? { count: 0, net: 0 };
    const amt = toIntRupiah(tx.amount, 0);
    stat.count += 1;
    if (String(tx.transaction_type || '').toLowerCase() === 'deposit') {
      stat.net += amt;
    } else {
      stat.net -= amt;
    }
    txStatsByDepositId.set(tx.member_deposit_id, stat);
  }

  let total_hak = 0;
  for (const md of depositsRes.results ?? []) {
    const stat = txStatsByDepositId.get(md.member_deposit_id);
    const realBalance =
      stat && stat.count > 0
        ? Math.max(0, stat.net)
        : Math.max(0, toIntRupiah(md.cached_balance, 0));

    const codeUpper = String(md.deposit_code || '').trim().toUpperCase();
    const nameLower = String(md.deposit_name || '').trim().toLowerCase();
    const isCorePokok = codeUpper === 'POKOK' || nameLower.includes('pokok');
    const isActiveType = Number(md.is_active ?? 1) !== 0;

    if (realBalance > 0 || isCorePokok || isActiveType) {
      total_hak += realBalance;
    }
  }

  const activeLoans = loansRes.results ?? [];
  let total_kewajiban = 0;
  for (const l of activeLoans) {
    const rawPrincipal =
      toIntRupiah(l.principal_amount, 0) > 0
        ? toIntRupiah(l.principal_amount, 0)
        : toIntRupiah(l.amount, 0);
    const principal = Math.max(0, Math.abs(rawPrincipal));
    const totalPaid = Math.max(0, Math.abs(toIntRupiah(l.total_paid, 0)));
    const remaining = Math.max(0, principal - totalPaid);
    total_kewajiban += Math.abs(remaining);
  }
  total_kewajiban = Math.max(0, total_kewajiban);
  const net_settlement = total_hak - total_kewajiban;

  const nextNrp = await resolveNextResignedNrp(env.DB, member.nrp);
  const todayJakarta = getTodayJakartaIso();
  const nowIso = new Date().toISOString();
  const [periodYearStr, periodMonthStr] = todayJakarta.split('-');
  const periodYear = Number(periodYearStr);
  const periodMonth = Number(periodMonthStr);

  // ---------------------------------------------------------------------------
  // MODE 1: DEBTOR TRANSITION (PENDING_RESIGNED)
  // ---------------------------------------------------------------------------
  if (mode === 'debtor_transition') {
    if (net_settlement >= 0) {
      return jsonResponse(
        {
          error:
            'Opsi Piutang hanya berlaku untuk anggota dengan defisit (utang melebihi simpanan).',
        },
        400
      );
    }

    const logId = crypto.randomUUID();
    const batchRes = await env.DB.batch([
      env.DB.prepare(
        `UPDATE anggota
         SET nrp = ?,
             membership_status = 'PENDING_RESIGNED',
             updated_at = ?
         WHERE id = ?
           AND membership_status != 'RESIGNED'
           AND membership_status != 'PENDING_RESIGNED'`
      ).bind(nextNrp, nowIso, memberId),
      env.DB.prepare(
        `INSERT INTO member_clearance_logs (
           id, anggota_id, settlement_type, total_savings, total_loans,
           net_amount, payment_method, notes, processed_by, created_at
         ) VALUES (?, ?, 'TRANSFERRED_TO_DEBTOR', ?, ?, ?, NULL, ?, ?, ?)`
      ).bind(
        logId,
        memberId,
        total_hak,
        total_kewajiban,
        net_settlement,
        cleanNotes,
        data.user!.id,
        nowIso
      ),
    ]);

    if (Number(batchRes[0]?.meta?.changes ?? 0) !== 1) {
      return jsonResponse(
        { error: 'Konflik status keanggotaan saat memproses transisi piutang.' },
        409
      );
    }

    await bumpSyncVersion(env.DB, 'anggota');

    await writeAuditLog(env.DB, {
      userId: data.user!.id,
      userEmail: data.user!.email,
      performerName: data.user!.full_name,
      tableName: 'member_clearance_logs',
      recordId: logId,
      action: 'MEMBER_CLEARANCE_DEBTOR_TRANSITION',
      oldData: {
        nrp: member.nrp,
        status: member.status,
        membership_status: member.membership_status,
      },
      newData: {
        nrp: nextNrp,
        membership_status: 'PENDING_RESIGNED',
        total_hak,
        total_kewajiban,
        net_settlement,
      },
      notes: `Kliring Transisi Piutang (${member.nama}): defisit Rp ${Math.abs(net_settlement).toLocaleString('id-ID')}`,
    });

    return jsonResponse({
      success: true,
      settlement_type: 'TRANSFERRED_TO_DEBTOR',
      total_hak,
      total_kewajiban,
      net_settlement,
      nrp: nextNrp,
      membership_status: 'PENDING_RESIGNED',
      cash_flow_recorded: false,
    });
  }

  // ---------------------------------------------------------------------------
  // MODE 2: INSTANT PAYOFF / SURPLUS PAYOUT (ATOMIC RESIGNATION)
  // ---------------------------------------------------------------------------
  const settlementType: 'SURPLUS_PAYOUT' | 'INSTANT_PAYOFF' =
    net_settlement >= 0 ? 'SURPLUS_PAYOUT' : 'INSTANT_PAYOFF';

  const activeLoanIds = activeLoans.map((l) => l.id).filter(Boolean);
  let unpaidSchedules: UnpaidScheduleRow[] = [];

  if (activeLoanIds.length > 0) {
    const placeholders = activeLoanIds.map(() => '?').join(', ');
    const schedRes = await env.DB.prepare(
      `SELECT id, loan_id, period_number, target_amount, principal_portion, margin_portion, paid_amount, status
       FROM loan_schedules
       WHERE loan_id IN (${placeholders})
         AND status IN ('unpaid', 'partial')
       ORDER BY loan_id ASC, period_number ASC`
    )
      .bind(...activeLoanIds)
      .all<UnpaidScheduleRow>();
    unpaidSchedules = schedRes.results ?? [];
  }

  const cleanBaseNrp = stripResignedNrpPrefix(member.nrp);
  const alreadyHasClearanceCashFlow = (existingCfRes.results ?? []).some((cf) => {
    const cfRef = String(cf.reference_id || '').trim();
    if (cfRef) return cfRef === memberId;
    return descriptionContainsMemberNrp(cf.description, cleanBaseNrp);
  });

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE anggota
       SET nrp = ?,
           status = 'nonaktif',
           membership_status = 'RESIGNED',
           tgl_keluar_anggota = COALESCE(tgl_keluar_anggota, ?),
           updated_at = ?
       WHERE id = ?
         AND membership_status != 'RESIGNED'`
    ).bind(nextNrp, todayJakarta, nowIso, memberId),
  ];

  const compactYmd = todayJakarta.replace(/-/g, '');
  let receiptSeq = 0;

  for (const sched of unpaidSchedules) {
    const targetAmt = toIntRupiah(sched.target_amount, 0);
    const paidAmt = toIntRupiah(sched.paid_amount, 0);
    const shortfall = Math.max(0, targetAmt - paidAmt);

    if (shortfall > 0) {
      receiptSeq += 1;
      const receiptNumber = `KLR-${compactYmd}-${String(receiptSeq).padStart(3, '0')}`;
      const schedMargin = toIntRupiah(sched.margin_portion, 0);
      let marginPortion = 0;
      if (schedMargin > 0 && targetAmt > 0) {
        marginPortion =
          paidAmt === 0
            ? Math.min(shortfall, schedMargin)
            : Math.min(shortfall, Math.round((shortfall * schedMargin) / targetAmt));
      }
      const principalPortion = Math.max(0, shortfall - marginPortion);

      statements.push(
        env.DB.prepare(
          `INSERT INTO loan_repayments (
             id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
             period_year, period_month, transaction_date, payment_date,
             payment_method, receipt_number, notes, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Kompensasi Kliring', ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          sched.loan_id,
          sched.id,
          shortfall,
          principalPortion,
          marginPortion,
          periodYear,
          periodMonth,
          todayJakarta,
          nowIso,
          receiptNumber,
          cleanNotes || 'Pelunasan otomatis melalui kliring anggota keluar (Kompensasi Kliring)',
          data.user!.id,
          nowIso
        )
      );
    }

    statements.push(
      env.DB.prepare(
        `UPDATE loan_schedules
         SET paid_amount = target_amount,
             status = 'paid',
             updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, sched.id)
    );
  }

  statements.push(
    env.DB.prepare(
      `UPDATE loans
       SET status = 'completed',
           sisa_pinjaman = 0,
           updated_at = ?
       WHERE member_id = ?
         AND LOWER(status) IN ('approved', 'active', 'berjalan', 'disbursed')`
    ).bind(nowIso, memberId)
  );

  const clearanceLogId = crypto.randomUUID();
  statements.push(
    env.DB.prepare(
      `INSERT INTO member_clearance_logs (
         id, anggota_id, settlement_type, total_savings, total_loans,
         net_amount, payment_method, notes, processed_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      clearanceLogId,
      memberId,
      settlementType,
      total_hak,
      total_kewajiban,
      net_settlement,
      cleanPaymentMethod,
      cleanNotes,
      data.user!.id,
      nowIso
    )
  );

  const shouldRecordCashFlow = !alreadyHasClearanceCashFlow && net_settlement !== 0;
  if (shouldRecordCashFlow) {
    const direction: 'in' | 'out' = net_settlement > 0 ? 'out' : 'in';
    const cfDescription = formatClearanceCashFlowDescription({
      memberNrp: member.nrp,
      memberName: member.nama,
      totalSavings: total_hak,
      totalDebtOffset: total_kewajiban,
      netSettlement: net_settlement,
    });

    statements.push(
      env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, ?, ?, 'KLIRING_ANGGOTA_KELUAR', ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        direction,
        Math.abs(net_settlement),
        memberId,
        cfDescription,
        todayJakarta,
        data.user!.id,
        nowIso
      )
    );
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, todayJakarta, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  const batchResults =
    statements.length <= 50
      ? await env.DB.batch(statements)
      : await executeChunkedBatch(env.DB, statements, 40);

  if (Number(batchResults[0]?.meta?.changes ?? 0) !== 1) {
    return jsonResponse(
      {
        error:
          'Konflik kliring: anggota sudah berstatus RESIGNED atau baru saja diproses oleh admin lain.',
      },
      409
    );
  }

  await bumpSyncVersion(env.DB, 'anggota');

  await safeRecalculateDashboardMetrics(env.DB);

  await writeAuditLog(env.DB, {
    userId: data.user!.id,
    userEmail: data.user!.email,
    performerName: data.user!.full_name,
    tableName: 'member_clearance_logs',
    recordId: clearanceLogId,
    action: 'MEMBER_CLEARANCE_INSTANT_PAYOFF',
    oldData: {
      nrp: member.nrp,
      status: member.status,
      membership_status: member.membership_status,
      active_loans_count: activeLoans.length,
      unpaid_schedules_settled: unpaidSchedules.length,
    },
    newData: {
      nrp: nextNrp,
      status: 'nonaktif',
      membership_status: 'RESIGNED',
      settlement_type: settlementType,
      total_hak,
      total_kewajiban,
      net_settlement,
      cash_flow_recorded: shouldRecordCashFlow,
    },
    notes: `Kliring Pengunduran Diri (${settlementType}) ${cleanBaseNrp} - ${member.nama}: Net Rp ${net_settlement.toLocaleString('id-ID')}`,
  });

  return jsonResponse({
    success: true,
    settlement_type: settlementType,
    total_hak,
    total_kewajiban,
    net_settlement,
    nrp: nextNrp,
    membership_status: 'RESIGNED',
    cash_flow_recorded: shouldRecordCashFlow,
  });
};
