#!/usr/bin/env node
// WPL 트래커 — 게임 컴퓨터(VM)의 aof/scripts/wpl-snapshot.mjs 를 ssh 로 불러 보유 코인과 테이블별 손익을 목록으로 낸다.
//   node scripts/wpl.mjs asset|tables|opps --host=<ssh 이름>[,<이름=ssh 이름>…] --dir=<aof 폴더> [--stream]
//   --stream: pkm 흘려보내기(stream: yes) — 끝나지 않고 바뀔 때마다 목록 한 줄. 셋 중 하나만 게임 컴퓨터에 연결을 열어 둔다(.cache/stream.lock)
// 기록: <프로필>/_플러그인/.data/wpl-tracker/history.json (보유 코인 시각별, 4일치 — 그래프용) · 받은 한 장은 .cache/snap.json 에 10초 둔다(같은 때 가져오는 목록 셋이 함께 쓴다)
//       opponents.json — 날짜별·계정별 상대별 손익 (판마다 내 손익을 맞붙은 상대에게 나눠 붙인 것, 7일치) — { 날짜: { acct: { 계정: { opp, lv, steal, … } } } }
//       .cache/opp-seen.json — opponents.json 에 이미 센 판 표시(이틀치). 전엔 그 파일 안에 있어 98%를 차지했음(18.7MB → 0.4MB, 2026-12-22)
//       ledger/ · .cache/ledger/ — 판 장부(ledger.mjs): 판마다 한 줄. 상대 누적과 채점표가 이것을 읽음
//       accounts.json — 본 계정(게임 닉네임)마다 마지막 보유. 한 컴퓨터에서 계정을 바꿔 접속하면 계정마다 따로 기록한다(아래 '계정')
//       sessions.json — 테이블별로 끝난 판 결과를 쌓아 세션 손익을 센다. 게임의 winloss(칩 − 누적 바이인)는 AoF 에서 자동 충전이 바이인으로 쌓여 손익이 아니다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import * as LG from './ledger.mjs';
import * as KI from './kinds.mjs';
import * as DU from './duel.mjs';
import * as AU from './auto.mjs';
import * as TG from './toggles.mjs';
import { luck95, midParts, addMid } from './settle.mjs';
import * as LAB from './lab.mjs';
import * as ER from './eras.mjs';
import * as RV from './review.mjs';

const args = Object.fromEntries(process.argv.slice(3).map(a => { const m = /^--([\w-]+)=(.*)$/s.exec(a); return m ? [m[1], m[2]] : [a, true]; }));
const mode = process.argv[2], STREAM = !!args['--stream'];
const here = path.dirname(fileURLToPath(import.meta.url));
const profile = args.profile ? path.resolve(args.profile) : path.resolve(here, '..', '..', '..');   // <프로필>/_플러그인/wpl-tracker/scripts
const DATA = path.join(profile, '_플러그인', '.data', 'wpl-tracker'), CACHE = path.join(DATA, '.cache'), HIST = path.join(DATA, 'history.json'), SNAP = path.join(CACHE, 'snap.json'), SESS = path.join(DATA, 'sessions.json'), OPP = path.join(DATA, 'opponents.json'), SEEN = path.join(CACHE, 'opp-seen.json'), ACCTS = path.join(DATA, 'accounts.json');
const readJ = (f, d = {}) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
// 쌓아 가는 기록(상대·세션·보유) 읽기·쓰기: 파일이 있는데 못 읽으면 null — 빈 것으로 보고 덮어쓰면 기록이 통째로 날아감(12-13~15 다섯 번). 쓰기는 임시 파일 → 이름 바꾸기
const napMs = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function readKeep(f, d) {
  for (let i = 0; i < 5; i++) {
    let t; try { t = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return d; }
    if (t) try { return JSON.parse(t); } catch {}
    napMs(40);
  }
  try { if (Date.now() - fs.statSync(f).mtimeMs > 60000) { fs.mkdirSync(CACHE, { recursive: true }); fs.renameSync(f, path.join(CACHE, `${path.basename(f)}.bad`)); return d; } } catch {}   // 1분 넘게 깨진 채면 옆으로 치워 두고 새로 시작
  return null;
}
const writeKeep = (f, v) => { fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(CACHE, { recursive: true }); const tmp = path.join(CACHE, `${path.basename(f)}.${process.pid}.tmp`); fs.writeFileSync(tmp, JSON.stringify(v)); fs.renameSync(tmp, f); };
const b64 = x => Buffer.from(String(x), 'utf8').toString('base64');
const CJ = {};   // 실시간 패널은 0.3초마다 다시 그림 — 파일은 바뀐 때만 다시 읽음
const readC = (f, d = {}) => { let m; try { m = fs.statSync(f).mtimeMs; } catch { return d; } const c = CJ[f]; if (c && c.m === m) return c.v; const v = readJ(f, d); CJ[f] = { m, v }; return v; };
const chipsOf = s => (s.tables || []).reduce((a, t) => a + (t.money?.chips || 0), 0);   // 테이블에 앉아 있는 칩 (바이인으로 잔고에서 빠져 있는 돈)
const totalOf = s => Math.round(s.gold + chipsOf(s));
// 보유 기록 한 점이 어느 계정들의 합인지 — 합친 계정이 바뀌면(한 대가 꺼짐 등) '오늘' 비교·그래프를 그 묶음끼리만
const acctKey = s => (s.accts || []).filter(a => a.inSum).map(a => a.label).join('+');
// 다 쓴 뒤에 끝냄 — process.stdout.write 뒤 바로 exit 하면 파이프에선 64KB 에서 잘림(프로필 상세가 붙어 넘침, 2026-12-10)
const print = o => { const b = Buffer.from(JSON.stringify(o) + '\n'); let off = 0; while (off < b.length) { try { off += fs.writeSync(1, b, off); } catch (e) { if (e.code !== 'EAGAIN') throw e; } } process.exit(0); };

const won = (n, signed = false) => {
  if (n == null || !Number.isFinite(n)) return '?';
  const s = n > 0 && signed ? '+' : n < 0 ? '-' : '', a = Math.abs(n);
  if (a >= 1e8) return `${s}${(a / 1e8).toFixed(2)}억`;
  if (a >= 1e4) return `${s}${Math.round(a / 1e4).toLocaleString('ko-KR')}만`;
  return `${s}${Math.round(a).toLocaleString('ko-KR')}`;
};
const bbs = (n, signed = true) => `${n > 0 && signed ? '+' : ''}${(Math.round(n * 10) / 10).toLocaleString('ko-KR')}bb`;
const hm = iso => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
const hms = iso => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dayOf = iso => new Date(iso).toLocaleDateString('sv-SE');   // 이 컴퓨터 시간대의 YYYY-MM-DD

// 게임 컴퓨터 여러 대(계정 여러 개): --host=본계=pc1,부계=pc2 — 이름 없이 pc1,pc2 이면 ssh 이름을 그대로 씀.
//   한 대씩 읽은 값은 .cache/snap.<ssh 이름>.json 에 두고, 모아서 한 장으로 만든다: 보유 = 합, 테이블·상대에는 ' · 계정' 을 붙임.
//   연결이 끊긴 컴퓨터는 마지막으로 읽은 값을 10분까지 씀
const HOSTS = String(args.host || '').split(',').map(x => x.trim()).filter(Boolean).map(x => { const m = /^(.+?)=(.+)$/.exec(x); return m ? { label: m[1].trim(), host: m[2].trim() } : { label: x, host: x }; });
const STALE_MS = 10 * 60000, AWAY_MS = 4 * 864e5;
const hostFile = h => path.join(CACHE, `snap.${h.host}.json`), CTL = path.join(CACHE, 'ctl');
const settingsError = () => {
  const dir = String(args.dir || '');
  if (!HOSTS.length || !dir) return 'settings';
  if (HOSTS.some(h => !/^[\w.@-]+$/.test(h.host)) || !/^[A-Za-z]:[\w\\/ .()-]+$/.test(dir)) return 'settings-bad';
  return null;
};
const snapCmd = watch => `cd /d "${String(args.dir)}" && ${watch ? 'set SNAP_PROF=1&& ' : ''}node\\node.exe --no-warnings scripts\\wpl-snapshot.mjs${watch ? ' --watch' : ''}`;
// 계정 = 게임 닉네임 (게임 컴퓨터가 내 자리에서 읽어 스냅샷의 acct 로 보냄). 한 컴퓨터에서 계정을 바꿔 접속하면 그때부터 다른 계정으로 따로 기록한다.
//   acct 칸이 없는 옛 스크립트: 설정의 이름(본계·부계)을 계정으로 씀 · acct 가 null(게임을 켜고 아직 안 앉아 모름): '<컴퓨터> 확인 전' — 그동안 보유는 기록하지 않음
//   본 계정마다 마지막 보유를 accounts.json 에 둬서, 지금 접속하지 않은 계정도 나흘 동안 탭으로 보인다(합에서는 뺌)
const UNSURE = ' 확인 전', unsure = label => String(label).endsWith(UNSURE);
const acctOf = (h, good) => good.acct || ('acct' in good ? `${h.label}${UNSURE}` : h.label);
function hostPut(h, s) {   // 한 대에서 받은 값(또는 오류)을 그 컴퓨터 캐시에 — 오류면 마지막으로 읽은 값은 남김
  fs.mkdirSync(CACHE, { recursive: true });
  const c = readJ(hostFile(h));
  if (s.error) c.err = { error: s.error, detail: s.detail || null, at: s.at || new Date().toISOString(), ...(s.pilot ? { pilot: s.pilot } : {}) }; else { c.good = s; c.err = null; c.nick = nickOf(s) || c.nick; }
  writeKeep(hostFile(h), c);
  if (s.error || !(s.gold > 0) || unsure(acctOf(h, s))) return;
  const known = readKeep(ACCTS, {}); if (!known) return;
  const label = acctOf(h, s), total = Math.round(s.gold + chipsOf(s)), old = known[label];
  if (!old || old.total !== total || Date.parse(s.at) - Date.parse(old.at) > 60000) { known[label] = { at: s.at, total, host: h.label }; fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(ACCTS, JSON.stringify(known)); }
}
// 옛 스크립트(acct 칸 없음)의 게임 닉네임 — 스냅샷 테이블의 me(내 자리 이름), 없으면 최근 올인 판의 내 이름. 못 읽으면 마지막으로 읽은 것을 캐시에 둔다
const nickOf = s => (s.tables || []).map(t => t.me || (t.allins || []).find(a => a.me?.name)?.me.name).find(Boolean) || null;
// 쉬었다 하기로 게임을 꺼 둔 동안(2026-12-26): 고장이 아니므로 마지막 보유는 두고, 테이블은 비우고, 자동 운영 상태만 새 것으로
const restOf = p => { const r = p?.cfg?.on && p.status?.rest; return r && r.phase !== 'run' ? r : null; };
const napped = p => p.err?.pilot && p.good && ['wpl-off', 'not-ready'].includes(p.err.error) && Date.parse(p.err.at) > (Date.parse(p.good.at) || 0) && restOf(p.err.pilot) ? { ...p, good: { ...p.good, at: p.err.at, tables: [], lobby: null, pilot: p.err.pilot, seat: p.good.seat ? { ...p.good.seat, pilot: p.err.pilot } : p.good.seat }, err: null } : p;
function combine() {
  const now = Date.now(), parts = HOSTS.map(h => napped({ h, ...readJ(hostFile(h)) }));
  const errNewer = p => p.err && !(p.good && Date.parse(p.good.at) > Date.parse(p.err.at));
  const fail = () => { const e = parts.find(p => p.err)?.err || { error: 'ssh' }; return { at: e.at || new Date().toISOString(), gold: null, tables: [], ...e }; };
  if (HOSTS.length === 1 && errNewer(parts[0])) return fail();   // 한 대뿐이면 끊긴 것을 바로 보임
  let use = parts.filter(p => p.good && (HOSTS.length === 1 || now - Date.parse(p.good.at) < STALE_MS)).map(p => ({ ...p, label: acctOf(p.h, p.good) }));
  if (!use.length) return fail();
  use = use.filter(p => !use.some(q => q !== p && q.label === p.label && Date.parse(q.good.at) > Date.parse(p.good.at)));   // 같은 계정이 두 컴퓨터에 잡히면(옮겨 접속) 새로 읽은 쪽만
  const away = Object.entries(readJ(ACCTS)).filter(([label, a]) => !use.some(p => p.label === label) && now - Date.parse(a.at) < AWAY_MS).sort(([, a], [, b]) => String(b.at).localeCompare(String(a.at)));
  const multi = HOSTS.length > 1 || use.length + away.length > 1;   // 탭(전체 + 계정마다)을 보일지
  // 스냅샷이 잔고를 아직 못 읽었으면(다시 연결된 직후 등) 자동 운영이 2분 안에 읽은 잔고를 씀
  for (const p of use) { const st = (p.good.pilot || p.good.seat?.pilot)?.status; p.gold = p.good.gold > 0 ? p.good.gold : st?.gold > 0 && now - (st.at || 0) < 120000 ? st.gold : null; }
  // 보유 합 = 잔고를 읽은 계정만 (아직 못 읽은 계정의 칩도 빼서 합이 반쪽짜리로 섞이지 않게)
  const sum = use.filter(p => p.gold > 0);
  return {
    at: use.map(p => p.good.at).sort().pop(), multi,
    gold: sum.length ? sum.reduce((a, p) => a + p.gold, 0) : null,
    tables: use.flatMap(p => (p.good.tables || []).map(t => ({ ...t, name: multi ? `${t.name} · ${p.label}` : t.name, acct: p.label, host: p.h.host, ...(p.gold > 0 ? {} : { money: { ...t.money, chips: 0 } }) }))),
    seats: Object.fromEntries(use.filter(p => p.good.seat).map(p => [p.h.host, p.good.seat])),
    pilots: Object.fromEntries(use.map(p => [p.h.host, p.good.pilot || p.good.seat?.pilot || null])),   // 자동 운영(설정·상태) — 실시간 패널   // 자리 관리 정보(컴퓨터마다) — '자리' 목록
    prizes: use.flatMap(p => (p.good.prizes || []).map(x => ({ ...x, acct: x.me || p.label }))).sort((x, y) => String(x.at).localeCompare(String(y.at))),   // 오늘 터진 피기·잭팟 (me = 받은 계정)
    lobbies: use.filter(p => p.good.lobby).map(p => ({ ...p.good.lobby, host: p.h.host, label: p.label })),   // 로비 AoF 탭(채널·테이블·펼쳐 본 사람) — 실시간 패널 '로비'
    accts: [
      ...use.map(p => ({ label: p.label, ...(p.label === p.h.label && p.nick ? { nick: p.nick } : {}), host: p.h.label, hk: p.h.host, gold: p.gold > 0 ? p.gold : null, chips: chipsOf(p.good), tables: p.good.tables?.length || 0,
        at: p.good.at, inSum: sum.includes(p), err: errNewer(p) ? p.err.error : null, ...(unsure(p.label) ? { unsure: true } : {}) })),
      ...away.map(([label, a]) => ({ label, gold: null, last: a.total, chips: 0, tables: 0, at: a.at, away: true, inSum: false })),   // 지금 접속하지 않은 계정 — 마지막 값만
    ],
    down: parts.filter(p => !use.some(u => u.h === p.h)).map(p => p.h.label),   // 연결 안 된 컴퓨터
  };
}
// 이음이(keep): 화면을 보든 안 보든 게임 컴퓨터와의 연결 하나를 계속 쥐고 있는 프로그램 (2026-12-16).
//   전엔 화면을 열 때마다·1분마다 게임 컴퓨터에서 읽기 프로그램을 새로 켜서(처음 읽기 8초, 바쁠 땐 90초 넘김) 멈춘 것처럼 보이고 그 컴퓨터를 더 바쁘게 했음.
//   나머지(목록·패널)는 이음이가 둔 값을 읽기만 하고, 이음이가 없으면 띄운다. 30분 동안 아무도 안 찾거나(플러그인 끔) 스크립트·설정이 바뀌면 스스로 끝남
const LOCK = path.join(CACHE, 'stream.lock'), WANT = path.join(CACHE, 'keep.want'), VIEW = path.join(CACHE, 'keep.view'), KLOG = path.join(CACHE, 'keep.log'), WANT_MS = 30 * 60000;
const KEY = `${args.host}|${args.dir}`, SELF = fileURLToPath(import.meta.url);
const ageOf = f => { try { return Date.now() - fs.statSync(f).mtimeMs; } catch { return Infinity; } };
let spawnAt = 0;
const alive = pid => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function ensureKeeper() {
  fs.mkdirSync(CACHE, { recursive: true });
  if (readText(WANT) !== KEY || ageOf(WANT) > 20000) fs.writeFileSync(WANT, KEY);
  if (settingsError() || (ageOf(LOCK) < 15000 && alive(+readText(LOCK))) || Date.now() - spawnAt < 5000) return;
  spawnAt = Date.now();
  spawn(process.execPath, [SELF, 'keep', ...process.argv.slice(3).filter(a => a !== '--stream')], { detached: true, stdio: ['ignore', 'ignore', fs.openSync(KLOG, 'a')] }).unref();
}
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
async function snapshot() {
  const bad = settingsError(); if (bad) return { error: bad };
  const t0 = Date.now();
  for (;;) {
    ensureKeeper();
    const s = readJ(SNAP, null), at = Date.parse(s?.at) || 0;
    if (s && (s.error ? at >= t0 : Date.now() - at < 45000)) return s;
    if (Date.now() - t0 > 40000) return s && !s.error && Date.now() - at < STALE_MS ? s : { at: new Date().toISOString(), gold: null, tables: [], error: s?.error || 'timeout', detail: s?.detail };
    await new Promise(r => setTimeout(r, 300));
  }
}
let recAt = 0;
function ingest(s) {   // 값은 바로, 쌓는 기록(파일 5MB)은 보는 사람이 있으면 3초·없으면 1분에 한 번
  if (Date.now() - recAt >= (ageOf(VIEW) < 15000 ? 3000 : 60000)) { recAt = Date.now(); record(s); }
  writeKeep(SNAP, s);
}
function record(s) {
  let h = s.gold > 0 && !(s.accts || []).some(a => a.inSum && a.unsure) ? readKeep(HIST, []) : null;
  if (h) {
    const last = h[h.length - 1];
    const per = (s.accts || []).filter(a => a.inSum).map(a => [a.label, Math.round(a.gold + a.chips)]);   // 계정별 보유(계정 탭의 오늘·그래프)
    if (!last || Date.parse(s.at) - Date.parse(last.t) >= 60000 || (last.k || '') !== acctKey(s)) h.push({ t: s.at, gold: Math.round(s.gold), total: totalOf(s), ...(acctKey(s) ? { k: acctKey(s) } : {}), ...(per.length ? { a: Object.fromEntries(per) } : {}) });
    const keep = Date.now() - 4 * 864e5; h = h.filter(p => Date.parse(p.t) >= keep);
    writeKeep(HIST, h);
  }
  keep(s);
}
/* 이미 센 판 표시 — 옛 파일(표시가 opponents.json 안에 있음)은 옮겨 담는다. 표시가 없는 날은 마지막으로 센 시각(to)까지를 센 것으로 본다 */
const MARKS = ['seen', 'hseen', 'lseen', 'rseen', 'sseen'];
function marksOf(op, mk) {
  for (const [day, F] of Object.entries(op)) for (const [acct, D] of Object.entries(F.acct || {})) for (const k of MARKS) if (D[k]) {
    const last = Object.keys(D[k]).reduce((m, x) => { const at = x.slice(x.lastIndexOf('|') + 1); return at > m ? at : m; }, D.to || ''); if (last) D.to = last;
    ((mk[day] ||= {})[acct] ||= {})[k] = { ...D[k], ...mk[day][acct][k] }; delete D[k];
  }
  return mk;
}
function keep(s) {   // 판 결과를 테이블별로 쌓는다 (같은 판은 한 번만)
  if (Array.isArray(s.tables)) {
    const ss = readKeep(SESS, {}), op = readKeep(OPP, {}), mk0 = readKeep(SEEN, {}), book = [];
    if (!ss || !op || !mk0) return s;   // 못 읽은 차례는 건너뜀 — 같은 판은 다음 차례에 다시 옴
    const mk = marksOf(op, mk0);
    for (const t of s.tables) {
      // 같은 이름([12])이라도 방 번호가 바뀌면(다시 들어감·방 이동) 게임처럼 새로 셈 — 전엔 이름으로만 묶어 이어 붙였음
      if (ss[t.name] && t.room && ss[t.name].room && ss[t.name].room !== t.room) { fbClose(t.name, ss[t.name], s); delete ss[t.name]; }
      const x = ss[t.name] ||= { since: s.at, room: t.room, hands: {} };
      x.room ||= t.room; x.last = s.at; x.lv = t.level || x.lv; x.acct = t.acct || x.acct;
      for (const o of t.opponents || []) if (!(x.who ||= []).includes(o) && x.who.length < 40) x.who.push(o);
      const lvName = chanOf(t);
      for (const [at, net, bb, vs, luck, st0, rk, ev] of t.recent?.list || []) {
        const st = luck && st0 ? null : st0;   // 승부가 난 판은 뺏은·내준 블라인드가 아님
        if (at && (!(at in x.hands) || (vs && !x.hands[at][2]) || (luck !== undefined && x.hands[at][3] === undefined) || (st !== undefined && x.hands[at][4] === undefined) || (rk !== undefined && x.hands[at][5] === undefined) || (ev != null && x.hands[at][6] == null))) { x.hands[at] = [net, bb, vs || null, luck, st, rk, ev ?? null, x.hands[at]?.[7] ?? t.mix ?? null]; book.push([LG.kstDay(LG.atMs(at)), { tk: `${t.name.split(' · ')[0]}${t.acct && !unsure(t.acct) ? ` · ${t.acct}` : ''}`, at, v: x.hands[at] }]); }
        if (!at || !bb) continue;
        const F = op[gameDay(at)] ||= {}, key = `${t.name}|${at}`;
        if (F.hseen?.[key]) continue;   // 계정별로 나누기 전(옛 기록)에 이미 센 판
        const D = (F.acct ||= {})[t.acct || ''] ||= { opp: {}, from: at };   // 그 계정의 하루
        const K = (mk[gameDay(at)] ||= {}), known = K[t.acct || ''], M = known || (K[t.acct || ''] = {});
        if (!known && D.to) M.upTo = D.to; if (M.upTo && at <= M.upTo) continue; if (!D.to || at > D.to) D.to = at;
        const L = (D.lv ||= {})[lvName] ||= { hands: 0, bb: 0, luck: 0, sd: 0, from: at };   // 등급별 하루 손익 (운 빼면 보기용)
        if (!(M.hseen ||= {})[key]) { M.hseen[key] = 1; L.hands++; L.bb += net / bb; L.amt = (L.amt || 0) + bb; L.un = (L.un || 0) + 1; if (at < L.from) L.from = at; }
        if (luck !== undefined && !(M.lseen ||= {})[key]) {   // 운 몫(올인 쇼다운의 실제 − 기댓값, 셋 이상 승부 포함)은 따로 한 번만
          M.lseen[key] = 1; D.lfrom = !D.lfrom || at < D.lfrom ? at : D.lfrom;
          if (luck) { const ns = [].concat(luck[0]); for (const nm of ns) { const o = D.opp[nm] ||= { net: 0, bb: 0, hands: 0 }; o.luck = (o.luck || 0) + luck[1] / bb / ns.length; o.sd = (o.sd || 0) + 1; } L.luck += luck[1] / bb; L.sd++; }   // 셋 이상 승부는 luck[0] 이 이름 배열 — 상대별 운은 고르게 나눔
        }
        if (rk !== undefined && !(M.rseen ||= {})[key]) {   // 레이크: 판마다 내 몫(1:1 쇼다운은 승률×레이크) — 등급별 하루 합과 1:1 상대별
          M.rseen[key] = 1; D.rfrom = !D.rfrom || at < D.rfrom ? at : D.rfrom; L.rake = (L.rake || 0) + rk / bb; if (luck) L.rsd = (L.rsd || 0) + 1;
          if (luck && !Array.isArray(luck[0])) { const o = D.opp[luck[0]] ||= { net: 0, bb: 0, hands: 0 }; o.rake = (o.rake || 0) + rk / bb; o.rsd = (o.rsd || 0) + 1; }
        }
        if (st && !(M.sseen ||= {})[key]) {   // 스틸: 내가 뺏은 블라인드(s)·뺏긴 블라인드(t) — 등급별 하루 합과 상대별(그 판의 맞붙은 몫)
          M.sseen[key] = 1; D.sfrom = !D.sfrom || at < D.sfrom ? at : D.sfrom; const T = (D.steal ||= {})[lvName] ||= { s: 0, sN: 0, t: 0, tN: 0 };
          if (st === 's') { T.s += net / bb; T.sN++; } else { T.t += net / bb; T.tN++; }
          for (const [name, v] of Object.entries(vs || {})) if (v) { const o = D.opp[name] ||= { net: 0, bb: 0, hands: 0 }; if (st === 's') { o.sOk = (o.sOk || 0) + v / bb; o.sOkN = (o.sOkN || 0) + 1; } else { o.sBy = (o.sBy || 0) + v / bb; o.sByN = (o.sByN || 0) + 1; } }
        }
        if (!vs || (M.seen ||= {})[key]) continue; M.seen[key] = 1; if (at < D.from) D.from = at;
        for (const [name, v] of Object.entries(vs)) { const o = D.opp[name] ||= { net: 0, bb: 0, hands: 0 }; o.net += v; o.bb += v / bb; o.hands++; const T = new Date(at); if (!isNaN(T) && !(o.last > T.toISOString())) o.last = T.toISOString(); }
      }
    }
    for (const d of Object.keys(op).sort().slice(0, -7)) delete op[d];
    for (const d of Object.keys(mk).sort().slice(0, -2)) delete mk[d];
    writeKeep(SEEN, mk); writeKeep(OPP, op);
    if (book.length) LG.open(DATA).append('r', book);
    for (const k of Object.keys(ss)) { const gone = Date.parse(s.at) - Date.parse(ss[k].last);
      if (gone > FB_GONE_MS) fbClose(k, ss[k], s);   // 테이블 기록은 2분 안 보이면 — 세션 자체는 아래 10분까지 남겨 다시 앉으면 이어 셈
      if (gone > 10 * 60000) delete ss[k]; }   // 10분 넘게 안 보이면 일어난 것으로 본다
    writeKeep(SESS, ss);
  }
  return s;
}
/* 테이블 히스토리 — 테이블이 끝나면 한 장(feedback/<id>.json)을 남김: 결과·운·실력, 상대별 결과, 나간 이유. 상대 사실(facts)은 AI 자동 조정(auto.mjs)의 근거로 씀.
   '이 상대에게 실력으로 밀렸다'는 근거로 쓰지 않음: 12-09~16 21만 판에서 100판 넘게 밀린 21명 가운데 17명에게 그 뒤엔 이겼음(2026-12-16) */
