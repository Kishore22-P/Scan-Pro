/**
 * /api/documents — Document library, advanced search, metadata updates, copy, trash & restore
 */

import { verifyFirebaseToken } from './_lib/auth.js';
import { ensureUserRecord, query, withTransaction } from './_lib/db.js';
import {
  deleteDocumentObject,
  downloadDocumentObject,
  uploadDocumentObject
} from './_lib/storage.js';
import {
  handleApiError,
  isValidUuid,
  normalizeTags,
  readJsonBody,
  sanitizeString,
  sendJson,
  validateCategory
} from './_lib/validate.js';

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);
    const user = await ensureUserRecord(authUser);

    if (req.method === 'GET') {
      // Duplicate file detection groups
      if (req.query?.duplicates === '1') {
        const dupRes = await query(
          `SELECT d.id, d.title, d.original_filename, d.file_type, d.file_size,
                  d.file_hash, d.category, d.thumbnail_data, d.created_at,
                  f.name AS folder_name
           FROM scanpro.documents d
           LEFT JOIN scanpro.folders f ON f.id = d.folder_id
           WHERE d.firebase_uid = $1 AND d.deleted_at IS NULL
             AND d.file_hash IN (
               SELECT file_hash FROM scanpro.documents
               WHERE firebase_uid = $1 AND deleted_at IS NULL
               GROUP BY file_hash HAVING COUNT(*) > 1
             )
           ORDER BY d.file_hash, d.created_at ASC`,
          [authUser.uid]
        );
        return sendJson(res, 200, { duplicates: dupRes.rows });
      }

      // Single document detail
      if (req.query?.id) {
        const docId = req.query.id;
        if (!isValidUuid(docId)) {
          return sendJson(res, 400, { error: 'INVALID_ID', message: 'Invalid document id' });
        }

        const docRes = await query(
          `SELECT d.id, d.folder_id, d.title, d.original_filename, d.file_type, d.mime_type,
                  d.file_size, d.page_count, d.file_hash, d.category, d.extracted_text,
                  d.ai_summary, d.ai_suggested_name, d.ai_suggested_category,
                  d.detected_expiry_date, d.thumbnail_data, d.is_encrypted, d.is_scanned,
                  d.last_opened_at, d.created_at, d.updated_at, d.deleted_at,
                  f.name AS folder_name,
                  EXISTS(
                    SELECT 1 FROM scanpro.favourites fav
                    WHERE fav.document_id = d.id AND fav.firebase_uid = $1
                  ) AS is_favourite,
                  COALESCE(
                    (SELECT ARRAY_AGG(dt.tag ORDER BY dt.created_at)
                     FROM scanpro.document_tags dt WHERE dt.document_id = d.id),
                    ARRAY[]::text[]
                  ) AS tags
           FROM scanpro.documents d
           LEFT JOIN scanpro.folders f ON f.id = d.folder_id
           WHERE d.id = $2 AND d.firebase_uid = $1`,
          [authUser.uid, docId]
        );

        if (docRes.rowCount === 0) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document not found' });
        }

        const pagesRes = await query(
          `SELECT id, page_number, rotation_degrees, filter_applied, ocr_text, width, height
           FROM scanpro.document_pages
           WHERE document_id = $1 AND firebase_uid = $2 AND deleted_at IS NULL
           ORDER BY page_number ASC`,
          [docId, authUser.uid]
        );

        return sendJson(res, 200, {
          document: { ...docRes.rows[0], pages: pagesRes.rows }
        });
      }

      // List & Advanced Search
      const trashed = req.query?.trashed === '1';
      const conditions = ['d.firebase_uid = $1'];
      conditions.push(trashed ? 'd.deleted_at IS NOT NULL' : 'd.deleted_at IS NULL');
      const params = [authUser.uid];
      let idx = 2;

      const folderId = req.query?.folderId;
      if (folderId === 'root') {
        conditions.push('d.folder_id IS NULL');
      } else if (folderId && isValidUuid(folderId)) {
        conditions.push(`d.folder_id = $${idx++}`);
        params.push(folderId);
      }

      const category = sanitizeString(req.query?.category || '', 60);
      if (category && category.toLowerCase() !== 'all') {
        conditions.push(`LOWER(d.category) = LOWER($${idx++})`);
        params.push(category);
      }

      const fileType = sanitizeString(req.query?.fileType || '', 20).toLowerCase();
      if (fileType === 'image') {
        conditions.push(`d.file_type IN ('jpg', 'jpeg', 'png')`);
      } else if (['pdf', 'jpg', 'jpeg', 'png'].includes(fileType)) {
        if (fileType === 'jpg' || fileType === 'jpeg') {
          conditions.push(`d.file_type IN ('jpg', 'jpeg')`);
        } else {
          conditions.push(`d.file_type = $${idx++}`);
          params.push(fileType);
        }
      }

      if (req.query?.favourite === '1') {
        conditions.push(
          `EXISTS(SELECT 1 FROM scanpro.favourites fav WHERE fav.document_id = d.id AND fav.firebase_uid = $1)`
        );
      }

      if (req.query?.dateFrom) {
        const dFrom = sanitizeString(req.query.dateFrom, 30);
        if (/^\d{4}-\d{2}-\d{2}/.test(dFrom)) {
          conditions.push(`d.created_at >= $${idx++}::timestamptz`);
          params.push(dFrom);
        }
      }
      if (req.query?.dateTo) {
        const dTo = sanitizeString(req.query.dateTo, 30);
        if (/^\d{4}-\d{2}-\d{2}/.test(dTo)) {
          conditions.push(`d.created_at <= ($${idx++}::date + INTERVAL '1 day')`);
          params.push(dTo);
        }
      }

      const q = sanitizeString(req.query?.q || '', 150);
      if (q) {
        const likePattern = `%${q}%`;
        conditions.push(`(
          d.title ILIKE $${idx}
          OR d.original_filename ILIKE $${idx}
          OR d.category ILIKE $${idx}
          OR COALESCE(f.name, '') ILIKE $${idx}
          OR d.extracted_text ILIKE $${idx}
          OR COALESCE(d.ai_summary, '') ILIKE $${idx}
          OR EXISTS(
            SELECT 1 FROM scanpro.document_tags dt
            WHERE dt.document_id = d.id AND dt.tag ILIKE $${idx}
          )
        )`);
        params.push(likePattern);
        idx++;
      }

      const sortMap = {
        newest: 'd.created_at DESC',
        oldest: 'd.created_at ASC',
        name_asc: 'LOWER(d.title) ASC',
        name_desc: 'LOWER(d.title) DESC',
        size_desc: 'd.file_size DESC',
        size_asc: 'd.file_size ASC',
        recent_opened: 'd.last_opened_at DESC NULLS LAST, d.created_at DESC'
      };
      const orderBy = sortMap[req.query?.sort] || 'd.created_at DESC';

      const limit = Math.min(100, Math.max(1, parseInt(req.query?.limit, 10) || 50));
      const offset = Math.max(0, parseInt(req.query?.offset, 10) || 0);

      const sql = `
        SELECT d.id, d.folder_id, d.title, d.original_filename, d.file_type, d.mime_type,
               d.file_size, d.page_count, d.file_hash, d.category,
               LEFT(d.extracted_text, 400) AS extracted_snippet,
               d.ai_summary, d.detected_expiry_date, d.thumbnail_data,
               d.is_encrypted, d.is_scanned, d.last_opened_at, d.created_at, d.updated_at, d.deleted_at,
               f.name AS folder_name,
               EXISTS(
                 SELECT 1 FROM scanpro.favourites fav
                 WHERE fav.document_id = d.id AND fav.firebase_uid = $1
               ) AS is_favourite,
               COALESCE(
                 (SELECT ARRAY_AGG(dt.tag ORDER BY dt.created_at)
                  FROM scanpro.document_tags dt WHERE dt.document_id = d.id),
                 ARRAY[]::text[]
               ) AS tags
        FROM scanpro.documents d
        LEFT JOIN scanpro.folders f ON f.id = d.folder_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY ${orderBy}
        LIMIT $${idx++} OFFSET $${idx++}
      `;
      params.push(limit, offset);

      const listRes = await query(sql, params);
      return sendJson(res, 200, { documents: listRes.rows });
    }

    // Copy document to a folder
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      if (body.action !== 'copy' || !isValidUuid(body.id)) {
        return sendJson(res, 400, { error: 'INVALID_REQUEST', message: 'Valid action=copy and id required' });
      }

      const origRes = await query(
        `SELECT * FROM scanpro.documents WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
        [body.id, authUser.uid]
      );
      if (origRes.rowCount === 0) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Source document not found' });
      }
      const orig = origRes.rows[0];

      let targetFolderId = orig.folder_id;
      if (body.folderId === null || body.folderId === 'root') {
        targetFolderId = null;
      } else if (body.folderId && isValidUuid(body.folderId)) {
        const fCheck = await query(
          `SELECT id FROM scanpro.folders WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
          [body.folderId, authUser.uid]
        );
        if (fCheck.rowCount === 0) {
          return sendJson(res, 404, { error: 'FOLDER_NOT_FOUND', message: 'Target folder not found' });
        }
        targetFolderId = body.folderId;
      }

      const buffer = await downloadDocumentObject({
        storageProvider: orig.storage_provider,
        storageKey: orig.storage_key,
        storageUrl: orig.storage_url
      });
      const stored = await uploadDocumentObject({
        firebaseUid: authUser.uid,
        buffer,
        extension: orig.file_type,
        mimeType: orig.mime_type
      });

      const copyTitle = sanitizeString(body.title || `${orig.title} (Copy)`, 180);

      const copied = await withTransaction(async (client) => {
        const ins = await client.query(
          `INSERT INTO scanpro.documents (
             user_id, firebase_uid, folder_id, title, original_filename,
             file_type, mime_type, file_size, page_count,
             storage_provider, storage_key, storage_url, thumbnail_data,
             file_hash, category, extracted_text, ai_summary,
             detected_expiry_date, is_encrypted, is_scanned
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
           RETURNING id, folder_id, title, original_filename, file_type, mime_type, file_size,
                     page_count, file_hash, category, thumbnail_data, is_encrypted,
                     is_scanned, detected_expiry_date, created_at, updated_at`,
          [
            user.id,
            authUser.uid,
            targetFolderId,
            copyTitle,
            orig.original_filename,
            orig.file_type,
            orig.mime_type,
            orig.file_size,
            orig.page_count,
            stored.storageProvider,
            stored.storageKey,
            stored.storageUrl,
            orig.thumbnail_data,
            orig.file_hash,
            orig.category,
            orig.extracted_text,
            orig.ai_summary,
            orig.detected_expiry_date,
            orig.is_encrypted,
            orig.is_scanned
          ]
        );
        const newDoc = ins.rows[0];
        await client.query(
          `INSERT INTO scanpro.document_tags (document_id, firebase_uid, tag)
           SELECT $1, $2, tag FROM scanpro.document_tags WHERE document_id = $3 AND firebase_uid = $2`,
          [newDoc.id, authUser.uid, orig.id]
        );
        await client.query(
          `INSERT INTO scanpro.document_activity (user_id, firebase_uid, document_id, action, details)
           VALUES ($1, $2, $3, 'copy', $4::jsonb)`,
          [user.id, authUser.uid, newDoc.id, JSON.stringify({ sourceDocumentId: orig.id })]
        );
        return newDoc;
      });

      return sendJson(res, 201, { document: copied });
    }

    // Update metadata / move / rename / favourite / tags / restore
    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const docId = body.id || req.query?.id;
      if (!isValidUuid(docId)) {
        return sendJson(res, 400, { error: 'INVALID_ID', message: 'Valid document id is required' });
      }

      const existing = await query(
        `SELECT id, title, deleted_at FROM scanpro.documents WHERE id = $1 AND firebase_uid = $2`,
        [docId, authUser.uid]
      );
      if (existing.rowCount === 0) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document not found' });
      }

      const updated = await withTransaction(async (client) => {
        if (body.restore === true) {
          await client.query(
            `UPDATE scanpro.documents SET deleted_at = NULL WHERE id = $1 AND firebase_uid = $2`,
            [docId, authUser.uid]
          );
          await client.query(
            `INSERT INTO scanpro.document_activity (user_id, firebase_uid, document_id, action, details)
             VALUES ($1, $2, $3, 'restore', '{}'::jsonb)`,
            [user.id, authUser.uid, docId]
          );
        }

        const updates = [];
        const params = [docId, authUser.uid];
        let idx = 3;

        if (typeof body.title === 'string') {
          const cleanTitle = sanitizeString(body.title, 180);
          if (cleanTitle) {
            updates.push(`title = $${idx++}`);
            params.push(cleanTitle);
          }
        }

        if (typeof body.category === 'string') {
          updates.push(`category = $${idx++}`);
          params.push(validateCategory(body.category));
        }

        if (body.folderId !== undefined) {
          if (body.folderId === null || body.folderId === '' || body.folderId === 'root') {
            updates.push(`folder_id = NULL`);
          } else if (isValidUuid(body.folderId)) {
            const fCheck = await client.query(
              `SELECT id FROM scanpro.folders WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
              [body.folderId, authUser.uid]
            );
            if (fCheck.rowCount === 0) {
              const err = new Error('Target folder not found');
              err.statusCode = 404;
              throw err;
            }
            updates.push(`folder_id = $${idx++}`);
            params.push(body.folderId);
          }
        }

        if (typeof body.extractedText === 'string') {
          updates.push(`extracted_text = $${idx++}`);
          params.push(body.extractedText.slice(0, 200000));
        }

        if (body.detectedExpiryDate !== undefined) {
          if (body.detectedExpiryDate === null || body.detectedExpiryDate === '') {
            updates.push(`detected_expiry_date = NULL`);
          } else if (/^\d{4}-\d{2}-\d{2}$/.test(body.detectedExpiryDate)) {
            updates.push(`detected_expiry_date = $${idx++}::date`);
            params.push(body.detectedExpiryDate);
          }
        }

        if (updates.length > 0) {
          await client.query(
            `UPDATE scanpro.documents SET ${updates.join(', ')}
             WHERE id = $1 AND firebase_uid = $2`,
            params
          );
        }

        if (Array.isArray(body.tags)) {
          const cleanTags = normalizeTags(body.tags);
          await client.query(
            `DELETE FROM scanpro.document_tags WHERE document_id = $1 AND firebase_uid = $2`,
            [docId, authUser.uid]
          );
          for (const tag of cleanTags) {
            await client.query(
              `INSERT INTO scanpro.document_tags (document_id, firebase_uid, tag)
               VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
              [docId, authUser.uid, tag]
            );
          }
        }

        if (typeof body.isFavourite === 'boolean') {
          if (body.isFavourite) {
            await client.query(
              `INSERT INTO scanpro.favourites (user_id, firebase_uid, document_id)
               VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
              [user.id, authUser.uid, docId]
            );
          } else {
            await client.query(
              `DELETE FROM scanpro.favourites WHERE document_id = $1 AND firebase_uid = $2`,
              [docId, authUser.uid]
            );
          }
          await client.query(
            `INSERT INTO scanpro.document_activity (user_id, firebase_uid, document_id, action, details)
             VALUES ($1, $2, $3, $4, '{}'::jsonb)`,
            [user.id, authUser.uid, docId, body.isFavourite ? 'favourite' : 'unfavourite']
          );
        }

        const refreshed = await client.query(
          `SELECT d.*, f.name AS folder_name,
                  EXISTS(SELECT 1 FROM scanpro.favourites fav WHERE fav.document_id = d.id AND fav.firebase_uid = $2) AS is_favourite,
                  COALESCE(
                    (SELECT ARRAY_AGG(dt.tag ORDER BY dt.created_at)
                     FROM scanpro.document_tags dt WHERE dt.document_id = d.id),
                    ARRAY[]::text[]
                  ) AS tags
           FROM scanpro.documents d
           LEFT JOIN scanpro.folders f ON f.id = d.folder_id
           WHERE d.id = $1 AND d.firebase_uid = $2`,
          [docId, authUser.uid]
        );
        return refreshed.rows[0];
      });

      return sendJson(res, 200, { document: updated });
    }

    // Soft delete or permanent delete
    if (req.method === 'DELETE') {
      const docId = req.query?.id || (await readJsonBody(req)).id;
      const permanent = req.query?.permanent === '1';

      if (!isValidUuid(docId)) {
        return sendJson(res, 400, { error: 'INVALID_ID', message: 'Valid document id is required' });
      }

      if (permanent) {
        const resDoc = await query(
          `DELETE FROM scanpro.documents
           WHERE id = $1 AND firebase_uid = $2
           RETURNING id, title, storage_provider, storage_key, storage_url`,
          [docId, authUser.uid]
        );
        if (resDoc.rowCount === 0) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document not found' });
        }
        const deleted = resDoc.rows[0];
        await deleteDocumentObject({
          storageProvider: deleted.storage_provider,
          storageKey: deleted.storage_key,
          storageUrl: deleted.storage_url
        });
        return sendJson(res, 200, { deletedId: deleted.id, permanent: true });
      }

      const softRes = await query(
        `UPDATE scanpro.documents SET deleted_at = NOW()
         WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL
         RETURNING id, title`,
        [docId, authUser.uid]
      );
      if (softRes.rowCount === 0) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Document not found' });
      }
      await query(
        `INSERT INTO scanpro.document_activity (user_id, firebase_uid, document_id, action, details)
         VALUES ($1, $2, $3, 'delete', '{}'::jsonb)`,
        [user.id, authUser.uid, docId]
      ).catch(() => {});
      return sendJson(res, 200, { deletedId: docId, permanent: false });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
}
