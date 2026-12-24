/* plate-ocr demo app (index.html) — UI layer over plate-ocr.js */
import { createPlateOCR, PlateOCRError, decodePlateText, MODEL_VERSION } from './plate-ocr.js';
import { createScanVoter } from './scan-vote.js';

const $ = (id) => document.getElementById(id);
const photo = $('photo');
const video = $('video');
const overlay = $('overlay');
const stage = $('stage');
const placeholder = $('placeholder');
const loadingOverlay = $('loadingOverlay');
const loadingCard = loadingOverlay.querySelector('.loading-card');
const loadingTitle = $('loadingTitle');
const loadingFile = $('loadingFile');
const loadingPct = $('loadingPct');
const loadingHint = $('loadingHint');
const progressFill = $('progressFill');
const retryBtn = $('retryBtn');
const statusBadge = $('statusBadge');
const statusText = $('statusText');
const busyChip = $('busyChip');
const cameraBtn = $('cameraBtn');
const cameraBtnText = $('cameraBtnText');
const uploadBtn = $('uploadBtn');
const pasteBtn = $('pasteBtn');
const fileInput = $('fileInput');
const resultBody = $('resultBody');
const sourceTag = $('sourceTag');
const textList = $('textList');
const historyList = $('historyList');
const textCount = $('textCount');
const histCount = $('histCount');
const tabTexts = $('tabTexts');
const tabHistory = $('tabHistory');
const copyListBtn = $('copyListBtn');
const csvBtn = $('csvBtn');
const clearHistBtn = $('clearHistBtn');
const modePlateBtn = $('modePlate');
const modeAllBtn = $('modeAll');
const toastEl = $('toast');
const dropHint = $('dropHint');
const camTools = $('camTools');
const camZoom = $('camZoom');
const zoomOutBtn = $('zoomOutBtn');
const zoomInBtn = $('zoomInBtn');
const zoomLabel = $('zoomLabel');
const torchBtn = $('torchBtn');
const guide = $('guide');
const pauseOverlay = $('pauseOverlay');
const scanBar = $('scanBar');
const scanPlate = $('scanPlate');
const scanHint = $('scanHint');
const scanManualBtn = $('scanManualBtn');
const manualBtn = $('manualBtn');
const manualModal = $('manualModal');
const manualInput = $('manualInput');
const manualMsg = $('manualMsg');
const manualAdd = $('manualAdd');
const manualCancel = $('manualCancel');
const manualClose = $('manualClose');
const histTools = $('histTools');
const histAllBtn = $('histAllBtn');
const histTodayBtn = $('histTodayBtn');
const histSearch = $('histSearch');
// mobile app shell (<=767px): compact result bar + bottom tabs (스캔 / 기록 / 샘플)
const appEl = document.querySelector('.app');
const mResult = $('mResult');
const mPlate = $('mPlate');
const mConf = $('mConf');
const mMeta = $('mMeta');
const mCopyBtn = $('mCopyBtn');
const mHistCount = $('mHistCount');
const mTabs = Array.from(document.querySelectorAll('.mtab'));

const state = {
  ocr: null,
  ready: false,
  mode: 'plate',        // 'plate' | 'all'
  listTab: 'texts',     // 'texts' | 'history'
  lastResult: null,
  lastSource: '',
  history: [],
  histSeq: 0,
  busy: false,
  cameraOn: false,
  cameraStream: null,
  scanTimer: null,
  frameCanvas: null,
  lastCameraPlate: '',
  lastCameraAddAt: 0,
  voter: null,
  cameraPaused: false,
  manualResume: false,
  cameraTrack: null,
  zoomCaps: null,
  zoomValue: 1,
  torchSupported: false,
  torchOn: false,
  lastBlob: null,
  lastBlobLabel: '',
  histFilter: 'all',
  histQuery: '',
  activeSample: null,
  sampleCache: new Map(),
  photoUrl: '',
  sawCache: false,
  dpr: 1,
  toastTimer: null,
  dragDepth: 0,
  runToken: 0,
  mtab: 'scan',        // 'scan' | 'history' | 'samples' (mobile bottom tab)
  mtabResume: false,   // camera was paused by switching away from the scan tab
  lastResultAt: 0,
  lastError: '',
};

/* ────────────────────────────── helpers ────────────────────────────── */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pct1 = (v) => `${(clamp(v || 0, 0, 1) * 100).toFixed(1)}%`;
const fmtMB = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
const fmtMs = (ms) => `${Math.round(ms || 0)}ms`;
const hhmmss = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const dateTimeStr = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function toast(msg, ms = 2200) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

async function copyText(text, btn) {
  if (!text) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch { ok = false; }
  }
  if (ok) {
    toast('복사했습니다');
    if (btn) {
      const old = btn.textContent;
      btn.textContent = '복사됨';
      btn.classList.add('copied');
      setTimeout(() => { btn.textContent = old; btn.classList.remove('copied'); }, 1200);
    }
  } else {
    toast('복사하지 못했습니다');
  }
}

/* ────────────────────────── model boot / status ────────────────────── */

function setStatus(kind, text, title) {
  statusBadge.className = `badge badge-${kind}`;
  statusText.textContent = text;
  if (title !== undefined) statusBadge.title = title;
}

function setControlsEnabled(on) {
  cameraBtn.disabled = !on;
  uploadBtn.disabled = !on;
  pasteBtn.disabled = !on;
  manualBtn.disabled = !on;
  document.querySelectorAll('.chip').forEach((b) => { b.disabled = !on; });
  if (!on) {
    copyListBtn.disabled = true;
    csvBtn.disabled = true;
    clearHistBtn.disabled = true;
  }
}

function showLoadingOverlay(on) {
  loadingOverlay.hidden = !on;
}

function handleProgress(p) {
  if (!p || p.stage === 'error') return;
  const pct = clamp(Math.round((p.overall ?? 0) * 100), 0, 100);
  let title = '모델 준비 중…';
  let file = 'onnxruntime-web';
  if (p.stage === 'ort') {
    title = '런타임 준비 중…';
  } else if (p.stage === 'download') {
    title = p.cached ? `${p.file} 캐시에서 불러오는 중` : `${p.file} 내려받는 중…`;
    if (p.cached) {
      file = `${p.file} · 캐시됨`;
      state.sawCache = true;
    } else if (p.total > 0) {
      file = `${p.file} · ${fmtMB(p.loaded || 0)} / ${fmtMB(p.total)}`;
    } else {
      file = `${p.file} · ${fmtMB(p.loaded || 0)}`;
    }
  } else if (p.stage === 'compile') {
    title = `${p.file} 초기화 중…`;
    file = p.file;
  } else if (p.stage === 'done') {
    title = '모델 준비 완료';
    file = 'det.onnx + rec.onnx + dict.txt';
  }
  loadingCard.classList.remove('is-error');
  loadingTitle.textContent = title;
  loadingFile.textContent = file;
  loadingPct.textContent = `${pct}%`;
  progressFill.style.width = `${pct}%`;
  loadingHint.textContent = '최초 1회 모델(약 18MB)을 내려받아 기기에 캐시합니다 · 모든 추론은 이 기기에서 실행됩니다';
  retryBtn.hidden = true;
  setStatus('loading', `모델 준비 중 ${pct}%`);
}

