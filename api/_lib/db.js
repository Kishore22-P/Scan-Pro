/**
 * Neon PostgreSQL database access layer.
 * Uses parameterized SQL queries exclusively and isolates every record by firebase_uid.
 */

import dns from 'node:dns';
import pg from 'pg';
import { OPTIONAL_EXTENSION_STATEMENTS, SCHEMA_STATEMENTS } from './schema-sql.js';

const { Pool } = pg;

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const TABLE_CHECK_SQL =
  `SELECT
     to_regclass('scanpro.users') AS users_tbl,
     to_regclass('scanpro.document_activity') AS activity_tbl,
     EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'scanpro'
         AND table_name = 'users'
         AND column_name = 'gemini_api_key_enc'
     ) AS has_ai_key_col`;

const DB_CONNECTION_ERROR_CODES = new Set([
  '28P01',
  'ENOTFOUND',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'EPIPE',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  '57P01',
  '57P02',
  '57P03',
  '08001',
  '08003',
  '08004',
  '08006',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID'
]);

let pool = null;
let schemaReadyPromise = null;

function hasAllCoreTables(row) {
  return Boolean(row?.users_tbl && row?.activity_tbl && row?.has_ai_key_col);
}

function buildPoolConfig(connectionString) {
  const isLocalhost =
    /(?:localhost|127\.0\.0\.1)/i.test(connectionString) ||
    /sslmode=disable/i.test(connectionString);
  const hasSslModeParam = /[?&]sslmode=/i.test(connectionString);

  const config = {
    connectionString,
    max: 5,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 10000,
    allowExitOnIdle: true
  };

  if (isLocalhost) {
    config.ssl = false;
  } else if (!hasSslModeParam) {
    config.ssl = { rejectUnauthorized: true };
  }
  return config;
}

export async function ensureSchemaReady(db = getPool(), { bypassCache = false } = {}) {
  if (!bypassCache && schemaReadyPromise) return schemaReadyPromise;

  const initPromise = (async () => {
    const check = await db.query(TABLE_CHECK_SQL);
    if (hasAllCoreTables(check.rows?.[0])) return;

    const client = await db.connect();
    let inTx = false;
    try {
      await client.query('BEGIN');
      inTx = true;
      await client.query('SELECT pg_advisory_xact_lock(948271)');

      const recheck = await client.query(TABLE_CHECK_SQL);
      if (!hasAllCoreTables(recheck.rows?.[0])) {
        for (const extSql of OPTIONAL_EXTENSION_STATEMENTS) {
          await client.query('SAVEPOINT sp_optional_ext');
          try {
            await client.query(extSql);
            await client.query('RELEASE SAVEPOINT sp_optional_ext');
          } catch {
            await client.query('ROLLBACK TO SAVEPOINT sp_optional_ext').catch(() => {});
          }
        }
        for (const stmt of SCHEMA_STATEMENTS) {
          await client.query(stmt);
        }
      }

      await client.query('COMMIT');
      inTx = false;
    } catch (err) {
      if (inTx) {
        await client.query('ROLLBACK').catch(() => {});
      }
      if (!err?.statusCode && !DB_CONNECTION_ERROR_CODES.has(err?.code)) {
        const wrapped = new Error(`Database schema initialization failed (${err?.code || 'SQL_ERROR'}).`);
        wrapped.statusCode = 503;
        wrapped.code = 'DB_SCHEMA_INIT_ERROR';
        wrapped.pgCode = err?.code;
        wrapped.pgMessage = err?.message ? String(err.message).slice(0, 160) : undefined;
        wrapped.cause = err;
        throw wrapped;
      }
      throw err;
    } finally {
      client.release();
    }
  })().catch((err) => {
    if (!bypassCache) {
      schemaReadyPromise = null;
    }
    throw err;
  });

  if (!bypassCache) {
    schemaReadyPromise = initPromise;
  }
  return initPromise;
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
  pool = new Pool(buildPoolConfig(connectionString));
  pool.on('error', (err) => {
    console.error('[SCAN PRO DB Pool Error]', err?.code || '', err?.message || err);
  });
  return pool;
}

export async function query(text, params = []) {
  const db = getPool();
  try {
    return await db.query(text, params);
  } catch (err) {
    if (err?.code === '42P01') {
      schemaReadyPromise = null;
    }
    throw err;
  }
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
    `INSERT INTO scanpro.users AS u (firebase_uid, email, full_name, photo_url, auth_provider, last_login_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (firebase_uid)
     DO UPDATE SET
       email = COALESCE(NULLIF($2, ''), u.email),
       full_name = CASE
         WHEN COALESCE(NULLIF($6, ''), '') <> '' THEN $6
         WHEN u.full_name = '' THEN $3
         ELSE u.full_name
       END,
       photo_url = COALESCE($4, u.photo_url),
       auth_provider = COALESCE(NULLIF($5, ''), u.auth_provider),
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
