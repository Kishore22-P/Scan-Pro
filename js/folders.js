/**
 * SCAN PRO — Folders Management Module
 */

import { apiFetch } from './api.js';
import { openDocumentPreviewModal } from './pdf-tools.js';
import {
  escapeHtml,
  formatBytes,
  openModal,
  renderDocCard,
  showConfirm,
  showPrompt,
  showToast
} from './ui.js';

export async function initFoldersPage() {
  const foldersGrid = document.getElementById('foldersGrid');
  const folderDocsSection = document.getElementById('folderDocsSection');
  const folderDocsTitle = document.getElementById('folderDocsTitle');
  const folderDocsGrid = document.getElementById('folderDocsGrid');
  const createBtn = document.getElementById('createFolderBtn');

  let activeFolder = null;

  createBtn?.addEventListener('click', () => openCreateFolderModal());

  function openCreateFolderModal() {
    const colors = ['#1D4ED8', '#06B6D4', '#0B1F3A', '#10B981', '#F59E0B', '#6366F1', '#EF4444'];
    const { backdrop, close } = openModal({
      title: 'Create New Folder',
      contentHtml: `
        <div class="form-group">
          <label class="form-label">Folder Name</label>
          <input type="text" id="newFolderName" class="form-control" placeholder="e.g. Medical Records" required />
        </div>
        <div class="form-group">
          <label class="form-label">Folder Color</label>
          <div style="display:flex;gap:10px;flex-wrap:wrap;" id="colorPickerRow">
            ${colors
              .map(
                (c, i) => `
              <button type="button" class="color-dot" data-color="${c}" style="width:34px;height:34px;border-radius:50%;border:3px solid ${i === 0 ? 'var(--text-primary)' : 'transparent'};background:${c};cursor:pointer;"></button>
            `
              )
              .join('')}
          </div>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" id="cfCancelBtn">Cancel</button>
        <button type="button" class="btn btn-primary" id="cfSaveBtn">Create Folder</button>
      `
    });

    let selectedColor = colors[0];
    backdrop.querySelectorAll('.color-dot').forEach((dot) => {
      dot.onclick = () => {
        selectedColor = dot.dataset.color;
        backdrop.querySelectorAll('.color-dot').forEach((d) => (d.style.borderColor = 'transparent'));
        dot.style.borderColor = 'var(--text-primary)';
      };
    });

    backdrop.querySelector('#cfCancelBtn').onclick = close;
    backdrop.querySelector('#cfSaveBtn').onclick = async () => {
      const name = backdrop.querySelector('#newFolderName').value.trim();
      if (!name) return showToast('Folder name is required', 'warning');
      try {
        await apiFetch('api/folders', {
          method: 'POST',
          body: { name, color: selectedColor }
        });
        showToast(`Folder "${name}" created`, 'success');
        close();
        loadFolders();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  async function loadFolders() {
    foldersGrid.innerHTML = `<div class="card skeleton" style="height:84px;"></div><div class="card skeleton" style="height:84px;"></div>`;
    try {
      const res = await apiFetch('api/folders');
      const folders = res.folders || [];
      foldersGrid.innerHTML = '';

      if (!folders.length) {
        foldersGrid.innerHTML = `
          <div class="empty-state" style="grid-column:1/-1;">
            <h3>No Folders Yet</h3>
            <p>Organize your scans and PDFs into dedicated folders.</p>
            <button type="button" class="btn btn-primary btn-sm" id="emptyNewFolderBtn">+ Create Folder</button>
          </div>
        `;
        foldersGrid.querySelector('#emptyNewFolderBtn')?.addEventListener('click', openCreateFolderModal);
        return;
      }

      folders.forEach((f) => {
        const card = document.createElement('div');
        card.className = 'card card-interactive folder-card';
        card.innerHTML = `
          <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1;">
            <div class="folder-icon-wrap" style="background:${escapeHtml(f.color || '#1D4ED8')};">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
            </div>
            <div style="min-width:0;">
              <div style="font-weight:700;font-size:0.96rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(f.name)}</div>
              <div style="font-size:0.78rem;color:var(--text-muted);">${f.document_count} file${f.document_count === 1 ? '' : 's'} • ${formatBytes(f.total_size_bytes)}</div>
            </div>
          </div>
          <div style="display:flex;gap:4px;">
            <button type="button" class="icon-btn rename-btn" title="Rename Folder" style="width:34px;height:34px;">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
            </button>
            <button type="button" class="icon-btn delete-btn" title="Delete Folder" style="width:34px;height:34px;color:var(--danger);">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
            </button>
          </div>
        `;

        card.onclick = (e) => {
          if (e.target.closest('.rename-btn') || e.target.closest('.delete-btn')) return;
          openFolderContents(f);
        };
        card.querySelector('.rename-btn').onclick = async () => {
          const newName = await showPrompt({
            title: 'Rename Folder',
            label: 'New Folder Name',
            defaultValue: f.name
          });
          if (!newName) return;
          try {
            await apiFetch('api/folders', { method: 'PATCH', body: { id: f.id, name: newName } });
            showToast('Folder renamed', 'success');
            loadFolders();
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
        card.querySelector('.delete-btn').onclick = async () => {
          const ok = await showConfirm({
            title: 'Delete Folder',
            message: `Delete folder "${f.name}"? Documents inside will be safely moved to Root.`,
            confirmText: 'Delete Folder',
            danger: true
          });
          if (!ok) return;
          try {
            await apiFetch(`api/folders?id=${encodeURIComponent(f.id)}`, { method: 'DELETE' });
            showToast('Folder deleted (documents moved to Root)', 'info');
            if (activeFolder?.id === f.id) {
              folderDocsSection.classList.add('hidden');
              activeFolder = null;
            }
            loadFolders();
          } catch (err) {
            showToast(err.message || 'Could not delete folder', 'error');
          }
        };
        foldersGrid.appendChild(card);
      });
    } catch (err) {
      foldersGrid.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
    }
  }

  async function openFolderContents(folder) {
    activeFolder = folder;
    folderDocsSection.classList.remove('hidden');
    folderDocsTitle.textContent = `Folder: ${folder.name}`;
    folderDocsGrid.innerHTML = `<div class="card skeleton" style="height:210px;"></div>`;

    try {
      const res = await apiFetch(`api/documents?folderId=${encodeURIComponent(folder.id)}`);
      const docs = res.documents || [];
      folderDocsGrid.innerHTML = '';
      if (!docs.length) {
        folderDocsGrid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>No documents in this folder yet.</p></div>`;
        return;
      }
      docs.forEach((doc) => {
        const card = renderDocCard(doc, {
          onOpen: (d) => openDocumentPreviewModal(d, { onUpdated: () => openFolderContents(folder) }),
          onFavourite: async (d) => {
            await apiFetch('api/documents', { method: 'PATCH', body: { id: d.id, isFavourite: !d.is_favourite } });
            openFolderContents(folder);
          },
          onAction: () => {
            window.location.href = `documents.html?folderId=${encodeURIComponent(folder.id)}`;
          }
        });
        folderDocsGrid.appendChild(card);
      });
    } catch (err) {
      folderDocsGrid.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
    }
  }

  await loadFolders();
}