function handleReady(info) {
  state.ready = true;
  showLoadingOverlay(false);
  setControlsEnabled(true);
  const detail = `ORT web ${info.ortVersion} · WASM 스레드 ${info.numThreads}`
    + `${info.crossOriginIsolated ? ' (crossOriginIsolated)' : ''} · 사전 ${info.dictSize.toLocaleString()}자 · `
    + `모델 ${fmtMB(info.models.det.bytes)} + ${fmtMB(info.models.rec.bytes)}${state.sawCache ? ' (캐시)' : ''}`;
  setStatus('ready', state.sawCache ? '준비 완료 · 캐시' : '준비 완료', detail);
  updateActionButtons();
}

function handleInitError(err) {
  state.ready = false;
  showLoadingOverlay(true);
  loadingCard.classList.add('is-error');
  loadingTitle.textContent = '모델을 준비하지 못했습니다';
  loadingFile.textContent = '';
  loadingPct.textContent = '';
  progressFill.style.width = '0%';
  let hint = err && err.message ? err.message : '알 수 없는 오류가 발생했습니다.';
  if (err && err.detail && err.detail.cause) hint += ` (${err.detail.cause})`;
  loadingHint.textContent = hint;
  retryBtn.hidden = false;
  setStatus('error', '모델 오류', hint);
}

async function boot() {
  state.ready = false;
  state.sawCache = false;
  setControlsEnabled(false);
  setStatus('loading', '모델 준비 중 0%');
  loadingCard.classList.remove('is-error');
  loadingTitle.textContent = '모델 준비 중…';
  loadingFile.textContent = 'onnxruntime-web';
  loadingPct.textContent = '0%';
  progressFill.style.width = '0%';
  loadingHint.textContent = '최초 1회 모델(약 18MB)을 내려받아 기기에 캐시합니다 · 모든 추론은 이 기기에서 실행됩니다';
  retryBtn.hidden = true;
  showLoadingOverlay(true);

  if (state.ocr) {
    try { await state.ocr.dispose(); } catch { /* ignore */ }
    state.ocr = null;
  }
  const ocr = createPlateOCR({
    maxSide: 1600,
    onProgress: handleProgress,
  });
  state.ocr = ocr;
  try {
    const info = await ocr.ready;
    if (state.ocr === ocr) handleReady(info);
  } catch (err) {
    if (state.ocr === ocr) handleInitError(err);
  }
}

/* ──────────────────────────── image loading ────────────────────────── */

async function loadPhotoFromBlob(blob) {
  const url = URL.createObjectURL(blob);
  if (state.photoUrl) URL.revokeObjectURL(state.photoUrl);
  state.photoUrl = url;
  photo.hidden = false;
  video.hidden = true;
  placeholder.style.display = 'none';
  await new Promise((resolve, reject) => {
    photo.onload = () => resolve();
    photo.onerror = () => reject(new PlateOCRError('INVALID_IMAGE', '이미지를 표시할 수 없습니다. 다른 형식의 사진을 사용해 보세요.'));
    photo.src = url;
  });
  resizeOverlay();
}

function showPhotoUrl(url) {
  if (state.photoUrl && state.photoUrl.startsWith('blob:')) URL.revokeObjectURL(state.photoUrl);
  state.photoUrl = '';
  photo.onload = () => { resizeOverlay(); drawOverlay(); };
  photo.src = url;
  photo.hidden = false;
  video.hidden = true;
  placeholder.style.display = 'none';
}

function setActiveSample(btn) {
  if (state.activeSample && state.activeSample !== btn) state.activeSample.classList.remove('active');
  state.activeSample = btn || null;
  if (btn) btn.classList.add('active');
}

async function loadSample(btn) {
  if (!state.ready) return;
  if (state.cameraOn) stopCamera(false);
  if (state.busy) { toast('인식 중입니다. 잠시만 기다려 주세요.'); return; }
  const url = btn.dataset.sample;
  const label = `샘플 · ${btn.dataset.label || ''}`.replace(/ · $/, '');
  setActiveSample(btn);
  try {
    let blob = state.sampleCache.get(url);
    if (!blob) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      blob = await res.blob();
      state.sampleCache.set(url, blob);
    }
    await runStillRecognize(blob, label);
  } catch (err) {
    toast('샘플 이미지를 불러오지 못했습니다.');
  }
}

async function runStillRecognize(blob, label, { addHistory = true } = {}) {
  if (!state.ready || !state.ocr) return;
  const token = ++state.runToken;
  setBusy(true);
  try {
    await loadPhotoFromBlob(blob);
    const result = await state.ocr.recognize(blob, { fullText: state.mode === 'all' });
    if (token !== state.runToken) return;
    state.lastResult = result;
    state.lastResultAt = Date.now();
    state.lastError = '';
    state.lastSource = label;
    state.lastBlob = blob;
    state.lastBlobLabel = label;
    sourceTag.textContent = label;
    renderResultCard();
    renderList();
    drawOverlay();
    if (addHistory) addHistoryFromResult(result, label);
  } catch (err) {
    const msg = err && err.message ? err.message : '인식 중 오류가 발생했습니다.';
    toast(msg, 3200);
    renderErrorCard(msg);
  } finally {
    if (token === state.runToken) setBusy(false);
  }
}

function setBusy(on) {
  state.busy = on;
  busyChip.hidden = !on;
}

async function handleFile(file, label) {
  if (!state.ready) return;
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) {
    toast('이미지 파일만 인식할 수 있습니다.');
    return;
  }
  if (state.cameraOn) stopCamera(false);
  if (state.busy) { toast('인식 중입니다. 잠시만 기다려 주세요.'); return; }
  setActiveSample(null);
  await runStillRecognize(file, label);
}

/* ────────────────────────────── camera ─────────────────────────────── */

function cameraErrorMessage(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return '카메라 권한이 거부되었습니다. 브라우저 주소창의 카메라 권한을 허용해 주세요.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return '사용 가능한 카메라를 찾지 못했습니다.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '카메라가 다른 앱에서 사용 중이거나 시작할 수 없습니다.';
  }
  return '카메라를 시작하지 못했습니다. HTTPS 페이지에서 카메라 권한을 확인해 주세요.';
}

