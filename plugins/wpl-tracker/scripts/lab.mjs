// 전략 시험과 스스로 점검 — 계산만 함. 읽기·쓰기·명령은 wpl.mjs 의 auto-tick(10분마다)이 함
//   자리마다 시험 하나. 닉네임으로 상대를 반씩 나눠 절반은 지금 전략(A), 절반은 새 전략(B)으로 침. 게임 컴퓨터가 두 전략의 답을 모두 기록함
//   두 답이 갈린 판에서 올인을 택한 편의 실제 결과(운 뺀 값 − 접었을 때 값, 잭팟을 노리는 중이면 + 잭팟 몫)로 견줌. 같은 상대의 판은 묶어서 오차를 잼
export const RULE = { n: 200, who: 25, z: 2.8, stopN: 60, stopZ: 2.5, max: 1000, days: 45, rest: 30 * 864e5, rareN: 500, rare: 0.01, badN: 25, badWho: 10, badZ: 3 };   // bad: 확 나쁘면 60판까지 안 기다림
/** 지난 판에서 찾아낸 전략의 기준. 한 판의 흔들림이 2~6bb 라 0.1~0.2bb 차이는 실제 판만으로 수천 판이 넘게 걸림(2026-12-26 올인 30,179판으로 잼, 계산과 실제의 차이는 +0.05±0.05bb)
 *  rareN·rare: 지난 판에서 뚜렷했던 전략은 답이 드물게 갈려도 5,000판까지 기다림(패 바꾸기는 200판에 한 번쯤 갈림)
 *  그래서 지난 판 계산(앞·뒤 절반 중 작은 값)을 실제 판과 무게대로 합쳐, 나을 확률이 p 를 넘으면 채택. tau: 얇은 판에서 계산이 틀릴 수 있는 폭(bb), pz: 0.75 의 정규값 */
export const PAST = { n: 30, who: 10, z: 4, tau: 0.1, pz: 0.674, bad: 1.5, rareN: 5000, rare: 0.001 };
export function belief(m, s) {
  if (!(m?.z >= PAST.z) || !(Math.min(m.first, m.second) > 0)) return null; const v0 = (m.est / m.z) ** 2 + PAST.tau ** 2, w0 = 1 / v0, w = Number.isFinite(s.se) && s.se > 0 ? 1 / s.se ** 2 : 0;
  return { m: (Math.min(m.first, m.second) * w0 + s.m * w) / (w0 + w), sd: Math.sqrt(1 / (w0 + w)) };
}
export const SPOTS = { steal: '버튼·컷오프 올인 받기', sb: '스몰에서 먼저 올인', bb: '스몰 올인에 빅에서 콜', open: '버튼·컷오프에서 먼저 올인', hu: '둘만 남은 방', multi: '두 명 이상 올인했을 때 받기' };
const steal = (LOOSE_K, LOOSE_D, LOOSE_N, LOOSE_SAFE) => ({ LOOSE_K, LOOSE_D, LOOSE_N, LOOSE_SAFE }), step = (pos, mv) => cfg => ({ lv5Start: Object.fromEntries(Object.entries({ 초보: 4, 중수: 3, 프로: 3 }).map(([l, d]) => { const v = cfg.lv5Start?.[l] || {}, x = { sb: v.sb ?? d, bb: v.bb ?? d }; x[pos] = Math.min(5, Math.max(2, x[pos] + mv)); return [l, x]; })) });
/** 자리마다 견줄 전략. 첫 줄이 처음 값. to: 채택하면 바꿀 설정(없으면 set 을 그대로 기본에 더함) — 이런 것은 채택해도 지금 값 기준으로 다시 시험할 수 있음
 *  지난 판 백테스트(2026-12-26)에서 이미 나빴던 것은 뺌: 둘뿐인 방 상대 맞춤, 스몰 시작 단계 좁게, 빅 시작 단계 넓게 */
