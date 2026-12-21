// 플러그인 실행기 — "이 컴퓨터에서 돌리기"를 켠 프로필의 플러그인 피드를 주기적으로 가져오고, 워크플로우를 단계별로 돌린다.
// 실제 실행(스크립트·AI·에이전트)은 이 컴퓨터의 pkm-ai-server가 맡는다. 여기는 순서와 상태만 다룬다.
//
// 이 컴퓨터에만 있는 것(동기화하지 않음): ~/.pkm-app/runner.json — AI 연결(주소·접속 토큰), 켠 프로필, 플러그인 설정값
// 프로필 데이터(동기화됨):  <프로필>/_플러그인/.state/<id>.json        — 피드 목록과 실행 기록. 켠 컴퓨터만 쓴다
//                           <프로필>/_플러그인/.state/<id>.inbox.<컴퓨터>.json — 다른 기기에서 누른 것(답하기·다시 하기…). 켠 컴퓨터가 읽어서 처리한다
// 비밀값(토큰)은 어느 쪽에도 두지 않는다 — pkm-ai-server에만 있고, 승인한 플러그인 스크립트의 환경 변수로만 간다.
// 이 컴퓨터의 플러그인 설정(runner.json)에는 설정값 말고도 every(목록마다 가져오는 주기, 분)와 gates(자동 시작한 작업에서 내 확인을 받을 단계)가 있다.
// 브라우저 단계(browser(…)): 브라우저 도구만 가진 에이전트. 에이전트가 사람에게 넘긴 일(BrowserHandoff)은 그 단계의 '내 확인'으로 올리고, 답하면 같은 작업을 이어 간다.
// 에이전트가 모자란 값을 물으면(BrowserValue) 그 단계의 입력창으로 올리고, 적은 값은 단계의 given에 모아 끝날 때 출력의 _given으로 뒤 단계에 넘긴다.
// 답이 오래 없으면 pkm-ai-server가 에이전트를 쉬게 한다(작업은 done + parked) — 내 확인은 그대로 남기고, 답하면 같은 대화(session)·같은 탭으로 새 작업을 만들어 이어 한다.
// 사람이 보는 화면(작업 화면의 브라우저 보기·미리 로그인)은 이 서버가 pkm-ai-server의 같은 탭으로 중계한다(browser()).
import fs from 'node:fs';
import { track } from './inflight.js';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as plugins from './plugins.js';
import * as memory from './memory.js';
import { FEATURES, featureOn, featureState, transient, RETRY_MIN, retryDelay } from './features.js';

