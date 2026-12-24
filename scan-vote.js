/*
 * scan-vote.js — frame voting for live camera scanning (pure logic, no DOM).
 *
 * A single camera frame is noisy: one good read can be followed by a miss or a
 * misread. The voter keeps a sliding window of recent frames' top plate and
 * only confirms a number once it has appeared `confirmAfter` times inside the
 * last `windowSize` frames (default 2 of 6). After a confirmation the same
 * number is suppressed for `cooldownMs` so one parked car is not recorded on
 * every frame.
 */

export const VOTE_DEFAULTS = Object.freeze({
  confirmAfter: 2,
  windowSize: 6,
  cooldownMs: 8000,
});

/**
 * @param {{confirmAfter?:number, windowSize?:number, cooldownMs?:number, now?:()=>number}} [options]
 */
export function createScanVoter(options = {}) {
  const cfg = { ...VOTE_DEFAULTS, ...options };
  const windowSize = Math.max(1, Math.floor(cfg.windowSize) || 1);
  const confirmAfter = Math.max(1, Math.min(windowSize, Math.floor(cfg.confirmAfter) || 1));
  const cooldownMs = Math.max(0, Number(cfg.cooldownMs) || 0);
  const nowFn = typeof cfg.now === 'function' ? cfg.now : () => Date.now();

  let frames = [];            // recent top-plate strings, '' when the frame had no plate
  let lastConfirmedPlate = '';
  let lastConfirmedAt = -Infinity;
  let last = null;

  /**
   * Feed one frame's best plate ('' / null when none) and get the voting state.
   * @returns {{status:'searching'|'pending'|'confirmed'|'cooldown', plate:string,
   *            count:number, need:number, confirmed:boolean, inCooldown:boolean,
   *            windowSize:number, recent:string[]}}
   */
  function push(plate, ts) {
    const now = ts != null ? Number(ts) : nowFn();
    const p = plate ? String(plate) : '';
    frames.push(p);
    if (frames.length > windowSize) frames.shift();
    const recent = frames.slice();

    if (!p) {
      last = { status: 'searching', plate: '', count: 0, need: confirmAfter, confirmed: false, inCooldown: false, windowSize, recent };
      return last;
    }

    const count = frames.reduce((n, x) => n + (x === p ? 1 : 0), 0);

    if (p === lastConfirmedPlate && now - lastConfirmedAt < cooldownMs) {
      last = {
        status: 'cooldown', plate: p, count, need: confirmAfter,
        confirmed: false, inCooldown: true,
        remainingMs: cooldownMs - (now - lastConfirmedAt),
        windowSize, recent,
      };
      return last;
    }

    if (count >= confirmAfter) {
      lastConfirmedPlate = p;
      lastConfirmedAt = now;
      last = { status: 'confirmed', plate: p, count, need: confirmAfter, confirmed: true, inCooldown: false, windowSize, recent };
      return last;
    }

    last = { status: 'pending', plate: p, count, need: confirmAfter, confirmed: false, inCooldown: false, windowSize, recent };
    return last;
  }

  function reset() {
    frames = [];
    lastConfirmedPlate = '';
    lastConfirmedAt = -Infinity;
    last = null;
  }

  return {
    push,
    reset,
    get last() { return last; },
    get recent() { return frames.slice(); },
    get lastConfirmed() { return lastConfirmedPlate ? { plate: lastConfirmedPlate, at: lastConfirmedAt } : null; },
    config: { confirmAfter, windowSize, cooldownMs },
  };
}
