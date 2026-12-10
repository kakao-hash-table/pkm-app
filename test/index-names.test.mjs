import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// web/index.html 은 스크립트 하나라, 최상위 함수·변수 이름이 겹치면 뒤의 것이 앞의 것을 덮거나(function) 화면 전체가 멈춘다(const)
test('web/index.html — 최상위 함수·변수 이름이 겹치지 않는다', () => {
  const s = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'), count = re => { const m = {}; for (const x of s.matchAll(re)) m[x[1]] = (m[x[1]] || 0) + 1; return Object.keys(m).filter(k => m[k] > 1); };
  assert.deepEqual(count(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm), [], '겹치는 함수');
  assert.deepEqual(count(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm), [], '겹치는 변수');
});