async function startCamera() {
  if (!state.ready) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('이 브라우저에서는 카메라를 사용할 수 없습니다.');
    return;
  }
  if (state.busy) { toast('인식 중입니다. 잠시만 기다려 주세요.'); return; }
  setActiveSample(null);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (!state.ready) { stream.getTracks().forEach((t) => t.stop()); return; }
    state.cameraStream = stream;
    state.cameraTrack = stream.getVideoTracks ? (stream.getVideoTracks()[0] || null) : null;
    video.srcObject = stream;
    await video.play();
    photo.hidden = true;
    video.hidden = false;
    placeholder.style.display = 'none';
    state.cameraOn = true;
    state.cameraPaused = false;
    state.lastResult = null;
    state.lastResultAt = 0;
    state.lastError = '';
    state.mtabResume = false;
    state.lastSource = '카메라';
    sourceTag.textContent = '카메라';
    cameraBtn.classList.add('btn-recording');
    cameraBtnText.textContent = '카메라 정지';
    if (!state.voter) state.voter = createScanVoter();
    state.voter.reset();
    setCameraUi(true);
    setupCameraControls();
    resetScanStatus();
    resizeOverlay();
    clearOverlay();
    scheduleScan(120);
  } catch (err) {
    const msg = cameraErrorMessage(err);
    toast(msg, 3200);
    renderErrorCard(msg);
  }
}

function stopCamera(keepFrame = true) {
  const wasOn = state.cameraOn;
  state.cameraOn = false;
  state.cameraPaused = false;
  state.mtabResume = false;
  clearTimeout(state.scanTimer);
  state.scanTimer = null;
  if (state.cameraTrack) {
    try { state.cameraTrack.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {}); } catch { /* ignore */ }
  }
  state.cameraTrack = null;
  state.zoomCaps = null;
  state.torchSupported = false;
  state.torchOn = false;
  if (state.cameraStream) {
    try { state.cameraStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    state.cameraStream = null;
  }
  try { video.pause(); } catch { /* ignore */ }
  video.srcObject = null;
  video.hidden = true;
  cameraBtn.classList.remove('btn-recording');
  cameraBtnText.textContent = '카메라 시작';
  setCameraUi(false);
  if (state.voter) state.voter.reset();
  if (wasOn && keepFrame && state.frameCanvas && state.lastResult) {
    try { showPhotoUrl(state.frameCanvas.toDataURL('image/jpeg', 0.9)); return; } catch { /* ignore */ }
  }
  if (!state.lastResult) {
    photo.hidden = true;
    placeholder.style.display = '';
    clearOverlay();
  } else if (photo.src) {
    photo.hidden = false;
  }
}

/* ─────────────────── camera viewfinder helpers ─────────────────────── */

function setCameraUi(on) {
  stage.classList.toggle('camera-on', on);
  camTools.hidden = !on;
  guide.hidden = !on;
  scanBar.hidden = !on;
  if (!on) {
    pauseOverlay.hidden = true;
    stage.classList.remove('is-paused');
    torchBtn.classList.remove('is-on');
    torchBtn.setAttribute('aria-pressed', 'false');
  }
}

function resetScanStatus() {
  scanPlate.classList.remove('is-pending', 'is-confirmed');
  scanPlate.textContent = '번호판을 찾는 중…';
  updateScanHint();
}

function updateScanHint() {
  scanHint.textContent = state.cameraPaused
    ? '일시정지 중 · 화면을 탭하면 다시 스캔합니다'
    : '번호판을 틀에 맞추세요. 화면을 눌러 멈출 수 있어요';
}

function setupCameraControls() {
  const track = state.cameraTrack;
  state.zoomCaps = null;
  state.torchSupported = false;
  state.torchOn = false;
  let caps = null;
  try { caps = track && track.getCapabilities ? track.getCapabilities() : null; } catch { caps = null; }
  const z = caps && caps.zoom;
  if (z && Number.isFinite(z.min) && Number.isFinite(z.max) && z.max > z.min) {
    let settings = null;
    try { settings = track.getSettings ? track.getSettings() : null; } catch { settings = null; }
    const cur = settings && Number.isFinite(settings.zoom) ? settings.zoom : z.min;
    state.zoomCaps = { min: z.min, max: z.max, step: Math.max(z.step || 0, (z.max - z.min) / 8) };
    state.zoomValue = cur;
  }
  if (caps && caps.torch === true) state.torchSupported = true;
  camZoom.hidden = !state.zoomCaps;
  torchBtn.hidden = !state.torchSupported;
  torchBtn.classList.remove('is-on');
  torchBtn.setAttribute('aria-pressed', 'false');
  updateZoomLabel();
}

function zoomRatio() {
  if (!state.zoomCaps) return 1;
  const { min } = state.zoomCaps;
  return min > 0 ? state.zoomValue / min : state.zoomValue;
}

function updateZoomLabel() {
  const r = zoomRatio();
  const half = Math.round(r * 2) / 2; // display snapped to 0.5× steps (e.g. 1.9× → 2배)
  const txt = Number.isInteger(half) ? String(Math.max(1, half)) : half.toFixed(1);
  zoomLabel.textContent = `${txt}배`;
  if (state.zoomCaps) {
    zoomOutBtn.disabled = state.zoomValue <= state.zoomCaps.min + 1e-6;
    zoomInBtn.disabled = state.zoomValue >= state.zoomCaps.max - 1e-6;
  } else {
    zoomOutBtn.disabled = true;
    zoomInBtn.disabled = true;
  }
}

async function applyZoom(delta) {
  if (!state.zoomCaps || !state.cameraTrack) return;
  const { min, max, step } = state.zoomCaps;
  const next = clamp(state.zoomValue + delta * step, min, max);
  if (next === state.zoomValue) return;
  try {
    await state.cameraTrack.applyConstraints({ advanced: [{ zoom: next }] });
    state.zoomValue = next;
  } catch {
    state.zoomCaps = null;
    camZoom.hidden = true;
    toast('이 기기에서는 줌 조절을 지원하지 않습니다.');
  }
  updateZoomLabel();
}

async function toggleTorch() {
  if (!state.torchSupported || !state.cameraTrack) return;
  const next = !state.torchOn;
  try {
    await state.cameraTrack.applyConstraints({ advanced: [{ torch: next }] });
    state.torchOn = next;
    torchBtn.classList.toggle('is-on', next);
    torchBtn.setAttribute('aria-pressed', String(next));
  } catch {
    state.torchSupported = false;
    torchBtn.hidden = true;
    toast('이 기기에서는 손전등을 켤 수 없습니다.');
  }
}

