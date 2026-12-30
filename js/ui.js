/**
 * SCAN PRO — Shared UI Chrome, Navigation, Modals, Toasts & PWA Hooks
 */

import { logoutUser } from './auth.js';
import { getPendingOfflineUploads, syncOfflineQueue } from './db-offline.js';
import { apiFetch } from './api.js';

export const CATEGORIES = [
  'Personal',
  'Education',
  'Banking',
  'Government',
  'Medical',
  'Certificates',
  'Bills and Receipts',
  'Office',
  'Other'
];

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function initTheme() {
  const saved = localStorage.getItem('scanpro_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
}

export async function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('scanpro_theme', next);
  try {
    await apiFetch('api/auth', { method: 'PATCH', body: { themePreference: next } });
  } catch {
    // Non-critical if offline
  }
  return next;
}

export function showToast(message, type = 'info', durationMs = 3600) {
  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span style="flex:1">${escapeHtml(message)}</span>
    <button type="button" aria-label="Close" style="background:none;border:none;color:#cbd5e1;cursor:pointer;font-size:1.1rem;line-height:1;">&times;</button>
  `;
  toast.querySelector('button').onclick = () => toast.remove();
  container.appendChild(toast);

  if (durationMs > 0) {
    setTimeout(() => toast.remove(), durationMs);
  }
}

export function openModal({ title, contentHtml, size = '', footerHtml = '', onClose = null }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card ${size === 'lg' ? 'modal-lg' : ''}" role="dialog" aria-modal="true">
      <div class="modal-header">
        <div class="modal-title">${escapeHtml(title)}</div>
        <button type="button" class="icon-btn modal-close-btn" aria-label="Close modal">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <div class="modal-body">${contentHtml}</div>
      ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
    </div>
  `;

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    onClose?.();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKeyDown);
  backdrop.querySelector('.modal-close-btn').onclick = close;
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  return { backdrop, close };
}

export function showConfirm({ title = 'Confirm Action', message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const { backdrop, close } = openModal({
      title,
      contentHtml: `<p style="color:var(--text-secondary);line-height:1.6;">${escapeHtml(message)}</p>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary" id="modalCancelBtn">Cancel</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="modalConfirmBtn">${escapeHtml(confirmText)}</button>
      `
    });
    backdrop.querySelector('#modalCancelBtn').onclick = () => {
      close();
      resolve(false);
    };
    backdrop.querySelector('#modalConfirmBtn').onclick = () => {
      close();
      resolve(true);
    };
  });
}

export function showPrompt({ title, label, defaultValue = '', placeholder = '', type = 'text' }) {
  return new Promise((resolve) => {
    const { backdrop, close } = openModal({
      title,
      contentHtml: `
        <div class="form-group">
          <label class="form-label" for="promptInputField">${escapeHtml(label)}</label>
          <input id="promptInputField" class="form-control" type="${escapeHtml(type)}" value="${escapeHtml(defaultValue)}" placeholder="${escapeHtml(placeholder)}" />
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" id="promptCancelBtn">Cancel</button>
        <button type="button" class="btn btn-primary" id="promptSaveBtn">Save</button>
      `
    });
    const input = backdrop.querySelector('#promptInputField');
    setTimeout(() => input.focus(), 50);

    const submit = () => {
      const val = input.value.trim();
      close();
      resolve(val || null);
    };
    backdrop.querySelector('#promptCancelBtn').onclick = () => {
      close();
      resolve(null);
    };
    backdrop.querySelector('#promptSaveBtn').onclick = submit;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  });
}

const ICONS = {
  home: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>`,
  scan: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7V5a2 2 0 0 1 2-2h2M16 3h2a2 2 0 0 1 2 2v2M20 17v2a2 2 0 0 1-2 2h-2M8 21H6a2 2 0 0 1-2-2v-2M3 12h18"/></svg>`,
  docs: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`,
  folders: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  fav: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  ai: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.9 4.5L18.5 9l-4.6 1.5L12 15l-1.9-4.5L5.5 9l4.6-1.5z"/><path d="M5 17l.9 2.1L8 20l-2.1.9L5 23l-.9-2.1L2 20l2.1-.9z"/><path d="M19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9z"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  profile: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  moon: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  logout: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`
};

