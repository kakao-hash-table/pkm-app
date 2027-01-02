// WPL 트래커 실제와 실력 — 판마다 더한 실제 손익과 운을 뺀 값. 끝이 위쪽 '오늘 결과·레이크 빼면' 칸과 같아야 한다 (2026-12-27)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as LG from '../plugins/wpl-tracker/scripts/ledger.mjs';
const t0 = Date.parse('2026-01-05T10:00:00+09:00'), h = (min, net, luck, o = {}) => ({ ms: t0 + min * 6e4, net, bb: 1e6, lv: '초보', lu: luck ? ['가', luck, .5] : null, me: ['BB', '', luck == null ? '폴드' : '올인'], o: [['가', 'SB', luck == null ? '폴드' : '올인']], ...o });

test('하루 선: 시각 순서로 실제와 운을 더하고, 헤즈업 채널은 뺀다. 낸 레이크도 함께 더한다', () => {
  const d = LG.dayLine([h(3, -10, -4, { rake: .25 }), h(1, 5, 2, { rake: .5 }), h(2, 1.5, null), h(4, 9e5, 9e5, { lv: '헤즈업', rake: 9 }), h(5, 2, null, { lv: '중수1', bb: 5e6, rake: .125 })]);
  assert.deepEqual(d.pts.map(p => p.map((x, i) => i === 1 ? (x - t0) / 6e4 : x)), [[1, 1, 5, 2, 5e6, 2e6, 4, 4e4], [2, 2, 6.5, 2, 6.5e6, 2e6, 4, 4e4], [3, 3, -3.5, -2, -3.5e6, -2e6, 20, 2e5], [4, 5, -1.5, -2, 6.5e6, -2e6, 20, 2e5]]);   // 끝의 두 칸은 운의 분산(bb², (만 원)²) — 승률 반반이면 운의 제곱
  assert.deepEqual([d.sd, d.un, d.lv, d.rk], [2, 0, { 초보: [3, -3.5, -2, .75], 중수1: [1, 2, 0, .125] }, [.875, 1.375e6]]);
});
test('운을 못 잰 승부는 따로 세고, 옛 기록(lk)의 운과 레이크도 쓴다', () => {
  const d = LG.dayLine([h(1, 5, 1, { lu: undefined, lk: ['가', 3, .25, .1] }), h(2, 5, 1, { lu: undefined })]);
  assert.deepEqual([d.sd, d.un, d.pts.at(-1)[3], d.rk], [2, 1, 3, [.25, 2.5e5]]);
});
test('날 잇기: 앞날의 끝에서 이어지고, 점이 많으면 판 수 간격이 고르게 줄며 마지막 점은 남는다', () => {
  const day = (k, n) => LG.dayLine(Array.from({ length: n }, (_, i) => h(k * 1440 + i / 10, i % 2 ? 1 : -.5, null, { rake: .5 })), 60), a = day(0, 1000), b = day(1, 1000), J = LG.joinLines([a, { pts: [], q: [0, 0], rk: [0, 0], sd: 0, un: 0 }, b], 50); assert.deepEqual(J.rk, [1000, 1e9]);
  assert.deepEqual([a.pts.at(-1)[0], J.pts.at(-1).slice(0, 1).concat(J.pts.at(-1)[2]), J.from], [1000, [2000, 500], a.pts[0][1]]); assert.ok(J.pts.length <= 52 && J.pts.length > 40, `${J.pts.length}점`);
  const gap = J.pts.slice(1).map((p, i) => p[0] - J.pts[i][0]); assert.ok(Math.max(...gap) <= 80, `가장 벌어진 곳 ${Math.max(...gap)}판`);
  assert.ok(Math.abs(J.dev[0] - .75) < .001 && Math.abs(J.dev[1] - 7.5e5) < 1000, `한 판의 흔들림 ${J.dev}`);
});

const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i > 0 && j > i, `${from} 이 있어야 함`); return html.slice(i, j + to.length); };
const { eqView, eqSay } = new Function(`${cut('const won = n =>', '`; };')}\n${cut('const signed = n =>', '\n')}${cut('const bb = n =>', '\n')}${cut('const tone = n =>', '\n')}${cut('const qnorm =', '\n')}${cut('const LUCK_P =', '\n')}${cut('const eqView =', '\n  };')}\n${cut('const eqNum =', '\n')}${cut('const eqSay =', '\n  };')}\nreturn { eqView, eqSay };`)();
const L = LG.joinLines([LG.dayLine([...Array(400)].map((_, i) => h(i, i % 2 ? 2 : -1, null)).concat([h(500, 20, 12, { rake: 2 })]))]), HAD = { 초보: [401, 220, 12, 2] }, text = s => s.replace(/<[^>]*>/g, '');

