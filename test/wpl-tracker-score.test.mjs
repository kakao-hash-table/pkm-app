// WPL 트래커 설정 — 입장 기준(종합): 채널별 값이 기본값을 덮는 규칙
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const line = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8').split('\n').find(l => l.trim().startsWith('const MX ='));
const of = cfg => new Function('cfg', `${line}\nreturn { mxOf, mxBase };`)(cfg);
test('채널별 → 기본 순으로 물려받고, 1:1은 따로 본다', () => {
  const { mxOf } = of({ minMix: 3, minMix1: -1, minMixBy: { 중수1: 5, '초보:2': 1 } });
  assert.deepEqual([mxOf(''), mxOf(':2'), mxOf('중수1'), mxOf('중수1:2'), mxOf('초보'), mxOf('초보:2')], [3, -1, 5, -1, 3, 1]);
});
test('정한 값이 0이나 음수여도 기본으로 바뀌지 않는다', () => { const { mxOf } = of({ minMix: 2, minMix1: -2, minMixBy: { 피쉬: 0, '초보:2': -5 } }); assert.equal(mxOf('피쉬'), 0); assert.equal(mxOf('초보:2'), -5); });
test('기본을 정하지 않았으면 3·4명 2, 1:1 −2', () => { const { mxOf } = of({ minMix: null, minMix1: null }); assert.deepEqual([mxOf('초보'), mxOf('초보:2')], [2, -2]); });
