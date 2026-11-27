/**
 * SCAN PRO — Instant & Advanced Document Search Helper
 */

import { apiFetch } from './api.js';

export function buildSearchQueryString(filters = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q.trim());
  if (filters.category && filters.category !== 'all') params.set('category', filters.category);
  if (filters.folderId) params.set('folderId', filters.folderId);
  if (filters.fileType && filters.fileType !== 'all') params.set('fileType', filters.fileType);
  if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
  if (filters.dateTo) params.set('dateTo', filters.dateTo);
  if (filters.favourite) params.set('favourite', '1');
  if (filters.trashed) params.set('trashed', '1');
  if (filters.sort) params.set('sort', filters.sort);
  if (filters.limit) params.set('limit', String(filters.limit));
  if (filters.offset) params.set('offset', String(filters.offset));
  return params.toString();
}

export async function searchDocuments(filters = {}) {
  const qs = buildSearchQueryString(filters);
  const res = await apiFetch(`api/documents${qs ? `?${qs}` : ''}`);
  return res.documents || [];
}
