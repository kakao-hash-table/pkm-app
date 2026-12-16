#!/usr/bin/env node
// 코드 리뷰 — GitHub(또는 GitHub Enterprise). 결과는 JSON 한 줄.
//   node reviews.mjs requested|mine|replies --api=https://api.github.com [--repos="owner/a\nowner/b"]   피드 { items: [...] } — 읽기만
//   node reviews.mjs digest --api=… [--repos=…] [--at=09:30] [--force]   하루 한 번 볼 리뷰 개수를 알림(notify)으로 — 읽기만
//   node reviews.mjs diff --api=… --repo=owner/name --number=12                                         AI에게 넘길 diff(새 파일 줄 번호를 붙여서)
//   node reviews.mjs decide --api=… --repo=… --number=… --head=<검토한 커밋> --verdict=ok|block --findings=<JSON> --lines=<JSON> [--answer=approve|done]
//     답 없이 부르면 판정과 문제 위치를 정리해 묻고, --answer=approve면 검토한 커밋에 승인을 남긴다(GitHub에 쓰는 것은 이것 하나)
//     --head·--lines가 비어 오면(앞 단계 결과를 잃음) PR에서 다시 읽는다. head가 없으면 AI가 코드를 못 본 것이라 승인을 권하지 않는다
//     --praise=<한마디>가 있으면 승인할 때 그 말과 서명을 리뷰 본문으로 함께 남긴다(--answer=approve-quiet면 말 없이 승인)
//     --answer=skip:<id>|unskip:<id>는 짚은 곳을 빼거나 다시 넣고 다시 묻는다. --answer=post면 남은 것을 리뷰 한 번(인라인 코멘트 묶음)으로 올리고 장부에 적는다
//   node reviews.mjs tracked --api=…                                    올린 지적이 있고 머지·닫힌 PR(판정할 차례) 목록
//   node reviews.mjs track --api=… --repo=… --number=…                  올린 지적마다 작성자 답글과 그 뒤 커밋 수(AI에게 넘길 꼴) — 읽기만
//   node reviews.mjs judge --repo=… --number=… --entries=<JSON> --items=<AI 판정 JSON> --state=merged|closed|open   판정을 장부에 적는다(GitHub에는 쓰지 않는다)
//   node reviews.mjs stats                                              장부를 분류별로 모은 목록(반영률, '문제 아님' 답글)
//   장부: <프로필>/_플러그인/.data/github-reviews/ledger.json — 올린 지적·뺀 지적·판정. 프로필 데이터와 함께 동기화된다(--profile=<프로필 폴더>로 바꿀 수 있다)
//   node reviews.mjs thread --api=… --repo=… --number=…                 그 PR에서 내가 답할 차례인 말과 그 주변 코드(AI에게 넘길 꼴)
//   node reviews.mjs plan --repo=… --number=… --comments=<JSON> --items=<AI 판단 JSON> [--answer=apply|apply:<id>|done]
//     답 없이 부르면 말마다 요약·판단·제안을 정리해 묻고, apply면 반영할 것(_todo)과 달 답글(_replies)을 다음 단계에 넘긴다
//   node reviews.mjs worktree --repo=… --number=… --projects=<폴더 목록> --worktrees=~/.pkm-worktrees/reviews   PR 브랜치 끝을 떼어 낸 작업 폴더(내 체크아웃은 건드리지 않는다)
//   node reviews.mjs ship --repo=… --number=… --dir=<작업 폴더> --branch=… --base=<시작 커밋> --replies=<JSON> --worktrees=…
//     AI가 만든 커밋을 PR 브랜치에 올리고(강제 push 없음), 답변마다 커밋 번호를 붙여 답글을 단다. GitHub에 쓰는 것은 승인, 내가 누른 리뷰 올리기, 그리고 이것뿐
// 토큰은 환경 변수 GITHUB_TOKEN(pkm-ai-server가 승인한 플러그인에만 넣어 준다). push는 이 컴퓨터의 git 로그인으로 한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const [cmd, ...rest] = process.argv.slice(2);
// 1,800자가 넘는 인자는 실행기가 임시 파일에 쓰고 --키=@file:<경로>로 넘긴다 — 그 파일 내용을 값으로 읽는다
const big = v => typeof v === 'string' && v.startsWith('@file:') ? (() => { try { return fs.readFileSync(v.slice(6), 'utf8'); } catch { return ''; } })() : v;
const opt = Object.fromEntries(rest.filter(a => a.startsWith('--')).map(a => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), big(a.slice(i + 1))]; }));
const API = String(opt.api || 'https://api.github.com').replace(/\/+$/, '');
const REPOS = String(opt.repos || '').split(/[\n,]+/).map(s => s.trim()).filter(s => /^[\w.-]+\/[\w.-]+$/.test(s));
const TOKEN = process.env.GITHUB_TOKEN;
// 파이프로 쓰는 stdout은 macOS에서 비동기라 바로 exit하면 64KB 넘는 출력(diff)이 잘린다 — 끝까지 동기로 쓴다
const writeAll = s => { const b = Buffer.from(s); for (let o = 0; o < b.length;){ try { o += fs.writeSync(1, b, o); } catch (e) { if (e.code !== 'EAGAIN') throw e; } } };
const done = (obj, code = 0) => { writeAll(JSON.stringify(obj) + '\n'); process.exit(code); };
const failWith = msg => done({ error: msg }, 1);

if (!['requested', 'mine', 'replies', 'digest', 'diff', 'decide', 'thread', 'plan', 'worktree', 'ship', 'tracked', 'track', 'judge', 'stats', 'picture'].includes(cmd)) failWith('명령은 requested, mine, replies, digest, diff, decide, thread, plan, worktree, ship, tracked, track, judge, stats, picture 중 하나예요');
if (!TOKEN && !['judge', 'stats', 'picture'].includes(cmd)) failWith('GitHub 토큰이 없어요. 플러그인 설정에서 토큰을 넣어 주세요');
const host = (() => { try { return new URL(API).host; } catch { return failWith(`GitHub API 주소가 맞지 않아요: ${API}`); } })();

