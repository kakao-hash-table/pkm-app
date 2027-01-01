// 설정 화면의 자금 표(퇴장선에 먼저 닿을 확률·새로 열리는 채널)와 켜고 끈 기록
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import * as TG from '../plugins/wpl-tracker/scripts/toggles.mjs';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8'), cut = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
const CH = ['미니', '피쉬', '초보', '중수1', '중수2', '프로', '마스터'], BUY = { 미니: 1e5, 피쉬: 2e6, 초보: 1e7, 중수1: 5e7, 중수2: 1e8, 프로: 2e8, 마스터: 1e9 };
const { firstDown, bankPlan } = new Function('CH', `${cut('  const firstDown =', '  const pct =')} return { firstDown, bankPlan };`)(CH), close = (a, b, e = .005) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const four = { 초보: 8, 중수1: 8, 중수2: 8, 프로: 8 }, bank = { ch: { 초보: { n: 9, per: 3.6, ci: 1, sd2: 20.8 }, 중수1: { n: 18730, per: -2, ci: 2.2, sd2: 17.74 } } };

test('퇴장선에 먼저 닿을 확률: 실력이 0이면 거리 비율, 이기면 낮고 지면 높음', () => {
  close(firstDown(8.17e8, 5e8, 15e8, 0, 17.74, 5e6), 136.6 / 200); close(firstDown(8.17e8, 5e8, 15e8, 1e-12, 17.74, 5e6), 136.6 / 200);
  assert.ok(firstDown(8.17e8, 5e8, 15e8, 2, 17.74, 5e6) < .69 && firstDown(8.17e8, 5e8, 15e8, 2, 17.74, 5e6) > .6); assert.ok(firstDown(8.17e8, 5e8, 15e8, -2, 17.74, 5e6) > .7);
  assert.equal(firstDown(5e8, 5e8, 15e8, 2, 17.74, 5e6), 1); assert.equal(firstDown(15e8, 5e8, 15e8, 2, 17.74, 5e6), 0);
  assert.equal(firstDown(8e8, 5e8, null, -1, 17, 5e6), 1); close(firstDown(8e8, 5e8, null, 2, 17, 5e6), Math.exp(-2 / 50 / 17 * 60));
});
test('확률 식이 실제로 굴려 본 값과 맞음', () => {
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647; const sd = 4.2, m = .02; let low = 0; const N = 4000;
  for (let i = 0; i < N; i++) { let x = 40; while (x > 0 && x < 120) x += m + (rnd() < .5 ? sd : -sd); if (x <= 0) low++; }
  close(low / N, firstDown(40, 0, 120, 2, sd * sd, 1), .03);
});
test('입장 30 → 15BI: 중수1 이 새로 열리고 위는 중수2 가 열리는 15억', () => {
  const X = bankPlan({ bi: 30, exitBi: 15, perCh: four }, { bi: 15, exitBi: 10, perCh: four }, 8.13e8, BUY, bank); assert.deepEqual([X.fresh, X.shut, X.soon], [['중수1'], [], []]);
  const [r] = X.rows; assert.deepEqual([X.rows.length, r.ch, r.sit, r.low, r.up, r.high, r.was], [1, '중수1', 7.5e8, 5e8, '중수2', 15e8, null]); assert.ok(r.p > r.best && r.p > .7 && r.best > .6);
});
test('새로 열리는 것이 없으면 지금 치는 채널로, 전 값과 함께', () => {
  const X = bankPlan({ bi: 25, exitBi: 12, perCh: four }, { bi: 25, exitBi: 5, perCh: four }, 8.13e8, BUY, bank); assert.deepEqual([X.fresh, X.rows.map(r => r.ch)], [[], ['초보']]); assert.ok(X.rows[0].was >= X.rows[0].p); assert.equal(X.rows[0].high, 12.5e8);
  const Y = bankPlan({ bi: 15, exitBi: 10, perCh: four }, { bi: 30, exitBi: 10, perCh: four }, 8.13e8, BUY, bank); assert.deepEqual([Y.fresh, Y.shut], [[], ['중수1']]);
});
test('앉아 있는 채널은 퇴장선까지 계속 치니 새로 열리는 것이 아님', () => {
  const X = bankPlan({ bi: 25, exitBi: 12, perCh: four }, { bi: 12, exitBi: 12, perCh: four }, 7e8, BUY, bank, { 중수1: 3 }); assert.deepEqual([X.fresh, X.shut, X.rows[0].ch], [[], [], '중수1']);
  const Y = bankPlan({ bi: 15, exitBi: 10, perCh: four }, { bi: 30, exitBi: 15, perCh: four }, 7.6e8, BUY, bank, { 중수1: 3 }); assert.deepEqual([Y.shut, Y.rows[0].ch], [[], '중수1']); const Z = bankPlan({ bi: 15, exitBi: 10, perCh: four }, { bi: 30, exitBi: 16, perCh: four }, 7.6e8, BUY, bank, { 중수1: 3 }); assert.deepEqual(Z.shut, ['중수1']);
  assert.deepEqual(bankPlan({ bi: 30, exitBi: 15, perCh: {} }, { bi: 15, exitBi: 10, perCh: {} }, 8.13e8, BUY, bank).fresh, ['중수1']);   // 채널을 하나도 안 고르면 모두 봄
});
test('채널을 새로 고름: 보유가 되면 열리고, 모자라면 언제 열리는지. 성적이 없으면 확률은 모름', () => {
  const cur = { bi: 15, exitBi: 10, perCh: { 초보: 8 } }, X = bankPlan(cur, { ...cur, perCh: { 초보: 8, 중수1: 1, 프로: 1 } }, 8.13e8, BUY, bank); assert.deepEqual([X.fresh, X.soon], [['중수1'], ['프로']]);
  const Z = bankPlan(cur, { ...cur, perCh: { 초보: 8, 중수1: 1 } }, 8.13e8, BUY, null); assert.deepEqual([Z.rows[0].p, Z.rows[0].s], [null, null]); assert.deepEqual(bankPlan(cur, { ...cur, bi: 1000 }, 8.13e8, BUY, bank).rows, []);
});

