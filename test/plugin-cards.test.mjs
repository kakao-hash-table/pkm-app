// 목록 항목에 단기 카드 잇기(피드의 cards: <키>) — 카드 찾기(PKMPlugin.cardFor), 검사기, 자동 시작 목록의 '시작 전' 나눠 보이기
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const P = createRequire(import.meta.url)('../web/js/pkm-plugin.js');
const card = (id, title, status = '대기', more = {}) => ({ id, title, status, archived: null, created: '2026-11-26', todos: [], ...more });

test('cardFor: 카드 제목이 키로 시작하면 그 카드 — 뒤가 이어지는 다른 키에는 맞지 않는다', () => {
  const tasks = [card('a', 'MPEN-15430 다른 일'), card('b', 'MPEN-1543 [Web][장소상세] 일반이벤트 페이지 개발', '기다림'), card('c', '"MCLP-776 [Web][MW지도] poi API 교체"', '완료')];
  assert.equal(P.cardFor(tasks, { key: 'MPEN-1543', title: '아무 제목' }).task.id, 'b');
  assert.deepEqual(P.cardFor(tasks, { key: 'MPEN-1543', title: '아무 제목' }), { task: tasks[1], todo: null, done: false });
  assert.equal(P.cardFor(tasks, { key: 'MPEN-154', title: '아무 제목' }), null, 'MPEN-154는 MPEN-1543 카드에 맞지 않는다');
  assert.deepEqual([P.cardFor(tasks, { key: 'MCLP-776' }).task.id, P.cardFor(tasks, { key: 'MCLP-776' }).done], ['c', true], '따옴표로 감싼 제목도 읽고, 완료 카드는 끝난 것');
  assert.equal(P.cardFor(tasks, { key: 'MCLP-77' }), null);
  assert.equal(P.cardFor([], { key: 'MPEN-1543' }), null);
  assert.equal(P.cardFor(tasks, {}), null);
});

test('cardFor: 키가 제목에 없으면 항목 제목과 같은 카드 — 기호·공백은 빼고 견주고, 오래전에 만든 같은 제목 카드는 붙이지 않는다', () => {
  const title = '[Web][장소상세] 후기 사진 날짜 업데이트를 생성일 기준으로 변경';
  const now = card('n', 'Web 장소상세 후기 사진 날짜 업데이트를 생성일 기준으로 변경', '완료', { created: '2026-12-01' });
  assert.deepEqual(P.cardFor([now], { key: 'MPEN-1565', title, at: '2026-12-01T09:00:00.000+0900' }), { task: now, todo: null, done: true });
  // 다른 티켓 키로 시작하는 카드는 제목이 같아 보여도 붙이지 않는다(같은 제목의 티켓이 여럿일 때)
  const other = card('o', 'MCLP-741 [Web][ranking-chart] 보안이슈 대응', '완료');
  assert.equal(P.cardFor([other], { key: 'MCLP-796', title: '[Web][ranking-chart] 보안이슈 대응', at: '2026-12-02' }), null);
  // 되풀이되는 일: 티켓보다 30일 넘게 먼저 만든 카드는 뺀다. 그 안이면(카드를 먼저 만들고 티켓을 나중에 딴 경우) 붙인다
  const old = card('old', '주간 매트릭스 확인하기', '완료', { created: '2026-09-01', archived: '2026-09-08' });
  assert.equal(P.cardFor([old], { key: 'MAPFE-1', title: '주간 매트릭스 확인하기', at: '2026-12-01' }), null);
  assert.equal(P.cardFor([{ ...old, created: '2026-11-20' }], { key: 'MAPFE-1', title: '주간 매트릭스 확인하기', at: '2026-12-01' }).task.id, 'old');
  // 날짜를 모르면 보관하지 않은 카드만
  assert.equal(P.cardFor([{ ...old, created: '' }], { key: 'MAPFE-1', title: '주간 매트릭스 확인하기' }), null);
  assert.equal(P.cardFor([{ ...old, created: '', archived: null }], { key: 'MAPFE-1', title: '주간 매트릭스 확인하기' }).task.id, 'old');
  // 너무 짧은 제목은 견주지 않는다
  assert.equal(P.cardFor([card('s', '배포')], { key: 'X-1', title: '배포' }), null);
});

test('cardFor: 상위 카드의 할 일 줄에 키가 있으면 그 카드와 그 줄 — 줄을 체크했으면 끝난 것', () => {
  const parent = card('p', 'MPEN-1543 [Web][장소상세] 일반이벤트 페이지 개발', '기다림', { todos: [
    { t: 'MPEN-1544 일반이벤트 장소 타입 분기 및 API 연동 (PR #1562)', d: true }, { t: 'MPEN-1550 일반이벤트 로그/E2E 및 마무리 (PR 없음)', d: false }, { t: '참고: MPEN-15500은 다른 일', d: true }] });
  const done = P.cardFor([parent], { key: 'MPEN-1544', title: '[Web][장소상세] 일반이벤트 장소 타입 분기 및 API 연동' });
  assert.deepEqual([done.task.id, done.todo.t.slice(0, 9), done.done], ['p', 'MPEN-1544', true]);
  const left = P.cardFor([parent], { key: 'MPEN-1550', title: '[Web][장소상세] 일반이벤트 로그/E2E 및 마무리' });
  assert.deepEqual([left.task.id, left.todo.d, left.done], ['p', false, false], '카드가 기다림이어도 줄을 체크하지 않았으면 하는 중');
  assert.equal(P.cardFor([parent], { key: 'MPEN-1551', title: '없는 하위 티켓 제목이에요' }), null);
  // 제 카드가 따로 있으면 상위 카드의 줄보다 먼저
  const own = card('own', 'MPEN-1550 로그 마무리', '진행');
  assert.equal(P.cardFor([parent, own], { key: 'MPEN-1550', title: 'x' }).task.id, 'own');
});