export const OPTS = {
  steal: [['s0', '올인이 잦은 상대만 조금 넓게 받기', steal(1.4, 0.2, 30, true)], ['s2', '더 많은 상대를 넓게 받기', steal(1, 0.1, 10, true)], ['s4', '이득이 작아도 넓게 받기', steal(1, 0.05, 10, false)], ['s-', '덜 넓게 받기', steal(1.6, 0.25, 30, true)]],
  sb: [['p0', '단계 표대로', { OPT_S: false }], ['p1', '이득표를 함께 쓰기', { OPT_S: true }], ['p-', '시작 단계 한 칸 넓게', { START_SB: -1 }, step('sb', -1)]],
  bb: [['b0', '이득 0.1bb부터 받기', { OPT_B_M: 0.1 }], ['b-', '이득 0.05bb부터 받기', { OPT_B_M: 0.05 }], ['b+', '이득 0.2bb부터 받기', { OPT_B_M: 0.2 }], ['c-', '시작 단계 한 칸 좁게', { START_BB: -1 }, step('bb', -1)]],
  open: [['f0', '이득 0.35bb부터 넓히기', { FLEX1: 0.35 }], ['f-', '이득 0.25bb부터 넓히기', { FLEX1: 0.25 }], ['f+', '이득 0.5bb부터 넓히기', { FLEX1: 0.5 }]],
  hu: [['h0', '내시 표대로', {}]],   // 새 전략은 지난 판에서 찾아 온 것만
  multi: [['u0', '범위표대로 받기', {}]],
};
/** 지난 판에서 찾아 만든 전략(S.made) — 고정 목록보다 먼저 시험함. 조건(when)이 있으면 그 상황에서만 */
export const LIVE = { made: 3, days: 14 };
export const optOf = (spot, id, S) => OPTS[spot]?.find(o => o[0] === id) || (m => m && [m.id, m.name, m.set, null, m.when])((S?.made || []).find(m => m.spot === spot && m.id === id));
const pcs = v => Math.round(v * 100), band = ([a, b], u) => a <= 0 ? `${pcs(b)}% 아래` : b >= 1 ? `${pcs(a)}% 넘게` : `${pcs(a)}~${pcs(b)}%`;
/** 방 등급은 평균일 뿐이라 전략 조건으로 안 씀 — 같은 상황이면 어느 방이든 같게. 등급을 붙여 만든 옛 후보는 시험하지 않고 치움 */
const reach = w => !w?.lv;
/** 전략이 실제로 하는 일을 말로 — 화면의 설명. 찾아낸 전략(m…)은 바꾸는 값으로 설명을 만듦 */
const LOOSE = (k, n, d) => `중수·프로 3·4명 방에서만 달라요. 그 자리에서 올인을 내시보다 ${k}${n}번 넘게 보여 준 상대에게만, 계산한 이득이 ${d}bb를 넘으면 범위표보다 넓게 받아요`;
const DESC = {
  s0: LOOSE('1.4배 넘게 하고 ', 30, 0.2), s2: LOOSE('자주 하고 ', 10, 0.1), s4: `${LOOSE('자주 하고 ', 10, 0.05)}. 상대가 좁혀 오면 손해일 수 있는 패도 받아요`, 's-': LOOSE('1.6배 넘게 하고 ', 30, 0.25),
  h0: '둘만 남으면 상대가 누구든 내시 표대로 쳐요',
  u0: '정해 둔 범위표대로 받아요. 크게 손해로 계산되는 패만 접어요',
  p0: '빅이 콜을 자주 하면 좁게, 드물게 하면 넓게. 미리 정한 단계 표에서 골라 올인해요', p1: '단계 표로 고른 뒤, 빅의 콜 빈도로 만든 이득표를 보고 이득인 패는 더하고 손해인 패는 빼요', 'p-': '단계 표는 그대로 쓰되 처음부터 한 칸 넓게 올인해요',
  b0: '단계 표로 고른 뒤, 이득표에서 0.1bb 넘게 이득인 패는 더 받고 그만큼 손해인 패는 접어요', 'b-': '이득표에서 0.05bb만 이득이어도 더 받아요', 'b+': '이득표에서 0.2bb 넘게 이득일 때만 더 받아요', 'c-': '단계 표는 그대로 쓰되 처음부터 한 칸 좁게 받아요',
  f0: '범위표로는 접을 패라도 상대 기록으로 계산한 이득이 0.35bb를 넘으면 올인해요', 'f-': '계산한 이득이 0.25bb만 넘어도 올인해요. 지금보다 넓어요', 'f+': '계산한 이득이 0.5bb를 넘어야 올인해요. 지금보다 좁아요',
};
const PART = { L_match: '상대 기록으로 답을 바꾸지 않아요. 맞춤도 단계 표도 끄고 정해 둔 범위표 그대로 쳐요', L_steps: '단계 표를 끄고 쳐요', L_flex: '맞춤을 넓히고 줄이는 규칙을 끄고 쳐요', L_callcap: '중수·프로방에서 맞춤 콜을 막는 규칙을 끄고 쳐요' };
export function descOf(o) {
  if (!o) return ''; if (DESC[o[0]]) return DESC[o[0]]; const s = o[2] || {}, T = Object.keys(s).filter(k => PART[k] && s[k] === false).map(k => PART[k]);
  if (s.START_SB) T.push(`스몰 올인을 처음부터 ${Math.abs(s.START_SB)}칸 ${s.START_SB < 0 ? '넓게' : '좁게'} 시작해요`); if (s.START_BB) T.push(`빅 콜을 처음부터 ${Math.abs(s.START_BB)}칸 ${s.START_BB < 0 ? '좁게' : '넓게'} 시작해요`);
  if (s.FLEX1 != null) T.push(`계산한 이득이 ${s.FLEX1}bb를 넘으면 범위표 밖이라도 올인해요`); if (s.OPT_S) T.push(`이득표를 보고 ${s.OPT_S_M ? `${s.OPT_S_M}bb 넘게 ` : ''}이득인 패는 더하고 손해인 패는 빼요`); if (s.OPT_B_M != null) T.push(`이득표에서 ${s.OPT_B_M}bb 넘게 이득이면 더 받아요`); if (s.LOOSE_D != null) T.push(`중수·프로 3·4명 방에서 계산한 이득이 ${s.LOOSE_D}bb를 넘으면 더 넓게 받아요`);
  if (s.BOOK_LV) T.push(`어느 방에서든 이 상황이면 ${s.BOOK_LV}방 범위표에서 출발해요. 상대 기록으로 고치는 것은 지금과 같아요`); if (s.CAP_ALL) T.push('어느 방에서든 상대 기록만 보고 콜을 넓히지는 않아요. 넓게 올인하는 상대는 빼고요');
  if (s.CALC_ALL != null) T.push(`3·4명 방에서 규칙 대신 계산이 정해요. 이미 올인한 사람과 뒤에 남은 사람을 모두 넣어 셈해서, ${s.CALC_ALL}bb 넘게 이득이면 올인하고 ${s.CALC_ALL}bb 넘게 손해면 접어요. 그 사이는 지금 규칙대로 쳐요`);
  if (s.CALC_UP != null) T.push(`3·4명 방에서 규칙은 접으라고 해도, 상대들이 올인하고 콜하는 비율로 바로 계산한 이득이 ${s.CALC_UP}bb를 넘으면 올인해요. 내가 넓힌 만큼 상대가 맞춰 와도 손해가 아닐 때만이고, 내 폭을 따라 바꾸는 편인 사람에게는 더 조심해요`);
  if (s.MULTI_FIT != null) T.push(`앞에서 올인한 사람마다 얼마나 넓게 올인하는지 보고, 실제로 나왔던 패로 만든 이득표에서 내 패의 이득을 읽어요. 지금 답과 ${s.MULTI_FIT}bb 넘게 다를 때만 바꾸고, 더 받는 것은 그 사람들이 올인을 10% 줄여도 이득일 때만이에요`);
  if (s.HU_BB_M != null) T.push(`둘만 남은 방에서 내가 빅일 때, 상대의 스몰 올인을 받으면 ${s.HU_BB_M}bb 넘게 손해로 계산되는 패는 접어요. 나머지는 내시 표대로 쳐요`);
  if (s.HANDS_OPEN) { const h = k => s.HANDS_OPEN.filter(x => x[0] === k).map(x => x.slice(1)).join('·'), a = h('+'), b = h('-'); T.push(`버튼·컷오프에서 먼저 올인할 때 ${[a && `${a}는 늘 올인하고`, b && `${b}는 늘 접고`].filter(Boolean).join(' ')} 나머지 패는 지금처럼 쳐요`); }
  return T.join('. ');
}
/** 조건을 말로 */
export function whenText(w, spot) {
  if (!w || !Object.keys(w).length) return '모든 상대에게'; const T = [], recv = spot === 'steal' || spot === 'bb' || spot === 'hu' || spot === 'multi';
  if (w.lv) T.push(`${w.lv.join('·')}방`); if (w.n) T.push(`${w.n.join('·')}명 방`); if (w.f) T.push(recv ? `올인을 ${band(w.f)} 하는 상대` : `콜을 ${band(w.f)} 하는 상대`); if (w.fx !== undefined) T.push(`기록이 ${w.fx + 1}번 아래인 상대`); if (w.fn !== undefined) T.push(`기록이 ${w.fn}번 넘는 상대`); if (w.room) T.push(`방 사람들 올인이 평균 ${band(w.room)}일 때`);
  return T.join(' · ');
}
/** 졌거나 사람이 그만둔 전략 — 조건만 바꿔 다시 뽑혀도 한 달은 안 씀 */
export const dropped = (S, spot, set, now) => S.log.some(l => l.spot === spot && (l.how === 'lose' || l.how === 'user') && now - l.end < RULE.rest && JSON.stringify(l.set || optOf(spot, l.opt, S)?.[2]) === JSON.stringify(set));
/** 조건 없이 찾은 것은 3·4명 방(= 둘뿐인 방을 뺀 전부)으로 적음 — 조건이 없으면 채택할 때 다른 자리에도 번짐
 *  찾아낸 것을 후보에 더함 → 새로 더한 것들. 같은 것은 한 번만, 자리마다 기다리는 것은 LIVE.made 개까지 */
