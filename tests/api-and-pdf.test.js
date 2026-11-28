import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, degrees } from 'pdf-lib';
import { jsPDF } from 'jspdf';

import {
  detectFileTypeFromBuffer,
  handleApiError,
  isValidUuid,
  normalizeTags,
  sanitizeString,
  validateCategory
} from '../api/_lib/validate.js';
import { extractBearerToken } from '../api/_lib/auth.js';
import { ensureSchemaReady } from '../api/_lib/db.js';
import { SCHEMA_STATEMENTS } from '../api/_lib/schema-sql.js';
import { getActiveStorageProvider } from '../api/_lib/storage.js';

import authHandler from '../api/auth.js';
import documentsHandler from '../api/documents.js';
import foldersHandler from '../api/folders.js';
import uploadHandler from '../api/upload.js';
import remindersHandler from '../api/reminders.js';
import analyticsHandler from '../api/analytics.js';
import aiHandler, {
  decryptUserApiKey,
  encryptUserApiKey,
  normalizeGeminiApiKey,
  parseGeminiSdkError,
  resolveServerGeminiKey
} from '../api/ai.js';

function createMockRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 200,
    headers,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      body = chunk ? String(chunk) : '';
    },
    getJson() {
      return JSON.parse(body || '{}');
    }
  };
}

test('detectFileTypeFromBuffer validates PDF, JPEG, PNG magic bytes and rejects invalid data', () => {
  const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj', 'ascii');
  assert.deepEqual(detectFileTypeFromBuffer(pdfBuf), {
    fileType: 'pdf',
    mimeType: 'application/pdf'
  });

  const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.deepEqual(detectFileTypeFromBuffer(jpgBuf), {
    fileType: 'jpg',
    mimeType: 'image/jpeg'
  });

  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual(detectFileTypeFromBuffer(pngBuf), {
    fileType: 'png',
    mimeType: 'image/png'
  });

  const htmlSpoof = Buffer.from('<html><script>alert(1)</script></html>');
  assert.equal(detectFileTypeFromBuffer(htmlSpoof), null);
});

