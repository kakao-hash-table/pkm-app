#!/usr/bin/env node
// 체험단 — 카카오 선물하기·무신사 체험단을 보고 신청을 맡긴다. 결과는 JSON 한 줄.
// 신청·크롬 조작·수집은 엔진(junhosoft/kakao-trial·musinsa-trial, 큐 주인은 허브의 AI 데일리 서버)이 하고,
// 이 스크립트는 같은 컴퓨터의 데이터 파일을 읽고 엔진 API 에 맡기기만 한다.
// 목록(피드)
//   todo      할 일 — 로그인 풀림·수집 실패·신청 멈춤·신청 못 한 것·후기 쓸 당첨. 새 당첨·문제는 휴대폰 알림, 아침 브리핑도 여기서
//   pick --site=kakao|musinsa   신청할 것 — 아직 신청하지 않은 체험단(분류별 묶음, 추천 먼저)
//   rules     자동 신청 기준 — 사이트 × 분류마다 지금 기준과 숫자
//   results   결과 — 아침 브리핑·신청 진행·당첨·발표 기다림·최근 미당첨·위시 정리
// 워크플로우
//   apply --site --cid [--answer=옵션id]   신청 줄 세우기(사이즈를 골라야 하면 묻는다)
//   retry --site --cid · retry-all --site · resume --site · login --site · open --site · refresh --site
//   rule --site --cat --to=all|kinds|off [--answer=yes]   분류 자동 기준 바꾸기(지금 신청할 것이 생기면 개수를 보이고 한 번 묻는다)
//   auto --site --to=on|off [--answer=yes]               사이트 자동 신청 켜고 끄기
//   unwish --site=kakao [--answer=yes]                    결과 난 체험단을 위시에서 빼기
// 공통: --url=http://127.0.0.1:5290(엔진) --sites=kakao,musinsa --brief-at=09:10
// 테스트용: --profile=폴더 --home-kakao=폴더 --home-musinsa=폴더 --now=ISO
// 저장: 알림·브리핑 기록은 <프로필>/_플러그인/.data/trial-apply/.cache/notes.json(이 컴퓨터만). 자동 기준은 엔진의 config.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from './core.mjs';