export function take(S, found, now, check) {
  const key = m => JSON.stringify([m.spot, m.set, m.when || {}]), had = new Set(S.made.map(key)), out = [];
  S.made = S.made.filter(m => reach(m.when) || S.rules.some(r => r.id === m.id) || S.runs.some(r => r.opt === m.id));
  for (const c of check || []) { const m = S.made.find(x => x.id === c.id); if (m) Object.assign(m, { est: c.est, ch: c.ch, who: c.who, first: c.first, second: c.second, z: c.z }); }   // 새 판으로 다시 채점한 값
  const worse = m => m.z != null && m.ch >= 40 && (m.est <= 0 || m.z < 1);
  for (const r of [...S.rules]) { const m = S.made.find(x => x.id === r.id); if (!m || !worse(m)) continue; S.rules = S.rules.filter(x => x !== r); const l = S.log.findLast(x => x.rule === r.id); if (l) l.retired = now; S.log = [...S.log, { id: `${l?.id || r.id}-x`, spot: r.spot, opt: r.id, at: l?.end || now, end: now, how: 'stale', n: m.ch, m: m.est }].slice(-100); }
  for (const r of [...S.runs]) { const m = S.made.find(x => x.id === r.opt); if (m && worse(m)) end(S, r, 'stale', { n: m.ch, m: m.est }, now); }
  S.made = S.made.filter(m => !worse(m) || S.log.some(l => l.opt === m.id));
  for (const f0 of found || []) { const f = { ...f0, when: f0.when && Object.keys(f0.when).length ? f0.when : { n: f0.spot === 'hu' ? [2] : [3, 4] } }; if (!reach(f.when) || !OPTS[f.spot] || !f.set || had.has(key(f)) || dropped(S, f.spot, f.set, now)) continue; const tested = id => S.log.some(l => l.opt === id) || S.runs.some(r => r.opt === id), wait = S.made.filter(m => m.spot === f.spot && reach(m.when) && !tested(m.id)); if (wait.length >= LIVE.made) continue;
    const m = { id: `m${++S.mseq}`, spot: f.spot, name: f.name, set: f.set, when: f.when, at: now, est: f.est, ch: f.ch, who: f.who, per: f.per, first: f.first, second: f.second, z: f.z }; S.made.push(m); had.add(key(m)); out.push(m); }
  S.made = S.made.filter(m => now - m.at < 90 * 864e5 || S.rules.some(r => r.id === m.id) || S.runs.some(r => r.opt === m.id)).slice(-60); return out;
}
export const fresh = () => ({ on: false, cur: {}, runs: [], log: [], seq: 0, mseq: 0, made: [], rules: [], foundAt: 0, hold: '', health: [], res: {} });
export const load = o => ({ ...fresh(), ...(o || {}) });
export const curOf = (S, spot) => S.cur[spot] || OPTS[spot][0][0];
/** 게임 컴퓨터 parts/ab.mjs 의 armOf 와 같은 식 */
export function armOf(id, name) { let h = 2166136261; for (const c of `${id}|${name}`) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; return h & 1 ? 'B' : 'A'; }

