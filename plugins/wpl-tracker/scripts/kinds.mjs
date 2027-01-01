// 봇·사람 추정 — 행동 시간과 활동 시간으로 봇인지 사람인지, 하루하루의 먼저 올인 비율로 고정인지 바뀌는지 가름. 정답이 없어 '추정'이고, 단서가 모자라면 모른다고 함. 판단에는 쓰지 않음
//   행동 시간: 봇은 바로 누르는 일이 거의 없고 폭이 좁으며 접을 때와 올인할 때가 같음. 사람은 폭이 넓고 접을 때 더 오래 걸림
//   활동 시간: 24시간 안에 나타난 시간대(1시간 단위) 수 — 나와 같은 방에 있을 때만 보여 실제보다 적게 잡힘. 적다고 사람이라고 하지 않음
import fs from 'node:fs';
import path from 'node:path';
const HR = 36e5, q = (a, p) => a[Math.floor((a.length - 1) * p)], sorted = a => [...a].sort((x, y) => x - y), pct = x => Math.round(x * 100), sec = x => (x / 1000).toFixed(1);
export const T_MIN = 60, SIDE_MIN = 15, HOURS_BOT = 20;
/** 행동 시간 [[ms, 올인 1|접음 0]] → { n, lo, mid, hi, fold, shove, say: 'bot'|'human'|null } */
export function timing(L) {
  if (!L || L.length < T_MIN) return { n: L?.length || 0, say: null };
  const a = sorted(L.map(x => x[0])), side = k => { const s = sorted(L.filter(x => x[1] === k).map(x => x[0])); return s.length >= SIDE_MIN ? q(s, .5) : null; };
  const lo = q(a, .1), mid = q(a, .5), hi = q(a, .9), fold = side(0), shove = side(1), quick = L.filter(x => x[0] < 700).length / L.length, slow = L.filter(x => x[0] > 4000).length / L.length, r = fold && shove ? fold / shove : null;
  const bot = lo >= 1000 && hi / lo <= 2.5 && quick <= .03 && r != null && r > .85 && r < 1.15, human = hi / Math.max(lo, 160) >= 4 && slow >= .02 && (r == null || r >= 1.2);
  return { n: L.length, lo, mid, hi, fold, shove, say: bot ? 'bot' : human ? 'human' : null };
}
/** 나타난 시각(시간 단위 번호) → 24시간 안에 가장 많이 나타난 시간대 수 */
export function hoursIn24(H) { const a = sorted(new Set(H)); let best = 0, j = 0; for (let i = 0; i < a.length; i++) { while (a[i] - a[j] >= 24) j++; best = Math.max(best, i - j + 1); } return best; }
/** 먼저 올인할 차례만 봄(남의 올인에 받는 비율은 올인한 사람에 따라 달라짐). { 상황: { 날짜: [차례, 올인] } } → 하루하루의 비율이 우연보다 얼마나 더 흔들리나 */
export function sway(S) {
  let c = 0, df = 0; for (const g of Object.values(S || {})) {
    const G = Object.values(g).filter(b => b[0] >= 8), n = G.reduce((s, b) => s + b[0], 0), p = G.reduce((s, b) => s + b[1], 0) / n; if (G.length < 2 || !(p > .03 && p < .97)) continue;
    for (const b of G) c += (b[1] - b[0] * p) ** 2 / (b[0] * p * (1 - p)); df += G.length - 1; }
  if (df < 12) return { df, say: null }; const x = c / df, z = (x - 1) * Math.sqrt(df / 2); return { df, x: +x.toFixed(2), z: +z.toFixed(1), say: z >= 2.5 ? 'move' : z < 1.5 && df >= 25 ? 'same' : null };
}
/** 직접 등록한 봇을 추정 위에 얹음 — 등록이 추정보다 먼저. m: 화면으로 보낼 { 이름: [종류, 근거…] }, mine: { 이름: 등록한 때 } */
export const withMine = (m, mine) => { const o = { ...m }; for (const [n, at] of Object.entries(mine || {})) if (at > 0) o[n] = ['mine', `직접 등록했어요 (${(d => `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`)(new Date(at + 9 * HR))})`, ...(m[n] || []).slice(1)]; return o; };
/** 등록·빼기 → 새 명단 */
export const setMine = (mine, name, on, now = Date.now()) => { const o = { ...mine }; if (on) o[name] = o[name] > 0 ? o[name] : now; else delete o[name]; return o; };
/** 게임 컴퓨터가 아는 명단(cfg.botList)이 등록과 다르면 보낼 설정, 같거나 그 칸을 모르는 옛 코드면 null */
export const botPatch = (mine, cfg) => { const a = Object.keys(mine || {}).sort(), b = cfg?.botList; return Array.isArray(b) && JSON.stringify(a) !== JSON.stringify([...b].sort()) ? { botList: a, by: 'pkm' } : null; };
export const LABEL = { mine: '봇(등록)', fixed: '고정봇 추정', moving: '변하는 봇 추정', bot: '봇 추정', human: '사람 추정' };
/** 한 사람 → { k: 'fixed'|'moving'|'bot'|'human'|null, why: [글], n } */
export function kindOf({ time, hours, open, hands }) {
  const t = timing(time), h = hoursIn24(hours || []), s = sway(open), long = h >= HOURS_BOT, why = [];
  if (t.say) why.push(t.say === 'bot' ? `행동 시간이 늘 ${sec(t.lo)}~${sec(t.hi)}초이고 접을 때와 올인할 때가 같아요 (${t.n}번)` : `행동 시간이 ${sec(t.lo)}~${sec(t.hi)}초로 들쭉날쭉하고${t.fold && t.shove ? ' 접을 때 더 오래 걸려요' : ' 오래 고민할 때가 있어요'} (${t.n}번)`);
  else why.push(t.n < T_MIN ? `행동 시간 기록이 모자라요 (${t.n}/${T_MIN}번)` : `행동 시간 ${sec(t.lo)}~${sec(t.hi)}초로는 가를 수 없어요 (${t.n}번)`);
  if (long) why.push(`24시간 중 ${h}시간대에 나타났어요`);
  if (t.say === 'human' && long) return { k: null, why: [...why, '두 단서가 엇갈려서 정하지 않았어요'], n: hands };
  if (t.say === 'human') return { k: 'human', why, n: hands };
  if (t.say !== 'bot' && !long) return { k: null, why, n: hands };
  why.push(s.say === 'move' ? '먼저 올인하는 비율이 날마다 우연보다 크게 달라요. 상대에 맞추는 건지는 알 수 없어요' : s.say === 'same' ? '먼저 올인하는 비율이 날마다 거의 같아요' : '고정인지 바뀌는지는 아직 몰라요');
  return { k: s.say === 'move' ? 'moving' : s.say === 'same' ? 'fixed' : 'bot', why, n: hands };
}
/** 게임에서 바로 받은 판(빠진 판이 없음)을 사람별로 쌓음 — 장부는 상대가 접어 끝난 판이 빠져 올인 비율이 부풀려짐. A: { last, p: { 이름: { n, h: [시간], o: { 상황: { 날짜: [차례, 올인] } } } } } */
export function addHands(A, hands) {
  A.p ||= {}; for (const h of hands) { if (!(h.ms > 0) || !h.lv) continue; const hr = Math.floor(h.ms / HR), day = Math.floor((h.ms / HR + 9) / 24); A.last = Math.max(A.last || 0, h.id || 0);
    for (const n of h.pl || []) { const u = A.p[n] ||= { n: 0, h: [], o: {} }; u.n++; if (!u.h.includes(hr)) u.h.push(hr); }
    for (const [n, k, a] of h.sp || []) { if (k.includes('→') || !A.p[n]) continue; const b = ((A.p[n].o[`${h.lv}|${k}`] ||= {})[day] ||= [0, 0]); b[0]++; b[1] += a ? 1 : 0; } }
  return A;
}
/** 오래된 것 덜어 내기 — 시간대는 14일, 비율은 30일 */
export function trim(A, now = Date.now()) {
  const hr = now / HR - 336, day = (now / HR + 9) / 24 - 30; for (const [n, u] of Object.entries(A.p || {})) { u.h = u.h.filter(x => x > hr); for (const [k, g] of Object.entries(u.o)) { for (const d in g) if (+d < day) delete g[d]; if (!Object.keys(g).length) delete u.o[k]; } if (!u.h.length && !Object.keys(u.o).length) delete A.p[n]; }
  return A;
}
/** 번호 → 시각. 시각을 아는 판 [[번호, ms]] 가운데 바로 앞 판의 시각을 씀 */
export const clockOf = known => { const T = known.filter(x => x[0] > 0 && x[1] > 0).sort((a, b) => a[0] - b[0]); return id => { let a = 0, b = T.length; while (a < b) { const m = a + b >> 1; if (T[m][0] <= id) a = m + 1; else b = m; } return T[Math.max(0, a - 1)]?.[1] ?? null; }; };
/** 쌓은 것과 행동 시간 줄 → { at, m: { 이름: { k, why, n } } }. 못 정한 사람도 100판 이상이면 이유를 남김 */
export function kinds(A, times, now = Date.now()) {
  const T = Object.create(null); for (const x of times) if (x?.n && x.ms >= 0 && x.ms < 60000) (T[x.n] ||= []).push([x.ms, x.a ? 1 : 0]);
  const m = {}; for (const n of new Set([...Object.keys(A.p || {}), ...Object.keys(T)])) { const u = A.p?.[n], r = kindOf({ time: T[n], hours: u?.h, open: u?.o, hands: u?.n || 0 }); if (r.k || r.n >= 100 || (T[n]?.length || 0) >= T_MIN) m[n] = r; }
  return { at: now, m };
}
/** 행동 시간 파일에 새 줄 더하기 — 오래된 줄은 앞에서부터 버림 */
export function addTimes(file, lines, max = 12e6) {
  if (!lines.length) return; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, lines.map(x => JSON.stringify(x)).join('\n') + '\n');
  if (fs.statSync(file).size > max) { const b = fs.readFileSync(file, 'utf8'), i = b.indexOf('\n', b.length - max * .7); fs.writeFileSync(file + '.t', b.slice(i + 1)); fs.renameSync(file + '.t', file); }
}
export const readTimes = file => { try { return fs.readFileSync(file, 'utf8').split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
