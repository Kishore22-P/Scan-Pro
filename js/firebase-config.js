/**
 * SCAN PRO — Firebase Client SDK Configuration (ES6+ Modular)
 * Fast-boot initialization: lazy-loads Analytics after idle so page transitions stay instant.
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  browserLocalPersistence
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

export const firebaseConfig = {
  apiKey: "AIzaSyD3I3Dt4dtnZE-3J9nKtuTM3fZpTooGdSM",
  authDomain: "scanpro-2f346.firebaseapp.com",
  projectId: "scanpro-2f346",
  storageBucket: "scanpro-2f346.firebasestorage.app",
  messagingSenderId: "665327547269",
  appId: "1:665327547269:web:d14a01fd5893fef1920aec",
  measurementId: "G-BFWT2S18KG"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// browserLocalPersistence is Firebase Web's default; run non-blocking persistence check
export const persistenceReady = setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn('[SCAN PRO] Persistence fallback:', err);
});

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export let analytics = null;
setTimeout(() => {
  import('https://www.gstatic.com/firebasejs/10.14.1/firebase-analytics.js')
    .then(async ({ getAnalytics, isSupported }) => {
      if (await isSupported()) analytics = getAnalytics(app);
    })
    .catch(() => {});
}, 2500);
