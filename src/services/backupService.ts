import { apiFetch } from '../lib/apiClient';

export const BACKUP_TABLES = [
  'anggota',
  'pengelola',
  'deposit_types',
  'member_deposits',
  'deposit_transactions',
  'loan_types',
  'loans',
  'loan_schedules',
  'loan_installments',
  'loan_repayments',
  'monthly_deposit_commitments',
  'monthly_loan_commitments',
  'product_categories',
  'products',
  'sales',
  'sale_items',
  'cash_flow'
];

interface DashboardBackupResponse {
  timestamp?: string;
  version?: string;
  data?: Record<string, unknown[]>;
}

export async function generateDatabaseBackup(): Promise<string> {
  const res = await apiFetch<DashboardBackupResponse>('/api/dashboard?action=backup');

  const backupObject = {
    timestamp: res?.timestamp ?? new Date().toISOString(),
    version: res?.version ?? '2.0-d1',
    data: res?.data ?? {},
  };

  const jsonString = JSON.stringify(backupObject, null, 2);
  const blob = new Blob([jsonString], { type: 'application/json' });
  return URL.createObjectURL(blob);
}
