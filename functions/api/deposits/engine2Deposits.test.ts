import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEffectivePeriodDateIso } from '../../lib/d1Helpers';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestPost as batchPost } from './batch';
import { onRequestPost as lebaranCycleExecutePost } from './lebaran-cycles/execute';
import { onRequestPost as lebaranPayoutPost } from './lebaran-payout';
import {
  onRequestDelete as transactionsDelete,
  onRequestPost as transactionsPost,
} from './transactions';
import {
  onRequestPost as depositTypesPost,
  onRequestPut as depositTypesPut,
} from './types';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
  frequency_type: string;
  default_amount: number;
  can_be_withdrawn: number;
  usage_mode: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface MemberRow {
  id: string;
  nomor_referensi: string | null;
  nrp: string;
  nama: string;
  satker: string | null;
  status: string;
  membership_status: string;
  tanggal_lahir: string | null;
  bank_account_number: string | null;
  bank_name: string | null;
  joined_at: string | null;
  created_at: string;
}

interface MemberDepositRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: string;
  is_terminated: number;
  monthly_summary_json: string;
  yearly_summary_json: string;
  created_at: string;
  updated_at: string;
}

interface CashFlowRow {
  id: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_by: string | null;
  created_at: string;
}

interface LebaranCycleRow {
  id: string;
  cycle_name: string;
  disbursement_date: string;
  cut_off_date: string | null;
  source_type: string;
  total_members: number;
  total_amount: number;
  status: string;
  notes: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

interface LebaranItemRow {
  id: string;
  cycle_id: string;
  member_id: string;
  nrp: string | null;
  member_name: string | null;
  bank_account: string | null;
  amount_disbursed: number;
  created_at: string;
}

function makeAdminUser(): AuthUser {
  return {
    id: 'admin-1',
    email: 'admin@siskop.test',
    full_name: 'Admin Koperasi',
    role: 'admin',
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
    is_active: true,
  };
}

function createStatefulEngine2Db(seed?: {
  depositTypes?: DepositTypeRow[];
  members?: MemberRow[];
  memberDeposits?: MemberDepositRow[];
  cashFlows?: CashFlowRow[];
  lebaranCycles?: LebaranCycleRow[];
  lebaranItems?: LebaranItemRow[];
}) {
  const depositTypes: DepositTypeRow[] = [...(seed?.depositTypes ?? [])];
  const members: MemberRow[] = [...(seed?.members ?? [])];
  const memberDeposits: MemberDepositRow[] = [...(seed?.memberDeposits ?? [])];
  const cashFlows: CashFlowRow[] = [...(seed?.cashFlows ?? [])];
  const lebaranCycles: LebaranCycleRow[] = [...(seed?.lebaranCycles ?? [])];
  const lebaranItems: LebaranItemRow[] = [...(seed?.lebaranItems ?? [])];
  const syncVersions = new Map<string, number>();
  const users = [{ id: 'admin-1' }];

  const executedSql: RecordedStatement[] = [];

  const joinAccountRows = () =>
    memberDeposits
      .map((md) => {
        const dt = depositTypes.find((d) => d.id === md.deposit_type_id);
        const m = members.find((mem) => mem.id === md.member_id);
        if (!dt || !m) return null;
        return {
          id: md.id,
          member_deposit_id: md.id,
          member_id: md.member_id,
          deposit_type_id: md.deposit_type_id,
          md_deposit_type_code: md.deposit_type_code,
          balance: md.balance,
          total_in_all_time: md.total_in_all_time,
          total_out_all_time: md.total_out_all_time,
          last_paid_period: md.last_paid_period,
          custom_monthly_rate: md.custom_monthly_rate,
          status: md.status,
          is_terminated: md.is_terminated,
          monthly_summary_json: md.monthly_summary_json,
          yearly_summary_json: md.yearly_summary_json,
          deposit_type_code: dt.code,
          deposit_type_name: dt.name,
          dt_usage_mode: dt.usage_mode,
          nomor_referensi: m.nomor_referensi,
          member_nrp: m.nrp,
          member_nama: m.nama,
          member_satker: m.satker,
          nrp: m.nrp,
          nama: m.nama,
          satker: m.satker,
          tanggal_lahir: m.tanggal_lahir,
          bank_account_number: m.bank_account_number,
          bank_name: m.bank_name,
          joined_at: m.joined_at,
          member_created_at: m.created_at,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

  const executeFirst = (sql: string, bindings: unknown[]): unknown => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT * FROM deposit_types WHERE UPPER(code) = ?')) {
      const code = String(bindings[0] ?? '').toUpperCase();
      return depositTypes.find((d) => d.code.toUpperCase() === code) ?? null;
    }
    if (norm.startsWith('SELECT * FROM deposit_types WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      return depositTypes.find((d) => d.id === id) ?? null;
    }

    if (norm.includes('FROM member_deposits md') && norm.includes('WHERE md.id = ?')) {
      const id = String(bindings[0] ?? '');
      return joinAccountRows().find((r) => r.id === id) ?? null;
    }
    if (
      norm.includes('FROM member_deposits md') &&
      norm.includes('WHERE md.member_id = ? AND md.deposit_type_id = ?')
    ) {
      const memberId = String(bindings[0] ?? '');
      const dtId = String(bindings[1] ?? '');
      return (
        joinAccountRows().find((r) => r.member_id === memberId && r.deposit_type_id === dtId) ??
        null
      );
    }

    if (
      norm.includes('FROM cash_flow') &&
      norm.includes('WHERE reference_id = ? AND direction = ?')
    ) {
      const refId = String(bindings[0] ?? '');
      const dir = String(bindings[1] ?? '');
      return cashFlows.find((cf) => cf.reference_id === refId && cf.direction === dir) ?? null;
    }

    if (norm.startsWith('SELECT * FROM lebaran_disbursement_cycles WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      return lebaranCycles.find((c) => c.id === id) ?? null;
    }
    if (norm.startsWith('SELECT * FROM lebaran_disbursement_cycles WHERE disbursement_date = ?')) {
      const d = String(bindings[0] ?? '');
      return lebaranCycles.find((c) => c.disbursement_date === d) ?? null;
    }
    if (
      norm.startsWith(
        'SELECT id FROM lebaran_disbursement_cycles WHERE disbursement_date = ? AND id != ?'
      )
    ) {
      const d = String(bindings[0] ?? '');
      const id = String(bindings[1] ?? '');
      const found = lebaranCycles.find((c) => c.disbursement_date === d && c.id !== id);
      return found ? { id: found.id } : null;
    }

    if (norm.startsWith('SELECT id FROM users WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      return users.find((u) => u.id === id) ?? null;
    }

    return null;
  };

  const executeAll = (sql: string, bindings: unknown[]): { results: unknown[]; success: true } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT id, code, name, usage_mode FROM deposit_types')) {
      return {
        results: depositTypes.map((d) => ({
          id: d.id,
          code: d.code,
          name: d.name,
          usage_mode: d.usage_mode,
        })),
        success: true,
      };
    }

    if (norm.includes('FROM anggota WHERE id IN')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: members
          .filter((m) => idSet.has(m.id))
          .map((m) => ({ id: m.id, nrp: m.nrp, nama: m.nama, satker: m.satker })),
        success: true,
      };
    }

    if (norm.includes('FROM member_deposits md') && norm.includes('WHERE md.id IN')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: joinAccountRows().filter((r) => idSet.has(r.id)), success: true };
    }

    if (norm.includes('FROM member_deposits md') && norm.includes('WHERE md.member_id IN')) {
      const memberIds: string[] = [];
      let extraDtCode: string | null = null;
      let extraDtId: string | null = null;
      if (norm.includes('AND md.deposit_type_id = ?')) {
        extraDtId = String(bindings[bindings.length - 1] ?? '');
        for (let i = 0; i < bindings.length - 1; i += 1) memberIds.push(String(bindings[i]));
      } else if (norm.includes('AND UPPER(dt.code) = ?')) {
        extraDtCode = String(bindings[bindings.length - 1] ?? '').toUpperCase();
        for (let i = 0; i < bindings.length - 1; i += 1) memberIds.push(String(bindings[i]));
      } else {
        for (const b of bindings) memberIds.push(String(b));
      }
      const idSet = new Set(memberIds);
      const rows = joinAccountRows().filter((r) => {
        if (!idSet.has(r.member_id)) return false;
        if (extraDtId && r.deposit_type_id !== extraDtId) return false;
        if (extraDtCode && r.deposit_type_code.toUpperCase() !== extraDtCode) return false;
        return true;
      });
      return { results: rows, success: true };
    }

    if (
      norm.includes('FROM member_deposits md') &&
      norm.includes('WHERE md.monthly_summary_json LIKE ?')
    ) {
      const rawLike = String(bindings[0] ?? '');
      const needle = rawLike.replace(/^%|%$/g, '').replace(/\\([%_\\])/g, '$1');
      return {
        results: joinAccountRows().filter((r) => (r.monthly_summary_json || '').includes(needle)),
        success: true,
      };
    }

    if (
      norm.includes('FROM member_deposits md') &&
      norm.includes("UPPER(COALESCE(dt.usage_mode, '')) = 'PENCAIRAN_MASSAL'")
    ) {
      let rows = joinAccountRows().filter(
        (r) =>
          (r.dt_usage_mode === 'PENCAIRAN_MASSAL' ||
            r.deposit_type_code.toUpperCase().includes('LEBARAN') ||
            r.deposit_type_code.toUpperCase() === 'SL') &&
          r.is_terminated === 0 &&
          r.status.toUpperCase() === 'ACTIVE'
      );
      if (norm.includes('md.balance > 0')) {
        rows = rows.filter((r) => r.balance > 0);
      }
      if (norm.includes("LOWER(COALESCE(a.status, '')) = 'aktif'")) {
        rows = rows.filter((r) => {
          const m = members.find((mem) => mem.id === r.member_id);
          return m && m.status.toLowerCase() === 'aktif' && m.membership_status === 'ACTIVE';
        });
      }
      if (norm.includes("UPPER(TRIM(COALESCE(a.satker, ''))) = ?")) {
        const satker = String(bindings[0] ?? '').toUpperCase();
        rows = rows.filter((r) => (r.satker ?? '').trim().toUpperCase() === satker);
      }
      return { results: rows, success: true };
    }

    if (
      norm.includes('FROM cash_flow') &&
      norm.includes("WHERE direction = 'in' AND reference_id IN")
    ) {
      const refSet = new Set(bindings.map((b) => String(b)));
      return {
        results: cashFlows.filter(
          (cf) => cf.direction === 'in' && cf.reference_id && refSet.has(cf.reference_id)
        ),
        success: true,
      };
    }

    if (norm.includes('FROM lebaran_disbursement_items WHERE cycle_id = ?')) {
      const cycleId = String(bindings[0] ?? '');
      return {
        results: lebaranItems.filter((it) => it.cycle_id === cycleId),
        success: true,
      };
    }

    return { results: [], success: true };
  };

  const executeRun = (
    sql: string,
    bindings: unknown[]
  ): { success: true; meta: { changes: number } } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('INSERT INTO deposit_types')) {
      const [
        id,
        code,
        name,
        frequency_type,
        default_amount,
        can_be_withdrawn,
        usage_mode,
        is_active,
        created_at,
        updated_at,
      ] = bindings;
      depositTypes.push({
        id: String(id),
        code: String(code),
        name: String(name),
        frequency_type: String(frequency_type),
        default_amount: Number(default_amount),
        can_be_withdrawn: Number(can_be_withdrawn),
        usage_mode: String(usage_mode),
        is_active: Number(is_active),
        created_at: String(created_at),
        updated_at: String(updated_at),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE deposit_types SET')) {
      const [
        code,
        name,
        frequency_type,
        default_amount,
        can_be_withdrawn,
        usage_mode,
        is_active,
        updated_at,
        id,
      ] = bindings;
      const target = depositTypes.find((d) => d.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.code = String(code);
      target.name = String(name);
      target.frequency_type = String(frequency_type);
      target.default_amount = Number(default_amount);
      target.can_be_withdrawn = Number(can_be_withdrawn);
      target.usage_mode = String(usage_mode);
      target.is_active = Number(is_active);
      target.updated_at = String(updated_at);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT OR IGNORE INTO member_deposits')) {
      const [id, member_id, deposit_type_id, deposit_type_code, created_at, updated_at] = bindings;
      const exists = memberDeposits.some(
        (m) => m.member_id === String(member_id) && m.deposit_type_id === String(deposit_type_id)
      );
      if (exists) return { success: true, meta: { changes: 0 } };
      memberDeposits.push({
        id: String(id),
        member_id: String(member_id),
        deposit_type_id: String(deposit_type_id),
        deposit_type_code: String(deposit_type_code),
        balance: 0,
        total_in_all_time: 0,
        total_out_all_time: 0,
        last_paid_period: null,
        custom_monthly_rate: null,
        status: 'ACTIVE',
        is_terminated: 0,
        monthly_summary_json: '{}',
        yearly_summary_json: '{}',
        created_at: String(created_at),
        updated_at: String(updated_at),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (
      norm.startsWith('UPDATE member_deposits SET balance = balance - ?') &&
      norm.includes('WHERE id = ? AND balance >= ?')
    ) {
      const [amount, totalOut, monthlyJson, yearlyJson, updatedAt, id, minBalance] = bindings;
      const target = memberDeposits.find((m) => m.id === String(id));
      if (!target || target.balance < Number(minBalance)) {
        return { success: true, meta: { changes: 0 } };
      }
      target.balance -= Number(amount);
      target.total_out_all_time = Number(totalOut);
      target.monthly_summary_json = String(monthlyJson);
      target.yearly_summary_json = String(yearlyJson);
      target.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    if (
      norm.startsWith('UPDATE member_deposits SET deposit_type_code = ?, balance = ?') &&
      norm.includes('WHERE id = ?')
    ) {
      const [
        typeCode,
        balance,
        totalIn,
        totalOut,
        lastPaidPeriod,
        customMonthlyRate,
        status,
        isTerminated,
        monthlyJson,
        yearlyJson,
        updatedAt,
        id,
      ] = bindings;
      const target = memberDeposits.find((m) => m.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      const changed =
        target.deposit_type_code !== String(typeCode) ||
        target.balance !== Number(balance) ||
        target.total_in_all_time !== Number(totalIn) ||
        target.total_out_all_time !== Number(totalOut) ||
        (target.last_paid_period ?? '') !== String(lastPaidPeriod ?? '') ||
        target.custom_monthly_rate !== (customMonthlyRate === null ? null : Number(customMonthlyRate)) ||
        target.status !== String(status) ||
        Number(target.is_terminated ?? 0) !== Number(isTerminated) ||
        target.monthly_summary_json !== String(monthlyJson) ||
        target.yearly_summary_json !== String(yearlyJson);

      if (!changed) return { success: true, meta: { changes: 0 } };
      target.deposit_type_code = String(typeCode);
      target.balance = Number(balance);
      target.total_in_all_time = Number(totalIn);
      target.total_out_all_time = Number(totalOut);
      target.last_paid_period = lastPaidPeriod === null ? null : String(lastPaidPeriod);
      target.custom_monthly_rate = customMonthlyRate === null ? null : Number(customMonthlyRate);
      target.status = String(status);
      target.is_terminated = Number(isTerminated);
      target.monthly_summary_json = String(monthlyJson);
      target.yearly_summary_json = String(yearlyJson);
      target.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    if (
      norm.startsWith(
        "INSERT INTO cash_flow ( id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at ) VALUES (?, 'out', ?, 'PENARIKAN_SIMPANAN'"
      )
    ) {
      const [id, amount, referenceId, description, txDate, createdBy, createdAt] = bindings;
      cashFlows.push({
        id: String(id),
        direction: 'out',
        amount: Number(amount),
        category: 'PENARIKAN_SIMPANAN',
        reference_id: referenceId === null ? null : String(referenceId),
        description: description === null ? null : String(description),
        transaction_date: String(txDate),
        created_by: createdBy === null ? null : String(createdBy),
        created_at: String(createdAt),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (
      norm.startsWith(
        "INSERT INTO cash_flow ( id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at ) VALUES (?, 'out'"
      )
    ) {
      const [id, amount, category, referenceId, description, txDate, createdBy, createdAt] =
        bindings;
      cashFlows.push({
        id: String(id),
        direction: 'out',
        amount: Number(amount),
        category: String(category),
        reference_id: referenceId === null ? null : String(referenceId),
        description: description === null ? null : String(description),
        transaction_date: String(txDate),
        created_by: createdBy === null ? null : String(createdBy),
        created_at: String(createdAt),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO cash_flow')) {
      const [
        id,
        direction,
        amount,
        category,
        referenceId,
        description,
        txDate,
        createdBy,
        createdAt,
      ] = bindings;
      cashFlows.push({
        id: String(id),
        direction: String(direction) as 'in' | 'out',
        amount: Number(amount),
        category: String(category),
        reference_id: referenceId === null ? null : String(referenceId),
        description: description === null ? null : String(description),
        transaction_date: String(txDate),
        created_by: createdBy === null ? null : String(createdBy),
        created_at: String(createdAt),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE cash_flow SET amount = ?, description = ?, category = ?, transaction_date = ? WHERE id = ?')) {
      const [amount, description, category, txDate, id] = bindings;
      const target = cashFlows.find((cf) => cf.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.amount = Number(amount);
      target.description = description === null ? null : String(description);
      target.category = String(category);
      target.transaction_date = String(txDate);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE cash_flow SET amount = ?, description = ? WHERE id = ?')) {
      const [amount, description, id] = bindings;
      const target = cashFlows.find((cf) => cf.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.amount = Number(amount);
      target.description = description === null ? null : String(description);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE cash_flow SET amount = ? WHERE id = ?')) {
      const [amount, id] = bindings;
      const target = cashFlows.find((cf) => cf.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.amount = Number(amount);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('DELETE FROM cash_flow WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      const idx = cashFlows.findIndex((cf) => cf.id === id);
      if (idx === -1) return { success: true, meta: { changes: 0 } };
      cashFlows.splice(idx, 1);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('DELETE FROM cash_flow WHERE reference_id = ?')) {
      const refId = String(bindings[0] ?? '');
      let removed = 0;
      for (let i = cashFlows.length - 1; i >= 0; i -= 1) {
        if (cashFlows[i]!.reference_id === refId) {
          cashFlows.splice(i, 1);
          removed += 1;
        }
      }
      return { success: true, meta: { changes: removed } };
    }

    if (norm.startsWith('INSERT INTO lebaran_disbursement_items')) {
      const [id, cycleId, memberId, nrp, memberName, bankAccount, amountDisbursed, createdAt] =
        bindings;
      if (!lebaranCycles.some((c) => c.id === String(cycleId))) {
        throw new Error(`FOREIGN KEY constraint failed: lebaran_disbursement_items.cycle_id (${String(cycleId)})`);
      }
      lebaranItems.push({
        id: String(id),
        cycle_id: String(cycleId),
        member_id: String(memberId),
        nrp: nrp === null ? null : String(nrp),
        member_name: memberName === null ? null : String(memberName),
        bank_account: bankAccount === null ? null : String(bankAccount),
        amount_disbursed: Number(amountDisbursed),
        created_at: String(createdAt),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('DELETE FROM lebaran_disbursement_items WHERE cycle_id = ?')) {
      const cycleId = String(bindings[0] ?? '');
      let removed = 0;
      for (let i = lebaranItems.length - 1; i >= 0; i -= 1) {
        if (lebaranItems[i]!.cycle_id === cycleId) {
          lebaranItems.splice(i, 1);
          removed += 1;
        }
      }
      return { success: true, meta: { changes: removed } };
    }

    if (norm.startsWith('DELETE FROM lebaran_disbursement_items WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      const idx = lebaranItems.findIndex((it) => it.id === id);
      if (idx === -1) return { success: true, meta: { changes: 0 } };
      lebaranItems.splice(idx, 1);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO lebaran_disbursement_cycles')) {
      const [
        id,
        cycleName,
        disbursementDate,
        cutOffDate,
        totalMembers,
        totalAmount,
        notes,
        createdBy,
        approvedBy,
        approvedAt,
        createdAt,
        updatedAt,
      ] = bindings;
      lebaranCycles.push({
        id: String(id),
        cycle_name: String(cycleName),
        disbursement_date: String(disbursementDate),
        cut_off_date: cutOffDate === null ? null : String(cutOffDate),
        source_type: 'MASSAL',
        total_members: Number(totalMembers),
        total_amount: Number(totalAmount),
        status: 'COMPLETED',
        notes: notes === null ? null : String(notes),
        created_by: createdBy === null ? null : String(createdBy),
        approved_by: approvedBy === null ? null : String(approvedBy),
        approved_at: approvedAt === null ? null : String(approvedAt),
        created_at: String(createdAt),
        updated_at: String(updatedAt),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE lebaran_disbursement_cycles SET cycle_name = ?')) {
      const [
        cycleName,
        disbursementDate,
        cutOffDate,
        approvedBy,
        approvedAt,
        totalMembers,
        totalAmount,
        notes,
        updatedAt,
        cycleId,
      ] = bindings;
      const target = lebaranCycles.find((c) => c.id === String(cycleId));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.cycle_name = String(cycleName);
      target.disbursement_date = String(disbursementDate);
      target.cut_off_date = cutOffDate === null ? null : String(cutOffDate);
      target.source_type = 'MASSAL';
      target.status = 'COMPLETED';
      target.approved_by = approvedBy === null ? null : String(approvedBy);
      target.approved_at = approvedAt === null ? null : String(approvedAt);
      target.total_members = Number(totalMembers);
      target.total_amount = Number(totalAmount);
      target.notes = notes === null ? null : String(notes);
      target.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE lebaran_disbursement_cycles SET disbursement_date = ?')) {
      const [
        disbursementDate,
        cutOffDate,
        approvedBy,
        approvedAt,
        createdAt,
        totalMembers,
        totalAmount,
        updatedAt,
        cycleId,
      ] = bindings;
      const target = lebaranCycles.find((c) => c.id === String(cycleId));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.disbursement_date = String(disbursementDate);
      target.cut_off_date = cutOffDate === null ? null : String(cutOffDate);
      target.source_type = 'MASSAL';
      target.status = 'COMPLETED';
      target.approved_by = approvedBy === null ? null : String(approvedBy);
      target.approved_at = approvedAt === null ? null : String(approvedAt);
      target.created_at = String(createdAt);
      target.total_members = Number(totalMembers);
      target.total_amount = Number(totalAmount);
      target.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE lebaran_disbursement_cycles SET total_members = ?')) {
      const [totalMembers, totalAmount, status, notes, updatedAt, cycleId] = bindings;
      const target = lebaranCycles.find((c) => c.id === String(cycleId));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.total_members = Number(totalMembers);
      target.total_amount = Number(totalAmount);
      target.status = String(status);
      target.notes = notes === null ? null : String(notes);
      target.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sync_versions')) {
      const tableName = String(bindings[0] ?? '');
      syncVersions.set(tableName, (syncVersions.get(tableName) ?? 0) + 1);
      return { success: true, meta: { changes: 1 } };
    }

    return { success: true, meta: { changes: 1 } };
  };

  const createStatement = (sql: string, bindings: unknown[]) => ({
    sql,
    bindings,
    async all<T = unknown>() {
      return executeAll(sql, bindings) as { results: T[]; success: true };
    },
    async first<T = unknown>() {
      return executeFirst(sql, bindings) as T;
    },
    async run() {
      return executeRun(sql, bindings);
    },
  });

  return {
    prepare(sql: string) {
      const base = createStatement(sql, []);
      return {
        bind(...bindings: unknown[]) {
          return createStatement(sql, bindings);
        },
        all: base.all,
        first: base.first,
        run: base.run,
      };
    },
    async batch(statements: Array<ReturnType<typeof createStatement>>) {
      return statements.map((s) => executeRun(s.sql, s.bindings));
    },
    state: {
      depositTypes,
      members,
      memberDeposits,
      cashFlows,
      lebaranCycles,
      lebaranItems,
      syncVersions,
    },
    executedSql,
    getSyncBumps(tableName?: string) {
      return executedSql.filter(
        (q) =>
          q.sql.includes('INSERT INTO sync_versions') &&
          (!tableName || q.bindings[0] === tableName)
      );
    },
    getAuditLogQueriesOrWrites() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
    getDepositTransactionWrites() {
      return executedSql.filter((q) => {
        const lower = q.sql.toLowerCase();
        return (
          lower.includes('deposit_transactions') &&
          (lower.includes('insert') || lower.includes('update') || lower.includes('delete'))
        );
      });
    },
  };
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof createStatefulEngine2Db>,
  body?: unknown
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, {
      method,
      ...(body !== undefined
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: { user: makeAdminUser(), sessionId: 'sess-engine2' },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/deposits/test',
  };
}

function seedStandardTypes(): DepositTypeRow[] {
  const ts = '2026-01-01T00:00:00.000Z';
  return [
    {
      id: 'dt-pokok',
      code: 'POKOK',
      name: 'Simpanan Pokok',
      frequency_type: 'one_time',
      default_amount: 100_000,
      can_be_withdrawn: 0,
      usage_mode: 'TIDAK_DITARIK',
      is_active: 1,
      created_at: ts,
      updated_at: ts,
    },
    {
      id: 'dt-wajib',
      code: 'WAJIB',
      name: 'Simpanan Wajib',
      frequency_type: 'monthly',
      default_amount: 50_000,
      can_be_withdrawn: 0,
      usage_mode: 'TIDAK_DITARIK',
      is_active: 1,
      created_at: ts,
      updated_at: ts,
    },
    {
      id: 'dt-belanja',
      code: 'BELANJA',
      name: 'Simpanan Belanja',
      frequency_type: 'monthly',
      default_amount: 100_000,
      can_be_withdrawn: 0,
      usage_mode: 'KHUSUS_BELANJA_POS',
      is_active: 1,
      created_at: ts,
      updated_at: ts,
    },
    {
      id: 'dt-lebaran',
      code: 'LEBARAN',
      name: 'Simpanan Lebaran',
      frequency_type: 'monthly',
      default_amount: 200_000,
      can_be_withdrawn: 1,
      usage_mode: 'PENCAIRAN_MASSAL',
      is_active: 1,
      created_at: ts,
      updated_at: ts,
    },
  ];
}

function seedTwoMembers(): MemberRow[] {
  const ts = '2026-01-01T00:00:00.000Z';
  return [
    {
      id: 'mem-1',
      nomor_referensi: 'REF-001',
      nrp: '88010001',
      nama: 'Budi Santoso',
      satker: 'POLRES',
      status: 'Aktif',
      membership_status: 'ACTIVE',
      tanggal_lahir: '1988-01-01',
      bank_account_number: '111000111',
      bank_name: 'BRI',
      joined_at: '2025-01-01',
      created_at: ts,
    },
    {
      id: 'mem-2',
      nomor_referensi: 'REF-002',
      nrp: '88010002',
      nama: 'Siti Aminah',
      satker: 'POLRES',
      status: 'Aktif',
      membership_status: 'ACTIVE',
      tanggal_lahir: '1990-05-10',
      bank_account_number: '222000222',
      bank_name: 'BRI',
      joined_at: '2025-01-01',
      created_at: ts,
    },
  ];
}

describe('Mesin 2 Backend API Suites (engine2Deposits)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POST & PUT /api/deposits/types persist usage_mode, bump deposit_types sync_versions, and execute 0 audit_logs queries/writes', async () => {
    const db = createStatefulEngine2Db();

    const postRes = await depositTypesPost(
      makeContext('https://example.com/api/deposits/types', 'POST', db, {
        code: 'BELANJA',
        name: 'Simpanan Belanja',
        frequency_type: 'monthly',
        default_amount: 100_000,
        usage_mode: 'KHUSUS_BELANJA_POS',
        can_be_withdrawn: true,
      })
    );

    expect(postRes.status).toBe(201);
    const postJson = (await postRes.json()) as {
      success: boolean;
      type: { id: string; code: string; usage_mode: string };
    };
    expect(postJson.success).toBe(true);
    expect(postJson.type.usage_mode).toBe('KHUSUS_BELANJA_POS');
    expect(db.state.depositTypes[0]?.usage_mode).toBe('KHUSUS_BELANJA_POS');
    expect(db.getSyncBumps('deposit_types')).toHaveLength(1);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);

    const putRes = await depositTypesPut(
      makeContext('https://example.com/api/deposits/types', 'PUT', db, {
        id: postJson.type.id,
        name: 'Simpanan Lebaran Baru',
        usage_mode: 'PENCAIRAN_MASSAL',
      })
    );

    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      success: boolean;
      type: { usage_mode: string; can_be_withdrawn: boolean };
    };
    expect(putJson.type.usage_mode).toBe('PENCAIRAN_MASSAL');
    expect(putJson.type.can_be_withdrawn).toBe(true);
    expect(db.state.depositTypes[0]?.usage_mode).toBe('PENCAIRAN_MASSAL');
    expect(db.getSyncBumps('deposit_types')).toHaveLength(2);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
  });

  it('POST /api/deposits/batch writes 1 consolidated cash_flow row with effective period date and reverses via action=cancel_pembayaran with 0 deposit_transactions and 0 audit_logs', async () => {
    const db = createStatefulEngine2Db({
      depositTypes: seedStandardTypes(),
      members: seedTwoMembers(),
    });

    const batchRef = 'BATCH-WAJIB-202603';
    const expectedTxDate = getEffectivePeriodDateIso(2026, 3);

    const depositRes = await batchPost(
      makeContext('https://example.com/api/deposits/batch', 'POST', db, {
        action: 'deposit',
        period_year: 2026,
        period_month: 3,
        batch_ref: batchRef,
        items: [
          { member_id: 'mem-1', deposit_type_code: 'WAJIB', amount: 50_000 },
          { member_id: 'mem-2', deposit_type_code: 'WAJIB', amount: 75_000 },
        ],
      })
    );

    expect(depositRes.status).toBe(201);
    const depJson = (await depositRes.json()) as {
      success: boolean;
      batchRef: string;
      totalAmount: number;
      cashFlowRefs: string[];
    };
    expect(depJson).toMatchObject({
      success: true,
      batchRef,
      totalAmount: 125_000,
      cashFlowRefs: [batchRef],
    });

    expect(db.state.memberDeposits).toHaveLength(2);
    const acc1 = db.state.memberDeposits.find((m) => m.member_id === 'mem-1')!;
    const acc2 = db.state.memberDeposits.find((m) => m.member_id === 'mem-2')!;
    expect(acc1.balance).toBe(50_000);
    expect(acc2.balance).toBe(75_000);
    expect(JSON.parse(acc1.monthly_summary_json)['2026-03']).toEqual({
      in: 50_000,
      out: 0,
      end_bal: 50_000,
      paid: true,
      refs: [batchRef],
    });
    expect(JSON.parse(acc2.monthly_summary_json)['2026-03']).toEqual({
      in: 75_000,
      out: 0,
      end_bal: 75_000,
      paid: true,
      refs: [batchRef],
    });

    // Exactly 1 consolidated cash_flow row with effective period date & batchRef
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]).toMatchObject({
      direction: 'in',
      amount: 125_000,
      reference_id: batchRef,
      transaction_date: expectedTxDate,
    });
    expect(db.getSyncBumps('member_deposits')).toHaveLength(1);

    // Partial cancel pembayaran for mem-2 -> decrements consolidated cash_flow to 50.000
    const partialCancelRes = await batchPost(
      makeContext('https://example.com/api/deposits/batch', 'POST', db, {
        action: 'cancel_pembayaran',
        period_year: 2026,
        period_month: 3,
        batch_ref: batchRef,
        items: [{ member_deposit_id: acc2.id, amount: 75_000 }],
      })
    );

    expect(partialCancelRes.status).toBe(200);
    const partialJson = (await partialCancelRes.json()) as {
      success: boolean;
      action: string;
      reversedAmount: number;
    };
    expect(partialJson.action).toBe('cancel_pembayaran');
    expect(partialJson.reversedAmount).toBe(75_000);
    expect(JSON.stringify(partialJson).toLowerCase()).not.toContain('gagal debet');

    expect(acc2.balance).toBe(0);
    expect(JSON.parse(acc2.monthly_summary_json)['2026-03']).toEqual({
      in: 0,
      out: 0,
      end_bal: 0,
      paid: false,
    });
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]?.amount).toBe(50_000);

    // Full cancel pembayaran for remaining mem-1 by batch_ref lookup -> deletes consolidated cash_flow
    const fullCancelRes = await batchPost(
      makeContext('https://example.com/api/deposits/batch', 'POST', db, {
        action: 'cancel_pembayaran',
        period_year: 2026,
        period_month: 3,
        batch_ref: batchRef,
      })
    );

    expect(fullCancelRes.status).toBe(200);
    expect(acc1.balance).toBe(0);
    expect(JSON.parse(acc1.monthly_summary_json)['2026-03']).toEqual({
      in: 0,
      out: 0,
      end_bal: 0,
      paid: false,
    });
    expect(db.state.cashFlows).toHaveLength(0);
    expect(db.getSyncBumps('member_deposits')).toHaveLength(3);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
  });

  it('POST /api/deposits/transactions blocks regular withdrawal on KHUSUS_BELANJA_POS (BELANJA) and TIDAK_DITARIK (POKOK, WAJIB) with 400 and 0 writes', async () => {
    const db = createStatefulEngine2Db({
      depositTypes: seedStandardTypes(),
      members: seedTwoMembers(),
      memberDeposits: [
        {
          id: 'acc-belanja',
          member_id: 'mem-1',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          balance: 200_000,
          total_in_all_time: 200_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-03': { in: 200_000, out: 0, end_bal: 200_000, paid: true, refs: ['B1'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 200_000, out: 0, end_bal: 200_000, paid_months: 1 },
          }),
          created_at: '2026-03-01T00:00:00.000Z',
          updated_at: '2026-03-01T00:00:00.000Z',
        },
        {
          id: 'acc-pokok',
          member_id: 'mem-1',
          deposit_type_id: 'dt-pokok',
          deposit_type_code: 'POKOK',
          balance: 100_000,
          total_in_all_time: 100_000,
          total_out_all_time: 0,
          last_paid_period: '2026-01',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'acc-wajib',
          member_id: 'mem-1',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 150_000,
          total_in_all_time: 150_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const belanjaRes = await transactionsPost(
      makeContext('https://example.com/api/deposits/transactions', 'POST', db, {
        member_deposit_id: 'acc-belanja',
        transaction_type: 'withdrawal',
        amount: 50_000,
      })
    );
    expect(belanjaRes.status).toBe(400);
    const belanjaErr = (await belanjaRes.json()) as { error: string };
    expect(belanjaErr.error).toMatch(/Kasir POS|dilarang tarik tunai/i);
    expect(db.state.memberDeposits[0]?.balance).toBe(200_000);

    const pokokRes = await transactionsPost(
      makeContext('https://example.com/api/deposits/transactions', 'POST', db, {
        member_deposit_id: 'acc-pokok',
        transaction_type: 'withdrawal',
        amount: 50_000,
      })
    );
    expect(pokokRes.status).toBe(400);
    const pokokErr = (await pokokRes.json()) as { error: string };
    expect(pokokErr.error).toMatch(/tidak dapat ditarik secara reguler/i);
    expect(db.state.memberDeposits[1]?.balance).toBe(100_000);

    const wajibRes = await transactionsPost(
      makeContext('https://example.com/api/deposits/transactions', 'POST', db, {
        member_id: 'mem-1',
        deposit_type_code: 'WAJIB',
        transaction_type: 'withdrawal',
        amount: 50_000,
      })
    );
    expect(wajibRes.status).toBe(400);
    const wajibErr = (await wajibRes.json()) as { error: string };
    expect(wajibErr.error).toMatch(/tidak dapat ditarik secara reguler/i);
    expect(db.state.memberDeposits[2]?.balance).toBe(150_000);

    expect(db.state.cashFlows).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
  });

  it('DELETE /api/deposits/transactions executes cancel pembayaran on monthly_summary_json, decrements/deletes cash_flow, and performs 0 deposit_transactions & 0 audit_logs writes', async () => {
    const db = createStatefulEngine2Db({
      depositTypes: seedStandardTypes(),
      members: seedTwoMembers(),
      memberDeposits: [
        {
          id: 'acc-wajib-1',
          member_id: 'mem-1',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 100_000,
          total_in_all_time: 100_000,
          total_out_all_time: 0,
          last_paid_period: '2026-04',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-03': { in: 50_000, out: 0, end_bal: 50_000, paid: true, refs: ['REF-MAR'] },
            '2026-04': { in: 50_000, out: 0, end_bal: 100_000, paid: true, refs: ['REF-APR'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 100_000, out: 0, end_bal: 100_000, paid_months: 2 },
          }),
          created_at: '2026-03-01T00:00:00.000Z',
          updated_at: '2026-04-01T00:00:00.000Z',
        },
      ],
      cashFlows: [
        {
          id: 'cf-mar',
          direction: 'in',
          amount: 120_000,
          category: 'SIMPANAN',
          reference_id: 'REF-MAR',
          description: 'Batch Maret',
          transaction_date: '2026-03-31',
          created_by: 'admin-1',
          created_at: '2026-03-31T10:00:00.000Z',
        },
        {
          id: 'cf-apr',
          direction: 'in',
          amount: 50_000,
          category: 'SIMPANAN',
          reference_id: 'REF-APR',
          description: 'Setoran April',
          transaction_date: '2026-04-30',
          created_by: 'admin-1',
          created_at: '2026-04-30T10:00:00.000Z',
        },
      ],
    });

    // Cancel Maret -> consolidated cash_flow decremented from 120.000 -> 70.000; April end_bal cascades 100.000 -> 50.000
    const delMarRes = await transactionsDelete(
      makeContext('https://example.com/api/deposits/transactions', 'DELETE', db, {
        member_deposit_id: 'acc-wajib-1',
        period_year: 2026,
        period_month: 3,
      })
    );

    expect(delMarRes.status).toBe(200);
    const delMarJson = (await delMarRes.json()) as {
      success: boolean;
      action: string;
      reversedAmount: number;
    };
    expect(delMarJson.action).toBe('cancel_pembayaran');
    expect(delMarJson.reversedAmount).toBe(50_000);
    expect(JSON.stringify(delMarJson).toLowerCase()).not.toContain('gagal debet');

    const acc = db.state.memberDeposits[0]!;
    expect(acc.balance).toBe(50_000);
    const monthly = JSON.parse(acc.monthly_summary_json);
    expect(monthly['2026-03']).toEqual({ in: 0, out: 0, end_bal: 0, paid: false });
    expect(monthly['2026-04']).toEqual({
      in: 50_000,
      out: 0,
      end_bal: 50_000,
      paid: true,
      refs: ['REF-APR'],
    });
    expect(db.state.cashFlows.find((c) => c.id === 'cf-mar')?.amount).toBe(70_000);

    // Cancel April -> cf-apr deleted completely
    const delAprRes = await transactionsDelete(
      makeContext(
        'https://example.com/api/deposits/transactions?member_deposit_id=acc-wajib-1&for_year=2026&for_month=4',
        'DELETE',
        db
      )
    );
    expect(delAprRes.status).toBe(200);
    expect(acc.balance).toBe(0);
    expect(db.state.cashFlows.find((c) => c.id === 'cf-apr')).toBeUndefined();
    expect(db.getSyncBumps('member_deposits')).toHaveLength(2);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
  });

  it('POST /api/deposits/lebaran-payout executes 100% payout to Rp 0, supports per-member & full-cycle cancel_pencairan restoring exact balance, with 0 deposit_transactions and 0 audit_logs', async () => {
    const db = createStatefulEngine2Db({
      depositTypes: seedStandardTypes(),
      members: seedTwoMembers(),
      memberDeposits: [
        {
          id: 'acc-lbr-1',
          member_id: 'mem-1',
          deposit_type_id: 'dt-lebaran',
          deposit_type_code: 'LEBARAN',
          balance: 400_000,
          total_in_all_time: 400_000,
          total_out_all_time: 0,
          last_paid_period: '2026-02',
          custom_monthly_rate: 200_000,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 200_000, out: 0, end_bal: 200_000, paid: true, refs: ['L1'] },
            '2026-02': { in: 200_000, out: 0, end_bal: 400_000, paid: true, refs: ['L2'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 400_000, out: 0, end_bal: 400_000, paid_months: 2 },
          }),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-02-01T00:00:00.000Z',
        },
        {
          id: 'acc-lbr-2',
          member_id: 'mem-2',
          deposit_type_id: 'dt-lebaran',
          deposit_type_code: 'LEBARAN',
          balance: 600_000,
          total_in_all_time: 600_000,
          total_out_all_time: 0,
          last_paid_period: '2026-02',
          custom_monthly_rate: 300_000,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 300_000, out: 0, end_bal: 300_000, paid: true, refs: ['L1'] },
            '2026-02': { in: 300_000, out: 0, end_bal: 600_000, paid: true, refs: ['L2'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 600_000, out: 0, end_bal: 600_000, paid_months: 2 },
          }),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-02-01T00:00:00.000Z',
        },
      ],
    });

    // 1. Execute 100% mass payout
    const execRes = await lebaranPayoutPost(
      makeContext('https://example.com/api/deposits/lebaran-payout', 'POST', db, {
        action: 'execute',
        cycle_name: 'Lebaran 2026',
        payout_date: '2026-03-20',
        payout_ref: 'LBR-2026-ALL',
      })
    );

    expect(execRes.status).toBe(200);
    const execJson = (await execRes.json()) as {
      success: boolean;
      cycleId: string;
      payoutRef: string;
      totalMembers: number;
      totalAmount: number;
    };
    expect(execJson).toMatchObject({
      success: true,
      payoutRef: 'LBR-2026-ALL',
      totalMembers: 2,
      totalAmount: 1_000_000,
    });

    const acc1 = db.state.memberDeposits[0]!;
    const acc2 = db.state.memberDeposits[1]!;
    expect(acc1.balance).toBe(0);
    expect(acc2.balance).toBe(0);
    expect(acc1.total_out_all_time).toBe(400_000);
    expect(acc2.total_out_all_time).toBe(600_000);
    expect(db.state.lebaranItems).toHaveLength(2);
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]).toMatchObject({
      direction: 'out',
      amount: 1_000_000,
      reference_id: 'LBR-2026-ALL',
      transaction_date: '2026-03-20',
    });

    // 2. Per-member cancel_pencairan for mem-1 -> restores acc1 to 400.000, decrements cash_flow to 600.000
    const cancelMemberRes = await lebaranPayoutPost(
      makeContext('https://example.com/api/deposits/lebaran-payout', 'POST', db, {
        action: 'cancel_pencairan',
        cycle_id: execJson.cycleId,
        member_id: 'mem-1',
        payout_ref: 'LBR-2026-ALL',
        reason: 'Koreksi anggota 1',
      })
    );

    expect(cancelMemberRes.status).toBe(200);
    const cancelMemberJson = (await cancelMemberRes.json()) as {
      action: string;
      restoredAmount: number;
      remainingMembers: number;
      remainingAmount: number;
      cycleStatus: string;
    };
    expect(cancelMemberJson).toMatchObject({
      action: 'cancel_pencairan',
      restoredAmount: 400_000,
      remainingMembers: 1,
      remainingAmount: 600_000,
      cycleStatus: 'COMPLETED',
    });
    expect(acc1.balance).toBe(400_000);
    expect(acc1.total_out_all_time).toBe(0);
    expect(acc2.balance).toBe(0);
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]?.amount).toBe(600_000);

    // 3. Per-cycle cancel_pencairan -> restores remaining mem-2 to 600.000, deletes cash_flow, sets cycle REJECTED
    const cancelCycleRes = await lebaranPayoutPost(
      makeContext('https://example.com/api/deposits/lebaran-payout', 'POST', db, {
        action: 'cancel_pencairan',
        cycle_id: execJson.cycleId,
        reason: 'Batal siklus penuh',
      })
    );

    expect(cancelCycleRes.status).toBe(200);
    const cancelCycleJson = (await cancelCycleRes.json()) as {
      restoredAmount: number;
      remainingMembers: number;
      remainingAmount: number;
      cycleStatus: string;
    };
    expect(cancelCycleJson).toMatchObject({
      restoredAmount: 600_000,
      remainingMembers: 0,
      remainingAmount: 0,
      cycleStatus: 'REJECTED',
    });
    expect(acc2.balance).toBe(600_000);
    expect(acc2.total_out_all_time).toBe(0);
    expect(db.state.lebaranItems).toHaveLength(0);
    expect(db.state.cashFlows).toHaveLength(0);
    expect(db.state.lebaranCycles[0]?.status).toBe('REJECTED');
    expect(db.getSyncBumps('member_deposits')).toHaveLength(3);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
  });

  it('POST /api/deposits/lebaran-cycles/execute executes APPROVED cycle 100% to Rp 0, inserts 1 cash_flow row (reference_id=cycleId), bumps sync_versions, and performs 0 deposit_transactions & 0 audit_logs writes', async () => {
    const db = createStatefulEngine2Db({
      depositTypes: seedStandardTypes(),
      members: seedTwoMembers(),
      memberDeposits: [
        {
          id: 'acc-lbr-exec',
          member_id: 'mem-1',
          deposit_type_id: 'dt-lebaran',
          deposit_type_code: 'LEBARAN',
          balance: 350_000,
          total_in_all_time: 350_000,
          total_out_all_time: 0,
          last_paid_period: '2026-02',
          custom_monthly_rate: 175_000,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 175_000, out: 0, end_bal: 175_000, paid: true, refs: ['L1'] },
            '2026-02': { in: 175_000, out: 0, end_bal: 350_000, paid: true, refs: ['L2'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 350_000, out: 0, end_bal: 350_000, paid_months: 2 },
          }),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-02-01T00:00:00.000Z',
        },
      ],
      lebaranCycles: [
        {
          id: 'cycle-2026-1',
          cycle_name: 'Siklus Lebaran 2026',
          disbursement_date: '2026-03-25',
          cut_off_date: '2026-03-25T12:00:00+07:00',
          source_type: 'MASSAL',
          total_members: 0,
          total_amount: 0,
          status: 'APPROVED',
          notes: null,
          created_by: 'admin-1',
          approved_by: null,
          approved_at: null,
          created_at: '2026-03-20T00:00:00.000Z',
          updated_at: '2026-03-20T00:00:00.000Z',
        },
      ],
    });

    const res = await lebaranCycleExecutePost(
      makeContext('https://example.com/api/deposits/lebaran-cycles/execute', 'POST', db, {
        cycle_id: 'cycle-2026-1',
      })
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      success: boolean;
      cycleId: string;
      totalMembers: number;
      totalAmount: number;
    };
    expect(json).toMatchObject({
      success: true,
      cycleId: 'cycle-2026-1',
      totalMembers: 1,
      totalAmount: 350_000,
    });

    expect(db.state.memberDeposits[0]?.balance).toBe(0);
    expect(db.state.memberDeposits[0]?.total_out_all_time).toBe(350_000);
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]).toMatchObject({
      direction: 'out',
      amount: 350_000,
      reference_id: 'cycle-2026-1',
      transaction_date: '2026-03-25',
    });
    expect(db.state.lebaranCycles[0]?.status).toBe('COMPLETED');
    expect(db.getSyncBumps('member_deposits')).toHaveLength(1);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
  });

  it('POST /api/deposits/transactions permits valid PENCAIRAN_MASSAL withdrawal preserving paid: true and rejects insufficient balance with 400, while DELETE supports batch_ref cancel pembayaran', async () => {
    const db = createStatefulEngine2Db({
      depositTypes: seedStandardTypes(),
      members: seedTwoMembers(),
      memberDeposits: [
        {
          id: 'acc-lbr-wd',
          member_id: 'mem-1',
          deposit_type_id: 'dt-lebaran',
          deposit_type_code: 'LEBARAN',
          balance: 300_000,
          total_in_all_time: 300_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: 150_000,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-03': { in: 300_000, out: 0, end_bal: 300_000, paid: true, refs: ['BATCH-LBR-1'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 300_000, out: 0, end_bal: 300_000, paid_months: 1 },
          }),
          created_at: '2026-03-01T00:00:00.000Z',
          updated_at: '2026-03-01T00:00:00.000Z',
        },
      ],
      cashFlows: [
        {
          id: 'cf-lbr-in',
          direction: 'in',
          amount: 300_000,
          category: 'SIMPANAN',
          reference_id: 'BATCH-LBR-1',
          description: 'Batch Lebaran',
          transaction_date: '2026-03-31',
          created_by: 'admin-1',
          created_at: '2026-03-31T08:00:00.000Z',
        },
      ],
    });

    const okRes = await transactionsPost(
      makeContext('https://example.com/api/deposits/transactions', 'POST', db, {
        member_deposit_id: 'acc-lbr-wd',
        transaction_type: 'withdrawal',
        amount: 100_000,
        period_year: 2026,
        period_month: 3,
        reference_no: 'WD-LBR-1',
      })
    );
    expect(okRes.status).toBe(200);
    expect(db.state.memberDeposits[0]?.balance).toBe(200_000);
    expect(JSON.parse(db.state.memberDeposits[0]!.monthly_summary_json)['2026-03']).toEqual({
      in: 300_000,
      out: 100_000,
      end_bal: 200_000,
      paid: true,
      refs: ['BATCH-LBR-1', 'WD-LBR-1'],
    });
    expect(db.state.cashFlows).toHaveLength(2);

    // Overdraft attempt returns 400
    const overRes = await transactionsPost(
      makeContext('https://example.com/api/deposits/transactions', 'POST', db, {
        member_deposit_id: 'acc-lbr-wd',
        transaction_type: 'withdrawal',
        amount: 250_000,
        period_year: 2026,
        period_month: 3,
      })
    );
    expect(overRes.status).toBe(400);
    expect(db.state.memberDeposits[0]?.balance).toBe(200_000);

    // Batch cancel with insufficient remaining balance (300k > 200k after withdrawal) is safely rejected 400
    const badCancelRes = await transactionsDelete(
      makeContext('https://example.com/api/deposits/transactions', 'DELETE', db, {
        batch_ref: 'BATCH-LBR-1',
        period_year: 2026,
        period_month: 3,
      })
    );
    expect(badCancelRes.status).toBe(400);

    // Cancel partial amount (200k) by batch_ref succeeds, deletes/decrements cash_flow, and leaves 0 balance
    const partialBatchCancelRes = await transactionsDelete(
      makeContext('https://example.com/api/deposits/transactions', 'DELETE', db, {
        batch_ref: 'BATCH-LBR-1',
        period_year: 2026,
        period_month: 3,
        amount: 200_000,
      })
    );
    expect(partialBatchCancelRes.status).toBe(200);
    expect(db.state.memberDeposits[0]?.balance).toBe(0);
    expect(db.state.cashFlows.find((c) => c.id === 'cf-lbr-in')?.amount).toBe(100_000);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
  });
});
