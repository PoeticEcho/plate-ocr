// Run: node test/plate-match.test.mjs  (no dependencies)
import assert from 'node:assert/strict';
import {
  cleanOcrText, decodePlateText, findPlates, buildChars, decodeCTC,
  classifyPlateBox, isStackedPair,
} from '../plate-ocr.js';
import { createScanVoter } from '../scan-vote.js';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    console.error('FAIL:', name);
    console.error(err);
    process.exitCode = 1;
  }
}

const eq = (a, b) => assert.deepEqual(a, b);

check('cleanOcrText strips spaces/separators and normalizes', () => {
  assert.equal(cleanOcrText(' 123가 4567 '), '123가4567');
  assert.equal(cleanOcrText('서울 31가-1234'), '서울31가1234');
  assert.equal(cleanOcrText('１２３가４５６７'), '123가4567'); // full-width → ASCII
  assert.equal(cleanOcrText('123가4567'), '123가4567'); // jamo → syllable
});

check('decodePlateText: new format (3 digits)', () => {
  eq(decodePlateText('123가4567'), { plate: '123가4567', format: 'new', corrected: false });
  eq(decodePlateText('123가 4567'), { plate: '123가4567', format: 'new', corrected: false });
});

check('decodePlateText: old format (2 digits)', () => {
  eq(decodePlateText('45나6789'), { plate: '45나6789', format: 'old', corrected: false });
});

check('decodePlateText: region format', () => {
  eq(decodePlateText('서울31가1234'), { plate: '서울31가1234', format: 'region', corrected: false });
  eq(decodePlateText('경기 32나 5678'), { plate: '경기32나5678', format: 'region', corrected: false });
  eq(decodePlateText('제주12다3456'), { plate: '제주12다3456', format: 'region', corrected: false });
});

check('decodePlateText: special prefix', () => {
  eq(decodePlateText('영업12가3456'), { plate: '영업12가3456', format: 'special', corrected: false });
});

check('decodePlateText: lookalike correction in digit slots', () => {
  const r = decodePlateText('123가45G7');
  assert.ok(r);
  assert.equal(r.plate, '123가4567');
  assert.equal(r.corrected, true);
  eq(decodePlateText('I23가4567').plate, '123가4567');
  eq(decodePlateText('45나B789').plate, '45나8789');
  eq(decodePlateText('서울3l가1234').plate, '서울31가1234');
});

check('decodePlateText: rejects invalid shapes', () => {
  assert.equal(decodePlateText('123가456'), null);
  assert.equal(decodePlateText('1234가567'), null);
  assert.equal(decodePlateText('서울31가12345'), null);
  assert.equal(decodePlateText('서울123가4567'), null);
  assert.equal(decodePlateText('abc가1234'), null);
  assert.equal(decodePlateText(''), null);
});

check('findPlates: single box → new plate', () => {
  const texts = [{ text: '123가4567', confidence: 0.99, detScore: 0.98, line: 0, box: [[10, 10], [400, 10], [400, 90], [10, 90]] }];
  const plates = findPlates(texts);
  assert.equal(plates.length, 1);
  assert.equal(plates[0].plate, '123가4567');
  assert.equal(plates[0].format, 'new');
  assert.ok(Math.abs(plates[0].confidence - 0.99) < 1e-9);
});

check('findPlates: region box + number box on one line → region wins', () => {
  const texts = [
    { text: '서울', confidence: 0.95, detScore: 0.97, line: 0, box: [[10, 20], [90, 20], [90, 70], [10, 70]] },
    { text: '31가1234', confidence: 0.99, detScore: 0.98, line: 0, box: [[100, 10], [500, 10], [500, 90], [100, 90]] },
  ];
  const plates = findPlates(texts);
  assert.ok(plates.length >= 1);
  assert.equal(plates[0].plate, '서울31가1234');
  assert.equal(plates[0].format, 'region');
  assert.deepEqual(plates[0].boxIndices, [0, 1]);
});

