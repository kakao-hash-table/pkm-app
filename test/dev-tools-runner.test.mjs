// 개발 도구의 domain-proxy 목록을 실제 실행기(server/runner.js)로 — 줄의 [바꾸기]가 그 자리에서 묻고(ask.inline, 지금 값을 채워서) 고친 뒤 목록을 바로 새로 가져오는지,
// [도메인 더하기]를 그만두면 포트 단계를 건너뛰는지(when), 빈 값(프록시 포트 줄의 base·path)도 인자로 넘어가는지.
// 가짜 pkm-ai-server: 플러그인 스크립트를 그 자리에서 실행한다. HOME은 임시 폴더라 진짜 ~/.pkm-app과 domain-proxy.js를 건드리지 않는다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-devtools-run-')));
const HOME = path.join(T, 'home');
Object.assign(process.env, { PKM_HOME: HOME, PKM_HOST_NAME: '집맥', PKM_RUNNER_TICK: '999999' });
const DATA = path.join(T, 'data'), P = '회사', ID = 'dev-tools', FEED = 'domain-proxy';
fs.mkdirSync(path.join(DATA, P), { recursive: true });
fs.mkdirSync(HOME, { recursive: true });
fs.writeFileSync(path.join(DATA, P, '_설정.md'), '---\ntype: settings\nformat: 1\n---\n');
const MAP = 'map-hash.fedev.kakao.com', PLACE = 'place-hash.fedev.kakao.com';
// 가짜 domain-proxy.js — 실행기는 이 파일의 ROUTES·PROXY_PORT만 읽고 고친다(프록시는 띄우지 않는다)
const PROXY = path.join(T, 'dkos', 'domain-proxy.js');
fs.mkdirSync(path.dirname(PROXY), { recursive: true });
fs.writeFileSync(PROXY, `#!/usr/bin/env node
const ROUTES = [
  { base: '${MAP}', port: 8084, remote: { target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] } },
  { base: '${PLACE}', port: 8086 },
];
const PROXY_PORT = 18095; // 8443;
const LDAP_ID = 'hash';
process.exit(2);
`);

const jobs = new Map(), calls = []; let n = 0;
const ai = http.createServer(async (req, res) => {
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  let body = ''; for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/v1/plugins') return req.method === 'POST' ? send(201, { plugin: body }) : send(200, { plugins: [] });
  if (u.pathname === '/v1/secrets') return send(200, { secrets: [] });
  if (u.pathname === '/v1/jobs' && req.method === 'POST'){
    const id = `job${++n}`; let result;
    if (!body.plugin_script) return send(400, { error: '이 테스트는 스크립트만 돌려요' });
    calls.push([body.plugin_script, ...body.args]);
    // 스크립트가 오류로 끝나도(종료 코드 1) 찍은 JSON은 그대로 넘긴다 — pkm-ai-server와 같게
    try { result = { exit_code: 0, stdout: (await exec(process.execPath, [path.join(body.plugin.root, body.plugin_script), ...body.args], { encoding: 'utf8', env: { ...process.env, HOME } })).stdout, stderr: '' }; }
    catch (e) { result = { exit_code: e.code || 1, stdout: e.stdout || '', stderr: e.stderr || '' }; }
    const job = { id, status: 'done', result }; jobs.set(id, job); return send(201, { job });
  }
  const m = u.pathname.match(/^\/v1\/jobs\/(\w+)$/);
  if (m) return send(200, { job: jobs.get(m[1]) });
  send(404, {});
});
let runner;
before(async () => {
  await new Promise(r => ai.listen(0, '127.0.0.1', r));
  const plugins = await import('../server/plugins.js');
  const { createRunner } = await import('../server/runner.js');
  const ins = await plugins.inspect({ local: new URL('../plugins/dev-tools/', import.meta.url).pathname });
  assert.equal(ins.ok, true, ins.errors.join());
  await plugins.install(path.join(DATA, P), ins.stage);
  runner = createRunner({ DATA, listProfiles: async () => [{ name: P }] });
  await runner.setRunner(P, { on: true, ai: { url: `http://127.0.0.1:${ai.address().port}`, token: 'test-token-0123456789' } });
  await runner.setLocal(P, ID, { settings: { domain_proxy: PROXY, projects: path.join(T, 'none'), fe_group: '', legacy_ports: '', agent_dirs: path.join(T, 'agents') } });
});
after(() => { ai.close(); fs.rmSync(T, { recursive: true, force: true }); });

