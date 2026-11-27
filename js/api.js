/**
 * SCAN PRO — Authenticated API Client
 * Attaches verified Firebase ID tokens to every Vercel Function request.
 */

import { auth } from './firebase-config.js';
import { signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

export class ApiError extends Error {
  constructor(message, status, code, data = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function getToken(forceRefresh = false) {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError('Not authenticated', 401, 'UNAUTHORIZED');
  }
  return user.getIdToken(forceRefresh);
}

export async function apiFetch(path, options = {}) {
  const { method = 'GET', body = null, headers = {}, retryOnExpired = true } = options;

  let token = await getToken(false);
  const reqHeaders = {
    Authorization: `Bearer ${token}`,
    ...headers
  };

  let serializedBody = body;
  if (body && typeof body === 'object' && !(body instanceof FormData)) {
    reqHeaders['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(body);
  }

  let response = await fetch(path, {
    method,
    headers: reqHeaders,
    body: serializedBody
  });

  // Handle expired token cleanly by forcing token refresh once
  if (response.status === 401 && retryOnExpired) {
    const errPayload = await response.clone().json().catch(() => ({}));
    if (errPayload.error === 'TOKEN_REVOKED') {
      await signOut(auth);
      window.location.replace('login.html?reason=revoked');
      throw new ApiError('Session revoked. Please sign in again.', 401, 'TOKEN_REVOKED');
    }

    token = await getToken(true);
    reqHeaders.Authorization = `Bearer ${token}`;
    response = await fetch(path, {
      method,
      headers: reqHeaders,
      body: serializedBody
    });
  }

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json().catch(() => ({}))
    : null;

  if (!response.ok) {
    if (response.status === 401 && data?.error === 'TOKEN_REVOKED') {
      await signOut(auth);
      window.location.replace('login.html?reason=revoked');
    }
    throw new ApiError(
      data?.message || `Request failed (${response.status})`,
      response.status,
      data?.error || 'API_ERROR',
      data
    );
  }

  return data;
}

export async function apiDownloadBlob(docId, download = false) {
  let token = await getToken(false);
  const url = `api/upload?id=${encodeURIComponent(docId)}${download ? '&download=1' : ''}`;

  let response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` }
  });

  if (response.status === 401) {
    token = await getToken(true);
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
  }

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new ApiError(errData.message || 'Failed to load document file', response.status, 'DOWNLOAD_ERROR');
  }

  return response.blob();
}
