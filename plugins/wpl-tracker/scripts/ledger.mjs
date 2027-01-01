#!/usr/bin/env node
// 판 장부 — 판마다 한 줄. 네 곳에 흩어진 기록을 (테이블·시각)과 판 번호로 묶어 한곳에 둔다.
//   r 트래커가 받은 판 결과(손익·운·레이크·블라인드) · o 게임 컴퓨터의 핸드 원본(HandHistory/cache) · d 판단 기록(aof-logs/판단-날짜.jsonl) · l 실시간 판 기록(live-hands.jsonl)
//   받은 것(.cache/ledger/<종류>/<날짜>.jsonl) → 날짜별 장부: 이틀 안은 .cache/ledger/day/<날짜>.jsonl.gz, 그보다 지난 날은 ledger/<날짜>.jsonl.gz (한 번 써 두고 커밋)
//   node ledger.mjs update --host= --dir= [--profile=] [--score]   게임 컴퓨터에서 새로 생긴 것만 받아 장부에 더함(그 컴퓨터는 읽기만). wpl.mjs 의 이음이가 10분마다 부름
// 한 줄: { a 계정, t 테이블, ms, id 판번호, lv, bb, n 인원, net(bb), lu [상대|[상대들], bb, 내 승률], rake, tev, st, vs {상대: bb}, me [자리,패,행동], o [[상대,자리,행동,패,몫bb]], lk [상대,운,내 레이크,상대 레이크], dec {판단} }
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fillLuck, missedOf, othersNet, unsteal } from './settle.mjs';

const DAY = 864e5, KST = 9 * 36e5, KINDS = ['r', 'o', 'd', 'l'];
export const kstDay = ms => new Date(ms + KST).toISOString().slice(0, 10);
export const kstText = ms => new Date(ms + KST).toISOString().slice(0, 19).replace('T', ' ');
export const atMs = at => Date.parse(String(at).replace(/\//g, '-').replace(' ', 'T') + '+09:00');
const lines = t => { const out = []; for (const l of t.split('\n')) if (l) try { out.push(JSON.parse(l)); } catch {} return out; };
const readT = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const writeAs = (f, b) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, b); fs.renameSync(t, f); };

export function open(DATA) {
  const RAW = path.join(DATA, '.cache', 'ledger'), OLD = path.join(DATA, 'ledger'), OPEN = path.join(RAW, 'day'), STATE = path.join(RAW, 'state.json'), MISSED = path.join(RAW, 'missed.json');
  const readGz = f => { try { return lines(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  const L = {
    RAW, OLD, STATE, MISSED,
    state: () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } },
    save: s => writeAs(STATE, JSON.stringify(s)),
    append(kind, rows) {   // rows: [[날짜, 값], …]
      const by = {}; for (const [day, v] of rows) (by[day] ||= []).push(JSON.stringify(v));
      for (const [day, a] of Object.entries(by)) { const f = path.join(RAW, kind, `${day}.jsonl`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, a.join('\n') + '\n'); }
      return Object.keys(by);
    },
    raw: (kind, day) => lines(readT(path.join(RAW, kind, `${day}.jsonl`))),
    rawDays: () => [...new Set(KINDS.flatMap(k => { try { return fs.readdirSync(path.join(RAW, k)); } catch { return []; } }).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).map(f => f.slice(0, 10)))].sort(),
    day: day => readGz(path.join(OPEN, `${day}.jsonl.gz`)) || readGz(path.join(OLD, `${day}.jsonl.gz`)) || [],
    days: () => [...new Set([OPEN, OLD].flatMap(d => { try { return fs.readdirSync(d); } catch { return []; } }).filter(f => f.endsWith('.jsonl.gz')).map(f => f.slice(0, 10)))].sort(),
    put(day, rows, closed) {
      const b = zlib.gzipSync(rows.map(r => JSON.stringify(r)).join('\n') + '\n', { level: 9 }), f = path.join(closed ? OLD : OPEN, `${day}.jsonl.gz`);
      writeAs(f, b); if (closed) { fs.rmSync(path.join(OPEN, `${day}.jsonl.gz`), { force: true }); for (const k of KINDS) fs.rmSync(path.join(RAW, k, `${day}.jsonl`), { force: true }); }
    },
    *rows() { for (const d of L.days()) yield* L.day(d); },
  };
  return L;
}

