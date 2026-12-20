// WPL 트래커 — 방별 bb 옆 금액이 통째로 꺼지지 않는지 (2026-12-20: 방 이름이 '중수'로 적힌 날 오늘 요약 금액이 전부 사라졌음).
//   화면(panels/live.html)과 집계(scripts/wpl.mjs)에서 해당 식만 떼어 내 돌린다 — 둘 다 따로 불러 쓸 수 없는 파일이라.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL(`../plugins/wpl-tracker/${f}`, import.meta.url), 'utf8');
const line = (src, head) => { const l = src.split('\n').find(x => x.trim().startsWith(head)); assert.ok(l, `${head} 줄이 있어야 함`); return l.trim(); };
const html = read('panels/live.html'), js = read('scripts/wpl.mjs');
const { unitOf, bbAmt, BBW } = new Function(`${line(html, 'const BBW =')}\n${line(html, 'const bbAmt =')}\n${line(html, 'const unitOf =')}\nreturn { unitOf, bbAmt, BBW };`)();
const levelOf = new Function(`${line(js, 'const levelOf =')}\nreturn levelOf;`)();

test('집계가 적는 방 이름마다 1bb 금액이 나온다', () => {
  for (const ch of Object.keys(BBW)) { const name = levelOf({ name: `AoF ${ch} [7]` }); assert.ok(unitOf({ name }) > 0, `${ch} → '${name}' 금액 없음`); }
});
test('모르는 방 이름도 쌓아 둔 1bb 금액이 있으면 그 값을 쓴다', () => {
  assert.equal(unitOf({ name: '새방', unit: 3e6 }), 3e6);
  assert.equal(unitOf({ name: '중수', unit: 1e7 }), 1e7);
});
test('오늘 요약: 한 방이라도 금액을 모르면 전체가 꺼지므로, 아는 이름·쌓인 값이 섞인 날은 전부 금액이 있다', () => {
  const day = [{ name: '피쉬' }, { name: '초보' }, { name: '중수' }, { name: '기타', unit: 2e5 }];
  assert.ok(day.every(l => unitOf(l) > 0));
});
test('집계가 방마다 1bb 금액을 쌓아 화면으로 넘긴다', () => {
  assert.match(js, /L\.amt = \(L\.amt \|\| 0\) \+ bb/); assert.match(js, /unit: L\.un \? Math\.round\(L\.amt \/ L\.un\) : null/);
});
