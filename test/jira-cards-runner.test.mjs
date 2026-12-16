// 지라 자동 작업의 '카드와 지라 상태' 목록과 '상태 맞추기'를 실제 실행기(server/runner.js)로 — 목록 항목의 값(key·card)과 설정(규칙·해결 값)이
// 스크립트 인자로 그대로 넘어가는지, 맞춘 뒤 목록을 바로 새로 가져와 그 항목이 빠지는지. 가짜 pkm-ai-server와 가짜 지라, 임시 프로필을 쓴다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-jira-cards-run-')));
Object.assign(process.env, { PKM_HOME: path.join(T, 'home'), PKM_HOST_NAME: '집맥', PKM_RUNNER_TICK: '999999' });
const DATA = path.join(T, 'data'), P = '회사', ID = 'jira-autopilot', FEED = '카드와 지라 상태', board = path.join(DATA, P, '03_행동/단기보드');
fs.mkdirSync(board, { recursive: true });
fs.writeFileSync(path.join(DATA, P, '_설정.md'), '---\ntype: settings\nformat: 1\n---\n');
const card = (file, fm) => fs.writeFileSync(path.join(board, `${file}.md`), `---\ntype: project\n${Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n# 할 일\n`);
card('MPEN-3 PR 올림', { id: 't3', title: 'MPEN-3 PR 올림', status: 'waiting', waiting_on: 'PR중' });
card('MPEN-5 끝낸 일', { id: 't5', title: 'MPEN-5 끝낸 일', status: 'done' });

const ST = { prog: { id: '3', name: '진행 중', statusCategory: { key: 'indeterminate' } }, resolved: { id: '5', name: '해결됨', statusCategory: { key: 'done' } }, closed: { id: '6', name: '종료', statusCategory: { key: 'done' } } };
const RES = { required: true, allowedValues: [{ name: '해결됨' }, { name: '완료' }] };
const TR = [{ id: '51', name: 'In Progress', to: ST.prog }, { id: '21', name: 'Resolved', to: ST.resolved, fields: { resolution: RES } }, { id: '41', name: 'Closed', to: ST.closed, fields: { resolution: RES } }];
const ME = { accountId: 'me-1' };
const issues = { 'MPEN-3': { key: 'MPEN-3', fields: { summary: 'PR 올림', status: ST.prog, assignee: ME, resolution: null, created: '2026-11-26' } }, 'MPEN-5': { key: 'MPEN-5', fields: { summary: '끝낸 일', status: ST.prog, assignee: ME, resolution: null, created: '2026-11-26' } } };
const posts = [], assigned = [];   // '나한테 할당된 티켓'이 받을 검색 결과
const jira = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d).on('end', () => {
  const u = new URL(req.url, 'http://x'), send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(o == null ? '' : JSON.stringify(o)); };
  const m = u.pathname.match(/^\/rest\/api\/2\/issue\/([A-Z]+-\d+)(\/transitions)?$/);
  if (u.pathname === '/rest/api/2/myself') return send(200, ME);
  if (u.pathname === '/rest/api/2/search') return send(200, { issues: assigned });
  if (!m || !issues[m[1]]) return send(404, {});
  if (!m[2]) return send(200, issues[m[1]]);
  if (req.method === 'GET') return send(200, { transitions: TR });
  const body = JSON.parse(b), t = TR.find(x => x.id === body.transition.id);
  posts.push({ key: m[1], to: t.name, fields: body.fields || null });
  issues[m[1]].fields.status = t.to; if (body.fields) issues[m[1]].fields.resolution = body.fields.resolution;
  send(204);
}); });
const jobs = new Map(), calls = []; let n = 0;
const ai = http.createServer(async (req, res) => {
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  let body = ''; for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/v1/plugins') return req.method === 'POST' ? send(201, { plugin: body }) : send(200, { plugins: [] });
  if (u.pathname === '/v1/secrets') return send(200, { secrets: [{ name: 'JIRA_TOKEN' }] });
  if (u.pathname === '/v1/jobs' && req.method === 'POST'){
    const id = `job${++n}`; let result;
    calls.push([body.plugin_script, ...body.args]);
    try { result = { exit_code: 0, stdout: (await exec(process.execPath, [path.join(body.plugin.root, body.plugin_script), ...body.args], { encoding: 'utf8', env: { ...process.env, JIRA_TOKEN: 'pat' } })).stdout, stderr: '' }; }
    catch (e) { result = { exit_code: e.code || 1, stdout: e.stdout || '', stderr: e.stderr || '' }; }
    const job = { id, status: 'done', result }; jobs.set(id, job); return send(201, { job });
  }
  const m = u.pathname.match(/^\/v1\/jobs\/(\w+)$/);
  if (m) return send(200, { job: jobs.get(m[1]) });
  send(404, {});
});
let runner;
before(async () => {
  await new Promise(r => ai.listen(0, '127.0.0.1', r)); await new Promise(r => jira.listen(0, '127.0.0.1', r));
  const plugins = await import('../server/plugins.js');
  const { createRunner } = await import('../server/runner.js');
  const ins = await plugins.inspect({ local: new URL('../plugins/jira-autopilot/', import.meta.url).pathname });
  assert.equal(ins.ok, true, ins.errors.join());
  await plugins.install(path.join(DATA, P), ins.stage);
  runner = createRunner({ DATA, listProfiles: async () => [{ name: P }] });
  await runner.setRunner(P, { on: true, ai: { url: `http://127.0.0.1:${ai.address().port}`, token: 'test-token-0123456789' } });
  await runner.setLocal(P, ID, { settings: { jira_url: `http://127.0.0.1:${jira.address().port}`, jira_email: '', repos: path.join(T, 'code'), projects: '' } });
});
after(() => { ai.close(); jira.close(); fs.rmSync(T, { recursive: true, force: true }); });