/* ── 묶기 ── */
const full = v => v.filter(x => x != null).length, POS = { 2: ['SB', 'BB'], 3: ['BTN', 'SB', 'BB'], 4: ['CO', 'BTN', 'SB', 'BB'] }, near = (a, b) => Math.abs(a - b) < 0.06;
const splitTk = tk => { const i = String(tk).indexOf(' · '); return i < 0 ? [String(tk), ''] : [tk.slice(0, i), tk.slice(i + 3)]; };
/** 자리를 모르는 상대 채우기: 같은 사람들이 앉아 있는 동안 자리는 함께 돌므로 '나와의 간격'이 같음 → 자리를 아는 판(블라인드를 뺏은 판 등)에서 간격을 배워 나머지에 적용 */
function turn(a) {
  const ops = x => x.o || x.o2 || [], runs = []; let run = null;
  for (const x of a) {
    const P = POS[x.n], o = ops(x); if (!P || o.length !== x.n - 1) continue;
    const key = `${x.n}|${o.map(p => p[0]).sort().join('|')}`; if (!run || run.key !== key || x.ms - run.ms > 600000) runs.push(run = { key, list: [], ms: 0 }); run.list.push(x); run.ms = x.ms;
  }
  const spot = (x, name, v, P, m) => {   // 손익만 보고 자리를 알 수 있는 판
    const N = P.length, only = v !== 0 && ops(x).filter(p => p[4] !== 0).length === 1, sh = x.dec?.sh;
    if (N === 2) return 1 - m;
    if (x.st === 's') return near(v, 1) ? N - 1 : near(v, 0.5) ? N - 2 : -1;                                   // 내가 블라인드를 가져온 판
    if (only && m === N - 1 && near(x.net, 0.5)) return N - 2;                                                  // 모두 접어 내 빅이 이긴 판 → 낸 사람은 스몰
    if (only && m === N - 2 && x.me[2] === '폴드' && sh?.length === 0) return N - 1;                             // 아무도 안 걸고 내 스몰이 접음 → 빅
    if (only && x.st === 't' && sh?.length === 1) return P.indexOf(sh[0]);                                      // 혼자 올인해 내 블라인드를 가져간 사람
    if (m === N - 1 && sh?.length === 1 && x.me[2] === '올인' && x.lu && x.lu[0] === name) return P.indexOf(sh[0]);   // 내 빅이 한 명의 올인을 받음
    return -1;
  };
  for (const { list } of runs) {
    const N = list[0].n, P = POS[N], vote = {}, my = x => P.indexOf(x.me?.[0]);
    for (const x of list) { const m = my(x); if (m < 0) continue;
      for (const [name, pos, , , v] of ops(x)) { const i = pos ? P.indexOf(pos) : spot(x, name, v, P, m); if (i < 0 || i === m) continue; const g = (i - m + N) % N, V = vote[name] ||= {}; V[g] = (V[g] || 0) + 1; } }
    const gap = {}; for (const [n, V] of Object.entries(vote)) { const [[g, c], next] = Object.entries(V).sort((p, q) => q[1] - p[1]); if (!next || c > next[1] * 3) gap[n] = +g; }
    const names = ops(list[0]).map(p => p[0]), rest = names.filter(n => gap[n] == null), free = [...Array(N - 1).keys()].map(i => i + 1).filter(g => !Object.values(gap).includes(g)); if (rest.length === 1 && free.length === 1) gap[rest[0]] = free[0];
    if (new Set(Object.values(gap)).size !== Object.keys(gap).length) continue;
    for (const x of list) { const m = my(x); if (m >= 0) for (const p of ops(x)) if (!p[1] && gap[p[0]] != null) p[1] = P[(m + gap[p[0]]) % N]; }
  }
}
/** 하루치를 묶음. base = 이미 있는 장부 줄, r·o·d·l = 새로 받은 것. 같은 것을 또 넣어도 결과가 같음 */
export function merge({ base = [], r = [], o = [], d = [], l = [], used = new Set() }) {
  const rows = base.map(x => ({ ...x })), at = new Map(), byId = new Map(), k = (t, ms) => `${t}|${ms}`;
  const index = x => { const q = k(x.t, x.ms); (at.get(q) || at.set(q, []).get(q)).push(x); if (x.id) byId.set(x.id, x); };
  rows.forEach(index);
  const nicks = new Set([...rows.filter(x => x.id && x.a).map(x => x.a), ...o.map(x => x.a), ...d.map(x => x.me).filter(Boolean)]);
  const same = (x, a) => x.a === a || !nicks.has(x.a) || !nicks.has(a);
  for (const { tk, at: when, v } of r) {
    const [t, a] = splitTk(tk), ms = atMs(when), bb = v[1]; if (!(ms > 0) || !(bb > 0) || Math.abs(v[0] / bb) > 80) continue;
    const list = at.get(k(t, ms)) || []; let x = list.find(z => z.a === a) || list.find(z => same(z, a));
    if (!x) { x = { a, t, ms, lv: (/^AoF\s+(\S+)/.exec(t) || [])[1] || '기타', bb }; rows.push(x); index(x); }
    if ((x.rn || 0) > full(v)) continue;
    delete x.lx; x.rn = full(v); x.net = v[0] / bb; x.vs = Object.fromEntries(Object.entries(v[2] || {}).map(([n, c]) => [n, +(c / bb).toFixed(4)]));
    if (v[3] !== undefined) x.lu = v[3] ? [v[3][0], +(v[3][1] / bb).toFixed(4), v[3][2] ?? null] : null; if (v[4] != null) x.st = v[4]; if (v[5] != null) x.rake = +(v[5] / bb).toFixed(4); if (v[6] != null) x.tev = v[6]; if (v[7] != null) x.mix = +(+v[7]).toFixed(2);
  }
  const tables = new Map(); for (const x of rows) (tables.get(x.t) || tables.set(x.t, []).get(x.t)).push(x);
  const order = () => { for (const a of tables.values()) a.sort((p, q) => p.ms - q.ms); };
  const upTo = (a, ms) => { let lo = 0, hi = a.length - 1, best = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].ms <= ms) { best = m; lo = m + 1; } else hi = m - 1; } return best; };
  order();
  const fill = (x, h) => { x.id = h.id; x.a = h.a; x.n = h.n; x.me = h.me; x.o = h.o; if (h.lk) x.lk = h.lk; if (h.bd) x.bd = h.bd; if (x.net == null) x.net = h.net; byId.set(h.id, x); };
  const left = [];
  for (const h of o) { if (byId.has(h.id)) { fill(byId.get(h.id), h); continue; } const x = (at.get(k(h.t, h.ms)) || []).find(z => !z.id && (same(z, h.a) || near(z.net, h.net))); if (x) fill(x, h); else left.push(h); }
  const fresh = [];
  for (const h of left) {   // 두 기록의 시각이 몇 초 어긋난 판: 같은 테이블·같은 손익으로 30초 안
    if (byId.has(h.id)) continue; const a = tables.get(h.t) || []; let best = null;
    for (let i = upTo(a, h.ms + 30000); i >= 0 && a[i].ms >= h.ms - 30000; i--) if (!a[i].id && near(a[i].net, h.net) && same(a[i], h.a) && (!best || Math.abs(a[i].ms - h.ms) < Math.abs(best.ms - h.ms))) best = a[i];
    if (best) fill(best, h); else { const x = { a: h.a, t: h.t, ms: h.ms, lv: h.lv, bb: h.bb, net: h.net }; fill(x, h); fresh.push(x); rows.push(x); }
  }
  for (const x of fresh) (tables.get(x.t) || tables.set(x.t, []).get(x.t)).push(x);
  order();
  let lost = 0;
  for (const q of d) {
    const mark = q.id || `${q.t}|${q.ms}`; if (used.has(mark)) continue;
    let x = q.id && byId.get(q.id);
    if (!x) { const a = tables.get(q.t) || []; for (let i = upTo(a, q.ms + 2000); i >= 0 && q.ms - a[i].ms <= 90000; i--) if (same(a[i], q.me || '')) { if (!a[i].id && !a[i].dec) x = a[i]; break; } }   // 판 번호로 못 찾으면 판단 직전에 시작한 판
    if (!x) { lost++; continue; }
    used.add(mark);
    if (x.dec) continue;
    if (!x.id && q.id) { x.id = q.id; byId.set(q.id, x); } if (q.me) x.a = q.me; if (x.n == null) x.n = q.n;
    x.me ||= [q.pos, (q.cards || []).join(' '), q.action]; x.dec = { pos: q.pos, action: q.action, src: q.src, sh: q.sh, ch: q.ch, d: q.d, ...(q.vsme ? { vsme: true } : {}), ...(q.jp ? { jp: true } : {}), ...(q.ab ? { ab: q.ab } : {}), ...(q.sk ? { sk: 1 } : {}) };
  }
  for (const h of l) {   // 원본이 없는 판만 실시간 기록으로 채움
    const x = byId.get(h.id); if (!x || x.o || !h.pl?.length) continue;
    const seat = {}, act = {}, card = {}; for (const [n, spot, all] of h.sp || []) { seat[n] = String(spot).replace(/^\d+:/, '').split('→').pop(); act[n] = all ? '올인' : '폴드'; } for (const [n, , c] of h.sd || []) card[n] = c;
    const N = POS[h.n], free = N ? N.filter(p => p !== x.me?.[0] && !Object.values(seat).includes(p)) : [], un = h.pl.filter(n => !seat[n]);
    if (x.me && un.length === 1 && free.length === 1) seat[un[0]] = free[0];
    x.n = h.n; x.o = h.pl.map(n => [n, seat[n] || '', act[n] || '블라인드', card[n] || '', x.vs?.[n] || 0]); x.lv0 = 1;
  }
  for (const a of tables.values()) a.forEach((x, i) => {   // 판단이 없던 판(접을 차례도 없이 끝난 판): 계정·인원·같이 앉은 사람을 앞뒤 판에서
    const about = f => { for (let j = 1; j <= 8; j++) for (const z of [a[i - j], a[i + j]]) if (z && Math.abs(z.ms - x.ms) < 180000 && f(z)) return z; return null; };
    if (!nicks.has(x.a)) x.a = about(z => nicks.has(z.a))?.a || x.a;
    if (x.n == null) x.n = about(z => z.n != null && (z.id || z.o))?.n ?? null;
    if (!x.me && x.net > 0) x.me = ['BB', '', '블라인드'];
    if (!x.o && x.vs) { const names = Object.keys(x.vs), z = about(z => z.o && z.o.length === (x.n ?? 0) - 1 && names.every(n => z.o.some(p => p[0] === n))); x.o2 = (z ? z.o.map(p => p[0]) : names).map(n => [n, '', Math.abs(x.vs[n] || 0) > 1.5 ? '올인' : '', '', x.vs[n] || 0]); }
  });
  for (const a of tables.values()) turn(a);
  fillLuck(rows);
  rows.sort((p, q) => p.ms - q.ms || String(p.t).localeCompare(q.t)); rows.lost = lost;
  return rows;
}
/** 날짜·채널마다 [올인하기로 한 판, 그중 누르지 못하고 접은 판] — 실시간 탭 '자리비움'의 날짜별 표. 닫힌 날은 앞에 세어 둔 것을 그대로 씀 */
export function missDays(L, old = {}, n = 14) {
  const raw = new Set(L.rawDays()), out = {};
  for (const d of L.days().slice(-n)) {
    if (old[d] && !raw.has(d)) { out[d] = old[d]; continue; }
    const by = out[d] = {}; for (const h of L.day(d)) if (h.dec?.action === '올인') { const a = by[h.lv] ||= [0, 0]; a[0]++; if (h.me?.[2] === '폴드') a[1]++; }
  }
  return out;
}
export function build(L, now = Date.now()) {
  const today = kstDay(now), done = [], lost = {}, used = new Set(), prev = d => kstDay(Date.parse(`${d}T12:00:00+09:00`) - DAY);
  for (const day of L.rawDays()) {
    const next = kstDay(Date.parse(`${day}T12:00:00+09:00`) + DAY), end = Date.parse(`${next}T00:00:00+09:00`);
    const d = [...L.raw('d', day), ...L.raw('d', next).filter(q => q.ms < end + 90000)];   // 자정을 넘긴 판의 판단
    const rows = merge({ base: L.day(day), r: L.raw('r', day), o: L.raw('o', day), d, l: [...L.raw('l', day), ...L.raw('l', next).slice(0, 200)], used });
    if (!rows.length) continue;
    const closed = day < prev(today); L.put(day, rows, closed); if (!closed) lost[day] = unsteal(missedOf(rows, now - 180000), L.raw('r', day)); done.push([day, rows.length, rows.lost, closed]);
  }
  if (done.length) writeAs(L.MISSED, JSON.stringify(lost));
  return done;
}
/** 닫힌 날까지 빠진 운을 한 번 채움 → [[날짜, 고친 판], …] */
export function refill(L) {
  const out = []; for (const day of L.days()) { const rows = L.day(day), n = fillLuck(rows); if (n) { L.put(day, rows, !fs.existsSync(path.join(L.RAW, 'day', `${day}.jsonl.gz`))); out.push([day, n]); } }
  return out;
}

