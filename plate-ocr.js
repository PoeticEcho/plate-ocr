/*
 * plate-ocr.js — 한국 번호판 인식 모듈 (PP-OCRv5 Korean ONNX + ONNX Runtime Web)
 *
 * - 완전 브라우저 내(클라이언트) 추론: 카메라/업로드 이미지가 서버로 전송되지 않습니다.
 * - 모델: PaddleOCR PP-OCRv5_mobile_det / korean_PP-OCRv5_mobile_rec (Apache-2.0)
 *   Hugging Face `Rheechan/paddleocr-v5-korean-onnx` ONNX 변환본
 * - 런타임: onnxruntime-web (MIT), WASM(SIMD) 실행
 *
 * 사용법 (ES Module):
 *   import { createPlateOCR } from './plate-ocr.js';
 *   const ocr = createPlateOCR({ onProgress: (p) => console.log(p) });
 *   const result = await ocr.recognize(fileOrImageOrCanvas);
 *   console.log(result.plates[0]?.plate, result.texts, result.timings);
 *   ocr.dispose();
 *
 * 옵션:
 *   workerUrl     : 워커 스크립트 URL (기본: plate-ocr.js 와 같은 폴더의 plate-ocr.worker.js)
 *   ortModuleUrl  : onnxruntime-web ESM 번들 URL (기본: ./vendor/ort/ort.wasm.bundle.min.mjs)
 *   wasmPaths     : ORT wasm 파일들이 있는 디렉터리 URL (기본: ./vendor/ort/)
 *   modelBaseUrl  : 모델 파일들이 있는 디렉터리 URL (기본: Hugging Face resolve URL)
 *   models        : { det, rec, dict, bytes?, cacheName? } 개별 URL로 재정의
 *   useCache      : Cache API 모델 캐싱 사용 여부 (기본 true)
 *   inline        : true면 Worker 대신 메인 스레드에서 직접 실행 (기본 false)
 *   executionProviders : ORT 실행 프로바이더 (기본 ['wasm'])
 *   numThreads    : WASM 스레드 수 (기본 0=자동: crossOriginIsolated일 때만 멀티스레드)
 *   maxSide       : 입력 이미지 최대 변 길이(px), 기본 1600
 *   noiseGate     : rec 전 잡음 박스 게이트 사용 (기본 true, fullText 호출에서는 미적용)
 *   retryOnFail   : 1차 실패·저신뢰 시 제한 재시도 (기본 true, 최대 3회: 대비·±4°)
 *   maxRetries    : 재시도 최대 횟수 (0~3, 기본 3)
 *   retryBelowConfidence : 이 신뢰도 미만이면 재시도 (기본 0.8)
 */

export const MODEL_VERSION = '1.1.0';

export const HF_MODEL_BASE = 'https://huggingface.co/Rheechan/paddleocr-v5-korean-onnx/resolve/main/';

export const DEFAULT_MODELS = {
  det: HF_MODEL_BASE + 'det.onnx',
  rec: HF_MODEL_BASE + 'rec.onnx',
  dict: HF_MODEL_BASE + 'dict.txt',
  bytes: { det: 4826518, rec: 13401252, dict: 47451 },
  cacheName: 'plate-ocr-models-v1',
};

const ORT_VERSION = '1.31.1';

/** Error with a machine-readable code and friendly Korean message. */
export class PlateOCRError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'PlateOCRError';
    this.code = code;
    this.detail = detail;
  }
}

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];
const REC_HEIGHT = 48;

const REGION_NAMES = [
  '서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종',
  '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주',
];

const SPECIAL_PREFIXES = [
  '외교', '영업', '헌법', '임시', '건설', '경찰', '소방', '국회', '법원', '검찰',
  '육군', '해군', '공군', '의전', '행정', '협약', '방첩', '기동',
];

/** Letters commonly misread where a digit is expected. */
const DIGIT_FIX = {
  O: '0', o: '0', D: '0', Q: '0',
  I: '1', l: '1', i: '1', L: '1', '|': '1', '!': '1',
  Z: '2', z: '2',
  B: '8',
  S: '5', s: '5',
  G: '6', b: '6',
  T: '7', t: '7',
  A: '4',
  g: '9', q: '9',
};

const FORMAT_LABEL = {
  new: '신형 3자리',
  old: '구형 2자리',
  region: '지역명',
  special: '특수·영업',
};

/** Defaults for the pre-recognition noise gate. */
export const NOISE_GATE_DEFAULTS = Object.freeze({
  minAspect: 1.3,        // 번호판(또는 번호판 조각)은 가로/세로 비가 이보다 큼. 정사각형 낱글자 잡음 제거
  maxAspect: 9,          // 테두리·구분선처럼 지나치게 긴 가는 선 제거
  minHeightRatio: 0.0125, // 짧은 변이 이미지 높이의 1.25% 미만이면 너무 작은 잡음
  minSidePx: 10,
});

/**
 * Decide whether a detected text box is worth running through rec at all.
 * Boxes come from postprocessDet where `w` is the long (PCA) side and `h` the short side.
 * Intended for plate / plate-fragment candidates; callers turn the gate off for
 * general full-text OCR (`fullText: true`), where every box matters.
 *
 * @returns {{keep:boolean, reason:string|null}}
 */
export function classifyPlateBox(box, imageW, imageH, opts = {}) {
  const cfg = { ...NOISE_GATE_DEFAULTS, ...opts };
  const w = Number(box && box.w) || 0;
  const h = Number(box && box.h) || 0;
  if (w <= 0 || h <= 0) return { keep: false, reason: 'empty' };
  const aspect = w / h;
  if (aspect < cfg.minAspect) return { keep: false, reason: 'square' };
  if (aspect > cfg.maxAspect) return { keep: false, reason: 'thin-line' };
  const minSide = Math.min(w, h);
  const need = Math.max(cfg.minSidePx, cfg.minHeightRatio * (imageH || 0));
  if (minSide < need) return { keep: false, reason: 'tiny' };
  return { keep: true, reason: null };
}

/* ------------------------------------------------------------------ */
/* Plate text normalization & matching                                 */
/* ------------------------------------------------------------------ */

/**
 * Normalize raw OCR text for plate matching:
 *  - Unicode NFKC (full-width digits/letters → ASCII) + NFC (jamo → syllables)
 *  - strip whitespace and separators commonly printed on plates
 */