function setCameraPaused(paused) {
  if (!state.cameraOn) return;
  state.cameraPaused = paused;
  stage.classList.toggle('is-paused', paused);
  pauseOverlay.hidden = !paused;
  updateScanHint();
  if (paused) {
    clearTimeout(state.scanTimer);
    state.scanTimer = null;
    scanPlate.classList.remove('is-pending');
    scanPlate.textContent = '일시정지';
  } else {
    scheduleScan(80);
  }
}

function updateScanStatus(vote) {
  if (scanBar.hidden) return;
  scanPlate.classList.remove('is-pending', 'is-confirmed');
  if (vote.status === 'confirmed') {
    scanPlate.textContent = `확정 · ${vote.plate}`;
    scanPlate.classList.add('is-confirmed');
  } else if (vote.status === 'pending') {
    scanPlate.textContent = `후보 확인 중 ${vote.count}/${vote.need}… ${vote.plate}`;
    scanPlate.classList.add('is-pending');
  } else if (vote.status === 'cooldown') {
    scanPlate.textContent = `확정됨 · ${vote.plate}`;
    scanPlate.classList.add('is-confirmed');
  } else {
    scanPlate.textContent = '번호판을 찾는 중…';
  }
  updateScanHint();
}

function handleCameraVote(result) {
  const top = result.plates && result.plates[0];
  if (!state.voter) state.voter = createScanVoter();
  const vote = state.voter.push(top ? top.plate : '');
  updateScanStatus(vote);
  if (vote.status === 'confirmed') {
    addHistoryFromResult(result, '카메라');
    toast(`확정 · ${vote.plate}`, 1500);
  }
}

function toggleCamera() {
  if (state.cameraOn) stopCamera(true);
  else startCamera();
}

function scheduleScan(delay) {
  clearTimeout(state.scanTimer);
  state.scanTimer = setTimeout(scanTick, delay);
}

function captureVideoFrame() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const s = Math.min(1, 1280 / Math.max(vw, vh));
  const w = Math.max(1, Math.round(vw * s));
  const h = Math.max(1, Math.round(vh * s));
  const c = state.frameCanvas || (state.frameCanvas = document.createElement('canvas'));
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

async function scanTick() {
  if (!state.cameraOn || !state.ready || !state.ocr) return;
  if (state.cameraPaused) return;
  if (state.busy) { scheduleScan(150); return; }
  if (video.readyState < 2 || !video.videoWidth) { scheduleScan(200); return; }
  setBusy(true);
  try {
    const frame = captureVideoFrame();
    if (!frame) return;
    // Live frames must stay snappy: no failure retries, general-OCR toggle respected.
    const result = await state.ocr.recognize(frame, {
      maxSide: 1280,
      fullText: state.mode === 'all',
      retryOnFail: false,
    });
    if (!state.cameraOn || state.cameraPaused) return;
    state.lastResult = result;
    state.lastResultAt = Date.now();
    state.lastError = '';
    state.lastSource = '카메라';
    sourceTag.textContent = '카메라';
    renderResultCard();
    renderList();
    drawOverlay();
    handleCameraVote(result);
  } catch (err) {
    console.warn('[plate-ocr] scan error:', err);
  } finally {
    setBusy(false);
    if (state.cameraOn && !state.cameraPaused) scheduleScan(250);
  }
}

/* ────────────────────────── overlay rendering ──────────────────────── */

function resizeOverlay() {
  const rect = stage.getBoundingClientRect();
  const dpr = clamp(window.devicePixelRatio || 1, 1, 2.5);
  state.dpr = dpr;
  overlay.width = Math.max(1, Math.round(rect.width * dpr));
  overlay.height = Math.max(1, Math.round(rect.height * dpr));
  clearOverlay();
  drawOverlay();
}

function clearOverlay() {
  const ctx = overlay.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, overlay.width, overlay.height);
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function strokePolygon(ctx, pts, color, width, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineJoin = 'round';
  // white halo for contrast on any background
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.strokeStyle = 'rgba(255,255,255,.85)';
  ctx.lineWidth = width + 2;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

function strokeRoundedRect(ctx, x, y, w, h, color, width, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  roundRectPath(ctx, x, y, w, h, 8);
  ctx.strokeStyle = 'rgba(255,255,255,.85)';
  ctx.lineWidth = width + 2;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

function drawPill(ctx, x, y, text, { bg = '#059669', fg = '#ffffff', bold = true, fontSize = 12, stageW = 0, stageH = 0 } = {}) {
  ctx.save();
  ctx.font = `${bold ? 800 : 600} ${fontSize}px Pretendard, "Noto Sans KR", system-ui, sans-serif`;
  const tw = ctx.measureText(text).width;
  const padX = 7;
  const h = fontSize + 8;
  const w = tw + padX * 2;
  let bx = x;
  let by = y - h - 4;
  if (by < 3) by = y + 4;
  if (stageW) bx = clamp(bx, 3, Math.max(3, stageW - w - 3));
  if (stageH) by = clamp(by, 3, Math.max(3, stageH - h - 3));
  roundRectPath(ctx, bx, by, w, h, 6);
  ctx.fillStyle = bg;
  ctx.shadowColor = 'rgba(0,0,0,.22)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = fg;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, bx + padX, by + h / 2 + 0.5);
  ctx.restore();
}

function drawOverlay() {
  const ctx = overlay.getContext('2d');
  const dpr = state.dpr || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  const res = state.lastResult;
  if (!res || !res.width || !res.height) return;
  if (loadingOverlay.hidden === false) return;

  const cw = stage.clientWidth;
  const ch = stage.clientHeight;
  // Mobile portrait live camera fills the tall viewfinder with object-fit: cover,
  // so boxes must map with the cover scale there (still photos stay letterboxed/contain).
  const fitCover = state.cameraOn && window.matchMedia('(max-width: 767px)').matches;
  const scale = fitCover ? Math.max(cw / res.width, ch / res.height) : Math.min(cw / res.width, ch / res.height);
  const dw = res.width * scale;
  const dh = res.height * scale;
  const ox = (cw - dw) / 2;
  const oy = (ch - dh) / 2;
  const mx = (x) => ox + x * scale;
  const my = (y) => oy + y * scale;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const texts = res.texts || [];
  const plates = res.plates || [];
  const boxPlate = new Map();
  plates.forEach((pl) => {
    pl.boxIndices.forEach((i) => { if (!boxPlate.has(i)) boxPlate.set(i, pl); });
  });
  const showAll = state.mode === 'all';

  // Non-plate text boxes
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i];
    if (!t.text || boxPlate.has(i)) continue;
    const poly = t.box.map(([x, y]) => [mx(x), my(y)]);
    strokePolygon(ctx, poly, '#3b82f6', showAll ? 1.8 : 1.3, showAll ? 0.95 : 0.55);
    if (showAll) {
      const top = Math.min(...poly.map((p) => p[1]));
      const label = `${t.text.length > 22 ? t.text.slice(0, 21) + '…' : t.text} ${Math.round(t.confidence * 100)}%`;
      drawPill(ctx, poly[0][0], top, label, { bg: 'rgba(37,99,235,.92)', bold: false, fontSize: 11.5, stageW: cw, stageH: ch });
    }
  }

  // Plate boxes (green, top candidate strongest)
  plates.slice(0, 3).forEach((pl, pi) => {
    const isTop = pi === 0;
    const color = isTop ? '#16a34a' : '#34d399';
    if (pl.bbox && pl.bbox.w > 0 && pl.bbox.h > 0) {
      const x = mx(pl.bbox.x) - 3;
      const y = my(pl.bbox.y) - 3;
      const w = pl.bbox.w * scale + 6;
      const h = pl.bbox.h * scale + 6;
      strokeRoundedRect(ctx, x, y, w, h, color, isTop ? 2.6 : 1.6, isTop ? 1 : 0.8);
      if (isTop) {
        drawPill(ctx, x, y, `${pl.plate} · ${Math.round(pl.confidence * 100)}%`, { bg: '#059669', bold: true, fontSize: 13, stageW: cw, stageH: ch });
      }
    }
    if (isTop) {
      pl.boxIndices.forEach((idx) => {
        const t = texts[idx];
        if (!t) return;
        const poly = t.box.map(([x, y]) => [mx(x), my(y)]);
        strokePolygon(ctx, poly, '#16a34a', 1.6, 0.95);
      });
    }
  });
}