/** 판에서 그 시험의 상대 닉네임 */
export function rival(h, spot) { const at = p => h.o?.find(x => x[1] === p)?.[0]; return spot === 'hu' ? h.o?.[0]?.[0] : spot === 'steal' || spot === 'multi' ? at(h.dec?.sh?.[0]) : spot === 'bb' ? at('SB') : at('BB'); }
const FOLD = { SB: -0.5, BB: -1 }, gain = h => h.net - (h.lu?.[1] || 0) - (FOLD[h.dec.pos] || 0);
/** 잭팟 몫(bb) — 내 두 장을 다 써서 스트레이트 플러시가 될 확률 × 방 금액. 올인이 붙어 보드가 끝까지 깔린 판에만 있음
 *  새 전략을 고를 때 쓴 지난 판 계산에는 이 몫이 들어 있어, 실제 판 점수에도 같은 값을 더함(판 손익에는 상금이 안 들어감)
 *  금액과 확률은 게임 컴퓨터 parts/ev.mjs 의 JACKPOT_BB·sfProb 와 같아야 함 — next/시험/ab.mjs 가 견줌 */
export const JACKPOT = { 피쉬: 900, 초보: 370, 중수: 300, 프로: 250 };
export function sfProb(a, b) {
  const need = []; for (let hi = 3; hi < 13; hi++) { const w = [0, 1, 2, 3, 4].map(k => (hi - k + 13) % 13); if (a !== b && w.includes(a) && w.includes(b)) need.push(w.filter(r => r !== a && r !== b)); }
  let c = 0; for (let m = 1; m < 1 << need.length; m++) { const on = need.filter((_, i) => m >> i & 1); c += (on.length % 2 ? 1 : -1) * ({ 3: 1081, 4: 46, 5: 1 }[new Set(on.flat()).size] || 0); }
  return c / 2118760;
}
export function jackpotOf(h) {
  const [x = '', y = ''] = String(h.me?.[1] || '').split(' '), J = JACKPOT[String(h.lv || '').replace(/\d+$/, '')];
  if (!J || x.length !== 2 || y.length !== 2 || x[1] !== y[1] || h.me[2] !== '올인' || !(h.lu || h.o?.some(p => p[2] === '올인'))) return 0;
  return sfProb('23456789TJQKA'.indexOf(x[0]), '23456789TJQKA'.indexOf(y[0])) * J;
}
/** 한 시험의 채점용 판 [{ ms, who, v }] — v 는 새 전략이 지금 전략보다 번 만큼(bb). jp: 잭팟을 노리는 중이면 true */
export function points(rows, run, jp = false) {
  const out = [];
  for (const h of rows) { const d = h.dec, a = d?.ab; if (!a || a[0] !== run.id || a[2] === a[3] || h.net == null || Math.abs(h.net) > 60) continue;
    if (d.action !== '올인' || h.me?.[2] !== '올인') continue;
    const v = gain(h) + (jp ? jackpotOf(h) : 0); out.push({ ms: h.ms, who: rival(h, run.spot) || '?', v: a[1] === 'B' ? v : -v }); }
  return out.sort((a, b) => a.ms - b.ms);
}
/** 지금 시험마다 실제로 친 판 — n 시험에 들어간 판, a·b 지금/새 전략으로 친 판, diff 두 답이 달랐던 판, last 그중 최근 것 */
export function tally(rows, runs, jp = false, keep = 5) {
  const T = Object.fromEntries(runs.map(r => [r.id, { n: 0, a: 0, b: 0, diff: 0, last: [] }])), sp = Object.fromEntries(runs.map(r => [r.id, r.spot]));
  for (const h of rows) { const a = h.dec?.ab, t = a && T[a[0]]; if (!t) continue; t.n++; t[a[1] === 'B' ? 'b' : 'a']++; if (a[2] === a[3]) continue; t.diff++;
    t.last.push({ ms: h.ms, table: String(h.t || '').replace(/^AoF\s+/, ''), cards: h.me?.[1] || '', pos: h.dec.pos, who: rival(h, sp[a[0]]) || '', a: a[2], b: a[3], arm: a[1], did: h.me?.[2] || '', net: h.net ?? null, luck: h.lu?.[1] ?? null, jp: jp ? +jackpotOf(h).toFixed(2) : 0 }); }
  for (const k in T) T[k].last = T[k].last.sort((x, y) => y.ms - x.ms).slice(0, keep); return T;
}
const mean = P => P.length ? P.reduce((s, p) => s + p.v, 0) / P.length : 0;
export function stat(P) {
  const n = P.length, m = mean(P), G = {}; for (const p of P) G[p.who] = (G[p.who] || 0) + p.v - m; const who = Object.keys(G).length;
  const se = who > 1 ? Math.sqrt(Object.values(G).reduce((s, x) => s + x * x, 0) * who / (who - 1)) / n : Infinity, mid = n >> 1;
  return { n, who, m, se, a: mean(P.slice(0, mid)), b: mean(P.slice(mid)) };
}
/** → 'win' 채택 · 'lose' 중단 · 'same' 차이 없음 · 'rare' 답이 거의 안 갈림 · null 계속. m: 지난 판에서 찾아낸 전략이면 그 성적, used: 시험에 들어간 판 */
export function verdict(s, run, now, m, used = 0) {
  if (s.n >= RULE.n && s.who >= RULE.who && s.m - RULE.z * s.se > 0 && s.a > 0 && s.b > 0) return 'win';
  if (s.n >= RULE.badN && s.who >= RULE.badWho && s.m + RULE.badZ * s.se < 0) return 'lose';
  if (s.n >= RULE.stopN && s.who > 5 && s.m + RULE.stopZ * s.se < 0) return 'lose';
  const q = belief(m, s) ? PAST : RULE; if (used >= q.rareN && s.n < used * q.rare) return 'rare';
  if (s.n >= PAST.n && s.who >= PAST.who && s.m + PAST.bad * s.se > 0) { const b = belief(m, s); if (b && b.m > PAST.pz * b.sd) return 'win'; }
  return s.n >= RULE.max || now - run.at > RULE.days * 864e5 ? 'same' : null;
}
/** 다음에 견줄 전략 — 최근 30일에 같은 상대로 겨뤄 본 것은 쉼 */
/** 사용자가 하지 말라고 한 방향 — 고정 목록이든 찾아낸 것이든 시험으로 안 뽑음. sb: "스몰 넓히기 하지말자"(2027-01-01) → 스몰은 좁히는 것만 */
export const ALLOW = { sb: set => set?.START_SB > 0 };
const allowed = (spot, set) => !ALLOW[spot] || ALLOW[spot](set);
export function nextOpt(S, spot, cfg, now) {
  const c = curOf(S, spot);
  const moved = o => { if (!o[3]) return true; const p = o[3](cfg), was = step('sb', 0)(cfg); return JSON.stringify(p) !== JSON.stringify(was); };   // 이미 끝 단계면 더 옮길 수 없음
  const rested = id => !S.log.some(l => l.spot === spot && l.opt === id && now - l.end < RULE.rest), m = S.made.filter(m => m.spot === spot && now - m.at < LIVE.days * 864e5 && rested(m.id) && reach(m.when) && allowed(spot, m.set) && !dropped(S, spot, m.set, now) && !S.rules.some(r => r.id === m.id)).sort((a, b) => b.est * b.ch - a.est * a.ch)[0]; if (m) return optOf(spot, m.id, S);
  const poor = o => { const b = S.best?.[spot]?.find(x => JSON.stringify(x[0]) === JSON.stringify(o[2])); return !!b && (b[2] < 1 || b[1] < 20); };   // 지난 판에서 이미 나아 보이지 않거나 답이 거의 안 갈린 것은 건너뜀
  return OPTS[spot].find(o => o[0] !== c && allowed(spot, o[2]) && moved(o) && !poor(o) && !S.log.some(l => l.spot === spot && l.opt === o[0] && l.cur === c && now - l.end < RULE.rest)) || null;
}
/** 채택한 값 — 처음 값이면 아무것도 안 보냄. 설정으로 옮긴 것(to)은 여기 없음 */
export const baseOf = S => Object.assign({}, ...Object.entries(S.cur).filter(([k, id]) => OPTS[k] && id !== OPTS[k][0][0]).map(([k, id]) => optOf(k, id, S)?.[2]));
/** 게임 컴퓨터에 보낼 ab. 시험도 채택도 없으면 null */
export function abOf(S) { const on = S.on && !S.hold, base = baseOf(S), rules = S.rules.map(({ spot, when, set }) => ({ spot, when, set })), exps = on ? S.runs.map(r => { const o = optOf(r.spot, r.opt, S); return o && { id: r.id, spot: r.spot, set: o[2], ...(o[4] ? { when: o[4] } : {}) }; }).filter(Boolean) : []; const calc = [base, ...rules.map(r => r.set), ...exps.map(e => e.set)].some(s => s?.CALC_UP != null || s?.CALC_ALL != null), adapt = (S.adapt || []).slice(0, 60); return exps.length || rules.length || Object.keys(base).length ? { on, base, ...(rules.length ? { rules } : {}), exps, ...(calc && adapt.length ? { adapt } : {}) } : null; }

