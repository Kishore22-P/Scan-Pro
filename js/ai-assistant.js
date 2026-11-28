/**
 * SCAN PRO — AI Document Intelligence Module
 * OCR (Tesseract.js + PDF.js), Gemini AI Analyze/Categorize/Smart-Name/Summarize/Expiry/Q&A, & Duplicate Finder.
 */

import { apiDownloadBlob, apiFetch } from './api.js';
import { ensurePdfJs, loadExternalScript, openDocumentPreviewModal } from './pdf-tools.js';
import { CATEGORIES, escapeHtml, formatBytes, formatDate, showToast } from './ui.js';

const PERSONAL_GEMINI_KEY_STORAGE = 'scanpro_gemini_api_key';

function normalizeGeminiKey(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const embedded = trimmed.match(/AIza[A-Za-z0-9_\-]{20,120}/);
  if (embedded) return embedded[0];
  return trimmed
    .replace(/^export\s+/i, '')
    .replace(/^[A-Z0-9_]*KEY\s*=\s*/i, '')
    .replace(/^['"`\s]+|['"`;,\s]+$/g, '')
    .trim();
}

function getPersonalGeminiKey(keyInputEl = null) {
  try {
    const typed = keyInputEl?.value ? normalizeGeminiKey(keyInputEl.value) : '';
    if (typed.length >= 20) {
      keyInputEl.value = typed;
      localStorage.setItem(PERSONAL_GEMINI_KEY_STORAGE, typed);
      return typed;
    }
    const stored = normalizeGeminiKey(localStorage.getItem(PERSONAL_GEMINI_KEY_STORAGE) || '');
    if (stored) {
      localStorage.setItem(PERSONAL_GEMINI_KEY_STORAGE, stored);
    }
    return stored;
  } catch {
    return '';
  }
}

function buildAiHeaders(keyInputEl = null) {
  const key = getPersonalGeminiKey(keyInputEl);
  return key ? { 'x-gemini-api-key': key } : {};
}

export async function initAiAssistantPage() {
  const docSelect = document.getElementById('aiDocSelect');
  const runOcrBtn = document.getElementById('aiRunOcrBtn');
  const analyzeBtn = document.getElementById('aiAnalyzeBtn');
  const analysisBox = document.getElementById('aiAnalysisResults');
  const chatMessages = document.getElementById('aiChatMessages');
  const chatForm = document.getElementById('aiChatForm');
  const chatInput = document.getElementById('aiChatInput');
  const checkDupsBtn = document.getElementById('checkDuplicatesBtn');
  const dupsContainer = document.getElementById('duplicatesContainer');
  const keySetupCard = document.getElementById('aiKeySetupCard');
  const keyInput = document.getElementById('personalGeminiKeyInput');
  const saveKeyBtn = document.getElementById('savePersonalGeminiKeyBtn');
  const clearKeyBtn = document.getElementById('clearPersonalGeminiKeyBtn');

  let docs = [];

  function revealKeySetup(focusInput = false) {
    keySetupCard?.classList.remove('hidden');
    if (keyInput && !keyInput.value) {
      keyInput.value = getPersonalGeminiKey();
    }
    if (focusInput) keyInput?.focus();
  }

  saveKeyBtn?.addEventListener('click', () => {
    const val = normalizeGeminiKey(keyInput?.value || '');
    if (val.length < 20 || /\s/.test(val)) {
      return showToast('Enter a valid Gemini API key (starts with AIza...)', 'warning');
    }
    if (keyInput) keyInput.value = val;
    try {
      localStorage.setItem(PERSONAL_GEMINI_KEY_STORAGE, val);
    } catch {
      return showToast('Could not save key in browser storage', 'error');
    }
    showToast('Gemini API key saved in this browser! You can use AI now.', 'success');
  });

  clearKeyBtn?.addEventListener('click', () => {
    try {
      localStorage.removeItem(PERSONAL_GEMINI_KEY_STORAGE);
    } catch {
      // Ignore storage error
    }
    if (keyInput) keyInput.value = '';
    showToast('Personal Gemini API key cleared', 'info');
  });

  async function checkAiConfig() {
    try {
      const status = await apiFetch('api/ai');
      if (!status?.serverConfigured) {
        revealKeySetup(false);
      }
    } catch {
      // Non-blocking
    }
  }

  async function loadDocumentsList() {
    try {
      const res = await apiFetch('api/documents?limit=100');
      docs = res.documents || [];
      docSelect.innerHTML =
        `<option value="">All Documents (Global Q&A)</option>` +
        docs
          .map(
            (d) =>
              `<option value="${d.id}">${escapeHtml(d.title)} (${d.file_type.toUpperCase()} • ${escapeHtml(d.category)})</option>`
          )
          .join('');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  runOcrBtn?.addEventListener('click', async () => {
    const docId = docSelect.value;
    if (!docId) return showToast('Select a specific document to run OCR on', 'warning');
    const doc = docs.find((d) => d.id === docId);
    if (!doc) return;

    runOcrBtn.disabled = true;
    runOcrBtn.textContent = 'Running OCR...';
    try {
      await loadExternalScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
      const blob = await apiDownloadBlob(doc.id, false);
      let combinedText = '';

      if (doc.file_type === 'pdf') {
        const pdfjs = await ensurePdfJs();
        const pdf = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
        const maxP = Math.min(pdf.numPages, 8);
        for (let p = 1; p <= maxP; p++) {
          showToast(`OCR scanning PDF page ${p}/${maxP}...`, 'info', 2000);
          const page = await pdf.getPage(p);
          const vp = page.getViewport({ scale: 1.6 });
          const c = document.createElement('canvas');
          c.width = vp.width;
          c.height = vp.height;
          await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
          const res = await window.Tesseract.recognize(c, 'eng');
          combinedText += (res?.data?.text || '') + '\n';
        }
      } else {
        const res = await window.Tesseract.recognize(blob, 'eng');
        combinedText = res?.data?.text || '';
      }

      combinedText = combinedText.trim();
      await apiFetch('api/documents', {
        method: 'PATCH',
        body: { id: doc.id, extractedText: combinedText }
      });

      showToast(
        combinedText
          ? `OCR extracted ${combinedText.length} characters & saved to PostgreSQL.`
          : 'OCR finished, no clear text detected.',
        'success'
      );
      analysisBox.innerHTML = `
        <div class="card" style="background:var(--bg-app);padding:14px;">
          <strong>Extracted Text Saved</strong>
          <pre style="margin-top:8px;white-space:pre-wrap;font-size:0.82rem;max-height:180px;overflow:auto;">${escapeHtml(combinedText || '(Empty)')}</pre>
        </div>
      `;
    } catch (err) {
      showToast(err.message || 'OCR extraction failed', 'error');
    } finally {
      runOcrBtn.disabled = false;
      runOcrBtn.textContent = 'Run OCR';
    }
  });

  analyzeBtn?.addEventListener('click', async () => {
    const docId = docSelect.value;
    if (!docId) return showToast('Select a specific document to analyze', 'warning');

    analyzeBtn.disabled = true;
    analyzeBtn.textContent = 'Analyzing with AI...';
    analysisBox.innerHTML = `<div class="skeleton" style="height:160px;"></div>`;

    try {
      const res = await apiFetch('api/ai', {
        method: 'POST',
        headers: buildAiHeaders(keyInput),
        body: { action: 'analyze', documentId: docId }
      });
      const a = res.analysis;
      const doc = docs.find((d) => d.id === docId);

      analysisBox.innerHTML = `
        <div class="card" style="background:var(--bg-app);padding:16px;display:flex;flex-direction:column;gap:12px;">
          <div>
            <div style="font-size:0.78rem;color:var(--text-muted);font-weight:600;">SMART NAME SUGGESTION</div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:4px;">
              <strong>${escapeHtml(a.suggestedName)}</strong>
              <button type="button" class="btn btn-sm btn-secondary" id="applyAiNameBtn">Apply Name</button>
            </div>
          </div>
          <div>
            <div style="font-size:0.78rem;color:var(--text-muted);font-weight:600;">SUGGESTED CATEGORY</div>
            <div style="display:flex;align-items:center;gap:8px;margin-top:4px;flex-wrap:wrap;">
              <select id="manualCategoryOverride" class="form-control" style="width:auto;min-height:36px;padding:4px 10px;">
                ${CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${c === a.suggestedCategory ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
              </select>
              <button type="button" class="btn btn-sm btn-secondary" id="applyAiCatBtn">Apply Category & Tags</button>
            </div>
          </div>
          <div>
            <div style="font-size:0.78rem;color:var(--text-muted);font-weight:600;">AI SUMMARY</div>
            <p style="font-size:0.9rem;margin-top:4px;line-height:1.55;">${escapeHtml(a.summary)}</p>
            ${
              a.highlights?.length
                ? `<ul style="margin:8px 0 0 18px;font-size:0.85rem;color:var(--text-secondary);">
                    ${a.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
                  </ul>`
                : ''
            }
          </div>
          ${
            a.detectedExpiryDate
              ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:10px;background:rgba(245,158,11,0.12);">
                  <div>
                    <strong style="font-size:0.86rem;">Detected Expiry: ${escapeHtml(a.detectedExpiryDate)}</strong>
                    ${a.expiryReason ? `<div style="font-size:0.76rem;color:var(--text-muted);">${escapeHtml(a.expiryReason)}</div>` : ''}
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" id="createExpiryRemBtn">Create Reminder</button>
                </div>`
              : ''
          }
          <div class="ai-disclaimer">${escapeHtml(res.disclaimer)}</div>
        </div>
      `;

      analysisBox.querySelector('#applyAiNameBtn').onclick = async () => {
        await apiFetch('api/documents', {
          method: 'PATCH',
          body: { id: docId, title: a.suggestedName }
        });
        showToast('Document renamed!', 'success');
        loadDocumentsList();
      };

      analysisBox.querySelector('#applyAiCatBtn').onclick = async () => {
        const chosenCat = analysisBox.querySelector('#manualCategoryOverride').value;
        await apiFetch('api/documents', {
          method: 'PATCH',
          body: { id: docId, category: chosenCat, tags: a.suggestedTags || [] }
        });
        showToast(`Applied category "${chosenCat}" & tags!`, 'success');
        loadDocumentsList();
      };

      analysisBox.querySelector('#createExpiryRemBtn')?.addEventListener('click', async () => {
        await apiFetch('api/reminders', {
          method: 'POST',
          body: {
            documentId: docId,
            title: `${doc?.title || a.suggestedName} Expiry`,
            remindAt: `${a.detectedExpiryDate}T09:00:00Z`,
            expiryDate: a.detectedExpiryDate,
            reminderType: 'expiry',
            notes: a.expiryReason || 'Detected automatically by SCAN PRO AI'
          }
        });
        showToast('Expiry reminder created!', 'success');
      });
    } catch (err) {
      if (err?.code === 'AI_NOT_CONFIGURED' || err?.code === 'AI_AUTH_ERROR' || err?.code === 'INVALID_API_KEY') {
        revealKeySetup(true);
      }
      analysisBox.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
    } finally {
      analyzeBtn.disabled = false;
      analyzeBtn.textContent = 'AI Analyze Document';
    }
  });

  chatForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = chatInput.value.trim();
    if (!q) return;
    chatInput.value = '';
    appendBubble('user', q);
    const loadingBubble = appendBubble('assistant', 'Thinking...');

    try {
      const res = await apiFetch('api/ai', {
        method: 'POST',
        headers: buildAiHeaders(keyInput),
        body: {
          action: 'qna',
          documentId: docSelect.value || undefined,
          question: q
        }
      });
      const sourceNames = res.sources?.length
        ? `\n\nSources: ${res.sources.map((s) => s.title).join(', ')}`
        : '';
      loadingBubble.textContent = `${res.answer}${sourceNames}\n\n(${res.disclaimer})`;
    } catch (err) {
      if (err?.code === 'AI_NOT_CONFIGURED' || err?.code === 'AI_AUTH_ERROR' || err?.code === 'INVALID_API_KEY') {
        revealKeySetup(true);
      }
      loadingBubble.textContent = `Error: ${err.message}`;
    }
  });

  function appendBubble(role, text) {
    const div = document.createElement('div');
    div.className = `chat-bubble ${role}`;
    div.textContent = text;
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    return div;
  }

  checkDupsBtn?.addEventListener('click', async () => {
    dupsContainer.innerHTML = `<div class="skeleton" style="height:80px;"></div>`;
    try {
      const res = await apiFetch('api/documents?duplicates=1');
      const items = res.duplicates || [];
      if (!items.length) {
        dupsContainer.innerHTML = `<p style="font-size:0.88rem;color:var(--success);font-weight:600;">No duplicate files detected in your library!</p>`;
        return;
      }

      // Group by SHA-256 hash
      const groups = new Map();
      items.forEach((d) => {
        if (!groups.has(d.file_hash)) groups.set(d.file_hash, []);
        groups.get(d.file_hash).push(d);
      });

      dupsContainer.innerHTML = '';
      groups.forEach((groupDocs, hash) => {
        const card = document.createElement('div');
        card.className = 'card';
        card.style.marginBottom = '10px';
        card.innerHTML = `
          <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:8px;">
            Duplicate Group (${groupDocs.length} files • ${formatBytes(groupDocs[0].file_size)} • Hash ${escapeHtml(hash.slice(0, 12))}...)
          </div>
          <div class="list-stack">
            ${groupDocs
              .map(
                (d) => `
              <div class="list-row">
                <div>
                  <strong style="font-size:0.9rem;">${escapeHtml(d.title)}</strong>
                  <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(d.folder_name || 'Root')} • ${formatDate(d.created_at)}</div>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn btn-sm btn-secondary dup-open" data-id="${d.id}">View</button>
                  <button type="button" class="btn btn-sm btn-danger dup-trash" data-id="${d.id}">Trash</button>
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        `;
        card.querySelectorAll('.dup-open').forEach((b) => {
          b.onclick = () => {
            const target = groupDocs.find((x) => x.id === b.dataset.id);
            if (target) openDocumentPreviewModal(target);
          };
        });
        card.querySelectorAll('.dup-trash').forEach((b) => {
          b.onclick = async () => {
            await apiFetch(`api/documents?id=${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
            showToast('Duplicate moved to Trash', 'info');
            checkDupsBtn.click();
          };
        });
        dupsContainer.appendChild(card);
      });
    } catch (err) {
      dupsContainer.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
    }
  });

  await Promise.all([loadDocumentsList(), checkAiConfig()]);
}
