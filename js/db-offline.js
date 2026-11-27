/**
 * SCAN PRO — Offline Scanning Queue & Sync Engine (IndexedDB)
 * Queues scans/uploads when offline and automatically syncs when internet returns.
 */

import { apiFetch } from './api.js';
import { auth } from './firebase-config.js';

const DB_NAME = 'scanpro_offline_db';
const DB_VERSION = 1;
const STORE_QUEUE = 'pending_uploads';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        const store = db.createObjectStore(STORE_QUEUE, { keyPath: 'localId' });
        store.createIndex('by_uid', 'firebaseUid', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOfflineUpload(payload) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('User must be signed in to queue offline scans.');

  const db = await openDb();
  const item = {
    localId: `offline_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    firebaseUid: uid,
    createdAt: new Date().toISOString(),
    payload: { ...payload, source: 'offline-sync' }
  };

  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  if ('serviceWorker' in navigator && 'SyncManager' in window) {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.sync.register('sync-offline-scans');
    } catch {
      // Background sync registration optional on unsupported browsers
    }
  }

  return item;
}

export async function getPendingOfflineUploads() {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];

  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readonly');
    const idx = tx.objectStore(STORE_QUEUE).index('by_uid');
    const req = idx.getAll(uid);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function removeOfflineUpload(localId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).delete(localId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

let syncing = false;

export async function syncOfflineQueue(onProgress) {
  if (syncing || !navigator.onLine || !auth.currentUser) {
    return { synced: 0, remaining: (await getPendingOfflineUploads().catch(() => [])).length };
  }

  syncing = true;
  let synced = 0;
  try {
    const items = await getPendingOfflineUploads();
    for (const item of items) {
      try {
        await apiFetch('api/upload', {
          method: 'POST',
          body: item.payload
        });
        await removeOfflineUpload(item.localId);
        synced++;
        if (typeof onProgress === 'function') {
          onProgress(synced, items.length);
        }
      } catch (err) {
        console.warn('[SCAN PRO] Offline sync paused on item:', err.message);
        break;
      }
    }
    const remaining = (await getPendingOfflineUploads()).length;
    return { synced, remaining };
  } finally {
    syncing = false;
  }
}
