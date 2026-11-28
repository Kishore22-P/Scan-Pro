/**
 * /api/reminders — Document expiry & custom reminders
 */

import { verifyFirebaseToken } from './_lib/auth.js';
import { ensureUserRecord, query } from './_lib/db.js';
import { handleApiError, isValidUuid, readJsonBody, sanitizeString, sendJson } from './_lib/validate.js';

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);
    const user = await ensureUserRecord(authUser);

    if (req.method === 'GET') {
      const filter = req.query?.filter || 'all';
      const conditions = ['r.firebase_uid = $1', 'r.deleted_at IS NULL'];

      if (filter === 'upcoming') {
        conditions.push(`r.status = 'pending' AND r.remind_at >= NOW()`);
      } else if (filter === 'expired') {
        conditions.push(`r.status = 'pending' AND r.remind_at < NOW()`);
      } else if (filter === 'history') {
        conditions.push(`r.status IN ('sent', 'completed', 'dismissed')`);
      }

      const result = await query(
        `SELECT r.id, r.document_id, r.title, r.notes, r.reminder_type,
                r.remind_at, r.expiry_date, r.status, r.notify_enabled,
                r.notified_at, r.created_at, r.updated_at,
                d.title AS document_title, d.file_type AS document_file_type, d.category AS document_category
         FROM scanpro.reminders r
         LEFT JOIN scanpro.documents d ON d.id = r.document_id AND d.deleted_at IS NULL
         WHERE ${conditions.join(' AND ')}
         ORDER BY r.remind_at ASC`,
        [authUser.uid]
      );

      return sendJson(res, 200, {
        reminders: result.rows,
        notificationsEnabled: user.notifications_enabled
      });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const title = sanitizeString(body.title, 180);
      if (!title) {
        return sendJson(res, 400, { error: 'INVALID_TITLE', message: 'Reminder title is required' });
      }

      const remindAtDate = new Date(body.remindAt);
      if (Number.isNaN(remindAtDate.getTime())) {
        return sendJson(res, 400, { error: 'INVALID_DATE', message: 'Valid reminder date/time is required' });
      }

      let documentId = null;
      if (body.documentId && isValidUuid(body.documentId)) {
        const docCheck = await query(
          `SELECT id FROM scanpro.documents WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL`,
          [body.documentId, authUser.uid]
        );
        if (docCheck.rowCount === 0) {
          return sendJson(res, 404, { error: 'DOCUMENT_NOT_FOUND', message: 'Linked document not found' });
        }
        documentId = body.documentId;
      }

      const reminderType = body.reminderType === 'custom' ? 'custom' : 'expiry';
      const expiryDate =
        typeof body.expiryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.expiryDate)
          ? body.expiryDate
          : null;
      const notes = sanitizeString(body.notes || '', 500);
      const notifyEnabled = body.notifyEnabled !== false;

      const result = await query(
        `INSERT INTO scanpro.reminders (
           user_id, firebase_uid, document_id, title, notes, reminder_type,
           remind_at, expiry_date, notify_enabled
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::date, $9)
         RETURNING id, document_id, title, notes, reminder_type, remind_at, expiry_date,
                   status, notify_enabled, created_at, updated_at`,
        [
          user.id,
          authUser.uid,
          documentId,
          title,
          notes,
          reminderType,
          remindAtDate.toISOString(),
          expiryDate,
          notifyEnabled
        ]
      );

      return sendJson(res, 201, { reminder: result.rows[0] });
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const reminderId = body.id || req.query?.id;
      if (!isValidUuid(reminderId)) {
        return sendJson(res, 400, { error: 'INVALID_ID', message: 'Valid reminder id is required' });
      }

      const updates = [];
      const params = [reminderId, authUser.uid];
      let idx = 3;

      if (typeof body.title === 'string' && sanitizeString(body.title, 180)) {
        updates.push(`title = $${idx++}`);
        params.push(sanitizeString(body.title, 180));
      }
      if (typeof body.notes === 'string') {
        updates.push(`notes = $${idx++}`);
        params.push(sanitizeString(body.notes, 500));
      }
      if (['pending', 'sent', 'completed', 'dismissed'].includes(body.status)) {
        updates.push(`status = $${idx++}`);
        params.push(body.status);
        if (body.status === 'sent') {
          updates.push(`notified_at = NOW()`);
        }
      }
      if (typeof body.notifyEnabled === 'boolean') {
        updates.push(`notify_enabled = $${idx++}`);
        params.push(body.notifyEnabled);
      }
      if (body.remindAt) {
        const dt = new Date(body.remindAt);
        if (!Number.isNaN(dt.getTime())) {
          updates.push(`remind_at = $${idx++}::timestamptz`);
          params.push(dt.toISOString());
        }
      }

      if (updates.length === 0) {
        return sendJson(res, 400, { error: 'NO_CHANGES', message: 'No valid fields provided' });
      }

      const result = await query(
        `UPDATE scanpro.reminders SET ${updates.join(', ')}
         WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL
         RETURNING id, document_id, title, notes, reminder_type, remind_at, expiry_date,
                   status, notify_enabled, notified_at, created_at, updated_at`,
        params
      );
      if (result.rowCount === 0) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Reminder not found' });
      }
      return sendJson(res, 200, { reminder: result.rows[0] });
    }

    if (req.method === 'DELETE') {
      const reminderId = req.query?.id || (await readJsonBody(req)).id;
      if (!isValidUuid(reminderId)) {
        return sendJson(res, 400, { error: 'INVALID_ID', message: 'Valid reminder id is required' });
      }
      const result = await query(
        `UPDATE scanpro.reminders SET deleted_at = NOW()
         WHERE id = $1 AND firebase_uid = $2 AND deleted_at IS NULL
         RETURNING id`,
        [reminderId, authUser.uid]
      );
      if (result.rowCount === 0) {
        return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Reminder not found' });
      }
      return sendJson(res, 200, { deletedId: reminderId });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
}