let shellRendered = false;

export function renderAppShell({ activePage, pageTitle, user }) {
  initTheme();

  if (shellRendered) {
    const nameEl = document.querySelector('.sidebar-user-name');
    const emailEl = document.querySelector('.sidebar-user-email');
    const avatarEl = document.querySelector('.sidebar-user-avatar');
    if (nameEl && user?.displayName) nameEl.textContent = user.displayName;
    if (emailEl && user?.email) emailEl.textContent = user.email;
    if (avatarEl && (user?.displayName || user?.email)) {
      avatarEl.textContent = (user.displayName || user.email)[0].toUpperCase();
    }
    return;
  }
  shellRendered = true;

  const sidebarMount = document.getElementById('sidebarMount');
  const topbarMount = document.getElementById('topbarMount');
  const bottomNavMount = document.getElementById('bottomNavMount');

  const navLinks = [
    { id: 'dashboard', label: 'Dashboard', href: 'dashboard.html', icon: ICONS.home },
    { id: 'scanner', label: 'Scan Document', href: 'scanner.html', icon: ICONS.scan },
    { id: 'documents', label: 'Documents', href: 'documents.html', icon: ICONS.docs },
    { id: 'folders', label: 'Folders', href: 'folders.html', icon: ICONS.folders },
    { id: 'favourites', label: 'Favourites', href: 'favourites.html', icon: ICONS.fav },
    { id: 'ai-assistant', label: 'AI Assistant', href: 'ai-assistant.html', icon: ICONS.ai },
    { id: 'settings', label: 'Settings & Analytics', href: 'settings.html', icon: ICONS.settings }
  ];

  if (sidebarMount) {
    sidebarMount.innerHTML = `
      <div class="brand-lockup">
        <div class="brand-logo-badge">
          <img src="assets/images/logo.png?v=11" alt="SCAN PRO" class="brand-logo-img" />
        </div>
      </div>
      <nav class="sidebar-nav" aria-label="Main navigation">
        ${navLinks
          .map(
            (n) => `
          <a href="${n.href}" class="nav-item ${activePage === n.id ? 'active' : ''}">
            ${n.icon}
            <span>${n.label}</span>
          </a>`
          )
          .join('')}
      </nav>
      <div class="sidebar-footer">
        <div class="sidebar-user-card">
          <div class="sidebar-user-avatar">
            ${escapeHtml((user?.displayName || user?.email || 'U')[0].toUpperCase())}
          </div>
          <div style="min-width:0;flex:1;">
            <div class="sidebar-user-name">${escapeHtml(user?.displayName || 'SCAN PRO User')}</div>
            <div class="sidebar-user-email">${escapeHtml(user?.email || '')}</div>
          </div>
        </div>
        <button type="button" id="sidebarLogoutBtn" class="btn btn-sm sidebar-logout-btn">
          ${ICONS.logout}
          <span>Sign Out</span>
        </button>
      </div>
    `;
    sidebarMount.querySelector('#sidebarLogoutBtn').onclick = async () => {
      const ok = await showConfirm({
        title: 'Sign Out',
        message: 'Are you sure you want to sign out of SCAN PRO?',
        confirmText: 'Sign Out'
      });
      if (ok) await logoutUser();
    };
  }

  if (topbarMount) {
    topbarMount.innerHTML = `
      <div class="topbar-left">
        <a href="dashboard.html" class="mobile-brand-mini">
          <img src="assets/icons/icon-192.png?v=11" alt="SCAN PRO" style="width:36px;height:36px;border-radius:10px;background:#ffffff;" />
          <span style="font-weight:800;font-size:0.95rem;letter-spacing:0.02em;">SCAN PRO</span>
        </a>
        <h1 class="page-heading">${escapeHtml(pageTitle)}</h1>
      </div>
      <form class="topbar-search" id="globalSearchForm" role="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="search" id="globalSearchInput" placeholder="Search documents, OCR text, tags..." aria-label="Search documents" />
      </form>
      <div class="topbar-actions">
        <button type="button" id="installPwaBtn" class="btn btn-sm btn-secondary hidden">Install App</button>
        <button type="button" id="themeToggleBtn" class="icon-btn" title="Toggle Dark Mode" aria-label="Toggle Dark Mode">
          ${ICONS.moon}
        </button>
        <a href="scanner.html" class="btn btn-sm btn-cyan topbar-scan-cta" style="display:inline-flex;">
          <span>+ Scan</span>
        </a>
      </div>
    `;

    topbarMount.querySelector('#themeToggleBtn').onclick = () => toggleTheme();

    const searchForm = topbarMount.querySelector('#globalSearchForm');
    const searchInput = topbarMount.querySelector('#globalSearchInput');
    const urlQ = new URLSearchParams(window.location.search).get('q');
    if (urlQ) searchInput.value = urlQ;

    searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = searchInput.value.trim();
      window.location.href = `documents.html${q ? `?q=${encodeURIComponent(q)}` : ''}`;
    });
  }

  // Mobile Bottom Navigation: HOME | SCAN | DOCUMENTS | FAVOURITES | PROFILE
  if (bottomNavMount) {
    bottomNavMount.innerHTML = `
      <a href="dashboard.html" class="bottom-nav-item ${activePage === 'dashboard' ? 'active' : ''}">
        ${ICONS.home}
        <span>HOME</span>
      </a>
      <a href="documents.html" class="bottom-nav-item ${activePage === 'documents' || activePage === 'folders' ? 'active' : ''}">
        ${ICONS.docs}
        <span>DOCUMENTS</span>
      </a>
      <a href="scanner.html" class="bottom-nav-item scan-cta ${activePage === 'scanner' ? 'active' : ''}">
        <div class="bottom-nav-scan-pill">${ICONS.scan}</div>
        <span>SCAN</span>
      </a>
      <a href="favourites.html" class="bottom-nav-item ${activePage === 'favourites' ? 'active' : ''}">
        ${ICONS.fav}
        <span>FAVOURITES</span>
      </a>
      <a href="settings.html" class="bottom-nav-item ${activePage === 'settings' || activePage === 'ai-assistant' ? 'active' : ''}">
        ${ICONS.profile}
        <span>PROFILE</span>
      </a>
    `;
  }

  setupOfflineBannerAndSync();
  setupPwaInstallAndSw();
}

