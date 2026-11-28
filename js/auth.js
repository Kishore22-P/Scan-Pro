/**
 * SCAN PRO — Authentication & Session Management
 */

import { auth, googleProvider, persistenceReady } from './firebase-config.js';
import {
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { apiFetch } from './api.js';

const USER_HINT_KEY = 'scanpro_user_hint';
let cachedProfile = null;

export function getCachedProfile() {
  return cachedProfile;
}

export function getUserHint() {
  try {
    const raw = localStorage.getItem(USER_HINT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveUserHint(user) {
  if (!user) return;
  try {
    localStorage.setItem(
      USER_HINT_KEY,
      JSON.stringify({
        displayName: user.displayName || '',
        email: user.email || ''
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearUserHint() {
  try {
    localStorage.removeItem(USER_HINT_KEY);
  } catch {
    // Ignore
  }
}

export async function syncUserWithBackend(extra = {}) {
  try {
    const res = await apiFetch('api/auth', {
      method: 'POST',
      body: extra
    });
    cachedProfile = res.user;
    if (res.user?.theme_preference) {
      localStorage.setItem('scanpro_theme', res.user.theme_preference);
    }
    return res.user;
  } catch (err) {
    // Allow offline/local shell usage if Firebase session is authenticated
    console.warn('[SCAN PRO] Backend profile sync skipped/offline:', err.message);
    return null;
  }
}

export async function loginWithEmail(email, password, remember = true) {
  await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence).catch(() => {});
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  saveUserHint(cred.user);
  await syncUserWithBackend();
  return cred.user;
}

export async function registerWithEmail(fullName, email, password) {
  await setPersistence(auth, browserLocalPersistence).catch(() => {});
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (fullName.trim()) {
    await updateProfile(cred.user, { displayName: fullName.trim() });
  }
  saveUserHint(cred.user);
  await syncUserWithBackend({ fullName: fullName.trim() });
  return cred.user;
}

export async function loginWithGoogle() {
  // Call signInWithPopup immediately inside the user gesture (no prior await)
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    saveUserHint(cred.user);
    await syncUserWithBackend({
      fullName: cred.user.displayName || '',
      photoUrl: cred.user.photoURL || null
    });
    return cred.user;
  } catch (err) {
    if (
      err?.code === 'auth/popup-blocked' ||
      err?.code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw err;
  }
}

export async function handleAuthRedirectResult() {
  await persistenceReady;
  try {
    const result = await getRedirectResult(auth);
    if (result?.user) {
      await syncUserWithBackend({
        fullName: result.user.displayName || '',
        photoUrl: result.user.photoURL || null
      });
      return result.user;
    }
  } catch (err) {
    console.warn('[SCAN PRO] Redirect auth check:', err.message);
  }
  return null;
}

export async function sendResetEmail(email) {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function logoutUser() {
  cachedProfile = null;
  clearUserHint();
  await signOut(auth);
  window.location.replace('login.html');
}

/**
 * Protects private application pages; restores session immediately without blocking transitions.
 */
export function requireAuth(onReady) {
  let initialized = false;
  onAuthStateChanged(auth, (user) => {
    if (!user) {
      clearUserHint();
      window.location.replace('login.html');
      return;
    }
    if (initialized) return;
    initialized = true;
    saveUserHint(user);

    const shell = document.querySelector('.app-shell');
    if (shell) shell.classList.add('auth-ready');
    const overlay = document.getElementById('authLoadingScreen');
    if (overlay) overlay.remove();

    if (typeof onReady === 'function') {
      onReady(user, cachedProfile);
    }

    // Sync profile to PostgreSQL in the background without blocking navigation
    syncUserWithBackend().then((profile) => {
      if (profile) {
        window.dispatchEvent(new CustomEvent('scanpro:profile-synced', { detail: profile }));
      }
    });
  });
}

/**
 * Redirects already-authenticated users straight to dashboard (used on index, login, register).
 */
export function redirectIfAuthenticated(onGuest) {
  persistenceReady.then(async () => {
    await handleAuthRedirectResult();
    let unsub = () => {};
    let handled = false;
    unsub = onAuthStateChanged(auth, async (user) => {
      if (handled) return;
      handled = true;
      unsub();
      if (user) {
        await syncUserWithBackend();
        window.location.replace('dashboard.html');
      } else if (typeof onGuest === 'function') {
        onGuest();
      }
    });
  });
}

export function mapAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please check your credentials or create an account first.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled in Firebase Console (Authentication -> Sign-in method).';
    case 'auth/unauthorized-domain':
      return `Domain "${window.location.hostname}" is not authorized in Firebase Console. Open via http://localhost:3000 or add this domain in Firebase Auth -> Settings -> Authorized domains.`;
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google Sign-In popup was closed before completion. Please try again.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method.';
    case 'auth/user-disabled':
      return 'This user account has been disabled.';
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Please wait a moment and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Please check your internet connection.';
    case 'auth/internal-error':
      return 'Authentication service returned an internal error. Check that Google Sign-In has a support email saved in Firebase Console, disable ad-blockers/privacy shields for firebaseapp.com, or try Email & Password sign-in.';
    default:
      return err?.message || 'Authentication failed. Please try again.';
  }
}
