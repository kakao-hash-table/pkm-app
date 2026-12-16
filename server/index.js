// PKM 로컬 서버 — 화면(web/)을 내보내고, 데이터 폴더(PKM_DATA, 기본 ./data)의 <프로필>/ 마크다운을 읽고 쓴다. 의존성 없음.
//   PKM_DATA=../my-notes PORT=5270 HOST=127.0.0.1 node server/index.js
// 데이터는 앱 저장소 밖(별도 저장소)에 두는 것을 권한다 — 앱을 공유·업데이트해도 노트가 섞이지 않는다.
// 서버를 켤 때 templates/ 를 각 프로필의 _템플릿/ 에 맞춘다(같은 이름만 덮어쓰고, 프로필이 만든 기록 종류 템플릿은 그대로).
// 저장 위치가 github 인 프로필(_설정.md 의 storage)은 저장 뒤 자동으로 git 커밋·푸시하고, 2분마다 받아 온다.
// GET  /api/profiles                     프로필 목록
// POST /api/profiles {name}              새 프로필(폴더 뼈대 + 템플릿)
// GET  /api/profile/:p                   { files: {경로: 마크다운}, version }
// GET  /api/profile/:p/version           { version } — 바깥(Obsidian·git)에서 바뀌었는지 보려고 자주 부른다
// POST /api/profile/:p/save {writes, deletes}   쓰고 지운다(지운 파일은 .trash/ 로)
// GET  /api/profile/:p/sync              git 동기화 상태
// POST /api/profile/:p/sync              지금 동기화
// POST /api/plugins/inspect {git, ref} | {local}   플러그인 가져와서 검사만(설치 안 함) → { stage, ok, errors, manifest, scripts… }
// GET  /api/plugins/bundled              앱에 들어 있는 플러그인(plugins/*)
// GET  /api/profile/:p/plugins            설치된 플러그인
// POST /api/profile/:p/plugins {stage}    검사한 플러그인을 이 프로필에 설치(같은 id면 바꾸기) — GET 목록에는 updates(출처에 새 버전이 있는 것)도
// POST /api/profile/:p/plugins/:id/update  설치 기록의 출처에서 다시 가져와 검사만 → { stage, …, update:{from, to, changes} }
// DELETE /api/profile/:p/plugins/:id      휴지통으로
// GET  /api/profile/:p/plugins/state      피드·실행 기록과 이 컴퓨터의 실행기 상태(server/runner.js)
// GET  /api/profile/:p/notifications      알림(notify: yes 목록의 새 항목·내 차례·멈춤·끝남)   POST …/notifications/read {ids?}  읽음(없으면 모두)
// POST /api/profile/:p/runner {on, ai}     이 컴퓨터에서 돌리기 켜기·끄기, AI 연결 넣기
// GET  /api/profile/:p/plugins/:id/machine 이 컴퓨터의 승인·비밀값 상태     POST …/approve  승인     POST …/secret {name, value|null}
// POST /api/profile/:p/plugins/:id/local {settings, auto, every, gates, features}   이 컴퓨터의 설정값     POST …/act {type, …}  새로 가져오기·시작·답하기·다시 하기·건너뛰기·그만두기
// GET  /api/profile/:p/plugins/:id/scripts  가져오는 스크립트 내용(승인 전에 보여 준다)
// GET  /api/profile/:p/plugins/:id/file?name=  플러그인이 만든 파일(<프로필>/_플러그인/.data/<id>/files/ — 프로필 데이터와 함께 동기화. 없으면 예전 자리 ~/.pkm-app/plugin-files/<프로필>/<id>/) · &download=1이면 내려받기
// POST /api/profile/:p/plugins/:id/search {name, q}   플러그인 검색 한 번(이 컴퓨터의 pkm-ai-server, 60초까지) → { items, note }
// GET  /api/profile/:p/plugins/:id/browser?tab=  플러그인의 브라우저 탭(tab을 비우면 쓸 수 있는지와 로그인 탭 키만) · GET …/browser/frame?tab=  지금 화면(JPEG)
// POST …/plugins/:id/browser/open?tab= {url?} · POST …/browser/input?tab= {type, …}  누르기·적기(server/runner.js browser — tab은 그 플러그인의 탭만)
// GET  /api/profile/:p/memory            기억해 둔 내 정보 { items:[{ key, name, masked, at, from, used }] } · DELETE …/memory/:key 하나, …/memory 모두
// GET  /api/ai/choice                    pkm 화면에서 고른 AI·모델·생각하는 정도 { provider, model, effort } · POST 저장(플러그인 AI 단계가 따른다)
// GET  /api/ai/local                     같은 컴퓨터에 켠 pkm-ai-server를 찾았는지 { found, ok, url, connected } · POST  연결 코드 없이 그곳에 연결(server/runner.js)
// GET  /api/profile/:p/gcal              구글 캘린더 연결 상태
// GET  /api/profile/:p/gcal/connect      구글 로그인으로 보낸다(302) — 돌아오는 곳은 /api/gcal/callback
// POST /api/profile/:p/gcal/sync         지금 맞추기 · POST …/gcal/disconnect 연결 끊기
// POST /api/gcal/client {client_id, client_secret}   내 구글 OAuth 클라이언트 등록(토큰과 함께 ~/.pkm-app/gcal.json, 데이터 폴더 밖)
// GET  /api/profile/:p/jobs               AI 예약 작업의 마지막 실행(이 컴퓨터) · POST …/jobs/:id/run  지금 돌리기(server/jobs.js)
// GET  /api/profile/:p/chats              AI 챗봇 상태(로컬 AI 연결인지)와 방 목록 · GET …/chats/:room  방 하나(말·진행·확인 요청)
// POST /api/profile/:p/chats {card? | project? | plugin?, cwd?} 데이터 방, 카드 방, 프로젝트 방 열기(없으면 만든다) · DELETE …/chats/:room  카드 세션 지우기
// POST …/chats/:room/send {id, text, provider, model?, effort?}  말 보내기 · …/cancel  그만두기 · …/reset  새 대화 · …/answer {request_id, allow}  확인 요청에 답하기(server/chats.js)
// POST …/chats/:room/memo {text}  방 메모 적기(빈 글이면 지운다) · …/read  끝난 답을 읽었다고 적기(카드의 '새 답'을 지운다)
// POST …/chats/:room/cwd {cwd|null}  카드 세션의 작업 폴더 고르기·비우기 · GET …/chats/_dirs?path=  폴더 고르기 화면의 하위 폴더 목록
// GET  …/chats/:room/browser  이 방의 브라우저 탭 · GET …/browser/frame  지금 화면(JPEG) · POST …/browser/open {url?} · POST …/browser/input {type, …}  누르기·적기
// GET  /api/profile/:p/push?endpoint=   휴대폰 알림 서명 키와 이 기기의 구독 · POST …/push {subscription, kinds}  켜기·종류 바꾸기
// POST …/push/off {endpoint}  끄기 · …/push/test {endpoint}  테스트 알림 · …/push/seen {dev, visible}  이 기기로 앱을 보는 중(그동안은 안 보낸다)(server/push.js)
// PKM_AI_CONNECT='https://ai.example.com'   AI 연결 서버 주소를 CSP connect-src에 더한다(기본: 127.0.0.1·localhost·*.ts.net)
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as plugins from './plugins.js';
import * as textbook from './textbook.js';
import * as memory from './memory.js';
import { createRunner, askTitle, readConf, localAI, connectLocalAI, aiChoice, setAIChoice, appUpdateOn, setAppUpdate } from './runner.js';
import { supervise, supervisable, watchParent, createSelfUpdate } from './selfupdate.js';
import { busy as working } from './inflight.js';
import { createJobs } from './jobs.js';
import { createChats } from './chats.js';
import { createPush } from './push.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.PKM_DATA ? path.resolve(process.env.PKM_DATA) : path.join(ROOT, 'data');
const TEMPLATES = process.env.PKM_TEMPLATES ? path.resolve(process.env.PKM_TEMPLATES) : path.join(ROOT, 'templates');
const WEB = path.join(ROOT, 'web');
const PORT = Number(process.env.PORT || 5270);
const HOST = process.env.HOST || '127.0.0.1';
const MD = createRequire(import.meta.url)('../web/js/pkm-md.js');
const run = promisify(execFile);
const MAIN = process.argv[1] === fileURLToPath(import.meta.url);
if (MAIN && supervisable()) await supervise(fileURLToPath(import.meta.url), { root:ROOT });   // 감독은 서버를 켜고 기다리기만 한다
const { createGcal } = await import('./gcal.js');

