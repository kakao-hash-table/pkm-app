// WPL 트래커 — 중수1과 중수2의 손익이 한 칸에 합쳐지지 않는지 (2026-12-30: 어느 쪽을 눌러도 같은 합계가 나왔음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as LG from '../plugins/wpl-tracker/scripts/ledger.mjs';
import * as ST from '../plugins/wpl-tracker/scripts/settle.mjs';
import { keepOf } from './wpl-tracker-ledger.test.mjs';
const js = fs.readFileSync(new URL('../plugins/wpl-tracker/scripts/wpl.mjs', import.meta.url), 'utf8'), html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8');
const day = '2026-01-05', at = m => `2026/01/05 11:${String(m).padStart(2, '0')}:00`, ms = m => LG.atMs(at(m)), U = { 중수1: 5e6, 중수2: 1e7, 초보: 1e6 };
const split = (D, R) => { const p = ST.midParts(D, R, LG.atMs); return p ? ST.addMid(D, p) : D; };
const row = (m, lv, net, o = {}) => ({ ms: ms(m), t: `AoF ${lv} [1]`, lv, bb: U[lv], net, lu: null, rake: 0, rn: 1, a: '나', ...o });
const near = (a, b, why) => assert.ok(Math.abs(a - b) < 1e-9, `${why}: ${a} ≠ ${b}`);

