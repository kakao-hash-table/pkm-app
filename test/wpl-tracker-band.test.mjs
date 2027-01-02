// WPL 트래커 — 운 범위(띠)·채널별 선·운 점검·만난 방·내가 실제로 친 비율·로비 사람별 기대 (2026-12-30)
//   화면(panels/live.html)의 식은 따로 불러 쓸 수 없어 해당 줄만 떼어 내 돌린다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as LG from '../plugins/wpl-tracker/scripts/ledger.mjs';
import * as ST from '../plugins/wpl-tracker/scripts/settle.mjs';
const t0 = Date.parse('2026-01-05T10:00:00+09:00'), near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const h = (min, net, luck, o = {}) => ({ ms: t0 + min * 6e4, net, bb: 1e6, lv: '초보', lu: luck ? ['가', luck, .5] : null, me: ['BB', '', luck == null ? '폴드' : '올인'], o: [['가', 'SB', luck == null ? '폴드' : '올인']], ...o });
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i > 0 && j > i, `${from} 이 있어야 함`); return html.slice(i, j + to.length); };
const V = new Function('EQ', 'RM', 'openOpp', 'black', 'black1', 'KD', `${cut('const esc = s =>', '\n')}${cut('const won = n =>', '`; };')}\n${cut('const signed = n =>', '\n')}${cut('const bb = n =>', '\n')}${cut('const tone = n =>', '\n')}${cut('const qnorm =', '\n')}${cut('const LUCK_P =', '\n')}${cut('const eqView =', '\n  };')}\n${cut('const eqNum =', '\n')}${cut('const eqBand =', '</p>`; };')}\n${cut('const BIN_KO =', '\n')}${cut('const eqCheck =', '</details>`; };')}\n${cut('const mine = (l, x) =>', '</span>`; };')}\n${cut('const face = n =>', '\n')}${cut('const face1 = p =>', '</button>`; };')}\n${cut('const roomsHtml = n =>', '</p>`; };')}\nreturn { eqView, eqBand, eqCheck, mine, face1, roomsHtml, Z90, ZBIN, qnorm };`);
const EQ = { chk: null }, RM = { m: {} }, openOpp = new Set(), F = V(EQ, RM, openOpp, new Set(['나쁜']), new Set(), { m: { 등록봇: ['mine'] } }), text = s => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

