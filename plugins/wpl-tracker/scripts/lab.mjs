// 전략 시험과 스스로 점검 — 계산만 함. 읽기·쓰기·명령은 wpl.mjs 의 auto-tick(10분마다)이 함
//   자리마다 시험 하나. 닉네임으로 상대를 반씩 나눠 절반은 지금 전략(A), 절반은 새 전략(B)으로 침. 게임 컴퓨터가 두 전략의 답을 모두 기록함
//   두 답이 갈린 판에서 올인을 택한 편의 실제 결과(운 뺀 값 − 접었을 때 값)로 견줌. 같은 상대의 판은 묶어서 오차를 잼
export const RULE = { n: 200, who: 25, z: 2.8, stopN: 60, stopZ: 2.5, max: 1000, days: 45, rest: 30 * 864e5 };
export const SPOTS = { steal: '버튼·컷오프 올인 받기', sb: '스몰에서 먼저 올인', bb: '스몰 올인에 빅에서 콜', open: '버튼·컷오프에서 먼저 올인', hu: '둘뿐인 방' };
const steal = (LOOSE_K, LOOSE_D, LOOSE_N, LOOSE_SAFE) => ({ LOOSE_K, LOOSE_D, LOOSE_N, LOOSE_SAFE }), step = (pos, mv) => cfg => ({ lv5Start: Object.fromEntries(Object.entries({ 초보: 4, 중수: 3, 프로: 3 }).map(([l, d]) => { const v = cfg.lv5Start?.[l] || {}, x = { sb: v.sb ?? d, bb: v.bb ?? d }; x[pos] = Math.min(5, Math.max(2, x[pos] + mv)); return [l, x]; })) });
/** 자리마다 견줄 전략. 첫 줄이 처음 값. to: 채택하면 바꿀 설정(없으면 set 을 그대로 기본에 더함) — 이런 것은 채택해도 지금 값 기준으로 다시 시험할 수 있음 */
export const OPTS = {
  steal: [['s0', '올인이 잦은 상대만 조금 넓게 받기', steal(1.4, 0.2, 30, true)], ['s2', '더 많은 상대를 넓게 받기', steal(1, 0.1, 10, true)], ['s4', '이득이 작아도 넓게 받기', steal(1, 0.05, 10, false)], ['s-', '덜 넓게 받기', steal(1.6, 0.25, 30, true)]],
  sb: [['p0', '단계 표대로', { OPT_S: false }], ['p1', '이득표를 함께 쓰기', { OPT_S: true }], ['p-', '시작 단계 한 칸 넓게', { START_SB: -1 }, step('sb', -1)], ['p+', '시작 단계 한 칸 좁게', { START_SB: 1 }, step('sb', 1)]],
  bb: [['b0', '이득 0.1bb부터 받기', { OPT_B_M: 0.1 }], ['b-', '이득 0.05bb부터 받기', { OPT_B_M: 0.05 }], ['b+', '이득 0.2bb부터 받기', { OPT_B_M: 0.2 }], ['c+', '시작 단계 한 칸 넓게', { START_BB: 1 }, step('bb', 1)], ['c-', '시작 단계 한 칸 좁게', { START_BB: -1 }, step('bb', -1)]],
  open: [['f0', '이득 0.35bb부터 넓히기', { FLEX1: 0.35 }], ['f-', '이득 0.25bb부터 넓히기', { FLEX1: 0.25 }], ['f+', '이득 0.5bb부터 넓히기', { FLEX1: 0.5 }]],
  hu: [['h1', '내시로 치기', { HU_NASH: true }, () => ({ nash2: true })], ['h0', '상대에 맞춰 치기', { HU_NASH: false }, () => ({ nash2: false })]],
};
export const optOf = (spot, id) => OPTS[spot]?.find(o => o[0] === id);
export const fresh = () => ({ on: false, cur: {}, runs: [], log: [], seq: 0, hold: '', health: [], res: {} });
export const load = o => ({ ...fresh(), ...(o || {}) });
export const curOf = (S, spot, cfg = {}) => spot === 'hu' ? (cfg.nash2 === false ? 'h0' : 'h1') : S.cur[spot] || OPTS[spot][0][0];
/** 게임 컴퓨터 parts/ab.mjs 의 armOf 와 같은 식 */
export function armOf(id, name) { let h = 2166136261; for (const c of `${id}|${name}`) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; return h & 1 ? 'B' : 'A'; }

