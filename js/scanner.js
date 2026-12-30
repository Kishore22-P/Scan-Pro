/**
 * SCAN PRO — Advanced Mobile-First Document Scanner
 * Supports: Rear Camera, Multi-Page Capture, OpenCV.js Auto Edge Detection & Perspective Warp,
 * 4-Point Manual Touch Crop, 5 Document Filters, Brightness/Contrast/Sharpening, OCR & PDF/Image Export.
 */

import { apiFetch } from './api.js';
import { enqueueOfflineUpload } from './db-offline.js';
import {
  arrayBufferToBase64,
  imagesToPdfBlob,
  loadExternalScript,
  triggerBlobDownload
} from './pdf-tools.js';
import { CATEGORIES, escapeHtml, showToast } from './ui.js';

let cvReady = false;

export function initScannerModule() {
  const els = {
    video: document.getElementById('cameraVideo'),
    guideFrame: document.getElementById('cameraGuideFrame'),
    cropCanvas: document.getElementById('cropCanvas'),
    previewCanvas: document.getElementById('previewCanvas'),
    cropOverlaySvg: document.getElementById('cropOverlaySvg'),
    cropPolygon: document.getElementById('cropPolygon'),
    cropHandlesLayer: document.getElementById('cropHandlesLayer'),
    viewport: document.getElementById('scannerViewport'),
    stageLabel: document.getElementById('stageStepLabel'),
    cvBadge: document.getElementById('opencvStatusBadge'),
    liveBadge: document.getElementById('cameraLiveBadge'),
    cameraPagesPill: document.getElementById('cameraPagesPill'),
    cameraPagesPillText: document.getElementById('cameraPagesPillText'),
    optionsPanel: document.getElementById('scannerOptionsPanel'),
    closeOptionsSheetBtn: document.getElementById('closeOptionsSheetBtn'),
    jumpToOptionsBtn: document.getElementById('jumpToOptionsBtn'),
    idleOverlay: document.getElementById('cameraIdleOverlay'),
    idleTitle: document.getElementById('cameraIdleTitle'),
    idleSub: document.getElementById('cameraIdleSub'),
    idleStartCamBtn: document.getElementById('idleStartCamBtn'),
    idleUploadBtn: document.getElementById('idleUploadBtn'),

    startCamBtn: document.getElementById('startCamBtn'),
    switchCamBtn: document.getElementById('switchCamBtn'),
    captureBtn: document.getElementById('captureBtn'),
    uploadInput: document.getElementById('scanUploadInput'),
    triggerUploadBtn: document.getElementById('triggerUploadBtn'),

    cameraControls: document.getElementById('cameraControlsBar'),
    cropControls: document.getElementById('cropControlsBar'),
    editControls: document.getElementById('editControlsBar'),

    autoDetectBtn: document.getElementById('autoDetectBtn'),
    applyCropBtn: document.getElementById('applyCropBtn'),
    retakeBtn: document.getElementById('retakeBtn'),

    rotateLeftBtn: document.getElementById('rotateLeftBtn'),
    rotateRightBtn: document.getElementById('rotateRightBtn'),
    recropBtn: document.getElementById('recropBtn'),
    addMorePageBtn: document.getElementById('addMorePageBtn'),

    filterPills: document.querySelectorAll('.filter-pill'),
    resetTuningBtn: document.getElementById('resetTuningBtn'),
    brightnessSlider: document.getElementById('brightnessSlider'),
    contrastSlider: document.getElementById('contrastSlider'),
    sharpenSlider: document.getElementById('sharpenSlider'),
    brightnessVal: document.getElementById('brightnessVal'),
    contrastVal: document.getElementById('contrastVal'),
    sharpenVal: document.getElementById('sharpenVal'),

    pagesTray: document.getElementById('pagesTray'),
    pageCountBadge: document.getElementById('pageCountBadge'),

    docTitleInput: document.getElementById('scanDocTitle'),
    docCategorySelect: document.getElementById('scanDocCategory'),
    docFolderSelect: document.getElementById('scanDocFolder'),
    docFormatSelect: document.getElementById('scanOutputFormat'),
    docPasswordInput: document.getElementById('scanPdfPassword'),
    runOcrBtn: document.getElementById('runScanOcrBtn'),
    aiSuggestBtn: document.getElementById('aiSuggestScanBtn'),
    ocrTextPreview: document.getElementById('scanOcrText'),
    saveBtn: document.getElementById('saveScanBtn'),
    downloadLocalBtn: document.getElementById('downloadLocalScanBtn')
  };

  let stream = null;
  let facingMode = 'environment';
  let mode = 'camera'; // 'camera' | 'crop' | 'preview'
  let pages = []; // Array<{ id, rawDataUrl, corners, warpedDataUrl, filteredDataUrl, filter, brightness, contrast, sharpen, rotation, ocrText }>
  let activePageIdx = -1;
  let defaultTuning = { filter: 'enhanced', brightness: 0, contrast: 10, sharpen: 25 };
  let isCapturing = false;
  let adjustTimer = null;
  let adjustSeq = 0;

  // Populate categories & folders
  if (els.docCategorySelect) {
    els.docCategorySelect.innerHTML = CATEGORIES.map(
      (c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`
    ).join('');
    els.docCategorySelect.value = 'Other';
  }
  loadFoldersDropdown();
  loadOpenCvAsync();

  async function loadFoldersDropdown() {
    try {
      const res = await apiFetch('api/folders');
      if (els.docFolderSelect && Array.isArray(res.folders)) {
        els.docFolderSelect.innerHTML =
          `<option value="">Root (No Folder)</option>` +
          res.folders
            .map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`)
            .join('');
      }
    } catch {
      // Offline / optional
    }
  }

  function loadOpenCvAsync() {
    if (window.cv && window.cv.Mat) {
      cvReady = true;
      updateCvBadge('OpenCV Ready', 'badge-success');
      return;
    }
    updateCvBadge('Loading OpenCV...', 'badge-cyan');
    window.Module = {
      onRuntimeInitialized() {
        cvReady = true;
        updateCvBadge('OpenCV Ready', 'badge-success');
      }
    };
    loadExternalScript('https://docs.opencv.org/4.10.0/opencv.js').catch(() => {
      updateCvBadge('Standard Engine', 'badge-royal');
    });
  }

  function updateCvBadge(text, cls) {
    if (!els.cvBadge) return;
    els.cvBadge.textContent = text;
    els.cvBadge.className = `badge ${cls}`;
  }

  function syncCameraActionButton(isLive) {
    els.switchCamBtn?.classList.toggle('hidden', !isLive);
    els.startCamBtn?.classList.toggle('hidden', isLive);
    els.liveBadge?.classList.toggle('hidden', !isLive);
  }

  function updateFloatingPagesPill() {
    if (!els.cameraPagesPill || !els.cameraPagesPillText) return;
    const show = mode === 'camera' && pages.length > 0;
    els.cameraPagesPill.classList.toggle('hidden', !show);
    if (show) {
      els.cameraPagesPillText.textContent = `${pages.length} Page${pages.length === 1 ? '' : 's'} • Save`;
    }
  }

  function openOptionsSheet() {
    if (window.innerWidth <= 820) {
      document.body.classList.add('scanner-options-open');
    } else {
      els.optionsPanel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function closeOptionsSheet() {
    document.body.classList.remove('scanner-options-open');
  }

  function showIdleOverlay(title, sub) {
    if (!els.idleOverlay) return;
    if (els.idleTitle) els.idleTitle.textContent = title;
    if (els.idleSub) els.idleSub.textContent = sub;
    els.idleOverlay.classList.remove('hidden');
    syncCameraActionButton(false);
  }

  function hideIdleOverlay() {
    els.idleOverlay?.classList.add('hidden');
  }

  function updateCameraGuideBox() {
    if (!els.guideFrame || !els.viewport || !els.video?.videoWidth) return;
    const vpRect = els.viewport.getBoundingClientRect();
    if (!vpRect.width || !vpRect.height) return;

    const vidAspect = els.video.videoWidth / els.video.videoHeight;
    const vpAspect = vpRect.width / vpRect.height;
    const objectFit = getComputedStyle(els.video).objectFit;

    let drawW;
    let drawH;
    let offsetX;
    let offsetY;

    if (objectFit === 'cover') {
      drawW = vpRect.width;
      drawH = vpRect.height;
      offsetX = 0;
      offsetY = 0;
    } else if (vidAspect > vpAspect) {
      drawW = vpRect.width;
      drawH = vpRect.width / vidAspect;
      offsetX = 0;
      offsetY = (vpRect.height - drawH) / 2;
    } else {
      drawH = vpRect.height;
      drawW = vpRect.height * vidAspect;
      offsetX = (vpRect.width - drawW) / 2;
      offsetY = 0;
    }

    // Fit a properly proportioned A4 document reticle (1:1.414 portrait, 1.414:1 landscape)
    // centered inside the visible video rect with comfortable breathing margin.
    const isPortrait = drawH >= drawW;
    const docAspect = isPortrait ? 1 / 1.414 : 1.414;
    const maxW = drawW * 0.86;
    const maxH = drawH * 0.86;

    let boxW = maxW;
    let boxH = boxW / docAspect;
    if (boxH > maxH) {
      boxH = maxH;
      boxW = boxH * docAspect;
    }

    const left = offsetX + (drawW - boxW) / 2;
    const top = offsetY + (drawH - boxH) / 2;

    els.guideFrame.style.inset = 'auto';
    els.guideFrame.style.left = `${Math.round(left)}px`;
    els.guideFrame.style.top = `${Math.round(top)}px`;
    els.guideFrame.style.width = `${Math.round(Math.max(80, boxW))}px`;
    els.guideFrame.style.height = `${Math.round(Math.max(80, boxH))}px`;
  }

  function captureVisibleVideoFrame() {
    const vw = els.video.videoWidth;
    const vh = els.video.videoHeight;
    const vpRect = els.viewport.getBoundingClientRect();
    const objectFit = getComputedStyle(els.video).objectFit;

    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;

    if (objectFit === 'cover' && vpRect.width > 0 && vpRect.height > 0) {
      const vidAspect = vw / vh;
      const vpAspect = vpRect.width / vpRect.height;
      if (vidAspect > vpAspect) {
        sw = Math.round(vh * vpAspect);
        sx = Math.round((vw - sw) / 2);
      } else {
        sh = Math.round(vw / vpAspect);
        sy = Math.round((vh - sh) / 2);
      }
    }

    const c = document.createElement('canvas');
    c.width = Math.max(1, sw);
    c.height = Math.max(1, sh);
    c.getContext('2d').drawImage(els.video, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.92);
  }

  async function requestCameraStream() {
    const constraintsList = [
      { video: { facingMode: { ideal: facingMode }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
      { video: { facingMode: { ideal: facingMode } }, audio: false },
      { video: true, audio: false }
    ];
    let lastErr = null;
    for (const constraints of constraintsList) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          throw err;
        }
      }
    }
    throw lastErr || new Error('Could not access camera.');
  }

  async function startCamera() {
    stopCamera();
    setStageMode('camera');
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera API not supported on this browser. Please upload an image instead.');
      }
      stream = await requestCameraStream();
      els.video.srcObject = stream;
      els.video.onloadedmetadata = () => {
        updateCameraGuideBox();
      };
      await els.video.play();
      hideIdleOverlay();
      syncCameraActionButton(true);
      updateCameraGuideBox();
      setTimeout(updateCameraGuideBox, 120);
    } catch (err) {
      const msg =
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
          ? 'Camera permission denied. Allow camera access in your browser bar or upload images below.'
          : err?.message || 'Camera unavailable on this device. Upload images from storage instead.';
      showIdleOverlay('Camera Unavailable', msg);
      showToast(msg, 'warning');
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (els.video) {
      els.video.srcObject = null;
    }
    syncCameraActionButton(false);
  }

  function setStageMode(nextMode) {
    mode = nextMode;
    els.video.classList.toggle('hidden', mode !== 'camera');
    els.guideFrame.classList.toggle('hidden', mode !== 'camera');
    if (mode !== 'camera') {
      els.idleOverlay?.classList.add('hidden');
    }
    els.cropCanvas.classList.toggle('hidden', mode !== 'crop');
    els.cropOverlaySvg.classList.toggle('hidden', mode !== 'crop');
    els.cropHandlesLayer.classList.toggle('hidden', mode !== 'crop');
    els.previewCanvas.classList.toggle('hidden', mode !== 'preview');

    els.cameraControls.classList.toggle('hidden', mode !== 'camera');
    els.cropControls.classList.toggle('hidden', mode !== 'crop');
    els.editControls.classList.toggle('hidden', mode !== 'preview');

    if (mode === 'camera') {
      els.stageLabel.textContent = 'Align Document';
    } else if (mode === 'crop') {
      els.stageLabel.textContent = 'Adjust 4 Corners';
    } else {
      const displayIdx = Math.max(0, activePageIdx) + 1;
      els.stageLabel.textContent = `Page ${displayIdx}/${Math.max(1, pages.length)} • Preview`;
    }
    updateFloatingPagesPill();
  }

  // Capture frame from live camera (matches visible mobile cover crop or full desktop frame)
  els.captureBtn.onclick = async () => {
    if (isCapturing) return;
    if (!els.video.videoWidth || !stream) {
      showToast('Camera is not active yet. Tap Camera or Upload an image.', 'warning');
      return;
    }
    isCapturing = true;
    try {
      const dataUrl = captureVisibleVideoFrame();
      stopCamera();
      await addRawPageAndOpenCrop(dataUrl);
    } catch (err) {
      showToast(err.message || 'Capture failed', 'error');
    } finally {
      isCapturing = false;
    }
  };

  els.startCamBtn.onclick = startCamera;
  els.idleStartCamBtn?.addEventListener('click', startCamera);
  els.cameraPagesPill?.addEventListener('click', openOptionsSheet);
  els.jumpToOptionsBtn?.addEventListener('click', openOptionsSheet);
  els.closeOptionsSheetBtn?.addEventListener('click', closeOptionsSheet);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeOptionsSheet();
  });
  els.switchCamBtn.onclick = () => {
    facingMode = facingMode === 'environment' ? 'user' : 'environment';
    showToast(`Switching to ${facingMode === 'environment' ? 'rear' : 'front'} camera...`, 'info', 1800);
    startCamera();
  };

  els.triggerUploadBtn.onclick = () => els.uploadInput.click();
  els.idleUploadBtn?.addEventListener('click', () => els.uploadInput.click());
  els.uploadInput.onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    stopCamera();
    try {
      for (let i = 0; i < files.length; i++) {
        const dataUrl = await readFileAsDataUrl(files[i]);
        if (i === 0 && files.length === 1) {
          await addRawPageAndOpenCrop(dataUrl);
        } else {
          await addRawPageAutoProcessed(dataUrl);
        }
      }
      if (files.length > 1) {
        activePageIdx = pages.length - 1;
        await renderActivePreview();
        renderPagesTray();
        setStageMode('preview');
        showToast(`Imported ${files.length} pages`, 'success');
      }
    } catch (err) {
      showToast(err.message || 'Could not import selected image(s)', 'error');
      startCamera();
    } finally {
      els.uploadInput.value = '';
    }
  };

  async function addRawPageAutoProcessed(rawDataUrl) {
    const img = await loadImg(rawDataUrl);
    const corners = detectDocumentCorners(img);
    const warped = await warpPerspectiveDataUrl(img, corners);
    const pageObj = createPageObject(rawDataUrl, corners, warped);
    pageObj.filteredDataUrl = await applyEnhancements(pageObj);
    pages.push(pageObj);
    activePageIdx = pages.length - 1;
  }

  async function addRawPageAndOpenCrop(rawDataUrl) {
    const img = await loadImg(rawDataUrl);
    const corners = detectDocumentCorners(img);
    const pageObj = createPageObject(rawDataUrl, corners, rawDataUrl);
    pages.push(pageObj);
    activePageIdx = pages.length - 1;
    renderPagesTray();
    await openCropEditorForActivePage();
  }

  function createPageObject(rawDataUrl, corners, warpedDataUrl) {
    return {
      id: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      rawDataUrl,
      corners, // Normalized [0..1] [{x,y}, {x,y}, {x,y}, {x,y}] (TL, TR, BR, BL)
      warpedDataUrl,
      filteredDataUrl: warpedDataUrl,
      filter: defaultTuning.filter,
      brightness: defaultTuning.brightness,
      contrast: defaultTuning.contrast,
      sharpen: defaultTuning.sharpen,
      rotation: 0,
      ocrText: ''
    };
  }

  async function openCropEditorForActivePage() {
    const page = pages[activePageIdx];
    if (!page) return;
    setStageMode('crop');
    const img = await loadImg(page.rawDataUrl);

    const maxW = 900;
    const scale = Math.min(1, maxW / img.width);
    els.cropCanvas.width = Math.round(img.width * scale);
    els.cropCanvas.height = Math.round(img.height * scale);
    els.cropCanvas.getContext('2d').drawImage(img, 0, 0, els.cropCanvas.width, els.cropCanvas.height);

    requestAnimationFrame(() => renderCropHandles());
  }

  function getCanvasDisplayBox() {
    const vpRect = els.viewport.getBoundingClientRect();
    const c = els.cropCanvas;
    const aspectCanvas = c.width / c.height;
    const aspectBox = vpRect.width / vpRect.height;
    let drawW, drawH, offsetX, offsetY;
    if (aspectCanvas > aspectBox) {
      drawW = vpRect.width;
      drawH = vpRect.width / aspectCanvas;
      offsetX = 0;
      offsetY = (vpRect.height - drawH) / 2;
    } else {
      drawH = vpRect.height;
      drawW = vpRect.height * aspectCanvas;
      offsetX = (vpRect.width - drawW) / 2;
      offsetY = 0;
    }
    return { drawW, drawH, offsetX, offsetY, vpW: vpRect.width, vpH: vpRect.height };
  }

  function renderCropHandles() {
    const page = pages[activePageIdx];
    if (!page || mode !== 'crop') return;
    const box = getCanvasDisplayBox();
    els.cropHandlesLayer.innerHTML = '';

    const pts = page.corners.map((pt) => ({
      px: box.offsetX + pt.x * box.drawW,
      py: box.offsetY + pt.y * box.drawH
    }));

    els.cropOverlaySvg.setAttribute('viewBox', `0 0 ${box.vpW} ${box.vpH}`);
    els.cropPolygon.setAttribute('points', pts.map((p) => `${p.px},${p.py}`).join(' '));

    pts.forEach((p, idx) => {
      const handle = document.createElement('div');
      handle.className = 'crop-handle';
      handle.style.left = `${p.px}px`;
      handle.style.top = `${p.py}px`;
      handle.setAttribute('aria-label', `Corner ${idx + 1}`);

      const onPointerDown = (e) => {
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const onMove = (ev) => {
          const rect = els.viewport.getBoundingClientRect();
          const relX = (ev.clientX - rect.left - box.offsetX) / box.drawW;
          const relY = (ev.clientY - rect.top - box.offsetY) / box.drawH;
          page.corners[idx] = {
            x: Math.max(0.01, Math.min(0.99, relX)),
            y: Math.max(0.01, Math.min(0.99, relY))
          };
          renderCropHandles();
        };
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          handle.removeEventListener('lostpointercapture', onUp);
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
        handle.addEventListener('lostpointercapture', onUp);
      };
      handle.addEventListener('pointerdown', onPointerDown);
      els.cropHandlesLayer.appendChild(handle);
    });
  }

  const onViewportResize = () => {
    if (mode === 'crop') renderCropHandles();
    if (mode === 'camera') updateCameraGuideBox();
  };
  window.addEventListener('resize', onViewportResize);
  if (typeof ResizeObserver === 'function' && els.viewport) {
    const vpObserver = new ResizeObserver(onViewportResize);
    vpObserver.observe(els.viewport);
  }

  els.autoDetectBtn.onclick = async () => {
    const page = pages[activePageIdx];
    if (!page) return;
    const img = await loadImg(page.rawDataUrl);
    page.corners = detectDocumentCorners(img);
    renderCropHandles();
    showToast('Document edges re-detected', 'info');
  };

  els.applyCropBtn.onclick = async () => {
    const page = pages[activePageIdx];
    if (!page) return;
    els.applyCropBtn.disabled = true;
    els.applyCropBtn.textContent = 'Processing...';
    try {
      const img = await loadImg(page.rawDataUrl);
      page.warpedDataUrl = await warpPerspectiveDataUrl(img, page.corners);
      page.filteredDataUrl = await applyEnhancements(page);
      setStageMode('preview');
      await renderActivePreview();
      renderPagesTray();
    } catch (err) {
      showToast(err.message || 'Could not process crop', 'error');
    } finally {
      els.applyCropBtn.disabled = false;
      els.applyCropBtn.innerHTML = 'Crop &amp; Enhance &rarr;';
    }
  };

  els.retakeBtn.onclick = () => {
    closeOptionsSheet();
    if (activePageIdx >= 0) {
      pages.splice(activePageIdx, 1);
      activePageIdx = pages.length - 1;
      renderPagesTray();
    }
    startCamera();
  };

  els.recropBtn.onclick = () => {
    closeOptionsSheet();
    openCropEditorForActivePage();
  };
  els.addMorePageBtn.onclick = () => {
    closeOptionsSheet();
    startCamera();
  };

  // Filters & Sliders
  els.filterPills.forEach((btn) => {
    btn.onclick = async () => {
      defaultTuning.filter = btn.dataset.filter;
      els.filterPills.forEach((b) => {
        b.classList.toggle('active', b.dataset.filter === defaultTuning.filter);
      });
      const page = pages[activePageIdx];
      if (!page) return;
      page.filter = btn.dataset.filter;
      syncSlidersToActivePage();
      page.filteredDataUrl = await applyEnhancements(page);
      await renderActivePreview();
      renderPagesTray();
    };
  });

  els.resetTuningBtn?.addEventListener('click', async () => {
    defaultTuning = { filter: 'enhanced', brightness: 0, contrast: 10, sharpen: 25 };
    const page = pages[activePageIdx];
    if (page) {
      page.filter = defaultTuning.filter;
      page.brightness = defaultTuning.brightness;
      page.contrast = defaultTuning.contrast;
      page.sharpen = defaultTuning.sharpen;
      syncSlidersToActivePage();
      page.filteredDataUrl = await applyEnhancements(page);
      await renderActivePreview();
      renderPagesTray();
    } else {
      els.brightnessSlider.value = defaultTuning.brightness;
      els.contrastSlider.value = defaultTuning.contrast;
      els.sharpenSlider.value = defaultTuning.sharpen;
      els.brightnessVal.textContent = defaultTuning.brightness;
      els.contrastVal.textContent = defaultTuning.contrast;
      els.sharpenVal.textContent = defaultTuning.sharpen;
      els.filterPills.forEach((b) => {
        b.classList.toggle('active', b.dataset.filter === defaultTuning.filter);
      });
    }
    showToast('Filter adjustments reset', 'info', 1800);
  });

  const onAdjustmentChange = () => {
    const bVal = Number(els.brightnessSlider.value);
    const cVal = Number(els.contrastSlider.value);
    const sVal = Number(els.sharpenSlider.value);
    els.brightnessVal.textContent = bVal;
    els.contrastVal.textContent = cVal;
    els.sharpenVal.textContent = sVal;
    defaultTuning.brightness = bVal;
    defaultTuning.contrast = cVal;
    defaultTuning.sharpen = sVal;

    const page = pages[activePageIdx];
    if (!page) return;
    page.brightness = bVal;
    page.contrast = cVal;
    page.sharpen = sVal;

    clearTimeout(adjustTimer);
    const seq = ++adjustSeq;
    adjustTimer = setTimeout(async () => {
      const rendered = await applyEnhancements(page);
      if (seq !== adjustSeq) return;
      page.filteredDataUrl = rendered;
      await renderActivePreview();
      renderPagesTray();
    }, 80);
  };

  els.brightnessSlider.oninput = onAdjustmentChange;
  els.contrastSlider.oninput = onAdjustmentChange;
  els.sharpenSlider.oninput = onAdjustmentChange;

  const rotateActive = async (delta) => {
    const page = pages[activePageIdx];
    if (!page) return;
    page.rotation = (page.rotation + delta + 360) % 360;
    page.filteredDataUrl = await applyEnhancements(page);
    await renderActivePreview();
    renderPagesTray();
  };
  els.rotateLeftBtn.onclick = () => rotateActive(-90);
  els.rotateRightBtn.onclick = () => rotateActive(90);

  function syncSlidersToActivePage() {
    const page = pages[activePageIdx];
    if (!page) return;
    els.brightnessSlider.value = page.brightness;
    els.contrastSlider.value = page.contrast;
    els.sharpenSlider.value = page.sharpen;
    els.brightnessVal.textContent = page.brightness;
    els.contrastVal.textContent = page.contrast;
    els.sharpenVal.textContent = page.sharpen;
    els.filterPills.forEach((b) => {
      b.classList.toggle('active', b.dataset.filter === page.filter);
    });
  }

  async function renderActivePreview() {
    const page = pages[activePageIdx];
    if (!page) return;
    syncSlidersToActivePage();
    const img = await loadImg(page.filteredDataUrl);
    els.previewCanvas.width = img.width;
    els.previewCanvas.height = img.height;
    els.previewCanvas.getContext('2d').drawImage(img, 0, 0);
  }

  function renderPagesTray() {
    els.pageCountBadge.textContent = `${pages.length} page${pages.length === 1 ? '' : 's'}`;
    updateFloatingPagesPill();
    els.pagesTray.innerHTML = '';
    if (!pages.length) {
      els.pagesTray.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">Capture or upload images to build a single or multi-page document.</p>`;
      return;
    }
    pages.forEach((p, idx) => {
      const card = document.createElement('div');
      card.className = `page-thumb-card ${idx === activePageIdx ? 'active' : ''}`;
      card.innerHTML = `
        <img src="${p.filteredDataUrl}" alt="Page ${idx + 1}" />
        <span class="page-thumb-num">${idx + 1}</span>
        <button type="button" class="page-thumb-remove" title="Remove page">&times;</button>
      `;
      card.onclick = async (e) => {
        if (e.target.classList.contains('page-thumb-remove')) return;
        stopCamera();
        activePageIdx = idx;
        closeOptionsSheet();
        setStageMode('preview');
        await renderActivePreview();
        renderPagesTray();
      };
      card.querySelector('.page-thumb-remove').onclick = async (e) => {
        e.stopPropagation();
        pages.splice(idx, 1);
        if (pages.length === 0) {
          activePageIdx = -1;
          closeOptionsSheet();
          renderPagesTray();
          startCamera();
        } else {
          activePageIdx = Math.min(idx, pages.length - 1);
          renderPagesTray();
          await renderActivePreview();
        }
      };
      els.pagesTray.appendChild(card);
    });
  }

  // OCR with Tesseract.js
  els.runOcrBtn.onclick = async () => {
    if (!pages.length) return showToast('Capture or upload at least one page first', 'warning');
    els.runOcrBtn.disabled = true;
    els.runOcrBtn.textContent = 'Running OCR...';
    try {
      await loadExternalScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
      const combined = [];
      for (let i = 0; i < pages.length; i++) {
        showToast(`Extracting text from page ${i + 1}/${pages.length}...`, 'info', 2200);
        const result = await window.Tesseract.recognize(pages[i].filteredDataUrl, 'eng');
        const txt = (result?.data?.text || '').trim();
        pages[i].ocrText = txt;
        if (txt) combined.push(txt);
      }
      els.ocrTextPreview.value = combined.join('\n\n--- Page Break ---\n\n');
      showToast('OCR text extraction complete! Verify accuracy before saving.', 'success');
    } catch (err) {
      showToast(err.message || 'OCR failed', 'error');
    } finally {
      els.runOcrBtn.disabled = false;
      els.runOcrBtn.textContent = 'Extract Text (OCR)';
    }
  };

  // AI Smart Naming & Categorization on Scanned OCR Text
  els.aiSuggestBtn.onclick = async () => {
    const text = els.ocrTextPreview.value.trim();
    if (!text) return showToast('Run OCR first so AI can read the document text', 'warning');
    els.aiSuggestBtn.disabled = true;
    els.aiSuggestBtn.textContent = 'Analyzing...';
    try {
      const res = await apiFetch('api/ai', {
        method: 'POST',
        body: {
          action: 'analyze',
          title: els.docTitleInput.value.trim(),
          text
        }
      });
      const a = res.analysis;
      if (a.suggestedName) els.docTitleInput.value = a.suggestedName;
      if (a.suggestedCategory) els.docCategorySelect.value = a.suggestedCategory;
      showToast(`AI suggested "${a.suggestedName}" (${a.suggestedCategory})`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      els.aiSuggestBtn.disabled = false;
      els.aiSuggestBtn.textContent = 'AI Name & Category';
    }
  };

  async function buildFinalOutput() {
    if (!pages.length) throw new Error('Scan or upload at least one page before saving.');
    const format = els.docFormatSelect.value; // 'pdf' | 'jpg' | 'png'
    const title =
      els.docTitleInput.value.trim() || `SCAN_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
    const password = els.docPasswordInput?.value || '';

    let blob;
    let ext = format;
    if (format === 'pdf') {
      blob = await imagesToPdfBlob(
        pages.map((p) => p.filteredDataUrl),
        { password, quality: 0.85 }
      );
      if (blob.size > 3_100_000) {
        blob = await imagesToPdfBlob(
          pages.map((p) => p.filteredDataUrl),
          { password, quality: 0.66 }
        );
      }
      if (blob.size > 3_100_000) {
        blob = await imagesToPdfBlob(
          pages.map((p) => p.filteredDataUrl),
          { password, quality: 0.5 }
        );
      }
    } else {
      const img = await loadImg(pages[0].filteredDataUrl);
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);
      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      blob = await new Promise((resolve) => c.toBlob(resolve, mime, 0.9));
      if (format === 'jpg' && blob && blob.size > 3_100_000) {
        blob = await new Promise((resolve) => c.toBlob(resolve, mime, 0.68));
      }
    }

    const ab = await blob.arrayBuffer();
    const base64 = arrayBufferToBase64(ab);

    // Small thumbnail for instant dashboard rendering
    const thumbImg = await loadImg(pages[0].filteredDataUrl);
    const tc = document.createElement('canvas');
    const tw = 260;
    tc.width = tw;
    tc.height = Math.max(1, Math.round((thumbImg.height / Math.max(1, thumbImg.width)) * tw));
    tc.getContext('2d').drawImage(thumbImg, 0, 0, tc.width, tc.height);
    const thumbnailData = tc.toDataURL('image/jpeg', 0.65);

    return {
      blob,
      filename: `${title}.${ext}`,
      payload: {
        title,
        originalFilename: `${title}.${ext}`,
        fileBase64: base64,
        folderId: els.docFolderSelect.value || null,
        category: els.docCategorySelect.value || 'Other',
        extractedText: els.ocrTextPreview.value.trim(),
        pageCount: format === 'pdf' ? pages.length : 1,
        thumbnailData,
        isScanned: true,
        isEncrypted: format === 'pdf' && Boolean(password),
        filterUsed: pages[0]?.filter || 'original',
        ocrPerformed: Boolean(els.ocrTextPreview.value.trim()),
        source: 'camera',
        deviceInfo: navigator.userAgent.slice(0, 150),
        pages: pages.map((p, i) => ({
          pageNumber: i + 1,
          rotationDegrees: p.rotation,
          filterApplied: p.filter,
          ocrText: p.ocrText
        }))
      }
    };
  }

  els.downloadLocalBtn.onclick = async () => {
    try {
      const { blob, filename } = await buildFinalOutput();
      triggerBlobDownload(blob, filename);
      showToast(`Downloaded ${filename}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  els.saveBtn.onclick = async () => {
    els.saveBtn.disabled = true;
    els.saveBtn.textContent = 'Saving...';
    try {
      const { payload } = await buildFinalOutput();

      if (!navigator.onLine) {
        await enqueueOfflineUpload(payload);
        showToast('Offline: Scan queued locally and will sync automatically when internet returns.', 'info', 5000);
        window.location.href = 'dashboard.html';
        return;
      }

      const res = await apiFetch('api/upload', {
        method: 'POST',
        body: payload
      });

      if (res.duplicates?.length) {
        showToast('Saved! Note: A matching duplicate file already exists in your library.', 'warning', 5000);
      } else {
        showToast('Document saved securely to cloud!', 'success');
      }
      setTimeout(() => {
        window.location.href = 'documents.html';
      }, 650);
    } catch (err) {
      if (!navigator.onLine) {
        try {
          const { payload } = await buildFinalOutput();
          await enqueueOfflineUpload(payload);
          showToast('Connection lost — saved to offline sync queue.', 'info');
        } catch (qErr) {
          showToast(qErr.message, 'error');
        }
      } else {
        showToast(err.message || 'Failed to save document', 'error');
      }
      els.saveBtn.disabled = false;
      els.saveBtn.textContent = 'Save to Cloud';
    }
  };

  // Start rear camera right away when Scanner opens
  startCamera();
  window.addEventListener('beforeunload', stopCamera);
}

/* ============================================================================
   Computer Vision & Image Processing Helpers (OpenCV.js + Pure Canvas Fallback)
   ============================================================================ */

function detectDocumentCorners(img) {
  const defaultCorners = [
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 }
  ];

  if (!cvReady || !window.cv?.Mat) {
    return defaultCorners;
  }

  let src = null,
    gray = null,
    blurred = null,
    edges = null,
    contours = null,
    hierarchy = null;
  try {
    const cv = window.cv;
    const maxDim = 640;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);

    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    tmp.getContext('2d').drawImage(img, 0, 0, w, h);

    src = cv.imread(tmp);
    gray = new cv.Mat();
    blurred = new cv.Mat();
    edges = new cv.Mat();
    contours = new cv.MatVector();
    hierarchy = new cv.Mat();

    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
    cv.Canny(blurred, edges, 60, 180);
    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    let bestQuad = null;
    let maxArea = w * h * 0.12; // Must occupy at least 12% of frame

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area > maxArea) {
        const peri = cv.arcLength(cnt, true);
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
        if (approx.rows === 4) {
          maxArea = area;
          bestQuad = [];
          for (let r = 0; r < 4; r++) {
            bestQuad.push({
              x: approx.data32S[r * 2] / w,
              y: approx.data32S[r * 2 + 1] / h
            });
          }
        }
        approx.delete();
      }
      cnt.delete();
    }

    return bestQuad ? orderCornersClockwise(bestQuad) : defaultCorners;
  } catch {
    return defaultCorners;
  } finally {
    src?.delete();
    gray?.delete();
    blurred?.delete();
    edges?.delete();
    contours?.delete();
    hierarchy?.delete();
  }
}

