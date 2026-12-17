import { requireAdmin, writeAuditLog } from '../lib/audit';
import { jsonResponse } from '../lib/auth';
import { parseJsonBody } from '../lib/d1Helpers';
import { bumpSyncVersionStmt } from '../lib/syncVersion';
import type { AppPagesFunction } from '../lib/types';

interface SupplierRow {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  created_at: string;
}

export const onRequestGet: AppPagesFunction = async ({ env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const res = await env.DB.prepare(
    'SELECT id, name, phone, address, created_at FROM suppliers ORDER BY name ASC'
  ).all<SupplierRow>();

  const suppliers = (res.results ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    phone: row.phone ?? undefined,
    address: row.address ?? undefined,
    created_at: row.created_at,
  }));

  return jsonResponse({ suppliers, total: suppliers.length }, 200);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    return jsonResponse({ error: 'Nama supplier wajib diisi.' }, 400);
  }

  const phone =
    typeof body.phone === 'string' && body.phone.trim() ? body.phone.trim() : null;
  const address =
    typeof body.address === 'string' && body.address.trim() ? body.address.trim() : null;

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO suppliers (id, name, phone, address, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(id, name, phone, address, createdAt),
    bumpSyncVersionStmt(env.DB, 'suppliers'),
  ]);

  const supplier = {
    id,
    name,
    phone: phone ?? undefined,
    address: address ?? undefined,
    created_at: createdAt,
  };

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'suppliers',
    recordId: id,
    action: 'CREATE',
    newData: supplier,
    notes: `Tambah supplier: ${name}`,
  });

  return jsonResponse({ success: true, supplier }, 201);
};