const FB = path.join(DATA, 'feedback'), AUTO = path.join(DATA, 'auto.json'), MAPF = path.join(DATA, '지도.json');
const FB_GONE_MS = 2 * 60000, FB_MIN_HANDS = 10, FB_KEEP_MS = 14 * 864e5;
const fbFile = id => path.join(FB, `${id}.json`);
const fbWrite = r => { fs.mkdirSync(FB, { recursive: true }); writeKeep(fbFile(r.id), r); };
// 자동 운영 기록에서 그 방에서 나간 이유 — '나가기 예약 <방> — <이유>'
const whyLeft = (s, name) => { const raw = String(name).split(' · ')[0]; for (const p of Object.values(s?.pilots || {})) for (const l of (p?.status?.log || []).slice().sort((a, b) => +b.at - +a.at)) { const m = Date.now() - +l.at < 9e5 && l.text?.startsWith(`나가기 예약 ${raw} — `) && l.text.slice(raw.length + 10).trim(); if (m) return m.slice(0, 160); } return null; };
function fbClose(name, x, s = null) {
  const hs = Object.entries(x.hands || {}).sort(([a], [b]) => a.localeCompare(b)), n = hs.length;
  if (n < FB_MIN_HANDS || x.fbN === n) return;
  x.fbN = n;
  const sum = f => hs.reduce((a, [, h]) => a + f(h), 0), vs = {};
  for (const [, [, b, v, l, k]] of hs) { for (const [o, c] of Object.entries(v || {})) { const z = vs[o] ||= { bb: 0, luck: 0 }; z.bb += c / b; if (c && k === 's') z.took = (z.took || 0) + c / b; if (c && k === 't') z.gave = (z.gave || 0) + c / b; } if (l) { const ns = [].concat(l[0]); for (const nm of ns) (vs[nm] ||= { bb: 0, luck: 0 }).luck += l[1] / b / ns.length; } }
  const bb = sum(h => h[0] / h[1]), luck = sum(h => h[3] ? h[3][1] / h[1] : 0), rake = sum(h => h[5] !== undefined && h[5] !== null ? h[5] / h[1] : h[3] ? h[3][2] * RAKE_HU : 0);
  const [worst, w] = Object.entries(vs).sort(([, a], [, b]) => a.bb - b.bb)[0] || [];
  const short = String(name).replace(/^AoF\s+/, '').split(' · ')[0];
  fbWrite({ id: createHash('sha1').update(`${name}|${x.since}`).digest('hex').slice(0, 12), table: short, acct: x.acct || null, from: hs[0][0], to: hs[n - 1][0], at: Date.now(), hands: n, bb, luck, rake, ...(w && w.bb < 0 ? { worst: { name: worst, ...w } } : {}), who: x.who || Object.keys(vs), vs: Object.entries(vs).map(([n, z]) => [n, +z.bb.toFixed(1), +z.luck.toFixed(1), +(z.took || 0).toFixed(1), +(z.gave || 0).toFixed(1)]).filter(z => z[1] || z[3] || z[4]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 12), why: whyLeft(s, name), facts: null });
}
// 리포트를 새 것부터. 폴더 시각이 그대로면 다시 읽지 않음 (실시간 패널은 0.3초마다 부름)
let FBC = { m: 0, list: [] };
function fbReports() {
  let m; try { m = fs.statSync(FB).mtimeMs; } catch { return []; }
  if (FBC.m !== m) FBC = { m, list: fs.readdirSync(FB).filter(f => f.endsWith('.json')).map(f => readJ(path.join(FB, f), null)).filter(r => r?.id).sort((a, b) => b.at - a.at) };
  return FBC.list;
}
// 아직 상대 사실을 못 받은 리포트를 게임 컴퓨터에 물어 채움 — 1:1 기대값 계산이 덜 됐으면 다음 차례에 다시
let fbBusy = false;
async function fbFill(s) {
  if (fbBusy) return; fbBusy = true;
  try {
    for (const r of fbReports()) if (Date.now() - r.at > FB_KEEP_MS) fs.rmSync(fbFile(r.id), { force: true });
    const r = fbReports().find(r => !r.done && Date.now() - r.at < 864e5); if (!r) return;
    const acct = (s.accts || []).find(a => a.hk && !a.away && (!r.acct || a.label === r.acct)), h = HOSTS.find(h => h.host === acct?.hk) || (HOSTS.length === 1 ? HOSTS[0] : null); if (!h) return;
    const got = await vmRun(h.host, `scripts\\fb-facts.mjs b64:${b64(JSON.stringify(r.who))}`); if (got.error) return;
    let d; try { d = JSON.parse(got.out.split('\n').pop()); } catch { return; } if (!d.who) return;
    const tries = (r.tries || 0) + 1;
    fbWrite({ ...r, facts: d.who, tries, done: tries >= 20 || !Object.values(d.who).some(x => x.pending) });
  } finally { fbBusy = false; }
}
// 방금 나와 아직 기록이 없는 테이블 — 2분 동안 안 보이면 기록하므로, 그동안 '준비 중'을 보여 줌. 판이 모자라 안 만드는 것도 이유를 보임
function fbPending(s) {
  if (!Array.isArray(s?.tables)) return [];
  const on = new Set(s.tables.map(t => t.name)), now = Date.parse(s.at);
  return Object.entries(readC(SESS) || {}).filter(([k]) => !on.has(k)).map(([k, x]) => ({ k, x, n: Object.keys(x.hands || {}).length, gone: now - Date.parse(x.last) }))
    .filter(({ x, n, gone }) => gone > 5000 && gone < 10 * 60000 && n && x.fbN !== n).sort((a, b) => a.gone - b.gone)
    .map(({ k, x, n }) => ({ table: String(k).replace(/^AoF\s+/, '').split(' · ')[0], left: clock(x.last), hands: n, few: n < FB_MIN_HANDS, min: FB_MIN_HANDS }));
}
const cfgOf = s => Object.values(s?.pilots || {}).map(p => p?.cfg).find(Boolean) || null;
function fbVerdict(r) {
  const sk = r.bb - r.luck + r.rake, ci = ci95(r.hands);
  if (r.hands < 30) return '판이 적어 잘 쳤는지 판단하기 일러요';
  if (Math.abs(sk) > ci) return sk > 0 ? '운을 빼도 잘 벌었어요' : '운을 빼도 잃었어요 — 우연으로 보기엔 커요';
  if (Math.abs(r.bb) >= 5 && r.bb * r.luck > 0 && Math.abs(r.luck) >= Math.abs(r.bb) * 0.6) return r.bb < 0 ? '잃은 건 대부분 운이에요' : '번 건 대부분 운이에요';
  return '운을 빼면 우연 범위 안이에요';
}
function histView(s = readJ(SNAP)) {
  const r1 = x => Math.round(x * 10) / 10;
  const A = fbReports(), last = A[0] ? { day: gameDay(A[0].to), by: {} } : null; for (const x of A) if (last && gameDay(x.to) === last.day) { const z = last.by[x.table.split(' ')[0]] ||= [0, 0, 0, 0]; z[0]++; z[1] += x.bb; z[2] += x.luck; z[3] += x.bb - x.luck + (x.rake || 0); }
  return { ok: true, last, pending: fbPending(s), reports: A.slice(0, 300).map(r => ({ id: r.id, table: r.table, acct: r.acct, day: gameDay(r.to), from: clock(r.from), to: clock(r.to), hands: r.hands, bb: r1(r.bb), luck: r1(r.luck), skill: r1(r.bb - r.luck + r.rake), rake: r1(r.rake || 0), ci: r1(ci95(r.hands)), verdict: fbVerdict(r), why: r.why || null, vs: r.vs || null, ...(!r.vs && r.worst ? { worst: [r.worst.name, r1(r.worst.bb)] } : {}) })) };
}
/* 올인 히스토리 — 판 장부에서 내가 올인하거나 올인을 받아 상대 패가 공개된 판. 새것부터 40개씩 */
const allinOf = h => { const o = (h.o || []).filter(q => q[2] === '올인' && q[3]); if (h.me?.[2] !== '올인' || !h.me[1] || !o.length) return null;
  return { id: h.id || null, ms: h.ms, table: String(h.t).replace(/^AoF\s+/, ''), eq: h.lu?.[2] ?? null, net: Math.round(h.net * 10) / 10, board: h.bd || null, seats: [{ me: true, name: '나', pos: h.me[0] || null, cards: h.me[1] }, ...o.map(q => ({ name: q[0], pos: q[1] || null, cards: q[3], vs: Math.round((+q[4] || 0) * 10) / 10 }))] }; };
function allins({ before = Infinity, ch = '', name = '' }) {
  const L = LG.open(DATA), out = [], N = 40;
  for (const d of L.days().reverse()) { if (LG.atMs(`${d} 00:00:00`) >= before) continue; const a = L.day(d);
    for (let i = a.length - 1; i >= 0; i--) { const h = a[i]; if (h.ms >= before || ch && h.lv !== ch) continue; const x = allinOf(h); if (!x || name && !x.seats.some(q => q.name === name)) continue; out.push(x); if (out.length > N) return { list: out.slice(0, N), more: true }; } }
  return { list: out, more: false };
}
/* 켜고 끈 기록 — 규칙은 toggles.mjs. 못 읽으면 적지 않음(지난 기록을 지키려고) */
const TOGF = path.join(DATA, '켜고끈기록.json');
const noteTog = f => { try { const o = readKeep(TOGF, {}); if (!o) return; const S = TG.load(o); if (f(S)) writeKeep(TOGF, S); } catch {} };
/* AI 자동 조정 — 규칙은 auto.mjs. 이음이가 10분마다 auto-tick 을 띄움. 모두 '직접'이면 추천만 적어 둠 */
const goldOf = s => Object.values(s?.pilots || {}).find(p => p?.cfg)?.status?.gold ?? null;
/* 스몰·빅만 남은 판에서 실제로 올인·콜한 횟수 — 날짜별, 요즘 날부터. 설정의 '스몰·빅 시작 단계'가 단계 폭 옆에 실제 비율로 보여 줌
   지금 전략(eras.mjs 의 마지막 항목)을 쓰기 시작한 뒤의 판만 셈 — 그 앞은 지금 치는 법이 아님. 그 안에서 며칠 치를 쓸지는 화면이 오차를 계산해 정함.
   날짜 파일이 그대로면 다시 안 세고, 전략 시작 시각이 바뀌면 처음부터 다시 셈 */
