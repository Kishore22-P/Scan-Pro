/**
 * /api/analytics — Dashboard summary & Chart.js storage analytics
 */

import { verifyFirebaseToken } from './_lib/auth.js';
import { ensureUserRecord, query } from './_lib/db.js';
import { handleApiError, sendJson } from './_lib/validate.js';

export default async function handler(req, res) {
  try {
    const authUser = await verifyFirebaseToken(req);
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
    }

    const user = await ensureUserRecord(authUser);

    const [
      statsRes,
      categoryRes,
      typeRes,
      monthlyRes,
      recentScannedRes,
      recentOpenedRes,
      favouritesRes,
      expirationsRes
    ] = await Promise.all([
      query(
        `SELECT
           (SELECT COUNT(*)::int FROM scanpro.documents WHERE firebase_uid = $1 AND deleted_at IS NULL) AS total_documents,
           (SELECT COUNT(*)::int FROM scanpro.folders WHERE firebase_uid = $1 AND deleted_at IS NULL) AS total_folders,
           (SELECT COALESCE(SUM(file_size), 0)::bigint FROM scanpro.documents WHERE firebase_uid = $1 AND deleted_at IS NULL) AS storage_used_bytes,
           (SELECT COUNT(*)::int FROM scanpro.documents
            WHERE firebase_uid = $1 AND deleted_at IS NULL
              AND is_scanned = TRUE
              AND created_at >= DATE_TRUNC('month', NOW())) AS scanned_this_month`,
        [authUser.uid]
      ),
      query(
        `SELECT category,
                COUNT(*)::int AS count,
                COALESCE(SUM(file_size), 0)::bigint AS bytes
         FROM scanpro.documents
         WHERE firebase_uid = $1 AND deleted_at IS NULL
         GROUP BY category
         ORDER BY bytes DESC`,
        [authUser.uid]
      ),
      query(
        `SELECT
           CASE WHEN file_type = 'pdf' THEN 'PDF' ELSE 'Images' END AS group_type,
           COUNT(*)::int AS count,
           COALESCE(SUM(file_size), 0)::bigint AS bytes
         FROM scanpro.documents
         WHERE firebase_uid = $1 AND deleted_at IS NULL
         GROUP BY 1`,
        [authUser.uid]
      ),
      query(
        `WITH months AS (
           SELECT TO_CHAR(m, 'YYYY-MM') AS month_key,
                  TO_CHAR(m, 'Mon YY') AS label
           FROM generate_series(
             DATE_TRUNC('month', NOW()) - INTERVAL '5 months',
             DATE_TRUNC('month', NOW()),
             INTERVAL '1 month'
           ) AS m
         )
         SELECT months.month_key, months.label,
                COUNT(d.id)::int AS uploads,
                COUNT(d.id) FILTER (WHERE d.is_scanned = TRUE)::int AS scans
         FROM months
         LEFT JOIN scanpro.documents d
           ON d.firebase_uid = $1
          AND d.deleted_at IS NULL
          AND TO_CHAR(d.created_at, 'YYYY-MM') = months.month_key
         GROUP BY months.month_key, months.label
         ORDER BY months.month_key ASC`,
        [authUser.uid]
      ),
      query(
        `SELECT d.id, d.title, d.file_type, d.file_size, d.category, d.thumbnail_data,
                d.created_at, d.page_count,
                EXISTS(SELECT 1 FROM scanpro.favourites f WHERE f.document_id = d.id AND f.firebase_uid = $1) AS is_favourite
         FROM scanpro.documents d
         WHERE d.firebase_uid = $1 AND d.deleted_at IS NULL AND d.is_scanned = TRUE
         ORDER BY d.created_at DESC
         LIMIT 6`,
        [authUser.uid]
      ),
      query(
        `SELECT d.id, d.title, d.file_type, d.file_size, d.category, d.thumbnail_data,
                d.last_opened_at, d.created_at,
                EXISTS(SELECT 1 FROM scanpro.favourites f WHERE f.document_id = d.id AND f.firebase_uid = $1) AS is_favourite
         FROM scanpro.documents d
         WHERE d.firebase_uid = $1 AND d.deleted_at IS NULL AND d.last_opened_at IS NOT NULL
         ORDER BY d.last_opened_at DESC
         LIMIT 6`,
        [authUser.uid]
      ),
      query(
        `SELECT d.id, d.title, d.file_type, d.file_size, d.category, d.thumbnail_data,
                d.created_at, TRUE AS is_favourite
         FROM scanpro.favourites fav
         JOIN scanpro.documents d ON d.id = fav.document_id
         WHERE fav.firebase_uid = $1 AND d.deleted_at IS NULL
         ORDER BY fav.created_at DESC
         LIMIT 6`,
        [authUser.uid]
      ),
      query(
        `SELECT r.id, r.document_id, r.title, r.remind_at, r.expiry_date, r.status,
                d.title AS document_title, d.category
         FROM scanpro.reminders r
         LEFT JOIN scanpro.documents d ON d.id = r.document_id AND d.deleted_at IS NULL
         WHERE r.firebase_uid = $1 AND r.deleted_at IS NULL
           AND r.status = 'pending'
         ORDER BY r.remind_at ASC
         LIMIT 8`,
        [authUser.uid]
      )
    ]);

    return sendJson(res, 200, {
      stats: {
        ...statsRes.rows[0],
        storage_quota_bytes: user?.storage_quota_bytes ?? 5368709120
      },
      byCategory: categoryRes.rows,
      pdfVsImages: typeRes.rows,
      monthlyActivity: monthlyRes.rows,
      recentScanned: recentScannedRes.rows,
      recentOpened: recentOpenedRes.rows,
      favourites: favouritesRes.rows,
      upcomingExpirations: expirationsRes.rows
    });
  } catch (err) {
    return handleApiError(res, err);
  }
}