/* ─────────────────────────── result rendering ──────────────────────── */

function pickBestText(texts) {
  let best = null;
  for (const t of texts || []) {
    if (!t.text || !t.text.trim()) continue;
    if (!best || t.confidence > best.confidence) best = t;
  }
  return best;
}

function timingChips(res) {
  const t = res.timings || {};
  const det = Math.round((t.preprocessMs || 0) + (t.detectMs || 0));
  const rec = Math.round(t.recMs || 0);
  const total = Math.round(t.totalWithClientMs != null ? t.totalWithClientMs : (t.totalMs || 0));
  return `<div class="meta-row">
    <span class="meta-chip">검출 ${fmtMs(det)}</span>
    <span class="meta-chip">인식 ${fmtMs(rec)}</span>
    <span class="meta-chip">전체 ${fmtMs(total)}</span>
    <span class="meta-chip">텍스트 ${(res.texts || []).length}개</span>
  </div>`;
}

function renderResultCard() {
  const res = state.lastResult;
  if (!res) {
    resultBody.classList.add('is-empty');
    resultBody.innerHTML = `<div class="empty-msg">
      <p class="empty-title">아직 인식한 이미지가 없습니다</p>
      <p class="empty-sub">샘플 버튼을 누르거나 사진·카메라로 번호판을 비춰 보세요.</p>
    </div>`;
    renderMobileResult();
    return;
  }
  resultBody.classList.remove('is-empty');
  const top = res.plates && res.plates[0];
  const best = pickBestText(res.texts);

  if (top) {
    const conf = clamp(top.confidence * 100, 0, 100);
    const others = res.plates.slice(1, 3);
    resultBody.innerHTML = `
      <div class="plate-main">
        <div>
          <div class="plate-cap">인식된 번호판 <span class="fmt-badge">${esc(top.formatLabel)}</span></div>
          <div class="plate-number" id="plateNumber">${esc(top.plate)}</div>
        </div>
        <button class="copy-btn" data-copy="${esc(top.plate)}">복사</button>
      </div>
      <div class="conf-row">
        <span class="conf-label">신뢰도</span>
        <div class="conf-bar"><i style="width:${conf.toFixed(1)}%"></i></div>
        <span class="conf-val">${conf.toFixed(1)}%</span>
      </div>
      ${timingChips(res)}
      ${top.corrected ? `<p class="note-line">오인식 문자를 보정했습니다 (원문: “${esc(top.raw.trim())}”)</p>` : ''}
      ${others.length ? `<p class="alt-line">다른 후보: ${others.map((p) => `<b>${esc(p.plate)}</b> ${Math.round(p.confidence * 100)}%`).join(' · ')}</p>` : ''}
    `;
    renderMobileResult();
    return;
  }

  if (best) {
    const conf = clamp(best.confidence * 100, 0, 100);
    resultBody.innerHTML = `
      <div class="plate-main">
        <div>
          <div class="plate-cap">번호판 미검출 · 최고 신뢰 텍스트</div>
          <div class="plate-number is-text">${esc(best.text)}</div>
        </div>
        <button class="copy-btn" data-copy="${esc(best.text)}">복사</button>
      </div>
      <div class="conf-row">
        <span class="conf-label">신뢰도</span>
        <div class="conf-bar blue"><i style="width:${conf.toFixed(1)}%"></i></div>
        <span class="conf-val">${conf.toFixed(1)}%</span>
      </div>
      ${timingChips(res)}
      <p class="note-line">한국 번호판 형식(예: 123가4567, 45나6789, 서울31가1234)과 일치하는 텍스트가 없습니다.</p>
    `;
    renderMobileResult();
    return;
  }

  resultBody.innerHTML = `
    <p class="noplate-title">번호판을 찾지 못했습니다</p>
    <p class="noplate-sub">번호판이 화면에 크게 보이도록 다시 촬영하거나, 사진을 바꿔 시도해 보세요.</p>
    ${timingChips(res)}
  `;
  renderMobileResult();
}

function renderErrorCard(msg) {
  state.lastError = msg || '인식하지 못했습니다';
  if (!state.lastResult) {
    resultBody.classList.remove('is-empty');
    resultBody.innerHTML = `
      <p class="noplate-title">인식하지 못했습니다</p>
      <p class="noplate-sub">${esc(msg)}</p>
    `;
  }
  renderMobileResult();
}

/* ─────────────────────── mobile compact result bar ─────────────────── */

