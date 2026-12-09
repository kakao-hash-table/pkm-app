// 개발 도구 플러그인(plugins/dev-tools) — 명령 찾기, --port 붙이기, 프로젝트·에이전트 목록, 개발 서버 띄우기·멈추기, domain-proxy
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

// 진짜 ~/.pkm-app·~/.nvm을 건드리지 않게 이 파일의 HOME을 임시 폴더로 — 띄우는 스크립트도 이 HOME을 받는다
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-dev-tools-')));
const HOME = path.join(tmp, 'home');
fs.mkdirSync(HOME);
process.env.HOME = HOME;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const PLUGIN = new URL('../plugins/dev-tools/', import.meta.url).pathname;
const SCRIPTS = path.join(PLUGIN, 'scripts');
const dev = await import(path.join(SCRIPTS, 'devserver.mjs'));
const agents = await import(path.join(SCRIPTS, 'agents.mjs'));
const run = async (script, ...args) => {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(SCRIPTS, script), ...args], { env: { ...process.env, HOME }, timeout: 60000 });
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 1, `JSON 한 줄이어야 해요: ${stdout}`);
  return JSON.parse(lines[0]);
};
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)); };
const project = (name, files) => { const d = path.join(tmp, name); for (const [f, t] of Object.entries(files)) write(path.join(d, f), t); return d; };

test('명령 찾기: dev·serve·local → start* → pnpm 워크스페이스 → gradle → 설치', () => {
  const d = project('mono', {
    'package.json': { scripts: { 'start:prod': 'node dist', build: 'tsc', dev: 'next dev', serve: 'vite preview', 'local:mock': 'node mock.js', start: 'node .', 'develop': 'x', 'dev-api': 'node api' } },
    'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': 'packages: [apps/*]',
    'apps/web/package.json': { name: '@acme/web', scripts: { dev: 'vite' } },
    'apps/api/package.json': { name: 'api', scripts: { start: 'node .' } },
    'sites/docs/package.json': { scripts: { dev: 'astro dev' } },
    'gradlew': '#!/bin/sh', 'build.gradle.kts': ''
  });
  const r = dev.detect(d);
  assert.equal(r.pm, 'pnpm');
  assert.deepEqual(r.commands.map(c => c.command), ['pnpm dev', 'pnpm serve', 'pnpm local:mock', 'pnpm dev-api', 'pnpm start:prod', 'pnpm start',
    'pnpm --filter @acme/web dev', 'pnpm --filter docs dev', './gradlew bootRun', 'pnpm install']);
  assert.deepEqual(r.commands.map(c => c.port), [true, true, false, false, false, false, true, true, false, false]);
  assert.ok(r.commands.at(-1).install && r.commands.at(-2).gradle);

  assert.deepEqual(dev.detect(project('y', { 'package.json': { scripts: { start: 'react-scripts start' } }, 'yarn.lock': '' })).commands.map(c => c.command), ['yarn start', 'yarn install']);
  assert.deepEqual(dev.detect(project('n', { 'package.json': { scripts: { dev: 'node server.js' } } })).commands.map(c => c.command), ['npm run dev', 'npm install']);
  // pnpm-workspace.yaml 없이 lock만 있으면 apps/*를 보지 않는다
  assert.deepEqual(dev.detect(project('p', { 'package.json': {}, 'pnpm-lock.yaml': '', 'apps/web/package.json': { scripts: { dev: 'vite' } } })).commands.map(c => c.command), ['pnpm install']);
  const g = dev.detect(project('spring', { gradlew: '#!/bin/sh', 'build.gradle': '' }));
  assert.equal(g.pm, null);
  assert.deepEqual(g.commands.map(c => c.command), ['./gradlew bootRun']);
  assert.deepEqual(dev.detect(project('empty', { 'README.md': '' })).commands, []);
  // 노트의 Spring 프로필 명령은 gradle 프로젝트에서만, 프로필 글자만
  const sp = project('spring-prof', { gradlew: '#!/bin/sh', 'build.gradle': '' });
  assert.deepEqual(dev.detect(sp, './gradlew bootRun --args=--spring.profiles.active=dev,local').commands.map(c => c.argv),
    [['./gradlew', 'bootRun', '--args=--spring.profiles.active=dev,local'], ['./gradlew', 'bootRun']]);
  assert.deepEqual(dev.detect(sp, './gradlew bootRun --args=--spring.profiles.active=dev;rm').commands.map(c => c.command), ['./gradlew bootRun']);
  assert.deepEqual(dev.detect(project('np', { 'package.json': {} }), './gradlew bootRun --args=--spring.profiles.active=dev').commands.map(c => c.command), ['npm install']);
});

test('--port: next·vite·webpack·nuxt·astro에만, npm만 -- 뒤에(pnpm·yarn은 --까지 넘겨 next가 폴더로 읽는다)', () => {
  const c = (argv, script) => ({ argv, port: dev.detect(project('port-' + Math.random().toString(36).slice(2), { 'package.json': { scripts: { dev: script } } })).commands[0].port });
  for (const s of ['next dev', 'vite', 'vite --host', 'npx astro dev', 'webpack serve', 'webpack-dev-server --hot', 'nuxt dev', 'nuxi dev', 'cross-env A=1 next dev']) assert.equal(c(['npm', 'run', 'dev'], s).port, true, s);
  for (const s of ['node server.js', 'next-sitemap', 'node next.js', 'tsx watch src', 'rails s', 'next dev && echo done', 'node setup.js; vite', 'next build']) assert.equal(c(['npm', 'run', 'dev'], s).port, false, s);
  const on = argv => ({ argv, port: true });
  assert.deepEqual(dev.withPort(on(['npm', 'run', 'dev']), 3001), ['npm', 'run', 'dev', '--', '--port', '3001']);
  assert.deepEqual(dev.withPort(on(['pnpm', 'dev']), 3001), ['pnpm', 'dev', '--port', '3001']);
  assert.deepEqual(dev.withPort(on(['pnpm', '--filter', 'web', 'dev']), 5173), ['pnpm', '--filter', 'web', 'dev', '--port', '5173']);
  assert.deepEqual(dev.withPort(on(['yarn', 'dev']), 3001), ['yarn', 'dev', '--port', '3001']);
  assert.deepEqual(dev.withPort({ argv: ['npm', 'run', 'dev'], port: false }, 3001), ['npm', 'run', 'dev']);
  assert.deepEqual(dev.withPort({ argv: ['./gradlew', 'bootRun'], port: false, gradle: true }, 8081), ['./gradlew', 'bootRun', '--args=--server.port=8081']);
  assert.deepEqual(dev.withPort({ argv: ['./gradlew', 'bootRun', '--args=--spring.profiles.active=dev,local'], gradle: true }, 8090), ['./gradlew', 'bootRun', '--args=--spring.profiles.active=dev,local --server.port=8090']);
  assert.deepEqual(dev.withPort(on(['npm', 'run', 'dev']), null), ['npm', 'run', 'dev']);
});

test('node 버전: .nvmrc·.node-version을 ~/.nvm 버전에 맞춘다', () => {
  for (const v of ['v18.17.0', 'v18.20.4', 'v20.11.1', 'v20.9.0']) fs.mkdirSync(path.join(HOME, '.nvm/versions/node', v, 'bin'), { recursive: true });
  const nv = (file, text) => dev.nodeFor(project('nv-' + Math.random().toString(36).slice(2), { [file]: text }));
  assert.deepEqual(nv('.nvmrc', '18\n'), { want: '18', version: '18.20.4', bin: path.join(HOME, '.nvm/versions/node/v18.20.4/bin') });
  assert.equal(nv('.nvmrc', 'v18.17').version, '18.17.0');
  assert.equal(nv('.node-version', '20').version, '20.11.1');
  assert.equal(nv('.nvmrc', '18.1').version, '18.20.4');   // 18.1은 없으니 같은 주 버전에서 가장 높은 것
  assert.equal(nv('.nvmrc', '20.12.0').version, '20.11.1');   // .nvmrc 24.11.1에 nvm 24.22.1만 있을 때처럼
  assert.deepEqual(nv('.nvmrc', '22'), { want: '22', version: null, bin: null });
  assert.equal(nv('.nvmrc', 'lts/*').version, null);
  assert.equal(dev.nodeFor(project('nv-none', { 'package.json': {} })), null);
  assert.equal(dev.nodeFor(project('nv-eng', { 'package.json': { engines: { node: '>=20.9' } } })).version, '20.11.1', '.nvmrc가 없으면 engines.node의 주 버전으로');
  assert.equal(dev.nodeFor(project('nv-eng2', { 'package.json': { engines: { node: '^18' } }, '.nvmrc': '20' })).version, '20.11.1', '.nvmrc가 먼저');
});

test('devserver.mjs는 개발 도구와 FE 프로젝트가 똑같은 사본을 갖는다(한쪽만 고치지 않게)', () => {
  const read = id => fs.readFileSync(new URL(`../plugins/${id}/scripts/devserver.mjs`, import.meta.url), 'utf8');
  assert.equal(read('fe-projects'), read('dev-tools'));
});

