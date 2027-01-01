// 봇 직접 등록 — 추정 위에 얹히고, 풀면 추정으로 돌아감
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { LABEL, setMine, withMine } from '../plugins/wpl-tracker/scripts/kinds.mjs';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8');
test('등록은 추정보다 먼저이고 근거는 남김', () => {
  const at = Date.UTC(2027, 0, 1, 13), m = withMine({ 가: ['human', '들쭉날쭉'], 나: [null, '모자라요'] }, { 가: at, 다: at });
  assert.deepEqual(m.가, ['mine', '직접 등록했어요 (1월 1일)', '들쭉날쭉']); assert.equal(m.나[0], null); assert.equal(m.다[0], 'mine');
});
test('두 번 등록해도 처음 날짜를 지키고, 풀면 사라짐', () => {
  const a = setMine({}, '가', true, 5); assert.deepEqual(setMine(a, '가', true, 9), { 가: 5 }); assert.deepEqual(setMine(a, '가', false), {}); assert.deepEqual(a, { 가: 5 }); assert.deepEqual(setMine(undefined, '나', true, 3), { 나: 3 });
});
test('화면: 이름표와 단추', () => { assert.ok(html.includes(`mine: '${LABEL.mine}'`)); assert.ok(html.includes('data-bot="${esc(n)}"')); assert.ok(html.includes("send(['bot', n,")); });