/** 한 차례 — S 를 고치고 보낼 설정 조각을 돌려줌(없으면 null). send 가 성공해야 S 를 저장함 */
export function turn(S, cfg, rows, now) {
  const patch = {}; S.res = {}; S.jp = cfg.jackpot === true;   // 이번 채점에 잭팟 몫을 더했는지 — 화면은 이 값을 따름(게임 컴퓨터가 꺼져 설정을 못 읽어도 보이는 점수와 설명이 맞게)
  for (const r of [...S.runs]) {
    if (/sb|bb/.test(r.spot) && r.key !== JSON.stringify(cfg.lv5Start || {})) { end(S, r, 'moved', null, now); continue; }   // 사람이 기준을 바꾸면 처음부터
    if (!reach(optOf(r.spot, r.opt, S)?.[4])) { end(S, r, 'moved', null, now); continue; }
    const s = stat(points(rows, r, S.jp)), m = S.made.find(x => x.id === r.opt), used = rows.reduce((a, h) => a + (h.dec?.ab?.[0] === r.id ? 1 : 0), 0), v = verdict(s, r, now, m, used); S.res[r.id] = { n: s.n, who: s.who, m: +s.m.toFixed(3), se: Number.isFinite(s.se) ? +s.se.toFixed(3) : null };
    if (S.on && !v && r.opt[0] !== 'm' && s.n < RULE.stopN && nextOpt(S, r.spot, cfg, now)?.[0][0] === 'm') { end(S, r, 'moved', null, now); continue; }   // 지난 판에서 나아 보인 것을 먼저 시험
    if (!v || !S.on) continue; const o = optOf(r.spot, r.opt, S), l = end(S, r, v, S.res[r.id], now);
    if (v === 'win') { if (o[4]) { S.rules = [...S.rules, { id: o[0], spot: r.spot, when: o[4], set: o[2] }].slice(-30); l.rule = o[0]; } else if (o[3]) { const to = o[3](cfg), k = Object.keys(to)[0]; l.back = { [k]: cfg[k] ?? {} }; l.to = to; Object.assign(patch, to); cfg = { ...cfg, ...to }; } else { l.was = S.cur[r.spot] || null; S.cur[r.spot] = r.opt; } }
  }
  if (S.on) for (const spot of Object.keys(OPTS)) { if (S.runs.some(r => r.spot === spot)) continue; const o = nextOpt(S, spot, cfg, now); if (o) S.runs.push({ id: `${spot}-${++S.seq}`, spot, opt: o[0], cur: curOf(S, spot), at: now, key: JSON.stringify(cfg.lv5Start || {}) }); }
  const ab = abOf(S); if (JSON.stringify(ab) !== JSON.stringify(cfg.ab ?? null)) patch.ab = ab;
  return Object.keys(patch).length ? patch : null;
}
function end(S, r, how, res, now) { const l = { id: r.id, spot: r.spot, opt: r.opt, cur: r.cur, at: r.at, end: now, how, ...(how === 'lose' || how === 'user' ? { set: optOf(r.spot, r.opt, S)?.[2] } : {}), ...(res || {}) }; if (how !== 'moved') S.log = [...S.log, l].slice(-100); S.runs = S.runs.filter(x => x !== r); return l; }
/** 사람이 시험을 그만두게 함 → 멈췄으면 true. 다음 시험은 turn 이 고름 */
export function stop(S, id, now) { const r = S.runs.find(x => x.id === id); if (!r) return false; end(S, r, 'user', S.res[id], now); return true; }
/** 시험을 뒤로 미룸 → 미뤘으면 true. 버린 것이 아니라 다시 순서를 기다림. 같은 자리에 더 큰 것이 기다릴 때만 */
export function later(S, id, cfg, now) { const r = S.runs.find(x => x.id === id); if (!r) return false; const o = nextOpt(S, r.spot, cfg, now); if (!o || o[0] === r.opt) return false; end(S, r, 'moved', null, now); return true; }
/** 채택 되돌리기 → 보낼 조각(그 뒤 또 바뀌었으면 null) */
export function undo(S, id, cfg, now) {
  const l = S.log.find(x => x.id === id && x.how === 'win' && !x.undone); if (!l) return null; const patch = {};
  if (l.rule) { if (!S.rules.some(r => r.id === l.rule)) return null; S.rules = S.rules.filter(r => r.id !== l.rule); } else if (l.back) { const k = Object.keys(l.back)[0]; if (JSON.stringify(cfg[k]) !== JSON.stringify(l.to[k])) return null; Object.assign(patch, l.back); } else { if (S.cur[l.spot] !== l.opt) return null; if (l.was) S.cur[l.spot] = l.was; else delete S.cur[l.spot]; }
  l.undone = now; l.end = now; S.runs = S.runs.filter(r => r.spot !== l.spot); return { ...patch, ab: abOf(S) };
}