/** 판에서 그 시험의 상대 닉네임 */
export function rival(h, spot) { const at = p => h.o?.find(x => x[1] === p)?.[0]; return spot === 'hu' ? h.o?.length === 1 ? h.o[0][0] : undefined : spot === 'steal' ? at(h.dec?.sh?.[0]) : spot === 'bb' ? at('SB') : at('BB'); }
const FOLD = { SB: -0.5, BB: -1 }, gain = h => h.net - (h.lu?.[1] || 0) - (FOLD[h.dec.pos] || 0);
/** 한 시험의 채점용 판 [{ ms, who, v }] — v 는 새 전략이 지금 전략보다 번 만큼(bb) */
export function points(rows, run) {
  const out = [];
  for (const h of rows) { const d = h.dec, a = d?.ab; if (!a || a[0] !== run.id || a[2] === a[3] || h.net == null || Math.abs(h.net) > 60) continue;
    if (d.action !== '올인' || h.me?.[2] !== '올인') continue;
    out.push({ ms: h.ms, who: rival(h, run.spot) || '?', v: a[1] === 'B' ? gain(h) : -gain(h) }); }
  return out.sort((a, b) => a.ms - b.ms);
}
const mean = P => P.length ? P.reduce((s, p) => s + p.v, 0) / P.length : 0;
export function stat(P) {
  const n = P.length, m = mean(P), G = {}; for (const p of P) G[p.who] = (G[p.who] || 0) + p.v - m; const who = Object.keys(G).length;
  const se = who > 1 ? Math.sqrt(Object.values(G).reduce((s, x) => s + x * x, 0) * who / (who - 1)) / n : Infinity, mid = n >> 1;
  return { n, who, m, se, a: mean(P.slice(0, mid)), b: mean(P.slice(mid)) };
}
/** → 'win' 채택 · 'lose' 중단 · 'same' 차이 없음 · null 계속 */
export function verdict(s, run, now) {
  if (s.n >= RULE.n && s.who >= RULE.who && s.m - RULE.z * s.se > 0 && s.a > 0 && s.b > 0) return 'win';
  if (s.n >= RULE.stopN && s.who > 5 && s.m + RULE.stopZ * s.se < 0) return 'lose';
  return s.n >= RULE.max || now - run.at > RULE.days * 864e5 ? 'same' : null;
}
/** 다음에 견줄 전략 — 최근 30일에 같은 상대로 겨뤄 본 것은 쉼 */
export function nextOpt(S, spot, cfg, now) {
  const c = curOf(S, spot, cfg); if (spot === 'open' && !cfg) return null;
  const moved = o => { if (!o[3] || spot === 'hu') return true; const p = o[3](cfg), was = step('sb', 0)(cfg); return JSON.stringify(p) !== JSON.stringify(was); };   // 이미 끝 단계면 더 옮길 수 없음
  return OPTS[spot].find(o => o[0] !== c && moved(o) && !S.log.some(l => l.spot === spot && l.opt === o[0] && l.cur === c && now - l.end < RULE.rest)) || null;
}
/** 채택한 값 — 처음 값이면 아무것도 안 보냄. 설정으로 옮긴 것(to)은 여기 없음 */
export const baseOf = S => Object.assign({}, ...Object.entries(S.cur).filter(([k, id]) => OPTS[k] && id !== OPTS[k][0][0]).map(([k, id]) => optOf(k, id)?.[2]));
/** 게임 컴퓨터에 보낼 ab. 시험도 채택도 없으면 null */
export function abOf(S) { const on = S.on && !S.hold, base = baseOf(S), exps = on ? S.runs.map(r => ({ id: r.id, spot: r.spot, set: optOf(r.spot, r.opt)[2] })) : []; return exps.length || Object.keys(base).length ? { on, base, exps } : null; }