async function setupOfflineBannerAndSync() {
  const bannerId = 'offlineSyncBanner';
  const ensureBanner = () => {
    let el = document.getElementById(bannerId);
    if (!el) {
      el = document.createElement('div');
      el.id = bannerId;
      el.className = 'offline-banner hidden';
      const main = document.querySelector('.app-main');
      if (main) main.prepend(el);
    }
    return el;
  };

  const refreshStatus = async () => {
    const banner = ensureBanner();
    const pending = await getPendingOfflineUploads().catch(() => []);
    if (!navigator.onLine) {
      banner.classList.remove('hidden');
      banner.innerHTML = `
        <span>You are offline. Scans are saved locally${pending.length ? ` (${pending.length} queued)` : ''} and will auto-sync when online.</span>
      `;
    } else if (pending.length > 0) {
      banner.classList.remove('hidden');
      banner.innerHTML = `
        <span>Syncing ${pending.length} offline scan(s) to your secure vault...</span>
        <button type="button" id="manualSyncNowBtn" class="btn btn-sm btn-cyan">Sync Now</button>
      `;
      const btn = banner.querySelector('#manualSyncNowBtn');
      if (btn) {
        btn.onclick = async () => {
          btn.disabled = true;
          btn.textContent = 'Syncing...';
          try {
            const res = await syncOfflineQueue();
            showToast(`Synced ${res.synced} document(s)`, 'success');
            refreshStatus();
          } finally {
            btn.disabled = false;
            btn.textContent = 'Sync Now';
          }
        };
      }
      const res = await syncOfflineQueue();
      if (res.synced > 0) {
        showToast(`Automatically synced ${res.synced} offline scan(s)!`, 'success');
        window.dispatchEvent(new CustomEvent('scanpro:synced'));
      }
      if (res.remaining === 0) {
        banner.classList.add('hidden');
      }
    } else {
      banner.classList.add('hidden');
    }
  };

  window.addEventListener('online', refreshStatus);
  window.addEventListener('offline', refreshStatus);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (evt) => {
      if (evt.data?.type === 'TRIGGER_OFFLINE_SYNC') {
        refreshStatus();
      }
    });
  }
  refreshStatus();
}