export function cleanOcrText(raw) {
  if (raw == null) return '';
  let s = String(raw).normalize('NFKC').normalize('NFC');
  s = s.replace(/[\s\u00a0\u3000]/g, '');
  s = s.replace(/[·•‧\-–—_.,:;/\\'"`~()[\]{}<>]/g, '');
  return s;
}

function isHangulSyllable(ch) {
  if (!ch) return false;
  const c = ch.codePointAt(0);
  return c >= 0xac00 && c <= 0xd7a3;
}

function fixDigit(ch, allowFix) {
  if (ch >= '0' && ch <= '9') return { ch, fixed: false };
  if (allowFix && DIGIT_FIX[ch]) return { ch: DIGIT_FIX[ch], fixed: true };
  return null;
}

/**
 * Decode a cleaned string against Korean plate layouts.
 * Layouts:
 *   new     123가4567        (3 digits + hangul + 4 digits, 8 chars)
 *   old     45나6789         (2 digits + hangul + 4 digits, 7 chars)
 *   region  서울31가1234     (region + 2 digits + hangul + 4 digits, 9 chars)
 *   special 영업12가3456     (special prefix + 2 digits + hangul + 4 digits, 9 chars)
 * @returns {{plate:string, format:'new'|'old'|'region'|'special', corrected:boolean}|null}
 */
export function decodePlateText(raw, opts = {}) {
  const s = opts.cleaned ? String(raw || '') : cleanOcrText(raw);
  if (!s) return null;
  const direct = matchPlateLayout(s, false);
  if (direct) return direct;
  if (opts.allowFix === false) return null;
  return matchPlateLayout(s, true);
}

function matchPlateLayout(s, allowFix) {
  const n = s.length;
  const chars = Array.from(s);
  if (chars.length !== n) return null; // surrogate pairs not expected in plates
  let corrected = false;

  // Helper: parse digits block [start, start+len)
  const digits = (start, len) => {
    let out = '';
    for (let i = start; i < start + len; i++) {
      const r = fixDigit(chars[i], allowFix);
      if (!r) return null;
      if (r.fixed) corrected = true;
      out += r.ch;
    }
    return out;
  };
  const hangul = (i) => (isHangulSyllable(chars[i]) ? chars[i] : null);

  // 8 chars: 123가4567
  if (n === 8) {
    const d1 = digits(0, 3);
    const h = hangul(3);
    const d2 = digits(4, 4);
    if (d1 && h && d2) {
      return { plate: d1 + h + d2, format: 'new', corrected };
    }
    return null;
  }

  // 7 chars: 45나6789
  if (n === 7) {
    const d1 = digits(0, 2);
    const h = hangul(2);
    const d2 = digits(3, 4);
    if (d1 && h && d2) {
      return { plate: d1 + h + d2, format: 'old', corrected };
    }
    return null;
  }

  // 9 chars: 지역명(2) + 2 digits + hangul + 4 digits  (or special prefix)
  if (n === 9) {
    const prefix = chars[0] + chars[1];
    let format = null;
    if (REGION_NAMES.includes(prefix)) format = 'region';
    else if (SPECIAL_PREFIXES.includes(prefix)) format = 'special';
    if (!format) return null;
    const d1 = digits(2, 2);
    const h = hangul(4);
    const d2 = digits(5, 4);
    if (d1 && h && d2) {
      return { plate: prefix + d1 + h + d2, format, corrected };
    }
    return null;
  }

  return null;
}

function charWeightedConfidence(texts) {
  let total = 0;
  let sum = 0;
  for (const t of texts) {
    const len = Math.max(1, String(t.text || '').length);
    total += len;
    sum += len * (t.confidence || 0);
  }
  return total ? sum / total : 0;
}

/**
 * Whether `lower` sits directly below `upper` like the two rows of a stacked
 * plate (e.g. `45나` above `6789`): strong x-overlap, small vertical gap and
 * comparable box widths/heights. Uses axis-aligned bboxes from texts[].bbox.
 */
export function isStackedPair(upper, lower) {
  const a = upper && upper.bbox;
  const b = lower && lower.bbox;
  if (!a || !b || !a.w || !a.h || !b.w || !b.h) return false;
  if (!upper.text || !lower.text) return false;
  const aCy = a.y + a.h / 2;
  const bCy = b.y + b.h / 2;
  if (bCy <= aCy) return false;
  const hMax = Math.max(a.h, b.h);
  const hMin = Math.min(a.h, b.h);
  if (hMin / hMax < 0.5) return false;
  const gap = b.y - (a.y + a.h);
  if (gap > hMax * 1.2 || gap < -hMax * 0.5) return false;
  const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  if (overlap <= 0 || overlap / Math.min(a.w, b.w) < 0.6) return false;
  const wMin = Math.min(a.w, b.w);
  const wMax = Math.max(a.w, b.w);
  if (wMin / wMax < 0.45) return false;
  return true;
}

/**
 * Find Korean plate candidates among recognized text boxes.
 * Tries every box, every same-line joined group, and the full reading-order join.
 *
 * @param {Array<{text:string, confidence:number, detScore:number, line?:number, box?:number[][]}>} texts
 * @returns {Array<object>} plate candidates sorted by score (best first)
 */
export function findPlates(texts) {
  if (!Array.isArray(texts) || !texts.length) return [];
  const candidates = [];
  const boxOf = (indices) => {
    const boxes = indices.map((i) => texts[i] && texts[i].box).filter(Boolean);
    if (!boxes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of boxes) {
      for (const [x, y] of b) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  };

  const add = (rawText, confidence, detScore, indices, joined) => {
    const dec = decodePlateText(rawText);
    if (!dec) return;
    const fw = dec.format === 'new' || dec.format === 'region' ? 1.0 : dec.format === 'old' ? 0.97 : 0.92;
    const score = (confidence || 0) * (detScore || 0) * fw * (dec.corrected ? 0.88 : 1) * (joined ? 0.985 : 1);
    candidates.push({
      plate: dec.plate,
      format: dec.format,
      formatLabel: FORMAT_LABEL[dec.format],
      corrected: dec.corrected,
      confidence: confidence || 0,
      detScore: detScore || 0,
      score,
      raw: rawText,
      boxIndices: indices,
      bbox: boxOf(indices),
    });
  };

  // 1) individual boxes
  texts.forEach((t, i) => add(t.text, t.confidence, t.detScore, [i], false));

  // 2) same-line groups (boxes detected on one visual line, read left → right)
  const lines = new Map();
  texts.forEach((t, i) => {
    const key = t.line != null ? t.line : 0;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push(i);
  });
  for (const indices of lines.values()) {
    if (indices.length < 2) continue;
    indices.sort((a, b) => ((texts[a].bbox ? texts[a].bbox.x : 0) - (texts[b].bbox ? texts[b].bbox.x : 0)));
    const group = indices.map((i) => texts[i]);
    add(group.map((t) => t.text).join(''), charWeightedConfidence(group),
      Math.min(...group.map((t) => t.detScore || 0)), indices.slice(), true);
  }

  // 2b) stacked pairs — two-row plates (upper row + lower row, e.g. `45나` / `6789`)
  for (let i = 0; i < texts.length; i++) {
    for (let j = 0; j < texts.length; j++) {
      if (i === j) continue;
      if (!isStackedPair(texts[i], texts[j])) continue;
      const upper = texts[i];
      const lower = texts[j];
      add(upper.text + lower.text, charWeightedConfidence([upper, lower]),
        Math.min(upper.detScore || 0, lower.detScore || 0), [i, j], true);
    }
  }

  // 3) full reading-order join (fallback when a line was split unusually)
  if (texts.length > 1) {
    add(texts.map((t) => t.text).join(''), charWeightedConfidence(texts),
      Math.min(...texts.map((t) => t.detScore || 0)), texts.map((_, i) => i), true);
  }

  // dedupe by plate string, keep highest score
  const best = new Map();
  for (const c of candidates) {
    const prev = best.get(c.plate);
    if (!prev || c.score > prev.score) best.set(c.plate, c);
  }
  let result = Array.from(best.values());
  // If a longer match (e.g. regional plate 서울31가1234) covers the boxes of a
  // shorter match (e.g. 31가1234 read as an old-style plate), demote the subset.
  for (const a of result) {
    if (a.boxIndices.length < 2) continue;
    for (const b of result) {
      if (a === b) continue;
      if (b.boxIndices.length < a.boxIndices.length
          && b.boxIndices.every((i) => a.boxIndices.includes(i))) {
        b.score *= 0.8;
        b.derivedFrom = a.plate;
      }
    }
  }
  result = result.sort((a, b) => b.score - a.score);
  return result;
}

/* ------------------------------------------------------------------ */
/* Dictionary & CTC decode                                             */
/* ------------------------------------------------------------------ */

/**
 * PP-OCRv5 rec dictionary → class table.
 * class 0 = CTC blank, class 1..N = dict lines, class N+1 = space.
 */
export function buildChars(dictText) {
  const lines = String(dictText || '').replace(/\r/g, '').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const chars = [''];
  for (const ch of lines) chars.push(ch);
  chars.push(' ');
  return { chars, dictSize: lines.length };
}

/** CTC greedy decode of logits [T, C] → text + mean confidence. */
export function decodeCTC(logits, T, C, chars) {
  let prev = 0;
  const out = [];
  let sum = 0;
  let count = 0;
  for (let t = 0; t < T; t++) {
    const base = t * C;
    let best = 0;
    let bestV = logits[base];
    for (let c = 1; c < C; c++) {
      const v = logits[base + c];
      if (v > bestV) {
        bestV = v;
        best = c;
      }
    }
    if (best !== 0 && best !== prev) {
      out.push(chars[best] != null ? chars[best] : '');
      sum += bestV;
      count++;
    }
    prev = best;
  }
  return { text: out.join(''), confidence: count ? sum / count : 0 };
}

/* ------------------------------------------------------------------ */
/* Image preprocessing (RGBA → model tensors)                          */
/* ------------------------------------------------------------------ */

/** RGBA → det input tensor [1,3,nh,nw] (RGB, ImageNet mean/std, bilinear). */
function makeDetTensor(data, width, height, nw, nh) {
  const plane = nw * nh;
  const out = new Float32Array(3 * plane);
  const sx = width / nw;
  const sy = height / nh;
  const m0 = DET_MEAN[0], m1 = DET_MEAN[1], m2 = DET_MEAN[2];
  const s0 = DET_STD[0], s1 = DET_STD[1], s2 = DET_STD[2];
  const maxX = width - 1;
  const maxY = height - 1;
  for (let y = 0; y < nh; y++) {
    let fy = (y + 0.5) * sy - 0.5;
    if (fy < 0) fy = 0;
    else if (fy > maxY) fy = maxY;
    const y0 = fy | 0;
    const y1 = y0 < maxY ? y0 + 1 : y0;
    const wy = fy - y0;
    const row0 = y0 * width;
    const row1 = y1 * width;
    const dstRow = y * nw;
    for (let x = 0; x < nw; x++) {
      let fx = (x + 0.5) * sx - 0.5;
      if (fx < 0) fx = 0;
      else if (fx > maxX) fx = maxX;
      const x0 = fx | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const wx = fx - x0;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;
      const r = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
      const g = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
      const b = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
      const idx = dstRow + x;
      out[idx] = (r / 255 - m0) / s0;
      out[plane + idx] = (g / 255 - m1) / s1;
      out[2 * plane + idx] = (b / 255 - m2) / s2;
    }
  }
  return out;
}

/** Solve 8-unknown homography mapping dst rectangle (0..W, 0..H) → src quad (TL,TR,BR,BL). */
function solveHomography(srcQuad, dstW, dstH) {
  const dst = [[0, 0], [dstW, 0], [dstW, dstH], [0, dstH]];
  const A = new Float64Array(64);
  const b = new Float64Array(8);
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i];
    const [x, y] = srcQuad[i];
    const r0 = i * 2;
    const r1 = r0 + 1;
    A.set([u, v, 1, 0, 0, 0, -u * x, -v * x], r0 * 8);
    A.set([0, 0, 0, u, v, 1, -u * y, -v * y], r1 * 8);
    b[r0] = x;
    b[r1] = y;
  }
  // Gaussian elimination with partial pivoting
  for (let col = 0; col < 8; col++) {
    let piv = col;
    let best = Math.abs(A[col * 8 + col]);
    for (let r = col + 1; r < 8; r++) {
      const v = Math.abs(A[r * 8 + col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-12) return null;
    if (piv !== col) {
      for (let c = 0; c < 8; c++) {
        const t = A[col * 8 + c]; A[col * 8 + c] = A[piv * 8 + c]; A[piv * 8 + c] = t;
      }
      const tb = b[col]; b[col] = b[piv]; b[piv] = tb;
    }
    const d = A[col * 8 + col];
    for (let r = col + 1; r < 8; r++) {
      const f = A[r * 8 + col] / d;
      if (!f) continue;
      for (let c = col; c < 8; c++) A[r * 8 + c] -= f * A[col * 8 + c];
      b[r] -= f * b[col];
    }
  }
  const h = new Float64Array(8);
  for (let r = 7; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < 8; c++) s -= A[r * 8 + c] * h[c];
    h[r] = s / A[r * 8 + r];
  }
  return h;
}

/**
 * Perspective-warp a quad from the source RGBA into a rec input tensor [1,3,48,outW].
 * Normalization: (pixel/255 - 0.5) / 0.5 (RGB).
 */
function makeRecTensor(data, width, height, quad, maxWidth) {
  const [tl, tr, br, bl] = quad;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const w = Math.max(dist(tl, tr), dist(bl, br));
  const h = Math.max(dist(tl, bl), dist(tr, br));
  if (!(w >= 2) || !(h >= 2)) return null;
  let outW = Math.max(8, Math.min(maxWidth, Math.round(REC_HEIGHT * (w / h))));
  const outH = REC_HEIGHT;
  const hm = solveHomography(quad, outW, outH);
  if (!hm) return null;
  const plane = outW * outH;
  const out = new Float32Array(3 * plane);
  const maxX = width - 1;
  const maxY = height - 1;
  const h0 = hm[0], h1 = hm[1], h2 = hm[2], h3 = hm[3], h4 = hm[4], h5 = hm[5], h6 = hm[6], h7 = hm[7];
  for (let y = 0; y < outH; y++) {
    const v = y + 0.5;
    for (let x = 0; x < outW; x++) {
      const u = x + 0.5;
      const den = h6 * u + h7 * v + 1;
      let sx = (h0 * u + h1 * v + h2) / den - 0.5;
      let sy = (h3 * u + h4 * v + h5) / den - 0.5;
      if (sx < 0) sx = 0; else if (sx > maxX) sx = maxX;
      if (sy < 0) sy = 0; else if (sy > maxY) sy = maxY;
      const x0 = sx | 0;
      const y0 = sy | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const r0 = y0 * width;
      const r1 = y1 * width;
      const i00 = (r0 + x0) * 4, i10 = (r0 + x1) * 4, i01 = (r1 + x0) * 4, i11 = (r1 + x1) * 4;
      const idx = y * outW + x;
      const r = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
      const g = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
      const b = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
      out[idx] = (r / 255 - 0.5) / 0.5;
      out[plane + idx] = (g / 255 - 0.5) / 0.5;
      out[2 * plane + idx] = (b / 255 - 0.5) / 0.5;
    }
  }
  return { tensor: out, width: outW, height: outH };
}

/* ------------------------------------------------------------------ */
/* Detection post-processing (DB → oriented boxes)                     */
/* ------------------------------------------------------------------ */

/**
 * Threshold the probability map, extract 8-connected components, fit an
 * oriented rectangle (PCA), apply the "unclip" expansion and map back to
 * original image coordinates.
 */
export function postprocessDet(prob, W, H, origW, origH, opts) {
  const detThresh = opts.detThresh;
  const boxThresh = opts.boxThresh;
  const unclipRatio = opts.unclipRatio;
  const minBoxSize = opts.minBoxSize;
  const N = W * H;
  const visited = new Uint8Array(N);
  const stack = new Int32Array(N);
  const comp = new Int32Array(N);
  const boxes = [];
  const sx = origW / W;
  const sy = origH / H;

  for (let start = 0; start < N; start++) {
    if (visited[start] || !(prob[start] > detThresh)) continue;
    let sp = 0;
    let n = 0;
    stack[sp++] = start;
    visited[start] = 1;
    let sumProb = 0;
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumYY = 0;
    let sumXY = 0;
    while (sp > 0) {
      const p = stack[--sp];
      comp[n++] = p;
      const y = (p / W) | 0;
      const x = p - y * W;
      const pv = prob[p];
      sumProb += pv;
      sumX += x; sumY += y;
      sumXX += x * x; sumYY += y * y; sumXY += x * y;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y < H - 1 ? y + 1 : H - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < W - 1 ? x + 1 : W - 1;
      for (let ny = y0; ny <= y1; ny++) {
        const row = ny * W;
        for (let nx = x0; nx <= x1; nx++) {
          const q = row + nx;
          if (prob[q] > detThresh && !visited[q]) {
            visited[q] = 1;
            stack[sp++] = q;
          }
        }
      }
    }
    if (n < 4) continue;
    const detScore = sumProb / n;
    if (detScore < boxThresh) continue;
    const cx = sumX / n;
    const cy = sumY / n;
    const varX = sumXX / n - cx * cx;
    const varY = sumYY / n - cy * cy;
    const covXY = sumXY / n - cx * cy;
    const theta = 0.5 * Math.atan2(2 * covXY, varX - varY);
    let ux = Math.cos(theta);
    let uy = Math.sin(theta);
    if (ux < 0 || (ux === 0 && uy < 0)) { ux = -ux; uy = -uy; }
    let vx = -uy;
    let vy = ux;
    if (vy < 0) { vx = -vx; vy = -vy; }
    let minDu = Infinity, maxDu = -Infinity, minDv = Infinity, maxDv = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = comp[i];
      const y = (p / W) | 0;
      const x = p - y * W;
      const dx = x - cx;
      const dy = y - cy;
      const du = dx * ux + dy * uy;
      const dv = dx * vx + dy * vy;
      if (du < minDu) minDu = du;
      if (du > maxDu) maxDu = du;
      if (dv < minDv) minDv = dv;
      if (dv > maxDv) maxDv = dv;
    }
    let hw = (maxDu - minDu) / 2;
    let hh = (maxDv - minDv) / 2;
    const cu = (maxDu + minDu) / 2;
    const cv = (maxDv + minDv) / 2;
    const c0x = cx + cu * ux + cv * vx;
    const c0y = cy + cu * uy + cv * vy;
    if (hw + hh <= 0) continue;
    const d = (4 * hw * hh * unclipRatio) / (4 * (hw + hh));
    hw += d;
    hh += d;
    if (Math.min(2 * hw, 2 * hh) < minBoxSize) continue;
    const pt = (a, b) => {
      let x = (c0x + a * ux + b * vx) * sx;
      let y = (c0y + a * uy + b * vy) * sy;
      if (x < 0) x = 0; else if (x > origW) x = origW;
      if (y < 0) y = 0; else if (y > origH) y = origH;
      return [x, y];
    };
    const TL = pt(-hw, -hh);
    const TR = pt(hw, -hh);
    const BR = pt(hw, hh);
    const BL = pt(-hw, hh);
    const ocx = (TL[0] + TR[0] + BR[0] + BL[0]) / 4;
    const ocy = (TL[1] + TR[1] + BR[1] + BL[1]) / 4;
    boxes.push({
      box: [TL, TR, BR, BL],
      detScore,
      cx: ocx,
      cy: ocy,
      w: 2 * hw * sx,
      h: 2 * hh * sy,
    });
  }
  return boxes;
}

/** Sort boxes in reading order and assign a `line` index to each. */
function sortReadingOrder(boxes) {
  boxes.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  const lines = [];
  for (const b of boxes) {
    let target = null;
    for (const ln of lines) {
      const tolerance = 0.5 * Math.max(ln.h, b.h);
      if (Math.abs(b.cy - ln.cy) <= tolerance) { target = ln; break; }
    }
    if (!target) {
      target = { cy: b.cy, h: b.h, boxes: [] };
      lines.push(target);
    }
    target.boxes.push(b);
    // update running average center & height
    target.cy = target.boxes.reduce((s, x) => s + x.cy, 0) / target.boxes.length;
    target.h = target.boxes.reduce((s, x) => s + x.h, 0) / target.boxes.length;
  }
  lines.sort((a, b) => a.cy - b.cy);
  const out = [];
  lines.forEach((ln, li) => {
    ln.boxes.sort((a, b) => a.cx - b.cx);
    for (const b of ln.boxes) {
      b.line = li;
      out.push(b);
    }
  });
  return out;
}

function bboxOfQuad(quad) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of quad) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/* ------------------------------------------------------------------ */
/* Model download + cache                                              */
/* ------------------------------------------------------------------ */

