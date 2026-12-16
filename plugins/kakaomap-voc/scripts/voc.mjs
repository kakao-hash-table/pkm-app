#!/usr/bin/env node
// 카카오맵 CS 수집기 — 커뮤니티·SNS에서 카카오맵 이야기를 모아 AI가 의견 묶음으로 나누고, 원문 링크는 플러그인 목록에서 바로 연다. 결과는 JSON 한 줄.
// 목록(피드)
//   collect-list · sns-list · clusters-list · hidden-list · paste-list · tidy-list
// 워크플로우
//   collect   디시인사이드 검색·다음/네이버 검색 API·유튜브 Data API → 새 글 저장 → _posts(분류 기다리는 글)
//   sns-prep → (브라우저 단계) → sns-save --result      스레드 검색 화면을 내 로그인으로 본 결과
//   web-prep → (브라우저 단계) → sns-save --via=web     네이버 블로그·카페·지식iN(·구글) 검색 화면을 로그인 없이 본 결과
//   paste-prep --text                                    붙여 넣은 글(앱 리뷰·블라인드·사내 VOC)
//   classify-save --batch --analysis                     AI 분류 → 의견 묶음에 넣기
//   posts --cid · hide --cid [--answer] · tidy-prep · tidy-save --plan
//   redo-list · redo-prep --format                       저장 형식(plugin.md data_format)이 바뀌면 옛 형식으로 나눈 글을 다시 나눈다(목록 redo: yes)
// 공통: [--profile=폴더] [--now=ISO] [--areas=줄] [--days-shown=30]
// 저장: <프로필>/_플러그인/.data/kakaomap-voc/db.json(글·묶음). 노트는 따로 쓰지 않는다
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './engine.mjs';

let argLost = false;
const argValue = v => { const m = /^@file:(\/.+)$/.exec(v); if (!m) return v; try { return fs.readFileSync(m[1], 'utf8'); } catch { argLost = true; return ''; } };
const args = Object.fromEntries(process.argv.slice(3).map(a => a.match(/^--([^=]+)=([\s\S]*)$/)).filter(Boolean).map(m => [m[1], argValue(m[2])]));
const NOW = args.now && !Number.isNaN(Date.parse(args.now)) ? new Date(args.now) : new Date();
const AT = NOW.toISOString();
const TODAY = new Date(+NOW + 9 * 3600000).toISOString().slice(0, 10);   // 한국 날짜
const fail = msg => { throw Object.assign(new Error(msg), { user: true }); };
const blank = v => v == null || !String(v).trim();
const on = v => String(v) === 'true';
const json = (v, what) => { if (blank(v)) fail(`${what}이 비어 있어요. 앞 단계를 다시 해 주세요`); try { return JSON.parse(v); } catch { fail(`${what}을 읽지 못했어요. 앞 단계를 다시 해 주세요`); } };
const int = (v, d, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && String(v ?? '').trim() ? Math.max(lo, Math.min(hi, n)) : d; };

const AREAS = (() => { const a = E.lines(args.areas).map(x => E.str(x, 20)); return a.length >= 2 ? [...new Set([...a, '기타 기능'])] : E.AREAS; })();
const KEYWORDS = () => { const k = E.lines(args.keywords); return k.length ? k : ['카카오맵']; };
const SHOWN_DAYS = int(args['days-shown'], 30, 1, 365);   // 의견 묶음 목록에 보일 기간
const KEEP_DAYS = 120;
// 분류 형식 — plugin.md의 data_format. 분류 프롬프트·영역·종류처럼 나누는 꼴이 바뀌면 그 번호를 올린다. 글마다 나눈 때의 번호(fmt, 없으면 1)를 남긴다
const FORMAT = int(args.format, 1, 1, 9999);   // 이보다 오래된 글은 본문을 지우고 키만 남긴다(다시 모으지 않게)

const here = path.dirname(fileURLToPath(import.meta.url));
const profile = args.profile ? path.resolve(args.profile) : path.resolve(here, '..', '..', '..');   // <프로필>/_플러그인/kakaomap-voc/scripts
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
function writeAtomic(f, t){
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = path.join(path.dirname(f), `.${path.basename(f)}.${process.pid}.tmp`);
  try { fs.writeFileSync(tmp, t); fs.renameSync(tmp, f); } finally { fs.rmSync(tmp, { force: true }); }
}
const DB = path.join(profile, '_플러그인', '.data', 'kakaomap-voc', 'db.json');
const fresh = () => ({ posts: {}, clusters: {}, batches: {}, done: {}, last: null });
const load = () => { const t = read(DB); if (!t) return fresh(); try { return { ...fresh(), ...JSON.parse(t) }; } catch { fail('저장된 기록(db.json)을 읽지 못했어요. 동기화 충돌이 있는지 봐 주세요'); } };
function save(db){
  const old = +NOW - KEEP_DAYS * 86400000;
  for (const p of Object.values(db.posts)) if (p.text && (+new Date(p.at || p.seen) || 0) < old && (+new Date(p.seen) || 0) < old){ p.text = ''; p.title = ''; p.old = true; }
  writeAtomic(DB, JSON.stringify(db) + '\n');
}
let seq = 0;
const newId = db => () => { let id; do id = 'k' + E.sha(`${AT}-${process.pid}-${seq++}`, 7); while (db.clusters[id]); return id; };
const cluster = (db, cid) => E.live(db, cid) || fail('묶음을 찾지 못했어요. 합쳐졌거나 다른 기기에서 아직 동기화되지 않았을 수 있어요');

