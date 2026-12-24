// Run: node test/plate-match.test.mjs  (no dependencies)
import assert from 'node:assert/strict';
import { cleanOcrText, decodePlateText, findPlates, buildChars, decodeCTC } from '../plate-ocr.js';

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

console.log(`plate-match tests: ${passed} passed`);