test('cardFor: 보관하지 않은 카드가 먼저다', () => {
  const tasks = [card('arch', 'MPEN-1 옛 카드', '완료', { archived: '2026-11-01' }), card('live', 'MPEN-1 지금 카드', '진행')];
  assert.equal(P.cardFor(tasks, { key: 'MPEN-1', title: 'x' }).task.id, 'live');
  assert.equal(P.cardFor([tasks[0]], { key: 'MPEN-1', title: 'x' }).task.id, 'arch', '보관한 카드만 있으면 그 카드(카드에서 끝낸 티켓)');
});

test('검사기: cards는 id나 vars 키 이름 하나, start가 있는 목록에만 — 지라 자동 작업은 key로 잇는다', () => {
  const dir = new URL('../plugins/jira-autopilot/', import.meta.url).pathname;
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const files = walk(dir).map(f => ({ path: path.relative(dir, f), size: fs.statSync(f).size, text: fs.readFileSync(f, 'utf8') }));
  assert.equal(P.validate(files).ok, true, P.validate(files).errors.join('\n'));
  const feedFile = files.find(f => f.path.startsWith('feeds/'));
  assert.equal(P.parseFeeds(feedFile.text)[0].cards, 'key', '실행기는 parseFeeds의 키를 그대로 화면에 넘긴다');
  const withFeed = text => P.validate(files.map(f => f === feedFile ? { ...f, text } : f));
  assert.match(withFeed(feedFile.text.replace('- cards: key', '- cards: 티켓 키')).errors.join('\n'), /cards는 id 또는 항목 vars의 키 이름 하나/);
  assert.match(withFeed(feedFile.text.replace('- cards: key', '- cards: key').replace(/^- start: .*\n/m, '').replace(/^- start_mode: .*\n/m, '')).errors.join('\n'), /cards는 .*start가 있는 목록/);
});

// 자동 시작 목록(start 하나에 start_mode: auto)의 '시작 전' — 화면 코드를 그대로 돌린다
const source = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const line = name => source.match(new RegExp(`^const ${name} = .*$`, 'm'))[0];
const fn = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
const start = source.indexOf('    const todo = items.filter(it => !active.has(it.id)'), block = source.slice(start, source.indexOf("  }).join('');", start));
function page(f, items, tasks){
  const ctx = vm.createContext({ PKMPlugin: P, TODAY: '2026-12-07', db: () => ({ tasks }), PL: { sent: {} }, plAuto: () => false, plUrl: s => s,
    dayDiff: (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000), plList: rows => `<ul>${rows.join('')}</ul>`, plFeedError: () => '', plRunRow: () => '' });
  vm.runInContext([line('esc'), line('section'), line('statusBadge'), line('plBadge'), fn('function waitText(t){', '/* 할 일이 있는 카드는'), fn('const plCardFor =', 'function plItemRow('),
    "globalThis.render = (f, items) => { const id = 'jira-autopilot', x = { state: { runs: [] } }, fs_ = { at: 'x', ok: true }, runs = [], active = new Set(), mineR = [], going = [], ended = [];\n" + block + '\n};'].join('\n'), ctx);
  return ctx.render(f, items);
}
const item = (key, title, status = '미해결') => ({ id: key, title, url: `https://jira/browse/${key}`, at: '2026-11-26', meta: [key, status, '작업', 'Medium'], vars: { key } });
const sectionOf = (html, name) => { const i = html.indexOf(name); return i < 0 ? '' : html.slice(i, [html.indexOf('<section', i + 1), html.indexOf('<details', i + 1)].filter(n => n > i).sort((a, b) => a - b)[0] || undefined); };

