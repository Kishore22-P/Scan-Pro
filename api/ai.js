/**
 * /api/ai — Server-side Gemini AI Document Intelligence proxy
 * Supports: analyze (categorize, smart naming, summary, expiry detection, tags) and Q&A.
 */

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

function getGeminiClient(req) {
  let apiKey = resolveServerGeminiKey();

  if (!apiKey) {
    const headerKey = req?.headers?.['x-gemini-api-key'] || req?.headers?.['X-Gemini-Api-Key'];
    if (typeof headerKey === 'string' && headerKey.trim()) {
      const candidate = normalizeGeminiApiKey(headerKey);
      if (!/^[\x21-\x7E]{20,240}$/.test(candidate)) {
        const err = new Error('Provided Gemini API key format is invalid. Paste only your Gemini API key (starts with AIza...).');
        err.statusCode = 400;
        err.code = 'INVALID_API_KEY';
        throw err;
      }
      apiKey = candidate;
    }
  }

  if (!apiKey) {
    const err = new Error(
      'Gemini API key (GEMINI_API_KEY) is not configured on this deployment. Add GEMINI_API_KEY in Vercel Settings -> Environment Variables + Redeploy, or paste your personal key above.'
    );
    err.statusCode = 503;
    err.code = 'AI_NOT_CONFIGURED';
    throw err;
  }
  return new GoogleGenAI({ apiKey });
}

async function generateGeminiContent(ai, request) {
  try {
    return await ai.models.generateContent(request);
  } catch (err) {
    const status = err?.status || err?.statusCode;
    const msg = String(err?.message || '');
    if (status === 429 || /quota|rate.?limit|resource_exhausted/i.test(msg)) {
      const wrapped = new Error('Gemini API rate limit or quota exceeded. Please try again shortly.');
      wrapped.statusCode = 429;
      wrapped.code = 'AI_QUOTA_EXCEEDED';
      throw wrapped;
    }
    if (status === 400 || status === 401 || status === 403 || /api.?key|permission_denied|unauthenticated/i.test(msg)) {
      const wrapped = new Error('Invalid or unauthorized Gemini API key. Check your key in Vercel Environment Variables or AI Assistant settings.');
      wrapped.statusCode = 503;
      wrapped.code = 'AI_AUTH_ERROR';
      throw wrapped;
    }
    const wrapped = new Error('Gemini AI request failed temporarily. Please try again.');
    wrapped.statusCode = 503;
    wrapped.code = 'AI_UNAVAILABLE';
    wrapped.cause = err;
    throw wrapped;
  }
}

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);

    if (req.method === 'GET') {
      return sendJson(res, 200, {
        serverConfigured: Boolean(resolveServerGeminiKey()),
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

    const ai = getGeminiClient(req);
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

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

      const response = await generateGeminiContent(ai, {
        model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.2
        }
      });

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

      const response = await generateGeminiContent(ai, {
        model,
        contents: prompt,
        config: { temperature: 0.2 }
      });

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
