// WPL 트래커 자리비움 — 자동 운영이 적은 기록과 판 장부의 '놓친 올인'을 화면 문구와 표로 바꾸는 식만 떼어 내 돌린다 (2026-12-28)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { missDays, open as openLedger } from '../plugins/wpl-tracker/scripts/ledger.mjs';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i > 0 && j > i, `${from} 이 있어야 함`); return html.slice(i, j + to.length); };
const view = new Function(`const ${cut('clockOf = t =>', '})')}, ${cut('secs = s =>', '`;')}\n${cut('const boxDay =', '\n')}${cut('const awayView =', '\n  };')}\nreturn awayView;`)();
const T = (h, m, s = 0, d = 28) => new Date(2026, 11, d, h, m, s).getTime(), NOW = T(15, 40), all = () => true, ev = o => ({ at: T(9, 12), t: 'AoF 초보 [4]', ms: 2100, why: 'press', act: '올인', ...o });
const X = (o, run = true) => [{ a: { since: T(9, 10), open: [], list: [], days: {}, ...o }, run, who: '' }], MISS = { '2026-12-27': { 초보: [3393, 8], 중수1: [308, 1] }, '2026-12-28': { 초보: [939, 3] } };

test('오늘 횟수와 비운 시간, 날짜별 표. 적기 전 날은 없음으로', () => {
  const v = view(X({ days: { '2026-12-28': { 초보: [2, 9400, 1, 0], 중수1: [1, 61000, 7, 0] } }, list: [ev()] }), MISS, all, NOW);
  assert.equal(v.head, '오늘 3번 · 모두 1분 10초'); assert.equal(v.bad, false);
  assert.deepEqual(v.days, [['오늘', '3번', '1분 10초', '3판'], ['12.27', '–', '–', '9판']]);
  assert.deepEqual(v.list, [{ at: '09:12', room: '초보 [4]', who: '', why: '답은 나왔는데 버튼이 안 눌렸어요 · 올인할 판', ms: '2초' }]); assert.match(v.since, /09:10부터/);
});
test('채널을 고르면 그 채널만', () => {
  const v = view(X({ days: { '2026-12-28': { 초보: [2, 9400, 1, 0], 중수1: [1, 61000, 7, 0] } }, list: [ev(), ev({ t: 'AoF 중수1 [7]' })] }), MISS, n => String(n).startsWith('중수1'), NOW);
  assert.deepEqual([v.head, v.list.map(r => r.room), v.days], ['오늘 1번 · 모두 1분 1초', ['중수1 [7]'], [['오늘', '1번', '1분 1초', '0판'], ['12.27', '–', '–', '1판']]]);
});
test('까닭과 덧붙는 말', () => {
  const w = o => view(X({ list: [ev(o)] }), {}, all, NOW).list[0];
  assert.equal(w({ why: 'late', act: '폴드' }).why, '답이 늦게 나왔어요 · 접을 판');
  assert.equal(w({ why: 'none', act: undefined, jd: 70 }).why, '답이 안 나왔어요 · 판단 서버가 멈춰 있었어요'); assert.equal(w({ why: 'none', act: undefined, jd: 9 }).why, '답이 안 나왔어요');
  assert.equal(w({ why: 'stall', act: undefined, stall: 20400, skip: 3 }).why, '컴퓨터가 20초 멈췄어요 · 그동안 3판 지나감'); assert.equal(w({ stall: 6000, left: 1 }).why, '답은 나왔는데 버튼이 안 눌렸어요 · 컴퓨터가 6초 멈췄어요 · 올인할 판 · 비운 채 방이 닫힘');
  assert.equal(w({ why: 'gap', act: undefined, stall: 15000, own: 1 }).why, '기록이 끊긴 사이에 바뀌어 까닭을 몰라요'); assert.equal(w({ why: 'none', act: undefined, stall: 6000, own: 1 }).why, '답이 안 나왔어요');
  assert.equal(w({ why: 'lag', lag: 21400, tap: 3 }).why, '게임이 밀려 누른 것이 늦게 먹혔어요 (21초쯤 걸림) · 올인할 판'); assert.equal(w({ why: 'lag', act: undefined }).why, '게임이 밀려 누른 것이 늦게 먹혔어요');
  assert.equal(w({ tap: 3, see: 717, act: '폴드' }).why, '버튼을 3번 눌렀는데 안 먹혔어요 · 접을 판'); assert.equal(w({ why: 'blind', see: 11500, tap: 1 }).why, '내 차례를 12초 늦게 알아챘어요 · 올인할 판'); assert.equal(w({ why: 'blind' }).why, '내 차례를 끝까지 못 알아챘어요 · 올인할 판'); assert.equal(w({ why: 'nobtn', act: '폴드' }).why, '내 차례인데 게임이 버튼을 안 켰어요 · 접을 판');
  assert.match(w({ why: 'self', act: undefined }).why, /횟수에는 안 넣어요/); assert.equal(w({ only: 1, ms: 0 }).ms, '안 비움'); assert.equal(w({ why: '새 까닭', act: undefined }).why, '까닭을 몰라요');
  assert.equal(w({ at: T(23, 5, 0, 27) }).at, '12.27 23:05');
});
test('지금 비운 방은 3초가 지나면 먼저 보이고, 꺼져 있으면 지난 값만', () => {
  const o = { open: [{ at: NOW - 12000, t: 'AoF 초보 [8]', why: 'none' }], days: { '2026-12-28': { 초보: [1, 2000, 0, 0] } } };
  assert.deepEqual([view(X(o), {}, all, NOW).head, view(X(o), {}, all, NOW).bad], ['지금 초보 [8] · 12초째', true]);
  assert.equal(view(X({ ...o, open: [{ at: NOW - 1000, t: 'AoF 초보 [8]' }] }), {}, all, NOW).head, '오늘 1번 · 모두 2초');
  const off = view(X(o, false), {}, all, NOW); assert.deepEqual([off.head, off.bad, off.off], ['오늘 1번 · 모두 2초', false, true]);
});
test('없는 날, 시간만 넘긴 날, 기록이 아예 없을 때', () => {
  assert.equal(view(X({}), {}, all, NOW).head, '오늘은 없어요'); assert.equal(view(X({ days: { '2026-12-28': { 초보: [0, 0, 0, 2] } } }), {}, all, NOW).head, '오늘은 없어요 · 시간만 넘김 2번');
  const v = view([{ a: null, run: false, who: '' }], MISS, all, NOW); assert.deepEqual([v.head, v.days[0], v.off, v.since], ['아직 기록이 없어요', ['오늘', '–', '–', '3판'], false, '']);
  assert.equal(view([], undefined, all, NOW).days.length, 0);
});
test('컴퓨터가 둘이면 합치고 이름을 붙인다', () => {
  const v = view([{ ...X({ days: { '2026-12-28': { 초보: [1, 2000, 0, 0] } }, list: [ev()] })[0], who: '본계' }, { ...X({ since: T(8, 0), days: { '2026-12-28': { 초보: [2, 3000, 0, 0] } }, list: [ev({ at: T(10, 0) })] })[0], who: '부계' }], {}, all, NOW);
  assert.deepEqual([v.head, v.list.map(r => [r.at, r.who])], ['오늘 3번 · 모두 5초', [['10:00', '부계'], ['09:12', '본계']]]); assert.match(v.since, /08:00부터/);
});
test('놓친 올인: 올인하기로 했는데 접은 판만, 닫힌 날은 세어 둔 값을 그대로', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'away-')), L = openLedger(dir), h = (act, did, lv = '초보') => ({ lv, me: ['SB', 'As5d', did], dec: { action: act } });
  try {
    L.put('2026-12-27', [h('올인', '올인'), h('올인', '폴드'), h('폴드', '폴드'), h('올인', '폴드', '중수1'), { lv: '초보', me: ['BB', '', '폴드'] }], true);
    L.append('o', [['2026-12-28', {}]]); L.put('2026-12-28', [h('올인', '폴드')], false);
    assert.deepEqual(missDays(L), { '2026-12-27': { 초보: [2, 1], 중수1: [1, 1] }, '2026-12-28': { 초보: [1, 1] } });
    assert.deepEqual(missDays(L, { '2026-12-27': { 초보: [9, 9] }, '2026-12-28': { 초보: [9, 9] } }), { '2026-12-27': { 초보: [9, 9] }, '2026-12-28': { 초보: [1, 1] } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