test('실시간 집계는 방마다 따로 쌓고, 상대 기록에 쓰는 등급 이름은 그대로 둔다', () => {
  const files = { book: [] }, keep = keepOf(js, files), tb = (lv, m, net) => ({ name: `AoF ${lv} [3]`, level: '중수', acct: '나', recent: { list: [[at(m), net * U[lv], U[lv], { 갑: net * U[lv] }, null, net > 0 ? 's' : 't', 0, 0]] } });
  keep({ at: new Date(ms(9)).toISOString(), tables: [tb('중수1', 1, 1.5), tb('중수2', 2, -1)] }); const D = JSON.parse(files.O)[day].acct.나;
  assert.deepEqual(Object.keys(D.lv).sort(), ['중수1', '중수2']); assert.deepEqual([D.lv.중수1.bb, D.lv.중수1.amt, D.lv.중수2.bb, D.lv.중수2.amt], [1.5, 5e6, -1, 1e7]); assert.deepEqual([D.steal.중수1.s, D.steal.중수2.t], [1.5, -1]);
  assert.match(js, /chanOf = t => .*\|\| levelOf\(t\)/); assert.match(js, /const levelOf = t => t\.level \|\|/);
});
test('놓친 판·잘못 센 블라인드·하루 선도 방마다 따로 센다', () => {
  const R = [row(1, '초보', 1), row(2, '중수1', 2, { rn: 0 }), row(3, '중수2', -3, { rn: 0, st: 't' })], M = ST.missedOf(R); assert.deepEqual([M.lv.중수1.bb, M.lv.중수2.bb, M.steal.중수2.t], [2, -3, -3]);
  ST.unsteal(M, [{ tk: 'AoF 중수2 [1]', at: 'x', v: [1e7, 1e7, {}, ['갑', 0, .5], 's'] }]); assert.equal(M.steal.중수2.s, -1); assert.deepEqual(Object.keys(LG.dayLine(R).lv).sort(), ['중수1', '중수2', '초보']);
});
test('이미 합쳐진 몫은 장부로 나누고, 판·bb·운·레이크 합계는 그대로다', () => {
  const R = [row(1, '중수1', 9.5, { lu: ['갑', 5, .5], rake: .25 }), row(2, '중수1', -1, { st: 't' }), row(3, '중수2', -10, { lu: ['을', -4, .4], rake: .2 }), row(4, '중수2', 1.5, { st: 's' }), row(5, '중수1', -.5, { st: 't' }), row(6, '초보', 3)];
  const D = { opp: {}, lv: { 초보: { hands: 1, bb: 3 }, 중수: { hands: 6, bb: 1.5, luck: 1.5, sd: 2, rake: .5, rsd: 2, amt: 4e7, un: 6 } }, steal: { 중수: { s: 1.5, sN: 1, t: -1.5, tN: 2 } } }, before = JSON.stringify(D), S = split(D, R), sum = k => S.lv.중수1[k] + S.lv.중수2[k];
  assert.equal(JSON.stringify(D), before, '받은 값을 바꾸지 않음'); assert.ok(!S.lv.중수 && !S.steal.중수); assert.equal(S.lv.초보.bb, 3);
  for (const k of ['hands', 'bb', 'luck', 'sd', 'rake', 'rsd']) near(sum(k), D.lv.중수[k], k); assert.deepEqual([S.lv.중수2.hands, S.lv.중수2.bb, S.lv.중수2.luck], [2, -8.5, -4]);   // 장부보다 한 판 많은 몫은 판이 많은 중수1에
  assert.deepEqual([S.lv.중수1.amt / S.lv.중수1.un, S.lv.중수2.amt / S.lv.중수2.un], [5e6, 1e7]); assert.deepEqual(S.steal, { 중수2: { s: 1.5, sN: 1, t: 0, tN: 0 }, 중수1: { s: 0, sN: 0, t: -1.5, tN: 2 } });
});
test('나눠 쌓기 시작한 뒤의 판은 두 번 세지 않고, 장부에 없으면 그대로 둔다', () => {
  const R = [row(1, '중수1', 1), row(2, '중수2', 2), row(20, '중수2', 7), row(21, '중수1', -1)], D = { lv: { 중수: { hands: 2, bb: 3, luck: 0, sd: 0 }, 중수2: { hands: 1, bb: 7, luck: 0, sd: 0, from: at(20), amt: 1e7, un: 1 }, 중수1: { hands: 1, bb: -1, luck: 0, sd: 0, from: at(21), amt: 5e6, un: 1 } }, steal: {} }, S = split(D, R);
  assert.deepEqual([S.lv.중수1.hands, S.lv.중수1.bb, S.lv.중수2.hands, S.lv.중수2.bb], [2, 0, 2, 9]); assert.equal(split(D, []), D); const N = { lv: { 초보: { hands: 1 } }, steal: {} }; assert.equal(split(N, R), N);
});
test('화면: 헤즈업 방은 합계에서 빼고 금액만 따로 알린다', () => {
  assert.match(html, /filter\(l => l\.name !== '헤즈업' && inCh\(l\.name\)\)/); assert.match(html, /헤즈업 방 \$\{hu\.hands\}판/); assert.match(html, /l\.name !== '헤즈업' \? ` <span class="mute">±/); assert.match(html, /#levels td:first-child\{white-space:nowrap\}/); const bbl = html.split('\n').find(l => l.includes('const bbl = ')).split('   //')[0];
  const f = new Function('signed', 'bbu', 'unitOf', `${bbl}\nreturn bbl;`)(v => `₩${v}`, (v, u) => `${v}bb×${u}`, l => l.unit); assert.equal(f(9.75e6, { name: '헤즈업', unit: 200 }), '₩1950000000'); assert.equal(f(3, { name: '중수2', unit: 1e7 }), '3bb×10000000');
});
test('화면을 그릴 때마다 하루 장부를 다시 읽지 않는다. 장부에 아직 없으면 1분 뒤에 다시 본다', () => {
  const a = js.indexOf('const MID = new Map()'), src = js.slice(a, js.indexOf('\n}\n', a) + 2); let reads = 0, rows = [], clock = 1e6; const D = { lv: { 중수: { hands: 2, bb: 3, luck: 0, sd: 0 } }, steal: {} };
  const f = new Function('dayRaw', 'LG', 'DATA', 'midParts', 'addMid', 'Date', `${src}\nreturn dayData;`)(() => D, { open: () => ({ day: () => (reads++, rows) }), atMs: LG.atMs }, '', ST.midParts, ST.addMid, { now: () => clock });
  assert.equal(f({}, day, null), D); f({}, day, null); assert.equal(reads, 1); rows = [row(1, '중수1', 1), row(2, '중수2', 2)]; clock += 61000; for (let i = 0; i < 5; i++) assert.deepEqual([f({}, day, null).lv.중수1.bb, f({}, day, null).lv.중수2.bb], [1, 2]); assert.equal(reads, 2);
});