const state = async () => (await runner.status(P)).plugins[ID].state;
const items = async () => (await state()).feeds[FEED].items;
const row = async id => (await items()).find(i => i.id === id);
// 그 항목에서 시작한 가장 최근 실행이 fn을 채울 때까지 실행기를 돌린다
async function until(item, fn, label){
  const last = async () => (await state()).runs.find(r => r.feed === FEED && r.item.id === item);
  for (let i = 0; i < 80; i++){ await runner.tick(); const r = await last(); if (r && fn(r)) return r; }
  const r = await last(); assert.fail(`${label}: ${r && r.status} ${JSON.stringify(r && r.steps.map(s => [s.key, s.status, s.error]))}`);
}
const waiting = (item, label) => until(item, r => r.status === 'input' || r.status === 'stopped', label);
const ended = (item, label) => until(item, r => ['done', 'stopped'].includes(r.status), label);
const steps = r => JSON.stringify(r.steps.map(s => [s.key, s.status, s.error]));
const routes = () => fs.readFileSync(PROXY, 'utf8');
// 줄의 [바꾸기]가 스크립트에 넘긴 인자(다른 목록을 가져오는 호출이 사이에 낀다)
const lastEdit = () => calls.filter(c => c[0] === 'scripts/domain-proxy.mjs' && c[1] === 'edit').at(-1);

test('목록: 프록시 카드 아래에 도메인·넘기는 경로·프록시 포트 줄이 오고, 줄에는 [바꾸기]만 있다', async () => {
  await runner.act(P, ID, { type: 'refresh', feed: FEED });
  const list = await items();
  assert.deepEqual(list.map(i => i.id), ['domain-proxy', MAP, `${MAP}/favorite/config`, PLACE, 'proxy-port']);
  assert.deepEqual(list[0].starts, ['실행', '현재 IP로 fedev 등록', '도메인 더하기', '경로 넘기기']);
  assert.ok(list.slice(1).every(i => i.starts.length === 1 && i.starts[0] === '바꾸기'));
  assert.deepEqual(list.map(i => i.meta[0]).slice(1), ['→ :8084', '→ https://sandbox-map.devel.kakao.com', '→ :8086', ':18095']);
  assert.equal(list[0].version, null, '카드는 version을 내지 않는다 — 다시 띄워도 방금 낸 결과 한 줄이 남게');
});

test('도메인 줄의 [바꾸기]: 그 자리에서 지금 포트를 채워 묻고, 답하면 ROUTES를 고치고 목록을 바로 새로 가져온다', async () => {
  await runner.act(P, ID, { type: 'start', feed: FEED, item: PLACE, workflow: '바꾸기' });
  const asked = await waiting(PLACE, '포트를 묻는다');
  assert.equal(asked.status, 'input', steps(asked));
  const ask = asked.steps[0].ask;
  assert.deepEqual([ask.inline, ask.free, ask.value, ask.free_label, ask.free_type], [true, true, '8086', '적용', 'number']);
  assert.deepEqual(ask.choices.map(c => c.value), ['rename', 'remove', 'no']);
  assert.ok(ask.choices[1].confirm, '지우기는 화면이 한 번 더 묻는다');
  assert.deepEqual(lastEdit(), ['scripts/domain-proxy.mjs', 'edit', `--script=${PROXY}`, `--base=${PLACE}`, '--path='], '도메인 줄은 path를 빈 값으로 넘긴다');
  // 틀린 답이면 같은 자리에서 까닭을 알리고 다시 묻는다
  await runner.act(P, ID, { type: 'answer', run: asked.id, step: '바꾸기', value: '18095' });
  const again = await until(PLACE, r => r.status === 'input' && /프록시가 듣는 포트/.test(r.steps[0].ask.hint), '프록시 포트는 다시 묻는다');
  await runner.act(P, ID, { type: 'answer', run: again.id, step: '바꾸기', value: '8087' });
  const done = await ended(PLACE, '고친다');
  assert.equal(done.status, 'done', steps(done));
  assert.equal(done.steps[0].output.verdict.title, `${PLACE} → :8087로 바꿨어요`);
  assert.match(routes(), new RegExp(`\\{ base: '${PLACE.replaceAll('.', '\\.')}', port: 8087 \\},`));
  assert.deepEqual((await row(PLACE)).meta, ['→ :8087'], '끝난 직후 목록을 새로 가져온다(refresh: after)');
});