check('findPlates: multiple lines pick the best plate', () => {
  const texts = [
    { text: '주차안내', confidence: 0.6, detScore: 0.9, line: 0, box: [[0, 0], [80, 0], [80, 20], [0, 20]] },
    { text: '45나6789', confidence: 0.98, detScore: 0.97, line: 1, box: [[0, 100], [300, 100], [300, 160], [0, 160]] },
    { text: '123가4567', confidence: 0.99, detScore: 0.99, line: 2, box: [[0, 200], [300, 200], [300, 260], [0, 260]] },
  ];
  const plates = findPlates(texts);
  assert.equal(plates[0].plate, '123가4567');
  assert.equal(plates.length, 2);
});

check('buildChars: blank + dict + space', () => {
  const { chars, dictSize } = buildChars('가\n나\n0\n\n');
  assert.equal(dictSize, 3);
  eq(chars, ['', '가', '나', '0', ' ']);
});

check('decodeCTC: collapse repeats and drop blanks', () => {
  const chars = ['', '1', '2', '가', ' '];
  const T = 6, C = chars.length;
  const logits = new Float32Array(T * C);
  const seq = [0, 1, 1, 0, 2, 3]; // → "1", "2가"
  for (let t = 0; t < T; t++) logits[t * C + seq[t]] = 1;
  const r = decodeCTC(logits, T, C, chars);
  assert.equal(r.text, '12가');
  assert.ok(r.confidence > 0.99);
});

check('classifyPlateBox: keeps plate-like boxes, drops extreme noise', () => {
  const img = [1280, 720];
  assert.equal(classifyPlateBox({ w: 446, h: 91 }, ...img).keep, true);   // full plate
  assert.equal(classifyPlateBox({ w: 145, h: 32 }, ...img).keep, true);   // far small plate
  assert.equal(classifyPlateBox({ w: 106, h: 66 }, ...img).keep, true);   // 서울 (2-char region)
  assert.equal(classifyPlateBox({ w: 188, h: 89 }, ...img).keep, true);   // 2-row upper part
  assert.deepEqual(classifyPlateBox({ w: 43, h: 43 }, ...img), { keep: false, reason: 'square' });
  assert.deepEqual(classifyPlateBox({ w: 14, h: 13 }, ...img), { keep: false, reason: 'square' });
  assert.equal(classifyPlateBox({ w: 1200, h: 40 }, ...img).reason, 'thin-line');
  assert.equal(classifyPlateBox({ w: 14, h: 8 }, ...img).reason, 'tiny');     // < 10px short side
  assert.equal(classifyPlateBox({ w: 50, h: 8 }, ...img).reason, 'tiny');     // aspect ok, short side tiny
  assert.equal(classifyPlateBox({ w: 0, h: 0 }, ...img).keep, false);
});

check('isStackedPair: vertical neighbours only', () => {
  const upper = { text: '45나', bbox: { x: 548, y: 366, w: 188, h: 89 } };
  const lower = { text: '6789', bbox: { x: 535, y: 444, w: 210, h: 91 } };
  assert.equal(isStackedPair(upper, lower), true);
  assert.equal(isStackedPair(lower, upper), false); // not top→bottom
  // same line side by side → not stacked
  assert.equal(isStackedPair(upper, { text: '6789', bbox: { x: 760, y: 370, w: 210, h: 91 } }), false);
  // far below → not adjacent
  assert.equal(isStackedPair(upper, { text: '6789', bbox: { x: 548, y: 640, w: 210, h: 91 } }), false);
  // no x-overlap → not a pair
  assert.equal(isStackedPair(upper, { text: '6789', bbox: { x: 1000, y: 444, w: 210, h: 91 } }), false);
  // very different heights → not a pair
  assert.equal(isStackedPair(upper, { text: '6789', bbox: { x: 548, y: 460, w: 210, h: 30 } }), false);
});

