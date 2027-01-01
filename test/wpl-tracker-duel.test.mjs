// 둘 사이 실력(duel.mjs) — 자리 몫 · 패 운이 제대로 빠지나
import test from 'node:test'; import assert from 'node:assert/strict';
import { cls, topOdds, pairsOf, baseOf, duelOf } from '../plugins/wpl-tracker/scripts/duel.mjs';
const H = (pos, op, v, x = {}) => ({ lv: '초보', bb: 1e6, net: v, me: [pos, x.c || 'Ah Kd', x.a || '폴드'], o: [[x.w || '가', op, x.oa || '폴드', x.oc || '', v], ['나', 'CO', '폴드', '', 0]], lu: x.lu });
test('패 이름과 센 패가 갈 확률', () => { assert.equal(cls('Kd Ah'), 'AKo'); assert.equal(cls('7h 7d'), '77'); assert.equal(cls(''), null); assert.ok(Math.abs(topOdds('72o') - (30 + 32) / 1225) < 1e-9); assert.ok(topOdds('AKs') < topOdds('72o')); });
test('주고받은 값은 판에 적힌 몫에서 보드 운을 뺌, 여럿과 붙으면 운을 나눔', () => {
  assert.equal(pairsOf(H('BTN', 'BB', 10, { a: '올인', oa: '올인', oc: 'Qs Qd', lu: ['가', 4] }))[0].y, 6);
  assert.equal(pairsOf(H('BTN', 'BB', 10, { a: '올인', oa: '올인', oc: 'Qs Qd', lu: [['가', '나'], 4] }))[0].y, 8);
  assert.equal(pairsOf({ ...H('SB', 'BB', 1, { a: '올인' }), vs: {} })[0].raw, 1, 'vs 에 없어도 블라인드를 먹은 판을 셈'); assert.deepEqual(pairsOf({ ...H('SB', 'BB', 1), lv: '헤즈업' }), []);
});
test('센 패는 내가 먼저 올인했을 때 뒤 사람 것만 셈', () => { const x = (o) => pairsOf(H('BTN', 'BB', 1, o))[0].x; assert.equal(x({}), null); assert.ok(x({ a: '올인' }) < 0); assert.ok(x({ a: '올인', oa: '올인', oc: 'Qs Qd' }) > .9); assert.equal(x({ a: '올인', oa: '올인' }), null, '콜한 패를 못 봤으면 안 셈'); });
test('실력이 같으면 유리한 자리에 더 앉아도 실력은 0', () => {
  const all = []; for (let i = 0; i < 100; i++) all.push(H('BTN', 'BB', 1, { w: '다' }), H('BB', 'BTN', -1, { w: '다' })); for (let i = 0; i < 40; i++) all.push(H('BTN', 'BB', 1)); all.push(H('BB', 'BTN', -1));
  const b = baseOf(() => [all]), r = duelOf(() => [['d', all]], '가', b, 'd'); assert.equal(r.all.bb, 39); assert.equal(r.all.seat, 39); assert.ok(Math.abs(r.all.per) < 1e-6); assert.equal(r.today.n, 41); assert.equal(r.lv.초보.won, 39e6); assert.equal(duelOf(() => [['d', all]], '없음', b, 'd').all, null);
});
test('판이 없으면 바탕도 없음', () => assert.equal(baseOf(() => [[]]), null));