/* ── 스몰·빅만 남은 판에서 내가 실제로 올인·콜한 횟수 ── */
/** rows → { 초보: { m: { sb: [판, 올인], bb: [판, 콜] }, h: { … } }, 중수: …, 프로: … } — 내 판단(dec) 기준.
 *  m = 3·4명 방에서 앞이 다 접은 판, h = 둘뿐인 방. sb = 내가 스몰이고 앞에 올인이 없던 판, bb = 내가 빅이고 스몰 한 명만 올인한 판.
 *  채널 묶음은 게임 코드처럼 끝 숫자를 뗌(중수1·중수2 → 중수). 설정의 '스몰·빅 시작 단계'가 단계 폭 옆에 이 실제 비율을 보여 줌 */
export function blindSpots(rows) {
  const out = {};
  for (const x of rows) {
    const d = x.dec; if (!d?.action || !(x.n >= 2)) continue; const s = Array.isArray(d.sh) ? d.sh : [];
    const k = d.pos === 'SB' && !s.length ? 'sb' : d.pos === 'BB' && s.length === 1 && s[0] === 'SB' ? 'bb' : null, g = String(x.lv || '').replace(/\d+$/, ''); if (!k || !g) continue;
    const c = ((out[g] ||= {})[x.n > 2 ? 'm' : 'h'] ||= { sb: [0, 0], bb: [0, 0] })[k]; c[0]++; if (d.action !== '폴드') c[1]++;
  }
  return out;
}

