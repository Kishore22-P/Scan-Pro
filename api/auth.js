/**
 * /api/auth — User session synchronization & profile preferences
 */

import { verifyFirebaseToken } from './_lib/auth.js';
import { ensureUserRecord, query } from './_lib/db.js';
import { handleApiError, readJsonBody, sanitizeString, sendJson } from './_lib/validate.js';

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);

    if (req.method === 'POST' || req.method === 'GET') {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const user = await ensureUserRecord(authUser, {
        fullName: sanitizeString(body.fullName, 120),
        photoUrl: typeof body.photoUrl === 'string' ? body.photoUrl.slice(0, 500) : undefined
      });
      return sendJson(res, 200, { user });
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      await ensureUserRecord(authUser);

      const updates = [];
      const params = [authUser.uid];
      let idx = 2;

      if (typeof body.fullName === 'string') {
        const cleanName = sanitizeString(body.fullName, 120);
        if (cleanName) {
          updates.push(`full_name = $${idx++}`);
          params.push(cleanName);
        }
      }
      if (typeof body.notificationsEnabled === 'boolean') {
        updates.push(`notifications_enabled = $${idx++}`);
        params.push(body.notificationsEnabled);
      }
      if (body.themePreference === 'light' || body.themePreference === 'dark') {
        updates.push(`theme_preference = $${idx++}`);
        params.push(body.themePreference);
      }

      if (updates.length === 0) {
        return sendJson(res, 400, { error: 'NO_CHANGES', message: 'No valid fields provided' });
      }

      const result = await query(
        `UPDATE scanpro.users
         SET ${updates.join(', ')}
         WHERE firebase_uid = $1 AND deleted_at IS NULL
         RETURNING id, firebase_uid, email, full_name, photo_url, auth_provider,
                   storage_quota_bytes, notifications_enabled, theme_preference,
                   last_login_at, created_at, updated_at`,
        params
      );
      return sendJson(res, 200, { user: result.rows[0] });
    }

    res.setHeader('Allow', 'GET, POST, PATCH');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
}
