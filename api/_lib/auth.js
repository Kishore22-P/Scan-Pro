/**
 * Server-side Firebase ID Token verification.
 * Never trusts client-supplied user IDs; always derives uid from verified JWT claims.
 */

import { createRemoteJWKSet, jwtVerify } from 'jose';
import admin from 'firebase-admin';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'scanpro-2f346';
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

let adminInitialized = false;
let adminAvailable = false;

export function getFirebaseAdmin() {
  if (adminInitialized) {
    return adminAvailable ? admin : null;
  }
  adminInitialized = true;
  if (admin.apps.length > 0) {
    adminAvailable = true;
    return admin;
  }
  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!rawServiceAccount) {
    return null;
  }
  try {
    const serviceAccount = JSON.parse(rawServiceAccount);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      storageBucket:
        process.env.FIREBASE_STORAGE_BUCKET || `${FIREBASE_PROJECT_ID}.firebasestorage.app`
    });
    adminAvailable = true;
    return admin;
  } catch (err) {
    console.error('[SCAN PRO] Failed to parse FIREBASE_SERVICE_ACCOUNT:', err.message);
    return null;
  }
}

function createAuthError(code, message) {
  const err = new Error(message);
  err.statusCode = 401;
  err.code = code;
  return err;
}

export function extractBearerToken(req) {
  const header = req.headers?.authorization || req.headers?.Authorization;
  if (!header || typeof header !== 'string') {
    throw createAuthError('UNAUTHORIZED', 'Missing Authorization header');
  }
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    throw createAuthError('UNAUTHORIZED', 'Invalid Authorization header format');
  }
  return match[1].trim();
}

export async function verifyFirebaseToken(req) {
  const token = extractBearerToken(req);

  // Prefer Firebase Admin SDK when service account is configured (supports revocation checks)
  const fbAdmin = getFirebaseAdmin();
  if (fbAdmin) {
    try {
      const decoded = await fbAdmin.auth().verifyIdToken(token, true);
      return {
        uid: decoded.uid,
        email: decoded.email || '',
        name: decoded.name || '',
        picture: decoded.picture || null,
        provider: decoded.firebase?.sign_in_provider || 'password'
      };
    } catch (err) {
      if (err?.code === 'auth/id-token-revoked') {
        throw createAuthError('TOKEN_REVOKED', 'Session has been revoked. Please sign in again.');
      }
      if (err?.code === 'auth/id-token-expired') {
        throw createAuthError('TOKEN_EXPIRED', 'Session expired. Refreshing authentication.');
      }
      throw createAuthError('UNAUTHORIZED', 'Invalid or expired authentication token.');
    }
  }

  // Fallback: cryptographically verify RS256 Firebase ID Token via Google's official JWKS
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID
    });

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
      throw createAuthError('UNAUTHORIZED', 'Invalid token subject');
    }
    if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 60) {
      throw createAuthError('UNAUTHORIZED', 'Invalid auth_time claim');
    }

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : '',
      name: typeof payload.name === 'string' ? payload.name : '',
      picture: typeof payload.picture === 'string' ? payload.picture : null,
      provider: payload.firebase?.sign_in_provider || 'password'
    };
  } catch (err) {
    if (err?.code === 'ERR_JWT_EXPIRED') {
      throw createAuthError('TOKEN_EXPIRED', 'Session expired. Refreshing authentication.');
    }
    if (err?.statusCode === 401) {
      throw err;
    }
    throw createAuthError('UNAUTHORIZED', 'Invalid authentication token.');
  }
}