const T = Date.parse('2026-12-29T03:00:00+09:00');
test('켜고 끈 기록: 실제로 달라진 것만, 기기와 함께', () => {
  const S = TG.fresh(), was = { restOn: true, nash2: true, huJoin: true }; assert.equal(TG.noteSet(S, was, { restOn: true, huMin: 5 }, '휴대폰 pkm', T), false);
  assert.equal(TG.noteSet(S, was, { restOn: false, nash2: true, huJoin: false, huMin: 5 }, TG.whereOf('phone'), T), true); assert.deepEqual(S.log.map(x => [x.k, x.to, x.where]), [['restOn', false, '휴대폰 pkm'], ['huJoin', false, '휴대폰 pkm']]);
  assert.equal(TG.whereOf('<img>'), ''); assert.equal(TG.view(S)[0].name, '한 명 있는 방에 들어가기');
});
test('화면 밖에서 바뀐 것: 15초 기다렸다가 적고, 화면에서 누른 것과 겹치지 않음', () => {
  const S = TG.fresh(), c = o => ({ on: true, restOn: true, at: T, by: 'pkm', ...o }); assert.equal(TG.watch(S, c(), T), true); assert.equal(S.log.length, 0); assert.equal(TG.watch(S, c(), T + 1000), false);
  const off = c({ restOn: false, at: T + 5000 }); assert.equal(TG.watch(S, off, T + 6000), false); assert.equal(S.log.length, 0); assert.equal(TG.watch(S, off, T + 21000), true); assert.deepEqual(S.log, [{ at: T + 5000, k: 'restOn', to: false, where: '' }]); assert.equal(TG.watch(S, off, T + 30000), false);
  TG.noteSet(S, off, { restOn: true }, 'Mac pkm', T + 200000); assert.equal(TG.watch(S, c({ at: T + 200300 }), T + 200500), true); assert.equal(S.log.length, 2); assert.equal(S.log[1].where, 'Mac pkm');
  assert.equal(TG.watch(S, c({ at: T + 400000, jackpot: true, by: '클로드' }), T + 420000), true); assert.equal(S.log.at(-1).where, '명령(클로드)');
});
test('늦게 온 누른 기록은 어디서인지만 채움', () => { const S = TG.fresh(); TG.note(S, { at: T, k: 'on', to: false }); assert.equal(TG.note(S, { at: T + 500, k: 'on', to: false, where: '휴대폰 pkm' }), true); assert.deepEqual([S.log.length, S.log[0].where], [1, '휴대폰 pkm']); assert.equal(TG.note(S, { at: T + 900, k: 'on', to: false, where: 'Mac pkm' }), false); });
test('껐다가 바로 다시 켜도 둘 다 남음(받은 값이 아직 옛것이어도)', () => { const S = TG.fresh(), was = { restOn: true }; TG.noteSet(S, was, { restOn: false }, 'Mac pkm', T); TG.noteSet(S, was, { restOn: true }, 'Mac pkm', T + 900); assert.deepEqual(S.log.map(x => x.to), [false, true]); assert.equal(TG.noteSet(S, was, { restOn: true }, 'Mac pkm', T + 1500), false); });
test('AI 자동 조정을 켜고 끈 것, 오래된 것은 200개까지만', () => {
  const S = TG.fresh(); TG.noteAI(S, { rooms: true, lab: true }, { rooms: true, lab: false }, 'Mac pkm', T); assert.deepEqual([S.log.length, TG.view(S)[0].name], [1, '전략 시험 AI 자동 조정']); for (let i = 0; i < 250; i++) TG.note(S, { at: T + i * 2e5, k: 'on', to: i % 2 === 0 }); assert.equal(S.log.length, 200); assert.equal(TG.load({}).log.length, 0);
});
test('화면: 저장은 표의 저장하기에서만, 기기 이름을 함께 보냄', () => {
  const step = cut("document.querySelectorAll('[data-step]')", '  // 채널별 최대 방 —'); assert.ok(!/save\(/.test(step)); assert.match(cut("$('#bank-yes')", '\n'), /save\('bi'/); assert.match(html, /send\(\['set', JSON\.stringify\(over\), DEV\]\)/); assert.match(html, /\['auto-set', k, d\.v, DEV\]/); assert.match(html, /if \(askAuto\(d\)\) return; auGo\(d\); \}\);/);
});
test('마스터에서도 기다리기: 프로와 따로 기록', () => {
  const S = TG.fresh(), was = { aloneBy: { 프로: true } }; assert.equal(TG.isOn(was, 'aloneMas'), false); TG.noteSet(S, was, { aloneBy: { 프로: true, 마스터: true } }, 'Mac pkm', T); assert.deepEqual(S.log.map(x => [x.k, x.to]), [['aloneMas', true]]);
});
test('프로에서도 기다리기: 묶음 설정(aloneBy) 안의 스위치도 켜고 끈 기록에 남음', () => {
  const S = TG.fresh(), was = { aloneBy: {} }; assert.equal(TG.isOn(was, 'alonePro'), false); assert.equal(TG.noteSet(S, was, { aloneBy: { 프로: false } }, 'Mac pkm', T), false);
  assert.equal(TG.noteSet(S, was, { aloneBy: { 프로: true } }, 'Mac pkm', T), true); assert.deepEqual([TG.view(S)[0].name, S.log[0].to], ['프로에서도 혼자 기다리기', true]); assert.equal(TG.noteSet(S, was, { aloneMax: 2 }, 'Mac pkm', T + 100), false);
  const W = TG.fresh(); TG.watch(W, { at: T, aloneBy: {} }, T); assert.equal(TG.watch(W, { at: T + 1000, aloneBy: { 프로: true }, by: '클로드' }, T + 20000), true); assert.equal(W.log[0].k, 'alonePro');
});