let deferredPrompt = null;
function setupPwaInstallAndSw() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./service-worker.js').catch((err) => {
      console.warn('[SCAN PRO] Service worker registration skipped:', err.message);
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    const btn = document.getElementById('installPwaBtn');
    if (btn) {
      btn.classList.remove('hidden');
      btn.onclick = async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        await deferredPrompt.userChoice;
        deferredPrompt = null;
        btn.classList.add('hidden');
      };
    }
  });
}

export function renderDocCard(doc, { onOpen, onFavourite, onAction } = {}) {
  const thumbHtml = doc.thumbnail_data
    ? `<img src="${doc.thumbnail_data}" alt="${escapeHtml(doc.title)}" loading="lazy" />`
    : `<div style="display:flex;flex-direction:column;align-items:center;gap:6px;color:var(--royal-600);">
         <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
         <span style="font-size:0.75rem;font-weight:700;">${escapeHtml((doc.file_type || 'DOC').toUpperCase())}</span>
       </div>`;

  const card = document.createElement('div');
  card.className = 'doc-card';
  card.innerHTML = `
    <div class="doc-thumb">
      ${thumbHtml}
      <span class="doc-type-pill">${escapeHtml((doc.file_type || 'pdf').toUpperCase())}${doc.is_encrypted ? ' 🔒' : ''}</span>
      <button type="button" class="doc-fav-btn ${doc.is_favourite ? 'active' : ''}" title="Toggle Favourite" aria-label="Toggle Favourite">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="${doc.is_favourite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
      </button>
    </div>
    <div class="doc-body">
      <div class="doc-title" title="${escapeHtml(doc.title)}">${escapeHtml(doc.title)}</div>
      <div class="doc-meta">
        <span>${escapeHtml(doc.category || 'Other')}</span>
        <span>${formatBytes(doc.file_size)}</span>
      </div>
      <div class="doc-meta">
        <span>${formatDate(doc.created_at)}</span>
        <span>${doc.page_count || 1} pg${(doc.page_count || 1) > 1 ? 's' : ''}</span>
      </div>
      <div class="doc-actions">
        <button type="button" class="btn btn-sm btn-secondary doc-open-btn" style="flex:1;">Open</button>
        <button type="button" class="btn btn-sm btn-ghost doc-more-btn" aria-label="Document actions">•••</button>
      </div>
    </div>
  `;

  card.querySelector('.doc-thumb').addEventListener('click', (e) => {
    if (e.target.closest('.doc-fav-btn')) return;
    onOpen?.(doc);
  });
  card.querySelector('.doc-title').onclick = () => onOpen?.(doc);
  card.querySelector('.doc-open-btn').onclick = () => onOpen?.(doc);
  card.querySelector('.doc-fav-btn').onclick = (e) => {
    e.stopPropagation();
    onFavourite?.(doc);
  };
  card.querySelector('.doc-more-btn').onclick = (e) => {
    e.stopPropagation();
    onAction?.(doc);
  };

  return card;
}
