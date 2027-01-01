// 둘 사이 실력 — 한 상대와 주고받은 결과에서 보드 운 · 자리 · 받은 패 운 · 상대의 센 패 운을 뺌 (2027-01-01 사용자 요청: 상대 쪽 앱의 '좌석 보정'·'패 충돌 제거'·채널별 표를 가져옴)
//   셋 다 누구의 선택과도 상관없는 것만 뺌(패는 골고루 나뉘므로 평균이 0) → 잘하고 못한 것은 안 지우고 오차만 줄어듦. 전체 기간 ±0.57 → ±0.51
//   자리: 같은 인원에서 내가 p · 상대가 q 일 때의 평균과 그 반대일 때의 평균의 차이 절반 = 실력이 같아도 그 자리라서 생기는 몫. 장부의 모든 상대로 잼
//   받은 패: 그 자리에서 그 패를 들었을 때의 평균 − 이론대로 패가 나올 때의 평균
//   센 패: 내가 먼저 올인했을 때 뒤 사람에게 TT·AQ 이상이 들어간 횟수 − 확률로 기대한 횟수, 한 번의 값은 기울기로 잼 (누구나 내는 패라 상대의 선택과 상관없음)
const V = '23456789TJQKA', ORD = ['CO', 'BTN', 'SB', 'BB'], TOP = /^(AA|KK|QQ|JJ|TT|AK[so]|AQ[so])$/, PULL = 12;   // PULL: 드문 패의 평균을 같은 패의 다른 자리 값 쪽으로 당기는 판 수(도구/성적나누기.mjs 와 같은 값)
export const cls = c => { const m = String(c || '').match(/([2-9TJQKA])([shdc])\s+([2-9TJQKA])([shdc])/); if (!m) return null; let [, a, s, b, t] = m; if (V.indexOf(a) < V.indexOf(b)) [a, b] = [b, a]; return a === b ? a + b : a + b + (s === t ? 's' : 'o'); };
const cmb = c => c.length === 2 ? 6 : c[2] === 's' ? 4 : 12;
/** 내가 c 를 들었을 때 한 사람에게 TT·AQ 이상이 갈 확률 */
export const topOdds = c => { const k = {}; for (const r of V) k[r] = 4; k[c[0]]--; k[c[1]]--; let q = 0; for (const r of 'TJQKA') q += k[r] * (k[r] - 1) / 2; return (q + k.A * (k.K + k.Q)) / 1225; };
/** 판 하나 → 상대마다 { w 이름, k 인원:내 자리:상대 자리, c 내 패, y 주고받은 값 − 보드 운(bb), raw 주고받은 값, x 센 패(실제 − 기대, 셀 수 없으면 null) } */
//   주고받은 값은 o 의 몫(o[4])을 씀 — h.vs 에는 블라인드만 먹은 판 1천여 개가 0 으로 빠져 있음
export function pairsOf(h) {
  if (h.lv === '헤즈업' || !h.me?.[0] || !h.o?.length || !Number.isFinite(h.net) || Math.abs(h.net) > 60) return []; const c = cls(h.me[1]); if (!c) return [];
  const n = h.o.length + 1, me = ORD.indexOf(h.me[0]), ws = [].concat(h.lu?.[0] || []), first = h.me[2] === '올인' && !h.o.some(x => x[2] === '올인' && ORD.indexOf(x[1]) < me);
  return h.o.filter(o => o[0] && o[1]).map(o => {
    const raw = +o[4] || 0, oc = cls(o[3]), act = first && ORD.indexOf(o[1]) > me && (o[2] === '폴드' || o[2] === '올인' && oc);
    return { w: o[0], k: `${n}:${h.me[0]}:${o[1]}`, c, raw, y: raw - (ws.includes(o[0]) ? h.lu[1] / ws.length : 0), x: act ? (o[2] === '올인' && TOP.test(oc) ? 1 : 0) - topOdds(c) : null };   // 여럿과 붙은 판의 운은 똑같이 나눔 — 빼면 내가 센 패를 든 판만 빠져 치우침
  });
}
/** 모든 상대와의 판 → 자리 값 S · 자리와 패의 값 F · 센 패 한 번의 값 top · 모두와의 평균 avg(뺄 것을 다 뺀 값) */
export function baseOf(days) {
  const B = {}, C = {}, G = {}, X = {}; let N = 0, Y = 0; const add = (o, k, y) => { const v = o[k] ??= [0, 0]; v[0]++; v[1] += y; };
  const each = f => { for (const rows of days()) for (const h of rows) for (const r of pairsOf(h)) f(r); };
  each(r => { N++; Y += r.y; add(B, r.k, r.y); add(C, `${r.k}|${r.c}`, r.y); add(G, r.c, r.y); }); if (!N) return null;
  const m0 = Y / N, cs = Object.keys(G), tot = cs.reduce((s, c) => s + cmb(c), 0), mk = k => B[k] ? B[k][1] / B[k][0] : null, S = {}, F = {};
  for (const k in B) {
    const [n, p, q] = k.split(':'), z = mk(`${n}:${q}:${p}`); S[k] = z == null ? 0 : (mk(k) - z) / 2;
    const val = c => { const a = C[`${k}|${c}`] || [0, 0]; return (a[1] + PULL * (mk(k) + G[c][1] / G[c][0] - m0)) / (a[0] + PULL); }, fr = cs.reduce((s, c) => s + val(c) * cmb(c), 0) / tot; F[k] = Object.fromEntries(cs.map(c => [c, +(val(c) - fr).toFixed(4)]));
  }
  let n = 0, sx = 0, sy = 0, xx = 0, xy = 0; each(r => { if (r.x == null) return; const y = r.y - F[r.k][r.c]; n++; sx += r.x; sy += y; xx += r.x * r.x; xy += r.x * y; }); const d = xx - sx * sx / n, top = n && d > 0 ? (xy - sx * sy / n) / d : 0;
  const b = { S, F, top, avg: 0, n: N }; let t = 0; each(r => { t += cleanOf(r, b).v; }); b.avg = t / N; return b;
}
const cleanOf = (r, b) => { const seat = b.S[r.k] ?? 0, card = b.F[r.k]?.[r.c] ?? 0, top = r.x == null ? 0 : b.top * r.x; return { seat, card, top, v: r.y - seat - card - top }; };
/** 한 상대 → { all, today, lv: { 채널: … } }, 하나는 { n 판, bb, won 주고받은 값, luck 보드 운, seat 자리, card 패 운(받은 패 + 센 패) — 모두 합(bb), per 뺀 뒤 100판당, ci 95% } */
export function duelOf(days, name, b, today) {
  const Z = {}, add = (k, h, r, c) => { const z = Z[k] ??= { n: 0, bb: 0, won: 0, luck: 0, seat: 0, card: 0, v: 0, q: 0 }; z.n++; z.bb += r.raw; z.won += r.raw * h.bb; z.luck += r.raw - r.y; z.seat += c.seat; z.card += c.card + c.top; z.v += c.v; z.q += c.v * c.v; };
  for (const [day, rows] of days()) for (const h of rows) { if (!(h.o || []).some(o => o[0] === name)) continue; for (const r of pairsOf(h)) if (r.w === name) { const c = cleanOf(r, b); add('all', h, r, c); add(`lv:${h.lv}`, h, r, c); if (day === today) add('today', h, r, c); } }
  const r1 = x => +x.toFixed(1), end = z => { const m = z.v / z.n; return { n: z.n, bb: r1(z.bb), won: Math.round(z.won), luck: r1(z.luck), seat: r1(z.seat), card: r1(z.card), per: +(m * 100).toFixed(2), ci: z.n > 1 ? +(196 * Math.sqrt(Math.max(0, z.q / z.n - m * m) / z.n)).toFixed(2) : null }; };
  return { all: Z.all ? end(Z.all) : null, today: Z.today ? end(Z.today) : null, lv: Object.fromEntries(Object.keys(Z).filter(k => k.startsWith('lv:')).map(k => [k.slice(3), end(Z[k])])), avg: +(b.avg * 100).toFixed(2) };
}