/* ── 컷오프·버튼 혼자 올인에 내가 받은 횟수 ── */
/** rows → { 상대: { 'CO→BB': [받음, 답한 판], … } } — 올인한 사람이 그 한 명뿐이고 누군지 아는 판만 */
export function faced(rows) {
  const out = {};
  for (const x of rows) {
    const d = x.dec, s = d?.sh; if (!s || s.length !== 1 || !/^(CO|BTN)$/.test(s[0]) || !d.pos || !d.action) continue;
    const who = (x.o || x.o2 || []).find(p => p[1] === s[0])?.[0]; if (!who) continue;
    const c = (out[who] ||= {})[`${s[0]}→${d.pos}`] ||= [0, 0]; c[1]++; if (d.action !== '폴드') c[0]++;
  }
  return out;
}

/* ── 내가 그 사람에게 실제로 친 비율: 스몰에서 먼저 올인한 횟수(그 사람이 빅)·그 사람의 스몰 올인에 빅에서 콜한 횟수 → { 이름: { push: [올인, 판], call: [콜, 판] } }
 *  단계 폭(범위표)과 실제는 다를 수 있어 화면에는 실제를 크게 보여 줌 (2026-12-30 사용자 지적: '좁게'라고 써 있는데 실제는 넓게 침) ── */
export function mineVs(rows) {
  const out = {};
  for (const x of rows) {
    const d = x.dec, s = d?.sh || []; if (!d?.pos || !d.action) continue;
    const k = d.pos === 'SB' && !s.length ? 'push' : d.pos === 'BB' && s.length === 1 && s[0] === 'SB' ? 'call' : null; if (!k) continue;
    const who = (x.o || x.o2 || []).find(p => p[1] === (k === 'push' ? 'BB' : 'SB'))?.[0]; if (!who) continue;
    const c = (out[who] ||= {})[k] ||= [0, 0]; c[1]++; if (d.action !== '폴드') c[0]++;
  }
  return out;
}

/* ── 누적 봉: 헤즈업 채널을 뺀 판 결과 + 받은 피기(원). 하루치를 한 시간씩 묶되 값은 그날 0시를 0으로 둔 것 ── */
export const HOUR = 36e5;
/** rows = 그날 장부, prizes·cubes = [[시각, 원], …] → [[시(ms), 시작, 최고, 최저, 끝, 판, 판 결과, 피기, 큐브 보상], …] */
export function hourBars(rows, prizes = [], cubes = []) {
  const ev = [...rows.filter(h => h.lv !== '헤즈업' && Number.isFinite(h.net * h.bb)).map(h => [h.ms, h.net * h.bb, 0]), ...prizes.map(([ms, w]) => [ms, w, 1]), ...cubes.map(([ms, w]) => [ms, w, 2])].sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  const out = []; let v = 0, b = null;
  for (const [ms, w, pig] of ev) {
    const t = Math.floor(ms / HOUR) * HOUR; if (!b || b[0] !== t) out.push(b = [t, v, v, v, v, 0, 0, 0, 0]);
    v += w; b[2] = Math.max(b[2], v); b[3] = Math.min(b[3], v); b[4] = v; if (pig) b[6 + pig] += w; else { b[5]++; b[6] += w; }
  }
  return out;
}
/** 날마다 0에서 시작한 봉을 이어 붙임 */
export function joinBars(days) {
  let base = 0; const out = [];
  for (const bars of days) { for (const [t, o, h, l, c, ...rest] of bars) out.push([t, ...[o, h, l, c].map(x => Math.round(base + x)), ...rest.map(Math.round)]); if (bars.length) base += bars.at(-1)[4]; }
  return out;
}

/* ── 실제와 실력: 판마다 실제 손익과 운을 이어 더한 선(헤즈업 채널 제외). 하루치는 그날 0시를 0으로 둔 것 ── */
/** 점을 판 수 간격이 고르게 줄임. 마지막 점은 남김 */
const even = (a, max) => { const step = (a.at(-1)?.[0] || 0) / max; let next = 0; return a.filter((p, i) => i === a.length - 1 || (p[0] >= next && ((next = p[0] + step), true))); };
/** 한 판의 운이 흔들릴 수 있던 크기(분산, bb²). 승률 e 로 걸린 폭 S 를 다투면 운은 이기면 (1−e)S, 지면 −eS 라 분산이 e(1−e)S² — 나온 운 k 로 적으면 이긴 판 k²·e/(1−e), 진 판 k²·(1−e)/e.
    승률을 모르는 옛 기록은 반반으로 봄(k²). 운이 0 이거나 승률이 0·1 이면 0 */