function resolveModels(options) {
  const base = options.models || {};
  if (options.modelBaseUrl) {
    const b = options.modelBaseUrl.replace(/\/?$/, '/');
    return {
      det: base.det || b + 'det.onnx',
      rec: base.rec || b + 'rec.onnx',
      dict: base.dict || b + 'dict.txt',
      bytes: base.bytes || DEFAULT_MODELS.bytes,
      cacheName: base.cacheName || DEFAULT_MODELS.cacheName,
    };
  }
  return {
    det: base.det || DEFAULT_MODELS.det,
    rec: base.rec || DEFAULT_MODELS.rec,
    dict: base.dict || DEFAULT_MODELS.dict,
    bytes: base.bytes || DEFAULT_MODELS.bytes,
    cacheName: base.cacheName || DEFAULT_MODELS.cacheName,
  };
}

async function openModelCache(cacheName, useCache) {
  if (!useCache || typeof caches === 'undefined') return null;
  try {
    return await caches.open(cacheName);
  } catch {
    return null;
  }
}

async function readCacheBytes(cache, url) {
  if (!cache) return null;
  try {
    const hit = await cache.match(url);
    if (!hit) return null;
    const buf = new Uint8Array(await hit.arrayBuffer());
    return buf.byteLength ? buf : null;
  } catch {
    return null;
  }
}

