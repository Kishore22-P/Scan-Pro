/**
 * /api/upload — Secure file upload & authenticated file retrieval
 * Stores binary objects in Cloud Object Storage and metadata in PostgreSQL.
 */

import crypto from 'node:crypto';
import { verifyFirebaseToken } from './_lib/auth.js';
import { ensureUserRecord, query, withTransaction } from './_lib/db.js';
import {
  deleteDocumentObject,
  downloadDocumentObject,
  uploadDocumentObject
} from './_lib/storage.js';
import {
  detectFileTypeFromBuffer,
  handleApiError,
  isValidUuid,
  MAX_FILE_SIZE_BYTES,
  normalizeTags,
  readJsonBody,
  sanitizeString,
  sendJson,
  validateCategory
} from './_lib/validate.js';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '6mb'
    }
  }
};

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);
    const user = await ensureUserRecord(authUser);

    if (req.method === 'GET') {
      const docId = req.query?.id;
      if (!isValidUuid(docId)) {
        return sendJson(res, 400, { error: 'INVALID_ID', message: 'Valid document id is required' });
      }

      const result = await query(
        `SELECT id, title, original_filename, file_type, mime_type, file_size,
                storage_provider, storage_key, storage_url
         FROM scanpro.documents
         WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
        [docId, authUser.uid]
      );

      if (result.rowCount === 0) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document not found' });
      }

      const doc = result.rows[0];
      const buffer = await downloadDocumentObject({
        storageProvider: doc.storage_provider,
        storageKey: doc.storage_key,
        storageUrl: doc.storage_url
      });

      const isDownload = req.query?.download === '1';
      const actionType = isDownload ? 'download' : 'view';

      // Track last opened & activity asynchronously (non-blocking if logging fails)
      query(
        `UPDATE scanpro.documents SET last_opened_at = NOW() WHERE id = $1 AND firebase_uid = $2`,
        [doc.id, authUser.uid]
      ).catch(() => {});
      query(
        `INSERT INTO scanpro.document_activity (user_id, firebase_uid, document_id, action, details)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [user.id, authUser.uid, doc.id, actionType, JSON.stringify({ title: doc.title })]
      ).catch(() => {});

      const safeFilename = `${sanitizeString(doc.title, 100) || 'document'}.${doc.file_type}`
        .replace(/["\\/\r\n]/g, '_');

      res.statusCode = 200;
      res.setHeader('Content-Type', doc.mime_type);
      res.setHeader(
        'Content-Disposition',
        `${isDownload ? 'attachment' : 'inline'}; filename="${safeFilename}"`
      );
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, no-store');
      res.end(buffer);
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req, 6 * 1024 * 1024);

      if (typeof body.fileBase64 !== 'string' || !body.fileBase64) {
        return sendJson(res, 400, { error: 'MISSING_FILE', message: 'File data is required' });
      }

      // Strip data URI prefix if present
      const base64Clean = body.fileBase64.replace(/^data:[^;]+;base64,/, '');
      const buffer = Buffer.from(base64Clean, 'base64');

      if (!buffer.length) {
        return sendJson(res, 400, { error: 'EMPTY_FILE', message: 'Uploaded file is empty' });
      }
      if (buffer.length > MAX_FILE_SIZE_BYTES) {
        return sendJson(res, 413, {
          error: 'FILE_TOO_LARGE',
          message: `File exceeds maximum allowed size (${MAX_FILE_SIZE_BYTES / (1024 * 1024)} MB)`
        });
      }

      const detected = detectFileTypeFromBuffer(buffer);
      if (!detected) {
        return sendJson(res, 415, {
          error: 'UNSUPPORTED_FILE_TYPE',
          message: 'Only valid PDF, JPG, JPEG, and PNG files are allowed'
        });
      }

      const folderId = body.folderId && isValidUuid(body.folderId) ? body.folderId : null;
      if (folderId) {
        const folderRes = await query(
          `SELECT id FROM scanpro.folders WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
          [folderId, authUser.uid]
        );
        if (folderRes.rowCount === 0) {
          return sendJson(res, 404, { error: 'FOLDER_NOT_FOUND', message: 'Target folder not found' });
        }
      }

      const replaceDocId =
        body.replaceDocumentId && isValidUuid(body.replaceDocumentId)
          ? body.replaceDocumentId
          : null;

      let existingForReplace = null;
      if (replaceDocId) {
        const existingRes = await query(
          `SELECT id, storage_provider, storage_key, storage_url
           FROM scanpro.documents
           WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
          [replaceDocId, authUser.uid]
        );
        if (existingRes.rowCount === 0) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document to update not found' });
        }
        existingForReplace = existingRes.rows[0];
      }

      const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');

      // Check for duplicate hashes owned by this user
      const dupRes = await query(
        `SELECT id, title, file_type, created_at
         FROM scanpro.documents
         WHERE firebase_uid = $1 AND file_hash = $2 AND deleted_at IS NULL
           AND ($3::uuid IS NULL OR id <> $3::uuid)
         LIMIT 5`,
        [authUser.uid, fileHash, replaceDocId]
      );

      // Upload binary to Cloud Object Storage
      const stored = await uploadDocumentObject({
        firebaseUid: authUser.uid,
        buffer,
        extension: detected.fileType,
        mimeType: detected.mimeType
      });

      const title =
        sanitizeString(body.title, 180) ||
        sanitizeString(body.originalFilename, 180).replace(/\.[^.]+$/, '') ||
        `Scan_${new Date().toISOString().slice(0, 10)}`;
      const originalFilename =
        sanitizeString(body.originalFilename, 200) || `${title}.${detected.fileType}`;
      const category = validateCategory(body.category);
      const tags = normalizeTags(body.tags);
      const extractedText = typeof body.extractedText === 'string' ? body.extractedText.slice(0, 200000) : '';
      const thumbnailData =
        typeof body.thumbnailData === 'string' && body.thumbnailData.startsWith('data:image/')
          ? body.thumbnailData.slice(0, 150000)
          : null;
      const pageCount = Math.max(1, Math.min(500, parseInt(body.pageCount, 10) || (Array.isArray(body.pages) ? body.pages.length : 1) || 1));
      const isScanned = Boolean(body.isScanned);
      const isEncrypted = Boolean(body.isEncrypted);

      const savedDoc = await withTransaction(async (client) => {
        let docRow;

        if (existingForReplace) {
          const upd = await client.query(
            `UPDATE scanpro.documents
             SET title = $1,
                 original_filename = $2,
                 file_type = $3,
                 mime_type = $4,
                 file_size = $5,
                 page_count = $6,
                 storage_provider = $7,
                 storage_key = $8,
                 storage_url = $9,
                 thumbnail_data = COALESCE($10, thumbnail_data),
                 file_hash = $11,
                 is_encrypted = $12,
                 extracted_text = CASE WHEN $13 <> '' THEN $13 ELSE extracted_text END
             WHERE id = $14 AND firebase_uid = $15
             RETURNING id, folder_id, title, original_filename, file_type, mime_type, file_size,
                       page_count, file_hash, category, extracted_text, thumbnail_data,
                       is_encrypted, is_scanned, detected_expiry_date, created_at, updated_at`,
            [
              title,
              originalFilename,
              detected.fileType,
              detected.mimeType,
              buffer.length,
              pageCount,
              stored.storageProvider,
              stored.storageKey,
              stored.storageUrl,
              thumbnailData,
              fileHash,
              isEncrypted,
              extractedText,
              existingForReplace.id,
              authUser.uid
            ]
          );
          docRow = upd.rows[0];
          await client.query(`DELETE FROM scanpro.document_pages WHERE document_id = $1 AND firebase_uid = $2`, [
            docRow.id,
            authUser.uid
          ]);
        } else {
          const ins = await client.query(
            `INSERT INTO scanpro.documents (
               user_id, firebase_uid, folder_id, title, original_filename,
               file_type, mime_type, file_size, page_count,
               storage_provider, storage_key, storage_url, thumbnail_data,
               file_hash, category, extracted_text, is_encrypted, is_scanned
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
             RETURNING id, folder_id, title, original_filename, file_type, mime_type, file_size,
                       page_count, file_hash, category, extracted_text, thumbnail_data,
                       is_encrypted, is_scanned, detected_expiry_date, created_at, updated_at`,
            [
              user.id,
              authUser.uid,
              folderId,
              title,
              originalFilename,
              detected.fileType,
              detected.mimeType,
              buffer.length,
              pageCount,
              stored.storageProvider,
              stored.storageKey,
              stored.storageUrl,
              thumbnailData,
              fileHash,
              category,
              extractedText,
              isEncrypted,
              isScanned
            ]
          );
          docRow = ins.rows[0];
        }

        // Insert page metadata
        const pagesInput = Array.isArray(body.pages) && body.pages.length > 0
          ? body.pages.slice(0, 500)
          : [{ pageNumber: 1, rotationDegrees: 0, filterApplied: sanitizeString(body.filterUsed || 'original', 40), ocrText: extractedText }];

        for (let i = 0; i < pagesInput.length; i++) {
          const p = pagesInput[i] || {};
          const rot = [0, 90, 180, 270].includes(Number(p.rotationDegrees)) ? Number(p.rotationDegrees) : 0;
          await client.query(
            `INSERT INTO scanpro.document_pages (document_id, firebase_uid, page_number, rotation_degrees, filter_applied, ocr_text, width, height)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              docRow.id,
              authUser.uid,
              i + 1,
              rot,
              sanitizeString(p.filterApplied || 'original', 40) || 'original',
              typeof p.ocrText === 'string' ? p.ocrText.slice(0, 50000) : '',
              Number.isFinite(Number(p.width)) ? Math.round(Number(p.width)) : null,
              Number.isFinite(Number(p.height)) ? Math.round(Number(p.height)) : null
            ]
          );
        }

        // Insert tags
        for (const tag of tags) {
          await client.query(
            `INSERT INTO scanpro.document_tags (document_id, firebase_uid, tag)
             VALUES ($1, $2, $3)
             ON CONFLICT DO NOTHING`,
            [docRow.id, authUser.uid, tag]
          );
        }

        // Scan history log
        if (isScanned) {
          const source = ['camera', 'upload', 'offline-sync'].includes(body.source) ? body.source : 'camera';
          await client.query(
            `INSERT INTO scanpro.scan_history (user_id, firebase_uid, document_id, pages_scanned, filter_used, ocr_performed, output_format, source, device_info)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              user.id,
              authUser.uid,
              docRow.id,
              pageCount,
              sanitizeString(body.filterUsed || 'original', 40) || 'original',
              Boolean(body.ocrPerformed || extractedText.length > 0),
              detected.fileType === 'jpeg' ? 'jpg' : detected.fileType,
              source,
              sanitizeString(body.deviceInfo || '', 200) || null
            ]
          );
        }

        // Document activity log
        await client.query(
          `INSERT INTO scanpro.document_activity (user_id, firebase_uid, document_id, action, details)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [
            user.id,
            authUser.uid,
            docRow.id,
            existingForReplace ? 'pdf_edit' : isScanned ? 'scan' : 'upload',
            JSON.stringify({ fileType: detected.fileType, fileSize: buffer.length, pageCount })
          ]
        );

        return docRow;
      });

      // Clean up old blob if replacing
      if (existingForReplace) {
        await deleteDocumentObject({
          storageProvider: existingForReplace.storage_provider,
          storageKey: existingForReplace.storage_key,
          storageUrl: existingForReplace.storage_url
        });
      }

      return sendJson(res, existingForReplace ? 200 : 201, {
        document: { ...savedDoc, tags, is_favourite: false },
        duplicates: dupRes.rows
      });
    }

    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
}
