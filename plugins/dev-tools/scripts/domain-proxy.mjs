#!/usr/bin/env node
// domain-proxy.js(fedev 도메인 → 로컬 포트 리버스 프록시) — 상태 목록(list), 실행(run), 중지(stop), 현재 IP로 fedev 등록(apply).
// 목록(list)은 프록시 카드 하나와, 그 아래 연결된 포트·주소를 줄로 낸다: 도메인 줄(→ 로컬 포트), 그 도메인이 넘기는 경로 줄(→ 원격 서버), 프록시 포트 줄.
// 카드에는 상태에 맞는 실행 또는 중지 하나와 등록·도메인 더하기·경로 넘기기를, 줄에는 [바꾸기] 하나만 버튼으로 둔다(항목의 starts로 고른다).
// [바꾸기](edit)는 그 줄의 값을 그 자리에서 묻고(ask.inline, 지금 값을 칸에 채워서) 고친 뒤 실행 중인 프록시를 다시 띄운다.
// routes·remove는 명령줄에서만 쓴다. 결과는 JSON 한 줄.
//   node domain-proxy.mjs list   --script=<domain-proxy.js>
//   node domain-proxy.mjs run    --script=<domain-proxy.js> [--answer=kill:<PID>|no]   # 포트를 다른 프로그램이 쓰면 끌지 묻는다
//   node domain-proxy.mjs stop|apply|routes --script=<domain-proxy.js>
//   node domain-proxy.mjs add    --script=<domain-proxy.js> [--answer=place-hash.fedev.kakao.com|no]
//   node domain-proxy.mjs set    --script=<domain-proxy.js> --base=<도메인> [--answer=8086|force:8086|no]
//   node domain-proxy.mjs edit   --script=<domain-proxy.js> --base=<도메인> [--path=<경로>] [--answer=…]
//        도메인 줄: 8086 | force:8086(다른 도메인과 같은 포트로) | rename | <새 도메인> | remove | no
//        경로 줄(--path): <넘길 서버> | remove | no      프록시 포트 줄(--base 비움): 8443 | no
//   node domain-proxy.mjs remove --script=<domain-proxy.js> --base=<도메인> [--answer=yes]
//   node domain-proxy.mjs forward --script=<domain-proxy.js> [--answer="<fedev 주소> <넘길 서버>" | rm:<도메인><경로>]   # 그 경로만 원격 서버로 넘긴다
// 고치는 건 `const ROUTES = [...]` 블록과 `const PROXY_PORT = 숫자`뿐이고, 고치기 전 내용을 domain-proxy.js.pkm.bak에 한 벌 남긴다(고칠 때마다 덮어씀).
// 띄운 프록시는 새 세션으로 떼어 둔다. PID·기록은 ~/.pkm-app/dev-tools/.domain-proxy.{pid,log}
// 프로젝트는 개발 도구가 띄울 때 남긴 상태(~/.pkm-app/dev-tools/<이름>.json의 cwd·port)로 도메인에 붙여 보인다.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import vm from 'node:vm';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const home = p => String(p || '').trim().replace(/^~(?=\/|$)/, os.homedir());
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const stateDir = () => path.join(os.homedir(), '.pkm-app', 'dev-tools');
const pidFile = () => path.join(stateDir(), '.domain-proxy.pid');
export const logFile = () => path.join(stateDir(), '.domain-proxy.log');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const plain = s => String(s || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n');
const tail = (s, lines = 8) => plain(s).trim().split('\n').slice(-lines).join('\n').slice(-800);
const short = p => p.replace(os.homedir(), '~');
const fail = msg => { const e = new Error(msg); e.user = true; return e; };

function lsof(args){
  for (const bin of ['lsof', '/usr/sbin/lsof']){
    try { return execFileSync(bin, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch (e) { if (e.code === 'ENOENT') continue; return ''; }   // 찾은 게 없으면 lsof는 1로 끝난다
  }
  return null;
}
const pidAlive = pid => { if (!(Number(pid) > 0)) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const groupAlive = pid => { if (!(Number(pid) > 0)) return false; try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const listeners = port => (lsof(['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']) || '').split(/\s+/).map(Number).filter(Boolean);
const commandOf = pid => { try { return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
export async function portFree(port){
  const out = lsof(['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  if (out != null) return !out.trim();
  return new Promise(res => { const s = net.createServer().once('error', () => res(false)).once('listening', () => s.close(() => res(true))); s.listen(port); });
}

// ---- domain-proxy.js 읽기: PROXY_PORT와 ROUTES 블록 ----
const PORT_RE = /^(const PROXY_PORT\s*=\s*)(\d+)/m;
export const proxyPort = text => Number((String(text).match(PORT_RE) || [])[2]) || 8080;
// `const ROUTES = [` 부터 짝이 맞는 `]`(뒤 ;까지). 글자·주석 안의 괄호는 세지 않는다
export function routesBlock(text){
  const head = text.match(/^const ROUTES\s*=\s*\[/m);
  if (!head) throw fail('domain-proxy.js에서 `const ROUTES = [` 를 찾지 못했어요');
  const open = head.index + head[0].length - 1;
  let depth = 0, quote = '', i = open;
  for (; i < text.length; i++){
    const ch = text[i];
    if (quote){ if (ch === '\\') i++; else if (ch === quote) quote = ''; continue; }
    if (ch === '/' && text[i + 1] === '/'){ i = text.indexOf('\n', i); if (i < 0) break; continue; }
    if (ch === '/' && text[i + 1] === '*'){ i = text.indexOf('*/', i + 2) + 1; if (i <= 0) break; continue; }
    if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) break;
  }
  if (depth !== 0 || i < 0 || i >= text.length) throw fail('ROUTES 블록의 끝을 찾지 못했어요');
  return { start: head.index, end: text[i + 1] === ';' ? i + 2 : i + 1, literal: text.slice(open, i + 1) };
}
const evalRoutes = literal => vm.runInNewContext(`(${literal})`, Object.create(null), { timeout: 200 });
export function readProxy(script){
  let text;
  try { text = fs.readFileSync(script, 'utf8'); }
  catch (e) { throw fail(e.code === 'ENOENT' ? `domain-proxy.js가 없어요: ${short(script)}. 플러그인 설정의 "domain-proxy.js 위치"를 확인해 주세요` : `domain-proxy.js를 읽지 못했어요(${e.code})`); }
  const block = routesBlock(text);
  let routes;
  try { routes = evalRoutes(block.literal); } catch (e) { throw fail(`ROUTES를 읽지 못했어요: ${e.message}`); }
  if (!Array.isArray(routes)) throw fail('ROUTES가 배열이 아니에요');
  return { text, block, port: proxyPort(text), routes: [...routes].map(r => ({ base: String(r && r.base || ''), port: Number(r && r.port) || null,
    ...(r && r.remote ? { remotes: (Array.isArray(r.remote) ? [...r.remote] : [r.remote]).map(m => ({ target: String(m && m.target || ''), paths: (m && Array.isArray(m.paths) ? [...m.paths] : []).map(String) })) } : {}) })),
    multi: /function remotesOf\(/.test(text) };   // remote를 배열로도 받는 domain-proxy.js인지(예전 파일은 원격 서버 하나만 받는다)
}

// ---- ROUTES 고치기 ----
export const BASE_RE = /^[a-z0-9-]+\.fedev\.(devel\.)?(kakao\.com|onkakao\.net)$/;   // domain-proxy.js RECORD_RE와 같다
export function normalize(list, avoid){
  if (!Array.isArray(list) || !list.length) throw fail('ROUTES에 도메인이 하나는 있어야 해요');
  if (list.length > 50) throw fail('ROUTES는 50개까지 둘 수 있어요');
  const seen = new Set();
  return list.map((r, i) => {
    const n = i + 1, base = String(r && r.base || '').trim().toLowerCase(), port = Number(r && r.port);
    if (!BASE_RE.test(base)) throw fail(`${n}번 도메인 꼴이 맞지 않아요: "${base}" (예: place-hash.fedev.kakao.com)`);
    if (seen.has(base)) throw fail(`${n}번 도메인이 위와 겹쳐요: ${base}`);
    seen.add(base);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail(`${n}번 포트는 1~65535 사이 숫자여야 해요`);
    if (port === avoid) throw fail(`${n}번 포트 ${port}은 프록시가 듣는 포트예요. 다른 포트를 골라 주세요`);
    const out = { base, port };
    // 같은 원격 서버로 가는 경로는 한 묶음으로 모은다. 한 경로는 한 서버로만 간다(뒤에 적은 것이 이긴다)
    const byTarget = new Map(), owner = new Map();
    for (const m of r.remotes || (r.remote ? [].concat(r.remote) : [])){   // remote(파일 꼴: 하나 또는 배열)로 넘겨도 받는다
      const target = String(m && m.target || '').trim().replace(/\/+$/, '');
      const paths = (m && Array.isArray(m.paths) ? m.paths : []).map(p => String(p).trim()).filter(Boolean);
      if (!target && !paths.length) continue;
      let url = null; try { url = new URL(target); } catch {}
      if (!url || !['http:', 'https:'].includes(url.protocol) || /['\\\n\s]/.test(target)) throw fail(`${n}번 원격 주소는 http(s)://로 시작해야 해요`);
      const bad = paths.find(p => !p.startsWith('/') || /[\s'\\]/.test(p));
      if (bad) throw fail(`${n}번 경로는 /로 시작하고 공백·따옴표가 없어야 해요: ${bad}`);
      for (const p of paths) owner.set(p, target);
      if (!byTarget.has(target)) byTarget.set(target, []);
    }
    for (const [p, t] of owner) byTarget.get(t).push(p);
    const remotes = [...byTarget].filter(([, paths]) => paths.length).map(([target, paths]) => ({ target, paths }));
    if (remotes.length) out.remotes = remotes;
    return out;
  });
}
export function routesSource(routes){
  const lines = ['const ROUTES = ['];
  for (const r of routes){
    const ms = r.remotes || [];
    if (!ms.length){ lines.push(`  { base: '${r.base}', port: ${r.port} },`); continue; }
    // 원격 서버가 하나면 예전 꼴(remote: {…}) 그대로 — 예전 domain-proxy.js도 읽는다. 둘 이상이면 배열로
    const one = (m, pad) => [`${pad}target: '${m.target}',`, `${pad}paths: [`, ...m.paths.map(p => `${pad}  '${p}',`), `${pad}],`];
    lines.push('  {', `    base: '${r.base}',`, `    port: ${r.port},`,
      ...(ms.length === 1 ? ['    remote: {', ...one(ms[0], '      '), '    },'] : ['    remote: [', ...ms.flatMap(m => ['      {', ...one(m, '        '), '      },']), '    ],']), '  },');
  }
  lines.push('];');
  return lines.join('\n');
}
// 고치기 전 내용은 .pkm.bak으로, 새 내용은 임시 파일 → 이름 바꾸기
function writeScript(script, before, next){
  const mode = fs.statSync(script).mode & 0o777;
  fs.writeFileSync(`${script}.pkm.bak`, before, { mode });
  const temp = `${script}.${process.pid}.tmp`;
  fs.writeFileSync(temp, next, { mode });
  fs.renameSync(temp, script);
}
// 블록만 바꿔 쓴다
export function saveRoutes(script, edit){
  const cur = readProxy(script);
  const routes = normalize(edit(cur.routes.map(r => ({ ...r, ...(r.remotes ? { remotes: r.remotes.map(m => ({ target: m.target, paths: [...m.paths] })) } : {}) }))), cur.port);
  if (!cur.multi && routes.some(r => (r.remotes || []).length > 1)) throw fail('이 domain-proxy.js는 도메인마다 원격 서버를 하나만 받아요. 여러 서버로 넘기려면 remote를 배열로 받는 새 domain-proxy.js로 바꿔 주세요');
  const next = cur.text.slice(0, cur.block.start) + routesSource(routes) + cur.text.slice(cur.block.end);
  try { evalRoutes(routesBlock(next).literal); } catch (e) { throw fail(`저장할 ROUTES를 만들지 못했어요: ${e.message}`); }
  writeScript(script, cur.text, next);
  return { before: cur.routes, routes, port: cur.port };
}
// 프록시가 듣는 포트: `const PROXY_PORT = 숫자`의 숫자만 바꿔 쓴다(뒤 주석은 그대로)
export const hasPortLine = text => PORT_RE.test(String(text));
export function savePort(script, port){
  const text = fs.readFileSync(script, 'utf8');
  if (!hasPortLine(text)) throw fail('domain-proxy.js에서 `const PROXY_PORT = 숫자` 줄을 찾지 못했어요');
  const next = text.replace(PORT_RE, (m, head) => `${head}${port}`);
  if (proxyPort(next) !== port) throw fail('프록시 포트를 고쳐 쓰지 못했어요');
  writeScript(script, text, next);
  return { before: proxyPort(text), port };
}

// ---- 프로젝트: 개발 도구가 띄울 때 남긴 상태 ----
export function projects(){
  let names = []; try { names = fs.readdirSync(stateDir()).filter(n => n.endsWith('.json') && !n.startsWith('.')); } catch {}
  return names.map(n => readJSON(path.join(stateDir(), n))).filter(s => s && s.cwd)
    .map(s => ({ name: path.basename(s.cwd), dir: s.cwd, port: Number(s.port) || null, running: s.pid ? groupAlive(s.pid) : false }));
}
// 도메인 앞부분(-hash 뺀 것)과 프로젝트 이름을 견준다 — projects.mjs의 routeFor와 같은 규칙
const nameKey = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const baseKey = base => nameKey(String(base).split('.')[0].replace(/-hash$/, ''));
export function projectFor(route, list){
  const key = baseKey(route.base);
  return list.find(p => nameKey(p.name) === key) || list.find(p => p.port && p.port === route.port) ||
    list.find(p => Math.min(nameKey(p.name).length, key.length) >= 5 && (key.startsWith(nameKey(p.name)) || nameKey(p.name).startsWith(key))) || null;
}

// ---- 프록시 상태 ----
export function status(script){
  const exists = fs.existsSync(script);
  let port = 8080; try { port = proxyPort(fs.readFileSync(script, 'utf8')); } catch {}
  let pid = Number((() => { try { return fs.readFileSync(pidFile(), 'utf8'); } catch { return ''; } })()) || 0;
  if (pid && !pidAlive(pid)){ pid = 0; fs.rmSync(pidFile(), { force: true }); }
  const ls = listeners(port);
  // 우리가 띄운 것이 아닌데 그 포트를 잡은 것 — 터미널의 `pp`(domain-proxy.js run)인지 본다
  const lp = ls.find(p => p !== pid), command = lp ? commandOf(lp) : '';
  const other = lp ? { pid: lp, command: command.slice(0, 200), proxy: command.includes('domain-proxy.js') } : null;
  let log = ''; try { log = fs.readFileSync(logFile(), 'utf8'); } catch {}
  return { exists, port, pid: pid || null, running: Boolean(pid && ls.includes(pid)), starting: Boolean(pid && !ls.includes(pid)), other, log_tail: tail(log) };
}

// 끝난 결과를 카드 한 줄로 — 화면은 verdict.title을 그 자리에 보인다
const told = o => ({ ...o, verdict: { title: o.summary } });
// 하지 않은 까닭을 카드 한 줄로(멈춘 실행으로 두지 않는다 — 다시 눌러도 같은 답이라서)
const refused = summary => ({ summary, verdict: { tone: 'bad', title: summary } });
// 바로 멈춘 까닭을 로그에서 읽어 무엇을 고칠지 한 줄로
const crashHint = log => /sudo|EACCES/.test(log) ? 'PROXY_PORT가 1024보다 작으면 sudo가 필요해요. domain-proxy.js의 PROXY_PORT를 8080 같은 번호로 바꾸고 다시 눌러 주세요'
  : /EADDRINUSE|이미 사용 중/.test(log) ? '포트를 다른 프로그램이 먼저 잡았어요. 다시 누르면 그 프로그램을 끌지 물어요'
  : /ROUTES|PROXY_PORT|올바르지/.test(log) ? 'domain-proxy.js의 ROUTES·PROXY_PORT 값을 고치고 다시 눌러 주세요'
  : '아래 로그를 보고 domain-proxy.js를 고친 뒤 다시 눌러 주세요';

async function start(script, answer = ''){
  let st = status(script);
  if (st.running || st.starting) return { ...st, summary: `이미 :${st.port}에서 실행 중이에요` };
  // 터미널에서 띄운 같은 domain-proxy가 이미 듣고 있으면 띄울 것이 없다 — 실패로 멈추지 않고 실행 중으로 본다
  if (st.other && st.other.proxy) return { ...st, running: true, summary: `이미 :${st.port}에서 실행 중이에요(터미널에서 띄운 것 · PID ${st.other.pid})` };
  if (st.other){
    // 오류로 멈추지 않고 그 자리에서 고를 수 있게 묻는다: 그 프로그램을 끄고 실행하거나, 그만두거나
    const { pid } = st.other, name = path.basename(st.other.command.split(/\s+/)[0] || '') || '알 수 없는 프로그램';
    if (answer === 'no') return { ...st, summary: '실행하지 않았어요' };
    if (answer !== `kill:${pid}`) return { ask: { question: `:${st.port}을 다른 프로그램이 쓰고 있어요`, hint: `${name}(PID ${pid}) · 끄면 그 프로그램의 저장하지 않은 작업은 사라져요`,
      choices: [{ value: `kill:${pid}`, label: '끄고 실행', confirm: `${name}(PID ${pid})을 종료해요` }, { value: 'no', label: '그만두기' }], inline: true } };
    if (!listeners(st.port).includes(pid)) st = status(script);   // 묻는 사이 스스로 꺼졌다
    else {
      try { process.kill(pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') throw fail(`PID ${pid}을 끄지 못했어요(${e.code}). 터미널에서 직접 끈 뒤 다시 눌러 주세요`); }
      for (let i = 0; i < 30 && listeners(st.port).includes(pid); i++) await sleep(100);
      if (listeners(st.port).includes(pid)) try { process.kill(pid, 'SIGKILL'); } catch {}
      for (let i = 0; i < 20 && !(await portFree(st.port)); i++) await sleep(100);
      st = status(script);
    }
    if (st.other) throw fail(`:${st.port}을 아직 다른 프로그램(PID ${st.other.pid})이 쓰고 있어요. 터미널에서 \`lsof -nP -iTCP:${st.port} -sTCP:LISTEN\`으로 확인해 끈 뒤 다시 눌러 주세요`);
  }
  fs.mkdirSync(stateDir(), { recursive: true });
  const fd = fs.openSync(logFile(), 'w', 0o600);
  let child;
  try {
    child = spawn(process.execPath, [script, 'run'], { cwd: path.dirname(script), env: process.env, detached: true, stdio: ['ignore', fd, fd] });
    child.on('error', () => {});
    fs.writeFileSync(pidFile(), String(child.pid), { mode: 0o600 });
    child.unref();
  } finally { fs.closeSync(fd); }
  for (const until = Date.now() + 5000; Date.now() < until; await sleep(200)){
    const s = status(script);
    if (s.running) return { ...s, summary: `:${s.port}에서 실행 중` };
    if (!s.pid) throw fail(`domain-proxy가 바로 멈췄어요 — ${crashHint(s.log_tail)}\n${s.log_tail}`);
  }
  return { ...status(script), summary: `띄웠어요(아직 :${st.port}을 열지 않았어요)` };
}

async function stop(script){
  const st = status(script);
  // 여기서 띄운 것, 또는 같은 포트를 잡은 domain-proxy.js(터미널 `pp`)만 끈다
  const pid = st.pid || (st.other && st.other.proxy ? st.other.pid : 0);
  if (!pid){
    if (st.other) throw fail(`:${st.port}을 domain-proxy가 아닌 프로그램(PID ${st.other.pid})이 쓰고 있어서 끄지 않았어요`);
    return { ...st, stopped: false, summary: '이미 멈춰 있어요' };
  }
  try { process.kill(pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  for (let i = 0; i < 30 && pidAlive(pid); i++) await sleep(100);
  if (pidAlive(pid)) try { process.kill(pid, 'SIGKILL'); } catch {}
  if (pid === st.pid) fs.rmSync(pidFile(), { force: true });
  return { ...status(script), stopped: true, summary: `멈췄어요(PID ${pid})` };
}

function apply(script){
  let out = '', ok = true;
  try { out = execFileSync(process.execPath, [script, 'apply'], { cwd: path.dirname(script), encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { ok = false; out = `${e.stdout || ''}${e.stderr || ''}${e.killed ? '\n2분 안에 끝나지 않아 멈췄어요' : ''}`; }
  if (!ok){
    const why = /2분 안에/.test(out) ? '2분 안에 끝나지 않았어요. VPN·네트워크 연결을 확인하고 다시 눌러 주세요'
      : /IP를 감지/.test(out) ? '이 컴퓨터의 IP를 찾지 못했어요. VPN·네트워크 연결을 확인하고 다시 눌러 주세요'
      : `${tail(out, 1) || '까닭을 알 수 없어요'} · 고친 뒤 다시 눌러 주세요`;
    throw fail(`fedev 등록에 실패했어요 — ${why}\n${tail(out, 12)}`);
  }
  // domain-proxy.js가 고른 내 IP(VPN 우선)는 `recordData=http://<IP>:<포트>` 줄에 찍힌다
  const ip = (plain(out).match(/recordData=https?:\/\/([0-9.]+)(?::\d+)?/) || [])[1] || '';
  return { ip, summary: ip ? `현재 IP ${ip}로 fedev에 등록했어요` : 'fedev에 등록했어요', log_tail: tail(out, 12) };
}


// 새 도메인에 권할 포트: 이름이 닮은 프로젝트가 지난번에 쓴 포트 → 8081부터 ROUTES·프록시·다른 프로그램이 안 쓰는 포트
async function suggest(base, routes, avoid){
  const p = projectFor({ base, port: null }, projects());
  const used = new Set([avoid, ...routes.filter(r => r.base !== base).map(r => r.port)]);
  if (p && p.port && !used.has(p.port)) return { port: p.port, hint: `${p.name}이(가) 지난번에 쓴 포트` };
  for (let port = 8081; port < 8200; port++) if (!used.has(port) && await portFree(port)) return { port, hint: '비어 있는 포트' };
  return { port: 8081, hint: '' };
}
const reload = async (script, summary) => {
  const st = status(script);
  if (st.running){ await stop(script); await start(script); return `${summary} · 프록시를 다시 띄웠어요`; }
  if (st.other && st.other.proxy) return `${summary} · 터미널의 프록시를 다시 띄워야 반영돼요`;
  return summary;
};

// 원격으로 넘기는 경로를 한 줄씩: [{ base, path, target }]
export const forwards = routes => routes.flatMap(r => (r.remotes || []).flatMap(m => m.paths.map(p => ({ base: r.base, path: p, target: m.target }))));
// "<fedev 주소> <넘길 주소>" 한 줄 → { base, path, target }. 넘길 주소에 같은 경로가 붙어 있으면 떼고 서버 주소만 남긴다
export function parseForward(text){
  const parts = String(text || '').trim().split(/\s*(?:→|->|=>)\s*|\s+/).filter(Boolean);
  if (parts.length !== 2) throw fail('주소 두 개를 한 칸 띄워 적어 주세요. 예: map-hash.fedev.kakao.com/api/v1/vector https://map.devel.kakao.com');
  const url = t => { try { return new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`); } catch { return null; } };
  const from = url(parts[0]), to = url(parts[1]);
  if (!from || !BASE_RE.test(from.hostname)) throw fail(`앞 주소는 fedev 도메인이어야 해요: ${parts[0].slice(0, 80)}`);
  const path = from.pathname.replace(/\/+$/, '');
  if (!path) throw fail('넘길 경로가 없어요. 도메인 뒤에 /api/… 처럼 경로를 붙여 주세요(도메인 전체를 넘기지는 않아요)');
  if (!to || !/^https?:\/\//i.test(parts[1])) throw fail(`뒤 주소는 http(s)://로 시작해야 해요: ${parts[1].slice(0, 80)}`);
  const tp = to.pathname.replace(/\/+$/, '');
  if (tp && tp !== path) throw fail(`넘길 주소의 경로(${tp})가 앞 경로(${path})와 달라요. 경로는 그대로 두고 서버만 바꿔서 넘겨요. 뒤 주소는 서버 주소만 적어 주세요`);
  return { base: from.hostname.toLowerCase(), path, target: to.origin };
}

// 프록시 카드. r은 읽어 둔 domain-proxy.js(readProxy), 못 읽었으면 null과 까닭(err)
export function feedItem(script, read){
  const st = status(script);
  let r = null, err = '';
  if (read) ({ r = null, err = '' } = read);
  else try { r = readProxy(script); } catch (e) { err = e.message; }
  const state = st.running ? `실행 중 · :${st.port}` : st.starting ? '띄우는 중' : st.other ? (st.other.proxy ? `터미널에서 실행 중 · :${st.port}` : `:${st.port}을 다른 프로그램이 씀`) : '멈춤';
  return {
    id: 'domain-proxy', title: 'domain-proxy',
    meta: [state, r ? `도메인 ${r.routes.length}개` : err, short(script)].filter(Boolean),
    tags: st.running || (st.other && st.other.proxy) ? ['실행 중'] : [],
    // 지금 상태에서 할 수 있는 것만 버튼으로: 실행 중(터미널에서 띄운 것 포함)이면 중지, 아니면 실행. 포트·주소를 고치는 것은 아래 줄마다의 [바꾸기]
    starts: [st.running || st.starting || (st.other && st.other.proxy) ? '중지' : '실행', '현재 IP로 fedev 등록', ...(r ? ['도메인 더하기', '경로 넘기기'] : [])],
    detail: st.log_tail && !st.running ? [{ kind: 'log', text: st.log_tail }] : [],
    // version은 두지 않는다 — 상태(실행·멈춤·PID)를 version으로 내면 실행·중지·[바꾸기]로 다시 띄울 때마다 값이 바뀌어, 화면이 방금 낸 결과 한 줄 대신 "새 커밋이 올라왔어요"를 보인다
    vars: { script }
  };
}
// 연결된 포트·주소를 한 줄씩: 도메인(→ 로컬 포트), 바로 아래 그 도메인이 넘기는 경로(→ 원격 서버), 맨 끝에 프록시가 듣는 포트.
// 줄마다 [바꾸기] 하나 — vars의 base·path로 어느 줄인지 가른다(프록시 포트 줄은 둘 다 비움).
// 프로젝트가 켜져 있는지는 적지 않는다(이 목록은 5분마다 가져와서 그 사이에 달라진다 — 위 프로젝트 목록이 보여 준다)
export const PORT_ROW = 'proxy-port';
// 줄에 붙여 보일 프로젝트: 이름이 도메인 앞부분과 같거나, 지난번에 그 포트로 띄운 것만. projectFor의 '앞부분이 닮은 이름'은 쓰지 않는다
// (place-rank-hash에 place가 붙는 식으로 틀리게 붙으면, 보이는 '지난번 포트'가 엉뚱한 프로젝트의 것이 된다)
export const linkFor = (route, list) => list.find(p => nameKey(p.name) === baseKey(route.base)) || list.find(p => p.port && p.port === route.port) || null;
export function rowItems(script, r = readProxy(script), list = projects()){
  const rows = r.routes.flatMap(x => {
    const p = linkFor(x, list), n = (x.remotes || []).reduce((sum, m) => sum + m.paths.length, 0);
    const link = !p ? '' : p.port === x.port ? p.name : `${p.name} · 지난번 포트 ${p.port || '-'}`;
    return [{ id: x.base, title: x.base, url: `https://${x.base}/`, meta: [`→ :${x.port}`, link, n ? `넘기는 경로 ${n}개` : ''].filter(Boolean),
      starts: ['바꾸기'], vars: { script, base: x.base, path: '', port: String(x.port) } },
      ...(x.remotes || []).flatMap(m => m.paths.map(pth => ({ id: `${x.base}${pth}`, title: `${x.base}${pth}`, meta: [`→ ${m.target}`],
        starts: ['바꾸기'], vars: { script, base: x.base, path: pth, port: '' } })))];
  });
  if (hasPortLine(r.text)) rows.push({ id: PORT_ROW, title: '프록시 포트', meta: [`:${r.port}`, 'fedev가 도메인 요청을 보내는 포트'], starts: ['바꾸기'], vars: { script, base: '', path: '', port: String(r.port) } });
  return rows;
}
export function listItems(script){
  let r = null, err = '';
  try { r = readProxy(script); } catch (e) { err = e.message; }
  return [feedItem(script, { r, err }), ...(r ? rowItems(script, r) : [])];
}

async function main(){
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = Object.fromEntries(rest.filter(a => a.startsWith('--')).map(a => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), ''] : [a.slice(2, i), a.slice(i + 1)]; }));
  const done = (obj, code = 0) => { process.stdout.write(JSON.stringify(obj) + '\n'); process.exit(code); };
  const answer = String(opt.answer ?? '').trim();
  try {
    if (!String(opt.script || '').trim()) throw fail('플러그인 설정의 "domain-proxy.js 위치"가 비어 있어요');
    const script = path.resolve(home(opt.script));
    if (cmd === 'list') done(fs.existsSync(script) ? { items: listItems(script) } : { items: [], note: `domain-proxy.js가 없어요: ${short(script)}. 플러그인 설정의 "domain-proxy.js 위치"를 확인해 주세요` });
    if (cmd === 'routes') done(fs.existsSync(script) ? { items: rowItems(script) } : { items: [] });
    if (!fs.existsSync(script)) throw fail(`domain-proxy.js가 없어요: ${short(script)}`);
    if (cmd === 'status') done({ ...status(script), summary: feedItem(script).meta[0] });
    if (cmd === 'run'){ const o = await start(script, answer); done(o.ask ? o : told(o)); }
    if (cmd === 'stop') done(told(await stop(script)));
    if (cmd === 'apply') done(told(apply(script)));

    // 아래 묻는 말은 모두 목록 줄에서 바로 답한다(ask.inline): 적는 칸에 지금 값을 채워 두고, 그만둘 길을 선택지로 둔다(그 자리에는 따로 취소 버튼이 없다)
    const NO = { value: 'no', label: '그만두기' };

    // 도메인을 보낼 포트를 묻고 고친다 — [도메인 더하기]의 둘째 단계(set)와 도메인 줄의 [바꾸기](edit)가 함께 쓴다. more는 묻는 자리에 더 둘 선택지
    const portStep = async (base, more = []) => {
      const { routes, port: avoid } = readProxy(script), cur = routes.find(r => r.base === base);
      const ask = async (hint, extra = []) => {
        let value, tip = hint;
        const choices = [...extra];
        if (cur){   // 있는 도메인: 지금 포트를 채워 둔다. 프로젝트가 쓴 포트는 권하지 않는다 — 포트는 프로젝트 목록이 ROUTES에 맞춰 띄우는 쪽이다
          value = cur.port; tip = tip || `지금 ${cur.port}번이에요. 고치면 실행 중인 프록시를 다시 띄워 바로 적용해요`;
        } else {
          const s = await suggest(base, routes, avoid);
          value = s.port; tip = tip || `${s.hint ? `${s.hint}인 ` : ''}${s.port}번을 넣어 뒀어요. 다른 번호로 고쳐도 돼요`;
        }
        done({ ask: { question: `${base}을(를) 몇 번 포트로 보낼까요?`, hint: tip, value: String(value), free: true, free_type: 'number', free_label: cur ? '적용' : '더하기', placeholder: String(value),
          choices: [...choices, ...more, NO], inline: true } });
      };
      if (!answer) await ask('');
      if (answer === 'no') done(told({ summary: cur ? '바꾸지 않았어요' : '더하지 않았어요' }));
      // force:<포트>는 다른 도메인과 같은 포트로 보내겠다는 답(겹친다고 알린 뒤의 [그래도 …번으로])
      const force = /^force:\d+$/.test(answer), text = force ? answer.slice(6) : answer, port = Number(text);
      if (!/^\d+$/.test(text) || port < 1 || port > 65535) await ask(`"${text.slice(0, 20)}"은(는) 포트 번호가 아니에요. 1~65535 사이 숫자로 적어 주세요`);
      if (port === avoid) await ask(`${port}번은 프록시가 듣는 포트예요. 다른 번호를 적어 주세요`);
      const clash = routes.find(r => r.base !== base && r.port === port);
      if (clash && !force) await ask(`${port}번은 ${clash.base}도 쓰고 있어요. 다른 번호를 적거나, 두 도메인을 같은 포트로 보내려면 [그래도 ${port}번으로]를 눌러요`, [{ value: `force:${port}`, label: `그래도 ${port}번으로` }]);
      if (cur && cur.port === port) done(told({ base, port, summary: `${base} → :${port} 그대로예요` }));
      saveRoutes(script, list => cur ? list.map(r => r.base === base ? { ...r, port } : r) : [...list, { base, port }]);
      done(told({ base, port, summary: await reload(script, cur ? `${base} → :${port}로 바꿨어요` : `${base} → :${port}를 더했어요 · [현재 IP로 fedev 등록]을 눌러야 열려요`) }));
    };

    // 경로 줄의 [바꾸기] — 그 경로를 넘길 서버를 고치거나 그만 넘긴다(경로는 그대로 두고 서버만)
    const forwardStep = async (route, pth) => {
      const base = route.base, hit = (route.remotes || []).find(m => m.paths.includes(pth));
      if (!hit) done(told({ summary: `${base}${pth}은(는) 이제 넘기지 않는 경로예요` }));
      const same = () => done(told({ summary: `${base}${pth} → ${hit.target} 그대로예요` }));
      const ask = hint => done({ ask: { question: `${base}${pth} 요청을 어느 서버로 넘길까요?`, hint: hint || `지금 ${hit.target}(으)로 넘겨요. 서버 주소만 적어요(경로는 그대로 붙어요)`,
        value: hit.target, free: true, free_label: '적용', placeholder: 'https://map.devel.kakao.com',
        choices: [{ value: 'remove', label: '그만 넘기기', confirm: `${base}${pth} 요청을 넘기지 않고 로컬 포트(:${route.port})로 보내요` }, NO], inline: true } });
      if (!answer) ask('');
      if (answer === 'no') done(told({ summary: '바꾸지 않았어요' }));
      if (answer === 'remove'){
        saveRoutes(script, rs => rs.map(r => r.base !== base ? r : { ...r, remotes: (r.remotes || []).map(m => ({ ...m, paths: m.paths.filter(p => p !== pth) })) }));
        done(told({ summary: await reload(script, `${base}${pth}을(를) 이제 넘기지 않아요`) }));
      }
      if (answer === hit.target) same();
      let url = null; try { url = new URL(answer); } catch {}
      if (!url || !['http:', 'https:'].includes(url.protocol) || /\s/.test(answer)) ask(`"${answer.slice(0, 60)}"은(는) 서버 주소가 아니에요. https://map.devel.kakao.com 처럼 http(s)://로 시작하게 적어 주세요`);
      const tp = url.pathname.replace(/\/+$/, '');
      if (tp && tp !== pth) ask(`서버 주소만 적어 주세요. 경로(${pth})는 그대로 두고 서버만 바꿔서 넘겨요`);
      const target = url.origin;
      if (target === hit.target) same();
      saveRoutes(script, rs => rs.map(r => r.base !== base ? r : { ...r, remotes: [...(r.remotes || []), { target, paths: [pth] }] }));   // 한 경로는 한 서버로만 — normalize가 뒤에 적은 서버로 옮긴다
      done(told({ base, path: pth, target, summary: await reload(script, `${base}${pth} → ${target}(으)로 넘겨요`) }));
    };

    // 프록시 포트 줄의 [바꾸기] — 프록시가 듣는 포트(PROXY_PORT). 여기서 띄운 프록시는 옛 포트를 아는 동안 먼저 끄고, 고친 뒤 다시 띄운다.
    // fedev에 등록한 주소에는 옛 포트가 남아 있어서, 다시 등록해야 도메인이 새 포트로 온다
    const proxyPortStep = async () => {
      const cur = readProxy(script);
      if (!hasPortLine(cur.text)) throw fail('domain-proxy.js에서 `const PROXY_PORT = 숫자` 줄을 찾지 못했어요');
      const ask = hint => done({ ask: { question: '프록시가 몇 번 포트에서 들을까요?', hint: hint || `지금 ${cur.port}번이에요. 바꾼 뒤 [현재 IP로 fedev 등록]을 눌러야 도메인이 새 포트로 와요`,
        value: String(cur.port), free: true, free_type: 'number', free_label: '적용', placeholder: String(cur.port), choices: [NO], inline: true } });
      if (!answer) ask('');
      if (answer === 'no') done(told({ summary: '바꾸지 않았어요' }));
      const port = Number(answer);
      if (!/^\d+$/.test(answer) || port < 1024 || port > 65535) ask(`"${answer.slice(0, 20)}"은(는) 쓸 수 없어요. 1024~65535 사이 숫자로 적어 주세요(1024보다 작은 포트는 sudo가 있어야 열려요)`);
      if (port === cur.port) done(told({ port, summary: `프록시 포트 ${port}번 그대로예요` }));
      const clash = cur.routes.find(r => r.port === port);
      if (clash) ask(`${port}번은 ${clash.base}을(를) 보내는 포트예요. 다른 번호를 적어 주세요`);
      const owner = listeners(port)[0];
      if (owner) ask(`${port}번은 다른 프로그램(${path.basename(commandOf(owner).split(/\s+/)[0] || '') || '알 수 없는 프로그램'} · PID ${owner})이 쓰고 있어요. 다른 번호를 적어 주세요`);
      const st = status(script), mine = st.running || st.starting;
      if (mine) await stop(script);
      savePort(script, port);
      let tail = '';
      if (mine){
        try { tail = (await start(script)).ask ? ' · [실행]을 눌러 다시 띄워 주세요' : ' · 프록시를 다시 띄웠어요'; }
        catch (e) { if (!e.user) throw e; throw fail(`프록시 포트를 ${port}번으로 바꿨지만 다시 띄우지 못했어요 — ${e.message}`); }
      } else if (st.other && st.other.proxy) tail = ' · 터미널의 프록시를 다시 띄워야 반영돼요';
      done(told({ port, summary: `프록시 포트를 ${cur.port}번에서 ${port}번으로 바꿨어요${tail} · [현재 IP로 fedev 등록]을 눌러야 도메인이 새 포트로 와요` }));
    };

    if (cmd === 'add'){
      const { routes } = readProxy(script), list = projects();
      // 띄운 적 있는데 어느 도메인에도 붙지 않은 프로젝트를 먼저 권한다
      const linked = new Set(routes.map(r => projectFor(r, list)).filter(Boolean).map(p => p.name));
      const names = [...new Set(list.filter(p => !linked.has(p.name)).map(p => p.name.toLowerCase().replace(/[^a-z0-9-]/g, '')).filter(Boolean))].slice(0, 3);
      const ask = hint => done({ ask: { question: '어떤 도메인을 더할까요?', hint,
        choices: [...names.map(n => ({ value: `${n}-hash.fedev.kakao.com`, label: `${n}-hash.fedev.kakao.com`, hint: '띄운 적 있는 프로젝트' })), NO],
        free: true, free_label: '다음', placeholder: 'place-hash.fedev.kakao.com', inline: true } });
      if (!answer) ask('<이름>-hash.fedev.kakao.com 꼴로 적어요. 이어서 보낼 포트를 물어요');
      if (answer === 'no') done(told({ summary: '더하지 않았어요' }));   // base를 내지 않아 다음 단계(포트)는 건너뛴다(when)
      const base = answer.toLowerCase();
      if (!BASE_RE.test(base)) ask(`"${base.slice(0, 60)}"은(는) 도메인 꼴이 아니에요. 예: place-hash.fedev.kakao.com`);
      if (routes.some(r => r.base === base)) ask(`${base}은(는) 이미 있는 도메인이에요. 그 도메인 줄의 [바꾸기]로 고쳐요`);
      done({ base, summary: base });
    }

    if (cmd === 'set'){
      const base = String(opt.base || '').trim().toLowerCase();
      if (!BASE_RE.test(base)) throw fail(`도메인 꼴이 아니에요: ${base}`);
      await portStep(base);
    }

    if (cmd === 'edit'){
      const base = String(opt.base || '').trim().toLowerCase(), pth = String(opt.path || '').trim();
      if (!base && !pth) await proxyPortStep();
      if (!BASE_RE.test(base)) throw fail(`도메인 꼴이 아니에요: ${base.slice(0, 80)}`);
      const cur = readProxy(script), route = cur.routes.find(r => r.base === base);
      if (!route) done(told({ summary: `${base}은(는) 이제 ROUTES에 없어요` }));
      if (pth) await forwardStep(route, pth);
      // 도메인 줄: 포트(숫자) · 주소 바꾸기 · 지우기
      const rename = hint => done({ ask: { question: `${base}의 주소를 무엇으로 바꿀까요?`, hint: hint || '<이름>-hash.fedev.kakao.com 꼴로 적어요. 바꾼 뒤 [현재 IP로 fedev 등록]을 눌러야 새 주소가 열려요',
        value: base, free: true, free_label: '적용', placeholder: 'place-hash.fedev.kakao.com', choices: [NO], inline: true } });
      if (answer === 'rename') rename('');
      if (answer === 'remove'){
        if (cur.routes.length === 1) done(refused('마지막 도메인은 지울 수 없어요. 도메인이 하나는 있어야 프록시가 떠요'));
        saveRoutes(script, list => list.filter(r => r.base !== base));
        done(told({ summary: await reload(script, `${base}을(를) 지웠어요`) }));
      }
      // 점이 없는 답은 포트로 읽는다(틀리면 포트를 다시 묻는다). 점이 있으면 새 도메인 주소
      if (!answer.includes('.')) await portStep(base, [{ value: 'rename', label: '주소 바꾸기' }, { value: 'remove', label: '지우기', confirm: `${base}을(를) ROUTES에서 지워요. fedev에 등록한 기록은 지우지 않아요` }]);
      const next = answer.toLowerCase();
      if (!BASE_RE.test(next)) rename(`"${next.slice(0, 60)}"은(는) 도메인 꼴이 아니에요. 예: place-hash.fedev.kakao.com`);
      if (next === base) done(told({ summary: `${base} 그대로예요` }));
      if (cur.routes.some(r => r.base === next)) rename(`${next}은(는) 이미 있는 도메인이에요. 다른 주소를 적어 주세요`);
      saveRoutes(script, list => list.map(r => r.base === base ? { ...r, base: next } : r));
      done(told({ base: next, summary: await reload(script, `${base}을(를) ${next}(으)로 바꿨어요 · [현재 IP로 fedev 등록]을 눌러야 열려요`) }));
    }

    if (cmd === 'remove'){
      const base = String(opt.base || '').trim().toLowerCase(), { routes } = readProxy(script);
      if (!routes.some(r => r.base === base)) done({ summary: `이미 없는 도메인이에요: ${base}` });
      if (answer !== 'yes') done({ ask: { question: `${base}을(를) ROUTES에서 지울까요?`, hint: 'fedev에 등록한 기록은 지우지 않아요. 고치기 전 파일은 domain-proxy.js.pkm.bak에 남아요',
        choices: [{ value: 'yes', label: '지우기', recommended: true }], inline: true } });
      if (routes.length === 1) throw fail('마지막 도메인은 지울 수 없어요');
      saveRoutes(script, list => list.filter(r => r.base !== base));
      done({ summary: await reload(script, `${base}을(를) 지웠어요`) });
    }
    if (cmd === 'forward'){
      const cur = readProxy(script), list = forwards(cur.routes);
      const ask = hint => done({ ask: { question: '어느 경로를 어느 서버로 넘길까요?', hint,
        choices: list.map(f => ({ value: `rm:${f.base}${f.path}`, label: `그만 넘기기: ${f.base}${f.path}`, hint: `지금 ${f.target}로 넘겨요` })), free: true,
        placeholder: 'map-hash.fedev.kakao.com/api/v1/vector https://map.devel.kakao.com' } });
      if (!answer) ask('fedev 주소와 넘길 서버 주소를 한 칸 띄워 적어요. 그 경로로 시작하는 요청만 넘기고, 나머지는 로컬 포트로 가요');
      if (answer.startsWith('rm:')){
        const hit = list.find(f => `${f.base}${f.path}` === answer.slice(3));
        if (!hit) done({ summary: '이미 넘기지 않는 경로예요' });
        saveRoutes(script, rs => rs.map(r => r.base !== hit.base ? r : { ...r, remotes: (r.remotes || []).map(m => ({ ...m, paths: m.paths.filter(p => p !== hit.path) })) }));
        done(told({ summary: await reload(script, `${hit.base}${hit.path}을(를) 이제 넘기지 않아요`) }));
      }
      let f; try { f = parseForward(answer); } catch (e) { if (!e.user) throw e; ask(e.message); }
      if (!cur.routes.some(r => r.base === f.base)) ask(`${f.base}은(는) ROUTES에 없는 도메인이에요. 있는 도메인: ${cur.routes.map(r => r.base).join(', ')}`);
      if (list.some(x => x.base === f.base && x.path === f.path && x.target === f.target)) done(told({ summary: `${f.base}${f.path} → ${f.target} 그대로예요` }));
      saveRoutes(script, rs => rs.map(r => r.base !== f.base ? r : { ...r, remotes: [...(r.remotes || []), { target: f.target, paths: [f.path] }] }));
      done(told({ ...f, summary: await reload(script, `${f.base}${f.path} → ${f.target}로 넘겨요`) }));
    }
    throw fail('명령은 list, routes, status, apply, run, stop, add, set, remove, forward예요');
  } catch (e) {
    done({ error: e.user ? e.message : `domain-proxy 작업에 실패했어요: ${e.message}` }, 1);
  }
}

const isMain = (() => { try { return fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (isMain) main();
