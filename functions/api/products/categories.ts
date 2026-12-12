import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody } from '../../lib/d1Helpers';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface CategoryRow {
  id: string;
  name: string;
  description: string | null;
  product_count?: number;
  created_at: string;
  updated_at: string;
}

function normalizeCategoryName(raw: unknown): string {
  return typeof raw === 'string'
    ? raw.trim().replace(/\s+/g, ' ').toUpperCase()
    : '';
}

export const onRequestGet: AppPagesFunction = async ({ env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const res = await env.DB.prepare(
    `SELECT
       pc.id,
       pc.name,
       pc.description,
       pc.created_at,
       pc.updated_at,
       COUNT(p.id) AS product_count
     FROM product_categories pc
     LEFT JOIN products p ON p.category_id = pc.id
     GROUP BY pc.id
     ORDER BY pc.name ASC`
  ).all<CategoryRow>();

  const categories = (res.results ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    product_count: Number(row.product_count ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));

  return jsonResponse({ categories, total: categories.length }, 200);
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

  const nowIso = new Date().toISOString();

  // Batch upsert mode (used by category Excel import) — Zero audit_logs, True Upsert + dirty-check
  if (Array.isArray(body.categories)) {
    const rawItems = body.categories as unknown[];
    const deduped = new Map<string, { name: string; description: string | null }>();
    const skipped: string[] = [];

    for (const item of rawItems) {
      if (typeof item === 'string') {
        const clean = normalizeCategoryName(item);
        if (clean) {
          if (deduped.has(clean)) {
            skipped.push(clean);
          } else {
            deduped.set(clean, { name: clean, description: null });
          }
        }
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const clean = normalizeCategoryName(obj.name);
        const desc = typeof obj.description === 'string' && obj.description.trim()
          ? obj.description.trim()
          : null;
        if (clean) {
          if (deduped.has(clean)) {
            skipped.push(clean);
          } else {
            deduped.set(clean, { name: clean, description: desc });
          }
        }
      }
    }

    if (deduped.size === 0) {
      return jsonResponse({ error: 'Daftar kategori kosong atau tidak valid.' }, 400);
    }

    const existingRes = await env.DB.prepare(
      'SELECT id, name, description FROM product_categories'
    ).all<{ id: string; name: string; description: string | null }>();
    const existingByNorm = new Map<string, { id: string; name: string; description: string | null }>();
    for (const r of existingRes.results ?? []) {
      const norm = normalizeCategoryName(r.name);
      if (norm) existingByNorm.set(norm, r);
    }

    const toInsert: Array<{ id: string; name: string; description: string | null }> = [];
    const statements: D1PreparedStatement[] = [];

    for (const [key, item] of deduped.entries()) {
      const existing = existingByNorm.get(key);
      if (existing) {
        if (
          item.description !== null &&
          (existing.description ?? '') !== item.description
        ) {
          statements.push(
            env.DB.prepare(
              `UPDATE product_categories
               SET description = ?, updated_at = ?
               WHERE id = ? AND COALESCE(description, '') != ?`
            ).bind(item.description, nowIso, existing.id, item.description)
          );
        } else {
          skipped.push(item.name);
        }
      } else {
        const id = crypto.randomUUID();
        toInsert.push({ id, name: item.name, description: item.description });
        statements.push(
          env.DB.prepare(
            `INSERT INTO product_categories (id, name, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(name) DO UPDATE SET
               description = COALESCE(excluded.description, product_categories.description),
               updated_at = excluded.updated_at
             WHERE COALESCE(product_categories.description, '') != COALESCE(COALESCE(excluded.description, product_categories.description), '')`
          ).bind(id, item.name, item.description, nowIso, nowIso)
        );
      }
    }

    if (statements.length > 0) {
      const batchResults = await executeChunkedBatch(env.DB, statements, 60);
      const hasMetaChanges = batchResults.some((r) => typeof r.meta?.changes === 'number');
      const totalChanges = batchResults.reduce(
        (sum, r) => sum + Number(r.meta?.changes ?? 0),
        0
      );
      if (!hasMetaChanges || totalChanges > 0) {
        await bumpSyncVersion(env.DB, 'products');
      }
    }

    return jsonResponse(
      {
        inserted: toInsert.length,
        skipped,
        categories: toInsert.map((c) => ({
          ...c,
          product_count: 0,
          created_at: nowIso,
          updated_at: nowIso,
        })),
      },
      201
    );
  }

  // Single create mode
  const name = normalizeCategoryName(body.name);
  const description =
    typeof body.description === 'string' && body.description.trim()
      ? body.description.trim()
      : null;

  if (!name) {
    return jsonResponse({ error: 'Nama kategori wajib diisi.' }, 400);
  }

  const duplicate = await env.DB.prepare(
    'SELECT id FROM product_categories WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1'
  )
    .bind(name)
    .first<{ id: string }>();

  if (duplicate) {
    return jsonResponse({ error: `Kategori '${name}' sudah terdaftar.` }, 409);
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO product_categories (id, name, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(id, name, description, nowIso, nowIso)
    .run();

  await bumpSyncVersion(env.DB, 'products');

  const created: CategoryRow = {
    id,
    name,
    description,
    product_count: 0,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'product_categories',
    recordId: id,
    action: 'CREATE',
    newData: created,
    notes: `Tambah kategori produk: ${name}`,
  });

  return jsonResponse({ category: created }, 201);
};

export const onRequestPut: AppPagesFunction = async (context) => {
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

  const url = new URL(request.url);
  const id =
    typeof body.id === 'string' && body.id.trim()
      ? body.id.trim()
      : (url.searchParams.get('id') || '').trim();
  const name = normalizeCategoryName(body.name);
  const description =
    body.description === undefined
      ? undefined
      : typeof body.description === 'string' && body.description.trim()
      ? body.description.trim()
      : null;

  if (!id || !name) {
    return jsonResponse({ error: 'ID dan nama kategori wajib diisi.' }, 400);
  }

  const existing = await env.DB.prepare(
    'SELECT id, name, description, created_at, updated_at FROM product_categories WHERE id = ? LIMIT 1'
  )
    .bind(id)
    .first<CategoryRow>();

  if (!existing) {
    return jsonResponse({ error: 'Kategori tidak ditemukan.' }, 404);
  }

  const duplicate = await env.DB.prepare(
    'SELECT id FROM product_categories WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ? LIMIT 1'
  )
    .bind(name, id)
    .first<{ id: string }>();

  if (duplicate) {
    return jsonResponse({ error: `Kategori '${name}' sudah terdaftar.` }, 409);
  }

  const nextDescription = description === undefined ? existing.description : description;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `UPDATE product_categories
     SET name = ?, description = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(name, nextDescription, nowIso, id)
    .run();

  await bumpSyncVersion(env.DB, 'products');

  const updated: CategoryRow = {
    ...existing,
    name,
    description: nextDescription,
    updated_at: nowIso,
  };

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'product_categories',
    recordId: id,
    action: 'UPDATE',
    oldData: existing,
    newData: updated,
    notes: `Perbarui kategori produk: ${existing.name} -> ${name}`,
  });

  return jsonResponse({ category: updated }, 200);
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const url = new URL(request.url);
  let id = (url.searchParams.get('id') || '').trim();
  if (!id) {
    const body = await parseJsonBody(request);
    if (body && typeof body.id === 'string') {
      id = body.id.trim();
    }
  }

  if (!id) {
    return jsonResponse({ error: 'ID kategori wajib diisi.' }, 400);
  }

  const existing = await env.DB.prepare(
    'SELECT id, name, description, created_at, updated_at FROM product_categories WHERE id = ? LIMIT 1'
  )
    .bind(id)
    .first<CategoryRow>();

  if (!existing) {
    return jsonResponse({ error: 'Kategori tidak ditemukan.' }, 404);
  }

  await env.DB.prepare('DELETE FROM product_categories WHERE id = ?').bind(id).run();

  await bumpSyncVersion(env.DB, 'products');

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'product_categories',
    recordId: id,
    action: 'DELETE',
    oldData: existing,
    notes: `Hapus kategori produk: ${existing.name}`,
  });

  return jsonResponse({ success: true, id }, 200);
};
