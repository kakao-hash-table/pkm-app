// WPL 트래커 전략 시험 — 채점, 채택·중단 기준, 되돌리기, 이상하면 쉬기
import { test } from 'node:test'; import assert from 'node:assert'; import * as B from '../plugins/wpl-tracker/scripts/lab.mjs';
const now = 1e12, rnd = (s => () => (s = Math.imul(s ^ s >>> 15, 48271) + 11 >>> 0) / 2 ** 32)(77), z = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(6.2832 * rnd());
const row = (run, who, arm, a, b, net, ms = now) => ({ ms, net, n: 3, o: [[who, 'BTN', '올인']], me: ['BB', 'Ah Kh', arm === 'A' ? a : b], dec: { pos: 'BB', sh: ['BTN'], action: arm === 'A' ? a : b, ab: [run.id, arm, a, b] } });
test('채점 부호와 걸러내기', () => {
  const r = { id: 'steal-1', spot: 'steal' }, P = B.points([row(r, '가', 'B', '폴드', '올인', 3), row(r, '나', 'A', '올인', '폴드', 3), row(r, '다', 'B', '올인', '폴드', -1), row(r, '라', 'A', '올인', '올인', 9), row({ id: 'x' }, '마', 'B', '폴드', '올인', 9)], r);
  assert.deepEqual(P.map(p => [p.who, p.v]), [['가', 4], ['나', -4]]);
});
test('진짜 차이가 없으면 거의 채택하지 않고, 크면 채택함', () => {
  const run = d => { const P = []; for (let i = 0; i < 1000; i++) { P.push({ ms: i, who: 'p' + (i * 7 % 90), v: d + 3.4 * z() }); if (i % 20 === 19) { const v = B.verdict(B.stat(P), { at: now }, now); if (v) return v; } } return 'same'; };
  const cnt = d => { const c = { win: 0, lose: 0, same: 0 }; for (let i = 0; i < 400; i++) c[run(d)]++; return c; }, z0 = cnt(0), up = cnt(0.8), dn = cnt(-0.8); console.log('차이 0', z0, '+0.8bb', up, '−0.8bb', dn);
  assert.ok(z0.win <= 16); assert.ok(up.win >= 340); assert.ok(dn.lose >= 340); assert.equal(dn.win, 0);
});
test('켜기 → 시험 → 채택 → 되돌리기', () => {
  const S = B.load(); assert.equal(B.turn(S, {}, [], now), null); assert.equal(B.abOf(S), null); S.on = true;
  const cfg = { nash2: true, lv5Start: {} }, p = B.turn(S, cfg, [], now); assert.equal(p.ab.exps.length, 3); assert.equal(new Set(p.ab.exps.map(e => e.spot)).size, 3); assert.ok(!p.ab.exps.some(e => e.spot === 'sb'), '스몰 넓히기는 안 뽑음'); assert.ok(!p.ab.exps.some(e => e.spot === 'hu')); cfg.ab = p.ab; assert.equal(B.turn(S, cfg, [], now), null);
  const r = S.runs.find(x => x.spot === 'steal'), rows = Array.from({ length: 300 }, (_, i) => row(r, 'p' + i % 60, 'B', '폴드', '올인', 1 + i % 3)), q = B.turn(S, cfg, rows, now + 1); assert.equal(S.cur.steal, 's2'); assert.equal(q.ab.base.LOOSE_K, 1); assert.notEqual(q.ab.exps.find(e => e.spot === 'steal').set.LOOSE_D, 0.1);
  const u = B.undo(S, r.id, cfg, now + 2); assert.deepEqual(u.ab.base, {}); assert.equal(B.undo(S, r.id, cfg, now + 3), null); cfg.ab = u.ab; const w = B.turn(S, cfg, rows, now + 4); assert.equal(S.runs.find(x => x.spot === 'steal').opt, 's4'); assert.ok(w.ab);
  S.runs.push({ id: 'sb-99', spot: 'sb', opt: 'p-', cur: 'p0', at: now, key: '{}' }); cfg.ab = B.turn(S, cfg, [], now + 5)?.ab ?? cfg.ab; const h = S.runs.find(x => x.spot === 'sb'); assert.equal(h.opt, 'p-');
  const H = Array.from({ length: 300 }, (_, i) => ({ ms: now, n: 3, net: 2 + i % 3, o: [['p' + i % 60, 'BB', '폴드']], me: ['SB', '', '올인'], dec: { pos: 'SB', sh: [], action: '올인', ab: [h.id, 'B', '폴드', '올인'] } })), k = B.turn(S, cfg, H, now + 6);
  assert.deepEqual(k.lv5Start.프로, { sb: 2, bb: 3 }); assert.deepEqual(k.lv5Start.초보, { sb: 3, bb: 4 }); cfg.lv5Start = k.lv5Start; cfg.ab = k.ab; assert.deepEqual(B.undo(S, h.id, cfg, now + 7).lv5Start, {});
  S.on = false; cfg.ab = B.abOf(S); assert.equal(cfg.ab, null);
});
test('화면 자료: 고를 수 있는 전략마다 설명이 있고, 시험별 판을 맞게 셈', () => {
  for (const L of Object.values(B.OPTS)) for (const o of L) assert.ok(B.descOf(o).length > 10, o[0]); assert.match(B.descOf(['m1', '', { L_match: false }]), /범위표 그대로/);
  const S = B.load({ on: true }); B.turn(S, {}, [], now); const v = B.view(S).spots.find(x => x.spot === 'steal'); assert.ok(v.use[0].desc && v.run.desc && v.run.name);
  const r = { id: 'steal-1', spot: 'steal' }, t = B.tally([row(r, '가', 'B', '폴드', '올인', 3, 1), row(r, '나', 'A', '올인', '올인', 3, 2), row(r, '다', 'A', '올인', '폴드', -1, 3), row({ id: 'x' }, '라', 'A', '올인', '폴드', 1, 4)], [r])['steal-1'];
  assert.deepEqual([t.n, t.a, t.b, t.diff], [3, 2, 1, 2]); assert.deepEqual(t.last.map(h => h.who), ['다', '가']);
});
test('점검에 걸리면 시험만 쉼', () => {
  const S = B.load({ on: true, cur: { bb: 'b-' } }); B.turn(S, {}, [], now); const ok = Array.from({ length: 200 }, () => ({ ms: now, net: 0, n: 3, o: [], me: ['BB', '', '폴드'], dec: { pos: 'BB', action: '폴드', sh: [] } })), base = { now, playing: false, S };
  assert.equal(B.holdOf(B.health({ ...base, rows: ok })), ''); const bad = ok.map((h, i) => i % 10 ? h : { ...h, me: ['BB', '', '올인'] }); S.hold = B.holdOf(B.health({ ...base, rows: bad })); assert.equal(S.hold, '답대로 누르기'); assert.deepEqual(B.abOf(S), { on: false, base: { OPT_B_M: 0.05 }, exps: [] });
  assert.equal(B.holdOf(B.health({ ...base, rows: ok.map(h => ({ ...h, dec: { ...h.dec, sk: 1 } })) })), '빠진 규칙');
});
test('찾아낸 전략: 후보에 한 번만 더하고, 먼저 시험하고, 채택하면 그 조건에서만 쓰고, 되돌리면 빠짐', () => {
  const S = B.load({ on: true }), cfg = { lv5Start: {} }; cfg.ab = B.turn(S, cfg, [], now).ab;
  const f = { spot: 'steal', name: '맞춤 없이', set: { L_match: false }, when: { n: [3], f: [0, 0.3] }, est: 0.4, ch: 200, who: 40, per: 1 };
  assert.equal(B.take(S, [f, f], now).length, 1); assert.equal(B.take(S, [f], now).length, 0); assert.equal(B.news(S, now).length, 1);
  cfg.ab = B.turn(S, cfg, [], now + 1).ab; const r = S.runs.find(x => x.spot === 'steal'); assert.equal(r.opt, 'm1'); assert.deepEqual(cfg.ab.exps.find(e => e.spot === 'steal').when, f.when); assert.equal(S.log.length, 0);
  const rows = Array.from({ length: 300 }, (_, i) => row(r, 'p' + i % 60, 'B', '폴드', '올인', 1 + i % 3)), q = B.turn(S, cfg, rows, now + 2); assert.deepEqual(q.ab.rules, [{ spot: 'steal', when: f.when, set: f.set }]); assert.notEqual(S.runs.find(x => x.spot === 'steal').opt, 'm1'); assert.equal(B.adopted(S).length, 1); assert.equal(B.news(S, now + 2).length, 2);
  cfg.ab = q.ab; const u = B.undo(S, r.id, cfg, now + 3); assert.equal(u.ab.rules, undefined); assert.equal(B.undo(S, r.id, cfg, now + 4), null);
});
test('한 번에 나온 소식은 하나로 묶고, 따로 나온 것은 따로', () => {
  const S = B.load({ on: true }), f = i => ({ spot: 'steal', name: '전략' + i, set: { FLEX1: i / 10 }, when: { n: [3] }, est: 0.2, ch: 100, who: 40, per: 1 });
  B.take(S, [f(1), f(2)], now); const a = B.news(S, now); assert.equal(a.length, 1); assert.equal(a[0].title, '새 전략 2개를 만들었어요'); assert.equal(a[0].meta.length, 2); assert.equal(a[0].id, 'made-' + S.made[0].id);
  assert.equal(B.take(S, [{ ...f(5), when: { lv: ['초보'] } }], now).length, 0);
  B.take(S, [f(3)], now + 1000); const b = B.news(S, now + 1000); assert.equal(b.length, 2); assert.equal(b[1].id, a[0].id);
});

