/**
 * Neon PostgreSQL database access layer.
 * Uses parameterized SQL queries exclusively and isolates every record by firebase_uid.
 */

import fs from 'node:fs';
import { Pool, neonConfig } from '@neondatabase/serverless';

if (!neonConfig.webSocketConstructor && typeof globalThis.WebSocket === 'function') {
  neonConfig.webSocketConstructor = globalThis.WebSocket;
}

let pool = null;
let schemaReadyPromise = null;

async function ensureSchemaReady(db) {
  if (schemaReadyPromise) return schemaReadyPromise;
  schemaReadyPromise = (async () => {
    const check = await db.query(`SELECT to_regclass('public.users') AS tbl`);
    if (check.rows[0]?.tbl) return;

    const schemaPath = new URL('../../database/schema.sql', import.meta.url);
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    const client = await db.connect();
    try {
      await client.query('SELECT pg_advisory_lock(948271)');
      const recheck = await client.query(`SELECT to_regclass('public.users') AS tbl`);
      if (!recheck.rows[0]?.tbl) {
        await client.query(schemaSql);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock(948271)').catch(() => {});
      client.release();
    }
  })().catch((err) => {
    schemaReadyPromise = null;
    throw err;
  });
  return schemaReadyPromise;
}

export function getPool() {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) {
    const err = new Error('Database connection string (DATABASE_URL or POSTGRES_URL) is not configured.');
    err.statusCode = 503;
    err.code = 'DB_NOT_CONFIGURED';
    throw err;
  }
  pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 10000
  });
  return pool;
}

export async function query(text, params = []) {
  const db = getPool();
  return db.query(text, params);
}

export async function withTransaction(callback) {
  const db = getPool();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Create or update the user's profile in PostgreSQL using the verified Firebase UID.
 */
export async function ensureUserRecord(authUser, profileOverrides = {}) {
  await ensureSchemaReady(getPool());
  const fullName =
    (typeof profileOverrides.fullName === 'string' && profileOverrides.fullName.trim()) ||
    authUser.name ||
    (authUser.email ? authUser.email.split('@')[0] : 'SCAN PRO User');

  const email = authUser.email || `${authUser.uid}@firebase.local`;
  const photoUrl = profileOverrides.photoUrl ?? authUser.picture ?? null;
  const provider = authUser.provider || 'password';

  const result = await query(
    `INSERT INTO users (firebase_uid, email, full_name, photo_url, auth_provider, last_login_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (firebase_uid)
     DO UPDATE SET
       email = COALESCE(NULLIF($2, ''), users.email),
       full_name = CASE
         WHEN COALESCE(NULLIF($6, ''), '') <> '' THEN $6
         WHEN users.full_name = '' THEN $3
         ELSE users.full_name
       END,
       photo_url = COALESCE($4, users.photo_url),
       auth_provider = COALESCE(NULLIF($5, ''), users.auth_provider),
       last_login_at = NOW(),
       deleted_at = NULL
     RETURNING id, firebase_uid, email, full_name, photo_url, auth_provider,
               storage_quota_bytes, notifications_enabled, theme_preference,
               last_login_at, created_at, updated_at`,
    [
      authUser.uid,
      email,
      fullName,
      photoUrl,
      provider,
      typeof profileOverrides.fullName === 'string' ? profileOverrides.fullName.trim() : ''
    ]
  );

  return result.rows[0];
}
