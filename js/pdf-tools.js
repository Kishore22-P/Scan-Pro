/**
 * SCAN PRO — PDF Generation, Viewing & Interactive PDF Editor
 * Uses PDF.js (viewing/rendering), jsPDF (image-to-PDF & password encryption), and pdf-lib (merge/split/rotate/reorder/delete/compress).
 */

import { apiDownloadBlob, apiFetch } from './api.js';
import { escapeHtml, formatBytes, openModal, showConfirm, showPrompt, showToast } from './ui.js';

const loadedScripts = new Map();

export function loadExternalScript(src) {
  if (loadedScripts.has(src)) return loadedScripts.get(src);
  const promise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load library: ${src}`));
    document.head.appendChild(s);
  });
  loadedScripts.set(src, promise);
  return promise;
}

export async function ensurePdfJs() {
  if (!window.pdfjsLib) {
    await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
  }
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  return window.pdfjsLib;
}

export async function ensureJsPdf() {
  if (!window.jspdf?.jsPDF) {
    await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
  }
  return window.jspdf.jsPDF;
}

export async function ensurePdfLib() {
  if (!window.PDFLib) {
    await loadExternalScript('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js');
  }
  return window.PDFLib;
}

export function arrayBufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Convert one or multiple image data URLs into a single PDF Blob (with optional password).
 */
export async function imagesToPdfBlob(imageDataUrls, { password = '', quality = 0.86 } = {}) {
  const JsPDF = await ensureJsPdf();
  if (!Array.isArray(imageDataUrls) || imageDataUrls.length === 0) {
    throw new Error('At least one image is required to build a PDF.');
  }

  let doc = null;

  for (let i = 0; i < imageDataUrls.length; i++) {
    const img = await loadImageElement(imageDataUrls[i]);
    const orientation = img.width > img.height ? 'landscape' : 'portrait';
    const pageW = orientation === 'landscape' ? 297 : 210; // A4 mm
    const pageH = orientation === 'landscape' ? 210 : 297;

    if (i === 0) {
      const opts = { orientation, unit: 'mm', format: 'a4', compress: true };
      if (password) {
        opts.encryption = {
          userPassword: password,
          ownerPassword: password,
          userPermissions: ['print', 'copy']
        };
      }
      doc = new JsPDF(opts);
    } else {
      doc.addPage('a4', orientation);
    }

    // Re-encode through canvas if needed to guarantee crisp JPEG fit
    const canvas = document.createElement('canvas');
    const maxDim = 1800;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpegUrl = canvas.toDataURL('image/jpeg', quality);

    const margin = 6;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const imgRatio = canvas.width / canvas.height;
    const boxRatio = availW / availH;
    let drawW = availW;
    let drawH = availH;
    if (imgRatio > boxRatio) {
      drawH = availW / imgRatio;
    } else {
      drawW = availH * imgRatio;
    }
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    doc.addImage(jpegUrl, 'JPEG', x, y, drawW, drawH, undefined, 'FAST');
  }

  return doc.output('blob');
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image for PDF conversion'));
    img.src = src;
  });
}

/**
 * Merge multiple PDF ArrayBuffers into one PDF Uint8Array.
 */
export async function mergePdfBuffers(buffers) {
  const { PDFDocument } = await ensurePdfLib();
  const merged = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf);
    const indices = src.getPageIndices();
    const pages = await merged.copyPages(src, indices);
    pages.forEach((p) => merged.addPage(p));
  }
  return merged.save({ useObjectStreams: true });
}

/**
 * Rebuild a PDF with custom page order, rotations, and deletions.
 * pageOps: Array<{ pageIndex: number (0-based), rotateDeg: number (0|90|180|270) }>
 */
export async function transformPdfBuffer(pdfBuffer, pageOps) {
  const { PDFDocument, degrees } = await ensurePdfLib();
  const src = await PDFDocument.load(pdfBuffer);
  const out = await PDFDocument.create();

  for (const op of pageOps) {
    const [copied] = await out.copyPages(src, [op.pageIndex]);
    if (op.rotateDeg) {
      const current = copied.getRotation().angle || 0;
      copied.setRotation(degrees((current + op.rotateDeg) % 360));
    }
    out.addPage(copied);
  }
  return out.save({ useObjectStreams: true });
}

/**
 * Split PDF into multiple parts by ranges or single-page extraction.
 */
export async function splitPdfBuffer(pdfBuffer, pageIndicesZeroBased) {
  const { PDFDocument } = await ensurePdfLib();
  const src = await PDFDocument.load(pdfBuffer);
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, pageIndicesZeroBased);
  pages.forEach((p) => out.addPage(p));
  return out.save({ useObjectStreams: true });
}

/**
 * Compress PDF by re-rendering pages at balanced DPI & JPEG quality (ideal for scanned PDFs).
 */
export async function compressPdfBuffer(pdfBuffer, { scale = 1.2, quality = 0.65, password = '' } = {}) {
  const pdfjs = await ensurePdfJs();
  const JsPDF = await ensureJsPdf();
  const loadingTask = pdfjs.getDocument({ data: pdfBuffer });
  const pdfDoc = await loadingTask.promise;

  let outDoc = null;
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    const orientation = canvas.width > canvas.height ? 'landscape' : 'portrait';
    const wMm = (canvas.width * 25.4) / (72 * scale);
    const hMm = (canvas.height * 25.4) / (72 * scale);

    if (p === 1) {
      const opts = { orientation, unit: 'mm', format: [wMm, hMm], compress: true };
      if (password) {
        opts.encryption = {
          userPassword: password,
          ownerPassword: password,
          userPermissions: ['print', 'copy']
        };
      }
      outDoc = new JsPDF(opts);
    } else {
      outDoc.addPage([wMm, hMm], orientation);
    }
    const imgData = canvas.toDataURL('image/jpeg', quality);
    outDoc.addImage(imgData, 'JPEG', 0, 0, wMm, hMm, undefined, 'FAST');
  }

  return new Uint8Array(outDoc.output('arraybuffer'));
}

/**
 * Share a document via Web Share API or download fallback.
 */
export async function shareDocument(doc) {
  try {
    showToast('Preparing document to share...', 'info');
    const blob = await apiDownloadBlob(doc.id, false);
    const filename = `${doc.title || 'document'}.${doc.file_type || 'pdf'}`;
    const file = new File([blob], filename, { type: doc.mime_type || 'application/pdf' });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: doc.title,
        text: `Shared via SCAN PRO (${doc.category})`,
        files: [file]
      });
      showToast('Document shared successfully', 'success');
    } else {
      triggerBlobDownload(blob, filename);
      showToast('Sharing not supported on this browser — downloaded file instead.', 'info');
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showToast(err.message || 'Unable to share document', 'error');
    }
  }
}

/**
 * Interactive Document Preview Modal (supports PDF.js multi-page viewer & Image viewer).
 */
export async function openDocumentPreviewModal(doc, { onEditPdf, onUpdated } = {}) {
  let previewObjectUrl = null;
  const { backdrop, close } = openModal({
    title: doc.title,
    size: 'lg',
    onClose: () => {
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
        previewObjectUrl = null;
      }
    },
    contentHtml: `
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;">
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <span class="badge badge-royal">${escapeHtml((doc.file_type || 'pdf').toUpperCase())}</span>
          <span class="badge">${escapeHtml(doc.category || 'Other')}</span>
          <span class="badge">${formatBytes(doc.file_size)}</span>
          ${doc.is_encrypted ? '<span class="badge badge-warn">Password Protected</span>' : ''}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${doc.file_type === 'pdf' ? '<button type="button" class="btn btn-sm btn-secondary" id="prevOpenPdfEditBtn">Edit PDF</button>' : ''}
          <button type="button" class="btn btn-sm btn-secondary" id="prevShareBtn">Share</button>
          <button type="button" class="btn btn-sm btn-primary" id="prevDownloadBtn">Download</button>
        </div>
      </div>
      <div id="previewStage" style="min-height:340px;max-height:60vh;overflow:auto;background:var(--bg-app);border:1px solid var(--border-color);border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;gap:14px;">
        <div class="spinner" style="color:var(--royal-600);width:32px;height:32px;"></div>
        <span style="font-size:0.86rem;color:var(--text-muted);">Loading secure document...</span>
      </div>
      <div id="previewOcrBox" style="margin-top:14px;"></div>
    `
  });

  backdrop.querySelector('#prevDownloadBtn').onclick = async () => {
    try {
      const blob = await apiDownloadBlob(doc.id, true);
      triggerBlobDownload(blob, `${doc.title}.${doc.file_type}`);
      showToast('Download started', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  backdrop.querySelector('#prevShareBtn').onclick = () => shareDocument(doc);

  const editBtn = backdrop.querySelector('#prevOpenPdfEditBtn');
  if (editBtn) {
    editBtn.onclick = () => {
      close();
      if (typeof onEditPdf === 'function') {
        onEditPdf(doc);
      } else {
        openPdfEditorModal(doc, { onSaved: onUpdated });
      }
    };
  }

  const stage = backdrop.querySelector('#previewStage');
  const ocrBox = backdrop.querySelector('#previewOcrBox');

  try {
    const [blob, detailRes] = await Promise.all([
      apiDownloadBlob(doc.id, false),
      apiFetch(`api/documents?id=${encodeURIComponent(doc.id)}`).catch(() => ({ document: doc }))
    ]);
    const fullDoc = detailRes.document || doc;

    if (fullDoc.file_type === 'pdf') {
      const pdfjs = await ensurePdfJs();
      const ab = await blob.arrayBuffer();
      let passwordPrompted = false;

      const renderPdf = async (pw) => {
        const task = pdfjs.getDocument({ data: ab, password: pw || undefined });
        return task.promise;
      };

      let pdfDoc;
      try {
        pdfDoc = await renderPdf();
      } catch (err) {
        if (err?.name === 'PasswordException') {
          let unlocked = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            const pw = await showPrompt({
              title: attempt === 0 ? 'PDF Password Required' : 'Incorrect Password — Try Again',
              label: 'Enter password to unlock this PDF',
              type: 'password'
            });
            if (!pw) {
              stage.innerHTML = `<p style="color:var(--text-muted);">PDF is password protected.</p>`;
              return;
            }
            try {
              pdfDoc = await renderPdf(pw);
              unlocked = true;
              break;
            } catch (retryErr) {
              if (retryErr?.name !== 'PasswordException') throw retryErr;
            }
          }
          if (!unlocked) {
            stage.innerHTML = `<p style="color:var(--danger);">Incorrect PDF password.</p>`;
            return;
          }
        } else {
          throw err;
        }
      }

      stage.innerHTML = '';
      stage.style.justifyContent = 'flex-start';
      const maxPagesToRender = Math.min(pdfDoc.numPages, 25);
      for (let p = 1; p <= maxPagesToRender; p++) {
        const page = await pdfDoc.getPage(p);
        const viewport = page.getViewport({ scale: 1.35 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.maxWidth = '100%';
        canvas.style.borderRadius = '8px';
        canvas.style.boxShadow = 'var(--shadow-sm)';
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        stage.appendChild(canvas);
      }
      if (pdfDoc.numPages > maxPagesToRender) {
        const note = document.createElement('p');
        note.style.cssText = 'font-size:0.84rem;color:var(--text-muted);';
        note.textContent = `Showing first ${maxPagesToRender} of ${pdfDoc.numPages} pages. Download to view all.`;
        stage.appendChild(note);
      }
    } else {
      previewObjectUrl = URL.createObjectURL(blob);
      stage.innerHTML = `<img src="${previewObjectUrl}" alt="${escapeHtml(doc.title)}" style="max-height:54vh;border-radius:10px;object-fit:contain;" />`;
    }

    if (fullDoc.ai_summary || fullDoc.extracted_text) {
      ocrBox.innerHTML = `
        ${fullDoc.ai_summary ? `<div class="card" style="padding:12px;margin-bottom:10px;background:var(--bg-app);"><strong>AI Summary</strong><p style="font-size:0.86rem;margin-top:4px;white-space:pre-line;">${escapeHtml(fullDoc.ai_summary)}</p></div>` : ''}
        ${fullDoc.extracted_text ? `<details><summary style="cursor:pointer;font-weight:600;font-size:0.86rem;">Extracted OCR Text (${fullDoc.extracted_text.length} chars)</summary><pre style="margin-top:8px;white-space:pre-wrap;font-size:0.8rem;max-height:160px;overflow:auto;padding:10px;background:var(--bg-app);border-radius:8px;border:1px solid var(--border-color);">${escapeHtml(fullDoc.extracted_text)}</pre></details>` : ''}
      `;
    }
  } catch (err) {
    stage.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message || 'Unable to preview document')}</p>`;
  }
}