test('projects.mjs와 devserver.mjs의 공통 코드가 같다', () => {
  const block = f => { const t = fs.readFileSync(path.join(SCRIPTS, f), 'utf8'); return t.slice(t.indexOf('// ---- 공통:'), t.indexOf('// ---- 공통 끝 ----')); };
  assert.ok(block('devserver.mjs').length > 1000);
  assert.equal(block('projects.mjs'), block('devserver.mjs'));
});

test('프로젝트 목록: 폴더/* 펼치기, 항목 모양, 없는 폴더는 note', async () => {
  const root = path.join(tmp, 'code');
  project('code/alpha', { 'package.json': { scripts: { dev: 'vite' } }, '.nvmrc': '20' });
  project('code/beta', { gradlew: '', 'build.gradle': '' });
  project('code/.hidden', { 'package.json': {} });
  write(path.join(root, 'notes.txt'), 'not a folder');
  const single = project('single', { 'package.json': { scripts: { start: 'node .' } } });
  execFileSync('git', ['init', '-q', '-b', 'feature/x', single]);
  fs.symlinkSync(single, path.join(root, 'linked'));

  const r = await run('projects.mjs', 'list', `--projects=${root}/*\n# 주석\n${single}\n${path.join(tmp, 'nope')}\n${single}`);
  assert.deepEqual(r.items.map(i => i.title), ['alpha', 'beta', 'linked', 'single']);
  const [alpha, beta, linked, one] = r.items;
  const { project: controls, busy, log, pid: unusedPid, ...vars } = alpha.vars;
  assert.equal(JSON.parse(controls).commands[0].script, 'vite');
  assert.ok(Array.isArray(JSON.parse(busy)));
  assert.deepEqual({ ...alpha, vars }, { id: path.join(root, 'alpha'), title: 'alpha', url: '', meta: ['멈춤', 'npm run dev', 'node 20.11.1'], tags: [], detail: [], vars: { path: path.join(root, 'alpha'), name: 'alpha', command: 'npm run dev', port: '', avoid: '' } });
  assert.deepEqual(beta.meta, ['멈춤', './gradlew bootRun']);
  assert.equal(linked.id, path.join(root, 'linked'));
  assert.deepEqual(one.meta, ['멈춤', 'npm run start', 'feature/x']);
  assert.match(r.note, /찾지 못한 폴더: .*nope/);

  // ~ 펼치기와 빈 설정
  fs.mkdirSync(path.join(HOME, 'proj-in-home'));
  assert.deepEqual((await run('projects.mjs', 'list', '--projects=~/proj-in-home')).items.map(i => i.id), [path.join(HOME, 'proj-in-home')]);
  const empty = await run('projects.mjs', 'list', '--projects=');
  assert.deepEqual(empty.items, []);
  assert.match(empty.note, /프로젝트/);
});

test('FE 프로젝트 노트: 로컬 폴더를 더하고, 노트의 실행 명령(찾은 명령일 때만)을 띄울 명령으로, 배포·브랜치 한 줄', async () => {
  const profile = path.join(tmp, 'profile'), notes = path.join(profile, '01_지식', '맥락노트', 'FE 프로젝트');
  const web = project('fe/web', { 'package.json': { scripts: { dev: 'vite', 'dev:mock': 'vite --mode mock' } } });
  const odd = project('fe/odd', { 'package.json': { scripts: { dev: 'vite' } } });
  write(path.join(notes, 'web.md'), `---
type: context
---
# 내용
- 레포: a/web
- 로컬: ${web}
- 실행: \`npm run dev:mock\` · 목 서버로 (명시)
- 배포: Jenkins · real은 금요일 (관례)
- 브랜치: feature/* → develop → main (관례)
`);
  write(path.join(notes, 'odd.md'), `# 내용
- 레포: a/odd
- 로컬: ${odd}
- 실행: \`rm -rf /\` · 노트가 틀려도 찾은 명령만 띄운다
`);
  write(path.join(notes, 'gone.md'), `# 내용
- 레포: a/gone
- 로컬: ${path.join(tmp, 'fe/없음')}
`);

  const r = await run('projects.mjs', 'list', `--projects=${web}`, '--fe=FE 프로젝트', `--profile=${profile}`);
  assert.deepEqual(r.items.map(i => i.title), ['web', 'odd']);   // 설정 폴더와 겹치면 한 번, 없는 폴더는 뺀다
  const [w, o] = r.items;
  assert.equal(w.vars.command, 'npm run dev:mock');
  assert.deepEqual(w.detail, [{ text: '브랜치 feature/* → develop → main (관례) · 배포 Jenkins' }]);
  assert.equal(o.vars.command, 'npm run dev');
  assert.equal(w.vars.port, '');
  const pr = await import(path.join(SCRIPTS, 'projects.mjs'));
  assert.equal(pr.portOf({ 실행: '`./gradlew bootRun` · 포트 8090 · mmap-hash.fedev.kakao.com' }), 8090);
  assert.equal(pr.portOf({ 실행: '`pnpm dev` · 포트 99999' }), null);
  // 묶음을 비우면 노트를 보지 않는다
  assert.deepEqual((await run('projects.mjs', 'list', `--projects=${web}`, '--fe=', `--profile=${profile}`)).items.map(i => i.title), ['web']);
});

test('에이전트 목록: 프런트매터 읽기', async () => {
  const d = path.join(tmp, 'agents');
  write(path.join(d, 'reviewer.md'), '---\nname: code-reviewer\ndescription: "리뷰어: 변경을 읽고\\n지적만 한다"\nmodel: sonnet\ntools: Read, Grep\n---\n\n프롬프트 본문\n');
  write(path.join(d, 'writer.md'), "---\nname: 'writer'\ndescription: >\n  글을 쓰는\n  에이전트\ntools:\n  - Read\n  - Write\nmodel: opus\n---\n본문\n");
  write(path.join(d, 'plain.md'), '그냥 글\n');
  write(path.join(d, '.draft.md'), '---\nname: draft\n---\n');
  write(path.join(d, 'notes.txt'), 'x');
  assert.deepEqual(agents.frontmatter(fs.readFileSync(path.join(d, 'writer.md'), 'utf8')), { name: 'writer', description: '글을 쓰는 에이전트', tools: 'Read, Write', model: 'opus' });
  assert.deepEqual(agents.frontmatter('---\ntools: [Read, "Bash"]\n---\n'), { tools: 'Read, Bash' });

  const r = await run('agents.mjs', 'list', `--dirs=${d}\n${path.join(tmp, 'no-agents')}`);
  assert.deepEqual(r.items.map(i => i.title), ['code-reviewer', 'plain', 'writer']);
  assert.deepEqual(r.items[0], { id: path.join(d, 'reviewer.md'), title: 'code-reviewer', meta: ['리뷰어: 변경을 읽고 지적만 한다', 'sonnet', d], vars: { path: path.join(d, 'reviewer.md'), dir: d, name: 'code-reviewer' } });
  assert.deepEqual(r.items[1].meta, [d]);
  assert.match(r.note, /no-agents/);
  const long = path.join(HOME, '.claude/agents/long.md');
  write(long, `---\nname: long\ndescription: ${'가'.repeat(200)}\n---\n`);
  const h = await run('agents.mjs', 'list', '--dirs=~/.claude/agents');
  assert.equal(h.items[0].meta[0].length, 80);
  assert.equal(h.items[0].meta[1], '~/.claude/agents');
});

const freePort = () => new Promise(res => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const get = async url => { try { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); return await r.text(); } catch { return null; } };

