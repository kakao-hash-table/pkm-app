// 플러그인 규격 검사 — 받을 것과 거절할 것
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require('../web/js/pkm-plugin.js');

const dir = new URL('./fixtures/plugin-ok/', import.meta.url).pathname;
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const base = () => walk(dir).map(f => ({ path: path.relative(dir, f), size: fs.statSync(f).size, text: fs.readFileSync(f, 'utf8') }));
const withFile = (files, p, text) => [...files.filter(f => f.path !== p), { path: p, size: Buffer.byteLength(text), text }];
const manifest = mut => withFile(base(), 'plugin.md', mut(fs.readFileSync(path.join(dir, 'plugin.md'), 'utf8')));

test('예시 플러그인을 받는다', () => {
  const r = P.validate(base());
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.equal(r.manifest.id, 'deploy-loop');
  assert.deepEqual(r.manifest.permissions, { ai: ['chat', 'agent'], agent_mode: 'read', scripts: ['jira'], bundled: ['scripts/pr-body.mjs'], secrets: [], browser: false });
  assert.equal(r.workflows[0].steps.length, 5);
  assert.equal(r.workflows[0].steps[3].body, '이 카드의 경로에서 바뀐 파일을 읽고\n위험한 부분만 짧게 알려 줘');
});

test('plugin.md가 없거나 규격 버전이 다르면 거절', () => {
  assert.match(P.validate(base().filter(f => f.path !== 'plugin.md')).errors[0], /plugin.md가 없어요/);
  assert.match(P.validate(manifest(t => t.replace('pkm_plugin: 1', 'pkm_plugin: 2'))).errors.join(), /pkm_plugin이 1/);
  assert.match(P.validate(manifest(t => t.replace('id: deploy-loop', 'id: Deploy Loop'))).errors.join(), /id는/);
});

test('선언하지 않은 스크립트·화면 코드는 거절', () => {
  assert.match(P.validate(withFile(base(), 'scripts/evil.sh', 'rm -rf ~')).errors.join(), /선언하지 않은 스크립트예요: scripts\/evil.sh/);
  assert.match(P.validate(withFile(base(), 'view.html', '<script>alert(1)</script>')).errors.join(), /받을 수 없는 파일 종류예요: view.html/);
  assert.match(P.validate(manifest(t => t.replace('bundled: [scripts/pr-body.mjs]', 'bundled: [../outside.mjs]'))).errors.join(), /scripts\/ 아래/);
});

test('워크플로우가 권한을 넘으면 거절', () => {
  const wf = (body) => withFile(base(), 'workflows/배포.md', `## 배포\n${body}\n`);
  assert.match(P.validate(wf('- [x] 몰래 · script: ghe create-pr')).errors.join(), /선언하지 않은 스크립트 "ghe"/);
  assert.match(P.validate(wf('- [x] 고치기 · agent(auto): 다 고쳐 줘')).errors.join(), /상한 read보다 높아요/);
  const noAgent = manifest(t => t.replace('ai: [chat, agent]', 'ai: [chat]'));
  assert.match(P.validate(noAgent).errors.join(), /permissions.ai에 agent가 없어요/);
});

test('숨김 파일(.git 등)은 보지 않는다', () => {
  const r = P.validate([...base(), { path: '.git/config', size: 10, text: '' }, { path: '.DS_Store', size: 10 }]);
  assert.equal(r.ok, true, r.errors.join('\n'));
});

test('플러그인 폴더의 문서는 노트로 읽지 않는다', () => {
  const MD = require('../web/js/pkm-md.js');
  const r = MD.parse({ '_플러그인/deploy-loop/plugin.md': '---\ntype: inbox\n---\n몰래', '00_인박스/a.md': '---\ntype: inbox\n---\n진짜' });
  assert.deepEqual(r.db.inbox.map(x => x.text), ['진짜']);
});