test('경로 줄의 [바꾸기]: 넘길 서버를 그 자리에서 고친다', async () => {
  const id = `${MAP}/favorite/config`;
  await runner.act(P, ID, { type: 'start', feed: FEED, item: id, workflow: '바꾸기' });
  const asked = await waiting(id, '서버를 묻는다');
  assert.equal(asked.status, 'input', steps(asked));
  assert.deepEqual([asked.steps[0].ask.inline, asked.steps[0].ask.value, asked.steps[0].ask.free_label], [true, 'https://sandbox-map.devel.kakao.com', '적용']);
  assert.deepEqual(lastEdit().slice(3), [`--base=${MAP}`, '--path=/favorite/config']);
  await runner.act(P, ID, { type: 'answer', run: asked.id, step: '바꾸기', value: 'https://map.devel.kakao.com' });
  const done = await ended(id, '고친다');
  assert.equal(done.steps[0].output.verdict.title, `${id} → https://map.devel.kakao.com(으)로 넘겨요`);
  assert.deepEqual((await row(id)).meta, ['→ https://map.devel.kakao.com']);
  assert.match(routes(), /target: 'https:\/\/map\.devel\.kakao\.com',\n\s+paths: \[\n\s+'\/favorite\/config',/);
});

test('프록시 포트 줄의 [바꾸기]: base·path가 빈 줄 — 그만두면 아무것도 고치지 않는다', async () => {
  await runner.act(P, ID, { type: 'start', feed: FEED, item: 'proxy-port', workflow: '바꾸기' });
  const asked = await waiting('proxy-port', '포트를 묻는다');
  assert.equal(asked.status, 'input', steps(asked));
  assert.deepEqual(lastEdit().slice(3), ['--base=', '--path=']);
  assert.deepEqual([asked.steps[0].ask.inline, asked.steps[0].ask.value], [true, '18095']);
  const before_ = routes();
  await runner.act(P, ID, { type: 'answer', run: asked.id, step: '바꾸기', value: 'no' });
  const done = await ended('proxy-port', '그만둔다');
  assert.equal(done.steps[0].output.verdict.title, '바꾸지 않았어요');
  assert.equal(routes(), before_);
});

test('[도메인 더하기]: 그만두면 포트 단계를 건너뛰고, 도메인을 적으면 포트를 물어 더한 뒤 줄이 생긴다', async () => {
  await runner.act(P, ID, { type: 'start', feed: FEED, item: 'domain-proxy', workflow: '도메인 더하기' });
  const first = await waiting('domain-proxy', '도메인을 묻는다');
  assert.equal(first.status, 'input', steps(first));
  assert.deepEqual([first.steps[0].ask.inline, first.steps[0].ask.free, first.steps[0].ask.free_label], [true, true, '다음']);
  await runner.act(P, ID, { type: 'answer', run: first.id, step: '도메인', value: 'no' });
  const quit = await ended('domain-proxy', '그만둔다');
  assert.equal(quit.status, 'done', steps(quit));
  assert.deepEqual(quit.steps.map(s => s.status), ['done', 'skipped'], '도메인을 고르지 않았으니 포트는 묻지 않는다');
  assert.equal(quit.steps[0].output.verdict.title, '더하지 않았어요');

  await runner.act(P, ID, { type: 'start', feed: FEED, item: 'domain-proxy', workflow: '도메인 더하기' });
  const ask1 = await until('domain-proxy', r => r.id !== quit.id && r.status === 'input', '도메인을 다시 묻는다');
  await runner.act(P, ID, { type: 'answer', run: ask1.id, step: '도메인', value: 'Applink-hash.fedev.kakao.com' });
  const ask2 = await until('domain-proxy', r => r.id === ask1.id && r.status === 'input' && r.steps[1].status === 'input', '포트를 묻는다');
  const port = ask2.steps[1].ask;
  assert.deepEqual([port.inline, port.free_label, port.free_type], [true, '더하기', 'number']);
  assert.match(port.value, /^\d+$/);
  assert.match(port.question, /^applink-hash\.fedev\.kakao\.com을\(를\) 몇 번 포트로/);
  await runner.act(P, ID, { type: 'answer', run: ask2.id, step: '포트', value: '8082' });
  const done = await until('domain-proxy', r => r.id === ask1.id && ['done', 'stopped'].includes(r.status), '더한다');
  assert.equal(done.status, 'done', steps(done));
  assert.match(done.steps[1].output.verdict.title, /^applink-hash\.fedev\.kakao\.com → :8082를 더했어요 · \[현재 IP로 fedev 등록\]/);
  assert.deepEqual((await row('applink-hash.fedev.kakao.com')).meta, ['→ :8082']);
  assert.equal((await row('domain-proxy')).meta[1], '도메인 3개');
});
