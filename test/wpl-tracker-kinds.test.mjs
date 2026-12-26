import test from 'node:test';
import assert from 'node:assert/strict';
import { addHands, clockOf, hoursIn24, kindOf, kinds, sway, timing, trim } from '../plugins/wpl-tracker/scripts/kinds.mjs';

const steady = (n = 80) => Array.from({ length: n }, (_, i) => [1700 + (i * 37) % 1400, i % 3 ? 0 : 1]);
const person = (n = 80) => Array.from({ length: n }, (_, i) => i % 3 ? [600 + (i * 211) % 4600, 0] : [200 + (i * 97) % 1200, 1]);
const days = (rate, n = 30) => ({ '초보|4:CO': Object.fromEntries(Array.from({ length: n }, (_, d) => [d, [40, rate(d)]])) });

test('행동 시간: 늘 비슷하고 접음·올인이 같으면 봇, 들쭉날쭉하고 접을 때 오래 걸리면 사람', () => {
  assert.equal(timing(steady()).say, 'bot'); assert.equal(timing(person()).say, 'human');
  assert.equal(timing(steady(59)).say, null);
  assert.equal(timing(steady().map(([ms, a]) => [a ? ms : ms * 1.6, a])).say, null);
});
test('24시간 안의 시간대 수는 하루를 넘겨 더하지 않음', () => {
  assert.equal(hoursIn24([0, 1, 2, 24, 25, 26, 27]), 4); assert.equal(hoursIn24(Array.from({ length: 48 }, (_, i) => i)), 24); assert.equal(hoursIn24([]), 0);
});
test('비율이 날마다 같으면 고정, 크게 다르면 변함, 날이 적으면 모름', () => {
  assert.equal(sway(days(() => 12)).say, 'same'); assert.equal(sway(days(d => d % 2 ? 4 : 24)).say, 'move'); assert.equal(sway(days(() => 12, 5)).say, null);
});
test('봇·사람 판정과 엇갈릴 때', () => {
  const all = Array.from({ length: 22 }, (_, i) => i);
  assert.equal(kindOf({ time: steady(), open: days(() => 12) }).k, 'fixed'); assert.equal(kindOf({ time: steady(), open: days(d => d % 2 ? 4 : 24) }).k, 'moving'); assert.equal(kindOf({ time: steady() }).k, 'bot');
  assert.equal(kindOf({ hours: all }).k, 'bot'); assert.equal(kindOf({ time: person() }).k, 'human'); assert.equal(kindOf({ time: person(), hours: all }).k, null); assert.equal(kindOf({}).k, null);
});
test('판을 쌓고 오래된 것을 덜고 사람마다 판정', () => {
  const now = Date.parse('2026-12-27T12:00+09:00'), A = addHands({}, [{ id: 5, ms: now, lv: '초보', pl: ['가', '나'], sp: [['가', '3:BTN', 1], ['나', '3:BTN→SB', 0]] }, { id: 6, ms: null, lv: '초보', pl: ['가'], sp: [] }]);
  assert.equal(A.last, 5); assert.equal(A.p.가.n, 1); assert.deepEqual(Object.values(A.p.가.o['초보|3:BTN']), [[1, 1]]); assert.deepEqual(A.p.나.o, {});
  const K = kinds(A, steady().map(([ms, a]) => ({ n: '가', ms, a })), now); assert.equal(K.m.가.k, 'bot'); assert.equal(K.m.나, undefined);
  assert.deepEqual(trim(A, now + 40 * 864e5).p, {});
  const at = clockOf([[10, 100], [20, 200]]); assert.equal(at(15), 100); assert.equal(at(20), 200); assert.equal(at(1), 100);
});