const P = createRequire(import.meta.url)('../web/js/pkm-plugin.js');
const HOME = process.env.PKM_HOME ? path.resolve(process.env.PKM_HOME) : path.join(os.homedir(), '.pkm-app');
const CONF = path.join(HOME, 'runner.json');
export const HOST = (process.env.PKM_HOST_NAME || os.hostname().replace(/\.local$/, '')).slice(0, 40);
const hostSlug = h => h.replace(/[^\p{L}\p{N}._-]+/gu, '_');   // 파일 이름에 쓸 컴퓨터 이름(한글 이름도 그대로)
const TICK = Number(process.env.PKM_RUNNER_TICK || 10000);
const KEEP_RUNS = 60;
const now = () => new Date().toISOString();
const fail = (status, message) => Object.assign(new Error(message), { status });
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
// 긴 인자 — pkm-ai-server는 인자 하나를 2000자까지 받는다. 넘는 값(앞 단계의 큰 JSON 등)은 이 컴퓨터의 임시 파일(0600)에 쓰고
// --키=@file:<경로>로 넘긴다. 스크립트가 그 파일을 읽는다. 하루 지난 파일은 지운다
const ARG_MAX = 1800, ARG_DIR = path.join(HOME, 'args');
export function bigArg(a, tag){
  if (a.length <= ARG_MAX) return a;
  const m = a.match(/^(--[^=\s]+=)([\s\S]*)$/), head = m ? m[1] : '', val = m ? m[2] : a;
  fs.mkdirSync(ARG_DIR, { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(ARG_DIR)){ const p = path.join(ARG_DIR, f); try { if (Date.now() - fs.statSync(p).mtimeMs > 86400000) fs.rmSync(p, { force: true }); } catch {} }
  const f = path.join(ARG_DIR, `${tag}-${crypto.randomBytes(6).toString('hex')}.txt`);
  fs.writeFileSync(f, val, { mode: 0o600 });
  return `${head}@file:${f}`;
}

/* ---------- 이 컴퓨터의 설정 ---------- */
export function readConf(){ try { return JSON.parse(fs.readFileSync(CONF, 'utf8')); } catch { return { profiles: {} }; } }
function writeConf(c){
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const tmp = `${CONF}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, CONF);
}
const profConf = (c, p) => (c.profiles[p] ||= { on: false, plugins: {} });
const plugConf = (c, p, id) => (profConf(c, p).plugins[id] ||= { settings: {}, auto: false, auto_since: null });
const everyOf = (pc, feed) => (pc.every && pc.every[feed.name]) || feed.every;   // 이 컴퓨터에서 바꾼 주기가 먼저
// live: 그 플러그인 화면을 누군가 보고 있는 동안(마지막으로 읽은 지 LIVE_SEEN_MS 안)에만 every 대신 live초마다 가져온다. 화면을 닫으면 every로 돌아간다
const LIVE_SEEN_MS = Number(process.env.PKM_LIVE_SEEN_MS || 45000);
const liveOf = d => { const n = d.live == null ? 0 : Number(String(d.live).replace(/초$/, '')); return Number.isInteger(n) && n >= 10 && n <= 300 ? n : 0; };
const gateKey = (workflow, step) => `${workflow}|${step}`;
export const EVERY_MIN = 1, EVERY_MAX = 1440;

/* ---------- pkm-ai-server 호출 ---------- */
async function ai(conn, pathname, opt = {}){
  if (!conn || !conn.url || !conn.token) throw fail(409, '이 컴퓨터의 AI 연결이 없어요');
  let r;
  try { r = await (opt.method && opt.method !== 'GET' ? track : x => x)(fetch(conn.url + pathname, { ...opt, headers: { authorization: `Bearer ${conn.token}`, 'content-type': 'application/json' }, signal: opt.signal || AbortSignal.timeout(15000) })); }
  catch (e) { throw Object.assign(fail(502, `AI 서버(${conn.url})에 닿지 않아요. 이 컴퓨터에서 pkm-ai-server가 켜져 있는지 확인해 주세요`), { code: (e && e.cause && e.cause.code) || (e && e.name) || '' }); }   // code: ECONNREFUSED(보내지도 못함)·TimeoutError(보냈는데 답이 늦음) 등
  if (opt.raw && r.ok) return r;
  const body = await r.json().catch(() => ({}));
  if (r.status === 404 && /^\/v1\/(plugins|secrets)/.test(pathname)) throw fail(409, `AI 서버(${conn.url})가 플러그인을 모르는 옛 버전이에요. pkm-ai-server를 업데이트한 뒤 다시 켜 주세요`);   // 켜 둔 서버가 업데이트 전 코드일 때
  if (!r.ok) throw fail(r.status === 401 ? 409 : r.status, body.error || `AI 서버 오류 ${r.status}`);
  return body;
}

/* ---------- 브라우저 단계 ----------
   탭 키는 `<프로필>|<플러그인 id>|<이름>` — 이름은 항목 id(브라우저 단계)나 login(미리 로그인). pkm-ai-server의 키는 영문·숫자 몇 가지만이라 다른 글자가 든 조각은 해시로 바꾼다.
   채팅 방의 키(chat:…)와 겹치지 않고, 화면이 보낸 키는 앞부분으로 그 플러그인 것인지 가린다 */
const TAB_RE = /^[\w:.|\-/]{1,160}$/;
const tabSeg = v => /^[\w.-]{1,48}$/.test(String(v)) ? String(v) : 'h' + crypto.createHash('sha1').update(String(v)).digest('hex').slice(0, 16);
export const tabKey = (p, id, name) => `${tabSeg(p)}|${id}|${tabSeg(name)}`;
const LOST = 'AI 서버에서 이 작업을 찾지 못했어요. 이 단계를 다시 해 주세요';
// 브라우저 단계(접수·제출)가 중간에 끊겼다 — 실패가 아니라 '확인 못 함'. 이미 냈을 수 있으니 다시 하기 전에 사이트에서 먼저 본다(피클07 상태, A4·A6)
const UNSURE = '브라우저 작업이 중간에 끊겨 어디까지 했는지 확인하지 못했어요. 이미 냈을 수 있으니 사이트에서 먼저 확인한 뒤 다시 해 주세요';
// 멈춰 둔 넘겨받기에 답했을 때 에이전트에게 하는 말(같은 대화를 이어 간다)
const RESUME = { done: '사용자가 부탁한 일을 끝냈다고 해요. snapshot으로 화면을 확인하고, 하던 일을 이어서 끝낸 뒤 결과를 돌려주세요.', fail: '사용자가 하지 못했다고 해요. 더 진행하지 말고 지금 상태로 결과를 돌려주세요.' };
const AGAIN_MAX = 5;
const AGAIN_AI_MAX = 2;   // AI 단계로 되돌려 다시 만들게 하는 횟수(단계마다)
const GONE_CLOSE_MS = Number(process.env.PKM_GONE_CLOSE_MS || 24 * 3600000);
// 멈춰 둔 값 묻기에 답했을 때 — 값은 vars에 합쳐 보내고 에이전트는 자리표시로 넣는다
const RESUME_VALUE = (name, given) => given ? `사용자가 ${name}을(를) 알려 줬어요. {{${name}}} 자리표시로 넣고 하던 일을 이어서 끝낸 뒤 결과를 돌려주세요.` : `사용자가 ${name}을(를) 건너뛰었어요. 그 칸은 비워 두고 할 수 있는 데까지 하던 일을 이어서 끝낸 뒤 결과를 돌려주세요.`;
const ASKS = ['handoff', 'value'];   // 에이전트가 사람을 기다리는 내 확인 — 넘겨받기와 값 묻기
const httpUrl = v => /^https?:\/\//.test(String(v || '')) ? clip(v, 500) : '';
// 앞 스크립트 단계가 낸 옵션 { vars, allow, files, tab } — 꼴이 틀린 값은 버리지 않고 멈춘다(갈 수 있는 곳이 조용히 넓어지지 않게)
function browserOpts(v){
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {}, out = {};
  const vars = o.vars == null ? [] : Object.entries(typeof o.vars === 'object' && !Array.isArray(o.vars) ? o.vars : { '': null });
  if (vars.length > 60 || vars.some(([k, x]) => !k || k.length > 60 || x == null || typeof x === 'object' || String(x).length > 4000)) throw fail(400, '브라우저 옵션의 vars는 { 이름: 값 } 60개까지예요(이름 60자, 값 4,000자)');
  if (vars.length) out.vars = Object.fromEntries(vars.map(([k, x]) => [k, String(x)]));
  if (o.allow != null){
    const hosts = (Array.isArray(o.allow) ? o.allow : [null]).map(h => String(h ?? '').trim().toLowerCase());
    if (hosts.length > 40 || hosts.some(h => !/^[a-z0-9*][a-z0-9.*-]{0,252}(:\d{1,5})?$/.test(h))) throw fail(400, '브라우저 옵션의 allow는 호스트 이름 40개까지예요(예: www.example.com)');
    out.allow = [...new Set(hosts)];
  }
  if (o.files != null){
    const files = Array.isArray(o.files) ? o.files : [null];
    if (files.length > 10 || files.some(f => !f || typeof f.path !== 'string' || !path.isAbsolute(f.path))) throw fail(400, '브라우저 옵션의 files는 { name, path(절대 경로) } 10개까지예요');
    if (files.length) out.files = files.map(f => ({ name: clip(f.name || path.basename(f.path), 120), path: f.path }));
  }
  return { opts: out, tab: o.tab == null || o.tab === '' ? null : String(o.tab) };
}
// ai({단계.필드}) — 앞 스크립트 단계가 낸 그림 [{ path, mime }]. 그 플러그인 데이터 폴더 안의 그림만 받는다. 없어진 파일은 빼고(다시 하기 전에 지워졌을 수 있다) 글만으로 한다
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
function aiImages(v, root){
  if (v == null || v === '') return [];
  if (!Array.isArray(v) || v.length > 24 || v.some(i => !i || typeof i.path !== 'string' || !path.isAbsolute(i.path) || !IMAGE_MIME.has(i.mime))) throw fail(400, 'AI 단계의 그림은 [{ path(절대 경로), mime(png·jpeg·webp·gif) }] 24장까지예요');
  let base; try { base = fs.realpathSync(root) + path.sep; } catch { return []; }
  return v.flatMap(i => { let real; try { real = fs.realpathSync(i.path); } catch { return []; }
    if (!real.startsWith(base)) throw fail(400, 'AI 단계의 그림은 플러그인 데이터 폴더 안의 파일만 보낼 수 있어요');
    return [{ path: real, mime: i.mime }]; });
}
// 브라우저 단계가 남기는 글에서 내 정보 값을 자리표시로 되돌린다(화면에 찍힌 값을 에이전트가 옮겨 적었더라도 상태 파일에는 남지 않게 — 상태 파일은 동기화된다)
// 흔한 짧은 답(예·동의·있음…)은 내 정보가 아니다 — 글 곳곳의 같은 낱말을 자리표시로 바꿔 글이 깨지지 않게 가리지 않는다
const PLAIN = /^(예|네|아니오|아니요|아니|동의|동의함|미동의|비동의|동의안함|있음|없음|해당\s?없음|모름|o|x|y|n|yes|no|true|false|남|여|남자|여자|남성|여성)$/i;
export function scrub(v, vars){
  const key = new Map();   // 값 → 이름(같은 값이면 먼저 것)
  for (const [k, x] of Object.entries(vars && typeof vars === 'object' ? vars : {}).map(([k, x]) => [k, String(x ?? '').trim()]).sort((a, b) => b[1].length - a[1].length))
    if (x.length >= 2 && !PLAIN.test(x) && !key.has(x)) key.set(x, k);
  if (!key.size) return v;
  // 한 번에 훑어 바꾼다 — 이미 있는 자리표시({{…}})는 그대로 두어 겹쳐 바꾸지 않는다
  const re = new RegExp(`\\{\\{[^{}]*\\}\\}|${[...key.keys()].map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}`, 'g');
  const walk = z => typeof z === 'string' ? z.replace(re, m => key.has(m) ? `{{${key.get(m)}}}` : m) : Array.isArray(z) ? z.map(walk) : z && typeof z === 'object' ? Object.fromEntries(Object.entries(z).map(([k, y]) => [k, walk(y)])) : z;
  return walk(v);
}

/* ---------- 같은 컴퓨터의 pkm-ai-server ----------
   pkm-ai-server는 켤 때 ~/.pkm-ai-server/local.json(0600)에 주소와 이 컴퓨터용 토큰을 남긴다. 같은 사용자 계정인 이 서버는 그걸 읽어 연결 코드 없이 붙는다 */
const AI_HOME = process.env.PKM_AI_HOME ? path.resolve(process.env.PKM_AI_HOME) : path.join(os.homedir(), '.pkm-ai-server');
function localConn(){
  try {
    const j = JSON.parse(fs.readFileSync(path.join(AI_HOME, 'local.json'), 'utf8')), url = String(j.url || '').replace(/\/+$/, '');
    return /^https?:\/\/[\w.:\-[\]]+$/.test(url) && /^[\w.~-]{16,200}$/.test(String(j.token || '')) ? { url, token: j.token } : null;
  } catch { return null; }
}
// 화면이 '이 컴퓨터의 AI에 연결하기'를 보여 줄지 — { found, ok, url, connected }. 토큰은 내보내지 않는다
export async function localAI(){
  const conn = localConn();
  if (!conn) return { found: false };
  let ok = false;
  try { ok = (await fetch(`${conn.url}/v1/providers`, { headers: { authorization: `Bearer ${conn.token}` }, signal: AbortSignal.timeout(2000) })).ok; } catch {}
  const cur = readConf().ai;
  return { found: true, ok, url: conn.url, connected: !!cur && cur.url === conn.url && cur.token === conn.token };
}
export async function connectLocalAI(){
  const conn = localConn();
  if (!conn) throw fail(404, '이 컴퓨터에서 켠 pkm-ai-server를 찾지 못했어요. pkm-ai-server를 최신으로 받아 켠 뒤 다시 눌러 주세요');
  await ai(conn, '/v1/plugins');   // 닿는지, 토큰이 맞는지
  const c = readConf(); c.ai = { ...pickAI(c.ai), ...conn, at: now() }; writeConf(c);
  return { url: conn.url };
}

/* pkm 화면에서 고른 AI·모델·생각하는 정도 — 플러그인 AI 단계도 이것을 따른다. 연결을 새로 넣어도 남긴다 */
const pickAI = a => Object.fromEntries(['provider', 'model', 'effort'].filter(k => a && a[k]).map(k => [k, a[k]]));
export const aiChoice = () => pickAI(readConf().ai);
// pkm 앱 스스로 업데이트(server/selfupdate.js) — 이 컴퓨터마다, 기본 켜짐
export const appUpdateOn = () => readConf().app_update !== false;
export function setAppUpdate(on){ const c = readConf(); c.app_update = !!on; writeConf(c); return !!on; }
export function setAIChoice(b){
  const ok = (v, re) => v == null || v === '' || (typeof v === 'string' && re.test(v));
  if (!ok(b.provider, /^[\w-]{1,40}$/) || !ok(b.model, /^[\w.\-:@/]{1,80}$/) || !ok(b.effort, /^[\w-]{1,20}$/)) throw fail(400, 'AI 선택 값의 형식이 맞지 않아요');
  const c = readConf(), a = { ...(c.ai || {}) };
  for (const k of ['provider', 'model', 'effort']) if (b[k] && !(k === 'model' && b[k] === 'default')) a[k] = b[k]; else delete a[k];
  c.ai = a; writeConf(c);
  return pickAI(a);
}

/* ---------- 상태 파일 ---------- */
// 넘겨받기 알림 제목 — 무엇(실행 대상 항목 이름)에 대한 일인지 보이게. 항목 이름이 없으면 플러그인 이름
export const askTitle = m => `${m.kind === 'value' ? '알려 주세요' : '브라우저에서 해 주세요'} · ${String(m.title || m.name || '').trim().slice(0, 80) || m.name}`;
export function createRunner({ DATA, listProfiles, onWrite = () => {}, onAsk = () => {}, onNotify = () => {} }){
  // 스크립트가 결과에 notify: { title, text }를 내면 휴대폰 알림으로 보낸다(예: 주문이 체결됐다) — 승인한 스크립트(목록·스크립트 단계)의 결과만, 결과 하나에 한 번
  const tell = (p, x, out, run, urgent = true) => { const n = out && typeof out === 'object' ? out.notify : null; if (!n || typeof n !== 'object' || !String(n.title || '').trim()) return;
    Promise.resolve().then(() => onNotify(p, { plugin: x.id, name: x.manifest.name, title: clip(n.title, 80), text: clip(n.text || '', 200), run: run ? run.id : null, urgent: urgent && n.urgent !== false })).catch(() => {}); };   // 스크립트가 알리라고 한 일(체결 등)은 밤에도 바로 — 끄려면 notify.urgent: false
  const stateDir = p => path.join(DATA, p, P.DIR, '.state');
  const statePath = (p, id) => path.join(stateDir(p), `${id}.json`);
  const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const readState = (p, id) => readJSON(statePath(p, id), null) || { v: 1, feeds: {}, runs: [], applied: [] };
  function writeState(p, id, st){
    st.host = HOST;
    for (const r of st.runs || []) if (['stopped', 'canceled'].includes(r.status)) for (const z of r.steps) if (z.given) z.given = undefined;   // 사람이 알려 준·기억에서 꺼낸 값은 멈춘 작업에 남기지 않는다(상태 파일은 동기화된다). 다시 하기는 given을 새로 받는다
    fs.mkdirSync(stateDir(p), { recursive: true });
    const f = statePath(p, id), tmp = `${f}.${process.pid}.tmp`;
    // 내용이 그대로면 쓰지 않는다. updated만 달라진 것은 바뀐 것이 아니다 — 차례마다(10초) 시각을 새로 찍어 쓰면 상태 파일이 쉬지 않고 바뀌어
    // 동기화 커밋이 줄줄이 생기고, 화면도 볼 때마다 '바뀌었다'고 보고 다시 그린다
    let old = null; try { old = fs.readFileSync(f, 'utf8'); } catch {}
    if (old != null && st.updated && JSON.stringify(st, null, 1) + '\n' === old) return;
    st.updated = now();
    fs.writeFileSync(tmp, JSON.stringify(st, null, 1) + '\n'); fs.renameSync(tmp, f);
    onWrite(p);
  }
  const busy = new Set();   // 프로필|플러그인 — 한 번에 한 차례만
  const holding = new Map();   // 프로필|플러그인 → 차례(tick)가 쥐고 있는 상태 객체 — 긴 목록 새로고침 중에도 실시간 줄을 그 객체에 바로 반영(차례가 마지막에 같은 객체를 씀)
  const retry = new Map();  // 프로필|플러그인 → 'failed'(실패한 목록) | 'all' — 승인·비밀값·설정을 바꾼 뒤 주기를 기다리지 않고 다시 가져온다
  function kick(p, id, what){ const k = `${p}|${id}`; if (retry.get(k) !== 'all') retry.set(k, what); tick(p).catch(e => console.error(`플러그인 실행기: ${e.message}`)); }
  // 돌리는 컴퓨터는 프로필마다 하나 — 동기화되는 runner.json에 적는다. 다른 컴퓨터로 옮기면 앞 컴퓨터는 받는 대로 멈춘다
  const runnerFile = p => path.join(stateDir(p), 'runner.json');
  const runnerHost = p => (readJSON(runnerFile(p), {}) || {}).host || null;
  const mine = p => profConf(readConf(), p).on && runnerHost(p) === HOST;

  async function installed(p){ return (await plugins.list(path.join(DATA, p))).filter(x => x.ok && x.manifest); }
  async function pluginOf(p, id){
    const x = (await installed(p)).find(x => x.id === id);
    if (!x) throw fail(404, '설치된 플러그인이 아니에요');
    const files = Object.fromEntries((await fs.promises.readdir(path.join(x.path, 'feeds')).catch(() => [])).filter(f => f.endsWith('.md')).map(f => [f, fs.readFileSync(path.join(x.path, 'feeds', f), 'utf8')]));
    const wf = Object.fromEntries((await fs.promises.readdir(path.join(x.path, 'workflows')).catch(() => [])).filter(f => f.endsWith('.md')).map(f => [f, fs.readFileSync(path.join(x.path, 'workflows', f), 'utf8')]));
    // 체크인이 부르는 프롬프트는 이름 그대로(prompts/…md) 넘겨야 검사기가 찾는다
    const named = async dir => (await fs.promises.readdir(path.join(x.path, dir)).catch(() => [])).filter(f => f.endsWith('.md')).map(f => { const t = fs.readFileSync(path.join(x.path, dir, f), 'utf8'); return { path: `${dir}/${f}`, size: t.length, text: t }; });
    // 홀덤 테이블은 문서가 이름 그대로(tables/전략.json) 전략 표를 가리킨다
    const tableFiles = async () => (await fs.promises.readdir(path.join(x.path, 'tables')).catch(() => [])).filter(f => /\.(md|json)$/.test(f)).map(f => { const t = fs.readFileSync(path.join(x.path, 'tables', f), 'utf8'); return { path: `tables/${f}`, size: t.length, text: t }; });
    const docs = async dir => Object.values(Object.fromEntries((await fs.promises.readdir(path.join(x.path, dir)).catch(() => [])).filter(f => f.endsWith('.md')).map(f => [f, fs.readFileSync(path.join(x.path, dir, f), 'utf8')])));
    const workflows = Object.values(wf).flatMap(t => P.parseWorkflows(t));
    const feeds = Object.values(files).flatMap(t => P.parseFeeds(t)).map(d => { const starts = P.startsOf(d.start);
      return { ...d, every: Number(String(d.every || 60).replace(/분$/, '')) || 60, live: liveOf(d), stream: d.stream === 'yes' && !!liveOf(d), days: d.days || 'daily', start: starts[0] || null, starts, start_mode: starts.length ? d.start_mode || 'button' : null }; });
    // 검색·편집기·퀵링크는 검사기가 정리한 꼴 그대로 쓴다(설치할 때 이미 검사했다)
    const v = P.validate([{ path: 'plugin.md', size: 0, text: fs.readFileSync(path.join(x.path, 'plugin.md'), 'utf8') },
      ...(await docs('searches')).map((t, i) => ({ path: `searches/${i}.md`, size: t.length, text: t })), ...(await docs('editors')).map((t, i) => ({ path: `editors/${i}.md`, size: t.length, text: t })),
      ...(await docs('links')).map((t, i) => ({ path: `links/${i}.md`, size: t.length, text: t })),
      ...(await docs('ranges')).map((t, i) => ({ path: `ranges/${i}.md`, size: t.length, text: t })),
      ...(await tableFiles()),
      ...(await fs.promises.readdir(path.join(x.path, 'panels')).catch(() => [])).filter(f => /\.(md|html)$/.test(f)).map(f => ({ path: `panels/${f}`, size: 0, text: f.endsWith('.md') ? fs.readFileSync(path.join(x.path, 'panels', f), 'utf8') : '' })),
      ...(await docs('checkins')).map((t, i) => ({ path: `checkins/${i}.md`, size: t.length, text: t })),
      ...(await named('prompts')),
      ...x.manifest.permissions.bundled.map(b => ({ path: b, size: 0, text: '' }))]);
    return { ...x, feeds, workflows, searches: v.searches || [], editors: v.editors || [], checkins: v.checkins || [], links: v.links || [], ranges: v.ranges || [], tables: v.tables || [], panels: v.panels || [] };
  }
  function settingsFor(x, conf){
    const v = conf.settings || {};
    // {data_format} — plugin.md의 저장 형식 번호(없으면 1). 같은 이름의 설정이 있으면 설정이 먼저
    return { data_format: String(x.manifest.data_format || 1), ...Object.fromEntries(x.manifest.settings.map(s => [s.key, v[s.key] ?? s.default])) };
  }

  /* ---------- 같은 설정은 한 번만 — 다른 플러그인 값을 빌려 쓴다(자동화 기능 share_settings) ----------
     jira_url·github_api처럼 뜻이 같은 키가 이 플러그인에 아직 없으면(사람이 넣은 적 없으면) 같은 프로필에서 그 값을 넣어 둔 플러그인 값을 쓴다.
     빌린 값은 borrowed에 어디서 왔는지 남기고, 빌려 준 쪽이 값을 바꾸면 따라 바뀐다. 사람이 직접 넣은 값은 덮지 않는다 */
  const SHARED = new Set(['jira_url', 'jira_email', 'github_api', 'agit_url']);
  const sameKind = (a, b) => a.key === b.key && (a.type || 'text') === (b.type || 'text') && (SHARED.has(a.key) || (!!a.placeholder && a.placeholder === b.placeholder));
  const ADAPT = { jira_url: (v, s) => { const base = String(v).trim().replace(/\/browse\/?$/, '').replace(/\/+$/, ''); return /\/browse\/?$/.test(s.default || '') ? `${base}/browse/` : base; } };
  function borrowSettings(c, p, list){
    const changed = new Set(), own = (pc, k) => k in (pc.settings || {}) && !(pc.borrowed && pc.borrowed[k]);
    for (const x of list){
      const pc = plugConf(c, p, x.id);
      for (const s of x.manifest.settings || []){
        if (['toggle', 'pairs'].includes(s.type) || own(pc, s.key)) continue;
        if (!featureOn(pc, 'share_settings')){ if (pc.borrowed && pc.borrowed[s.key]){ delete pc.settings[s.key]; delete pc.borrowed[s.key]; changed.add(x.id); } continue; }
        // 빌려 줄 값은 사람이 그 플러그인 기본값과 다르게 넣은 것만(기본값을 저장해 둔 것을 남에게 퍼뜨리지 않게)
        const lend = y => { const z = (y.manifest.settings || []).find(z => sameKind(z, s)), v = z && own(plugConf(c, p, y.id), s.key) ? String(plugConf(c, p, y.id).settings[s.key] ?? '').trim() : '';
          return v && v !== String(z.default ?? '').trim(); };
        const src = list.find(y => y.id !== x.id && lend(y));
        if (!src) continue;
        const v = ADAPT[s.key] ? ADAPT[s.key](plugConf(c, p, src.id).settings[s.key], s) : plugConf(c, p, src.id).settings[s.key];
        if (pc.settings[s.key] === v && pc.borrowed && pc.borrowed[s.key] === src.id) continue;
        pc.settings[s.key] = v; (pc.borrowed ||= {})[s.key] = src.id; changed.add(x.id);
      }
    }
    return changed;
  }

  /* ---------- 자리 채우기: {title} {키.필드} {설정키} ---------- */
  // 채우지 못한 자리는 misses에 모은다(설정값 안의 {key}처럼 채운 값 속 중괄호는 스크립트 몫이라 다시 보지 않는다)
  // blank면 못 채운 자리를 빈 값으로 넘긴다 — 사람이 "빈 값은 두고 이 단계 하기"를 골랐을 때
  const stepOf = (run, k) => run.steps.find(x => x.key === k.split('.')[0]);
  const stepValue = (run, k) => { let v = (stepOf(run, k) || {}).output; for (const r of k.split('.').slice(1)) v = v == null ? undefined : v[r]; return v; };   // '단계.필드' → 그 단계 결과의 값(글로 바꾸지 않은 그대로)
  function fill(text, run, settings, misses = [], blank = false){
    const vars = { id: run.item.id, title: run.item.title, url: run.item.url || '', ...run.item.vars, ...settings };
    return String(text).replace(/\{([^{}\s]+)\}/g, (m, k) => {
      let v;
      if (k.includes('.')){
        const s = stepOf(run, k);
        v = stepValue(run, k);
        if (v == null && s && s.when_skipped) v = '';   // when으로 건너뛴 단계 — 뒤 단계에는 빈 값으로
      } else v = vars[k];
      if (v == null){ misses.push(m); return blank ? '' : m; }
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    });
  }

  /* ---------- 피드 ---------- */
  const inWindow = (d, t = new Date()) => {
    if (d.days === 'weekdays' && (t.getDay() === 0 || t.getDay() === 6)) return false;
    if (!d.hours) return true;
    const [a, b] = d.hours.split('-'), hm = t.toTimeString().slice(0, 5);
    return hm >= a && hm <= b;
  };
  function normItem(it){
    if (!it || typeof it !== 'object' || it.id == null) return null;
    const strs = (a, n, len = 80) => (Array.isArray(a) ? a : []).filter(x => x != null && x !== '').slice(0, n).map(x => clip(x, len));
    return {
      id: clip(it.id, 200), title: clip(it.title || it.id, 300), url: /^https?:\/\//.test(String(it.url || '')) ? String(it.url) : '',
      meta: strs(it.meta, 6), tags: strs(it.tags, 4, 30), ...(String(it.group ?? '').trim() ? { group: clip(String(it.group).trim(), 40) } : {}), at: it.at ? String(it.at) : null, version: it.version != null ? clip(it.version, 100) : null,
      ...(Number(it.cost) > 0 ? { cost: Math.min(10000, Math.ceil(Number(it.cost))) } : {}),   // redo 목록: 이 항목을 끝까지 하는 데 드는 AI 호출 수
      detail: (Array.isArray(it.detail) ? it.detail : []).slice(0, 8).map(d => ({ who: clip(d.who, 120), at: d.at ? String(d.at) : null, text: clip(d.text, 2000), url: /^https?:\/\//.test(String(d.url || '')) ? String(d.url) : '', kind: d.kind ? clip(d.kind, 30) : '' })),
      ...(P.normChart(it.chart) ? { chart: P.normChart(it.chart) } : {}),   // 버튼 없는 목록이 그리는 선 그래프(예: 누적 손익)
      ...(P.normFold(it.fold) ? { fold: P.normFold(it.fold) } : {}),   // 버튼 없는 목록에서 항목 아래 펼치는 줄(예: 최근 올인 판)
      ...(P.normStats(it.stats) ? { stats: P.normStats(it.stats) } : {}),   // 버튼 없는 목록에서 제목 아래 숫자 칸(라벨·값·작은 막대)
      ...(P.normPeople(it.people) ? { people: P.normPeople(it.people) } : {}),   // 버튼 없는 목록에서 동그란 프로필 줄(예: 같은 테이블 상대)
      ...(['up', 'down'].includes(it.tone) ? { tone: it.tone } : {}),   // 손익 색 — up 빨강(이익)·down 파랑(손해)
      ...(String(it.tab ?? '').trim() ? { tab: clip(String(it.tab).trim(), 20) } : {}),   // 항목 탭(예: 계정) — 플러그인 화면 위 탭 줄에서 고른 탭의 항목만
      ...(it.drill === true ? { drill: true } : {}),   // 목록에는 안 보이고, 숫자 칸·펼치는 줄의 to 로 들어가는 세부 화면
      ...(Array.isArray(it.starts) ? { starts: it.starts.slice(0, 10).map(x => clip(x, 60)) } : {}),   // 이 항목에 둘 워크플로우 버튼(목록 start 중에서)   // 손익 색 — up 빨강(이익)·down 파랑(손해)
      vars: Object.fromEntries(Object.entries(it.vars && typeof it.vars === 'object' ? it.vars : {}).slice(0, 20).map(([k, v]) => [clip(k, 40), clip(v, k === 'project' ? 30000 : 6000)])),
      // 정렬 칩이 읽는 값 — 숫자나 ISO 날짜 글자. 모르는 값(null·빈 글)은 화면이 늘 맨 뒤로 둔다
      sort: Object.fromEntries(Object.entries(it.sort && typeof it.sort === 'object' ? it.sort : {}).slice(0, 6).filter(([k]) => /^[a-z_][a-z0-9_]{0,40}$/.test(k))
        .map(([k, v]) => [k, typeof v === 'number' && Number.isFinite(v) ? v : v == null || v === '' ? null : clip(v, 40)]))
    };
  }
  async function scriptJob(conn, x, ref, args, cwd, extra){
    const body = { plugin: { id: x.id, root: x.path }, args, tag: `plugin:${x.id}`, ...extra };
    if (/^scripts\//.test(ref)) body.plugin_script = ref; else body.script = ref;
    if (cwd) body.cwd = cwd;
    return (await ai(conn, '/v1/jobs', { method: 'POST', body: JSON.stringify(body) })).job;
  }
  const tokens = s => String(s).trim().split(/\s+/).filter(Boolean);
  function parseOut(stdout){
    const t = String(stdout || '').trim();
    try { return JSON.parse(t); } catch {}
    const fenced = t.match(/```(?:json)?\s*\n([\s\S]*?)\n```\s*$/);   // AI가 코드 블록으로 감싼 JSON
    if (fenced) try { return JSON.parse(fenced[1]); } catch {}
    const last = t.split('\n').reverse().find(l => /^\s*\{/.test(l));   // 마지막 줄의 JSON
    try { return last ? JSON.parse(last) : null; } catch { return null; }
  }
  const jobError = j => {
    const o = parseOut(j.result && j.result.stdout);
    if (o && o.error) return clip(o.error, 500);
    const tail = String((j.result && j.result.stderr) || '').trim().split('\n').filter(Boolean).pop();
    return clip(tail || j.error || j.message || '실패했어요', 500);
  };

  function feedArgs(x, conf, feed){
    const missing = [], settings = settingsFor(x, conf), args = tokens(feed.run).map(a => fill(a, { item: { id: '', title: '', vars: {} }, steps: [] }, settings, missing));
    if (missing.length) throw fail(400, `설정이 비어 있어요: ${missing.join(' ')}`);
    return args;
  }
  async function refreshFeed(p, x, conf, feed, st, conn){
    const f = st.feeds[feed.name] ||= { items: [], first: {} };
    f.running = true; f.started = now(); writeState(p, x.id, st);
    let out = null, err = null;
    try {
      const args = feedArgs(x, conf, feed);
      let job = await scriptJob(conn, x, args[0], args.slice(1));
      // 차례(tick)가 쥔 상태라면 기다리는 동안 잠금을 풀어 둔다 — 버튼·실시간 줄이 그 사이 같은 상태 객체(holding)에 바로 반영되게
      const key = `${p}|${x.id}`, lend = holding.get(key) === st && busy.has(key);
      if (lend) busy.delete(key);
      try {
        // 처음엔 자주 묻는다 — 몇 초 걸리는 목록이 다음 2초를 기다리지 않게
        for (let i = 0, t0 = Date.now(); Date.now() - t0 < 120000 && !['done', 'error', 'canceled'].includes(job.status); i++){
          await new Promise(r => setTimeout(r, i < 10 ? 300 : 2000));
          job = (await ai(conn, `/v1/jobs/${job.id}`)).job;
        }
      } finally {
        if (lend){ while (busy.has(key)) await new Promise(r => setTimeout(r, 50)); busy.add(key); }
      }
      if (job.status !== 'done') throw fail(502, job.status === 'error' ? jobError(job) : '가져오기가 2분 안에 끝나지 않았어요');
      out = parseOut(job.result.stdout);
    } catch (e) { err = e; }
    await applyFeed(p, x, conf, feed, st, conn, out, err);
  }
  // 스크립트 결과(한 번 돌린 것이든 흘려보내기의 한 줄이든)를 목록에 반영한다 — 알림·자동 시작·빠진 항목 처리까지
  async function applyFeed(p, x, conf, feed, st, conn, out, err){
    const f = st.feeds[feed.name] ||= { items: [], first: {} };
    let fresh = [];
    try {
      if (err) throw err;
      if (!out || !Array.isArray(out.items)) throw fail(502, '스크립트 결과에 items 목록이 없어요');
      tell(p, x, out);
      const items = out.items.map(normItem).filter(Boolean).slice(0, feed.group ? 600 : 200);   // 묶어 접는 목록(group)은 더 많이 받는다
      if (f.seeded && ['yes', 'push'].includes(feed.notify)) fresh = items.filter(it => !f.first[it.id]);   // 처음 가져온 목록은 알리지 않는다
      // 처음 가져온 목록은 "원래 있던 것" — 자동 시작을 먼저 켰어도 이미 할당돼 있던 티켓까지 한꺼번에 돌지 않게
      for (const it of items) f.first[it.id] ||= f.seeded ? now() : '1970-01-01T00:00:00.000Z';
      f.seeded = true;
      for (const k of Object.keys(f.first)) if (!items.some(it => it.id === k) && Date.now() - Date.parse(f.first[k]) > 30 * 86400000) delete f.first[k];
      const t = now(); Object.assign(f, { items, at: t, items_at: t, ok: true, error: null, note: out.note ? clip(out.note, 200) : null });   // items_at: 오류 뒤에도 남는 목록이 언제 것인지
      const hid = st.hidden && st.hidden[feed.name];   // 닫은 항목 — 목록에서 빠진 것은 기록도 지운다
      if (hid) for (const k of Object.keys(hid)) if (!items.some(it => it.id === k)) delete hid[k];
    } catch (e) {
      Object.assign(f, { at: now(), ok: false, error: clip(e.message, 500) });
    } finally { f.running = false; }
    // 자동 시작 목록인데 꺼져 있으면 그렇다고 적는다 — "올라왔어요"만 보고 알아서 시작한 줄 알지 않게
    const idle = feed.start_mode === 'auto' && !conf.auto ? ' · 자동 시작이 꺼져 있어 시작하지 않았어요' : '';
    for (const it of fresh){ addNote(st, { kind: 'new', feed: feed.name, item: it.id, title: it.title, text: `${feed.name}에 새로 올라왔어요${idle}`, url: it.url });
      if (feed.notify === 'push') tell(p, x, { notify: { title: it.title, text: `${feed.name}에 새로 올라왔어요${idle}` } }, null, false); }   // notify: push — 종 알림을 휴대폰으로도
    // 새로 들어온 항목 — 자동 시작을 켠 뒤에 처음 본 것만 자동으로
    const pc = conf;
    if (f.ok && feed.start){
      // reask: yes — 항목 version이 바뀌면(접수 방법을 알아냈다·계정을 넣었다·날이 바뀌었다) 내 확인을 기다리던 스크립트 단계를 다시 돌려 묻는 내용을 새로 만든다
      if (feed.reask === 'yes') for (const r of st.runs){
        if (r.feed !== feed.name || r.status !== 'input') continue;
        const it = f.items.find(i => i.id === r.item.id), s = r.steps.find(z => z.status === 'input');
        if (!it || !s || s.kind !== 'script' || !s.ask || s.ask.type !== 'choice' || (it.version ?? null) === (r.item.version ?? null)) continue;
        Object.assign(r.item, { title: it.title, url: it.url, version: it.version ?? null, vars: it.vars || {} });
        Object.assign(s, { status: 'pending', job: null, ask: null, output: null, error: null, answer: null }); Object.assign(r, { status: 'queued', updated: now() });
      }
      const live = new Set(f.items.map(it => it.id));
      for (const r of st.runs){
        if (r.feed !== feed.name) continue;
        // 한 번도 시작하지 않은 것만 닫는다. 사람이 [다시 하기]로 다시 줄 세운 실행(started가 있음)은 차례를 기다리다 빠져도 그대로 돌린다 —
        // 닫으면 다시 하려고 비운 단계의 결과와 고를 수 있던 버튼만 잃는다
        if (r.status === 'queued' && !r.started && !live.has(r.item.id)) Object.assign(r, { status: 'canceled', note: '목록에서 빠져서 시작하지 않았어요', updated: now() });
        else if (['input', 'stopped'].includes(r.status)) r.gone = live.has(r.item.id) ? undefined : r.gone || now();   // 할당이 풀렸거나 끝났을 수 있다 — 사람에게 보인다
        // 빠진 지 하루가 지난 대기는 닫는다(자동화 기능 close_gone) — 끝난 PR·지난 회차가 '내 차례'를 막지 않게. 닫은 실행도 [다시 하기]로 살릴 수 있다
        if (r.gone && ['input', 'stopped'].includes(r.status) && featureOn(pc, 'close_gone') && Date.now() - Date.parse(r.gone) > GONE_CLOSE_MS){
          for (const z of r.steps) if (z.job && ['running', 'waiting', 'input'].includes(z.status)) await ai(conn, `/v1/jobs/${z.job}`, { method: 'DELETE' }).catch(() => {});
          Object.assign(r, { status: 'canceled', note: '목록에서 빠진 지 하루가 지나 자동으로 닫았어요', closed_gone: true, updated: now() }); slim(r);
        }
      }
      if (feed.start_mode === 'auto' && pc.auto && pc.auto_since){
        for (const it of f.items){
          if (Array.isArray(it.starts) && !it.starts.includes(feed.start)) continue;   // 항목이 starts로 그 워크플로우를 뺐으면 자동 시작도 하지 않는다(예: 카드가 이미 있는 티켓)
          const mine = st.runs.filter(r => r.feed === feed.name && r.item.id === it.id && r.workflow === feed.start);
          if (feed.auto_scope === 'all'){
            // auto_scope: all — 자동 시작을 켜기 전부터 있던 항목도, 항목이 바뀌면(새 답변 등 version) 다시도 저절로 시작한다.
            // 같은 버전을 이미 돌렸거나(그만둔 것 포함) 지금 하는 중이면 두고, 사람을 기다리던 옛 버전 실행은 그만두고 새로 한다
            if (mine.some(r => (r.item.version ?? null) === (it.version ?? null) || ['queued', 'running', 'waiting'].includes(r.status))) continue;
            for (const r of mine.filter(r => ['input', 'stopped'].includes(r.status))){
              for (const z of r.steps) if (z.job && ['running', 'waiting', 'input'].includes(z.status)) await ai(conn, `/v1/jobs/${z.job}`, { method: 'DELETE' }).catch(() => {});
              Object.assign(r, { status: 'canceled', note: '항목이 바뀌어서 새로 시작했어요', updated: now() }); slim(r);
            }
          } else if (f.first[it.id] < pc.auto_since || st.runs.some(r => r.feed === feed.name && r.item.id === it.id)) continue;
          newRun(st, x, feed, it, 'auto');
        }
      }
    }
    if (f.ok && feed.redo === 'yes' && feed.start) redoCheck(st, x, feed, f);
    writeState(p, x.id, st);
  }

  /* ---------- redo: yes — 저장 형식이 바뀌어 이전 것을 다시 정리할 목록 ----------
     목록 스크립트가 옛 형식으로 남은 것을 항목으로 내고, 항목 cost에 끝까지 하는 데 드는 AI 호출 수를 적는다(없으면 1).
     아직 돌리지 않은 항목(같은 id·version으로 돈 실행이 없는 것)의 cost 합이 REDO_ASK_OVER 이하면 알아서 시작하고, 넘으면 멈추고 묻는다.
     한 번 승인한 항목은 version이 바뀌어도(남은 양이 줄어도) 다시 묻지 않는다 — 형식이 또 바뀌면 항목 id가 바뀌어 다시 묻는다 */
  const REDO_ASK_OVER = Number(process.env.PKM_REDO_ASK_OVER) > 0 ? Number(process.env.PKM_REDO_ASK_OVER) : 20;
  const redoTodo = (st, feed, f) => (f.items || []).filter(it => !st.runs.some(r => r.feed === feed.name && r.item.id === it.id
    && ((r.item.version ?? null) === (it.version ?? null) || ['queued', 'running', 'waiting', 'input'].includes(r.status))));
  function redoCheck(st, x, feed, f, approve = false){
    const todo = redoTodo(st, feed, f), ok = f.redo_ok ||= {};
    for (const k of Object.keys(ok)) if (!(f.items || []).some(it => it.id === k)) delete ok[k];   // 끝나 목록에서 빠진 항목은 승인도 지운다
    if (approve) for (const it of todo) ok[it.id] = now();
    const cost = todo.filter(it => !ok[it.id]).reduce((a, it) => a + (it.cost || 1), 0);
    if (!todo.length){ delete f.redo_hold; return 0; }
    if (cost > REDO_ASK_OVER){
      const hold = { n: todo.length, cost, over: REDO_ASK_OVER, at: now() };
      if (!f.redo_hold || f.redo_hold.cost !== cost) addNote(st, { kind: 'input', feed: feed.name, item: '', run: '', title: `${x.manifest.name} · 다시 정리할까요?`,
        text: `형식이 바뀌어 이전에 모은 것을 다시 정리해야 해요. AI를 ${cost}번쯤 불러서(${REDO_ASK_OVER}번 넘음) 먼저 물어봐요`, url: '' });
      f.redo_hold = hold; return 0;
    }
    delete f.redo_hold;
    for (const it of todo) newRun(st, x, feed, it, 'redo');
    return todo.length;
  }

  function newRun(st, x, feed, item, by, wname = feed.start, answer, preset){
    const w = x.workflows.find(w => w.name === wname);
    if (!w) throw fail(400, `워크플로우 "${wname}"가 없어요`);
    const run = { id: 'r' + crypto.randomBytes(5).toString('hex'), feed: feed.name, workflow: w.name, by, item: { id: item.id, title: item.title, url: item.url, version: item.version ?? null, vars: item.vars || {} },
      status: 'queued', created: now(), updated: now(), steps: w.steps.map(s => ({ key: s.key, name: s.name, kind: s.kind, mode: s.mode, status: 'pending' })) };
    // 첫 단계가 ask면 시작할 때 받은 답으로 바로 채운다(시작 버튼을 누를 때 물어본다)
    if (answer != null && w.steps[0] && w.steps[0].kind === 'ask') run.steps[0].answer = String(answer).slice(0, 2000);
    // 같은 항목을 한 갈래 더(fork) — 그 단계에 미리 답을 넣어 둔다(예: 저장소를 새로 고르게)
    const ps = preset && run.steps.find(s => s.key === preset.step); if (ps) ps.answer = String(preset.value ?? '').slice(0, 2000);
    st.runs.unshift(run);
    st.runs = st.runs.slice(0, KEEP_RUNS);
    return run;
  }

  /* ---------- 실행: 한 플러그인에서 한 번에 하나씩 ---------- */
  async function advance(p, x, conf, st, conn){
    let run = st.runs.find(r => ['running', 'waiting'].includes(r.status));
    if (!run){
      run = [...st.runs].reverse().find(r => r.status === 'queued');
      if (!run) return;
      Object.assign(run, { status: 'running', started: now(), updated: now() });
    }
    let settings = settingsFor(x, conf); const def = x.workflows.find(w => w.name === run.workflow);
    if (!def){ Object.assign(run, { status: 'stopped', note: `워크플로우 "${run.workflow}"가 플러그인에서 사라졌어요`, updated: now() }); return; }
    for (const step of run.steps){
      if (['done', 'skipped'].includes(step.status)) continue;
      const d = def.steps.find(s => s.key === step.key) || {};
      if (step.status === 'input') return;   // 사람 답을 기다린다
      if (step.status === 'failed'){ run.status = 'stopped'; return; }
      if (step.status === 'waiting' && step.reason === 'cap'){   // 하루 AI 상한에 걸려 기다리는 중 — 날이 바뀌면
        if (step.until > Date.now()){ run.status = 'waiting'; return; }
        Object.assign(step, { status: 'pending', reason: null, until: null });
      }
      if (step.status === 'waiting' && ['retry', 'later'].includes(step.reason)){   // 잠깐 실패했거나 스크립트가 정한 시각을 기다리는 중 — 때가 되면 이 단계를 처음부터
        if (step.until > Date.now()){ run.status = 'waiting'; return; }
        Object.assign(step, { status: 'pending', reason: null, until: null, later_why: undefined, output: null, text: null });
      }
      if (step.status === 'pending'){
        if (d.kind === 'manual'){ Object.assign(step, { status: 'input', ask: { type: 'confirm' }, started: now() }); run.status = 'input'; run.updated = now(); return; }
        if (d.kind === 'ask'){   // 사람에게 글 받기 — 답이 있으면 끝, 없으면 묻고 멈춘다. 다음 단계는 {키.answer}로 쓴다
          if (step.answer != null && String(step.answer).trim()){ const v = String(step.answer).trim(); Object.assign(step, { status: 'done', output: { answer: v }, text: clip(v, 6000), finished: now(), ask: null }); run.updated = now(); continue; }
          Object.assign(step, { status: 'input', ask: normAsk({ question: d.name, free: true, placeholder: d.body }), started: now() }); Object.assign(run, { status: 'input', updated: now() }); return;
        }
        if (d.when){   // when {단계.필드} — 그 값이 비었으면 이 단계를 건너뛴다(예: 고칠 점이 없으면 반영 AI를 부르지 않는다)
          const v = fill(d.when, run, settings).trim();
          if (!v || v === d.when || v === '{}' || v === '[]' || v === 'false'){ Object.assign(step, { status: 'skipped', when_skipped: true, finished: now() }); run.updated = now(); continue; }
        }
        if (run.by === 'auto' && !step.gate_ok && conf.gates && conf.gates[gateKey(run.workflow, step.key)]){
          Object.assign(step, { status: 'input', ask: { type: 'gate', question: `${step.name} — 지금 할까요?` }, started: now() }); Object.assign(run, { status: 'input', updated: now() }); return;
        }
        if (d.kind !== 'script' && overCap(p, x, st, conf, run, step)) return;   // 하루 AI 상한 — 다음 날까지 기다린다
        try { step.job = await startStep(conn, x, run, step, d, settings, p); Object.assign(step, { status: 'running', started: now(), error: null }); if (d.kind !== 'script') countAI(st); }
        catch (e) {
          // 다시 해도 바깥에 남지 않는 단계는 일시적 실패면 다시. 쓰는 단계(스크립트·브라우저)는 요청이 서버에 닿지도 않은 것(연결 거부)만 — 시간 초과는 이미 시작됐을 수 있다
          const fresh = e.code === 'ECONNREFUSED' || e.status === 429;
          if (e.status !== 400 && (safeAgain(d) ? (!e.status || e.status >= 500 || e.status === 429 || transient(e.message)) : fresh) && retryLater(run, step, conf, e.message)) return;
          Object.assign(step, { status: 'failed', error: clip(e.message, 500), finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); return;
        }
        run.status = 'running'; run.updated = now();
        return;   // 다음 차례에 결과를 본다
      }
      if (['running', 'waiting'].includes(step.status)){
        let j;
        try { j = (await ai(conn, `/v1/jobs/${step.job}`)).job; }
        catch (e) {
          if (e.status === 404 && step.phase === 'review'){   // 검토 작업이 사라졌다 — 답은 이미 있으니 검토 없이 끝낸다
            const dr = step.draft || {};
            Object.assign(step, { status: 'done', output: dr.out, text: dr.text, session: dr.session, finished: now(), phase: undefined, draft: undefined, feedback: undefined, reviewed: step.reviewed || { pass: null, issues: [] } });
            run.updated = now(); return;
          }
          if (e.status === 404){   // 작업이 사라졌다(AI 서버가 기록을 잃었다) — 기다려도 오지 않는다
            if (safeAgain(d) && retryLater(run, step, conf, LOST)) return;
            Object.assign(step, { status: 'failed', error: LOST, finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); return;
          }
          step.note = clip(e.message, 300); return;
        }
        if (j.status === 'waiting'){
          Object.assign(step, { status: 'waiting', reason: j.reason, until: j.until || null }); Object.assign(run, { status: 'waiting', updated: now() });
          // AI 로그인이 풀렸다 — 사람이 다시 로그인해야 풀린다. 지켜보는 사람이 없으니 휴대폰으로 알린다(6시간에 한 번)
          if (j.reason === 'login' && Date.now() - loginToldAt > 6 * 3600000){ loginToldAt = Date.now();
            Promise.resolve().then(() => onNotify(p, { plugin: x.id, name: x.manifest.name, title: 'AI 로그인이 풀려 작업이 멈췄어요', text: '돌리는 컴퓨터에서 Claude에 다시 로그인하면 멈춘 데서 이어서 해요', run: run.id })).catch(() => {}); }
          return;
        }
        const web = d.kind === 'browser', my = web && d.browser ? { ...(stepValue(run, d.browser.slice(1, -1)) || {}).vars, ...step.given } : web ? step.given : null;   // my: 내 정보와 사람이 알려 준 값 — 이 단계가 남기는 글에서 가린다
        if (web && !['done', 'error', 'canceled'].includes(j.status)){
          // 브라우저 도구만 쓰는 단계 — 다른 확인 요청은 거절하고, 사람에게 넘긴 일은 내 확인으로 올린다(작업은 답을 기다리며 살아 있다)
          for (const q of (j.pending || []).filter(q => !['BrowserHandoff', 'BrowserValue'].includes(q.tool))) await ai(conn, `/v1/jobs/${step.job}/answer`, { method: 'POST', body: JSON.stringify({ request_id: q.id, allow: false, message: '이 단계에서는 브라우저 도구만 써요' }) }).catch(() => {});
          const ask1 = (j.pending || []).find(q => ['BrowserHandoff', 'BrowserValue'].includes(q.tool) && !(step.answered || []).includes(q.id)), h = ask1 && ask1.tool === 'BrowserHandoff' ? ask1 : null;
          if (ask1 && !h){   // 모자란 값을 묻는다 — 입력창으로 올린다. 적은 값은 에이전트가 아니라 pkm-ai-server가 받아 넣는다
            const inp = ask1.input || {}, name = clip(inp.name || '값', 60), what = scrub(clip(inp.question || ask1.description || `${name}을(를) 알려 주세요`, 300), my);
            const known = featureOn(conf, 'remember_answers') ? memory.recall(p, name, x.id, firstParty(x)) : null;
            if (known){   // 전에 알려 준 값 — 묻지 않고 넣는다(작업 화면에 "기억한 값으로 채웠어요"로 남는다)
              try {
                await ai(conn, `/v1/jobs/${step.job}/answer`, { method: 'POST', body: JSON.stringify({ request_id: ask1.id, allow: true, value: known.value }) });
                Object.assign(step, { given: { ...step.given, [name]: known.value }, answered: [...(step.answered || []), ask1.id].slice(-20), recalled: [...new Set([...(step.recalled || []), name])].slice(0, 20) });
                run.updated = now(); return;
              } catch (e) { if (e.status !== 409) step.note = clip(e.message, 300); }   // 못 넣었으면 평소처럼 묻는다
            }
            Object.assign(step, { status: 'input', told: step.job, ask: { type: 'value', name, question: what, request_id: String(ask1.id), url: httpUrl(inp.url), title: clip(inp.title || '', 120) } });
            Object.assign(run, { status: 'input', updated: now() });
            Promise.resolve().then(() => onAsk(p, { kind: 'value', plugin: x.id, name: x.manifest.name, run: run.id, step: step.key, title: run.item.title, question: what })).catch(() => {});
            return;
          }
          if (h){
            const inp = h.input || {}, what = scrub(clip(inp.message || h.description || '브라우저에서 할 일이 있어요', 300), my);
            Object.assign(step, { status: 'input', told: step.job, ask: { type: 'handoff', question: what, request_id: String(h.id), url: /^https?:\/\//.test(String(inp.url || '')) ? clip(inp.url, 500) : '', title: clip(inp.title || '', 120) } });
            Object.assign(run, { status: 'input', updated: now() });
            Promise.resolve().then(() => onAsk(p, { plugin: x.id, name: x.manifest.name, run: run.id, step: step.key, title: run.item.title, question: what })).catch(() => {});
            return;
          }
        }
        if (!['done', 'error', 'canceled'].includes(j.status)){ if (step.status !== 'running'){ step.status = 'running'; run.status = 'running'; run.updated = now(); } return; }
        // 이어 하던 대화가 실패했으면 그 대화는 버린다 — 다시 하면 새 대화로
        if (step.phase === 'review'){   // 독립 검토의 결과 — 통과면 아까 낸 답으로 끝, 짚은 점이 있으면 한 번만 다시 만든다
          const v = j.status === 'done' ? (j.result.structured || parseOut(j.result.text)) : null, draft = step.draft || {};
          const issues = v && Array.isArray(v.issues) ? v.issues.map(z => clip(z, 300)).filter(Boolean).slice(0, 5) : [];
          if (v && v.pass === false && issues.length && !step.revised){
            Object.assign(step, { phase: undefined, draft: undefined, revised: true, feedback: [...(step.feedback || []), ...issues].slice(-8), reviewed: { pass: false, issues } });   // 되돌리기(again)가 준 고칠 점도 함께
            try { step.job = await startStep(conn, x, run, step, d, settings, p); run.updated = now(); return; }
            catch { /* 다시 만들기를 시작하지 못하면 아까 답으로 끝낸다 */ }
          }
          if (!step.reviewed) step.reviewed = { pass: v ? v.pass !== false : null, issues: v ? issues : [] };
          Object.assign(step, { status: 'done', output: draft.out, text: draft.text, finished: now(), session: draft.session, until: null, reason: null, phase: undefined, draft: undefined, feedback: undefined });
          run.updated = now();
          continue;
        }
        if (j.status === 'error' && safeAgain(d) && ['timeout', 'provider', 'restart'].includes(j.reason) && retryLater(run, step, conf, jobError(j))) return;
        if (j.status !== 'done'){ Object.assign(step, { status: 'failed', error: j.status === 'canceled' ? '취소됐어요' : web && ['timeout', 'restart'].includes(j.reason) ? `${UNSURE} (${scrub(jobError(j), my)})` : scrub(jobError(j), my), unsure: web && ['timeout', 'restart'].includes(j.reason) ? true : undefined, text: scrub(clip(j.result && (j.result.stdout || j.result.text), 4000), my), finished: now(), ...(web ? { session: undefined } : {}) }); Object.assign(run, { status: 'stopped', updated: now() }); return; }
        if (web && j.parked){   // 넘긴 일을 보기 전에 에이전트가 이미 쉬러 갔다 — 알림은 지금 보낸다
          const told = step.told === step.job || !!(step.ask && ASKS.includes(step.ask.type));   // 이 작업에서 넘긴 일을 이미 알렸으면 다시 알리지 않는다(서버가 넘긴 일을 거둔 뒤 쉬러 가는 사이에 봤어도)
          park(run, step, j, my);
          if (!told) Promise.resolve().then(() => onAsk(p, { kind: step.ask.type, plugin: x.id, name: x.manifest.name, run: run.id, step: step.key, title: run.item.title, question: step.ask.question })).catch(() => {});
          return;
        }
        let out = d.kind === 'script' ? parseOut(j.result.stdout) : (j.result.structured || parseOut(j.result.text));
        // AI·에이전트 단계의 결과에는 그 답을 낸 모델을 붙인다 — 뒤 단계가 {단계._model}로 받아 누가 썼는지 밝힌다(모르면 빈 글, 실행이 끝나면 지움)
        if (d.kind !== 'script' && out && typeof out === 'object' && !Array.isArray(out)) out = { ...out, _model: String(j.result.model || '') };
        // 브라우저 단계의 결과는 웹 페이지를 읽은 AI의 글이다 — 실행기를 움직이는 필드(묻기·설정 바꾸기·지우기·갈래)는 스크립트 단계만 낸다
        if (web && out && typeof out === 'object'){ out = scrub(out, my); for (const k of ['ask', 'settings_patch', 'forget', 'lane', 'change', 'fork']) delete out[k]; }
        if (web && !(out && out.error)){ out = { ...(out && typeof out === 'object' ? out : {}), _given: step.given || {} }; step.given = undefined; }   // 사람이 알려 준 값(없으면 빈 객체) — 뒤 단계에만 넘기고 실행이 끝나면 지운다
        if (d.kind === 'script') tell(p, x, out, run);   // 멈춘 결과(error)에 붙은 알림도 보낸다
        const text = scrub(clip(d.kind === 'script' ? (out ? out.summary || '' : j.result.stdout) : j.result.text, 6000), my);
        // JSON을 내려다 중간에 잘린 출력 — 결과 없이 넘기면 다음 단계가 "채우지 못한 값"으로 멈춘다. 여기서 멈춰 다시 하게 한다
        if (d.kind === 'script' && !out && /^\s*\{/.test(j.result.stdout || '')){ Object.assign(step, { status: 'failed', error: '스크립트 결과를 읽지 못했어요. 출력이 중간에 잘렸을 수 있어요', text, finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); return; }
        if (out && out.error){
          if (d.kind === 'script' && out.retry === true && retryLater(run, step, conf, out.error)) return;   // 스크립트가 다시 해도 된다고 한 실패(예: 보내기 전에 네트워크가 끊김)
          Object.assign(step, { status: 'failed', error: clip(out.error, 500), output: out, text, finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); return;
        }
        if (out && out.ask){
          const waiting = (step.queue || []).filter(v => chooseValues(out).includes(v));   // 그새 끝났거나 없어진 줄은 버린다
          if (waiting.length){
            const take = out.ask.batch === true ? waiting : waiting.slice(0, 1);
            Object.assign(step, { status: 'pending', answer: take.join('\n'), answer_label: null, ask: null, output: out, text, job: null, queue: waiting.slice(take.length) }); Object.assign(run, { status: 'running', updated: now() });
            return advance(p, x, conf, st, conn);
          }
          Object.assign(step, { status: 'input', ask: normAsk(out.ask), output: out, text, job: null, queue: undefined }); Object.assign(run, { status: 'input', updated: now() });
          const fd = x.feeds.find(f => f.name === run.feed), fs_ = st.feeds[run.feed];   // 앞 단계가 항목을 바꿨을 수 있다(예: AI 안 저장) — 내 확인을 묻는 동안 목록도 맞게 다시 가져온다
          if (fd && (fd.starts.length > 1 || fd.start_mode !== 'auto') && fs_) fs_.at = null;
          return;
        }
        if (out && out.settings_patch){   // 같은 차례에 이어 시작하는 다음 단계도 바뀐 설정을 보게. 목록도 바뀐 설정으로 다시 가져온다(설정을 인자로 받는 목록·다시 묻기)
          patchSettings(p, x, out.settings_patch); settings = settingsFor(x, plugConf(readConf(), p, x.id));
          for (const fs_ of Object.values(st.feeds)) if (fs_) fs_.at = null;
        }
        if (d.kind === 'script' && out && out.wait_until){   // 스크립트가 '이 시각에 다시'라고 했다(예: 밤에는 메일을 보내지 않는다) — 그때 이 단계를 처음부터. 36시간 안만
          const t = Date.parse(out.wait_until);
          if (t > Date.now() && t - Date.now() <= 36 * 3600000){
            Object.assign(step, { status: 'waiting', reason: 'later', until: t, later_why: clip(out.wait_why || out.summary || '', 200), job: null, output: out, text });
            Object.assign(run, { status: 'waiting', updated: now() }); return;
          }
        }
        if (d.kind === 'script' && out && out.again && typeof out.again === 'object'){   // 앞 스크립트 단계로 되돌리기 — 사람이 그 단계에 그 답을 한 것처럼 거기부터 다시 돈다
          const i = run.steps.indexOf(step), k = run.steps.findIndex(z => z.key === String(out.again.step)), stop = error => { Object.assign(step, { status: 'failed', error, output: out, text, finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); };
          const tk = k < 0 ? null : (def.steps.find(z => z.key === run.steps[k].key) || {}).kind;
          if (k < 0 || k >= i || !['script', 'ai'].includes(tk)) return stop(`again은 앞에 있는 스크립트·AI 단계만 가리킬 수 있어요: ${clip(out.again.step, 60)}`);
          // AI 단계로 되돌리기(예: 글자 수를 넘었으니 줄여서 다시 써) — 그 AI가 value를 고칠 점으로 받아 다시 만든다. 단계마다 두 번까지(몇 번 해 볼지는 스크립트가 세고, 이건 넘지 않게 막는 선)
          const aiBack = tk === 'ai', tried = aiBack ? ((run.again_ai ||= {})[out.again.step] || 0) : 0;
          if (aiBack && tried >= AGAIN_AI_MAX) return stop('AI 단계로 너무 여러 번 되돌렸어요');
          if (aiBack) run.again_ai[out.again.step] = tried + 1;
          if ((run.again || 0) >= AGAIN_MAX) return stop('같은 단계를 너무 여러 번 되돌렸어요');
          run.again = (run.again || 0) + 1;
          for (const z of run.steps.slice(k)) Object.assign(z, { status: 'pending', job: null, error: null, ask: null, answered: undefined, given: undefined, output: z === run.steps[k] ? z.output : null, finished: null, when_skipped: undefined, lenient: undefined, answer: null, answer_label: null, reviewed: undefined, revised: undefined, phase: undefined, draft: undefined, feedback: undefined, saw: undefined, recalled: undefined, unsure: undefined });
          if (aiBack) run.steps[k].feedback = [String(out.again.value ?? '').slice(0, 2000)];   // AI는 고칠 점으로 받는다(독립 검토와 같은 자리)
          else run.steps[k].answer = String(out.again.value ?? '').slice(0, 2000);
          run.updated = now();
          return;   // 다음 차례에 그 단계부터
        }
        if (out && out.lane){   // 갈래 이름(예: 저장소) — 같은 항목·워크플로우에서 같은 갈래는 하나만 돈다
          const lane = clip(out.lane, 60);
          if (st.runs.some(r => r !== run && r.feed === run.feed && r.item.id === run.item.id && r.workflow === run.workflow && r.lane === lane && !['done', 'canceled'].includes(r.status))){
            Object.assign(step, { status: 'failed', error: `${lane}에서 이미 이 항목을 작업하고 있어요`, output: out, text, finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); return;
          }
          run.lane = lane;
        }
        if (out && Array.isArray(out.forget)) forgetAnswers(run, step, out.forget);
        if (d.kind === 'ai' && !step.reviewed && !(out && out.error) && featureOn(conf, 'ai_review')){   // 독립 검토를 맡기고 결과는 그때까지 붙잡아 둔다
          const rj = overCap(p, x, st, conf, run, step) ? null : await reviewJob(conn, x, step.job, out, text).catch(() => null);
          if (rj) countAI(st);
          else if (step.status === 'waiting') { Object.assign(step, { status: 'done', output: out, text, finished: now(), session: j.result.session || undefined, until: null, reason: null }); Object.assign(run, { status: 'running', updated: now() }); continue; }   // 상한이면 검토 없이 끝
          if (rj){ Object.assign(step, { job: rj, phase: 'review', draft: { out, text, session: j.result.session || undefined } }); run.updated = now(); return; }
        }
        if (step.revised && step.reviewed && step.reviewed.after === undefined) step.reviewed = { ...step.reviewed, after: true };   // 짚은 점을 붙여 다시 만든 답
        if (['agent', 'browser'].includes(d.kind)) step.saw = sawOf(j.log, my);   // AI가 한 일 — 읽은 파일·고친 곳·명령·브라우저 조작 수
        Object.assign(step, { status: 'done', output: out, text, finished: now(), session: j.result.session || undefined, until: null, reason: null, feedback: undefined });
        run.updated = now();
        continue;
      }
    }
    Object.assign(run, { status: 'done', finished: now(), updated: now() });
    // 담기·실행·멈추기처럼 항목 상태를 바꾸는 워크플로우 — 끝나면 다음 차례에 목록을 바로 새로 가져온다
    const fd = x.feeds.find(f => f.name === run.feed), fs_ = st.feeds[run.feed];
    if (fd && (fd.starts.length > 1 || fd.start_mode !== 'auto') && fs_) fs_.at = null;   // 늘 남는 목록(자동 시작이 아닌 것)
    slim(run);
  }
  // AI가 한 일 요약 — pkm-ai-server 작업 기록(log: [{ tool, summary }])을 세어 작업 화면에 "AI가 한 일"로 보인다. 내 정보 값은 가린다
  const SAW = [['read', /^(Read|Glob|Grep|LS|NotebookRead)$/], ['edit', /^(Edit|Write|MultiEdit|NotebookEdit)$/], ['run', /^(Bash|BashOutput)$/], ['web', /^(WebFetch|WebSearch)$/], ['browser', /browser|Browser/]];
  function sawOf(log, my){
    if (!Array.isArray(log) || !log.length) return undefined;
    const n = {}, files = [];
    for (const e of log){
      const k = (SAW.find(([, re]) => re.test(String(e.tool || ''))) || ['other'])[0];
      n[k] = (n[k] || 0) + 1;
      if (k === 'read' && e.summary && files.length < 6 && !files.includes(e.summary)) files.push(clip(scrub(String(e.summary), my), 120));
    }
    return { ...n, files };
  }
  // pkm에 들어 있는 플러그인(이 앱 plugins/에서 설치) — 기억해 둔 내 정보를 서로 나눠 쓴다. 다른 데서 받은 플러그인은 자기가 받은 것만
  const firstParty = x => !!x.source && (x.source.type === 'bundled' || (x.source.type === 'local' && path.resolve(path.dirname(x.source.path || '')) === path.resolve(fileURLToPath(new URL('../plugins', import.meta.url)))));
  // 잠깐 실패 — 조금 뒤 이 단계를 처음부터 다시 한다(자동화 기능 auto_retry). 끈 경우·횟수를 다 쓴 경우는 false(멈춘다)
  function retryLater(run, step, pc, why){
    const n = step.retries || 0;
    if (!featureOn(pc, 'auto_retry') || n >= RETRY_MIN.length) return false;
    Object.assign(step, { status: 'waiting', reason: 'retry', until: Date.now() + retryDelay(n), retries: n + 1, retry_why: clip(why, 300), job: null, error: null, ask: null, session: undefined, phase: undefined, draft: undefined });
    Object.assign(run, { status: 'waiting', updated: now() });
    return true;
  }
  // 다시 해도 바깥에 아무것도 남지 않는 단계 — 도구 없는 AI, 읽기만 하는 에이전트
  const safeAgain = d => d.kind === 'ai' || (d.kind === 'agent' && (d.mode || 'read') === 'read');
  // 스크립트가 forget: [단계 키]를 내면 그 앞 단계의 사람 답(붙여 넣은 원문 등)을 실행 기록에서 지운다 — 상태 파일은 동기화된다
  const forgetAnswers = (run, step, keys) => {
    for (const k of keys.slice(0, 10)){
      const s = run.steps.find(z => z !== step && z.key === k && ['done', 'skipped'].includes(z.status));
      if (!s) continue;
      const out = s.output && typeof s.output === 'object' ? Object.fromEntries(Object.entries(s.output).filter(([f]) => f !== 'answer')) : null;
      Object.assign(s, { answer: null, answer_label: null, text: '(지웠어요)', output: { ...(out || {}), forgotten: true } });
    }
  };
  /* ---------- 알림: 피드에 notify: yes를 적은 목록만 ---------- */
  // 새 항목, 그리고 그 목록에서 시작한 작업이 내 차례·멈춤·끝남이 될 때 한 번씩. 상태 파일(동기화됨)의 notes에 최근 50개
  const NOTE_KEEP = 50;
  function addNote(st, n){
    (st.notes ||= []).unshift({ id: 'n' + crypto.randomBytes(5).toString('hex'), at: now(), read: false, ...n, title: clip(n.title, 200), text: clip(n.text, 300) });
    st.notes = st.notes.slice(0, NOTE_KEEP);
  }
  function noteRuns(x, st, p){
    const on = new Set(x.feeds.filter(f => ['yes', 'push'].includes(f.notify)).map(f => f.name)), loud = new Set(x.feeds.filter(f => f.notify === 'push').map(f => f.name));
    if (!on.size) return;
    st.notes_since ||= now();   // 알림을 켜기 전에 이미 멈춰 있던 작업은 알리지 않는다
    for (const r of st.runs){
      if (!on.has(r.feed) || !['input', 'stopped', 'done'].includes(r.status)) continue;
      const s = r.steps.find(z => ['input', 'failed'].includes(z.status)), key = `${r.status}|${s ? s.key : ''}`;
      if (r.noted === key) continue;
      const fresh = r.updated >= st.notes_since;
      r.noted = key;
      if (!fresh) continue;
      const verdict = [...r.steps].reverse().map(z => z.output && z.output.verdict).find(Boolean);
      const text = r.status === 'input' ? `내 차례예요: ${(s && s.ask && s.ask.question) || (s && s.name) || '확인'}${verdict ? ` · ${verdict.title}` : ''}`
        : r.status === 'stopped' ? `멈췄어요: ${s ? s.name : ''}${s && s.error ? ` · ${s.error}` : ''}`
        : `끝났어요${verdict ? `: ${verdict.title}` : ''}`;
      addNote(st, { kind: r.status, feed: r.feed, item: r.item.id, run: r.id, title: r.item.title, text, url: r.item.url || '' });
      // notify: push — 휴대폰으로도. 스크립트가 이미 알린 실행(결과에 notify)은 두 번 보내지 않는다
      if (p && loud.has(r.feed) && !r.steps.some(z => z.output && z.output.notify)) tell(p, x, { notify: { title: r.item.title, text: `${text}${verdict && verdict.text && r.status === 'done' ? ` — ${verdict.text}` : ''}` } }, r, false);
    }
  }
  // 끝나거나 그만둔 실행은 다음 단계에 넘기려고 받은 큰 값(이름이 _로 시작하는 필드, 예: diff)과 private 짚은 곳(예: 제출용 내 정보)을 버린다 — 상태 파일은 동기화된다
  const slim = run => { for (const s of run.steps){ s.given = undefined; if (!(s.output && typeof s.output === 'object')) continue;
    for (const k of Object.keys(s.output)) if (k.startsWith('_')) delete s.output[k];
    if (Array.isArray(s.output.findings)) s.output.findings = s.output.findings.filter(f => !(f && f.private));
  } };
  const chooseValues = out => (out && Array.isArray(out.findings) ? out.findings : []).map(f => f && f.choose && typeof f.choose === 'object' ? String(f.choose.value ?? '') : '').filter(Boolean);
  const normAsk = a => ({ type: 'choice', question: clip(a.question || '골라 주세요', 200), hint: a.hint ? clip(a.hint, 300) : '',
    choices: (Array.isArray(a.choices) ? a.choices : []).slice(0, 20).map(c => typeof c === 'string' ? { value: c, label: c } : { value: clip(c.value, 500), label: clip(c.label || c.value, 120), hint: c.hint ? clip(c.hint, 120) : '', recommended: c.recommended === true, confirm: c.confirm ? clip(c.confirm, 200) : '' }),
    free: a.free === true, placeholder: a.placeholder ? clip(a.placeholder, 80) : '', inline: a.inline === true, value: a.value ? clip(a.value, 2000) : '',
    free_label: a.free_label ? clip(a.free_label, 20) : '', free_type: a.free_type === 'number' ? 'number' : '' });   // free_label: 적는 칸 옆 버튼 글자 · free_type number: 숫자 자판   // value: 적는 칸에 미리 채울 글(고쳐서 보낸다)   // inline: 목록 줄에서 바로 고르는 버튼으로

  // 멈춰 둔 넘겨받기 — 에이전트가 답을 기다리다 쉬러 갔다(작업은 끝났고 탭과 채운 내용은 남아 있다). 내 확인은 그대로 두고, 답하면 그 대화(session)를 이어 새 작업을 만든다
  function park(run, step, j, my){
    const k = j.parked || {}, value = k.kind === 'value', was = step.ask && step.ask.type === (value ? 'value' : 'handoff') ? step.ask : null;   // 이미 내 확인으로 올린 일이면 그 말 그대로
    const name = value ? clip(k.name || (was && was.name) || '값', 60) : null;
    Object.assign(step, { status: 'input', job: null, session: j.session || (j.result && j.result.session) || step.session, until: null, reason: null,
      ask: { type: value ? 'value' : 'handoff', ...(value ? { name } : {}), question: was ? was.question : scrub(clip((value && k.question) || k.message || (value ? `${name}을(를) 알려 주세요` : '브라우저에서 할 일이 있어요'), 300), my), parked: true,
        url: httpUrl(k.url) || (was ? was.url : ''), title: clip(k.title || (was ? was.title : ''), 120) } });
    Object.assign(run, { status: 'input', updated: now() });
  }
  // resume: 멈춰 둔 넘겨받기를 이어 할 때 프롬프트 대신 보낼 말(스키마·브라우저 옵션·대화는 그대로)
  async function startStep(conn, x, run, step, d, settings, p, resume){
    let web = null;   // 브라우저 단계 — 이 컴퓨터에서 브라우저까지 승인했을 때만, 앞 스크립트 단계가 낸 옵션으로
    if (d.kind === 'browser'){
      const bs = await browserState(p, x.id);
      if (!bs.ok) throw fail(409, bs.message);
      const v = d.browser ? stepValue(run, d.browser.slice(1, -1)) : {};
      if ((v == null || typeof v !== 'object') && !step.lenient) throw fail(400, `채우지 못한 값이 있어요: ${d.browser}`);
      const o = browserOpts(v);
      step.tab = tabKey(p, x.id, o.tab || run.item.id);
      web = { tab: step.tab, only: true, ...o.opts, ...(step.given ? { vars: { ...o.opts.vars, ...step.given } } : {}) };   // 사람이 알려 준 값도 자리표시로 넣게
    }
    const miss = [], cwd = d.cwd ? fill(d.cwd, run, settings, miss) : null;
    if (cwd && (miss.length || !path.isAbsolute(cwd) || !fs.existsSync(cwd))) throw fail(400, `작업 폴더를 찾지 못했어요: ${cwd}`);
    if (d.kind === 'script'){
      const args = tokens(d.body).map(a => fill(a, run, settings, miss, !!step.lenient));
      if (step.answer != null) args.push(`--answer=${step.answer}`);
      if (miss.length && !step.lenient) throw fail(400, `채우지 못한 값이 있어요: ${miss.join(' ')}`);
      return (await scriptJob(conn, x, args[0], args.slice(1).map(a => bigArg(a, `${run.id}-${String(step.key).replace(/[^\w-]/g, '')}`)), cwd)).id;
    }
    let prompt = d.body, schema = null;
    if (/^prompts\/[^\s]+\.md$/.test(prompt)){
      const sf = path.join(x.path, prompt.replace(/\.md$/, '.schema.json'));   // 옆에 같은 이름의 .schema.json이 있으면 그 모양으로 답하게 한다
      if (fs.existsSync(sf)) try { schema = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { throw fail(400, `${path.basename(sf)}이 JSON이 아니에요`); }
      prompt = fs.readFileSync(path.join(x.path, prompt), 'utf8');
    }
    const pm = []; prompt = resume || fill(prompt, run, settings, pm);
    const lost = pm.filter(k => k.includes('.') && run.steps.some(z => z.key === k.slice(1, -1).split('.')[0] && z.status !== 'skipped'));   // JSON 예시 같은 중괄호와 사람이 건너뛴 단계는 두고, 끝난 단계에 빠진 결과만 본다
    if (lost.length && !step.lenient) throw fail(400, `채우지 못한 값이 있어요: ${lost.join(' ')}`);
    if (step.answer != null && !resume) prompt += `\n\n사용자 추가 요청: ${step.answer}`;
    if (d.kind === 'ai' && step.feedback && !resume) prompt += `\n\n## 검토에서 짚은 점 — 이 점을 고쳐 처음부터 다시 답하세요\n${step.feedback.map(f => `- ${f}`).join('\n')}`;   // 독립 검토(ai_review)가 짚은 것
    const provider = web ? 'claude' : settings.provider || 'claude';   // 브라우저 도구는 Claude만
    const body = { plugin: { id: x.id, root: x.path }, provider, prompt, tag: `plugin:${x.id}` };
    if ((conn.provider || 'claude') === provider){   // pkm 화면에서 고른 모델·생각하는 정도(runner.json ai) — 고른 AI와 같을 때만. 없으면 AI 서버의 계정 기본값
      if (conn.model) body.model = conn.model;
      if (conn.effort) body.effort = conn.effort;
    }
    if (schema){   // ai·agent·browser 모두 — 결과(구조화 출력)가 단계 결과가 된다
      if (provider === 'claude') body.json_schema = schema;   // 지원하는 AI만. 나머지는 글 끝의 JSON을 읽는다
      else body.prompt += `\n\n답은 아래 JSON 스키마에 맞는 JSON 하나로만 써 주세요.\n${JSON.stringify(schema)}`;
    }
    if (d.kind === 'ai' && d.images && ['claude', 'codex'].includes(provider)){   // 그림을 읽는 AI만 — 나머지는 글만으로
      const images = aiImages(stepValue(run, d.images.slice(1, -1)), path.join(DATA, p, P.DIR, '.data', x.id));
      if (images.length) body.images = images;
    }
    if (d.kind === 'agent') body.agent = { cwd: cwd || x.path, mode: d.mode || 'read', ...(step.session ? { session: step.session } : {}) };
    if (web) body.agent = { cwd: x.path, mode: 'read', approvals: true, browser: web, ...(step.session ? { session: step.session } : {}) };
    const jid = (await ai(conn, '/v1/jobs', { method: 'POST', body: JSON.stringify(body) })).job.id;
    if (d.kind === 'ai'){ asked.set(jid, { prompt: body.prompt, model: body.model, provider, images: body.images }); if (asked.size > 50) asked.delete(asked.keys().next().value); }
    return jid;
  }
  /* ---------- 독립 검토(자동화 기능 ai_review) ----------
     AI 단계가 답을 내면, 작업 과정을 보지 않는 다른 AI가 [요청]과 [결과]만 보고 예/아니오로 채점한다(생성과 검증을 나눈다).
     짚은 점이 있으면 그 점을 붙여 한 번만 다시 만든다. 검토가 안 되면(서버 재시작으로 요청을 잊음·검토 실패) 막지 않고 그대로 쓴다 */
  let loginToldAt = 0;   // AI 로그인 풀림을 마지막으로 알린 때(같은 일로 여러 번 깨우지 않게)
  /* 하루 AI 상한(자동화 기능 daily_cap) — 플러그인마다 하루에 AI 작업(단계·검토)을 몇 번까지 보낼지. 되풀이가 고장 나도 사용량이 새지 않게(교과서 편의11 상한) */
  const CAP = Number(process.env.PKM_DAILY_AI_CAP || 150), today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const countAI = st => { const d = today(); if (!st.ai_day || st.ai_day.d !== d) st.ai_day = { d, n: 0 }; st.ai_day.n++; };
  function overCap(p, x, st, pc, run, step){
    if (!featureOn(pc, 'daily_cap') || !st.ai_day || st.ai_day.d !== today() || st.ai_day.n < CAP) return false;
    const next = new Date(); next.setHours(24, 5, 0, 0);
    Object.assign(step, { status: 'waiting', reason: 'cap', until: next.getTime() }); Object.assign(run, { status: 'waiting', updated: now() });
    if (!st.ai_day.told){ st.ai_day.told = true;
      Promise.resolve().then(() => onNotify(p, { plugin: x.id, name: x.manifest.name, title: `오늘 AI를 ${CAP}번 써서 멈췄어요`, text: '내일 0시가 지나면 이어서 해요. 너무 자주 돈다면 플러그인을 살펴봐 주세요', run: run.id })).catch(() => {}); }
    return true;
  }
  const asked = new Map();   // AI 작업 id → 보낸 요청(메모리에만 — 서버를 다시 켜면 그 단계는 검토 없이 끝난다)
  const REVIEW_SCHEMA = { type: 'object', properties: { pass: { type: 'boolean' }, issues: { type: 'array', items: { type: 'string' } } }, required: ['pass', 'issues'] };
  const squeeze = (t, n) => { t = String(t || ''); return t.length > n ? `${t.slice(0, n * 0.7)}\n…(가운데 ${t.length - n}자 줄임)…\n${t.slice(-n * 0.3)}` : t; };
  async function reviewJob(conn, x, jid, out, text){
    const a = asked.get(jid); if (!a) return null;
    const result = out && typeof out === 'object' ? JSON.stringify(Object.fromEntries(Object.entries(out).filter(([k]) => !k.startsWith('_'))), null, 1) : text;
    const prompt = `너는 검토자다. 아래 [요청]을 받은 AI가 낸 [결과]를 채점한다. 작업 과정은 보지 않고 요청과 결과만 본다.
아래를 예/아니오로 본다.
1. 요청이 정한 형식·범위·금지 사항을 지켰나
2. 요청에 없는 사실을 지어내거나 근거 없이 단정했나
3. 요청이 꼭 내라고 한 항목을 빠뜨렸나
4. 결과 안에서 서로 모순되나
문제가 없으면 pass: true, issues: []. 있으면 pass: false와 고칠 점을 한 줄씩(5개까지, 무엇을 어떻게 고칠지 구체적으로). 문체·취향은 문제로 보지 않는다. 답은 한국어로.

[요청]
${squeeze(a.prompt, 30000)}

[결과]
${squeeze(result, 12000)}`;
    const body = { plugin: { id: x.id, root: x.path }, provider: a.provider, prompt, tag: `plugin:${x.id}:review`, ...(a.model ? { model: a.model } : {}), ...(a.images ? { images: a.images } : {}) };   // 그림을 보고 낸 답이면 검토도 같은 그림을 본다
    if (a.provider === 'claude') body.json_schema = REVIEW_SCHEMA; else body.prompt += `\n\n답은 이 JSON 하나로만: ${JSON.stringify(REVIEW_SCHEMA)}`;
    return (await ai(conn, '/v1/jobs', { method: 'POST', body: JSON.stringify(body) })).job.id;
  }

  function patchSettings(p, x, patch){
    const c = readConf(), pc = plugConf(c, p, x.id), keys = new Set(x.manifest.settings.map(s => s.key));
    const toggles = new Set(x.manifest.settings.filter(s => s.type === 'toggle').map(s => s.key));
    for (const [k, v] of Object.entries(patch || {})){
      if (toggles.has(k)){ if (typeof v === 'boolean') pc.settings[k] = v; }   // 켜고 끄는 설정은 참·거짓으로만
      else if (keys.has(k) && typeof v === 'string') pc.settings[k] = v.slice(0, 20000);
    }
    writeConf(c);
  }

  /* ---------- 사람이 누른 것 ---------- */
  async function apply(p, x, st, a, conn){
    const conf = plugConf(readConf(), p, x.id);
    const run = a.run ? st.runs.find(r => r.id === a.run) : null;
    const step = run && a.step ? run.steps.find(s => s.key === a.step) : null;
    const handed = s => !!s && s.status === 'input' && !!s.ask && ASKS.includes(s.ask.type);   // 넘겨받기를 기다리는 단계 — 에이전트 작업이 답을 기다리며 살아 있다
    const cancelJob = async s => { if (s && s.job && (['running', 'waiting'].includes(s.status) || handed(s))) await ai(conn, `/v1/jobs/${s.job}`, { method: 'DELETE' }).catch(() => {}); };
    switch (a.type){
      case 'refresh': { const feed = x.feeds.find(f => f.name === a.feed); if (!feed) throw fail(404, '없는 목록이에요'); await refreshFeed(p, x, conf, feed, st, conn); return; }
      case 'redo_all': {   // 다시 정리 — 사람이 AI 호출 수를 보고 승인했다
        const feed = x.feeds.find(f => f.name === a.feed && f.redo === 'yes');
        if (!feed || !feed.start) throw fail(404, '다시 정리할 목록이 아니에요');
        const f = st.feeds[feed.name]; if (!f || !f.ok) throw fail(409, '목록을 먼저 새로 가져와 주세요');
        if (!redoCheck(st, x, feed, f, true)) throw fail(409, '다시 정리할 것이 없어요');
        return;
      }
      case 'start': {
        const feed = x.feeds.find(f => f.name === a.feed), wname = feed && (a.workflow || feed.start);
        // 되돌리기는 이미 처리돼 목록에서 빠진 항목도 받는다 — 마지막으로 그 항목을 돌린 실행의 항목 그대로(카드는 누르자마자 빠지니 되돌릴 때는 목록에 없을 수 있다)
        const it = feed && (((st.feeds[feed.name] || {}).items || []).find(i => i.id === a.item)
          || (wname === feed.undo ? ([...st.runs].reverse().find(r => r.feed === feed.name && r.item && r.item.id === a.item) || {}).item : null));
        if (!it) throw fail(404, '목록에 없는 항목이에요. 목록을 새로 가져와 주세요');
        // 피드가 선언한 입력값만 덮어쓴다. 경로·프록시 설정 등 항목의 나머지 값은 서버 목록 그대로.
        const values = {}, allowed = new Set(P.startsOf(feed.inputs));
        for (const [key, value] of Object.entries(a.values || {})){
          if (!allowed.has(key) || typeof value !== 'string' || value.length > 1000) throw fail(400, `이 목록에서 바꿀 수 없는 입력이에요: ${key}`);
          if (['port', 'pid'].includes(key) && value && (!/^\d+$/.test(value) || Number(value) < 1 || (key === 'port' && Number(value) > 65535))) throw fail(400, `${key === 'port' ? '포트' : 'PID'} 번호를 확인해 주세요`);
          values[key] = value;
        }
        const selected = { ...it, vars: { ...it.vars, ...values } };
        if (!feed.starts.includes(wname) && wname !== feed.undo) throw fail(400, `이 목록에서 시작할 수 없는 워크플로우예요: ${wname}`);   // 되돌리기(undo)는 버튼이 아니라 알림의 [되돌리기]로 시작한다
        if (a.fork){   // 같은 항목을 다른 갈래로 하나 더 — 갈래가 겹치는지는 그 단계가 끝날 때 본다
          if (!x.workflows.find(w => w.name === wname)?.steps.some(s => s.key === a.fork.step)) throw fail(400, '없는 단계예요');
          newRun(st, x, feed, it, 'button', wname, null, { step: a.fork.step, value: a.fork.value }); return;
        }
        const prev = st.runs.find(r => r.feed === feed.name && r.item.id === it.id && r.workflow === wname && !['done', 'canceled'].includes(r.status) && !(feed.controls === 'project' && r.status === 'stopped'));
        // 항목이 바뀌었으면(새 커밋 등) 사람을 기다리던 이전 실행은 그만두고 새로 — 하는 중인 것은 끝날 때까지 둔다
        if (prev && (prev.item.version == null || prev.item.version === it.version || ['running', 'waiting'].includes(prev.status))) throw fail(409, '이미 진행 중이에요');
        if (prev){ for (const s of prev.steps) await cancelJob(s); Object.assign(prev, { status: 'canceled', note: '항목이 바뀌어서 새로 시작했어요', updated: now() }); slim(prev); }
        newRun(st, x, feed, selected, 'button', wname, a.answer); return;
      }
      case 'answer': case 'confirm': {
        // 짚은 곳의 답 버튼(findings[].choose)은 그 단계가 도는 중에도 누를 수 있다 — 줄 세워 뒀다가 다시 물을 때 차례로(ask.batch면 한 번에) 넘긴다
        if (step && a.type === 'answer' && ['pending', 'running'].includes(step.status) && step.kind === 'script' && chooseValues(step.output).includes(String(a.value ?? ''))){
          const v = String(a.value);
          if (!String(step.answer ?? '').split('\n').includes(v) && !(step.queue || []).includes(v)) step.queue = [...(step.queue || []), v].slice(0, 50);
          return;
        }
        if (!step || step.status !== 'input') throw fail(409, '이미 답했거나 기다리는 단계가 아니에요');
        // 값 묻기의 답 — 적은 글이 값, 빈 글이나 skip: true면 건너뛰기. 값은 이 단계의 given에 모은다(끝나면 출력의 _given으로)
        const asked = handed(step) && step.ask.type === 'value' ? step.ask.name : null, val = asked && a.skip !== true ? String(a.value ?? '').trim().slice(0, 4000) : '';
        if (asked && val){ step.given = { ...step.given, [asked]: val }; if (featureOn(conf, 'remember_answers')) memory.remember(p, asked, val, x.id, firstParty(x)); }
        if (handed(step) && step.ask.parked){   // 멈춰 둔 넘겨받기 — 그 대화를 이어 새 작업을 만든다(탭과 채운 내용은 그대로다)
          const bs = await browserState(p, x.id), d = (x.workflows.find(w => w.name === run.workflow) || { steps: [] }).steps.find(z => z.key === step.key);
          if (!bs.ok) throw fail(409, bs.message);   // 승인이 풀렸다 — 멈춰 둔 채로 두고 알려 준다
          if (!d) throw fail(409, '이 단계가 플러그인에서 사라졌어요');
          try { step.job = await startStep(conn, x, run, step, d, settingsFor(x, conf), p, asked ? RESUME_VALUE(asked, !!val) : RESUME[a.type === 'confirm' || a.value === 'done' ? 'done' : 'fail']); }
          catch (e) {
            if (e.status === 502) throw e;   // AI 서버에 닿지 않는다 — 켜진 뒤 다시 누르면 된다
            Object.assign(step, { status: 'failed', ask: null, session: undefined, error: clip(`AI가 하던 대화를 잇지 못했어요 — ${e.message}`, 500), finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); return;
          }
          Object.assign(step, { status: 'running', ask: null, answered: undefined, error: null });
          Object.assign(run, { status: 'running', updated: now() }); return;
        }
        if (handed(step)){   // 넘겨받은 일을 마쳤다·못 했다 — 같은 작업에 답해 이어 가게 한다(단계를 다시 돌리지 않는다)
          const ok = a.type === 'confirm' || a.value === 'done';
          try { await ai(conn, `/v1/jobs/${step.job}/answer`, { method: 'POST', body: JSON.stringify(asked ? (val ? { request_id: step.ask.request_id, allow: true, value: val } : { request_id: step.ask.request_id, allow: false }) : { request_id: step.ask.request_id, allow: ok, message: ok ? '' : '사용자가 브라우저에서 하지 못했다고 했어요' }) }); }
          catch (e) {
            if (e.status === 404){ Object.assign(step, { status: 'failed', ask: null, error: LOST, finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); return; }
            if (e.status !== 409) throw e;   // 409: 그 사이 작업이 다시 시작됐거나 끝났다 — 다음 차례에 작업 상태대로
          }
          Object.assign(step, { status: 'running', answered: [...(step.answered || []), step.ask.request_id].slice(-20), ask: null });
          Object.assign(run, { status: 'running', updated: now() }); return;
        }
        if (a.type === 'confirm' && step.ask && step.ask.type === 'gate') Object.assign(step, { status: 'pending', gate_ok: true, ask: null });   // 관문: 확인하면 그 단계를 한다
        else if (a.type === 'confirm') Object.assign(step, { status: 'done', finished: now(), ask: null });
        else { const v = String(a.value ?? '').slice(0, 2000), ch = ((step.ask && step.ask.choices) || []).find(c => c.value === v);   // 고른 것이면 사람이 본 이름도 남긴다
          Object.assign(step, { status: 'pending', answer: v, answer_label: ch ? ch.label : null, ask: null }); }
        Object.assign(run, { status: 'running', updated: now() }); return;
      }
      case 'retry': {
        if (!step) throw fail(409, '다시 할 수 있는 단계가 아니에요');
        if (['queued', 'running', 'waiting'].includes(run.status)) throw fail(409, '하는 중에는 다시 할 수 없어요. 그만두거나 끝난 뒤에 해 주세요');
        // 그만뒀거나 멈춘 실행은 어느 단계에서든 다시(처음부터 다시 등)
        if (!['failed', 'input', 'done'].includes(step.status) && !['canceled', 'stopped'].includes(run.status)) throw fail(409, '다시 할 수 있는 단계가 아니에요');
        const i = run.steps.indexOf(step);
        for (const s of run.steps.slice(i)) await cancelJob(s);
        // lenient: 못 채운 값은 빈 값으로 두고 이 단계를 한다(앞 단계 결과가 비었을 때 처음부터 다시 말고 이어 가는 길)
        for (const s of run.steps.slice(i)) Object.assign(s, { status: 'pending', job: null, error: null, ask: null, answered: undefined, given: undefined, retries: undefined, retry_why: undefined, reason: null, until: null, phase: undefined, draft: undefined, reviewed: undefined, revised: undefined, feedback: undefined, unsure: undefined, recalled: undefined, saw: undefined, output: s === step ? s.output : null, finished: null, when_skipped: undefined, lenient: s === step && a.lenient === true ? true : undefined, ...(s === step && a.value ? { answer: String(a.value).slice(0, 2000) } : {}) });
        Object.assign(run, { status: 'queued', note: null, finished: null, again: undefined, again_ai: undefined, gone: undefined, closed_gone: undefined, updated: now() }); return;   // 살린 작업은 빠진 때를 새로 센다
      }
      case 'skip': {
        if (!step || !['failed', 'input'].includes(step.status)) throw fail(409, '건너뛸 수 있는 단계가 아니에요');
        await cancelJob(step);
        Object.assign(step, { status: 'skipped', finished: now(), ask: null });
        Object.assign(run, { status: 'running', updated: now() }); return;
      }
      case 'cancel': {
        if (!run || ['done', 'canceled'].includes(run.status)) throw fail(409, '이미 끝난 실행이에요');
        for (const s of run.steps) await cancelJob(s);
        Object.assign(run, { status: 'canceled', note: '그만뒀어요', updated: now() }); slim(run); return;
      }
      case 'dismiss': { if (!run) throw fail(404, '없는 실행이에요'); st.runs = st.runs.filter(r => r !== run); return; }
      // 확인하고 닫기(피드 dismiss: yes) — 항목 버전째 기억해서, 버전이 바뀌면(새 답변 등) 다시 보인다
      case 'hide': case 'unhide': {
        const feed = x.feeds.find(f => f.name === a.feed);
        if (!feed || feed.dismiss !== 'yes') throw fail(400, '닫을 수 없는 목록이에요');
        const h = ((st.hidden ||= {})[feed.name] ||= {}), key = clip(a.item, 200);
        if (a.type === 'hide') h[key] = a.version == null ? '*' : clip(a.version, 100); else delete h[key];
        return;
      }
      case 'read_notes': {   // ids가 없으면 모두
        const ids = Array.isArray(a.ids) ? new Set(a.ids.map(String)) : null;
        for (const n of st.notes || []) if (!ids || ids.has(n.id)) n.read = true;
        return;
      }
      default: throw fail(400, '모르는 동작이에요');
    }
  }

  /* 넘겨받기를 기다리는 단계 — 그 사이 작업이 사라졌으면(AI 서버 기록이 없어졌다) 멈춘 것으로 두어 다시 하게 하고,
     에이전트가 쉬러 갔으면(done + parked) 멈춰 둔 넘겨받기로 바꿔 며칠이고 내 확인으로 남기고,
     답할 것이 사라졌으면(AI 서버를 다시 켜 작업이 처음부터 다시 돈다·시간이 넘어 끝났다) 기다림을 풀어 다음 차례에 작업 상태대로 한다 */
  async function handoffs(st, conn){
    for (const run of st.runs){
      const step = run.status === 'input' && run.steps.find(s => s.status === 'input' && s.ask && ASKS.includes(s.ask.type) && s.job);
      if (!step) continue;
      let j;
      try { j = (await ai(conn, `/v1/jobs/${step.job}`)).job; }
      catch (e) { if (e.status === 404){ Object.assign(step, { status: 'failed', ask: null, error: LOST, finished: now() }); Object.assign(run, { status: 'stopped', updated: now() }); } continue; }
      if ((j.pending || []).some(q => q.id === step.ask.request_id)) continue;
      if (j.status === 'done' && j.parked){ park(run, step, j); continue; }   // 에이전트가 기다리다 쉬러 갔다 — 내 확인은 그대로(알림은 처음 넘겼을 때 갔다)
      Object.assign(step, { status: 'running', ask: null }); Object.assign(run, { status: 'running', updated: now() });
    }
  }

  /* 다른 기기에서 누른 것 — 컴퓨터마다 따로 쓴 파일을 읽어 아직 안 한 것만 */
  function inboxActions(p, id){
    const dir = stateDir(p), out = [];
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []){
      const m = f.match(new RegExp(`^${id}\\.inbox\\.(.+)\\.json$`));
      if (m) for (const a of readJSON(path.join(dir, f), [])) out.push(a);
    }
    return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }

  /* ---------- 한 차례 ---------- */
  /* ---------- pkm에 들어 있는 플러그인은 알아서 업데이트(자동화 기능 auto_update) ----------
     출처가 이 앱의 plugins/ 폴더(서버 코드와 같은 저장소)이고, 설치본을 손으로 고치지 않았고, 권한(AI·모드·브라우저·비밀값·등록 스크립트)이 늘지 않았고,
     도는 작업이 없을 때만. 전에 승인했으면 다시 승인한다(파일 지문이 바뀌므로). 권한이 늘면 지금처럼 사람이 [살펴보고 업데이트]로 본다 */
  const updAt = new Map(), UPD_EVERY = Number(process.env.PKM_AUTO_UPDATE_MS || 30 * 60000);
  const permsOf = mf => { const pr = (mf && mf.permissions) || {};
    return { ai: new Set(pr.ai || []), mode: ['read', 'auto', 'full'].indexOf(pr.agent_mode || 'read'), browser: !!pr.browser, secrets: new Set((pr.secrets || []).map(z => typeof z === 'string' ? z : z && z.name)), scripts: new Set(pr.scripts || []),
      plain: new Set([...(pr.plain || []), ...(pr.secrets || []).filter(z => z && z.plain).map(z => z.name)]) }; };
  const widened = (a, b) => { const o = permsOf(a), n = permsOf(b);
    return [...n.ai].some(z => !o.ai.has(z)) || n.mode > o.mode || (n.browser && !o.browser) || [...n.secrets].some(z => !o.secrets.has(z)) || [...n.scripts].some(z => !o.scripts.has(z)) || [...n.plain].some(z => !o.plain.has(z)); };   // plain이 늘면 가리던 값이 보이게 된다
  const newer = (a, b) => { const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number); for (let i = 0; i < 3; i++){ if ((y[i] || 0) !== (x[i] || 0)) return (y[i] || 0) > (x[i] || 0); } return false; };
  async function autoUpdate(p, conf){
    if (Date.now() - (updAt.get(p) || 0) < UPD_EVERY) return;
    updAt.set(p, Date.now());
    const dir = path.join(DATA, p), ups = await plugins.updates(dir).catch(() => ({})), mine_ = await plugins.list(dir).catch(() => []);
    let approved = null;
    for (const [id, u] of Object.entries(ups)){
      if (u.kind !== 'bundled' || !newer(u.from, u.to)) continue;   // 이 앱이 더 옛 버전이면(다른 컴퓨터가 새로 설치) 되돌리지 않는다
      const lock = `${p}|${id}`;
      if (busy.has(lock)) continue;
      busy.add(lock);
      try {
      const li = mine_.find(z => z.id === id), pc = plugConf(readConf(), p, id), st = readState(p, id);
      if (!li || !li.ok || (li.changed && li.changed.length) || !featureOn(pc, 'auto_update')) continue;
      if (st.runs.some(r => ['queued', 'running', 'waiting'].includes(r.status))) continue;   // 도는 중에 파일을 바꾸지 않는다 — 다음 차례에
      let r; try { r = await plugins.inspectUpdate(dir, id); } catch { continue; }
      if (!r.ok || !r.manifest){ continue; }
      if (widened(li.manifest, r.manifest)) continue;   // 권한이 늘었다 — 사람이 본다
      try {
        const done = await plugins.install(dir, r.stage);
        if (approved == null) approved = conf.ai ? new Set(((await ai(conf.ai, '/v1/plugins').catch(() => ({ plugins: [] }))).plugins || []).map(z => z.id)) : new Set();
        if (approved.has(id)) await approve(p, id).catch(() => {});
        const st2 = readState(p, id);
        addNote(st2, { kind: 'done', feed: '', item: '', run: '', title: `${done.manifest.name} ${done.previous || ''} → ${done.version}`, text: 'pkm에 들어 있는 플러그인이라 알아서 업데이트했어요', url: '', read: true });   // 할 일이 아닌 소식 — 목록엔 남기고 종 숫자는 올리지 않는다(A3)
        writeState(p, id, st2);
      } catch (e) { console.error(`플러그인 자동 업데이트(${id}): ${e.message}`); }
      } finally { busy.delete(lock); }
    }
  }

  async function tick(only){
    const conf = readConf();
    for (const { name: p } of await listProfiles()){
      if (!profConf(conf, p).on || runnerHost(p) !== HOST || (only && only !== p)) continue;
      await autoUpdate(p, conf).catch(e => console.error(`플러그인 자동 업데이트: ${e.message}`));
      for (const x0 of await installed(p).catch(() => [])){
        const key = `${p}|${x0.id}`;
        if (busy.has(key)) continue;
        busy.add(key);
        try {
          const x = await pluginOf(p, x0.id), pc = plugConf(readConf(), p, x.id), st = readState(p, x.id), again = retry.get(key);
          holding.set(key, st);
          retry.delete(key);
          for (const a of inboxActions(p, x.id)){
            if (st.applied.includes(a.id)) continue;
            st.applied = [...st.applied, a.id].slice(-500);
            try { await apply(p, x, st, a, conf.ai); } catch (e) { st.last_error = clip(`${a.type}: ${e.message}`, 300); }
          }
          for (const feed of x.feeds){
            const f = st.feeds[feed.name];
            const watched = feed.live && Date.now() - (viewed.get(key) || 0) < LIVE_SEEN_MS;
            if (watched && feed.stream && streaming(p, x.id, feed.name)) continue;   // 흘려보내기가 받고 있다
            const interval = watched ? feed.live * 1000 : feed.controls === 'project' ? Math.min(everyOf(pc, feed) * 60000, 30000) : everyOf(pc, feed) * 60000;
            const force = again === 'all' || (again && f && !f.ok);
            if (!force && (!inWindow(feed) || (f && f.at && Date.now() - Date.parse(f.at) < interval))) continue;
            await refreshFeed(p, x, pc, feed, st, conf.ai);
          }
          await handoffs(st, conf.ai);
          const prior = new Map(st.runs.map(r => [r.id, r.status]));
          await advance(p, x, pc, st, conf.ai);
          const changed = st.runs.filter(r => ['done', 'stopped'].includes(r.status) && prior.get(r.id) !== r.status);
          // 실행이 끝나면 상태가 바뀌는 목록은 바로 다시 가져온다 — 프로젝트 목록, 그리고 refresh: after 목록(그 목록에서 시작한 실행일 때)
          if (changed.length) for (const feed of x.feeds.filter(f => f.controls === 'project' || (f.refresh === 'after' && changed.some(r => r.feed === f.name)))) await refreshFeed(p, x, pc, feed, st, conf.ai);
          noteRuns(x, st, p);
          st.auto = !!pc.auto;   // 다른 기기도 돌리는 컴퓨터의 자동 시작 상태를 보게
          writeState(p, x.id, st);
        } catch (e) { console.error(`플러그인 실행기 ${p}/${x0.id}: ${e.message}`); }
        finally { holding.delete(key); busy.delete(key); }
      }
    }
  }
  /* ---------- 흘려보내기 목록(stream: yes) ----------
     화면을 보는 동안 스크립트를 --stream 으로 한 번 띄워 두고(pkm-ai-server 의 stream 작업), 스크립트가 바뀔 때마다 내는 JSON 한 줄을
     STREAM_POLL 마다 받아 바로 목록에 반영한다 — 몇 초마다 스크립트를 새로 띄우지 않는다. 화면을 닫으면(LIVE_SEEN_MS) 끝내고 every 로 돌아간다.
     AI 서버가 stream 을 모르는 옛 버전이면 live 주기로 가져온다 */
  const streams = new Map();   // '프로필|플러그인|목록' → { p, id, feed, job, seen, dead, unsupported }
  const STREAM_POLL = Number(process.env.PKM_STREAM_POLL || 300), STREAM_RETRY_MS = 10000, STREAM_RECHECK_MS = 5 * 60000;
  const streamKey = (p, id, name) => `${p}|${id}|${name}`;
  const streaming = (p, id, name) => { const s = streams.get(streamKey(p, id, name)); return !!s && !s.dead && !s.unsupported; };   // dead·unsupported 면 live 주기로
  let streamBusy = false;
  async function streamTick(){
    if (streamBusy) return;
    streamBusy = true;
    try {
      const conf = readConf(), want = new Map();
      for (const [key, t] of viewed){
        if (Date.now() - t >= LIVE_SEEN_MS || !conf.ai) continue;
        const i = key.lastIndexOf('|'), p = key.slice(0, i), id = key.slice(i + 1);
        if (!mine(p)) continue;
        let x; try { x = await pluginOf(p, id); } catch { continue; }
        for (const feed of x.feeds.filter(f => f.stream)) want.set(streamKey(p, id, feed.name), { p, x, feed });
      }
      for (const [k, s] of streams) if (!want.has(k)){   // 아무도 안 보면 끝낸다
        streams.delete(k);
        if (s.job && !s.dead) ai(conf.ai, `/v1/jobs/${s.job}`, { method: 'DELETE' }).catch(() => {});
      }
      for (const [k, { p, x, feed }] of want){
        let s = streams.get(k);
        if (s && s.unsupported && Date.now() - s.dead < STREAM_RECHECK_MS) continue;   // 옛 AI 서버 — 업데이트됐을 수 있으니 가끔 다시 본다
        if (s && !s.unsupported && s.dead && Date.now() - s.dead < STREAM_RETRY_MS) continue;
        const lock = `${p}|${x.id}`;
        try {
          if (!s || s.dead || s.unsupported){
            const pc = plugConf(conf, p, x.id), args = feedArgs(x, pc, feed);
            const body = { plugin: { id: x.id, root: x.path }, args: [...args.slice(1), '--stream'], tag: `plugin:${x.id}:stream`, plugin_script: args[0], stream: true };
            const job = (await ai(conf.ai, '/v1/jobs', { method: 'POST', body: JSON.stringify(body) })).job;
            s = { p, id: x.id, feed: feed.name, job: job.id, seen: '', dead: job.stream ? 0 : Date.now(), unsupported: !job.stream };
            streams.set(k, s);
            if (s.unsupported){ ai(conf.ai, `/v1/jobs/${job.id}`, { method: 'DELETE' }).catch(() => {}); continue; }
          }
          const j = (await ai(conf.ai, `/v1/jobs/${s.job}`)).job;
          const ended = ['done', 'error', 'canceled'].includes(j.status);
          const fresh = j.last && j.last.out && `${j.last.n}|${j.last.at}` !== s.seen;
          if (!fresh && !ended) continue;
          if (busy.has(lock)) continue;   // 그 플러그인의 다른 차례가 상태를 쓰는 중 — 다음에(0.3초 뒤). 긴 새로고침은 기다리는 동안 잠금을 풀어 둠
          busy.add(lock);
          try {
            const st = holding.get(lock) || readState(p, x.id), pc = plugConf(readConf(), p, x.id);
            if (fresh){ s.seen = `${j.last.n}|${j.last.at}`; let out = null; try { out = JSON.parse(j.last.out); } catch {} await applyFeed(p, x, pc, feed, st, conf.ai, out, null); }
            if (ended){
              s.dead = Date.now();
              if (j.status !== 'canceled') await applyFeed(p, x, pc, feed, st, conf.ai, null, fail(502, j.status === 'error' ? `실시간 연결이 끊겼어요: ${jobError(j)}` : '실시간 연결이 끝났어요'));
            }
          } finally { busy.delete(lock); }
        } catch (e) {
          if (s) s.dead = Date.now(); else streams.set(k, { p, id: x.id, feed: feed.name, job: null, seen: '', dead: Date.now() });
          console.error(`흘려보내기 ${k}: ${e.message}`);
        }
      }
    } finally { streamBusy = false; }
  }
  let timer = null, streamTimer = null;
  function start(){
    if (!timer){ timer = setInterval(() => track(tick()).catch(e => console.error(`플러그인 실행기: ${e.message}`)), TICK); timer.unref(); }
    if (!streamTimer){ streamTimer = setInterval(() => streamTick().catch(e => console.error(`흘려보내기: ${e.message}`)), STREAM_POLL); streamTimer.unref(); }
  }

  /* ---------- API에서 부르는 것 ---------- */
  function here(p){
    const c = readConf(), pc = profConf(c, p);
    const host = runnerHost(p);
    return { host: HOST, on: !!pc.on && host === HOST, runner: host, runner_since: (readJSON(runnerFile(p), {}) || {}).since || null, ai: c.ai ? { url: c.ai.url, at: c.ai.at || null } : null };
  }
  const viewed = new Map();   // '프로필|플러그인' → 그 플러그인 화면이 마지막으로 상태를 읽은 때 (live 목록용, 화면이 ?live=<id>로 알린다)
  async function status(p, live){
    if (live) viewed.set(`${p}|${live}`, Date.now());
    const list = await installed(p).catch(() => []), c = readConf();
    if (borrowSettings(c, p, list).size) writeConf(c);
    const out = {};
    for (const x of list){
      const st = readState(p, x.id), pc = plugConf(c, p, x.id), full = await pluginOf(p, x.id);
      out[x.id] = { state: st, feeds: full.feeds.map(f => ({ ...f, input_values: !!f.inputs, every: everyOf(pc, f), every_default: f.every, ...(f.stream ? { streaming: streaming(p, x.id, f.name) } : {}) })), searches: full.searches.map(s => ({ name: s.name, description: s.description, limit: s.limit })), editors: full.editors, checkins: full.checkins, links: full.links, ranges: full.ranges, tables: full.tables, panels: full.panels.map(({ name, description, home }) => ({ name, description, home: !!home })), chats: (x.chats || []).map(c => ({ scope: c.scope, name: c.name, label: c.label })), workflows: full.workflows.map(w => ({ name: w.name, note: w.note || '', ok: w.ok || '', steps: w.steps.map(s => ({ key: s.key, name: s.name, kind: s.kind, ...(s.kind === 'ask' ? { placeholder: s.body } : {}) })) })),
        local: { settings: settingsFor(x, pc), auto: !!pc.auto, auto_since: pc.auto_since || null, every: pc.every || {}, gates: pc.gates || {}, features: featureState(pc), borrowed: pc.borrowed || {} } };
    }
    return { here: here(p), plugins: out, features: FEATURES.map(({ key, label, hint }) => ({ key, label, hint })) };
  }
  async function setRunner(p, { on, ai: conn }){
    const c = readConf();
    if (conn){
      if (!/^https?:\/\/[\w.:\-[\]]+$/.test(String(conn.url || '')) || !/^[\w.~-]{16,200}$/.test(String(conn.token || ''))) throw fail(400, 'AI 연결 주소나 접속 토큰 형식이 맞지 않아요');
      await ai({ url: conn.url, token: conn.token }, '/v1/plugins');   // 닿는지, 토큰이 맞는지
      c.ai = { ...pickAI(c.ai), url: conn.url, token: conn.token, at: now() };
    }
    if (on != null){
      if (on && !c.ai) throw fail(409, '이 컴퓨터의 AI 연결이 먼저 필요해요');
      const pc = profConf(c, p); pc.on = !!on; pc.since = on ? now() : null;
      fs.mkdirSync(stateDir(p), { recursive: true });
      if (on) fs.writeFileSync(runnerFile(p), JSON.stringify({ host: HOST, since: now() }, null, 1) + '\n');
      else if (runnerHost(p) === HOST) fs.rmSync(runnerFile(p), { force: true });
      onWrite(p);
    }
    writeConf(c); brMemo.clear();
    if (on) setTimeout(() => tick(p).catch(() => {}), 50);
    return here(p);
  }
  async function setLocal(p, id, { settings, auto, every, gates, features }){
    const x = await pluginOf(p, id), c = readConf(), pc = plugConf(c, p, id);
    if (every && typeof every === 'object'){   // { 목록 이름: 분 | null(기본으로) }
      for (const [name, v] of Object.entries(every)){
        if (!x.feeds.some(f => f.name === name)) throw fail(400, `없는 목록이에요: ${name}`);
        if (v == null){ if (pc.every) delete pc.every[name]; continue; }
        const n = Number(v);
        if (!Number.isInteger(n) || n < EVERY_MIN || n > EVERY_MAX) throw fail(400, `가져오는 주기는 ${EVERY_MIN}~${EVERY_MAX}분이에요`);
        (pc.every ||= {})[name] = n;
      }
    }
    if (gates && typeof gates === 'object'){   // { "워크플로우|단계키": true | false }
      for (const [k, v] of Object.entries(gates)){
        const [w, s] = k.split('|'), wf = x.workflows.find(z => z.name === w), st = wf && wf.steps.find(z => z.key === s);
        if (!st) throw fail(400, `없는 단계예요: ${k}`);
        if (st.kind === 'manual') continue;   // 사람이 하는 단계는 원래 내 차례
        if (v) (pc.gates ||= {})[k] = true; else if (pc.gates) delete pc.gates[k];
      }
    }
    if (features && typeof features === 'object'){   // { 기능 키: true | false } — 자동화 기능(server/features.js)
      const known = featureState(null);
      for (const [k, v] of Object.entries(features)){ if (!(k in known)) throw fail(400, `없는 기능이에요: ${k}`); (pc.features ||= {})[k] = v === true; }
    }
    if (settings && typeof settings === 'object'){
      for (const s of x.manifest.settings) if (s.key in settings){
        const v = settings[s.key];
        const nv = s.type === 'toggle' ? v === true : String(v ?? '').slice(0, 20000);
        if (pc.borrowed && pc.borrowed[s.key] && pc.settings[s.key] === nv) continue;   // 빌린 값을 그대로 저장했으면 계속 빌려 쓴다
        if (pc.borrowed) delete pc.borrowed[s.key];
        // 비운 칸·기본값 그대로인 칸은 '넣지 않은 것'으로 둔다 — 폼은 모든 칸을 함께 보내므로, 저장해 두면 다른 플러그인 값을 영영 빌리지 못한다
        if (s.type !== 'toggle' && SHARED.has(s.key) && (nv === '' || nv === String(s.default ?? ''))){ delete pc.settings[s.key]; continue; }
        pc.settings[s.key] = nv;
      }
    }
    const lent = borrowSettings(c, p, await installed(p).catch(() => []));   // 넣은 값을 비어 있는 다른 플러그인도 쓰게(끈 기능이면 빌린 값을 거둔다)
    if (auto != null){ pc.auto = !!auto; pc.auto_since = auto ? (pc.auto_since && pc.auto ? pc.auto_since : now()) : null; }
    writeConf(c);
    if (auto != null && mine(p)){ const st = readState(p, id); st.auto = !!auto; writeState(p, id, st); }
    if (settings && typeof settings === 'object') kick(p, id, 'all');   // 주소·토픽이 바뀌면 목록도 새로
    for (const y of lent) if (y !== id) kick(p, y, 'all');
    return { settings: settingsFor(x, pc), auto: !!pc.auto, auto_since: pc.auto_since, every: pc.every || {}, gates: pc.gates || {}, features: featureState(pc), borrowed: pc.borrowed || {} };
  }
  // 누른 뒤 3초 안에 안 끝난 스크립트 단계 — 다음 차례(10초)를 기다리지 않고 0.4초마다 잠깐씩 잠가 확인(최대 1분). 잠금을 쥐고 기다리지 않아 실시간 목록을 막지 않음
  const following = new Set();
  async function followUp(p, id){
    const key = `${p}|${id}`;
    if (following.has(key)) return;
    following.add(key);
    try {
      for (const until = Date.now() + 60000; Date.now() < until;){
        await new Promise(res => setTimeout(res, 400));
        if (busy.has(key)) continue;
        busy.add(key);
        let more = false;
        try {
          const c = readConf(), x = await pluginOf(p, id), pc = plugConf(c, p, id), st = holding.get(key) || readState(p, id);
          const prior = new Map(st.runs.map(r => [r.id, r.status]));
          await advance(p, x, pc, st, c.ai).catch(() => {});
          noteRuns(x, st, p);
          writeState(p, id, st);
          const ended = st.runs.filter(r => ['done', 'stopped'].includes(r.status) && prior.get(r.id) !== r.status);
          if (ended.length){
            for (const feed of x.feeds.filter(f => f.controls === 'project' || (f.refresh === 'after' && ended.some(r => r.feed === f.name)))) await refreshFeed(p, x, pc, feed, st, c.ai);
            writeState(p, id, st);
          }
          more = st.runs.some(r => ['running', 'queued'].includes(r.status) && (r.steps.find(s => s.status === 'running') || {}).kind === 'script');
        } catch (e) { console.error(`플러그인 바로 확인 ${key}: ${e.message}`); }
        finally { busy.delete(key); }
        if (!more) break;
      }
    } finally { following.delete(key); }
  }

  // 누른 것 — 켠 컴퓨터면 바로, 아니면 이 컴퓨터 이름의 받은편지함에 남겨 동기화로 보낸다
  async function act(p, id, a){
    const x = await pluginOf(p, id), action = { ...a, id: 'a' + crypto.randomBytes(6).toString('hex'), at: now(), from: HOST };
    const c = readConf();
    if (mine(p)){
      const key = `${p}|${id}`;
      for (let i = 0; busy.has(key) && i < 100; i++) await new Promise(r => setTimeout(r, 100));
      busy.add(key);
      try {
        const st = holding.get(key) || readState(p, id);
        const prior = new Map(st.runs.map(r => [r.id, r.status]));
        await apply(p, x, st, action, c.ai);
        if (a.type !== 'refresh' && a.type !== 'read_notes'){
          // 스크립트 단계는 금방 끝난다 — 다음 차례(10초)를 기다리지 않고 잠깐씩 이어서 본다(사람이 누른 직후 바로 다음 물음·결과가 보이게)
          for (let i = 0; i < 6; i++){
            await advance(p, x, plugConf(c, p, id), st, c.ai).catch(() => {});
            const r = st.runs.find(r => ['running', 'queued'].includes(r.status)), s = r && r.steps.find(s => s.status === 'running');
            if (!r || (s && s.kind !== 'script')) break;
            await new Promise(res => setTimeout(res, 500));
          }
          noteRuns(x, st, p);
          const ended = st.runs.filter(r => ['done', 'stopped'].includes(r.status) && prior.get(r.id) !== r.status);
          if (ended.length){
            writeState(p, id, st);   // '끝남'을 먼저 보이게 — 목록 새로고침은 그 뒤에
            for (const feed of x.feeds.filter(f => f.controls === 'project' || (f.refresh === 'after' && ended.some(r => r.feed === f.name)))) await refreshFeed(p, x, plugConf(c, p, id), feed, st, c.ai);
          }
          if (st.runs.some(r => ['running', 'queued'].includes(r.status) && (r.steps.find(s => s.status === 'running') || {}).kind === 'script')) followUp(p, id);
        }
        writeState(p, id, st);
        return { applied: true, state: st };
      } finally { busy.delete(key); }
    }
    const f = path.join(stateDir(p), `${id}.inbox.${hostSlug(HOST)}.json`);
    fs.mkdirSync(stateDir(p), { recursive: true });
    const list = readJSON(f, []).filter(z => Date.now() - Date.parse(z.at) < 7 * 86400000);
    fs.writeFileSync(f, JSON.stringify([...list, action], null, 1) + '\n');
    onWrite(p);
    return { applied: false, queued: action.id };
  }
  /* 검색 — 찾기 화면에서 누를 때. 이 컴퓨터의 pkm-ai-server로 한 번 돌리고 60초까지 기다린다(돌리는 컴퓨터가 아니어도 된다) */
  async function search(p, id, name, q){
    const x = await pluginOf(p, id), s = x.searches.find(s => s.name === name);
    if (!s) throw fail(404, '그런 검색이 없어요');
    q = String(q || '').trim().slice(0, 300); if (!q) throw fail(400, '찾을 말을 적어 주세요');
    const conn = readConf().ai, settings = settingsFor(x, plugConf(readConf(), p, id)), missing = [];
    const args = tokens(s.run).map(a => fill(a, { item: { id: '', title: '', vars: { q } }, steps: [] }, settings, missing));
    if (missing.length) throw fail(400, `플러그인 설정이 비어 있어요: ${missing.join(' ')}`);
    let job = await scriptJob(conn, x, args[0], args.slice(1));
    const until = Date.now() + 60000;
    while (!['done', 'error', 'canceled'].includes(job.status) && Date.now() < until){
      await new Promise(r => setTimeout(r, 700));
      job = (await ai(conn, `/v1/jobs/${job.id}`)).job;
    }
    if (job.status !== 'done'){
      if (!['error', 'canceled'].includes(job.status)) await ai(conn, `/v1/jobs/${job.id}`, { method: 'DELETE' }).catch(() => {});
      throw fail(502, job.status === 'error' ? jobError(job) : job.status === 'waiting' ? '이 컴퓨터에서 플러그인을 승인해야 찾을 수 있어요' : '60초 안에 끝나지 않았어요');
    }
    const out = parseOut(job.result.stdout);
    if (out && out.error) throw fail(502, clip(out.error, 500));
    if (!out || !Array.isArray(out.items)) throw fail(502, '검색 결과에 items 목록이 없어요');
    return { items: out.items.map(normItem).filter(Boolean).slice(0, s.limit), note: out.note ? clip(out.note, 200) : null };
  }

  /* 승인·비밀값 — 이 컴퓨터의 pkm-ai-server로 보낸다 */
  async function approve(p, id){
    const x = await pluginOf(p, id), conn = readConf().ai;
    const files = Object.fromEntries(x.scripts.map(s => [s.path, s.sha256]));
    const r = (await ai(conn, '/v1/plugins', { method: 'POST', body: JSON.stringify({ id: x.id, root: x.path, version: x.manifest.version, permissions: x.manifest.permissions, files }) })).plugin;
    kick(p, id, 'failed');   // 승인 전에 실패한 목록을 바로 다시 가져온다
    brMemo.delete(`${p}|${id}`);
    return r;
  }
  async function machine(p, id){
    const x = await pluginOf(p, id), conn = readConf().ai;
    if (!conn) return { connected: false, approved: false, secrets: [] };
    try {
      const [ap, sec] = await Promise.all([ai(conn, '/v1/plugins'), ai(conn, '/v1/secrets').catch(() => ({ secrets: [] }))]);
      const mine = ap.plugins.find(a => a.id === x.id && a.root === x.path);
      const same = !!mine && x.scripts.every(s => mine.files[s.path] === s.sha256) && x.manifest.permissions.secrets.every(n => (mine.permissions.secrets || []).includes(n)) && (x.manifest.permissions.plain || []).every(n => (mine.permissions.plain || []).includes(n))
        && (!x.manifest.permissions.browser || mine.permissions.browser === true);   // 브라우저를 새로 쓰게 됐으면 다시 승인
      return { connected: true, approved: same, approved_before: !!mine && !same, browser_new: !!mine && x.manifest.permissions.browser && mine.permissions.browser !== true, secrets: x.manifest.secrets.map(s => ({ ...s, set_at: (sec.secrets.find(z => z.name === s.name) || {}).set_at || null })) };
    } catch (e) { return { connected: false, error: e.message, approved: false, secrets: [] }; }
  }
  async function setSecret(p, id, name, value){
    const x = await pluginOf(p, id);
    if (!x.manifest.permissions.secrets.includes(name)) throw fail(400, '이 플러그인이 쓰지 않는 비밀값이에요');
    const conn = readConf().ai;
    if (value == null) return ai(conn, `/v1/secrets?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
    const r = await ai(conn, '/v1/secrets', { method: 'POST', body: JSON.stringify({ name, value }) });
    kick(p, id, 'failed');
    return r;
  }

  // 알림 모아 보기 — 프로필의 모든 플러그인 상태 파일에서 최근 것부터. 어느 컴퓨터에서든 읽는다(상태 파일은 동기화된다)
  async function notes(p){
    const out = [];
    for (const x of await installed(p).catch(() => [])){
      const st = readJSON(statePath(p, x.id), null);
      for (const n of (st && st.notes) || []) out.push({ ...n, plugin: x.id, plugin_name: x.manifest.name });
    }
    out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const list = out.slice(0, 50);
    return { notes: list, unread: list.filter(n => !n.read).length };
  }
  // 읽음 — 플러그인마다 act(read_notes)로. 돌리는 컴퓨터가 아니면 받은편지함으로 간다
  async function readNotes(p, ids){
    const all = (await notes(p)).notes, pick = Array.isArray(ids) ? all.filter(n => ids.includes(n.id)) : all.filter(n => !n.read);
    const by = {};
    for (const n of pick) (by[n.plugin] ||= []).push(n.id);
    for (const [id, list] of Object.entries(by)) await act(p, id, { type: 'read_notes', ids: list });
    return notes(p);
  }
  /* ---------- 브라우저 — 플러그인의 탭을 사람이 보고 누르고 적는다(작업 화면의 브라우저 보기·미리 로그인). 적은 글은 AI에게 가지 않는다 ---------- */
  // 쓸 수 있나 — 플러그인 선언 · 이 컴퓨터가 돌리는지 · pkm-ai-server 지원 · 이 컴퓨터의 승인(채팅의 browserState와 같은 판단). 화면이 1초에도 여러 번 물어 10초 기억한다
  const brMemo = new Map();
  async function browserState(p, id){
    const k = `${p}|${id}`, hit = brMemo.get(k);
    if (hit && Date.now() - hit.at < 10000) return hit.v;
    const x = await pluginOf(p, id), host = runnerHost(p), conn = readConf().ai;
    let v = { ok: true };
    if (!x.manifest.permissions.browser) v = { ok: false, reason: 'off', message: '이 플러그인은 브라우저를 쓰지 않아요' };
    else if (host && host !== HOST && (x.feeds.length || x.workflows.length)) v = { ok: false, reason: 'elsewhere', message: `브라우저는 돌리는 컴퓨터(${host})에 있어요. 그 컴퓨터에서 pkm을 열어 주세요` };
    else if (!conn) v = { ok: false, reason: 'none', message: '이 컴퓨터의 AI 연결이 없어요. 준비와 설정에서 먼저 연결해 주세요' };
    else try {
      const claude = ((await ai(conn, '/v1/providers')).providers || []).find(z => z.id === 'claude');
      if (!claude || !claude.agent || !claude.agent.browser) v = { ok: false, reason: 'old', message: 'pkm-ai-server가 브라우저를 모르는 옛 버전이거나 브라우저를 꺼 두었어요. 업데이트한 뒤 다시 켜 주세요' };
      else {
        const ap = ((await ai(conn, '/v1/plugins')).plugins || []).find(a => a.id === x.id && a.root === x.path);
        if (!ap || !ap.permissions || ap.permissions.browser !== true) v = { ok: false, reason: 'approve', message: `브라우저를 쓰려면 플러그인 › ${x.manifest.name} › 준비와 설정에서 다시 승인해 주세요` };
      }
    } catch (e) { return { ok: false, reason: 'local', message: e.message }; }   // 못 읽은 것은 기억하지 않는다
    brMemo.set(k, { at: Date.now(), v });
    return v;
  }
  // tab은 이 플러그인의 탭 키만(다른 플러그인·채팅 방의 탭을 건드리지 못하게 앞부분을 본다). tab 없이 물으면 상태와 로그인 탭 키만 돌려준다
  async function browser(p, id, act, tab, b = {}){
    const st = await browserState(p, id), login = tabKey(p, id, 'login');
    if (act === 'info' && !tab) return { ok: st.ok, reason: st.reason, message: st.message || '', login };
    if (!TAB_RE.test(String(tab || '')) || !String(tab).startsWith(`${tabSeg(p)}|${id}|`)) throw fail(400, '이 플러그인의 브라우저 탭이 아니에요');
    if (!st.ok){ if (act === 'info') return { ok: false, reason: st.reason, message: st.message, login, info: null }; throw fail(409, st.message); }
    const conn = readConf().ai, base = `/v1/browser/tabs/${encodeURIComponent(tab)}`, long = { signal: AbortSignal.timeout(45000) };
    if (act === 'info') return { ok: true, login, info: await ai(conn, base) };
    if (act === 'open') return ai(conn, `${base}/open`, { method: 'POST', body: JSON.stringify(b.url ? { url: String(b.url).slice(0, 2000) } : {}), ...long });
    if (act === 'input'){ const { tab: _t, ...input } = b; return ai(conn, `${base}/input`, { method: 'POST', body: JSON.stringify(input), ...long }); }
    if (act === 'frame') return Buffer.from(await (await ai(conn, `${base}/frame?q=${Math.min(80, Math.max(30, +b.q || 55))}`, { raw: true })).arrayBuffer());
    throw fail(404, '없는 주소예요');
  }

  /* ---------- 실시간 패널 (docs/PLUGIN.md › 실시간 패널) ----------
     보는 사람이 있는 동안만 run 스크립트를 흘려보내기로 띄우고 0.15초마다 새 줄을 보는 사람에게 바로 넘긴다(상태 파일·목록을 거치지 않음).
     명령은 cmd 스크립트에 패널이 준 인자를 붙여 한 번 돌리고 결과(JSON)를 돌려준다 */
  const panels = new Map();   // 프로필|플러그인|이름 → { subs, job, seen, last, timer, retryAt }
  async function panelOf(p, id, name){
    const x = await pluginOf(p, id), g = x.panels.find(g => g.name === name);
    if (!g) throw fail(404, '그런 실시간 패널이 없어요');
    return { x, g };
  }
  const panelArgs = (x, conf, run) => {
    const missing = [], args = tokens(run).map(a => fill(a, { item: { id: '', title: '', vars: {} }, steps: [] }, settingsFor(x, conf), missing));
    if (missing.length) throw fail(400, `설정이 비어 있어요: ${missing.join(' ')}`);
    return args;
  };
  async function panelHtml(p, id, name){
    const { x, g } = await panelOf(p, id, name);
    return { name: g.name, description: g.description || '', live: !!g.run, cmd: !!g.cmd, html: await fs.promises.readFile(path.join(x.path, g.html), 'utf8') };
  }
  async function panelPoll(s){
    if (s.busy) return;
    s.busy = true;
    const tell = m => { s.last = m.type === 'live' ? m : s.last; for (const f of s.subs) try { f(m); } catch {} };
    try {
      const conf = readConf();
      if (!s.job){
        if (Date.now() < s.retryAt) return;
        s.retryAt = Date.now() + 3000;
        const { x, g } = await panelOf(s.p, s.id, s.name), args = panelArgs(x, plugConf(conf, s.p, s.id), g.run);
        const job = (await ai(conf.ai, '/v1/jobs', { method: 'POST', body: JSON.stringify({ plugin: { id: x.id, root: x.path }, args: [...args.slice(1), '--stream'], tag: `plugin:${x.id}:panel`, plugin_script: args[0], stream: true }) })).job;
        if (!job.stream){ ai(conf.ai, `/v1/jobs/${job.id}`, { method: 'DELETE' }).catch(() => {}); s.retryAt = Date.now() + 60000; return tell({ type: 'error', error: '이 컴퓨터의 pkm-ai-server가 흘려보내기를 모르는 옛 버전이에요' }); }
        s.job = job.id; s.seen = '';
      }
      const j = (await ai(conf.ai, `/v1/jobs/${s.job}`)).job;
      if (j.last && j.last.out && `${j.last.n}|${j.last.at}` !== s.seen){ s.seen = `${j.last.n}|${j.last.at}`; tell({ type: 'live', data: j.last.out }); }
      if (['done', 'error', 'canceled'].includes(j.status)){ s.job = null; s.retryAt = Date.now() + 1500; tell({ type: 'error', error: j.status === 'error' ? jobError(j) : '실시간 연결이 끊겨 다시 잇는 중이에요' }); }
    } catch (e) { s.job = null; tell({ type: 'error', error: e.message }); }
    finally { s.busy = false; }
  }
  // 보는 사람(send) 하나를 붙인다. 돌려주는 함수를 부르면 뗀다 — 마지막 사람이 떠나면 흘려보내기를 끝낸다
  async function panelLive(p, id, name, send){
    const { g } = await panelOf(p, id, name);
    if (!g.run) throw fail(400, '이 패널에는 run이 없어요');
    const key = `${p}|${id}|${name}`;
    let s = panels.get(key);
    if (!s){ s = { p, id, name, subs: new Set(), job: null, seen: '', last: null, timer: null, retryAt: 0 }; panels.set(key, s); }
    s.subs.add(send);
    if (s.last) send(s.last);
    if (!s.timer){ s.timer = setInterval(() => panelPoll(s), 150); s.timer.unref?.(); panelPoll(s); }
    return () => {
      s.subs.delete(send);
      if (s.subs.size) return;
      clearInterval(s.timer); panels.delete(key);
      const c = readConf(); if (s.job && c.ai) ai(c.ai, `/v1/jobs/${s.job}`, { method: 'DELETE' }).catch(() => {});
    };
  }
  async function panelCmd(p, id, name, args){
    if (!Array.isArray(args) || args.length > 20 || args.some(a => typeof a !== 'string' || a.length > 4000)) throw fail(400, '명령 인자는 글자 20개까지예요');
    const { x, g } = await panelOf(p, id, name);
    if (!g.cmd) throw fail(400, '이 패널에는 cmd가 없어요');
    const conf = readConf(), base = panelArgs(x, plugConf(conf, p, id), g.cmd);
    let job = await scriptJob(conf.ai, x, base[0], [...base.slice(1), ...args], null, { quick: true });   // 화면에서 누른 짧은 명령 — 목록 새로고침 뒤에 줄 서지 않게(옛 AI 서버는 이 칸을 무시)
    for (const t0 = Date.now(); !['done', 'error', 'canceled'].includes(job.status);){
      if (Date.now() - t0 > 30000) throw fail(504, '명령이 30초 안에 끝나지 않았어요');
      await new Promise(r => setTimeout(r, 30));
      job = (await ai(conf.ai, `/v1/jobs/${job.id}`)).job;
    }
    if (job.status !== 'done') return { ok: false, error: jobError(job) };
    const out = parseOut(job.result.stdout);
    return { ok: !(out && out.ok === false), out };
  }

  return { tick, start, status, setRunner, setLocal, act, approve, machine, setSecret, here, search, notes, readNotes, browser, streamTick, panelHtml, panelLive, panelCmd };
}