function renderMobileResult() {
  if (!mResult) return;
  const res = state.lastResult;
  const top = res && res.plates && res.plates[0];
  const best = res ? pickBestText(res.texts) : null;
  const lastHist = state.history[0] || null;
  const histNewer = !!(lastHist && (!state.lastResultAt || lastHist.at.getTime() > state.lastResultAt));
  const count = state.history.length;
  mResult.classList.remove('is-empty', 'is-confirmed', 'is-text');
  let plateText = '';
  let confText = '';
  let prefix = '';

  if (histNewer && lastHist.plate) {
    plateText = lastHist.plate;
    confText = (lastHist.manual || lastHist.confidence == null) ? '' : pct1(lastHist.confidence);
    prefix = `${lastHist.source || '기록'} · ${hhmmss(lastHist.at)}`;
    mResult.classList.add('is-confirmed');
  } else if (top) {
    plateText = top.plate;
    confText = pct1(top.confidence);
    prefix = `${state.lastSource || '결과'}${state.lastResultAt ? ` · ${hhmmss(new Date(state.lastResultAt))}` : ''}`;
    if (state.lastSource === '카메라') mResult.classList.add('is-confirmed');
  } else if (best) {
    plateText = best.text;
    confText = pct1(best.confidence);
    prefix = `${state.lastSource || '결과'} · 번호판 미검출`;
    mResult.classList.add('is-text');
  } else if (res) {
    plateText = '번호판 미검출';
    prefix = `${state.lastSource || '결과'}${state.lastResultAt ? ` · ${hhmmss(new Date(state.lastResultAt))}` : ''}`;
    mResult.classList.add('is-empty');
  }

  if (plateText) {
    mPlate.textContent = plateText;
    mPlate.classList.remove('is-muted');
    mConf.textContent = confText;
    mConf.hidden = !confText;
    mCopyBtn.dataset.copy = plateText;
    mCopyBtn.hidden = false;
    mCopyBtn.disabled = false;
    mMeta.textContent = `${prefix}${prefix ? ' · ' : ''}기록 ${count}건`;
    return;
  }

  mConf.hidden = true;
  mCopyBtn.hidden = true;
  mCopyBtn.disabled = true;
  mCopyBtn.dataset.copy = '';
  mPlate.classList.add('is-muted');
  mResult.classList.add('is-empty');
  if (state.lastError) {
    mPlate.textContent = '인식하지 못했습니다';
    mMeta.textContent = state.lastError;
  } else {
    mPlate.textContent = '인식 대기 중';
    mMeta.textContent = '샘플·카메라·사진으로 번호판을 인식해 보세요';
  }
}