const pc = x => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`, b2 = v => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}bb`;
/** 스스로 점검 — rows: 최근 3일 판, ab: 게임 컴퓨터가 실제로 읽은 시험. ok: true 정상 · false 이상 · null 아직 모름. stop 이면 이상일 때 시험을 쉼 */
export function health({ now, rows, playing, judge, collected, S }) {
  const day = rows.filter(h => now - h.ms < 864e5), D = day.filter(h => h.dec), out = [], add = (k, name, ok, text, stop) => out.push({ k, name, ok, text, ...(stop ? { stop } : {}) });
  add('judge', '판단 서버', !playing ? null : !!judge && now - judge.at < 120000, !playing ? '자동 운영이 쉬는 중이에요' : judge && now - judge.at < 120000 ? '켜져 있어요' : '방에 앉아 있는데 판단 서버의 소식이 없어요');
  add('book', '판 모으기', !playing ? null : now - (collected || 0) < 30 * 60000, !playing ? '자동 운영이 쉬는 중이에요' : `${Math.max(0, Math.round((now - (collected || 0)) / 60000))}분 전에 모았어요`);
  const few = D.length < 100, r = D.length / Math.max(1, day.length);
  add('dec', '판단 기록', day.length < 100 ? null : r >= 0.75, day.length < 100 ? '하루 안에 친 판이 적어요' : `하루 ${day.length.toLocaleString('ko-KR')}판 중 ${pc(r)}에 남았어요`, 1);
  const sk = D.filter(h => h.dec.sk).length; add('skip', '빠진 규칙', few ? null : sk === 0, few ? '하루 안에 친 판이 적어요' : sk ? `${sk}판에서 규칙 일부가 오류로 빠졌어요` : '모든 규칙이 돌았어요', 1);
  const Q = D.filter(h => h.me?.[2] === '올인' || h.me?.[2] === '폴드'), miss = Q.filter(h => h.me[2] !== h.dec.action).length;
  add('press', '답대로 누르기', Q.length < 100 ? null : miss / Q.length < 0.03, Q.length < 100 ? '하루 안에 친 판이 적어요' : miss ? `${Q.length.toLocaleString('ko-KR')}판 중 ${miss}판이 답과 달랐어요` : '모두 답대로 눌렀어요', 1);
  const E = rows.filter(h => h.dec?.d != null && h.dec.action === '올인' && h.me?.[2] === '올인' && Math.abs(h.net) <= 60).map(h => ({ who: rival(h, h.dec.sh?.length ? 'steal' : 'sb') || '?', v: gain(h) - h.dec.d, g: gain(h), d: h.dec.d })), s = stat(E), av = k => E.reduce((a, x) => a + x[k], 0) / E.length;
  add('model', '예측과 실제', E.length < 300 ? null : Math.abs(s.m) < Math.max(0.15, 3 * s.se), E.length < 300 ? '사흘 안에 올인한 판이 적어요' : `올인 ${E.length.toLocaleString('ko-KR')}판, 예측 ${b2(av('d'))} · 실제 ${b2(av('g'))}`, 1);
  if (S.runs.length && S.on) { const T = D.filter(h => h.dec.ab), wrong = T.filter(h => { const x = S.runs.find(r => r.id === h.dec.ab[0]), w = x && rival(h, x.spot); return x && w && armOf(x.id, w) !== h.dec.ab[1]; }).length, since = Math.min(...S.runs.map(r => r.at)), late = D.filter(h => h.ms > since + 6e5 && h.n > 2 && h.dec.pos === 'SB').length;
    const none = !T.length && late > 100; add('arm', '시험 나누기', !T.length && !none ? null : !none && wrong === 0, none ? '시험을 켰는데 기록에 시험이 없어요' : !T.length ? '아직 시험한 판이 없어요' : wrong ? `${wrong}판에서 상대가 다른 편으로 들어갔어요` : `${T.length.toLocaleString('ko-KR')}판이 정한 대로 나뉘었어요`, 1); }
  return out;
}
/** 점검에 걸리면 시험만 쉼. 채택한 값은 그대로 둠 */
export const holdOf = H => H.filter(x => x.stop && x.ok === false).map(x => x.name).join(', ');
export const view = S => ({ on: S.on, hold: S.hold, jp: S.jp === true, health: S.health, rule: RULE, past: PAST,
  spots: Object.keys(OPTS).map(k => { const r = S.runs.find(x => x.spot === k), nm = id => { const o = optOf(k, id, S); return o ? `${o[4] ? `${whenText(o[4], k)} — ` : ''}${o[1]}` : id; }, own = S.rules.filter(x => x.spot === k).map(x => nm(x.id)); return { spot: k, name: SPOTS[k], use: [{ name: optOf(k, curOf(S, k), S)?.[1], desc: descOf(optOf(k, curOf(S, k), S)) }, ...S.rules.filter(x => x.spot === k).map(x => { const o = optOf(k, x.id, S); return { name: o?.[1] || x.id, when: whenText(x.when, k), desc: descOf(o || [x.id, '', x.set]) }; })], cur: [nm(curOf(S, k)), ...own].join(' / '), wait: S.made.filter(m => m.spot === k && reach(m.when) && !S.log.some(l => l.opt === m.id) && r?.opt !== m.id && !S.rules.some(x => x.id === m.id)).map(m => ({ name: nm(m.id), at: m.at, est: m.est, ch: m.ch })), run: r ? { id: r.id, to: nm(r.opt), name: optOf(k, r.opt, S)?.[1] || r.opt, when: whenText(optOf(k, r.opt, S)?.[4], k), desc: descOf(optOf(k, r.opt, S)), at: r.at, need: S.made.find(m => m.id === r.opt)?.z >= PAST.z ? PAST.n : RULE.n, past: (m => m && { est: m.est, ch: m.ch })(S.made.find(m => m.id === r.opt)), ...(S.res[r.id] || { n: 0, who: 0 }) } : null }; }),
  log: S.log.slice(-20).reverse().map(l => ({ ...l, name: SPOTS[l.spot], to: (o => o ? `${o[4] ? `${whenText(o[4], l.spot)} — ` : ''}${o[1]}` : l.opt)(optOf(l.spot, l.opt, S)) })) });
