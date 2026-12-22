// WPL 트래커 설정 — 채널·인원별 입장 기준: 물려받기와, 같은 값이면 따로 정한 것을 지우는 규칙
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const line = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8').split('\n').find(l => l.trim().startsWith('const SC_MIN'));
const of = cfg => new Function('cfg', `${line}\nreturn { scOf, scUp, scBase };`)(cfg);
test('인원별 → 채널 → 기본 순으로 물려받는다', () => {
  const { scOf, scBase } = of({ minScore: 2, minScoreBy: { '중수1:4': 1, 초보: 3, '초보:2': 5 } });
  assert.deepEqual([scBase(), scOf('중수1:4'), scOf('중수1:3'), scOf('초보:4'), scOf('초보:2'), scOf('피쉬:2')], [2, 1, 2, 3, 5, 2]);
});
test('정한 값이 0이나 음수여도 기본으로 바뀌지 않는다', () => { const { scOf } = of({ minScore: 2, minScoreBy: { 피쉬: 0, '초보:3': -1 } }); assert.equal(scOf('피쉬:3'), 0); assert.equal(scOf('초보:3'), -1); });
test('기본을 정하지 않았으면 2', () => { assert.equal(of({ minScore: null }).scOf('초보:2'), 2); });
