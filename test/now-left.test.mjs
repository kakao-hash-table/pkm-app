// 지금 화면의 '남은 일'과 카드 버튼 — 기다리는 이유에서 날짜 찾기(waitDate), 카드의 [작업 시작]·[PR 올리기] 부탁 글(chCardPrompt), 결과 한 줄 초안(resultDrafts).
// 화면 코드(web/index.html)에서 그 함수들만 떼어 돌린다. 방 목록의 next(→ 다음)는 chats.test.mjs가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const cut = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const ctx = vm.createContext({ TODAY: '2026-12-09', addDays });
vm.runInContext(cut('function waitDate(t){', 'function leftItems(D){'), ctx);
vm.runInContext(cut("const CH_HOLE = '(여기에 적기)';", 'async function chCardDo('), ctx);
vm.runInContext(cut('function resultDrafts(t){', 'function openResult('), ctx);
const at = (waitOn, waitSince = '2026-12-07') => ctx.waitDate({ waitOn, waitSince });

test('waitDate: 기다리는 이유에 든 날짜를 읽는다 — 12/7 · 12월 7일 · 2026-12-07 · 14일', () => {
  assert.equal(at('12/7 배포'), '2026-12-07');
  assert.equal(at('12/3 오후 2시 배포', '2026-12-01'), '2026-12-03');
  assert.equal(at('12월 14일 배포 뒤 확인'), '2026-12-14');
  assert.equal(at('2027-01-05 릴리즈'), '2027-01-05');
  assert.equal(at('PR중, 14일 배포 이후 샌박 빠르게 올리기'), '2026-12-14');   // 날만 적으면 기다리기 시작한 달
  assert.equal(at('3일 배포'), '2027-01-03');                                   // 이미 지난 날이면 다음 달(해도 넘긴다)
  assert.equal(at('1/5 배포'), '2027-01-05');                                   // 12월에 적은 1월은 다음 해
});

test('waitDate: 날짜가 아닌 것은 읽지 않는다', () => {
  for (const s of ['PR중', '배포일 지정', '리뷰 실제로 달리는거 확인하기', 'v6.34.0 배포', '3일 뒤 다시 확인', '13/40 진행', '1/2/3', '']) assert.equal(at(s), '', s);
});

test('chCardPrompt: 제목의 티켓 키와 규칙을 넣고, 기준 브랜치는 사람이 적게 비워 둔다', () => {
  const work = ctx.chCardPrompt({ title: 'MPEN-1555 [Web][장소상세] 하이라이팅 영역 수정' }, 'work');
  assert.match(work, /^이 카드 작업을 시작해줘\.\n- 티켓: MPEN-1555\n- 기준 브랜치: \(여기에 적기\)\n/);
  assert.match(work, /feature\/MPEN-1555 브랜치를 따고/); assert.match(work, /커밋 메시지는 "MPEN-1555: 티켓 제목"/); assert.match(work, /push와 PR은 하지 마/);
  const pr = ctx.chCardPrompt({ title: 'MPEN-1555 [Web][장소상세] 하이라이팅 영역 수정' }, 'pr');
  assert.match(pr, /^이 카드의 PR을 올려줘\.\n- 티켓: MPEN-1555\n- base 브랜치: \(여기에 적기\)\n/);
  assert.match(pr, /PR 제목은 "MPEN-1555: 티켓 제목"/); assert.match(pr, /드라이런\)을 먼저 보여 주고/); assert.match(pr, /PR 링크를 이 카드 메모에/);
  // 키가 없는 카드: 티켓부터 찾거나 만들게 하고, 키 자리는 {키}
  const none = ctx.chCardPrompt({ title: '[Web][장소상세] 후기 사진 날짜 변경' }, 'work');
  assert.match(none, /- 티켓: 아직 없어\. 같은 일의 지라 티켓이 있는지 먼저 찾고/); assert.match(none, /feature\/\{키\} 브랜치/);
  assert.equal(ctx.chCardPrompt({ title: 'MPEN-15550x 다른 것' }, 'pr').includes('- 티켓: 아직 없어'), true);   // 키 뒤에 글자가 붙으면 키로 보지 않는다
});

test('resultDrafts: 완료 조건 두 줄까지와, 날짜가 든 기다린 이유를 초안으로 낸다', () => {
  const t = { done: ['[후기](https://x.y/z) 하이라이팅의 좌우 여백 없이 꽉 채우기', '', '둘째 조건은 이것', '셋째는 안 나온다'], waitOn: '12/7 배포', waitSince: '2026-12-02' };
  assert.deepEqual(Array.from(ctx.resultDrafts(t)), ['후기 하이라이팅의 좌우 여백 없이 꽉 채우기', '둘째 조건은 이것', '12/7 배포']);
  assert.deepEqual(Array.from(ctx.resultDrafts({ done: ['', '짧'], waitOn: 'PR중' })), []);   // 날짜 없는 기다린 이유와 너무 짧은 줄은 뺀다
  assert.equal(ctx.resultDrafts({ done: ['가'.repeat(120)], waitOn: '' })[0].length, 80);
});
