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

import authHandler from '../api/auth.js';
import documentsHandler from '../api/documents.js';
import foldersHandler from '../api/folders.js';
import uploadHandler from '../api/upload.js';
import remindersHandler from '../api/reminders.js';
import analyticsHandler from '../api/analytics.js';
import aiHandler from '../api/ai.js';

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

  const res500 = createMockRes();
  handleApiError(res500, new Error('secret stack details'));
  assert.equal(res500.statusCode, 500);
  assert.equal(res500.getJson().message, 'Internal server error');
});