async function gh(p, params = {}, init = {}){
  const qs = new URLSearchParams(params).toString();
  let r;
  try { r = await fetch(`${API}${p}${qs ? `?${qs}` : ''}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', ...(init.body ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(20000) }); }
  catch { failWith(`GitHub(${host})에 닿지 않아요. 회사망·VPN 연결을 확인해 주세요`); }
  if (r.status === 401) failWith('GitHub 토큰이 맞지 않거나 만료됐어요. 플러그인 설정에서 토큰을 다시 넣어 주세요');
  if (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0') failWith('GitHub 요청 한도에 걸렸어요. 잠시 뒤 다시 가져올게요');
  if (init.method === 'POST' && (r.status === 403 || r.status === 404)) failWith('토큰에 리뷰를 남길 권한이 없어요. classic 토큰이면 repo, fine-grained면 Pull requests 쓰기 권한을 주고 토큰을 다시 넣어 주세요');
  if (init.method === 'POST' && r.status === 422){ const e = await r.json().catch(() => ({})); failWith(`GitHub가 ${init.what || '승인을'} 받지 않았어요: ${(Array.isArray(e.errors) ? e.errors.map(x => typeof x === 'string' ? x : x && x.message || JSON.stringify(x)).join(' ') : e.message) || '내 PR이거나 이미 닫힌 PR일 수 있어요'}`); }
  if (!r.ok) failWith(`GitHub 오류 ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
const scope = REPOS.map(r => ` repo:${r}`).join('');
const search = q => gh('/search/issues', { q: q + scope, per_page: 50, sort: 'updated' }).then(d => d.items || []);
const repoOf = it => String(it.repository_url || '').split('/repos/')[1];
const days = iso => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
const ago = iso => { const d = days(iso); return d === 0 ? '오늘' : `${d}일 전`; };
const waited = iso => days(iso) === 0 ? '오늘부터 기다림' : `${days(iso)}일 기다림`;
const short = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const me = ['requested', 'mine', 'replies', 'digest', 'thread', 'track'].includes(cmd) ? (await gh('/user')).login : null;
const REPO = String(opt.repo || ''), NUM = String(opt.number || '');
if (['diff', 'decide', 'thread', 'plan', 'worktree', 'ship', 'track', 'judge'].includes(cmd) && (!/^[\w.-]+\/[\w.-]+$/.test(REPO) || !/^\d+$/.test(NUM))) failWith('--repo=owner/name과 --number가 필요해요');
const inBatches = async (list, fn, n = 5) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(...await Promise.all(list.slice(i, i + n).map(fn))); return out; };
// 실패해도 멈추지 않는 읽기 — 이미 GitHub에 쓴 뒤이거나(코멘트 번호 받기), 하나가 안 읽혀도 나머지를 보여야 할 때(목록)
async function ghSoft(p, params = {}){
  try { const r = await fetch(`${API}${p}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) }); return r.ok ? await r.json() : null; }
  catch { return null; }
}

/* ---------- 장부: 올린 지적·뺀 지적·판정 ---------- */
const home = p => String(p || '').trim().replace(/^~(?=\/|$)/, os.homedir());
// 설치된 자리는 <프로필>/_플러그인/github-reviews/scripts. 그 밖(원본 폴더에서 바로 돌릴 때)은 프로필이 없으니 이 컴퓨터의 캐시에 둔다
const here = path.dirname(fileURLToPath(import.meta.url)), plugDir = path.resolve(here, '..', '..');
const LEDGER = opt.profile && opt.profile !== true ? path.join(path.resolve(home(String(opt.profile))), '_플러그인', '.data', 'github-reviews', 'ledger.json')
  : path.basename(plugDir).normalize('NFC') === '_플러그인' ? path.join(plugDir, '.data', 'github-reviews', 'ledger.json')
  : path.join(os.homedir(), '.pkm-app', 'cache', 'github-reviews', 'ledger.json');
function loadLedger(){
  let t; try { t = fs.readFileSync(LEDGER, 'utf8'); } catch { return { v: 1, findings: [] }; }
  try { const d = JSON.parse(t); return { v: 1, ...d, findings: Array.isArray(d.findings) ? d.findings : [] }; }
  catch { failWith('리뷰 장부(ledger.json)를 읽지 못했어요. 동기화 충돌이 있는지 봐 주세요'); }
}
function saveLedger(led){
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
  const tmp = path.join(path.dirname(LEDGER), `.ledger.${process.pid}.tmp`);
  try { fs.writeFileSync(tmp, JSON.stringify(led, null, 1) + '\n'); fs.renameSync(tmp, LEDGER); } finally { fs.rmSync(tmp, { force: true }); }
}
const ofPR = (led, repo = REPO, num = NUM) => led.findings.filter(e => e.repo === repo && String(e.number) === String(num));

// 사람마다 마지막 판정 — COMMENTED는 판정이 아니라 승인·변경 요청을 덮지 않는다
function verdicts(reviews){
  const v = {}, commented = new Set();
  for (const r of reviews){
    const u = r.user && r.user.login; if (!u) continue;
    if (r.state === 'COMMENTED') commented.add(u);
    else if (r.state === 'DISMISSED') delete v[u];
    else if (r.state !== 'PENDING') v[u] = r.state;
  }
  return { v, commented, by: s => Object.keys(v).filter(u => v[u] === s) };
}

async function requestedItems(){
  const [req, inv] = await Promise.all([search(`is:pr is:open review-requested:${me}`), search(`is:pr is:open involves:${me} -author:${me}`)]);
  const reqIds = new Set(req.map(i => i.id));
  const enrich = async (it, asked) => {
    const r = repoOf(it), [pr, reviews] = await Promise.all([gh(`/repos/${r}/pulls/${it.number}`), gh(`/repos/${r}/pulls/${it.number}/reviews`, { per_page: 100 })]);
    const { v, commented, by } = verdicts(reviews), mine = v[me] || (commented.has(me) ? 'COMMENTED' : null);
    if (!asked && mine !== 'COMMENTED') return null;   // 요청 목록 밖이면 코멘트만 남긴(판정 안 한) PR만
    const tags = [];
    if (!asked) tags.push('코멘트만 남김');
    else if (mine) tags.push('다시 요청됨');
    if (by('CHANGES_REQUESTED').length) tags.push(`변경 요청 ${by('CHANGES_REQUESTED').length}`);
    if (pr.draft) tags.push('초안');
    const others = (pr.requested_reviewers || []).map(u => u.login).filter(u => u !== me);
    return { id: pr.html_url, title: pr.title, url: pr.html_url, at: pr.created_at, version: pr.head && pr.head.sha,
      meta: [`${r}#${pr.number}`, pr.user.login, `열린 지 ${days(pr.created_at)}일`, `+${pr.additions} −${pr.deletions}`, others.length ? `남은 리뷰어 ${others.length}` : '나만 남음'], tags,
      vars: { repo: r, number: String(pr.number), author: pr.user.login, branch: pr.head && pr.head.ref } };
  };
  const items = [...await inBatches(req, it => enrich(it, true)), ...await inBatches(inv.filter(i => !reqIds.has(i.id)), it => enrich(it, false))].filter(Boolean);
  items.sort((a, b) => a.tags.includes('초안') - b.tags.includes('초안') || a.at.localeCompare(b.at));   // 초안은 뒤로, 오래된 것 먼저
  return items;
}
if (cmd === 'requested') done({ items: await requestedItems(), note: `${me} · ${REPOS.length ? `저장소 ${REPOS.length}개` : '볼 수 있는 저장소 전체'}` });

async function mineItems(){
  const list = await search(`is:pr is:open author:${me}`);
  return inBatches(list, async it => {
    const r = repoOf(it), [pr, reviews] = await Promise.all([gh(`/repos/${r}/pulls/${it.number}`), gh(`/repos/${r}/pulls/${it.number}/reviews`, { per_page: 100 })]);
    const { by } = verdicts(reviews.filter(x => x.user && x.user.login !== me));
    const waiting = [...(pr.requested_reviewers || []).map(u => u.login), ...(pr.requested_teams || []).map(t => `@${t.slug}`)];
    const ok = by('APPROVED'), no = by('CHANGES_REQUESTED'), tags = [];
    if (no.length) tags.push(`변경 요청 ${no.length}`);
    if (ok.length && !waiting.length && !no.length) tags.push('승인 받음');
    if (pr.draft) tags.push('초안');
    return { id: pr.html_url, title: pr.title, url: pr.html_url, at: pr.updated_at, version: `${pr.head && pr.head.sha}:${ok.join()}:${no.join()}:${waiting.join()}`,
      meta: [`${r}#${pr.number}`, `승인 ${ok.length}`, waiting.length ? `기다리는 리뷰어 ${waiting.join(', ')}` : '기다리는 리뷰어 없음', `갱신 ${ago(pr.updated_at)}`], tags,
      detail: [...no.map(u => ({ who: u, kind: '변경 요청', text: '' })), ...ok.map(u => ({ who: u, kind: '승인', text: '' }))],
      vars: { repo: r, number: String(pr.number), branch: pr.head && pr.head.ref } };
  });
}
if (cmd === 'mine') done({ items: await mineItems() });

// 답할 차례 — 판정 기준은 내 마지막 발언 시각 하나. 그 뒤에 남이 한 말이 있으면 공이 내게 있다
const BOT_RE = /\[bot\]$|^(jenkins|sonarqube|sonar|codecov|dependabot|renovate)/i;
const APPLAUSE = /^(lgtm|ok(ay)?|good|nice|굿+|좋(아요|네요|습니다)|확인(했습니다|했어요|)|고생(하셨습니다|하셨어요|많으셨습니다)|수고(하셨습니다|하셨어요)|감사(합니다|해요)|넵+|네+)$/i;
const TAG_RE = /\[(질문|의견|확인|제안|궁금|필수|요청|논의)/;
const stripDeco = s => String(s || '').replace(/\p{Extended_Pictographic}/gu, '').replace(/[\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu, '').replace(/[\s~!.,)(\-…:;'"`]/g, '');
function substantive(e){
  if (e.reply_to_me || e.kind === '변경 요청') return true;   // 내 코멘트에 달린 답장은 짧아도 알린다
  const b = String(e.text || '');
  if (/[?？]/.test(b) || TAG_RE.test(b)) return true;
  const core = stripDeco(b);
  return !!core && !APPLAUSE.test(core) && core.length >= 6;
}
async function events(r, n){
  const [ic, rc, rv] = await Promise.all([gh(`/repos/${r}/issues/${n}/comments`, { per_page: 100 }), gh(`/repos/${r}/pulls/${n}/comments`, { per_page: 100 }), gh(`/repos/${r}/pulls/${n}/reviews`, { per_page: 100 })]);
  const out = [], add = (kind, c, extra = {}) => {
    const u = c.user && c.user.login, at = c.created_at || c.submitted_at;
    if (!u || !at || (u !== me && BOT_RE.test(u))) return;
    out.push({ kind, who: u, at, text: short(c.body), url: c.html_url, mentions_me: new RegExp(`@${me}\\b`, 'i').test(String(c.body || '')), body: String(c.body || '').trim().slice(0, 3000), cid: c.id, ...extra });
  };
  for (const c of ic) add('대화', c);
  // 인라인은 답글을 달 스레드의 첫 코멘트(root)와 그 줄·주변 diff도 함께 — 답변 반영이 쓴다
  for (const c of rc) add('인라인', c, { id: c.id, path: c.path, root: c.in_reply_to_id || c.id, line: c.line || c.original_line || null, hunk: String(c.diff_hunk || '').split('\n').slice(-12).join('\n') });
  // 남의 리뷰는 본문이 있어야 대화다. 내 판정은 본문이 없어도 센다(승인하면 내 차례는 끝난 것)
  for (const v of rv) if ((v.body || '').trim() || v.state === 'CHANGES_REQUESTED' || (v.user && v.user.login === me && /^(APPROVED|CHANGES_REQUESTED|COMMENTED)$/.test(v.state)))
    add(v.state === 'CHANGES_REQUESTED' ? '변경 요청' : v.state === 'APPROVED' ? '승인' : '리뷰', v);
  // 인라인 스레드에서 내가 낀 뒤 남이 단 것 = 내게 온 답장
  const threads = new Map();
  for (const c of rc){ const root = c.in_reply_to_id || c.id; threads.set(root, [...(threads.get(root) || []), c]); }
  const toMe = new Set();
  for (const list of threads.values()){
    const mineAt = list.filter(c => c.user && c.user.login === me).map(c => c.created_at).sort().pop();
    if (mineAt) for (const c of list) if (c.user && c.user.login !== me && c.created_at > mineAt) toMe.add(c.id);
  }
  for (const e of out) if (e.id && toMe.has(e.id)) e.reply_to_me = true;
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// 그 PR에서 내가 답할 차례인 말 — 목록(replies)과 답변 반영(thread)이 같은 기준을 쓴다
function openOf(ev, mode){
  const lastMine = ev.filter(e => e.who === me).map(e => e.at).pop() || null;
  const after = ev.filter(e => e.who !== me && (!lastMine || e.at > lastMine));
  return (mode === 'mine' ? after : after.filter(e => e.reply_to_me || e.mentions_me)).filter(substantive);
}

async function repliesItems(){
  const [mine, commented] = await Promise.all([search(`is:pr is:open author:${me}`), search(`is:pr is:open commenter:${me} -author:${me}`)]);
  const build = mode => async it => {
    const r = repoOf(it), ev = await events(r, it.number);
    const open = openOf(ev, mode);
    if (!open.length) return null;
    const tags = [mode === 'mine' ? '내 PR' : '내 코멘트에 답장'];
    if (open.some(e => e.kind === '변경 요청')) tags.push('변경 요청');
    if (open.some(e => e.mentions_me)) tags.push('나를 부름');
    return { id: it.html_url, title: it.title, url: it.html_url, at: open[0].at, version: open[open.length - 1].at,
      meta: [`${r}#${it.number}`, `안 답한 말 ${open.length}`, [...new Set(open.map(e => e.who))].join(', '), waited(open[0].at)], tags,
      detail: open.slice(-8).map(e => ({ who: e.who, at: e.at, kind: e.path ? `${e.kind} · ${e.path.split('/').pop()}` : e.kind, text: e.text, url: e.url })),
      vars: { repo: r, number: String(it.number), mode } };
  };
  const items = [...await inBatches(mine, build('mine')), ...await inBatches(commented, build('replies'))].filter(Boolean);
  items.sort((a, b) => a.at.localeCompare(b.at));   // 오래 기다린 것 먼저
  return items;
}
if (cmd === 'replies') done({ items: await repliesItems() });

/* ---------- 오늘 정리: 정한 시각이 지난 뒤 처음 가져올 때 하루 한 번, 볼 리뷰 개수를 휴대폰 알림으로 ---------- */
// 기록은 이 컴퓨터에만(<장부 폴더>/.cache/digest.json) — 노트북이 켜져 있는 날 한 번
if (cmd === 'digest'){
  const FILE = path.join(path.dirname(LEDGER), '.cache', 'digest.json');
  const pad = n => String(n).padStart(2, '0'), now = new Date();
  const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, HM = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const at = /^\d{1,2}:\d{2}$/.test(String(opt.at || '').trim()) ? String(opt.at).trim().padStart(5, '0') : '09:30';
  let last = null; try { last = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  const row = d => d && d.day ? [{ id: `digest|${d.day}`, title: `${d.day === TODAY ? '오늘' : d.day.slice(5).replace('-', '/')} ${d.hm} · ${d.title}`, meta: d.lines || [], tags: d.sent ? ['알림 보냄'] : [], url: d.url || '' }] : [];
  if (!opt.force && ((last && last.day === TODAY) || HM < at)) done({ items: row(last), note: last && last.day === TODAY ? '오늘 정리는 보냈어요. 내일 다시 보내요' : `${at}이 지나면 처음 가져올 때 보내요` });
  const [req, rep, mine] = await Promise.all([requestedItems(), repliesItems(), mineItems()]);
  const ready = req.filter(i => !i.tags.includes('초안')), drafts = req.length - ready.length;
  const ok = mine.filter(i => i.tags.includes('승인 받음')).length, no = mine.filter(i => i.tags.some(t => t.startsWith('변경 요청'))).length;
  const n = ready.length + rep.length;
  const oldest = [...ready, ...rep].sort((a, b) => a.at.localeCompare(b.at))[0];
  const lines = [`리뷰할 PR ${ready.length}${drafts ? `(초안 ${drafts} 빼고)` : ''}`, `답할 대화 ${rep.length}`,
    `내 PR ${mine.length}${ok || no ? `(${[ok && `머지 가능 ${ok}`, no && `변경 요청 ${no}`].filter(Boolean).join('·')})` : ''}`];
  if (oldest) lines.push(`제일 오래 기다린 것: ${short(oldest.title, 50)} · ${days(oldest.at)}일`);
  const title = n ? `오늘 볼 리뷰 ${n}개` : ok || no ? '볼 리뷰 없음 · 내 PR 확인' : '오늘 볼 리뷰 없어요';
  const send = !!(n || ok || no);   // 볼 것이 하나도 없는 날은 알림을 보내지 않는다(목록에만 남긴다)
  const rec = { day: TODAY, hm: HM, title, lines, sent: send, url: oldest ? oldest.url : '' };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(rec)); fs.renameSync(tmp, FILE);
  done({ items: row(rec), ...(send ? { notify: { title, text: lines.join(' · ').slice(0, 200) } } : {}) });
}

/* ---------- AI 리뷰: diff → (AI 판정) → decide ---------- */
// 사람이 읽지 않는 파일(잠금 파일·빌드 결과·이미지·스냅숏)은 AI에게도 넘기지 않는다
const SKIP_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|composer\.lock|Cargo\.lock|Gemfile\.lock|poetry\.lock)$|(^|\/)(dist|build|out|coverage|\.next|vendor|node_modules)\/|\.(min\.(js|css)|map|snap|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp4|pdf|zip)$|\.generated\.|(^|\/)__generated__\//i;
const MAX_DIFF = 150000;   // 이보다 크면 앞에서부터 이만큼만 보고, 본 부분만이라고 알린다

// patch에 새 파일 기준 줄 번호를 붙이고, 추가된 줄 범위를 모은다. 지운 줄은 번호 없이 '-'
function annotate(patch){
  const out = [], added = [];
  let n = 0;
  for (const line of String(patch || '').split('\n')){
    const h = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h){ n = Number(h[1]); out.push(line); continue; }
    if (line.startsWith('-')){ out.push(`     │${line}`); continue; }
    if (line.startsWith('\\')) continue;   // "\ No newline at end of file"
    const plus = line.startsWith('+');
    if (plus){ const last = added[added.length - 1]; if (last && last[1] === n - 1) last[1] = n; else added.push([n, n]); }
    out.push(`${String(n).padStart(5)}│${plus ? '+' : ' '}${line.slice(1)}`);
    n++;
  }
  return { text: out.join('\n'), added };
}
const webBase = () => /^api\.github\.com$/i.test(host) ? 'https://github.com' : API.replace(/\/api\/v3$/, '');

// PR의 바뀐 파일을 AI에게 넘길 꼴로 — diff 단계와, 그 결과를 잃은 decide가 같이 쓴다
async function readDiff(){
  const files = [];
  for (let page = 1; page <= 10; page++){ const d = await gh(`/repos/${REPO}/pulls/${NUM}/files`, { per_page: 100, page }); files.push(...d); if (d.length < 100) break; }
  const skipped = [], lines = {}, parts = [];
  let size = 0, truncated = false;
  for (const f of files){
    if (SKIP_RE.test(f.filename)){ skipped.push(f.filename); continue; }
    if (f.status === 'removed'){ parts.push(`### ${f.filename} (지움)`); continue; }
    if (!f.patch){ skipped.push(f.filename); continue; }   // 바이너리이거나 너무 커서 GitHub가 patch를 주지 않은 파일
    const a = annotate(f.patch), block = `### ${f.filename}${f.previous_filename ? ` (이름 바꿈: ${f.previous_filename})` : ''}\n${a.text}`;
    if (size + block.length > MAX_DIFF){ truncated = true; skipped.push(f.filename); continue; }
    size += block.length; parts.push(block); lines[f.filename] = a.added;
  }
  return { skipped, lines, parts, truncated };
}

if (cmd === 'diff'){
  const pr = await gh(`/repos/${REPO}/pulls/${NUM}`);
  const { skipped, lines, parts, truncated } = await readDiff();
  const seen = Object.keys(lines).length;
  const posted = ofPR(loadLedger()).filter(e => e.state === 'posted');
  done({
    _posted: posted.map(e => `- ${e.path}:${e.line} [${e.category}] ${e.title}`).join('\n') || '(없음)',
    summary: `파일 ${seen}개를 봐요 · +${pr.additions} −${pr.deletions}${skipped.length ? ` · ${skipped.length}개 뺌` : ''}${truncated ? ' · 커서 앞부분만' : ''}`,
    head: pr.head.sha, truncated, skipped: skipped.slice(0, 50),
    _diff: parts.join('\n\n') || '(볼 수 있는 코드 변경이 없어요)', _body: short(pr.body, 3000) || '(설명 없음)', _lines: lines
  });
}

const CATS = { security: '보안', logic: '로직 오류', react_hooks: '훅 규칙', memory_leak: '누수', error_handling: '에러 처리', type_safety: '타입 안전성', accessibility: '접근성', performance: '성능', accidental_code: '실수로 넣은 코드' };
const parseJSON = (s, d) => { try { return JSON.parse(String(s)); } catch { return d; } };

// 모델 id → 사람이 읽는 이름(claude-fable-5-2 → Claude Fable 5.2). 모르는 꼴은 그대로 둔다
function modelName(id){
  const s = String(id === true ? '' : id || '').trim().replace(/\[[^\]]*\]$/, ''), cap = w => w[0].toUpperCase() + w.slice(1).toLowerCase();
  const m = s.match(/^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/i);
  if (m) return `Claude ${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  return /^(fable|mythos|opus|sonnet|haiku)$/i.test(s) ? `Claude ${cap(s)}` : s.slice(0, 60);
}
// 서명 이름을 안 적었으면 GitHub 아이디 앞부분 + bot (gil-dong → gil bot)
// 실행기가 모델을 넘겨주지 못했을 때(예전 실행기, 빈 값으로 이어 하기) — pkm 화면에서 고른 AI 모델 이름이라도 쓴다(예: fable → Claude Fable)
const pickedModel = () => { const c = parseJSON((() => { try { return fs.readFileSync(path.join(process.env.PKM_HOME || path.join(os.homedir(), '.pkm-app'), 'runner.json'), 'utf8'); } catch { return ''; } })(), null), a = c && c.ai; return a && (!a.provider || a.provider === 'claude') ? modelName(a.model === 'default' ? '' : a.model) : ''; };
const botName = async () => { const u = await ghSoft('/user'), first = String(u && u.login || '').split(/[-._]/)[0]; return first ? `${first} bot` : '리뷰 봇'; };
// 깨지는 순서(2~3칸)를 GitHub가 그려 주는 mermaid 그림으로 — 마지막 칸(잘못되는 결과)만 붉게. 문법을 깨는 글자는 뺀다.
// 모양은 실제 GitHub 화면에서 재 보고 정했다(2026-12): GitHub는 그림 틀 오른쪽 100px쯤에 확대·이동 버튼을 겹쳐 놓는다.
// 옆으로 늘어놓되 칸마다 두 줄로 접고 글자를 본문 크기(14px)로 맞추면, 18자짜리 세 칸도 버튼에 닿지 않고 틀 높이도 가장 낮다(180px)
const stepsOf = v => (Array.isArray(v) ? v : []).map(x => String(x || '').replace(/["`<>{}\[\]()|#;\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 18).trim()).filter(Boolean).slice(0, 3);
const fold = t => { if (t.length <= 9) return t; let at = -1; for (let i = 1; i < t.length - 1; i++) if (t[i] === ' ' && (at < 0 || Math.abs(i - t.length / 2) < Math.abs(at - t.length / 2))) at = i; return at < 0 ? t : `${t.slice(0, at)}<br/>${t.slice(at + 1)}`; };
const PIC_INIT = '%%{init: {"flowchart":{"nodeSpacing":20,"rankSpacing":24,"diagramPadding":8},"themeVariables":{"fontSize":"14px"}}}%%';
const picture = steps => steps.length < 2 ? '' : ['```mermaid', PIC_INIT, 'flowchart LR', `  ${steps.map((t, k) => `s${k}("${fold(t)}")${k === steps.length - 1 ? ':::bad' : ''}`).join(' --> ')}`,
  '  classDef default fill:#f6f8fa,stroke:#d0d7de,color:#1f2328', '  classDef bad fill:#ffebe9,stroke:#cf222e,color:#82071e', '```'].join('\n');

/* ---------- 그림을 사진(PNG)으로: 깨지는 순서를 그려 GitHub에 올린다 ---------- */
// GitHub는 토큰(API)으로는 그림을 받지 않는다. 코멘트 칸에 그림을 붙여 넣을 때 쓰는 길(/upload/policies/assets)은 로그인한 브라우저에서만 열린다.
// 그래서 이 컴퓨터의 Arc(사내 GitHub에 로그인돼 있는 브라우저)에 AppleScript로 붙어 그 길을 그대로 탄다: PR 화면을 새 탭으로 열고 → 올리고 → 탭을 닫는다.
// macOS가 아니거나 Arc가 없거나 로그인이 풀렸거나 어디서든 실패하면 null — 부르는 쪽이 mermaid 그림으로 올린다(리뷰는 그림 때문에 멈추지 않는다)
const textW = (t, size) => { let w = 0; for (const ch of String(t)){ const c = ch.codePointAt(0); w += (c >= 0xAC00 && c <= 0xD7A3) || (c >= 0x3130 && c <= 0x318F) ? 0.93 : ch === ' ' ? 0.27 : /[A-Za-z0-9]/.test(ch) ? 0.57 : 0.38; } return w * size; };
function stepsSvg(steps){
  const S = 15, PADX = 18, GAP = 44, M = 4, LH = 21, xml = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lay = wrap => { const rows = steps.map(t => (wrap ? fold(t) : t).split('<br/>')), ws = rows.map(r => Math.ceil(Math.max(...r.map(x => textW(x, S)))) + PADX * 2); return { rows, ws, W: ws.reduce((a, b) => a + b, 0) + GAP * (steps.length - 1) + M * 2 }; };
  let L = lay(false); if (L.W > 700) L = lay(true);   // 코멘트 폭(734px)을 넘으면 긴 칸을 두 줄로 접는다
  const lines = Math.max(...L.rows.map(r => r.length)), H = 23 + lines * LH, HH = H + M * 2, o = [];
  let x = M;
  L.rows.forEach((r, i) => { const last = i === steps.length - 1, w = L.ws[i], y0 = M + (H - r.length * LH) / 2 + S * 0.36 + LH / 2;
    o.push(`<rect x="${x}" y="${M}" width="${w}" height="${H}" rx="8" fill="${last ? '#FFEBE9' : '#F6F8FA'}" stroke="${last ? '#CF222E' : '#D0D7DE'}" stroke-width="1.5"/>`);
    r.forEach((t, k) => o.push(`<text x="${x + w / 2}" y="${y0 + k * LH}" font-family="'Apple SD Gothic Neo', 'Helvetica Neue', Helvetica, Arial, sans-serif" font-size="${S}" font-weight="${last ? 700 : 400}" fill="${last ? '#82071E' : '#1F2328'}" text-anchor="middle">${xml(t)}</text>`));
    if (!last){ const ax = x + w + 8, ay = M + H / 2; o.push(`<line x1="${ax}" y1="${ay}" x2="${ax + GAP - 24}" y2="${ay}" stroke="#8C959F" stroke-width="2" stroke-linecap="round"/><polygon points="${ax + GAP - 25},${ay - 6} ${ax + GAP - 25},${ay + 6} ${ax + GAP - 15},${ay}" fill="#8C959F"/>`); }
    x += w + GAP; });
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${L.W * 2}" height="${HH * 2}" viewBox="0 0 ${L.W} ${HH}">\n${o.join('\n')}\n</svg>\n`, width: Math.min(L.W, 700) };
}
// 그림 여러 장을 한 번에 올린다. list: [steps[]], 결과: 같은 순서의 <img …> 글 또는 null
function uploadPictures(list, pageUrl){
  const none = list.map(() => null);
  if (!list.length || process.platform !== 'darwin' || !/^https:\/\//.test(pageUrl)) return none;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-review-pic-')), mark = `rbpic=${crypto.randomBytes(5).toString('hex')}`;
  const osa = (lines, timeout = 30000) => execFileSync('osascript', lines.flatMap(l => ['-e', l]), { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const inTab = body => ['tell application "Arc"', 'set out to "no-tab"', 'repeat with t in tabs of front window', `if (URL of t) contains "${mark}" then`, ...body, 'exit repeat', 'end if', 'end repeat', 'return out', 'end tell'];
  const run = (file, timeout) => osa([`set js to read POSIX file "${file}" as «class utf8»`, ...inTab(['tell t to set out to (execute javascript js)'])], timeout);
  let opened = false;
  try {
    execFileSync('pgrep', ['-x', 'Arc'], { stdio: 'ignore' });   // Arc가 떠 있지 않으면 여기서 그만둔다(새로 띄우지 않는다)
    const pics = list.map((steps, k) => { const g = stepsSvg(steps), f = path.join(dir, `p${k}`); fs.writeFileSync(`${f}.svg`, g.svg);
      execFileSync('sips', ['-s', 'format', 'png', `${f}.svg`, '--out', `${f}.png`], { stdio: 'ignore', timeout: 20000 });
      return { b64: fs.readFileSync(`${f}.png`).toString('base64'), width: g.width, alt: `깨지는 순서: ${steps.join(', ')}` }; });
    osa(['tell application "Arc" to tell front window to make new tab with properties {URL:"' + pageUrl + (pageUrl.includes('?') ? '&' : '?') + mark + '"}']); opened = true;
    const ready = path.join(dir, 'ready.js'), up = path.join(dir, 'up.js'), poll = path.join(dir, 'poll.js');
    fs.writeFileSync(ready, `(function(){return document.querySelector('file-attachment .js-data-upload-policy-url-csrf')?'ready':/\\/login/.test(location.pathname)?'login':'wait'})()`);
    let st = 'wait'; for (let i = 0; i < 20 && st === 'wait'; i++){ execFileSync('sleep', ['1']); st = String(run(ready)).replace(/"/g, ''); }
    if (st !== 'ready') return none;   // 로그인이 풀렸거나 화면이 안 떴다
    // 브라우저가 붙여넣기 때 하는 순서 그대로: 올릴 자리 받기 → 파일 보내기 → 주소 받기
    fs.writeFileSync(up, `(function(){window.__pkmPics={state:'run'};(async function(){try{var fa=document.querySelector('file-attachment'),csrf=fa.querySelector('.js-data-upload-policy-url-csrf').value,repo=fa.getAttribute('data-upload-repository-id'),out=[];
for(const b64 of ${JSON.stringify(pics.map(p => p.b64))}){var bin=atob(b64),u8=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)u8[i]=bin.charCodeAt(i);var file=new File([u8],'review-steps.png',{type:'image/png'});
var fd=new FormData();fd.append('name',file.name);fd.append('size',String(file.size));fd.append('content_type',file.type);fd.append('authenticity_token',csrf);fd.append('repository_id',repo);
var r=await fetch(fa.getAttribute('data-upload-policy-url'),{method:'POST',body:fd,headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'},credentials:'same-origin'});if(!r.ok){out.push(null);continue}
var p=await r.json(),f2=new FormData();if(p.same_origin)f2.append('authenticity_token',p.upload_authenticity_token);for(var k in (p.form||{}))f2.append(k,p.form[k]);f2.append('file',file);
var r2=await fetch(p.upload_url,{method:'POST',body:f2,headers:p.header||{},credentials:p.same_origin?'same-origin':'omit'});var j=null;try{j=await r2.json()}catch(e){}
var href=(j&&j.href)||(p.asset&&p.asset.href)||null;
if(p.asset_upload_url){var f3=new FormData();f3.append('authenticity_token',p.asset_upload_authenticity_token);var r3=await fetch(p.asset_upload_url,{method:'PUT',body:f3,headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'},credentials:'same-origin'});try{var j3=await r3.json();href=(j3&&j3.href)||href}catch(e){}}
out.push((r2.ok||r2.status===204)?href:null)}
window.__pkmPics={state:'done',out:out}}catch(e){window.__pkmPics={state:'done',out:[],error:String(e)}}})();return 'started'})()`);
    fs.writeFileSync(poll, `JSON.stringify(window.__pkmPics||{state:'none'})`);
    run(up);
    let res = { state: 'run' }; for (let i = 0; i < 30 && res.state !== 'done'; i++){ execFileSync('sleep', ['1']); const raw = run(poll); res = parseJSON(parseJSON(raw, raw), {}) || {}; }
    const hrefs = Array.isArray(res.out) ? res.out : [];
    return pics.map((p, k) => /^https:\/\/[^\s"<>]+$/.test(String(hrefs[k] || '')) ? `<img src="${hrefs[k]}" width="${p.width}" alt="${p.alt}">` : null);
  } catch { return none; }
  finally {
    if (opened) try { osa(inTab(['tell t to close'])); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (cmd === 'decide'){
  const verdict = String(opt.verdict || ''), answer = opt.answer == null ? null : String(opt.answer);
  const pick = answer && /^(skip|unskip):[0-9a-f]{10}$/.test(answer) ? answer.split(':') : null;
  if (answer != null && !pick && !['approve', 'approve-quiet', 'done', 'post'].includes(answer)) failWith(`모르는 답이에요: ${answer}`);
  // 검토한 커밋이 비어 왔으면 diff 결과를 잃은 것 — AI도 코드를 못 봤다. 지금 PR 커밋으로 이어 가되 승인은 권하지 않는다
  const blind = !opt.head || opt.head === true;
  const head = blind ? (await gh(`/repos/${REPO}/pulls/${NUM}`)).head.sha : String(opt.head);
  if (!/^[0-9a-f]{7,40}$/.test(head)) failWith('검토한 커밋(--head)이 없어요');
  const raw = parseJSON(opt.findings, []), given = parseJSON(opt.lines, null);
  const lines = given && typeof given === 'object' && Object.keys(given).length ? given : (await readDiff()).lines;
  const inDiff = (p, a, b) => (lines[p] || []).some(([s, e]) => a <= e && b >= s);
  // 장부: 이 PR에 전에 올린 지적은 다시 올리지 않고(같은 파일·분류에 줄이 가깝거나 제목이 같으면 같은 지적), 뺀 것은 뺀 채로 보인다
  const led = loadLedger(), prior = ofPR(led).filter(e => e.state === 'posted');
  const sameAs = (e, f, a) => e.path === f.path && e.category === f.category && (Math.abs(Number(e.line || 0) - a) <= 20 || e.title === short(f.title, 120));
  const fidOf = (f, a, b) => crypto.createHash('sha1').update([REPO, NUM, head, f.path, a, b, f.category, short(f.title, 120)].join('|')).digest('hex').slice(0, 10);
  // 범주 밖·확신이 낮은 것·diff에 없는 파일은 버린다(오탐을 줄인다). 많아도 5개까지
  const strong = (Array.isArray(raw) ? raw : []).filter(f => f && CATS[f.category] && Number(f.confidence) >= 0.8 && lines[f.path]).map(f => {
    const a = Math.max(1, Math.floor(Number(f.start_line) || 1)), b = Math.max(a, Math.floor(Number(f.end_line) || a)); return { f, a, b }; });
  const fresh = strong.filter(x => !prior.some(e => sameAs(e, x.f, x.b) || sameAs(e, x.f, x.a))), again = strong.length - fresh.length;
  // PR에 올릴 글 — 제목 한 줄, 깨지는 순서 그림(mermaid), 원인 한 문장, 고치는 법 한 문장, 그리고 AI가 썼다는 서명. 길게 쓰지 못하게 칸을 나눠 받는다
  // 승인하며 남길 한마디(확인한 것·잘한 점) — AI가 코드를 봤을 때만. 한 문단으로 줄이고 너무 길면 자른다
  const praise = blind ? '' : String(opt.praise === true ? '' : opt.praise || '').replace(/\s+/g, ' ').trim().replace(/^(?:👍\s*)+|(?:\s*👍)+$/gu, '').slice(0, 300);
  const sign = fresh.length || praise ? `${String(opt.bot === true ? '' : opt.bot || '').trim().slice(0, 40) || await botName()} - ${modelName(opt.model) || pickedModel() || 'AI'}` : '';
  const core = (head_, i, pic = picture(i.steps)) => [head_, pic, [i.why, i.fix].filter(Boolean).join('\n\n') || i.legacy].filter(Boolean).join('\n\n');
  const items = fresh.slice(0, 5).map(({ f, a, b }) => {
    const i = { fid: fidOf(f, a, b), f, a, b,
      where: `${f.path}:${a === b ? a : `${a}-${b}`}`, url: `${webBase()}/${REPO}/blob/${head}/${f.path.split('/').map(encodeURIComponent).join('/')}#L${a}${b > a ? `-L${b}` : ''}`,
      tag: CATS[f.category], title: short(f.title, 120), text: short(f.scenario, 400), steps: stepsOf(f.steps), why: short(f.why, 300), fix: short(f.fix, 300), legacy: String(f.comment || '').trim().slice(0, 2000),
      note: inDiff(f.path, a, b) ? '' : '바뀐 줄 밖이에요' };
    return { ...i, copy: `${core(`**${i.title}**`, i)}\n\n<sub>${sign}</sub>` };
  });
  const entryOf = (x, state, more = {}) => ({ id: x.fid, repo: REPO, number: Number(NUM), head, path: x.f.path, line: x.b, start: x.a, category: x.f.category, title: x.title, scenario: x.text, comment: x.copy, state, at: new Date().toISOString(), ...more });
  const put = entries => { const ids = new Set(entries.map(e => e.id)); led.findings = led.findings.filter(e => !ids.has(e.id)).concat(entries); saveLedger(led); };
  // 빼기·다시 넣기 — 내가 뺀 지적도 기록한다(가장 빠른 신호). 적고 나서 다시 묻는다
  if (pick){
    const x = items.find(i => i.fid === pick[1]); if (!x) failWith('그 지적을 찾지 못했어요. 처음부터 다시 검토해 주세요');
    if (pick[0] === 'skip') put([entryOf(x, 'skipped')]); else { led.findings = led.findings.filter(e => e.id !== x.fid); saveLedger(led); }
  }
  const skipped = new Set(led.findings.filter(e => e.state === 'skipped').map(e => e.id));
  const active = items.filter(i => !skipped.has(i.fid)), open = prior.filter(e => !e.outcome);
  const truncated = String(opt.truncated) === 'true', summary = short(opt.summary, 300);
  const rawN = Array.isArray(raw) ? raw.length : 0, dropped = rawN - strong.length;
  // AI는 막아야 한다고 했는데 문제 목록을 읽지 못했다 — 판정이 뒤집히지 않게 승인을 권하지 않는다
  const lost = verdict === 'block' && !rawN;
  const clean = !blind && !lost && (verdict !== 'block' || !items.length) && !open.length;
  // AI가 본 범위 — 사람이 판정을 얼마나 믿을지 정할 수 있게
  const rules = String(opt.rules || '').split('\n').map(x => x.trim()).filter(Boolean).length;
  const seen = [short(opt.scope, 120), rules ? `팀 기준 ${rules}개 함께 봄` : '', dropped > 0 ? `AI가 짚은 ${dropped}개는 확신이 낮거나 바뀐 줄 밖이라 뺌` : '', again > 0 ? `${again}개는 전에 올린 지적이라 뺌` : ''].filter(Boolean).join(' · ');
  // 줄마다: 고르는 동안에는 [빼기]/[다시 넣기], 전에 올린 것은 접어서 아래에
  const rows = (asking, done_ = {}) => [
    ...items.map(i => ({ where: i.where, url: done_[i.fid] || i.url, tag: done_[i.fid] ? '올림' : skipped.has(i.fid) ? '뺌' : i.tag, title: i.title, text: i.text, copy: i.copy, long: i.copy, long_label: '올라갈 글 보기', note: i.note,
      ...(asking && !blind ? { choose: skipped.has(i.fid) ? { value: `unskip:${i.fid}`, label: '다시 넣기' } : { value: `skip:${i.fid}`, label: '빼기' } } : {}) })),
    ...open.map(e => ({ where: `${e.path}:${e.line}`, url: e.url || '', tag: '전에 올림', title: e.title, text: e.scenario, fold: true }))];
  const base = lost
    ? { summary: 'AI 판정을 다 읽지 못했어요', verdict: { tone: 'bad', title: 'AI가 문제가 있다고 했어요', text: `${summary} 짚은 곳 목록을 읽지 못해서 승인을 권하지 않아요. 직접 보고 남겨 주세요.` } }
    : blind
    ? { summary: 'AI가 코드를 못 봤어요', verdict: { tone: 'bad', title: 'AI가 코드를 못 봤어요', text: '바뀐 코드를 가져온 결과가 비어서 AI 판정을 믿을 수 없어요. 직접 리뷰하고 남겨 주세요.' } }
    : clean
    ? { summary: truncated ? '본 부분에는 큰 문제가 없어요' : '큰 문제가 없어요',
        verdict: { tone: 'ok', title: truncated ? '본 부분에는 큰 문제 없음' : '큰 문제 없음', text: `${summary}${truncated ? ' PR이 커서 앞부분만 봤어요.' : ''}` } }
    : items.length
    ? { summary: `문제 ${items.length}개`, verdict: { tone: 'bad', title: `큰 문제 ${items.length}개`, text: summary } }
    : { summary: `전에 올린 지적 ${open.length}개가 남아 있어요`, verdict: { tone: 'bad', title: `전에 올린 지적 ${open.length}개가 아직 열려 있어요`, text: `${summary} 새로 짚을 곳은 없어요. 달린 답글을 확인하고 승인해 주세요.` } };
  if (seen) base.verdict.text = `${base.verdict.text}\nAI가 본 범위: ${seen}`;
  // 한마디는 AI가 짚은 곳을 내가 그대로 둔 채(그래도 승인) 올리지 않는다 — 문제를 짚어 놓고 칭찬을 다는 꼴이 된다
  // 끝에 👍를 붙인다 — 지적이 아니라 좋다는 말인 것이 보이게. 앞에 두면 말보다 기호가 먼저 읽혀 성의 없어 보인다(2026-12-16 받은 의견)
  const note = praise && !lost && !active.length ? `${praise} 👍\n\n<sub>${sign}</sub>` : '';
  const noteRow = note ? [{ where: '승인하며 남길 말', url: '', tag: '한마디', title: `${praise} 👍`, copy: note }] : [];   // 화면에도 올라갈 모양 그대로(👍 포함) 보인다
  const withRows = (asking, done_) => { const f = [...(done_ && done_.quiet ? [] : noteRow), ...(lost || clean && !open.length ? [] : rows(asking, done_))]; return f.length ? { ...base, findings: f, ...(open.length ? { fold_label: '전에 올린 지적' } : {}) } : base; };
  const judged = withRows(false);
  if (answer === 'done'){
    if (active.length) put(active.map(i => entryOf(i, 'manual')));   // 직접 남긴 것은 어느 코멘트인지 몰라 추적하지 않는다
    done({ ...judged, outcome: { title: '직접 리뷰함' } });
  }
  if (answer === 'approve' || answer === 'approve-quiet' || answer === 'post'){
    const pr = await gh(`/repos/${REPO}/pulls/${NUM}`);
    if (pr.state !== 'open') failWith('이미 닫힌 PR이에요');
    if (pr.head.sha !== head) failWith(`검토한 뒤에 새 커밋이 올라왔어요(${head.slice(0, 7)} → ${pr.head.sha.slice(0, 7)}). 다시 검토해 주세요`);
    if (answer !== 'post'){
      const said = answer === 'approve' ? note : '';
      await gh(`/repos/${REPO}/pulls/${NUM}/reviews`, {}, { method: 'POST', body: JSON.stringify({ commit_id: head, event: 'APPROVE', ...(said ? { body: said } : {}) }) });
      if (active.length) put(active.map(i => entryOf(i, 'overruled')));   // AI가 짚었는데 그래도 승인 — 내가 틀렸다고 본 지적
      done({ ...withRows(false, said ? undefined : { quiet: true }), approved: true, outcome: { title: '승인함', text: `${head.slice(0, 7)}에 승인을 남겼어요${said ? ' · 한마디와 서명을 함께 올렸어요' : ''}` } });
    }
    if (blind || !active.length) failWith('올릴 지적이 없어요');
    // 리뷰 한 번에 인라인 코멘트를 묶어 올린다(알림 한 번). 바뀐 줄에 걸치지 않는 지적은 줄에 달 수 없어 리뷰 본문에 적는다
    const place = (p, a, b) => { const rs = lines[p] || [], r = rs.find(([s, e]) => b >= s && b <= e) || rs.find(([s, e]) => a <= e && b >= s); if (!r) return null;
      const line = Math.min(b, r[1]), start = Math.max(a, r[0]); return start < line ? { line, start_line: start, start_side: 'RIGHT' } : { line }; };
    // 그림은 올릴 때만 사진으로 바꾼다(뺀 지적의 그림까지 올리지 않게). 사진으로 못 올린 것은 mermaid 그림 그대로
    const drawn = active.filter(i => i.steps.length >= 2), imgs = String(opt.photos) === 'false' ? [] : uploadPictures(drawn.map(i => i.steps), pr.html_url || '');
    const photo = new Map(drawn.map((i, k) => [i.fid, imgs[k] || null]));
    for (const i of active) if (photo.get(i.fid)) i.copy = `${core(`**${i.title}**`, i, photo.get(i.fid))}\n\n<sub>${sign}</sub>`;
    const photos = active.filter(i => photo.get(i.fid)).length;
    const comments = [], loose = [];
    for (const i of active){ const at = place(i.f.path, i.a, i.b); if (at) comments.push({ path: i.f.path, side: 'RIGHT', ...at, body: i.copy }); else loose.push(i); }
    const body = loose.length ? `${loose.map(i => core(`**${i.title}** (\`${i.where}\`)`, i, photo.get(i.fid) || undefined)).join('\n\n')}\n\n<sub>${sign}</sub>` : '';
    const made = await gh(`/repos/${REPO}/pulls/${NUM}/reviews`, {}, { method: 'POST', what: '리뷰를', body: JSON.stringify({ commit_id: head, event: 'COMMENT', ...(body ? { body } : {}), ...(comments.length ? { comments } : {}) }) });
    // 올렸으면 바로 적는다 — 코멘트 번호를 못 받아도 두 번 올리지 않게. 번호는 그다음에 받아 채운다(못 받으면 판정할 때 본문으로 다시 찾는다)
    const author = pr.user && pr.user.login, entries = active.map(i => entryOf(i, 'posted', { review_id: made.id || null, cid: null, url: made.html_url || '', author, pr_title: short(pr.title, 120), pr_url: pr.html_url || '', inline: !loose.includes(i) }));
    put(entries);
    const got = made.id ? await ghSoft(`/repos/${REPO}/pulls/${NUM}/reviews/${made.id}/comments`, { per_page: 100 }) : null;
    for (const e of entries){ const c = (Array.isArray(got) ? got : []).find(c => c.path === e.path && String(c.body || '').trim() === String(e.comment || '').trim()); if (c) Object.assign(e, { cid: c.id, url: c.html_url || e.url }); }
    put(entries);
    const urls = Object.fromEntries(entries.map(e => [e.id, e.url]));
    done({ ...withRows(false, urls), posted: entries.length, outcome: { title: '리뷰 남김', text: `코멘트 ${entries.length}개를 올렸어요${photos ? ` · 그림 ${photos}개는 사진으로 붙였어요` : drawn.length ? ' · 그림은 mermaid로 붙였어요' : ''}${loose.length ? ` · ${loose.length}개는 바뀐 줄 밖이라 리뷰 본문에 적었어요` : ''}` } });
  }
  const asking = withRows(true), n = active.length;
  const postChoice = n && !blind ? [{ value: 'post', label: `${n}개 리뷰로 올리기`, recommended: true, confirm: `내 이름으로 이 PR에 코멘트 ${n}개를 리뷰 한 번으로 올려요. 팀에 보이는 일이라 되돌리려면 GitHub에서 직접 지워야 해요.` }] : [];
  const allOut = !blind && !lost && items.length && !n && !open.length;   // 짚은 곳을 내가 모두 뺐다 — 승인을 막을 이유가 없다
  done({ ...asking, ask: clean
    ? { question: '승인할까요?', ...(note ? { hint: '승인하면 위 한마디와 서명이 PR에 함께 올라가요' } : {}), inline: true,
        choices: [{ value: 'approve', label: truncated ? '본 부분만 보고 승인' : '승인하기', recommended: !truncated }, ...(note ? [{ value: 'approve-quiet', label: '말 없이 승인' }] : [])] }
    : { question: n && !blind ? '리뷰를 올릴까요?' : '리뷰를 남겨 주세요', ...(n > 1 && !blind ? { hint: '올리지 않을 지적은 [빼기]로 빼요' } : {}), inline: true,
        choices: [...postChoice, { value: 'done', label: '리뷰 남겼어요' }, { value: 'approve', label: allOut ? '승인하기' : '그래도 승인', ...(allOut ? {} : { confirm: blind ? 'AI가 코드를 보지 못했어요. 직접 확인했으면 승인해요.' : open.length && !items.length ? '전에 올린 지적이 아직 열려 있어요. 답글을 확인했으면 승인해요.' : 'AI가 큰 문제로 짚은 곳이 있어요. 직접 확인했으면 승인해요.' }) }] } });
}

/* ---------- 답변 반영: thread → (AI 판단) → plan → worktree → (에이전트 수정) → ship ---------- */
const gitIn = (dir, args, timeout = 120000) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes' } }).trim();
const tryGit = (dir, args) => { try { return gitIn(dir, args); } catch { return null; } };
const gitWhy = e => String(e.stderr || e.message || '').trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
const webHost = () => /^api\.github\.com$/i.test(host) ? 'github.com' : host.replace(/:\d+$/, '');
// origin 주소 → { host, repo: 'owner/name' }
const remoteOf = u => { const m = String(u || '').trim().match(/^(?:ssh:\/\/)?(?:[\w.-]+@)?([\w.-]+)[:/](?:\d+\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/) || String(u || '').trim().match(/^https?:\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/); return m ? { host: m[1].toLowerCase(), repo: m[2] } : null; };

if (cmd === 'thread'){
  const pr = await gh(`/repos/${REPO}/pulls/${NUM}`);
  const mine = pr.user && pr.user.login === me;
  const open = openOf(await events(REPO, NUM), mine ? 'mine' : 'replies').slice(-8);
  if (!open.length) done({ summary: '답할 차례인 말이 없어요', open: false, mine, head: pr.head.sha, branch: pr.head.ref, _comments: [], _context: '(없음)' });
  // 인라인 코멘트는 지금 코드의 그 줄 주변(±25줄)을 함께 넘긴다 — AI가 어떻게 고칠지 제안할 수 있게
  const files = new Map();
  const excerpt = async (p, line) => {
    if (!files.has(p)){
      let text = null;
      try { const r = await fetch(`${API}/repos/${REPO}/contents/${p.split('/').map(encodeURIComponent).join('/')}?ref=${pr.head.sha}`, { headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
        if (r.ok){ const d = await r.json(); if (d && d.encoding === 'base64' && Number(d.size) < 400000) text = Buffer.from(d.content, 'base64').toString('utf8'); } } catch {}
      files.set(p, text);
    }
    const text = files.get(p); if (text == null) return '';
    const L = text.split('\n'), at = Math.max(1, Number(line) || 1), a = Math.max(1, at - 25), b = Math.min(L.length, at + 25);
    return L.slice(a - 1, b).map((x, i) => `${String(a + i).padStart(5)}│${a + i === at ? '▶' : ' '}${x}`).join('\n');
  };
  const comments = [], parts = [], src = {};
  for (const [i, e] of open.entries()){
    const id = `c${i + 1}`, inline = e.kind === '인라인';
    comments.push({ id, type: inline ? 'inline' : 'issue', kind: e.kind, who: e.who, at: e.at, path: e.path || '', line: e.line || null, url: e.url || '', cid: e.cid, root: e.root || null, body: e.body });
    const code = inline && e.path ? await excerpt(e.path, e.line) : '';
    if (code && files.get(e.path) != null){   // AI가 낸 고칠 코드(edits)가 지금 코드에 실제로 있는지, 몇 번째 줄인지 다음 단계가 맞춰 본다
      const L = files.get(e.path).split('\n'), at = Math.max(1, Number(e.line) || 1), a = Math.max(1, at - 25);
      (src[e.path] ||= []).push({ start: a, text: L.slice(a - 1, Math.min(L.length, at + 25)).join('\n') });
    }
    parts.push([`### ${id} · ${e.who} · ${e.kind}${e.path ? ` · ${e.path}${e.line ? `:${e.line}` : ''}` : ''}`, e.body || '(본문 없음)',
      ...(e.hunk ? ['', '코멘트가 달린 diff:', e.hunk] : []), ...(code ? ['', `지금 코드(${e.path}, ▶ = 코멘트가 달린 줄):`, code] : [])].join('\n'));
  }
  done({ summary: `답할 말 ${comments.length}개 · ${[...new Set(comments.map(c => c.who))].join(', ')}`, open: true, mine, head: pr.head.sha, branch: pr.head.ref,
    _comments: comments, _src: src, _context: parts.join('\n\n').slice(0, 60000), _body: short(pr.body, 2000) || '(설명 없음)' });
}

const STANCE = { apply: '반영 제안', reply: '답글 제안', none: '답 불필요' };
if (cmd === 'plan'){
  const answer = opt.answer == null ? null : String(opt.answer);
  const comments = parseJSON(opt.comments, []), items = parseJSON(opt.items, []), mine = String(opt.mine) === 'true';
  if (!Array.isArray(comments) || !comments.length) done({ summary: '답할 차례인 말이 없어요', apply: false, verdict: { tone: 'ok', title: '답할 차례인 말이 없어요', text: '' }, outcome: { title: '답할 말 없음' } });
  const byId = new Map((Array.isArray(items) ? items : []).filter(x => x && x.id).map(x => [String(x.id), x]));
  // 고칠 코드(edits: [{path, before, after}]) → GitHub처럼 지울 줄(-)·넣을 줄(+)로. before가 지금 코드에 있으면 줄 번호를 붙이고, 없으면 그 사실을 알린다
  const src = parseJSON(opt.src, {}) || {};
  const tidy = t => String(t ?? '').replace(/\r/g, '').replace(/^\n+|\s+$/g, '').split('\n').slice(0, 60);
  const locate = (p, before) => { const want = before.map(l => l.trim()).join('\n'); if (!want) return 0;
    for (const x of Array.isArray(src[p]) ? src[p] : []){ const L = String(x.text).split('\n').map(l => l.trim()); for (let i = 0; i + before.length <= L.length; i++) if (L.slice(i, i + before.length).join('\n') === want) return x.start + i; }
    return 0; };
  const editsOf = j => (Array.isArray(j.edits) ? j.edits : []).filter(e => e && typeof e.path === 'string' && e.path.trim() && !/[\n\r]/.test(e.path)).slice(0, 6).map(e => {
    const before = tidy(e.before), after = tidy(e.after).filter((l, i, a) => a.length > 1 || l !== ''); const line = locate(e.path.trim(), before);
    return { path: e.path.trim(), before, after: String(e.after ?? '').trim() ? after : [], line }; }).filter(e => e.before.join('').trim() || e.after.join('').trim());
  const diffOf = edits => edits.map(e => [`--- ${e.path}`, e.line ? `@@ ${e.line}번째 줄부터 @@` : e.before.join('').trim() ? '@@ 지금 코드에서 이 줄을 찾지 못했어요 @@' : '@@ 새로 넣을 줄 @@', ...e.before.filter((l, i, a) => a.join('').trim()).map(l => `-${l}`), ...e.after.map(l => `+${l}`)].join('\n')).join('\n');
  // 내 PR이 아니면 코드를 고칠 수 없다 — 반영 제안은 답글 제안으로 낮춘다
  const rows = comments.map(c => { const j = byId.get(c.id) || {}, st = STANCE[j.stance] ? j.stance : 'reply';
    const stance = st === 'apply' && !(mine && String(j.change || '').trim()) ? 'reply' : st;
    return { c, stance, gist: short(j.gist, 200) || short(c.body, 120), reason: short(j.reason, 400), change: String(j.change || '').trim().slice(0, 1500), reply: String(j.reply || '').trim().slice(0, 1500), edits: stance === 'apply' ? editsOf(j) : [] }; });
  const applies = rows.filter(r => r.stance === 'apply'), replies = rows.filter(r => r.stance === 'reply');
  const confirmOf = n => `AI가 코드를 고쳐 PR 브랜치에 커밋 하나를 올리고, 답변 ${n}개에 커밋 번호와 함께 답글을 달아요. 팀에 보이는 일이라 되돌리려면 직접 되돌려야 해요.`;
  const findings = (ask, picked) => rows.map(r => ({
    // 위에서부터: 한 줄 요약(title) → 판단 한 줄(text) → 바꿀 코드(diff) → 접어 둔 원문·설명(long). 긴 글은 접어서 한눈에 들어오게
    where: r.c.path ? `${r.c.path}${r.c.line ? `:${r.c.line}` : ''}` : r.c.kind, url: r.c.url, tag: picked && picked.has(r.c.id) ? '반영함' : STANCE[r.stance], title: short(r.gist, 90),
    text: r.reason ? `판단: ${short(r.reason, 220)}` : '',
    long: [`${r.c.who}의 말\n${String(r.c.body || '').trim().slice(0, 1200)}`, r.stance === 'apply' && r.change && `고칠 것\n${r.change.slice(0, 900)}`, r.stance === 'apply' && r.reply && `반영한 뒤 달 답글\n${r.reply}`].filter(Boolean).join('\n\n'),
    ...(r.edits.length ? { diff: diffOf(r.edits).slice(0, 8000), ...(r.edits.some(e => !e.line && e.before.join('').trim()) ? { note: '지금 코드와 다를 수 있어요' } : {}) } : {}),
    ...(r.reply && r.stance === 'reply' ? { copy: r.reply } : {}),   // 답글만 달 것은 초안을 바로 복사할 수 있게 밖에 둔다(반영할 것은 접은 칸 안에)
    ...(ask && r.stance === 'apply' && applies.length > 1 ? { choose: { value: `apply:${r.c.id}`, label: '이것만 반영', confirm: confirmOf(1) } } : {}) }));
  const title = [applies.length && `반영할 의견 ${applies.length}개`, replies.length && `답글만 달 것 ${replies.length}개`].filter(Boolean).join(' · ') || '답할 것이 없어요';
  const judged = { summary: title, verdict: { tone: applies.length || replies.length ? 'bad' : 'ok', title, text: short(opt.summary, 300) } };
  if (answer === 'done') done({ ...judged, findings: findings(false), apply: false, outcome: { title: '직접 처리함' } });
  if (answer != null){
    const one = answer.startsWith('apply:') ? answer.slice(6) : null;
    if (answer !== 'apply' && one === null) failWith(`모르는 답이에요: ${answer}`);
    const pick = applies.filter(r => one === null || r.c.id === one);
    if (!pick.length) failWith('반영할 의견이 없어요');
    const todo = pick.map((r, i) => [`${i + 1}. [id: ${r.c.id}] ${r.c.path ? `${r.c.path}${r.c.line ? `:${r.c.line}` : ''}` : '(파일 지정 없음)'} — ${r.c.who}의 의견`, `   의견: ${short(r.c.body, 600)}`, `   고칠 것: ${r.change}`,
      ...r.edits.map(e => `   ${e.path}${e.line ? ` ${e.line}번째 줄부터` : ''}\n     지금:\n${e.before.map(l => `       ${l}`).join('\n') || '       (없음 — 새로 넣는다)'}\n     바꾼 뒤:\n${e.after.map(l => `       ${l}`).join('\n') || '       (지운다)'}`),
      r.reply && `   답글 초안(실제로 반영한 내용에 맞게 고쳐 쓴다): ${r.reply}`].filter(Boolean).join('\n')).join('\n\n');
    done({ ...judged, findings: findings(false, new Set(pick.map(r => r.c.id))), apply: true, ids: pick.map(r => r.c.id).join(','), summary: `의견 ${pick.length}개를 반영해요`,
      _todo: todo, _replies: pick.map(r => ({ id: r.c.id, type: r.c.type, cid: r.c.cid, root: r.c.root, who: r.c.who, url: r.c.url, quote: short(r.c.body, 200), reply: r.reply })) });
  }
  done({ ...judged, findings: findings(true), ask: applies.length
    ? { question: '답변을 반영할까요?', inline: true, choices: [{ value: 'apply', label: applies.length > 1 ? `${applies.length}개 반영하고 답글 달기` : '반영하고 답글 달기', recommended: true, confirm: confirmOf(applies.length) }, { value: 'done', label: '직접 처리할게요' }] }
    : { question: '답글은 직접 남겨 주세요', hint: mine ? '코드를 고쳐 반영할 의견은 없어요. 답글 초안은 [문구 복사]로 가져가요' : '내 PR이 아니라 코드는 고치지 않아요. 답글 초안은 [문구 복사]로 가져가요', inline: true, choices: [{ value: 'done', label: '확인했어요', recommended: true }] } });
}

// 개발 도구 플러그인의 프로젝트 목록 — 이 플러그인의 "저장소 폴더"를 비워 두면 쓴다
function devToolsProjects(){
  const conf = parseJSON((() => { try { return fs.readFileSync(path.join(os.homedir(), '.pkm-app', 'runner.json'), 'utf8'); } catch { return ''; } })(), null);
  for (const prof of Object.values((conf && conf.profiles) || {})){
    const v = prof && prof.plugins && prof.plugins['dev-tools'] && prof.plugins['dev-tools'].settings && prof.plugins['dev-tools'].settings.projects;
    if (v && String(v).trim()) return String(v);
  }
  return '';
}
function localRepo(spec){
  const dirs = [];
  for (const line of String(spec || '').split('\n').map(x => x.trim()).filter(Boolean)){
    const p = home(line);
    if (p.endsWith('/*')){ try { for (const n of fs.readdirSync(p.slice(0, -2))) dirs.push(path.join(p.slice(0, -2), n)); } catch {} }
    else dirs.push(p);
  }
  for (const d of dirs){
    if (!fs.existsSync(path.join(d, '.git'))) continue;
    const r = remoteOf(tryGit(d, ['config', '--get', 'remote.origin.url']));   // 적어 둔 주소 그대로(insteadOf로 바꾸기 전)
    if (r && r.repo.toLowerCase() === REPO.toLowerCase() && r.host === webHost()) return d;
  }
  return null;
}
const wtRoot = () => path.resolve(home(opt.worktrees || '~/.pkm-worktrees/reviews'));

if (cmd === 'worktree'){
  const pr = await gh(`/repos/${REPO}/pulls/${NUM}`);
  if (pr.state !== 'open') failWith('이미 닫힌 PR이에요');
  if (!pr.head.repo || String(pr.head.repo.full_name).toLowerCase() !== REPO.toLowerCase()) failWith('포크에서 올린 PR이라 여기서 커밋을 올릴 수 없어요');
  const branch = String(pr.head.ref);
  const spec = String(opt.projects || '').trim() || devToolsProjects();
  const repo = localRepo(spec);
  if (!repo) failWith(`이 컴퓨터에서 ${REPO} 저장소 폴더를 찾지 못했어요. 플러그인 설정의 "저장소 폴더"에 그 저장소를 받은 폴더를 적어 주세요`);
  try { gitIn(repo, ['fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]); } catch (e) { failWith(`원격을 받지 못했어요(${gitWhy(e)}). 회사망·VPN과 git 로그인을 확인해 주세요`); }
  const base = gitIn(repo, ['rev-parse', `refs/remotes/origin/${branch}`]);
  const wt = path.join(wtRoot(), `${REPO.split('/')[1]}-pr${NUM}`);
  // 지난번에 만든 작업 폴더는 지우고 새로 뗀다 — 반쯤 고친 것이 섞이지 않게(이 폴더는 이 플러그인만 쓴다)
  if (fs.existsSync(wt)){ tryGit(repo, ['worktree', 'remove', '--force', wt]); fs.rmSync(wt, { recursive: true, force: true }); tryGit(repo, ['worktree', 'prune']); }
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  // 브랜치를 체크아웃하지 않고 그 끝 커밋에 떼어 놓는다(detached) — 내가 그 브랜치를 다른 폴더에서 쓰고 있어도 건드리지 않는다
  try { gitIn(repo, ['worktree', 'add', '--detach', wt, base]); } catch (e) { failWith(`작업 폴더를 만들지 못했어요: ${gitWhy(e)}`); }
  // 내 저장소의 node_modules를 이어 둔다 — 에이전트가 설치 없이 타입 검사·린트·테스트를 돌릴 수 있게(올릴 때 이 이음은 바뀐 파일로 세지 않는다)
  let linked = false;
  try { if (fs.existsSync(path.join(repo, 'node_modules')) && !fs.existsSync(path.join(wt, 'node_modules'))){ fs.symlinkSync(path.join(repo, 'node_modules'), path.join(wt, 'node_modules'), 'dir'); linked = true; } } catch {}
  done({ path: wt, branch, base, repo_dir: repo, summary: `${branch} 끝(${base.slice(0, 7)})에서 작업 폴더를 만들었어요${linked ? ' · node_modules 이어 둠' : ''}` });
}

if (cmd === 'ship'){
  const dir = path.resolve(home(opt.dir)), branch = String(opt.branch || ''), base = String(opt.base || '');
  if (!(dir + path.sep).startsWith(wtRoot() + path.sep) || !fs.existsSync(dir)) failWith(`작업 폴더를 찾지 못했어요: ${dir}`);
  if (!branch || !/^[0-9a-f]{7,40}$/.test(base)) failWith('올릴 브랜치와 시작 커밋이 없어요');
  const gitDir = gitIn(dir, ['rev-parse', '--absolute-git-dir']), stateFile = path.join(gitDir, 'pkm-ship.json');
  const state = parseJSON((() => { try { return fs.readFileSync(stateFile, 'utf8'); } catch { return ''; } })(), null) || { posted: {} };
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  if (!state.pushed){
    const dirty = gitIn(dir, ['status', '--porcelain']).split('\n').filter(Boolean).filter(l => l.slice(3).replace(/\/$/, '') !== 'node_modules');   // 이어 둔 node_modules는 뺀다
    if (dirty.length) failWith(`AI가 커밋하지 않은 파일이 ${dirty.length}개 남아 있어요(${dirty.slice(0, 3).map(l => l.slice(3)).join(', ')}). 올리지 않았어요. 작업 폴더: ${dir}`);
    const n = Number(gitIn(dir, ['rev-list', '--count', `${base}..HEAD`]));
    if (!n) failWith('AI가 커밋을 만들지 않았어요. 고칠 것이 없었거나 실패했을 수 있어요. 올리지 않았어요');
    if (tryGit(dir, ['merge-base', '--is-ancestor', base, 'HEAD']) === null) failWith('작업 폴더의 커밋이 PR 브랜치에서 이어지지 않아요. 올리지 않았어요');
    try { gitIn(dir, ['fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]); } catch (e) { failWith(`원격을 받지 못했어요(${gitWhy(e)})`); }
    const tip = gitIn(dir, ['rev-parse', `refs/remotes/origin/${branch}`]);
    if (tip !== base) failWith(`그 사이 PR 브랜치에 새 커밋이 올라왔어요(${base.slice(0, 7)} → ${tip.slice(0, 7)}). 올리지 않았어요. 처음부터 다시 해 주세요`);
    try { gitIn(dir, ['push', 'origin', `HEAD:refs/heads/${branch}`], 240000); } catch (e) { failWith(`push하지 못했어요: ${gitWhy(e)}. 답글은 달지 않았어요`); }
    Object.assign(state, { pushed: true, sha: gitIn(dir, ['rev-parse', 'HEAD']), commits: n }); save();
  }
  const sha = state.sha, shortSha = sha.slice(0, 10);
  // 답글: 인라인은 그 스레드에, 대화·리뷰 본문은 인용을 붙여 PR 대화에. 단 것은 적어 둬서 다시 눌러도 두 번 달지 않는다
  const post = async (p, body) => {
    let r;
    try { r = await fetch(`${API}${p}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' }, body: JSON.stringify({ body }), signal: AbortSignal.timeout(20000) }); }
    catch { throw new Error(`GitHub(${host})에 닿지 않아요`); }
    if (r.status === 401) throw new Error('GitHub 토큰이 맞지 않거나 만료됐어요');
    if (r.status === 403 || r.status === 404) throw new Error('토큰에 코멘트를 남길 권한이 없어요(classic은 repo, fine-grained는 Pull requests 쓰기)');
    if (!r.ok) throw new Error(`GitHub 오류 ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r.json();
  };
  // 답글은 에이전트가 실제로 한 것(--results: [{id, result: done|partial|none, what, reply}])에 맞춘다 — 미리 써 둔 초안은 반영 전의 계획이라 실제와 다를 수 있다.
  // 반영하지 못한 의견에는 '반영했습니다'를 달지 않고, 결과를 받지 못했으면 아무 답글도 달지 않고 초안만 보여 준다(틀린 말을 팀에 남기지 않는다)
  const replies = parseJSON(opt.replies, []), out = [], failed = [], skipped = [];
  const results = parseJSON(opt.results, null), byId = new Map((Array.isArray(results) ? results : []).filter(r => r && r.id).map(r => [String(r.id), r]));
  for (const x of Array.isArray(replies) ? replies : []){
    if (!x || !x.id) continue;
    const res = byId.get(String(x.id)), state_ = res && ['done', 'partial', 'none'].includes(res.result) ? res.result : null;
    if (state_ !== 'done' && state_ !== 'partial'){
      skipped.push(x.id);
      const draft = String((res && res.reply) || x.reply || '').trim();
      out.push({ where: x.who, url: x.url || '', tag: state_ === 'none' ? '반영 못 함' : '답글 직접 확인', title: short(x.quote, 100),
        text: state_ === 'none' ? `이 의견은 코드에 반영하지 못해서 답글을 달지 않았어요.\n${short(res.what, 500)}` : 'AI가 이 의견을 어떻게 처리했는지 받지 못해서 답글을 달지 않았어요. 커밋을 보고 직접 답해 주세요.', ...(draft ? { copy: draft } : {}) });
      continue;
    }
    const text = `${String(res.reply || '').trim() || String(x.reply || '').trim() || '짚어 주신 대로 반영했어요. 꼼꼼히 봐 주셔서 감사해요.'}\n\n반영 커밋: ${shortSha}`;
    try {
      if (!state.posted[x.id]){
        const made = x.type === 'inline' && x.root
          ? await post(`/repos/${REPO}/pulls/${NUM}/comments/${x.root}/replies`, text)
          : await post(`/repos/${REPO}/issues/${NUM}/comments`, `> @${x.who}: ${String(x.quote || '').replace(/\n/g, ' ')}\n\n${text}`);
        state.posted[x.id] = made.html_url || true; save();
      }
      out.push({ where: x.who, url: typeof state.posted[x.id] === 'string' ? state.posted[x.id] : x.url || '', tag: state_ === 'partial' ? '일부 반영 · 답글 남김' : '답글 남김', title: short(x.quote, 100), text: text });
    } catch (e) { failed.push(x.id); out.push({ where: x.who, url: x.url || '', tag: '답글 실패', title: short(x.quote, 100), text: `${e.message}\n달려던 답글:\n${text}`, copy: text }); }
  }
  if (!failed.length){   // 다 끝났으면 작업 폴더를 치운다(남기면 다음에 같은 PR을 할 때 지우고 다시 만든다). 이어 둔 node_modules는 이음만 지운다
    try { const nm = path.join(dir, 'node_modules'); if (fs.lstatSync(nm).isSymbolicLink()) fs.unlinkSync(nm); } catch {}
    const common = tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (common) tryGit(path.dirname(common), ['worktree', 'remove', '--force', dir]);
  }
  const commitUrl = `${webBase()}/${REPO}/pull/${NUM}/commits/${sha}`;
  const posted = out.length - failed.length - skipped.length, rest = failed.length + skipped.length;
  done({ sha, commit_url: commitUrl, summary: `커밋 ${shortSha} 올림 · 답글 ${posted}개${rest ? ` · 직접 볼 것 ${rest}개` : ''}`,
    verdict: { tone: rest ? 'bad' : 'ok', title: rest ? `커밋 ${shortSha}를 올렸고 답글 ${posted}개를 달았어요 · ${rest}개는 직접 답해 주세요` : `커밋 ${shortSha}를 올리고 답글 ${posted}개를 달았어요`,
      text: [`${branch}에 커밋 ${state.commits}개를 올렸어요`, commitUrl, short(opt.checks, 300) && `AI가 돌린 확인: ${short(opt.checks, 300)}`].filter(Boolean).join('\n') },
    findings: out, outcome: { title: rest ? '커밋 올림 · 답글 일부는 직접' : '반영하고 답글 남김', text: shortSha } });
}

/* ---------- 반영 판정: tracked(목록) → track → (AI가 답글 분류) → judge / stats(모아 보기) ---------- */
// 좋아요·싫어요가 없으니, 올린 지적이 받아들여졌는지는 작성자 답글로 판정한다. 줄 바뀜 표시·해결 버튼은 쓰지 않는다(반영된 지적도 줄이 그대로인 경우가 많고, 해결 버튼은 누르지 않는다)
const OUTCOME = { fixed: '반영됨', not_issue: '문제 아님', later: '나중에', duplicate: '중복', unclear: '판단 못 함', ignored: '무시됨', void: '머지 안 됨' };
const AI_OUTCOMES = ['fixed', 'not_issue', 'later', 'duplicate', 'unclear'];

if (cmd === 'tracked'){
  const led = loadLedger(), posted = led.findings.filter(e => e.state === 'posted'), pending = posted.filter(e => !e.outcome);
  const groups = new Map();
  for (const e of pending){ const k = `${e.repo}#${e.number}`; groups.set(k, [...(groups.get(k) || []), e]); }
  let open = 0;
  const items = (await inBatches([...groups.values()], async list => {
    const { repo, number } = list[0], pr = await ghSoft(`/repos/${repo}/pulls/${number}`);
    if (!pr) return null;
    if (pr.state === 'open'){ open++; return null; }
    const at = pr.merged_at || pr.closed_at || pr.updated_at;
    return { id: pr.html_url, title: pr.title, url: pr.html_url, at, version: at,
      meta: [`${repo}#${number}`, pr.user && pr.user.login, `올린 지적 ${list.length}개`, pr.merged_at ? `머지 ${ago(at)}` : `머지 없이 닫힘 ${ago(at)}`].filter(Boolean),
      tags: pr.merged_at ? [] : ['머지 안 됨'], vars: { repo, number: String(number) } };
  })).filter(Boolean).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  done({ items, note: `올린 지적 ${posted.length}개 · 판정 전 ${pending.length}개${open ? ` · 아직 열린 PR ${open}개` : ''}` });
}

if (cmd === 'track'){
  const led = loadLedger(), mine = ofPR(led).filter(e => e.state === 'posted' && !e.outcome);
  const none = (summary, state) => done({ summary, judge: false, state, _entries: [], _threads: '(없음)' });
  if (!mine.length) none('판정할 지적이 없어요', 'none');
  const pr = await gh(`/repos/${REPO}/pulls/${NUM}`);
  if (pr.state === 'open') none('아직 열려 있는 PR이에요. 머지된 뒤에 판정해요', 'open');
  const state = pr.merged_at ? 'merged' : 'closed';
  const rc = [], commits = [];
  for (let page = 1; page <= 5; page++){ const d = await gh(`/repos/${REPO}/pulls/${NUM}/comments`, { per_page: 100, page }); rc.push(...d); if (d.length < 100) break; }
  for (let page = 1; page <= 3; page++){ const d = await gh(`/repos/${REPO}/pulls/${NUM}/commits`, { per_page: 100, page }); commits.push(...d); if (d.length < 100) break; }
  const author = pr.user && pr.user.login, entries = [], parts = [];
  let filled = false;
  for (const [i, e] of mine.entries()){
    // 코멘트 번호를 못 받아 둔 것은 내가 단 첫 코멘트 중 같은 파일·같은 글로 다시 찾는다
    if (!e.cid){ const want = String(e.comment || '').trim(), c = want && rc.find(c => !c.in_reply_to_id && c.user && c.user.login === me && c.path === e.path && String(c.body || '').trim() === want); if (c){ Object.assign(e, { cid: c.id, url: c.html_url || e.url }); filled = true; } }
    const replies = e.cid ? rc.filter(c => c.in_reply_to_id === e.cid && c.user && !(c.user.login !== me && BOT_RE.test(c.user.login))).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))) : [];
    const theirs = replies.filter(c => c.user.login !== me), first = theirs.find(c => c.user.login === author) || theirs[0];
    const after = commits.filter(c => String(c.commit && c.commit.committer && c.commit.committer.date || '') > String(e.at)).length;
    const key = `f${i + 1}`;
    entries.push({ id: e.id, key, replied: theirs.length > 0, after, who: first ? first.user.login : '', reply_url: first ? first.html_url || '' : '', quote: first ? short(first.body, 300) : '', found: !!e.cid });
    if (theirs.length) parts.push([`### ${key} · ${e.path}:${e.line} · ${CATS[e.category] || e.category}`, `내가 올린 지적: ${e.title}`, ...(e.scenario ? [`깨지는 상황: ${e.scenario}`] : []), ...(e.comment ? [`올린 글: ${short(e.comment, 800)}`] : []), '', '달린 답글(시간순):',
      ...replies.map(c => `- ${c.user.login === me ? '나' : c.user.login === author ? '작성자' : c.user.login}: ${String(c.body || '').replace(/\s+/g, ' ').trim().slice(0, 1500)}`), '', `그 뒤 올라온 커밋: ${after}개`].join('\n'));
  }
  if (filled) saveLedger(led);
  const replied = entries.filter(x => x.replied).length;
  done({ summary: state === 'merged' ? `지적 ${entries.length}개 · 답글 달린 것 ${replied}개` : `머지 없이 닫힌 PR이에요 · 지적 ${entries.length}개`, judge: state === 'merged' && replied > 0, state,
    _entries: entries, _threads: parts.join('\n\n').slice(0, 60000) || '(없음)' });
}

if (cmd === 'judge'){
  const entries = parseJSON(opt.entries, []), items = parseJSON(opt.items, []), state = String(opt.state || '');
  if (!Array.isArray(entries) || !entries.length || !['merged', 'closed'].includes(state))
    done({ summary: state === 'open' ? '아직 열려 있는 PR이에요' : '판정할 지적이 없어요', verdict: { tone: 'ok', title: state === 'open' ? '머지된 뒤에 판정해요' : '판정할 지적이 없어요', text: '' }, outcome: { title: '판정할 것 없음' } });
  const byKey = new Map((Array.isArray(items) ? items : []).filter(x => x && x.id).map(x => [String(x.id), x]));
  const led = loadLedger(), now = new Date().toISOString(), rows = [], count = {};
  for (const en of entries){
    const e = led.findings.find(x => x.id === en.id && x.state === 'posted'); if (!e || e.outcome) continue;
    const ai = byKey.get(String(en.key));
    const [outcome, reason] = state !== 'merged' ? ['void', 'PR이 머지 없이 닫혔어요']
      : en.replied ? (ai && AI_OUTCOMES.includes(ai.outcome) ? [ai.outcome, short(ai.reason, 300)] : ['unclear', 'AI가 이 답글의 판정을 내지 못했어요. 답글을 직접 봐 주세요'])
      : !en.found ? ['unclear', '올린 코멘트를 PR에서 찾지 못했어요(리뷰 본문에 적었거나 지워졌어요)']
      : Number(en.after) > 0 ? ['unclear', `답글은 없는데 그 뒤 커밋이 ${en.after}개 있어요. 코드에서 직접 확인해 주세요`] : ['ignored', '답글도 없고 그 뒤 커밋도 없어요'];
    Object.assign(e, { outcome, reason, judged_at: now, ...(en.replied ? { reply_who: String(en.who || ''), reply_url: String(en.reply_url || ''), reply: short(en.quote, 300) } : {}) });
    count[outcome] = (count[outcome] || 0) + 1;
    rows.push({ where: `${e.path}:${e.line}`, url: e.reply_url || e.url || '', tag: OUTCOME[outcome], title: e.title, text: reason });
  }
  saveLedger(led);
  const title = Object.keys(OUTCOME).filter(k => count[k]).map(k => `${OUTCOME[k]} ${count[k]}`).join(' · ') || '새로 판정한 것이 없어요';
  done({ summary: title, verdict: { tone: 'ok', title, text: '' }, ...(rows.length ? { findings: rows } : {}), outcome: { title: '판정 기록함', text: title } });
}

if (cmd === 'stats'){
  const led = loadLedger(), all = led.findings;
  // 반영률 = 반영됨 ÷ 판정이 난 것(반영됨·문제 아님·나중에·중복·무시됨). 판단 못 함·머지 안 됨은 분모에서 뺀다
  const DECIDED = ['fixed', 'not_issue', 'later', 'duplicate', 'ignored'];
  const row = (id, name, list) => {
    const posted = list.filter(e => e.state === 'posted'), n = k => posted.filter(e => e.outcome === k).length, decided = posted.filter(e => DECIDED.includes(e.outcome)).length;
    const st = k => list.filter(e => e.state === k).length;
    const meta = [`올림 ${posted.length}`, posted.filter(e => !e.outcome).length && `판정 전 ${posted.filter(e => !e.outcome).length}`, ...['not_issue', 'later', 'duplicate', 'ignored', 'unclear', 'void'].map(k => n(k) && `${OUTCOME[k]} ${n(k)}`),
      st('skipped') && `내가 뺌 ${st('skipped')}`, st('overruled') && `그래도 승인 ${st('overruled')}`].filter(Boolean);
    // 가장 값진 신호 — '문제 아님'으로 끝난 지적과 그 이유. 팀 리뷰 기준으로 올릴지 내가 정한다
    const detail = posted.filter(e => e.outcome === 'not_issue').sort((a, b) => String(a.judged_at).localeCompare(String(b.judged_at))).slice(-8)
      .map(e => ({ who: e.reply_who || e.author || '', at: e.judged_at, kind: '문제 아님', text: `${e.title} — ${e.reason}${e.reply ? `\n답글: ${e.reply}` : ''}`.slice(0, 2000), url: e.reply_url || e.url || '' }));
    return { id, title: decided ? `${name} · 반영 ${n('fixed')}/${decided}` : `${name} · 판정 전`, meta, detail, version: meta.join('|') + `|${n('fixed')}`, at: posted.map(e => e.judged_at || e.at).sort().pop() || '', _n: posted.length + st('skipped') + st('overruled') };
  };
  const cats = Object.keys(CATS).map(k => row(`cat:${k}`, CATS[k], all.filter(e => e.category === k))).filter(r => r._n).sort((a, b) => b._n - a._n);
  const items = (cats.length ? [row('all', '전체', all), ...cats] : []).map(({ _n, ...r }) => r);
  done({ items, note: '반영률은 분류별로 보세요. 질문에 가까운 지적은 반영되지 않아도 답을 받는 것이 목적이에요' });
}

// 그림 올리기만 따로 해 보는 명령(안 될 때 원인을 가르려고): node reviews.mjs picture --steps='["칸1","칸2"]' --url=<열어 볼 PR 주소>
if (cmd === 'picture'){
  const steps = stepsOf(parseJSON(opt.steps, [])), url = String(opt.url || '');
  if (steps.length < 2) failWith('--steps에 칸을 2~3개 적어 주세요');
  const [img] = uploadPictures([steps], url);
  done(img ? { summary: '그림을 올렸어요', img } : { summary: '그림을 올리지 못했어요. Arc가 떠 있고 그 GitHub에 로그인돼 있는지, 터미널이 Arc를 조작해도 된다고 허락됐는지 봐 주세요', img: null, mermaid: picture(steps) });
}