test('개발 서버: 띄운 스크립트가 끝나도 서버는 돌고, 상태에 주소가 보이고, 멈추면 꺼진다', { timeout: 90000 }, async () => {
  const d = project('web-app', {
    'package.json': { name: 'web-app', scripts: { dev: 'node server.js', build: 'echo' } },
    'server.js': "require('http').createServer((q, s) => s.end('hello ' + process.pid)).listen(Number(process.env.PORT), () => console.log('ready', process.env.PORT));"
  });
  let pid = null;
  after(() => { if (pid) try { process.kill(-pid, 'SIGKILL'); } catch {} });

  const pick = await run('devserver.mjs', 'pick', `--path=${d}`);
  assert.deepEqual(pick.ask.choices.map(c => c.value), ['npm run dev', 'npm install']);
  assert.equal(pick.ask.choices[0].recommended, true);
  assert.deepEqual(await run('devserver.mjs', 'pick', `--path=${d}`, '--answer=npm run dev'), { command: 'npm run dev', summary: 'npm run dev' });
  assert.match((await run('devserver.mjs', 'start', `--path=${d}`, '--command=rm -rf /', '--answer=3000').catch(e => JSON.parse(e.stdout))).error, /찾은 명령이 아니에요/);

  const ask = await run('devserver.mjs', 'start', `--path=${d}`, '--command=npm run dev');
  assert.equal(ask.ask.free, true);
  assert.match(ask.ask.placeholder, /^\d+$/);

  const port = await freePort();
  const started = await run('devserver.mjs', 'start', `--path=${d}`, '--command=npm run dev', `--answer=${port}`);
  // 여기까지 오면 start 스크립트(작업)는 이미 끝났다
  const url = `http://localhost:${port}/`;
  assert.equal(started.summary, `${url} 에서 실행 중`);
  pid = started.pid;
  assert.equal(Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim()), pid, '새 프로세스 그룹의 우두머리여야 해요');
  await new Promise(r => setTimeout(r, 500));
  assert.match(await get(`http://127.0.0.1:${port}/`), /^hello \d+$/);

  const st = await run('devserver.mjs', 'status', `--path=${d}`);
  assert.equal(st.running, true);
  assert.equal(st.url, url);
  assert.equal(st.summary, `${url} 에서 실행 중`);
  const state = JSON.parse(fs.readFileSync(path.join(HOME, '.pkm-app/dev-tools/web-app.json'), 'utf8'));
  assert.deepEqual({ pid: state.pid, command: state.command, port: state.port, cwd: state.cwd }, { pid, command: 'npm run dev', port, cwd: d });
  assert.ok(state.startedAt);
  assert.match(fs.readFileSync(path.join(HOME, '.pkm-app/dev-tools/web-app.log'), 'utf8').split('\n')[0], new RegExp(`^\\$ npm run dev # ${d} · node \\S+ · 포트 ${port}$`));

  const listed = (await run('projects.mjs', 'list', `--projects=${d}`)).items[0];
  assert.deepEqual([listed.meta[0], listed.tags, listed.url, listed.vars.url], [`실행 중 · ${url}`, ['실행 중'], url, url]);
  assert.equal((await run('devserver.mjs', 'pick', `--path=${d}`)).summary, `이미 ${url} 에서 실행 중이에요`);
  assert.equal((await run('devserver.mjs', 'start', `--path=${d}`, '--command=npm run dev', `--answer=${port}`)).summary, `이미 ${url} 에서 실행 중이에요`);

  const stopped = await run('devserver.mjs', 'stop', `--path=${d}`);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.summary, `멈췄어요 (포트 ${port})`);
  assert.equal(await get(`http://127.0.0.1:${port}/`), null);
  assert.equal((await run('devserver.mjs', 'status', `--path=${d}`)).running, false);
  assert.equal((await run('devserver.mjs', 'stop', `--path=${d}`)).summary, '이미 멈춰 있어요');
  pid = null;

  // 다시 띄울 때 지난 포트를 먼저 권한다
  assert.equal((await run('devserver.mjs', 'start', `--path=${d}`, '--command=npm run dev')).ask.placeholder, String(port));
});