/** 한 차례 — S 를 고치고 보낼 설정 조각을 돌려줌(없으면 null). send 가 성공해야 S 를 저장함 */
export function turn(S, cfg, rows, now) {
  const patch = {}; S.res = {};
  for (const r of [...S.runs]) {
    if (r.spot === 'hu' ? curOf(S, 'hu', cfg) !== r.cur : r.key !== JSON.stringify(cfg.lv5Start || {}) && /sb|bb/.test(r.spot)) { end(S, r, 'moved', null, now); continue; }   // 사람이 기준을 바꾸면 처음부터
    const s = stat(points(rows, r)), v = verdict(s, r, now); S.res[r.id] = { n: s.n, who: s.who, m: +s.m.toFixed(3), se: Number.isFinite(s.se) ? +s.se.toFixed(3) : null };
    if (!v || !S.on) continue; const o = optOf(r.spot, r.opt), l = end(S, r, v, S.res[r.id], now);
    if (v === 'win') { if (o[3]) { const to = o[3](cfg), k = Object.keys(to)[0]; l.back = { [k]: cfg[k] ?? (k === 'nash2' ? true : {}) }; l.to = to; Object.assign(patch, to); cfg = { ...cfg, ...to }; } else { l.was = S.cur[r.spot] || null; S.cur[r.spot] = r.opt; } }
  }
  if (S.on) for (const spot of Object.keys(OPTS)) { if (S.runs.some(r => r.spot === spot)) continue; const o = nextOpt(S, spot, cfg, now); if (o) S.runs.push({ id: `${spot}-${++S.seq}`, spot, opt: o[0], cur: curOf(S, spot, cfg), at: now, key: JSON.stringify(cfg.lv5Start || {}) }); }
  const ab = abOf(S); if (JSON.stringify(ab) !== JSON.stringify(cfg.ab ?? null)) patch.ab = ab;
  return Object.keys(patch).length ? patch : null;
}
function end(S, r, how, res, now) { const l = { id: r.id, spot: r.spot, opt: r.opt, cur: r.cur, at: r.at, end: now, how, ...(res || {}) }; if (how !== 'moved') S.log = [...S.log, l].slice(-100); S.runs = S.runs.filter(x => x !== r); return l; }
/** 채택 되돌리기 → 보낼 조각(그 뒤 또 바뀌었으면 null) */
export function undo(S, id, cfg, now) {
  const l = S.log.find(x => x.id === id && x.how === 'win' && !x.undone); if (!l) return null; const patch = {};
  if (l.back) { const k = Object.keys(l.back)[0]; if (JSON.stringify(cfg[k]) !== JSON.stringify(l.to[k])) return null; Object.assign(patch, l.back); } else { if (S.cur[l.spot] !== l.opt) return null; if (l.was) S.cur[l.spot] = l.was; else delete S.cur[l.spot]; }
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
  if (S.runs.length && S.on) { const T = D.filter(h => h.dec.ab), wrong = T.filter(h => { const x = S.runs.find(r => r.id === h.dec.ab[0]), w = x && rival(h, x.spot); return x && w && armOf(x.id, w) !== h.dec.ab[1]; }).length, since = Math.min(...S.runs.map(r => r.at)), late = D.filter(h => h.ms > since + 6e5 && h.n === 2).length;
    const none = !T.length && late > 100; add('arm', '시험 나누기', !T.length && !none ? null : !none && wrong === 0, none ? '시험을 켰는데 기록에 시험이 없어요' : !T.length ? '아직 시험한 판이 없어요' : wrong ? `${wrong}판에서 상대가 다른 편으로 들어갔어요` : `${T.length.toLocaleString('ko-KR')}판이 정한 대로 나뉘었어요`, 1); }
  return out;
}
/** 점검에 걸리면 시험만 쉼. 채택한 값은 그대로 둠 */
export const holdOf = H => H.filter(x => x.stop && x.ok === false).map(x => x.name).join(', ');
export const view = (S, cfg, now) => ({ on: S.on, hold: S.hold, health: S.health, rule: RULE,
  spots: Object.keys(OPTS).map(k => { const r = S.runs.find(x => x.spot === k), nm = id => optOf(k, id)?.[1] || id; return { spot: k, name: SPOTS[k], cur: nm(curOf(S, k, cfg || {})), run: r ? { id: r.id, to: nm(r.opt), at: r.at, ...(S.res[r.id] || { n: 0, who: 0 }) } : null }; }),
  log: S.log.slice(-20).reverse().map(l => ({ ...l, name: SPOTS[l.spot], to: optOf(l.spot, l.opt)?.[1] || l.opt })) });