const state = async () => (await runner.status(P)).plugins[ID].state;
const items = async () => ((await state()).feeds[FEED] || {}).items || [];
async function ended(item){
  const last = async () => (await state()).runs.find(r => r.feed === FEED && r.item.id === item);
  for (let i = 0; i < 80; i++){ await runner.tick(); const r = await last(); if (r && ['done', 'stopped'].includes(r.status)) return r; }
  const r = await last(); assert.fail(`끝나지 않았어요: ${r && r.status} ${JSON.stringify(r && r.steps.map(s => [s.key, s.status, s.error]))}`);
}

test("'카드와 지라 상태' 목록과 [맞추기]: 설정의 규칙·해결 값과 항목의 key·card가 스크립트로 넘어가고, 맞춘 뒤 그 항목이 목록에서 빠진다", async () => {
  await runner.act(P, ID, { type: 'refresh', feed: FEED });
  assert.deepEqual((await items()).map(i => [i.id, i.vars.card, i.vars.to, i.meta[1]]), [['MPEN-3', 't3', 'Resolved', '지라 진행 중 → Resolved'], ['MPEN-5', 't5', 'Closed', '지라 진행 중 → Closed']]);
  const list = calls.filter(c => c[1] === 'cards').at(-1);
  assert.equal(list.find(a => a.startsWith('--map=')), '--map=대기 → Open\n진행 → In Progress\n기다림(PR) → Resolved\n완료 → Closed', '설정을 고치지 않았으면 기본 규칙 네 줄이 그대로 넘어간다');
  assert.equal(posts.length, 0, '목록을 가져올 때는 지라에 쓰지 않는다');

  await runner.act(P, ID, { type: 'start', feed: FEED, item: 'MPEN-3', workflow: '상태 맞추기' });   // 화면의 on_card와 [맞추기] 버튼이 보내는 것
  const r = await ended('MPEN-3');
  assert.equal(r.status, 'done', JSON.stringify(r.steps.map(s => [s.key, s.status, s.error])));
  assert.equal(r.steps[0].output.verdict.title, 'MPEN-3: 진행 중 → 해결됨 (카드 기다림 · PR중)');
  const sync = calls.filter(c => c[1] === 'sync').at(-1);
  assert.deepEqual(sync.filter(a => /^--(key|card|resolution)=/.test(a)), ['--key=MPEN-3', '--card=t3', '--resolution=해결됨']);
  assert.deepEqual(posts, [{ key: 'MPEN-3', to: 'Resolved', fields: { resolution: { name: '해결됨' } } }]);
  assert.deepEqual((await items()).map(i => i.id), ['MPEN-5'], '끝난 직후 목록을 새로 가져와(refresh: after) 맞춘 항목이 빠진다');

  // 해결 값 설정을 바꾸면 그 값으로 닫는다
  await runner.setLocal(P, ID, { settings: { resolution: '완료' } });
  await runner.act(P, ID, { type: 'start', feed: FEED, item: 'MPEN-5', workflow: '상태 맞추기' });
  const done = await ended('MPEN-5');
  assert.equal(done.steps[0].output.verdict.title, 'MPEN-5: 진행 중 → 종료 (카드 완료)');
  assert.deepEqual(posts.at(-1), { key: 'MPEN-5', to: 'Closed', fields: { resolution: { name: '완료' } } });
  assert.deepEqual(await items(), []);
});

test("'나한테 할당된 티켓' 자동 시작: 카드가 있는 티켓은 건너뛰고(starts: []), 카드가 없는 새 티켓만 [카드에 추가]로 묻는다. 지라는 바꾸지 않는다", async () => {
  const MINE = '나한테 할당된 티켓', before = posts.length;
  await runner.act(P, ID, { type: 'refresh', feed: MINE });   // 처음 가져온 목록은 원래 있던 것
  await runner.setLocal(P, ID, { auto: true });
  assigned.push({ key: 'MPEN-3', fields: { summary: 'PR 올림', status: ST.prog, assignee: ME, created: '2026-12-15' } },
    { key: 'MPEN-8', fields: { summary: '카드 없는 새 티켓', status: ST.prog, assignee: ME, created: '2026-12-15', parent: { key: 'MPEN-3' } } });
  await runner.act(P, ID, { type: 'refresh', feed: MINE });
  const mine = ((await state()).feeds[MINE] || {}).items || [];
  assert.deepEqual(mine.map(i => [i.id, i.starts || null, i.vars.parent]), [['MPEN-3', [], ''], ['MPEN-8', null, 'MPEN-3']]);
  for (let i = 0; i < 20; i++) await runner.tick();
  const runs = (await state()).runs.filter(r => r.feed === MINE);
  assert.deepEqual(runs.map(r => [r.item.id, r.workflow, r.by, r.status]), [['MPEN-8', '카드에 추가', 'auto', 'input']]);
  assert.deepEqual(runs[0].steps[0].ask.choices.map(c => c.value), ['todo:t3', 'card', 'no'], '상위 티켓 카드가 있으면 할 일 줄로 먼저 권한다');
  assert.equal(posts.length, before);
  await runner.setLocal(P, ID, { auto: false });
});