/**
 * Interactive PDF Editor Modal:
 * Rotate pages, Rearrange pages, Delete pages, Split selected pages as new PDF,
 * Compress PDF, Add Password Protection, and Save back to cloud storage!
 */
export async function openPdfEditorModal(doc, { onSaved } = {}) {
  const { backdrop, close } = openModal({
    title: `PDF Editor — ${doc.title}`,
    size: 'lg',
    contentHtml: `
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;">
        <button type="button" class="btn btn-sm btn-secondary" id="pdfSelectAllBtn">Select All</button>
        <button type="button" class="btn btn-sm btn-secondary" id="pdfRotateLeftBtn">Rotate -90°</button>
        <button type="button" class="btn btn-sm btn-secondary" id="pdfRotateRightBtn">Rotate +90°</button>
        <button type="button" class="btn btn-sm btn-secondary" id="pdfMoveUpBtn">Move Earlier</button>
        <button type="button" class="btn btn-sm btn-secondary" id="pdfMoveDownBtn">Move Later</button>
        <button type="button" class="btn btn-sm btn-danger" id="pdfDeletePageBtn">Delete Selected</button>
      </div>
      <div id="pdfEditorPagesGrid" class="pdf-pages-grid" style="min-height:200px;">
        <div style="grid-column:1/-1;text-align:center;padding:40px;color:var(--text-muted);">Loading PDF pages...</div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border-color);">
        <button type="button" class="btn btn-sm btn-secondary" id="pdfSplitBtn">Split Selected to New PDF</button>
        <button type="button" class="btn btn-sm btn-secondary" id="pdfCompressBtn">Compress PDF</button>
        <button type="button" class="btn btn-sm btn-secondary" id="pdfPasswordBtn">Add Password Protection</button>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="pdfEditCancelBtn">Cancel</button>
      <button type="button" class="btn btn-primary" id="pdfEditSaveBtn">Save Changes</button>
    `
  });

  backdrop.querySelector('#pdfEditCancelBtn').onclick = close;

  const grid = backdrop.querySelector('#pdfEditorPagesGrid');
  let rawBytes = null;
  let pagesState = []; // { pageIndex, rotateDeg, previewUrl, selected }

  try {
    const blob = await apiDownloadBlob(doc.id, false);
    rawBytes = new Uint8Array(await blob.arrayBuffer());
    const pdfjs = await ensurePdfJs();
    let pdfDoc;
    try {
      pdfDoc = await pdfjs.getDocument({ data: rawBytes.slice() }).promise;
    } catch (pwErr) {
      if (pwErr?.name === 'PasswordException') {
        const pw = await showPrompt({
          title: 'PDF Password Required',
          label: 'Enter password to open PDF in editor',
          type: 'password'
        });
        if (!pw) {
          grid.innerHTML = `<div style="grid-column:1/-1;color:var(--text-muted);padding:20px;">Password is required to edit encrypted PDFs.</div>`;
          return;
        }
        pdfDoc = await pdfjs.getDocument({ data: rawBytes.slice(), password: pw }).promise;
      } else {
        throw pwErr;
      }
    }

    for (let p = 1; p <= pdfDoc.numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const vp = page.getViewport({ scale: 0.45 });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      pagesState.push({
        pageIndex: p - 1,
        rotateDeg: 0,
        previewUrl: canvas.toDataURL('image/jpeg', 0.75),
        selected: false
      });
    }
    renderGrid();
  } catch (err) {
    grid.innerHTML = `<div style="grid-column:1/-1;color:var(--danger);padding:20px;">${escapeHtml(err.message)}</div>`;
    return;
  }

  function renderGrid() {
    grid.innerHTML = '';
    pagesState.forEach((p, idx) => {
      const tile = document.createElement('div');
      tile.className = `pdf-page-tile ${p.selected ? 'selected' : ''}`;
      tile.innerHTML = `
        <img src="${p.previewUrl}" alt="Page ${idx + 1}" style="transform:rotate(${p.rotateDeg}deg);transition:transform 0.2s;" />
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:0.78rem;font-weight:600;">
          <span>Page ${idx + 1}</span>
          <input type="checkbox" ${p.selected ? 'checked' : ''} aria-label="Select page ${idx + 1}" />
        </div>
      `;
      tile.onclick = (e) => {
        if (e.target.tagName !== 'INPUT') {
          p.selected = !p.selected;
          renderGrid();
        }
      };
      tile.querySelector('input').onchange = (e) => {
        p.selected = e.target.checked;
        renderGrid();
      };
      grid.appendChild(tile);
    });
  }

  backdrop.querySelector('#pdfSelectAllBtn').onclick = () => {
    const allSel = pagesState.every((p) => p.selected);
    pagesState.forEach((p) => (p.selected = !allSel));
    renderGrid();
  };

  const rotateSelected = (delta) => {
    const selected = pagesState.filter((p) => p.selected);
    if (!selected.length) return showToast('Select at least one page first', 'warning');
    selected.forEach((p) => {
      p.rotateDeg = (p.rotateDeg + delta + 360) % 360;
    });
    renderGrid();
  };
  backdrop.querySelector('#pdfRotateLeftBtn').onclick = () => rotateSelected(-90);
  backdrop.querySelector('#pdfRotateRightBtn').onclick = () => rotateSelected(90);

  backdrop.querySelector('#pdfMoveUpBtn').onclick = () => {
    const idx = pagesState.findIndex((p) => p.selected);
    if (idx <= 0) return;
    [pagesState[idx - 1], pagesState[idx]] = [pagesState[idx], pagesState[idx - 1]];
    renderGrid();
  };

  backdrop.querySelector('#pdfMoveDownBtn').onclick = () => {
    const idx = pagesState.findIndex((p) => p.selected);
    if (idx < 0 || idx >= pagesState.length - 1) return;
    [pagesState[idx + 1], pagesState[idx]] = [pagesState[idx], pagesState[idx + 1]];
    renderGrid();
  };

  backdrop.querySelector('#pdfDeletePageBtn').onclick = () => {
    const remaining = pagesState.filter((p) => !p.selected);
    if (remaining.length === 0) {
      return showToast('A PDF must retain at least 1 page', 'warning');
    }
    pagesState = remaining;
    renderGrid();
  };

  async function saveUpdatedBytes(newBytes, { replace = true, newTitle = doc.title, isEncrypted = doc.is_encrypted } = {}) {
    if (newBytes.length > 3_150_000) {
      throw new Error('Result exceeds the 3 MB cloud upload limit. Use Compress PDF first or split into smaller files.');
    }
    const thumb = pagesState[0]?.previewUrl || doc.thumbnail_data;
    const base64 = arrayBufferToBase64(newBytes);
    await apiFetch('api/upload', {
      method: 'POST',
      body: {
        replaceDocumentId: replace ? doc.id : undefined,
        title: newTitle,
        originalFilename: `${newTitle}.pdf`,
        fileBase64: base64,
        folderId: doc.folder_id,
        category: doc.category,
        pageCount: pagesState.length,
        thumbnailData: thumb,
        isEncrypted
      }
    });
  }

  backdrop.querySelector('#pdfSplitBtn').onclick = async () => {
    const selected = pagesState.filter((p) => p.selected);
    if (!selected.length) return showToast('Select the pages to extract into a new PDF', 'warning');
    const newName = await showPrompt({
      title: 'Split PDF',
      label: 'New PDF Document Title',
      defaultValue: `${doc.title} (Split)`
    });
    if (!newName) return;

    try {
      showToast('Splitting PDF pages...', 'info');
      const splitBytes = await splitPdfBuffer(
        rawBytes.slice(),
        selected.map((s) => s.pageIndex)
      );
      await saveUpdatedBytes(splitBytes, { replace: false, newTitle: newName, isEncrypted: false });
      showToast('Split PDF saved to library!', 'success');
      onSaved?.();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  backdrop.querySelector('#pdfCompressBtn').onclick = async () => {
    const ok = await showConfirm({
      title: 'Compress PDF',
      message: 'Optimize and compress this PDF to reduce file size?',
      confirmText: 'Compress'
    });
    if (!ok) return;
    try {
      showToast('Compressing PDF...', 'info');
      const compressed = await compressPdfBuffer(rawBytes.slice(), { scale: 1.15, quality: 0.62 });
      const ratio = Math.round((1 - compressed.length / rawBytes.length) * 100);
      await saveUpdatedBytes(compressed, { replace: true });
      showToast(
        ratio > 0 ? `Compressed by ${ratio}% (${formatBytes(compressed.length)})` : 'PDF optimized & saved',
        'success'
      );
      close();
      onSaved?.();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  backdrop.querySelector('#pdfPasswordBtn').onclick = async () => {
    const pw = await showPrompt({
      title: 'Add PDF Password Protection',
      label: 'Set a strong password (document will be encrypted)',
      placeholder: 'Enter password',
      type: 'password'
    });
    if (!pw) return;
    try {
      showToast('Encrypting PDF...', 'info');
      const encryptedBytes = await compressPdfBuffer(rawBytes.slice(), {
        scale: 1.5,
        quality: 0.85,
        password: pw
      });
      await saveUpdatedBytes(encryptedBytes, { replace: true, isEncrypted: true });
      showToast('Password protection applied!', 'success');
      close();
      onSaved?.();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  backdrop.querySelector('#pdfEditSaveBtn').onclick = async () => {
    const btn = backdrop.querySelector('#pdfEditSaveBtn');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const updatedBytes = await transformPdfBuffer(rawBytes.slice(), pagesState);
      await saveUpdatedBytes(updatedBytes, { replace: true });
      showToast('PDF changes saved!', 'success');
      close();
      onSaved?.();
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  };
}
