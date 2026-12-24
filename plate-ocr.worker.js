/*
 * plate-ocr.worker.js — module Web Worker host for PlateOCREngine.
 * Keeps ONNX Runtime Web inference off the UI thread (smooth camera preview).
 */
import { PlateOCREngine } from './plate-ocr.js';

let engine = null;
let queue = Promise.resolve();

function serializeError(err) {
  return {
    name: (err && err.name) || 'Error',
    code: (err && err.code) || 'UNKNOWN',
    message: (err && err.message) || String(err),
    detail: err && err.detail ? err.detail : undefined,
  };
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'init') {
    try {
      engine = new PlateOCREngine(msg.options || {});
      const info = await engine.init((p) => {
        self.postMessage({ type: 'progress', id: msg.id, progress: p });
      });
      self.postMessage({ type: 'ready', id: msg.id, info });
    } catch (err) {
      self.postMessage({ type: 'error', id: msg.id, error: serializeError(err) });
    }
    return;
  }
  if (msg.type === 'recognize') {
    try {
      if (!engine) throw new Error('엔진이 초기화되지 않았습니다.');
      const image = msg.image;
      const result = await engine.recognize({ data: image.data, width: image.width, height: image.height }, msg.options || {});
      self.postMessage({ type: 'result', id: msg.id, result });
    } catch (err) {
      self.postMessage({ type: 'error', id: msg.id, error: serializeError(err) });
    }
    return;
  }
  if (msg.type === 'dispose') {
    try { if (engine) await engine.dispose(); } catch { /* ignore */ }
    engine = null;
  }
}

self.onmessage = (ev) => {
  const msg = ev.data;
  queue = queue.then(() => handle(msg)).catch((err) => {
    try { self.postMessage({ type: 'error', id: msg && msg.id, error: serializeError(err) }); } catch { /* ignore */ }
  });
};