/* ---------- 안전한 경로 ---------- */
const validProfile = n => typeof n === 'string' && n.length > 0 && n.length <= 60 && !/[\\/:]/.test(n) && !n.startsWith('_') && !n.startsWith('.') && n !== '..';
function inProfile(profile, rel){
  if (typeof rel !== 'string' || !rel.endsWith('.md') || rel.startsWith('/') || rel.split('/').some(s => s === '..' || s === '' || s.startsWith('.git'))) return null;
  const dir = path.join(DATA, profile), abs = path.resolve(dir, rel);
  return abs.startsWith(dir + path.sep) ? abs : null;
}

/* ---------- 프로필 읽기·쓰기 ---------- */
async function listProfiles(){
  const ents = await fs.readdir(DATA, { withFileTypes:true }).catch(() => []);
  const out = [];
  for (const e of ents) if (e.isDirectory() && validProfile(e.name)) out.push({ name:e.name, storage:(await settingsOf(e.name)).storage || 'device' });
  return out;
}
async function walk(dir, base = ''){
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes:true }).catch(() => [])){
    if (e.name.startsWith('.')) continue;            // .trash · .obsidian · .gitkeep 은 건너뛴다
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await walk(path.join(dir, e.name), rel));
    else if (e.name.endsWith('.md')) out.push(rel);
  }
  return out;
}
async function readProfile(p){
  const dir = path.join(DATA, p), files = {};
  for (const rel of await walk(dir)) files[rel] = await fs.readFile(path.join(dir, rel), 'utf8');
  return { files, version:await versionOf(p) };
}
async function versionOf(p){
  const dir = path.join(DATA, p); let acc = '';
  for (const rel of (await walk(dir)).sort()){ const st = await fs.stat(path.join(dir, rel)).catch(() => null); if (st) acc += `${rel}:${st.size}:${Math.floor(st.mtimeMs)}|`; }
  let h = 0; for (let i = 0; i < acc.length; i++) h = (h * 31 + acc.charCodeAt(i)) | 0;
  return `${acc.length}-${(h >>> 0).toString(36)}`;
}
async function settingsOf(p){
  try { return MD.parseDoc(await fs.readFile(path.join(DATA, p, MD.SETTINGS), 'utf8')).fm || {}; } catch { return {}; }
}
// 읽기전용 노트(교과서 폴더 · 프런트매터 readonly: true)는 앱이 쓰거나 지우지 않는다 — 하나라도 있으면 아무것도 쓰기 전에 거절
async function readonlyIn(p, rels){
  const F = (await settingsOf(p)).folders || {}, tb = F.textbook || MD.DEFAULT_FOLDERS.textbook, cards = F.cards || MD.DEFAULT_FOLDERS.cards;
  for (const rel of rels){
    if (rel.startsWith(tb + '/') || rel.startsWith(cards + '/')) return rel;
    const abs = inProfile(p, rel); if (!abs || !fss.existsSync(abs)) continue;
    const head = (await fs.readFile(abs, 'utf8')).slice(0, 2000).match(/^---\n([\s\S]*?)\n---/);
    if (head && /^readonly:\s*true\s*(#.*)?$/m.test(head[1])) return rel;
  }
  return null;
}
async function save(p, { writes = {}, deletes = [] }, { fromGcal = false } = {}){
  const dir = path.join(DATA, p);
  const ro = await readonlyIn(p, [...Object.keys(writes), ...deletes]);
  if (ro) throw Object.assign(new Error(`읽기전용 노트라 앱에서 고칠 수 없어요: ${ro}`), { status:403 });
  for (const [rel, text] of Object.entries(writes)){
    const abs = inProfile(p, rel); if (!abs) throw Object.assign(new Error(`쓸 수 없는 경로: ${rel}`), { status:400 });
    await fs.mkdir(path.dirname(abs), { recursive:true });
    const tmp = `${abs}.${process.pid}.tmp`;
    await fs.writeFile(tmp, String(text)); await fs.rename(tmp, abs);   // 반쯤 쓴 파일이 남지 않게
  }
  for (const rel of deletes){
    const abs = inProfile(p, rel); if (!abs || !fss.existsSync(abs)) continue;
    let to = path.join(dir, '.trash', rel);
    if (fss.existsSync(to)) to = to.replace(/\.md$/, ` ${Date.now()}.md`);
    await fs.mkdir(path.dirname(to), { recursive:true }); await fs.rename(abs, to);
  }
  if ((await settingsOf(p)).storage === 'github') scheduleSync(p);
  if (!fromGcal) touchesAppointments(p, [...Object.keys(writes), ...deletes]).then(yes => yes && gcal.schedule(p)).catch(() => {});
  return { version:await versionOf(p) };
}
async function createProfile(name){
  if (!validProfile(name)) throw Object.assign(new Error('프로필 이름으로 쓸 수 없어요'), { status:400 });
  const dir = path.join(DATA, name);
  if (fss.existsSync(dir)) throw Object.assign(new Error('이미 있는 프로필이에요'), { status:409 });
  const folders = Object.values(MD.DEFAULT_FOLDERS).filter(f => f !== '_템플릿').concat(['01_지식/참조노트/책', '01_지식/참조노트/아티클', '01_지식/참조노트/영상', '02_시간/회의록']);
  for (const f of folders){ await fs.mkdir(path.join(dir, f), { recursive:true }); await fs.writeFile(path.join(dir, f, '.gitkeep'), ''); }
  await fs.mkdir(path.join(dir, '_템플릿'), { recursive:true });
  await syncTemplates(name);
  const db = MD.emptyDb(); db.kinds = [{ id:'meeting', name:'회의록', fields:[['agenda', '안건'], ['talk', '논의'], ['decisions', '결정']], people:true, todos:true }];
  const settings = MD.serialize({ db, settings:{ storage:'device', onboarded:false } })[MD.SETTINGS];
  await fs.writeFile(path.join(dir, MD.SETTINGS), settings);
  return { name };
}

/* ---------- 템플릿: 앱이 원본, 프로필의 _템플릿/ 은 복사본 ---------- */
async function syncTemplates(p){
  const to = path.join(DATA, p, '_템플릿'); let changed = 0;
  await fs.mkdir(to, { recursive:true });
  for (const t of await fs.readdir(TEMPLATES).catch(() => [])){
    if (!t.endsWith('.md')) continue;
    const src = await fs.readFile(path.join(TEMPLATES, t), 'utf8'), dst = path.join(to, t);
    if (await fs.readFile(dst, 'utf8').catch(() => null) !== src){ await fs.writeFile(dst, src); changed++; }
  }
  return changed;
}

/* ---------- git 동기화 (storage: github 프로필만) ---------- */
const SYNC = {};   // 프로필 → { state, at, error, timer }
const git = (...args) => run('git', ['-C', DATA, ...args], { timeout:60000, env:{ ...process.env, GIT_AUTOPUSH:'0' } });   // data 폴더가 들어 있는 저장소에서. 받고 합치고 올리는 것은 여기서 직접 하므로 커밋 뒤 자동 푸시 훅(전역 git 설정)은 끈다
function scheduleSync(p, ms = 8000){
  const s = SYNC[p] || (SYNC[p] = { state:'idle' });
  clearTimeout(s.timer); s.state = 'pending';
  s.timer = setTimeout(() => syncNow(p).catch(() => {}), ms);
}
// 프로필들이 한 저장소를 같이 쓴다 — 한 프로필이 rebase하는 사이에 다른 프로필이 커밋하면 브랜치 밖에 쌓이므로 git 작업은 한 번에 하나씩
let gitQueue = Promise.resolve();
const inRepo = fn => { const r = gitQueue.then(fn, fn); gitQueue = r.catch(() => {}); return r; };
async function recoverRepo(){   // 앞서 멈춘 rebase·merge가 남아 있으면 되돌린다 — 그대로 두면 이후 커밋이 브랜치 밖(detached HEAD)에 쌓인다
  const has = async n => fss.existsSync(path.resolve(DATA, (await git('rev-parse', '--git-path', n)).stdout.trim()));
  if (await has('rebase-merge') || await has('rebase-apply')) await git('rebase', '--abort').catch(() => {});
  if (await has('MERGE_HEAD')) await git('merge', '--abort').catch(() => {});
}
// 다른 기기 변경 받기: rebase가 충돌로 멈추면 되돌리고 merge로 합친다. 같은 파일을 양쪽에서 고쳤으면 이 기기 것을 두고
// 다른 기기 것은 옆에 '(다른 기기 충돌 사본)'으로 남긴다. 플러그인 실행 상태(.state/)는 기기마다 다시 쓰므로 사본 없이 이 기기 것.
async function pullMerge(branch){
  try { await git('pull', '--rebase', '--autostash', 'origin', branch); return; }
  catch { await git('rebase', '--abort').catch(() => {}); }
  try { await git('merge', '--no-edit', `origin/${branch}`); return; } catch {}
  const top = (await git('rev-parse', '--show-toplevel')).stdout.trim();
  const files = (await git('diff', '--name-only', '--diff-filter=U', '-z')).stdout.split('\0').filter(Boolean);
  if (!files.length){ await git('merge', '--abort').catch(() => {}); throw new Error('다른 기기 변경을 합치지 못했어요'); }
  const stage = (n, f) => run('git', ['-C', DATA, 'show', `:${n}:${f}`], { encoding:'buffer', maxBuffer:64 << 20 }).then(r => r.stdout, () => null);
  for (const f of files){
    const abs = path.join(top, f), theirs = await stage(3, f), ours = await stage(2, f);
    if (theirs && !f.includes('/.state/')){
      const ext = path.extname(f), copy = `${abs.slice(0, abs.length - ext.length)} (다른 기기 충돌 사본)${ext}`;
      await fs.writeFile(copy, theirs); await git('add', '--', copy);
    }
    if (ours) { await git('checkout', '--ours', '--', abs); await git('add', '--', abs); }
    else await git('rm', '-q', '--', abs);
  }
  await git('commit', '--no-edit');
}
// 이미 도는 중이면 끝나기를 기다렸다가 한 번 더 — 그 사이 저장한 것도 올라가고, 부른 쪽은 끝난 결과를 받는다(여럿이 불러도 한 번으로 모은다)
function syncNow(p){
  const s = SYNC[p] || (SYNC[p] = { state:'idle' });
  if (s.running) return (s.next ||= s.running.then(() => { s.next = null; return syncNow(p); }));
  return (s.running = syncOnce(p, s).finally(() => { s.running = null; }));
}
async function syncOnce(p, s){
  s.state = 'syncing';
  const rel = p;   // DATA 기준 경로
  try {
    await inRepo(async () => {
      await recoverRepo();
      const branch = (await git('rev-parse', '--abbrev-ref', 'HEAD')).stdout.trim();
      if (branch === 'HEAD') throw new Error('저장소가 브랜치 밖(detached HEAD)에 있어서 동기화를 멈췄어요');
      await git('add', '-A', '--', rel, `:(exclude)${rel}/.trash`, `:(exclude,glob)${rel}/_플러그인/.data/*/.cache/**`);   // 플러그인이 이 컴퓨터에만 두는 캐시(받은 그림 등)는 올리지 않는다
      const staged = await git('diff', '--cached', '--name-only', '--', rel);
      if (staged.stdout.trim()) await git('commit', '-m', `pkm(${p}): 자동 저장 ${new Date().toLocaleString('ko-KR', { hour12:false })}`, '--', rel);
      await pullMerge(branch);
      await git('push', 'origin', `HEAD:${branch}`);
    });
    Object.assign(s, { state:'ok', at:new Date().toISOString(), error:null });
  } catch (e) {
    Object.assign(s, { state:'error', at:new Date().toISOString(), error:String(e.stderr || e.message).trim().split('\n').slice(-2).join(' ') });
  }
  return { state:s.state, at:s.at, error:s.error };   // 이번 실행의 결과 — 공유 상태는 다음 실행이 바꿀 수 있다
}
setInterval(async () => {   // 다른 기기에서 올린 것을 받아 온다
  for (const pr of await listProfiles()) if (pr.storage === 'github' && !(SYNC[pr.name] || {}).running) syncNow(pr.name).catch(() => {});
}, 120000).unref();

/* ---------- 플러그인 실행기: 이 컴퓨터에서 돌리기를 켠 프로필만 ---------- */
const runner = createRunner({ DATA, listProfiles, onWrite:async p => { if ((await settingsOf(p)).storage === 'github') scheduleSync(p, 30000); },
  // 브라우저 단계에서 AI가 사람에게 넘긴 일 — 채팅의 넘겨받기와 같은 알림(내 답이 필요할 때)으로
  onAsk:(p, m) => push.notify(p, { kind:'ask', title:askTitle(m), body:String(m.question).slice(0, 160), tag:`plugin:${m.plugin}:${m.run}`, url:`/?profile=${encodeURIComponent(p)}#/plugins/${m.plugin}/run/${m.run}` }),
  // 스크립트가 알리라고 한 일(예: 주문 체결) — 끝남 알림을 켠 기기로. 알림마다 따로 보이게 tag는 매번 다르게
  onNotify:(p, m) => push.notify(p, { kind:'done', urgent:m.urgent === true, title:`${m.name} · ${m.title}`, body:m.text, tag:`plugin:${m.plugin}:notify:${Date.now()}`, url:`/?profile=${encodeURIComponent(p)}#/plugins/${m.plugin}${m.run ? `/run/${m.run}` : ''}` }) });
/* ---------- AI 예약 작업: 돌리는 컴퓨터가 정한 때에 AI에 맡기고 결과를 인박스로 ---------- */
const jobs = createJobs({ DATA, listProfiles, settingsOf, here:p => runner.here(p), onWrite:async p => { if ((await settingsOf(p)).storage === 'github') scheduleSync(p); } });

/* ---------- AI 챗봇: 같은 컴퓨터의 pkm-ai-server로 프로필 데이터·단기 카드 채팅(server/chats.js) ---------- */
async function findCard(p, id){
  const { files } = await readProfile(p), P = MD.parse(files), t = P.db.tasks.find(x => x.id === id);
  if (!t || !P.paths[id]) return null;
  return { id:t.id, title:t.title, status:t.status, path:P.paths[id], body:String(files[P.paths[id]] || '').replace(/^---\n[\s\S]*?\n---\n?/, '').trim().slice(0, 8000) };
}
// 프로젝트(프로젝트 파일럿) — 기록 파일과, 메모에 "프로젝트 파일럿 <id>/" 줄이 있는 단기 카드
async function findProject(p, id){
  if (!/^p[\w-]{2,40}$/.test(String(id))) return null;
  let rec = null; try { rec = JSON.parse(await fs.readFile(path.join(DATA, p, '_플러그인', '.data', 'project-pilot', `${id}.json`), 'utf8')); } catch {}
  const { files } = await readProfile(p), P = MD.parse(files), mark = `프로젝트 파일럿 ${id}/`;
  const cards = P.db.tasks.filter(t => String(t.memo || '').includes(mark)).map(t => ({ id:t.id, title:t.title, status:t.status, path:P.paths[t.id] || '', open:(t.todos || []).filter(x => !x.d).map(x => x.t).slice(0, 8) }));
  if (!rec && !cards.length) return null;
  const plan = (rec && rec.plan) || {};
  return { id, title:plan.name || (cards[0] && cards[0].title.split(' · ')[0]) || id, goal:rec ? String(rec.goal || '') : '', status:rec ? rec.status : '',
    file:rec ? path.join(DATA, p, '_플러그인', '.data', 'project-pilot', `${id}.json`) : '', hub:rec && rec.hub && rec.hub.path ? path.join(DATA, p, rec.hub.path) : '',
    work:rec && rec.work ? rec.work : '', cards };
}
// 플러그인(플러그인 채팅) — 원본 폴더와, 이 컴퓨터가 마지막으로 본 상태(목록마다 가져온 때·오류, 최근 실행)를 짧게
async function findPlugin(p, id){
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(String(id))) return null;
  const pl = await plugins.locate(path.join(DATA, p), String(id));
  if (!pl) return null;
  let st = null; try { st = JSON.parse(await fs.readFile(path.join(DATA, p, '_플러그인', '.state', `${id}.json`), 'utf8')); } catch {}
  const feeds = Object.entries((st && st.feeds) || {}).map(([n, f]) => `- 목록 ${n}: ${f.ok === false ? `오류 — ${String(f.error || '').slice(0, 200)}` : `항목 ${(f.items || []).length}개`}${f.at ? ` (${f.at} 가져옴)` : ''}`);
  const runs = ((st && st.runs) || []).slice(0, 6).map(r => { const s = (r.steps || []).find(z => z.status === 'failed');
    return `- 실행 ${r.workflow} · ${r.item && r.item.title ? String(r.item.title).slice(0, 60) : ''} · ${r.status}${s && s.error ? ` — ${s.key}: ${String(s.error).slice(0, 200)}` : ''} (${r.updated || r.created})`; });
  return { ...pl, status: [...feeds, ...runs].join('\n') || '아직 돌린 기록이 없어요' };
}
const push = createPush();
const chats = createChats({ DATA, readConf, findCard, findProject, findPlugin, onPush:(p, msg) => push.notify(p, msg) });

/* ---------- 교과서: 원본(Obsidian)이 정본, 바뀌면 다시 복제 ---------- */
// 책 폴더의 .source.json 이 가리키는 원본을 지켜본다. 놓친 변경은 5분마다 한 번 더 맞춘다.
const TB = {};   // 원본 경로 → { watcher, timer, profile, tbFolder }
const tbFolderOf = async p => ((await settingsOf(p)).folders || {}).textbook || MD.DEFAULT_FOLDERS.textbook;
async function syncTextbook(p, src, tbFolder, vault){
  const r = textbook.importBook(src, path.join(DATA, p), { tbFolder, vault });
  const n = r.added.length + r.changed.length + r.removed.length;
  if (n){
    console.log(`${p}: 교과서 「${r.book}」 원본에서 새 노트 ${r.added.length} · 바뀜 ${r.changed.length} · 사라짐 ${r.removed.length}`);
    if ((await settingsOf(p)).storage === 'github') scheduleSync(p);
  }
  return r;
}
async function syncTextbooks(){
  for (const { name:p } of await listProfiles()){
    const tbFolder = await tbFolderOf(p);
    for (const b of textbook.linkedBooks(path.join(DATA, p), tbFolder)){
      try { await syncTextbook(p, b.src, tbFolder, b.vault); } catch (e) { console.error(`${p}: 교과서 복제 실패 ${b.src}: ${e.message}`); }
      if (TB[b.src] || !fss.existsSync(b.src)) continue;
      const w = TB[b.src] = { profile:p };
      try {
        w.watcher = fss.watch(b.src, { recursive:true }, (ev, name) => {
          if (name && String(name).split('/').some(s => s.startsWith('.'))) return;
          clearTimeout(w.timer);   // 저장 한 번에 이벤트가 여러 번 온다 — 잠잠해지면 한 번만
          w.timer = setTimeout(() => syncTextbook(p, b.src, tbFolder, b.vault).catch(e => console.error(`${p}: 교과서 복제 실패 ${b.src}: ${e.message}`)), 1500);
        });
        w.watcher.unref();   // 지켜보는 것만으로 서버가 끝나지 못하게 붙잡지 않는다
        w.watcher.on('error', () => { w.watcher.close(); delete TB[b.src]; });   // 원본 폴더가 옮겨졌으면 다음 차례에 다시 찾는다
      } catch { delete TB[b.src]; }
    }
  }
}
/* ---------- 구글 캘린더 (server/gcal.js) ---------- */
// 돌아오는 주소는 이 서버의 실제 포트로 — 구글 "데스크톱 앱" 클라이언트는 127.0.0.1의 아무 포트나 받아 준다
const gcal = createGcal({
  MD, read:async p => (await readProfile(p)).files, write:(p, ch) => save(p, ch, { fromGcal:true }),
  redirectUri:() => `http://127.0.0.1:${server.address()?.port || PORT}/api/gcal/callback`, log:m => console.log(m),
});
async function touchesAppointments(p, rels){
  const folder = ((await settingsOf(p)).folders || {}).appointment || MD.DEFAULT_FOLDERS.appointment;
  return rels.some(r => r.startsWith(folder + '/'));
}
setInterval(() => { for (const p of gcal.connectedProfiles()) if (fss.existsSync(path.join(DATA, p))) gcal.sync(p).catch(() => {}); }, 120000).unref();
const page = (title, text) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 24px;color:#1b1d21"><h1 style="font-size:20px">${title}</h1><p>${text}</p></body>`;
const escHtml = v => String(v).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));