test('띄우기 한 번에(up): 묻지 않고 넘겨받은 명령·빈 포트로 띄우고, [명령·포트 바꾸기]면 명령 → 포트를 묻는다', { timeout: 90000 }, async () => {
  const d = project('one-click', {
    'package.json': { name: 'one-click', scripts: { dev: 'node server.js', 'dev:alt': 'node server.js' } },
    'server.js': "require('http').createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT));"
  });
  let pid = null;
  after(() => { if (pid) try { process.kill(-pid, 'SIGKILL'); } catch {} });

  // 찾은 명령이 아니면(노트가 틀렸거나 '-') 띄우지 않고 고르게 묻는다
  const bad = await run('devserver.mjs', 'up', `--path=${d}`, '--command=rm -rf /');
  assert.deepEqual(bad.ask.choices.map(c => c.value), ['cmd=npm run dev', 'cmd=npm run dev:alt', 'npm install']);
  assert.match(bad.ask.hint, /찾은 명령이 아니에요/);
  assert.equal(bad.ask.inline, true);
  assert.doesNotMatch((await run('devserver.mjs', 'up', `--path=${d}`, '--command=-')).ask.hint, /찾은 명령이 아니에요/);
  assert.ok((await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', '--answer=?')).ask, '[명령 바꾸기]는 묻는다');

  const up = await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', '--answer=npm run dev:alt');
  pid = up.pid;
  assert.match(up.summary, /^http:\/\/localhost:\d+\/ 에서 실행 중$/);
  assert.equal(up.command, 'npm run dev:alt');
  assert.deepEqual(up.change, { label: '명령·포트 바꾸기', value: '?' });
  assert.match(await get(up.url.replace('localhost', '127.0.0.1')), /^ok$/);
  // 목록은 지난번에 띄운 명령을 띄울 명령으로 둔다
  assert.equal((await run('projects.mjs', 'list', `--projects=${d}`)).items[0].vars.command, 'npm run dev:alt');
  assert.match((await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev')).summary, /^이미 .* 실행 중이에요$/);
  await run('devserver.mjs', 'stop', `--path=${d}`);
  pid = null;

  // 노트의 포트가 비어 있으면 그 포트로
  const want = await freePort();
  const fixed = await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', `--port=${want}`);
  pid = fixed.pid;
  assert.equal(fixed.port, want);
  await run('devserver.mjs', 'stop', `--path=${d}`);
  pid = null;

  // 다시 띄우면 (포트를 안 주면) 지난 포트를 그대로 쓴다
  const again = await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev');
  pid = again.pid;
  assert.equal(again.port, want);
  await run('devserver.mjs', 'stop', `--path=${d}`);
  pid = null;
});

test('띄우기(up): 패키지를 아직 안 받은 프로젝트는 먼저 받고 띄운다', { timeout: 120000 }, async () => {
  const d = project('need-install', {
    'package.json': { name: 'need-install', scripts: { dev: 'node server.js' }, dependencies: { local: 'file:./local' } },
    'local/package.json': { name: 'local', version: '1.0.0' },
    'server.js': "require('local/package.json'); require('http').createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT));"
  });
  let pid = null;
  after(() => { if (pid) try { process.kill(-pid, 'SIGKILL'); } catch {} });
  const up = await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev');
  pid = up.pid;
  assert.ok(up.url, JSON.stringify(up));
  assert.ok(fs.existsSync(path.join(d, 'node_modules', 'local')), '먼저 받았다');
  assert.match(fs.readFileSync(up.log, 'utf8'), /node_modules가 없어 먼저 받아요/);
  await run('devserver.mjs', 'stop', `--path=${d}`); pid = null;
});

test('개발 서버: 바로 죽으면 기록 끝을 보여 준다', { timeout: 60000 }, async () => {
  const d = project('broken', { 'package.json': { scripts: { dev: 'node -e "console.error(\'boom-err\'); process.exit(3)"' } } });
  const port = await freePort();
  const r = await run('devserver.mjs', 'start', `--path=${d}`, '--command=npm run dev', `--answer=${port}`).catch(e => JSON.parse(e.stdout));
  assert.match(r.error, /바로 멈췄어요/);
  assert.match(r.error, /boom-err/);
});

test('검사기가 개발 도구 플러그인을 받는다', () => {
  const P = createRequire(import.meta.url)('../web/js/pkm-plugin.js');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const r = P.validate(walk(PLUGIN).map(f => ({ path: path.relative(PLUGIN, f), size: fs.statSync(f).size, text: fs.readFileSync(f, 'utf8') })));
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.equal(r.manifest.id, 'dev-tools');
  assert.deepEqual(r.workflows.map(w => w.name), ['띄우기', '멈추기', '포트 종료', 'Cursor로 열기', '실행', '중지', '현재 IP로 fedev 등록', '도메인 더하기', '바꾸기', '경로 넘기기', 'AI로 고치기', 'AI 사용성 점검', 'AI로 에이전트 고치기']);
  assert.equal(r.workflows[0].steps.length, 1, '띄우기는 한 단계(묻지 않고 바로)');
  assert.equal(P.parseFeeds(fs.readFileSync(path.join(PLUGIN, 'feeds/개발.md'), 'utf8'))[0].view, 'inline');   // 실행기는 parseFeeds 그대로 쓴다
  assert.deepEqual(r.feeds.map(f => f.name), ['프로젝트', 'domain-proxy', '에이전트']);
  assert.equal(P.parseFeeds(fs.readFileSync(path.join(PLUGIN, 'feeds/개발.md'), 'utf8'))[0].search, '프로젝트 이름·명령·브랜치로 찾기', '프로젝트 목록에 찾는 칸');
  assert.equal(r.workflows.find(w => w.name === 'AI로 고치기').steps[0].kind, 'ask');
  // 도메인 더하기: 도메인을 고르지 않으면(그만두기) 포트 단계는 건너뛴다. 바꾸기는 한 단계 — 줄의 base·path로 어느 줄인지 가른다
  assert.equal(r.workflows.find(w => w.name === '도메인 더하기').steps[1].when, '{도메인.base}');
  assert.match(r.workflows.find(w => w.name === '바꾸기').steps[0].body, /edit --script=\{script\} --base=\{base\} --path=\{path\}$/);
  assert.deepEqual(r.feeds.find(f => f.name === 'domain-proxy').starts, ['실행', '중지', '현재 IP로 fedev 등록', '도메인 더하기', '경로 넘기기', '바꾸기']);
});

// 가짜 domain-proxy.js — run이면 PROXY_PORT에서 듣고, apply면 한 줄 찍고 끝난다. ROUTES 밖의 코드·주석은 그대로 남아야 한다
const fakeProxy = (port, routes) => {
  const f = path.join(tmp, `dkos-${port}`, 'domain-proxy.js');
  write(f, `#!/usr/bin/env node
// 위 설명 [괄호] 'quote'
const ROUTES = ${routes};
const PROXY_PORT = ${port}; // 8443;
const LDAP_ID = 'hash';
if (process.argv[2] === 'run') require('http').createServer((q, s) => s.end('proxy')).listen(PROXY_PORT, () => console.log('[ok] listening'));
else if (process.argv[2] === 'apply') console.log('\\x1b[36m[apply]\\x1b[0m account=hash  recordData=http://10.20.30.40:' + PROXY_PORT + '\\n\\x1b[32m[ok]\\x1b[0m applied ' + ROUTES.length);
else process.exit(2);
`);
  return f;
};

test('domain-proxy: ROUTES 블록만 읽고 고친다(백업, 프록시 포트·겹치는 포트 막기, 원격 경로 그대로)', async () => {
  const f = fakeProxy(18080, `[
  {
    base: 'map-hash.fedev.kakao.com',
    port: 8084, // 주석 ] 괄호
    remote: { target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] },
  },
  { base: 'place-hash.fedev.kakao.com', port: 8086 },
]`);
  const dp = await import(path.join(SCRIPTS, 'domain-proxy.mjs'));
  const r = dp.readProxy(f);
  assert.equal(r.port, 18080);
  assert.deepEqual(r.routes.map(x => [x.base, x.port]), [['map-hash.fedev.kakao.com', 8084], ['place-hash.fedev.kakao.com', 8086]]);

  // 줄 목록: 도메인(→ 포트), 바로 아래 그 도메인이 넘기는 경로(→ 원격 서버), 맨 끝에 프록시 포트. 줄마다 [바꾸기] 하나. 띄운 적 있는 프로젝트를 이름·포트로 붙인다
  write(path.join(HOME, '.pkm-app/dev-tools/place.json'), { cwd: path.join(tmp, 'place'), port: 8086, pid: null });
  const items = (await run('domain-proxy.mjs', 'routes', `--script=${f}`)).items;
  assert.deepEqual(items.map(i => [i.id, i.meta[0]]), [['map-hash.fedev.kakao.com', '→ :8084'], ['map-hash.fedev.kakao.com/favorite/config', '→ https://sandbox-map.devel.kakao.com'],
    ['place-hash.fedev.kakao.com', '→ :8086'], ['proxy-port', ':18080']]);
  assert.deepEqual(items.map(i => [i.vars.base, i.vars.path]), [['map-hash.fedev.kakao.com', ''], ['map-hash.fedev.kakao.com', '/favorite/config'], ['place-hash.fedev.kakao.com', ''], ['', '']]);
  assert.ok(items.every(i => i.starts.length === 1 && i.starts[0] === '바꾸기'));
  assert.deepEqual(items[0].meta, ['→ :8084', '넘기는 경로 1개']);
  assert.deepEqual(items[2].meta, ['→ :8086', 'place']);
  assert.equal(items[2].url, 'https://place-hash.fedev.kakao.com/');
  // 화면 목록(list)은 프록시 카드 뒤에 같은 줄을 잇는다
  const listed = (await run('domain-proxy.mjs', 'list', `--script=${f}`)).items;
  assert.deepEqual(listed.map(i => i.id), ['domain-proxy', ...items.map(i => i.id)]);

  // 포트는 그 자리에서 묻는다: 칸에 지금 포트를 채워 두고 [적용], 그만둘 길은 선택지로. 프록시 포트·다른 도메인 포트는 알리고 다시 묻는다
  const ask = (await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=place-hash.fedev.kakao.com')).ask;
  assert.equal(ask.value, '8086');
  assert.ok(ask.free && ask.inline);
  assert.deepEqual([ask.free_label, ask.free_type], ['적용', 'number']);
  assert.deepEqual(ask.choices.map(c => c.value), ['no']);
  assert.equal((await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=place-hash.fedev.kakao.com', '--answer=no')).summary, '바꾸지 않았어요');
  assert.match((await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=place-hash.fedev.kakao.com', '--answer=18080')).ask.hint, /프록시가 듣는 포트/);
  const clash = (await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=place-hash.fedev.kakao.com', '--answer=8084')).ask;
  assert.match(clash.hint, /map-hash/);
  assert.deepEqual(clash.choices.map(c => c.value), ['force:8084', 'no'], '겹치는 포트는 막지 않고, 그래도 쓸지 고르게 한다');
  assert.match((await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=place-hash.fedev.kakao.com', '--answer=abc')).ask.hint, /포트 번호가 아니에요/);

  const before = fs.readFileSync(f, 'utf8');
  const set = await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=place-hash.fedev.kakao.com', '--answer=8087');
  assert.equal(set.summary, 'place-hash.fedev.kakao.com → :8087로 바꿨어요');
  assert.deepEqual(set.verdict, { title: set.summary }, '결과 한 줄을 그 줄에 보인다');
  assert.equal(fs.readFileSync(f + '.pkm.bak', 'utf8'), before);
  const after_ = fs.readFileSync(f, 'utf8');
  assert.ok(after_.startsWith('#!/usr/bin/env node\n// 위 설명 [괄호] \'quote\'\nconst ROUTES = ['));
  assert.ok(after_.includes("const PROXY_PORT = 18080; // 8443;\nconst LDAP_ID = 'hash';"));
  const r2 = dp.readProxy(f);
  assert.deepEqual(r2.routes[0].remotes, [{ target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] }]);
  assert.equal(r2.routes[1].port, 8087);

  // 더하기: 꼴이 틀리면 다시 묻고, 있는 도메인이면 막고, 새 도메인은 포트를 받아 끝에 붙인다
  assert.match((await run('domain-proxy.mjs', 'add', `--script=${f}`, '--answer=evil.com')).ask.hint, /도메인 꼴이 아니에요/);
  assert.match((await run('domain-proxy.mjs', 'add', `--script=${f}`, '--answer=map-hash.fedev.kakao.com')).ask.hint, /이미 있는 도메인/);
  const first = (await run('domain-proxy.mjs', 'add', `--script=${f}`)).ask;
  assert.ok(first.free && first.inline);
  assert.equal(first.choices[first.choices.length - 1].value, 'no');
  const quit = await run('domain-proxy.mjs', 'add', `--script=${f}`, '--answer=no');
  assert.deepEqual([quit.summary, quit.base], ['더하지 않았어요', undefined], '그만두면 base를 내지 않아 포트 단계를 건너뛴다');
  assert.deepEqual(await run('domain-proxy.mjs', 'add', `--script=${f}`, '--answer=Applink-hash.fedev.kakao.com'), { base: 'applink-hash.fedev.kakao.com', summary: 'applink-hash.fedev.kakao.com' });
  // 새 도메인의 포트: 비어 있는 포트를 칸에 넣어 두고 [더하기]
  const fresh = (await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=applink-hash.fedev.kakao.com')).ask;
  assert.equal(fresh.free_label, '더하기');
  assert.match(fresh.value, /^\d+$/);
  assert.ok(![18080, 8084, 8087].includes(Number(fresh.value)), '프록시 포트와 다른 도메인 포트는 권하지 않는다');
  assert.equal((await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=applink-hash.fedev.kakao.com', '--answer=no')).summary, '더하지 않았어요');
  const add = await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=applink-hash.fedev.kakao.com', '--answer=8082');
  assert.match(add.summary, /더했어요 · \[현재 IP로 fedev 등록\]/);
  assert.deepEqual(dp.readProxy(f).routes.map(x => x.port), [8084, 8087, 8082]);

  // 지우기는 한 번 묻는다
  assert.equal((await run('domain-proxy.mjs', 'remove', `--script=${f}`, '--base=applink-hash.fedev.kakao.com')).ask.choices[0].value, 'yes');
  await run('domain-proxy.mjs', 'remove', `--script=${f}`, '--base=applink-hash.fedev.kakao.com', '--answer=yes');
  assert.equal(dp.readProxy(f).routes.length, 2);

  // 원격 주소에 따옴표를 넣는 식으로 파일을 깨뜨릴 수 없다
  assert.throws(() => dp.normalize([{ base: 'a-hash.fedev.kakao.com', port: 1, remote: { target: "https://x/'+require('fs')", paths: ['/a'] } }], 8080), /원격 주소/);
  assert.throws(() => dp.normalize([{ base: "a'.fedev.kakao.com", port: 1 }], 8080), /도메인 꼴/);
});

test('domain-proxy: 띄우기·멈추기·fedev 등록', { timeout: 60000 }, async () => {
  const port = await freePort();
  const f = fakeProxy(port, `[{ base: 'place-hash.fedev.kakao.com', port: 8086 }]`);
  let pid = null;
  after(() => { if (pid) try { process.kill(pid, 'SIGKILL'); } catch {} });
  const idle = (await run('domain-proxy.mjs', 'list', `--script=${f}`)).items[0];
  assert.equal(idle.meta[0], '멈춤');
  assert.deepEqual(idle.starts, ['실행', '현재 IP로 fedev 등록', '도메인 더하기', '경로 넘기기'], '멈춰 있으면 실행 버튼만');
  const up = await run('domain-proxy.mjs', 'run', `--script=${f}`);
  pid = up.pid;
  assert.equal(up.summary, `:${port}에서 실행 중`);
  assert.deepEqual(up.verdict, { title: `:${port}에서 실행 중` }, '결과 한 줄을 카드에 보인다');
  assert.equal(await get(`http://127.0.0.1:${port}/`), 'proxy');
  const live = (await run('domain-proxy.mjs', 'list', `--script=${f}`)).items[0];
  assert.match(live.meta[0], /^실행 중/);
  assert.deepEqual(live.starts, ['중지', '현재 IP로 fedev 등록', '도메인 더하기', '경로 넘기기'], '실행 중이면 중지 버튼만');
  assert.match((await run('domain-proxy.mjs', 'run', `--script=${f}`)).summary, /이미/);
  // 실행 중에 포트를 바꾸면 다시 띄운다
  const set = await run('domain-proxy.mjs', 'set', `--script=${f}`, '--base=place-hash.fedev.kakao.com', '--answer=8090');
  assert.match(set.summary, /다시 띄웠어요$/);
  pid = (await run('domain-proxy.mjs', 'status', `--script=${f}`)).pid;
  assert.notEqual(pid, up.pid);
  const down = await run('domain-proxy.mjs', 'stop', `--script=${f}`);
  assert.equal(down.stopped, true);
  pid = null;
  assert.equal(await get(`http://127.0.0.1:${port}/`), null);
  assert.equal((await run('domain-proxy.mjs', 'stop', `--script=${f}`)).summary, '이미 멈춰 있어요');

  // 포트를 다른 프로그램이 쓰면 오류로 멈추지 않고 끌지 묻는다. 고르면 그 프로그램을 끄고 띄운다
  const squat = spawn(process.execPath, ['-e', `require('http').createServer((q, s) => s.end('squatter')).listen(${port})`], { stdio: 'ignore' });
  after(() => { try { squat.kill('SIGKILL'); } catch {} });
  for (let i = 0; i < 50 && await get(`http://127.0.0.1:${port}/`) !== 'squatter'; i++) await new Promise(r => setTimeout(r, 100));
  const busy = (await run('domain-proxy.mjs', 'list', `--script=${f}`)).items[0];
  assert.deepEqual(busy.starts, ['실행', '현재 IP로 fedev 등록', '도메인 더하기', '경로 넘기기']);
  const asked = (await run('domain-proxy.mjs', 'run', `--script=${f}`)).ask;
  assert.match(asked.question, /다른 프로그램이 쓰고 있어요/);
  assert.equal(asked.inline, true);
  assert.deepEqual(asked.choices.map(c => c.value), [`kill:${squat.pid}`, 'no']);
  assert.equal((await run('domain-proxy.mjs', 'run', `--script=${f}`, '--answer=no')).summary, '실행하지 않았어요');
  assert.equal(await get(`http://127.0.0.1:${port}/`), 'squatter', '그만두면 끄지 않는다');
  assert.ok((await run('domain-proxy.mjs', 'run', `--script=${f}`, '--answer=kill:1')).ask, '화면이 본 PID가 아니면 끄지 않고 다시 묻는다');
  const took = await run('domain-proxy.mjs', 'run', `--script=${f}`, `--answer=kill:${squat.pid}`);
  pid = took.pid;
  assert.equal(took.summary, `:${port}에서 실행 중`);
  assert.equal(await get(`http://127.0.0.1:${port}/`), 'proxy');
  assert.equal((await run('domain-proxy.mjs', 'stop', `--script=${f}`)).verdict.title.startsWith('멈췄어요'), true);
  pid = null;

  // 등록은 domain-proxy.js가 고른 현재 IP를 결과에 적는다
  const ap = await run('domain-proxy.mjs', 'apply', `--script=${f}`);
  assert.equal(ap.ip, '10.20.30.40');
  assert.equal(ap.summary, '현재 IP 10.20.30.40로 fedev에 등록했어요');
  assert.match(ap.log_tail, /\[ok\] applied 1$/);
  // 바로 멈추거나 등록에 실패하면 첫 줄에 무엇을 할지 적는다
  const bad = fakeProxy(port + 1, `[{ base: 'place-hash.fedev.kakao.com', port: 8086 }]`);
  fs.writeFileSync(bad, fs.readFileSync(bad, 'utf8').replace(/^if \(process\.argv\[2\] === 'run'\).*$/m, "if (process.argv[2] === 'run') { console.error('error: 포트 바인딩 권한 없음. sudo로 실행하세요.'); process.exit(1); }").replace(/^else if \(process\.argv\[2\] === 'apply'\).*$/m, "else if (process.argv[2] === 'apply') { console.error('IP를 감지할 수 없습니다.'); process.exit(1); }"));
  const crash = await run('domain-proxy.mjs', 'run', `--script=${bad}`).catch(e => JSON.parse(e.stdout));
  assert.match(crash.error.split('\n')[0], /바로 멈췄어요 — .*PROXY_PORT를 8080 같은 번호로/);
  const noip = await run('domain-proxy.mjs', 'apply', `--script=${bad}`).catch(e => JSON.parse(e.stdout));
  assert.match(noip.error.split('\n')[0], /등록에 실패했어요 — .*VPN·네트워크 연결을 확인/);
  const none = await run('domain-proxy.mjs', 'list', `--script=${path.join(tmp, 'nope.js')}`);
  assert.deepEqual(none.items, []);
  assert.match(none.note, /domain-proxy.js가 없어요/);
});

test('프로젝트 포트: 노트 → 지난번 → 닮은 도메인 → 비움, 프록시 포트는 쓰지 않는다', async () => {
  const f = fakeProxy(8080, `[{ base: 'place-hash.fedev.kakao.com', port: 8086 }, { base: 'mmap-hash.fedev.kakao.com', port: 8080 }, { base: 'applink-hash.fedev.kakao.com', port: 8082 }]`);
  const root = path.join(tmp, 'cc');
  for (const n of ['place', 'place-phocus', 'applink-web', 'mmap', 'other']) project(path.join('cc', n), { 'package.json': { scripts: { dev: 'vite' } } });
  const list = async () => Object.fromEntries((await run('projects.mjs', 'list', `--projects=${root}/*`, `--proxy=${f}`)).items.map(i => [i.title, i]));
  let items = await list();
  assert.equal(items.place.vars.port, '8086');
  assert.ok(items.place.meta.includes('포트 8086(place-hash)'));
  assert.equal(items['place-phocus'].vars.port, '', '이름이 똑같은 프로젝트가 있는 도메인은 앞부분만 닮은 프로젝트에 권하지 않는다');
  assert.equal(items['applink-web'].vars.port, '8082');
  assert.equal(items.mmap.vars.port, '', '프록시 포트는 권하지 않는다');
  assert.equal(items.other.vars.avoid, '8080');
  // 지난번 포트가 도메인보다 먼저
  write(path.join(HOME, '.pkm-app/dev-tools/place.json'), { cwd: path.join(root, 'place'), port: 9001, pid: null });
  items = await list();
  assert.equal(items.place.vars.port, '9001');
  assert.ok(items.place.meta.includes('포트 9001(지난번)'));
  // 설정이 비면 domain-proxy를 보지 않는다
  assert.equal((await run('projects.mjs', 'list', `--projects=${root}/other`, '--proxy=')).items[0].vars.avoid, '');
});

test('개발 서버 띄우기(up): --avoid 포트는 넘겨받아도 쓰지 않는다', { timeout: 60000 }, async () => {
  const d = project('avoid-app', {
    'package.json': { name: 'avoid-app', scripts: { dev: 'node server.js' } },
    'server.js': "require('http').createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT));"
  });
  const bad = await freePort();
  const up = await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', `--port=${bad}`, `--avoid=${bad}`);
  after(() => { try { process.kill(-up.pid, 'SIGKILL'); } catch {} });
  assert.notEqual(up.port, bad);
  await run('devserver.mjs', 'stop', `--path=${d}`);
});

test('띄우기(up): 정한 포트를 다른 프로그램이 쓰면 묻고, 끄고 띄우거나 다른 포트로 띄운다. 죽으면 오류 이름을 보인다', { timeout: 90000 }, async () => {
  const d = project('busy-app', {
    'package.json': { name: 'busy-app', scripts: { dev: 'node server.js', 'dev:fixed': 'node fixed.js' } },
    'server.js': "require('http').createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT));",
    'fixed.js': "require('http').createServer((q, s) => s.end('ok')).listen(Number(process.env.FIXED));"   // 스크립트에 박힌 포트
  });
  const kids = [];
  after(() => { for (const p of kids) try { process.kill(-p, 'SIGKILL'); } catch {} });
  // 다른 프로그램이 듣는 포트 — 떼어 띄운 node
  const hold = await freePort();
  const holder = (await import('node:child_process')).spawn(process.execPath, ['-e', `require('http').createServer(()=>{}).listen(${hold})`], { detached: true, stdio: 'ignore' });
  kids.push(holder.pid);
  for (let i = 0; i < 50 && !dev.portOwner(hold); i++) await new Promise(r => setTimeout(r, 100));

  const ask = (await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', `--port=${hold}`)).ask;
  assert.match(ask.question, new RegExp(`${hold}번을 이미 쓰고 있어요`));
  assert.match(ask.hint, /PID \d+/);
  const kill = ask.choices.find(c => c.value.startsWith('kill='));
  assert.ok(kill && kill.confirm, '끄고 띄우기는 한 번 더 묻는다');
  const other = ask.choices.find(c => c.recommended);
  assert.match(other.value, /^run=\d+\|npm run dev$/);
  assert.ok(ask.inline && ask.free);

  // 다른 포트로
  const moved = await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', `--answer=${other.value}`);
  kids.push(moved.pid);
  assert.equal(moved.port, Number(other.value.slice(4).split('|')[0]));
  await run('devserver.mjs', 'stop', `--path=${d}`);

  // 끄고 그 포트로
  const took = await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', `--answer=${kill.value}`);
  kids.push(took.pid);
  assert.equal(took.port, hold);
  assert.equal(await get(`http://127.0.0.1:${hold}/`), 'ok');
  // 이제 그 포트는 이 프로젝트 것 — 다른 프로젝트가 그 포트를 원하면 프로젝트 이름으로 알린다
  const d2 = project('busy-app2', { 'package.json': { name: 'busy-app2', scripts: { dev: 'node server.js' } }, 'server.js': 'setInterval(()=>{},1000)' });
  assert.match((await run('devserver.mjs', 'up', `--path=${d2}`, '--command=npm run dev', `--port=${hold}`)).ask.hint, /busy-app\(PID/);
  await run('devserver.mjs', 'stop', `--path=${d}`);

  // [명령·포트 바꾸기]: 명령을 고르면 포트를 묻고, 적은 번호는 고른 명령으로
  const pick = (await run('devserver.mjs', 'up', `--path=${d}`, '--command=npm run dev', '--answer=cmd=npm run dev:fixed')).ask;
  assert.match(pick.question, /npm run dev:fixed을\(를\) 몇 번 포트로/);

  // 스크립트에 박힌 포트를 누가 쓰고 있으면, 띄운 뒤 죽은 기록을 보고 다시 묻는다
  const hold2 = await freePort();
  const holder2 = (await import('node:child_process')).spawn(process.execPath, ['-e', `require('http').createServer(()=>{}).listen(${hold2})`], { detached: true, stdio: 'ignore' });
  kids.push(holder2.pid);
  await new Promise(r => setTimeout(r, 500));
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(SCRIPTS, 'devserver.mjs'), 'up', `--path=${d}`, '--command=npm run dev', `--answer=${await freePort()}`], { env: { ...process.env, HOME, FIXED: String(hold2) } })
    .catch(e => e);
  const crash = JSON.parse(stdout.trim());
  assert.ok(crash.ask, stdout);
  assert.match(crash.ask.hint, new RegExp(`EADDRINUSE · ${hold2}번`));
  assert.ok(crash.ask.choices.some(c => c.value.startsWith(`kill=${hold2}|`)));

  assert.equal(dev.errorName('Invalid project directory provided, no such directory: /x/--port'), 'next 인자 오류 · 포트 인자가 폴더 이름으로 넘어갔어요');
  assert.match(dev.errorName(' WARN  Unsupported engine: wanted: {"node":"24.x"} (current: {"node":"v22.23.4","pnpm":"10"})\n ELIFECYCLE  Command failed with exit code 1.'), /^node 버전 · 24\.x이 필요한데 v22\.23\.4/);
  assert.equal(dev.errorName(' ELIFECYCLE  Command failed with exit code 3.'), 'ELIFECYCLE · 스크립트가 코드 3로 끝났어요');
});

test('GUI PATH: pnpm이 다른 nvm에만 있어도 프로젝트 node로 실행하고, 선택 명령·포트를 기억한다', { timeout: 30000 }, async () => {
  const d = project('gui-path', {
    'package.json': { scripts: { dev: 'node server.js', 'dev:mock': 'node server.js' } },
    'pnpm-lock.yaml': '', '.nvmrc': '20',
    'server.js': "require('http').createServer((q,s)=>s.end(process.version)).listen(Number(process.env.PORT));"
  });
  const bin = path.join(HOME, '.nvm/versions/node/v18.17.0/bin');
  write(path.join(bin, 'pnpm'), '#!/bin/sh\nexec node server.js "$@"\n'); fs.chmodSync(path.join(bin, 'pnpm'), 0o755);
  const env = dev.launchEnv(d, { PATH: '/usr/bin:/bin', KEEP_SETTING: 'unchanged' });
  assert.equal(env.PATH.split(path.delimiter)[0], path.join(HOME, '.nvm/versions/node/v20.11.1/bin'));
  assert.ok(env.PATH.split(path.delimiter).includes(bin)); assert.equal(env.KEEP_SETTING, 'unchanged');
  const port = await freePort();
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(SCRIPTS, 'devserver.mjs'), 'up', `--path=${d}`, '--command=pnpm dev:mock', `--port=${port}`], { env: { ...process.env, PATH: '/usr/bin:/bin' }, timeout: 15000 });
  const up = JSON.parse(stdout); after(() => { try { process.kill(-up.pid, 'SIGKILL'); } catch {} });
  assert.equal(up.port, port); assert.match(await get(`http://127.0.0.1:${port}/`), /^v\d/);
  await run('devserver.mjs', 'stop', `--path=${d}`);
  const it = (await run('projects.mjs', 'list', `--projects=${d}`)).items[0];
  assert.equal(it.vars.command, 'pnpm dev:mock'); assert.equal(it.vars.port, String(port));
});

test('기존 웹 설정: ~/cc 별칭을 실제 경로로 맞추고 읽기만, 이후 저장한 선택이 노트보다 우선', async () => {
  const d = project('legacy-backend', { gradlew: '', 'build.gradle': '' }), old = path.join(tmp, 'old-ports.json');
  fs.mkdirSync(path.join(HOME, 'cc'), { recursive: true }); fs.symlinkSync(d, path.join(HOME, 'cc', 'mw'));
  write(old, { mw: 8090, bad: 99999 });
  const pr = await import(path.join(SCRIPTS, 'projects.mjs'));
  const legacy = pr.legacyPorts(old); assert.equal(legacy[d], 8090);
  assert.deepEqual(pr.portPlan(d, null, { port: 8080, routes: [] }, [], legacy), { port: 8090, why: '기존 웹' });
  write(dev.statePath(d), { cwd: d, selected: './gradlew bootRun', port: 8091 });
  assert.equal(pr.portPlan(d, { 실행: '포트 8090' }, { port: 8080, routes: [] }, [], legacy).port, 8091);
  assert.deepEqual(JSON.parse(fs.readFileSync(old, 'utf8')), { mw: 8090, bad: 99999 });
});

test('포트 종료: 화면이 본 PID가 바뀌면 새 프로세스를 끄지 않는다', { timeout: 15000 }, async () => {
  const port = await freePort(), d = project('free-port-ui', { 'package.json': {} });
  const holder = (await import('node:child_process')).spawn(process.execPath, ['-e', `require('http').createServer(()=>{}).listen(${port})`], { detached: true, stdio: 'ignore' });
  after(() => { try { process.kill(-holder.pid, 'SIGKILL'); } catch {} });
  for (let i = 0; i < 30 && !dev.portOwner(port); i++) await new Promise(r => setTimeout(r, 100));
  const result = await run('devserver.mjs', 'free', `--path=${d}`, `--port=${port}`, `--pid=${holder.pid + 1}`, '--answer=yes').catch(e => JSON.parse(e.stdout));
  assert.match(result.error, /프로그램이 바뀌었어요/); assert.equal(await dev.portFree(port), false);
  const freed = await run('devserver.mjs', 'free', `--path=${d}`, `--port=${port}`, `--pid=${holder.pid}`, '--answer=yes');
  assert.match(freed.summary, /포트를 비웠어요/); assert.equal(await dev.portFree(port), true);
});

test('프로젝트 목록이 64KB를 넘어도 JSON을 끝까지 출력한다', { timeout: 30000 }, async () => {
  const root = path.join(tmp, 'large-list');
  for (let i = 0; i < 20; i++){
    const d = project(`large-list/large-${i}`, { 'package.json': {scripts:{dev:'node server.js'}} });
    write(dev.logPath(d), 'large log line\n'.repeat(400));
  }
  const result = await run('projects.mjs','list',`--projects=${root}/*`);
  assert.equal(result.items.length,20);assert.ok(JSON.stringify(result).length > 65536);
  assert.ok(result.items.every(it=>it.vars.log.endsWith('large log line\n')));
});

test('javaFor — build.gradle이 요구하는 자바와 같은 주 버전 JDK를 고른다', () => {
  const jdk = (name, v, javac = true) => { const h = path.join(tmp, 'jdks', name); fs.mkdirSync(path.join(h, 'bin'), { recursive: true }); fs.writeFileSync(path.join(h, 'release'), `JAVA_VERSION="${v}"\n`); if (javac) fs.writeFileSync(path.join(h, 'bin', 'javac'), ''); return h; };
  const roots = [jdk('j11', '11.0.30'), jdk('j8', '1.8.0_202'), jdk('jre17', '17.0.2', false), jdk('j17', '17.0.11'), path.join(tmp, 'jdks', 'none')];
  const proj = (name, files) => { const d = path.join(tmp, 'java-' + name); fs.mkdirSync(d, { recursive: true }); for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(d, f), t); return d; };
  assert.deepEqual(dev.javaFor(proj('17', { 'build.gradle': "sourceCompatibility = '17'\n" }), roots), { want: '17', version: '17.0.11', home: roots[3] }, 'javac가 없는 것은 건너뛴다');
  assert.equal(dev.javaFor(proj('11', { 'build.gradle': 'sourceCompatibility = 11' }), roots).home, roots[0]);
  assert.equal(dev.javaFor(proj('8', { 'build.gradle': 'sourceCompatibility = JavaVersion.VERSION_1_8' }), roots).home, roots[1]);
  assert.equal(dev.javaFor(proj('tc', { 'build.gradle.kts': 'java { toolchain { languageVersion.set(JavaLanguageVersion.of(17)) } }' }), roots).version, '17.0.11');
  assert.equal(dev.javaFor(proj('file', { '.java-version': '11\n', 'build.gradle': "sourceCompatibility = '17'" }), roots).want, '11', '.java-version이 먼저');
  assert.deepEqual(dev.javaFor(proj('21', { 'build.gradle': "sourceCompatibility = '21'" }), roots), { want: '21', version: null, home: null });
  assert.equal(dev.javaFor(proj('none', { 'build.gradle': 'plugins {}' }), roots), null);
});

test('domain-proxy 경로 넘기기: 한 줄로 받아 원격 서버를 더하고, 서버가 둘이면 배열로 쓰고, 예전 파일은 막는다', async () => {
  const routes = `[
  { base: 'map-hash.fedev.kakao.com', port: 8084, remote: { target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] } },
  { base: 'place-hash.fedev.kakao.com', port: 8086 },
]`;
  const dp = await import(path.join(SCRIPTS, 'domain-proxy.mjs'));
  assert.deepEqual(dp.parseForward('https://map-hash.fedev.kakao.com/api/v1/vector/click/poi https://map.devel.kakao.com/api/v1/vector/click/poi'),
    { base: 'map-hash.fedev.kakao.com', path: '/api/v1/vector/click/poi', target: 'https://map.devel.kakao.com' });
  assert.deepEqual(dp.parseForward('map-hash.fedev.kakao.com/api/ → https://map.devel.kakao.com'), { base: 'map-hash.fedev.kakao.com', path: '/api', target: 'https://map.devel.kakao.com' });
  for (const [bad, why] of [['map-hash.fedev.kakao.com/api', /두 개/], ['evil.com/api https://x.kakao.com', /fedev 도메인/], ['map-hash.fedev.kakao.com https://x.kakao.com', /경로가 없어요/],
    ['map-hash.fedev.kakao.com/api x.kakao.com', /http\(s\)/], ['map-hash.fedev.kakao.com/api https://x.kakao.com/other', /달라요/]]) assert.throws(() => dp.parseForward(bad), why);

  // 예전 domain-proxy.js(remote 하나만 받음)에는 두 번째 서버를 쓰지 않는다
  const old = fakeProxy(18091, routes);
  const no = await run('domain-proxy.mjs', 'forward', `--script=${old}`, '--answer=map-hash.fedev.kakao.com/api/v1/vector https://map.devel.kakao.com').catch(e => JSON.parse(e.stdout));
  assert.match(no.error, /원격 서버를 하나만/);
  assert.ok(!fs.readFileSync(old, 'utf8').includes('https://map.devel.kakao.com'));
  // 같은 서버로 가는 경로는 예전 파일에도 더할 수 있다
  await run('domain-proxy.mjs', 'forward', `--script=${old}`, '--answer=map-hash.fedev.kakao.com/api/x https://sandbox-map.devel.kakao.com');
  assert.deepEqual(dp.readProxy(old).routes[0].remotes, [{ target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config', '/api/x'] }]);

  const f = fakeProxy(18092, routes);
  fs.appendFileSync(f, 'function remotesOf(r){ return [].concat(r.remote || []); }\n');
  const ask = (await run('domain-proxy.mjs', 'forward', `--script=${f}`)).ask;
  assert.ok(ask.free);
  assert.deepEqual(ask.choices.map(c => c.value), ['rm:map-hash.fedev.kakao.com/favorite/config']);
  assert.match((await run('domain-proxy.mjs', 'forward', `--script=${f}`, '--answer=nope-hash.fedev.kakao.com/api https://map.devel.kakao.com')).ask.hint, /ROUTES에 없는 도메인/);
  const add = await run('domain-proxy.mjs', 'forward', `--script=${f}`, '--answer=https://map-hash.fedev.kakao.com/api/v1/vector/click/poi https://map.devel.kakao.com/api/v1/vector/click/poi');
  assert.equal(add.summary, 'map-hash.fedev.kakao.com/api/v1/vector/click/poi → https://map.devel.kakao.com로 넘겨요');
  const text = fs.readFileSync(f, 'utf8');
  assert.match(text, /remote: \[\n      \{\n        target: 'https:\/\/sandbox-map/);
  assert.deepEqual(dp.readProxy(f).routes[0].remotes, [{ target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] }, { target: 'https://map.devel.kakao.com', paths: ['/api/v1/vector/click/poi'] }]);
  assert.equal(dp.readProxy(f).routes[1].remotes, undefined);
  assert.deepEqual(dp.rowItems(f).filter(i => i.vars.path).map(i => `${i.title} ${i.meta[0]}`),   // 넘기는 경로는 그 도메인 줄 바로 아래에 한 줄씩
    ['map-hash.fedev.kakao.com/favorite/config → https://sandbox-map.devel.kakao.com', 'map-hash.fedev.kakao.com/api/v1/vector/click/poi → https://map.devel.kakao.com']);
  assert.deepEqual(dp.feedItem(f).detail.filter(d => !d.kind), [], '카드의 detail에는 로그만 둔다');
  assert.ok(dp.feedItem(f).starts.includes('경로 넘기기'));
  // 같은 경로를 다른 서버로 다시 적으면 옮긴다(한 경로는 한 서버로만)
  await run('domain-proxy.mjs', 'forward', `--script=${f}`, '--answer=map-hash.fedev.kakao.com/favorite/config https://map.devel.kakao.com');
  assert.deepEqual(dp.readProxy(f).routes[0].remotes, [{ target: 'https://map.devel.kakao.com', paths: ['/favorite/config', '/api/v1/vector/click/poi'] }]);
  // 그만 넘기기 — 남은 경로가 없으면 remote를 통째로 뺀다
  await run('domain-proxy.mjs', 'forward', `--script=${f}`, '--answer=rm:map-hash.fedev.kakao.com/favorite/config');
  await run('domain-proxy.mjs', 'forward', `--script=${f}`, '--answer=rm:map-hash.fedev.kakao.com/api/v1/vector/click/poi');
  assert.equal(dp.readProxy(f).routes[0].remotes, undefined);
  assert.match(fs.readFileSync(f, 'utf8'), /\{ base: 'map-hash\.fedev\.kakao\.com', port: 8084 \},/);
});

test('domain-proxy 줄의 [바꾸기]: 그 자리에서 묻고 고친다 — 도메인 줄은 포트·주소·지우기, 경로 줄은 넘길 서버, 프록시 포트 줄은 듣는 포트', async () => {
  const f = fakeProxy(18093, `[
  { base: 'map-hash.fedev.kakao.com', port: 8084, remote: [{ target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] }, { target: 'https://map.devel.kakao.com', paths: ['/api/poi'] }] },
  { base: 'place-hash.fedev.kakao.com', port: 8086 },
]`);
  fs.appendFileSync(f, 'function remotesOf(r){ return [].concat(r.remote || []); }\n');
  const dp = await import(path.join(SCRIPTS, 'domain-proxy.mjs'));
  const edit = (base, pth, answer) => run('domain-proxy.mjs', 'edit', `--script=${f}`, `--base=${base}`, `--path=${pth}`, ...(answer == null ? [] : [`--answer=${answer}`]));
  const PLACE = 'place-hash.fedev.kakao.com', MAP = 'map-hash.fedev.kakao.com', MAP2 = 'map2-hash.fedev.kakao.com';

  // 도메인 줄: 지금 포트를 채운 숫자 칸과 [적용], 선택지는 주소 바꾸기·지우기(한 번 더 물음)·그만두기
  write(path.join(HOME, '.pkm-app/dev-tools/place.json'), { cwd: path.join(tmp, 'place'), port: 8099, pid: null });
  const ask = (await edit(PLACE, '')).ask;
  assert.deepEqual([ask.value, ask.free, ask.inline, ask.free_label, ask.free_type], ['8086', true, true, '적용', 'number']);
  assert.deepEqual(ask.choices.map(c => c.value), ['rename', 'remove', 'no'], '프로젝트가 지난번에 쓴 포트(8099)는 권하지 않는다 — 포트는 프로젝트가 ROUTES에 맞춘다');
  assert.match(ask.choices[1].confirm, /place-hash\.fedev\.kakao\.com을\(를\) ROUTES에서 지워요/);
  // 줄에는 이름이 같은 프로젝트만 붙이고(다른 포트로 떴으면 그 포트를 적는다), 앞부분만 닮은 프로젝트는 붙이지 않는다
  assert.deepEqual(dp.rowItems(f).find(i => i.id === PLACE).meta, ['→ :8086', 'place · 지난번 포트 8099']);
  assert.equal(dp.linkFor({ base: 'place-rank-hash.fedev.kakao.com', port: 8081 }, [{ name: 'place', port: 8099 }]), null);
  assert.equal(dp.linkFor({ base: 'mmap-hash.fedev.kakao.com', port: 8090 }, [{ name: 'kakaommweb', port: 8090 }]).name, 'kakaommweb', '이름이 달라도 그 포트로 띄운 프로젝트는 붙인다');
  assert.equal((await edit(PLACE, '', 'no')).summary, '바꾸지 않았어요');
  assert.match((await edit(PLACE, '', 'abc')).ask.hint, /포트 번호가 아니에요/, '점이 없는 답은 포트로 읽는다');
  assert.match((await edit(PLACE, '', '18093')).ask.hint, /프록시가 듣는 포트/);
  assert.deepEqual((await edit(PLACE, '', '8084')).ask.choices.map(c => c.value), ['force:8084', 'rename', 'remove', 'no']);
  assert.equal((await edit(PLACE, '', '8086')).summary, 'place-hash.fedev.kakao.com → :8086 그대로예요');
  const before = fs.readFileSync(f, 'utf8');
  const port = await edit(PLACE, '', '8087');
  assert.deepEqual(port.verdict, { title: 'place-hash.fedev.kakao.com → :8087로 바꿨어요' });
  assert.equal(fs.readFileSync(f + '.pkm.bak', 'utf8'), before);
  assert.equal(dp.readProxy(f).routes[1].port, 8087);
  // 다른 도메인과 같은 포트로도 보낼 수 있다([그래도 …번으로])
  assert.match((await edit(PLACE, '', 'force:8084')).summary, /→ :8084로 바꿨어요/);
  assert.deepEqual(dp.readProxy(f).routes.map(r => r.port), [8084, 8084]);
  await edit(PLACE, '', '8086');

  // 주소 바꾸기: 지금 주소를 채운 칸. 꼴이 틀리거나 이미 있으면 다시 묻고, 바꾸면 포트·넘기는 경로는 그대로 따라간다
  const rename = (await edit(MAP, '', 'rename')).ask;
  assert.deepEqual([rename.value, rename.inline, rename.free_label], [MAP, true, '적용']);
  assert.deepEqual(rename.choices.map(c => c.value), ['no']);
  assert.match((await edit(MAP, '', 'evil.com')).ask.hint, /도메인 꼴이 아니에요/);
  assert.match((await edit(MAP, '', PLACE)).ask.hint, /이미 있는 도메인/);
  assert.equal((await edit(MAP, '', MAP)).summary, 'map-hash.fedev.kakao.com 그대로예요');
  const renamed = await edit(MAP, '', 'Map2-hash.fedev.kakao.com');
  assert.match(renamed.summary, /^map-hash\.fedev\.kakao\.com을\(를\) map2-hash\.fedev\.kakao\.com\(으\)로 바꿨어요 · \[현재 IP로 fedev 등록\]/);
  assert.deepEqual(dp.readProxy(f).routes[0], { base: MAP2, port: 8084, remotes: [{ target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] }, { target: 'https://map.devel.kakao.com', paths: ['/api/poi'] }] });
  assert.match((await edit(MAP, '')).summary, /이제 ROUTES에 없어요/, '목록이 낡아 이미 없는 줄이면 알리고 끝낸다');

  // 경로 줄: 지금 서버를 채운 칸. 서버만 바꾸고(경로는 그대로), 같은 경로가 붙어 있으면 떼고, 다른 경로면 다시 묻는다
  const fw = (await edit(MAP2, '/api/poi')).ask;
  assert.deepEqual([fw.value, fw.inline, fw.free_label], ['https://map.devel.kakao.com', true, '적용']);
  assert.deepEqual(fw.choices.map(c => c.value), ['remove', 'no']);
  assert.match(fw.choices[0].confirm, /로컬 포트\(:8084\)/);
  assert.match((await edit(MAP2, '/api/poi', 'map.devel.kakao.com')).ask.hint, /http\(s\):\/\/로 시작/);
  assert.match((await edit(MAP2, '/api/poi', 'https://x.devel.kakao.com/other')).ask.hint, /서버 주소만/);
  assert.match((await edit(MAP2, '/api/poi', 'https://map.devel.kakao.com/')).summary, /그대로예요$/);
  const moved = await edit(MAP2, '/api/poi', 'https://mmap.devel.kakao.com/api/poi');
  assert.equal(moved.summary, 'map2-hash.fedev.kakao.com/api/poi → https://mmap.devel.kakao.com(으)로 넘겨요');
  assert.deepEqual(dp.readProxy(f).routes[0].remotes, [{ target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config'] }, { target: 'https://mmap.devel.kakao.com', paths: ['/api/poi'] }]);
  // 이미 넘기는 서버로 옮기면 그 서버 묶음에 합친다. 그만 넘기면 그 경로만 빠지고, 남은 경로가 없으면 remote를 통째로 뺀다
  await edit(MAP2, '/api/poi', 'https://sandbox-map.devel.kakao.com');
  assert.deepEqual(dp.readProxy(f).routes[0].remotes, [{ target: 'https://sandbox-map.devel.kakao.com', paths: ['/favorite/config', '/api/poi'] }]);
  assert.match((await edit(MAP2, '/api/poi', 'remove')).summary, /이제 넘기지 않아요/);
  assert.match((await edit(MAP2, '/api/poi')).summary, /이제 넘기지 않는 경로/);
  await edit(MAP2, '/favorite/config', 'remove');
  assert.equal(dp.readProxy(f).routes[0].remotes, undefined);

  // 프록시 포트 줄: 1024보다 작은 포트·도메인이 쓰는 포트·다른 프로그램이 쓰는 포트는 알리고 다시 묻는다. 고치면 숫자만 바뀌고 뒤 주석은 그대로
  const pp = (await edit('', '')).ask;
  assert.deepEqual([pp.value, pp.inline, pp.free_label, pp.free_type], ['18093', true, '적용', 'number']);
  assert.deepEqual(pp.choices.map(c => c.value), ['no']);
  assert.match((await edit('', '', '80')).ask.hint, /1024~65535/);
  assert.match((await edit('', '', '8084')).ask.hint, /map2-hash\.fedev\.kakao\.com을\(를\) 보내는 포트/);
  assert.equal((await edit('', '', '18093')).summary, '프록시 포트 18093번 그대로예요');
  const taken = await freePort(), squat = net.createServer().listen(taken);
  await new Promise(r => squat.once('listening', r));
  try { assert.match((await edit('', '', String(taken))).ask.hint, /다른 프로그램\(.*PID \d+\)이 쓰고 있어요/); }
  finally { await new Promise(r => squat.close(r)); }
  const to = await freePort(), changed = await edit('', '', String(to));
  assert.equal(changed.summary, `프록시 포트를 18093번에서 ${to}번으로 바꿨어요 · [현재 IP로 fedev 등록]을 눌러야 도메인이 새 포트로 와요`);
  assert.ok(fs.readFileSync(f, 'utf8').includes(`const PROXY_PORT = ${to}; // 8443;\nconst LDAP_ID = 'hash';`));
  assert.equal(dp.readProxy(f).port, to);

  // 지우기: 마지막 도메인은 지우지 않는다(멈춘 실행이 아니라 결과 한 줄로)
  assert.match((await edit(PLACE, '', 'remove')).summary, /지웠어요$/);
  const last = await edit(MAP2, '', 'remove');
  assert.deepEqual(last.verdict, { tone: 'bad', title: last.summary });
  assert.match(last.summary, /마지막 도메인은 지울 수 없어요/);
  assert.equal(dp.readProxy(f).routes.length, 1);
});

test('domain-proxy: 실행 중에 줄을 고치면 프록시를 다시 띄워 바로 적용한다(프록시 포트는 옛 포트를 끄고 새 포트로)', { timeout: 60000 }, async () => {
  const port = await freePort();
  const f = fakeProxy(port, `[{ base: 'place-hash.fedev.kakao.com', port: 8086 }]`);
  let pid = null;
  after(() => { if (pid) try { process.kill(pid, 'SIGKILL'); } catch {} });
  const edit = (base, pth, answer) => run('domain-proxy.mjs', 'edit', `--script=${f}`, `--base=${base}`, `--path=${pth}`, `--answer=${answer}`);
  const pidNow = async () => (await run('domain-proxy.mjs', 'status', `--script=${f}`)).pid;
  pid = (await run('domain-proxy.mjs', 'run', `--script=${f}`)).pid;
  const set = await edit('place-hash.fedev.kakao.com', '', '8090');
  assert.match(set.summary, /→ :8090로 바꿨어요 · 프록시를 다시 띄웠어요$/);
  const second = await pidNow();
  assert.notEqual(second, pid);
  pid = second;
  assert.equal(await get(`http://127.0.0.1:${port}/`), 'proxy');
  const to = await freePort(), moved = await edit('', '', String(to));
  pid = await pidNow();
  assert.equal(moved.summary, `프록시 포트를 ${port}번에서 ${to}번으로 바꿨어요 · 프록시를 다시 띄웠어요 · [현재 IP로 fedev 등록]을 눌러야 도메인이 새 포트로 와요`);
  assert.equal(await get(`http://127.0.0.1:${port}/`), null, '옛 포트는 닫힌다');
  assert.equal(await get(`http://127.0.0.1:${to}/`), 'proxy');
  const live = (await run('domain-proxy.mjs', 'list', `--script=${f}`)).items;
  assert.equal(live[0].meta[0], `실행 중 · :${to}`);
  assert.equal(live[live.length - 1].meta[0], `:${to}`);
  await run('domain-proxy.mjs', 'stop', `--script=${f}`);
  pid = null;
});