function setMobileTab(tab) {
  if (state.mtab === tab) return;
  const prev = state.mtab;
  state.mtab = tab;
  appEl.dataset.mtab = tab;
  mTabs.forEach((b) => {
    const on = b.dataset.mtab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  // Leaving the scan tab pauses the live camera; coming back resumes it.
  if (tab !== 'scan' && state.cameraOn) {
    if (!state.cameraPaused) { state.mtabResume = true; setCameraPaused(true); }
  } else if (tab === 'scan' && state.cameraOn && state.mtabResume) {
    state.mtabResume = false;
    setCameraPaused(false);
  }
  if (tab === 'history') renderList();
  if (tab === 'scan' && prev !== 'scan') requestAnimationFrame(() => resizeOverlay());
}

/* ──────────────────────────── list rendering ───────────────────────── */

function isPrimaryPlateBox(res, textIndex) {
  const top = res.plates && res.plates[0];
  return !!(top && top.boxIndices.includes(textIndex));
}

function renderList() {
  if (state.listTab === 'history') renderHistoryList();
  else renderTextList();
  updateActionButtons();
}

function renderTextList() {
  const res = state.lastResult;
  const texts = res ? (res.texts || []) : [];
  textCount.textContent = String(texts.length);
  if (!res) {
    textList.innerHTML = '<div class="list-empty">이미지를 인식하면 감지된 텍스트가 여기에 표시됩니다.</div>';
    return;
  }
  if (!texts.length) {
    textList.innerHTML = '<div class="list-empty">감지된 텍스트가 없습니다.</div>';
    return;
  }

  if (state.mode === 'plate') {
    const plates = res.plates || [];
    if (!plates.length) {
      textList.innerHTML = `<div class="list-empty">번호판으로 인식된 텍스트가 없습니다.<br>‘전체 텍스트’ 탭에서 감지된 ${texts.length}개 결과를 볼 수 있어요.</div>`;
      return;
    }
    textList.innerHTML = plates.map((pl, i) => `
      <div class="row is-plate">
        <span class="row-idx">${i + 1}</span>
        <div class="row-main">
          <div class="row-text">${esc(pl.plate)}</div>
          <div class="row-sub">${esc(pl.formatLabel)}${pl.corrected ? ' · 보정' : ''} · 원문 “${esc((pl.raw || '').trim())}”${pl.boxIndices.length > 1 ? ` · ${pl.boxIndices.length}개 박스 결합` : ''}</div>
        </div>
        <span class="row-conf">${pct1(pl.confidence)}</span>
        <button class="row-copy" data-copy="${esc(pl.plate)}">복사</button>
      </div>`).join('');
    return;
  }

  textList.innerHTML = texts.map((t, i) => {
    const pl = isPrimaryPlateBox(res, i);
    return `
      <div class="row ${pl ? 'is-plate' : ''}">
        <span class="row-idx">${i + 1}</span>
        <div class="row-main">
          <div class="row-text">${esc(t.text)}</div>
          <div class="row-sub">${pl ? '번호판 일치 · ' : ''}검출 점수 ${Math.round((t.detScore || 0) * 100)}%</div>
        </div>
        <span class="row-conf">${pct1(t.confidence)}</span>
        <button class="row-copy" data-copy="${esc(t.text)}">복사</button>
      </div>`;
  }).join('');
}

function isToday(d) {
  const n = new Date();
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

function filteredHistory() {
  const q = state.histQuery.trim().toLowerCase();
  return state.history.filter((e) => {
    if (state.histFilter === 'today' && !isToday(e.at)) return false;
    if (!q) return true;
    const hay = `${e.plate || ''} ${e.text || ''} ${e.raw || ''} ${e.source || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderHistoryList() {
  const list = filteredHistory();
  histCount.textContent = String(list.length);
  if (!state.history.length) {
    historyList.innerHTML = '<div class="list-empty">인식한 번호판이 여기에 기록됩니다.<br>복사·CSV 내보내기로 한 번에 옮길 수 있어요.</div>';
    return;
  }
  if (!list.length) {
    historyList.innerHTML = '<div class="list-empty">조건에 맞는 기록이 없습니다.</div>';
    return;
  }
  historyList.innerHTML = list.map((e, i) => {
    const primary = e.plate || e.text || '(빈 결과)';
    const conf = e.manual || e.confidence == null ? '' : ` · ${pct1(e.confidence)}`;
    const sub = `${hhmmss(e.at)} · ${esc(e.source)}${e.plate && !e.source.includes('샘플') ? ` · ${esc(e.formatLabel)}` : ''}${conf}`;
    return `
      <div class="row ${e.plate ? 'is-plate' : ''}">
        <span class="row-idx">${i + 1}</span>
        <div class="row-main">
          <div class="row-text">${esc(primary)}</div>
          <div class="row-sub">${sub}</div>
        </div>
        <button class="row-copy" data-copy="${esc(primary)}">복사</button>
      </div>`;
  }).join('');
}

function updateActionButtons() {
  const res = state.lastResult;
  const texts = res ? (res.texts || []) : [];
  const plates = res ? (res.plates || []) : [];
  let listCopyable = false;
  if (state.listTab === 'texts') {
    listCopyable = state.mode === 'plate' ? plates.length > 0 : texts.length > 0;
  } else {
    listCopyable = filteredHistory().length > 0;
  }
  copyListBtn.disabled = !listCopyable;
  csvBtn.disabled = state.history.length === 0;
  clearHistBtn.disabled = state.history.length === 0;
  if (mHistCount) mHistCount.textContent = String(state.history.length);
  renderMobileResult();
}

/* ────────────────────────────── history ────────────────────────────── */

function addHistoryFromResult(result, sourceLabel) {
  const p = result.plates && result.plates[0];
  const best = pickBestText(result.texts);
  if (!p && !best) return;
  const timings = result.timings || {};
  const entry = {
    id: ++state.histSeq,
    at: new Date(),
    plate: p ? p.plate : '',
    format: p ? p.format : 'text',
    formatLabel: p ? p.formatLabel : '텍스트',
    confidence: p ? p.confidence : best.confidence,
    text: best ? best.text : ((result.texts && result.texts[0] && result.texts[0].text) || ''),
    raw: p ? p.raw : '',
    corrected: p ? !!p.corrected : false,
    source: sourceLabel || '',
    detectMs: Math.round((timings.preprocessMs || 0) + (timings.detectMs || 0)),
    recMs: Math.round(timings.recMs || 0),
    totalMs: Math.round(timings.totalWithClientMs != null ? timings.totalWithClientMs : (timings.totalMs || 0)),
  };
  state.history.unshift(entry);
  if (state.history.length > 300) state.history.length = 300;
  // newest first keeps its 1-based index in the rendered list
  renderHistoryList();
  updateActionButtons();
}

function addManualHistory(dec, rawInput) {
  const entry = {
    id: ++state.histSeq,
    at: new Date(),
    plate: dec.plate,
    format: dec.format,
    formatLabel: dec.formatLabel,
    confidence: null,
    text: '',
    raw: rawInput,
    corrected: !!dec.corrected,
    source: '직접 입력',
    detectMs: 0,
    recMs: 0,
    totalMs: 0,
    manual: true,
  };
  state.history.unshift(entry);
  if (state.history.length > 300) state.history.length = 300;
  renderHistoryList();
  updateActionButtons();
}

function showManualMsg(msg) {
  manualMsg.textContent = msg;
  manualMsg.hidden = !msg;
}

function openManual() {
  if (!state.ready) return;
  if (state.cameraOn && !state.cameraPaused) {
    state.manualResume = true;
    setCameraPaused(true);
  }
  manualInput.value = '';
  showManualMsg('');
  manualModal.hidden = false;
  setTimeout(() => { try { manualInput.focus(); } catch { /* ignore */ } }, 30);
}

function closeManual() {
  manualModal.hidden = true;
  if (state.manualResume && state.cameraOn) {
    setCameraPaused(false);
  }
  state.manualResume = false;
}

function submitManual() {
  const raw = manualInput.value.trim();
  if (!raw) {
    showManualMsg('번호를 입력해 주세요. 예: 123가4567');
    return;
  }
  const dec = decodePlateText(raw);
  if (!dec) {
    showManualMsg('한국 번호판 형식이 아닙니다. 예: 123가4567 · 45나6789 · 서울31가1234');
    return;
  }
  addManualHistory({
    plate: dec.plate,
    format: dec.format,
    formatLabel: FORMAT_LABELS[dec.format] || dec.format,
    corrected: dec.corrected,
  }, raw);
  closeManual();
  toast(`${dec.plate} 기록에 추가했습니다`);
}

const FORMAT_LABELS = { new: '신형 3자리', old: '구형 2자리', region: '지역명', special: '특수·영업' };

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCSV() {
  if (!state.history.length) return;
  const header = ['시간', '번호판', '형식', '신뢰도(%)', '원본텍스트', '출처', '검출(ms)', '인식(ms)', '전체(ms)'];
  const rows = state.history.slice().reverse().map((e) => [
    dateTimeStr(e.at),
    e.plate,
    e.formatLabel,
    (e.confidence * 100).toFixed(1),
    (e.raw || e.text || '').replace(/\s+/g, ' ').trim(),
    e.source,
    e.detectMs,
    e.recMs,
    e.totalMs,
  ]);
  const csv = '\ufeff' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  a.href = url;
  a.download = `plate-ocr-history-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`CSV ${rows.length}건을 내보냈습니다`);
}

/* ─────────────────────────────── events ────────────────────────────── */

modePlateBtn.addEventListener('click', () => setMode('plate'));
modeAllBtn.addEventListener('click', () => setMode('all'));

function setMode(mode) {
  const prev = state.mode;
  state.mode = mode;
  const isPlate = mode === 'plate';
  modePlateBtn.classList.toggle('active', isPlate);
  modeAllBtn.classList.toggle('active', !isPlate);
  modePlateBtn.setAttribute('aria-selected', String(isPlate));
  modeAllBtn.setAttribute('aria-selected', String(!isPlate));
  renderList();
  drawOverlay();
  // General full-text mode disables the noise gate: re-run the last still image
  // once so boxes the gate skipped appear in the list.
  if (mode === 'all' && prev !== 'all' && state.ready && !state.cameraOn && !state.busy
      && state.lastBlob && state.lastResult && (state.lastResult.timings?.gatedBoxes || 0) > 0) {
    runStillRecognize(state.lastBlob, state.lastBlobLabel || state.lastSource, { addHistory: false });
  }
}

tabTexts.addEventListener('click', () => setListTab('texts'));
tabHistory.addEventListener('click', () => setListTab('history'));

function setListTab(tab) {
  state.listTab = tab;
  const isTexts = tab === 'texts';
  tabTexts.classList.toggle('active', isTexts);
  tabHistory.classList.toggle('active', !isTexts);
  tabTexts.setAttribute('aria-selected', String(isTexts));
  tabHistory.setAttribute('aria-selected', String(!isTexts));
  textList.hidden = !isTexts;
  historyList.hidden = isTexts;
  histTools.hidden = isTexts;
  renderList();
}

copyListBtn.addEventListener('click', () => {
  let text = '';
  if (state.listTab === 'texts') {
    const res = state.lastResult;
    if (!res) return;
    text = state.mode === 'plate'
      ? (res.plates || []).map((p) => p.plate).join('\n')
      : (res.texts || []).map((t) => t.text).join('\n');
  } else {
    text = filteredHistory().map((e) => e.plate || e.text).filter(Boolean).join('\n');
  }
  copyText(text, copyListBtn);
});

function setHistFilter(filter) {
  state.histFilter = filter;
  const isAll = filter === 'all';
  histAllBtn.classList.toggle('active', isAll);
  histTodayBtn.classList.toggle('active', !isAll);
  histAllBtn.setAttribute('aria-pressed', String(isAll));
  histTodayBtn.setAttribute('aria-pressed', String(!isAll));
  renderHistoryList();
  updateActionButtons();
}
histAllBtn.addEventListener('click', () => setHistFilter('all'));
histTodayBtn.addEventListener('click', () => setHistFilter('today'));
histSearch.addEventListener('input', () => {
  state.histQuery = histSearch.value;
  renderHistoryList();
  updateActionButtons();
});

csvBtn.addEventListener('click', exportCSV);

clearHistBtn.addEventListener('click', () => {
  state.history = [];
  renderHistoryList();
  updateActionButtons();
  toast('히스토리를 지웠습니다');
});

// copy buttons inside dynamically rendered HTML
document.addEventListener('click', (ev) => {
  const btn = ev.target.closest && ev.target.closest('[data-copy]');
  if (btn) {
    copyText(btn.getAttribute('data-copy'), btn);
  }
});

cameraBtn.addEventListener('click', toggleCamera);

// viewfinder: tap to pause/resume the live scan (buttons inside are excluded)
stage.addEventListener('click', (ev) => {
  if (!state.cameraOn) return;
  if (ev.target.closest && ev.target.closest('button')) return;
  setCameraPaused(!state.cameraPaused);
});
stage.addEventListener('keydown', (ev) => {
  if (!state.cameraOn) return;
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    setCameraPaused(!state.cameraPaused);
  }
});
zoomOutBtn.addEventListener('click', () => applyZoom(-1));
zoomInBtn.addEventListener('click', () => applyZoom(1));
torchBtn.addEventListener('click', toggleTorch);

// manual plate entry (no camera needed; also available from the scan bar)
manualBtn.addEventListener('click', openManual);
scanManualBtn.addEventListener('click', (ev) => { ev.stopPropagation(); openManual(); });
manualAdd.addEventListener('click', submitManual);
manualCancel.addEventListener('click', closeManual);
manualClose.addEventListener('click', closeManual);
manualModal.addEventListener('click', (ev) => { if (ev.target === manualModal) closeManual(); });
manualInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') { ev.preventDefault(); submitManual(); }
  else if (ev.key === 'Escape') closeManual();
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !manualModal.hidden) closeManual();
});