/* ---------- 바깥 요청 ---------- */
const UA = 'pkm-kakaomap-voc/0.1 (personal CS research)';
const BASE = {
  dc: process.env.KV_DC_BASE || 'https://search.dcinside.com', daum: process.env.KV_DAUM_BASE || 'https://dapi.kakao.com',
  naver: process.env.KV_NAVER_BASE || 'https://openapi.naver.com', yt: process.env.KV_YT_BASE || 'https://www.googleapis.com/youtube/v3'
};
const GAP = Number(process.env.KV_GAP_MS ?? 700);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, headers = {}){
  const r = await fetch(url, { headers: { 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(15000), redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status}`);
  return r;
}
const robotsCache = new Map();
async function allowed(u){
  const { origin, pathname, search } = new URL(u);
  if (!robotsCache.has(origin)) robotsCache.set(origin, await get(`${origin}/robots.txt`).then(r => r.text()).catch(e => /^4\d\d$/.test(e.message) ? '' : null));   // 없음(4xx)은 허용, 못 읽음은 건너뜀
  const t = robotsCache.get(origin);
  return t != null && E.robotsAllowed(t, UA, pathname + search);
}
const keys = { daum: () => process.env.KAKAO_REST_API_KEY, naver: () => process.env.NAVER_CLIENT_ID && process.env.NAVER_CLIENT_SECRET, yt: () => process.env.YOUTUBE_API_KEY };
const kinds = (v, ok) => E.lines(v).map(x => x.toLowerCase()).filter(x => ok.includes(x));

/* ---------- 글 저장과 분류 대기 ---------- */
// 검색 결과(hits)를 새 글로 저장한다. ctx면 키워드 검사를 건너뛴다(카카오맵 영상의 댓글처럼 맥락이 이미 카카오맵인 글)
function store(db, hits, { since = 0, exclude = [], check = true } = {}){
  const kws = KEYWORDS(); let added = 0, skipped = 0;
  for (const h of hits){
    const key = E.keyOf(h.url) || (h.url ? '' : 't:' + E.sha(h.title + '\n' + h.text));
    if (!key || db.posts[key]){ continue; }
    if (since && h.at && +new Date(h.at) < since){ skipped++; continue; }
    if (check && !h.ctx && !E.mentions(`${h.title}\n${h.text}`, kws, exclude)){ skipped++; continue; }
    db.posts[key] = { key, url: /^https?:\/\//.test(h.url || '') ? h.url : '', site: h.site || E.siteOf(h.url), via: h.via || '', board: E.str(h.board, 40), title: E.str(h.title, 200),
      text: String(h.text || '').slice(0, 2000), at: h.at || '', seen: AT, cluster: null, relevant: null, tries: 0 };
    added++;
    if (added >= 300) break;
  }
  return { added, skipped };
}
const pendingOf = db => Object.values(db.posts).filter(p => p.relevant === null).sort((a, b) => a.seen.localeCompare(b.seen) || String(b.at).localeCompare(String(a.at)));
// 분류를 기다리는 글을 AI에게 넘길 꼴로. 번호는 batch 안의 차례
function handOff(db, limit, extra = {}){
  const take = pendingOf(db).slice(0, limit);
  const clusters = Object.values(db.clusters).filter(c => !c.merged && !c.hidden).map(c => ({ id: c.id, area: c.area, type: c.type, title: c.title, n: c.posts.length }))
    .sort((a, b) => b.n - a.n).slice(0, 150);
  const hidden = Object.values(db.clusters).filter(c => !c.merged && c.hidden).map(c => ({ id: c.id, title: c.title })).slice(0, 50);
  let batch = '';
  if (take.length){
    batch = 'b' + E.sha(take.map(p => p.key).join('|') + AT, 10);
    db.batches[batch] = { keys: take.map(p => p.key), at: AT };
    const bs = Object.keys(db.batches); for (const b of bs.slice(0, Math.max(0, bs.length - 20))) delete db.batches[b];
  }
  const posts = take.map((p, i) => `[${i}] (${p.site}${p.board ? ' · ' + p.board : ''} · ${(p.at || p.seen).slice(0, 10)}) ${p.title}\n${E.stripShare(p.text).replace(/\s+/g, ' ').trim().slice(0, 700)}`).join('\n\n');
  save(db);
  const left = pendingOf(db).length - take.length;
  return { has: take.length > 0, batch: batch || '-', count: take.length, today: TODAY, areas: AREAS.join(', '), keywords: KEYWORDS().join(', '),
    _posts: posts, _clusters: JSON.stringify(clusters), _hidden: JSON.stringify(hidden), left, ...extra };
}

/* ---------- 목록 ---------- */
const ready = () => [`디시 검색`, keys.daum() ? '다음' : '', keys.naver() ? '네이버' : '', keys.yt() ? '유튜브' : ''].filter(Boolean);
function collectList(){
  const db = load(), rounds = int(args.rounds, 2, 1, 6), slot = Math.floor(((NOW.getUTCHours() + 9) % 24) / (24 / rounds));
  const missing = [keys.daum() ? '' : '다음(KAKAO_REST_API_KEY)', keys.naver() ? '' : '네이버(NAVER_CLIENT_ID·SECRET)', keys.yt() ? '' : '유튜브(YOUTUBE_API_KEY)'].filter(Boolean);
  const last = db.last ? `지난번 ${new Date(+new Date(db.last.at) + 9 * 3600000).toISOString().slice(5, 16).replace('T', ' ')} · 새 글 ${db.last.added}개` : '아직 모은 적 없어요';
  return { items: [{ id: `collect-${TODAY}-${slot}`, title: `${TODAY} ${rounds > 1 ? `${slot + 1}번째 ` : ''}수집`, meta: [`볼 곳: ${ready().join('·')}`, last, ...(pendingOf(db).length ? [`분류 기다림 ${pendingOf(db).length}개`] : [])],
    detail: missing.length ? [{ kind: '더 넓게 보려면', text: `비밀값을 넣으면 ${missing.join(', ')}도 봐요. 없으면 그곳은 건너뛰어요` }] : [], vars: {} }] };
}
function snsList(){
  if (!snsOn()) return { items: [], note: "설정에서 '스레드 보기'를 켜면 모아요" };
  return { items: [{ id: `sns-${TODAY}`, title: `${TODAY} 스레드 보기`, meta: [`키워드마다 ${int(args.limit, 20, 5, 50)}개까지`, '로그인은 [준비와 설정 › 브라우저 로그인]에서 한 번만'], vars: {} }] };
}
function webList(){
  const sites = webSites();
  if (!sites.length) return { items: [], note: "설정에서 '브라우저로 볼 검색'을 적으면 모아요" };
  return { items: [{ id: `web-${TODAY}`, title: `${TODAY} 검색 보기`, meta: [sites.map(k => WEB[k].name).join('·'), `화면마다 ${int(args.limit, 15, 5, 40)}개까지`, '로그인 없이'], vars: {} }] };
}
const pasteList = () => ({ items: [{ id: 'paste', title: '글 붙여 넣기', meta: ['앱 리뷰·블라인드·사내 VOC처럼 직접 모은 글을 주소와 함께 넣어요'], vars: {} }] });
function item(db, c, s){
  const isNew = +NOW - +new Date(c.created) < 2 * 86400000;
  return { id: c.id, title: `${E.TYPE_ICON[c.type] || ''} ${c.title}`, group: c.area,
    tags: [c.type, ...(isNew ? ['새 의견'] : []), ...(s.day ? [`오늘 +${s.day}`] : [])],
    meta: [`글 ${s.n}개`, `이번 주 +${s.week}`, s.sites.slice(0, 4).join('·')], at: s.recent, version: `${s.n}`,
    sort: { count: s.n, week: s.week, recent: s.recent || null },
    detail: [{ who: '', kind: 'md', text: E.linksMarkdown(s) }],
    vars: { cid: c.id } };
}
function clustersList(){
  const db = load(), rows = E.board(db, NOW, { days: SHOWN_DAYS, areas: AREAS });
  const n = rows.reduce((a, r) => a + r.s.n, 0), wait = pendingOf(db).length;
  return { items: rows.slice(0, 300).map(r => item(db, r.c, r.s)), note: `최근 ${SHOWN_DAYS}일 · 의견 묶음 ${rows.length}개 · 글 ${n}개${wait ? ` · 분류 기다림 ${wait}개` : ''}` };
}
function hiddenList(){
  const db = load();
  return { items: Object.values(db.clusters).filter(c => c.hidden && !c.merged).map(c => ({ id: c.id, title: c.title, meta: [`글 ${c.posts.length}개`, c.area], vars: { cid: c.id }, version: 'h' })) };
}
function tidyList(){
  const db = load(), n = Object.values(db.clusters).filter(c => !c.merged && !c.hidden && c.posts.length).length;
  return { items: n >= 2 ? [{ id: `tidy-${n}`, title: '비슷한 묶음 합치고 이름 다듬기', meta: [`지금 묶음 ${n}개`, db.tidied ? `지난번 ${db.tidied.slice(0, 10)}` : '아직 안 했어요'], vars: {} }] : [] };
}

/* ---------- 모으기 ---------- */
async function collect(){
  const db = load(), kws = KEYWORDS(), exclude = E.lines(args.exclude), days = int(args.days, 3, 1, 30), since = +NOW - days * 86400000, limit = int(args.limit, 60, 5, 120);
  const hits = [], notes = [], count = {};
  const add = (name, xs) => { count[name] = (count[name] || 0) + xs.length; hits.push(...xs); };
  const tryIt = async (name, f) => { try { await f(); } catch (e) { notes.push(`${name}에서 가져오지 못함(${e.message})`); } };
  if (args.dc !== 'false') for (const k of kws) await tryIt('디시인사이드', async () => {
    const u = `${BASE.dc}/post/p/1/sort/latest/q/${E.dcQuery(k)}`;
    if (!(await allowed(u))) return notes.push('디시인사이드 검색은 robots.txt가 막아서 건너뜀');
    await sleep(GAP); add('디시인사이드', E.parseDcSearch(await (await get(u)).text()).map(h => ({ ...h, via: '디시 검색' })));
  });
  if (keys.daum()) for (const kind of kinds(args.daum, ['web', 'blog', 'cafe'])) for (const k of kws) await tryIt(`다음 ${kind}`, async () => {
    await sleep(GAP / 3);
    add('다음', E.parseDaum(await (await get(`${BASE.daum}/v2/search/${kind}?query=${encodeURIComponent(`"${k}"`)}&sort=recency&size=50`, { authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` })).json(), kind));
  });
  if (keys.naver()) for (const kind of kinds(args.naver, ['blog', 'cafearticle', 'kin', 'news'])) for (const k of kws) await tryIt(`네이버 ${kind}`, async () => {
    await sleep(GAP / 3);
    add('네이버', E.parseNaver(await (await get(`${BASE.naver}/v1/search/${kind}.json?query=${encodeURIComponent(k)}&display=100&sort=date`, { 'x-naver-client-id': process.env.NAVER_CLIENT_ID, 'x-naver-client-secret': process.env.NAVER_CLIENT_SECRET })).json(), kind));
  });
  if (keys.yt() && on(args.youtube)) for (const k of kws.slice(0, 2)) await tryIt('유튜브', async () => {
    const key = encodeURIComponent(process.env.YOUTUBE_API_KEY);
    const vids = E.parseYtVideos(await (await get(`${BASE.yt}/search?part=snippet&type=video&order=date&regionCode=KR&relevanceLanguage=ko&maxResults=5&q=${encodeURIComponent(k)}&publishedAfter=${new Date(since).toISOString()}&key=${key}`)).json())
      .filter(v => E.mentions(`${v.title}\n${v.text}`, kws, exclude));
    add('유튜브', vids.map(v => ({ ...v, via: '유튜브 영상' })));
    for (const v of vids) await tryIt('유튜브 댓글', async () => {
      await sleep(GAP / 3);
      add('유튜브', E.parseYtComments(await (await get(`${BASE.yt}/commentThreads?part=snippet&order=time&maxResults=20&textFormat=plainText&videoId=${v.id}&key=${key}`)).json(), v).map(c => ({ ...c, via: '유튜브 댓글', ctx: true })));
    });
  });
  // 미리보기만 있는 글 중 본문을 읽어도 되는 사이트(robots.txt 확인)는 본문을 읽는다
  if (args.body !== 'false'){
    let n = 0;
    for (const h of hits){
      const sel = E.bodySelector(h.url), key = E.keyOf(h.url);
      if (!sel || !key || db.posts[key] || n >= 20 || (h.at && +new Date(h.at) < since)) continue;
      if (!E.mentions(`${h.title}\n${h.text}`, kws, exclude)) continue;
      n++;
      try { if (!(await allowed(h.url))) continue; await sleep(GAP); const body = E.text(E.inner(await (await get(h.url)).text(), sel), 2000); if (body.length > h.text.length) h.text = body; }
      catch { /* 미리보기로 둔다 */ }
    }
  }
  const r = store(db, hits, { since, exclude });
  db.last = { at: AT, added: r.added, notes };
  const where = Object.entries(count).map(([k, v]) => `${k} ${v}`).join(' · ');
  const out = handOff(db, limit);
  return { summary: `새 글 ${r.added}개${where ? ` (${where} 중)` : ''}${notes.length ? ` · 알림 ${notes.length}` : ''}`, notes: notes.join('\n'), ...out,
    ...(out.has ? {} : { verdict: { tone: notes.length && !r.added ? 'bad' : 'ok', title: '새 카카오맵 이야기가 없어요', text: notes.join(' / ') || `볼 곳: ${ready().join('·')}` } }) };
}

