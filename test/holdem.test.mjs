// AI 홀덤 — 핸드 평가기, 팟 나누기(사이드팟·올인·남는 칩·콜 받지 못한 벳), 베팅 규칙, 전략 표 검사, 긴 시뮬레이션
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require('../web/js/pkm-plugin.js');
const H = require('../web/js/pkm-holdem.js');

const dir = new URL('../plugins/ai-holdem/', import.meta.url).pathname;
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const files = () => walk(dir).map(f => ({ path: path.relative(dir, f), size: fs.statSync(f).size, text: fs.readFileSync(f, 'utf8') }));
const strategy = () => JSON.parse(fs.readFileSync(path.join(dir, 'tables/전략.json'), 'utf8'));
const S = H.compileStrategy(strategy());
const ev = s => H.evalHand(H.cards(s));
const name = s => H.handName(ev(s));

/* ---------------- 핸드 평가기 ---------------- */
test('5장 전부(2,598,960가지)의 족보 개수가 맞다', () => {
  const n = new Array(9).fill(0), c = new Array(5);
  for (let a = 0; a < 48; a++) for (let b = a + 1; b < 49; b++) for (let d = b + 1; d < 50; d++) for (let e = d + 1; e < 51; e++) for (let f = e + 1; f < 52; f++){
    c[0] = a; c[1] = b; c[2] = d; c[3] = e; c[4] = f; n[H.catOf(H.evalHand(c, 5))]++;
  }
  assert.deepEqual(n, [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
});

test('족보 이름과 순서', () => {
  assert.equal(name('As Ks Qs Js Ts 2d 3c'), '스트레이트 플러시');
  assert.equal(name('5h 4h 3h 2h Ah Kd Kc'), '스트레이트 플러시');                 // 휠 스트레이트 플러시
  assert.equal(name('9c 9d 9h 9s Ac 2d 3h'), '포카드');
  assert.equal(name('Ac Ad Ah Kc Kd Ks 2h'), '풀하우스');                        // 트리플 둘 → 높은 트리플 + 낮은 트리플 두 장
  assert.equal(name('2h 7h 9h Jh Kh Ah 3c'), '플러시');
  assert.equal(name('Ac 2d 3h 4s 5c Kd Kh'), '스트레이트');                      // 휠
  assert.equal(name('7c 7d 7h Ac Kd 2s 3h'), '트리플');
  assert.equal(name('Ac Ad Kc Kd Qc Qd 2h'), '투페어');
  assert.equal(name('Ac Ad 9c 7d 5h 3s 2c'), '원페어');
  assert.equal(name('Ac Jd 9c 7d 5h 3s 2c'), '하이카드');
  const order = ['As Ks Qs Js Ts', '9c 9d 9h 9s Ac', 'Ac Ad Ah Kc Kd', '2h 7h 9h Jh Kh', 'Tc 9d 8h 7s 6c', '7c 7d 7h Ac Kd', 'Ac Ad Kc Kd Qc', 'Ac Ad 9c 7d 5h', 'Ac Jd 9c 7d 5h'];
  for (let i = 1; i < order.length; i++) assert.ok(ev(order[i - 1]) > ev(order[i]), `${order[i - 1]} > ${order[i]}`);
});

test('키커와 같은 족보 안의 비교', () => {
  assert.ok(ev('6c 5d 4h 3s 2c') > ev('Ac 2d 3h 4s 5c'), '6 하이 스트레이트 > 휠');
  assert.ok(ev('Ac Ad Kc Kd Qc Qd 2h') > ev('Ac Ad Kc Kd Jc 9d 2h'), '투페어 셋이면 높은 둘 + 남은 가장 높은 키커(Q)');
  assert.equal(ev('Ac Ad Kc Kd Qc Qd 2h'), ev('Ah As Kh Ks Qh 3c 2d'), '같은 투페어·같은 키커는 비긴다');
  assert.ok(ev('Ac Ad Kh 9c 7d') > ev('Ah As Qh Jc Td'), '원페어 키커 K > Q');
  assert.ok(ev('9c 9d 9h 9s Ac') > ev('9c 9d 9h 9s Kc'), '포카드 키커');
  assert.ok(ev('Ah Kh 9h 7h 3h 2h') > ev('Ah Kh 9h 7h 2h 4c'), '여섯 장 플러시는 높은 다섯 장');
  assert.ok(ev('Kc Kd Kh 2c 2d') > ev('Qc Qd Qh Ac Ad'), '풀하우스는 트리플이 먼저');
  assert.equal(ev('2c 3d As Ks Qs Js Ts'), ev('4h 5h As Ks Qs Js Ts'), '보드가 로열이면 모두 같다');
});

test('7장 평가는 21가지 5장 조합 중 가장 센 것과 같다(무작위 2만 판)', () => {
  const rng = H.rngOf(42), combos = [];
  for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++) combos.push([a, b]);   // 뺄 두 장
  for (let k = 0; k < 20000; k++){
    const deck = Array.from({ length: 52 }, (_, i) => i);
    for (let i = 0; i < 7; i++){ const j = i + Math.floor(rng() * (52 - i)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    const seven = deck.slice(0, 7);
    const best = Math.max(...combos.map(([a, b]) => H.evalHand(seven.filter((_, i) => i !== a && i !== b), 5)));
    assert.equal(H.evalHand(seven), best, seven.map(H.cardStr).join(' '));
  }
});

/* ---------------- 팟 나누기 ---------------- */
const ps = rows => rows.map(([total, folded], seat) => ({ seat, total, folded: !!folded }));
test('사이드팟 — 짧은 올인은 메인팟까지만, 나머지는 사이드팟', () => {
  assert.deepEqual(H.pots(ps([[50], [100], [100]])).map(p => [p.amount, p.eligible]), [[150, [0, 1, 2]], [100, [1, 2]]]);
  assert.deepEqual(H.pots(ps([[30], [80], [200], [200]])).map(p => [p.amount, p.eligible]), [[120, [0, 1, 2, 3]], [150, [1, 2, 3]], [240, [2, 3]]]);
});
test('접은 사람의 칩은 팟에 들어가지만 받을 수 없다', () => {
  assert.deepEqual(H.pots(ps([[100, true], [60], [200]])).map(p => [p.amount, p.eligible]), [[180, [1, 2]], [180, [2]]]);
});
test('콜 받지 못한 벳은 그 사람에게만 걸린 층이 된다', () => {
  assert.deepEqual(H.pots(ps([[300], [100]])).map(p => [p.amount, p.eligible]), [[200, [0, 1]], [200, [0]]]);
});

/* ---------------- 판 하나를 정해진 카드로 ---------------- */
const table = (types = ['regular', 'regular', 'regular']) => H.createTable({ strategy: S, seats: types.length, types, seed: 1 });
const sum = h => h.ps.reduce((n, p) => n + p.chips, 0);
// a: [['call'] ...] 차례대로. 좌석 순서는 엔진이 정한다(누가 둘 차례인지 h.cur)
function play(t, acts){ for (const a of acts){ assert.ok(!t.hand.done, `끝난 판에 ${JSON.stringify(a)}`); H.act(t, a); } }

test('짧은 스택 올인: 메인팟은 짧은 스택이, 사이드팟은 둘째로 센 사람이 가져간다', () => {
  const t = table();
  // 버튼 0 · SB 1 · BB 2. 0은 30bb 올인, 1과 2는 100bb로 끝까지
  const h = H.startHand(t, { button: 0, stacks: [3000, 10000, 10000], holes: [H.cards('Ah Ad'), H.cards('Kh Kd'), H.cards('Qh Qd')], board: H.cards('2c 7s 9d Jc 3h') });
  assert.equal(h.cur, 0);
  play(t, [{ type: 'raise', to: 3000 }, { type: 'raise', to: 10000 }, { type: 'call' }]);
  assert.ok(h.done);
  assert.equal(sum(h), 23000, '칩 총량');
  assert.deepEqual(h.result.pots.map(p => [p.amount, p.winners]), [[9000, [0]], [14000, [1]]]);
  assert.deepEqual(h.result.net, [6000, 4000, -10000]);
  assert.equal(h.board.length, 5, '모두 올인이면 보드를 끝까지 깐다');
});

test('나눠 떨어지지 않는 팟은 버튼 왼쪽 사람부터 한 칩씩', () => {
  const t = table(['regular', 'regular', 'regular', 'regular']);
  // 버튼 0 · SB 1 · BB 2 · 3. 3이 3bb, 0·2가 콜, SB는 접는다(0.5bb가 팟에 남음) → 9.5bb를 셋이 비겨 나누면 2칩이 남는다
  const h = H.startHand(t, { button: 0, holes: [H.cards('2c 3d'), H.cards('8c 9d'), H.cards('4c 5d'), H.cards('6c 7d')], board: H.cards('As Ks Qs Js Ts') });
  assert.equal(h.cur, 3);
  play(t, [{ type: 'raise', to: 300 }, { type: 'call' }, { type: 'fold' }, { type: 'call' }, ...Array(9).fill({ type: 'check' })]);
  assert.ok(h.done && h.result.showdown);
  assert.deepEqual(h.result.pots.map(p => [p.amount, p.winners]), [[950, [2, 3, 0]]], '버튼 왼쪽(접은 SB 다음 BB)부터');
  assert.deepEqual(h.result.won, [316, 0, 317, 317]);
  assert.equal(sum(h), 40000);
});

test('모두 접으면 쇼다운 없이 마지막 사람이 가져가고, 콜 받지 못한 벳도 돌아온다', () => {
  const t = table();
  const h = H.startHand(t, { button: 0, holes: [H.cards('Ah Ad'), H.cards('7c 2d'), H.cards('8c 3d')], board: H.cards('2c 7s 9d Jc 3h') });
  play(t, [{ type: 'raise', to: 250 }, { type: 'fold' }, { type: 'fold' }]);
  assert.ok(h.done && !h.result.showdown);
  assert.deepEqual(h.result.net, [150, -50, -100]);
  assert.equal(h.board.length, 0);
});

test('다 채우지 못한 올인 레이즈는 이미 한 사람에게 다시 레이즈할 권리를 주지 않는다', () => {
  const t = table();
  // 0이 3bb로 열고, 1(SB)이 콜, 2(BB)가 4bb 올인(1bb만 더 올림 — 최소 레이즈 2bb에 못 미침)
  const h = H.startHand(t, { button: 0, stacks: [10000, 10000, 400], holes: [H.cards('Ah Ad'), H.cards('Kh Kd'), H.cards('Qh Qd')], board: H.cards('2c 7s 9d Jc 3h') });
  play(t, [{ type: 'raise', to: 300 }, { type: 'call' }, { type: 'raise', to: 400 }]);
  assert.equal(h.cur, 0);
  const L = H.legal(h);
  assert.equal(L.toCall, 100);
  assert.equal(L.canRaise, false, '0은 콜이나 폴드만');
  H.act(t, { type: 'raise', to: 2000 });   // 레이즈를 보내도 콜로 고친다
  assert.equal(h.log[h.log.length - 1].type, 'call');
});

test('최소 레이즈는 앞 레이즈 크기만큼, 넘게 적으면 올인', () => {
  const t = table();
  const h = H.startHand(t, { button: 0, holes: [H.cards('Ah Ad'), H.cards('Kh Kd'), H.cards('Qh Qd')], board: H.cards('2c 7s 9d Jc 3h') });
  H.act(t, { type: 'raise', to: 300 });           // 2bb 올림
  assert.equal(H.legal(h).minTo, 500);
  H.act(t, { type: 'raise', to: 320 });           // 최소보다 작게 → 5bb로
  assert.equal(h.ps[1].bet, 500);
  H.act(t, { type: 'raise', to: 99999 });         // 가진 것보다 크게 → 올인
  assert.ok(h.ps[2].allin && h.ps[2].bet === 10000);
});

/* ---------------- 전략 표 ---------------- */
test('플러그인이 규격 검사를 통과하고, 홀덤 테이블과 전략 표를 넘긴다', () => {
  const r = P.validate(files());
  assert.deepEqual(r.errors, []);
  assert.equal(r.tables.length, 1);
  const g = r.tables[0];
  assert.deepEqual([g.blinds, g.stack, g.seats], [[0.5, 1], 100, 6]);
  assert.deepEqual(g.bots, ['regular', 'exploit', 'station', 'maniac', 'passive', 'regular']);
  assert.deepEqual(S.errors, []);
});

test('틀린 전략 표와 테이블 문서는 설치하지 않는다', () => {
  const js = strategy();
  js.types.station.preflop.open['*'] = 'AA, ZZ';
  js.postflop['flop|*|*|*|11|none'] = { x: 1 };
  js.postflop['*|*|*|*|5|33'] = { x: 1 };
  const errs = P.checkHoldemStrategy(js).join('\n');
  assert.match(errs, /읽지 못한 핸드 "ZZ"/);
  assert.match(errs, /버킷은 1~10/);
  assert.match(errs, /x는 벳을 받았을 때 행동이 아니에요/);
  const bad = files().map(f => f.path === 'tables/홀덤.md' ? { ...f, text: f.text.replace('패시브 피시', '고래').replace('0.5/1', '1/0.5') } : f);
  const r = P.validate(bad);
  assert.ok(!r.ok);
  assert.ok(r.errors.some(e => /없는 유형 "고래"/.test(e)) && r.errors.some(e => /blinds/.test(e)), r.errors.join('\n'));
});

test('포스트플랍 표는 가장 구체적인 줄을 고른다(드로우 줄 포함)', () => {
  const js = { types: { regular: { name: '레귤러' } }, postflop: {
    '*|*|*|*|*|none': { x: 1 }, 'flop|*|*|*|7-8|none': { b66: 1 }, 'flop|IP|*|*|7|none': { b100: 1 }, '*|*|*|*|1-6d|none': { b33: 1 } } };
  const T = H.compileStrategy(js);
  assert.deepEqual(T.post('flop|IP|mid|srp|7|none'), { b100: 1 });
  assert.deepEqual(T.post('flop|OOP|mid|srp|7|none'), { b66: 1 });
  assert.deepEqual(T.post('turn|OOP|mid|srp|7|none'), { x: 1 });
  assert.deepEqual(T.post('turn|OOP|mid|srp|4d|none'), { b33: 1 });
  assert.deepEqual(T.post('turn|OOP|mid|srp|4|none'), { x: 1 });
});

test('유형 추정 — 지표로 나누고, 핸드가 적으면 확신이 낮다', () => {
  const st = o => ({ hands: 500, vpip: 0.2, pfr: 0.16, af: 2.5, wtsd: 0.27, fcb: 0.5, f3b: 0.55, ...o });
  assert.equal(H.classify(st({ vpip: 0.5, pfr: 0.4, af: 5 }), S).cls, 'maniac');
  assert.equal(H.classify(st({ vpip: 0.48, pfr: 0.05, af: 0.6, fcb: 0.3 }), S).cls, 'station');
  assert.equal(H.classify(st({ vpip: 0.32, pfr: 0.03, af: 0.6, fcb: 0.55, wtsd: 0.3 }), S).cls, 'passive');
  assert.equal(H.classify(st({}), S).cls, 'regular');
  assert.ok(H.classify(st({ hands: 6 }), S).conf < 0.1 && H.classify(st({ hands: 2000 }), S).conf > 0.95);
});

test('에쿼티 — AA는 무작위 한 손 상대로 85% 안팎, 플러시 드로우를 알아본다', () => {
  const e = H.equity(H.cards('Ah As'), [], [1], 4000, H.rngOf(3));
  assert.ok(e > 0.82 && e < 0.88, String(e));
  assert.equal(H.drawOf(H.cards('Ah 5h'), H.cards('Kh 9h 2c')), '플러시 드로우');
  assert.equal(H.drawOf(H.cards('9c 8d'), H.cards('7h 6s 2c')), '스트레이트 드로우');
  assert.equal(H.drawOf(H.cards('Ac Kd'), H.cards('7h 6s 2c')), null);
});

/* ---------------- 긴 시뮬레이션 ---------------- */
test('봇 여섯이 3천 핸드 — 오류 없이 칩 총량을 지키고, 판단 근거를 남긴다', () => {
  const t = H.createTable({ strategy: S, types: ['regular', 'exploit', 'station', 'maniac', 'passive', 'regular'], seed: 11 });
  let reasons = 0, acts = 0;
  H.runHands(t, 3000, h => { for (const e of h.log) if (e.seat >= 0 && !['sb', 'bb', 'deal', 'end'].includes(e.type)){ acts++; if (/→/.test(e.reason || '')) reasons++; } });
  assert.equal(t.hud.reduce((n, s) => n + s.net, 0), 0, '모두의 손익 합은 0');
  assert.ok(Math.abs(t.flow.flat().reduce((n, x) => n + x, 0)) < 1e-6, '흐름 행렬도 합이 0');
  assert.equal(reasons, acts, '봇의 행동마다 "근거 → 행동" 한 줄');
  assert.ok(t.hud.every(s => s.hands === 3000));
});

/* ---------------- 화면: 말풍선 ---------------- */
test('말풍선 — 이번 스트리트에 자리마다 마지막 근거, 방금 둔 자리, 카드가 깔리면 새로', () => {
  const { says } = require('../web/js/pkm-holdem-ui.js').PKMHoldemUI;
  const t = H.createTable({ strategy: S, types: ['regular', 'exploit', 'station', 'maniac', 'passive', 'regular'], seed: 5 });
  let checked = 0;
  for (let n = 0; n < 200; n++){
    const h = H.startHand(t);
    while (!h.done){
      H.step(t);
      const e = h.log[h.log.length - 1], sy = says(h.log, h.street);
      if (e.seat >= 0 && e.street === h.street){ assert.equal(sy.latest, e.seat); assert.equal(sy.by[e.seat], e.reason); checked++; }
      else assert.equal(sy.latest, -1, '카드가 깔리거나 끝나면 방금 둔 자리는 없다');
      for (const [s, r] of Object.entries(sy.by)){
        const mine = h.log.filter(x => x.seat === +s && x.street === h.street && !['sb', 'bb'].includes(x.type));
        assert.equal(r, mine[mine.length - 1].reason, '자리마다 이번 스트리트의 마지막 근거');
      }
    }
  }
  assert.ok(checked > 500);
  // 블라인드와 이유 없는 내 선택은 말풍선이 없다
  const log = [{ street: 0, seat: 1, type: 'sb', reason: '' }, { street: 0, seat: 2, type: 'bb', reason: '' }, { street: 0, seat: 3, type: 'raise', reason: 'UTG 오픈 → 오픈 2.5bb' }, { street: 0, seat: 0, type: 'call', reason: '' }];
  assert.deepEqual(says(log, 0), { by: { 3: 'UTG 오픈 → 오픈 2.5bb' }, latest: -1 });
});
