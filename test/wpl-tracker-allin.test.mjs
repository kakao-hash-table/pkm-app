// WPL 트래커 실시간 '최근 올인' — 모두 접은 판에 앞 승부의 보드·상대 패가 붙던 것 (2026-12-27). 화면에서 판을 가르는 식만 떼어 내 돌린다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i > 0 && j > i, `${from} 이 있어야 함`); return html.slice(i, j + to.length); };
const aiStep = new Function(`const suits = a => Array.isArray(a) ? a.join(' ') : a || '';\n${cut('const cardKey =', '\n')}${cut('const aiStep =', '\n  };')}\nreturn aiStep;`)();
const NOW = 1e12, B = ['2c', '5s', 'Qc', '4c', '9s'], A7 = ['Ah', '7h'], K4 = ['Kh', '4s'];
const seat = (idx, name, o = {}) => ({ idx, name, me: idx === 1, play: true, folded: false, allin: false, turn: false, cards: null, ...o });
const tb = (seats, o = {}) => [{ host: 'h', raw: 'AoF 초보 [1]', short: '초보 [1]', live: { hand: 1, dealer: 1, sb: 1, seats, ...o } }];
const me = cards => seat(1, '나', { allin: true, cards }), op = (o = {}) => seat(3, '상대', o);
const won = (cards, ms) => ({ table: '초보 [1]', ms, seats: [{ me: true, cards: cards.join(' ') }, { me: false, cards: 'Jc Ts' }] });

test('모두 접은 판은 올리지 않고, 결과를 못 받은 앞 승부의 보드·상대 패도 다음 판으로 넘어가지 않는다', () => {
  const mem = new Map();
  assert.deepEqual(aiStep(tb([me(A7), op({ allin: true, cards: ['Jc', 'Ts'] })], { board: B }), [], mem, NOW).on.map(x => x.board), [B]);
  for (const o of [{ turn: true }, { folded: true }]) { const r = aiStep(tb([me(K4), op(o)]), [], mem, NOW + 15000); assert.equal(r.on.length, 0); assert.deepEqual(r.wait.map(x => x.seats[0].cards), [A7]); }
  const r = aiStep(tb([me(K4), op({ allin: true })]), [], mem, NOW + 16000);
  assert.deepEqual([r.on[0].board, r.on[0].seats[1].cards], [null, null]); assert.deepEqual(r.wait.map(x => x.board), [B]);
});
test('같은 판 안에서는 잠깐 못 읽은 보드·상대 패를 이어서 보여 준다', () => {
  const mem = new Map(); aiStep(tb([me(K4), op({ allin: true, cards: ['Qh', 'Qs'] })], { board: B }), [], mem, NOW);
  const [x] = aiStep(tb([me(['4s', 'Kh']), op({ allin: true })]), [], mem, NOW + 1000).on; assert.deepEqual([x.board, x.seats[1].cards], [B, ['Qh', 'Qs']]);
});
test('결과 줄이 오면 진행 중 줄은 빠지고, 안 오면 90초까지만 기다린다', () => {
  const mem = new Map(), L = tb([me(K4), op({ allin: true })]), none = tb([seat(1, '나', { play: false }), op({ play: false })]); aiStep(L, [], mem, NOW);
  assert.match(aiStep(none, [], mem, NOW + 5000).wait[0].wait, /결과 확인 중/); assert.match(aiStep(none, [], mem, NOW + 30000).wait[0].wait, /결과 못 받음/);
  assert.equal(aiStep(none, [won(K4, NOW)], new Map(mem), NOW + 5000).wait.length, 0); assert.equal(aiStep(L, [won(K4, NOW)], new Map(mem), NOW + 5000).on.length, 0);
  assert.equal(aiStep(none, [], mem, NOW + 91000).wait.length, 0); assert.equal(mem.size, 0);
});
test('기다리는 줄의 손익은 그 판 결과일 때만 쓴다', () => {
  const mem = new Map(), idle = [seat(1, '나', { play: false }), op({ play: false })]; aiStep(tb([me(K4), op({ allin: true })], { last: { at: '1', bb: 3, cards: A7 } }), [], mem, NOW);
  assert.equal(aiStep(tb(idle, { last: { at: '2', bb: -0.5, cards: ['9d', '2s'] } }), [], mem, NOW + 9000).wait[0].net, null);
  assert.equal(aiStep(tb(idle, { last: { at: '2', bb: 9.5, cards: K4 } }), [], mem, NOW + 9000).wait[0].net, 9.5);
});
test('받은 사람 칩이 많아 올인 표시가 없어도 패가 보이면 승부로 본다', () => assert.equal(aiStep(tb([me(K4), op({ cards: ['Kd', 'Qc'] })]), [], new Map(), NOW).on.length, 1));
