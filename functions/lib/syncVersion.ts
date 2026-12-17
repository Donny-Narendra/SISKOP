/**
 * Shared Cloudflare D1 helper for dirty-flag version tracking (`sync_versions`)
 * across master data tables and the 3 transaction engine tables.
 */

export type SyncMasterTable =
  | 'anggota'
  | 'deposit_types'
  | 'loan_types'
  | 'products'
  | 'savings_rate_tiers'
  | 'active_loans'
  | 'member_deposits'
  | 'flexible_credits'
  | 'purchases'
  | 'purchase_returns'
  | 'suppliers';

export const ALLOWED_SYNC_TABLES: readonly SyncMasterTable[] = [
  'anggota',
  'deposit_types',
  'loan_types',
  'products',
  'savings_rate_tiers',
  'active_loans',
  'member_deposits',
  'flexible_credits',
  'purchases',
  'purchase_returns',
  'suppliers',
] as const;

const ALLOWED_SYNC_TABLE_SET: ReadonlySet<string> = new Set(ALLOWED_SYNC_TABLES);

const BUMP_SYNC_VERSION_SQL = `INSERT INTO sync_versions (table_name, version, updated_at)
VALUES (?, 1, datetime('now'))
ON CONFLICT(table_name) DO UPDATE SET
  version = sync_versions.version + 1,
  updated_at = datetime('now')`;

/**
 * Type guard verifying that a string is a whitelisted master sync table name.
 */
export function isAllowedSyncTable(value: string): value is SyncMasterTable {
  return ALLOWED_SYNC_TABLE_SET.has(value);
}

/**
 * Parses and deduplicates the `?tables=` query parameter against `ALLOWED_SYNC_TABLES`.
 * Returns all whitelisted tables when `rawParam` is null or blank.
 */
export function parseSyncTablesParam(rawParam: string | null): {
  tables: SyncMasterTable[];
  hadExplicitInput: boolean;
} {
  if (rawParam === null || rawParam.trim() === '') {
    return {
      tables: [...ALLOWED_SYNC_TABLES],
      hadExplicitInput: false,
    };
  }

  const seen = new Set<SyncMasterTable>();
  const tables: SyncMasterTable[] = [];

  for (const rawEntry of rawParam.split(',')) {
    const trimmed = rawEntry.trim();
    if (!trimmed || !isAllowedSyncTable(trimmed) || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    tables.push(trimmed);
  }

  return {
    tables,
    hadExplicitInput: true,
  };
}

/**
 * Builds a prepared D1 statement that atomically increments `sync_versions.version`
 * via true upsert (`ON CONFLICT(table_name) DO UPDATE`), ready for `db.batch([...])` or `.run()`.
 */
export function bumpSyncVersionStmt(
  db: D1Database,
  tableName: SyncMasterTable
): D1PreparedStatement {
  if (!isAllowedSyncTable(tableName)) {
    throw new Error(`Tabel sync tidak diizinkan: ${String(tableName)}`);
  }
  return db.prepare(BUMP_SYNC_VERSION_SQL).bind(tableName);
}

/**
 * Safely bumps `sync_versions` for a master table using `.run()`.
 * Never throws so transient D1 issues or legacy test mocks cannot fail primary mutations.
 */
export async function bumpSyncVersion(
  db: D1Database,
  tableName: SyncMasterTable
): Promise<void> {
  try {
    await bumpSyncVersionStmt(db, tableName).run();
  } catch (err) {
    console.warn('[syncVersion] Gagal memperbarui sync_versions untuk ' + tableName + ':', err);
  }
}