test('한 판의 운이 흔들릴 수 있던 크기: 승률 e 로 폭 S 를 다투면 e(1−e)S²', () => {
  near(LG.luckVar({ lu: ['가', 2.5, .75] }), .75 * .25 * 100); near(LG.luckVar({ lu: ['가', -7.5, .75] }), .75 * .25 * 100);   // 10bb 를 건 승부: 이기면 운 +2.5, 지면 −7.5
  assert.deepEqual([LG.luckVar({ lu: undefined, lk: ['가', 3, .25, .1] }), LG.luckVar({ lu: null }), LG.luckVar({ lu: ['가', 0, .5] }), LG.luckVar({ lu: ['가', 4, 1] })], [9, 0, 0, 0]);
});
test('하루 선은 채널별로도 따로 낸다. 날을 이으면 분산도 이어 더한다', () => {
  const d = LG.dayLine([h(1, 5, 2), h(2, 3, null, { lv: '중수1', bb: 5e6 }), h(3, -10, -4), h(4, 9, 9, { lv: '헤즈업' })]), norm = P => P.map(p => p.map((x, i) => i === 1 ? (x - t0) / 6e4 : x));
  assert.deepEqual(norm(d.pts), [[1, 1, 5, 2, 5e6, 2e6, 4, 4e4], [2, 2, 8, 2, 2e7, 2e6, 4, 4e4], [3, 3, -2, -2, 1e7, -2e6, 20, 2e5]]);
  assert.deepEqual(Object.keys(d.by).sort(), ['중수1', '초보']); assert.deepEqual(norm(d.by.초보.pts), [[1, 1, 5, 2, 5e6, 2e6, 4, 4e4], [2, 3, -5, -2, -5e6, -2e6, 20, 2e5]]); assert.deepEqual(norm(d.by.중수1.pts), [[1, 2, 3, 0, 1.5e7, 0, 0, 0]]);
  const J = LG.joinLines([d.by.초보, LG.dayLine([h(1441, 1, 3)]).by.초보]); assert.deepEqual(J.pts.at(-1).filter((_, i) => i !== 1), [3, -4, 1, -4e6, 1e6, 29, 2.9e5]);
});
test('운 점검: 내가 올인해 한 사람과 붙은 승부를 승률 구간으로 나눠 기대 승과 실제 승을 센다', () => {
  const rows = [h(1, 9.5, 2.5, { lu: ['가', 2.5, .75] }), h(2, -10, -3, { lu: ['가', -3, .3] }), h(3, 0, .2, { lu: ['가', .2, .5] }), h(4, 9, 1, { lu: [['가', '나'], 1, .4] }), h(5, 9, 1, { lv: '헤즈업' }), h(6, -1, null), { ...h(7, 9, 1), me: ['BB', '', '폴드'] }];
  const c = LG.luckCheck(rows); assert.deepEqual(c, { 초보: [[1, .3, 0, -3, 21, .21], [0, 0, 0, 0, 0, 0], [1, .5, .5, .2, .04, .25], [1, .75, 1, 2.5, 18.75, .188]] });
  assert.deepEqual(LG.joinChecks([c, undefined, c]).초보[3], [2, 1.5, 2, 5, 37.5, .376]);
});
test('운 범위: 실력 선 둘레로 양쪽 합쳐 10% 인 폭. 끝이 벗어나면 밖', () => {
  near(F.Z90, 1.6448536, 1e-5); near(F.ZBIN, F.qnorm(1 - .1 / 8), 1e-12); near(F.qnorm(.975), 1.959964, 1e-5); near(F.qnorm(.001), -3.090232, 1e-5);
  const line = rows => LG.joinLines([LG.dayLine(rows)]), win90 = n => [...Array(n)].map((_, i) => h(i, 1, 1, { lu: ['가', 1, .9] }));   // 승률 90% 로 10bb 를 걸어 이긴 판: 운 +1, 분산 9
  const v = F.eqView(line(win90(30)), {}, [], 'bb', t0); near(v.hw, F.Z90 * Math.sqrt(270), 1e-6); assert.deepEqual([v.luck, v.out, v.P[0][4], v.P.length], [30, true, 0, 31]);   // 90% 를 서른 번 내리 이길 확률은 4%
  const u = F.eqView(line(win90(20)), {}, [], 'bb', t0); assert.deepEqual([u.luck, u.out], [20, false]);   // 스무 번은 12% 라 범위 안
  const w = F.eqView(line(win90(30)), {}, [], 'won', t0); near(w.hw, F.Z90 * Math.sqrt(270) * 1e6, 1); assert.equal(w.out, true);
  const more = F.eqView(line(win90(30)), { 초보: [30, 30, 30, 0] }, [{ name: '초보', hands: 60, bb: 31, luck: 31, rake: 0, unit: 1e6 }], 'bb', t0); near(more.hw, v.hw * Math.SQRT2, 1e-6); assert.equal(more.out, false);   // 장부 뒤에 친 판만큼 넓힘
  const old = F.eqView({ pts: [[10, t0, 5, 2, 5e6, 2e6]], dev: [1, 1e6], rk: [0, 0] }, {}, [], 'bb', t0); assert.deepEqual([old.hw, old.out], [null, false]);   // 분산 칸이 없는 옛 자료는 띠 없이
});
test('운 범위 글: 안팎을 아이콘과 글로 함께 말한다', () => {
  assert.equal(F.eqBand({ hw: null }, 'bb'), '');
  assert.match(text(F.eqBand({ hw: 910.4, luck: 185.6, out: false }, 'bb')), /^✓ 운 범위 안 운 \+186bb · 흔한 범위 ±910bb$/);
  const out = F.eqBand({ hw: 300, luck: -450, out: true }, 'bb'); assert.match(text(out), /^⚠ 운 범위 밖 운 −450bb · 흔한 범위 ±300bb를 벗어났어요\. 아래 운 점검에서/); assert.match(out, /role="status"/);
});
test('운 점검 표: 구간마다 기대·실제를 보이고, 크게 어긋난 구간만 표시한다. 범위 밖이면 펼쳐 둔다', () => {
  const K = { 초보: [[100, 28, 29, 0, 0, 20], [100, 43, 30, 0, 0, 24.5], [0, 0, 0, 0, 0, 0], [50, 40, 40, 0, 0, 8]], 프로: [[10, 3, 9, 0, 0, 2.1], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]] };
  assert.equal(F.eqCheck(null, 'all', { hw: 1 }), ''); assert.equal(F.eqCheck(K, 'all', { hw: null }), ''); assert.equal(F.eqCheck({ 초보: K.초보.map(() => [0, 0, 0, 0, 0, 0]) }, 'all', { hw: 1 }), '');
  const one = F.eqCheck(K, '초보', { hw: 1, out: false }), t = text(one); assert.doesNotMatch(one, /<details[^>]* open/); assert.match(t, /운 점검 어긋난 구간 1곳/);   // 35~50%: (30−43)/√24.5 = −2.6
  assert.match(t, /35% 밑 크게 불리 100 28\.0 29 흔한 범위 35~50% 조금 불리 100 43\.0 30 ⚠ 많이 짐/); assert.match(t, /모두 250 111\.0 99 ⚠ 많이 짐/);   // 모두: (99−111)/√52.5 = −1.66 — 한 번 보는 값이라 기준 1.645
  const all = F.eqCheck(K, 'all', { hw: 1, out: true }); assert.match(all, /<details[^>]* open/); assert.match(text(all), /35% 밑 크게 불리 110 31\.0 38 흔한 범위/);   // (38−31)/√22.1 = +1.49 — 구간 넷을 함께 보는 기준(2.24)에 못 미침
  EQ.chk = false; assert.doesNotMatch(F.eqCheck(K, 'all', { hw: 1, out: true }), /<details[^>]* open/); EQ.chk = null;
});
test('내가 그 사람에게 실제로 친 비율을 센다: 스몰에서 먼저 올인·스몰 올인에 빅 콜', () => {
  const x = (pos, sh, action, o) => ({ dec: { pos, sh, action }, o });
  assert.deepEqual(LG.mineVs([x('SB', [], '올인', [['가', 'BB']]), x('SB', undefined, '폴드', [['가', 'BB'], ['나', 'BTN']]), x('SB', ['BTN'], '올인', [['가', 'BB'], ['나', 'BTN']]), x('BB', ['SB'], '올인', [['가', 'SB']]), x('BB', ['SB'], '폴드', [['가', 'SB']]), x('BB', ['BTN', 'SB'], '올인', [['가', 'SB'], ['나', 'BTN']]), x('BB', ['BTN'], '올인', [['나', 'BTN']]), x('SB', [], '올인', [['다', 'BTN']]), { o: [['가', 'BB']] }]),
    { 가: { push: [1, 2], call: [1, 2] } });
});
test('내가 치는 폭: 큰 숫자는 실제 비율, 단계 폭은 방향으로만', () => {
  const t = x => text(F.mine('내 스몰 올인', x));
  assert.equal(t({ w: 50, nash: 66, why: '시작 폭', act: [21, 38] }), '내 스몰 올인 (실제) 55% 모든 채널 38번 중 21번 · 단계 폭 50% · 좁히는 쪽 · 시작 폭');
  assert.equal(t({ w: 71, nash: 66, why: '3번 이어서 접음', act: [3, 4] }), '내 스몰 올인 (실제) 4번 중 3번 단계 폭 71% · 넓히는 쪽 · 3번 이어서 접음');
  assert.equal(t({ w: 66, nash: 66, why: '방에 둘뿐이라 내시', act: [0, 0] }), '내 스몰 올인 (실제) 아직 없음 단계 폭 66% · 방에 둘뿐이라 내시'); assert.match(t({ w: null, nash: 66, why: '', act: null }), /세는 중 단계 폭 모름/);
});
test('로비 사람 동그라미: 나에게 주는 기대를 부호·색·읽히는 이름으로', () => {
  const a = F.face1({ name: '상대123', ev: 3.25 }), b = F.face1({ name: '상대123', ev: -0.4 }), c = F.face1({ name: '상대123', evp: true }), d = F.face1({ name: '나쁜', bb: 9 });
  assert.match(a, /<i class="num up" aria-hidden="true">\+3\.3<\/i>/); assert.match(a, /aria-label="상대123 정보, 나에게 주는 기대 \+3\.3"/); assert.match(b, /<i class="num down" aria-hidden="true">−0\.4<\/i>/);
  assert.match(c, /<i aria-hidden="true">…<\/i>/); assert.match(d, /class="av bad"[^>]*aria-label="나쁜 정보"><i aria-hidden="true">나쁜<\/i>/); assert.match(text(d), /블랙리스트$/);
  const e = F.face1({ name: '등록봇', ev: 1 }); assert.match(e, /aria-label="등록봇 정보, 봇, 나에게 주는 기대 \+1\.0"/); assert.match(e, /<small class="bt">봇<\/small>/); assert.doesNotMatch(a, /class="bt"/);
});
test('로비 사람별 기대가 게임에서 화면까지 그대로 닿는다: 로비 방은 명단에 붙은 값, 내가 앉은 방은 그 방 기대를 나눈 값', () => {
  const js = fs.readFileSync(new URL('../plugins/wpl-tracker/scripts/wpl.mjs', import.meta.url), 'utf8'), i = js.indexOf('function lobbyView(s) {'), j = js.indexOf('\n}\n', i); assert.ok(i > 0 && j > i);
  const lobbyView = new Function('typeBadge', `${js.slice(i, j + 2)}\nreturn lobbyView;`)(() => null), P = (name, seat, o = {}) => ({ name, seat, hands: 40, ...o });
  const V = lobbyView({ tables: [{ name: 'AoF 초보 [2] · 본계', opps: [{ name: '갑' }, { name: '을' }, { name: '병' }], ev: { ev: 2.1, vs: { 갑: { ev: 1.26 }, 을: { ev: -0.44 } } } }], lobbies: [{ host: 'h', channel: 'AoF 초보', groups: [], tables: [
    { name: 'AoF 초보 [1]', players: 3, max: 4, people: [P('가', 0, { ev: 3.2 }), P('나', 1, { ev: -0.7 }), P('다', 3, { ev: 0 })] },
    { name: 'AoF 초보 [2]', players: 4, max: 4, people: [P('갑', 0, { ev: 9 }), P('을', 1), P('병', 2, { ev: 0.5 }), P('나자신', 3)] },
    { name: 'AoF 초보 [3]', players: 4, max: 4, people: [P('라', 0, { evp: true }), P('마', 1, { ev: 1.04 }), P('바', 2), P('사', 3, { ev: null, evp: true })] },
  ] }] }), row = no => V.tables.find(r => r.name === `초보 [${no}]`).people, pick = L => L.map(p => [p.name, p.ev ?? null, !!p.evp]);
  assert.deepEqual(pick(row(1)), [['가', 3.2, false], ['나', -0.7, false], ['다', 0, false]], '0 도 값이다(없음과 다름)');
  assert.deepEqual(pick(row(2)), [['갑', 1.3, false], ['을', -0.4, false], ['병', 0.5, false]], '내 방: 방 기대를 나눈 값이 먼저, 없으면 로비 명단 값');
  assert.deepEqual(pick(row(3)), [['라', null, true], ['마', 1, false], ['바', null, false], ['사', null, true]], '계산 중은 evp, 아무것도 없으면 둘 다 없음');
  const W = lobbyView({ tables: [{ name: 'AoF 초보 [2] · 본계', opps: [{ name: '갑' }], ev: { pending: true } }], lobbies: [{ host: 'h', channel: 'AoF 초보', groups: [], tables: [{ name: 'AoF 초보 [2]', players: 2, max: 4, people: [P('갑', 0)] }] }] });
  assert.deepEqual(pick(W.tables[0].people), [['갑', null, true]], '내 방 기대가 계산 중이면 사람도 계산 중');
});
const bd = 'Ah Kd 7c 4s 2h', hand = o => ({ n: 3, lv: '초보', bb: 1e6, t: 'AoF 초보 [3]', ms: t0, bd, ...o });
test('그 판에서 상대마다 번 값: 접으면 블라인드, 혼자 올인하면 블라인드를 가져감, 승부는 패로 가림', () => {
  assert.deepEqual(ST.othersNet(hand({ me: ['BTN', '9c 8c', '폴드'], o: [['가', 'SB', '폴드'], ['나', 'BB', '블라인드']], net: 0 })), { 가: -.5, 나: .5 });
  assert.deepEqual(ST.othersNet(hand({ me: ['BB', '9c 8c', '폴드'], o: [['가', 'BTN', '폴드'], ['나', 'SB', '올인']], net: -1 })), { 가: -0, 나: 1 });   // 스몰은 레이크를 안 떼임
  assert.deepEqual(ST.othersNet(hand({ me: ['BB', '9c 8c', '폴드'], o: [['가', 'BTN', '올인'], ['나', 'SB', '폴드']], net: -1 })), { 가: 1.25, 나: -.5 });   // 버튼·컷오프는 건 돈 10bb 의 레이크(초보 2.5%)를 떼임
  assert.deepEqual(ST.othersNet(hand({ lv: '프로', me: ['BB', '9c 8c', '폴드'], o: [['가', 'BTN', '올인'], ['나', 'SB', '폴드']], net: -1 })), { 가: 1.29, 나: -.5 });
  const sd = ST.othersNet(hand({ me: ['BB', 'Qs Qd', '올인'], o: [['가', 'BTN', '폴드'], ['나', 'SB', '올인', 'As Jd']], net: -10 })); assert.deepEqual(sd, { 가: -0, 나: +(20 * .975 - 10).toFixed(4) });   // 에이스 한 쌍이 이김. 레이크는 건 돈 20 에만
  assert.equal(ST.othersNet(hand({ me: ['BB', 'Qs Qd', '올인'], o: [['가', 'BTN', '폴드'], ['나', 'SB', '올인', '']], net: -10 })).나, null);   // 패가 안 보임
  assert.equal(ST.othersNet(hand({ me: ['BB', 'Qs Qd', '올인'], o: [['가', 'BTN', '폴드'], ['나', 'SB', '올인', 'As Jd']], net: -4 })).나, null);   // 내 손익이 10bb 승부와 다름(짧은 칩)
  assert.equal(ST.othersNet(hand({ me: ['BB', '', '폴드'], o: [['가', '', '폴드'], ['나', 'SB', '올인']], net: -1 })), null);   // 자리를 모르는 사람이 있음
});
test('만난 방: 상대마다 방별로 같이 친 판·나와 주고받은 값·그 사람이 번 값', () => {
  const R = LG.metRooms([hand({ me: ['BB', 'Qs Qd', '올인'], o: [['가', 'BTN', '폴드', '', 0], ['나', 'SB', '올인', 'As Jd', -10]], net: -10 }), hand({ ms: t0 + 6e4, me: ['BTN', '9c 8c', '폴드'], o: [['가', 'SB', '폴드', '', 0], ['나', 'BB', '블라인드', '', 0]], net: 0 }),
    hand({ ms: t0 + 12e4, t: 'AoF 초보 [7]', me: ['BB', 'Qs Qd', '올인'], o: [['가', 'BTN', '폴드', '', 0], ['나', 'SB', '올인', '', 9.5]], net: 9.5 })]);
  assert.deepEqual(R.나.map(r => [r.t, r.hands, r.vs, r.own, r.ownN]), [['AoF 초보 [7]', 1, 9.5, 0, 0], ['AoF 초보 [3]', 2, -10, 10, 2]]); assert.deepEqual(R.가.map(r => [r.t, r.hands, r.vs, r.own, r.ownN]), [['AoF 초보 [7]', 1, 0, 0, 1], ['AoF 초보 [3]', 2, 0, -.5, 2]]);
  const two = [hand({ a: '계정1', me: ['BTN', '', '폴드'], o: [['가', 'SB', '폴드', '', 0], ['나', 'BB', '블라인드', '', 0]], net: 0 }), hand({ a: '계정2', t: 'AoF 초보 [9]', me: ['BTN', '', '폴드'], o: [['가', 'SB', '폴드', '', 0], ['나', 'BB', '블라인드', '', 0]], net: 0 })];
  assert.deepEqual([LG.metRooms(two).가.length, LG.metRooms(two, { hero: '계정2' }).가.map(r => r.t)], [2, ['AoF 초보 [9]']]);   // 계정을 고르면 그 계정으로 친 판만
  const split = [hand({ me: ['BTN', '', '폴드'], o: [['가', 'SB', '폴드', '', 3], ['나', 'BB', '블라인드', '', 0]], vs: { 가: 2.5 }, net: 0 })];
  assert.equal(LG.metRooms(split).가[0].vs, 2.5);   // 상대 목록의 '결과'와 같은 칸(vs)을 먼저 씀
});
test('만난 방 표: 방마다 한 줄, 같은 채널이면 합계 줄, 못 센 판은 밝힌다', () => {
  assert.equal(F.roomsHtml('없음'), ''); openOpp.add('없음'); assert.match(F.roomsHtml('없음'), /role="status">만난 방을 불러오는 중/); RM.m.빈 = []; assert.equal(F.roomsHtml('빈'), '');
  RM.m.나 = [['초보 [7]', 1, 9.5, 0, 0, t0], ['초보 [3]', 120, -10, 42.25, 118, t0]]; const t = text(F.roomsHtml('나'));
  assert.match(t, /^오늘 만난 방 2곳 · 내가 앉아 있던 판만 방 같이 친 판 이 사람과 내 손익 이 사람이 번 값 초보 \[3\] 120 −10bb \+42\.3bb 초보 \[7\] 1 \+9\.5bb 0bb 2곳 모두 121 −0\.5bb \+42\.3bb/); assert.match(t, /3판은 패가 안 보여 뺐어요$/);
  RM.m.다 = [['초보 [7]', 5, 1, 2, 5, t0], ['프로 [1]', 5, 1, 2, 5, t0]]; assert.doesNotMatch(text(F.roomsHtml('다')), /곳 모두/);   // 채널이 섞이면 bb 를 더하지 않음
});