function orderCornersClockwise(pts) {
  const sumSorted = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const tl = sumSorted[0];
  const br = sumSorted[3];
  const diffSorted = [...pts].sort((a, b) => a.y - a.x - (b.y - b.x));
  const tr = diffSorted[0];
  const bl = diffSorted[3];
  return [tl, tr, br, bl];
}

async function warpPerspectiveDataUrl(img, corners) {
  const w = img.width;
  const h = img.height;
  const srcPts = corners.map((c) => ({ x: c.x * w, y: c.y * h }));

  const topW = Math.hypot(srcPts[1].x - srcPts[0].x, srcPts[1].y - srcPts[0].y);
  const botW = Math.hypot(srcPts[2].x - srcPts[3].x, srcPts[2].y - srcPts[3].y);
  const leftH = Math.hypot(srcPts[3].x - srcPts[0].x, srcPts[3].y - srcPts[0].y);
  const rightH = Math.hypot(srcPts[2].x - srcPts[1].x, srcPts[2].y - srcPts[1].y);

  const outW = Math.max(200, Math.min(1800, Math.round(Math.max(topW, botW))));
  const outH = Math.max(200, Math.min(2400, Math.round(Math.max(leftH, rightH))));

  if (cvReady && window.cv?.Mat) {
    let srcMat, dstMat, srcTri, dstTri, M;
    try {
      const cv = window.cv;
      const inCanvas = document.createElement('canvas');
      inCanvas.width = w;
      inCanvas.height = h;
      inCanvas.getContext('2d').drawImage(img, 0, 0);

      srcMat = cv.imread(inCanvas);
      dstMat = new cv.Mat();
      srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
        srcPts[0].x, srcPts[0].y,
        srcPts[1].x, srcPts[1].y,
        srcPts[2].x, srcPts[2].y,
        srcPts[3].x, srcPts[3].y
      ]);
      dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, outW, 0, outW, outH, 0, outH]);
      M = cv.getPerspectiveTransform(srcTri, dstTri);
      cv.warpPerspective(srcMat, dstMat, M, new cv.Size(outW, outH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);

      const outCanvas = document.createElement('canvas');
      cv.imshow(outCanvas, dstMat);
      return outCanvas.toDataURL('image/jpeg', 0.92);
    } catch {
      // Fallback below
    } finally {
      srcMat?.delete();
      dstMat?.delete();
      srcTri?.delete();
      dstTri?.delete();
      M?.delete();
    }
  }

  // Fallback bounding crop if OpenCV WASM unavailable
  const minX = Math.max(0, Math.min(...srcPts.map((p) => p.x)));
  const maxX = Math.min(w, Math.max(...srcPts.map((p) => p.x)));
  const minY = Math.max(0, Math.min(...srcPts.map((p) => p.y)));
  const maxY = Math.min(h, Math.max(...srcPts.map((p) => p.y)));
  const cropW = Math.max(100, maxX - minX);
  const cropH = Math.max(100, maxY - minY);

  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  c.getContext('2d').drawImage(img, minX, minY, cropW, cropH, 0, 0, outW, outH);
  return c.toDataURL('image/jpeg', 0.92);
}