const args = Object.fromEntries(process.argv.slice(3).map((a) => a.match(/^--([^=]+)=([\s\S]*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const NOW = args.now && !Number.isNaN(Date.parse(args.now)) ? Date.parse(args.now) : Date.now();
const TODAY = C.dayOf(NOW);
const fail = (msg) => { throw Object.assign(new Error(msg), { user: true }); };
const URL_BASE = (() => { const u = String(args.url || 'http://127.0.0.1:5290').trim().replace(/\/+$/, ''); if (!/^https?:\/\/[^\s]+$/.test(u)) fail(`엔진 주소가 맞지 않아요: ${u}`); return u; })();
const SITES_ON = (() => { const s = String(args.sites || 'kakao,musinsa').split(/[\s,]+/).filter((k) => C.SITES[k]); return s.length ? s : ['kakao', 'musinsa']; })();

const here = path.dirname(fileURLToPath(import.meta.url));
const profile = args.profile ? path.resolve(args.profile) : path.resolve(here, '..', '..', '..');
const CACHE = path.join(profile, '_플러그인', '.data', 'trial-apply', '.cache');
const NOTES = path.join(CACHE, 'notes.json');
const homeOf = (site) => (args[`home-${site}`] ? path.resolve(args[`home-${site}`]) : path.join(os.homedir(), '.config', C.SITES[site].home));

/* ---------- 파일 ---------- */
const readJSON = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeAtomic(f, text){
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = path.join(path.dirname(f), `.${path.basename(f)}.${process.pid}.tmp`);
  try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, f); } finally { fs.rmSync(tmp, { force: true }); }
}
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
function dataOf(site){
  const home = homeOf(site);
  const hist = lines(path.join(home, 'history.jsonl'));
  return {
    home, latest: readJSON(path.join(home, 'track', 'latest.json')), status: readJSON(path.join(home, 'track', 'status.json')),
    config: readJSON(path.join(home, 'config.json')), queue: readJSON(path.join(home, 'queue.json'), { items: [] }), hist,
  };
}
const ctxOf = (d) => ({ applied: C.appliedIds(d.hist), queue: C.queueById(d.queue) });

/* ---------- 엔진 API ---------- */
async function api(site, sub = '', body){
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), body === undefined ? 6000 : 25000);
  let res;
  try {
    res = await fetch(`${URL_BASE}${C.SITES[site].api}${sub}${body === undefined ? '?lite=1' : ''}`, body === undefined ? { signal: ctl.signal }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
  } catch {
    throw Object.assign(new Error('AI 데일리 서버가 꺼져 있어요 — 체험단 신청은 그 서버가 맡아요. 허브가 다시 띄우면 다시 해 주세요'), { user: true, down: true });
  } finally { clearTimeout(t); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) fail(j.error || `엔진이 ${res.status}로 답했어요`);
  return j;
}

/* ---------- 키체인(로그인 정보) ---------- */
// '준비와 설정'에 넣은 아이디·비밀번호를 엔진이 다시 로그인할 때 읽는 맥 키체인 항목과 맞춘다. 값은 출력하지 않는다.
function syncKeychain(site){
  const s = C.SITES[site], id = process.env[s.idEnv], pw = process.env[s.pwEnv];
  if (!id || !pw) return { set: false };
  const sec = (a) => execFileSync('/usr/bin/security', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let acct = null, cur = null;
  try { acct = sec(['find-generic-password', '-s', s.service]).match(/"acct"<blob>="([^"]+)"/)?.[1] ?? null; cur = sec(['find-generic-password', '-s', s.service, '-w']).trimEnd(); } catch {}
  if (acct === id && cur === pw) return { set: true, changed: false };
  for (let i = 0; i < 5; i++) { try { sec(['delete-generic-password', '-s', s.service]); } catch { break; } }
  sec(['add-generic-password', '-U', '-s', s.service, '-a', id, '-w', pw]);
  return { set: true, changed: true };
}

/* ---------- 할 일 ---------- */
const AUTH_TEXT = {
  password: (n) => [`${n} 아이디나 비밀번호가 맞지 않아요`, `'준비와 설정'에 ${n} 아이디·비밀번호를 넣으면 맥 키체인을 맞추고 다시 로그인해요`, ['다시 로그인하기']],
  captcha: (n) => [`맥에서 ${n} 보안문자를 풀어 주세요`, '맥에 크롬 창을 띄워요. 풀고 나면 신청을 이어서 해요', ['맥에 창 띄우기']],
  timeout: (n) => [`${n} 로그인 승인이 오지 않았어요`, '다시 로그인하면 휴대폰 카카오톡으로 승인 요청이 가요(3분 안에)', ['다시 로그인하기']],
};
async function todo(){
  const notes = readJSON(NOTES, null) || {};
  const first = !notes.v;
  const items = [], tell = [];
  const told = (key) => { if (notes.told?.[key]) return true; (notes.told ||= {})[key] = TODAY; return false; };
  let down = false;
  for (const site of SITES_ON) {
    const s = C.SITES[site], d = dataOf(site), n = s.name;
    if (!d.latest && !d.config) continue;
    let st = null;
    try { st = await api(site); } catch (e) { if (e.down) down = true; else throw e; }
    let cred = null;
    try { cred = syncKeychain(site); } catch { items.push({ id: `cred|${site}`, title: `${n} 로그인 정보를 맥 키체인에 넣지 못했어요`, meta: ['맥에서 키체인 접근이 막혀 있는지 봐 주세요'], tags: [n], starts: [] }); }
    if (cred?.changed && st?.auth?.state === 'failed') { try { await api(site, '/login', {}); st.auth = { state: 'checking' }; } catch {} }

    const a = st?.auth || {};
    if (a.state === 'approval') {
      items.push({ id: `auth|${site}`, title: `휴대폰 카카오톡에서 ${n} 로그인을 승인해 주세요`, meta: [`${C.hm(a.deadline)}까지 승인하면 이어서 해요`], tags: [n], starts: [] });
    } else if (a.state === 'failed') {
      const [title, meta, starts] = (AUTH_TEXT[a.kind] || ((x) => [`${x} 다시 로그인해 주세요`, '로그인이 풀려 신청을 멈췄어요', ['다시 로그인하기', '맥에 창 띄우기']]))(n);
      items.push({ id: `auth|${site}`, title, meta: [meta], tags: [n], vars: { site }, starts, version: a.kind || 'failed' });
      if (!told(`auth|${site}|${a.kind}|${TODAY}`)) tell.push({ title, text: meta });
    }

    const col = st?.collect || {}, stat = d.status || {};
    const lastDay = d.latest?.date || '';
    const staleDays = lastDay ? Math.round((Date.parse(TODAY) - Date.parse(lastDay)) / 86400000) : null;
    if (col.state === 'failed' || stat.ok === false) {
      const why = C.humanError(col.reason || stat.error, col.login ?? stat.login);
      const title = `${n} 목록을 모으지 못했어요`;
      items.push({ id: `collect|${site}`, title, meta: [why, lastDay ? `가진 목록은 ${C.md(lastDay)} 것이에요` : '아직 모은 목록이 없어요'], tags: [n], vars: { site },
        starts: (col.login ?? stat.login) === false || /로그인/.test(why) ? ['다시 로그인하기', '지금 다시 모으기'] : ['지금 다시 모으기'], version: stat.at || '' });
      if (!told(`collect|${site}|${stat.at || TODAY}`)) tell.push({ title, text: why });
    } else if (staleDays >= 1 && C.hm(NOW) >= '09:30' && !['running', 'pending'].includes(col.state)) {
      items.push({ id: `stale|${site}`, title: `${n} 목록이 ${staleDays}일 묵었어요`, meta: ['매일 9시에 모아요. 지금 모으면 1~2분 걸려요'], tags: [n], vars: { site }, starts: ['지금 다시 모으기'] });
    }

    const q = st?.queue || {};
    if (q.state === 'paused') {
      const title = q.pauseReason === 'user' ? `${n} 신청을 멈춰 뒀어요` : `${n} 신청이 멈췄어요`;
      const why = q.pauseReason === 'auth' ? '로그인이 풀려 멈췄어요' : q.pauseReason === 'fails' ? '세 번 연달아 실패해 멈췄어요' : '';
      items.push({ id: `paused|${site}`, title, meta: [why, `남은 신청 ${q.remaining ?? 0}개`].filter(Boolean), tags: [n], vars: { site }, starts: ['신청 이어 하기'], version: q.lastActivityAt || '' });
      if (q.pauseReason !== 'user' && !told(`paused|${site}|${q.lastActivityAt || TODAY}`)) tell.push({ title, text: why });
    }
    const failed = (q.items || d.queue.items || []).filter((x) => x.kind === 'apply' && x.status === 'failed');
    if (failed.length) {
      const by = new Map(); for (const x of failed) by.set(x.failReason || '이유 모름', (by.get(x.failReason || '이유 모름') || 0) + 1);
      items.push({ id: `failed|${site}`, title: `${n} 신청 못 한 것 ${failed.length}개`, meta: [...by].sort((x, y) => y[1] - x[1]).slice(0, 2).map(([w, c]) => `${w} ${c}`),
        tags: [n], vars: { site }, starts: ['실패한 것 다시 신청'], version: String(failed.length) });
    }

    const results = d.latest?.results || [];
    const seenWins = new Set(notes.wins?.[site] || []);
    for (const r of results.filter((x) => x.result === 'won')) {
      if (!seenWins.has(String(r.id))) { seenWins.add(String(r.id)); if (!first) tell.push({ title: `당첨됐어요 · ${C.cleanName(r.title)}`, text: `${n}${r.reviewDueAt ? ` · 후기 마감 ${C.md(r.reviewDueAt)}` : ''}` }); }
      if (r.reviewed || (r.reviewDueAt && C.dayOf(r.reviewDueAt) < TODAY)) continue;
      const left = r.reviewDueAt ? Math.round((Date.parse(C.dayOf(r.reviewDueAt)) - Date.parse(TODAY)) / 86400000) : null;
      items.push({ id: `won|${site}|${r.id}`, title: `당첨 · ${C.cleanName(r.title)}`, url: C.SITES[site].linkOf(r) || undefined, tone: 'up',
        meta: [left == null ? '후기 마감 모름' : `후기 마감 ${C.md(r.reviewDueAt)}${left <= 3 ? ` (D-${left})` : ''}`, '후기는 AI 데일리 ✍️에서 써요'], tags: [n, '당첨'], starts: [] });
    }
    (notes.wins ||= {})[site] = [...seenWins];
    if (first) ((notes.lost ||= {})[site] = results.filter((r) => r.result === 'lost').map((r) => String(r.id)));
  }
  if (down) {
    items.unshift({ id: 'engine', title: 'AI 데일리 서버가 꺼져 있어요', meta: ['체험단 신청·로그인은 그 서버가 맡아요. 허브가 다시 띄우면 이어서 해요'], tags: ['엔진'], starts: [] });
    if (!told(`engine|${TODAY}`)) tell.push({ title: 'AI 데일리 서버가 꺼져 있어요', text: '체험단 신청이 멈춰 있어요' });
  }

  // 아침 브리핑 — 정한 시각이 지난 뒤 처음 가져올 때 하루 한 번(알릴 일이 따로 있으면 다음 가져오기로 미룬다)
  const at = /^\d{1,2}:\d{2}$/.test(args['brief-at'] || '') ? args['brief-at'].padStart(5, '0') : '09:10';
  let brief = null;
  if (!first && notes.brief?.day !== TODAY && C.hm(NOW) >= at && !tell.length) {
    const parts = [];
    for (const site of SITES_ON) {
      const d = dataOf(site);
      if (!d.latest) continue;
      const seen = notes.lost?.[site] ? new Set(notes.lost[site]) : null;
      const b = C.briefOf({ day: TODAY, results: d.latest.results || [], lines: d.hist, seenLost: seen, queue: d.queue });
      (notes.lost ||= {})[site] = b.lostIds;
      const stale = d.latest.date && d.latest.date < TODAY ? `목록 ${C.md(d.latest.date)} 것` : '';
      parts.push({ name: C.SITES[site].name, b, stale });
    }
    if (parts.length) { brief = C.briefText(parts); notes.brief = { day: TODAY, at: new Date(NOW).toISOString(), title: brief.title, lines: brief.lines }; }
  }
  notes.v = 1;
  for (const k of Object.keys(notes.told || {})) if (notes.told[k] < C.addDays(TODAY, -14)) delete notes.told[k];
  writeAtomic(NOTES, JSON.stringify(notes));

  const notify = tell.length ? { title: tell.length > 1 ? `체험단 알림 ${tell.length}건` : tell[0].title, text: tell.map((x) => (tell.length > 1 ? `${x.title}${x.text ? ` — ${x.text}` : ''}` : x.text)).join(' / ').slice(0, 200), urgent: false }
    : brief ? { title: brief.title, text: brief.text, urgent: false } : null;
  return { items, ...(notify ? { notify } : {}) };
}

/* ---------- 신청할 것 ---------- */
const STATUS_TAG = { queued: '줄 서는 중', running: '신청하는 중', failed: '신청 못 함' };
function pick(){
  const site = args.site;
  if (!C.SITES[site]) fail('사이트를 골라 주세요(kakao·musinsa)');
  const s = C.SITES[site], d = dataOf(site);
  if (!d.latest) return { items: [], note: `${s.name} 체험단 목록이 아직 없어요. 매일 9시에 모아요` };
  const ctx = ctxOf(d), cfg = d.config || {};
  // 목록이 묵었으면 마감까지 남은 날을 그만큼 줄이고, 이미 마감된 것은 뺀다
  const aged = d.latest.date ? Math.max(0, Math.round((Date.parse(TODAY) - Date.parse(d.latest.date)) / 86400000)) : 0;
  const rows = [];
  for (const i of d.latest.items || []) {
    const st = C.statusOf(i, ctx);
    if (st === 'applied' || st === 'closed') continue;
    if (Number.isFinite(Number(i.daysLeft)) && Number(i.daysLeft) - aged < 0 && st === 'none') continue;
    const q = ctx.queue.get(String(i.id));
    const auto = C.autoNow(site, i, cfg), why = C.autoWhyNow(site, i, cfg);
    const tags = [];
    if (STATUS_TAG[st]) tags.push(STATUS_TAG[st]);
    if (i.firstSeen === d.latest.date && d.latest.date === TODAY) tags.push('새로');
    if (!i.recommend) tags.push(`추천 아님 · ${i.why || '기준 밖'}`);
    else if (auto && st === 'none') tags.push('자동 신청 대상');
    else if (why && st === 'none' && why !== '추천 아님') tags.push(`자동 아님 · ${why}`);
    if (i.needsChoice) tags.push('사이즈 골라야');
    const dl = Number.isFinite(Number(i.daysLeft)) ? Number(i.daysLeft) - aged : NaN;
    rows.push({
      it: {
        id: `${site}|${i.id}`, title: C.cleanName(i.title), url: s.linkOf(i) || undefined, group: s.catOf(i),
        meta: [...(st === 'failed' && q?.failReason ? [q.failReason.split(' — ')[0]] : []), C.won(i.price), Number.isFinite(dl) ? (dl <= 0 ? '오늘 마감' : `D-${dl}`) : '', i.recruit ? `경쟁 ${Math.max(1, Math.round((i.applicants || 0) / i.recruit))}:1` : '', i.announceAt ? `발표 ${C.md(i.announceAt)}` : ''].filter(Boolean),
        tags, vars: { site, cid: String(i.id) }, starts: st === 'none' ? ['신청하기'] : st === 'failed' ? ['다시 신청'] : [], version: st,
      },
      rec: i.recommend ? 0 : 1, st: st === 'failed' ? 0 : st === 'none' ? 1 : 2, dl: Number.isFinite(dl) ? dl : 99, comp: (i.applicants || 0) / Math.max(1, i.recruit || 1),
    });
  }
  const recBy = new Map();
  for (const r of rows) if (!r.rec) recBy.set(r.it.group, (recBy.get(r.it.group) || 0) + 1);
  rows.sort((x, y) => (recBy.get(y.it.group) || 0) - (recBy.get(x.it.group) || 0) || x.it.group.localeCompare(y.it.group, 'ko') || x.st - y.st || x.rec - y.rec || x.dl - y.dl || x.comp - y.comp);
  const head = aged >= 1 ? [{ id: `stale|${site}`, title: `목록이 ${aged}일 묵었어요 — ${C.md(d.latest.date)}에 모은 것이에요`, meta: ['마감이 지난 것은 뺐어요. 다시 모으면 1~2분 걸려요'], tags: [s.name], vars: { site }, starts: ['지금 다시 모으기'] }] : [];
  return { items: [...head, ...rows.map((r) => r.it)] };
}

/* ---------- 자동 신청 기준 ---------- */
function rules(){
  const items = [];
  for (const site of SITES_ON) {
    const s = C.SITES[site], d = dataOf(site);
    if (!d.config) continue;
    const cfg = d.config, ctx = ctxOf(d), on = C.enabledOf(site, cfg), max = C.maxPriceOf(site, cfg);
    const stats = new Map();
    for (const i of d.latest?.items || []) {
      const cat = s.catOf(i), x = stats.get(cat) || { open: 0, auto: 0, kinds: new Set(), rec: 0 };
      if (i.kind && C.kindsOf(cfg).includes(i.kind)) x.kinds.add(i.kind);
      const st = C.statusOf(i, ctx);
      if (st !== 'applied' && st !== 'closed') { x.open++; if (i.recommend) x.rec++; if (C.autoNow(site, i, cfg)) x.auto++; }
      stats.set(cat, x);
    }
    const autoTotal = [...stats.values()].reduce((a, x) => a + x.auto, 0);
    const judgedAny = (d.latest?.items || []).some(C.judged);   // 엔진이 자동 판정을 적기 전(옛 목록)이면 숫자 대신 '다음 수집부터'
    items.push({ id: `auto|${site}`, group: s.name, title: `${s.name} 자동 신청 ${on ? '켜짐' : '꺼짐'}`,
      meta: [`${C.manwon(max)} 이하 · 추천 · 옵션이 정해진 것만`, !judgedAny ? '분류별 숫자는 다음 수집(매일 9시)부터 보여요' : on ? `지금 기준에 맞는 것 ${autoTotal}개(줄 선 것 포함)` : '켜면 매일 9시에 기준에 맞는 것을 신청해요'],
      tags: [on ? '켜짐' : '꺼짐'], vars: { site }, starts: [on ? '자동 신청 끄기' : '자동 신청 켜기'], version: String(on) });
    const cats = [...stats].sort((a, b) => b[1].open - a[1].open || a[0].localeCompare(b[0], 'ko'));
    for (const [cat, x] of cats) {
      const r = C.ruleOf(site, cfg, cat), kindsHere = judgedAny ? [...x.kinds] : null, hasKinds = kindsHere == null || kindsHere.length > 0;
      const starts = site === 'kakao'
        ? { all: ['정한 종류만', '자동 안 함'], kinds: ['전부 자동으로', ...(hasKinds ? ['자동 안 함'] : [])], off: ['전부 자동으로', ...(hasKinds ? ['정한 종류만'] : [])] }[r]
        : { all: ['자동 안 함'], off: ['전부 자동으로'] }[r];
      items.push({ id: `rule|${site}|${cat}`, group: s.name, title: cat,
        meta: [`미신청 ${x.open}${x.rec !== x.open ? ` (추천 ${x.rec})` : ''}`, ...(judgedAny ? [`자동 대상 ${x.auto}`] : [])],
        tags: [C.ruleLabel(site, r, kindsHere)], vars: { site, cat }, starts, version: r });
    }
  }
  return { items };
}

/* ---------- 결과 ---------- */
function results(){
  const notes = readJSON(NOTES, {}) || {};
  const items = [];
  if (notes.brief?.day === TODAY) items.push({ id: `brief|${TODAY}`, title: `오늘 브리핑 · ${C.hm(notes.brief.at)}`, meta: notes.brief.lines || [], tags: ['브리핑'], starts: [] });
  const wins = [], pend = [], lost = [];
  for (const site of SITES_ON) {
    const s = C.SITES[site], d = dataOf(site);
    const q = d.queue || {}, left = (q.items || []).filter((x) => x.kind === 'apply' && ['queued', 'running'].includes(x.status)).length;
    if (left) items.push({ id: `prog|${site}`, title: `${s.name} 신청 ${left}개 줄 서 있어요`, meta: [q.paused ? '멈춰 있어요 — 할 일에서 이어 하기' : '하나씩 신청하고 있어요(건 사이 6~15초)'], tags: [s.name], starts: [] });
    for (const r of d.latest?.results || []) {
      const base = { title: C.cleanName(r.title), url: s.linkOf(r) || undefined, tags: [s.name], starts: [] };
      if (r.result === 'won') wins.push({ ...base, id: `won|${site}|${r.id}`, title: `당첨 · ${base.title}`, tone: 'up', meta: [r.reviewed ? '후기 씀' : r.reviewDueAt ? `후기 마감 ${C.md(r.reviewDueAt)}` : '후기 마감 모름', r.announceAt ? `발표 ${C.md(r.announceAt)}` : ''].filter(Boolean), _k: r.wonFirstSeen || '' });
      else if (r.result === 'pending') pend.push({ ...base, id: `pend|${site}|${r.id}`, group: '발표 기다림', meta: [r.announceAt ? `발표 ${C.md(r.announceAt)}` : '발표일 모름', r.appliedAt ? `신청 ${C.md(r.appliedAt)}` : ''].filter(Boolean), _k: C.dayOf(r.announceAt) || '9' });
      else if (r.result === 'lost' && C.dayOf(r.announceAt) >= C.addDays(TODAY, -14)) lost.push({ ...base, id: `lost|${site}|${r.id}`, group: '미당첨 · 최근 2주', meta: [r.announceAt ? `발표 ${C.md(r.announceAt)}` : ''].filter(Boolean), _k: C.dayOf(r.announceAt) });
    }
    if (s.unwish) {
      const n = (d.latest?.results || []).filter((r) => r.result !== 'pending' && r.wished !== false).length;
      if (n) items.push({ id: `unwish|${site}`, title: `결과 난 ${s.name} 체험단 ${n}개가 위시에 남아 있어요`, meta: ['신청할 때 친구 공개 위시에 담겼어요. 빼도 결과는 그대로예요'], tags: [s.name], vars: { site }, starts: ['위시에서 빼기'], version: String(n) });
    }
  }
  wins.sort((a, b) => b._k.localeCompare(a._k));
  pend.sort((a, b) => a._k.localeCompare(b._k));
  lost.sort((a, b) => b._k.localeCompare(a._k));
  for (const x of [...wins, ...pend, ...lost]) { delete x._k; items.push(x); }
  return { items };
}

/* ---------- 워크플로우 ---------- */
const siteArg = () => { const s = args.site; if (!C.SITES[s]) fail('어느 사이트인지 모르겠어요 — 목록을 새로 고친 뒤 다시 눌러 주세요'); return s; };
const done = (title, text = '', extra = {}) => ({ summary: title, verdict: { tone: 'ok', title, text }, outcome: { title, text: '' }, ...extra });
const REFRESH = { settings_patch: {} };   // 목록을 바로 다시 가져오게(설정은 그대로)
function itemOf(site, cid){
  const d = dataOf(site), i = (d.latest?.items || []).find((x) => String(x.id) === String(cid));
  if (!i) fail('이 체험단이 지금 목록에 없어요 — 모집이 끝났을 수 있어요');
  return { d, i };
}
async function apply(){
  const site = siteArg(), cid = String(args.cid || '');
  if (!C.SITES[site].idRe.test(cid)) fail('체험단 번호가 맞지 않아요 — 목록을 새로 고친 뒤 다시 눌러 주세요');
  const { i } = itemOf(site, cid);
  let optionId = null;
  if (i.needsChoice && (i.options || []).length > 1) {
    const a = String(args.answer || '');
    const opt = i.options.find((o) => String(o.id) === a);
    if (!opt) return { ask: { question: `${C.cleanName(i.title).slice(0, 40)} — 받을 옵션을 골라 주세요`, choices: i.options.slice(0, 20).map((o) => ({ value: String(o.id), label: String(o.value).slice(0, 60) })), inline: true } };
    optionId = opt.id;
  }
  const r = await api(site, '/apply', { items: [{ id: cid, ...(optionId != null ? { optionId } : {}) }] });
  const res = r.result || {};
  if (!res.added) return done('이미 신청했거나 줄에 있어요', '', REFRESH);
  return done('신청 줄에 세웠어요', '5초 뒤부터 차례로 신청해요. 결과는 이 목록과 할 일에서 보여요', REFRESH);
}
async function retry(ids){
  const site = siteArg();
  const r = await api(site, '/retry', { ids });
  const n = r.result?.retried ?? 0;
  return n ? done(`${n}개를 다시 줄 세웠어요`, '차례로 다시 신청해요', REFRESH) : done('다시 할 것이 없어요', '이미 다시 했거나 줄에서 빠졌어요', REFRESH);
}
async function retryAll(){
  const site = siteArg();
  const st = await api(site);
  const ids = (st.queue?.items || []).filter((x) => x.kind === 'apply' && x.status === 'failed').map((x) => x.id);
  if (!ids.length) return done('다시 할 것이 없어요', '', REFRESH);
  return retry(ids);
}
async function simple(sub, ok, no){
  const site = siteArg();
  const r = await api(site, sub, {});
  return r.result === false || r.result?.started === false ? done(no, '', REFRESH) : done(ok, '', REFRESH);
}
async function rule(){
  const site = siteArg(), cat = String(args.cat || ''), to = String(args.to || '');
  if (!cat || !['all', 'kinds', 'off'].includes(to) || (site !== 'kakao' && to === 'kinds')) fail('바꿀 기준이 맞지 않아요 — 목록을 새로 고친 뒤 다시 눌러 주세요');
  const d = dataOf(site); if (!d.config) fail('엔진 설정 파일(config.json)이 없어요');
  return change(site, d, C.withRule(site, d.config, cat, to), (i) => C.SITES[site].catOf(i) === cat,
    { all: `${cat} — 전부 자동으로 바꿨어요`, kinds: `${cat} — 정한 종류만 자동으로 바꿨어요`, off: `${cat} — 자동 신청을 껐어요` }[to], cat);
}
async function auto(){
  const site = siteArg(), on = args.to === 'on';
  const d = dataOf(site); if (!d.config) fail('엔진 설정 파일(config.json)이 없어요');
  return change(site, d, C.withEnabled(site, d.config, on), () => true, `${C.SITES[site].name} 자동 신청을 ${on ? '켰어요' : '껐어요'}`, '');
}
// 기준을 바꾸고, 새로 대상이 된 것은 바로 줄 세운다(되돌릴 수 없는 신청이라 개수를 보이고 한 번 묻는다 — A2·P9)
async function change(site, d, next, inScope, title, cat){
  const ctx = ctxOf(d);
  const fresh = (d.latest?.items || []).filter((i) => inScope(i) && C.statusOf(i, ctx) === 'none' && !C.autoNow(site, i, d.config) && C.autoNow(site, i, next));
  if (fresh.length && args.answer !== 'yes') {
    return { ask: { question: `${cat ? `${cat}에서 ` : ''}지금 기준에 맞는 ${fresh.length}개를 바로 신청하고, 앞으로 새로 오는 것도 매일 9시에 저절로 신청해요`,
      choices: [{ value: 'yes', label: `바꾸고 ${fresh.length}개 신청하기`, recommended: true }], inline: true } };
  }
  writeAtomic(path.join(d.home, 'config.json'), `${JSON.stringify(next, null, 2)}\n`);
  if (!fresh.length) return done(title, '다음 수집(매일 9시)부터 이 기준으로 신청해요', REFRESH);
  let added = 0;
  try { added = (await api(site, '/apply', { items: fresh.map((i) => ({ id: String(i.id) })) })).result?.added ?? 0; }
  catch (e) { return { ...done(title, ''), error: `기준은 바꿨는데 줄 세우지 못했어요 — ${e.message}`, ...REFRESH }; }
  return done(title, `${added}개를 신청 줄에 세웠어요`, REFRESH);
}
async function unwish(){
  const site = siteArg();
  if (!C.SITES[site].unwish) fail(`${C.SITES[site].name} 체험단은 위시에 담지 않아요`);
  const d = dataOf(site);
  const ids = (d.latest?.results || []).filter((r) => r.result !== 'pending' && r.wished !== false).map((r) => String(r.id)).slice(0, 1000);
  if (!ids.length) return done('뺄 것이 없어요', '', REFRESH);
  if (args.answer !== 'yes') return { ask: { question: `결과 난 체험단 ${ids.length}개를 친구 공개 위시에서 빼요. 발표를 기다리는 것은 그대로 둬요`, choices: [{ value: 'yes', label: `${ids.length}개 위시에서 빼기`, recommended: true }], inline: true } };
  const r = await api(site, '/unwish', { ids });
  return done(`위시에서 ${r.result?.queued ?? 0}개를 빼는 중이에요`, '30개씩 차례로 빼요. 신청이 먼저예요', REFRESH);
}

const CMD = {
  todo, pick, rules, results, apply,
  retry: () => retry([String(args.cid || '')]), 'retry-all': retryAll,
  resume: () => simple('/queue/resume', '신청을 이어서 해요', '이어 할 신청이 없어요'),
  login: () => simple('/login', '다시 로그인하는 중이에요', '지금은 로그인할 수 없어요 — 잠시 뒤 다시 눌러 주세요'),
  open: () => simple('/open', '맥에 크롬 창을 띄웠어요', '창을 띄우지 못했어요 — 신청이 도는 중이면 멈춘 뒤에 해 주세요'),
  refresh: () => simple('/refresh', '목록을 모으기 시작했어요', '이미 모으는 중이거나 로그인하는 중이에요'),
  rule, auto, unwish,
};
async function main(){
  if (!fs.existsSync(path.join(profile, '_설정.md')) && !args.profile) return { error: `프로필 폴더를 찾지 못했어요: ${profile}` };
  const f = CMD[process.argv[2]];
  return f ? f() : { error: `모르는 명령이에요: ${process.argv[2]}` };
}
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  let r, code = 0;
  try { r = await main(); if (r && r.error) code = 1; }
  catch (e) { code = 1; r = { error: e.user ? e.message : `처리하다 문제가 생겼어요(${e.message}). 다시 해 주세요`, ...(e.down ? { retry: true } : {}) }; }
  process.stdout.write(`${JSON.stringify(r)}\n`);
  process.exitCode = code;
}
