// AI 자동 조정 — 채널별 최대 방 · 입장 기준 · 1:1 피하기 명단을 근거가 있을 때만 한 칸씩 바꿈. 여기는 계산만 하고, 읽기·쓰기·명령은 wpl.mjs 가 함
//   직접(기본): 추천만 보여 줌 · 자동: 범위 안에서 바꾸고 이유를 남김. 되돌리면 같은 추천은 7일 쉼
//   사람이 직접 넣은 이름은 빼지 않음(own·ownA 에 있는 것만 뺌)
//   2026-12-26: 화면에 있는 나머지 설정도 — 채널 열고 닫기·줄이기, 무조건 피하기, 둘뿐인 방, 혼자 기다리는 방, 입장·퇴장 BI. 켜기·끄기와 운영 시간은 사람 몫
export const KINDS = { rooms: '채널별 최대 방', gate: '입장 기준', people: '1:1 피하기', avoid: '무조건 피하기', hu: '방에 둘뿐일 때', alone: '혼자 기다리는 방', bank: '입장·퇴장 BI' };
export const LIM = { room: [1, 8], gate: [0, 5], gate1: [-3, 2], every: { rooms: 36e5, gate: 864e5, avoid: 864e5, hu: 864e5, alone: 36e5, bank: 864e5 }, people: 5, quiet: 7 * 864e5, spare: 3, bin: 1500, hands: 100, bad: -2.5, ok: 0, ch: 3000, who: 1000, whoZ: 3.3, keep: 30 * 864e5, hu: [5, 30], alone: [1, 3], bi: [20, 100], ruin: 0.05, rung: 2 };
/** 보유가 늘면 올라갈 채널 차례와 바이인(칩) */
export const LADDER = [['초보', 1e7], ['중수1', 5e7], ['중수2', 1e8], ['프로', 2e8]];
const BUY = { 미니: 1e5, 피쉬: 2e6, ...Object.fromEntries(LADDER), 마스터: 1e9 };
/** 다 잃을 확률 5% 아래로 두는 데 필요한 BI (20~100). 판이 모자라 모르면 null */
export const needOf = st => st?.bi == null ? null : Math.min(LIM.bi[1], Math.max(LIM.bi[0], st.bi));
/** AI 가 방을 늘려도 되는지 — 자동 기준 금액을 알고, 보유가 그 이상일 때만. 사람이 고르는 값에는 안 씀 (2026-12-26 사용자 요청) */
export const roomy = (cfg, st, gold, ch) => { const n = needOf(st), b = (cfg.buyins || {})[ch] || BUY[ch]; return n != null && gold != null && b > 0 && gold >= b * Math.max(n, cfg.bi || 0); };
/** 게임 컴퓨터의 설정 미리보기가 쓸 자동 기준과 14일 성적 */
export const bankOf = (st, now) => ({ at: now, need: needOf(st), ch: Object.fromEntries(Object.entries(st?.ch || {}).map(([k, x]) => [k, { n: x.n, per: x.per, ci: x.ci, sd2: x.sd2 }])) });
const won = v => v >= 1e8 ? `${(v / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}억` : `${Math.round(v / 1e4).toLocaleString('ko-KR')}만`;
/** 채널마다 여는 보유액 — 바이인 × (지금 입장 BI 와 필요한 BI 중 큰 것) */
export const ladder = (cfg, st, gold) => { const need = Math.max(cfg.bi || 0, needOf(st) || 0); return LADDER.map(([ch, buy], i) => { const x = st?.ch?.[ch]; return { ch, need, open: (cfg.perCh || {})[ch] > 0, at: buy * need, sit: buy * (cfg.bi || 0), down: buy * (cfg.exitBi || 0), ready: roomy(cfg, st, gold, ch), lost: x?.n >= LIM.ch && x.per + x.wide < 0, first: i === 0 }; }); };
export const fresh = () => ({ v: 1, mode: Object.fromEntries(Object.keys(KINDS).map(k => [k, false])), own: {}, ownA: {}, log: [], hist: [], recs: [], at: 0, note: {} });
export const load = o => { const f = fresh(); return o && o.v === 1 ? { ...f, ...o, mode: { ...f.mode, ...o.mode } } : f; };
const sg = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 10) / 10)}`;

/** 방 형편 표본 — [{ at, on, ch: { 채널: [앉은 방, 더 들어갈 수 있는 방] } }] 최근 2시간 */
export const sample = (S, x) => { S.hist = [...S.hist.filter(h => x.at - h.at < 72e5), x]; };

const hour = (S, now) => S.hist.filter(h => h.on && now - h.at <= 39e5), long = a => a.length >= 5 && a.at(-1).at - a[0].at >= 3e6;   // 50분 넘게 이어진 표본 5개부터
/** 앉을 방이 모자란 채로 한 시간 — 연 채널마다 자리가 남았고 더 들어갈 방도 없었음 */
const starved = (S, cfg, now) => { const a = hour(S, now), C = Object.entries(cfg.perCh || {}).filter(([, m]) => m > 0); return C.length > 0 && long(a) && a.every(h => C.every(([c, m]) => h.ch[c] && h.ch[c][0] < m && !h.ch[c][1])); };
const perTx = x => `${x.n.toLocaleString('ko-KR')}판에서 100판당 ${sg(x.per)}bb(±${x.ci})`;

export function recRooms(S, cfg, now, st, gold) {
  const out = [], H = hour(S, now), P = cfg.perCh || {}, open = Object.values(P).filter(v => v > 0).length;
  const go = (ch, from, to, why) => (to < from || roomy(cfg, st, gold, ch)) && out.push({ id: `rooms|${ch}|${to}`, kind: 'rooms', what: from && to ? `${ch} ${from}방 → ${to}방` : to ? `${ch} 열기 (${to}방)` : `${ch} 닫기`, why, patch: { perCh: { ...P, [ch]: to } }, undo: { ch, from, to } });
  for (const [ch, max] of Object.entries(P)) {
    const x = st?.ch?.[ch]; if (max > 0 && x?.n >= LIM.ch && x.per + x.wide < 0 && (max > 1 || open > 1)) { go(ch, max, max - 1, `최근 14일 ${perTx(x)}로 잃었어요`); continue; }
    if (!(max > 0) || max >= LIM.room[1]) continue;
    const a = H.filter(h => h.ch[ch]); if (!long(a)) continue;
    const least = Math.min(...a.map(h => h.ch[ch][1])); if (!a.every(h => h.ch[ch][0] >= max) || least < LIM.spare) continue;
    go(ch, max, max + 1, `한 시간 내내 ${max}방이 다 찼고, 기준을 넘는 방이 ${least}개 넘게 더 있었어요`);
  }
  const rungs = ladder(cfg, st, gold), top = rungs.findLastIndex(r => r.open), up = top >= 0 ? rungs[top + 1] : null;
  if (up?.ready && !up.lost && !out.some(r => r.undo.to < r.undo.from)) out.unshift({ id: `rooms|${up.ch}|${LIM.rung}`, kind: 'rooms', what: `${up.ch} 열기 (${LIM.rung}방)`, why: `보유가 ${won(gold)}로 늘어 ${up.ch} 여는 기준 ${won(up.at)}(${up.need}BI)을 넘었어요`, patch: { perCh: { ...P, [up.ch]: LIM.rung } }, undo: { ch: up.ch, from: P[up.ch] || 0, to: LIM.rung } });
  if (!out.length && starved(S, cfg, now)) { const c = Object.entries(st?.ch || {}).filter(([ch, x]) => !(P[ch] > 0) && x.n >= LIM.ch && x.per - x.wide > 0).sort((a, b) => b[1].worth - a[1].worth)[0];
    if (c) go(c[0], 0, 1, `지금 채널은 한 시간 내내 앉을 방이 모자랐고, 여기는 최근 14일 ${perTx(c[1])}로 벌었어요`); }
  return out.slice(0, 1);
}

/** 장부 줄(최근 14일) → 채널별·1:1·사람별 성적과 필요한 BI. wide = 여러 번 보는 만큼 넓게 잡은 99% 폭 */
export function stats(rows, cfg) {
  const z = () => [0, 0, 0], put = (x, v) => { x[0]++; x[1] += v; x[2] += v * v; }, ch = {}, two = z(), late = z(), nets = {}, who = {}, real = z(), run = {}, hm = cfg.huMin || 0, bbOf = {};
  const f = ([n, s, q]) => { if (!n) return { n: 0, per: 0, ci: 0, wide: 0 }; const m = s / n, se = Math.sqrt(Math.max(0, q / n - m * m) / n); return { n, per: +(m * 100).toFixed(1), ci: +(196 * se).toFixed(1), wide: +(258 * se).toFixed(1), z: se ? +(m / se).toFixed(2) : 0 }; };
  for (const h of rows) { if (h.net == null || Math.abs(h.net) > 60 || !(h.n >= 2) || !h.lv) continue; const v = h.net - (h.lu?.[1] || 0), on = (cfg.perCh || {})[h.lv] > 0;
    put(ch[h.lv] ||= z(), v); put(nets[h.lv] ||= z(), h.net); bbOf[h.lv] ||= h.bb || 0; if (on) put(real, h.net); if (on && h.n === 2) put(two, v);
    const k = `${h.a}|${h.t}`, o = h.o?.[0]?.[0] || Object.keys(h.vs || {})[0]; if (h.n !== 2) delete run[k]; else { const r = run[k]; if (!r || r.o !== o || h.ms - r.l > 240000) run[k] = { s: h.ms, l: h.ms, o }; else r.l = h.ms; const m = (h.ms - run[k].s) / 60000; if (hm && m >= hm - 5 && m < hm) put(late, v); }
    if (h.lu === undefined || Array.isArray(h.lu?.[0])) continue; for (const [n, x] of Object.entries(h.vs || {})) put(who[n] ||= z(), x - (h.lu?.[0] === n ? h.lu[1] || 0 : 0)); }
  const C = Object.fromEntries(Object.entries(ch).map(([k, x]) => { const y = f(x), [n, s, q] = nets[k]; return [k, { ...y, sd2: +(q / n - (s / n) ** 2).toFixed(2), worth: y.per * bbOf[k] }]; })), R = f(real), m = Math.max(0, ...Object.keys(C).filter(c => (cfg.perCh || {})[c] > 0).map(c => C[c].per)) / 100, sd2 = real[0] ? real[2] / real[0] - (real[1] / real[0]) ** 2 : 0;
  return { ch: C, two: f(two), late: f(late), who: Object.fromEntries(Object.entries(who).filter(([, x]) => x[0] >= LIM.who).map(([n, x]) => [n, f(x)])), bi: R.n >= LIM.ch ? m > 0 ? Math.ceil(sd2 * Math.log(1 / LIM.ruin) / (2 * m) / 10) : 999 : null };   // 10 = 바이인 bb
}
export function recMore(S, cfg, st, now) {
  const out = [], one = (kind, key, from, to, what, why) => out.push({ id: `${kind}|${key}|${to}`, kind, what, why, patch: { [key]: to }, undo: { key, from, to } }); if (!st) return out;
  const all = new Set(cfg.blacklist || []), w = Object.entries(st.who || {}).filter(([n, x]) => !all.has(n) && x.per < 0 && x.z <= -LIM.whoZ).sort((a, b) => a[1].z - b[1].z)[0];
  if (w) out.push({ id: `avoid|add|${w[0]}`, kind: 'avoid', name: w[0], add: true, what: `${w[0]} 넣기`, why: `여럿이 있는 방까지 합쳐 ${perTx(w[1])}로 잃었어요` });
  for (const [n, o] of Object.entries(S.ownA || {})) if (all.has(n) && now - o.at >= LIM.keep) out.push({ id: `avoid|del|${n}`, kind: 'avoid', name: n, add: false, what: `${n} 빼기`, why: '한 달이 지나 다시 겨뤄 볼 때예요' });
  const T = st.two, hj = cfg.huJoin !== false, hm = cfg.huMin || 0, L = st.late;
  if (hj && T?.n >= LIM.ch && T.per + T.wide < 0) one('hu', 'huJoin', true, false, '한 명 있는 방에 새로 안 들어가기', `둘이 친 판이 최근 14일 ${perTx(T)}로 잃었어요`);
  else if (!hj && T?.n >= LIM.ch && T.per - T.wide > 0) one('hu', 'huJoin', false, true, '한 명 있는 방에 들어가기', `둘이 친 판이 최근 14일 ${perTx(T)}로 벌었어요`);
  else if (hm && L?.n >= LIM.bin) { const to = L.per + L.ci < 0 ? Math.max(LIM.hu[0], hm - 5) : L.per - L.ci > 0 ? Math.min(LIM.hu[1], hm + 5) : hm; if (to < hm && L.per < 0 || to > hm && L.per > 0) one('hu', 'huMin', hm, to, `둘뿐인 방에서 나가기 ${hm}분 → ${to}분`, `나가기 직전 5분이 ${perTx(L)}였어요`); }
  const al = cfg.aloneMax || 0, a = hour(S, now), full = long(a) && a.every(h => Object.values(h.ch).some(([n], i) => n >= (cfg.perCh || {})[Object.keys(h.ch)[i]]));
  if (starved(S, cfg, now) && al < LIM.alone[1]) one('alone', 'aloneMax', al, al + 1, `${al}방 → ${al + 1}방`, '한 시간 내내 앉을 방이 모자랐어요. 빈 방에서 기다리는 데는 돈이 안 들어요');
  else if (full && al > LIM.alone[0]) one('alone', 'aloneMax', al, al - 1, `${al}방 → ${al - 1}방`, '한 시간 내내 방이 다 차서 기다리는 방이 덜 필요해요');
  if (st.bi != null && cfg.bi > 0) { const goal = Math.min(LIM.bi[1], Math.max(LIM.bi[0], st.bi)), to = goal > cfg.bi + 4 ? cfg.bi + 5 : goal < cfg.bi - 4 ? cfg.bi - 5 : cfg.bi, ex = Math.floor(to / 2);
    if (to !== cfg.bi) out.push({ id: `bank|bi|${to}`, kind: 'bank', what: `입장 ${cfg.bi} → ${to}BI · 퇴장 ${cfg.exitBi} → ${ex}BI`, why: st.bi >= 999 ? `지금 채널에서 버는 것이 확인되지 않아 여유를 늘려요` : `지금 버는 속도와 출렁임이면 다 잃을 확률을 5% 아래로 두는 데 ${st.bi}BI가 필요해요`, patch: { bi: to, exitBi: ex }, undo: { keys: { bi: [cfg.bi, to], exitBi: [cfg.exitBi, ex] } } }); }
  return out;
}

// 올리기는 10번 중 9번 맞을 만큼만 확실해도(90%), 내리기는 95% 확실할 때 — 0부터 실험하고 안 벌리면 빨리 올리기 (2026-12-26 사용자 요청)
const losing = b => b?.n >= LIM.bin && b.per + b.ci * 1.28 / 1.96 < 0;
/** bins: { g4: { 아래: {n,per,ci}, 위: … }, g2: … } — 지금 기준 바로 아래 한 칸과 바로 위 한 칸에서의 실제 성적(운 뺀 100판당) */
export function recGate(S, cfg, bins) {
  const out = [];
  for (const [k, key, name, lim] of [['g4', 'minMix', '3·4명 방', LIM.gate], ['g2', 'minMix1', '1:1 방', LIM.gate1]]) {
    const v = cfg[key], b = bins?.[k]; if (v == null || !b) continue;
    const up = b.above, dn = b.below, go = (to, why) => out.push({ id: `gate|${key}|${to}`, kind: 'gate', what: `${name} ${sg(v)} → ${sg(to)}`, why, patch: { [key]: to }, undo: { key, from: v, to } });
    if (losing(up) && v + 1 <= lim[1]) go(v + 1, `종합 ${sg(v)}~${sg(v + 1)}인 방에서 ${up.n.toLocaleString('ko-KR')}판을 쳤는데 100판당 ${sg(up.per)}bb(±${up.ci})로 잃었어요`);
    else if (dn?.n >= LIM.bin && dn.per - dn.ci > 0 && v - 1 >= lim[0]) go(v - 1, `종합 ${sg(v - 1)}~${sg(v)}인 방에서도 ${dn.n.toLocaleString('ko-KR')}판 동안 100판당 ${sg(dn.per)}bb(±${dn.ci})로 벌었어요`);
  }
  for (const [k, b] of Object.entries(bins?.by || {})) {   // 채널 하나만 따로: 그 채널에서만 충분히 나쁘거나 좋을 때
    const two = k.endsWith(':2'), lim = two ? LIM.gate1 : LIM.gate, v = (cfg.minMixBy || {})[k] ?? cfg[two ? 'minMix1' : 'minMix']; if (v == null) continue;
    const to = losing(b.above) && v + 1 <= lim[1] ? v + 1 : b.below.n >= LIM.bin && b.below.per - b.below.ci > 0 && v - 1 >= lim[0] ? v - 1 : null; if (to == null) continue;
    const x = to > v ? b.above : b.below, by = { ...(cfg.minMixBy || {}), [k]: to };
    out.push({ id: `gate|${k}|${to}`, kind: 'gate', what: `${k.replace(':2', '')} ${two ? '1:1 방' : '3·4명 방'} ${sg(v)} → ${sg(to)}`, why: `이 채널에서 기준 바로 ${to > v ? '위' : '아래'} 방을 ${x.n.toLocaleString('ko-KR')}판 쳤는데 100판당 ${sg(x.per)}bb(±${x.ci})였어요`, patch: { minMixBy: by }, undo: { by: k, from: (cfg.minMixBy || {})[k] ?? null, to } });
  }
  return out.slice(0, 1);
}
// 종합의 식과 눈금이 바뀐 때 (2026-12-26 20:30) — 그 전에 적힌 종합은 눈금이 달라 섞지 않음
export const MIX_SINCE = Date.parse('2026-12-26T20:30:00+09:00');
// 방마다 종합의 뜻이 바뀐 때 (2026-12-30): 초보 3·4명 방은 기대 그대로, 중수2·프로는 레이크를 그 방 비율로 뺌
//   초보는 그 전 판에도 기대가 적혀 있어 지금 눈금으로 읽고, 중수2·프로는 그 전 값이 낮게 적혀 섞지 않음
export const ROOM_SINCE = Date.parse('2026-12-30T01:17:00+09:00');
export const mixNow = h => !(h.ms < ROOM_SINCE) ? h.mix : /중수2|프로/.test(h.lv || '') ? null : h.lv === '초보' && h.n > 2 && h.tev != null ? Math.max(-6, Math.min(14, h.tev)) : h.mix;
/** 장부 줄 → 지금 기준 위아래 한 칸의 성적. 판마다 적힌 종합(mix)이 있는 판만 */
export function gateBins(rows, cfg) {
  const z = () => ({ above: [0, 0, 0], below: [0, 0, 0] }), T = { g4: z(), g2: z() }, C = {}, put = (x, v) => { x[0]++; x[1] += v; x[2] += v * v; };
  for (const h of rows) { const mix = mixNow(h); if (mix == null || h.net == null || !(h.n >= 2) || Math.abs(h.net) > 60) continue;
    const k = h.n === 2 ? 'g2' : 'g4', g = k === 'g2' ? cfg.minMix1 : cfg.minMix; if (g == null) continue;
    const side = g => mix >= g && mix < g + 1 ? 'above' : mix < g && mix >= g - 1 ? 'below' : null, v = h.net - (h.lu?.[1] || 0), w = side(g); if (w) put(T[k][w], v);
    if (h.lv) { const c = h.lv + (k === 'g2' ? ':2' : ''), x = side((cfg.minMixBy || {})[c] ?? g); if (x) put((C[c] ||= z())[x], v); } }
  const f = ([n, s, q]) => { if (!n) return { n: 0, per: 0, ci: 0 }; const m = s / n; return { n, per: +(m * 100).toFixed(1), ci: +(196 * Math.sqrt(Math.max(0, q / n - m * m) / n)).toFixed(1) }; };
  const all = o => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, { above: f(x.above), below: f(x.below) }])); return { ...all(T), by: all(C) };
}

/** facts: [{ name, ev(둘만 남을 때 100판당 기대), hands, level, pending }] */
export function recPeople(S, cfg, facts) {
  const on = new Set(cfg.blacklist1v1 || []), all = new Set(cfg.blacklist || []), own = S.own || {}, out = [], seen = new Set();
  for (const f of facts) { if (seen.has(f.name) || f.pending || f.ev == null) continue; seen.add(f.name);
    if (f.hands >= LIM.hands && f.ev <= LIM.bad && !on.has(f.name) && !all.has(f.name)) out.push({ id: `people|add|${f.name}`, kind: 'people', name: f.name, add: true, what: `${f.name} 넣기`, why: `둘만 남으면 100판당 ${sg(f.ev)}bb로 예상돼요 (${f.level ? `${f.level} ` : ''}${f.hands.toLocaleString('ko-KR')}판 기준)` });
    else if (own[f.name] && on.has(f.name) && f.ev >= LIM.ok) out.push({ id: `people|del|${f.name}`, kind: 'people', name: f.name, add: false, what: `${f.name} 빼기`, why: `이제 둘만 남아도 100판당 ${sg(f.ev)}bb로 예상돼요` }); }
  return out;
}
const quiet = (S, r, now) => S.log.some(l => l.rid === r.id && l.undone && now - l.undone < LIM.quiet);
/** 이번 차례의 추천과, 그중 지금 자동으로 바꿀 것 */
export function plan(S, cfg, { bins, facts = [], stats: st, gold }, now) {
  const recs = [...recRooms(S, cfg, now, st, gold), ...recGate(S, cfg, bins), ...recPeople(S, cfg, facts), ...recMore(S, cfg, st, now)].filter(r => !quiet(S, r, now));
  const lastOf = k => Math.max(0, ...S.log.filter(l => l.kind === k && l.by === 'auto').map(l => l.at)), day = S.log.filter(l => l.kind === 'people' && l.by === 'auto' && now - l.at < 864e5).length;
  let left = LIM.people - day; const once = new Set();   // 한 차례에 종류마다 하나
  return { recs, act: recs.filter(r => S.mode[r.kind] && (r.kind === 'people' ? left-- > 0 : !once.has(r.kind) && now - lastOf(r.kind) >= LIM.every[r.kind] && once.add(r.kind))) };
}
/** 추천 → 게임 컴퓨터에 보낼 설정 조각 */
const listOf = k => k === 'avoid' ? 'blacklist' : 'blacklist1v1', named = k => k === 'people' || k === 'avoid';
export const patchOf = r => named(r.kind) ? { edit: { [listOf(r.kind)]: { [r.add ? 'add' : 'del']: [r.name] } }, by: 'pkm' } : { ...r.patch, by: 'pkm' };
/** 되돌릴 조각 — 그 뒤 사람이 또 바꿨으면 null */
export function undoOf(l, cfg) {
  if (named(l.kind)) return (cfg[listOf(l.kind)] || []).includes(l.name) === l.add ? { edit: { [listOf(l.kind)]: { [l.add ? 'del' : 'add']: [l.name] } }, by: 'pkm' } : null;
  const u = l.undo; if (l.kind === 'rooms') return (cfg.perCh || {})[u.ch] === u.to ? { perCh: { ...cfg.perCh, [u.ch]: u.from }, by: 'pkm' } : null;
  if (u.by) { const m = { ...(cfg.minMixBy || {}) }; if (m[u.by] !== u.to) return null; if (u.from == null) delete m[u.by]; else m[u.by] = u.from; return { minMixBy: m, by: 'pkm' }; }
  if (u.keys) { const e = Object.entries(u.keys); return e.every(([k, [, to]]) => cfg[k] === to) ? { ...Object.fromEntries(e.map(([k, [from]]) => [k, from])), by: 'pkm' } : null; }
  return (u.key === 'huJoin' ? cfg.huJoin !== false : cfg[u.key]) === u.to ? { [u.key]: u.from, by: 'pkm' } : null;
}
export function noteDone(S, r, by, now) {
  S.log = [...S.log, { id: `${now.toString(36)}${S.log.length}`, rid: r.id, at: now, kind: r.kind, what: r.what, why: r.why, by, ...(r.name ? { name: r.name, add: r.add } : { undo: r.undo }) }].slice(-200);
  if (named(r.kind)) { const O = r.kind === 'avoid' ? S.ownA ||= {} : S.own; if (r.add) O[r.name] = { at: now, why: r.why }; else delete O[r.name]; }
  S.recs = S.recs.filter(x => x.id !== r.id);
}