async function applyEnhancements(page) {
  const img = await loadImg(page.warpedDataUrl);
  const rot = page.rotation || 0;
  const swap = rot === 90 || rot === 270;

  const c = document.createElement('canvas');
  c.width = swap ? img.height : img.width;
  c.height = swap ? img.width : img.height;
  const ctx = c.getContext('2d');

  ctx.save();
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  ctx.restore();

  if (
    page.filter === 'original' &&
    page.brightness === 0 &&
    page.contrast === 0 &&
    page.sharpen === 0
  ) {
    return c.toDataURL('image/jpeg', 0.9);
  }

  const imgData = ctx.getImageData(0, 0, c.width, c.height);
  const d = imgData.data;
  const brightOffset = (page.brightness || 0) * 2.1;
  const contrastFactor = Math.pow((100 + (page.contrast || 0)) / 100, 1.35);

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    if (page.filter === 'grayscale' || page.filter === 'bw' || page.filter === 'clear') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = g = b = lum;
    }

    // Apply brightness & contrast
    r = (r - 128) * contrastFactor + 128 + brightOffset;
    g = (g - 128) * contrastFactor + 128 + brightOffset;
    b = (b - 128) * contrastFactor + 128 + brightOffset;

    if (page.filter === 'bw') {
      const avg = (r + g + b) / 3;
      const bwVal = avg > 142 ? 255 : 18;
      r = g = b = bwVal;
    } else if (page.filter === 'enhanced') {
      // Push near-whites cleaner while keeping ink dark
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 185) {
        r = Math.min(255, r + (255 - r) * 0.45);
        g = Math.min(255, g + (255 - g) * 0.45);
        b = Math.min(255, b + (255 - b) * 0.45);
      } else if (lum < 110) {
        r *= 0.85;
        g *= 0.85;
        b *= 0.85;
      }
    } else if (page.filter === 'clear') {
      // Document Clear: bright white paper background, high ink clarity
      const lum = (r + g + b) / 3;
      const val = lum > 165 ? 255 : Math.max(0, (lum - 30) * 1.15);
      r = g = b = val;
    }

    d[i] = Math.max(0, Math.min(255, r));
    d[i + 1] = Math.max(0, Math.min(255, g));
    d[i + 2] = Math.max(0, Math.min(255, b));
  }

  ctx.putImageData(imgData, 0, 0);

  if ((page.sharpen || 0) > 0) {
    applySharpenConvolution(ctx, c.width, c.height, page.sharpen / 100);
  }

  return c.toDataURL('image/jpeg', 0.9);
}

function applySharpenConvolution(ctx, w, h, amount) {
  const src = ctx.getImageData(0, 0, w, h);
  const dst = ctx.createImageData(w, h);
  const s = src.data;
  const o = dst.data;
  const k = Math.min(1, amount) * 0.85;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = s[idx + c];
        const neighbors =
          (s[((y - 1) * w + x) * 4 + c] +
            s[((y + 1) * w + x) * 4 + c] +
            s[(y * w + x - 1) * 4 + c] +
            s[(y * w + x + 1) * 4 + c]) *
          0.25;
        const val = center + (center - neighbors) * k * 2.2;
        o[idx + c] = Math.max(0, Math.min(255, val));
      }
      o[idx + 3] = s[idx + 3];
    }
  }
  ctx.putImageData(dst, 0, 0);
}

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('Failed to load image'));
    i.src = src;
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}
