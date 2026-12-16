// 실시간 패널 — 화면(html)을 주고, 보는 동안 run 을 흘려보내기로 띄워 새 줄을 바로 넘기며, 명령은 cmd 에 인자를 붙여 돌린다
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-panel-'));
Object.assign(process.env, { PKM_HOME: path.join(T, 'home'), PKM_HOST_NAME: '집맥', PKM_RUNNER_TICK: '999999' });
const DATA = path.join(T, 'data'), P = '개인', ID = 'panel-demo';
fs.mkdirSync(path.join(DATA, P), { recursive: true });

const jobs = new Map(); let n = 0;
const ai = http.createServer(async (req, res) => {
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  let body = ''; for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/v1/plugins') return send(req.method === 'POST' ? 201 : 200, { plugins: [] });
  if (u.pathname === '/v1/jobs' && req.method === 'POST'){
    const id = `job${++n}`, file = path.join(body.plugin.root, body.plugin_script);
    if (body.stream){
      const j = { id, status: 'running', stream: true, last: null, args: body.args };
      const ch = spawn(process.execPath, [file, ...body.args]); j.ch = ch; let buf = '';
      ch.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0){ const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l[0] === '{') j.last = { n: (j.last?.n || 0) + 1, at: new Date().toISOString(), out: l }; } });
      jobs.set(id, j); return send(202, { job: { ...j, ch: undefined } });
    }
    const out = execFileSync(process.execPath, [file, ...body.args], { encoding: 'utf8' });
    const j = { id, status: 'done', args: body.args, result: { exit_code: 0, stdout: out, stderr: '' } }; jobs.set(id, j);
    return send(201, { job: j });
  }
  const m = u.pathname.match(/^\/v1\/jobs\/(\w+)$/), j = m && jobs.get(m[1]);
  if (j && req.method === 'DELETE'){ if (j.ch) j.ch.kill(); j.status = 'canceled'; return send(200, { job: { ...j, ch: undefined } }); }
  if (j) return send(200, { job: { ...j, ch: undefined } });
  send(404, {});
});
let runner;
const sleep = ms => new Promise(r => setTimeout(r, ms));
before(async () => {
  await new Promise(r => ai.listen(0, '127.0.0.1', r));
  const conn = { url: `http://127.0.0.1:${ai.address().port}`, token: 'test-token-0123456789' };
  const plugins = await import('../server/plugins.js');
  const { createRunner } = await import('../server/runner.js');
  const ins = await plugins.inspect({ local: new URL('./fixtures/plugin-panel/', import.meta.url).pathname });
  assert.equal(ins.ok, true, ins.errors.join());
  await plugins.install(path.join(DATA, P), ins.stage);
  runner = createRunner({ DATA, listProfiles: async () => [{ name: P }] });
  await runner.setRunner(P, { on: true, ai: conn });
  await runner.setLocal(P, ID, { settings: { room: '미니' } });
});
after(() => { for (const j of jobs.values()) j.ch?.kill(); ai.close(); fs.rmSync(T, { recursive: true, force: true }); });

test('검사기 — html 이 없거나 선언하지 않은 스크립트면 받지 않는다', async () => {
  const { validate } = (await import('../web/js/pkm-plugin.js')).default;
  const md = '---\npkm_plugin: 1\nid: x\nname: x\nversion: 0.1.0\npermissions:\n  bundled: [scripts/a.mjs]\n---\n';
  const v = validate([{ path: 'plugin.md', size: md.length, text: md }, { path: 'panels/a.md', size: 0, text: '## 가\n- html: panels/없음.html\n- run: scripts/b.mjs\n' }, { path: 'scripts/a.mjs', size: 0, text: '' }]);
  assert.ok(v.errors.some(e => /html\(panels/.test(e)), v.errors.join());
  assert.ok(v.errors.some(e => /run가 permissions.bundled/.test(e)), v.errors.join());
});

test('상태에 패널 이름이 보이고, 화면 글을 준다', async () => {
  const st = await runner.status(P);
  assert.deepEqual(st.plugins[ID].panels.map(g => g.name), ['계기판']);
  const h = await runner.panelHtml(P, ID, '계기판');
  assert.match(h.html, /id="v"/); assert.equal(h.live, true); assert.equal(h.cmd, true);
  await assert.rejects(runner.panelHtml(P, ID, '없음'), /실시간 패널이 없어요/);
});

test('보는 동안 run 을 하나만 띄워 새 줄을 바로 넘기고, 다 떠나면 끝낸다', async () => {
  const a = [], b = [];
  const offA = await runner.panelLive(P, ID, '계기판', m => a.push(m));
  const offB = await runner.panelLive(P, ID, '계기판', m => b.push(m));
  for (let i = 0; i < 40 && a.length < 3; i++) await sleep(50);
  assert.ok(a.length >= 3, `받은 줄 ${a.length}`);
  const first = JSON.parse(a[0].data); assert.equal(first.live.room, '미니');
  assert.ok(b.length >= 2);
  const streams = [...jobs.values()].filter(j => j.stream);
  assert.equal(streams.length, 1, '보는 사람이 둘이어도 하나만');
  assert.ok(streams[0].args.includes('--stream'));
  offA(); assert.equal(streams[0].status, 'running');
  offB(); await sleep(50);
  assert.equal(streams[0].status, 'canceled');
});

test('명령은 cmd 에 인자를 붙여 돌리고 결과 JSON 을 돌려준다', async () => {
  const r = await runner.panelCmd(P, ID, '계기판', ['set', '{"on":true}']);
  assert.equal(r.ok, true); assert.equal(r.out.room, '미니'); assert.deepEqual(r.out.args, ['set', '{"on":true}']);
  await assert.rejects(runner.panelCmd(P, ID, '계기판', [1]), /명령 인자/);
});