const SPOT_F = path.join(CACHE, 'blind-spots.json');
function blindDays() {
  try {
    const L = LG.open(DATA), at = ER.ERAS.at(-1).at, from = LG.kstDay(at), days = L.days().filter(d => d >= from), old = readC(SPOT_F, {}), C = old.at === at ? old : { at, d: {} };
    const sig = d => { for (const r of [path.join(L.RAW, 'day'), L.OLD]) try { const s = fs.statSync(path.join(r, `${d}.jsonl.gz`)); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch {} return ''; };
    let ch = C !== old; for (const d of days) { const k = sig(d); if (!k || C.d[d]?.k !== k) { C.d[d] = { k, v: LG.blindSpots(d === from ? L.day(d).filter(x => x.ms >= at) : L.day(d)) }; ch = true; } }
    for (const d of Object.keys(C.d)) if (!days.includes(d)) { delete C.d[d]; ch = true; }
    if (ch) writeC(SPOT_F, C);
    return days.reverse().map(d => [d, C.d[d].v]);
  } catch { return null; }
}
const autoView = (S, snap = readJ(SNAP), cfg = cfgOf(snap)) => ({ ok: true, at: S.at, spots: blindDays(), bank: S.bins?.st ? AU.bankOf(S.bins.st, S.bins.at) : null, tog: TG.view(TG.load(readKeep(TOGF, {}))), ladder: cfg ? { gold: goldOf(snap), rows: AU.ladder(cfg, S.bins?.st, goldOf(snap)) } : null, find: findState(), lab: LAB.view(LAB.load(S.lab)), mode: S.mode, recs: S.recs, note: S.note, own: S.own, ownA: S.ownA, log: S.log.slice(-40).reverse() });
/* 새 전략 찾기 — 무거운 계산은 이 Mac 의 백테스트 폴더가 함. 점검.json 의 run(그 프로그램 경로)이 있을 때만 몇 시간마다 부름. 결과는 find.json */
const FIND = path.join(CACHE, 'find.json'), FINDCFG = path.join(DATA, '점검.json'), FINDLOG = path.join(CACHE, 'find.log'), FINDMAP = path.join(CACHE, 'find-map.json'), ERAC = path.join(CACHE, 'panel-era.json');
const LOADF = path.join(CACHE, 'load.jsonl'), JOBF = path.join(CACHE, 'jobs.jsonl');   // 이음이가 남기는 맥 부담과 전략 찾기의 시작·끝
const findRun = () => { const r = readJ(FINDCFG, null)?.run; try { return r && path.isAbsolute(r) && fs.statSync(r).isFile() ? r : null; } catch { return null; } };
function findState() { const o = readJ(FIND, null), last = readJ(FINDCFG, null)?.last || 0; return { on: !!findRun(), last, err: readJ(FINDCFG, null)?.err || null, ...(o?.at ? { at: o.at, hands: o.hands, tried: o.tried, found: (o.found || []).length } : {}) }; }
/** 전략별 히스토리와 요즘 결과 나눠 보기 — 장부가 바뀐 뒤 10분에 한 번만 다시 셈 */
function strategyView() {
  const L = LG.open(DATA), lab = LAB.load((readKeep(AUTO, {}) || {}).lab), adds = LAB.adopted(lab), jp = lab.jp === true, key = `3|${jp}|${adds.length}|${lab.runs.map(r => r.id).join()}|${(() => { try { return fs.statSync(L.STATE).mtimeMs; } catch { return 0; } })()}`, c = readJ(ERAC, null);
  if (c?.key === key) return { ok: true, ...c.v, lab: LAB.view(lab), find: findState(), map: readJ(FINDMAP, null) };
  const now = Date.now(), all = [...L.rows()], v = { at: now, exp: LAB.tally(all, lab.runs, jp), eras: ER.byEra(all, adds), review: RV.review(all.filter(h => now - h.ms < 14 * 864e5), now) };
  fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(`${ERAC}.${process.pid}`, JSON.stringify({ key, v })); fs.renameSync(`${ERAC}.${process.pid}`, ERAC); return { ok: true, ...v, lab: LAB.view(lab), find: findState(), map: readJ(FINDMAP, null) };
}
function newsView(now = Date.now()) {
  const S = readKeep(AUTO, {}); if (!S) return { items: [] };
  const up = (S.log || []).filter(l => l.kind === 'rooms' && l.by === 'auto' && l.undo?.from === 0 && l.undo.to > 0 && now - l.at < 14 * 864e5).map(l => ({ id: `up-${l.id}`, at: new Date(l.at).toISOString(), title: `새 채널을 열었어요 — ${l.what}`, meta: [l.why], tags: ['채널'] }));
  return { items: [...LAB.news(LAB.load(S.lab), now), ...up].sort((a, b) => b.at.localeCompare(a.at)) };
}
function autoSample(s, cfg, now) {
  const V = lobbyView(s), seen = readJ(LOBSEEN), ch = {}, st = Object.values(s.pilots || {}).find(p => p?.cfg)?.status || {};
  for (const [c, m] of Object.entries(cfg.perCh || {})) { if (!(m > 0)) continue;
    const rows = V?.channel === c ? V.tables : now - (seen[c]?.at || 0) < 9e5 ? seen[c].rows : null; if (!rows) continue;
    ch[c] = [(s.tables || []).filter(t => String(t.name).replace(/^AoF\s+/, '').startsWith(`${c} `)).length, rows.filter(t => !t.mine && t.gate?.ok && t.players < t.max).length]; }
  return { at: now, on: !!cfg.on && ['full', 'joining'].includes(st.phase), ch };
}
const session = name => {
  const ss = readC(SESS);
  const x = ss[name]; if (!x) return null;
  const hs = Object.entries(x.hands).sort(([a], [b]) => a.localeCompare(b));
  if (!hs.length) return { hands: 0, net: 0, bb: 0, series: [], from: null };
  let cum = 0; const series = hs.map(([, [n, b]]) => +(cum += n / b).toFixed(2));
  const vs = {}; for (const [, [, , v]] of hs) for (const [n, x] of Object.entries(v || {})) vs[n] = (vs[n] || 0) + x;
  const sd = hs.filter(([, h]) => h[3]), luck = sd.reduce((a, [, h]) => a + h[3][1] / h[1], 0);
  const st = { s: 0, sN: 0, t: 0, tN: 0, from: (hs.find(([, h]) => h[4] !== undefined) || [])[0] };
  const rake = hs.reduce((a, [, h]) => a + (h[5] !== undefined ? h[5] / h[1] : h[3] ? h[3][2] * RAKE_HU : 0), 0);   // 레이크 몫을 안 적던 옛 판은 1:1 쇼다운만 승률 × 0.5bb 로 어림
  for (const [, [n, b, , , k]] of hs) if (k === 's') { st.s += n / b; st.sN++; } else if (k === 't') { st.t += n / b; st.tN++; }
  const opp = {}; for (const [, [, b, v, , k]] of hs) for (const [n, c] of Object.entries(v || {})) { const z = opp[n] ||= [0, 0, 0]; z[0] += c / b; if (k === 's') z[1] += c / b; else if (k === 't') z[2] += c / b; }
  for (const z of Object.values(opp)) for (let i = 0; i < 3; i++) z[i] = Math.round(z[i] * 10) / 10;
  return { opp, hands: hs.length, net: hs.reduce((a, [, [n]]) => a + n, 0), bb: cum, series, from: hs[0][0], vs, sd: sd.length, luck, st, rake };
};
// 하루 기록: label 이 있으면 그 계정 것, 없으면 모든 계정(+ 계정별로 나누기 전 옛 기록)을 합친 것
const MID = new Map();   // 합쳐 쌓인 '중수' 몫은 더 늘지 않으니(새 판은 방 이름으로 쌓임) 한 번 나눈 값을 씀 — 하루 장부를 읽는 데 0.08초라 그릴 때마다 읽으면 맥이 바빠짐
function dayData(op, day, label) {
  const D = dayRaw(op, day, label); if (!D.lv?.중수 && !D.steal?.중수) return D;
  const k = JSON.stringify([day, label ?? null, D.lv?.중수, D.steal?.중수]); let m = MID.get(k);
  if (!m || (!m.p && Date.now() - m.at > 60000)) { MID.set(k, m = { at: Date.now(), p: midParts(D, LG.open(DATA).day(day).filter(x => label == null || x.a === label), LG.atMs) }); if (MID.size > 30) MID.delete(MID.keys().next().value); }
  return m.p ? addMid(D, m.p) : D;
}
function dayRaw(op, day, label) {
  const F = (day && op[day]) || {}, per = F.acct || {}, lost = (readC(LG.open(DATA).MISSED, {}) || {})[day], one = Object.keys(per).length === 1;   // 실시간으로 놓친 판은 장부에서
  if (label != null && !(per[label] && one && lost?.n)) return per[label] || { opp: {}, lv: {}, steal: {} };
  const list = [F.opp && label == null ? F : null, ...Object.values(per), lost?.n ? lost : null].filter(Boolean);
  if (list.length === 1) return list[0];
  const out = { opp: {}, lv: {}, steal: {} }, add = (o, x) => { for (const [k, v] of Object.entries(x)) if (typeof v === 'number') o[k] = (o[k] || 0) + v; else if (k === 'from' && (!o.from || v < o.from)) o.from = v; else if (k === 'last' && !(o.last > v)) o.last = v; };
  for (const D of list) {
    for (const [n, x] of Object.entries(D.opp || {})) add(out.opp[n] ||= { net: 0, bb: 0, hands: 0 }, x);
    for (const [n, x] of Object.entries(D.lv || {})) add(out.lv[n] ||= { hands: 0, bb: 0, luck: 0, sd: 0 }, x);
    for (const [n, x] of Object.entries(D.steal || {})) add(out.steal[n] ||= { s: 0, sN: 0, t: 0, tN: 0 }, x);
    for (const k of ['from', 'lfrom', 'rfrom', 'sfrom']) if (D[k] && (!out[k] || D[k] < out[k])) out[k] = D[k];
  }
  return out;
}
// 보유 항목의 숫자 칸: 등급별 실력(운·레이크 뺀 몫) 셋 + 오늘 스틸
function dayTiles(D) {
  const stAll = Object.values(D.steal || {}).reduce((a, x) => ({ s: a.s + x.s, sN: a.sN + x.sN, t: a.t + x.t, tN: a.tN + x.tN }), { s: 0, sN: 0, t: 0, tN: 0 });
  const lvs = Object.entries(D.lv || {}).filter(([, L]) => L.hands).sort(([, a], [, b]) => b.hands - a.hands).slice(0, 3), lsc = scaleOf(...lvs.map(([, L]) => L.bb - L.luck + rakeOf(L)), stAll.s + stAll.t);
  return [...lvs.map(([name, L]) => tile(`${name} 실력`, L.bb - L.luck + rakeOf(L), `${pmt(ci95(L.hands))} · 레이크 ${bbt(-rakeOf(L))} · 결과 ${bbt(L.bb)}`, lsc)),
    ...(stAll.sN || stAll.tN ? [tile('오늘 스틸', stAll.s + stAll.t, `뺏음${stAll.sN} 뺏김${stAll.tN}`, lsc)] : [])];
}
const RAKE_HU = 0.5;   // 1:1 올인 팟(20bb)의 레이크 2.5% = 0.5bb — 레이크 몫을 안 적던 판의 어림값(× 내 승률)
const rakeOf = x => (x.rake || 0) + Math.max(0, (x.sd || 0) - (x.rsd || 0)) * 0.5 * RAKE_HU;   // 하루·상대 합: 적은 몫 + 안 적은 1:1 쇼다운은 승률 50% 로 어림
// 숫자 칸(pkm stats): bb 값은 같은 항목 안에서 가장 큰 값을 기준으로 막대 길이를 맞춤
// 실력의 95% 범위: 판당 표준편차 SD_HAND(12-09~14 95,800판, 1:1 쇼다운 운 뺀 뒤 2.55bb) × √판 × 2 — 이 폭 안의 차이는 운만으로도 나옴
const SD_HAND = 1.75, ci95 = n => 2 * SD_HAND * Math.sqrt(n), pmt = v => `±${Math.round(v * 10) / 10 >= 100 ? Math.round(v) : Math.round(v * 10) / 10}`;
const perCi = (v, n) => n >= 30 ? `/100판 ${bbs(v / n * 100)} ${pmt(ci95(n) / n * 100)}` : `${pmt(ci95(n))}bb`;
const bbt = v => Math.abs(v) >= 100 ? `${v > 0 ? '+' : ''}${Math.round(v).toLocaleString('ko-KR')}bb` : bbs(v);   // 칸 안은 좁아서 100bb 넘으면 소수점 뺌
const tile = (label, v, sub, scale) => ({ label, value: typeof v === 'number' ? bbt(v) : v, ...(sub ? { sub } : {}), ...(typeof v === 'number' && scale ? { bar: +(v / scale).toFixed(3) } : {}) });
const scaleOf = (...xs) => Math.max(10, ...xs.filter(Number.isFinite).map(Math.abs));
const levelOf = t => t.level || (/^AoF\s+(\D+?)\d*\s*\[/.exec(t.name) || [])[1] || '기타', chanOf = t => (/^AoF\s+(\S+?)\s*\[/.exec(t.name) || [])[1] || levelOf(t);   // 'AoF 중수1 [18]' → 등급 중수(상대 기록·범위표), 방 중수1(손익 — 두 방은 1bb 금액과 레이크가 다름)
const gameDay = at =>String(at).slice(0, 10).replace(/\//g, '-');   // 게임 기록 시각(한국 시간)의 날짜
// 같은 테이블 상대 → 동그란 프로필(pkm people). 지금 앉은 사람 먼저, 이번 세션에 주고받다 떠난 사람은 뒤에 흐리게.
// 누르면: 오늘 그 상대와의 전적(결과·운·레이크·레이크 전 실력·스틸) + 어떻게 읽히는지(스팟 빈도·실제 공개 패 구성) + 익스 내역
const SPOT_NAME = k => k.includes('→') ? `${k.split('→')[1]} 콜(${k.split('→')[0]} 올인에)` : `${k} 올인`;
// 유형(판단 서버가 50판 넘은 상대를 방 평균과 견줘 묶은 것) '올인루즈·콜타이트' → 배지 '올인↑콜↓'(↑ 방보다 자주·↓ 덜), 둘 다 보통이면 '보통형'
const typeParts = t => { const m = /^올인(타이트|보통|루즈)·콜(타이트|보통|루즈)$/.exec(t || ''); return m ? [m[1], m[2]] : null; };
const ARROW = { 루즈: '↑', 타이트: '↓' };
const typeBadge = t => { const p = typeParts(t); if (!p) return null; const s = (p[0] !== '보통' ? `올인${ARROW[p[0]]}` : '') + (p[1] !== '보통' ? `콜${ARROW[p[1]]}` : ''); return s || '보통형'; };
const typeLine = t => { const p = typeParts(t); if (!p) return null; const w = (x, what) => x === '보통' ? `${what} 방 평균쯤` : `${what} ${x}(방보다 ${x === '루즈' ? '자주' : '덜'})`; return `유형 · ${w(p[0], '올인')} · ${w(p[1], '콜')} — 같은 유형끼리 모은 빈도로 먼저 판단해요`; };
// 30판 안 된 상대: 게임 프로필의 평생 AoF 기록 (프로필을 열면 판단 서버가 읽어 둠) — 다른 채널 판이 섞인 참고값
const LIFE_CATS = [['premium', '프리미엄'], ['pockets', '페어'], ['high', '하이카드'], ['sc', '수딧 커넥터'], ['sg', '수딧 갭'], ['other', '기타']];
const lifeLines = L => {
  if (!L) return ['평생 기록 없음 — 플레이 매크로가 그 사람 프로필을 자동으로 열어 읽어요'];
  const loose = L.allin >= 40 ? ' · 넓게 침' : L.allin <= 25 ? ' · 타이트' : '';
  const out = [`평생 AoF ${L.hand.toLocaleString('ko-KR')}판 · 올인 ${L.allin}% · 스틸 ${L.ats}% · 올인 받고 접음 ${L.fta}%${loose}`];
  const tot = L.cats ? Object.values(L.cats).reduce((a, v) => a + (v || 0), 0) : 0;
  if (tot) out.push(`평생 보인 패 ${tot.toLocaleString('ko-KR')}개: ${LIFE_CATS.filter(([k]) => L.cats[k]).map(([k, nm]) => `${nm} ${Math.round(L.cats[k] / tot * 100)}%`).join(' · ')}`);
  out.push('다른 채널 판이 섞인 참고값이에요 — 같이 친 판이 30판 될 때까지 이 값 쪽으로 판단을 맞춰요');
  return out;
};
const GRP = [['A', 'A'], ['K', 'K'], ['pair', '페어'], ['bw', '브로드웨이'], ['weak', '약한 패']];
function personDetail(o, d) {
  const stats = [];
  if (d) { const lk = d.luck || 0, rk = rakeOf(d), sk = d.bb - lk + rk, stl = d.sOkN || d.sByN ? (d.sOk || 0) + (d.sBy || 0) : null, sc = scaleOf(d.bb, lk, rk, sk, stl);
    stats.push(tile('오늘 결과', d.bb, `${d.hands}판`, sc), ...(d.sd ? [tile('운', lk, `올인 ${d.sd}판`, sc), tile('레이크', -rk, null, sc)] : []), tile('레이크 전 실력', sk, perCi(sk, d.hands), sc), ...(stl != null ? [tile('스틸', stl, `뺏음${d.sOkN || 0} 뺏김${d.sByN || 0}`, sc)] : [])); }
  const lines = [];
  if (!o) lines.push('자리를 떠났어요 — 위 숫자는 오늘 이 상대와 주고받은 것이에요');
  else {
    lines.push(`읽기 · ${o.style || (o.exploit ? '익스 대상' : '기록 쌓는 중')} · 기록 ${(o.hands || 0).toLocaleString('ko-KR')}판`);
    if (!o.exploit && o.hands != null) lines.push(...lifeLines(o.life));
    if (o.style !== '균형형' && typeLine(o.type)) lines.push(typeLine(o.type));
    const sp = (o.read?.spots || []).filter(x => x[4] > 0).map(([k, f, pf, rf]) => `${SPOT_NAME(k)} ${f}% (방 ${pf}%${rf != null ? ` · 최근 ${rf}%` : ''})`);
    for (let i = 0; i < sp.length; i += 2) lines.push(sp.slice(i, i + 2).join(' · '));
    for (const [k, g] of Object.entries(o.read?.own || {})) lines.push(`실제 ${SPOT_NAME(k)} 패 ${g.n}개: ${GRP.filter(([x]) => g[x]).map(([x, nm]) => `${nm} ${g[x]}%`).join(' · ')}`);
    const e = o.ex;
    lines.push(e ? `익스 · 최근 판단 ${e.n.toLocaleString('ko-KR')}판 중 범위표에서 바꾼 판 ${e.ch}${e.ch ? ` (올인 ${e.push} · 폴드 ${e.fold}${e.ty ? ` · 그중 유형 맞춤 ${e.ty}` : ''})` : ''}${e.last ? ` · 마지막 ${e.last}` : ''}` : '익스 · 아직 이 상대가 걸린 판단이 없어요');
    if (o.read?.own) lines.push('범위는 이 상대가 실제로 보여 준 패 구성으로 계산해요' + (o.read.spots.some(x => x[3] != null) ? ' · 최근에 달라진 빈도는 일부 반영' : ''));
  }
  return { ...(stats.length ? { stats } : {}), lines: lines.slice(0, 10) };
}
// 이 상대를 어떻게 치는지 — 출발점(범위표·빈도·평생 기록·처음 보는 상대 평균) + 방 평균과 5%p 넘게 다른 곳에서 판단이 움직이는 방향 (최대 3개)
// 1:1 5단계(판단 서버가 이 상대에게 지금 쓰는 단계): lv5 = { sb: [단계, 이유, 연속 폴드], bb: [단계, 이유] } — 3 = 내시, 낮을수록 내 올인이 넓고 높을수록 좁음·콜이 넓음
const LV_SB = { 1: 82, 2: 71, 3: 58, 4: 50, 5: 42 }, LV_BB = { 2: 30, 3: 36, 4: 39, 5: 42, 6: 53 };
const lvMove = v => {
  const sb = v?.sb, bb = v?.bb; if (!LV_SB[sb?.[0]] && !LV_BB[bb?.[0]]) return null;
  const act = ['1:1', LV_SB[sb?.[0]] ? `올인 ${sb[0]}단계(${LV_SB[sb[0]]}%)` : null, LV_BB[bb?.[0]] ? `콜 ${bb[0]}단계(${LV_BB[bb[0]]}%)` : null].filter(Boolean).join(' · ').replace('1:1 · ', '1:1 ');
  const why = [sb?.[1] && sb[1] !== '시작' ? `올인: ${sb[1]}${sb[1] === '계단' && sb[2] ? ` (연속 폴드 ${sb[2]}번)` : ''}` : null, bb?.[1] && bb[1] !== '시작' ? `콜: ${bb[1]}` : null].filter(Boolean).join(' · ') || '시작 단계 그대로';
  return { act, why };
};
const lvShort = v => { const s = LV_SB[v?.sb?.[0]] ? `올인 ${v.sb[0]}` : null, b = LV_BB[v?.bb?.[0]] ? `콜 ${v.bb[0]}` : null; return s || b ? [s, b].filter(Boolean).join(' · ') : null; };
const howOf = o => {
  const n = o.hands || 0, L = o.life, lv = lvMove(o.lv5);
  const base = o.style === '균형형' ? '균형형 — 범위표대로' : o.exploit ? `기록 ${n.toLocaleString('ko-KR')}판 — 이 사람 빈도로 맞춤` : L ? `기록 ${n}판 — 평생 기록 쪽으로 맞춤` : `기록 ${n}판 — 처음 보는 상대 평균으로`;
  if (o.style === '균형형') return { base, moves: lv ? [lv] : [] };
  const moves = (o.read?.spots || []).filter(x => !(lv && /^SB(→BB)?$/.test(x[0])) && x[4] >= 10 && Math.abs(x[1] - x[2]) >= 5)
    .sort((a, b) => Math.abs(b[1] - b[2]) * Math.sqrt(b[4]) - Math.abs(a[1] - a[2]) * Math.sqrt(a[4])).slice(0, 3)
    .map(([k, f, pf]) => { const more = f > pf; if (!k.includes('→')) return { why: `${k} 올인 ${f}% (방 ${pf}%)`, act: more ? '받으면 넓게 콜' : '받으면 좁게 콜' };
      const [from, to] = k.split('→'); return { why: `${to} 콜 ${f}% (방 ${pf}%)`, act: more ? `내 ${from} 올인 좁힘` : `내 ${from} 올인 넓힘` }; });
  if (!moves.length && !o.exploit && L) {
    if (L.allin >= 40 || L.allin <= 25) moves.push({ why: `평생 올인 ${L.allin}%`, act: L.allin >= 40 ? '받으면 넓게 콜' : '받으면 좁게 콜' });
    if (L.fta >= 70 || L.fta <= 45) moves.push({ why: `올인 받고 접음 ${L.fta}%`, act: L.fta >= 70 ? '내 올인 넓힘' : '내 올인 좁힘' });
  }
  const by = new Map(); for (const m of moves) by.has(m.act) ? by.get(m.act).push(m.why) : by.set(m.act, [m.why]);   // 같은 대응은 한 줄로
  return { base, moves: [...(lv ? [lv] : []), ...[...by].map(([act, w]) => ({ act, why: w.join(' · ') }))] };
};
/* 상대 비율 → 내 폭 (상대 탭). 내 폭 = 단계 범위 + 빅 콜은 이득표 보정까지 끝난 값. 표는 게임 컴퓨터의 판단 코드에서 한 시간마다 읽어 둠(읽기만), 못 읽으면 단계 폭만 */
const WIDTH_JS = `const fs=require('fs');import('file:///'+process.cwd().replace(/\\\\/g,'/')+'/scripts/exploit.mjs').then(async X=>{const who={};try{const A=await import('file:///'+process.cwd().replace(/\\\\/g,'/')+'/scripts/aof.mjs');for(const l of ['피쉬','초보','중수','프로'])who[l]=Object.fromEntries(Object.entries(A.nashWho(l)).filter(([,t])=>t!=='지정'))}catch(e){who.err=e.message}const C=c=>c.length===2?6:c[2]==='s'?4:12,W=s=>s?Math.round([...s].reduce((a,c)=>a+C(c),0)/13.26):null;const sb={2:{},4:{}},bb={};for(const n of [2,4])for(let l=2;l<=5;l++)sb[n][l]=W(X.lv5Range('SB',l,n));for(let l=2;l<=6;l++)bb[l]=W(X.lv5Range('BB',l));const opt={};let p0=0,step=1;try{const T=JSON.parse(fs.readFileSync('opt-table.json','utf8'));p0=T.p0;step=T.step;if(X.OPT&&X.OPT_ON.B)for(const [lv,R] of Object.entries(T.B||{})){opt[lv]={};for(let l=2;l<=6;l++){const s=X.lv5Range('BB',l);opt[lv][l]=R.map(r=>Math.round(T.cls.reduce((a,c,i)=>a+((s.has(c)?r[i]>=-X.OPT_M:r[i]>X.OPT_M)?C(c):0),0)/13.26))}}}catch(e){opt.err=e.message}console.log(JSON.stringify({who,sb,bb,opt,p0,step,min:X.OPT_MIN}));process.exit(0)});`;
const WIDTH_F = path.join(CACHE, 'panel-width.json'); let widthBusy = 0;
const widths = () => {
  const c = readC(WIDTH_F, {}), now = Date.now();
  if (!(now - c.at < 36e5 && c.who) && now - widthBusy > 300000) { widthBusy = now; (async () => { for (const h of HOSTS) { const r = await vmRun(h.host, `-e "eval(Buffer.from('${b64(WIDTH_JS)}','base64').toString())"`); if (r.error) continue; try { const d = JSON.parse(r.out.split('\n').pop()); if (d.sb?.[2] && d.bb) { writeC(WIDTH_F, { at: Date.now(), ...d }); return; } } catch {} } })().catch(() => {}); }
  return c.bb ? c : null;
};
/** → { sb: 상대 스몰 올인 { f, avg, n }, bb: 상대 빅 콜, call: 내 빅 콜 { w, nash, why }, push: 내 스몰 올인 } */
const planOf = (o, { level, players }, cfg, W, F) => {
  if (!o.lv5) return null;
  const act = F?.full ? F.mine?.[o.name] || {} : null;   // 내가 이 사람에게 실제로 친 [횟수, 판] (모든 채널). 아직 세는 중이면 null
  const spot = k => { const x = (o.read?.spots || []).find(s => s[0] === k); return x && x[4] > 0 ? { f: x[1], avg: x[2], n: x[4] } : null; }, sb = spot('SB'), bb = spot('SB→BB');
  const two = players === 2, SB = W?.sb?.[two ? 2 : 4] || LV_SB, BB = W?.bb || LV_BB, auto = o.style === '균형형' ? '균형형' : W?.who?.[/^중수/.test(level || '') ? '중수' : level]?.[o.name], fix = (cfg?.nashList || []).includes(o.name), nash = fix || !!auto || two && cfg?.nash2 !== false, nw = fix ? '내시로 고정한 상대' : auto ? '내시대로 치는 상대라 내시' : '방에 둘뿐이라 내시';
  const [sl, sy, ss] = o.lv5.sb, [bl, by] = o.lv5.bb, R = W?.opt?.[/^중수/.test(level || '') ? '중수' : level]?.[bl];
  let cw = BB[bl], cy = by === '시작' ? '시작 폭' : by;
  if (R && sb && sb.n >= W.min) { const x = Math.max(0, Math.min(R.length - 1, (sb.f - W.p0) / W.step)), i = Math.floor(x), v = Math.round(R[i] + (x - i) * ((R[i + 1] ?? R[i]) - R[i])); if (v !== cw) { cw = v; cy = '이 사람 비율에 맞춤'; } }
  return { sb, bb, call: { ...(nash ? { w: BB[3], nash: BB[3], why: nw } : { w: cw ?? null, nash: BB[3], why: cy }), act: act && (act.call || [0, 0]) }, push: { ...(nash ? { w: SB[3], nash: SB[3], why: nw } : { w: SB[sl] ?? null, nash: SB[3], why: sy === '시작' ? '시작 폭' : sy === '계단' ? `${ss}번 이어서 접음` : sy }), act: act && (act.push || [0, 0]) } };
};
/* 자료 상태 — 장부에 쌓인 판을 날마다 세어 두고(파일이 그대로면 다시 안 읽음), 판단 서버가 읽은 마지막 판 번호를 시각으로 바꿈 */
const COUNT_F = path.join(CACHE, 'count.json');
export function dataView(now = Date.now()) {
  const L = LG.open(DATA), C = readC(COUNT_F, {}), days = L.days(), today = LG.kstDay(now); let ch = false;
  const size = d => { for (const r of [path.join(L.RAW, 'day'), L.OLD]) try { const s = fs.statSync(path.join(r, `${d}.jsonl.gz`)); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch {} return ''; };
  for (const d of days) { const k = size(d); if (C[d]?.k === k) continue; ch = true; const v = { n: 0, dec: 0, last: 0, lo: 0, hi: 0, lv: {} };
    for (const h of L.day(d)) { v.n++; if (h.dec) v.dec++; if (h.ms > v.last) v.last = h.ms; if (h.id) { if (!v.lo || h.id < v.lo) v.lo = h.id; if (h.id > v.hi) v.hi = h.id; } v.lv[h.lv || '모름'] = (v.lv[h.lv || '모름'] || 0) + 1; }
    C[d] = { k, v }; }
  for (const d of Object.keys(C)) if (!days.includes(d)) { delete C[d]; ch = true; } if (ch) writeC(COUNT_F, C);
  const when = id => { if (!id) return null; const d = days.filter(d => C[d].v.lo && C[d].v.lo <= id).pop(); if (!d) return null; if (id >= C[d].v.hi) return { ms: C[d].v.last, newer: 0 }; let ms = 0, newer = 0; for (const h of L.day(d)) if (h.id) { if (h.id <= id) ms = Math.max(ms, h.ms); else newer++; } return { ms: ms || null, newer: newer + days.filter(x => x > d).reduce((a, x) => a + C[x].v.n, 0) }; };
  const sum = f => days.reduce((a, d) => a + f(C[d].v), 0), st = (() => { try { return Math.round(fs.statSync(L.STATE).mtimeMs); } catch { return null; } })(), z = { n: 0, dec: 0, lv: {} }, seen = s => s && { hands: s.hands, live: s.live, to: s.to || null, from: s.from || null, ...when(s.lastId) };
  return { ok: true, at: now, total: sum(v => v.n), dec: sum(v => v.dec), from: days[0] || null, days: days.length, last: days.reduce((a, d) => Math.max(a, C[d].v.last), 0) || null, collected: st, today: { day: today, ...(({ n, dec, lv }) => ({ n, dec, lv }))(C[today]?.v || z) }, recent: days.slice(-7).reverse().map(d => [d, C[d].v.n, C[d].v.dec]),
    hosts: HOSTS.map(h => { const c = readJ(hostFile(h)), g = c.good, x = g?.data, j = x?.judge; if (!g || now - Date.parse(g.at) > 2 * 864e5) return null; const fresh = now - Date.parse(g.at) < STALE_MS;
      return { label: h.label, link: fresh, on: !!j && fresh && x.now - j.at < 60000, judge: j ? { at: j.at, startedAt: j.startedAt, code: j.code, strategy: j.strategy, seen: seen(j.seen) } : null, ready: seen(x?.ready), files: x?.files || null }; }).filter(Boolean) };
}
/* 컷오프·버튼이 혼자 올인했을 때 내가 받은 비율 — 장부에서 날마다 세어 둠(파일이 그대로면 다시 안 읽음). 한 번에 이틀치씩만 세어 화면을 막지 않음 */
const FACED_F = path.join(CACHE, 'faced.json'), NASH_CALL = { 'CO→BTN': 9.2, 'CO→SB': 11.5, 'BTN→SB': 14.9, 'CO→BB': 14, 'BTN→BB': 18.4 };
let facedC = null, facedAt = 0, facedSum = null;
const facedAll = () => {
  if (Date.now() - facedAt < (facedSum?.full ? 60000 : 1000)) return facedSum; facedAt = Date.now();
  try {
    const L = LG.open(DATA), C = facedC ||= readC(FACED_F, {}), days = L.days(), size = d => { for (const r of [path.join(L.RAW, 'day'), L.OLD]) try { const s = fs.statSync(path.join(r, `${d}.jsonl.gz`)); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch {} return ''; };
    const todo = days.filter(d => C[d]?.k !== size(d) || !C[d].m); for (const d of todo.slice(-2)) { const rows = L.day(d); C[d] = { k: size(d), v: LG.faced(rows), m: LG.mineVs(rows) }; }
    for (const d of Object.keys(C)) if (!days.includes(d)) delete C[d];
    if (todo.length) writeC(FACED_F, C);
    if (todo.length || !facedSum) { const by = {}, mine = {}, add = (O, V) => { for (const [n, m] of Object.entries(V || {})) for (const [k, [a, b]] of Object.entries(m)) { const z = (O[n] ||= {})[k] ||= [0, 0]; z[0] += a; z[1] += b; } }; for (const { v, m } of Object.values(C)) { add(by, v); add(mine, m); } facedSum = { by, mine, full: todo.length <= 2 }; }
  } catch {}
  return facedSum;
};
/** → [{ pos, f, avg, n, call: { w, k, n, nash, far }|null, by: [[내 자리, 받음, 답한 판, 내시]] }] · far = 내시와의 차이가 우연으로 보기 어려울 때 1·-1 */
/* 오늘 만난 방 — 상대마다 방별 [방, 같이 친 판, 그 사람과의 내 손익, 그 사람이 그 방에서 번 값, 번 값을 센 판, 마지막 판 시각]. 오늘 장부 파일이 그대로면 다시 안 셈. label = 계정(없으면 모든 계정) */
const MET_F = path.join(CACHE, 'panel-met.json'); let metC = null;
const metToday = (label = null) => {
  try {
    const L = LG.open(DATA), day = LG.kstDay(Date.now()), k = [path.join(L.RAW, 'day'), L.OLD].map(r => { try { const s = fs.statSync(path.join(r, `${day}.jsonl.gz`)); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch { return ''; } }).join('|'), id = label ?? '';
    metC ||= readC(MET_F, {}); if (metC.k !== `3|${day}|${k}`) metC = { k: `3|${day}|${k}`, m: {} };   // 앞의 3 = 계산이 바뀌면 올려 옛 캐시를 버림
    if (!metC.m[id]) { const M = LG.metRooms(L.day(day), { hero: label }); metC.m[id] = Object.fromEntries(Object.entries(M).map(([n, R]) => [n, R.map(r => [r.t.replace(/^AoF\s+/, ''), r.hands, r.vs, r.own, r.ownN, r.to])])); writeC(MET_F, metC); }
    return metC.m[id];
  } catch { return {}; }
};
const MET_TOP = 4;   // 목록 항목에는 판이 많은 방 네 곳까지(한 화면에 다른 줄과 함께 보이게). 실시간 패널의 표는 더 길게 보여 줌
const metLines = R => { if (!R?.length) return []; const top = R.slice().sort((a, b) => b[1] - a[1]).slice(0, MET_TOP);
  return [`오늘 만난 방 ${R.length}곳${R.length > top.length ? ` · 판이 많은 ${top.length}곳만` : ''} — 방 · 같이 친 판 · 이 사람과 내 손익 · 이 사람이 그 방에서 번 값`, ...top.map(r => `${r[0]} · ${r[1].toLocaleString('ko-KR')}판 · 나와 ${bbs(r[2])} · 이 사람 ${r[4] ? bbs(r[3]) : '모름'}${r[4] && r[4] < r[1] ? ` (${r[1] - r[4]}판은 패가 안 보여 뺌)` : ''}`)]; };
const opensOf = (o, players, F) => ['CO', 'BTN'].filter(p => players > (p === 'CO' ? 3 : 2)).map(pos => {
  const x = (o.read?.spots || []).find(s => s[0] === pos), m = F?.full && F.by[o.name] || {}, by = ['BTN', 'SB', 'BB'].filter(q => m[`${pos}→${q}`]).map(q => [q, ...m[`${pos}→${q}`], NASH_CALL[`${pos}→${q}`]]);
  const n = by.reduce((a, b) => a + b[2], 0), k = by.reduce((a, b) => a + b[1], 0), nash = n ? by.reduce((a, b) => a + b[2] * b[3], 0) / n : 0, q = nash / 100, z = n ? (k / n - q) / Math.sqrt(q * (1 - q) / n) : 0;
  return { pos, ...(x && x[4] > 0 ? { f: x[1], avg: x[2], n: x[4] } : { n: 0 }), wait: !F?.full, call: n ? { w: Math.round(k / n * 100), k, n, nash: Math.round(nash), far: n >= 20 && Math.abs(z) > 2 ? Math.sign(z) : 0 } : null, by };
});
const peopleOf = (t, vs = {}, D = {}) => {
  const here = t.opps || (t.opponents || []).map(name => ({ name })), seated = new Set(here.map(o => o.name));
  const face = (name, v) => ({ name, initial: /^G_\d+$/.test(name) ? name.slice(-2) : Array.from(name)[0], ...(v ? { value: won(v, true), tone: v > 0 ? 'up' : 'down' } : { value: '0' }) });
  const now = here.map(o => { const n = o.hands || 0; return { ...face(o.name, vs[o.name]), sub: `${n.toLocaleString('ko-KR')}판${!o.exploit && o.life ? ` · 평생 올인 ${o.life.allin}%` : ''}`, badge: o.style === '균형형' ? '균형형' : typeBadge(o.type) || (o.exploit ? '익스' : `${n}/${t.minHands || 30}`), detail: personDetail(o, D[o.name]) }; });
  const gone = Object.entries(vs).filter(([name, v]) => !seated.has(name) && v).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .map(([name, v]) => ({ ...face(name, v), sub: '떠남', badge: '나감', muted: true, detail: personDetail(null, D[name]) }));
  return [...now, ...gone].slice(0, 20);
};
// pkm 그래프는 점을 앞에서부터 200개만 그림 → 전체를 고르게 200개 이하로 줄임 (처음·마지막 점은 꼭 넣음)
const thin = (a, max = 200) => a.length <= max ? a : Array.from({ length: max }, (_, i) => a[Math.round(i * (a.length - 1) / (max - 1))]);
const clock = at => { const v = String(at || ''); return /T.*(Z|[+-]\d\d:?\d\d)$/.test(v) ? new Date(Date.parse(v) + 9 * 3600e3).toISOString().slice(11, 16) : v.slice(11, 16); };   // 게임 기록 'YYYY-MM-DD HH:MM:SS'(한국 시각) 또는 ISO(UTC) → 한국 HH:MM

const WHY = {
  settings: ['연결 정보를 넣어 주세요', '준비와 설정에서 게임 컴퓨터 ssh 이름과 aof 폴더를 적어 주세요'],
  'settings-bad': ['연결 정보를 다시 확인해 주세요', 'ssh 이름은 영문·숫자로, aof 폴더는 C:/… 처럼 적어 주세요'],
  ssh: ['게임 컴퓨터에 접속하지 못했어요', 'VM 이 켜져 있는지, 이 Mac 에서 ssh 로 들어갈 수 있는지 확인해 주세요'],
  timeout: ['게임 컴퓨터가 답하지 않아요', 'VM 이 바쁘거나 멈췄을 수 있어요. 5분 뒤 다시 가져와요'],
  parse: ['게임 컴퓨터에서 읽은 값이 이상해요', 'aof 폴더에 scripts/wpl-snapshot.mjs 가 있는지 확인해 주세요'],
  'wpl-off': ['WPL 이 꺼져 있어요', 'WPL 을 켜면 다음 가져오기 때 보여요'],
  'not-ready': ['WPL 화면을 읽을 준비가 아직 안 됐어요', 'WPL 을 켠 직후면 잠시 뒤 다시 가져와요'],
};
const tabName = a => a.nick || a.label;   // 계정 탭 이름 = 게임 닉네임(옛 스크립트라 못 읽었으면 설정의 본계·부계)
const mdhm = iso => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${hm(iso)}`; };
const problem = s => { const [title, hint] = WHY[s.error] || ['값을 읽지 못했어요', String(s.error)]; return { id: 'error', title, meta: [hint, ...(s.detail ? [s.detail] : [])], tags: ['확인 필요'] }; };

// 최근 올인 판 한 줄: 올인한 순서대로 '자리 닉 패 올인 → 자리 닉 패 콜', 나는 '나'. 패는 끝난 판에 공개된 것만 (안 보였으면 '패 안 보임')
const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
const cardsTxt = c => c ? c.split(' ').map(x => x[0] + (SUIT[x[1]] || x[1])).join('') : '패 안 보임';
// 보유 항목의 최근 변동 한 줄 — 자리 없이 시각 · 테이블 · 내 패 → 상대 패 · 내 승률 · 결과(bb). 누르면 테이블 목록의 그 테이블 최근 올인으로
const movedRow = (t, a) => {
  const order = [a.me, ...a.opps].sort((x, y) => (x.act === '올인' ? 0 : 1) - (y.act === '올인' ? 0 : 1)), tb = t.name.replace(/^AoF\s+/, '');
  const parts = [clock(a.at), { tag: tb.replace(/^\S+\s+/, '') }];
  order.forEach((o, i) => { if (i) parts.push('→'); parts.push({ cards: o.cards || '??', ...(o === a.me ? { mark: true } : {}) }); });
  if (a.eq != null) parts.push(`${Math.round(a.eq * 100)}%`);
  parts.push(`${a.net > 0 ? '+' : ''}${Math.abs(a.net) < 1 ? a.net.toFixed(1) : Math.round(a.net)}`);   // 1bb 아래(사이드 팟 등)는 0 으로 보이지 않게
  return { text: `${clock(a.at)} ${tb} ${order.map(o => `${o === a.me ? '나' : o.name} ${cardsTxt(o.cards)} ${o.act}`).join(' → ')} · ${bbs(a.net)}${a.eq != null ? ` (내 승률 ${Math.round(a.eq * 100)}%)` : ''}`,
    parts, tone: a.net > 0 ? 'up' : a.net < 0 ? 'down' : undefined, to: t.name, feed: '테이블', fold: true };
};
// 목록 한 벌 — 한 번 가져올 때도, 흘려보내기(--stream)에서 새 값이 올 때마다도 같은 것을 낸다
/* 큐브 보상 — 우편으로 오는 다이아 큐브 보상은 게임 기록에 안 남아, 우편함 도착 목록에서 사람이 금액을 넣음 (2027-01-01 사용자 요청). [{ id 우편이 온 때(ms), host, amount 원 }]
   수익 그래프와 오늘 요약에 더함. '예정 페이백'은 받기 전 어림이라 어디에도 더하지 않으므로 두 번 세지 않음 */
const CUBEF = path.join(DATA, 'cube.json'), cubes = () => (readJ(CUBEF, {}).list || []).filter(x => x.id > 0 && x.amount > 0);
function setCube(host, id, amount, now = Date.now()) {
  id = +id; amount = Math.round(+amount); if (!(id > 0) || id > now + 60000) return { ok: false, error: '어느 우편인지 모르겠어요' };
  if (!(amount === 0 || (amount >= 1e6 && amount <= 1e12))) return { ok: false, error: '금액은 0.01억에서 10,000억 사이로 적어요' };
  const list = cubes().filter(x => x.id !== id || x.host !== host); if (amount) list.push({ id, host, amount, at: now }); writeKeep(CUBEF, { list: list.sort((a, b) => a.id - b.id) }); return { ok: true };
}
/* 오늘 받은 내 피기·잭팟(kind) — 판단 서버가 터진 순간 적어 둔 것(게임 컴퓨터 aof/prizes.live.jsonl) */
function prizeInfo(s, label = null) {
  const list = (s.prizes || []).filter(x => x.amount > 0 && (label == null || x.acct === label)).slice().reverse();
  const J = list.filter(x => x.kind === '잭팟').length, P = list.length - J;
  return { list, sum: list.reduce((a, x) => a + x.amount, 0), sub: [P && `피기 ${P}번`, J && `잭팟 ${J}번`].filter(Boolean).join(' · '), rows: list.map(x => `${hm(x.at)} ${String(x.table || '').replace(/^AoF\s+/, '')} ${x.kind || '피기'} ${won(x.amount)}${x.hands != null ? ` · ${x.hands}판${x.exact ? '' : ' 이상'} 만에` : ''}`) };
}
function render(mode, s) {
if (mode === 'live') return { items: [], live: liveView(s) };
if (mode === 'asset') {
  if (s.error) return ({ items: [problem(s)] });
  if (s.gold == null) return ({ items: [{ id: 'asset', title: '보유 코인을 아직 못 읽었어요', meta: ['로비나 테이블에서 잔고가 한 번 갱신되면 보여요', `${hm(s.at)} 기준`] }] });
  let h = []; try { h = JSON.parse(fs.readFileSync(HIST, 'utf8')); } catch {}
  const today = h.filter(p => p.total != null && dayOf(p.t) === dayOf(s.at) && (p.k || '') === acctKey(s)), start = today[0], total = totalOf(s), chips = chipsOf(s);
  const accts = !s.multi ? [] : (s.accts || []).map(a => ({ label: tabName(a), value: a.away ? won(a.last) : a.gold != null ? won(a.gold + a.chips) : '?',
    sub: a.away ? `접속 안 함 · ${mdhm(a.at)} 값 · 합에서 뺌` : a.gold == null ? `잔고 못 읽음 · 합에서 뺌` : a.err ? `연결 끊김 · ${hm(a.at)} 값` : `테이블 ${a.tables}개` }));
  const ses = s.tables.map(t => session(t.name)).filter(Boolean), sum = ses.reduce((a, r) => a + r.net, 0);
  const delta = start ? total - start.total : 0;
  const op = readJ(OPP), day = LG.kstDay(Date.now()), DAY = dayData(op, day, null);
  // 보유가 크게 바뀐 까닭 — 모든 테이블의 최근 올인 판(내 패 대 상대 패) 가운데 새것 두 판. 블라인드만 오간 판은 뺌
  const moved = s.tables.flatMap(t => (t.allins || []).map(a => [t, a])).sort(([, x], [, y]) => String(y.at).localeCompare(String(x.at))).slice(0, 2);
  const pz = prizeInfo(s);
  const item = {
    id: 'asset', title: `보유 ${won(total)}`, tone: delta > 0 ? 'up' : delta < 0 ? 'down' : undefined,
    stats: [
      { label: '오늘', value: start && today.length > 1 ? won(delta, true) : '처음 잼', ...(start ? { sub: `${won(start.total)}부터` } : {}) },
      { label: '잔고', value: won(s.gold), sub: `칩 ${won(chips)}` },
      ...accts,
      ...dayTiles(DAY),
      ...(pz.list.length ? [{ label: '오늘 피기·잭팟', value: won(pz.sum), sub: pz.sub }] : []),
    ],
    meta: [`테이블 ${s.tables.length}개 · 손익 합 ${won(sum, true)}`, ...pz.rows.slice(0, 3), ...(s.down?.length && HOSTS.length > 1 ? [`연결 안 된 컴퓨터: ${s.down.join(', ')}`] : []),
      `${hms(s.at)} 기준 · 실력 = 운·레이크 뺀 몫${DAY.sfrom ? ` · 스틸은 ${clock(DAY.sfrom)}부터` : ''}`],
  };
  if (moved.length) item.fold = { label: '최근 변동', open: true, rows: moved.map(([t, a]) => movedRow(t, a)) };
  if (today.length >= 2) item.chart = { label: '오늘 보유 코인', unit: '억', zero: false, points: thin(today).map(p => ({ t: p.t, v: +(p.total / 1e8).toFixed(4) })) };
  if (!s.multi) return ({ items: [item] });
  return ({ items: [{ ...item, tab: '전체' }, ...s.accts.map(a => acctAsset(s, h, a, op, day))] });   // 계정 탭: 전체 + 닉네임마다
}
// 계정 탭의 보유 항목 — 그 계정만의 보유·오늘·잔고·테이블 손익 합·등급별 실력·피기·최근 변동·그래프
//   지금 접속하지 않은 계정(away)은 마지막 값과 오늘 그 계정으로 친 기록만
function acctAsset(s, h, a, op, day) {
  const tab = tabName(a), mine = s.tables.filter(t => t.acct === a.label), id = `asset:${a.label}`;
  if (a.gold == null && !a.away) return { id, tab, title: '보유 코인을 아직 못 읽었어요', meta: ['로비나 테이블에서 잔고가 한 번 갱신되면 보여요'] };
  const total = a.away ? a.last : a.gold + a.chips, pts = h.filter(p => p.a && p.a[a.label] != null && dayOf(p.t) === dayOf(s.at)), start = pts[0], delta = start ? total - start.a[a.label] : 0;
  const sum = mine.map(t => session(t.name)).filter(Boolean).reduce((x, r) => x + r.net, 0), pz = prizeInfo(s, a.label);
  const item = { id, tab, title: `보유 ${won(total)}`, tone: delta > 0 ? 'up' : delta < 0 ? 'down' : undefined,
    stats: [
      { label: '오늘', value: start && pts.length > 1 ? won(delta, true) : a.away && !start ? '기록 없음' : '처음 잼', ...(start ? { sub: `${won(start.a[a.label])}부터` } : {}) },
      ...(a.away ? [] : [{ label: '잔고', value: won(a.gold), sub: `칩 ${won(a.chips)}` },
        { label: '테이블 손익', value: won(sum, true), sub: `테이블 ${mine.length}개`, ...(mine.length ? { to: `_요약:${tab}`, feed: '테이블' } : {}) }]),
      ...dayTiles(dayData(op, day, a.label)),
      ...(pz.list.length ? [{ label: '오늘 피기·잭팟', value: won(pz.sum), sub: pz.sub }] : []),
    ],
    meta: [a.away ? `지금 접속하지 않은 계정이에요 · ${mdhm(a.at)} 값 · 전체 합에서 뺌` : a.unsure ? '게임을 켜고 아직 테이블에 앉지 않아 어느 계정인지 몰라요 — 앉으면 그 계정 기록으로 이어져요'
      : a.err ? `연결 끊김 · ${hm(a.at)} 값` : `${hms(a.at || s.at)} 기준`, ...pz.rows.slice(0, 3)] };
  const moved = mine.flatMap(t => (t.allins || []).map(x => [t, x])).sort(([, x], [, y]) => String(y.at).localeCompare(String(x.at))).slice(0, 2);
  if (moved.length) item.fold = { label: '최근 변동', open: true, rows: moved.map(([t, x]) => movedRow(t, x)) };
  if (pts.length >= 2) item.chart = { label: '오늘 보유 코인', unit: '억', zero: false, points: thin(pts).map(p => ({ t: p.t, v: +(p.a[a.label] / 1e8).toFixed(4) })) };
  return item;
}
const allinFold = t => {   // 테이블 항목 아래 펼치는 줄 — 최근 5판, 한 판 한 줄(시각·자리·카드 칩·내 승률·결과), 처음엔 접어 둠
  const rows = (t.allins || []).slice(0, 5).map(a => {
    const who = o => `${o.pos || '?'} ${o === a.me ? '나' : o.name} ${cardsTxt(o.cards)} ${o.act}`;
    const order = [a.me, ...a.opps].sort((x, y) => (x.act === '올인' ? 0 : 1) - (y.act === '올인' ? 0 : 1));
    // 짧게 그리는 조각: 시각 · (자리 알약 + 카드 칩) → … · 내 승률 · 결과. 내 자리·패는 강조(mark). 글(text)은 화면 읽기용으로 그대로
    const parts = [clock(a.at)];
    order.forEach((o, i) => { if (i) parts.push('→'); parts.push({ tag: o.pos || '?', ...(o === a.me ? { mark: true } : {}) }, { cards: o.cards || '??', ...(o === a.me ? { mark: true } : {}) }); });
    if (a.eq != null) parts.push(`${Math.round(a.eq * 100)}%`);
    parts.push(`${a.net > 0 ? '+' : ''}${Math.abs(a.net) < 1 ? a.net.toFixed(1) : Math.round(a.net)}`);   // 1bb 아래(사이드 팟 등)는 0 으로 보이지 않게
    return { text: `${clock(a.at)} ${order.map(who).join(' → ')} · ${bbs(a.net)}${a.eq != null ? ` (내 승률 ${Math.round(a.eq * 100)}%)` : ''}`, parts, tone: a.net > 0 ? 'up' : a.net < 0 ? 'down' : undefined };
  });
  return rows.length ? { label: `최근 올인 ${rows.length}판`, rows } : null;
};
if (mode === 'tables') {
  const op = readJ(OPP), day = Object.keys(op).sort().pop(), OPD = t => dayData(op, day, t.acct ?? null).opp || {};   // 오늘 그 계정의 상대별 전적(프로필 상세)
  if (s.error) return ({ items: [problem(s)] });
  const rank = t => t.headsUp ? 0 : t.players <= 1 ? 2 : 1;
  const num = t => +((/\[(\d+)\]/.exec(t.name) || [])[1] || 999);
  const order = [...s.tables].sort((a, b) => rank(a) - rank(b) || num(a) - num(b));
  // 목록에는 요약 칸만(계정 탭마다 하나) — 테이블마다 이번 세션 손익 한 칸, 칸을 누르면 그 테이블 세부 화면(drill). 한 화면에 다 보이게
  const nickOfT = t => tabName((s.accts || []).find(a => a.label === t.acct) || { label: t.acct });
  const summary = (tab, ts, a) => {
    const id = tab ? `_요약:${tab}` : '_요약';
    if (!ts.length) return { id, ...(tab ? { tab } : {}), title: '앉은 테이블이 없어요', meta: [a?.away ? '지금 접속하지 않은 계정이에요' : '테이블에 앉으면 여기에 칸이 생겨요'] };
    const rs = ts.map(t => [t, session(t.name)]), sum = rs.reduce((x, [, r]) => x + (r?.net || 0), 0), big = Math.max(1, ...rs.map(([, r]) => Math.abs(r?.net || 0)));
    const hu = ts.filter(t => t.headsUp).length, neg = ts.filter(t => t.ev?.ev < 0 && !t.headsUp && t.players > 1).length;
    return { id, ...(tab ? { tab } : {}), title: `테이블 ${ts.length}개 · 합 ${won(sum, true)}`, tone: sum > 0 ? 'up' : sum < 0 ? 'down' : undefined,
      tags: [...(hu ? [`1:1 ${hu}개 — 일어나기 권장`] : []), ...(neg ? [`기대 마이너스 ${neg}개`] : [])],
      meta: [ts.length > 12 ? '12개까지 칸으로 · 나머지는 자세히에서 이전·다음' : '칸을 누르면 그 테이블 자세히'],
      stats: rs.slice(0, 12).map(([t, r]) => ({ label: shortT(t), value: r?.hands ? won(r.net, true) : '0',
        sub: [tab === '전체' && new Set(ts.map(z => z.acct)).size > 1 ? nickOfT(t) : null, t.headsUp ? '1:1' : t.ev?.ev < 0 && t.players > 1 ? '기대−' : null, `${r?.hands || 0}판`, t.headsUp || t.ev?.ev < 0 ? null : `${t.players}명`].filter(Boolean).join(' · '),   // 칸이 좁아 표시가 있으면 인원은 뺌
        ...(r?.hands ? { bar: +(r.net / big).toFixed(3) } : {}), to: t.name })) };
  };
  const shortT = t => { const n = t.name.replace(/^AoF\s+/, ''); return s.multi ? n.replace(/ · [^·]+$/, '') : n; };
  const items = order.map(t => {
    const r = session(t.name), wl = r?.hands ? r.net : null;
    const bal = (t.opps || []).filter(o => o.style === '균형형').length;   // 균형형 = 솔버 범위대로 치는 상대 — 1:1 이면 둘 다 레이크만큼 잃음
    const tags = t.headsUp ? [bal ? '1:1 균형형 상대 — 지금 일어나세요' : '1:1 — 일어나기 권장'] : t.players <= 1 ? ['상대 없음'] : [];
    const ex = (t.opps || []).filter(o => o.exploit).length; if (ex) tags.push(`익스 대상 ${ex}명`);
    if (bal && !t.headsUp) tags.push(`균형형 ${bal}명`);
    if (t.ev?.ev < 0 && !t.headsUp && t.players > 1) tags.push('기대 마이너스 — 일어나기 고려');
    // 숫자 칸: 기대 · 결과 · 운 · 운 빼면 · 스틸 (줄글은 상대 이름만 남김)
    // 결과 = 운 + 레이크 + 레이크 전 실력. 기대도 레이크 전 값과 레이크를 나눠 봄
    const skill = r?.hands ? r.bb - (r.luck || 0) + (r.rake || 0) : null, stl = r?.st && (r.st.sN || r.st.tN) ? r.st.s + r.st.t : null, sc = scaleOf(r?.bb, r?.luck, r?.rake, skill, stl);
    const per = v => r.hands >= 30 ? `/100판 ${bbs(v / r.hands * 100)}` : null;
    const evNo = t.ev?.ev != null && t.ev.rake != null ? t.ev.ev + t.ev.rake : null;
    const stats = [
      t.ev?.pending ? tile('레이크 전 기대', '계산 중', '1분쯤') : evNo != null ? tile('레이크 전 기대', evNo, `레이크 ${(-t.ev.rake).toFixed(1)}`, 5) : null,
      r?.hands ? tile('결과', r.bb, `${r.hands}판`, sc) : null,
      r?.sd ? tile('운', r.luck, `올인 ${r.sd}판`, sc) : null,
      r?.hands ? tile('레이크', -(r.rake || 0), per(-(r.rake || 0)), sc) : null,
      r?.hands ? tile('레이크 전 실력', skill, perCi(skill, r.hands), sc) : null,
      stl != null ? tile('스틸', stl, `뺏음${r.st.sN} 뺏김${r.st.tN}`, sc) : null,
    ].filter(Boolean);
    const meta = [`${r?.hands ? `${clock(r.from)}부터` : '아직 끝난 판이 없어요'}${evNo != null ? ' · 기대는 100판당' : ''}`], people = peopleOf(t, r?.vs, OPD(t));
    const item = { id: t.name, drill: true, title: `${shortT(t)}${s.multi ? ` · ${nickOfT(t)}` : ''} · ${t.players}명 · ${wl != null ? won(wl, true) : '-'}`, tone: wl > 0 ? 'up' : wl < 0 ? 'down' : undefined, tags, meta, stats, ...(people.length ? { people } : {}) };
    const fold = allinFold(t); if (fold) item.fold = { ...fold, open: true };   // 세부 화면이라 펼쳐 둠
    if (r && r.series.length >= 2) item.chart = { label: `${r.hands}판 누적`, unit: 'bb', signed: true, points: thin(r.series) };
    return item;
  });
  const sums = s.multi ? [summary('전체', order), ...s.accts.map(a => summary(tabName(a), order.filter(t => t.acct === a.label), a))] : [summary(null, order)];
  return ({ items: [...sums, ...items] });   // 언제 값인지는 목록 제목 아래 '실시간 · n초 전' 줄이 보여 줌   // 1:1 테이블은 맨 위·태그로만 (휴대폰 알림은 2026-12-10 사용자 요청으로 뺌)
}
if (mode === 'opps') {
  if (s.error) return ({ items: [problem(s)] });
  const op = readJ(OPP), day = Object.keys(op).sort().pop(), ALL = dayData(op, day, null);
  // 수집 기록 누적(상대 기록 목록이 받아 둔 것): 계정 탭은 그 계정 것만 — 컴퓨터 파일에 계정이 하나뿐이면 그것
  const HF = HOSTS.map(h => readJ(ohFile(h)));
  const histOf = label => Object.assign({}, ...HF.map(f => label == null ? f.all || (f.by ? {} : f) : f.by?.[label] || (f.heroes?.length === 1 && f.heroes[0] === label ? f.all : {})));
  const build = (D, tables, tab, idp, label, max) => {
    const T = tab ? { tab } : {}, HIST_OPP = histOf(label), where = {}, O = D.opp || {}, MET = metToday(label);
    for (const t of tables) for (const o of t.opps || t.opponents.map(name => ({ name }))) (where[o.name] ||= { tables: [], o }).tables.push(t.name.replace(/^AoF\s+\S+\s*/, '').replace(label != null ? / · [^·]+$/ : /$^/, ''));
    const rows = Object.entries(O).filter(([name, o]) => o.net !== 0 || where[name]).sort(([, a], [, b]) => Math.abs(b.net) - Math.abs(a.net)).slice(0, max);
    const items = rows.map(([name, o]) => {
      const now = where[name];
      const read = now ? personDetail(now.o, null).lines : [];   // 지금 같은 테이블이면 어떻게 읽히는지·익스 내역
      return { id: idp + name, ...T, drill: true, title: `${name} · ${won(o.net, true)}`, ...(read.length ? { fold: { label: '읽기 · 익스', open: true, rows: read.map(text => ({ text })) } } : {}), tone: o.net > 0 ? 'up' : o.net < 0 ? 'down' : undefined,
        tags: [...(now?.o.exploit ? ['익스 대상'] : []), ...(now?.o.style ? [now.o.style] : [])],
        stats: (() => { const lk = o.luck || 0, rk = rakeOf(o), sk = o.bb - lk + rk, stl = o.sOkN || o.sByN ? (o.sOk || 0) + (o.sBy || 0) : null, sc = scaleOf(o.bb, lk, rk, sk, stl);
          return [tile('결과', o.bb, `${o.hands}판`, sc), ...(o.sd ? [tile('운', lk, `올인 ${o.sd}판`, sc), tile('레이크', -rk, '둘이 올인한 판', sc)] : []), tile('레이크 전 실력', sk, perCi(sk, o.hands), sc),
            ...(stl != null ? [tile('스틸', stl, `뺏음${o.sOkN || 0} 뺏김${o.sByN || 0}`, sc)] : [])]; })(),
        meta: [
          now ? `지금 같은 테이블: ${now.tables.join(', ')}` : '지금 같은 테이블에 없음', ...(HIST_OPP[name] ? [`장부 누적 ${bbs(HIST_OPP[name].bb)} · ${HIST_OPP[name].hands.toLocaleString('ko-KR')}판 (${String(HIST_OPP[name].to).slice(5, 10)}까지 · '상대 기록'에서 자세히)`] : []), ...metLines(MET[name])] };
    });
    if (!rows.length) return tab ? [{ id: `${idp}_요약`, ...T, title: '오늘 쌓인 판이 없어요', meta: ['이 계정으로 판이 끝나면 여기에 쌓여요'] }] : [];
    const tot = Object.values(O).reduce((a, o) => a + o.net, 0), big = Math.max(1, ...rows.slice(0, 12).map(([, o]) => Math.abs(o.net)));
    // 목록에는 요약 칸만 — 금액이 큰 상대 12명, 칸을 누르면 그 상대 세부 화면(나머지는 세부 화면에서 이전·다음)
    const summary = { id: `${idp}_요약`, ...T, title: `오늘 상대 ${rows.length}명 · 합 ${won(tot, true)}`, tone: tot > 0 ? 'up' : tot < 0 ? 'down' : undefined,
      meta: [rows.length > 12 ? `금액 큰 12명 · 나머지 ${rows.length - 12}명은 자세히에서 이전·다음` : '칸을 누르면 그 상대 자세히'],
      stats: rows.slice(0, 12).map(([name, o]) => ({ label: name, value: won(o.net, true), sub: `${o.hands}판${where[name] ? ' · 동석' : ''}`, bar: +(o.net / big).toFixed(3), to: idp + name })) };
    return [summary, ...items];
  };
  const note = day && ALL.from ? `오늘 ${clock(ALL.from)}부터 · 판마다 내 손익을 맞붙은 상대에게 나눠 셈` : '아직 쌓인 판이 없어요';
  if (!s.multi) return ({ items: build(ALL, s.tables || [], null, '', null, 40), note });
  // 계정 탭: 전체 + 계정마다 (그 계정으로 친 판만)
  return ({ items: [...build(ALL, s.tables || [], '전체', '', null, 30), ...s.accts.flatMap(a => build(dayData(op, day, a.label), (s.tables || []).filter(t => t.acct === a.label), tabName(a), `${a.label}:`, a.label, 20))], note });
}
if (mode === 'seats') return seatsView(s);
return ({ items: [], note: `알 수 없는 모드: ${mode}` });
}

/* 자리 — 자리 관리 매크로(MacroStudio 자리관리.json, 채널 통합본)와 판단 서버(aof/scripts/table-pick.mjs·table-leave.mjs)의 상태와 버튼.
   앉은 테이블: [나가기 요청] → 매크로가 그 테이블에 Shift+Z(게임의 나가기 예약)를 보내고, 예약이 걸렸는지 메모리로 확인해요 — 이번 판이 끝나면 게임이 나가요. [요청 취소]는 예약을 풀어요
   자리 추천이 '안 앉음'이거나 앉지 못한 테이블은 매크로가 알아서 나가요
   보기만 하는 테이블: 자리 추천(앉기/안 앉음과 이유, 기대값 가장 높은 빈자리). 계정마다 맨 위 설정 줄: 입장 채널 [입장 채널] · 최대 테이블 수 [최대 테이블]
   나가기는 [나가기 요청]을 눌렀을 때만 — 기대값으로 자동 퇴장 요청은 기본 꺼짐(2026-12-13) */
const SEAT_CHANNELS = ['피쉬', '초보', '중수1', '중수2', '프로', '마스터'];
function seatsView(s) {
  if (s.error) return { items: [problem(s)] };
  // 컴퓨터마다(설정·버튼이 그 컴퓨터 것) — 탭 이름은 지금 그 컴퓨터에 접속한 계정. 여러 대일 때 연결 안 된 컴퓨터는 뺌
  const per = HOSTS.map(h => ({ h, seat: s.seats?.[h.host], acct: (s.accts || []).find(a => a.hk === h.host) })).filter(x => x.acct || HOSTS.length === 1);
  const items = [];
  for (const { h, seat, acct } of per) {
    const tab = s.multi ? tabName(acct || { label: h.label }) : null, own = t => t.host === h.host, base = t => s.multi ? t.name.replace(/ · [^·]+$/, '') : t.name;
    const mine = (s.tables || []).filter(own);
    const cfg = seat?.cfg || {}, leave = seat?.leave || {}, adv = seat?.advice || {};
    const auto = cfg.auto === true;
    items.push({ id: `_자동:${h.label}`, ...(tab ? { tab } : {}), title: '자동 클릭 항상 켜짐',
      tags: ['자동', ...(seat?.cmdSeq ? [`명령 ${seat.cmdSeq}`] : [])],
      meta: ['올인·폴드·프로필·입장·착석·퇴장을 매크로가 직접 클릭해요',
        '자리관리는 항상 실행 중이며 pkm 명령이 올 때만 움직여요'],
      starts: ['매크로 exe 실행', '내가 띄운 매크로만 종료', '로비에서 테이블 입장', '자리관리 대기로'], vars: { host: h.host } });
    items.push({ id: `_설정:${h.label}`, ...(tab ? { tab } : {}), title: `${cfg.channel || '피쉬'} 채널로 입장 · 최대 ${cfg.max ? cfg.max + '테이블' : '테이블 제한 없음'} · 지금 ${mine.length}개`,
      tags: [...(seat?.need ? [`${seat.need}개 더 열 수 있음`] : []), ...(auto ? ['기대 마이너스면 자동 퇴장 요청'] : [])],
      meta: [!seat ? '이 게임 컴퓨터의 스크립트가 옛 버전이에요' : !seat.server ? '판단 서버가 꺼져 있어요 — 플레이 매크로를 켜면 자리 추천·퇴장 타이밍을 잡아요'
        : auto ? `기대값 ${cfg.minEv ?? 0}bb/100 아래면 빅블 전 판까지 치고 나가기 요청` : '나가기는 [나가기 요청]을 눌렀을 때만 — 나가기 예약을 걸어 이번 판 끝나면 나가요'],
      starts: seat ? ['입장 채널', '최대 테이블'] : [], vars: { host: h.host, max: String(cfg.max || 0), channel: cfg.channel || '피쉬' } });
    for (const t of mine) {
      const n = base(t), L = leave[n], ev = t.ev?.ev;
      const state = L ? (L.reserved ? '나가기 예약됨' : L.ready ? '지금 닫는 중' : `나가기 · ${L.state || '판단 서버 확인 전'}`) : null;
      items.push({ id: t.name, ...(tab ? { tab } : {}), title: `${n.replace(/^AoF\s+/, '')} · ${t.players}명${ev != null ? ` · 기대 ${ev >= 0 ? '+' : ''}${ev.toFixed(1)}` : ''}`,
        tone: L ? 'down' : undefined, tags: [...(state ? [state] : []), ...(t.headsUp ? ['1:1'] : [])],
        meta: L ? [`요청: ${L.why}`] : [ev != null && ev < (cfg.minEv ?? 0) && seat?.server && auto ? '기대 마이너스 — 자동 퇴장 요청이 곧 들어가요' : ev != null && ev < (cfg.minEv ?? 0) ? '기대 마이너스 — 나가려면 [나가기 요청]' : '나가려면 [나가기 요청] — 이번 판 끝나면 나가요'],
        starts: L ? ['요청 취소'] : ['나가기 요청'], vars: { host: h.host, table: b64(n) } });
    }
    for (const [n, a] of Object.entries(adv)) items.push({ id: `${n}${s.multi ? ' · ' + h.label : ''} (보는 중)`, ...(tab ? { tab } : {}),
      title: `${n.replace(/^AoF\s+/, '')} · 보는 중`, tags: [a.sit === true ? `앉기 추천${a.rank ? ' ' + a.rank + '순위' : ''}` : a.sit === false ? '안 앉음 — 매크로가 나가요' : '판단 중'],
      meta: [a.why || '', ...(a.seatWhy ? [`${a.seatWhy} → 가장 높은 빈자리로 자동 착석`] : [])].filter(Boolean), starts: [] });
  }
  return { items };
}
/* 로비 — 채널 전체와 로비에서 고른 채널의 테이블. 사람은 로비에서 펼쳐 본 테이블과 내가 앉은 테이블만 (서버가 펼친 테이블 것만 보냄) */
function lobbyView(s) {
  const L = (s.lobbies || [])[0]; if (!L) return null;
  const short = n => String(n || '').replace(/^AoF\s+/, '');
  const mine = new Map((s.tables || []).map(t => [String(t.name).replace(/ · [^·]+$/, ''), t]));
  const info = p => ({ ...(p.lf ? { lf: p.lf, ps: p.ps, ...(p.real ? { real: p.real } : {}) } : {}), ...(p.solid ? { solid: true } : {}) });   // 영구기록과 점수에 주는 영향
  const badgeOf = p => p.type === '균형형' ? '균형형' : p.type ? (typeBadge(p.type) || null) : null;
  // 그 사람이 나에게 주는 기대(100판당 bb, 레이크 뒤 — 게임 쪽 sharesOf 가 사람마다 붙임). 계산 중이면 evp. 화면이 프로필 동그라미에 적음
  const share = (v, wait) => v != null && Number.isFinite(+v) ? { ev: Math.round(v * 10) / 10 } : wait ? { evp: true } : {};
  // 로비 메모리의 블라인드·바이인·칩은 화면 금액의 100배(초보 1억 = 100만) — 칩/bb 비율은 그대로라 bb 계산엔 영향 없음
  const bbOf = n => (L.groups || []).find(g => n.startsWith(g.name + ' ') || n === g.name)?.bb || 0;
  return {
    host: L.host, label: L.label, channel: short(L.channel), manual: L.manual ? { ...L.manual, short: short(L.manual.table) } : null,
    groups: (L.groups || []).map(g => ({ name: short(g.name), bb: g.bb / 100, buyin: g.buyin / 100, tables: g.tables, players: g.players, seats: g.seats })),
    tables: (L.tables || []).map(r => {
      const t = mine.get(r.name), seen = new Map((r.people || []).map(p => [p.name, p]));   // 내가 앉은 방은 그 방 기대를 사람별로 나눈 값(t.ev.vs)이 먼저, 없으면 로비 명단에 붙은 값
      const people = t ? (t.opps || (t.opponents || []).map(name => ({ name }))).map(o => ({ name: o.name, hands: o.hands || 0, badge: o.style === '균형형' ? '균형형' : typeBadge(o.type) || null, ...info(o), ...share(t.ev?.vs?.[o.name]?.ev ?? seen.get(o.name)?.ev, t.ev?.pending || seen.get(o.name)?.evp) }))
        : (r.people || []).map(p => ({ name: p.name, hands: p.hands || 0, badge: badgeOf(p), seat: p.seat, ...info(p), ...(bbOf(r.name) && p.chip ? { bb: Math.round(p.chip / bbOf(r.name) * 10) / 10 } : {}), ...share(p.ev, p.evp) }));
      const score = t ? t.score || null : r.score || null;   // { v, unknown } | { pending } 바뀐 명단을 다시 읽는 중
      return { name: short(r.name), no: r.no, players: r.players, max: r.max || 4, watch: r.watch || 0, mine: !!t, last: !!r.last, score, mix: (t ? t.mix : r.mix) ?? null, gate: t ? null : r.gate || null, seats: t ? null : r.ev?.seats || null, ...(t?.ev ? { ev: { ...(t.ev.ev != null ? { ev: t.ev.ev } : {}), ...(t.ev.pending ? { pending: true } : {}) } } : {}), id: r.name,
        seen: t ? 'now' : r.seenAt || null, people: t || r.people ? people : null };
    }).sort((x, y) => (+(/\[(\d+)\]/.exec(x.name) || [])[1] || 0) - (+(/\[(\d+)\]/.exec(y.name) || [])[1] || 0)),
  };
}
/* 읽어 둔 로비 명단 — 채널마다 마지막으로 다 읽은 방을 남겨, 게임 로비가 다른 채널일 때도 보기 전용으로 보여 줌. 인원이 바뀐 방은 명단을 지움 */
const LOBSEEN = path.join(CACHE, 'lobby-seen.json');
function mergeLobby(old, V, now = Date.now()) {
  const was = new Map((old?.rows || []).map(r => [r.id, r]));
  return { at: now, rows: (V.tables || []).map(r => {
    const p = was.get(r.id), full = !r.players || (r.people && r.seen && !r.score?.pending && (r.mine || r.people.length === r.players));
    if (full) return { ...r, seen: r.seen === 'now' || !r.players ? new Date(now).toISOString() : r.seen };
    return p && p.players === r.players && p.people ? p : { name: r.name, id: r.id, no: r.no, players: r.players, max: r.max, watch: r.watch, people: null, score: null, mix: null, gate: null, seats: null, seen: null };
  }) };
}
let lobSavedAt = 0;
function noteLobby(s, now = Date.now()) {
  if (now - lobSavedAt < 2000) return; const V = lobbyView(s); if (!V?.channel || !V.tables.length) return;
  lobSavedAt = now; const all = readJ(LOBSEEN); all[V.channel] = mergeLobby(all[V.channel], V, now); writeKeep(LOBSEEN, all);
}
/* 실시간 패널(panels/실시간.html)에 넘기는 한 줄 — 목록(items)이 아니라 화면이 그릴 값만 가볍게 */
// 실시간 패널 한 벌 — 지금(테이블·사람) · 기록(오늘 보유 그래프·등급별·최근 올인) · 상대(오늘 주고받은 사람). 휴대폰이 0.3초마다 받으니 작게
const BOTF = path.join(DATA, 'bots.json');   // 직접 등록한 봇 { m: { 이름: 등록한 때 } } — 이 Mac 의 기록. 게임 컴퓨터에는 이름만 보냄(botList, 봇 방 피하기용). 카드 판단에는 안 씀
const KINDF = path.join(CACHE, 'kinds.json');   // 봇·사람 추정(kinds.mjs) — 장부 갱신이 10분마다 새로 씀
const MISSF = path.join(CACHE, 'miss-days.json');   // 날짜·채널마다 올인 답을 못 누른 판 — 장부 갱신이 10분마다 새로 씀
const lastAway = h => { const s = readC(hostFile(h)).good, p = s?.pilot || s?.seat?.pilot; return p?.status?.away || null; };   // 게임 컴퓨터가 꺼졌을 때 보여 줄 마지막 자리비움 기록
const ageKey = f => { try { return Math.round(fs.statSync(f).mtimeMs); } catch { return 0; } };
function liveView(s) {
  if (s.error) return { at: s.at, error: s.error, detail: s.detail || null, miss: readC(MISSF), hosts: HOSTS.map(h => ({ host: h.host, label: h.label, away: lastAway(h) })) };
  const r1 = x => Math.round(x * 10) / 10;
  const H = readC(HIST, []), key = acctKey(s), today = H.filter(p => p.total != null && dayOf(p.t) === dayOf(s.at) && (p.k || '') === key);
  const op = readC(OPP), day = LG.kstDay(Date.now()), DAY = dayData(op, day, null), O = DAY.opp || {};
  const here = {}; for (const t of s.tables || []) for (const o of t.opps || (t.opponents || []).map(name => ({ name }))) (here[o.name] ||= { o, tables: [] }).tables.push(String(t.name).replace(/^AoF\s+/, '').replace(/ · [^·]+$/, ''));
  const badgeOf = o => o ? (o.style === '균형형' ? '균형형' : typeBadge(o.type) || (o.exploit ? '익스' : null)) : null;
  const cand = Object.entries(O).filter(([n, o]) => o.net || here[n]), many = new Set(cand.slice().sort(([, a], [, b]) => b.hands - a.hands).slice(0, 10).map(([n]) => n));   // 많이 친 상대는 오간 돈이 작아도 남김('같이 친 판 많은 순')
  const opps = cand.sort(([n1, a], [n2, b]) => (here[n2] ? 1 : 0) - (here[n1] ? 1 : 0) || Math.abs(b.net) - Math.abs(a.net)).filter(([n], i) => i < 30 + Object.keys(here).length || many.has(n))
    .map(([name, o]) => { const w = here[name]; return { name, net: Math.round(o.net), bb: r1(o.bb), hands: o.hands, luck: r1(o.luck || 0), skill: r1(o.bb - (o.luck || 0) + rakeOf(o)), at: w ? w.tables : null, badge: badgeOf(w?.o), ...(w ? { lines: personDetail(w.o, null).lines.slice(0, 6) } : {}) }; });
  for (const [name, w] of Object.entries(here)) if (!O[name] && opps.length < 40) opps.push({ name, net: 0, bb: 0, hands: 0, at: w.tables, badge: badgeOf(w.o), lines: personDetail(w.o, null).lines.slice(0, 6) });
  const moved = (s.tables || []).flatMap(t => (t.allins || []).map(a => [t, a])).sort(([, x], [, y]) => String(y.at).localeCompare(String(x.at))).slice(0, 24)
    .map(([t, a]) => ({ at: clock(a.at), ms: LG.atMs(a.at) || Date.parse(a.at) || 0, table: String(t.name).replace(/^AoF\s+/, '').replace(/ · [^·]+$/, ''), eq: a.eq ?? null, net: r1(a.net || 0), board: a.board || null,
      seats: [a.me, ...(a.opps || [])].filter(Boolean).sort((x, y) => (x.act === '올인' ? 0 : 1) - (y.act === '올인' ? 0 : 1)).map(o => ({ me: o === a.me, name: o === a.me ? '나' : o.name, pos: o.pos || null, cards: o.cards || null, act: o.act || '' })) }));
  return {
    at: s.at, gold: s.gold, down: s.down || [],
    today: { from: today[0]?.t || null, start: today[0]?.total ?? null, pts: thin(today, 120).map(p => [Date.parse(p.t), p.total]) },
    levels: Object.entries(DAY.lv || {}).filter(([, L]) => L.hands).sort(([, a], [, b]) => b.hands - a.hands).map(([name, L]) => ({ name, unit: L.un ? Math.round(L.amt / L.un) : null, hands: L.hands, bb: r1(L.bb), luck: r1(L.luck || 0), skill: r1(L.bb - (L.luck || 0) + rakeOf(L)), ci: r1(ci95(L.hands)), lci: r1(luck95(L.hands, name)), rake: r1(rakeOf(L)), took: r1(DAY.steal?.[name]?.s || 0), tookN: DAY.steal?.[name]?.sN || 0, gave: r1(DAY.steal?.[name]?.t || 0), gaveN: DAY.steal?.[name]?.tN || 0 })),
    moved, opps, oppFrom: DAY.from || null, miss: readC(MISSF),
    hist: `${FBC.m}|${fbReports().length}|${fbPending(s).map(p => p.table + p.left).join()}`, auto: `${ageKey(AUTO)}|${ageKey(TOGF)}`, map: ageKey(MAPF), kinds: `${ageKey(KINDF)}|${ageKey(BOTF)}`,
    lobby: lobbyView(s),
    prizes: prizeInfo(s).list.map(x => ({ at: clock(x.at), ms: Date.parse(x.at), kind: x.kind || '피기', table: String(x.table || '').replace(/^AoF\s+/, ''), amount: x.amount, hands: x.hands ?? null, exact: !!x.exact })),
    cubes: cubes().filter(x => x.id > Date.now() - 60 * 864e5).map(({ id, host, amount }) => ({ id, host, amount, today: LG.kstDay(id) === LG.kstDay(Date.now()) })),
    hosts: HOSTS.map(h => {
      const a = (s.accts || []).find(a => a.hk === h.host) || null, seat = s.seats?.[h.host] || null;
      return { host: h.host, label: a?.label || h.label, gold: a?.gold ?? null, chips: a?.chips ?? 0, at: a?.at || null, err: a?.err || null, pilot: s.pilots?.[h.host] || null,
        leave: seat?.leave || {}, server: !!seat?.server };
    }),
    tables: (s.tables || []).map(t => { const SX = session(t.name), raw = s.multi ? String(t.name).replace(/ · [^·]+$/, '') : t.name; return { raw, short: raw.replace(/^AoF\s+/, ''), b64: b64(raw), host: t.host, ev: t.ev?.ev ?? null, evPending: !!t.ev?.pending, evKnown: t.ev?.known ?? null, mix: t.mix ?? null, score: t.score || null, acct: t.acct, level: t.level || null, players: t.players ?? null,
      headsUp: !!t.headsUp, chips: t.money?.chips ?? null, net: t.recent?.net ?? null, bb: t.recent?.bb ?? null, hands: t.recent?.hands ?? 0,
      opponents: (t.opponents || []).slice(0, 8),
      live: t.live || null,
      vs: (t.opps || (t.opponents || []).map(name => ({ name }))).slice(0, 8).map(o => ({ name: o.name, hands: o.hands || 0, badge: badgeOf(o), lv: lvShort(o.lv5), ...howOf(o), plan: planOf(o, t, cfgOf(s), widths(), facedAll()), opens: opensOf(o, t.players, facedAll()), evs: t.ev?.vs?.[o.name] || null, res: SX?.opp?.[o.name] || null, life: (o.lf || o.life)?.ats != null ? { ats: (o.lf || o.life).ats, fta: (o.lf || o.life).fta } : null, lines: personDetail(o, null).lines.slice(0, 6) })),
      ...(() => { const x = SX; return x ? { series: thin(x.series, 40), sessBb: r1(x.bb), sessHands: x.hands, sessLuck: x.luck != null ? r1(x.luck) : null, sessSkill: x.luck != null ? r1(x.bb - x.luck + (x.rake || 0)) : null, people: (t.opps || (t.opponents || []).map(name => ({ name }))).slice(0, 8).map(o => ({ name: o.name, hands: o.hands || 0, badge: badgeOf(o), net: Math.round((x.vs || {})[o.name] || 0), ...(z => z?.allin != null ? { ai: Math.round(z.allin), aiN: z.hand || 0 } : {})(o.lf || o.life) })) } : {}; })() }; }),
  };
}
// 실시간 패널의 명령 — ctl set <JSON> · ctl leave|cancel <host> <base64 테이블>. 결과는 JSON 한 줄
async function ctl() {
  const pos = process.argv.slice(3).filter(a => !a.startsWith('--')), [cmd, a1, a2, a3] = pos;
  const OFF = /Host is down|No route|timed out|Connection refused|Could not resolve/i;
  // 한 대에 명령 하나: 열린 실시간 연결(실시간 패널을 보는 동안 늘 있음)로 보내 VM 이 같은 프로세스 안에서 처리 — 없거나 2.5초 안에 답이 없으면 ssh 로. sshCmd 가 없으면 실시간 연결로만(몇 초마다 묻는 것 때문에 게임 컴퓨터에 프로그램을 자꾸 띄우지 않게)
  const one = async (h, args, sshCmd) => {
    // 꺼진 컴퓨터는 기다리지 않음 — 1분 안에 꺼짐을 봤거나, 실시간 연결의 마지막 소식이 2분 안의 '접속 못 함'이면 바로 꺼짐으로(전엔 접속 시도 8초를 기다려 버튼이 8~13초 걸림)
    const offF = path.join(CTL, `off.${h.host}`), mt = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
    const hc = readJ(hostFile(h)), e = hc.err;
    if (Date.now() - mt(offF) < 60000 || (e && OFF.test(`${e.error} ${e.detail || ''}`) && Date.now() - Date.parse(e.at) < 120000)) return { ok: false, off: true, error: '게임 컴퓨터가 꺼져 있어요' };
    const id = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, ack = path.join(CTL, `${id}.ack`);
    try {
      const lk = fs.statSync(path.join(CACHE, 'stream.lock'));
      if (Date.now() - lk.mtimeMs < 3000) {
        fs.mkdirSync(CTL, { recursive: true });
        fs.writeFileSync(path.join(CTL, `${id}.req.tmp`), JSON.stringify({ host: h.host, line: JSON.stringify({ t: 'ctl', id, args }) }));
        fs.renameSync(path.join(CTL, `${id}.req.tmp`), path.join(CTL, `${id}.req`));
        for (const until = Date.now() + 2500; Date.now() < until;) {
          await new Promise(r => setTimeout(r, 15));
          let a = null; try { a = JSON.parse(fs.readFileSync(ack, 'utf8')); } catch { continue; }
          fs.rmSync(ack, { force: true });
          if (a.error !== 'nolink') { delete a.t; delete a.id; return { ...a, via: 'live' }; }
          break;
        }
        try { fs.rmSync(path.join(CTL, `${id}.req`), { force: true }); } catch {}
      }
    } catch {}
    if (!sshCmd) return { ok: false, error: '실시간 연결이 없어요' };
    const r = await vmRun(h.host, sshCmd);
    if (r.error && OFF.test(r.error)) { try { fs.mkdirSync(CTL, { recursive: true }); fs.writeFileSync(offF, ''); } catch {} return { ok: false, off: true, error: '게임 컴퓨터가 꺼져 있어요' }; }
    try { fs.rmSync(offF, { force: true }); } catch {}
    if (r.error) return { ok: false, error: r.error };
    try { return { ...JSON.parse(String(r.out || '').split('\n').pop() || '{}'), via: 'ssh' }; } catch { return r.out != null ? { ok: true, via: 'ssh' } : { ok: false, error: '답을 못 읽었어요' }; }
  };
  const sum = out => { const e = Object.entries(out), good = e.filter(([, r]) => r.ok), bad = e.filter(([, r]) => !r.ok && !r.off);
    return { ok: good.length > 0 && !bad.length, hosts: out, ...(bad.length || !good.length ? { error: (bad.length ? bad : e).map(([h, r]) => `${h}: ${r.error}`).join(' · ') } : {}) }; };
  if (cmd === 'set') {
    let o; try { o = JSON.parse(String(a1 || '')); } catch { return { ok: false, error: '설정 값이 JSON 이 아니에요' }; }
    const b64 = Buffer.from(JSON.stringify(o), 'utf8').toString('base64'), was = cfgOf(readJ(SNAP)), now = Date.now();
    const rs = await Promise.all(HOSTS.map(h => one(h, ['set', b64], `scripts\\pilot-ctl.mjs set ${b64}`)));
    if (rs.some(r => r.ok)) noteTog(S => TG.noteSet(S, was, o, TG.whereOf(a2), now));
    return sum(Object.fromEntries(HOSTS.map((h, i) => [h.host, rs[i]])));
  }
  if (cmd === 'history') return histView();
  if (cmd === 'allins') { let q = {}; try { q = JSON.parse(String(a1 || '{}')); } catch {} return { ok: true, ...allins({ before: +q.before || Infinity, ch: String(q.ch || ''), name: String(q.name || '') }) }; }
  if (cmd === 'data') return dataView();
  if (cmd === 'strategy') return strategyView();
  if (cmd === 'map') { const m = readJ(MAPF, null); return m ? { ok: true, map: m } : { ok: false, error: '지도 파일이 아직 없어요' }; }
  if (cmd?.startsWith('auto')) {
    const now = Date.now(), snap = readJ(SNAP), cfg = cfgOf(snap), S = readKeep(AUTO, {}); if (!S) return { ok: false, error: '자동 조정 기록을 읽지 못했어요. 바꾼 것은 없어요' };
    const st = AU.load(S), modes = () => ({ ...st.mode, lab: LAB.load(st.lab).on }), was = modes(), done = x => { writeKeep(AUTO, st); delete CJ[AUTO]; if (cmd === 'auto-set') noteTog(T => TG.noteAI(T, was, modes(), TG.whereOf(a3), now)); return { ...autoView(st), ...x }; };
    const put = async patch => { const b = b64(JSON.stringify(patch)), rs = await Promise.all(HOSTS.map(h => one(h, ['set', b], `scripts\\pilot-ctl.mjs set ${b}`))); return sum(Object.fromEntries(HOSTS.map((h, i) => [h.label, rs[i]]))); };
    if (cmd === 'auto') return autoView(st);
    const lab = LAB.load(st.lab), playing = () => { const s = Object.values(snap?.pilots || {}).find(p => p?.cfg)?.status || {}; return !!cfg?.on && (s.seated > 0 || (snap.tables || []).length > 0); };
    const labTurn = async () => {   // 전략 시험 한 차례: 점검 → 채점 → 채택·중단 → 다음 시험. 게임 컴퓨터가 받은 뒤에만 기록
      const L = LG.open(DATA), from = LG.kstDay(Math.min(now - 3 * 864e5, ...lab.runs.map(r => r.at))), rows = L.days().filter(d => d >= from).flatMap(d => L.day(d)), book = (() => { try { return fs.statSync(L.STATE).mtimeMs; } catch { return 0; } })(), judge = HOSTS.map(h => readJ(hostFile(h)).good?.data?.judge).find(Boolean);
      lab.health = LAB.health({ now, rows: rows.filter(h => now - h.ms < 3 * 864e5), playing: playing(), judge, collected: book, S: lab }); lab.hold = LAB.holdOf(lab.health); lab.at = now;
      const F = readJ(FIND, null); if (lab.on && F?.at > lab.foundAt) { LAB.take(lab, F.found, now, F.check); lab.best = Object.fromEntries((F.seen || []).filter(s => s.best?.[0]?.set).map(s => [s.spot, s.best.map(b => [b.set, b.ch, b.z])])); if (Array.isArray(F.adapt)) lab.adapt = F.adapt.filter(x => typeof x === 'string' && x); lab.foundAt = F.at; }
      const p = LAB.turn(lab, cfg, rows, now); if (p) { const k = await put({ ...p, by: 'pkm' }); if (!k.ok) return k; Object.assign(cfg, p); } st.lab = lab; return { ok: true }; };
    if (cmd === 'auto-set' && a1 === 'all') { for (const k in AU.KINDS) st.mode[k] = a2 === '1'; if (lab.on !== (a2 === '1')) { if (!cfg) return { ok: false, error: '게임 컴퓨터의 지금 설정을 아직 못 읽었어요' }; lab.on = a2 === '1'; const k = await labTurn(); if (!k.ok) return { ok: false, error: k.error }; } return done(); }
    if (cmd === 'auto-set' && a1 === 'lab') { if (!cfg) return { ok: false, error: '게임 컴퓨터의 지금 설정을 아직 못 읽었어요' }; lab.on = a2 === '1'; const k = await labTurn(); return k.ok ? done() : { ok: false, error: k.error }; }
    if (cmd === 'auto-stop') { if (!cfg) return { ok: false, error: '게임 컴퓨터의 지금 설정을 아직 못 읽었어요' }; const no = String(a1 || '').split(',').filter(id => !LAB.stop(lab, id, now)); if (no.length) return { ok: false, error: `그런 시험이 없어요: ${no.join(', ')}` }; const k = await labTurn(); return k.ok ? done() : { ok: false, error: k.error }; }   // 시험 그만두기: 시험 이름을 쉼표로
    if (cmd === 'auto-later') { if (!cfg) return { ok: false, error: '게임 컴퓨터의 지금 설정을 아직 못 읽었어요' }; if (!LAB.later(lab, String(a1 || ''), cfg, now)) return { ok: false, error: '그런 시험이 없거나, 같은 자리에 먼저 할 시험이 없어요' }; const k = await labTurn(); return k.ok ? done() : { ok: false, error: k.error }; }   // 시험을 버리지 않고 뒤로 미룸
    if (cmd === 'auto-undo' && String(a1).startsWith('lab|')) { const p = cfg && LAB.undo(lab, String(a1).slice(4), cfg, now); if (!p) return { ok: false, error: '그 뒤에 값이 또 바뀌어 되돌릴 수 없어요' }; const k = await put({ ...p, by: 'pkm' }); if (!k.ok) return { ok: false, error: k.error }; Object.assign(cfg, p); st.lab = lab; return done(); }
    if (cmd === 'auto-set') { if (!(a1 in AU.KINDS)) return { ok: false, error: '모르는 항목이에요' }; st.mode[a1] = a2 === '1'; return done(); }
    if (!cfg) return { ok: false, error: '게임 컴퓨터의 지금 설정을 아직 못 읽었어요' };
    if (cmd === 'auto-do') { const r = st.recs.find(x => x.id === a1); if (!r) return { ok: false, error: '이미 바꿨거나 사라진 추천이에요' }; const k = await put(AU.patchOf(r)); if (!k.ok) return { ok: false, error: k.error }; AU.noteDone(st, r, 'me', now); noteTog(T => TG.noteSet(T, cfg, r.patch, TG.whereOf(a2), now)); return done(); }
    if (cmd === 'auto-undo') { const l = st.log.find(x => x.id === a1 && !x.undone), p = l && AU.undoOf(l, cfg); if (!p) return { ok: false, error: '그 뒤에 값이 또 바뀌어 되돌릴 수 없어요' }; const k = await put(p); if (!k.ok) return { ok: false, error: k.error }; noteTog(T => TG.noteSet(T, cfg, p, TG.whereOf(a2), now));
      l.undone = now; if (l.name) { const O = l.kind === 'avoid' ? st.ownA : st.own; if (l.add) delete O[l.name]; else O[l.name] = { at: now, why: '되돌림' }; } return done(); }
    if (cmd === 'auto-tick') {
      if (!(now - Date.parse(snap.at) < 180000)) return { ok: false, error: '게임 컴퓨터 값이 오래됐어요' };
      AU.sample(st, autoSample(snap, cfg, now));
      const key = `5|${cfg.minMix}|${cfg.minMix1}|${JSON.stringify(cfg.minMixBy || {})}|${JSON.stringify(cfg.perCh || {})}|${cfg.huMin}`; if (st.bins?.key !== key || now - st.bins.at > 36e5) { const L = LG.open(DATA), R = L.days().slice(-14).flatMap(d => L.day(d)); st.bins = { key, at: now, v: AU.gateBins(R.filter(h => h.ms >= AU.MIX_SINCE), cfg), st: AU.stats(R, cfg) }; st.bankAt = 0; }
      if (!st.bankAt) { const b = b64(JSON.stringify(AU.bankOf(st.bins.st, now))), rs = await Promise.all(HOSTS.map(h => one(h, ['bank', b], `scripts\\pilot-ctl.mjs bank ${b}`))); if (rs.some(r => r?.ok)) st.bankAt = now; }   // 설정 미리보기용. 못 보내면 다음 차례에 다시
      const facts = fbReports().flatMap(r => Object.entries(r.facts || {}).map(([name, f]) => ({ name, ...f }))), { recs, act } = AU.plan(st, cfg, { bins: st.bins.v, facts, stats: st.bins.st, gold: goldOf(snap) }, now);
      st.recs = recs; st.at = now; st.note = { gate: ['g4', 'g2'].map(k => st.bins.v[k]).map(x => Math.min(x.above.n, x.below.n)), need: AU.LIM.bin, on: st.hist.at(-1).on };
      for (const r of act) { const q = AU.patchOf(r), k = await put(q); if (k.ok) { AU.noteDone(st, r, 'auto', now); noteTog(T => TG.noteSet(T, cfg, q, 'AI', now)); } else { st.note.err = k.error; break; } }
      const bm = readKeep(BOTF, {}), bp = bm?.m && KI.botPatch(bm.m, cfg); if (bp) { const k = await put(bp); if (!k.ok) st.note.bot = k.error; }   // 등록한 봇 명단이 어긋나 있으면 맞춤
      const lt = await labTurn(); if (!lt.ok) st.note.lab = lt.error;
      return done();
    }
    return { ok: false, error: '모르는 명령이에요' };
  }
  if (cmd === 'leave' || cmd === 'cancel') {
    const h = HOSTS.find(h => h.host === a1), t = String(a2 || '');
    if (!h) return { ok: false, error: '모르는 게임 컴퓨터예요' };
    if (!/^[A-Za-z0-9+/=]+$/.test(t)) return { ok: false, error: '테이블 이름이 없어요' };
    return sum({ [h.host]: await one(h, [cmd, `b64:${t}`], `scripts\\table-leave.mjs ${cmd === 'cancel' ? '--cancel ' : '--now '}b64:${t}`) });
  }
  if (cmd === 'lobby') {   // 로비 탭에서 채널을 누름 → 게임 로비가 그 채널을 보게 함 (게임 컴퓨터의 자동 운영 일꾼이 누름)
    const h = HOSTS.find(h => h.host === a1) || HOSTS[0], b = Buffer.from(String(a2 || ''), 'utf8').toString('base64');
    if (!h) return { ok: false, error: '모르는 게임 컴퓨터예요' };
    return sum({ [h.host]: await one(h, ['lobby', b], `scripts\\pilot-ctl.mjs lobby ${b}`) });
  }
  if (cmd === 'bot') {   // 상대를 봇으로 등록(1)하거나 뺌(0) — 이 Mac 에 적고 게임 컴퓨터의 명단도 맞춤. 못 보내면 auto-tick 이 다시 맞춤
    const n = String(a1 || '').trim(); if (!n || n.length > 40 || !/^[01]$/.test(String(a2))) return { ok: false, error: '이름을 확인해 주세요' };
    const was = readKeep(BOTF, {}); if (!was) return { ok: false, error: '등록 기록을 읽지 못했어요. 바꾼 것은 없어요' };
    const m = KI.setMine(was.m, n, String(a2) === '1'); writeKeep(BOTF, { m });
    const p = { botList: Object.keys(m), by: 'pkm' }, b = Buffer.from(JSON.stringify(p), 'utf8').toString('base64'), k = sum(Object.fromEntries(await Promise.all(HOSTS.map(async h => [h.label, await one(h, ['set', b], `scripts\\pilot-ctl.mjs set ${b}`)])))); return { ok: true, ...(k.ok ? {} : { late: k.error }) };
  }
  if (cmd === 'cube') {   // 우편함 도착 한 줄을 큐브 보상으로 적음(금액 원, 0 이면 지움) — 이 Mac 의 기록만 바꿈
    if (!HOSTS.some(h => h.host === a1)) return { ok: false, error: '모르는 게임 컴퓨터예요' }; return setCube(a1, a2, a3);
  }
  if (cmd === 'inbox') {   // 우편함 끝까지 읽기(read)·전부 받기(take) — 게임 컴퓨터의 자동 운영이 새 입장을 멈추고 로비에서 누름
    const h = HOSTS.find(h => h.host === a1);
    if (!h) return { ok: false, error: '모르는 게임 컴퓨터예요' };
    if (!['read', 'take'].includes(a2)) return { ok: false, error: '우편함에서 할 일은 read 나 take 예요' };
    return sum({ [h.host]: await one(h, ['inbox', a2], `scripts\\pilot-ctl.mjs inbox ${a2}`) });
  }
  if (cmd === 'gameoff') {   // WPL 끄기(ask)·그만두기(stop)·지금 상태(state) — 게임 컴퓨터의 감시자가 방을 비우고, 종료 창의 자동 로그인을 체크한 뒤 끔
    const h = HOSTS.find(h => h.host === a1);
    if (!h) return { ok: false, error: '모르는 게임 컴퓨터예요' };
    if (!['ask', 'stop', 'state'].includes(a2)) return { ok: false, error: 'WPL 끄기에서 할 일은 ask · stop · state 예요' };
    return sum({ [h.host]: await one(h, ['gameoff', a2], a2 === 'state' ? null : `scripts\\pilot-ctl.mjs gameoff ${a2}`) });
  }
  if (cmd === 'enter' || cmd === 'enter-stop') {   // 로비 탭 '이 방 들어가기' — 그 방에 앉을 때까지 랜덤입장 되풀이(게임 컴퓨터의 자동 운영이 진행)
    const h = HOSTS.find(h => h.host === a1) || HOSTS[0], b = Buffer.from(String(a2 || ''), 'utf8').toString('base64');
    if (!h) return { ok: false, error: '모르는 게임 컴퓨터예요' };
    return sum({ [h.host]: await one(h, cmd === 'enter' ? [cmd, b] : [cmd], `scripts\\pilot-ctl.mjs ${cmd}${cmd === 'enter' ? ` ${b}` : ''}`) });
  }
  if (cmd === 'opptoday') {   // 상대 › 오늘 — 오늘 같이 친 사람 전부 (실시간 줄은 크게 오간 30명쯤만 실어 나머지가 사라진 것처럼 보였음, 2026-12-22)
    const op = readC(OPP) || {}, day = LG.kstDay(Date.now()), O = op[day] ? dayData(op, day, null).opp || {} : {}, last = {}, r1 = x => Math.round(x * 10) / 10;
    try { for (const h of LG.open(DATA).day(day)) for (const n of Object.keys(h.vs || {})) if (!(last[n] > h.ms)) last[n] = h.ms; } catch {}
    return { ok: true, at: Date.now(), list: Object.entries(O).filter(([, o]) => o.hands).map(([name, o]) => ({ name, net: Math.round(o.net), bb: r1(o.bb), hands: o.hands, luck: r1(o.luck || 0), skill: r1(o.bb - (o.luck || 0) + rakeOf(o)), last: Math.max(last[name] || 0, Date.parse(o.last) || 0) })) };
  }
  if (cmd === 'opprooms') {   // 상대 › 오늘 — 펼친 사람을 오늘 어느 방에서 만났는지: [방, 같이 친 판, 나와 주고받은 값, 그 사람이 그 방에서 번 값, 번 값을 센 판, 마지막 판 시각] (2026-12-30 사용자 요청)
    let names; try { names = JSON.parse(String(a1 || '[]')); } catch { names = null; }
    if (!Array.isArray(names)) return { ok: false, error: '이름 목록을 읽지 못했어요' };
    const M = metToday(null); return { ok: true, at: Date.now(), rooms: Object.fromEntries(names.slice(0, 20).map(n => [String(n), M[n] || []])) };
  }
  if (cmd === 'lobbyseen') return { ok: true, seen: readJ(LOBSEEN)[String(a1 || '')] || null };   // 읽어 둔 그 채널 명단(보기 전용)
  if (cmd === 'kinds') { const m = readJ(KINDF).m || {}; return { ok: true, m: KI.withMine(Object.fromEntries(Object.entries(m).map(([n, x]) => [n, x.k ? [x.k, ...x.why] : [null, ...x.why.slice(0, 1), ...x.why.slice(1).filter(w => /엇갈려/.test(w))]])), readJ(BOTF).m) }; }   // 상대마다 [봇·사람 추정, 근거…]
  if (cmd === 'oppface') {   // 결정할 때 볼 것 — 나와 1:1 에서의 빈도·결과, 영구기록, 최근 나와 올인 붙은 핸드
    let names; try { names = JSON.parse(String(a1 || '[]')); } catch { names = null; }
    if (!Array.isArray(names)) return { ok: false, error: '이름 목록을 읽지 못했어요' };
    return { ok: true, ...await oppFace(names.filter(n => typeof n === 'string').slice(0, 30)) };
  }
  if (cmd === 'duel') return typeof a1 === 'string' && a1 ? { ok: true, ...duel(a1) } : { ok: false, error: '누구인지 알 수 없어요' };   // 둘 사이 실력 — 보드 운·자리·패 운을 뺀 것과 채널별
  if (cmd === 'opppl') {   // 프로필 — 이름마다 오늘·누적 손익
    let names; try { names = JSON.parse(String(a1 || '[]')); } catch { names = null; }
    if (!Array.isArray(names)) return { ok: false, error: '이름 목록을 읽지 못했어요' };
    return { ok: true, ...oppPL(names.filter(n => typeof n === 'string').slice(0, 60)) };
  }
  if (cmd === 'cumch') return { ok: true, ...await cumBars(String(a1 || '')) };   // 기록 탭 — 고른 채널의 실제와 실력 선
  if (cmd === 'cum') return { ok: true, ...await cumBars() };   // 기록 탭 — 지금까지 누적(판 결과 + 피기) 봉
  if (cmd === 'jp' || cmd === 'opphist') return { ok: true, ...await statsFor(cmd, pos.includes('force'), pos.includes('all')) };
  if (cmd === 'trades' || cmd === 'trade-add' || cmd === 'trade-del') return trades(cmd, a1);
  if (cmd === 'oppev') {   // 상대 탭 '후보' — 이름 목록 → 게임 컴퓨터가 1:1 기대값(캐시에 없으면 계산 줄에 넣고 pending)
    let names; try { names = JSON.parse(String(a1 || '[]')); } catch { return { ok: false, error: '이름 목록을 읽지 못했어요' }; }
    if (!Array.isArray(names)) return { ok: false, error: '이름 목록을 읽지 못했어요' };
    const b = Buffer.from(JSON.stringify(names.filter(n => typeof n === 'string').slice(0, 120)), 'utf8').toString('base64');
    for (const h of HOSTS) {
      const r = await vmRun(h.host, `scripts\\opp-ev.mjs b64:${b}`);
      if (r.error) continue;
      try { const d = JSON.parse(r.out.split('\n').pop()); return d.error ? { ok: false, error: d.error } : { ok: true, ...d, at: Date.now() }; } catch {}
    }
    return { ok: false, error: '게임 컴퓨터에 닿지 않아요' };
  }
  return { ok: false, error: `모르는 명령이에요: ${cmd || '(없음)'}` };
}
/* 거래 탭 — 코인 사고판 기록(이 컴퓨터에만, 게임 컴퓨터와 상관없음). 코인은 억, 현금은 만원 단위 그대로 저장 */
const TRADES = path.join(DATA, 'trades.json');
function trades(cmd, arg) {
  // 손으로 적은 기록이라 못 읽으면 절대 빈 목록으로 덮어쓰지 않음 — 옆으로 치우지도 않고 그 차례만 멈춤 (빈 목록으로 보고 저장해 통째로 날아간 적 있음)
  let raw = null;
  for (let i = 0; i < 5 && raw === null; i++) { let t; try { t = fs.readFileSync(TRADES, 'utf8'); } catch (e) { if (e.code === 'ENOENT') { raw = {}; break; } } if (t) try { raw = JSON.parse(t); } catch {} if (raw === null) napMs(40); }
  if (raw === null) return { ok: false, error: '거래 기록 파일을 읽지 못했어요 — 기록은 그대로 두었어요. 잠시 뒤 다시 해 보세요' };
  const list = Array.isArray(raw.list) ? raw.list : [];
  const save = l => writeKeep(TRADES, { list: l });
  const out = l => ({ ok: true, trades: l.slice().sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at) });
  if (cmd === 'trades') return out(list);
  if (cmd === 'trade-del') {
    const i = list.findIndex(t => t.id === String(arg || '')); if (i < 0) return { ok: false, error: '그 거래를 찾지 못했어요' };
    const [gone] = list.splice(i, 1);
    try { const G = path.join(DATA, 'trades-deleted.json'), g = readJ(G, { list: [] }); (g.list ||= []).push({ ...gone, deletedAt: Date.now() }); fs.writeFileSync(G, JSON.stringify(g)); } catch {}   // 지운 것도 남겨 둠 — 잘못 지웠을 때 되살리기
    save(list); return { ...out(list), removed: gone };
  }
  let o; try { o = JSON.parse(String(arg || '')); } catch { return { ok: false, error: '거래 값을 읽지 못했어요' }; }
  const side = o.side === 'sell' ? 'sell' : o.side === 'buy' ? 'buy' : null, coin = Number(o.coin), cash = Number(o.cash), date = String(o.date || '');
  if (!side) return { ok: false, error: '구매인지 판매인지 골라 주세요' };
  if (!(coin > 0) || coin > 1e6) return { ok: false, error: '코인 양을 억 단위 숫자로 적어 주세요' };
  if (!(cash >= 0) || cash > 1e9) return { ok: false, error: '현금 양을 만원 단위 숫자로 적어 주세요' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) return { ok: false, error: '날짜를 골라 주세요' };
  const t = { id: o.id && /^[\w-]{4,40}$/.test(o.id) ? o.id : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, side, coin: Math.round(coin * 100) / 100, cash: Math.round(cash * 100) / 100, date, at: Number(o.at) || Date.now() };
  list.push(t); save(list); return { ...out(list), added: t };
}
/* 패널의 기록·상대 탭 — 수집된 핸드 기록에서 잭팟·피기 통계와 상대 누적 기록. 게임 컴퓨터에서 몇 초 걸려서 10분 동안 캐시하고,
   지금 접속한 계정(닉네임) 것만 줌. 컴퓨터가 여러 대면 붙어 있는 것 가운데 첫 계정 */
const NOWALK = [Date.parse('2026-12-12T00:00+09:00'), Date.parse('2026-12-22T00:00+09:00')];   // 이 열흘은 상대 스몰이 접은 판(내가 블라인드만 먹은 판)이 장부에 빠져 있음 — 넣으면 스몰 올인이 100%로 보임 (2026-12-26 확인)
/* 둘 사이 실력(duel.mjs). 바탕(자리 값·패 값)은 장부 전체를 읽어 7초쯤 걸려서 하루에 한 번만, 사람 것은 10분 동안 씀 */
function duel(name) {
  const now = Date.now(), L = LG.open(DATA), days = L.days(), today = LG.kstDay(now), BF = path.join(CACHE, 'duel-base.json'), F = path.join(CACHE, 'panel-duel.json'); let b = readJ(BF);
  if (b.v !== 1 || b.day !== today || !b.base) { const base = DU.baseOf(function* () { for (const d of days) yield L.day(d); }); if (!base) return { duel: null }; b = { v: 1, day: today, base }; writeC(BF, b); }
  const c = readJ(F), m = c.v === 1 && c.m ? c.m : {}; if (m[name] && now - m[name].at < 600000) return { duel: m[name] };
  const r = { at: now, ...DU.duelOf(function* () { for (const d of days) yield [d, L.day(d)]; }, name, b.base, today) };
  m[name] = r; for (const n of Object.keys(m)) if (now - m[n].at > 864e5) delete m[n]; writeC(F, { v: 1, m }); return { duel: r };
}
async function oppFace(names) {
  const F = path.join(CACHE, 'panel-oppface.json'), c = readJ(F), now = Date.now(), m = c.m && c.v === 3 ? c.m : {}, need = names.filter(n => !(now - m[n]?.at < 300000));
  if (need.length) {
    const X = Object.fromEntries(need.map(n => [n, { at: now, sb: [0, 0], call: [0, 0], hu: [0, 0, 0, 0], mu: [0, 0, 0, 0], hands: [] }])), avg = { sb: [0, 0], call: [0, 0] };
    for (const h of LG.open(DATA).rows()) {
      const o = h.o || h.o2 || [], pos = h.me?.[0], act = h.me?.[2], lk = h.lu && !Array.isArray(h.lu[0]) ? h.lu : null;
      if (h.n === 2 && o.length === 1 && Math.abs(h.net) <= 60) {
        const x = X[o[0][0]], both = [avg, ...(x ? [x] : [])];
        if (pos === 'BB' && act && !(h.ms >= NOWALK[0] && h.ms < NOWALK[1])) for (const z of both) { z.sb[1]++; if (act !== '블라인드') z.sb[0]++; }   // 내가 빅에서 접거나 콜했으면 상대가 스몰에서 올인한 것
        if (pos === 'SB' && act === '올인') for (const z of both) { z.call[1]++; if (lk || o[0][2] === '올인') z.call[0]++; }
        if (x) { const v = h.net - (lk ? +lk[1] || 0 : 0); x.hu[0]++; x.hu[1] += h.net; x.hu[2] += v; x.hu[3] += v * v; }
      }
      if (h.n > 2 && Math.abs(h.net) <= 60) for (const q of o) { const x = X[q[0]]; if (!x) continue; const v = (+q[4] || 0) - (lk && lk[0] === q[0] ? +lk[1] || 0 : 0); x.mu[0]++; x.mu[1] += +q[4] || 0; x.mu[2] += v; x.mu[3] += v * v; }   // 여럿 있는 판에서 이 사람과 주고받은 몫
      if (lk && X[lk[0]] && h.me?.[1]) { const t = o.find(q => q[0] === lk[0]), a = X[lk[0]].hands; if (t?.[3]) { a.push([h.ms, h.lv, (/\[(\d+)\]/.exec(h.t) || [])[1] || '', h.n, h.me, [t[1], t[2], t[3]], +(+t[4]).toFixed(1), lk[2] ?? null]); if (a.length > 6) a.shift(); } }
    }
    let life = {}; const js = `const L=JSON.parse(require('fs').readFileSync('lifetime.json','utf8').replace(/^\\uFEFF/,'')).players;console.log(JSON.stringify(Object.fromEntries(JSON.parse(Buffer.from('${b64(JSON.stringify(need))}','base64').toString()).map(n=>[n,L[n]?{hand:L[n].hand,allin:L[n].allin,ats:L[n].ats,fold:L[n].fold,fta:L[n].fta}:null]))))`;
    for (const h of HOSTS) { const r = await vmRun(h.host, `-e "eval(Buffer.from('${b64(js)}','base64').toString())"`); if (r.error) continue; try { life = JSON.parse(r.out.split('\n').pop()); break; } catch {} }
    const pc = q => q[1] ? Math.round(q[0] / q[1] * 100) : null;
    for (const n of need) { const x = X[n], sum = ([k, b, a, q]) => { if (!k) return null; const mean = a / k, sd = Math.sqrt(Math.max(0, q / k - mean * mean)); return { n: k, bb: +b.toFixed(1), per: +(mean * 100).toFixed(1), ci: +(196 * sd / Math.sqrt(k)).toFixed(1) }; };
      m[n] = { at: now, life: life[n] || null, sb: [pc(x.sb), x.sb[1]], call: [pc(x.call), x.call[1]], avg: [pc(avg.sb), pc(avg.call)], hu: sum(x.hu), mu: sum(x.mu), hands: x.hands.reverse() }; }
    for (const n of Object.keys(m)) if (now - m[n].at > 864e5) delete m[n];
    try { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify({ v: 3, m })); fs.renameSync(F + '.tmp', F); } catch {}
  }
  return { who: Object.fromEntries(names.map(n => [n, m[n]])) };
}
/* 프로필 손익: 어제까지는 판 장부(모든 계정, 날이 바뀌거나 6시간마다 다시 합산), 오늘은 실시간 집계 — 둘을 더해 누적. 값 = [bb, 원, 판, 운 bb] */
function oppPL(names) {
  const F = path.join(CACHE, 'panel-opppl.json'), op = readC(OPP) || {}, day = LG.kstDay(Date.now());
  let c = readJ(F); if (c.day !== day || !c.m || Date.now() - c.at > 6 * 36e5) {
    const m = {}, mine = new Set(); let from = null; const rows = [...LG.open(DATA).rows()]; for (const h of rows) mine.add(h.a);
    for (const h of rows) { const d = LG.kstDay(h.ms); if (d >= day) continue; if (!from || d < from) from = d;
      for (const [n, , , , v] of h.o || h.o2 || []) { if (mine.has(n) || !(Math.abs(v) <= 60)) continue; const x = m[n] ||= [0, 0, 0, 0]; x[0] += v; x[1] += v * (h.bb || 0); x[2]++; const lk = h.lu && !Array.isArray(h.lu[0]) ? h.lu : null; if (lk && lk[0] === n) x[3] += +lk[1] || 0; } }
    for (const x of Object.values(m)) { x[0] = +x[0].toFixed(1); x[1] = Math.round(x[1]); x[3] = +x[3].toFixed(1); }
    c = { at: Date.now(), day, from, m }; try { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(c)); fs.renameSync(F + '.tmp', F); } catch {}
  }
  const D0 = op[day] ? dayData(op, day, null).opp || {} : {}, out = {};
  for (const n of names) { const t = D0[n], a = c.m[n] || [0, 0, 0, 0], y = t ? [+(t.bb || 0).toFixed(1), Math.round(t.net || 0), t.hands || 0, +(t.luck || 0).toFixed(1)] : [0, 0, 0, 0]; out[n] = { today: y, all: a.map((v, i) => +(v + y[i]).toFixed(1)) }; }
  return { from: c.from, pl: out, at: Date.now() };
}
/* 지금까지 누적: 판 장부(모든 계정, 헤즈업 채널 제외) + 내가 받은 피기(잭팟 제외). 실제와 실력 선(line)도 같은 장부에서 냄. 바뀐 날만 다시 셈.
   피기는 게임 컴퓨터의 두 기록(수집된 판 jp-index.json, 판단 서버가 적은 prizes.live.jsonl)을 판 번호로 합침 — 그 컴퓨터는 읽기만 */
const PIG_JS = `const fs=require('fs'),g=[],k={};let from=null;try{const I=JSON.parse(fs.readFileSync('../../HandHistory/jp-index.json','utf8'));for(const [f,r] of Object.entries(I)){if(!r.k)continue;k[r.d]=(k[r.d]||0)+1;if(r.pw>0&&r.lv!=='헤즈업')g.push([+f.slice(0,-5),r.d,r.pw])}}catch{}const had=new Set(g.map(x=>x[0]));for(const l of fs.readFileSync('prizes.live.jsonl','utf8').split('\\n')){let x;try{x=JSON.parse(l)}catch{continue}from=from||x.at;const id=+x.hand;if(x.kind!=='피기'||!(x.amount>0)||!id||had.has(id)||/^AoF 헤즈업/.test(x.table||''))continue;had.add(id);g.push([id,x.at,x.amount])}console.log(JSON.stringify({g,k,from}))`;
// ch 를 주면 그 채널의 선만 돌려줌 — 채널 선까지 한 번에 실으면 명령 출력 한도(20만 자)를 넘어 화면이 통째로 비었음(2026-12-30)
async function cumBars(ch = null) {
  const PF = path.join(CACHE, 'piggy.json'), CF = path.join(CACHE, 'panel-cum.json'); let pig = readJ(PF), stale = null;
  if (!ch && !(Date.now() - pig.at < 300000)) {
    let got = null; for (const h of HOSTS) { const r = await vmRun(h.host, `-e "eval(Buffer.from('${b64(PIG_JS)}','base64').toString())"`); if (r.error) { stale = r.error; continue; } try { const d = JSON.parse(r.out.split('\n').pop()); if (Array.isArray(d.g)) { got = d; break; } } catch { stale = '피기 기록을 읽지 못했어요'; } }
    if (got) { stale = null; pig = { at: Date.now(), ...got }; try { writeC(PF, pig); } catch {} }
  }
  const CU = cubes(), L = LG.open(DATA), old = readJ(CF), was = old.v === 4 ? old.days || {} : {}, days = {}, now = LG.kstDay(Date.now()), G = pig.g || [], live = Date.parse(pig.from || '') || Infinity;
  const dayOf = x => x[1].length === 10 ? x[1] : LG.kstDay(Date.parse(x[1])), sig = f => { try { const s = fs.statSync(f); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch { return ''; } };
  for (const day of L.days()) {
    const mine = G.filter(x => dayOf(x) === day), cube = CU.filter(x => LG.kstDay(x.id) === day), key = [sig(path.join(L.RAW, 'day', `${day}.jsonl.gz`)) || sig(path.join(L.OLD, `${day}.jsonl.gz`)), mine.length, Math.round(mine.reduce((a, x) => a + x[2], 0)), pig.from || '', ...(day === now ? ['방'] : []), ...(cube.length ? [cube.map(x => `${x.id}:${x.amount}`).join()] : [])].join('|');   // '방': 오늘 선의 방별 합을 중수1·중수2로 나눠 셈
    if (was[day]?.key === key) { days[day] = was[day]; continue; }
    const rows = L.day(day), at = new Map(mine.length ? rows.filter(h => h.id).map(h => [h.id, h.ms]) : []);
    days[day] = { key, line: LG.dayLine(rows, day === now ? 240 : 60), chk: LG.luckCheck(rows), bars: LG.hourBars(rows, mine.map(([id, d, w]) => [at.get(id) || (d.length === 10 ? Date.parse(`${d}T12:00:00+09:00`) : Date.parse(d)), w]), cube.map(x => [x.id, x.amount])), last: rows.at(-1)?.ms || 0, old: rows.filter(h => h.lv !== '헤즈업' && h.ms < live).length };
  }
  if (Object.keys(days).some(d => days[d] !== was[d])) try { writeC(CF, { v: 4, days }); } catch {}
  const list = Object.keys(days).sort(), gap = pig.g ? list.map(d => [d, days[d].old - (pig.k?.[d] || 0)]).filter(([, n]) => n > 0) : [];
  // 실제와 실력 선: 운을 못 잰 승부가 5% 넘는 날(12/11까지)은 실력 선이 틀어지므로 그 뒤부터만
  let k = list.length; while (k && days[list[k - 1]].line.un <= days[list[k - 1]].line.sd * .05) k--;
  // 채널별 선과 운 점검(chk)도 같은 세 기간으로. 채널 선은 점을 절반만 싣고, 고른 채널 것만 따로 보냄(chs = 선이 있는 채널 이름)
  const good = list.slice(k), ago = LG.kstDay(Date.now() - 6 * 864e5), RANGE = { today: d => d === now, week: d => d >= ago, all: () => true }, join = (f, lv) => LG.joinLines(good.filter(f).map(d => lv ? days[d].line.by?.[lv] : days[d].line).filter(Boolean), lv ? 120 : 240);
  const three = g => Object.fromEntries(Object.entries(RANGE).map(([k, f]) => [k, g(f)])), lvs = [...new Set(good.flatMap(d => Object.keys(days[d].line.by || {})))];
  if (ch) return { at: Date.now(), ch, line: lvs.includes(ch) ? three(f => join(f, ch)) : null };
  return { at: Date.now(), line: { lv: days[now]?.line.lv || {}, ...three(f => join(f)), chs: lvs, chk: three(f => LG.joinChecks(good.filter(f).map(d => days[d].chk))) }, bars: LG.joinBars(list.map(d => days[d].bars)), last: Math.max(0, ...list.map(d => days[d].last)), gap: gap.length ? { n: gap.reduce((a, [, n]) => a + n, 0), from: gap[0][0], to: gap.at(-1)[0] } : null, noPig: !pig.g, pigAt: pig.at || null, stale };
}
const writeC = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
async function statsFor(kind, force, everyone) {
  const F = path.join(CACHE, `panel-${kind}${everyone ? '-all' : ''}.json`), old = readJ(F);
  if (!force && old.at && Date.now() - old.at < 600000) return { ...old.data, at: old.at, cached: true };
  const script = 'scripts\\jp-stats.mjs', snap = readJ(SNAP), errs = [];
  if (kind === 'opphist') {   // 상대 누적은 이 Mac 의 판 장부에서 (2026-12-22)
    const nick = HOSTS.map(h => nickOf(readJ(hostFile(h)).good || {}) || (snap.accts || []).find(a => a.hk === h.host)?.nick || readJ(hostFile(h)).nick).find(Boolean) || null, all = [...LG.open(DATA).rows()];
    let d = LG.oppStats(all, { top: 30, recent: 8 }); const heroes = Object.entries(d.heroes).filter(([, n]) => n >= 30).map(([n]) => n), one = !everyone && heroes.length > 1 && heroes.includes(nick);
    if (one) d = LG.oppStats(all, { top: 30, recent: 8, hero: nick });
    const data = { ...oppData(d), hero: one ? nick : null, multi: heroes.length > 1 };
    try { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(F, JSON.stringify({ at: Date.now(), data })); } catch {}
    return { ...data, at: Date.now() };
  }
  for (const h of HOSTS) {
    const nick = nickOf(readJ(hostFile(h)).good || {}) || (snap.accts || []).find(a => a.hk === h.host)?.nick || null;
    const get = async extra => { const r = await vmRun(h.host, `${script}${extra}`); try { return r.error ? { error: r.error } : JSON.parse(r.out.split('\n').pop()); } catch { return { error: '게임 컴퓨터의 스크립트가 옛 버전이에요' }; } };
    let d = await get(''); if (d.error) { errs.push(d.error); continue; }
    const heroes = Object.entries(d.heroes || {}).filter(([, n]) => n >= 30).map(([n]) => n);
    if (!everyone && heroes.length > 1 && nick && heroes.includes(nick)) d = await get(` --hero b64:${b64(nick)}`);
    if (d.error) { errs.push(d.error); continue; }
    const data = jpData(d);
    data.hero = !everyone && heroes.length > 1 ? nick : null; data.multi = heroes.length > 1;
    try { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(F, JSON.stringify({ at: Date.now(), data })); } catch {}
    return { ...data, at: Date.now() };
  }
  if (old.at) return { ...old.data, at: old.at, cached: true, stale: errs[0] || '게임 컴퓨터에 닿지 않아요' };
  return { error: errs[0] || '게임 컴퓨터에 닿지 않아요' };
}
function jpData(d) {
  const r1 = x => Math.round(x * 100) / 100;
  const row = (name, L) => { const n = L.known; return { name, n, from: L.from, to: L.to, pFair: r1(per100(L.pFair, n)), jFair: r1(per100(L.jFair, n)), pPaid: r1(per100(L.myPf, n)), jPaid: r1(per100(L.myJf, n)),
    got: r1(per100(L.pGot + L.jGot, n)), pGot: r1(L.pGot), jGot: r1(L.jGot), pPaidN: L.pPaidN, pGotN: L.pGotN, jPaidN: L.jPaidN, jGotN: L.jGotN }; };
  const ORDER = ['미니', '피쉬', '초보', '중수1', '중수2', '프로', '마스터'];
  return { hands: d.all.hands, all: d.all.known ? row('전체', d.all) : null,
    lv: Object.entries(d.lv || {}).filter(([, L]) => L.known).sort(([x], [y]) => (ORDER.indexOf(x) + 1 || 9) - (ORDER.indexOf(y) + 1 || 9)).map(([k, L]) => row(k, L)),
    wins: (d.wins || []).slice(0, 20).map(w => ({ d: w.d, lv: w.lv, jackpot: w.jackpot || 0, piggy: w.piggy || 0, hand: w.hand || null, bb: w.bb || null, after: w.after ?? null, exact: !!w.exact, live: !!w.live })),
    live: d.live?.n ? { n: d.live.n, coins: d.live.coins, bb: d.live.bb || null } : null };
}
function oppData(d) {
  const r1 = x => Math.round(x * 10) / 10;
  return { hands: d.hands || 0, from: d.from || null, to: d.to || null,
    opps: (d.opps || []).slice().sort((a, b) => Math.abs(b.bb) - Math.abs(a.bb)).map(o => ({ name: o.name, bb: r1(o.bb), hands: o.hands, first: o.first, last: o.last, ...(o.tookOf != null ? { took: o.took || 0, tookOf: o.tookOf, lost: o.lost || 0, lostOf: o.lostOf || 0 } : {}),
      lv: Object.entries(o.lv || {}).sort(([, a], [, b]) => b.hands - a.hands).slice(0, 3).map(([k, L]) => [k, L.hands, r1(L.bb)]),
      pts: thin(o.pts || [], 30).map(([t, v]) => [String(t).slice(0, 16), r1(v)]),
      recent: (o.recent || []).slice(0, 8).map(r => ({ d: String(r.d).slice(5, 16), lv: r.lv, tb: r.tb, n: r.n, me: r.me, them: r.them, vs: r1(r.vs), bb: r1(r.bb) })) })) };
}
// 버튼 단계: 나가기 요청·취소 (게임 컴퓨터의 aof/scripts/table-leave.mjs), 입장 채널·최대 테이블 수 (table-pick.mjs)
function vmRun(host, cmd) {
  return new Promise(res => {
    if (!/^[\w.@-]+$/.test(host) || !/^[A-Za-z]:[\w\\/ .()-]+$/.test(String(args.dir || ''))) return res({ error: '연결 정보가 이상해요' });
    // 버튼마다 새로 접속하지 않게 연결을 10분 붙잡아 둠(ControlMaster) — 두 번째 버튼부터 접속 시간이 빠짐
    const cm = ['-o', 'ControlMaster=auto', '-o', `ControlPath=/tmp/pkm-wpl-%C`, '-o', 'ControlPersist=600'];
    const ch = spawn('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', ...cm, host, `cd /d "${String(args.dir)}" && node\\node.exe --no-warnings ${cmd}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    ch.stdout.on('data', d => out += d); ch.stderr.on('data', d => err += d);
    ch.on('exit', code => res(code ? { error: (err.trim().split('\n').pop() || '게임 컴퓨터에서 실패했어요').slice(0, 160) } : { out: out.trim() }));
  });
}
async function action() {
  const host = String(args.host || '');
  if (mode === 'leave') {
    const t = String(args.table || ''); if (!/^[A-Za-z0-9+/=]+$/.test(t)) return { error: '테이블 이름이 없어요' };
    const name = Buffer.from(t, 'base64').toString('utf8').replace(/^AoF\s+/, '');
    const r = await vmRun(host, `scripts\\table-leave.mjs ${args['--cancel'] ? '--cancel ' : '--now '}b64:${t}`);
    return r.error ? { error: r.error } : { summary: args['--cancel'] ? `${name} 나가기 요청 취소` : `${name} 나가기 예약 요청 — 이번 판 끝나면 나가요` };
  }
  if (mode === 'seatch') {
    if (args.answer == null) return { ask: { question: '어느 채널로 입장할까요?', hint: '자리 관리 매크로가 로비에서 이 채널로 자동으로 입장해요. 매크로를 따로 켜서 시험할 땐 피쉬', inline: true,
      choices: SEAT_CHANNELS.map(c => ({ value: c, label: c, ...(c === String(args.channel || '') ? { hint: '지금' } : {}) })) } };
    const c = String(args.answer).trim(); if (!SEAT_CHANNELS.includes(c)) return { error: `채널은 ${SEAT_CHANNELS.join(' · ')} 중 하나예요` };
    const r = await vmRun(host, `scripts\\table-pick.mjs --channel ${c}`);
    if (r.error) return { error: r.error };
    const kick = await vmRun(host, `scripts\\seat-cmd.mjs channel --channel=${c}`);
    return kick.error ? { error: kick.error } : { summary: `${c} 채널로 입장 — 자리관리 매크로에 명령 전달` };
  }
  if (mode === 'seatmax') {
    if (args.answer == null) return { ask: { question: '최대 몇 테이블까지 앉을까요?', hint: '0 이면 제한 없음. 모자라면 자리 관리 매크로가 랜덤입장을 다시 해요', free: true, free_type: 'number', inline: true, value: String(args.max || '') } };
    const n = parseInt(String(args.answer).replace(/[^0-9]/g, ''), 10) || 0;
    const r = await vmRun(host, `scripts\\table-pick.mjs --max ${n || 'off'}`);
    return r.error ? { error: r.error } : { summary: n ? `최대 ${n}테이블` : '테이블 수 제한 없음' };
  }
  if (mode === 'macro') {
    const c = args['--stop'] ? 'stop' : args['--start'] ? 'start' : 'status';
    const r = await vmRun(host, `scripts\\macro-ctl.mjs ${c}`);
    return r.error ? { error: r.error } : { summary: r.out };
  }
  if (mode === 'seat') {
    const c = String(args.cmd || 'idle');
    if (!['join', 'sit', 'idle', 'leave'].includes(c)) return { error: '자리 명령이 이상해요' };
    const raw = String(args.table || '').replace(/[^A-Za-z0-9+/=]/g, '');
    const r = await vmRun(host, `scripts\\seat-cmd.mjs ${c}${raw ? ` --table=${raw}` : ''}`);
    if (r.error) return { error: r.error };
    let name = ''; try { name = raw ? Buffer.from(raw, 'base64').toString('utf8') : ''; } catch {}
    return { summary: `${r.out}${name ? ` · ${name}` : ''}` };
  }
  return null;
}

/* 잭팟·피기 — 게임 컴퓨터의 aof/scripts/jp-stats.mjs 가 수집해 둔 핸드 기록(HandHistory/cache)에서 모은 값.
   팟에서 레이크와 따로 잭팟 몫·피기 몫이 떼이고(판 손익에 이미 들어 있음), 가끔 한 사람에게 터진다(판 손익과 별개).
   낸 몫 = 내가 이긴 판에서 떼인 몫 · 기대 = 터진 상금 ÷ 그 판 인원(누구나 같은 확률로 받는다고 볼 때) · 받음 = 실제로 나에게 터진 상금 */
const per100 = (x, n) => n ? x / n * 100 : 0;
function jpItems(d, tab, idp) {
  const T = tab ? { tab } : {};
  if (d.error) return [{ id: `${idp}error`, ...T, title: '잭팟·피기 기록을 읽지 못했어요', meta: [d.error] }];
  const a = d.all;
  if (!a.known) return [{ id: `${idp}none`, ...T, title: '잭팟·피기가 담긴 판이 아직 없어요', meta: [`수집된 판 ${a.hands.toLocaleString('ko-KR')}개 — 수집기를 새로 돌리거나 지난 세션을 다시 받으면 채워져요`] }];
  const row = (L, label, id) => {
    const n = L.known, pf = per100(L.pFair, n), jf = per100(L.jFair, n), pc = per100(L.myPf, n), jc = per100(L.myJf, n), net = pf + jf - pc - jc;
    const sc = scaleOf(pf, jf, pc, jc, net);
    return { id, ...T, title: `${label} · 순 기대 ${bbs(net)}/100판`, tone: net > 0 ? 'up' : net < 0 ? 'down' : undefined,
      stats: [
        tile('피기 기대', pf, `터짐 ${L.pPaidN}번 · 받음 ${L.pGotN}번`, sc), tile('피기 낸 몫', -pc, '내가 이긴 팟에서', sc),
        tile('잭팟 기대', jf, `터짐 ${L.jPaidN}번 · 받음 ${L.jGotN}번`, sc), tile('잭팟 낸 몫', -jc, '내가 이긴 팟에서', sc),
        tile('실제 받음', per100(L.pGot + L.jGot, n), `피기 ${bbt(L.pGot)} · 잭팟 ${bbt(L.jGot)}`, sc),
      ],
      meta: [`${n.toLocaleString('ko-KR')}판 (${L.from === L.to ? L.from : `${L.from} ~ ${L.to}`})${L.hands > n ? ` · 잭팟·피기 칸 없는 판 ${(L.hands - n).toLocaleString('ko-KR')}개는 뺌` : ''}`,
        ...(L.jPaidN + L.pPaidN < 30 ? [`터진 횟수가 ${L.jPaidN + L.pPaidN}번뿐이라 기대는 크게 흔들려요`] : [])] };
  };
  const ORDER = ['초보', '중수1', '중수2', '프로', '마스터'];
  const lvs = Object.entries(d.lv).filter(([, L]) => L.known).sort(([x], [y]) => (ORDER.indexOf(x) + 1 || 9) - (ORDER.indexOf(y) + 1 || 9));
  const top = row(a, '전체', `${idp}all`);
  top.meta.push('기대 = 터진 상금을 그 판 인원으로 나눈 몫(누구나 같은 확률일 때) · 낸 몫 = 내가 이긴 판의 팟에서 떼인 몫(판 손익에 이미 들어 있음)');
  // 아직 수집되지 않은 판의 피기는 판단 서버가 터진 순간 적어 둔 것(live)으로 목록에 더함 — 위 칸(기대·받음)은 수집된 판만
  if (d.live?.n) top.meta.push(`수집 전 판에서 실시간으로 잡은 것 ${d.live.n}번 · ${won(d.live.coins)}${d.live.bb ? ` (${bbs(d.live.bb)})` : ''} — 목록에는 들어가고, 위 칸에는 수집되면 들어가요`);
  if (d.wins.length) top.fold = { label: `내가 받은 ${d.wins.length}번`, open: true, rows: d.wins.map(w => ({ text: `${w.d} ${w.lv} · ${w.jackpot ? `잭팟 ${won(w.jackpot)}${w.hand ? ' ' + w.hand : ''}` : `피기 ${won(w.piggy)}`}${w.bb ? ` (${bbs((w.jackpot || w.piggy) / w.bb)})` : ''}${w.after != null ? ` · 테이블에서 ${w.after}판${w.exact ? '' : ' 이상'} 만에` : ''}${w.live ? ' · 실시간' : ''}`, tone: 'up' })) };
  return [top, ...lvs.map(([lv, L]) => row(L, lv, `${idp}${lv}`))];
}
// 수집 기록(HandHistory)은 컴퓨터마다 있고, 한 컴퓨터에서 계정을 바꿔 쳤으면 그 안에 계정(HeroName)이 여럿 — 계정마다 따로 받아 탭으로.
//   30판이 안 되는 이름(닉네임을 잘못 읽은 판 등)은 계정으로 치지 않음
async function perHero(script) {
  const snap = readJ(SNAP), groups = [];
  for (const h of HOSTS) {
    const get = async extra => { const r = await vmRun(h.host, `${script}${extra}`); try { return r.error ? { error: r.error } : JSON.parse(r.out.split('\n').pop()); } catch { return { error: '게임 컴퓨터의 스크립트가 옛 버전이에요' }; } };
    const d = await get(''), heroes = Object.entries(d.heroes || {}).filter(([, n]) => n >= 30).sort(([, a], [, b]) => b - a).map(([n]) => n);
    if (heroes.length > 1) { groups.push({ h, hero: null, d, heroes, all: true }); for (const hero of heroes) groups.push({ h, hero, d: await get(` --hero b64:${b64(hero)}`) }); }
    else groups.push({ h, hero: heroes[0] || null, d, heroes });
  }
  // 연결 안 된 컴퓨터는 다른 컴퓨터 것이 있으면 탭을 따로 두지 않고 아래 한 줄로
  const ok = groups.filter(g => !g.all && !g.d.error), down = groups.filter(g => g.d.error).map(g => g.h.label);
  const shown = ok.length ? ok : groups.filter(g => !g.all), multi = !!snap.multi || shown.length > 1;
  for (const g of shown) { g.tab = multi ? g.hero || tabName((snap.accts || []).find(a => a.hk === g.h.host) || { label: g.h.label }) : null; g.idp = multi ? `${g.h.label}:${g.hero || ''}:` : ''; }
  return { groups, shown, note: `수집된 핸드 기록 기준 · 1시간마다 가져와요${ok.length && down.length ? ` · 연결 안 된 컴퓨터: ${down.join(', ')}` : ''}` };
}
async function jpView() {
  const bad = settingsError(); if (bad) return { items: [problem({ error: bad })] };
  const { shown, note } = await perHero('scripts\\jp-stats.mjs');
  return { items: shown.flatMap(g => jpItems(g.d, g.tab, g.idp)), note };
}

/* 상대 기록 — 이 Mac 의 판 장부(ledger.mjs)에서 모은 상대별 누적 손익과 최근 판 (2026-12-22 전엔 게임 컴퓨터의 opp-stats.mjs).
   판마다 내 손익을 상대에게 나눔: 이긴 판은 상대가 팟에 넣은 몫만큼, 진 판은 팟을 가져간 사람에게. 받은 값은 .cache/opphist.<컴퓨터>.json 에도 둬서 '상대'(오늘) 자세히에 누적을 붙임 */
const kstIso = d => `${String(d).replace(' ', 'T')}+09:00`;
const ohFile = h => path.join(CACHE, `opphist.${h.host}.json`);
function oppHistItems(d, tab, idp) {
  const T = tab ? { tab } : {};
  if (d.error) return [{ id: `${idp}_error`, ...T, title: '상대 기록을 읽지 못했어요', meta: [d.error] }];
  if (!d.opps?.length) return [{ id: `${idp}_none`, ...T, title: '같이 친 판이 쌓인 상대가 아직 없어요', meta: [`장부에 쌓인 판 ${(d.hands || 0).toLocaleString('ko-KR')}개`] }];
  const big = Math.max(1, ...d.opps.map(o => Math.abs(o.bb)));
  const byAbs = d.opps.slice().sort((a, b) => Math.abs(b.bb) - Math.abs(a.bb));
  const items = [{ id: `${idp}_요약`, ...T, title: `상대 ${d.opps.length}명 · 판 장부`, meta: [`${String(d.from).slice(0, 10)} ~ ${String(d.to).slice(0, 10)} · ${d.hands.toLocaleString('ko-KR')}판에서 같이 ${d.opps.at(-1).hands}판 넘게 친 사람`, '칸을 누르면 그 사람과의 누적 그래프·최근 판 · 판마다 내 손익을 맞붙은 상대에게 나눠 셈'],
    stats: byAbs.slice(0, 12).map(o => ({ label: o.name, value: bbt(o.bb), sub: `${o.hands.toLocaleString('ko-KR')}판 · ${bbs(o.bb / o.hands * 100)}/100`, bar: +(o.bb / big).toFixed(3), to: `${idp}${o.name}` })) }];
  for (const o of byAbs) {
    const lvs = Object.entries(o.lv).sort(([, a], [, b]) => b.hands - a.hands).slice(0, 3), sc = scaleOf(o.bb, ...lvs.map(([, L]) => L.bb));
    items.push({ id: `${idp}${o.name}`, ...T, drill: true, title: `${o.name} · ${bbs(o.bb)} · ${o.hands.toLocaleString('ko-KR')}판`, tone: o.bb > 0 ? 'up' : o.bb < 0 ? 'down' : undefined,
      stats: [tile('누적', o.bb, `${bbs(o.bb / o.hands * 100)}/100판`, sc), { label: '같이 친 판', value: `${o.hands.toLocaleString('ko-KR')}판`, sub: `${String(o.first).slice(5, 10)} ~ ${String(o.last).slice(5, 10)}` },
        ...lvs.map(([lv, L]) => tile(lv, L.bb, `${L.hands.toLocaleString('ko-KR')}판 · ${bbs(L.bb / L.hands * 100)}/100`, sc))],
      chart: { label: '누적 손익', unit: 'bb', zero: true, points: thin(o.pts, 40).map(([t, v]) => ({ t: kstIso(t), v })) },
      fold: { label: `최근 ${o.recent.length}판`, open: true, rows: o.recent.slice(0, 10).map(r => ({
        text: `${r.d.slice(5, 16)} ${r.lv} [${r.tb}] ${r.n}명 · 나 ${r.me[0]} ${cardsTxt(r.me[1])} ${r.me[2]} · ${o.name} ${r.them[0]} ${r.them[2] ? cardsTxt(r.them[2]) : ''} ${r.them[1]} · 이 사람 몫 ${bbs(r.vs)} (판 ${bbs(r.bb)})`,
        tone: r.vs > 0 ? 'up' : r.vs < 0 ? 'down' : undefined })) },
      meta: ['이 사람 몫 = 그 판 내 손익 중 이 사람과 오간 몫 · 상대 패는 쇼다운에서 보인 것만'] });
  }
  return items;
}
async function oppHistView() {
  const bad = settingsError(); if (bad) return { items: [problem({ error: bad })] };
  const all = [...LG.open(DATA).rows()], h0 = HOSTS[0], opt = { top: 30, recent: 10 }, A = LG.oppStats(all, opt), snap = readJ(SNAP);   // pkm 은 스크립트 출력 20만 자까지만 받음
  const heroes = Object.entries(A.heroes).filter(([, n]) => n >= 30).sort(([, a], [, b]) => b - a).map(([n]) => n), many = heroes.length > 1;
  const groups = many ? [{ h: h0, hero: null, d: A, heroes, all: true }, ...heroes.map(hero => ({ h: h0, hero, d: LG.oppStats(all, { ...opt, hero }) }))] : [{ h: h0, hero: heroes[0] || null, d: A, heroes }];
  const shown = groups.filter(g => !g.all), multi = !!snap.multi || shown.length > 1, note = '판 장부 기준 · 10분마다 새 판이 들어와요';
  for (const g of shown) { g.tab = multi ? g.hero || h0.label : null; g.idp = multi ? `${g.h.label}:${g.hero || ''}:` : ''; }
  const brief = d => Object.fromEntries((d.opps || []).map(o => [o.name, { bb: o.bb, hands: o.hands, to: d.to }]));
  for (const h of HOSTS) {   // '상대'(오늘) 자세히에 붙일 누적: 모두 합친 것(all)과 계정마다(by)
    const gs = groups.filter(g => g.h === h && !g.d.error); if (!gs.length) continue;
    const all = gs.find(g => g.all) || gs[0];
    try { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(ohFile(h), JSON.stringify({ all: brief(all.d), by: Object.fromEntries(gs.filter(g => g.hero && !g.all).map(g => [g.hero, brief(g.d)])), heroes: all.heroes || [] })); } catch {}
  }
  return { items: shown.flatMap(g => oppHistItems(g.d, g.tab, g.idp)), note };
}

/* 보유 대조 — 게임 컴퓨터가 '판 손익으로 이어 센 보유'와 '잔고 + 방 칩'이 3천만 넘게 20초 이상 어긋났다고 하면(goldChk) 보유대조.jsonl 에 한 줄만 남긴다. 알림은 너무 잦아 뺐음(2026-12-25 사용자 요청) */
const GOLDLOG = path.join(DATA, '보유대조.jsonl');
const goldPrize = (c, prizes) => { const d = c.raw - c.total; return (prizes || []).find(x => d > 0 && Math.abs(x.amount - d) <= d * 0.02 && Math.abs(Date.parse(x.at) - c.id) < 180000) || null; };   // 차이가 방금 받은 피기·잭팟과 같은 금액인지
let goldSaid = null;
function noteGold(h, s) {
  const c = s?.goldChk; if (!c?.id || !Number.isFinite(c.total) || !Number.isFinite(c.raw)) return false; const id = `${h.host}:${c.id}`; if (id === goldSaid) return false;
  if (readText(GOLDLOG).includes(`"id":"${id}"`)) { goldSaid = id; return false; }
  const z = goldPrize(c, s.prizes); fs.mkdirSync(DATA, { recursive: true });
  fs.appendFileSync(GOLDLOG, JSON.stringify({ at: new Date(Date.parse(c.at) + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' '), 이어센보유: c.total, 잔고와칩: c.raw, 차이: c.raw - c.total, 초: c.sec, 방: c.rooms || [], ...(z ? { 같은금액: z.kind } : {}), id }) + '\n');
  goldSaid = id; return true;
}
/* 확인 필요(알림) — 자동 운영이 켜져 있어야 할 시간인데 게임이 꺼짐·컴퓨터 연결 끊김·자리 관리 멈춤·테이블 훑기 실패면 항목 하나. 새 항목이 생기면 pkm 이 알린다.
   같은 문제가 이어지는 동안과 풀린 지 10분 안에 되풀이되면 같은 id 라 다시 알리지 않음. 이 Mac 이 자다 깬 직후의 옛 값으로 알리지 않게, 연달아 본 시간이 MIN 을 넘어야 올림 */
function alertView(now = Date.now()) {
  if (settingsError()) return { items: [] };
  ensureKeeper();
  const F = path.join(CACHE, 'alerts.state.json'), old = readJ(F) || {}, st = {}, items = [], MIN = 3 * 60000, GAP = 10 * 60000;
  const mins = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; }, d = new Date(now + 9 * 3600e3), cur = d.getUTCHours() * 60 + d.getUTCMinutes();
  const inTime = c => { const a = mins(c.from) % 1440, b = mins(c.to) % 1440; return !(a >= 0) || !(b >= 0) || a === b ? true : a < b ? cur >= a && cur < b : cur >= a || cur < b; };
  for (const h of HOSTS) {
    const c = napped(readJ(hostFile(h)) || {}), p = c.good?.pilot || c.good?.seat?.pilot, on = p?.cfg?.on === true && inTime(p.cfg), seen = Date.parse(c.good?.at) || 0, bad = {};
    if (on) {
      const e = c.err && Date.parse(c.err.at) > seen ? c.err.error : null;
      if (e === 'wpl-off' || e === 'not-ready') bad.game = ['게임이 꺼져 있어요', '자동 운영이 켜져 있는데 게임을 읽을 수 없어요. 게임 컴퓨터에서 WPL을 켜고 로그인해 주세요', MIN];
      else if (e || now - seen > 180000) bad.host = ['게임 컴퓨터와 연결이 끊겼어요', '자동 운영이 도는지 볼 수 없어요. 게임 컴퓨터가 켜져 있는지 확인해 주세요', MIN];
      else {
        if (p.runner === false) bad.runner = ['자리 관리가 멈췄어요', '자동 운영이 켜져 있는데 자리 관리 프로그램이 돌지 않아요. 게임 컴퓨터의 매크로를 확인해 주세요', MIN];
        const T = { game: '게임이 꺼져 있어요', scan: '테이블 훑기가 멈춰 있어요', people: '테이블 훑기가 계속 실패해요', ch: '로비 채널이 안 바뀌어요', rest: 'WPL을 다시 켜지 못했어요', norest: 'WPL을 끄지 못해 이번엔 못 쉬었어요', seat: '자리관리 매크로가 멈춰 있어요', play: '플레이 매크로가 멈춰 있어요', lag: '게임이 자꾸 밀려요' };
        for (const w of p.status?.warn || []) if (w?.key && !(w.key === 'people' && p.status.warn.some(x => x.key === 'scan'))) bad[w.key] = [T[w.key] || '자동 운영을 확인해 주세요', String(w.text || ''), 0];
      }
    }
    for (const k of new Set([...Object.keys(bad), ...Object.keys(old).filter(x => x.startsWith(`${h.host}:`)).map(x => x.slice(h.host.length + 1))])) {
      const id = `${h.host}:${k}`, o = old[id] && now - old[id].last < GAP ? old[id] : null;
      if (!bad[k]) { if (o) st[id] = o; continue; }
      const x = st[id] = { first: o?.first ?? now, last: now }, [title, text, wait] = bad[k];
      if (now - x.first >= wait) items.push({ id: `${k}-${HOSTS.indexOf(h)}-${x.first}`, title: HOSTS.length > 1 ? `${h.label} — ${title}` : title, meta: [text, `${hm(new Date(x.first).toISOString())}부터`], tags: ['확인 필요'], at: new Date(x.first).toISOString() });
    }
  }
  fs.mkdirSync(CACHE, { recursive: true }); writeKeep(F, st);
  return { items };
}

if (mode === 'news') print(newsView());
else if (mode === 'opphist') oppHistView().then(print);
else if (mode === 'alert') print(alertView());
else if (mode === 'jp') jpView().then(print);
else if (['leave', 'seatmax', 'seatch', 'macro', 'seat'].includes(mode)) action().then(print);
else if (mode === 'ctl') ctl().then(print);
else if (mode === 'keep') keeper();
else if (!STREAM) snapshot().then(s => print(render(mode, s)));
else stream();

/* 흘려보내기(pkm stream: yes) — 화면을 보는 동안 pkm 이 이 스크립트를 --stream 으로 띄워 둔다. 이음이가 둔 값이 바뀌면 자기 목록을 한 줄로 낸다 */
function onNewCode(f) { const t0 = fs.statSync(SELF).mtimeMs;   // 플러그인을 새로 설치하거나 지우면 끝낸다 — 새 코드로 다시 뜬다
  setInterval(() => { let t = 0; try { t = fs.statSync(SELF).mtimeMs; } catch {} if (t !== t0) f(); }, 2000); }
function stream() {
  let said = '', seenSnap = 0, beatAt = 0;
  const stop = () => process.exit(0);
  process.on('SIGTERM', stop); process.on('SIGINT', stop); onNewCode(stop);
  const out = s => { const line = JSON.stringify(render(mode, s)); if (line !== said) { said = line; try { fs.writeSync(1, line + '\n'); } catch (e) { if (e.code === 'EAGAIN') said = ''; else stop(); } } };
  const emit = () => {
    if (Date.now() - beatAt > 2000) { beatAt = Date.now(); const bad = settingsError(); if (bad) return out({ at: new Date().toISOString(), gold: null, tables: [], error: bad }); fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(VIEW, ''); ensureKeeper(); }
    let st; try { st = fs.statSync(SNAP); } catch { return; }
    if (st.mtimeMs === seenSnap) return;
    const s = readJ(SNAP, null); if (!s) return;
    seenSnap = st.mtimeMs; out(s);
  };
  emit(); setInterval(emit, 150);
}

/* 이음이 — 잠금 파일을 잡은 하나만 게임 컴퓨터마다 ssh 로 wpl-snapshot.mjs --watch 를 띄워 두고 받은 값을 캐시에 쓴다 */
function keeper() {
  const bad = settingsError(); if (bad) process.exit(0);
  const conns = HOSTS.map(h => ({ h, ch: null, lastLine: 0, retryAt: 0, fails: 0, got: false }));
  const mine = () => +readText(LOCK) === process.pid;
  const takeLock = () => {
    try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); return true; } catch {}
    if (alive(+readText(LOCK)) && ageOf(LOCK) < 15000) return false;
    try { fs.rmSync(LOCK, { force: true }); fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); return true; } catch { return false; }
  };
  fs.mkdirSync(CACHE, { recursive: true });
  if (!takeLock()) process.exit(0);
  if (ageOf(KLOG) < Infinity && fs.statSync(KLOG).size > 200000) fs.truncateSync(KLOG);
  const note = m => { try { fs.appendFileSync(KLOG, `${new Date().toLocaleString('sv-SE')} ${m}\n`); } catch {} };   // 연결·끊김 기록 — 멈췄을 때 이유를 보려고
  note(`이음이 시작 ${process.pid}`);
  const put = (h, s) => { try { noteGold(h, s); } catch (e) { note(`보유 대조 기록 실패 ${e.message}`); } try { hostPut(h, s); const all = combine(); if (all.error && conns.some(c => !c.got && !c.fails)) return;   // 아직 접속 중인 컴퓨터가 있으면 오류를 보이지 않음
    ingest(all); try { noteLobby(all); } catch {} } catch (e) { note(`저장 실패 ${e.message}`); } };
  const fail = (h, error, detail) => put(h, { at: new Date().toISOString(), error, ...(detail ? { detail } : {}) });
  const connect = c => {
    let buf = '', err = '', good = false; c.got = false; const t0 = Date.now();
    const ch = c.ch = spawn('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3', c.h.host, snapCmd(true)], { stdio: ['pipe', 'pipe', 'pipe'] });
    c.lastLine = Date.now(); ch.stdin.on('error', () => {});
    ch.stdout.setEncoding('utf8');
    ch.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; c.lastLine = Date.now(); c.got = true;
      let s; try { s = JSON.parse(l); } catch { continue; }
      if (s.t === 'ack') { try { fs.mkdirSync(CTL, { recursive: true }); fs.writeFileSync(path.join(CTL, `${String(s.id).replace(/[^\w-]/g, '')}.ack`), JSON.stringify(s)); } catch {} continue; }
      if (s.ctl) c.ctl = true;   // 이 VM 의 스냅샷이 stdin 명령을 받는다
      if (!s.error) { if (!good) note(`${c.h.label} 값 받기 시작 (${((Date.now() - t0) / 1000).toFixed(1)}초)`); good = true; c.fails = 0; }
      put(c.h, s); } });
    let eb = ''; ch.stderr.setEncoding('utf8');
    ch.stderr.on('data', d => { eb += d; let i; while ((i = eb.indexOf('\n')) >= 0) { const l = eb.slice(0, i).trim(); eb = eb.slice(i + 1);
      if (l[0] === '{') { try { const p = JSON.parse(l), ms = Object.values(p).reduce((a, b) => a + b, 0); if (ms > 3000) note(`${c.h.label} 읽기 느림 ${(ms / 1000).toFixed(1)}초 ${l}`); } catch {} } else if (l && !/^잔고/.test(l)) err = l; } });   // 단계별 걸린 시간(SNAP_PROF) — 3초 넘으면 남김
    // 잘 받다가 끊겼으면(게임 컴퓨터 쪽을 다시 켬 등) 1초 뒤 조용히 다시 잇고, 값을 못 받았으면(꺼짐·게임 안 켬) 5초부터 1분까지 늘려 가며 — 보는 사람이 있으면 15초까지
    ch.on('error', () => {});
    ch.on('close', code => { c.ch = null; err ||= eb.trim(); if (!good) c.fails++; if (good || c.fails < 3) note(`${c.h.label} 끊김 (${code ?? '끊음'}) ${err.trim().split('\n').pop()?.slice(0, 160) || ''}`); c.failedAt = Date.now(); c.retryAt = good ? Date.now() + 1000 : 0;
      if (code && !c.got) fail(c.h, 'ssh', err.trim().split('\n').pop()?.slice(0, 160)); });
  };
  const waitMs = c => Math.min(5000 * 2 ** Math.max(0, c.fails - 1), ageOf(VIEW) < 15000 ? 15000 : 60000);
  const stop = () => { note(`이음이 끝 ${process.pid}`); for (const c of conns) try { c.ch?.kill(); } catch {} if (mine()) fs.rmSync(LOCK, { force: true }); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop); onNewCode(stop);
  const beat = () => {
    if (!mine() || readText(WANT) !== KEY || ageOf(WANT) > WANT_MS) return stop();
    try { fs.utimesSync(LOCK, new Date(), new Date()); } catch {}
    for (const c of conns) {
      // 15초마다 오던 줄이 끊겼으면 다시 접속. 처음 켜는 중이면 더 기다림 — 바쁠 때 끊고 새로 켜면 더 느려짐
      if (c.ch && Date.now() - c.lastLine > (c.got ? 45000 : 120000)) { try { c.ch.kill('SIGKILL'); } catch {} }
      if (!c.ch && Date.now() >= (c.fails ? c.failedAt + waitMs(c) : c.retryAt)) connect(c);
    }
  };
  // 패널 명령: ctl 이 CTL/<id>.req 에 { host, line } 을 두면 열린 연결의 stdin 으로 바로 보낸다(새 ssh·node 없이). 연결이 없으면 nolink 답 → ctl 이 ssh 로
  const pickup = () => {
    let names = []; try { names = fs.readdirSync(CTL).filter(f => f.endsWith('.req')); } catch { return; }
    for (const f of names) {
      const fp = path.join(CTL, f); let r = null; try { r = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch {} try { fs.rmSync(fp, { force: true }); } catch {}
      if (!r) continue;
      const c = conns.find(c => c.h.host === r.host && c.ch && c.ctl && Date.now() - c.lastLine < 20000);
      if (c) { try { c.ch.stdin.write(r.line + '\n'); continue; } catch {} }
      try { fs.writeFileSync(path.join(CTL, f.replace(/\.req$/, '.ack')), JSON.stringify({ t: 'ack', ok: false, error: 'nolink' })); } catch {}
    }
  };
  setInterval(() => fbFill(readJ(SNAP)).catch(() => {}), 15000);
  setInterval(() => { const s = readJ(SNAP); if (Date.now() - Date.parse(s?.at) < 60000) noteTog(T => TG.watch(T, cfgOf(s), Date.now())); }, 10000);
  // 맥 부담을 1분에 한 줄(초당 압축을 푼 쪽 수 · 스왑 MB · 1분 부하) — 게임 컴퓨터가 이 맥에서 도니, 밀렸을 때 까닭을 찾는 자료. 14일치만
  const say = (f, a) => new Promise(r => { const p = execFile(f, a, { encoding: 'utf8', timeout: 20000 }, (e, o) => r(e ? '' : o)); p.on('error', () => r('')); });
  let unz = null, cutAt = 0; const loadTick = async () => { try {
    const [v, w] = await Promise.all([say('/usr/bin/vm_stat', []), say('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])]), z = +/^Decompressions:\s+(\d+)/m.exec(v)?.[1], now = Date.now(); if (!(z > 0)) return;
    if (unz && z >= unz.z && now - unz.at < 3 * 60000) fs.appendFileSync(LOADF, JSON.stringify({ at: now, mem: Math.round((z - unz.z) / (now - unz.at) * 1000), swap: Math.round(+/used = ([\d.]+)M/.exec(w)?.[1] || 0), load: +os.loadavg()[0].toFixed(1) }) + '\n'); unz = { at: now, z };
    if (now - cutAt > 864e5) { cutAt = now; for (const f of [LOADF, JOBF]) { const t = readText(f), k = t.split('\n').filter(l => { try { return now - JSON.parse(l).at < 14 * 864e5; } catch { return false; } }).map(l => l + '\n').join(''); if (k.length < t.length) { fs.writeFileSync(`${f}.tmp`, k); fs.renameSync(`${f}.tmp`, f); } } }
  } catch {} };
  if (process.platform === 'darwin') { loadTick(); setInterval(loadTick, 60000); }
  let tickAt = 0; setInterval(() => { const n = Date.now(); if (n - Math.max(tickAt, readJ(AUTO, {})?.at || 0) < 10 * 60000 - 5000) return; tickAt = n - 8 * 60000;   // 마지막으로 돈 때부터 10분 — 이음이가 새로 떠도 처음부터 다시 세지 않음. 못 돌았으면 2분 뒤 다시
    try { const p = spawn(process.execPath, [SELF, 'ctl', 'auto-tick', ...process.argv.slice(2).filter(a => a.startsWith('--') && a !== '--stream')], { stdio: 'ignore' }); p.on('error', () => {}); os.setPriority(p.pid, 15); } catch {} }, 30000);
  // 새 전략 찾기: 6시간마다(크게 잃는 중이면 3시간 만에) 한 번. 전략 시험이 켜져 있을 때만
  let finding = null; const findTick = () => {
    const run = findRun(); if (finding || !run) return; const lab = (readKeep(AUTO, {}) || {}).lab, C = readJ(FINDCFG, null), now = Date.now(); if (!lab?.on || !C || now - (C.last || 0) < 3 * 36e5) return;
    const L = LG.open(DATA), rows = L.days().slice(-2).flatMap(d => L.day(d)); if (!RV.due(C.last || 0, rows, now)) return;
    const save = x => writeKeep(FINDCFG, { ...readJ(FINDCFG, {}), ...x }), fd = fs.openSync(FINDLOG, 'w'); save({ last: now });
    finding = spawn('/bin/bash', [run, FIND, JSON.stringify(LAB.baseOf(LAB.load(lab))), JSON.stringify((lab.made || []).map(({ id, spot, set, when }) => ({ id, spot, set, when })))], { stdio: ['ignore', fd, fd], env: { ...process.env, LANES: '2', WPL_HOST: HOSTS[0].host, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` } }); fs.closeSync(fd);
    try { os.setPriority(finding.pid, 15); } catch {} finding.on('error', e => { finding = null; save({ err: e.message }); }); finding.on('exit', c => { finding = null; try { fs.appendFileSync(JOBF, JSON.stringify({ what: '전략 찾기', at: now, end: Date.now(), ...(c === 0 ? {} : { 결과: '실패' }) }) + '\n'); } catch {} save({ err: c === 0 ? null : readText(FINDLOG).trim().split('\n').pop().slice(0, 200) || `끝난 코드 ${c}` }); });
  };
  setTimeout(findTick, 90000); setInterval(findTick, 5 * 60000);
  // 판 장부: 10분마다 게임 컴퓨터에서 새로 생긴 것만 받아 더함(읽기만) · 채점표는 6시간마다
  let book = null; const bookRun = () => {
    if (book) return; const log = path.join(CACHE, 'ledger.log'), score = ageOf(path.join(DATA, '채점표.md')) > 6 * 36e5;
    try { if (fs.statSync(log).size > 200000) fs.truncateSync(log); } catch {}
    const fd = fs.openSync(log, 'a'); book = spawn(process.execPath, [path.join(here, 'ledger.mjs'), 'update', `--host=${args.host}`, `--dir=${args.dir}`, `--profile=${profile}`, ...(score ? ['--score'] : [])], { stdio: ['ignore', fd, fd] }); fs.closeSync(fd);
    try { os.setPriority(book.pid, 15); } catch {} book.on('error', () => { book = null; }); book.on('exit', () => { book = null; });
  };
  setTimeout(bookRun, 30000); setInterval(bookRun, 10 * 60000);
  beat(); setInterval(beat, 500); setInterval(pickup, 25);
}