export const luckVar = h => { const lu = h.lu || (h.lu === undefined && h.lk) || null, k = lu ? lu[1] : 0, e = h.lu && typeof h.lu[2] === 'number' ? h.lu[2] : null; return !k ? 0 : e == null ? k * k : e <= 0 || e >= 1 ? 0 : k * k * (k > 0 ? e / (1 - e) : (1 - e) / e); };
const DEC2 = i => i < 4 || i === 6;   // 점의 칸 가운데 bb 로 적는 것(소수 둘째 자리까지). 나머지는 원
const lineOf = (rows, max) => {
  const pts = [], q = [0, 0], rk = [0, 0], v = [0, 0, 0, 0, 0, 0]; let sd = 0, un = 0;
  for (const h of rows) {
    const lu = h.lu || (h.lu === undefined && h.lk) || null, k = lu ? lu[1] : 0, r = h.rake ?? h.lk?.[2] ?? 0, kv = luckVar(h);
    if (h.me?.[2] === '올인' && (h.o || h.o2 || []).some(p => p[2] === '올인')) { sd++; if (!lu) un++; }
    [h.net, k, h.net * h.bb, k * h.bb, kv, kv * (h.bb / 1e4) ** 2].forEach((x, i) => { v[i] += x; }); q[0] += (h.net - k) ** 2; q[1] += ((h.net - k) * h.bb / 1e6) ** 2; rk[0] += r; rk[1] += r * h.bb; pts.push([pts.length + 1, h.ms, ...v]);
  }
  return { pts: even(pts, max).map(p => p.map((x, i) => i < 2 ? x : +x.toFixed(DEC2(i) ? 2 : 0))), q, rk, sd, un };
};
/** 그날 장부 → { pts: [[판, 시각, 실제 bb, 운 bb, 실제 원, 운 원, 운의 분산 bb², 운의 분산 (만 원)²], …], q: 운 뺀 값의 제곱합 [bb, 100만 원], sd: 승부, un: 운을 못 잰 승부, lv: { 등급: [판, bb, 운, 레이크] }, by: { 등급: 그 등급 판만으로 같은 꼴 } } */
export function dayLine(rows, max = 60) {
  const all = rows.filter(h => h.lv !== '헤즈업' && Number.isFinite(h.net * h.bb)).sort((x, y) => x.ms - y.ms), lv = {}, by = {};
  for (const h of all) { const o = lv[h.lv] ||= [0, 0, 0, 0], lu = h.lu || (h.lu === undefined && h.lk) || null; o[0]++; o[1] += h.net; o[2] += lu ? lu[1] : 0; o[3] += h.rake ?? h.lk?.[2] ?? 0; (by[h.lv] ||= []).push(h); }
  for (const k of Object.keys(by)) by[k] = lineOf(by[k], Math.max(20, max >> 1));
  return { ...lineOf(all, max), lv, by };
}
/** 운 점검 — 내가 올인해 한 사람과 붙은 승부를 내 승률 구간(35% 밑 · 35~50 · 50~65 · 65% 위)으로 나눠 [승부, 기대 승수, 실제 승수(비기면 ½), 운 bb, 운의 분산, 승수의 분산]. 날끼리 더하면 됨 → { 등급: [구간 4개] } */
export const LUCK_BINS = [.35, .5, .65];
export function luckCheck(rows) {
  const out = {};
  for (const h of rows) { const e = h.lu && !Array.isArray(h.lu[0]) && typeof h.lu[2] === 'number' ? h.lu[2] : null; if (e == null || !(e > 0 && e < 1) || h.lv === '헤즈업' || h.me?.[2] !== '올인') continue;
    const b = (out[h.lv] ||= LUCK_BINS.concat(1).map(() => [0, 0, 0, 0, 0, 0]))[LUCK_BINS.findIndex(x => e < x) < 0 ? LUCK_BINS.length : LUCK_BINS.findIndex(x => e < x)];
    b[0]++; b[1] += e; b[2] += h.net > 1 ? 1 : h.net < -1 ? 0 : .5; b[3] += h.lu[1]; b[4] += luckVar(h); b[5] += e * (1 - e); }
  for (const k of Object.keys(out)) out[k] = out[k].map(b => b.map(x => +x.toFixed(3)));
  return out;
}
export const joinChecks = days => { const out = {}; for (const d of days) for (const [lv, B] of Object.entries(d || {})) { const o = out[lv] ||= B.map(() => [0, 0, 0, 0, 0, 0]); B.forEach((b, i) => b.forEach((x, j) => { o[i][j] += x; })); } return out; };
/** 만난 방 — 상대마다 방별로 [같이 친 판, 내가 그 사람과 주고받은 값, 그 사람이 그 방에서 번 값(내가 앉아 있던 판만), 번 값을 센 판]. 가장 최근에 만난 방부터 → { 이름: [{ t, lv, unit, hands, vs, own, ownN, to }] } */
export function metRooms(rows, { hero = null } = {}) {
  const O = {};
  for (const h of rows) { if ((hero && h.a !== hero) || !h.t) continue; const opp = h.o || h.o2 || []; let nets; try { nets = h.o ? othersNet(h) : null; } catch { nets = null; }
    for (const [name, , , , v] of opp) { const r = ((O[name] ||= {})[h.t] ||= { t: h.t, lv: h.lv, unit: h.bb, hands: 0, vs: 0, own: 0, ownN: 0, to: 0 });
      r.hands++; r.vs += (h.vs?.[name] ?? v) || 0; r.to = Math.max(r.to, h.ms); const x = nets?.[name]; if (x != null) { r.own += x; r.ownN++; } } }
  for (const k of Object.keys(O)) O[k] = Object.values(O[k]).sort((a, b) => b.to - a.to).map(r => ({ ...r, vs: +r.vs.toFixed(2), own: +r.own.toFixed(2) }));
  return O;
}
/** 날마다 0에서 시작한 선을 이어 붙임 → { from, pts, dev: 한 판의 흔들림(표준편차) [bb, 원], rk: 낸 레이크 [bb, 원](손익에서 이미 빠져 있음), sd, un } */
export function joinLines(days, max = 240) {
  const out = [], q = [0, 0], rk = [0, 0]; let at = [0], sd = 0, un = 0;
  for (const d of days) { for (const [n, ms, ...v] of d.pts) out.push([at[0] + n, ms, ...v.map((x, i) => (at[i + 1] || 0) + x)]); if (d.pts.length) { const e = out.at(-1); at = [e[0], ...e.slice(2)]; } q[0] += d.q[0]; q[1] += d.q[1]; rk[0] += d.rk[0]; rk[1] += d.rk[1]; sd += d.sd; un += d.un; }
  const n = at[0], g = i => at[i] || 0, dev = (sum, sq) => n ? Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2)) : 0;
  return { from: out[0]?.[1] || null, pts: even(out, max).map(p => p.map((x, i) => i < 2 ? x : +x.toFixed(DEC2(i) ? 1 : 0))), dev: [dev(g(1) - g(2), q[0]), dev((g(3) - g(4)) / 1e6, q[1]) * 1e6], rk, sd, un };
}

