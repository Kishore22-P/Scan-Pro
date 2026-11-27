/**
 * Secure Cloud Object Storage Adapter.
 * Supports Vercel Blob (recommended on Vercel) and Firebase Storage (via firebase-admin).
 * Never stores large binary files inside PostgreSQL.
 */

import { put, get, del } from '@vercel/blob';
import { getFirebaseAdmin } from './auth.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const LOCAL_STORAGE_ROOT = path.resolve(process.cwd(), '.local_storage');

export function getActiveStorageProvider() {
  if (process.env.BLOB_READ_WRITE_TOKEN) return 'vercel-blob';
  if (process.env.FIREBASE_SERVICE_ACCOUNT) return 'firebase-storage';
  if (!process.env.VERCEL && process.env.NODE_ENV !== 'production') return 'local-dev';
  return null;
}

export async function uploadDocumentObject({ firebaseUid, buffer, extension, mimeType }) {
  const provider = getActiveStorageProvider();
  if (!provider) {
    const err = new Error(
      'Cloud object storage is not configured. Set BLOB_READ_WRITE_TOKEN or FIREBASE_SERVICE_ACCOUNT.'
    );
    err.statusCode = 503;
    err.code = 'STORAGE_NOT_CONFIGURED';
    throw err;
  }

  const objectId = crypto.randomUUID();
  const safeExt = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const storageKey = `users/${firebaseUid}/${objectId}.${safeExt}`;

  if (provider === 'vercel-blob') {
    let blob;
    try {
      blob = await put(storageKey, buffer, {
        access: 'private',
        addRandomSuffix: true,
        contentType: mimeType
      });
    } catch (err) {
      if (err?.name === 'BlobAccessError' || /public/i.test(err?.message || '')) {
        blob = await put(storageKey, buffer, {
          access: 'public',
          addRandomSuffix: true,
          contentType: mimeType
        });
      } else {
        throw err;
      }
    }
    return {
      storageProvider: 'vercel-blob',
      storageKey: blob.pathname,
      storageUrl: blob.url
    };
  }

  if (provider === 'firebase-storage') {
    const fbAdmin = getFirebaseAdmin();
    const bucket = fbAdmin.storage().bucket(
      process.env.FIREBASE_STORAGE_BUCKET || 'scanpro-2f346.firebasestorage.app'
    );
    const file = bucket.file(storageKey);
    await file.save(buffer, {
      resumable: false,
      metadata: {
        contentType: mimeType,
        metadata: { firebaseUid }
      }
    });
    return {
      storageProvider: 'firebase-storage',
      storageKey,
      storageUrl: `gs://${bucket.name}/${storageKey}`
    };
  }

  // Local development fallback (non-production only)
  const targetPath = path.join(LOCAL_STORAGE_ROOT, storageKey);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, buffer);
  return {
    storageProvider: 'local-dev',
    storageKey,
    storageUrl: `local://${storageKey}`
  };
}

export async function downloadDocumentObject({ storageProvider, storageKey, storageUrl }) {
  if (storageProvider === 'vercel-blob') {
    const target = storageUrl || storageKey;
    let res;
    try {
      res = await get(target, { access: 'private' });
    } catch (err) {
      if (err?.name === 'BlobAccessError' || /public/i.test(err?.message || '')) {
        res = await get(target, { access: 'public' });
      } else {
        throw err;
      }
    }
    if (!res || res.statusCode !== 200 || !res.stream) {
      const err = new Error('Stored file could not be retrieved from cloud storage');
      err.statusCode = 404;
      throw err;
    }
    const arrayBuf = await new Response(res.stream).arrayBuffer();
    return Buffer.from(arrayBuf);
  }

  if (storageProvider === 'firebase-storage') {
    const fbAdmin = getFirebaseAdmin();
    if (!fbAdmin) {
      const err = new Error('Firebase Storage is not configured');
      err.statusCode = 503;
      throw err;
    }
    const bucket = fbAdmin.storage().bucket(
      process.env.FIREBASE_STORAGE_BUCKET || 'scanpro-2f346.firebasestorage.app'
    );
    const [contents] = await bucket.file(storageKey).download();
    return contents;
  }

  if (storageProvider === 'local-dev') {
    const resolved = path.resolve(LOCAL_STORAGE_ROOT, storageKey);
    if (!resolved.startsWith(LOCAL_STORAGE_ROOT)) {
      const err = new Error('Invalid storage path');
      err.statusCode = 403;
      throw err;
    }
    return fs.readFile(resolved);
  }

  const err = new Error('Unsupported storage provider');
  err.statusCode = 500;
  throw err;
}

export async function deleteDocumentObject({ storageProvider, storageKey, storageUrl }) {
  try {
    if (storageProvider === 'vercel-blob' && storageUrl) {
      await del(storageUrl);
    } else if (storageProvider === 'firebase-storage' && storageKey) {
      const fbAdmin = getFirebaseAdmin();
      if (fbAdmin) {
        const bucket = fbAdmin.storage().bucket(
          process.env.FIREBASE_STORAGE_BUCKET || 'scanpro-2f346.firebasestorage.app'
        );
        await bucket.file(storageKey).delete({ ignoreNotFound: true });
      }
    } else if (storageProvider === 'local-dev' && storageKey) {
      const resolved = path.resolve(LOCAL_STORAGE_ROOT, storageKey);
      if (resolved.startsWith(LOCAL_STORAGE_ROOT)) {
        await fs.rm(resolved, { force: true });
      }
    }
  } catch (err) {
    console.warn('[SCAN PRO] Storage deletion warning:', err.message);
  }
}