async function putCacheBytes(cache, url, bytes) {
  if (!cache) return;
  try {
    await cache.put(url, new Response(bytes, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
        'X-Plate-OCR-Cache': '1',
      },
    }));
  } catch {
    /* quota exceeded / opaque — ignore */
  }
}

/**
 * Fetch a model file as bytes with progress and optional Cache API caching.
 */
async function fetchModelBytes(file, url, sizeHint, cache, onProgress) {
  const cached = await readCacheBytes(cache, url);
  if (cached) {
    onProgress({ file, loaded: cached.byteLength, total: cached.byteLength, cached: true, done: true });
    return cached;
  }
  let res;
  try {
    res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  } catch (err) {
    throw new PlateOCRError(
      'MODEL_DOWNLOAD_FAILED',
      `모델 파일(${file})을 내려받지 못했습니다. 네트워크 연결이나 방화벽(CORS)을 확인한 뒤 다시 시도해 주세요.`,
      { file, url, cause: String(err && err.message ? err.message : err) },
    );
  }
  if (!res.ok) {
    throw new PlateOCRError(
      'MODEL_DOWNLOAD_FAILED',
      `모델 파일(${file}) 응답 오류 (HTTP ${res.status}). 잠시 후 다시 시도해 주세요.`,
      { file, url, status: res.status },
    );
  }
  const headerLen = Number(res.headers.get('content-length')) || 0;
  const total = headerLen > 0 ? headerLen : (sizeHint || 0);
  let bytes;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    onProgress({ file, loaded: 0, total, cached: false });
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress({ file, loaded, total, cached: false });
      }
    }
    bytes = new Uint8Array(loaded);
    let off = 0;
    for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
  } else {
    const ab = await res.arrayBuffer();
    bytes = new Uint8Array(ab);
  }
  if (!bytes.byteLength) {
    throw new PlateOCRError('MODEL_DOWNLOAD_FAILED', `모델 파일(${file})이 비어 있습니다.`, { file, url });
  }
  onProgress({ file, loaded: bytes.byteLength, total: total || bytes.byteLength, cached: false, done: true });
  await putCacheBytes(cache, url, bytes);
  return bytes;
}