test('지난 판 근거가 뚜렷하면 실제 30판으로 채택하고, 실제가 나쁘거나 근거가 약하면 안 함', () => {
  const g = { est: 0.13, first: 0.12, second: 0.15, z: 6 }, s = (m, n = 30) => ({ n, who: 20, m, se: 0.8, a: m, b: m }), r = { at: now };
  assert.equal(B.verdict(s(0), r, now, g), 'win'); assert.equal(B.verdict(s(0, 29), r, now, g), null); assert.equal(B.verdict(s(-2), r, now, g), null); assert.equal(B.verdict(s(0), r, now, { ...g, z: 3 }), null); assert.equal(B.verdict(s(0), r, now, { ...g, second: 0.02, first: 0.02 }), null); assert.equal(B.verdict(s(0), r, now), null);
  assert.equal(B.verdict(s(0, 4), r, now, undefined, 600), 'rare'); assert.equal(B.verdict(s(0, 4), r, now, g, 600), null); assert.equal(B.verdict(s(0, 4), r, now, g, 5000), 'rare'); assert.equal(B.verdict(s(0, 12), r, now, g, 600), null);
});
test('다시 채점: 채택한 전략이 새 판에서 나쁘면 빠지고, 이미 나빴던 고정 후보는 건너뜀', () => {
  const S = B.load({ on: true }), f = { spot: 'steal', name: '가', set: { L_match: false }, when: { n: [3] }, est: 0.3, ch: 300, who: 80, first: 0.3, second: 0.3, z: 8 }, cfg = { lv5Start: {} };
  B.take(S, [f], now); cfg.ab = B.turn(S, cfg, [], now).ab; const r = S.runs.find(x => x.spot === 'steal'), rows = Array.from({ length: 40 }, (_, i) => row(r, 'p' + i % 20, 'B', '폴드', '올인', i % 2 ? 4 : -4)); cfg.ab = B.turn(S, cfg, rows, now + 1).ab; assert.equal(S.rules.length, 1);
  B.take(S, [], now + 2, [{ id: 'm1', est: 0.2, ch: 300, who: 80, first: 0.2, second: 0.2, z: 5 }]); assert.equal(S.rules.length, 1);
  B.take(S, [], now + 3, [{ id: 'm1', est: -0.1, ch: 300, who: 80, first: 0.1, second: -0.3, z: -2 }]); assert.equal(S.rules.length, 0); assert.equal(S.log.at(-1).how, 'stale'); assert.equal(B.undo(S, r.id, cfg, now + 4), null); assert.equal(B.news(S, now + 4)[0].tags[0], '뺌'); assert.equal(B.adopted(S).length, 1);
  const Q = B.load({ on: true, best: { open: [[{ FLEX1: 0.25 }, 3, -0.9], [{ FLEX1: 0.5 }, 0, 0]] } }); B.turn(Q, cfg, [], now); assert.ok(!Q.runs.some(x => x.spot === 'open'));
});
test('패 바꾸기: 조건 없이 찾아도 채택하면 그 자리 규칙으로만 들어가고, 넣고 뺀 패를 말로 보여 줌', () => {
  const S = B.load({ on: true }), set = { HANDS_OPEN: ['+JTs', '+A2s', '-JTo'] }, f = { spot: 'open', name: '패 바꾸기', set, when: {}, est: 0.3, ch: 300, who: 80, first: 0.3, second: 0.3, z: 8 }, cfg = { lv5Start: {} };
  B.take(S, [f], now); assert.equal(B.take(S, [f], now).length, 0); cfg.ab = B.turn(S, cfg, [], now).ab; const r = S.runs.find(x => x.spot === 'open'); assert.equal(r.opt, 'm1');
  const d = B.descOf(B.optOf('open', 'm1', S)); assert.match(d, /JTs·A2s는 늘 올인하고 JTo는 늘 접고/);
  const rows = Array.from({ length: 40 }, (_, i) => { const h = row(r, 'p' + i % 20, 'B', '폴드', '올인', i % 2 ? 4 : -3); return { ...h, o: [[h.o[0][0], 'BB', '폴드']], me: ['BTN', 'Jh Th', '올인'], dec: { ...h.dec, pos: 'BTN', sh: [] } }; }); const q = B.turn(S, cfg, rows, now + 1); assert.deepEqual(q.ab.rules, [{ spot: 'open', when: { n: [3, 4] }, set }]); assert.deepEqual(q.ab.base, {});
});
test('그만둔 전략은 조건을 바꿔 다시 찾아도 안 쓰고, 확 나쁘면 일찍 버림', () => {
  const S = B.load({ on: true }), set = { L_match: false }, f = (w, s = set) => ({ spot: 'steal', name: '가', set: s, when: w, est: 0.2, ch: 300, who: 80, first: 0.2, second: 0.2, z: 6 }), cfg = { lv5Start: {} };
  B.take(S, [f({ fx: 29 }), f({ fx: 9 })], now); cfg.ab = B.turn(S, cfg, [], now).ab; const r = S.runs.find(x => x.spot === 'steal'); assert.equal(B.stop(S, 'x', now), false); assert.equal(B.stop(S, r.id, now + 1), true);
  cfg.ab = B.turn(S, cfg, [], now + 2).ab; assert.notDeepEqual(cfg.ab.exps.find(e => e.spot === 'steal')?.set, set); assert.equal(B.take(S, [f({ n: [3] })], now + 3).length, 0); assert.equal(B.take(S, [f({ n: [3] }, { FLEX1: 0.3 })], now + 3).length, 1); assert.equal(S.log.at(-1).how, 'user'); assert.match(B.news(S, now + 3).find(x => x.id.startsWith('end')).title, /그만뒀어요/);
  const s = (m, n) => ({ n, who: 15, m, se: 0.5, a: m, b: m }); assert.equal(B.verdict(s(-2, 25), { at: now }, now), 'lose'); assert.equal(B.verdict(s(-2, 20), { at: now }, now), null); assert.equal(B.verdict(s(-1.2, 30), { at: now }, now), null);
});
test('둘만 남은 방: 찾아온 전략만 시험하고, 접었으면 덜 잃었을 판으로 채점', () => {
  const S = B.load({ on: true }), cfg = { lv5Start: {} }; cfg.ab = B.turn(S, cfg, [], now).ab; assert.ok(!cfg.ab.exps.some(e => e.spot === 'hu'));
  const m = B.take(S, [{ spot: 'hu', name: '덜 받기', set: { HU_BB_M: 0.1 }, when: {}, est: 0.27, ch: 100, who: 33, first: 0.28, second: 0.25, z: 4.5 }], now)[0]; assert.deepEqual(m.when, { n: [2] });
  cfg.ab = B.turn(S, cfg, [], now + 1).ab; const e = cfg.ab.exps.find(e => e.spot === 'hu'); assert.deepEqual([e.set, e.when], [{ HU_BB_M: 0.1 }, { n: [2] }]); assert.ok(cfg.ab.exps.length <= 5);
  const h = { ms: now, net: -10, lu: ['가', -3, 0.4], me: ['BB', 'Kh 5d', '올인'], o: [['가', 'SB', '올인', '', 0]], dec: { pos: 'BB', action: '올인', sh: ['SB'], ab: [e.id, 'A', '올인', '폴드'] } };
  assert.equal(B.rival(h, 'hu'), '가'); assert.deepEqual(B.points([h], S.runs.find(r => r.spot === 'hu')).map(p => [p.who, p.v]), [['가', 6]]); assert.match(B.descOf(B.optOf('hu', m.id, S)), /접어요/); assert.equal(B.whenText({ f: [0, 0.5] }, 'hu'), '올인을 50% 아래 하는 상대');
});
test('표를 상황으로 고르는 전략도 하는 일을 말로 보여 줌', () => {
  const S = B.load({ on: true }), m = B.take(S, [{ spot: 'bb', name: '중수 표로', set: { BOOK_LV: '중수' }, when: { f: [0, 0.4] }, est: 0.2, ch: 200, who: 60, first: 0.2, second: 0.2, z: 5 }, { spot: 'steal', name: '제한', set: { CAP_ALL: true }, when: { n: [3] }, est: 0.2, ch: 200, who: 60, first: 0.2, second: 0.2, z: 5 }], now);
  assert.equal(m.length, 2); assert.match(B.descOf(B.optOf('bb', m[0].id, S)), /중수방 범위표에서 출발/); assert.match(B.descOf(B.optOf('steal', m[1].id, S)), /콜을 넓히지는 않아요/);
});
test('계산기 전략도 하는 일을 말로 보여 줌', () => {
  const S = B.load({ on: true }), m = B.take(S, [{ spot: 'sb', name: '계산', set: { CALC_UP: 0.1 }, when: { n: [3, 4] }, est: 0.2, ch: 200, who: 60, first: 0.2, second: 0.2, z: 5 }], now);
  assert.match(B.descOf(B.optOf('sb', m[0].id, S)), /계산한 이득이 0.1bb를 넘으면 올인/);
});
test('내 폭을 따라 바꾸는 사람 목록은 계산기 전략이 있을 때만 보냄', () => {
  const S = B.load({ on: true, adapt: ['가', '나'] }), cfg = { lv5Start: {} }; assert.equal(B.turn(S, cfg, [], now).ab.adapt, undefined);
  S.rules.push({ spot: 'sb', when: { n: [3] }, set: { CALC_UP: 0.1 } }); assert.deepEqual(B.abOf(S).adapt, ['가', '나']);
});
test('규칙 대신 계산이 정하는 시험은 설명이 나오고 목록도 함께 보냄', () => {
  const S = B.load({ on: true, adapt: ['가'] }), m = B.take(S, [{ spot: 'steal', name: '계산이 정하기', set: { CALC_ALL: 0.1 }, when: { n: [3, 4] }, est: 0.2, ch: 200, who: 60, first: 0.2, second: 0.2, z: 5 }], now);
  assert.match(B.descOf(B.optOf('steal', m[0].id, S)), /규칙 대신 계산이 정해요/); S.rules.push({ spot: 'steal', when: { n: [3] }, set: { CALC_ALL: 0.1 } }); assert.deepEqual(B.abOf(S).adapt, ['가']);
});
test('시험을 뒤로 미루면 더 큰 것이 먼저 돌고, 미룬 것은 다시 순서를 기다림', () => {
  const S = B.load({ on: true }), f = (set, est, ch) => ({ spot: 'open', name: 't', set, when: { n: [3, 4] }, est, ch, who: 90, per: 1, first: est, second: est, z: 9 }), cfg = { nash2: true, lv5Start: {} };
  B.take(S, [f({ FLEX1: 0.3 }, 0.3, 100)], now); cfg.ab = B.turn(S, cfg, [], now).ab; const r = S.runs.find(x => x.spot === 'open'); assert.equal(B.later(S, r.id, cfg, now), false);
  B.take(S, [f({ CALC_ALL: 0.05 }, 0.2, 400)], now); assert.equal(B.later(S, r.id, cfg, now), true); B.turn(S, cfg, [], now);
  const q = S.runs.find(x => x.spot === 'open'); assert.notEqual(q.opt, r.opt); assert.equal(S.log.length, 0); B.stop(S, q.id, now + 1); B.turn(S, cfg, [], now + 1); assert.equal(S.runs.find(x => x.spot === 'open').opt, r.opt);
});
test('스몰 넓히기는 찾아낸 것이든 고정 목록이든 시험으로 안 뽑고, 좁히는 것은 뽑음', () => {
  const S = B.load({ on: true }), f = (set, est) => ({ spot: 'sb', name: 'x', set, when: { n: [3, 4] }, est, ch: 200, who: 60, first: est, second: est, z: 5 }); B.take(S, [f({ CALC_UP: 0.1 }, 0.9), f({ OPT_S: true, OPT_S_M: 0.2 }, 0.8)], now);
  S.runs.push({ id: 'sb-1', spot: 'sb', opt: S.made[0].id, cur: 'p0', at: now, key: '{}' }); assert.equal(B.stop(S, 'sb-1', now), true); assert.equal(B.nextOpt(S, 'sb', { lv5Start: {} }, now), null);
  B.take(S, [f({ START_SB: 1 }, 0.3)], now); assert.deepEqual(B.nextOpt(S, 'sb', { lv5Start: {} }, now)[2], { START_SB: 1 });
});
test('두 명 이상 올인한 자리도 따로 시험하고, 먼저 올인한 사람으로 편을 나눔', () => {
  const S = B.load({ on: true }), cfg = { nash2: true, lv5Start: {} }, m = B.take(S, [{ spot: 'multi', name: '이득표로 받기', set: { MULTI_FIT: 0.2 }, when: { n: [3, 4] }, est: 0.4, ch: 500, who: 80, first: 0.45, second: 0.35, z: 9 }], now); assert.equal(m.length, 1);
  cfg.ab = B.turn(S, cfg, [], now).ab; const r = S.runs.find(x => x.spot === 'multi'), h = { o: [['나', 'SB', '올인'], ['가', 'CO', '올인']], dec: { sh: ['CO', 'SB'] } }; assert.equal(cfg.ab.exps.length, 4); assert.equal(B.rival(h, 'multi'), '가'); assert.match(B.descOf(B.optOf('multi', m[0].id, S)), /이득표.*0.2bb.*10%/);
  const rows = Array.from({ length: 40 }, (_, i) => ({ ms: now + i, me: ['BB', 'K9s', '올인'], net: 1 + i % 3, lu: [0, 0], o: [['p' + i % 15, 'CO', '올인'], ['q', 'SB', '올인']], dec: { pos: 'BB', sh: ['CO', 'SB'], action: '올인', ab: [r.id, 'B', '폴드', '올인'] } }));
  const q = B.turn(S, cfg, rows, now + 9); assert.deepEqual(q.ab.rules, [{ spot: 'multi', when: { n: [3, 4] }, set: { MULTI_FIT: 0.2 } }]); assert.equal(B.view(S).spots.find(x => x.spot === 'multi').use.length, 2);
});
test('잭팟 몫: 보드가 깔린 판의 이어지는 같은 무늬에만, 노리는 중일 때만 시험 점수에 더함', () => {
  const R = '23456789TJQKA', C = (n, k) => { let v = 1; for (let i = 0; i < k; i++) v = v * (n - i) / (i + 1); return Math.round(v); }, W = Array.from({ length: 10 }, (_, i) => [0, 1, 2, 3, 4].map(k => (i + 3 - k + 13) % 13));
  const slow = (a, b) => { const rest = [...Array(13).keys()].filter(r => r !== a && r !== b), need = W.filter(w => w.includes(a) && w.includes(b)).map(w => w.filter(r => r !== a && r !== b)); let c = 0; for (let m = 0; m < 2048; m++) { const T = rest.filter((_, i) => m >> i & 1); if (T.length >= 3 && T.length <= 5 && need.some(n => n.every(r => T.includes(r)))) c += C(39, 5 - T.length); } return c / C(52 - 2, 5); };   // 내 무늬 11장이 깔리는 경우를 하나씩 셈
  for (let a = 0; a < 13; a++) for (let b = 0; b < a; b++) assert.ok(Math.abs(B.sfProb(a, b) - slow(a, b)) < 1e-12, R[a] + R[b]);
  const h = (cards, o = {}) => ({ ms: now, lv: '초보', net: -10, lu: ['가', -4, 0.4], me: ['BB', cards, '올인'], o: [['가', 'BTN', '올인']], dec: { pos: 'BB', sh: ['BTN'], action: '올인', ab: ['steal-1', 'B', '폴드', '올인'] }, ...o }), J = (...a) => +B.jackpotOf(h(...a)).toFixed(2), run = { id: 'steal-1', spot: 'steal' };
  assert.deepEqual([J('Jh Th'), J('Th Jh'), J('Qh Th'), J('Ah Kh'), J('5s As'), J('Jh Tc'), J('Th Tc'), J('Kh 2h'), J('')], [0.73, 0.73, 0.55, 0.19, 0.19, 0, 0, 0, 0]);
  assert.deepEqual([J('Jh Th', { lv: '중수1' }), J('Jh Th', { lv: '마스터' }), J('Jh Th', { lu: null }), J('Jh Th', { lu: null, o: [['가', 'BTN', '폴드']] }), J('Jh Th', { me: ['BB', 'Jh Th', '폴드'] })], [0.59, 0, 0.73, 0, 0]);
  const v = (x, jp) => +B.points([x], run, jp)[0].v.toFixed(2), a = h('Jh Th', { dec: { ...h('').dec, ab: ['steal-1', 'A', '올인', '폴드'] } });
  assert.deepEqual([v(h('Jh Th')), v(h('Jh Th'), true), v(a), v(a, true), v(h('Kh 2h'), true)], [-5, -4.27, 5, 4.27, -5]);
  const S = jackpot => { const s = B.load({ on: true, runs: [{ ...run, opt: 's2', cur: 's0', at: now }] }); B.turn(s, { jackpot }, [h('Jh Th')], now); return [s.res['steal-1'].m, B.view(s).jp]; }; assert.deepEqual([S(true), S(false), S(undefined)], [[-4.269, true], [-5, false], [-5, false]]); assert.equal(B.view(B.load()).jp, false);   // 화면은 마지막 채점에 쓴 값을 따름
  const t = jp => B.tally([h('Jh Th')], [run], jp)['steal-1'].last[0].jp; assert.deepEqual([t(true), t(false)], [0.73, 0]);
  const E = Array.from({ length: 320 }, (_, i) => h('Jh Th', { o: [['p' + i % 40, 'BTN', '올인']], dec: { pos: 'BB', sh: ['BTN'], action: '올인', d: -5 } })); assert.match(B.health({ now, rows: E, playing: false, S: B.load() }).find(x => x.k === 'model').text, /예측 −5.00bb · 실제 −5.00bb/);   // 스스로 점검은 잭팟 없이 그대로
});