test('끝 점은 위쪽 칸의 지금 값이다: 장부 뒤에 친 판을 한 점 더 잇는다. 레이크도 같이', () => {
  const now = [{ name: '초보', hands: 411, bb: 210, luck: 5, rake: 2.5, unit: 1e6 }, { name: '중수', hands: 4, bb: 3, luck: 1, rake: .5, unit: 5e6 }], v = eqView(L, HAD, now, 'bb', t0 + 6e7);
  assert.deepEqual([v.n, v.act, v.skl, v.luck, v.P[0].slice(0, 1).concat(v.P[0].slice(2)), v.P.at(-1)[1]], [415, 213, 207, 6, [0, 0, 0, 0], t0 + 6e7]);
  const w = eqView(L, HAD, now, 'won', t0); assert.deepEqual([w.act, w.luck, v.rake, w.rake], [225e6, 10e6, 3, 5e6]);
});
test('칸이 장부보다 뒤처졌거나 비어 있으면 장부 값 그대로, 둘 다 없으면 그리지 않는다', () => {
  assert.deepEqual([eqView(L, HAD, [], 'bb', t0).act, eqView(L, HAD, [{ name: '초보', hands: 300, bb: 1, luck: 0, rake: 1, unit: 1e6 }], 'bb', t0).act], [220, 220]); assert.equal(eqView(L, HAD, [], 'bb', t0).rake, 2);
  assert.equal(eqView(LG.joinLines([]), {}, [], 'bb', t0), null);
});
test('이긴다는 말은 보이는 숫자로도 ± 밖일 때만', () => {
  const at = m => { const n = 10000, D = { pts: [[n, t0, n * m / 100, 0, n * m * 1e4, 0]], dev: [1.785, 1.785e6], rk: [0, 0] }; return eqView(D, {}, [], 'bb', t0); };
  assert.deepEqual([at(3.53).win, at(3.7).win, at(-3.7).win, at(-3.53).win, at(0).win], [0, 1, -1, 0, 0]);
  assert.equal(eqView({ pts: [[60, t0, 90, 0, 9e7, 0]], dev: [.1, 1e5], rk: [0, 0] }, {}, [], 'bb', t0).ci, null);
});
test('문장: 이김·짐은 ± 밖일 때만 말하고, 판이 적으면 모른다고 한다', () => {
  const v = o => ({ act: 282.4, skl: 734, luck: -451.6, per: 4.4, ci: 2.5, win: 1, ...o });
  assert.equal(text(eqSay(v(), 'bb', '오늘')), '오늘 결과 +282bb 가운데 운이 −452bb예요. 운을 빼면 100판당 +4.4bb(±2.5)로 이기고 있어요');
  assert.match(text(eqSay(v({ per: -3, win: -1 }), 'bb', '오늘')), /100판당 −3bb\(±2\.5\)로 지고 있어요$/); assert.match(text(eqSay(v({ per: 1, win: 0 }), 'bb', '오늘')), /\+1bb\(±2\.5\)예요\. 이기는지 지는지는 판이 더 쌓여야 알 수 있어요$/);
  assert.match(text(eqSay(v({ ci: null, win: 0 }), 'bb', '오늘')), /운을 빼면 \+734bb예요\. 이기는지 지는지는 판이 더 쌓여야/);
  assert.equal(text(eqSay({ act: 27.7e8, skl: 31.8e8, luck: -4.08e8, per: 26e6, ci: 11e6, win: 1 }, 'won', '최근 7일')), '최근 7일 결과 +27.7억 가운데 운이 −4.08억이에요. 운을 빼면 100판당 +2,600만(±1,100만)으로 이기고 있어요');
  // 100판당 운: 판 수를 알고 100판이 넘을 때만 붙임
  assert.match(text(eqSay(v({ n: 10000 }), 'bb', '오늘')), /가운데 운이 −452bb\(100판당 −4\.5bb\)예요\./); assert.match(text(eqSay(v({ n: 60 }), 'bb', '오늘')), /가운데 운이 −452bb예요\./);
  assert.match(text(eqSay({ act: 27.7e8, skl: 31.8e8, luck: -4.08e8, per: 26e6, ci: 11e6, win: 1, n: 40000 }, 'won', '최근 7일')), /운이 −4\.08억\(100판당 −102만\)이에요\./);
});
