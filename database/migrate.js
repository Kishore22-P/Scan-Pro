/**
 * SCAN PRO — PostgreSQL Schema Migration Runner
 * Applies database/schema.sql to Neon PostgreSQL using DATABASE_URL from .env.
 */

import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import pg from 'pg';

// Prefer IPv4 first on Windows/local networks where IPv6 routes time out
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const ROOT = process.cwd();
for (const envFile of ['.env', '.env.local']) {
  const envPath = path.join(ROOT, envFile);
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  }
}

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!connectionString) {
  console.error('ERROR: DATABASE_URL (or POSTGRES_URL) is not set. Create .env or run "vercel env pull .env.local" first.');
  process.exit(1);
}

const schemaSql = fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8');

const client = new pg.Client({
  connectionString,
  ssl: connectionString.includes('localhost') ? false : { rejectUnauthorized: true }
});

try {
  console.log('Connecting to PostgreSQL...');
  await client.connect();
  console.log('Applying database/schema.sql...');
  await client.query(schemaSql);
  const res = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'scanpro' ORDER BY tablename;`
  );
  console.log('Migration complete! Tables in scanpro schema:');
  res.rows.forEach((r) => console.log(' -', r.tablename));
} catch (err) {
  console.error('Migration failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
