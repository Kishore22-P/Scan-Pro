/**
 * SCAN PRO — Dashboard Module
 */

import { apiFetch } from './api.js';
import {
  arrayBufferToBase64,
  imagesToPdfBlob,
  loadExternalScript,
  openDocumentPreviewModal
} from './pdf-tools.js';
import {
  CATEGORIES,
  escapeHtml,
  formatBytes,
  formatDate,
  openModal,
  renderDocCard,
  showPrompt,
  showToast
} from './ui.js';

let storageChart = null;

export async function initDashboard() {
  bindQuickActions();
  await loadDashboardData();
  window.addEventListener('scanpro:synced', loadDashboardData);
}

function bindQuickActions() {
  document.getElementById('qaScanBtn')?.addEventListener('click', () => {
    window.location.href = 'scanner.html';
  });

  document.getElementById('qaUploadBtn')?.addEventListener('click', () => {
    openUploadDocumentModal({ onUploaded: loadDashboardData });
  });

  document.getElementById('qaImportPdfBtn')?.addEventListener('click', () => {
    openUploadDocumentModal({ accept: '.pdf,application/pdf', title: 'Import PDF', onUploaded: loadDashboardData });
  });

  document.getElementById('qaNewFolderBtn')?.addEventListener('click', async () => {
    const name = await showPrompt({
      title: 'Create New Folder',
      label: 'Folder Name',
      placeholder: 'e.g. Tax Returns 2026'
    });
    if (!name) return;
    try {
      await apiFetch('api/folders', { method: 'POST', body: { name } });
      showToast(`Folder "${name}" created`, 'success');
      loadDashboardData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

export async function openUploadDocumentModal({ accept = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png', title = 'Upload Document', onUploaded } = {}) {
  let folders = [];
  try {
    const fRes = await apiFetch('api/folders');
    folders = fRes.folders || [];
  } catch {
    // Non-blocking
  }

  const { backdrop, close } = openModal({
    title,
    contentHtml: `
      <form id="quickUploadForm">
        <div class="form-group">
          <label class="form-label">Select File(s) (PDF, JPG, JPEG, PNG — select multiple images to combine into one PDF)</label>
          <input type="file" id="uploadFileInput" class="form-control" accept="${escapeHtml(accept)}" multiple required />
        </div>
        <div class="form-group">
          <label class="form-label">Document Title</label>
          <input type="text" id="uploadTitleInput" class="form-control" placeholder="Auto-filled from filename" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
          <div class="form-group">
            <label class="form-label">Category</label>
            <select id="uploadCategorySelect" class="form-control">
              ${CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Folder</label>
            <select id="uploadFolderSelect" class="form-control">
              <option value="">Root (No Folder)</option>
              ${folders.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Tags (comma separated)</label>
          <input type="text" id="uploadTagsInput" class="form-control" placeholder="e.g. urgent, 2026, official" />
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="upCancelBtn">Cancel</button>
      <button type="button" class="btn btn-primary" id="upSubmitBtn">Upload Securely</button>
    `
  });

  backdrop.querySelector('#upCancelBtn').onclick = close;
  const fileInput = backdrop.querySelector('#uploadFileInput');
  const titleInput = backdrop.querySelector('#uploadTitleInput');

  fileInput.onchange = () => {
    if (fileInput.files?.length && !titleInput.value.trim()) {
      titleInput.value = fileInput.files[0].name.replace(/\.[^.]+$/, '');
    }
  };

  backdrop.querySelector('#upSubmitBtn').onclick = async () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return showToast('Please select a file to upload', 'warning');

    const btn = backdrop.querySelector('#upSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Uploading...';

    try {
      const docTitle = titleInput.value.trim() || files[0].name.replace(/\.[^.]+$/, '');
      const category = backdrop.querySelector('#uploadCategorySelect').value;
      const folderId = backdrop.querySelector('#uploadFolderSelect').value || null;
      const tags = backdrop
        .querySelector('#uploadTagsInput')
        .value.split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const allImages = files.every((f) => f.type.startsWith('image/'));
      if (files.length > 1 && !allImages) {
        throw new Error('Select a single PDF file or multiple JPG/PNG images to combine into one PDF.');
      }

      let fileBase64;
      let originalFilename = files[0].name;
      let pageCount = 1;
      let thumbnailData = null;

      if (files.length > 1 && allImages) {
        // Combine multiple images into one PDF automatically
        const dataUrls = await Promise.all(files.map(readAsDataUrl));
        let pdfBlob = await imagesToPdfBlob(dataUrls, { quality: 0.85 });
        if (pdfBlob.size > 3_100_000) {
          pdfBlob = await imagesToPdfBlob(dataUrls, { quality: 0.65 });
        }
        if (pdfBlob.size > 3_100_000) {
          pdfBlob = await imagesToPdfBlob(dataUrls, { quality: 0.5 });
        }
        fileBase64 = arrayBufferToBase64(await pdfBlob.arrayBuffer());
        originalFilename = `${docTitle}.pdf`;
        pageCount = files.length;
        thumbnailData = await makeThumb(dataUrls[0]);
      } else {
        const file = files[0];
        const ab = await file.arrayBuffer();
        if (ab.byteLength > 3_150_000) {
          throw new Error('File exceeds the 3 MB cloud upload limit. Compress or split the file first.');
        }
        fileBase64 = arrayBufferToBase64(ab);
        if (file.type.startsWith('image/')) {
          const dataUrl = await readAsDataUrl(file);
          thumbnailData = await makeThumb(dataUrl);
        }
      }

      const res = await apiFetch('api/upload', {
        method: 'POST',
        body: {
          title: docTitle,
          originalFilename,
          fileBase64,
          folderId,
          category,
          tags,
          pageCount,
          thumbnailData,
          isScanned: false,
          source: 'upload'
        }
      });

      if (res.duplicates?.length) {
        showToast('Uploaded! Duplicate file hash detected in your library.', 'warning', 4500);
      } else {
        showToast('Document uploaded securely!', 'success');
      }
      close();
      onUploaded?.();
    } catch (err) {
      showToast(err.message || 'Upload failed', 'error');
      btn.disabled = false;
      btn.textContent = 'Upload Securely';
    }
  };
}

async function loadDashboardData() {
  try {
    const data = await apiFetch('api/analytics');
    const s = data.stats || {};

    document.getElementById('statTotalDocs').textContent = s.total_documents ?? 0;
    document.getElementById('statTotalFolders').textContent = s.total_folders ?? 0;
    document.getElementById('statStorageUsed').textContent = formatBytes(s.storage_used_bytes || 0);
    document.getElementById('statScannedMonth').textContent = s.scanned_this_month ?? 0;

    renderDocSection('recentScannedContainer', data.recentScanned || [], 'No scanned documents yet', true);
    renderDocSection('recentOpenedContainer', data.recentOpened || [], 'No recently opened documents');
    renderDocSection('favouritesContainer', data.favourites || [], 'Star important documents for quick access');
    renderCategories(data.byCategory || []);
    renderExpirations(data.upcomingExpirations || []);
    await renderStorageUsageChart(data.stats, data.byCategory || []);
  } catch (err) {
    document.getElementById('statTotalDocs').textContent = '0';
    document.getElementById('statTotalFolders').textContent = '0';
    document.getElementById('statStorageUsed').textContent = '0 B';
    document.getElementById('statScannedMonth').textContent = '0';
    renderDocSection('recentScannedContainer', [], 'No scanned documents yet', true);
    renderDocSection('recentOpenedContainer', [], 'No recently opened documents');
    renderDocSection('favouritesContainer', [], 'Star important documents for quick access');
    renderCategories([]);
    renderExpirations([]);
    await renderStorageUsageChart({ storage_used_bytes: 0, storage_quota_bytes: 5 * 1024 * 1024 * 1024 }, []);
    showToast(err.message || 'Failed to load dashboard data', err.status === 503 ? 'warning' : 'error', 6000);
  }
}

function renderDocSection(containerId, docs, emptyMsg, showScanBtn = false) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = '';

  if (!docs.length) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;padding:28px 16px;">
        <p style="margin-bottom:${showScanBtn ? '12px' : '0'};">${escapeHtml(emptyMsg)}</p>
        ${showScanBtn ? '<a href="scanner.html" class="btn btn-sm btn-primary">Scan First Document</a>' : ''}
      </div>
    `;
    return;
  }

  docs.forEach((doc) => {
    const card = renderDocCard(doc, {
      onOpen: (d) => openDocumentPreviewModal(d, { onUpdated: loadDashboardData }),
      onFavourite: async (d) => {
        try {
          await apiFetch('api/documents', {
            method: 'PATCH',
            body: { id: d.id, isFavourite: !d.is_favourite }
          });
          loadDashboardData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
      onAction: () => {
        window.location.href = `documents.html?q=${encodeURIComponent(doc.title)}`;
      }
    });
    container.appendChild(card);
  });
}

function renderCategories(byCategory) {
  const el = document.getElementById('dashboardCategories');
  if (!el) return;
  const counts = new Map(byCategory.map((c) => [c.category, c.count]));
  el.innerHTML = CATEGORIES.map((cat) => {
    const count = counts.get(cat) || 0;
    return `
      <a href="documents.html?category=${encodeURIComponent(cat)}" class="category-chip">
        <span>${escapeHtml(cat)}</span>
        <span class="badge">${count}</span>
      </a>
    `;
  }).join('');
}

function renderExpirations(items) {
  const el = document.getElementById('upcomingExpirationsList');
  if (!el) return;
  if (!items.length) {
    el.innerHTML = `<p style="font-size:0.86rem;color:var(--text-muted);">No upcoming document expirations or reminders.</p>`;
    return;
  }
  const now = Date.now();
  el.innerHTML = items
    .map((r) => {
      const due = new Date(r.remind_at).getTime();
      const isExpired = due < now;
      return `
        <div class="list-row">
          <div style="min-width:0;">
            <div style="font-weight:600;font-size:0.88rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.title)}</div>
            <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(r.document_title || r.category || 'Reminder')} • ${formatDate(r.remind_at)}</div>
          </div>
          <span class="badge ${isExpired ? 'badge-danger' : 'badge-warn'}">${isExpired ? 'Expired' : 'Upcoming'}</span>
        </div>
      `;
    })
    .join('');
}

async function renderStorageUsageChart(stats, byCategory) {
  const canvas = document.getElementById('dashboardStorageChart');
  const summaryEl = document.getElementById('storageQuotaText');
  if (!canvas || !summaryEl) return;

  const used = Number(stats?.storage_used_bytes || 0);
  const quota = Number(stats?.storage_quota_bytes || 5 * 1024 * 1024 * 1024);
  summaryEl.textContent = `${formatBytes(used)} of ${formatBytes(quota)} used`;

  await loadExternalScript('https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js');
  if (storageChart) storageChart.destroy();

  const labels = byCategory.length ? byCategory.map((c) => c.category) : ['Available Space'];
  const values = byCategory.length
    ? byCategory.map((c) => Math.max(1, Math.round(Number(c.bytes) / 1024)))
    : [1];
  const palette = ['#7C3AED', '#DB2777', '#4C1D95', '#10B981', '#F59E0B', '#6366F1', '#EC4899', '#14B8A6', '#64748B'];

  storageChart = new window.Chart(canvas, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data: values,
          backgroundColor: byCategory.length ? palette.slice(0, labels.length) : ['rgba(148,163,184,0.25)'],
          borderWidth: 0
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '68%',
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } }
      }
    }
  });
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Failed to read file'));
    r.readAsDataURL(file);
  });
}

async function makeThumb(dataUrl) {
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = dataUrl;
  });
  const c = document.createElement('canvas');
  c.width = 240;
  c.height = Math.round((img.height / img.width) * 240);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.65);
}
