// AI 자동 조정 — 채널별 최대 방 · 입장 기준 · 1:1 피하기 명단을 근거가 있을 때만 한 칸씩 바꿈. 여기는 계산만 하고, 읽기·쓰기·명령은 wpl.mjs 가 함
//   직접(기본): 추천만 보여 줌 · 자동: 범위 안에서 바꾸고 이유를 남김. 되돌리면 같은 추천은 7일 쉼
//   사람이 직접 넣은 이름은 빼지 않고(own 에 있는 것만 뺌), '무조건 피하기'에는 넣지 않음. 사람이 0방으로 둔 채널은 열지 않음
export const KINDS = { rooms: '채널별 최대 방', gate: '입장 기준', people: '1:1 피하기' };
export const LIM = { room: [1, 4], gate: [0, 5], gate1: [-3, 2], every: { rooms: 36e5, gate: 864e5 }, people: 5, quiet: 7 * 864e5, spare: 3, bin: 1500, hands: 100, bad: -2.5, ok: 0 };
export const fresh = () => ({ v: 1, mode: { rooms: false, gate: false, people: false }, own: {}, log: [], hist: [], recs: [], at: 0, note: {} });
export const load = o => { const f = fresh(); return o && o.v === 1 ? { ...f, ...o, mode: { ...f.mode, ...o.mode } } : f; };
const sg = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 10) / 10)}`;

/** 방 형편 표본 — [{ at, on, ch: { 채널: [앉은 방, 더 들어갈 수 있는 방] } }] 최근 2시간 */
export const sample = (S, x) => { S.hist = [...S.hist.filter(h => x.at - h.at < 72e5), x]; };

export function recRooms(S, cfg, now) {
  const out = [], H = S.hist.filter(h => h.on && now - h.at <= 39e5), P = cfg.perCh || {};
  for (const [ch, max] of Object.entries(P)) {
    if (!(max > 0) || max >= LIM.room[1]) continue;
    const a = H.filter(h => h.ch[ch]); if (a.length < 5 || a.at(-1).at - a[0].at < 3e6) continue;   // 50분 넘게 이어진 표본 5개부터
    const least = Math.min(...a.map(h => h.ch[ch][1])); if (!a.every(h => h.ch[ch][0] >= max) || least < LIM.spare) continue;
    out.push({ id: `rooms|${ch}|${max + 1}`, kind: 'rooms', what: `${ch} ${max}방 → ${max + 1}방`, why: `한 시간 내내 ${max}방이 다 찼고, 기준을 넘는 방이 ${least}개 넘게 더 있었어요`, patch: { perCh: { ...P, [ch]: max + 1 } }, undo: { ch, from: max, to: max + 1 } });
  }
  return out.slice(0, 1);
}

/** bins: { g4: { 아래: {n,per,ci}, 위: … }, g2: … } — 지금 기준 바로 아래 한 칸과 바로 위 한 칸에서의 실제 성적(운 뺀 100판당) */
export function recGate(S, cfg, bins) {
  const out = [];
  for (const [k, key, name, lim] of [['g4', 'minMix', '3·4명 방', LIM.gate], ['g2', 'minMix1', '1:1 방', LIM.gate1]]) {
    const v = cfg[key], b = bins?.[k]; if (v == null || !b) continue;
    const up = b.above, dn = b.below, go = (to, why) => out.push({ id: `gate|${key}|${to}`, kind: 'gate', what: `${name} ${sg(v)} → ${sg(to)}`, why, patch: { [key]: to }, undo: { key, from: v, to } });
    if (up?.n >= LIM.bin && up.per + up.ci < 0 && v + 1 <= lim[1]) go(v + 1, `종합 ${sg(v)}~${sg(v + 1)}인 방에서 ${up.n.toLocaleString('ko-KR')}판을 쳤는데 100판당 ${sg(up.per)}bb(±${up.ci})로 잃었어요`);
    else if (dn?.n >= LIM.bin && dn.per - dn.ci > 0 && v - 1 >= lim[0]) go(v - 1, `종합 ${sg(v - 1)}~${sg(v)}인 방에서도 ${dn.n.toLocaleString('ko-KR')}판 동안 100판당 ${sg(dn.per)}bb(±${dn.ci})로 벌었어요`);
  }
  for (const [k, b] of Object.entries(bins?.by || {})) {   // 채널 하나만 따로: 그 채널에서만 충분히 나쁘거나 좋을 때
    const two = k.endsWith(':2'), lim = two ? LIM.gate1 : LIM.gate, v = (cfg.minMixBy || {})[k] ?? cfg[two ? 'minMix1' : 'minMix']; if (v == null) continue;
    const to = b.above.n >= LIM.bin && b.above.per + b.above.ci < 0 && v + 1 <= lim[1] ? v + 1 : b.below.n >= LIM.bin && b.below.per - b.below.ci > 0 && v - 1 >= lim[0] ? v - 1 : null; if (to == null) continue;
    const x = to > v ? b.above : b.below, by = { ...(cfg.minMixBy || {}), [k]: to };
    out.push({ id: `gate|${k}|${to}`, kind: 'gate', what: `${k.replace(':2', '')} ${two ? '1:1 방' : '3·4명 방'} ${sg(v)} → ${sg(to)}`, why: `이 채널에서 기준 바로 ${to > v ? '위' : '아래'} 방을 ${x.n.toLocaleString('ko-KR')}판 쳤는데 100판당 ${sg(x.per)}bb(±${x.ci})였어요`, patch: { minMixBy: by }, undo: { by: k, from: (cfg.minMixBy || {})[k] ?? null, to } });
  }
  return out.slice(0, 1);
}
/** 장부 줄 → 지금 기준 위아래 한 칸의 성적. 판마다 적힌 종합(mix)이 있는 판만 */
export function gateBins(rows, cfg) {
  const z = () => ({ above: [0, 0, 0], below: [0, 0, 0] }), T = { g4: z(), g2: z() }, C = {}, put = (x, v) => { x[0]++; x[1] += v; x[2] += v * v; };
  for (const h of rows) { if (h.mix == null || h.net == null || !(h.n >= 2) || Math.abs(h.net) > 60) continue;
    const k = h.n === 2 ? 'g2' : 'g4', g = k === 'g2' ? cfg.minMix1 : cfg.minMix; if (g == null) continue;
    const side = g => h.mix >= g && h.mix < g + 1 ? 'above' : h.mix < g && h.mix >= g - 1 ? 'below' : null, v = h.net - (h.lu?.[1] || 0), w = side(g); if (w) put(T[k][w], v);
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
export function plan(S, cfg, { bins, facts = [] }, now) {
  const recs = [...recRooms(S, cfg, now), ...recGate(S, cfg, bins), ...recPeople(S, cfg, facts)].filter(r => !quiet(S, r, now));
  const lastOf = k => Math.max(0, ...S.log.filter(l => l.kind === k && l.by === 'auto').map(l => l.at)), day = S.log.filter(l => l.kind === 'people' && l.by === 'auto' && now - l.at < 864e5).length;
  let left = LIM.people - day;
  return { recs, act: recs.filter(r => S.mode[r.kind] && (r.kind === 'people' ? left-- > 0 : now - lastOf(r.kind) >= LIM.every[r.kind])) };
}
/** 추천 → 게임 컴퓨터에 보낼 설정 조각 */
export const patchOf = r => r.kind === 'people' ? { edit: { blacklist1v1: { [r.add ? 'add' : 'del']: [r.name] } }, by: 'pkm' } : { ...r.patch, by: 'pkm' };
/** 되돌릴 조각 — 그 뒤 사람이 또 바꿨으면 null */
export function undoOf(l, cfg) {
  if (l.kind === 'people') return (cfg.blacklist1v1 || []).includes(l.name) === l.add ? { edit: { blacklist1v1: { [l.add ? 'del' : 'add']: [l.name] } }, by: 'pkm' } : null;
  const u = l.undo; if (l.kind === 'rooms') return (cfg.perCh || {})[u.ch] === u.to ? { perCh: { ...cfg.perCh, [u.ch]: u.from }, by: 'pkm' } : null;
  if (u.by) { const m = { ...(cfg.minMixBy || {}) }; if (m[u.by] !== u.to) return null; if (u.from == null) delete m[u.by]; else m[u.by] = u.from; return { minMixBy: m, by: 'pkm' }; }
  return cfg[u.key] === u.to ? { [u.key]: u.from, by: 'pkm' } : null;
}
export function noteDone(S, r, by, now) {
  S.log = [...S.log, { id: `${now.toString(36)}${S.log.length}`, rid: r.id, at: now, kind: r.kind, what: r.what, why: r.why, by, ...(r.name ? { name: r.name, add: r.add } : { undo: r.undo }) }].slice(-200);
  if (r.kind === 'people') { if (r.add) S.own[r.name] = { at: now, why: r.why }; else delete S.own[r.name]; }
  S.recs = S.recs.filter(x => x.id !== r.id);
}
