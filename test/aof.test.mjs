import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, parseHand } from '../scripts/aof.mjs';

test('AOF 판단 — 플러그인 균형 표', () => {
  const decideN = o => decide({ vs: '균형', ...o });
  assert.equal(decideN({ pos: 'co', hand: 'A9s' }).action, '올인');
  assert.equal(decideN({ pos: 'co', hand: '72o' }).action, '폴드');
  assert.equal(decideN({ pos: 'bb', hand: 'A9s' }).action, '없음');
  assert.equal(decideN({ pos: 'sb', hand: 'A9s', shovers: ['btn'] }).action, '올인');
  assert.equal(decideN({ pos: 'sb', hand: 'K9s', shovers: 'btn' }).action, '폴드');
  assert.equal(decide({ pos: 'btn', hand: 'A9s', shovers: 'co', vs: '15' }).source, 'AOF 콜 › 15%만 하는 상대 / CO→BTN');
  const m = decideN({ pos: 'bb', hand: 'AA', shovers: '[co,btn]' });
  assert.equal(m.action, '올인'); assert.ok(m.equity > 50);
  assert.equal(decideN({ pos: 'bb', hand: '72o', shovers: 'co,btn' }).action, '폴드');
});

test('AOF 판단 — 입력 검사', () => {
  assert.deepEqual(parseHand('Ah9h').cls, 'A9s');
  assert.equal(parseHand('10As').cls, 'ATs');
  assert.throws(() => parseHand('A9'), /수딧이면/);
  assert.throws(() => decide({ pos: 'co', hand: 'A9s', shovers: 'btn' }), /뒤라서/);
  assert.throws(() => decide({ pos: 'utg', hand: 'A9s' }), /자리를 읽지/);
});

test('AOF 판단 — 기본 VPIP 28% 상대용(SB 54%)', () => {
  const N = o => decide({ vs: '균형', ...o });
  assert.equal(decide({ pos: 'co', hand: 'KTo' }).action, '폴드');     // 균형 표에선 올인
  assert.equal(N({ pos: 'co', hand: 'KTo' }).action, '올인');
  assert.equal(decide({ pos: 'sb', hand: 'Q7o' }).action, '올인');
  assert.equal(decide({ pos: 'sb', hand: '76o' }).action, '폴드');     // 균형 60%엔 있고 54%엔 없음
  assert.equal(N({ pos: 'sb', hand: '76o' }).action, '올인');
  assert.equal(decide({ pos: 'sb', hand: '54o' }).action, '폴드');
  assert.equal(decide({ pos: 'bb', hand: 'A4o', shovers: 'sb' }).action, '폴드');
  assert.equal(decide({ pos: 'btn', hand: 'A8o', shovers: 'co' }).action, '올인');
  assert.equal(decide({ pos: 'bb', hand: 'AA', shovers: 'co,btn' }).action, '올인');
  assert.throws(() => decide({ pos: 'co', hand: 'A9s', vs: '40' }), /28/);
});
