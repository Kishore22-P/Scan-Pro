/**
 * SCAN PRO — Document Library, Favourites, Trash & Multi-PDF Merge
 */

import { apiDownloadBlob, apiFetch } from './api.js';
import { openUploadDocumentModal } from './dashboard.js';
import {
  arrayBufferToBase64,
  mergePdfBuffers,
  openDocumentPreviewModal,
  openPdfEditorModal,
  shareDocument,
  triggerBlobDownload
} from './pdf-tools.js';
import { searchDocuments } from './search.js';
import {
  CATEGORIES,
  escapeHtml,
  openModal,
  renderDocCard,
  showConfirm,
  showPrompt,
  showToast
} from './ui.js';

export async function initDocumentsPage({ favouritesOnly = false } = {}) {
  const urlParams = new URLSearchParams(window.location.search);

  const state = {
    q: urlParams.get('q') || '',
    category: urlParams.get('category') || 'all',
    folderId: urlParams.get('folderId') || '',
    fileType: 'all',
    dateFrom: '',
    dateTo: '',
    favourite: favouritesOnly || urlParams.get('favourite') === '1',
    trashed: false,
    sort: 'newest',
    mergeMode: false,
    mergeSelectedIds: new Set()
  };

  let foldersCache = [];
  let docsCache = [];

  const grid = document.getElementById('documentsGrid');
  const searchInput = document.getElementById('docFilterSearch');
  const categorySel = document.getElementById('docFilterCategory');
  const typeSel = document.getElementById('docFilterType');
  const sortSel = document.getElementById('docFilterSort');
  const dateFromInput = document.getElementById('docFilterDateFrom');
  const dateToInput = document.getElementById('docFilterDateTo');
  const trashToggleBtn = document.getElementById('toggleTrashBtn');
  const uploadBtn = document.getElementById('libUploadBtn');
  const mergeModeBtn = document.getElementById('toggleMergeModeBtn');
  const mergeExecuteBtn = document.getElementById('executeMergeBtn');

  if (categorySel) {
    categorySel.innerHTML =
      `<option value="all">All Categories</option>` +
      CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    categorySel.value = state.category;
  }
  if (searchInput) searchInput.value = state.q;

  async function loadFolders() {
    try {
      const res = await apiFetch('api/folders');
      foldersCache = res.folders || [];
    } catch {
      foldersCache = [];
    }
  }

  let debounceTimer = null;
  const triggerReload = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(fetchAndRender, 200);
  };

  searchInput?.addEventListener('input', () => {
    state.q = searchInput.value;
    triggerReload();
  });
  categorySel?.addEventListener('change', () => {
    state.category = categorySel.value;
    fetchAndRender();
  });
  typeSel?.addEventListener('change', () => {
    state.fileType = typeSel.value;
    fetchAndRender();
  });
  sortSel?.addEventListener('change', () => {
    state.sort = sortSel.value;
    fetchAndRender();
  });
  dateFromInput?.addEventListener('change', () => {
    state.dateFrom = dateFromInput.value;
    fetchAndRender();
  });
  dateToInput?.addEventListener('change', () => {
    state.dateTo = dateToInput.value;
    fetchAndRender();
  });

  trashToggleBtn?.addEventListener('click', () => {
    state.trashed = !state.trashed;
    trashToggleBtn.classList.toggle('btn-danger', state.trashed);
    trashToggleBtn.classList.toggle('btn-secondary', !state.trashed);
    trashToggleBtn.textContent = state.trashed ? 'Viewing Trash (Back)' : 'Trash';
    fetchAndRender();
  });

  uploadBtn?.addEventListener('click', () => {
    openUploadDocumentModal({ onUploaded: fetchAndRender });
  });

  mergeModeBtn?.addEventListener('click', () => {
    state.mergeMode = !state.mergeMode;
    state.mergeSelectedIds.clear();
    mergeModeBtn.classList.toggle('btn-primary', state.mergeMode);
    mergeModeBtn.classList.toggle('btn-secondary', !state.mergeMode);
    mergeExecuteBtn?.classList.toggle('hidden', !state.mergeMode);
    if (state.mergeMode) {
      showToast('Select 2 or more PDF files to merge', 'info');
    }
    renderList();
  });

  mergeExecuteBtn?.addEventListener('click', async () => {
    const ids = Array.from(state.mergeSelectedIds);
    if (ids.length < 2) return showToast('Select at least 2 PDF files to merge', 'warning');

    const title = await showPrompt({
      title: 'Merge PDFs',
      label: 'Merged PDF Title',
      defaultValue: `Merged_${new Date().toISOString().slice(0, 10)}`
    });
    if (!title) return;

    mergeExecuteBtn.disabled = true;
    mergeExecuteBtn.textContent = 'Merging...';
    try {
      const buffers = [];
      for (const id of ids) {
        const blob = await apiDownloadBlob(id, false);
        buffers.push(await blob.arrayBuffer());
      }
      const mergedBytes = await mergePdfBuffers(buffers);
      await apiFetch('api/upload', {
        method: 'POST',
        body: {
          title,
          originalFilename: `${title}.pdf`,
          fileBase64: arrayBufferToBase64(mergedBytes),
          category: 'Other',
          pageCount: ids.length
        }
      });
      showToast('PDFs merged & saved to library!', 'success');
      state.mergeMode = false;
      state.mergeSelectedIds.clear();
      mergeExecuteBtn.classList.add('hidden');
      mergeModeBtn?.classList.remove('btn-primary');
      mergeModeBtn?.classList.add('btn-secondary');
      await fetchAndRender();
    } catch (err) {
      showToast(err.message || 'Merge failed', 'error');
    } finally {
      mergeExecuteBtn.disabled = false;
      mergeExecuteBtn.textContent = 'Merge Selected PDFs';
    }
  });

  async function fetchAndRender() {
    if (!grid) return;
    grid.innerHTML = Array(4)
      .fill(`<div class="card skeleton" style="height:240px;"></div>`)
      .join('');
    try {
      docsCache = await searchDocuments(state);
      renderList();
    } catch (err) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  function renderList() {
    grid.innerHTML = '';
    if (!docsCache.length) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <div class="empty-state-icon">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
          </div>
          <h3>${state.trashed ? 'Trash is Empty' : state.favourite ? 'No Favourite Documents' : 'No Matching Documents'}</h3>
          <p>${state.trashed ? 'Deleted documents appear here so you can restore them anytime.' : 'Scan a document with your camera or upload PDF/image files.'}</p>
          ${!state.trashed ? '<a href="scanner.html" class="btn btn-primary btn-sm">Scan Document</a>' : ''}
        </div>
      `;
      return;
    }

    docsCache.forEach((doc) => {
      if (state.mergeMode && doc.file_type !== 'pdf') return;

      const card = renderDocCard(doc, {
        onOpen: (d) => {
          if (state.mergeMode) {
            toggleMergeSelection(d.id, card);
          } else if (!state.trashed) {
            openDocumentPreviewModal(d, { onUpdated: fetchAndRender });
          }
        },
        onFavourite: async (d) => {
          try {
            await apiFetch('api/documents', {
              method: 'PATCH',
              body: { id: d.id, isFavourite: !d.is_favourite }
            });
            fetchAndRender();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
        onAction: (d) => openDocActionMenu(d)
      });

      if (state.mergeMode) {
        const selected = state.mergeSelectedIds.has(doc.id);
        card.style.borderColor = selected ? 'var(--cyan-500)' : '';
        card.style.boxShadow = selected ? '0 0 0 3px rgba(6,182,212,0.28)' : '';
      }
      grid.appendChild(card);
    });
  }

  function toggleMergeSelection(docId, card) {
    if (state.mergeSelectedIds.has(docId)) {
      state.mergeSelectedIds.delete(docId);
    } else {
      state.mergeSelectedIds.add(docId);
    }
    const sel = state.mergeSelectedIds.has(docId);
    card.style.borderColor = sel ? 'var(--cyan-500)' : '';
    card.style.boxShadow = sel ? '0 0 0 3px rgba(6,182,212,0.28)' : '';
    if (mergeExecuteBtn) {
      mergeExecuteBtn.textContent = `Merge Selected (${state.mergeSelectedIds.size})`;
    }
  }

  function openDocActionMenu(doc) {
    if (state.trashed) {
      const { backdrop, close } = openModal({
        title: doc.title,
        contentHtml: `
          <div class="list-stack">
            <button type="button" class="btn btn-primary" id="actRestoreBtn">Restore Document</button>
            <button type="button" class="btn btn-danger" id="actPermDeleteBtn">Delete Permanently</button>
          </div>
        `
      });
      backdrop.querySelector('#actRestoreBtn').onclick = async () => {
        close();
        try {
          await apiFetch('api/documents', { method: 'PATCH', body: { id: doc.id, restore: true } });
          showToast('Document restored!', 'success');
          fetchAndRender();
        } catch (err) {
          showToast(err.message || 'Could not restore document', 'error');
        }
      };
      backdrop.querySelector('#actPermDeleteBtn').onclick = async () => {
        close();
        const ok = await showConfirm({
          title: 'Delete Permanently',
          message: `Permanently delete "${doc.title}"? This cannot be undone.`,
          confirmText: 'Delete Forever',
          danger: true
        });
        if (!ok) return;
        try {
          await apiFetch(`api/documents?id=${encodeURIComponent(doc.id)}&permanent=1`, { method: 'DELETE' });
          showToast('Document permanently deleted', 'success');
          fetchAndRender();
        } catch (err) {
          showToast(err.message || 'Could not delete document', 'error');
        }
      };
      return;
    }

    const { backdrop, close } = openModal({
      title: doc.title,
      contentHtml: `
        <div class="list-stack">
          <button type="button" class="btn btn-secondary" id="actPreviewBtn">Preview / View</button>
          ${doc.file_type === 'pdf' ? '<button type="button" class="btn btn-secondary" id="actPdfEditBtn">PDF Editor (Rotate / Reorder / Split / Compress / Password)</button>' : ''}
          <button type="button" class="btn btn-secondary" id="actRenameBtn">Rename Document</button>
          <button type="button" class="btn btn-secondary" id="actMoveBtn">Move to Folder</button>
          <button type="button" class="btn btn-secondary" id="actCopyBtn">Make a Copy</button>
          <button type="button" class="btn btn-secondary" id="actMetaBtn">Edit Category & Tags</button>
          <button type="button" class="btn btn-secondary" id="actReminderBtn">Set Expiry / Reminder</button>
          <button type="button" class="btn btn-secondary" id="actDownloadBtn">Download</button>
          <button type="button" class="btn btn-secondary" id="actShareBtn">Share</button>
          <button type="button" class="btn btn-danger" id="actTrashBtn">Move to Trash</button>
        </div>
      `
    });

    backdrop.querySelector('#actPreviewBtn').onclick = () => {
      close();
      openDocumentPreviewModal(doc, { onUpdated: fetchAndRender });
    };
    backdrop.querySelector('#actPdfEditBtn')?.addEventListener('click', () => {
      close();
      openPdfEditorModal(doc, { onSaved: fetchAndRender });
    });
    backdrop.querySelector('#actRenameBtn').onclick = async () => {
      close();
      const newName = await showPrompt({
        title: 'Rename Document',
        label: 'Document Title',
        defaultValue: doc.title
      });
      if (!newName) return;
      try {
        await apiFetch('api/documents', { method: 'PATCH', body: { id: doc.id, title: newName } });
        showToast('Document renamed', 'success');
        fetchAndRender();
      } catch (err) {
        showToast(err.message || 'Could not rename document', 'error');
      }
    };
    backdrop.querySelector('#actMoveBtn').onclick = () => {
      close();
      openMoveOrCopyModal(doc, 'move');
    };
    backdrop.querySelector('#actCopyBtn').onclick = () => {
      close();
      openMoveOrCopyModal(doc, 'copy');
    };
    backdrop.querySelector('#actMetaBtn').onclick = () => {
      close();
      openCategoryTagsModal(doc);
    };
    backdrop.querySelector('#actReminderBtn').onclick = () => {
      close();
      openCreateReminderModal(doc);
    };
    backdrop.querySelector('#actDownloadBtn').onclick = async () => {
      close();
      try {
        const blob = await apiDownloadBlob(doc.id, true);
        triggerBlobDownload(blob, `${doc.title}.${doc.file_type}`);
      } catch (err) {
        showToast(err.message || 'Download failed', 'error');
      }
    };
    backdrop.querySelector('#actShareBtn').onclick = () => {
      close();
      shareDocument(doc);
    };
    backdrop.querySelector('#actTrashBtn').onclick = async () => {
      close();
      const ok = await showConfirm({
        title: 'Move to Trash',
        message: `Move "${doc.title}" to Trash? You can restore it later.`,
        confirmText: 'Move to Trash',
        danger: true
      });
      if (!ok) return;
      try {
        await apiFetch(`api/documents?id=${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
        showToast('Moved to Trash', 'info');
        fetchAndRender();
      } catch (err) {
        showToast(err.message || 'Could not move document to Trash', 'error');
      }
    };
  }

  function openMoveOrCopyModal(doc, actionMode) {
    const { backdrop, close } = openModal({
      title: `${actionMode === 'copy' ? 'Copy' : 'Move'} "${doc.title}"`,
      contentHtml: `
        <div class="form-group">
          <label class="form-label">Select Destination Folder</label>
          <select id="destFolderSelect" class="form-control">
            <option value="root">Root (No Folder)</option>
            ${foldersCache.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('')}
          </select>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" id="mcCancelBtn">Cancel</button>
        <button type="button" class="btn btn-primary" id="mcConfirmBtn">${actionMode === 'copy' ? 'Copy Here' : 'Move Here'}</button>
      `
    });
    backdrop.querySelector('#mcCancelBtn').onclick = close;
    backdrop.querySelector('#mcConfirmBtn').onclick = async () => {
      const btn = backdrop.querySelector('#mcConfirmBtn');
      const folderId = backdrop.querySelector('#destFolderSelect').value;
      btn.disabled = true;
      try {
        if (actionMode === 'copy') {
          await apiFetch('api/documents', {
            method: 'POST',
            body: { action: 'copy', id: doc.id, folderId }
          });
          showToast('Document copied!', 'success');
        } else {
          await apiFetch('api/documents', {
            method: 'PATCH',
            body: { id: doc.id, folderId }
          });
          showToast('Document moved!', 'success');
        }
        close();
        fetchAndRender();
      } catch (err) {
        showToast(err.message || 'Operation failed', 'error');
        btn.disabled = false;
      }
    };
  }

  function openCategoryTagsModal(doc) {
    const { backdrop, close } = openModal({
      title: 'Category & Tags',
      contentHtml: `
        <div class="form-group">
          <label class="form-label">Category</label>
          <select id="editDocCat" class="form-control">
            ${CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${c === doc.category ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Tags (comma separated)</label>
          <input type="text" id="editDocTags" class="form-control" value="${escapeHtml((doc.tags || []).join(', '))}" />
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" id="ctCancelBtn">Cancel</button>
        <button type="button" class="btn btn-primary" id="ctSaveBtn">Save</button>
      `
    });
    backdrop.querySelector('#ctCancelBtn').onclick = close;
    backdrop.querySelector('#ctSaveBtn').onclick = async () => {
      const btn = backdrop.querySelector('#ctSaveBtn');
      const category = backdrop.querySelector('#editDocCat').value;
      const tags = backdrop
        .querySelector('#editDocTags')
        .value.split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      btn.disabled = true;
      try {
        await apiFetch('api/documents', { method: 'PATCH', body: { id: doc.id, category, tags } });
        showToast('Updated metadata', 'success');
        close();
        fetchAndRender();
      } catch (err) {
        showToast(err.message || 'Could not update metadata', 'error');
        btn.disabled = false;
      }
    };
  }

  function openCreateReminderModal(doc) {
    const defaultDate = doc.detected_expiry_date ? `${doc.detected_expiry_date}T09:00` : '';
    const { backdrop, close } = openModal({
      title: 'Set Document Reminder',
      contentHtml: `
        <div class="form-group">
          <label class="form-label">Reminder Title</label>
          <input type="text" id="remTitle" class="form-control" value="${escapeHtml(doc.title)} Expiry" />
        </div>
        <div class="form-group">
          <label class="form-label">Remind Date & Time</label>
          <input type="datetime-local" id="remDateTime" class="form-control" value="${escapeHtml(defaultDate)}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Notes</label>
          <textarea id="remNotes" class="form-control" placeholder="Optional notes..."></textarea>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" id="remCancelBtn">Cancel</button>
        <button type="button" class="btn btn-primary" id="remSaveBtn">Create Reminder</button>
      `
    });
    backdrop.querySelector('#remCancelBtn').onclick = close;
    backdrop.querySelector('#remSaveBtn').onclick = async () => {
      const btn = backdrop.querySelector('#remSaveBtn');
      const title = backdrop.querySelector('#remTitle').value.trim();
      const dt = backdrop.querySelector('#remDateTime').value;
      const notes = backdrop.querySelector('#remNotes').value.trim();
      if (!title || !dt) return showToast('Title and date are required', 'warning');
      btn.disabled = true;
      try {
        await apiFetch('api/reminders', {
          method: 'POST',
          body: {
            documentId: doc.id,
            title,
            remindAt: new Date(dt).toISOString(),
            expiryDate: dt.slice(0, 10),
            reminderType: 'expiry',
            notes
          }
        });
        showToast('Reminder scheduled!', 'success');
        close();
      } catch (err) {
        showToast(err.message || 'Could not schedule reminder', 'error');
        btn.disabled = false;
      }
    };
  }

  await loadFolders();
  await fetchAndRender();
  window.addEventListener('scanpro:synced', fetchAndRender);
}
