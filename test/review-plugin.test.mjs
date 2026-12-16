// 코드 리뷰 플러그인의 AI 리뷰 — 가짜 GitHub·가짜 AI 서버로: diff 줄 번호·뺄 파일, 스키마로 묻기, 판정 정리, 승인은 검토한 커밋에만, 새 커밋이면 다시
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
const exec = (args) => new Promise(r => execFile(process.execPath, args, { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: 'ghp_test' } }, (e, out) => r(out)));

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-review-'));
Object.assign(process.env, { PKM_HOME: path.join(T, 'home'), PKM_HOST_NAME: '회사맥', PKM_RUNNER_TICK: '999999' });
const DATA = path.join(T, 'data'), P = '회사', ID = 'github-reviews', FEED = '나한테 요청된 리뷰';
fs.mkdirSync(path.join(DATA, P), { recursive: true });

// 가짜 GitHub — PR 하나(o/web#7). 승인하면 리뷰 요청에서 빠진다
const GH = { head: 'a'.repeat(40), requested: true, posted: [], big: false, author: 'kim', inline: [], issue: [], said: [], merged: false, commits: [] };
const BIG = '@@ -0,0 +1,2000 @@\n' + Array.from({ length: 2000 }, (_, i) => `+export const value${i} = '${'x'.repeat(24)}';`).join('\n');   // 64KB가 넘는 diff
const PATCH = '@@ -10,3 +10,4 @@ function A(){\n   const a = 1;\n-  old();\n+  el.innerHTML = props.html;\n+  track(a);\n   return a;';
const gh = http.createServer(async (req, res) => {
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  if (req.headers.authorization !== 'Bearer ghp_test') return send(401, {});
  let body = ''; for await (const c of req) body += c;
  const u = new URL(req.url, 'http://x'), p = u.pathname.replace(/^\/api\/v3/, '');
  const pr = { html_url: 'http://gh/o/web/pull/7', number: 7, title: 'XSS 고치기', state: GH.merged ? 'closed' : 'open', merged_at: GH.merged ? '2026-12-02T00:00:00Z' : null, closed_at: GH.merged ? '2026-12-02T00:00:00Z' : null, user: { login: GH.author }, created_at: '2026-10-26T00:00:00Z', updated_at: '2026-10-26T00:00:00Z',
    additions: 2, deletions: 1, head: { sha: GH.head, ref: 'feature/x', repo: { full_name: 'o/web' } }, requested_reviewers: [], body: '설명' };
  if (p === '/user') return send(200, { login: 'me' });
  if (p === '/search/issues'){
    const q = u.searchParams.get('q');
    return send(200, { items: (q.includes('review-requested:me') && GH.requested) || (q.includes(' author:me') && !q.includes('-author:me') && GH.author === 'me') ? [{ id: 1, number: 7, title: pr.title, html_url: pr.html_url, repository_url: 'http://gh/api/v3/repos/o/web' }] : [] });
  }
  if (p === '/repos/o/web/pulls/7') return send(200, pr);
  if (p === '/repos/o/web/pulls/7/files') return send(200, u.searchParams.get('page') === '1' ? [
    { filename: 'src/A.tsx', status: 'modified', patch: PATCH },
    { filename: 'package-lock.json', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
    { filename: 'src/icon.svg', status: 'added', patch: '@@ -0,0 +1 @@\n+<svg/>' }, ...(GH.big ? [{ filename: 'src/Big.ts', status: 'added', patch: BIG }] : [])] : []);
  if (p === '/repos/o/web/pulls/7/reviews' && req.method === 'POST'){ GH.posted.push(JSON.parse(body)); GH.requested = false; return send(200, { id: 1 }); }
  if (p === '/repos/o/web/pulls/7/reviews') return send(200, []);
  // 리뷰 올리기: 방금 올린 리뷰의 인라인 코멘트(번호 501부터), 판정: PR 커밋
  if (p === '/repos/o/web/pulls/7/reviews/1/comments') return send(200, ((GH.posted[GH.posted.length - 1] || {}).comments || []).map((c, i) => ({ id: 501 + i, path: c.path, body: c.body, html_url: `http://gh/o/web/pull/7#discussion_r${501 + i}` })));
  if (p === '/repos/o/web/pulls/7/commits') return send(200, GH.commits);
  // 답변 반영: 코멘트 목록, 그 줄 주변 코드, 답글 달기
  if (p === '/repos/o/web/issues/7/comments' && req.method === 'POST'){ GH.said.push({ to: 'issue', ...JSON.parse(body) }); return send(201, { html_url: 'http://gh/o/web/pull/7#issuecomment-9' }); }
  if (p === '/repos/o/web/issues/7/comments') return send(200, GH.issue);
  if (p === '/repos/o/web/pulls/7/comments') return send(200, GH.inline);
  const rp = p.match(/^\/repos\/o\/web\/pulls\/7\/comments\/(\d+)\/replies$/);
  if (rp && req.method === 'POST'){ GH.said.push({ to: Number(rp[1]), ...JSON.parse(body) }); return send(201, { html_url: `http://gh/o/web/pull/7#discussion_r${rp[1]}9` }); }
  if (p === '/repos/o/web/contents/README.md') return send(200, { encoding: 'base64', size: 60, content: Buffer.from('# web\n\nNode.js 24.22.1 이상을 권장합니다.\n끝\n').toString('base64') });
  send(404, { message: p });
});

// 가짜 pkm-ai-server — 스크립트는 그 자리에서 실행, AI는 정해 둔 답(AI_ANSWER)을 구조화된 결과로
const jobs = new Map(), aiCalls = [], secrets = {};
let n = 0, AI_ANSWER = null, CUT = false, AI_MODEL = null;   // CUT: 스크립트 출력을 앞부분만 넘긴다(잘린 출력)
const ai = http.createServer(async (req, res) => {
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  let body = ''; for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/v1/plugins') return req.method === 'POST' ? send(201, { plugin: body }) : send(200, { plugins: [] });
  if (u.pathname === '/v1/secrets') return send(200, { secrets: [] });
  if (u.pathname === '/v1/jobs' && req.method === 'POST'){
    const id = `job${++n}`;
    let job;
    if (body.plugin_script){
      let out = await exec([path.join(body.plugin.root, body.plugin_script), ...body.args]);
      if (CUT && body.args.includes('diff')) out = out.slice(0, 200);
      job = { id, status: 'done', result: { exit_code: 0, stdout: out, stderr: '' } };
    } else { aiCalls.push(body); job = { id, status: 'done', result: { text: '', structured: AI_ANSWER, model: AI_MODEL } }; }
    jobs.set(id, job); return send(201, { job });
  }
  const m = u.pathname.match(/^\/v1\/jobs\/(\w+)$/);
  if (m) return send(200, { job: jobs.get(m[1]) });
  send(404, {});
});

let runner, API;
const SCRIPT = new URL('../plugins/github-reviews/scripts/reviews.mjs', import.meta.url).pathname;
const DIRECT = path.join(T, 'direct'), LEDGER = path.join(DIRECT, '_플러그인', '.data', ID, 'ledger.json');   // 스크립트를 바로 돌릴 때의 장부 자리
const runScript = async args => JSON.parse(await exec([SCRIPT, ...args, `--api=${API}`, `--profile=${DIRECT}`]));
const ledger = (f = LEDGER) => JSON.parse(fs.readFileSync(f, 'utf8')).findings;
before(async () => {
  await Promise.all([new Promise(r => gh.listen(0, '127.0.0.1', r)), new Promise(r => ai.listen(0, '127.0.0.1', r))]);
  API = `http://127.0.0.1:${gh.address().port}/api/v3`;
  const plugins = await import('../server/plugins.js');
  const { createRunner } = await import('../server/runner.js');
  const ins = await plugins.inspect({ local: new URL('../plugins/github-reviews/', import.meta.url).pathname });
  assert.equal(ins.ok, true, ins.errors.join());
  await plugins.install(path.join(DATA, P), ins.stage);
  runner = createRunner({ DATA, listProfiles: async () => [{ name: P }] });
  await runner.setRunner(P, { on: true, ai: { url: `http://127.0.0.1:${ai.address().port}`, token: 'test-token-0123456789' } });
  await runner.setLocal(P, ID, { settings: { github_api: API } });
});
after(() => { gh.close(); ai.close(); fs.rmSync(T, { recursive: true, force: true }); });

const state = async () => (await runner.status(P)).plugins[ID].state;
const runOf = async () => (await state()).runs[0];
async function until(ok){ for (let i = 0; i < 12; i++){ await runner.tick(P); if (ok(await runOf())) return runOf(); } return runOf(); }

test('diff: 새 파일 줄 번호를 붙이고 바꾼 줄 범위를 모으며, 잠금 파일·이미지는 뺀다', async () => {
  const d = await runScript(['diff', '--repo=o/web', '--number=7']);
  assert.equal(d.head, GH.head);
  assert.deepEqual(d._lines, { 'src/A.tsx': [[11, 12]] });
  assert.match(d._diff, /   11│\+  el\.innerHTML = props\.html;/);
  assert.match(d._diff, /     │-  old\(\);/);
  assert.match(d._diff, /   13│   return a;/);
  assert.deepEqual(d.skipped, ['package-lock.json', 'src/icon.svg']);
  assert.match(d.summary, /파일 1개를 봐요 · \+2 −1 · 2개 뺌/);
});

test('decide: 범주 밖·확신 낮은·diff에 없는 파일은 버리고, 남은 게 없으면 큰 문제 없음', async () => {
  const lines = JSON.stringify({ 'src/A.tsx': [[11, 12]] });
  const weak = [{ path: 'src/A.tsx', start_line: 11, end_line: 11, category: 'style', title: '이름', scenario: '', comment: '', confidence: 0.99 },
    { path: 'src/A.tsx', start_line: 11, end_line: 11, category: 'security', title: 'XSS', scenario: '', comment: '', confidence: 0.5 },
    { path: 'src/B.tsx', start_line: 1, end_line: 1, category: 'logic', title: '없는 파일', scenario: '', comment: '', confidence: 0.9 }];
  const ok = await runScript(['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', `--findings=${JSON.stringify(weak)}`, `--lines=${lines}`, '--truncated=false']);
  assert.equal(ok.verdict.tone, 'ok'); assert.equal(ok.ask.choices[0].value, 'approve'); assert.equal(ok.ask.inline, true);
  const bad = await runScript(['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', `--lines=${lines}`, '--truncated=false',
    `--findings=${JSON.stringify([{ path: 'src/A.tsx', start_line: 11, end_line: 12, category: 'security', title: 'innerHTML에 props', scenario: 'html에 스크립트가 오면 실행돼요', comment: 'innerHTML 대신 textContent를 써 주세요.', confidence: 0.9 }])}`]);
  assert.equal(bad.verdict.tone, 'bad');
  const { choose, long, long_label, ...row } = bad.findings[0];
  // 올라갈 글: 제목 → 본문 → 서명(이름을 안 적었으면 GitHub 아이디 앞부분 + bot, 모델을 모르면 AI). 옛 꼴(comment)도 받는다
  assert.deepEqual(row, { where: 'src/A.tsx:11-12', url: `http://127.0.0.1:${gh.address().port}/o/web/blob/${GH.head}/src/A.tsx#L11-L12`, tag: '보안', title: 'innerHTML에 props', text: 'html에 스크립트가 오면 실행돼요', copy: '**innerHTML에 props**\n\ninnerHTML 대신 textContent를 써 주세요.\n\n<sub>me bot - AI</sub>', note: '' });
  assert.equal(long, row.copy); assert.equal(long_label, '올라갈 글 보기');
  assert.match(choose.value, /^skip:[0-9a-f]{10}$/); assert.equal(choose.label, '빼기');
  assert.deepEqual(bad.ask.choices.map(c => c.value), ['post', 'done', 'approve'], '짚은 곳이 있으면 리뷰로 올리기가 먼저');
  assert.ok(bad.ask.choices.find(c => c.value === 'approve').confirm);
});

test('decide: 큰 문제 목록이 파일(@file:)로 와도 읽고, block인데 목록이 없으면 승인을 권하지 않고, AI가 본 범위를 보인다', async () => {
  const lines = JSON.stringify({ 'src/A.tsx': [[11, 12]] }), f = path.join(T, 'findings.json');
  fs.writeFileSync(f, JSON.stringify([{ path: 'src/A.tsx', start_line: 11, end_line: 11, category: 'logic', title: '조건이 뒤집힘', scenario: '로그인한 사람이 막혀요', comment: '조건을 뒤집어 주세요.', confidence: 0.9 }]));
  const viaFile = await runScript(['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', `--findings=@file:${f}`, `--lines=${lines}`, '--truncated=false', '--scope=파일 3개를 봐요 · 1개 뺌', '--rules=API는 services에서만\n이름은 영어로']);
  assert.equal(viaFile.verdict.tone, 'bad'); assert.equal(viaFile.findings.length, 1, '파일로 온 목록을 읽었다');
  assert.match(viaFile.verdict.text, /AI가 본 범위: 파일 3개를 봐요 · 1개 뺌 · 팀 기준 2개 함께 봄/);
  const lost = await runScript(['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', '--findings=', `--lines=${lines}`, '--truncated=false']);
  assert.equal(lost.verdict.tone, 'bad'); assert.equal(lost.ask.choices.find(c => c.value === 'approve').recommended, undefined, '승인을 권하지 않는다');
  assert.ok(lost.ask.choices.find(c => c.value === 'approve').confirm);
});

test('목록 → AI 검토 → 큰 문제 없음 → 승인은 검토한 커밋에, 끝나면 diff는 상태에서 지운다', async () => {
  await runner.act(P, ID, { type: 'refresh', feed: FEED });
  const items = (await state()).feeds[FEED].items;
  assert.equal(items.length, 1); assert.equal(items[0].version, GH.head);
  AI_ANSWER = { verdict: 'ok', summary: 'XSS를 고쳐요', praise: '`innerHTML`을 걷어 내서 입력값이 그대로 실행될 일이 없어졌네요.', findings: [] };
  await runner.act(P, ID, { type: 'start', feed: FEED, item: items[0].id });
  let r = await until(r => r.status === 'input');
  assert.equal(r.status, 'input');
  assert.equal(aiCalls[0].json_schema.properties.verdict.enum.join(), 'ok,block');   // 스키마 파일을 같이 넘긴다
  assert.match(aiCalls[0].prompt, /   11│\+  el\.innerHTML/); assert.match(aiCalls[0].prompt, /제목: XSS 고치기/);
  assert.doesNotMatch(aiCalls[0].prompt, /\{review_rules\}/);   // 비어 있는 설정도 채운다
  const s = r.steps.find(z => z.status === 'input');
  assert.equal(s.ask.inline, true); assert.equal(s.output.verdict.title, '큰 문제 없음');
  // 승인하며 남길 한마디를 먼저 보이고, 말 없이 승인하는 길도 둔다
  const NOTE = '`innerHTML`을 걷어 내서 입력값이 그대로 실행될 일이 없어졌네요. 👍\n\n<sub>me bot - AI</sub>';
  assert.deepEqual(s.output.findings.map(f => [f.where, f.tag, f.title, f.copy]), [['승인하며 남길 말', '한마디', '`innerHTML`을 걷어 내서 입력값이 그대로 실행될 일이 없어졌네요. 👍', NOTE]]);
  assert.deepEqual(s.ask.choices.map(c => c.value), ['approve', 'approve-quiet']); assert.match(s.ask.hint, /한마디와 서명/);
  await runner.act(P, ID, { type: 'answer', run: r.id, step: s.key, value: 'approve' });
  r = await until(r => r.status === 'done');
  assert.equal(r.status, 'done');
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'APPROVE', body: NOTE }]);
  assert.match(r.steps[2].output.outcome.text, /한마디와 서명을 함께 올렸어요/);
  assert.equal(r.steps[2].output.verdict.title, '큰 문제 없음'); assert.equal(r.steps[2].output.outcome.title, '승인함');   // 판정은 그대로 두고 한 일만 더한다
  assert.equal(r.steps[0].output._diff, undefined); assert.equal(r.steps[0].output.head, GH.head);
  await runner.act(P, ID, { type: 'refresh', feed: FEED });
  assert.equal((await state()).feeds[FEED].items.length, 0);   // 승인하면 요청에서 빠진다 — 화면은 칸을 바꾸기 전까지 그 줄을 둔다
});