async function fetchTextCached(url, cache) {
  const cached = await readCacheBytes(cache, url);
  if (cached) return { text: new TextDecoder().decode(cached), cached: true };
  let res;
  try {
    res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  } catch (err) {
    throw new PlateOCRError(
      'MODEL_DOWNLOAD_FAILED',
      '문자 사전(dict.txt)을 내려받지 못했습니다. 네트워크 연결을 확인해 주세요.',
      { file: 'dict.txt', url, cause: String(err && err.message ? err.message : err) },
    );
  }
  if (!res.ok) {
    throw new PlateOCRError('MODEL_DOWNLOAD_FAILED', `문자 사전(dict.txt) 응답 오류 (HTTP ${res.status}).`, { file: 'dict.txt', url });
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  await putCacheBytes(cache, url, bytes);
  return { text: new TextDecoder().decode(bytes), cached: false };
}

/* ------------------------------------------------------------------ */
/* Retry variants (used only when the first pass fails / is uncertain) */
/* ------------------------------------------------------------------ */

function roundBBox(b) {
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) };
}

/** Linear contrast stretch between luminance percentiles (2%–98%). */
function contrastStretch(data, width, height, lowPct = 0.02, highPct = 0.98) {
  const hist = new Uint32Array(256);
  let total = 0;
  const pixels = width * height;
  const stepPx = Math.max(1, Math.floor(pixels / 65536));
  for (let p = 0; p < pixels; p += stepPx) {
    const i = p * 4;
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    hist[lum]++;
    total++;
  }
  if (!total) return data;
  let acc = 0;
  let lo = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * lowPct) { lo = v; break; } }
  acc = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * highPct) { hi = v; break; } }
  if (hi - lo < 24) return data; // already flat — stretching would only amplify noise
  const lut = new Uint8Array(256);
  const gain = 255 / (hi - lo);
  for (let v = 0; v < 256; v++) {
    lut[v] = v <= lo ? 0 : v >= hi ? 255 : Math.round((v - lo) * gain);
  }
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    out[i] = lut[data[i]];
    out[i + 1] = lut[data[i + 1]];
    out[i + 2] = lut[data[i + 2]];
    out[i + 3] = data[i + 3];
  }
  return out;
}

