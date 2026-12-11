// 흘려보내기 목록(stream: yes) — 화면을 보는 동안 스크립트를 한 번 띄워 두고 마지막 줄을 바로 목록에 반영, 안 보면 끝내고, 옛 AI 서버면 live 주기로
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-stream-'));
Object.assign(process.env, { PKM_HOME: path.join(T, 'home'), PKM_HOST_NAME: '집맥', PKM_RUNNER_TICK: '999999', PKM_LIVE_SEEN_MS: '1500' });
const DATA = path.join(T, 'data'), P = '개인', ID = 'stream-demo';
fs.mkdirSync(path.join(DATA, P), { recursive: true });

// 가짜 pkm-ai-server — stream 작업은 띄워 두고 마지막 JSON 줄만 돌려준다. old 이면 stream 을 모르는 옛 버전처럼
const jobs = new Map(); let n = 0, old = false;
const ai = http.createServer(async (req, res) => {
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  let body = ''; for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/v1/plugins') return send(req.method === 'POST' ? 201 : 200, { plugins: [] });
  if (u.pathname === '/v1/jobs' && req.method === 'POST'){
    const id = `job${++n}`, file = path.join(body.plugin.root, body.plugin_script);
    if (body.stream && !old){
      const j = { id, status: 'running', stream: true, last: null, args: body.args };
      const ch = spawn(process.execPath, [file, ...body.args]); j.ch = ch; let buf = '';
      ch.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0){ const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l[0] === '{') j.last = { n: (j.last?.n || 0) + 1, at: new Date().toISOString(), out: l }; } });
      ch.on('exit', () => { if (j.status === 'running') j.status = 'error'; });
      jobs.set(id, j); return send(202, { job: { ...j, ch: undefined } });
    }
    if (body.stream){ const j = { id, status: 'queued', args: body.args }; jobs.set(id, j); return send(202, { job: j }); }   // 옛 버전은 stream 을 모른다(그냥 스크립트로 줄 세움)
    const out = execFileSync(process.execPath, [file, ...body.args], { encoding: 'utf8' });
    const j = { id, status: 'done', args: body.args, result: { exit_code: 0, stdout: out, stderr: '' } }; jobs.set(id, j);
    return send(201, { job: j });
  }
  const m = u.pathname.match(/^\/v1\/jobs\/(\w+)$/), j = m && jobs.get(m[1]);
  if (j && req.method === 'DELETE'){ if (j.ch) j.ch.kill(); j.status = 'canceled'; return send(200, { job: { ...j, ch: undefined } }); }
  if (j) return send(200, { job: { ...j, ch: undefined } });
  send(404, {});
});
let runner, conn;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const feed = async () => (await runner.status(P)).plugins[ID].state.feeds['시세'];
before(async () => {
  await new Promise(r => ai.listen(0, '127.0.0.1', r));
  conn = { url: `http://127.0.0.1:${ai.address().port}`, token: 'test-token-0123456789' };
  const plugins = await import('../server/plugins.js');
  const { createRunner } = await import('../server/runner.js');
  const ins = await plugins.inspect({ local: new URL('./fixtures/plugin-stream/', import.meta.url).pathname });
  assert.equal(ins.ok, true, ins.errors.join());
  await plugins.install(path.join(DATA, P), ins.stage);
  runner = createRunner({ DATA, listProfiles: async () => [{ name: P }] });
  await runner.setRunner(P, { on: true, ai: conn });
});
after(() => { for (const j of jobs.values()) j.ch?.kill(); ai.close(); fs.rmSync(T, { recursive: true, force: true }); });

test('stream 은 live 와 함께만 — 검사기가 막는다', async () => {
  const { validate } = (await import('../web/js/pkm-plugin.js')).default;
  const md = '---\npkm_plugin: 1\nid: x\nname: x\nversion: 0.1.0\npermissions:\n  bundled: [scripts/a.mjs]\n---\n';
  const v = validate([{ path: 'plugin.md', size: md.length, text: md }, { path: 'feeds/a.md', size: 0, text: '## 가\n- run: scripts/a.mjs\n- stream: yes\n' }, { path: 'scripts/a.mjs', size: 0, text: '' }]);
  assert.ok(v.errors.some(e => /stream은 yes만, live와 함께/.test(e)), v.errors.join());
});

test('보는 동안 스크립트 하나를 띄워 두고 바뀌는 줄을 바로 목록에 — 안 보면 끝낸다', async () => {
  await runner.status(P, ID);   // 화면이 보고 있다(?live=)
  let f, first;
  for (let i = 0; i < 40; i++){ await runner.streamTick(); f = await feed(); if (f?.ok && f.items[0]) break; await sleep(50); }
  first = f.items[0].title;
  assert.match(first, /^값 1\d\d$/); assert.deepEqual(f.items[0].meta, ['흘려보내기']);
  for (let i = 0; i < 20; i++){ await sleep(100); await runner.status(P, ID); await runner.streamTick(); f = await feed(); if (f.items[0].title !== first) break; }
  assert.notEqual(f.items[0].title, first, '다음 줄이 반영돼야');
  const streamJobs = [...jobs.values()].filter(j => j.stream);
  assert.equal(streamJobs.length, 1, '스크립트를 새로 띄우지 않는다'); assert.ok(streamJobs[0].args.includes('--stream'));
  await runner.tick();   // 흘려보내기가 받는 동안 live 주기 가져오기는 쉰다
  assert.equal([...jobs.values()].filter(j => !j.stream).length, 0);
  await sleep(1700); await runner.streamTick(); await sleep(100);   // 화면을 닫았다
  assert.equal(streamJobs[0].status, 'canceled');
});

test('AI 서버가 stream 을 모르면 live 주기로 가져온다', async () => {
  old = true;
  const before = jobs.size;
  await runner.status(P, ID); await runner.streamTick(); await sleep(100);
  assert.equal(jobs.get(`job${n}`).status, 'canceled', '모르는 서버에 띄운 작업은 바로 거둔다');
  const sf = path.join(DATA, P, '_플러그인/.state', `${ID}.json`), st = JSON.parse(fs.readFileSync(sf, 'utf8'));
  st.feeds['시세'].at = new Date(Date.now() - 60000).toISOString(); fs.writeFileSync(sf, JSON.stringify(st));   // live(10초) 가 지났다
  await runner.tick();
  const f = await feed();
  assert.equal(f.ok, true, f.error); assert.deepEqual(f.items[0].meta, ['한 번']);
  assert.ok([...jobs.values()].slice(before).some(j => !j.stream && j.status === 'done'));
});