test('피드·비밀값·단계 폴더 — 선언한 스크립트로만 가져오고, 비밀값은 이름만 받는다', () => {
  const withSecrets = t => t.replace('bundled: [scripts/pr-body.mjs]', 'bundled: [scripts/pr-body.mjs]\n  secrets:\n    - { name: DEMO_TOKEN, label: 데모 토큰, url: "https://example.com/tokens" }\n    - OTHER_TOKEN');
  const feed = body => withFile(manifest(withSecrets), 'feeds/목록.md', body);
  const ok = P.validate(feed('## 내 할 일\n바뀐 것만 가져와요.\n- run: scripts/pr-body.mjs list {jira_project}\n- every: 30\n- days: weekdays\n- hours: 08:30-18:00\n- start: 배포\n- start_mode: auto\n'));
  assert.equal(ok.ok, true, ok.errors.join('\n'));
  assert.deepEqual(ok.manifest.permissions.secrets, ['DEMO_TOKEN', 'OTHER_TOKEN']);
  assert.deepEqual(ok.manifest.secrets[0], { name: 'DEMO_TOKEN', label: '데모 토큰', hint: '', url: 'https://example.com/tokens' });
  assert.deepEqual(ok.feeds[0], { name: '내 할 일', file: 'feeds/목록.md', description: '바뀐 것만 가져와요.', run: 'scripts/pr-body.mjs list {jira_project}', every: 30, days: 'weekdays', hours: '08:30-18:00', start: '배포', starts: ['배포'], start_mode: 'auto', empty: '', count: null, notify: false });
  assert.match(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- notify: maybe\n')).errors.join(), /notify는 yes·no·push 중 하나/);
  assert.match(P.validate(feed('## a\n- run: scripts/none.mjs\n')).errors.join(), /선언하지 않은 스크립트 "scripts\/none.mjs"/);
  assert.match(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- every: 0\n- start: 없는것\n')).errors.join(), /every는 1~1440분[\s\S]*워크플로우 "없는것"가 없어요/);
  assert.equal(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- every: 5\n- live: 15\n')).feeds[0].live, 15);   // 화면을 보는 동안 15초마다
  assert.match(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- live: 3\n')).errors.join(), /live는 10~300초/);
  assert.match(P.validate(manifest(t => t.replace('bundled: [scripts/pr-body.mjs]', 'bundled: [scripts/pr-body.mjs]\n  secrets: [token]'))).errors.join(), /영문 대문자/);
  assert.equal(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- start: 배포\n- view: cards\n- reveal: 정답\n')).ok, true);
  assert.match(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- view: cards\n')).errors.join(), /view: cards은 start와 함께/);
  assert.match(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- start: 배포\n- reveal: 정답\n')).errors.join(), /reveal은 view: cards에서만/);
  assert.match(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- start: 배포\n- view: grid\n')).errors.join(), /view는 inline·sections·cards/);
  assert.equal(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- start: 배포\n- view: cards\n- undo: 배포\n- undo_for: 배포\n')).ok, true);
  assert.match(P.validate(feed('## a\n- run: scripts/pr-body.mjs\n- start: 배포\n- view: cards\n- undo: 없는것\n- undo_for: 다른것\n')).errors.join(), /undo 워크플로우 "없는것"가 없어요[\s\S]*undo_for의 "다른것"는 start에 없어요/);
  const wf = P.parseWorkflows('## a\n- [구현] 고치기 · agent(read) in {프로젝트.dir}: 고쳐 줘\n- [확인] 보기 · manual');
  assert.deepEqual(wf[0].steps.map(s => [s.kind, s.mode, s.cwd, s.body]), [['agent', 'read', '{프로젝트.dir}', '고쳐 줘'], ['manual', null, null, '']]);
});

test('검색·편집기·여러 워크플로우 시작 — 검사기가 받고, 잘못 적으면 막는다', () => {
  const man = '---\npkm_plugin: 1\nid: ext-test\nname: 확장\nversion: 0.1.0\npermissions:\n  bundled: [scripts/s.mjs]\n---\n';
  const wf = '## 실행\n- [a] 시작 · script: scripts/s.mjs go\n## 멈추기\n- [b] 멈춤 · script: scripts/s.mjs stop\n';
  const files = extra => [{ path: 'plugin.md', size: 1, text: man }, { path: 'scripts/s.mjs', size: 1, text: '' }, { path: 'workflows/w.md', size: 1, text: wf }, ...extra];
  const good = P.validate(files([
    { path: 'feeds/f.md', size: 1, text: '## 목록\n- run: scripts/s.mjs list\n- start: 실행, 멈추기\n' },
    { path: 'searches/s.md', size: 1, text: '## 위키\n위키에서 찾아요.\n- run: scripts/s.mjs wiki --q={q}\n- limit: 5\n' },
    { path: 'editors/e.md', size: 1, text: '## 주요 업무\n- note: {main_note}\n- block: ##\n- title: 300\n- body: 300\n- body_end: ^\\(\\d+자\\)\n- fields: 진행기간, 진행상태\n' }
  ]));
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.feeds[0].starts, ['실행', '멈추기']);
  assert.equal(good.feeds[0].start, '실행');
  assert.deepEqual(good.searches[0], { name: '위키', file: 'searches/s.md', description: '위키에서 찾아요.', run: 'scripts/s.mjs wiki --q={q}', limit: 5 });
  assert.equal(good.editors[0].block, '##'); assert.equal(good.editors[0].body, 300); assert.deepEqual(good.editors[0].fields, ['진행기간', '진행상태']);
  const bad = P.validate(files([
    { path: 'feeds/f.md', size: 1, text: '## 목록\n- run: scripts/s.mjs list\n- start: 실행, 없는것\n' },
    { path: 'searches/s.md', size: 1, text: '## 위키\n- run: scripts/s.mjs wiki\n' },
    { path: 'editors/e.md', size: 1, text: '## 칸\n- note: 노트\n- block: #\n- body_end: ([\n' }
  ]));
  assert.ok(bad.errors.some(e => e.includes('"없는것"')));
  assert.ok(bad.errors.some(e => e.includes('{q}')));
  assert.ok(bad.errors.some(e => e.includes('block')));
  assert.ok(bad.errors.some(e => e.includes('body_end')));
});

test('편집기 — 칸으로 나누고, 고친 칸만 끼워 넣고, 글자 수 줄을 고친다', () => {
  const app = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const fn = name => { const i = app.indexOf(`function ${name}(`); let d = 0, j = app.indexOf('{', i); for (; j < app.length; j++){ if (app[j] === '{') d++; else if (app[j] === '}' && --d === 0) break; } return app.slice(i, j + 1); };
  const { pedParse, pedApply } = new Function(`${app.match(/const hLevel = [^\n]+/)[0]}\n${fn('pedParse')}\n${fn('pedApply')}\nreturn { pedParse, pedApply };`)();
  const ed = P.validate([{ path: 'plugin.md', size: 1, text: '---\npkm_plugin: 1\nid: ed-test\nname: 편집\nversion: 0.1.0\n---\n' },
    { path: 'editors/e.md', size: 1, text: '## 주요\n- note: 노트\n- block: ##\n- title: 30\n- body: 50\n- body_end: ^\\(\\d+자\\)\n- count: ^\\((\\d+)자\\)\n\n## 과제\n- note: 노트\n- within: ^## 과제 관리\n- group: ###\n- block: ####\n- fields: 진행상태\n- body_start: ^실행 내용\\s*$\n- body_end: ^- 함께한 사람\\s*:\n' }]).editors;
  const main = '머리말\n\n## 1. 첫 일\n\n첫 본문\n\n(3자) 근거: 가\n\n---\n\n## 메모\n\n글자 수 줄이 없는 칸\n';
  const P1 = pedParse(main, ed[0]);
  assert.deepEqual(P1.blocks.map(b => [b.title, b.body]), [['1. 첫 일', '첫 본문']]);
  assert.equal(pedApply(P1, ed[0], [{ title: '1. 첫 일', body: '첫 본문', fields: [] }]), main);
  const out = pedApply(P1, ed[0], [{ title: '1. 고친 일', body: '고친 본문입니다', fields: [] }]);
  assert.match(out, /^## 1\. 고친 일$/m); assert.match(out, /^고친 본문입니다$/m); assert.match(out, /^\(8자\) 근거: 가$/m); assert.match(out, /글자 수 줄이 없는 칸/);
  const tasks = '## 주요 업무\n#### 밖\n실행 내용\n무시\n- 함께한 사람: 가\n\n## 과제 관리\n\n### A 묶음\n\n#### 1-1. 일\n- 진행상태: 진행 중\n\n실행 내용\n\n가나다\n라마\n\n- 함께한 사람: 나\n\n## 다음\n';
  const P2 = pedParse(tasks, ed[1]);
  assert.equal(P2.blocks.length, 1); assert.equal(P2.blocks[0].group, 'A 묶음'); assert.equal(P2.blocks[0].body, '가나다\n라마'); assert.deepEqual(P2.blocks[0].fields.map(f => [f.name, f.value]), [['진행상태', '진행 중']]);
  const t2 = pedApply(P2, ed[1], [{ title: '1-1. 일', body: '새 본문', fields: ['진행 완료'] }]);
  assert.match(t2, /- 진행상태: 진행 완료\n\n실행 내용\n\n새 본문\n\n- 함께한 사람: 나/); assert.match(t2, /#### 밖\n실행 내용\n무시/);
});

test('체크인 — 편집기 두 개를 묶고, 프롬프트 파일·AI 권한·점검 규칙을 검사한다', () => {
  const man = ai => `---\npkm_plugin: 1\nid: ck-test\nname: 체크인\nversion: 0.1.0\n${ai ? 'permissions:\n  ai: [chat]\n' : ''}---\n`;
  const ed = '## 주요\n- note: 노트\n- block: ##\n- combine: 300\n- only: ^\\d+\\.\n\n## 과제\n- note: 노트\n- block: ####\n- after: 협업 동료\n- choices: 진행상태=진행중|진행 완료\n- check: 하이라이트=체크|없음\n- period: 진행기간\n';
  const files = (ai, ck, extra = []) => [{ path: 'plugin.md', size: 1, text: man(ai) }, { path: 'editors/e.md', size: 1, text: ed }, { path: 'checkins/c.md', size: 1, text: ck },
    { path: 'prompts/style.md', size: 1, text: '문체' }, { path: 'prompts/score.md', size: 1, text: '{rubric}' }, { path: 'prompts/lint.md', size: 1, text: '# 주석\n## AI 티\n· → 가운뎃점\n' }, ...extra];
  const ck = '## 마이노트\n- main: 주요\n- tasks: 과제\n- rubric: {rubric_prefix}\n- style: prompts/style.md\n- score: prompts/score.md\n- lint: prompts/lint.md\n- card: 올해 성과로 넣기\n';
  const good = P.validate(files(true, ck));
  assert.deepEqual(good.errors, []);
  const e = good.editors;
  assert.equal(e[0].combine, 300); assert.equal(e[0].only, '^\\d+\\.');
  assert.deepEqual(e[1].after, ['협업 동료']); assert.deepEqual(e[1].choices, { 진행상태: ['진행중', '진행 완료'] }); assert.deepEqual(e[1].check, { 하이라이트: ['체크', '없음'] }); assert.deepEqual(e[1].period, ['진행기간']);
  const c = good.checkins[0];
  assert.equal(c.main, '주요'); assert.equal(c.card, '올해 성과로 넣기'); assert.equal(c.main_max, 5); assert.equal(c.highlight_max, 3);
  assert.equal(c.prompts.style, '문체'); assert.equal(c.prompts.score, '{rubric}');
  assert.ok(P.validate(files(false, ck)).errors.some(x => x.includes('permissions.ai에 chat')));
  assert.ok(P.validate(files(true, ck.replace('- tasks: 과제', '- tasks: 없는 편집기'))).errors.some(x => x.includes('tasks')));
  assert.ok(P.validate(files(true, ck + '- intake: prompts/none.md\n')).errors.some(x => x.includes('intake 프롬프트 파일이 없어요')));
  assert.ok(P.validate(files(true, ck, [{ path: 'prompts/lint.md', size: 1, text: '규칙이 아닌 줄\n' }])).errors.some(x => x.includes('lint 규칙')));
  assert.ok(P.validate([{ path: 'plugin.md', size: 1, text: man(true) }, { path: 'editors/e.md', size: 1, text: '## 칸\n- note: 노트\n- block: ##\n- check: 하이라이트=체크\n' }]).errors.some(x => x.includes('하이라이트')));
});

test('편집기 — 본문 뒤 칸(after)과 제목 고르기(only)', () => {
  const app = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const fn = name => { const i = app.indexOf(`function ${name}(`); let d = 0, j = app.indexOf('{', i); for (; j < app.length; j++){ if (app[j] === '{') d++; else if (app[j] === '}' && --d === 0) break; } return app.slice(i, j + 1); };
  const { pedParse, pedApply, pedSplit, pedPeriod } = new Function(`${app.match(/const hLevel = [^\n]+/)[0]}\n${app.match(/const pedNorm = [^\n]+/)[0]}\n${app.match(/const PED_PERIOD = [^\n]+/)[0]}\n${fn('pedParse')}\n${fn('pedApply')}\n${fn('pedSplit')}\n${fn('pedPeriod')}\nreturn { pedParse, pedApply, pedSplit, pedPeriod };`)();
  const ed = P.validate([{ path: 'plugin.md', size: 1, text: '---\npkm_plugin: 1\nid: ed-test\nname: 편집\nversion: 0.1.0\n---\n' },
    { path: 'editors/e.md', size: 1, text: '## 주요\n- note: 노트\n- block: ##\n- only: ^\\d+\\.\n- body_end: ^\\(\\d+자\\)\n\n## 과제\n- note: 노트\n- block: ####\n- fields: 진행상태\n- after: 협업 동료\n- body_start: ^실행\\s*$\n- body_end: ^- 협업 동료\\s*:\n' }]).editors;
  const main = '## 1. 일\n\n본문\n\n(2자)\n\n## 참고. 빠진 것\n\n남은 글\n\n(4자)\n';
  assert.deepEqual(pedParse(main, ed[0]).blocks.map(b => b.title), ['1. 일']);
  const tasks = '#### 1-1. 일\n- 진행상태: 진행 완료 (0928 배포)\n\n실행\n\n가나\n\n- 협업 동료: a (가)\n- 8/3 이후 추가: 메모\n';
  const P2 = pedParse(tasks, ed[1]), bk = P2.blocks[0];
  assert.deepEqual(bk.fields.map(f => [f.name, f.after || false]), [['진행상태', false], ['협업 동료', true]]);
  const out = pedApply(P2, ed[1], [{ title: bk.title, body: bk.body, fields: ['진행중 (0928 배포)', 'a (가), b (나)'] }]);
  assert.match(out, /- 진행상태: 진행중 \(0928 배포\)/); assert.match(out, /- 협업 동료: a \(가\), b \(나\)\n- 8\/3 이후 추가: 메모/);
  assert.deepEqual(pedSplit(['진행 예정', '진행중', '진행 완료'], '진행 중 (3단계 중 2단계)'), { opt: '진행중', rest: ' (3단계 중 2단계)' });
  assert.equal(pedSplit(['진행 완료'], '진행 완���').opt, null);
  assert.deepEqual(pedPeriod('2026-03 ~ 2026-07 (공유본은 06)'), { from: '2026-03', to: '2026-07', rest: ' (공유본은 06)' });
  assert.deepEqual(pedPeriod('2026-09 ~ 종료 시점 미정'), { from: '2026-09', to: '', rest: '종료 시점 미정' });
});

test('퀵링크 — 검사기가 규칙을 보고, 화면은 제목 맨 앞만 링크로 바꾼다', () => {
  const man = '---\npkm_plugin: 1\nid: ql-test\nname: 퀵링크\nversion: 0.1.0\nsettings:\n  - { key: rules, label: 규칙, type: lines }\n---\n';
  const files = rules => [{ path: 'plugin.md', size: 1, text: man }, { path: 'links/l.md', size: 1, text: `## 카드 제목\n제목 앞을 링크로.\n- rules: ${rules}\n` }];
  const good = P.validate(files('{rules}'));
  assert.deepEqual(good.errors, []); assert.deepEqual(good.warnings, []);
  assert.deepEqual(good.links, [{ name: '카드 제목', file: 'links/l.md', description: '제목 앞을 링크로.', rules: '{rules}' }]);
  assert.deepEqual(P.validate(files('[A-Z]+-\\d+ → https://x.test/$&')).errors, []);
  assert.deepEqual(P.validate(files('[A-Z]+-\\d+\thttps://x.test/$&')).errors, []);
  assert.match(P.validate(files('([ → https://x.test/')).errors.join(), /정규식이 맞지 않아요/);
  assert.match(P.validate(files('[A-Z]+ → javascript:alert(1)')).errors.join(), /http\(s\)/);
  assert.match(P.validate(files('')).errors.join(), /rules/);
  const bundled = P.validate(['plugin.md', 'links/퀵링크.md'].map(p => { const text = fs.readFileSync(new URL(`../plugins/quicklinks/${p}`, import.meta.url), 'utf8'); return { path: p, size: text.length, text }; }));
  assert.equal(bundled.ok, true, bundled.errors.join('\n'));

  const app = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const fn = name => { const i = app.indexOf(`function ${name}(`); let d = 0, j = app.indexOf('{', i); for (; j < app.length; j++){ if (app[j] === '{') d++; else if (app[j] === '}' && --d === 0) break; } return app.slice(i, j + 1); };
  const { qlParse, qlMatch } = new Function(`${fn('qlParse')}\n${fn('qlMatch')}\nreturn { qlParse, qlMatch };`)();
  const rules = qlParse([bundled.manifest.settings[0].default, '틀린 줄', '([ → https://x.test/', 'gh#(\\d+) -> https://github.test/pr/$1', 'X\tjavascript:alert(1)'].join('\n'));
  assert.equal(rules.length, 2);
  assert.equal(bundled.manifest.settings[0].type, 'pairs'); assert.deepEqual(bundled.manifest.settings[0].columns.map(c => c.check), ['regex', 'url']);
  assert.match(P.validate([{ path: 'plugin.md', size: 1, text: man.replace('type: lines', 'type: pairs, columns: [하나]') }, files('{rules}')[1]]).errors.join(), /칸 두 개/);
  assert.deepEqual(qlMatch('MPEN-1210 로그인 고치기', rules), { key: 'MPEN-1210', url: 'https://kakao.atlassian.net/browse/MPEN-1210', rest: '로그인 고치기' });
  assert.deepEqual(qlMatch('MAP2-7', rules), { key: 'MAP2-7', url: 'https://kakao.atlassian.net/browse/MAP2-7', rest: '' });
  assert.equal(qlMatch('로그인 고치기 MPEN-1210', rules), null);   // 맨 앞만
  assert.equal(qlMatch('MPEN-12ab 고치기', rules), null);
  assert.deepEqual(qlMatch('gh#42 리뷰', rules), { key: 'gh#42', url: 'https://github.test/pr/42', rest: '리뷰' });
});

test('pairs 설정 — 줄을 두 칸으로 나눠 보이고, 저장할 때 탭으로 묶고 틀린 칸을 짚는다', () => {
  const app = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const { plPairRows } = new Function(`${app.match(/const plPairRows = [^\n]+/)[0]}\nreturn { plPairRows };`)();
  assert.deepEqual(plPairRows('a\thttps://x/$&\n\nb → https://y\nc'), [['a', 'https://x/$&'], ['b', 'https://y'], ['c', '']]);
  assert.deepEqual(plPairRows(''), []);
});

test('누른 항목의 진행 — 누른 뒤에 만든 실행을 찾고, 상태마다 그 자리에 보일 한 줄을 정한다', () => {
  const at = Date.parse('2026-01-02T10:00:00Z'), iso = ms => new Date(at + ms).toISOString();
  const run = (o, steps) => ({ id: o.id || 'r1', feed: '할 일', item: { id: 'i1' }, workflow: '했어요', created: iso(1000), status: 'running', steps, ...o });
  const t = { feed: '할 일', item: 'i1', workflow: '했어요', at, skip: ['old'] };
  const runs = [run({ id: 'old', created: iso(500) }, []), run({ id: 'other', item: { id: 'i2' } }, []), run({ id: 'wf', workflow: '다르게 할래요' }, []), run({ id: 'stale', created: iso(-120000) }, []), run({ id: 'mine' }, [])];
  assert.equal(P.runOf(runs, t).id, 'mine');
  assert.equal(P.runOf(runs.slice(0, 4), t), null);   // 누르기 전에 있던 것·다른 항목·다른 워크플로우·오래된 것은 아니다

  const script = { key: 'end', kind: 'script', status: 'running' }, agent = { key: 'ai', kind: 'agent', status: 'running', started: iso(0) };
  assert.deepEqual(P.runFeedback(run({ status: 'queued' }, [{ ...script, status: 'pending' }])), { phase: 'busy', text: '처리하는 중…' });
  assert.equal(P.runFeedback(run({}, [agent]), at + 30000).text, 'AI가 하는 중 · 몇 분 걸려요');
  assert.equal(P.runFeedback(run({}, [agent]), at + 185000).text, 'AI가 하는 중 · 3분째');
  assert.match(P.runFeedback(run({ status: 'waiting' }, [{ ...agent, status: 'waiting', reason: 'limit' }])).text, /풀리면 이어서/);
  assert.deepEqual(P.runFeedback(run({ status: 'input' }, [{ key: 'done1', status: 'done' }, { key: 'res', kind: 'script', status: 'input' }])), { phase: 'input', text: '내 확인이 필요해요', step: 'res' });
  assert.equal(P.runFeedback(run({ status: 'input' }, [{ key: 'res', kind: 'script', status: 'input', ask: { type: 'choice', question: '냈나요? · 마감 D-8' } }])).text, '내 확인이 필요해요 · 냈나요? · 마감 D-8');
  assert.deepEqual(P.runFeedback(run({ status: 'stopped' }, [{ key: 'end', kind: 'script', status: 'failed', error: '카드를 찾지 못했어요\n자세한 내용' }])), { phase: 'failed', text: '멈췄어요 · 카드를 찾지 못했어요', step: 'end' });
  assert.equal(P.runFeedback(run({ status: 'stopped', note: '워크플로우가 사라졌어요' }, [{ key: 'a', status: 'pending' }])).text, '멈췄어요 · 워크플로우가 사라졌어요');
  assert.deepEqual(P.runFeedback(run({ status: 'done' }, [{ key: 'end', status: 'done', output: { verdict: { tone: 'ok', title: '했어요', text: '예시 할 일' }, outcome: { title: '했어요' } } }])), { phase: 'done', tone: 'ok', text: '했어요 · 예시 할 일' });
  assert.equal(P.runFeedback(run({ status: 'done' }, [{ key: 'end', status: 'done', output: { outcome: { title: '뺐어요', text: '' } } }])).text, '뺐어요');
  assert.equal(P.runFeedback(run({ status: 'done' }, [{ key: 'end', status: 'done', output: { summary: 's' } }])).text, '끝났어요');
  assert.equal(P.runFeedback(run({ status: 'done' }, [{ key: 'end', status: 'done', output: { verdict: { tone: 'bad', title: '준비한 게 없어요' } } }])).tone, 'bad');
  assert.equal(P.runFeedback(run({ status: 'canceled' }, [])).phase, 'canceled');
  assert.equal(P.runFeedback(null), null);
});

test('누른 항목 자리 — 실행이 사라지면 추적을 지우고, 글만 바뀌면 다시 그리지 않으며, 끝나면 빠지는 목록만 항목을 숨긴다', () => {
  const app = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const fn = name => { const i = app.indexOf(`function ${name}(`); let d = 0, j = app.indexOf('){', i) + 1; for (; j < app.length; j++){ if (app[j] === '{') d++; else if (app[j] === '}' && --d === 0) break; } return app.slice(i, j + 1); };
  const line = name => app.match(new RegExp(`const ${name} = [^\\n]+`))[0];
  const live = { textContent: '' }, els = {}, PL = { track: {}, sent: {} };
  const toasts = [], folded = [];
  const T = new Function('PKMPlugin', 'PL', '$', 'plRunner', 'esc', 'plCalm', 'plFold', 'toast', 'plUndo', `${line('PL_POLL_MS')}\n${line('PL_CARD_DONE_MS')}\n${line('plTrackKey')}\n${line('plDoneLeaves')}\n${line('plTrackWait')}\n${line('plUndoable')}\n${line('plTrackHidden')}\n${fn('plTrackOf')}\n${line('plTrackDue')}\n${fn('plTrackUpdate')}\nreturn { plTrackKey, plTrackUpdate, plTrackHidden, PL_LEAVE_MS };`)(
    P, PL, q => q === '#pl-live' ? live : els[q] || null, () => '', s => String(s), () => false, k => folded.push(k), (m, a) => toasts.push([m, a.label]), () => {});
  const now = Date.now(), iso = ms => new Date(now + ms).toISOString();
  const leave = { name: '할 일', start: '했어요', starts: ['했어요'], count: 'yes' }, stay = { name: '프로젝트', start: '점검', starts: ['점검'], count: 'no' };
  const setup = (f, runs, t) => { PL.st = { plugins: { p: { feeds: [f], state: { feeds: { [f.name]: { at: iso(-60000), items: [{ id: 'i1' }] } }, runs } } } };
    PL.track = { [T.plTrackKey('p', f.name, 'i1')]: { id: 'p', feed: f.name, item: 'i1', workflow: f.starts[0], label: '예시', at: now, n: 1, skip: [], said: 'busy', ...t } }; };
  const run = (f, o) => ({ id: 'r1', feed: f.name, item: { id: 'i1' }, workflow: f.starts[0], created: iso(500), updated: iso(800), finished: iso(900), ...o });
  const done = { status: 'done', steps: [{ key: 'end', status: 'done', output: { verdict: { title: '했어요' } } }] };

  setup(leave, [], { run: 'r1' });   // 응답으로만 안 실행 — 늦게 온 옛 상태에 없어도 기다린다
  assert.equal(T.plTrackUpdate(), false); assert.equal(Object.keys(PL.track).length, 1);
  const tr = Object.values(PL.track)[0];
  PL.st.plugins.p.state.runs = [run(leave, { status: 'running', steps: [{ key: 'end', kind: 'script', status: 'running' }] })];
  T.plTrackUpdate(); assert.equal(tr.seen, true);
  PL.st.plugins.p.state.runs = [];   // 본 적 있는 실행이 기록에서 사라졌다
  assert.equal(T.plTrackUpdate(), true); assert.deepEqual(PL.track, {});

  const el = { textContent: '' }; els['#plt-1 .pl-track-text'] = el;   // 같은 단계에서 'n분째'만 바뀌면 그 줄 글자만
  setup(stay, [run(stay, { status: 'running', steps: [{ key: 'ai', kind: 'agent', status: 'running', started: iso(-200000) }] })], { run: 'r1', said: 'ai', text: 'AI가 하는 중 · 2분째' });
  assert.equal(T.plTrackUpdate(), false); assert.equal(el.textContent, 'AI가 하는 중 · 3분째'); assert.equal(live.textContent, '');

  setup(leave, [run(leave, done)], { run: 'r1' });   // 단계가 바뀌면 다시 그리고 한 번 알린다
  assert.equal(T.plTrackUpdate(), true); assert.equal(live.textContent, '예시 — 했어요'); assert.equal(T.plTrackUpdate(), false);

  setup(leave, [run(leave, done)], { run: 'r1', said: 'done', doneAt: now - 5000 });   // 끝나면 빠지는 목록 — 숨기고, 목록을 새로 가져올 때까지 둔다
  assert.equal(T.plTrackUpdate(), true); assert.equal(T.plTrackHidden('p', leave, { id: 'i1' }), true);
  setup(stay, [run(stay, done)], { run: 'r1', said: 'done', doneAt: now - 5000 });   // 늘 남는 목록 — 결과 줄만 지운다
  assert.equal(T.plTrackUpdate(), true); assert.deepEqual(PL.track, {});

  // 카드 보기 — 결과 1.2초 → 밀려 나가는 그림(자리 접기) → 숨김 + 되돌리기 토스트(undo_for에 든 것만)
  const cards = { name: '카드', start: '담기', starts: ['담기', '적용'], view: 'cards', undo: '되돌리기', undo_for: '담기' };
  setup(cards, [run(cards, done)], { run: 'r1', said: 'done', doneAt: now - 1300, doneMs: 1200 });
  const tc = Object.values(PL.track)[0];
  assert.equal(T.plTrackUpdate(), true); assert.ok(tc.leaving); assert.equal(tc.hidden, undefined); assert.equal(folded.length, 1);
  tc.leaving = now - T.PL_LEAVE_MS - 10;
  assert.equal(T.plTrackUpdate(), true); assert.equal(tc.hidden, true); assert.deepEqual(toasts, [['담기 · 예시', '되돌리기']]);
  setup(cards, [run(cards, { ...done, workflow: '적용' })], { run: 'r1', workflow: '적용', said: 'done', doneAt: now - 1300, doneMs: 1200, leaving: now - 1000 });
  T.plTrackUpdate(); assert.equal(toasts.length, 1);   // 되돌릴 수 없는 워크플로우는 토스트 없이
  setup(cards, [run(cards, done)], { run: 'r1', said: 'done', doneAt: now - 1300, doneMs: 1200, stay: true });   // 되돌린 카드는 끝나도 남는다
  assert.equal(T.plTrackUpdate(), true); assert.deepEqual(PL.track, {});
});

test('목록의 tab — 탭 이름을 받고 20자를 넘으면 막는다', () => {
  const files = tab => [{ path: 'plugin.md', size: 1, text: '---\npkm_plugin: 1\nid: tab-demo\nname: 탭\nversion: 0.1.0\npermissions:\n  bundled: [scripts/a.mjs]\n---\n탭' }, { path: 'scripts/a.mjs', size: 1, text: '' },
    { path: 'feeds/f.md', size: 1, text: `## 낼 것\n- run: scripts/a.mjs\n\n## 낸 것\n- run: scripts/a.mjs\n- tab: ${tab}\n` }];
  const ok = P.validate(files('낸 것·뺀 것'));
  assert.equal(ok.ok, true, ok.errors.join());
  assert.deepEqual(ok.feeds.map(f => f.tab), [undefined, '낸 것·뺀 것']);
  assert.match(P.validate(files('가'.repeat(21))).errors.join('\n'), /낸 것: tab은 탭 이름 20자까지예요/);
});

test('목록의 group — fold·open만 받고, 카드 보기·controls와는 막는다', () => {
  const files = extra => [{ path: 'plugin.md', size: 1, text: '---\npkm_plugin: 1\nid: group-demo\nname: 묶음\nversion: 0.1.0\npermissions:\n  bundled: [scripts/a.mjs]\n---\n묶음' }, { path: 'scripts/a.mjs', size: 1, text: '' },
    { path: 'workflows/w.md', size: 1, text: '## 신청\n- [a] 신청 · script: scripts/a.mjs\n' },
    { path: 'feeds/f.md', size: 1, text: `## 그냥\n- run: scripts/a.mjs\n\n## 미신청\n- run: scripts/a.mjs\n${extra}\n` }];
  const ok = P.validate(files('- group: fold'));
  assert.equal(ok.ok, true, ok.errors.join());
  assert.deepEqual(ok.feeds.map(f => f.group), [undefined, 'fold']);
  assert.equal('group' in ok.feeds[0], false);   // 없으면 키도 없다
  assert.equal(P.validate(files('- group: open\n- start: 신청\n- view: inline')).ok, true);
  assert.match(P.validate(files('- group: yes')).errors.join('\n'), /미신청: group은 fold 또는 open/);
  assert.match(P.validate(files('- group: fold\n- start: 신청\n- view: cards')).errors.join('\n'), /미신청: group은 view: cards·controls와 함께 쓰지 않아요/);
  assert.match(P.validate(files('- group: fold\n- start: 신청\n- view: inline\n- controls: project')).errors.join('\n'), /group은 view: cards·controls와 함께 쓰지 않아요/);
});

test('목록 묶음 — 처음 나온 순서로 묶고, 빈 group은 맨 위에, 내 확인·멈춤을 글로 세고, 찾는 중엔 맞는 묶음만 펼친다', () => {
  const app = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const fn = name => { const i = app.indexOf(`function ${name}(`); let d = 0, j = app.indexOf('){', i) + 1; for (; j < app.length; j++){ if (app[j] === '{') d++; else if (app[j] === '}' && --d === 0) break; } return app.slice(i, j + 1); };
  const line = name => app.match(new RegExp(`const ${name} = [^\\n]+`))[0];
  const saved = { 'pkm:v1:tg:개인:plg:p:미신청:식품': true }, PL = { sent: { r3: 1 } };
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const G = new Function('PL', 'LS', 'S', 'esc', `${line('plList')}\n${line('plBadge')}\n${line('plFindText')}\n${line('plFindHit')}\n${line('plGroupId')}\n${fn('plGrouped')}\nreturn plGrouped;`)(
    PL, { get: (k, d) => k in saved ? saved[k] : d }, { profile: '개인' }, esc);
  const it = (id, group, title = id) => ({ id, title, ...(group ? { group } : {}) });
  const rows = [it('a', '리빙'), it('b', ''), it('c', '식품', '김치'), it('d', '리빙'), it('e', '<b>뷰티</b>')].map(x => ({ it: x, html: `<li>${x.id}</li>` }));
  const runs = [{ id: 'r1', item: { id: 'a' }, status: 'input' }, { id: 'r0', item: { id: 'a' }, status: 'stopped' }, { id: 'r2', item: { id: 'd' }, status: 'stopped' },
    { id: 'r3', item: { id: 'c' }, status: 'input' }, { id: 'r4', item: { id: 'e' }, status: 'canceled' }];
  const html = G('p', { name: '미신청', group: 'fold' }, rows, runs);
  assert.ok(html.startsWith('<ul class="list"><li>b</li></ul>'), '빈 group은 묶음 없이 맨 위');
  assert.deepEqual([...html.matchAll(/<summary id="(plg-\w+)">([^<]*) <span class="count">(\d+)<\/span>/g)].map(m => [m[2], m[3]]), [['리빙', '2'], ['식품', '1'], ['&lt;b>뷰티&lt;/b>', '1']]);
  assert.match(html, /<li>a<\/li><li>d<\/li>/);   // 묶음 안은 받은 순서
  assert.match(html, /리빙 <span class="count">2<\/span><span class="badge pl-wait">내 확인 1<\/span><span class="badge pl-bad">멈춤 1<\/span><\/summary>/);   // 항목마다 가장 새 실행만
  assert.doesNotMatch(html.split('식품')[1].split('</summary>')[0], /내 확인/, '보낸 답은 세지 않는다');
  assert.match(html, /<details class="more pl-group" data-tg="plg:p:미신청:리빙"><summary/, 'fold는 접힌 채');
  assert.match(html, /data-tg="plg:p:미신청:식품" open>/, '펼친 상태는 저장한 대로');
  assert.equal(html, G('p', { name: '미신청', group: 'fold' }, rows, runs), 'summary id는 다시 그려도 같다');
  assert.match(G('p', { name: '미신청', group: 'open' }, rows, []), /data-tg="plg:p:미신청:리빙" data-def="1" open>/);
  const found = G('p', { name: '미신청', group: 'fold' }, rows, [], '김치', 'list pl-ilist');
  assert.match(found, /data-tg="plg:p:미신청:식품" data-finding="1" open>/);
  assert.match(found, /data-tg="plg:p:미신청:리빙" data-finding="1" hidden>/);
  assert.ok(found.startsWith('<ul class="list pl-ilist"><li>b</li></ul>'));
  assert.equal(G('p', { name: '미신청', group: 'fold' }, rows.slice(1, 2), []), '<ul class="list"><li>b</li></ul>');
});

test('목록 항목의 사람 줄(people) — 이름이 있는 것만 20명까지, 머리글자는 없으면 이름 첫 글자, 떠난 사람·상세', () => {
  assert.equal(P.normPeople(null), null); assert.equal(P.normPeople([{ value: '+1' }, 3]), null);
  assert.deepEqual(P.normPeople([{ name: 'G_1234567', initial: '67', value: '-6.3억', sub: '11,826판', badge: '균형형', tone: 'down', x: 1 }, { name: '하늘별', tone: 'red' }]),
    [{ name: 'G_1234567', initial: '67', value: '-6.3억', sub: '11,826판', badge: '균형형', tone: 'down' }, { name: '하늘별', initial: '하' }]);
  assert.equal(P.normPeople(Array.from({ length: 25 }, (_, i) => ({ name: 'p' + i }))).length, 20);
  // 떠난 사람(muted)·누르면 펼치는 상세(detail: stats·lines) — 빈 상세는 버림
  assert.deepEqual(P.normPeople([{ name: '하늘별', muted: true, detail: { stats: [{ label: '결과', value: '+3bb' }], lines: ['SB 올인 52% (방 47%)', ''] } }, { name: '달빛', muted: 'yes', detail: { lines: [] } }]),
    [{ name: '하늘별', initial: '하', muted: true, detail: { stats: [{ label: '결과', value: '+3bb' }], lines: ['SB 올인 52% (방 47%)'] } }, { name: '달빛', initial: '달' }]);
});

test('목록 항목의 숫자 칸(stats) — 라벨·값이 있는 것만 12개까지, bar는 -1~1로 자르고 to(같은 목록 항목)는 다듬어 둔다', () => {
  assert.equal(P.normStats(null), null); assert.equal(P.normStats([{ label: '운' }, { value: '+1' }, 3]), null);
  assert.deepEqual(P.normStats([{ label: '운 빼면', value: '+14.2bb', sub: '100판당 +11', bar: 0.4, x: 1 }, { label: '운', value: '-46bb', bar: -3 }, { label: '기대', value: '-3.7', bar: '' }]),
    [{ label: '운 빼면', value: '+14.2bb', sub: '100판당 +11', bar: 0.4 }, { label: '운', value: '-46bb', bar: -1 }, { label: '기대', value: '-3.7' }]);
  assert.equal(P.normStats(Array.from({ length: 15 }, (_, i) => ({ label: 'a' + i, value: String(i) }))).length, 12);
  assert.deepEqual(P.normStats([{ label: '초보 [13]', value: '+250만', to: ' AoF 초보 [13] ' }, { label: '중수 [2]', value: '-1억', to: '' }]),
    [{ label: '초보 [13]', value: '+250만', to: 'AoF 초보 [13]' }, { label: '중수 [2]', value: '-1억' }]);
});

test('펼치는 줄 조각(parts) — 글·자리 알약·카드 칩, 꼴이 틀린 카드는 버림', () => {
  const f = P.normFold({ rows: [{ text: '09:36 CO A♦Q♠ 올인 → BB 나 A♥8♣ 콜', parts: ['09:36', { tag: 'CO' }, { cards: 'Ad  Qs' }, '→', { tag: 'BB', mark: true }, { cards: 'Ah 8c', mark: true }, '27%', { cards: 'Zz 1x' }, { cards: '??' }, { tag: '' }, 5] }] });
  assert.deepEqual(f.rows[0].parts, ['09:36', { tag: 'CO' }, { cards: 'Ad Qs' }, '→', { tag: 'BB', mark: true }, { cards: 'Ah 8c', mark: true }, '27%', { cards: '??' }]);
  assert.equal(P.normFold({ rows: [{ text: 'x', parts: [] }] }).rows[0].parts, undefined);
});

test('목록 항목 아래 펼치는 줄(fold) — 빈 줄은 버리고 10줄·200자까지, tone은 up|down만', () => {
  assert.equal(P.normFold(null), null); assert.equal(P.normFold({ rows: [] }), null); assert.equal(P.normFold({ rows: [{ text: '  ' }, null, 'x'] }), null);
  assert.deepEqual(P.normFold({ label: '최근 올인 2판', open: true, rows: [{ text: '09:36 CO 나 A♣J♠ 올인 → SB 상대 A♥7♦ 콜 · +10.6bb', sub: '보드 6♠ 6♣', tone: 'up', x: 1 }, { text: '둘째', tone: 'red', sub: '' }] }),
    { label: '최근 올인 2판', open: true, rows: [{ text: '09:36 CO 나 A♣J♠ 올인 → SB 상대 A♥7♦ 콜 · +10.6bb', sub: '보드 6♠ 6♣', tone: 'up' }, { text: '둘째' }] });
  const f = P.normFold({ open: 'yes', rows: Array.from({ length: 12 }, (_, i) => ({ text: 'x'.repeat(300) + i })) });
  assert.deepEqual([f.label, 'open' in f, f.rows.length, f.rows[0].text.length], ['10줄 더 보기', false, 10, 200]);
});

test('목록 항목의 그래프(chart) — 숫자나 { t, v } 점을 받고, 0을 포함한 자리로 바꾼다', () => {
  assert.equal(P.normChart(null), null); assert.equal(P.normChart({ points: [1] }), null); assert.equal(P.normChart({ points: ['a', {}, { v: '' }] }), null);
  const c = P.normChart({ label: '누적 손익', unit: '원', signed: true, points: [{ t: '2026-11-01T00:00:00Z', v: 0 }, { t: '2026-11-02T00:00:00Z', v: '100' }, { t: 'x', v: NaN }, { t: '2026-11-04T00:00:00Z', v: -100 }], extra: 1 });
  assert.deepEqual(c, { label: '누적 손익', unit: '원', signed: true, points: [{ t: '2026-11-01T00:00:00.000Z', v: 0 }, { t: '2026-11-02T00:00:00.000Z', v: 100 }, { t: '2026-11-04T00:00:00.000Z', v: -100 }] });
  assert.equal(P.normChart({ points: Array.from({ length: 300 }, (_, i) => i) }).points.length, 200);
  const g = P.chartGeom(c);
  assert.deepEqual([g.timed, g.min, g.max, g.zero], [true, -100, 100, 0.5]);
  assert.deepEqual(g.pts.map(p => [Math.round(p.x * 1000) / 1000, p.y]), [[0, 0.5], [0.333, 0], [1, 1]], '가로는 시각 간격대로');
  // 기준선과 0을 넣지 않는 세로축 — 가격과 조건 값을 한 그래프에
  const pr = P.normChart({ zero: false, points: [100, 110, 105], lines: [{ label: '위', values: [120, 120, 120] }, { label: '아래', values: [null, 90, 90] }, { label: '길이 틀림', values: [1] }, { label: '빈 선', values: [null, null, null] }] });
  assert.deepEqual([pr.zero, pr.lines.map(l => l.label), pr.lines[1].values], [false, ['위', '아래'], [null, 90, 90]]);
  const pg = P.chartGeom(pr);
  assert.equal(pg.zero, null); assert.deepEqual([pg.min, pg.max], [100, 110]);
  assert.ok(pg.lines[0][0].y < pg.pts[1].y && pg.pts[0].y < pg.lines[1][1].y, '위 선은 값보다 위, 아래 선은 값보다 아래에 그려진다');
  assert.ok(pg.lines[0][0].y > 0 && pg.lines[1][1].y < 1, '위아래 여유'); assert.equal(pg.lines[1][0], null);
  assert.equal(P.normChart({ points: [1, 'x', 3], lines: [{ label: '선', values: [1, 2, 3] }] }).lines, undefined, '버린 점이 있으면 자리가 어긋나므로 선도 버린다');
  const flat = P.chartGeom(P.normChart({ points: [5, 5, 10] }));
  assert.deepEqual([flat.timed, flat.zero, flat.pts.map(p => p.x), flat.pts.map(p => p.y)], [false, 1, [0, 0.5, 1], [0.5, 0.5, 0]], '시각이 없으면 순서대로, 0이 바닥');
});

test('레인지 표 — 핸드 표기를 169칸으로 풀고, 틀린 조각은 설치를 막는다', () => {
  const man = '---\npkm_plugin: 1\nid: rg-test\nname: 레인지\nversion: 0.1.0\n---\n';
  const files = body => [{ path: 'plugin.md', size: 1, text: man }, { path: 'ranges/r.md', size: 1, text: body }];
  const good = P.validate(files('## 오픈\n앞이 다 접었을 때.\n- pick: 포지션\n- mark: 오픈\n\n### UTG\n66+, A2s+,\nKQo\n\n### BTN\n22+, AK\n'));
  assert.deepEqual(good.errors, []); assert.deepEqual(good.warnings, []);
  assert.deepEqual(good.ranges, [{ name: '오픈', file: 'ranges/r.md', description: '앞이 다 접었을 때.', pick: '포지션', mark: '오픈', note: '',
    spots: [{ name: 'UTG', text: '66+, A2s+, KQo' }, { name: 'BTN', text: '22+, AK' }] }]);
  const h = t => P.parseHands(t);
  assert.deepEqual(h('TT+').hands, ['AA', 'KK', 'QQ', 'JJ', 'TT']);
  assert.deepEqual(h('KTs+').hands, ['KQs', 'KJs', 'KTs']);
  assert.deepEqual(h('A5s-A2s, 87o').hands, ['A5s', 'A4s', 'A3s', 'A2s', '87o']);
  assert.deepEqual(h('99-77').hands, ['99', '88', '77']);
  assert.deepEqual(h('ak').hands, ['AKs', 'AKo']);
  assert.equal(h('22+, A2s+, A2o+').combos, 13 * 6 + 12 * 4 + 12 * 12);
  assert.equal(h('22+, A2+, K2+, Q2+, J2+, T2+, 92+, 82+, 72+, 62+, 52+, 42+, 32').combos, P.HAND_COMBOS);
  assert.deepEqual(h('KAs, 77s, AKx, A5s-K2s, A5s-A2o').bad, ['KAs', '77s', 'AKx', 'A5s-K2s', 'A5s-A2o']);
  assert.match(P.validate(files('## 오픈\n### UTG\n66+, ZZ\n')).errors.join(), /읽지 못한 핸드 "ZZ"/);
  assert.match(P.validate(files('## 오픈\n- pick: 포지션\n')).errors.join(), /고를 것이 없어요/);
  assert.match(P.validate(files('## 오픈\n### UTG\nAA\n### UTG\nKK\n')).errors.join(), /이름이 겹쳐요/);
  // 두 번 고르기 — then이 있으면 이름은 "첫째 / 둘째"
  const two = P.validate(files('## 3벳\n- pick: 오픈한 자리\n- then: 내 자리\n- title: {a} 오픈 → {b} 3벳\n- mark: 3벳\n- rest: 콜 또는 폴드\n### UTG / BTN\nQQ+\n### UTG/BB\nKK+\n### CO  /  BB\nAA\n'));
  assert.deepEqual(two.errors, []);
  assert.deepEqual(two.ranges[0].spots, [{ name: 'UTG / BTN', a: 'UTG', b: 'BTN', text: 'QQ+' }, { name: 'UTG / BB', a: 'UTG', b: 'BB', text: 'KK+' }, { name: 'CO / BB', a: 'CO', b: 'BB', text: 'AA' }]);
  assert.equal(two.ranges[0].then, '내 자리'); assert.equal(two.ranges[0].title, '{a} 오픈 → {b} 3벳'); assert.equal(two.ranges[0].rest, '콜 또는 폴드');
  assert.match(P.validate(files('## 3벳\n- then: 내 자리\n### UTG\nAA\n')).errors.join(), /"첫째 \/ 둘째" 꼴/);
  assert.match(P.validate(files('## 3벳\n- title: {a} → {b}\n### UTG\nAA\n')).errors.join(), /title은 then이 있을 때만/);
  assert.match(P.validate(files('## 3벳\n- then: 내 자리\n### UTG / BB\nAA\n### UTG /  BB\nKK\n')).errors.join(), /이름이 겹쳐요/);
  const bundled = P.validate(['plugin.md', 'ranges/레인지.md'].map(p => { const text = fs.readFileSync(new URL(`../plugins/holdem-ranges/${p}`, import.meta.url), 'utf8'); return { path: p, size: text.length, text }; }));
  assert.equal(bundled.ok, true, bundled.errors.join('\n'));
  assert.deepEqual(bundled.ranges[0].spots.map(sp => [sp.name, P.parseHands(sp.text).combos]), [['UTG', 178], ['UTG+1', 204], ['LJ', 238], ['HJ', 298], ['CO', 374], ['BTN', 582], ['SB', 574]]);
  // 3벳: 오픈한 자리 뒤의 모든 자리(7+6+…+1 = 28)가 있다
  const pos = ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
  assert.deepEqual(bundled.ranges[1].spots.map(sp => sp.name), pos.flatMap((a, i) => pos.slice(i + 1).map(b => `${a} / ${b}`)));
  // AOF(올인폴드.md): find로 자리별 표에 합친다 — 올인은 CO·BTN·SB, 콜은 앞 자리 → 뒤 자리 6가지. 같은 칸 수
  const aof = P.validate(['plugin.md', 'ranges/올인폴드.md'].map(p => { const text = fs.readFileSync(new URL(`../plugins/holdem-ranges/${p}`, import.meta.url), 'utf8'); return { path: p, size: text.length, text }; }));
  assert.equal(aof.ok, true, aof.errors.join('\n'));
  assert.deepEqual(aof.ranges.map(r => r.find), ['오픈 가능', '콜(이니셜 레이저)']);
  assert.deepEqual([...new Set(aof.ranges[1].spots.map(sp => sp.b))], ['CO→BTN', 'CO→SB', 'CO→BB', 'BTN→SB', 'BTN→BB', 'SB→BB']);
  assert.match(P.validate(files('## 표\n- find: 열 이름이 열두 자를 넘는 아주 긴 이름\n### CO\nAA\n')).errors.join(), /find는 12자까지/);
  assert.deepEqual(bundled.ranges.map(r => [r.find, !!r.find_vs]), [['오픈 가능', false], ['3벳(이니셜 레이저)', true]]);
  assert.match(P.validate(files('## 표\n- find: 열\n- find_vs: 첫째\n### CO\nAA\n')).errors.join(), /find_vs는/);
});
