/**
 * /api/folders — Folder CRUD isolated by Firebase UID
 */

import { verifyFirebaseToken } from './_lib/auth.js';
import { ensureUserRecord, query, withTransaction } from './_lib/db.js';
import { handleApiError, isValidUuid, readJsonBody, sanitizeString, sendJson } from './_lib/validate.js';

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);
    const user = await ensureUserRecord(authUser);

    if (req.method === 'GET') {
      const result = await query(
        `SELECT f.id, f.name, f.parent_id, f.color, f.icon, f.created_at, f.updated_at,
                COUNT(d.id)::int AS document_count,
                COALESCE(SUM(d.file_size), 0)::bigint AS total_size_bytes
         FROM scanpro.folders f
         LEFT JOIN scanpro.documents d
           ON d.folder_id = f.id AND d.firebase_uid = $1 AND d.deleted_at IS NULL
         WHERE f.firebase_uid = $1 AND f.deleted_at IS NULL
         GROUP BY f.id
         ORDER BY LOWER(f.name) ASC`,
        [authUser.uid]
      );
      return sendJson(res, 200, { folders: result.rows });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const name = sanitizeString(body.name, 80);
      if (!name) {
        return sendJson(res, 400, { error: 'INVALID_NAME', message: 'Folder name is required' });
      }

      const parentId = body.parentId && isValidUuid(body.parentId) ? body.parentId : null;
      if (parentId) {
        const parentCheck = await query(
          `SELECT id FROM scanpro.folders WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
          [parentId, authUser.uid]
        );
        if (parentCheck.rowCount === 0) {
          return sendJson(res, 404, { error: 'PARENT_NOT_FOUND', message: 'Parent folder not found' });
        }
      }

      const color = /^#[0-9a-f]{6}$/i.test(body.color || '') ? body.color : '#1D4ED8';
      const icon = sanitizeString(body.icon || 'folder', 30) || 'folder';

      try {
        const result = await query(
          `INSERT INTO scanpro.folders (user_id, firebase_uid, parent_id, name, color, icon)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, name, parent_id, color, icon, created_at, updated_at`,
          [user.id, authUser.uid, parentId, name, color, icon]
        );
        return sendJson(res, 201, { folder: { ...result.rows[0], document_count: 0, total_size_bytes: '0' } });
      } catch (err) {
        if (err?.code === '23505') {
          return sendJson(res, 409, {
            error: 'DUPLICATE_FOLDER',
            message: 'A folder with that name already exists here'
          });
        }
        throw err;
      }
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const folderId = body.id || req.query?.id;
      if (!isValidUuid(folderId)) {
        return sendJson(res, 400, { error: 'INVALID_ID', message: 'Valid folder id is required' });
      }

      const updates = [];
      const params = [folderId, authUser.uid];
      let idx = 3;

      if (typeof body.name === 'string') {
        const clean = sanitizeString(body.name, 80);
        if (!clean) {
          return sendJson(res, 400, { error: 'INVALID_NAME', message: 'Folder name cannot be empty' });
        }
        updates.push(`name = $${idx++}`);
        params.push(clean);
      }

      if (typeof body.color === 'string' && /^#[0-9a-f]{6}$/i.test(body.color)) {
        updates.push(`color = $${idx++}`);
        params.push(body.color);
      }

      if (body.parentId !== undefined) {
        if (body.parentId === null || body.parentId === '') {
          updates.push(`parent_id = NULL`);
        } else if (isValidUuid(body.parentId) && body.parentId !== folderId) {
          const parentCheck = await query(
            `SELECT id FROM scanpro.folders WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
            [body.parentId, authUser.uid]
          );
          if (parentCheck.rowCount === 0) {
            return sendJson(res, 404, { error: 'PARENT_NOT_FOUND', message: 'Target parent folder not found' });
          }
          updates.push(`parent_id = $${idx++}`);
          params.push(body.parentId);
        }
      }

      if (updates.length === 0) {
        return sendJson(res, 400, { error: 'NO_CHANGES', message: 'No valid folder updates provided' });
      }

      try {
        const result = await query(
          `UPDATE scanpro.folders SET ${updates.join(', ')}
           WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL
           RETURNING id, name, parent_id, color, icon, created_at, updated_at`,
          params
        );
        if (result.rowCount === 0) {
          return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Folder not found' });
        }
        return sendJson(res, 200, { folder: result.rows[0] });
      } catch (err) {
        if (err?.code === '23505') {
          return sendJson(res, 409, { error: 'DUPLICATE_FOLDER', message: 'Folder name already exists' });
        }
        throw err;
      }
    }

    if (req.method === 'DELETE') {
      const folderId = req.query?.id || (await readJsonBody(req)).id;
      if (!isValidUuid(folderId)) {
        return sendJson(res, 400, { error: 'INVALID_ID', message: 'Valid folder id is required' });
      }

      const deleted = await withTransaction(async (client) => {
        const resFolder = await client.query(
          `UPDATE scanpro.folders SET deleted_at = NOW()
           WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL
           RETURNING id, name`,
          [folderId, authUser.uid]
        );
        if (resFolder.rowCount === 0) return null;

        // Move contained documents and subfolders cleanly to root so files are never orphaned/lost
        await client.query(
          `UPDATE scanpro.documents SET folder_id = NULL WHERE folder_id = $1 AND firebase_uid = $2`,
          [folderId, authUser.uid]
        );
        await client.query(
          `UPDATE scanpro.folders SET parent_id = NULL WHERE parent_id = $1 AND firebase_uid = $2`,
          [folderId, authUser.uid]
        );
        return resFolder.rows[0];
      });

      if (!deleted) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Folder not found' });
      }
      return sendJson(res, 200, { deleted });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
}