/* ---------- SNS(스레드, 내 로그인) ---------- */
// 스레드만 pkm 전용 프로필의 로그인으로 최신순 검색을 읽는다(로그아웃 상태는 인기 글 몇 개뿐). X·인스타그램·블루스카이는 쓰지 않는다.
const THREADS = { hosts: ['www.threads.com', 'threads.com', 'www.threads.net', 'threads.net'], url: k => `https://www.threads.com/search?q=${encodeURIComponent(k)}&serp_type=default&filter=recent` };
const snsOn = () => args.on !== 'false';
function snsPrep(){
  if (!snsOn()) fail("설정에서 '스레드 보기'를 켜 주세요");
  const kws = KEYWORDS().slice(0, 3), limit = int(args.limit, 20, 5, 50), days = int(args.days, 3, 1, 30);
  const targets = kws.map(k => `- 스레드 · "${k}": ${THREADS.url(k)}`).join('\n');
  return { summary: `스레드 · 키워드 ${kws.length}개`, targets, limit, since: new Date(+NOW - days * 86400000 + 9 * 3600000).toISOString().slice(0, 10), keywords: kws.join(', '),
    _browser: { allow: THREADS.hosts, tab: 'sns' } };
}
function snsSave(){
  const r = json(args.result, '브라우저 결과'), db = load(), days = int(args.days, 3, 1, 30), web = args.via === 'web', label = web ? '검색' : 'SNS';
  const hits = (Array.isArray(r.posts) ? r.posts : []).slice(0, 200).filter(p => p && /^https:\/\//.test(String(p.url || ''))).map(p => ({ url: String(p.url), title: E.str(p.title, 200), text: String(p.text || '').slice(0, 2000), at: E.kst(p.at), via: web ? `${E.str(p.site, 20) || '검색'}(내 브라우저)` : 'SNS(내 브라우저)', site: E.siteOf(p.url) }));
  const s = store(db, hits, { since: +NOW - days * 86400000, exclude: E.lines(args.exclude) });
  const blocked = (Array.isArray(r.blocked) ? r.blocked : []).map(b => `${E.str(b && b.site, 20)}: ${E.str(b && b.why, 120)}`).filter(x => x.length > 2);
  db.last = { at: AT, added: s.added, notes: blocked };
  const out = handOff(db, int(args.limit, 60, 5, 120));
  return { summary: `${label} 새 글 ${s.added}개${blocked.length ? ` · 못 본 곳 ${blocked.length}` : ''}`, ...out,
    ...(out.has ? {} : { verdict: { tone: blocked.length ? 'bad' : 'ok', title: `${label}에서 새 카카오맵 이야기가 없어요`, text: blocked.join(' / ') || E.str(r.note, 200) } }) };
}

/* ---------- 검색 화면(구글·네이버, 로그인 없이 내 브라우저로) ---------- */
// 키 발급 없이 더 넓게 — 검색 결과 화면만 읽고 글은 열지 않는다. 이 검색 화면들은 robots.txt가 자동 수집을 막아 두어서,
// 사람이 보듯 내 브라우저로 하루 한 번 몇 화면만 본다(설정에서 끔). 캡차가 뜨면 풀지 않고 넘긴다
const period = days => (days <= 1 ? { g: 'd', n: '1d' } : days <= 7 ? { g: 'w', n: '1w' } : { g: 'm', n: '1m' });
const WEB = {
  google: { name: '구글', hosts: ['www.google.com', 'google.com', 'consent.google.com'], url: (k, d) => `https://www.google.com/search?q=${encodeURIComponent(`"${k}"`)}&tbs=qdr:${period(d).g}&hl=ko&gl=kr&num=30` },
  naver_blog: { name: '네이버 블로그', hosts: ['search.naver.com'], url: (k, d) => `https://search.naver.com/search.naver?ssc=tab.blog.all&query=${encodeURIComponent(k)}&sm=tab_opt&nso=so%3Add%2Cp%3A${period(d).n}` },
  naver_cafe: { name: '네이버 카페', hosts: ['search.naver.com'], url: (k, d) => `https://search.naver.com/search.naver?ssc=tab.cafe.all&query=${encodeURIComponent(k)}&sm=tab_opt&nso=so%3Add%2Cp%3A${period(d).n}` },
  naver_kin: { name: '네이버 지식iN', hosts: ['search.naver.com'], url: (k, d) => `https://search.naver.com/search.naver?ssc=tab.kin.kqna&query=${encodeURIComponent(k)}&sm=tab_opt&nso=so%3Add%2Cp%3A${period(d).n}` } };
const webSites = () => [...new Set(String(args.sites ?? 'naver_blog, naver_cafe, naver_kin').split(/[\s,]+/).filter(k => WEB[k]))];
function webPrep(){
  const sites = webSites();
  if (!sites.length) fail("설정에서 '브라우저로 볼 검색'을 적어 주세요(google, naver_blog, naver_cafe, naver_kin)");
  const kws = KEYWORDS().slice(0, 2), limit = int(args.limit, 15, 5, 40), days = int(args.days, 3, 1, 30);
  const targets = sites.flatMap(k => kws.map(w => `- ${WEB[k].name} · "${w}": ${WEB[k].url(w, days)}`)).join('\n');
  return { summary: `${sites.map(k => WEB[k].name).join('·')} · 키워드 ${kws.length}개`, targets, limit, since: new Date(+NOW - days * 86400000 + 9 * 3600000).toISOString().slice(0, 10), keywords: kws.join(', '),
    _browser: { allow: [...new Set(sites.flatMap(k => WEB[k].hosts))], tab: 'web' } };
}

/* ---------- 붙여 넣기 ---------- */
function pastePrep(){
  const t = String(args.text || '').trim();
  if (t.length < 10) fail('글이 너무 짧아요. 주소와 본문을 함께 붙여 넣어 주세요');
  const db = load(), url = (t.match(/https?:\/\/[^\s<>"')\]]+/) || [''])[0], body = t.replace(url, '').trim();
  const ls = body.split('\n'), multi = ls.length > 1 && ls[0].length <= 100;   // 여러 줄이면 첫 줄을 제목으로
  const s = store(db, [{ url, title: multi ? ls[0] : '', text: multi ? ls.slice(1).join('\n').trim() : body, at: AT, via: '붙여 넣기', site: url ? E.siteOf(url) : '붙여 넣기' }], { check: false });
  if (!s.added && !pendingOf(db).length) return { summary: '이미 넣은 글', has: false, forget: ['글'], verdict: { tone: 'ok', title: '이미 넣은 글이에요', text: '같은 주소의 글은 한 번만 넣어요' } };
  return { summary: `${url ? E.siteOf(url) : '붙여 넣기'} 글 ${t.length.toLocaleString()}자`, forget: ['글'], ...handOff(db, 60) };
}

/* ---------- 분류 저장 ---------- */
function classifySave(){
  const db = load(), b = db.batches[args.batch];
  if (db.done[args.batch]) return { ...db.done[args.batch], summary: `이미 넣었어요 · ${db.done[args.batch].summary}` };
  if (!b) fail('분류할 글 목록을 찾지 못했어요. 수집부터 다시 해 주세요');
  const a = E.normalizeAnalysis(json(args.analysis, '분류 결과'), AREAS), surge = int(args.surge, 5, 2, 100), mk = newId(db);
  const touched = new Map(), dropped = [], answered = new Set(), had = new Set(Object.keys(db.clusters));
  for (const c of a.posts){
    const key = b.keys[c.post], p = key && db.posts[key];
    if (!p || answered.has(key) || p.relevant !== null) continue;
    answered.add(key);
    if (!c.relevant){ Object.assign(p, { relevant: false, why: c.why, cluster: null }); dropped.push(p); continue; }
    if (c.cluster && !E.live(db, c.cluster)) c.cluster = '';
    else if (c.cluster) c.cluster = E.live(db, c.cluster).id;
    const cl = E.place(db, p, c, { at: AT, newId: mk, areas: AREAS });
    if (args.format) p.fmt = FORMAT;
    touched.set(cl.id, (touched.get(cl.id) || 0) + 1);
  }
  for (const k of b.keys){ const p = db.posts[k]; if (p && p.relevant === null && !answered.has(k) && ++p.tries >= 2) Object.assign(p, { relevant: false, why: 'AI가 두 번 답하지 않음' }); }
  for (const p of dropped) p.text = '';   // 상관없는 글은 본문을 남기지 않는다(키는 다시 모으지 않으려고 남김)
  const hot = [...touched].filter(([, n]) => n >= surge).map(([id, n]) => ({ c: db.clusters[id], n })).sort((x, y) => y.n - x.n);
  const findings = [...[...touched].sort((x, y) => y[1] - x[1]).map(([id, n]) => { const c = db.clusters[id], s = E.stats(db, c, NOW);
    return { tag: `${E.TYPE_ICON[c.type] || ''} ${c.type}`, where: c.area, title: c.title, text: `이번에 +${n} · 모두 ${s.n}개${+new Date(c.created) === +NOW ? ' · 새 의견' : ''}` }; }),
    ...dropped.slice(0, 40).map(p => ({ fold: true, tag: '뺌', where: p.site, title: p.title || '(제목 없음)', text: p.why || '카카오맵 의견이 아니에요', ...(p.url ? { url: p.url } : {}) }))];
  const placed = answered.size - dropped.length;
  // 새 의견 알림(자동 수집·SNS에서만 --alert=true). 몰림이 있으면 제목에 함께 적는다 — 결과 하나에 알림 하나
  const alert = on(args.alert) && placed > 0, born = [...touched.keys()].filter(id => !had.has(id)).length;
  const top = [...touched].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([id, n]) => { const c = db.clusters[id]; return `${E.TYPE_ICON[c.type] || ''}${c.title} +${n}`; });
  const notify = alert ? { title: `${hot.length ? '의견이 몰려요 · ' : ''}새 의견 ${placed}개`, text: [born ? `새 묶음 ${born}개` : '', ...top].filter(Boolean).join(', ').slice(0, 200) }
    : hot.length ? { title: '의견이 몰려요', text: hot.slice(0, 3).map(h => `${h.c.title} +${h.n}`).join(', ').slice(0, 200) } : null;
  const out = { summary: `의견 ${placed}개 · 뺀 글 ${dropped.length}개`,
    verdict: { tone: 'ok', title: placed ? `의견 ${placed}개를 묶음 ${touched.size}개에 넣었어요` : '이번 글에는 카카오맵 의견이 없었어요', text: [a.note, '의견 묶음 목록에서 원문 링크를 바로 열 수 있어요'].filter(Boolean).join(' · ') },
    findings: findings.slice(0, 60), fold_label: '카카오맵 의견이 아니라 뺀 글',
    ...(notify ? { notify } : {}) };
  db.done[args.batch] = { summary: out.summary, verdict: out.verdict };
  const ds = Object.keys(db.done); for (const k of ds.slice(0, Math.max(0, ds.length - 50))) delete db.done[k];
  save(db);
  return out;
}

/* ---------- 형식이 바뀌면 다시 나누기 ---------- */
// 다시 나눌 수 있는 글 — 카카오맵 의견으로 넣었고 본문이 남아 있고(오래돼 지운 글·뺀 글은 못 한다) 숨긴 묶음이 아닌 것
const redoable = db => Object.values(db.posts).filter(p => p.relevant === true && p.text && !p.old && (p.fmt || 1) < FORMAT && !(E.live(db, p.cluster) || {}).hidden)
  .sort((a, b) => a.seen.localeCompare(b.seen));
function redoList(){
  const db = load(), n = redoable(db).length, limit = int(args.limit, 60, 5, 120), calls = Math.ceil(n / limit);
  if (!n) return { items: [] };
  return { items: [{ id: `redo-f${FORMAT}`, title: `의견 ${n}개를 새 형식(${FORMAT})으로 다시 나누기`, version: `${n}`, cost: calls,
    meta: [`AI ${calls}번`, `한 번에 ${limit}개씩`], detail: [{ kind: '무엇이 바뀌나요', text: '플러그인이 바뀌어 나누는 꼴(영역·종류·요지)이 달라졌어요. 이전에 나눈 글을 묶음에서 꺼내 새 형식으로 다시 나눠요. 숨긴 묶음과 오래돼 본문을 지운 글은 그대로 둬요' }], vars: {} }] };
}
// 옛 형식 글을 한 번 분량 꺼내 묶음에서 빼고 '분류 기다림'으로 돌린다. AI가 실패해도 다음 수집 때 함께 나눠진다
function redoPrep(){
  const db = load(), limit = int(args.limit, 60, 5, 120), take = redoable(db).slice(0, limit);
  if (!take.length) return { summary: '다시 나눌 글이 없어요', has: false, verdict: { tone: 'ok', title: '모두 지금 형식이에요', text: '' } };
  for (const p of take){
    const c = db.clusters[p.cluster]; if (c){ c.posts = c.posts.filter(k => k !== p.key); c.updated = AT; }
    Object.assign(p, { relevant: null, cluster: null, tries: 0 });
  }
  const out = handOff(db, limit), left = redoable(db).length;
  return { summary: `옛 형식 글 ${take.length}개${left ? ` · 남은 글 ${left}개` : ''}`, ...out };
}

/* ---------- 묶음 보기·숨기기·정리 ---------- */
function posts(){
  const db = load(), c = cluster(db, args.cid), s = E.stats(db, c, NOW);
  return { summary: `글 ${s.n}개`, verdict: { tone: 'ok', title: `${E.TYPE_ICON[c.type] || ''} ${c.title}`, text: `${c.area} · 글 ${s.n}개 · 이번 주 +${s.week} · ${s.sites.join(', ')}` },
    findings: [{ tag: '붙여 넣기용', title: '이 묶음을 아지트·슬랙에 붙여 넣기', copy: E.clusterMarkdown(db, c, NOW), rich: true },
      ...s.posts.slice(0, 40).map(p => ({ where: `${p.site}${p.board ? ' · ' + p.board : ''} · ${(p.at || p.seen).slice(0, 10)}`, ...(p.url ? { url: p.url } : {}), tag: p.type || c.type,
        title: p.gist || p.title || '(제목 없음)', text: p.title && p.gist ? `「${p.title}」` : '', long: E.stripShare(p.text) || '(본문 없음 — 링크에서 보세요)', long_label: '원문 보기' }))] };
}
function hide(){
  const db = load(), c = cluster(db, args.cid);
  if (args.answer === 'show'){ c.hidden = false; save(db); return { summary: '다시 보임', outcome: { title: '다시 보임', text: c.title }, verdict: { tone: 'ok', title: '다시 보이게 했어요', text: c.title } }; }
  if (blank(args.answer)) return { summary: '숨길지 묻기', ask: { question: `'${c.title}' 묶음을 숨길까요?`, hint: '카카오맵 의견이 아닌 묶음이면 숨겨요. 비슷한 글은 다음부터 AI가 빼요. 숨긴 묶음 탭에서 되돌릴 수 있어요', inline: true,
    choices: [{ value: 'yes', label: '숨기기', recommended: true }, { value: 'no', label: '그만두기' }] } };
  if (args.answer !== 'yes') return { summary: '그만뒀어요', outcome: { title: '그대로 둠', text: '' } };
  c.hidden = true; c.updated = AT; save(db);
  return { summary: '숨김', outcome: { title: '숨김', text: c.title }, verdict: { tone: 'ok', title: '숨겼어요', text: c.title } };
}
function tidyPrep(){
  const db = load(), cs = Object.values(db.clusters).filter(c => !c.merged && !c.hidden && c.posts.length);
  if (cs.length < 2) return { summary: '정리할 게 없어요', has: false, verdict: { tone: 'ok', title: '묶음이 아직 적어요', text: '' } };
  const rows = cs.map(c => { const s = E.stats(db, c, NOW); return { id: c.id, area: c.area, type: c.type, title: c.title, n: s.n, gists: [...new Set(s.posts.map(p => p.gist).filter(Boolean))].slice(0, 3) }; })
    .sort((a, b) => a.area.localeCompare(b.area) || b.n - a.n).slice(0, 250);
  return { summary: `묶음 ${rows.length}개`, has: true, areas: AREAS.join(', '), _clusters: JSON.stringify(rows) };
}
function tidySave(){
  const db = load(), plan = E.normalizePlan(json(args.plan, '정리안')), r = E.applyPlan(db, plan, { at: AT, areas: AREAS });
  db.tidied = AT; save(db);
  return { summary: `합침 ${r.merged} · 이름 ${r.renamed}`, verdict: { tone: 'ok', title: r.merged || r.renamed ? `묶음 ${r.merged}개를 합치고 ${r.renamed}개 이름을 다듬었어요` : '고칠 묶음이 없었어요', text: plan.note },
    findings: plan.merges.filter(m => db.clusters[m.into]).map(m => ({ tag: '합침', title: db.clusters[m.into].title, text: m.from.map(f => db.clusters[f] ? db.clusters[f].title : f).join(' · ') })).slice(0, 40) };
}

const CMD = { 'collect-list': collectList, 'sns-list': snsList, 'web-list': webList, 'paste-list': pasteList, 'clusters-list': clustersList, 'hidden-list': hiddenList, 'tidy-list': tidyList,
  'redo-list': redoList, 'redo-prep': redoPrep,
  collect, 'sns-prep': snsPrep, 'sns-save': snsSave, 'web-prep': webPrep, 'paste-prep': pastePrep, 'classify-save': classifySave, posts, hide, 'tidy-prep': tidyPrep, 'tidy-save': tidySave };
async function main(){
  if (argLost) return { error: '앞 단계 결과 파일을 찾지 못했어요(하루가 지나 지워졌을 수 있어요). 앞 단계부터 다시 해 주세요' };
  if (!fs.existsSync(path.join(profile, '_설정.md'))) return { error: `프로필 폴더를 찾지 못했어요: ${profile}` };
  const f = CMD[process.argv[2]];
  return f ? await f() : { error: `모르는 명령이에요: ${process.argv[2]}` };
}
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))){
  let r; try { r = await main(); } catch (e) { r = { error: e.user ? e.message : `처리하다 문제가 생겼어요(${e.message}). 이 단계를 다시 해 주세요` }; }
  process.stdout.write(JSON.stringify(r) + '\n');
}
