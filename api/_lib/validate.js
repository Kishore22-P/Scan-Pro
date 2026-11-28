/**
 * Input validation, sanitization, and magic-byte file verification utilities.
 */

export const ALLOWED_CATEGORIES = [
  'Personal',
  'Education',
  'Banking',
  'Government',
  'Medical',
  'Certificates',
  'Bills and Receipts',
  'Office',
  'Other'
];

export const ALLOWED_MIME_TO_EXT = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png'
};

export const ALLOWED_FILE_TYPES = ['pdf', 'jpg', 'jpeg', 'png'];

export const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_DIRECT_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB safe Vercel payload ceiling

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

export function sanitizeString(value, maxLength = 255) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLength);
}

export function validateCategory(category) {
  if (!category) return 'Other';
  const clean = sanitizeString(category, 60);
  const match = ALLOWED_CATEGORIES.find((c) => c.toLowerCase() === clean.toLowerCase());
  return match || 'Other';
}

/**
 * Verify file magic bytes match claimed type (prevents spoofed MIME uploads).
 */
export function detectFileTypeFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return null;
  }

  // PDF: %PDF-
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return { fileType: 'pdf', mimeType: 'application/pdf' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { fileType: 'png', mimeType: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { fileType: 'jpg', mimeType: 'image/jpeg' };
  }

  return null;
}

export function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of tags) {
    const clean = sanitizeString(String(raw), 40).replace(/^#/, '');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
    if (out.length >= 20) break;
  }
  return out;
}

export function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
}

const CONNECTION_ERROR_CODES = new Set([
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

export function handleApiError(res, err) {
  let status = err?.statusCode || 500;
  let code = err?.code || 'API_ERROR';
  let message = err?.message || 'Request failed';

  if (err?.code === '42P01') {
    status = 503;
    code = 'DB_SCHEMA_MISSING';
    message = 'Database tables are missing. Run database/schema.sql in your Neon PostgreSQL database.';
  } else if (err?.code === 'ENOENT' || err?.code === 'DB_SCHEMA_INIT_ERROR') {
    status = 503;
    code = 'DB_SCHEMA_INIT_ERROR';
    const pgReason = err?.pgMessage ? `: ${String(err.pgMessage).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')}` : '';
    message = `Database schema initialization failed${err?.pgCode ? ` (${err.pgCode}${pgReason})` : ''}. Verify database permissions or run database/schema.sql.`;
  } else if (CONNECTION_ERROR_CODES.has(err?.code)) {
    status = 503;
    code = 'DB_CONNECTION_ERROR';
    message = `Could not connect to PostgreSQL (${err.code}). Verify DATABASE_URL and SSL configuration in your environment variables.`;
  }

  if (status >= 500) {
    console.error('[SCAN PRO API ERROR]', {
      status,
      code,
      errCode: err?.code,
      pgCode: err?.pgCode,
      name: err?.name,
      message: err?.message
    });
    if (err?.cause) {
      console.error('[SCAN PRO API ERROR CAUSE]', err.cause);
    } else if (err?.stack) {
      console.error(err.stack);
    }
  }

  // Expose actionable 503 setup messages, while masking unexpected 500 internal errors
  const safeMessage =
    status === 500 ? 'Internal server error' : message;

  sendJson(res, status, {
    error: code,
    message: safeMessage
  });
}