/** Rotate the RGBA frame around its center (bilinear, white fill outside). */
function rotateImage(data, width, height, deg, background = 255) {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const w4 = width * 4;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const sx = cos * dx + sin * dy + cx;
      const sy = -sin * dx + cos * dy + cy;
      const o = (y * width + x) * 4;
      if (sx < 0 || sx > width - 1 || sy < 0 || sy > height - 1) {
        out[o] = background; out[o + 1] = background; out[o + 2] = background; out[o + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 + 1 < width ? x0 + 1 : width - 1;
      const y1 = y0 + 1 < height ? y0 + 1 : height - 1;
      const fx = sx - x0;
      const fy = sy - y0;
      for (let c = 0; c < 3; c++) {
        const p00 = data[y0 * w4 + x0 * 4 + c];
        const p10 = data[y0 * w4 + x1 * 4 + c];
        const p01 = data[y1 * w4 + x0 * 4 + c];
        const p11 = data[y1 * w4 + x1 * 4 + c];
        const top = p00 + (p10 - p00) * fx;
        const bot = p01 + (p11 - p01) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

function makeRetryVariant(image, variant) {
  const { data, width, height } = image;
  if (variant === 'contrast') return { data: contrastStretch(data, width, height), width, height };
  if (variant === 'rotate+4') return { data: rotateImage(data, width, height, 4), width, height };
  if (variant === 'rotate-4') return { data: rotateImage(data, width, height, -4), width, height };
  return image;
}

function passQuality(p) {
  const top = p.plates[0];
  if (top) return 10 + top.score;
  let c = 0;
  for (const t of p.texts) c = Math.max(c, t.confidence || 0);
  return p.texts.length ? 1 + c : 0;
}

function comparePasses(a, b) {
  return passQuality(a) - passQuality(b);
}

/* ------------------------------------------------------------------ */
/* Engine (runs in Window or Web Worker)                               */
/* ------------------------------------------------------------------ */

export class PlateOCREngine {
  constructor(options = {}) {
    const defined = {};
    for (const [k, v] of Object.entries(options || {})) {
      if (v !== undefined) defined[k] = v;
    }
    this.options = {
      models: null,
      modelBaseUrl: null,
      ortModuleUrl: new URL('./vendor/ort/ort.wasm.bundle.min.mjs', import.meta.url).href,
      wasmPaths: new URL('./vendor/ort/', import.meta.url).href,
      executionProviders: ['wasm'],
      useCache: true,
      numThreads: 0,
      detLimit: 960,
      detThresh: 0.3,
      boxThresh: 0.6,
      unclipRatio: 1.5,
      minBoxSize: 3,
      recMaxWidth: 1280,
      noiseGate: true,
      retryOnFail: true,
      maxRetries: 3,
      retryBelowConfidence: 0.8,
      ...defined,
    };
    this.ort = null;
    this.detSession = null;
    this.recSession = null;
    this.chars = null;
    this.info = null;
    this._initPromise = null;
  }

  async init(onProgress) {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._init(onProgress || (() => {})).catch((err) => {
      this._initPromise = null;
      throw err;
    });
    return this._initPromise;
  }

  async _init(emit) {
    const t0 = performance.now();
    const opts = this.options;
    const models = resolveModels(opts);

    const report = (p) => {
      try { emit(p); } catch { /* listener errors are ignored */ }
    };

    report({ stage: 'ort', overall: 0.02, text: 'ONNX Runtime Web 준비 중' });
    let ort;
    try {
      ort = await import(/* @vite-ignore */ opts.ortModuleUrl);
    } catch (err) {
      throw new PlateOCRError(
        'ORT_LOAD_FAILED',
        'ONNX Runtime Web을 불러오지 못했습니다. 인터넷 연결 또는 네트워크 차단을 확인해 주세요.',
        { url: opts.ortModuleUrl, cause: String(err && err.message ? err.message : err) },
      );
    }
    this.ort = ort;

    const wasm = ort.env.wasm;
    if (opts.wasmPaths) wasm.wasmPaths = opts.wasmPaths;
    const isolated = typeof globalThis.crossOriginIsolated === 'boolean' ? globalThis.crossOriginIsolated : false;
    const hw = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 1;
    wasm.numThreads = opts.numThreads > 0 ? opts.numThreads : (isolated ? Math.max(1, Math.min(4, hw)) : 1);
    wasm.simd = true;
    if (ort.env) ort.env.logLevel = 'error';

    const cache = await openModelCache(models.cacheName, opts.useCache);

    // Progress bookkeeping: det 5MB + rec 13.4MB + dict 47KB
    const sizes = {
      det: models.bytes.det || 0,
      rec: models.bytes.rec || 0,
      dict: models.bytes.dict || 0,
    };
    const totalBytes = Math.max(1, sizes.det + sizes.rec + sizes.dict);
    const doneBytes = { det: 0, rec: 0, dict: 0 };
    const cachedFlags = { det: false, rec: false, dict: false };
    const fileProgress = (p) => {
      if (p.file === 'det.onnx') {
        if (p.done) cachedFlags.det = !!p.cached;
        doneBytes.det = p.done ? (p.loaded || sizes.det) : Math.min(p.loaded || 0, sizes.det || p.loaded || 0);
      } else if (p.file === 'rec.onnx') {
        if (p.done) cachedFlags.rec = !!p.cached;
        doneBytes.rec = p.done ? (p.loaded || sizes.rec) : Math.min(p.loaded || 0, sizes.rec || p.loaded || 0);
      } else if (p.file === 'dict.txt') {
        if (p.done) cachedFlags.dict = !!p.cached;
        doneBytes.dict = p.done ? 47451 : 0;
      }
      const sum = doneBytes.det + doneBytes.rec + doneBytes.dict;
      report({
        stage: 'download',
        file: p.file,
        loaded: p.loaded || 0,
        total: p.total || 0,
        cached: !!p.cached,
        done: !!p.done,
        overall: 0.04 + 0.88 * Math.min(1, sum / totalBytes),
        text: p.cached ? `${p.file} 캐시 사용` : `${p.file} 내려받는 중`,
      });
    };

    // dict
    const dictRes = await fetchTextCached(models.dict, cache);
    const built = buildChars(dictRes.text);
    if (built.dictSize < 100) {
      throw new PlateOCRError('DICT_INVALID', '문자 사전 형식이 올바르지 않습니다.', { size: built.dictSize });
    }
    this.chars = built.chars;
    cachedFlags.dict = dictRes.cached;
    fileProgress({ file: 'dict.txt', loaded: 47451, total: 47451, cached: dictRes.cached, done: true });

    // det
    const tFetch0 = performance.now();
    report({ stage: 'download', file: 'det.onnx', loaded: 0, total: sizes.det, overall: 0.045, text: 'det.onnx 내려받는 중' });
    const detBytes = await fetchModelBytes('det.onnx', models.det, sizes.det, cache, fileProgress);
    report({ stage: 'compile', file: 'det.onnx', overall: +(0.04 + 0.88 * (doneBytes.det / totalBytes)).toFixed(3), text: '검출 모델(det) 초기화 중' });
    const tCompile0 = performance.now();
    try {
      this.detSession = await ort.InferenceSession.create(detBytes, {
        executionProviders: opts.executionProviders,
        graphOptimizationLevel: 'all',
      });
    } catch (err) {
      throw new PlateOCRError('MODEL_INIT_FAILED', '검출 모델(det.onnx)을 초기화하지 못했습니다.', { cause: String(err && err.message ? err.message : err) });
    }
    const detCompileMs = performance.now() - tCompile0;

    // rec
    report({ stage: 'download', file: 'rec.onnx', loaded: 0, total: sizes.rec, overall: 0.36, text: 'rec.onnx 내려받는 중' });
    const recBytes = await fetchModelBytes('rec.onnx', models.rec, sizes.rec, cache, fileProgress);
    report({ stage: 'compile', file: 'rec.onnx', overall: 0.96, text: '인식 모델(rec) 초기화 중' });
    const tCompile1 = performance.now();
    try {
      this.recSession = await ort.InferenceSession.create(recBytes, {
        executionProviders: opts.executionProviders,
        graphOptimizationLevel: 'all',
      });
    } catch (err) {
      throw new PlateOCRError('MODEL_INIT_FAILED', '인식 모델(rec.onnx)을 초기화하지 못했습니다.', { cause: String(err && err.message ? err.message : err) });
    }
    const recCompileMs = performance.now() - tCompile1;

    this.detInputName = this.detSession.inputNames[0];
    this.detOutputName = this.detSession.outputNames[0];
    this.recInputName = this.recSession.inputNames[0];
    this.recOutputName = this.recSession.outputNames[0];

    const elapsed = performance.now() - t0;
    this.info = {
      ortVersion: (ort.env && ort.env.versions && ort.env.versions.web) || ORT_VERSION,
      executionProviders: opts.executionProviders,
      numThreads: wasm.numThreads,
      crossOriginIsolated: isolated,
      dictSize: built.dictSize,
      classes: built.chars.length,
      models: {
        det: { url: models.det, bytes: detBytes.byteLength },
        rec: { url: models.rec, bytes: recBytes.byteLength },
        dict: { url: models.dict, dictSize: built.dictSize },
      },
      cacheUsed: !!cache,
      cached: cachedFlags.det && cachedFlags.rec && cachedFlags.dict,
      cachedFiles: { ...cachedFlags },
      loadMs: elapsed,
      fetchMs: tCompile0 - tFetch0,
      compileMs: detCompileMs + recCompileMs,
    };
    report({ stage: 'done', overall: 1, text: '모델 준비 완료', info: this.info });
    return this.info;
  }

  getInfo() {
    return this.info;
  }

  /**
   * Run detection + recognition on an RGBA image.
   * @param {{data: Uint8ClampedArray|Uint8Array, width: number, height: number}} image
   * @param {{detLimit?: number, maxBoxes?: number, fullText?: boolean, noiseGate?: boolean,
   *          retryOnFail?: boolean, maxRetries?: number, retryBelowConfidence?: number}} [opts]
   */
  async recognize(image, opts = {}) {
    if (!this.detSession || !this.recSession || !this.chars) {
      throw new PlateOCRError('NOT_READY', '모델이 아직 준비되지 않았습니다. init()을 먼저 완료해 주세요.');
    }
    const data = image && image.data;
    const width = image && (image.width | 0);
    const height = image && (image.height | 0);
    if (!data || !width || !height || data.length < width * height * 4) {
      throw new PlateOCRError('INVALID_IMAGE', '이미지 데이터(RGBA)가 올바르지 않습니다.');
    }
    const P = this.options;
    const t0 = performance.now();
    // General full-text OCR (전체 텍스트 모드) must not lose any detected box.
    const fullText = opts.fullText === true;
    const useGate = !fullText && opts.noiseGate !== false && P.noiseGate !== false;
    const retryOpt = opts.retryOnFail !== undefined ? !!opts.retryOnFail : !!P.retryOnFail;
    const maxRetries = retryOpt
      ? Math.max(0, Math.min(3, opts.maxRetries ?? P.maxRetries ?? 3))
      : 0;
    const retryBelow = opts.retryBelowConfidence ?? P.retryBelowConfidence ?? 0.8;
    // Attempt 0 is the untouched frame (warm success path stays a single pass).
    const variants = [null, 'contrast', 'rotate+4', 'rotate-4'];

    let best = null;
    let attempts = 0;
    let retries = 0;
    const passTimings = [];
    const allPerBox = [];
    for (let i = 0; i <= maxRetries; i++) {
      const variant = variants[i] || null;
      const img = i === 0 ? { data, width, height } : makeRetryVariant({ data, width, height }, variant);
      const pass = await this._runPass(img, opts, { useGate, attempt: i, variant });
      attempts++;
      if (i > 0) retries++;
      passTimings.push(pass.timing);
      for (const pb of pass.perBox) allPerBox.push(pb);
      if (!best || comparePasses(pass, best) > 0) best = pass;
      const top = best.plates[0];
      if (top && top.confidence >= retryBelow && !top.corrected) break;
    }

    const totalMs = performance.now() - t0;
    const sumT = (key) => passTimings.reduce((s, t) => s + (t[key] || 0), 0);
    const recPre = sumT('recPreprocessMs');
    const recRun = sumT('recRecognizeMs');
    const pre = sumT('preprocessMs');
    const det = sumT('detectMs');
    const timings = {
      preprocessMs: +pre.toFixed(1),
      detectMs: +det.toFixed(1),
      recPreprocessMs: +recPre.toFixed(1),
      recRecognizeMs: +recRun.toFixed(1),
      recMs: +(recPre + recRun).toFixed(1),
      postprocessMs: +Math.max(0, totalMs - pre - det - recPre - recRun).toFixed(1),
      totalMs: +totalMs.toFixed(1),
      attempts,
      retries,
      gatedBoxes: best.gated.length,
      perBox: allPerBox,
    };

    return {
      width,
      height,
      detSize: best.detSize,
      texts: best.texts,
      plates: best.plates,
      gated: best.gated,
      retried: retries > 0,
      bestText: best.plates.length ? best.plates[0].plate : (best.texts.length ? best.texts[0].text : ''),
      timings,
    };
  }

  /** One detection + recognition pass over a single image frame. */
  async _runPass(image, opts, { useGate = true, attempt = 0, variant = null } = {}) {
    const ort = this.ort;
    const P = this.options;
    const data = image.data;
    const width = image.width | 0;
    const height = image.height | 0;
    const pt0 = performance.now();

    // ---- 1. detection preprocessing ----
    const detLimit = opts.detLimit || P.detLimit;
    const scale = Math.min(1, detLimit / Math.max(width, height));
    const nw = Math.max(32, Math.round((width * scale) / 32) * 32);
    const nh = Math.max(32, Math.round((height * scale) / 32) * 32);
    const detInput = makeDetTensor(data, width, height, nw, nh);
    const t1 = performance.now();

    const detTensor = new ort.Tensor('float32', detInput, [1, 3, nh, nw]);
    const detOut = await this.detSession.run({ [this.detInputName]: detTensor });
    const probTensor = detOut[this.detOutputName];
    const t2 = performance.now();

    // ---- 2. detection post-processing ----
    let boxes = postprocessDet(probTensor.data, nw, nh, width, height, {
      detThresh: opts.detThresh || P.detThresh,
      boxThresh: opts.boxThresh || P.boxThresh,
      unclipRatio: opts.unclipRatio || P.unclipRatio,
      minBoxSize: opts.minBoxSize || P.minBoxSize,
    });
    boxes = sortReadingOrder(boxes);
    const maxBoxes = opts.maxBoxes || 64;
    if (boxes.length > maxBoxes) boxes = boxes.slice(0, maxBoxes);

    // ---- 2b. noise gate before rec (off in full-text mode) ----
    const gated = [];
    let recBoxes = boxes;
    if (useGate) {
      recBoxes = [];
      for (const b of boxes) {
        const gate = classifyPlateBox(b, width, height);
        if (gate.keep) { recBoxes.push(b); continue; }
        gated.push({ reason: gate.reason, detScore: +b.detScore.toFixed(3), bbox: roundBBox(bboxOfQuad(b.box)) });
      }
    }

    // ---- 3. recognition per box ----
    const texts = [];
    const perBox = [];
    let recPreMs = 0;
    let recRunMs = 0;
    const C = this.chars.length;
    const budget = opts.timeBudgetMs || 20000;
    for (let i = 0; i < recBoxes.length; i++) {
      const b = recBoxes[i];
      const rt0 = performance.now();
      const rec = makeRecTensor(data, width, height, b.box, P.recMaxWidth);
      if (!rec) continue;
      const rt1 = performance.now();
      const recTensor = new ort.Tensor('float32', rec.tensor, [1, 3, rec.height, rec.width]);
      const recOut = await this.recSession.run({ [this.recInputName]: recTensor });
      const outTensor = recOut[this.recOutputName];
      const dims = outTensor.dims; // [1, T, C]
      const T = dims.length === 3 ? dims[1] : Math.floor(outTensor.data.length / C);
      const dec = decodeCTC(outTensor.data, T, C, this.chars);
      const rt2 = performance.now();
      recPreMs += rt1 - rt0;
      recRunMs += rt2 - rt1;
      perBox.push({
        attempt, variant,
        preprocessMs: +(rt1 - rt0).toFixed(1),
        recMs: +(rt2 - rt1).toFixed(1),
        width: rec.width, height: rec.height,
        detScore: +b.detScore.toFixed(3),
        bbox: roundBBox(bboxOfQuad(b.box)),
      });
      if (!dec.text || !dec.text.trim()) continue; // skip empty (border lines etc.)
      if (!/[\p{L}\p{N}]/u.test(dec.text)) continue; // skip punctuation-only noise
      texts.push({
        text: dec.text,
        confidence: dec.confidence,
        detScore: b.detScore,
        box: b.box,
        bbox: bboxOfQuad(b.box),
        line: b.line != null ? b.line : 0,
      });
      if (texts.length && rt2 - pt0 > budget) break;
    }

    const plates = findPlates(texts);
    const t3 = performance.now();
    return {
      detSize: { width: nw, height: nh },
      texts,
      plates,
      perBox,
      gated,
      variant,
      timing: {
        preprocessMs: t1 - pt0,
        detectMs: t2 - t1,
        recPreprocessMs: recPreMs,
        recRecognizeMs: recRunMs,
        postprocessMs: t3 - t2 - (recPreMs + recRunMs),
      },
    };
  }

  async dispose() {
    try { if (this.detSession && this.detSession.release) await this.detSession.release(); } catch { /* ignore */ }
    try { if (this.recSession && this.recSession.release) await this.recSession.release(); } catch { /* ignore */ }
    this.detSession = null;
    this.recSession = null;
    this._initPromise = null;
  }
}

/* ------------------------------------------------------------------ */
/* DOM helpers (main thread only)                                      */
/* ------------------------------------------------------------------ */

/**
 * Convert a File/Blob, image/video/canvas element, ImageBitmap or ImageData
 * into RGBA pixels, downscaled so the longest side is at most `maxSide`.
 * @returns {Promise<{data: Uint8ClampedArray, width: number, height: number}>}
 */
export async function sourceToImageData(source, { maxSide = 1600, background = '#ffffff' } = {}) {
  if (!source) throw new PlateOCRError('INVALID_SOURCE', '이미지 소스가 없습니다.');

  // Already ImageData-like
  if (source.data && typeof source.width === 'number' && typeof source.height === 'number'
      && source.data.length === source.width * source.height * 4) {
    if (Math.max(source.width, source.height) <= maxSide) {
      return { data: source.data, width: source.width, height: source.height };
    }
    return drawToImagedata(source, source.width, source.height, maxSide, background);
  }

  if (typeof document === 'undefined') {
    throw new PlateOCRError('NO_DOM', '이 환경에서는 이미지 변환을 지원하지 않습니다. RGBA 데이터를 직접 전달해 주세요.');
  }

  let drawable = source;
  let width = 0;
  let height = 0;
  let cleanup = [];

  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    let bmp = null;
    if (typeof createImageBitmap === 'function') {
      try {
        bmp = await createImageBitmap(source, { imageOrientation: 'from-image' });
      } catch {
        try { bmp = await createImageBitmap(source); } catch { bmp = null; }
      }
    }
    if (bmp) {
      drawable = bmp;
      width = bmp.width;
      height = bmp.height;
      cleanup.push(() => { try { bmp.close(); } catch { /* ignore */ } });
    } else {
      const url = URL.createObjectURL(source);
      try {
        const img = new Image();
        img.decoding = 'async';
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new PlateOCRError('INVALID_IMAGE', '이미지 파일을 읽을 수 없습니다.'));
          img.src = url;
        });
        drawable = img;
        width = img.naturalWidth;
        height = img.naturalHeight;
      } finally {
        cleanup.push(() => URL.revokeObjectURL(url));
      }
    }
  } else {
    width = drawable.videoWidth || drawable.naturalWidth || drawable.width || 0;
    height = drawable.videoHeight || drawable.naturalHeight || drawable.height || 0;
  }

  if (!width || !height) {
    for (const fn of cleanup) fn();
    throw new PlateOCRError('INVALID_IMAGE', '이미지 크기를 읽을 수 없습니다.');
  }

  try {
    return await drawToImagedata(drawable, width, height, maxSide, background);
  } finally {
    for (const fn of cleanup) fn();
  }
}

