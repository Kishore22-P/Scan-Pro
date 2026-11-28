/**
 * /api/ai — Server-side Gemini AI Document Intelligence proxy
 * Supports: analyze (categorize, smart naming, summary, expiry detection, tags) and Q&A.
 */

import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { verifyFirebaseToken } from './_lib/auth.js';
import { ensureUserRecord, query } from './_lib/db.js';
import {
  ALLOWED_CATEGORIES,
  handleApiError,
  isValidUuid,
  readJsonBody,
  sanitizeString,
  sendJson,
  validateCategory
} from './_lib/validate.js';

const AI_DISCLAIMER = 'AI and OCR results may contain errors and should be verified against the original document.';

const GEMINI_KEY_ENV_CANDIDATES = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'GOOGLE_GEMINI_API_KEY',
  'GEMINI_KEY',
  'NEXT_PUBLIC_GEMINI_API_KEY',
  'VITE_GEMINI_API_KEY'
];

export function normalizeGeminiApiKey(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const embeddedMatch = trimmed.match(/AIza[A-Za-z0-9_\-]{20,120}/);
  if (embeddedMatch) {
    return embeddedMatch[0];
  }
  return trimmed
    .replace(/^export\s+/i, '')
    .replace(/^[A-Z0-9_]*KEY\s*=\s*/i, '')
    .replace(/^['"`\s]+|['"`;,\s]+$/g, '')
    .trim();
}

export function resolveServerGeminiKey() {
  for (const envName of GEMINI_KEY_ENV_CANDIDATES) {
    const val = normalizeGeminiApiKey(process.env[envName] || '');
    if (val) {
      return val;
    }
  }
  return '';
}

function getUserSecretCipherKey() {
  const seed =
    process.env.AI_KEY_ENCRYPTION_SECRET ||
    process.env.BLOB_STORE_ID ||
    process.env.FIREBASE_PROJECT_ID ||
    'scanpro-2f346';
  return crypto.createHash('sha256').update(`scanpro:gemini-key:v1:${seed}`).digest();
}

export function encryptUserApiKey(plainKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getUserSecretCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptUserApiKey(payload) {
  if (typeof payload !== 'string' || !payload.startsWith('v1:')) return '';
  const parts = payload.split(':');
  if (parts.length !== 4) return '';
  try {
    const [, ivB64, tagB64, dataB64] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getUserSecretCipherKey(),
      Buffer.from(ivB64, 'base64')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

async function getSavedUserGeminiKey(firebaseUid) {
  const res = await query(
    `SELECT gemini_api_key_enc
     FROM scanpro.users
     WHERE firebase_uid = $1 AND deleted_at IS NULL`,
    [firebaseUid]
  );
  const enc = res.rows?.[0]?.gemini_api_key_enc;
  return enc ? normalizeGeminiApiKey(decryptUserApiKey(enc)) : '';
}

async function saveUserGeminiKey(firebaseUid, plainKey) {
  const encrypted = encryptUserApiKey(plainKey);
  await query(
    `UPDATE scanpro.users
     SET gemini_api_key_enc = $1
     WHERE firebase_uid = $2 AND deleted_at IS NULL`,
    [encrypted, firebaseUid]
  );
}

async function verifyGeminiApiKeyRemote(apiKey) {
  try {
    const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      headers: { 'x-goog-api-key': apiKey }
    });
    if (resp.ok) return;
    let bodyText = '';
    try {
      bodyText = await resp.text();
    } catch {
      // Ignore body read error
    }
    const parsed = parseGeminiSdkError({ status: resp.status, message: bodyText });
    if (
      resp.status === 400 ||
      resp.status === 401 ||
      resp.status === 403 ||
      /API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|UNAUTHENTICATED/i.test(
        `${parsed.googleStatus} ${parsed.googleMessage}`
      )
    ) {
      throw classifyGeminiFailure({
        status: resp.status === 400 ? 401 : resp.status,
        googleStatus: parsed.googleStatus,
        googleMessage: parsed.googleMessage || 'API key rejected by Google AI.'
      });
    }
  } catch (err) {
    if (err?.statusCode) throw err;
    // Allow saving on transient network glitches during validation
  }
}

function validateAndNormalizeCandidateKey(raw) {
  const candidate = normalizeGeminiApiKey(raw);
  if (!/^[\x21-\x7E]{20,240}$/.test(candidate)) {
    const err = new Error('Provided Gemini API key format is invalid. Paste only your Gemini API key (starts with AIza...).');
    err.statusCode = 400;
    err.code = 'INVALID_API_KEY';
    throw err;
  }
  return candidate;
}

async function getGeminiClient(req, firebaseUid) {
  const serverKey = resolveServerGeminiKey();
  if (serverKey) {
    return { ai: new GoogleGenAI({ apiKey: serverKey }), apiKey: serverKey, shouldPersist: false };
  }

  const storedUserKey = await getSavedUserGeminiKey(firebaseUid);
  if (storedUserKey) {
    return { ai: new GoogleGenAI({ apiKey: storedUserKey }), apiKey: storedUserKey, shouldPersist: false };
  }

  const headerKey = req?.headers?.['x-gemini-api-key'] || req?.headers?.['X-Gemini-Api-Key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    const candidate = validateAndNormalizeCandidateKey(headerKey);
    return { ai: new GoogleGenAI({ apiKey: candidate }), apiKey: candidate, shouldPersist: true };
  }

  const err = new Error(
    'Gemini API key is not configured yet. Paste your Gemini API key once in AI Assistant to enable all future AI analyses.'
  );
  err.statusCode = 503;
  err.code = 'AI_NOT_CONFIGURED';
  throw err;
}

const FALLBACK_GEMINI_MODELS = [
  'gemini-flash-latest',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.0-flash'
];

export function parseGeminiSdkError(err) {
  let status = Number(err?.status || err?.statusCode) || 0;
  let googleStatus = '';
  let googleMessage = String(err?.message || '');

  const statusMatch = googleMessage.match(/got status:\s*(\d{3})\b/i);
  if (!status && statusMatch) {
    status = Number(statusMatch[1]);
  }

  const jsonStart = googleMessage.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(googleMessage.slice(jsonStart));
      const errObj = parsed?.error || parsed;
      if (!status && typeof errObj?.code === 'number') status = errObj.code;
      if (typeof errObj?.status === 'string') googleStatus = errObj.status;
      if (typeof errObj?.message === 'string') googleMessage = errObj.message;
    } catch {
      // Keep raw message when JSON is partial
    }
  }

  const safeMessage = googleMessage.replace(/AIza[A-Za-z0-9_\-]{10,}/g, '[redacted-key]').slice(0, 220);
  return { status, googleStatus, googleMessage: safeMessage };
}

async function discoverLiveGeminiModels(apiKey) {
  try {
    const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=50', {
      headers: { 'x-goog-api-key': apiKey }
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const candidates = models
      .filter((m) => {
        const methods = m?.supportedGenerationMethods || [];
        const name = String(m?.name || '');
        return (
          methods.includes('generateContent') &&
          name.includes('gemini') &&
          !/embedding|imagen|veo|tts|audio|robotics|aqa/i.test(name)
        );
      })
      .map((m) => String(m.name).replace(/^models\//, ''));

    // Prefer flash / flash-latest models first
    candidates.sort((a, b) => {
      const score = (id) =>
        (id === 'gemini-flash-latest' ? 100 : 0) +
        (id.includes('flash') ? 50 : 0) -
        (id.includes('lite') ? 5 : 0) -
        (id.includes('pro') ? 10 : 0);
      return score(b) - score(a);
    });
    return candidates.slice(0, 5);
  } catch {
    return [];
  }
}

function classifyGeminiFailure(parsed) {
  const { status, googleStatus, googleMessage } = parsed;
  const combined = `${googleStatus} ${googleMessage}`;

  if (status === 429 || /quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(combined)) {
    const wrapped = new Error(`Gemini API quota/rate limit reached: ${googleMessage || 'Please try again shortly.'}`);
    wrapped.statusCode = 429;
    wrapped.code = 'AI_QUOTA_EXCEEDED';
    return wrapped;
  }

  if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|UNAUTHENTICATED/i.test(combined)
  ) {
    const wrapped = new Error(`Invalid or unauthorized Gemini API key${googleMessage ? `: ${googleMessage}` : '.'}`);
    wrapped.statusCode = 503;
    wrapped.code = 'AI_AUTH_ERROR';
    return wrapped;
  }

  const wrapped = new Error(
    `Gemini AI request failed${status ? ` (${status})` : ''}${googleMessage ? `: ${googleMessage}` : '. Please try again.'}`
  );
  wrapped.statusCode = 503;
  wrapped.code = 'AI_UNAVAILABLE';
  return wrapped;
}

async function generateGeminiContent(ai, apiKey, { preferredModel, contents, config }) {
  const tried = new Set();
  const queue = [preferredModel, ...FALLBACK_GEMINI_MODELS].filter(Boolean);
  let discoveredOnce = false;
  let lastParsed = null;

  while (queue.length > 0) {
    const modelId = queue.shift();
    if (!modelId || tried.has(modelId)) continue;
    tried.add(modelId);

    try {
      return await ai.models.generateContent({ model: modelId, contents, config });
    } catch (err) {
      const parsed = parseGeminiSdkError(err);
      lastParsed = parsed;

      const isAuthFailure =
        parsed.status === 401 ||
        parsed.status === 403 ||
        /API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|UNAUTHENTICATED/i.test(
          `${parsed.googleStatus} ${parsed.googleMessage}`
        );
      if (isAuthFailure) {
        throw classifyGeminiFailure(parsed);
      }

      const isModelMiss =
        parsed.status === 404 ||
        parsed.googleStatus === 'NOT_FOUND' ||
        /not found|not supported for generateContent|deprecated/i.test(parsed.googleMessage);
      const isTransientModelError = parsed.status === 503 || parsed.status === 429;

      if ((isModelMiss || isTransientModelError) && !discoveredOnce) {
        discoveredOnce = true;
        const liveModels = await discoverLiveGeminiModels(apiKey);
        if (liveModels.length > 0) {
          queue.unshift(...liveModels.filter((m) => !tried.has(m)));
        }
      }

      if (isModelMiss || isTransientModelError) {
        continue;
      }

      throw classifyGeminiFailure(parsed);
    }
  }

  throw classifyGeminiFailure(lastParsed || { status: 503, googleStatus: '', googleMessage: 'No supported Gemini model responded.' });
}

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);

    if (req.method === 'GET') {
      const serverConfigured = Boolean(resolveServerGeminiKey());
      let userKeyConfigured = false;
      let keyHint = null;
      if (!serverConfigured) {
        await ensureUserRecord(authUser);
        const saved = await getSavedUserGeminiKey(authUser.uid);
        userKeyConfigured = Boolean(saved);
        keyHint = saved ? `••••${saved.slice(-4)}` : null;
      }
      return sendJson(res, 200, {
        configured: serverConfigured || userKeyConfigured,
        serverConfigured,
        userKeyConfigured,
        keyHint,
        disclaimer: AI_DISCLAIMER
      });
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
    }

    const user = await ensureUserRecord(authUser);
    const body = await readJsonBody(req);
    const action = sanitizeString(body.action || 'analyze', 30);

    if (action === 'saveKey') {
      const rawKey =
        typeof body.apiKey === 'string' && body.apiKey.trim()
          ? body.apiKey
          : req?.headers?.['x-gemini-api-key'] || req?.headers?.['X-Gemini-Api-Key'] || '';
      const candidate = validateAndNormalizeCandidateKey(rawKey);
      await verifyGeminiApiKeyRemote(candidate);
      await saveUserGeminiKey(authUser.uid, candidate);
      return sendJson(res, 200, {
        saved: true,
        configured: true,
        userKeyConfigured: true,
        keyHint: `••••${candidate.slice(-4)}`
      });
    }

    if (action === 'clearKey') {
      await query(
        `UPDATE scanpro.users
         SET gemini_api_key_enc = NULL
         WHERE firebase_uid = $1 AND deleted_at IS NULL`,
        [authUser.uid]
      );
      const serverConfigured = Boolean(resolveServerGeminiKey());
      return sendJson(res, 200, {
        cleared: true,
        configured: serverConfigured,
        serverConfigured,
        userKeyConfigured: false
      });
    }

    const { ai, apiKey, shouldPersist } = await getGeminiClient(req, authUser.uid);
    const preferredModel = process.env.GEMINI_MODEL || 'gemini-flash-latest';

    if (action === 'analyze') {
      let doc = null;
      let textContent = typeof body.text === 'string' ? body.text.trim().slice(0, 30000) : '';
      let docTitle = sanitizeString(body.title || '', 180);

      if (body.documentId) {
        if (!isValidUuid(body.documentId)) {
          return sendJson(res, 400, { error: 'INVALID_ID', message: 'Invalid document id' });
        }
        const docRes = await query(
          `SELECT id, title, original_filename, category, extracted_text
           FROM scanpro.documents
           WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
          [body.documentId, authUser.uid]
        );
        if (docRes.rowCount === 0) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document not found' });
        }
        doc = docRes.rows[0];
        if (!textContent) {
          textContent = (doc.extracted_text || '').slice(0, 30000);
        }
        if (!docTitle) docTitle = doc.title;
      }

      if (!textContent && !docTitle) {
        return sendJson(res, 400, {
          error: 'EMPTY_CONTENT',
          message: 'Document has no extracted text yet. Run OCR first or provide text.'
        });
      }

      const prompt = `Analyze the following digital document for SCAN PRO.
Allowed categories (choose the single best match): ${ALLOWED_CATEGORIES.join(', ')}.

Document Title/Filename: ${docTitle || 'Untitled'}
Extracted OCR Text:
"""
${textContent || '(No OCR text extracted; infer carefully from title only)'}
"""

Return ONLY valid JSON with these exact keys:
{
  "suggestedCategory": "<one of the allowed categories>",
  "suggestedName": "<concise meaningful filename without extension, max 80 chars>",
  "summary": "<2-4 sentence clear summary>",
  "highlights": ["<key point 1>", "<key point 2>"],
  "detectedExpiryDate": "<YYYY-MM-DD if a clear expiration/due/validity end date exists, otherwise null>",
  "expiryReason": "<short note explaining the expiry date if found, else null>",
  "suggestedTags": ["<tag1>", "<tag2>", "<tag3>"]
}`;

      const response = await generateGeminiContent(ai, apiKey, {
        preferredModel,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.2
        }
      });

      if (shouldPersist) {
        saveUserGeminiKey(authUser.uid, apiKey).catch(() => {});
      }

      let parsed;
      try {
        const cleanedJson = String(response.text || '{}')
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        parsed = JSON.parse(cleanedJson || '{}');
      } catch {
        parsed = {
          suggestedCategory: 'Other',
          suggestedName: docTitle || 'Scanned Document',
          summary: response.text || 'Unable to parse structured summary.',
          highlights: [],
          detectedExpiryDate: null,
          expiryReason: null,
          suggestedTags: []
        };
      }

      const cleanCategory = validateCategory(parsed.suggestedCategory);
      const cleanName = sanitizeString(parsed.suggestedName || docTitle || 'Document', 120);
      const cleanSummary = sanitizeString(parsed.summary || '', 2000);
      const highlights = Array.isArray(parsed.highlights)
        ? parsed.highlights.map((h) => sanitizeString(String(h), 240)).filter(Boolean).slice(0, 6)
        : [];
      const expiryDate =
        typeof parsed.detectedExpiryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.detectedExpiryDate)
          ? parsed.detectedExpiryDate
          : null;
      const suggestedTags = Array.isArray(parsed.suggestedTags)
        ? parsed.suggestedTags.map((t) => sanitizeString(String(t), 30)).filter(Boolean).slice(0, 6)
        : [];

      const fullSummary = highlights.length
        ? `${cleanSummary}\n\nKey Highlights:\n• ${highlights.join('\n• ')}`
        : cleanSummary;

      if (doc) {
        await query(
          `UPDATE scanpro.documents
           SET ai_summary = $1,
               ai_suggested_name = $2,
               ai_suggested_category = $3,
               detected_expiry_date = COALESCE($4::date, detected_expiry_date)
           WHERE id = $5 AND firebase_uid = $6`,
          [fullSummary, cleanName, cleanCategory, expiryDate, doc.id, authUser.uid]
        );
        await query(
          `INSERT INTO scanpro.document_activity (user_id, firebase_uid, document_id, action, details)
           VALUES ($1, $2, $3, 'ai_analyze', $4::jsonb)`,
          [user.id, authUser.uid, doc.id, JSON.stringify({ suggestedCategory: cleanCategory, expiryDate })]
        ).catch(() => {});
      }

      return sendJson(res, 200, {
        analysis: {
          suggestedCategory: cleanCategory,
          suggestedName: cleanName,
          summary: cleanSummary,
          highlights,
          detectedExpiryDate: expiryDate,
          expiryReason: sanitizeString(parsed.expiryReason || '', 200) || null,
          suggestedTags
        },
        disclaimer: AI_DISCLAIMER
      });
    }

    if (action === 'qna') {
      const question = sanitizeString(body.question || '', 1000);
      if (!question) {
        return sendJson(res, 400, { error: 'INVALID_QUESTION', message: 'Question is required' });
      }

      let contextDocs = [];
      if (body.documentId) {
        if (!isValidUuid(body.documentId)) {
          return sendJson(res, 400, { error: 'INVALID_ID', message: 'Invalid document id' });
        }
        const dRes = await query(
          `SELECT id, title, category, extracted_text, ai_summary, detected_expiry_date, created_at
           FROM scanpro.documents
           WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
          [body.documentId, authUser.uid]
        );
        if (dRes.rowCount === 0) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document not found' });
        }
        contextDocs = dRes.rows;
      } else {
        // Retrieve top matching or recent documents owned by user
        const dRes = await query(
          `SELECT id, title, category, extracted_text, ai_summary, detected_expiry_date, created_at
           FROM scanpro.documents
           WHERE firebase_uid = $1 AND deleted_at IS NULL
           ORDER BY
             CASE WHEN extracted_text ILIKE $2 OR title ILIKE $2 THEN 0 ELSE 1 END,
             created_at DESC
           LIMIT 5`,
          [authUser.uid, `%${question.split(/\s+/)[0] || ''}%`]
        );
        contextDocs = dRes.rows;
      }

      if (contextDocs.length === 0) {
        return sendJson(res, 200, {
          answer: 'You do not have any documents uploaded yet. Upload or scan a document first to ask questions about it.',
          sources: [],
          disclaimer: AI_DISCLAIMER
        });
      }

      const contextBlock = contextDocs
        .map(
          (d, i) =>
            `[Doc ${i + 1}] Title: ${d.title} | Category: ${d.category} | Expiry: ${d.detected_expiry_date || 'N/A'}\nText: ${(d.extracted_text || d.ai_summary || '(No text extracted)').slice(0, 6000)}`
        )
        .join('\n\n---\n\n');

      const prompt = `You are SCAN PRO AI Document Assistant. Answer the user's question accurately using ONLY the provided document excerpts. If the answer is not present in the documents, clearly state that it is not found in the extracted text. Cite document titles where helpful.

Documents:
${contextBlock}

User Question: ${question}`;

      const response = await generateGeminiContent(ai, apiKey, {
        preferredModel,
        contents: prompt,
        config: { temperature: 0.2 }
      });

      if (shouldPersist) {
        saveUserGeminiKey(authUser.uid, apiKey).catch(() => {});
      }

      return sendJson(res, 200, {
        answer: response.text || 'No response generated.',
        sources: contextDocs.map((d) => ({ id: d.id, title: d.title, category: d.category })),
        disclaimer: AI_DISCLAIMER
      });
    }

    return sendJson(res, 400, { error: 'UNSUPPORTED_ACTION', message: 'Unsupported AI action' });
  } catch (err) {
    return handleApiError(res, err);
  }
}