uploadBtn.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const file = fileInput.files && fileInput.files[0];
  fileInput.value = '';
  if (file) await handleFile(file, '사진 업로드');
});

pasteBtn.addEventListener('click', async () => {
  if (!state.ready) return;
  try {
    if (!navigator.clipboard || !navigator.clipboard.read) throw new Error('unsupported');
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) {
        const blob = await item.getType(type);
        await handleFile(blob, '클립보드');
        return;
      }
    }
    toast('클립보드에 이미지가 없습니다');
  } catch {
    toast('클립보드에서 이미지를 읽지 못했습니다. Ctrl+V(모바일은 길게 눌러 붙여넣기)를 사용해 보세요.', 3200);
  }
});

window.addEventListener('paste', async (ev) => {
  if (!state.ready) return;
  const items = (ev.clipboardData && ev.clipboardData.items) || [];
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        ev.preventDefault();
        await handleFile(file, '클립보드');
        return;
      }
    }
  }
});

document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    loadSample(btn);
    // In the mobile samples tab, jump back to the scan screen to show the result.
    if (state.mtab === 'samples') setMobileTab('scan');
  });
});

mTabs.forEach((b) => b.addEventListener('click', () => setMobileTab(b.dataset.mtab)));

retryBtn.addEventListener('click', () => boot());

// drag & drop anywhere on the page
window.addEventListener('dragenter', (ev) => {
  if (!ev.dataTransfer) return;
  const types = Array.from(ev.dataTransfer.types || []);
  if (!types.includes('Files')) return;
  ev.preventDefault();
  state.dragDepth++;
  dropHint.classList.add('show');
  stage.classList.add('dragover');
});
window.addEventListener('dragover', (ev) => {
  if (!ev.dataTransfer) return;
  const types = Array.from(ev.dataTransfer.types || []);
  if (!types.includes('Files')) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', (ev) => {
  if (!ev.dataTransfer) return;
  state.dragDepth = Math.max(0, state.dragDepth - 1);
  if (state.dragDepth === 0) {
    dropHint.classList.remove('show');
    stage.classList.remove('dragover');
  }
});
window.addEventListener('drop', async (ev) => {
  if (!ev.dataTransfer) return;
  ev.preventDefault();
  state.dragDepth = 0;
  dropHint.classList.remove('show');
  stage.classList.remove('dragover');
  const files = ev.dataTransfer.files;
  if (files && files.length) {
    const file = Array.from(files).find((f) => f.type.startsWith('image/')) || files[0];
    await handleFile(file, '드래그앤드롭');
  }
});

// overlay sizing
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => resizeOverlay());
  ro.observe(stage);
}
window.addEventListener('resize', () => resizeOverlay());
photo.addEventListener('load', () => { resizeOverlay(); });
video.addEventListener('loadedmetadata', () => { resizeOverlay(); });

window.addEventListener('beforeunload', () => {
  if (state.ocr) { try { state.ocr.dispose(); } catch { /* ignore */ } }
  if (state.photoUrl) URL.revokeObjectURL(state.photoUrl);
});

/* ─────────────────────────────── init ──────────────────────────────── */

state.voter = createScanVoter();
renderResultCard();
renderTextList();
renderHistoryList();
updateActionButtons();
resizeOverlay();
boot();

// small hook for debugging / automated verification (no secrets)
window.__plateOCR = { state, version: MODEL_VERSION, debug: { setupCameraControls, applyZoom, toggleTorch } };