/* ── 상대별 누적 (전에 게임 컴퓨터의 opp-stats.mjs 가 내던 것과 같은 꼴) ── */
const thin = (a, max = 150) => a.length <= max ? a : Array.from({ length: max }, (_, i) => a[Math.round(i * (a.length - 1) / (max - 1))]);
export function oppStats(rows, { hero = null, top = 30, recent = 8, min = 20 } = {}) {
  const all = [...rows].sort((p, q) => p.ms - q.ms), heroes = {}, O = {}; for (const h of all) heroes[h.a] = (heroes[h.a] || 0) + 1;
  let used = 0, from = null, to = null, bare = 0;
  for (const h of all) {
    if (hero && h.a !== hero) continue; const opp = h.o || h.o2 || []; used++; if (!h.o) bare++;
    const d = kstText(h.ms), lk = h.lu && !Array.isArray(h.lu[0]) ? [h.lu[0], h.lu[1], h.rake || 0, h.lu[2] > 0 ? (h.rake || 0) * (1 - h.lu[2]) / h.lu[2] : h.lk?.[3] ?? 0] : h.lu === undefined ? h.lk : null; from ||= d; to = d;
    for (const [name, pos, act, cards, v] of opp) {
      if (heroes[name]) continue;
      const o = O[name] ||= { name, hands: 0, bb: 0, luck: 0, sd: 0, rake: 0, rakeOpp: 0, took: 0, tookOf: 0, lost: 0, lostOf: 0, pts: [], recent: [], lv: {}, first: d };
      if (lk && lk[0] === name) { o.luck += lk[1]; o.rake += lk[2]; o.rakeOpp += lk[3]; o.sd++; }
      if (pos === 'BB') { o.tookOf++; if (act !== '올인' && v > 0) o.took++; }
      if (h.me?.[0] === 'BB') { o.lostOf++; if (h.me[2] !== '올인' && v < 0) o.lost++; }
      o.hands++; o.bb += v; o.last = d; const G = o.lv[h.lv] ||= { hands: 0, bb: 0 }; G.hands++; G.bb += v;
      o.pts.push([d, +o.bb.toFixed(2)]);
      if (h.me && pos) o.recent.push({ id: h.id || null, d, lv: h.lv, tb: (/\[(\d+)\]/.exec(h.t) || [])[1] || '', n: h.n, me: h.me || ['', '', ''], them: [pos, act, cards], bb: +h.net.toFixed(2), vs: +v.toFixed(2) });
      if (o.recent.length > recent * 2) o.recent.splice(0, o.recent.length - recent);
    }
  }
  const opps = Object.values(O).filter(o => o.hands >= min).sort((a, b) => b.hands - a.hands).slice(0, top).map(o => ({ ...o, bb: +o.bb.toFixed(2), luck: +o.luck.toFixed(2), rake: +o.rake.toFixed(2), rakeOpp: +o.rakeOpp.toFixed(2), pts: thin(o.pts), recent: o.recent.slice(-recent).reverse() }));
  return { at: new Date().toISOString(), from, to, hands: used, bare, people: Object.keys(O).length, opps, heroes };
}
/** 채점용 한 줄 (예전 joined.json 과 같은 꼴) */
/** 채점은 트래커가 판마다 운·레이크를 잰 때부터 (그 전 원본에는 레이크가 없음) */
export const scored = rows => { const a = [...rows], from = a.reduce((m, x) => x.rn && x.ms < m ? x.ms : m, Infinity); return a.filter(x => x.ms >= from).map(scoreRow); };
export const scoreRow = x => ({ tk: x.a ? `${x.t} · ${x.a}` : x.t, ms: x.ms, room: x.lv, n: x.n ?? null, net: x.net, luck: x.lu ? x.lu[1] : x.lu === undefined && x.lk ? x.lk[1] : 0, rake: x.rake || 0, vs: Object.keys(x.vs || {}), lu: x.lu != null, tev: x.tev ?? null, ...(x.dec ? { hand: x.id, pos: x.dec.pos, action: x.dec.action, shovers: x.dec.sh, ch: x.dec.ch, d: x.dec.d, src: x.dec.src, vsme: x.dec.vsme, jp: x.dec.jp } : {}) });