test("'시작 전': 카드가 있는 항목은 '카드로 하는 중'으로 옮겨 카드 링크와 상태를, 카드에서 끝낸 항목은 접어서 시작 버튼 없이 보인다", () => {
  const tasks = [card('t1', 'MPEN-1555 [Web][장소상세] 하이라이팅 영역 수정', '기다림', { waitOn: 'PR중', waitSince: '2026-12-07' }), card('t2', 'MCLP-776 [Web][MW지도] poi API 교체', '완료'),
    card('t3', 'MPEN-1543 [Web][장소상세] 일반이벤트 페이지 개발', '기다림', { waitOn: 'PR중', waitSince: '2026-12-05', todos: [{ t: 'MPEN-1544 타입 분기 (PR #1562)', d: true }, { t: 'MPEN-1550 마무리 (PR 없음)', d: false }] })];
  const items = [item('MPEN-9000', '[Web] 카드가 없는 새 티켓'), item('MPEN-1555', '[Web][장소상세] 하이라이팅 영역 수정'), item('MCLP-776', '[Web][MW지도] poi API 교체'),
    item('MPEN-1544', '[Web][장소상세] 타입 분기', '진행 중'), item('MPEN-1550', '[Web][장소상세] 마무리', '진행 중')];
  const html = page({ name: '나한테 할당된 티켓', cards: 'key', start: '카드에 추가', starts: ['카드에 추가'], start_label: '카드에 추가', empty: '없어요' }, items, tasks);
  const fresh = sectionOf(html, '시작 전'), carded = sectionOf(html, '카드로 하는 중'), finished = html.slice(html.indexOf('<details'));
  // 시작 전: 카드 없는 것만, 주 버튼
  assert.match(fresh, /시작 전 <span class="count">1<\/span>/);
  assert.match(fresh, /MPEN-9000/); assert.doesNotMatch(fresh, /MPEN-1555|MCLP-776|카드 보기/);
  assert.match(fresh, /class="btn btn-tonal btn-sm" type="button" data-pl="start"[^>]*data-item="MPEN-9000" aria-label="MPEN-9000 카드에 추가" >카드에 추가<\/button>/, 'start_label이 버튼 글자');
  // 카드로 하는 중: 카드 링크·상태, 시작 버튼은 없다(카드로 하는 일이다). 상위 카드의 할 일 줄로 이어진 것은 카드 제목과 줄 상태
  assert.match(carded, /카드로 하는 중 <span class="count">2<\/span>/);
  assert.match(carded, /MPEN-1555[\s\S]*<a href="#\/action\/short\/t1"[^>]*>카드 보기<\/a><span class="badge b-기다림">기다림<\/span><span class="wait">PR중 · 오늘부터 기다림<\/span>/);
  assert.doesNotMatch(carded, /data-pl="start"/, '카드가 있는 항목에는 시작 버튼이 없다');
  assert.match(fresh, /단기 보드에 아직 카드가 없는 것이에요/);
  assert.match(carded, /MPEN-1550[\s\S]*<a href="#\/action\/short\/t3"[^>]*>카드: MPEN-1543 \[Web\]\[장소상세\] 일반이벤트 페이지 개발<\/a><span>할 일 남음<\/span><span class="badge b-기다림">/);
  assert.doesNotMatch(carded, /MCLP-776|MPEN-1544/);
  // 카드에서 끝낸 것: 접어 두고(details) 시작 버튼이 없다. 지라 상태는 그대로 보여 어긋난 것을 알 수 있다
  assert.match(finished, /^<details class="more" data-key="pl-carddone-jira-autopilot"><summary>카드에서 끝낸 것 2<\/summary>/);
  assert.match(finished, /MCLP-776[\s\S]*<span>미해결<\/span>[\s\S]*<a href="#\/action\/short\/t2"[^>]*>카드 보기<\/a><span class="badge b-완료">완료<\/span>/);
  assert.match(finished, /MPEN-1544[\s\S]*<span>✓ 할 일 끝<\/span>/);
  assert.doesNotMatch(finished, /data-pl="start"/);
});

test("'시작 전': cards가 없는 목록은 전과 같고, 모두 카드가 있으면 새 항목이 없다고 알린다", () => {
  const tasks = [card('t1', 'MPEN-1555 하이라이팅', '진행')], items = [item('MPEN-1555', '하이라이팅')];
  const plain = page({ name: '목록', empty: '없어요' }, items, tasks);
  assert.match(plain, /시작 전 <span class="count">1<\/span>/); assert.match(plain, /btn-tonal btn-sm" type="button" data-pl="start"/);
  assert.doesNotMatch(plain, /카드로 하는 중|카드 보기|카드에서 끝낸 것|단기 보드에 아직/);
  assert.match(plain, />시작하기<\/button>/, 'start_label이 없으면 시작하기');
  // 항목이 starts로 그 워크플로우를 빼면 버튼이 없다
  assert.doesNotMatch(page({ name: '목록', start: '가', starts: ['가'], empty: '없어요' }, [{ ...items[0], starts: [] }], tasks), /data-pl="start"/);
  const all = page({ name: '목록', cards: 'key', empty: '없어요' }, items, tasks);
  assert.match(all, /<h2>시작 전<\/h2><p class="faint">카드가 없는 새 항목은 없어요\. 새로 할당되면 여기에 보여요\.<\/p>/);
  assert.match(all, /카드로 하는 중 <span class="count">1<\/span>/);
  // id로 잇는 목록(cards: id)
  const byId = page({ name: '목록', cards: 'id', empty: '없어요' }, [{ ...items[0], vars: {} }], tasks);
  assert.match(byId, /카드로 하는 중 <span class="count">1<\/span>/);
  assert.match(page({ name: '목록', cards: 'key', empty: '없어요' }, [], tasks), /<p class="faint">없어요 새로 할당되면 여기에 보여요\.<\/p>/);
});