test('검토한 뒤 새 커밋이 오면 승인하지 않고, 새 버전으로 다시 검토하면 이전 실행은 그만둔다', async () => {
  GH.requested = true; GH.head = 'b'.repeat(40); GH.posted = [];
  await runner.act(P, ID, { type: 'refresh', feed: FEED });
  const it = (await state()).feeds[FEED].items[0];
  AI_ANSWER = { verdict: 'block', summary: '위험', praise: '테스트를 함께 고쳐 주셨네요.', findings: [{ path: 'src/A.tsx', start_line: 11, end_line: 11, category: 'security', title: 'XSS', scenario: '스크립트 실행', steps: ['글 입력', '스크립트 실행'], why: '`innerHTML`에 그대로 넣어요.', fix: '`textContent`로 바꿔 주세요.', confidence: 0.95 }] };
  AI_MODEL = 'claude-fable-5-2';
  await runner.act(P, ID, { type: 'start', feed: FEED, item: it.id });
  let r = await until(r => r.status === 'input');
  AI_MODEL = null;
  const s = r.steps.find(z => z.status === 'input');
  assert.equal(s.output.findings.length, 1); assert.equal(s.output.verdict.tone, 'bad');
  // AI 단계가 쓴 모델이 다음 단계로 넘어가 서명이 된다(이름을 안 적었으면 GitHub 아이디 앞부분 + bot)
  assert.equal(r.steps[1].output._model, 'claude-fable-5-2');
  assert.match(s.output.findings[0].copy, /^\*\*XSS\*\*\n\n```mermaid\n%%\{init[^\n]*\n\s*flowchart LR\n  s0\("글 입력"\) --> s1\("스크립트 실행"\):::bad\n[\s\S]*\n\n`innerHTML`에 그대로 넣어요\.\n\n`textContent`로 바꿔 주세요\.\n\n<sub>me bot - Claude Fable 5\.2<\/sub>$/);
  GH.head = 'c'.repeat(40);   // 그 사이 push
  await runner.act(P, ID, { type: 'answer', run: r.id, step: s.key, value: 'approve' });
  r = await until(r => r.status === 'stopped');
  assert.equal(r.status, 'stopped'); assert.match(r.steps[2].error, /새 커밋이 올라왔어요/); assert.equal(GH.posted.length, 0);
  await runner.act(P, ID, { type: 'refresh', feed: FEED });
  await runner.act(P, ID, { type: 'start', feed: FEED, item: it.id });
  const runs = (await state()).runs;
  assert.equal(runs[0].item.version, 'c'.repeat(40)); assert.equal(runs[1].status, 'canceled');
  await assert.rejects(runner.act(P, ID, { type: 'start', feed: FEED, item: it.id }), /이미 진행 중/);
});

// 답변 반영 — 스크립트 단위: 대화 모으기 → 판단 정리 → 작업 폴더 → (에이전트 자리에 손으로 커밋) → 올리고 답글
test('답변 살펴보기: 답할 말과 주변 코드를 모으고, 타당한 의견만 반영 버튼을 주며, 내 PR이 아니면 답글 제안으로 낮춘다', async () => {
  GH.author = 'me';
  GH.inline = [{ id: 31, user: { login: 'lee' }, created_at: '2026-11-30T01:00:00Z', body: 'README.md가 24.22.1로 남아 있는데 같이 수정해주심 좋을 것 같습니다', path: 'README.md', line: 3, diff_hunk: '@@ -1,3 +1,3 @@\n-old\n+new', html_url: 'http://gh/o/web/pull/7#discussion_r31' }];
  GH.issue = [{ id: 41, user: { login: 'park' }, created_at: '2026-11-30T02:00:00Z', body: '이 변경은 배포 일정이 언제인가요?', html_url: 'http://gh/o/web/pull/7#issuecomment-41' },
    { id: 42, user: { login: 'lee' }, created_at: '2026-11-30T03:00:00Z', body: 'LGTM 👍', html_url: 'http://gh/o/web/pull/7#issuecomment-42' }];
  const th = await runScript(['thread', '--repo=o/web', '--number=7']);
  assert.equal(th.open, true); assert.equal(th.mine, true); assert.equal(th.branch, 'feature/x');
  assert.deepEqual(th._comments.map(c => [c.id, c.type, c.who, c.path, c.line, c.root]), [['c1', 'inline', 'lee', 'README.md', 3, 31], ['c2', 'issue', 'park', '', null, null]], '박수(LGTM)는 뺀다');
  assert.match(th._context, /### c1 · lee · 인라인 · README\.md:3/);
  assert.match(th._context, /    3│▶Node\.js 24\.22\.1 이상을 권장합니다\./, '코멘트가 달린 줄 주변의 지금 코드를 함께 넘긴다');

  const items = JSON.stringify([{ id: 'c1', gist: 'README의 Node 버전 표기도 올려 달라', stance: 'apply', reason: '.nvmrc와 어긋난다', change: 'README.md 3번째 줄의 24.22.1을 24.22.3으로', reply: 'README도 24.22.3으로 맞췄습니다.', edits: [{ path: 'README.md', before: 'Node.js 24.22.1 이상을 권장합니다.', after: 'Node.js 24.22.3 이상을 권장합니다.' }, { path: 'docs/x.md', before: '없는 줄', after: '새 줄' }] },
    { id: 'c2', gist: '배포 일정을 묻는다', stance: 'reply', reason: '질문이라 답하면 된다', change: '', reply: '다음 정기 배포에 나갑니다.' }]);
  assert.deepEqual(th._src['README.md'].map(x => x.start), [1]);
  const base = ['plan', '--repo=o/web', '--number=7', `--comments=${JSON.stringify(th._comments)}`, `--src=${JSON.stringify(th._src)}`, `--items=${items}`, '--summary=README만 고치면 돼요'];
  const ask = await runScript([...base, '--mine=true']);
  assert.equal(ask.verdict.title, '반영할 의견 1개 · 답글만 달 것 1개');
  assert.deepEqual(ask.ask.choices.map(c => c.value), ['apply', 'done']);
  assert.match(ask.ask.choices[0].confirm, /커밋 하나를 올리고/);
  assert.deepEqual(ask.findings.map(f => [f.where, f.tag, f.copy]), [['README.md:3', '반영 제안', undefined], ['대화', '답글 제안', '다음 정기 배포에 나갑니다.']], '답글만 달 것만 초안을 밖에 둔다');
  // 한눈에: 요약(제목) → 판단 한 줄. 원문·고칠 것·달 답글은 접어 둔다
  assert.equal(ask.findings[0].title, 'README의 Node 버전 표기도 올려 달라'); assert.equal(ask.findings[0].text, '판단: .nvmrc와 어긋난다');
  assert.equal(ask.findings[0].long, 'lee의 말\nREADME.md가 24.22.1로 남아 있는데 같이 수정해주심 좋을 것 같습니다\n\n고칠 것\nREADME.md 3번째 줄의 24.22.1을 24.22.3으로\n\n반영한 뒤 달 답글\nREADME도 24.22.3으로 맞췄습니다.');
  assert.equal(ask.findings[1].long, 'park의 말\n이 변경은 배포 일정이 언제인가요?');
  // 바꿀 코드는 diff로 — 지금 코드에 있는 줄이면 줄 번호를, 없으면 못 찾았다고 알린다
  assert.equal(ask.findings[0].diff, ['--- README.md', '@@ 3번째 줄부터 @@', '-Node.js 24.22.1 이상을 권장합니다.', '+Node.js 24.22.3 이상을 권장합니다.',
    '--- docs/x.md', '@@ 지금 코드에서 이 줄을 찾지 못했어요 @@', '-없는 줄', '+새 줄'].join('\n'));
  assert.equal(ask.findings[0].note, '지금 코드와 다를 수 있어요'); assert.equal(ask.findings[1].diff, undefined);
  const go = await runScript([...base, '--mine=true', '--answer=apply']);
  assert.equal(go.apply, true); assert.equal(go.ids, 'c1'); assert.equal(go.ask, undefined);
  assert.match(go._todo, /1\. \[id: c1\] README\.md:3 — lee의 의견\n   의견: README\.md가 24\.22\.1로[\s\S]*고칠 것: README\.md 3번째 줄/);
  assert.match(go._todo, /답글 초안\(실제로 반영한 내용에 맞게 고쳐 쓴다\): README도 24\.22\.3으로 맞췄습니다\./, '에이전트가 실제 결과에 맞춰 고쳐 쓰도록 초안을 함께 넘긴다');
  assert.match(go._todo, /README\.md 3번째 줄부터\n     지금:\n       Node\.js 24\.22\.1 이상을 권장합니다\.\n     바꾼 뒤:\n       Node\.js 24\.22\.3 이상을 권장합니다\./);
  assert.deepEqual(go._replies.map(r => [r.id, r.type, r.root, r.reply]), [['c1', 'inline', 31, 'README도 24.22.3으로 맞췄습니다.']]);
  assert.equal((await runScript([...base, '--mine=true', '--answer=done'])).apply, false);
  // 내 PR이 아니면 코드를 고치지 않는다 — 반영 제안도 답글 제안으로
  const other = await runScript([...base, '--mine=false']);
  assert.deepEqual(other.findings.map(f => f.tag), ['답글 제안', '답글 제안']);
  assert.deepEqual(other.ask.choices.map(c => c.value), ['done']);
  GH.author = 'kim'; GH.inline = []; GH.issue = [];
});

test('답변 반영: PR 브랜치 끝을 떼어 낸 작업 폴더에서 만든 커밋을 올리고, 커밋 번호와 함께 답글을 단다', async () => {
  const { execFileSync } = await import('node:child_process');
  const sh = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  const bare = path.join(T, 'origin.git'), repo = path.join(T, 'code', 'web'), wts = path.join(T, 'wts'), url = 'http://127.0.0.1/o/web.git';
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', bare]);
  sh(repo, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'README.md'), 'Node.js 24.22.1\n');
  sh(repo, 'add', '.'); sh(repo, 'commit', '-q', '-m', 'base'); sh(repo, 'checkout', '-q', '-b', 'feature/x');
  sh(repo, 'remote', 'add', 'origin', url); sh(repo, 'config', `url.${bare}.insteadOf`, url);
  sh(repo, 'push', '-q', 'origin', 'feature/x'); sh(repo, 'checkout', '-q', 'main');   // 내 체크아웃은 다른 브랜치에 있다
  fs.mkdirSync(path.join(repo, 'node_modules', 'x'), { recursive: true });   // 받아 둔 패키지 — 작업 폴더에 이어 둔다
  GH.head = sh(repo, 'rev-parse', 'feature/x'); GH.author = 'me'; GH.said = [];
  const args = ['--repo=o/web', '--number=7', `--worktrees=${wts}`];
  assert.match((await runScript(['worktree', ...args, `--projects=${path.join(T, 'nope')}`])).error, /저장소 폴더를 찾지 못했어요/);
  const wt = await runScript(['worktree', ...args, `--projects=${path.join(T, 'code')}/*`]);
  assert.equal(wt.path, path.join(wts, 'web-pr7')); assert.equal(wt.branch, 'feature/x'); assert.equal(wt.base, GH.head);
  assert.equal(sh(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', '브랜치를 체크아웃하지 않고 떼어 놓는다');
  assert.equal(fs.lstatSync(path.join(wt.path, 'node_modules')).isSymbolicLink(), true, '설치 없이 검사를 돌릴 수 있게 node_modules를 이어 둔다');
  assert.match(wt.summary, /node_modules 이어 둠/);
  const replies = JSON.stringify([{ id: 'c1', type: 'inline', cid: 31, root: 31, who: 'lee', url: 'http://gh/x', quote: 'README도 고쳐 주세요', reply: 'README도 24.22.3으로 맞췄습니다.' },
    { id: 'c2', type: 'issue', cid: 41, root: null, who: 'park', url: 'http://gh/y', quote: '사진·후기 탭 둘 다 부탁', reply: '사진·후기 탭 둘 다 고쳤습니다.' },
    { id: 'c3', type: 'inline', cid: 51, root: 51, who: 'choi', url: 'http://gh/z', quote: '이름도 바꿔 주세요', reply: '이름을 바꿨습니다.' }]);
  // 에이전트가 실제로 한 것: c1은 다, c2는 후기 탭만, c3은 못 함 — 답글은 이 결과에 맞춰 단다
  const results = JSON.stringify([{ id: 'c1', result: 'done', what: 'README 3번째 줄', reply: 'README를 24.22.3으로 맞췄습니다.' },
    { id: 'c2', result: 'partial', what: '후기 탭만', reply: '후기 탭만 반영했습니다. 사진 탭은 노출 조건을 함께 정해야 해서 남겼습니다.' },
    { id: 'c3', result: 'none', what: '그 이름을 쓰는 곳이 다른 패키지에 있어 바꾸지 못했습니다.', reply: '' }]);
  const shipBase = ['ship', ...args, `--dir=${wt.path}`, '--branch=feature/x', `--base=${wt.base}`, `--replies=${replies}`];
  const ship = [...shipBase, `--results=${results}`, '--checks=lint와 관련 테스트 통과'];
  // 커밋이 없으면, 또는 커밋하지 않은 파일이 남았으면 올리지 않는다
  assert.match((await runScript(ship)).error, /커밋을 만들지 않았어요/);
  fs.writeFileSync(path.join(wt.path, 'README.md'), 'Node.js 24.22.3\n');
  assert.match((await runScript(ship)).error, /커밋하지 않은 파일이 1개/, '이어 둔 node_modules는 세지 않는다');
  assert.equal(GH.said.length, 0);
  sh(wt.path, 'commit', '-q', '-am', 'XSS 고치기');
  const sha = sh(wt.path, 'rev-parse', 'HEAD');
  const out = await runScript(ship);
  assert.equal(out.sha, sha); assert.equal(out.verdict.tone, 'bad', '직접 볼 것이 남았다');
  assert.equal(out.verdict.title, `커밋 ${sha.slice(0, 10)}를 올렸고 답글 2개를 달았어요 · 1개는 직접 답해 주세요`);
  assert.match(out.verdict.text, /AI가 돌린 확인: lint와 관련 테스트 통과/);
  assert.deepEqual(out.findings.map(f => f.tag), ['답글 남김', '일부 반영 · 답글 남김', '반영 못 함']);
  assert.match(out.findings[2].text, /답글을 달지 않았어요\.\n그 이름을 쓰는 곳이 다른 패키지에/);
  assert.equal(execFileSync('git', ['-C', bare, 'rev-parse', 'feature/x'], { encoding: 'utf8' }).trim(), sha, 'PR 브랜치에 올라갔다');
  assert.equal(sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', '내 체크아웃은 그대로');
  assert.deepEqual(GH.said.map(x => x.to), [31, 'issue']);
  assert.equal(GH.said[0].body, `README를 24.22.3으로 맞췄습니다.\n\n반영 커밋: ${sha.slice(0, 10)}`, '초안이 아니라 에이전트가 실제 결과로 쓴 답글');
  assert.match(GH.said[1].body, /^> @park: 사진·후기 탭 둘 다 부탁\n\n후기 탭만 반영했습니다\. 사진 탭은 [^\n]+\n\n반영 커밋: /, '일부만 했으면 그렇게 말한다');
  assert.doesNotMatch(JSON.stringify(GH.said), /이름을 바꿨습니다|둘 다 고쳤습니다/, '하지 않은 일을 했다고 달지 않는다');
  assert.equal(fs.existsSync(wt.path), false, '끝나면 작업 폴더를 치운다');
  // 그 사이 PR 브랜치에 새 커밋이 올라왔으면 올리지 않는다
  GH.head = sha;
  const wt2 = await runScript(['worktree', ...args, `--projects=${repo}`]);
  fs.writeFileSync(path.join(wt2.path, 'a.txt'), 'a'); sh(wt2.path, 'add', '.'); sh(wt2.path, 'commit', '-q', '-m', 'mine');
  sh(repo, 'checkout', '-q', 'feature/x'); sh(repo, 'pull', '-q', 'origin', 'feature/x'); fs.writeFileSync(path.join(repo, 'b.txt'), 'b'); sh(repo, 'add', '.'); sh(repo, 'commit', '-q', '-m', 'someone'); sh(repo, 'push', '-q', 'origin', 'feature/x');
  const late = await runScript(['ship', ...args, `--dir=${wt2.path}`, '--branch=feature/x', `--base=${wt2.base}`, `--replies=${replies}`, `--results=${results}`]);
  assert.match(late.error, /새 커밋이 올라왔어요/);
  assert.equal(GH.said.length, 2, '답글도 달지 않는다');
  // 에이전트 결과를 받지 못했으면 커밋은 올리되 답글은 하나도 달지 않고 초안만 보여 준다
  GH.head = sh(repo, 'rev-parse', 'feature/x');
  const wt3 = await runScript(['worktree', ...args, `--projects=${repo}`]);
  fs.writeFileSync(path.join(wt3.path, 'c.txt'), 'c'); sh(wt3.path, 'add', 'c.txt'); sh(wt3.path, 'commit', '-q', '-m', 'mine');
  const blind = await runScript(['ship', ...args, `--dir=${wt3.path}`, '--branch=feature/x', `--base=${wt3.base}`, `--replies=${replies}`, '--results=']);
  assert.match(blind.verdict.title, /답글 0개를 달았어요 · 3개는 직접 답해 주세요/);
  assert.deepEqual(blind.findings.map(f => [f.tag, f.copy]), [['답글 직접 확인', 'README도 24.22.3으로 맞췄습니다.'], ['답글 직접 확인', '사진·후기 탭 둘 다 고쳤습니다.'], ['답글 직접 확인', '이름을 바꿨습니다.']]);
  assert.equal(GH.said.length, 2);
  GH.head = 'a'.repeat(40); GH.author = 'kim';
});

test('나한테 달린 답변 → AI가 요약·판단 → 반영 버튼을 띄우고, 직접 처리하면 뒤 단계(작업 폴더·수정·올리기)는 건너뛴다', async () => {
  const R = '나한테 달린 답변';
  GH.author = 'me'; GH.said = [];
  GH.inline = [{ id: 31, user: { login: 'lee' }, created_at: '2026-11-30T01:00:00Z', body: 'README.md가 24.22.1로 남아 있는데 같이 수정해주심 좋을 것 같습니다', path: 'README.md', line: 3, diff_hunk: '@@ -1 +1 @@\n+x', html_url: 'http://gh/o/web/pull/7#discussion_r31' }];
  await runner.act(P, ID, { type: 'refresh', feed: R });
  const items = (await state()).feeds[R].items;
  assert.equal(items.length, 1); assert.deepEqual(items[0].tags, ['내 PR']); assert.equal(items[0].vars.mode, 'mine');
  AI_ANSWER = { summary: 'README만 고치면 돼요', items: [{ id: 'c1', gist: 'README의 Node 버전도 올려 달라', stance: 'apply', reason: '.nvmrc와 어긋난다', change: 'README.md의 24.22.1을 24.22.3으로', reply: 'README도 맞췄습니다.' }] };
  const before = aiCalls.length;
  await runner.act(P, ID, { type: 'start', feed: R, item: items[0].id }).catch(() => {});   // 자동 시작(start_mode: auto)이 먼저 잡았으면 그 실행을 본다
  const mine = async () => (await state()).runs.find(r => r.feed === R);
  let r; for (let i = 0; i < 12; i++){ await runner.tick(P); r = await mine(); if (r.status === 'input') break; }
  assert.equal(r.status, 'input');
  const call = aiCalls.slice(before).find(c => /내 PR:/.test(c.prompt));   // 다른 목록의 자동 검토 호출과 섞이지 않게 프롬프트로 찾는다
  assert.equal(call.json_schema.properties.items.items.properties.stance.enum.join(), 'apply,reply,none');
  assert.match(call.prompt, /내 PR: true/); assert.match(call.prompt, /### c1 · lee · 인라인 · README\.md:3/); assert.match(call.prompt, /▶Node\.js 24\.22\.1/);
  const s = r.steps.find(z => z.status === 'input');
  assert.equal(s.key, '제안'); assert.equal(s.ask.inline, true);
  assert.deepEqual(s.ask.choices.map(c => c.label), ['반영하고 답글 달기', '직접 처리할게요']);
  assert.equal(s.output.findings[0].title, 'README의 Node 버전도 올려 달라');
  await runner.act(P, ID, { type: 'answer', run: r.id, step: s.key, value: 'done' });
  for (let i = 0; i < 12; i++){ await runner.tick(P); r = await mine(); if (r.status === 'done') break; }
  assert.equal(r.status, 'done');
  assert.deepEqual(r.steps.map(z => [z.key, z.status]), [['대화', 'done'], ['판단', 'done'], ['제안', 'done'], ['폴더', 'skipped'], ['수정', 'skipped'], ['올리기', 'skipped']]);
  assert.equal(GH.said.length, 0, '누르기 전에는 GitHub에 아무것도 쓰지 않는다');
  GH.author = 'kim'; GH.inline = [];
});

test('나한테 달린 답변은 자동 시작을 켜기 전부터 있던 것도 저절로 살펴보고, 새 답변이 오면 기다리던 실행을 그만두고 다시 본다', async () => {
  const R = '나한테 달린 답변', mineRuns = async () => (await state()).runs.filter(r => r.feed === R);
  GH.author = 'me';
  const say = (id, at, body) => ({ id, user: { login: 'lee' }, created_at: at, body, path: 'README.md', line: 3, diff_hunk: '@@ -1 +1 @@\n+x', html_url: `http://gh/o/web/pull/7#discussion_r${id}` });
  GH.inline = [say(51, '2026-11-30T05:00:00Z', '여기 변수 이름을 더 구체적으로 바꿔 주실 수 있을까요?')];
  await runner.act(P, ID, { type: 'refresh', feed: R });
  const n0 = (await mineRuns()).length;
  assert.equal((await mineRuns()).filter(r => r.item.version === '2026-11-30T05:00:00Z').length, 0, '자동 시작이 꺼져 있으면 시작하지 않는다');
  await runner.setLocal(P, ID, { auto: true });
  AI_ANSWER = { summary: '이름만 바꾸면 돼요', items: [{ id: 'c1', gist: '변수 이름을 구체적으로', stance: 'apply', reason: '뜻이 모호하다', change: 'README.md의 x를 nodeVersion으로', reply: '바꿨습니다.' }] };
  await runner.act(P, ID, { type: 'refresh', feed: R });
  let runs = await mineRuns();
  assert.equal(runs.length, n0 + 1, '켜기 전부터 있던 항목도 저절로 시작한다');
  assert.equal(runs[0].by, 'auto'); assert.equal(runs[0].item.version, '2026-11-30T05:00:00Z');
  for (let i = 0; i < 12 && (await mineRuns())[0].status !== 'input'; i++) await runner.tick(P);
  assert.equal((await mineRuns())[0].status, 'input');
  await runner.act(P, ID, { type: 'refresh', feed: R });
  assert.equal((await mineRuns()).length, n0 + 1, '같은 버전은 한 번만 돈다');
  // 새 답변이 달리면(version이 바뀌면) 내 답을 기다리던 실행은 그만두고 새로 본다
  GH.inline.push(say(52, '2026-11-30T06:00:00Z', '테스트도 하나 추가해 주시면 좋겠습니다. 가능할까요?'));
  await runner.act(P, ID, { type: 'refresh', feed: R });
  runs = await mineRuns();
  assert.equal(runs.length, n0 + 2);
  assert.deepEqual([runs[0].status, runs[0].item.version, runs[1].status, runs[1].note], ['queued', '2026-11-30T06:00:00Z', 'canceled', '항목이 바뀌어서 새로 시작했어요']);
  await runner.setLocal(P, ID, { auto: false });
  GH.author = 'kim'; GH.inline = [];
});

test('diff: 64KB가 넘는 출력도 잘리지 않고 끝까지 JSON으로 나온다', async () => {
  GH.big = true;
  try {
    const out = await exec([SCRIPT, 'diff', '--repo=o/web', '--number=7', `--api=${API}`]);
    assert.ok(out.length > 65536, `출력 ${out.length}바이트`);
    const d = JSON.parse(out);
    assert.deepEqual(d._lines['src/Big.ts'], [[1, 2000]]);
  } finally { GH.big = false; }
});

test('바뀐 코드 결과가 잘리면 그 단계에서 멈추고, 빈 값은 두고 이어 하면 직접 리뷰를 남기고, 처음부터 다시 하면 정상으로 돈다', async () => {
  for (const r of (await state()).runs) if (!['done', 'canceled'].includes(r.status)) await runner.act(P, ID, { type: 'cancel', run: r.id });
  GH.requested = true; GH.head = 'd'.repeat(40); GH.posted = [];
  await runner.act(P, ID, { type: 'refresh', feed: FEED });
  const it = (await state()).feeds[FEED].items[0];
  AI_ANSWER = { verdict: 'ok', summary: '코드를 못 받았어요', praise: '', findings: [] };
  CUT = true;
  await runner.act(P, ID, { type: 'start', feed: FEED, item: it.id });
  let r = await until(r => r.status === 'stopped');
  assert.equal(r.steps[0].status, 'failed'); assert.match(r.steps[0].error, /결과를 읽지 못했어요/);   // 다음 단계로 넘기지 않는다
  // 건너뛰면 결정 단계가 앞 단계 값을 못 채워 멈춘다 — 예전에 갇히던 자리
  await runner.act(P, ID, { type: 'skip', run: r.id, step: '변경' });
  r = await until(r => r.status === 'stopped');
  assert.match(r.steps[2].error, /채우지 못한 값이 있어요: \{변경\.head\}/);
  // 빈 값은 두고 이어 하기 — PR에서 커밋을 다시 읽고, AI가 못 봤으니 승인을 권하지 않는다
  await runner.act(P, ID, { type: 'retry', run: r.id, step: '결정', lenient: true });
  r = await until(r => r.status === 'input');
  const s = r.steps[2];
  assert.equal(s.output.verdict.title, 'AI가 코드를 못 봤어요'); assert.equal(s.ask.choices[0].value, 'done');
  assert.ok(!s.ask.choices.some(c => c.recommended));
  await runner.act(P, ID, { type: 'answer', run: r.id, step: '결정', value: 'done' });
  r = await until(r => r.status === 'done');
  assert.equal(r.steps[2].output.outcome.title, '직접 리뷰함'); assert.equal(GH.posted.length, 0);
  // 다시 멈춘 것을 처음부터 다시 — 잘림이 없으면 처음 흐름 그대로
  await runner.act(P, ID, { type: 'start', feed: FEED, item: it.id });
  r = await until(r => r.status === 'stopped');
  assert.equal(r.steps[0].status, 'failed');
  CUT = false;
  await runner.act(P, ID, { type: 'retry', run: r.id, step: '변경' });
  r = await until(r => r.status === 'input');
  assert.equal(r.steps[0].output.head, GH.head); assert.equal(r.steps[2].lenient, undefined);
  assert.equal(r.steps[2].output.verdict.title, '큰 문제 없음');
});

test('짚은 곳의 diff: 지금과 바꾼 뒤를 양옆에 나란히 두고, 줄 수가 달라도 짝을 맞추며, 코드 안의 태그는 글자로 보인다', async () => {
  const vm = await import('node:vm');
  const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const code = html.slice(html.indexOf('function plDiff('), html.indexOf('function plFinds('));
  const ctx = vm.createContext({ esc: v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;') });
  vm.runInContext(code, ctx);
  const out = ctx.plDiff(['--- src/A.vue', '@@ 3번째 줄부터 @@', '-  <b>old</b>', '+  <b>new</b>', '+  extra', ' same', '--- README.md', '+added'].join('\n'));
  assert.equal((out.match(/class="pl-diff"/g) || []).length, 2, '파일마다 상자 하나');
  assert.match(out, /<code>src\/A\.vue<\/code>/); assert.match(out, /<span>지금<\/span><span>바꾼 뒤<\/span>/);
  assert.match(out, /<div class="pl-diff-hunk">3번째 줄부터<\/div>/);
  const rows = out.split('<div class="pl-diff-row">').slice(1).map(r => [...r.matchAll(/pl-diff-(del|add|ctx|none)"[^>]*>(?:<i[^>]*>[^<]*<\/i>)<span>([^<]*(?:&lt;[^<]*)*)<\/span>/g)].map(m => `${m[1]}:${m[2]}`));
  assert.deepEqual(rows.slice(0, 3), [['del:  &lt;b>old&lt;/b>', 'add:  &lt;b>new&lt;/b>'], ['none: ', 'add:  extra'], ['ctx:same', 'ctx:same']], '왼쪽이 모자라면 빈 칸으로 짝을 맞춘다');
  assert.deepEqual(rows[3], ['none: ', 'add:added']);
  assert.doesNotMatch(out, /<b>/);
});

test('프롬프트가 가리키는 앞 단계({단계.필드})는 그 워크플로우에 실제로 있는 단계여야 한다', () => {
  // {반영._todo}처럼 없는 단계를 가리키면 자리표시가 그대로 AI에게 넘어가 아무것도 고치지 않는다(0.5.1의 실수)
  const dir = new URL('../plugins/github-reviews/', import.meta.url).pathname;
  const wf = fs.readFileSync(path.join(dir, 'workflows', 'AI 리뷰.md'), 'utf8');
  let steps = [];
  for (const line of wf.split('\n')){
    if (line.startsWith('## ')){ steps = []; continue; }
    const m = line.match(/^- \[([^\]]+)\]/); if (!m) continue;
    const refs = [...line.matchAll(/\{([^{}\s.]+)\.[^{}\s]+\}/g)].map(x => x[1]);
    const prompt = (line.match(/:\s*(prompts\/\S+\.md)\s*$/) || [])[1];
    if (prompt) refs.push(...[...fs.readFileSync(path.join(dir, prompt), 'utf8').matchAll(/\{([^{}\s.`]+)\.[^{}\s`]+\}/g)].map(x => x[1]));
    for (const r of refs) assert.ok(steps.includes(r), `[${m[1]}] 단계가 없는 앞 단계 {${r}.…}를 가리켜요`);
    steps.push(m[1]);
  }
});

// 반영 추적 — 올리기(빼기 포함) → 장부 → 머지 뒤 답글로 판정 → 모아 보기
test('리뷰 올리기: 뺀 지적은 빼고 남은 것만 리뷰 한 번에 인라인으로 올리고, 올린 것·뺀 것을 장부에 적으며, 같은 지적은 다시 올리지 않는다', async () => {
  GH.head = 'd'.repeat(40); GH.posted = []; GH.author = 'kim'; GH.merged = false;
  const lines = JSON.stringify({ 'src/A.tsx': [[11, 12]] });
  const BODY = ['**소개글의 스크립트가 실행돼요**', '```mermaid\n%%{init: {"flowchart":{"nodeSpacing":20,"rankSpacing":24,"diagramPadding":8},"themeVariables":{"fontSize":"14px"}}}%%\nflowchart LR\n  s0("소개글에<br/>script 입력") --> s1("카드에<br/>그대로 그림") --> s2("스크립트 실행"):::bad\n  classDef default fill:#f6f8fa,stroke:#d0d7de,color:#1f2328\n  classDef bad fill:#ffebe9,stroke:#cf222e,color:#82071e\n```',
    '`innerHTML`에 `props.html`을 그대로 넣어서 그래요.', '`textContent`로 바꿔 주세요.', '<sub>hash bot - Claude Fable 5.2</sub>'].join('\n\n');
  const found = [{ path: 'src/A.tsx', start_line: 11, end_line: 11, category: 'security', title: '소개글의 스크립트가 실행돼요', scenario: 'html에 스크립트가 오면 실행돼요', steps: ['소개글에 <script> 입력', '카드에 "그대로" 그림', '스크립트 실행'], why: '`innerHTML`에 `props.html`을 그대로 넣어서 그래요.', fix: '`textContent`로 바꿔 주세요.', confidence: 0.9 },
    { path: 'src/A.tsx', start_line: 12, end_line: 12, category: 'accidental_code', title: '디버그 호출', scenario: 'track이 운영에 남아요', comment: 'track 호출을 지워 주세요.', confidence: 0.9 }];
  const base = ['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', `--findings=${JSON.stringify(found)}`, `--lines=${lines}`, '--truncated=false', '--bot=hash bot', '--model=claude-fable-5-2'];
  const ask = await runScript(base);
  assert.equal(ask.findings[0].copy, BODY, '제목 → 깨지는 순서 그림(문법을 깨는 글자는 빼고, 긴 칸은 두 줄로 접는다) → 원인 → 고치는 법 → 서명');
  assert.equal(ask.ask.choices[0].label, '2개 리뷰로 올리기'); assert.match(ask.ask.choices[0].confirm, /내 이름으로/); assert.match(ask.ask.hint, /빼기/);
  // 둘째를 뺀다 — 다시 묻고, 그 줄은 [다시 넣기]로 바뀐다. GitHub에는 아직 아무것도 쓰지 않는다
  const cut = await runScript([...base, `--answer=${ask.findings[1].choose.value}`]);
  assert.deepEqual(cut.findings.map(f => [f.tag, f.choose.label]), [['보안', '빼기'], ['뺌', '다시 넣기']]);
  assert.equal(cut.ask.choices[0].label, '1개 리뷰로 올리기'); assert.equal(GH.posted.length, 0);
  assert.deepEqual(ledger().map(e => [e.title, e.state]), [['디버그 호출', 'skipped']]);
  const back = await runScript([...base, `--answer=${cut.findings[1].choose.value}`]);
  assert.equal(back.ask.choices[0].label, '2개 리뷰로 올리기'); assert.equal(ledger().length, 0, '다시 넣으면 장부에서도 뺀다');
  await runScript([...base, `--answer=${ask.findings[1].choose.value}`]);
  const out = await runScript([...base, '--answer=post']);
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'COMMENT', comments: [{ path: 'src/A.tsx', side: 'RIGHT', line: 11, body: BODY }] }]);
  assert.equal(out.outcome.title, '리뷰 남김'); assert.equal(out.posted, 1); assert.equal(out.ask, undefined);
  assert.deepEqual(out.findings.map(f => [f.tag, f.url]), [['올림', 'http://gh/o/web/pull/7#discussion_r501'], ['뺌', ask.findings[1].url]]);
  const led = ledger();
  assert.deepEqual(led.map(e => [e.title, e.state, e.cid || null]).sort(), [['소개글의 스크립트가 실행돼요', 'posted', 501], ['디버그 호출', 'skipped', null]].sort());
  const mine = led.find(e => e.state === 'posted');
  assert.deepEqual([mine.repo, mine.number, mine.head, mine.path, mine.line, mine.category, mine.author, mine.review_id], ['o/web', 7, GH.head, 'src/A.tsx', 11, 'security', 'kim', 1]);
  // 새 커밋에서 AI가 같은 곳을 또 짚어도 다시 올리지 않는다. 전에 올린 지적이 열려 있으니 승인은 확인을 거친다
  GH.head = 'e'.repeat(40); GH.posted = [];
  const d = await runScript(['diff', '--repo=o/web', '--number=7']);
  assert.match(d._posted, /- src\/A\.tsx:11 \[security\] 소개글의 스크립트가 실행돼요/, 'AI에게도 이미 올린 지적을 알린다');
  const again = await runScript(['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', `--lines=${lines}`, '--truncated=false',
    `--findings=${JSON.stringify([{ ...found[0], start_line: 12, end_line: 12, title: 'props를 그대로 innerHTML에' }])}`]);
  assert.equal(again.verdict.title, '전에 올린 지적 1개가 아직 열려 있어요'); assert.match(again.verdict.text, /1개는 전에 올린 지적이라 뺌/);
  assert.deepEqual(again.findings.map(f => [f.tag, f.fold]), [['전에 올림', true]]);
  assert.deepEqual(again.ask.choices.map(c => c.value), ['done', 'approve']); assert.match(again.ask.choices[1].confirm, /전에 올린 지적/);
  // 바뀐 줄에 걸치지 않는 지적은 줄에 달 수 없어 리뷰 본문에 적는다
  const far = await runScript(['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', `--lines=${lines}`, '--truncated=false', '--answer=post', '--model=gpt-5.5',
    `--findings=${JSON.stringify([{ path: 'src/A.tsx', start_line: 80, end_line: 82, category: 'logic', title: '조건이 뒤집힘', scenario: '로그인한 사람이 막혀요', comment: '조건을 뒤집어 주세요.', confidence: 0.9 }])}`]);
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'COMMENT', body: '**조건이 뒤집힘** (`src/A.tsx:80-82`)\n\n조건을 뒤집어 주세요.\n\n<sub>me bot - gpt-5.5</sub>' }]);
  assert.match(far.outcome.text, /1개는 바뀐 줄 밖이라 리뷰 본문에 적었어요/);
  // 그래도 승인 — AI가 짚었는데 내가 승인한 지적도 적는다
  GH.head = 'f'.repeat(40); GH.posted = [];
  await runScript(['decide', '--repo=o/web', '--number=7', `--head=${GH.head}`, '--verdict=block', '--summary=요약', `--lines=${lines}`, '--truncated=false', '--answer=approve',
    `--findings=${JSON.stringify([{ path: 'src/A.tsx', start_line: 11, end_line: 11, category: 'performance', title: '렌더마다 계산', scenario: '느려져요', comment: '메모해 주세요.', confidence: 0.9 }])}`]);
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'APPROVE' }]);
  assert.equal(ledger().find(e => e.title === '렌더마다 계산').state, 'overruled');
});

test('반영 판정: 머지된 PR에서 작성자 답글을 모아 AI에게 넘기고, 답글이 없으면 무시됨으로, 판정을 장부와 모아 보기에 적는다', async () => {
  // 앞 테스트의 장부: 올림 2(보안 인라인 501, 로직은 본문), 뺌 1, 그래도 승인 1
  assert.equal((await runScript(['track', '--repo=o/web', '--number=7'])).state, 'open', '열린 PR은 판정하지 않는다');
  assert.deepEqual((await runScript(['tracked'])).items, []);
  GH.merged = true; GH.requested = false;
  GH.commits = [{ commit: { committer: { date: '2099-01-01T00:00:00Z' } } }];
  GH.inline = [{ id: 501, user: { login: 'me' }, created_at: '2026-12-01T00:00:00Z', body: 'innerHTML 대신 textContent를 써 주세요.', path: 'src/A.tsx', line: null, html_url: 'http://gh/o/web/pull/7#discussion_r501' },
    { id: 601, in_reply_to_id: 501, user: { login: 'kim' }, created_at: '2026-12-01T03:00:00Z', body: '말씀대로 textContent로 바꿨습니다 → 6cc7fd5', path: 'src/A.tsx', html_url: 'http://gh/o/web/pull/7#discussion_r601' },
    { id: 602, in_reply_to_id: 501, user: { login: 'sonarqube' }, created_at: '2026-12-01T04:00:00Z', body: 'Quality Gate passed', path: 'src/A.tsx' }];
  const list = await runScript(['tracked']);
  assert.deepEqual(list.items.map(i => [i.id, i.vars.repo, i.vars.number, i.meta[2]]), [['http://gh/o/web/pull/7', 'o/web', '7', '올린 지적 2개']]);
  const th = await runScript(['track', '--repo=o/web', '--number=7']);
  assert.equal(th.state, 'merged'); assert.equal(th.judge, true);
  assert.deepEqual(th._entries.map(e => [e.key, e.replied, e.after, e.who, e.found]), [['f1', true, 1, 'kim', true], ['f2', false, 1, '', false]]);
  assert.match(th._threads, /### f1 · src\/A\.tsx:11 · 보안\n내가 올린 지적: 소개글의 스크립트가 실행돼요/); assert.match(th._threads, /- 작성자: 말씀대로 textContent로 바꿨습니다 → 6cc7fd5/);
  assert.doesNotMatch(th._threads, /Quality Gate/, 'CI 봇의 말은 뺀다'); assert.doesNotMatch(th._threads, /### f2/, '답글이 없는 지적은 AI에게 넘기지 않는다');
  const done = await runScript(['judge', '--repo=o/web', '--number=7', `--entries=${JSON.stringify(th._entries)}`, '--state=merged',
    `--items=${JSON.stringify([{ id: 'f1', outcome: 'fixed', reason: 'textContent로 바꿨다고 답함' }])}`]);
  assert.equal(done.verdict.title, '반영됨 1 · 판단 못 함 1'); assert.equal(done.outcome.title, '판정 기록함');
  assert.deepEqual(done.findings.map(f => [f.where, f.tag]), [['src/A.tsx:11', '반영됨'], ['src/A.tsx:82', '판단 못 함']]);
  assert.equal(done.findings[0].url, 'http://gh/o/web/pull/7#discussion_r601', '판정한 줄은 그 답글로 간다');
  const led = ledger(), fixed = led.find(e => e.outcome === 'fixed');
  assert.deepEqual([fixed.title, fixed.reason, fixed.reply_who, fixed.reply_url], ['소개글의 스크립트가 실행돼요', 'textContent로 바꿨다고 답함', 'kim', 'http://gh/o/web/pull/7#discussion_r601']);
  assert.match(led.find(e => e.title === '조건이 뒤집힘').reason, /올린 코멘트를 PR에서 찾지 못했어요/);
  assert.deepEqual((await runScript(['tracked'])).items, [], '판정이 끝난 PR은 목록에서 빠진다');
  // 모아 보기 — 분류별 반영률(판단 못 함은 분모에서 뺀다), 내가 뺀 것·그래도 승인한 것도 함께
  const st = await runScript(['stats']);
  assert.deepEqual(st.items.map(i => [i.id, i.title]), [['all', '전체 · 반영 1/1'], ['cat:security', '보안 · 반영 1/1'], ['cat:logic', '로직 오류 · 판정 전'], ['cat:performance', '성능 · 판정 전'], ['cat:accidental_code', '실수로 넣은 코드 · 판정 전']]);
  assert.deepEqual(st.items[0].meta, ['올림 2', '판단 못 함 1', '내가 뺌 1', '그래도 승인 1']);
  // 답글이 없고 그 뒤 커밋도 없으면 무시됨, '문제 아님'은 이유와 답글을 모아 보기에 남긴다
  const f = ledger(); for (const e of f) if (e.state === 'posted') delete e.outcome;
  fs.writeFileSync(LEDGER, JSON.stringify({ v: 1, findings: f }));
  GH.commits = [];
  const th2 = await runScript(['track', '--repo=o/web', '--number=7']);
  await runScript(['judge', '--repo=o/web', '--number=7', `--entries=${JSON.stringify(th2._entries.map(e => e.key === 'f2' ? { ...e, found: true } : e))}`, '--state=merged',
    `--items=${JSON.stringify([{ id: 'f1', outcome: 'not_issue', reason: '서버가 정제한 값이라 문제없다고 답함' }])}`]);
  assert.deepEqual(ledger().filter(e => e.state === 'posted').map(e => e.outcome).sort(), ['ignored', 'not_issue']);
  const st2 = await runScript(['stats']);
  assert.equal(st2.items[1].title, '보안 · 반영 0/1');
  assert.deepEqual(st2.items[1].detail.map(d => [d.who, d.kind, d.url]), [['kim', '문제 아님', 'http://gh/o/web/pull/7#discussion_r601']]);
  assert.match(st2.items[1].detail[0].text, /소개글의 스크립트가 실행돼요 — 서버가 정제한 값이라 문제없다고 답함\n답글: 말씀대로/);
  // 머지 없이 닫힌 PR은 반영률에 넣지 않는다
  for (const e of f) if (e.state === 'posted') delete e.outcome;
  fs.writeFileSync(LEDGER, JSON.stringify({ v: 1, findings: f }));
  const closed = await runScript(['judge', '--repo=o/web', '--number=7', `--entries=${JSON.stringify(th2._entries)}`, '--state=closed', '--items=']);
  assert.equal(closed.verdict.title, '머지 안 됨 2');
});

test('판정할 PR → 답글 가져오기 → AI 판정 → 장부에 적고 끝난다(사람 확인 없이), GitHub에는 쓰지 않는다', async () => {
  const TRACK = '판정할 PR', file = path.join(DATA, P, '_플러그인', '.data', ID, 'ledger.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 1, findings: [{ id: 'aaaaaaaaaa', repo: 'o/web', number: 7, head: GH.head, path: 'src/A.tsx', line: 11, start: 11, category: 'security', title: 'innerHTML에 props', scenario: '스크립트 실행', comment: 'innerHTML 대신 textContent를 써 주세요.', state: 'posted', at: '2026-12-01T00:00:00Z', cid: 501, url: 'http://gh/o/web/pull/7#discussion_r501', author: 'kim' }] }));
  GH.posted = []; GH.said = []; aiCalls.length = 0;
  await runner.act(P, ID, { type: 'refresh', feed: TRACK });
  const items = (await state()).feeds[TRACK].items;
  assert.equal(items.length, 1); assert.equal(items[0].version, '2026-12-02T00:00:00Z');
  AI_ANSWER = { items: [{ id: 'f1', outcome: 'later', reason: '후속 PR에서 고치겠다고 답함' }] };
  await runner.act(P, ID, { type: 'start', feed: TRACK, item: items[0].id });
  const r = await until(r => r.status === 'done');
  assert.equal(r.status, 'done', JSON.stringify(r.steps.map(s => [s.key, s.status, s.error])));
  assert.match(aiCalls[0].prompt, /- 작성자: 말씀대로 textContent로 바꿨습니다/); assert.equal(aiCalls[0].json_schema.properties.items.items.properties.outcome.enum.length, 5);
  assert.equal(r.steps[2].output.verdict.title, '나중에 1');
  assert.equal(ledger(file)[0].outcome, 'later');
  assert.deepEqual([GH.posted, GH.said], [[], []], '판정은 읽기만 한다');
  await runner.act(P, ID, { type: 'refresh', feed: TRACK });
  assert.equal((await state()).feeds[TRACK].items.length, 0);
  await runner.act(P, ID, { type: 'refresh', feed: '반영 현황' });
  assert.deepEqual((await state()).feeds['반영 현황'].items.map(i => i.title), ['전체 · 반영 0/1', '보안 · 반영 0/1']);
  GH.merged = false; GH.inline = []; GH.commits = [];
});

test('승인하며 남기는 한마디: 말 없이 승인하면 본문이 없고, AI가 짚은 곳을 둔 채 그래도 승인할 때와 AI가 코드를 못 봤을 때는 한마디를 올리지 않는다', async () => {
  GH.merged = false; GH.head = '1'.repeat(40); GH.posted = [];
  const lines = JSON.stringify({ 'src/A.tsx': [[11, 12]] }), fresh = path.join(T, 'praise');   // 장부가 빈 자리에서(앞 테스트가 올린 지적과 섞이지 않게)
  const run = args => exec([SCRIPT, 'decide', '--repo=o/web', '--number=7', '--summary=요약', `--lines=${lines}`, '--truncated=false', '--praise=👍 테스트까지 같이 고쳐 주셨네요. 👍', '--bot=hash bot', '--model=claude-fable-5-2', `--api=${API}`, `--profile=${fresh}`, ...args]).then(JSON.parse);
  const quiet = await run([`--head=${GH.head}`, '--verdict=ok', '--findings=[]', '--answer=approve-quiet']);
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'APPROVE' }]); assert.equal(quiet.findings, undefined); assert.equal(quiet.outcome.text, '1111111에 승인을 남겼어요');
  GH.posted = [];
  const found = JSON.stringify([{ path: 'src/A.tsx', start_line: 11, end_line: 11, category: 'logic', title: '조건이 뒤집혀요', scenario: '로그인한 사람이 막혀요', steps: [], why: '조건이 반대예요.', fix: '뒤집어 주세요.', confidence: 0.9 }]);
  const ask = await run([`--head=${GH.head}`, '--verdict=block', `--findings=${found}`]);
  assert.deepEqual(ask.findings.map(f => f.tag), ['로직 오류'], '짚은 곳이 남아 있으면 한마디 줄을 보이지 않는다');
  await run([`--head=${GH.head}`, '--verdict=block', `--findings=${found}`, '--answer=approve']);
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'APPROVE' }], '그래도 승인에는 칭찬을 달지 않는다');
  // 짚은 곳을 내가 모두 뺐으면 한마디와 함께 승인한다
  GH.head = '2'.repeat(40); GH.posted = [];
  const ask2 = await run([`--head=${GH.head}`, '--verdict=block', `--findings=${found}`]);
  const cut = await run([`--head=${GH.head}`, '--verdict=block', `--findings=${found}`, `--answer=${ask2.findings[0].choose.value}`]);
  assert.deepEqual(cut.findings.map(f => f.tag), ['한마디', '뺌']); assert.equal(cut.ask.choices.find(c => c.value === 'approve').label, '승인하기');
  await run([`--head=${GH.head}`, '--verdict=block', `--findings=${found}`, '--answer=approve']);
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'APPROVE', body: '테스트까지 같이 고쳐 주셨네요. 👍\n\n<sub>hash bot - Claude Fable 5.2</sub>' }], 'AI가 👍를 이미 붙였어도 하나만 남는다');
  // 검토한 커밋이 비어 오면(AI가 코드를 못 봄) 한마디를 믿을 수 없다
  GH.posted = [];
  const blind = await run(['--head=', '--verdict=ok', '--findings=[]', '--answer=approve']);
  assert.deepEqual(GH.posted, [{ commit_id: GH.head, event: 'APPROVE' }]); assert.equal(blind.findings, undefined);
});