async function drawToImagedata(drawable, width, height, maxSide, background) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(drawable, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  return { data: img.data, width: w, height: h };
}

/* ------------------------------------------------------------------ */
/* High-level client (Web Worker with inline fallback)                 */
/* ------------------------------------------------------------------ */

function serializeError(err) {
  return {
    name: (err && err.name) || 'Error',
    code: (err && err.code) || 'UNKNOWN',
    message: (err && err.message) || String(err),
    detail: err && err.detail ? err.detail : undefined,
  };
}

function reviveError(e) {
  if (!e) return new PlateOCRError('UNKNOWN', '알 수 없는 오류가 발생했습니다.');
  return new PlateOCRError(e.code || 'UNKNOWN', e.message || '알 수 없는 오류가 발생했습니다.', e.detail);
}

/**
 * Create a Korean plate OCR client.
 * Runs inference inside a module Web Worker when available (falls back to the
 * main thread automatically) so the UI stays responsive during camera scans.
 *
 * @param {object} [options] see file header
 * @returns {{
 *   ready: Promise<object>,
 *   recognize: (source:any, opts?:object) => Promise<object>,
 *   dispose: () => Promise<void>,
 *   onProgress: (fn:(p:object)=>void) => () => void,
 *   info: object|null
 * }}
 */