test('validation helpers sanitize strings, UUIDs, categories, and tags', () => {
  assert.equal(isValidUuid('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(sanitizeString('  Hello\x00World  '), 'HelloWorld');
  assert.equal(validateCategory('banking'), 'Banking');
  assert.equal(validateCategory('UnknownCat'), 'Other');
  assert.deepEqual(normalizeTags(['#Tax', 'tax', '2026', '']), ['Tax', '2026']);
});

test('extractBearerToken rejects missing or malformed authorization headers', () => {
  assert.throws(() => extractBearerToken({ headers: {} }), { statusCode: 401 });
  assert.throws(
    () => extractBearerToken({ headers: { authorization: 'Basic abc' } }),
    { statusCode: 401 }
  );
  assert.equal(
    extractBearerToken({ headers: { authorization: 'Bearer tok123' } }),
    'tok123'
  );
});

test('all protected API endpoints enforce authentication and return 401 without token', async () => {
  const handlers = [
    authHandler,
    documentsHandler,
    foldersHandler,
    uploadHandler,
    remindersHandler,
    analyticsHandler,
    aiHandler
  ];

  for (const fn of handlers) {
    const req = { method: 'GET', headers: {}, query: {} };
    const res = createMockRes();
    await fn(req, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.getJson().error, 'UNAUTHORIZED');
  }
});

test('pdf-lib merge, split, rotate and jsPDF encryption produce valid PDFs', async () => {
  const d1 = await PDFDocument.create();
  d1.addPage([200, 300]);
  const d2 = await PDFDocument.create();
  d2.addPage([200, 300]);
  d2.addPage([200, 300]);

  const merged = await PDFDocument.create();
  for (const src of [d1, d2]) {
    const copied = await merged.copyPages(src, src.getPageIndices());
    copied.forEach((p) => merged.addPage(p));
  }
  assert.equal(merged.getPageCount(), 3);

  merged.getPage(0).setRotation(degrees(90));
  assert.equal(merged.getPage(0).getRotation().angle, 90);

  const encDoc = new jsPDF({
    encryption: {
      userPassword: 'secret',
      ownerPassword: 'secret',
      userPermissions: ['print']
    }
  });
  encDoc.text('Confidential', 10, 10);
  const encBuf = Buffer.from(encDoc.output('arraybuffer'));
  assert.equal(encBuf.toString('latin1').includes('/Encrypt'), true);
});

test('handleApiError surfaces 503 setup errors and masks unexpected 500 errors', () => {
  const res503 = createMockRes();
  const err503 = new Error('Database connection string (DATABASE_URL) is not configured.');
  err503.statusCode = 503;
  err503.code = 'DB_NOT_CONFIGURED';
  handleApiError(res503, err503);
  assert.equal(res503.statusCode, 503);
  assert.equal(res503.getJson().error, 'DB_NOT_CONFIGURED');
  assert.match(res503.getJson().message, /DATABASE_URL/);

  const resSchema = createMockRes();
  handleApiError(resSchema, { code: '42P01', message: 'relation "users" does not exist' });
  assert.equal(resSchema.statusCode, 503);
  assert.equal(resSchema.getJson().error, 'DB_SCHEMA_MISSING');

  const resTimeout = createMockRes();
  handleApiError(resTimeout, { code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' });
  assert.equal(resTimeout.statusCode, 503);
  assert.equal(resTimeout.getJson().error, 'DB_CONNECTION_ERROR');

  const resInit = createMockRes();
  handleApiError(resInit, {
    code: 'DB_SCHEMA_INIT_ERROR',
    pgCode: '42703',
    pgMessage: 'column "firebase_uid" does not exist postgres://user:secret@host/db',
    message: 'Database schema initialization failed (42703).'
  });
  assert.equal(resInit.statusCode, 503);
  assert.equal(resInit.getJson().error, 'DB_SCHEMA_INIT_ERROR');
  assert.match(resInit.getJson().message, /42703/);
  assert.equal(resInit.getJson().message.includes('secret@host'), false);

  const res500 = createMockRes();
  handleApiError(res500, new Error('secret stack details'));
  assert.equal(res500.statusCode, 500);
  assert.equal(res500.getJson().message, 'Internal server error');
});

test('bundled schema SQL covers all core tables in scanpro schema and ensureSchemaReady tolerates extension failure', async () => {
  const combined = SCHEMA_STATEMENTS.join('\n');
  assert.match(combined, /CREATE SCHEMA IF NOT EXISTS scanpro/);
  for (const tbl of [
    'users',
    'folders',
    'documents',
    'document_pages',
    'favourites',
    'document_tags',
    'reminders',
    'scan_history',
    'document_activity'
  ]) {
    assert.match(combined, new RegExp(`CREATE TABLE IF NOT EXISTS scanpro\\.${tbl}\\b`));
  }

  const executed = [];
  let released = false;
  const mockDb = {
    async query(sql) {
      executed.push(sql);
      return { rows: [{ users_tbl: null, activity_tbl: null }] };
    },
    async connect() {
      return {
        async query(sql) {
          executed.push(sql);
          if (sql.includes('CREATE EXTENSION')) {
            const err = new Error('permission denied to create extension');
            err.code = '42501';
            throw err;
          }
          if (sql.includes('to_regclass')) {
            return { rows: [{ users_tbl: null, activity_tbl: null }] };
          }
          return { rows: [] };
        },
        release() {
          released = true;
        }
      };
    }
  };

  await ensureSchemaReady(mockDb, { bypassCache: true });
  assert.equal(released, true);
  assert.equal(executed.some((s) => s.includes('pg_advisory_xact_lock')), true);
  assert.equal(executed.some((s) => s.includes('ROLLBACK TO SAVEPOINT sp_optional_ext')), true);
  assert.equal(executed.includes('COMMIT'), true);
});

test('getActiveStorageProvider detects BLOB_STORE_ID, custom Blob tokens, and legacy tokens', () => {
  const saved = {
    BLOB_STORE_ID: process.env.BLOB_STORE_ID,
    BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
    SCANPRO_READ_WRITE_TOKEN: process.env.SCANPRO_READ_WRITE_TOKEN,
    FIREBASE_SERVICE_ACCOUNT: process.env.FIREBASE_SERVICE_ACCOUNT,
    VERCEL: process.env.VERCEL
  };

  try {
    delete process.env.BLOB_STORE_ID;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.SCANPRO_READ_WRITE_TOKEN;
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    process.env.VERCEL = '1';

    assert.equal(getActiveStorageProvider(), null);

    process.env.BLOB_STORE_ID = 'store_abc123';
    assert.equal(getActiveStorageProvider(), 'vercel-blob');

    delete process.env.BLOB_STORE_ID;
    process.env.SCANPRO_READ_WRITE_TOKEN = 'vercel_blob_rw_abc_123';
    assert.equal(getActiveStorageProvider(), 'vercel-blob');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('resolveServerGeminiKey checks primary and alias env vars cleanly', () => {
  const keys = [
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'GOOGLE_GENERATIVE_AI_API_KEY',
    'GOOGLE_GEMINI_API_KEY',
    'GEMINI_KEY',
    'NEXT_PUBLIC_GEMINI_API_KEY',
    'VITE_GEMINI_API_KEY'
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  try {
    for (const k of keys) delete process.env[k];
    assert.equal(resolveServerGeminiKey(), '');

    process.env.GOOGLE_API_KEY = '  test-key-123  ';
    assert.equal(resolveServerGeminiKey(), 'test-key-123');

    process.env.GEMINI_API_KEY = 'primary-key-456';
    assert.equal(resolveServerGeminiKey(), 'primary-key-456');

    assert.equal(
      normalizeGeminiApiKey('GEMINI_API_KEY="AIzaSyAbcDef1234567890_xyz"'),
      'AIzaSyAbcDef1234567890_xyz'
    );
    assert.equal(
      normalizeGeminiApiKey('  "AIzaSyAbcDef1234567890_xyz"  '),
      'AIzaSyAbcDef1234567890_xyz'
    );

    const parsed = parseGeminiSdkError(
      new Error(
        'got status: 404 Not Found. {"error":{"code":404,"message":"models/gemini-2.5-flash is not found","status":"NOT_FOUND"}}'
      )
    );
    assert.equal(parsed.status, 404);
    assert.equal(parsed.googleStatus, 'NOT_FOUND');
    assert.match(parsed.googleMessage, /not found/);

    const sampleKey = 'AIzaSyTestRoundTripKey_1234567890';
    const encrypted = encryptUserApiKey(sampleKey);
    assert.equal(encrypted.startsWith('v1:'), true);
    assert.equal(encrypted.includes(sampleKey), false);
    assert.equal(decryptUserApiKey(encrypted), sampleKey);
    assert.equal(decryptUserApiKey(`${encrypted}tamper`), '');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