check('findPlates: stacked two-row plate 45나 + 6789 → 45나6789', () => {
  const texts = [
    { text: '45나', confidence: 0.998, detScore: 0.99, line: 0, bbox: { x: 548, y: 366, w: 188, h: 89 }, box: [[548, 366], [736, 366], [736, 455], [548, 455]] },
    { text: '6789', confidence: 1.0, detScore: 0.992, line: 1, bbox: { x: 535, y: 444, w: 210, h: 91 }, box: [[535, 444], [745, 444], [745, 535], [535, 535]] },
  ];
  const plates = findPlates(texts);
  assert.equal(plates.length, 1);
  assert.equal(plates[0].plate, '45나6789');
  assert.equal(plates[0].format, 'old');
  assert.deepEqual(plates[0].boxIndices, [0, 1]);
  assert.ok(plates[0].confidence > 0.99);
});

check('findPlates: stacked pair ignores an unrelated middle box and false pairs', () => {
  const texts = [
    { text: '45나', confidence: 0.99, detScore: 0.99, line: 0, bbox: { x: 548, y: 366, w: 188, h: 89 } },
    { text: 'o', confidence: 0.45, detScore: 0.84, line: 0, bbox: { x: 877, y: 444, w: 14, h: 13 } },
    { text: '6789', confidence: 1.0, detScore: 0.99, line: 1, bbox: { x: 535, y: 444, w: 210, h: 91 } },
  ];
  const plates = findPlates(texts);
  assert.equal(plates[0].plate, '45나6789');
  assert.deepEqual(plates[0].boxIndices.slice().sort(), [0, 2]);
  // stacked text that is not a plate stays unmatched
  const notPlate = findPlates([
    { text: '주차', confidence: 0.99, detScore: 0.99, line: 0, bbox: { x: 100, y: 100, w: 90, h: 50 } },
    { text: '안내', confidence: 0.99, detScore: 0.99, line: 1, bbox: { x: 100, y: 160, w: 90, h: 50 } },
  ]);
  assert.equal(notPlate.length, 0);
});

check('scan voter: confirmAfter=2 inside a 6-frame window', () => {
  let t = 1000;
  const voter = createScanVoter({ now: () => t });
  eq(voter.config, { confirmAfter: 2, windowSize: 6, cooldownMs: 8000 });
  let v = voter.push('123가4567');
  assert.equal(v.status, 'pending');
  assert.equal(v.count, 1);
  assert.equal(v.need, 2);
  assert.equal(v.confirmed, false);
  v = voter.push('123가4567');
  assert.equal(v.status, 'confirmed');
  assert.equal(v.confirmed, true);
  assert.equal(v.count, 2);
  // same plate again within cooldown → suppressed
  t += 400;
  v = voter.push('123가4567');
  assert.equal(v.status, 'cooldown');
  assert.equal(v.confirmed, false);
  assert.equal(v.inCooldown, true);
});

check('scan voter: window ages out misses and reverts to pending', () => {
  let t = 0;
  const voter = createScanVoter({ now: () => t });
  voter.push('45나6789');
  voter.push('');
  voter.push('');
  voter.push('');
  voter.push('');
  voter.push(''); // first read is now out of the 6-frame window
  const v = voter.push('45나6789');
  assert.equal(v.status, 'pending');
  assert.equal(v.count, 1);
});

check('scan voter: a different plate confirms independently; cooldown expires', () => {
  let t = 0;
  const voter = createScanVoter({ now: () => t });
  voter.push('123가4567'); voter.push('123가4567');       // confirmed at t=0
  assert.equal(voter.push('45나6789').status, 'pending');
  assert.equal(voter.push('45나6789').status, 'confirmed'); // a different plate goes through
  t = 5000;
  assert.equal(voter.push('45나6789').status, 'cooldown');  // still inside cooldown
  t = 8001;
  assert.equal(voter.push('45나6789').status, 'confirmed'); // cooldown over → may confirm again
  // the first plate is no longer the last confirmed → it can confirm again right away
  assert.equal(voter.push('123가4567').status, 'confirmed');
  voter.reset();
  eq(voter.last, null);
  assert.equal(voter.recent.length, 0);
});

console.log(`plate-match tests: ${passed} passed`);