export function createPlateOCR(options = {}) {
  const opts = {
    workerUrl: new URL('./plate-ocr.worker.js', import.meta.url).href,
    inline: false,
    maxSide: 1600,
    ...options,
  };
  const progressHandlers = new Set();
  if (typeof options.onProgress === 'function') progressHandlers.add(options.onProgress);

  const emitProgress = (p) => {
    for (const fn of progressHandlers) { try { fn(p); } catch { /* ignore */ } }
  };

  let worker = null;
  let inlineEngine = null;
  let disposed = false;
  let nextId = 1;
  let initId = 0;
  let modelInfo = null;
  const pending = new Map();

  let resolveReady, rejectReady;
  const ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
  ready.catch(() => { /* avoid unhandledrejection when caller doesn't await */ });

  function finishInit(info) {
    modelInfo = info;
    resolveReady(info);
  }

  function failInit(err) {
    rejectReady(err);
    emitProgress({ stage: 'error', error: serializeError(err), overall: 0, text: err.message });
  }

  function handleMessage(ev) {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'progress') {
      emitProgress(msg.progress);
      return;
    }
    if (msg.type === 'ready') {
      finishInit(msg.info);
      return;
    }
    if (msg.type === 'error') {
      const err = reviveError(msg.error);
      if (msg.id === initId) {
        failInit(err);
      } else if (pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        p.reject(err);
      }
      return;
    }
    if (msg.type === 'result') {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        p.resolve(msg.result);
      }
    }
  }

  function startInline() {
    inlineEngine = new PlateOCREngine(opts);
    inlineEngine.init((p) => emitProgress(p)).then((info) => finishInit(info)).catch((err) => failInit(err));
  }

  if (!opts.inline && typeof Worker !== 'undefined') {
    try {
      worker = new Worker(opts.workerUrl, { type: 'module', name: 'plate-ocr' });
      worker.onmessage = handleMessage;
      worker.onerror = (ev) => {
        // Worker script failed to load (e.g. cross-origin module worker or old browser) → inline fallback
        if (!modelInfo) {
          try { worker.terminate(); } catch { /* ignore */ }
          worker = null;
          startInline();
        } else {
          const err = new PlateOCRError('WORKER_ERROR', 'OCR 워커에서 오류가 발생했습니다.', { message: ev.message });
          for (const p of pending.values()) p.reject(err);
          pending.clear();
        }
      };
      initId = nextId++;
      const initOptions = {};
      for (const k of ['models', 'modelBaseUrl', 'ortModuleUrl', 'wasmPaths', 'executionProviders',
        'useCache', 'numThreads', 'detLimit', 'detThresh', 'boxThresh', 'unclipRatio', 'minBoxSize', 'recMaxWidth',
        'noiseGate', 'retryOnFail', 'maxRetries', 'retryBelowConfidence']) {
        if (opts[k] !== undefined && opts[k] !== null) initOptions[k] = opts[k];
      }
      worker.postMessage({ type: 'init', id: initId, options: initOptions });
    } catch {
      worker = null;
      startInline();
    }
  } else {
    startInline();
  }

  async function recognize(source, recOpts = {}) {
    if (disposed) throw new PlateOCRError('DISPOSED', '이미 종료된 OCR 인스턴스입니다.');
    await ready;
    const clientT0 = performance.now();
    const img = await sourceToImageData(source, { maxSide: recOpts.maxSide || opts.maxSide });
    const clientMs = +(performance.now() - clientT0).toFixed(1);
    if (worker) {
      const id = nextId++;
      const copy = new Uint8ClampedArray(img.data);
      const result = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({
          type: 'recognize',
          id,
          image: { data: copy, width: img.width, height: img.height },
          options: {
            detLimit: recOpts.detLimit,
            detThresh: recOpts.detThresh,
            boxThresh: recOpts.boxThresh,
            maxBoxes: recOpts.maxBoxes,
            fullText: recOpts.fullText,
            noiseGate: recOpts.noiseGate,
            retryOnFail: recOpts.retryOnFail,
            maxRetries: recOpts.maxRetries,
            retryBelowConfidence: recOpts.retryBelowConfidence,
          },
        }, [copy.buffer]);
      });
      result.timings.clientMs = clientMs;
      result.timings.totalWithClientMs = +(result.timings.totalMs + clientMs).toFixed(1);
      return result;
    }
    const result = await inlineEngine.recognize({ data: img.data, width: img.width, height: img.height }, recOpts);
    result.timings.clientMs = clientMs;
    result.timings.totalWithClientMs = +(result.timings.totalMs + clientMs).toFixed(1);
    return result;
  }

  async function dispose() {
    disposed = true;
    if (worker) {
      try { worker.postMessage({ type: 'dispose' }); } catch { /* ignore */ }
      try { worker.terminate(); } catch { /* ignore */ }
      worker = null;
    }
    if (inlineEngine) {
      try { await inlineEngine.dispose(); } catch { /* ignore */ }
      inlineEngine = null;
    }
    for (const p of pending.values()) p.reject(new PlateOCRError('DISPOSED', 'OCR 인스턴스가 종료되었습니다.'));
    pending.clear();
  }

  return {
    ready,
    recognize,
    dispose,
    onProgress(fn) { progressHandlers.add(fn); return () => progressHandlers.delete(fn); },
    get info() { return modelInfo; },
    get inline() { return !worker; },
  };
}