/* ---------- (선택) 허브로 돌아가는 줄 ---------- */
// PKM_HUB_LINK 에 withHubLink(html, req) 를 내보내는 모듈 경로를 주면, 여러 사이트를 모아 보는 허브로 돌아가는 줄을 맨 위에 붙인다(선택).
let withHubLink = null;
if (process.env.PKM_HUB_LINK && fss.existsSync(process.env.PKM_HUB_LINK)) withHubLink = (await import(pathToFileURL(path.resolve(process.env.PKM_HUB_LINK)).href)).withHubLink;

/* ---------- HTTP ---------- */
const TYPES = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json', '.ico':'image/x-icon' };
// AI 연결(pkm-ai-server)이 닿을 수 있는 곳 — 이 컴퓨터, Tailscale 주소, 그리고 이 화면을 연 호스트의 다른 포트(휴대폰에서 junhosoft:5270으로 열면 junhosoft:5280).
// 다른 주소에 띄웠다면 PKM_AI_CONNECT에 공백으로 더한다
const AI_CONNECT = ['http://127.0.0.1:*', 'http://localhost:*', 'https://*.ts.net', ...(process.env.PKM_AI_CONNECT || '').split(/\s+/).filter(Boolean)].join(' ');
const sameHost = req => { const h = String(req.headers.host || '').replace(/:\d+$/, ''); return /^[a-z0-9.-]+$/i.test(h) ? ` http://${h}:* https://${h}:*` : ''; };
const SEC = req => ({ 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer', 'content-security-policy':`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.github.com ${AI_CONNECT}${sameHost(req)}; frame-ancestors 'none'` });
// 큰 글 응답(프로필 전체·플러그인 상태)은 받는 쪽이 되면 gzip으로 — 휴대폰이 15초마다 받는 상태가 압축 없이 수백 KB였다
const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const head = { 'content-type':type, 'cache-control':'no-store', ...SEC(res.req), ...extra };
  if (buf.length < 4096 || !/\bgzip\b/.test(String(res.req.headers['accept-encoding'] || '')) || !/json|text|javascript/.test(type)){ res.writeHead(code, head); return res.end(buf); }
  zlib.gzip(buf, { level:4 }, (e, z) => { if (e){ res.writeHead(code, head); return res.end(buf); } res.writeHead(code, { ...head, 'content-encoding':'gzip', vary:'accept-encoding' }); res.end(z); });
};
// 자주 묻는 큰 응답 — 내용이 그대로면 304만 돌려준다(화면은 받은 etag를 if-none-match로 다시 보낸다)
const sendTagged = (res, body) => {
  const text = JSON.stringify(body), etag = `"${crypto.createHash('sha1').update(text).digest('base64url').slice(0, 20)}"`;
  if (res.req.headers['if-none-match'] === etag){ res.writeHead(304, { etag, 'cache-control':'no-store', ...SEC(res.req) }); return res.end(); }
  send(res, 200, text, 'application/json; charset=utf-8', { etag });
};
/* 화면의 AI 요청을 이 컴퓨터의 AI 연결(플러그인·채팅이 쓰는 ~/.pkm-app/runner.json의 ai)로 넘긴다.
   https로 연 화면(휴대폰 홈 화면 앱)은 http인 pkm-ai-server에 직접 닿지 못한다. 화면이 쓰는 요청만, 작업은 도구 없는 AI만 */
const AI_ROUTES = [['GET', /^providers$/], ['GET', /^usage$/], ['POST', /^jobs$/], ['GET', /^jobs\/[\w-]+$/], ['GET', /^jobs\/[\w-]+\/events$/], ['DELETE', /^jobs\/[\w-]+$/]];
const AI_JOB_KEYS = ['provider', 'model', 'effort', 'prompt', 'system', 'json_schema', 'tag', 'wait'];
async function aiProxy(req, res, sub, url){
  if (!AI_ROUTES.some(([m, re]) => m === req.method && re.test(sub))) return send(res, 404, { error:'없는 API' });
  const conn = readConf().ai;
  if (!conn || !conn.url || !conn.token) return send(res, 409, { error:'이 pkm 서버에 AI 연결이 없어요. 플러그인 화면에서 이 컴퓨터의 AI 연결을 넣어 주세요', code:'no_server_ai' });
  let payload;
  if (req.method === 'POST'){ const b = await body(req); payload = JSON.stringify(Object.fromEntries(AI_JOB_KEYS.filter(k => b[k] !== undefined).map(k => [k, b[k]]))); }
  const ac = new AbortController(); res.on('close', () => ac.abort());
  let r;
  try { r = await fetch(`${conn.url}/v1/${sub}${url.search}`, { method:req.method, body:payload, signal:ac.signal, headers:{ authorization:`Bearer ${conn.token}`, ...(payload ? { 'content-type':'application/json' } : {}) } }); }
  catch { return send(res, 502, { error:`AI 서버(${conn.url})에 닿지 않아요. 이 컴퓨터에서 pkm-ai-server가 켜져 있는지 확인해 주세요` }); }
  res.writeHead(r.status, { 'content-type':r.headers.get('content-type') || 'application/json; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff' });
  try { if (r.body) for await (const chunk of r.body) res.write(chunk); } catch {}
  res.end();
}
async function body(req){ let s = ''; for await (const c of req){ s += c; if (s.length > 20e6) throw Object.assign(new Error('너무 커요'), { status:413 }); } return s ? JSON.parse(s) : {}; }

/* Obsidian으로 열기 — 프로필 이름이 보관함 이름과 같다는 보장이 없어, Obsidian에 등록된 보관함 중 이 파일을 품은 것을 찾아 그 ID로 연다 */
const OBS_CONF = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json')
  : process.platform === 'win32' ? path.join(process.env.APPDATA || '', 'obsidian', 'obsidian.json') : path.join(os.homedir(), '.config', 'obsidian', 'obsidian.json');
async function obsidianLink(p, rel){
  const dir = path.join(DATA, p), abs = path.resolve(dir, String(rel || ''));
  if (!rel || !abs.startsWith(dir + path.sep)) throw Object.assign(new Error('파일 경로가 맞지 않아요'), { status:400 });
  let vaults = {}; try { vaults = JSON.parse(await fs.readFile(OBS_CONF, 'utf8')).vaults || {}; } catch {}
  const real = fss.realpathSync.native(dir) + abs.slice(dir.length);   // 데이터 폴더가 심볼릭 링크여도 맞춘다
  const hit = Object.entries(vaults).map(([id, v]) => { let vp = ''; try { vp = fss.realpathSync.native(v.path); } catch {} return { id, vp }; })
    .filter(v => v.vp && real.startsWith(v.vp + path.sep)).sort((a, b) => b.vp.length - a.vp.length)[0];
  if (!hit) return { url:null, dir };
  const file = path.relative(hit.vp, real).split(path.sep).join('/').replace(/\.md$/, '');
  return { url:`obsidian://open?vault=${encodeURIComponent(hit.id)}&file=${encodeURIComponent(file)}`, dir };
}

async function api(req, res, url){
  const parts = url.pathname.split('/').slice(2).map(decodeURIComponent);   // ['profiles'] · ['profile', p, ...]
  // 다른 사이트가 이 로컬 서버에 쓰기 요청을 보내지 못하게. 브라우저가 붙이는 Sec-Fetch-Site를 먼저 본다(프록시를 거쳐도 그대로라
  // tailscale serve 뒤에서도 맞다). 없는 브라우저면 Origin과 Host를 비교한다
  if (req.method !== 'GET'){
    const site = req.headers['sec-fetch-site'];
    let cross = site ? !['same-origin', 'none'].includes(site) : false;
    if (!site && req.headers.origin){ let host = ''; try { host = new URL(req.headers.origin).host; } catch {} cross = host !== req.headers.host && host !== req.headers['x-forwarded-host']; }
    if (cross) return send(res, 403, { error:'다른 사이트에서 온 요청이에요' });
  }
  if (parts[0] === 'ai' && parts[1] === 'v1') return aiProxy(req, res, parts.slice(2).join('/'), url);
  if (parts[0] === 'ai' && parts[1] === 'choice' && !parts[2]){
    if (req.method === 'GET') return send(res, 200, aiChoice());
    if (req.method === 'POST') return send(res, 200, setAIChoice(await body(req)));
  }
  if (parts[0] === 'app' && !parts[1]){
    if (req.method === 'POST'){ const b = await body(req); if (typeof b.update === 'boolean'){ setAppUpdate(b.update); if (b.update) selfUpdate.check().catch(() => {}); } }
    if (['GET', 'POST'].includes(req.method)) return send(res, 200, { commit:APP_COMMIT, update:{ enabled:appUpdateOn(), supervised:!!process.env.PKM_CHILD, ...selfUpdate.state(), last_write:lastWrite ? { at:new Date(lastWrite).toISOString(), what:lastWritePath } : null } });
  }
  if (parts[0] === 'ai' && parts[1] === 'local' && !parts[2]){
    if (req.method === 'GET') return send(res, 200, await localAI());
    if (req.method === 'POST') return send(res, 200, await connectLocalAI());
  }
  if (parts[0] === 'plugins' && parts[1] === 'bundled' && req.method === 'GET') return send(res, 200, { plugins:await plugins.bundled(path.join(ROOT, 'plugins')) });
  if (parts[0] === 'plugins' && parts[1] === 'inspect' && req.method === 'POST') return send(res, 200, await plugins.inspect(await body(req)));
  if (parts[0] === 'gcal'){
    if (parts[1] === 'client' && req.method === 'POST'){ gcal.setClient(await body(req)); return send(res, 200, { ok:true }); }
    if (parts[1] === 'callback' && req.method === 'GET'){
      try {
        const r = await gcal.callback(Object.fromEntries(url.searchParams));
        return send(res, 200, page('구글 캘린더를 연결했어요', `${escHtml(r.email || '구글 계정')}의 캘린더를 프로필 "${escHtml(r.profile)}"의 약속과 맞추기 시작했어요. 이 창은 닫아도 돼요.`), 'text/html; charset=utf-8');
      } catch (e) { return send(res, 400, page('연결하지 못했어요', escHtml(e.message)), 'text/html; charset=utf-8'); }
    }
  }
  if (parts[0] === 'profiles'){
    if (req.method === 'GET') return send(res, 200, { profiles:await listProfiles() });
    if (req.method === 'POST') return send(res, 201, await createProfile(String((await body(req)).name || '').trim()));
  }
  if (parts[0] === 'profile' && validProfile(parts[1]) && fss.existsSync(path.join(DATA, parts[1]))){
    const p = parts[1], sub = parts[2] || '';
    if (req.method === 'GET' && !sub) return send(res, 200, await readProfile(p));
    if (req.method === 'GET' && sub === 'version') return send(res, 200, { version:await versionOf(p), app:APP_COMMIT, sync:SYNC[p] ? { state:SYNC[p].state, at:SYNC[p].at, error:SYNC[p].error } : null });
    if (req.method === 'POST' && sub === 'save') return send(res, 200, await save(p, await body(req)));
    if (req.method === 'GET' && sub === 'image') return image(res, p, url.searchParams.get('name'));
    if (req.method === 'POST' && (sub === 'image' || sub === 'attach')) return send(res, 201, await saveAttach(p, req, url.searchParams.get('name')));
    if (req.method === 'GET' && sub === 'attach') return serveAttach(req, res, p, url.searchParams.get('name'));
    if (req.method === 'POST' && sub === 'attach-open') return send(res, 200, await openAttach(p, url.searchParams.get('name')));
    if (req.method === 'GET' && sub === 'obsidian') return send(res, 200, await obsidianLink(p, url.searchParams.get('file')));
    if (sub === 'runner' && req.method === 'POST') return send(res, 200, await runner.setRunner(p, await body(req)));
    if (sub === 'jobs' && !parts[3] && req.method === 'GET') return send(res, 200, await jobs.status(p));
    if (sub === 'jobs' && parts[3] && parts[4] === 'run' && req.method === 'POST') return send(res, 200, await jobs.runNow(p, parts[3]));
    if (sub === 'plugins' && parts[3] === 'state' && req.method === 'GET') return sendTagged(res, await runner.status(p, url.searchParams.get('live')));
    if (sub === 'notifications' && !parts[3] && req.method === 'GET') return send(res, 200, await runner.notes(p));
    if (sub === 'notifications' && parts[3] === 'read' && req.method === 'POST'){ const b = await body(req); return send(res, 200, await runner.readNotes(p, Array.isArray(b.ids) ? b.ids.map(String).slice(0, 200) : null)); }
    if (sub === 'chats'){
      const rid = parts[3], act = parts[4];
      if (!rid && req.method === 'GET'){ push.mark(url.searchParams.get('dev'), true); return send(res, 200, await chats.status(p)); }
      if (rid === '_dirs' && req.method === 'GET') return send(res, 200, await chats.dirs(p, url.searchParams.get('path')));
      if (rid && act === 'attachments' && parts[5] && req.method === 'GET') return chats.attachment(p, rid, parts[5], req, res);
      if (rid && act === 'attachments' && parts[5] && parts[6] === 'open' && req.method === 'POST') return send(res, 200, await chats.openFile(p, rid, parts[5]));
      if (rid && act === 'attachments' && !parts[5] && req.method === 'POST') return send(res, 201, await chats.upload(p, rid, req, url.searchParams.get('name')));
      if (!rid && req.method === 'POST'){ const b = await body(req); return send(res, 200, await chats.open(p, { card:b.card ? String(b.card) : null, project:b.project ? String(b.project) : null, plugin:b.plugin ? String(b.plugin) : null, cwd:b.cwd ? String(b.cwd) : null })); }
      if (rid && !act && req.method === 'GET') return send(res, 200, chats.room(p, rid));
      if (rid && !act && req.method === 'DELETE') return send(res, 200, await chats.remove(p, rid));
      if (rid && req.method === 'POST' && act === 'send') return send(res, 202, await chats.send(p, rid, await body(req)));
      if (rid && req.method === 'POST' && act === 'handoff') return send(res, 202, await chats.handoff(p, rid, await body(req)));
      if (rid && req.method === 'POST' && act === 'cancel-turn') return send(res, 200, await chats.cancelTurn(p, rid, await body(req)));
      if (rid && req.method === 'POST' && act === 'run-now') return send(res, 202, await chats.runNow(p, rid, await body(req)));
      if (rid && req.method === 'POST' && act === 'cancel') return send(res, 200, await chats.cancel(p, rid));
      if (rid && req.method === 'POST' && act === 'reset') return send(res, 200, await chats.reset(p, rid));
      if (rid && req.method === 'POST' && act === 'answer') return send(res, 200, await chats.answer(p, rid, await body(req)));
      if (rid && req.method === 'POST' && act === 'read') return send(res, 200, chats.markRead(p, rid));
      if (rid && req.method === 'POST' && act === 'memo'){ const b = await body(req); return send(res, 200, await chats.setMemo(p, rid, b.text)); }
      if (rid && req.method === 'POST' && act === 'next'){ const b = await body(req); return send(res, 200, chats.setNext(p, rid, { turn: String(b.turn || ''), done: b.done !== false })); }
      if (rid && req.method === 'POST' && act === 'cwd'){ const b = await body(req); return send(res, 200, await chats.setCwd(p, rid, b.cwd ? String(b.cwd) : null)); }
      if (rid && act === 'browser'){   // 이 방의 브라우저 탭 — 화면(JPEG)·열기·누르기·적기(server/chats.js)
        const ba = parts[5] || '';
        if (req.method === 'GET' && !ba) return send(res, 200, await chats.browser(p, rid, 'info'));
        if (req.method === 'GET' && ba === 'frame') return send(res, 200, await chats.browser(p, rid, 'frame', { q:url.searchParams.get('q') }), 'image/jpeg');
        if (req.method === 'POST' && (ba === 'open' || ba === 'input')) return send(res, 200, await chats.browser(p, rid, ba, await body(req)));
      }
    }
    if (sub === 'push'){
      const act = parts[3] || '';
      if (!act && req.method === 'GET') return send(res, 200, push.status(p, url.searchParams.get('endpoint')));
      if (!act && req.method === 'POST') return send(res, 200, { sub:push.subscribe(p, await body(req)) });
      if (act === 'off' && req.method === 'POST') return send(res, 200, push.unsubscribe(p, String((await body(req)).endpoint || '')));
      if (act === 'test' && req.method === 'POST') return send(res, 200, await push.test(p, String((await body(req)).endpoint || '')));
      if (act === 'seen' && req.method === 'POST'){ const b = await body(req); push.mark(b.dev, b.visible !== false); return send(res, 200, { ok:true }); }
    }
    if (sub === 'memory'){   // 기억해 둔 내 정보(이 컴퓨터에만) — 값은 가려서 내보낸다
      if (req.method === 'GET' && !parts[3]) return send(res, 200, { items:memory.list(p) });
      if (req.method === 'DELETE') return send(res, 200, { ok:memory.forget(p, parts[3] ? decodeURIComponent(parts[3]) : null) });
    }
    if (sub === 'plugins' && parts[3] && parts[4]){
      const id = parts[3], what = parts[4];
      if (what === 'machine' && req.method === 'GET') return send(res, 200, await runner.machine(p, id));
      if (what === 'approve' && req.method === 'POST'){ const r = await runner.approve(p, id); chats.forget(); return send(res, 200, { plugin:r }); }   // 채팅과 브라우저 단계가 승인(브라우저 권한)을 바로 다시 본다
      if (what === 'secret' && req.method === 'POST'){ const b = await body(req); return send(res, 200, await runner.setSecret(p, id, String(b.name || ''), b.value == null ? null : String(b.value))); }
      if (what === 'local' && req.method === 'POST') return send(res, 200, await runner.setLocal(p, id, await body(req)));
      if (what === 'act' && req.method === 'POST') return send(res, 200, await runner.act(p, id, await body(req)));
      if (what === 'panel' && parts[5]){   // 실시간 패널 — 화면(html) · 흘려보내기(SSE) · 명령
        const name = parts[5], pa = parts[6] || '';
        if (req.method === 'GET' && !pa) return send(res, 200, await runner.panelHtml(p, id, name));
        if (req.method === 'POST' && pa === 'cmd') return send(res, 200, await runner.panelCmd(p, id, name, (await body(req)).args));
        if (req.method === 'GET' && pa === 'live'){
          const head = () => { if (res.headersSent) return; res.writeHead(200, { ...SEC(req), 'content-type':'text/event-stream; charset=utf-8', 'cache-control':'no-store', 'x-accel-buffering':'no', connection:'keep-alive' }); res.write('retry: 1000\n\n'); };
          const off = await runner.panelLive(p, id, name, m => { head(); res.write(`data: ${JSON.stringify(m)}\n\n`); });   // 패널이 없으면 여기서 오류(아직 머리를 안 보냄)
          head();
          const ping = setInterval(() => res.write(': ping\n\n'), 15000);
          req.on('close', () => { clearInterval(ping); off(); });
          return;
        }
      }
      if (what === 'browser'){   // 이 플러그인의 브라우저 탭 — 상태·화면(JPEG)·열기·누르기·적기
        const ba = parts[5] || '', tab = url.searchParams.get('tab') || '';
        if (req.method === 'GET' && !ba) return send(res, 200, await runner.browser(p, id, 'info', tab));
        if (req.method === 'GET' && ba === 'frame') return send(res, 200, await runner.browser(p, id, 'frame', tab, { q:url.searchParams.get('q') }), 'image/jpeg');
        if (req.method === 'POST' && (ba === 'open' || ba === 'input')){ const b = await body(req); return send(res, 200, await runner.browser(p, id, ba, tab || b.tab, b)); }
      }
      if (what === 'search' && req.method === 'POST'){ const b = await body(req); return send(res, 200, await runner.search(p, id, b.name, b.q)); }
      if (what === 'update' && req.method === 'POST') return send(res, 200, await plugins.inspectUpdate(path.join(DATA, p), id));   // 출처에서 다시 가져와 검사만 — 설치는 POST …/plugins {stage}
      // 플러그인이 만든 파일(예: 내 정보를 채운 신청서) — 프로필 데이터의 _플러그인/.data/<id>/files/에 둔다(프로필과 함께 동기화). 예전 자리(~/.pkm-app/plugin-files)도 본다. 이름 하나만, 하위 폴더 없이
      if (what === 'file' && req.method === 'GET'){
        const name = String(url.searchParams.get('name') || '');
        if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id) || !name || name !== path.basename(name) || name.startsWith('.')) return send(res, 400, { error:'파일 이름이 올바르지 않아요' });
        const home = process.env.PKM_HOME ? path.resolve(process.env.PKM_HOME) : path.join(os.homedir(), '.pkm-app');
        const buf = await fs.readFile(path.join(DATA, p, '_플러그인', '.data', id, 'files', name)).catch(() => null) || await fs.readFile(path.join(home, 'plugin-files', p, id, name)).catch(() => null);
        if (!buf) return send(res, 404, { error:'파일이 없어요. 아직 동기화되지 않았을 수 있어요' });
        const type = { hwp:'application/x-hwp', hwpx:'application/hwp+zip', pdf:'application/pdf', txt:'text/plain; charset=utf-8' }[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, { ...SEC(req), 'content-type':type, 'content-length':buf.length, 'cache-control':'no-store', 'content-disposition':`${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}` });
        return res.end(buf);
      }
      if (what === 'scripts' && req.method === 'GET'){
        const x = (await plugins.list(path.join(DATA, p))).find(x => x.id === id);
        if (!x) return send(res, 404, { error:'설치된 플러그인이 아니에요' });
        return send(res, 200, { scripts:await Promise.all(x.scripts.map(async s => ({ ...s, text:await fs.readFile(path.join(x.path, s.path), 'utf8').catch(() => '') }))) });
      }
    }
    if (sub === 'plugins'){
      const dir = path.join(DATA, p);
      if (req.method === 'GET' && !parts[3]) return send(res, 200, { plugins:await plugins.list(dir), updates:await plugins.updates(dir) });
      if (req.method === 'POST' && !parts[3]){ const r = await plugins.install(dir, String((await body(req)).stage || '')); if ((await settingsOf(p)).storage === 'github') scheduleSync(p); return send(res, 201, r); }
      if (req.method === 'DELETE' && parts[3]){ const r = await plugins.remove(dir, parts[3]); if ((await settingsOf(p)).storage === 'github') scheduleSync(p); return send(res, 200, r); }
    }
    if (sub === 'gcal'){
      const act = parts[3] || '';
      if (req.method === 'GET' && !act) return send(res, 200, gcal.status(p));
      if (req.method === 'GET' && act === 'connect'){
        try { res.writeHead(302, { location:gcal.connectUrl(p), 'cache-control':'no-store' }); return res.end(); }
        catch (e) { return send(res, 400, page('연결하지 못했어요', escHtml(e.message)), 'text/html; charset=utf-8'); }
      }
      if (req.method === 'POST' && act === 'sync'){ await gcal.sync(p); return send(res, 200, gcal.status(p)); }
      if (req.method === 'POST' && act === 'disconnect'){ await gcal.disconnect(p); return send(res, 200, gcal.status(p)); }
    }
    if (sub === 'sync'){
      if (req.method === 'POST'){ const s = await syncNow(p); return send(res, 200, { state:s.state, at:s.at, error:s.error }); }
      const s = SYNC[p] || {}; return send(res, 200, { storage:(await settingsOf(p)).storage || 'device', state:s.state || 'idle', at:s.at || null, error:s.error || null });
    }
  }
  send(res, 404, { error:'없는 경로예요' });
}
// 노트에 붙은 그림(![[이름.svg]]) — 이름이 같은 그림을 프로필 안에서 찾아 읽기만 한다. 교과서 그림은 import가 책 폴더로 옮겨 둔다
async function findImage(dir, name, base = ''){
  for (const e of await fs.readdir(path.join(dir, base), { withFileTypes:true }).catch(() => [])){
    if (e.name.startsWith('.')) continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()){ const r = await findImage(dir, name, rel); if (r) return r; }
    else if (e.name === name) return path.join(dir, rel);
  }
  return null;
}
// 노트에 붙여 넣은 사진·파일 — 프로필의 _첨부/ 에 두고 이름을 돌려준다. 노트에는 ![[이름]]으로 넣는다.
// 그림은 위 image()가 이름으로 찾아 보여 주고, 다른 파일은 serveAttach(받기)·openAttach(이 컴퓨터 기본 앱으로 열기)로 연다
const PASTE_TYPES = { 'image/png':'.png', 'image/jpeg':'.jpg', 'image/webp':'.webp', 'image/gif':'.gif' };
const ATTACH_DIR = '_첨부', ATTACH_MAX = 100 * 1024 * 1024;
const attachErr = (status, message) => Object.assign(new Error(message), { status });
const attachName = name => typeof name === 'string' && name.length <= 200 && !/[\\/\x00-\x1f]/.test(name) && !name.startsWith('.') && /\.[^.\s]{1,10}$/.test(name);
async function saveAttach(p, req, name){
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const raw = String(name || ''), m = raw.match(/\.([A-Za-z0-9]{1,10})$/);
  const ext = m ? `.${m[1].toLowerCase()}` : PASTE_TYPES[type] || '';
  if (!ext) throw attachErr(415, '확장자가 없는 파일은 넣을 수 없어요');
  if (ext === '.md') throw attachErr(415, '노트(.md)는 첨부 대신 가져오기로 넣어 주세요');
  const chunks = []; let size = 0;
  for await (const c of req){ size += c.length; if (size > ATTACH_MAX) throw attachErr(413, '파일은 100MB까지 넣을 수 있어요'); chunks.push(c); }
  if (!size) throw attachErr(400, '빈 파일이에요');
  const stem = (m ? raw.slice(0, -m[0].length) : raw.replace(/\.[^.]*$/, '')).replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80) || '첨부';
  const dir = path.join(DATA, p, ATTACH_DIR); await fs.mkdir(dir, { recursive:true });
  for (let i = 0; ; i++){
    const file = `${stem}${i ? ` ${i + 1}` : ''}${ext}`;
    if (await findImage(path.join(DATA, p), file)) continue;   // 이름으로 찾으니 프로필 안에서 겹치지 않게
    try { await fs.writeFile(path.join(dir, file), Buffer.concat(chunks), { flag:'wx' }); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    return { name:file, path:`${ATTACH_DIR}/${file}`, size };
  }
}
async function attachPath(p, name){
  if (!attachName(name)) throw attachErr(400, '첨부 이름이 아니에요');
  const abs = await findImage(path.join(DATA, p, ATTACH_DIR), name);
  if (!abs) throw attachErr(404, '첨부가 없어요');
  return abs;
}
// 같은 출처에서 열리므로 html·svg 같은 것은 화면에 그리지 않고 내려받게만 한다
const ATTACH_INLINE = { '.pdf':'application/pdf', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif', '.txt':'text/plain; charset=utf-8', '.csv':'text/plain; charset=utf-8', '.mp4':'video/mp4', '.mov':'video/quicktime', '.mp3':'audio/mpeg', '.m4a':'audio/mp4' };
async function serveAttach(req, res, p, name){
  let abs; try { abs = await attachPath(p, name); } catch (e) { return send(res, e.status || 500, { error:e.message }); }
  const type = ATTACH_INLINE[path.extname(name).toLowerCase()], buf = await fs.readFile(abs);
  res.writeHead(200, { ...SEC(req), 'content-type':type || 'application/octet-stream', 'content-length':buf.length, 'cache-control':'no-cache', 'x-content-type-options':'nosniff', 'content-disposition':`${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}` });
  res.end(buf);
}
async function openAttach(p, name){
  const abs = await attachPath(p, name);
  await (process.platform === 'darwin' ? run('open', [abs]) : process.platform === 'win32' ? run('rundll32', ['url.dll,FileProtocolHandler', abs]) : run('xdg-open', [abs]));
  return { ok:true };
}
async function image(res, p, name){
  if (typeof name !== 'string' || !textbook.IMAGE_RE.test(name) || /[\\/]/.test(name) || name.startsWith('.')) return send(res, 400, { error:'그림 이름이 아니에요' });
  const abs = await findImage(path.join(DATA, p), name);
  if (!abs) return send(res, 404, { error:'그림이 없어요' });
  const ext = path.extname(name).toLowerCase(), type = { '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif' }[ext];
  res.writeHead(200, { 'content-type':type, 'cache-control':'no-cache', ...SEC(res.req), ...(ext === '.svg' ? { 'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'" } : {}) });
  res.end(await fs.readFile(abs));
}
async function statics(req, res, url){
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const abs = path.resolve(WEB, '.' + rel);
  if (!abs.startsWith(WEB + path.sep) || !fss.existsSync(abs) || fss.statSync(abs).isDirectory()) return send(res, 404, 'not found', 'text/plain; charset=utf-8');
  let data = await fs.readFile(abs);
  if (abs.endsWith('index.html')){
    let html = data.toString('utf8').replace('<html lang="ko"', `<html lang="ko" data-server="1"${APP_COMMIT ? ` data-app="${APP_COMMIT}"` : ''}`);
    if (withHubLink) html = withHubLink(html, req, { inset:'16px' });
    data = html;
  }
  send(res, 200, data, TYPES[path.extname(abs)] || 'application/octet-stream');
}

let APP_COMMIT = null, lastWrite = 0, lastWritePath = '';   // 화면이 새 버전을 알아채 새로고침하게 · 방금 저장했으면 업데이트를 미룬다
run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD']).then(r => { APP_COMMIT = String(r.stdout).trim() || null; }).catch(() => {});
const selfUpdate = createSelfUpdate({ root:ROOT, enabled:appUpdateOn, ready:() => Date.now() - lastWrite > 3 * 60000 && !working() });   // 방금 저장했거나 실행기·채팅이 AI 서버에 보내는 중이면 미룬다
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method !== 'GET' && url.pathname !== '/api/app' && !/\/panel\/[^/]+\/cmd$/.test(url.pathname)){   // 실시간 패널 명령은 저장이 아님 — 패널을 쓰는 동안 업데이트가 영영 밀리지 않게
  lastWrite = Date.now(); lastWritePath = `${req.method} ${url.pathname}`.slice(0, 120); }
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET') await statics(req, res, url);
    else send(res, 405, { error:'허용하지 않는 방법이에요' });
  } catch (e) {
    send(res, e.status || 500, { error:e.message || '서버 오류' });
  }
});
if (MAIN){
  watchParent(); selfUpdate.start();
  for (const pr of await listProfiles()){ const n = await syncTemplates(pr.name); if (n) console.log(`${pr.name}: 템플릿 ${n}개를 앱 템플릿에 맞췄어요`); }
  await syncTextbooks(); setInterval(() => syncTextbooks().catch(() => {}), 300000).unref();
  runner.start(); jobs.start(); chats.start((await listProfiles()).map(x => x.name));
  server.listen(PORT, HOST, () => console.log(`PKM: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/  (데이터: ${DATA})`));
}
export { server, runner, gcal, jobs, chats, push, readProfile, save, createProfile, listProfiles, versionOf, inProfile, syncTemplates, syncNow as syncNowForTest, syncTextbooks };