/** 알림에 낼 소식 — 새로 만든 전략과 끝난 시험만, 새것부터 */
export function news(S, now) {
  const L = [], nm = (spot, id) => { const o = optOf(spot, id, S); return o ? `${whenText(o[4], spot)} ${o[1]}` : id; };
  for (const m of S.made) L.push({ id: `made-${m.id}`, at: m.at, title: `새 전략을 만들었어요 — ${SPOTS[m.spot]}`, meta: [nm(m.spot, m.id), `지난 판에서 답이 갈린 ${m.ch}판, 판마다 ${b2(m.est)} 나음. 실제 판으로 시험해요`], tags: ['새 전략'] });
  for (const l of S.log) L.push({ id: `end-${l.id}`, at: l.end, title: { win: '새 전략으로 바꿨어요', lose: '시험한 전략을 버렸어요', same: '시험이 끝났어요. 차이가 없었어요', rare: '시험을 그만뒀어요. 답이 거의 안 갈렸어요', stale: '전략을 뺐어요. 새 판에서는 낫지 않았어요', user: '시험을 그만뒀어요' }[l.how] + ` — ${SPOTS[l.spot]}`, meta: [nm(l.spot, l.opt), `${l.how === 'stale' ? '지난 판' : '실제'} ${l.n ?? 0}판${l.m != null ? `, 판마다 ${b2(l.m)}` : ''}`], tags: [{ win: '채택', lose: '중단', same: '그대로', rare: '중단', stale: '뺌', user: '중단' }[l.how]] });
  // 한 번에 나온 소식은 하나로 — 알림도 한 번만. id 는 묶음의 첫 소식 것이라 이미 알린 소식은 다시 안 울림
  const G = new Map(); for (const x of L) { const k = `${x.id.split('-')[0]}|${x.at}`; G.set(k, [...(G.get(k) || []), x]); }
  const one = g => g.length < 2 ? g[0] : { ...g[0], title: g[0].id.startsWith('made') ? `새 전략 ${g.length}개를 만들었어요` : `전략 시험 ${g.length}개가 끝났어요`, meta: g.map(x => `${x.title.split(' — ')[1]}: ${x.meta[0]}${x.id.startsWith('end') ? ` (${x.tags[0]})` : ''}`), tags: [...new Set(g.flatMap(x => x.tags))] };
  return [...G.values()].map(one).filter(x => now - x.at < 14 * 864e5).sort((a, b) => b.at - a.at).slice(0, 20).map(x => ({ ...x, at: new Date(x.at).toISOString() }));
}
/** 히스토리에 이어 붙일 전략 구간 — 채택한 것만 */
export const adopted = S => S.log.filter(l => l.how === 'win' && !l.undone).map(l => { const o = optOf(l.spot, l.opt, S); return { at: l.end, name: `${SPOTS[l.spot]} 바꿈`, what: o ? `${o[4] ? `${whenText(o[4], l.spot)} — ` : ''}${o[1]}` : l.opt }; });