/* ── 게임 컴퓨터에서 새로 생긴 것만 받기 — 스크립트를 stdin 으로 보내 읽기만 함(그 컴퓨터에 파일을 남기지 않음) ── */
const REMOTE = `const fs=require('fs'),path=require('path'),zlib=require('zlib'),A=JSON.parse(Buffer.from('@ARGS@','base64').toString('utf8'));
const CACHE=path.resolve('..','..','HandHistory','cache'),LOGS=path.resolve('..','aof-logs'),out=[],end={dec:{}};
const coins=s=>{s=String(s||'').replace(/,/g,'');const m=/(-?)(?:(\\d+)억)?\\s*(?:(\\d+)만)?\\s*(\\d+)?/.exec(s.replace(/^\\D*?(?=-?\\d)/,''));if(!m)return 0;const v=(+m[2]||0)*1e8+(+m[3]||0)*1e4+(+m[4]||0);return m[1]?-v:v};
const EQ=(()=>{try{const t=JSON.parse(fs.readFileSync('eq-table.json','utf8')),C=t.classes,N=C.length,ix=Object.fromEntries(C.map((c,i)=>[c,i])),E=new Float64Array(N*N);let k=0;for(let a=0;a<N;a++){E[a*N+a]=.5;for(let b=a+1;b<N;b++){const v=t.e[k++]/1e5;E[a*N+b]=v;E[b*N+a]=1-v}}return(a,b)=>a in ix&&b in ix?E[ix[a]*N+ix[b]]:null}catch{return()=>null}})();
const R13='23456789TJQKA',cls=t=>{const c=String(t||'').trim().split(/\\s+/);if(c.length!==2||c.some(x=>x.length!==2))return null;const [a,b]=c.sort((p,q)=>R13.indexOf(q[0])-R13.indexOf(p[0]));return a[0]===b[0]?a[0]+b[0]:a[0]+b[0]+(a[1]===b[1]?'s':'o')};
function hand(h){if(!h.BB||!h.HeroName)return null;const pl={},P=n=>pl[n]||={pos:null,put:0,act:null,cards:null,won:0};
for(const p of h.Players||[])P(p.Name).pos=p.Pos;
for(const s of h.Streets||[])for(const e of s.Entries||[]){const x=P(e.Name),a=String(e.Action||'');x.pos||=e.Pos;if(/^(SB|BB) /.test(a))x.put=Math.max(x.put,coins(a.slice(3)));else if(a.startsWith('올인')){x.put=Math.max(x.put,coins(a.slice(2)));x.act='올인'}else if(a==='폴드')x.act||='폴드';if(e.Cards)x.cards=e.Cards;if(/^승리/.test(e.Result||''))x.won+=coins(String(e.Result).slice(2))}
const me=h.HeroName,m=pl[me];if(!m)return null;const net=h.WonCoins||0,ops=Object.keys(pl).filter(n=>n!==me),w={};
if(net>0)for(const n of ops)w[n]=Math.max(0,pl[n].put-pl[n].won);else if(net<0)for(const n of ops)w[n]=pl[n].won;const tot=Object.values(w).reduce((a,b)=>a+b,0);
const lv=(/^AoF\\s+(\\S+)/.exec(h.Game||'')||[])[1]||'기타',tb=(/\\[(\\d+)\\]/.exec(h.Game||'')||[])[1]||'',act=x=>x.act||(x.put?'블라인드':'폴드');
const r={id:+h.Id,ms:Date.parse(h.Date+'T'+(h.Time||'00:00:00')+'+09:00'),a:me,t:tb?'AoF '+lv+' ['+tb+']':'AoF '+lv,lv,bb:h.BB,n:ops.length+1,net:net/h.BB,...(h.Board?{bd:h.Board}:{}),me:[m.pos,h.HeroCards||m.cards||'',act(m)],o:ops.map(n=>[n,pl[n].pos,act(pl[n]),pl[n].cards||'',tot?+(net*w[n]/tot/h.BB).toFixed(4):0])};
const s=r.o.filter(x=>x[2]==='올인');if(r.me[2]==='올인'&&s.length===1&&s[0][3]&&Math.abs(r.net)>=3){const e=EQ(cls(r.me[1]),cls(s[0][3]));if(e!=null){const k=20*(lv==='중수2'?.022:lv==='프로'?.021:.025);r.lk=[s[0][0],+(r.net-(2*e-1)*Math.abs(r.net)).toFixed(4),+(e*k).toFixed(4),+((1-e)*k).toFixed(4)]}}return r}
const known=new Set(A.known||[]);let ids=[];try{ids=fs.readdirSync(CACHE).filter(f=>/^\\d+\\.json$/.test(f)).map(f=>+f.slice(0,-5)).filter(i=>i>A.from&&!known.has(i)).sort((a,b)=>a-b)}catch{}
end.more=ids.length>A.max;ids=ids.slice(0,A.max);for(const i of ids){let r=null;try{r=hand(JSON.parse(fs.readFileSync(path.join(CACHE,i+'.json'),'utf8').replace(/^\\uFEFF/,'')))}catch{continue}if(r&&r.ms>0)out.push(['o',r]);end.last=i}
let room=A.bytes;const tail=(f,from,cb)=>{let size;try{size=fs.statSync(f).size}catch{return from}if(size<from)from=0;const n=Math.min(size-from,room);if(n<=0){if(size>from)end.more=true;return from}const b=Buffer.alloc(n),fd=fs.openSync(f,'r');fs.readSync(fd,b,0,n,from);fs.closeSync(fd);const e=b.lastIndexOf(10);if(e<0)return from;room-=n;if(from+e+1<size&&size-from>n)end.more=true;for(const l of b.subarray(0,e).toString('utf8').split('\\n')){if(!l.trim())continue;let j;try{j=JSON.parse(l.replace(/^\\uFEFF/,''))}catch{continue}cb(j)}return from+e+1};
let days=[];try{days=fs.readdirSync(LOGS).map(f=>(/^판단-(\\d{4}-\\d\\d-\\d\\d)\\.jsonl$/.exec(f)||[])[1]).filter(d=>d&&d>=(A.since||'')).sort()}catch{}
for(const d of days)end.dec[d]=tail(path.join(LOGS,'판단-'+d+'.jsonl'),A.dec[d]||0,r=>{if(!r.table||!r.t)return;const x=r.exploit||{};out.push(['d',{id:r.hand||null,ms:Date.parse(d+'T'+r.t+'+09:00'),day:d,me:r.me||'',t:r.table,n:r.n,pos:r.pos,cards:r.cards,action:r.action,src:r.source,sh:r.shovers,ch:x.changed??null,d:x.d??null,...(/"vsme"/.test(JSON.stringify(x))?{vsme:1}:{}),...(/잭팟/.test(r.reason||'')?{jp:1}:{}),...(r.ab?{ab:r.ab}:{}),...(r.skipped?{sk:1}:{})}])});
end.live=tail(path.join(LOGS,'live-hands.jsonl'),A.live||0,r=>{if(r.id)out.push(['l',{id:r.id,lv:r.lv,n:r.n,pl:r.pl,sp:r.sp,sd:r.sd}])});
end.act=tail('act-times.jsonl',A.act||0,r=>{if(r.n)out.push(['t',{at:r.at,n:r.n,a:r.a,ms:r.ms}])});
process.stdout.write('@@'+zlib.gzipSync(JSON.stringify({out,end})).toString('base64')+'@@');`;
function pull(host, dir, a) {
  return new Promise(res => {
    if (!/^[\w.@-]+$/.test(host) || !/^[A-Za-z]:[\w\\/ .()-]+$/.test(String(dir || ''))) return res({ error: '연결 정보가 이상해요' });
    const ch = spawn('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', host, `cd /d "${dir}" && node\\node.exe --no-warnings -`], { stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = setTimeout(() => ch.kill(), 5 * 60000), o = []; let err = '';
    ch.stdout.on('data', d => o.push(d)); ch.stderr.on('data', d => err += d); ch.stdin.on('error', () => {}); ch.on('error', () => {});
    ch.stdin.end(REMOTE.replace('@ARGS@', Buffer.from(JSON.stringify(a)).toString('base64')));
    ch.on('close', () => { clearTimeout(kill); const m = /@@([\s\S]+)@@/.exec(Buffer.concat(o).toString('latin1')); if (!m) return res({ error: (err.trim().split('\n').pop() || '게임 컴퓨터에 닿지 않아요').slice(0, 200) }); try { res(JSON.parse(zlib.gunzipSync(Buffer.from(m[1], 'base64')))); } catch (e) { res({ error: `받은 값이 깨짐: ${e.message}` }); } });
  });
}
const BACK = 3000;   // 늦게 저장된 판이 있을 수 있어 마지막 번호보다 조금 앞부터 다시 봄
export async function update(L, hosts, dir, { log = () => {}, max = 6000, bytes = 24e6, rounds = 60, extra = null } = {}) {
  const S = L.state(), res = []; S.hosts ||= {}; S.min ||= {};
  for (const host of hosts) {
    const H = S.hosts[host] ||= { last: 0, seen: [], dec: {}, live: 0 }; let n = { o: 0, d: 0, l: 0 }, error = null;
    for (let i = 0; i < rounds; i++) {
      const caught = H.caught, from = Math.max(0, H.last - (caught ? BACK : 0)), seen = H.seen.filter(x => x > from);
      const since = caught ? kstDay(Date.now() - 2 * DAY) : '';
      const g = await pull(host, dir, { from, known: seen, max, bytes, dec: H.dec, live: H.live, act: H.act || 0, since }); if (g.error) { error = g.error; break; }
      const low = (day, id) => { if (id && (!S.min[day] || id < S.min[day])) S.min[day] = id; };
      const O = [], D = [], LV = [], TM = [];
      for (const [k, v] of g.out) if (k === 'o') { const day = kstDay(v.ms); O.push([day, v]); low(day, v.id); } else if (k === 'd') { const day = kstDay(v.ms); D.push([day, v]); low(day, v.id); } else if (k === 't') TM.push(v); else LV.push(v);
      const mins = Object.entries(S.min).sort(([a], [b]) => a.localeCompare(b)); for (const v of LV) v.day = mins.filter(([, m]) => m <= v.id).pop()?.[0] || mins[0]?.[0];
      L.append('o', O); L.append('d', D); L.append('l', LV.filter(v => v.day).map(({ day, ...v }) => [day, v]));
      H.last = Math.max(H.last, g.end.last || 0); H.seen = [...seen, ...O.map(([, v]) => v.id)].filter(x => x > H.last - BACK); Object.assign(H.dec, g.end.dec); H.live = g.end.live || H.live; H.act = g.end.act || H.act; extra?.(LV, TM);
      n = { o: n.o + O.length, d: n.d + D.length, l: n.l + LV.length }; H.caught = !g.end.more; H.at = Date.now(); L.save(S);
      if (!g.end.more) break; log(`${host} 받는 중 — 원본 ${n.o} · 판단 ${n.d} · 실시간 ${n.l}`);
    }
    res.push({ host, ...n, error });
  }
  return res;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = Object.fromEntries(process.argv.slice(3).map(a => { const m = /^--([\w-]+)=(.*)$/s.exec(a); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true]; }));
  const profile = args.profile ? path.resolve(args.profile) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..'), DATA = args.data || path.join(profile, '_플러그인', '.data', 'wpl-tracker'), L = open(DATA), LOCK = path.join(L.RAW, 'lock');
  const hosts = String(args.host || '').split(',').map(x => x.trim().split('=').pop()).filter(Boolean);
  const say = m => console.log(`${kstText(Date.now())} ${m}`);
  fs.mkdirSync(L.RAW, { recursive: true });
  try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); } catch {   // 한 번에 하나만
    let live = false; try { process.kill(+fs.readFileSync(LOCK, 'utf8'), 0); live = Date.now() - fs.statSync(LOCK).mtimeMs < 30 * 60000; } catch {} if (live) process.exit(0); fs.writeFileSync(LOCK, String(process.pid));
  }
  const fresh = [], acts = [];
  try {
    if (hosts.length) for (const r of await update(L, hosts, args.dir, { log: say, extra: (l, t) => { for (const v of l) fresh.push(v); for (const v of t) acts.push(v); } })) say(`${r.host} 원본 ${r.o} · 판단 ${r.d} · 실시간 ${r.l}${r.error ? ` · 오류: ${r.error}` : ''}`);
    for (const [day, n, lost, closed] of build(L)) say(`${day} 장부 ${n}판${lost ? ` · 못 이은 판단 ${lost}` : ''}${closed ? ' · 닫음' : ''}`);
    try { const MF = path.join(DATA, '.cache', 'miss-days.json'); let old = {}; try { old = JSON.parse(fs.readFileSync(MF, 'utf8')); } catch {} writeAs(MF, JSON.stringify(missDays(L, old))); } catch (e) { say(`놓친 올인 못 셈: ${e.message}`); }
    try { const K = await import('./kinds.mjs'), KF = path.join(DATA, 'kinds-seen.json'), TF = path.join(DATA, '.cache', 'act-times.jsonl'); let A = {}; try { A = JSON.parse(fs.readFileSync(KF, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      K.addTimes(TF, acts); if (fresh.length) { const at = K.clockOf(L.days().slice(-3).flatMap(d => L.day(d)).map(h => [+h.id, h.ms])); K.addHands(A, fresh.filter(v => v.lv).map(v => ({ ...v, ms: at(v.id) }))); writeAs(KF, JSON.stringify(K.trim(A))); }
      writeAs(path.join(DATA, '.cache', 'kinds.json'), JSON.stringify(K.kinds(A, K.readTimes(TF)))); } catch (e) { say(`봇·사람 추정 못 함: ${e.message}`); }
    if (args.refill) for (const [day, n] of refill(L)) say(`${day} 빠진 운 ${n}판 채움`);
    if (args.score) { const { score } = await import('./score.mjs'); fs.writeFileSync(path.join(DATA, '채점표.md'), score(scored(L.rows()))); say('채점표 갱신'); }
  } finally { fs.rmSync(LOCK, { force: true }); }
}
