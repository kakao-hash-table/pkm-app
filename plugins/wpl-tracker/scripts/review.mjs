// 결과 나눠 보기 — 잃은 이유를 운 하나로 넘기지 않고 운·주고받은 블라인드·승부 실력·레이크로 나누고, 상대 유형·방 구성·자리별로 뚜렷이 약한 곳을 찾음. 계산만 함
import { clean } from './eras.mjs';
import { SPOTS, rival } from './lab.mjs';
const O = ['CO', 'BTN', 'SB', 'BB'], IN = /올인|콜/, okay = h => h.net != null && Math.abs(h.net) <= 60 && h.n >= 2 && h.lv && clean(h) != null, r1 = v => Math.round(v * 10) / 10;
export const NEED = { seen: 40, cell: 400, z: 2.6 };
/** 판 → 사람마다 [먼저 올인할 차례, 올인, 올인을 받을 차례, 콜] */
export function habits(rows) {
  const P = {};
  for (const h of rows) { const A = [...(h.o || []).filter(x => x[1] && x[2]), ...(h.me?.[0] ? [['', h.me[0], h.me[2] || '']] : [])].sort((a, b) => O.indexOf(a[1]) - O.indexOf(b[1])); if (A.length !== h.n) continue; let shut = false;
    for (const [n, pos, act] of A) { const go = IN.test(act); if (n && !(pos === 'BB' && !shut)) { const p = P[n] ||= [0, 0, 0, 0], i = shut ? 2 : 0; p[i]++; if (go) p[i + 1]++; } if (go) shut = true; } }
  return P;
}
function typer(P) {
  const cut = i => { const L = Object.values(P).filter(p => p[i] >= NEED.seen).map(p => p[i + 1] / p[i]).sort((a, b) => a - b); return L.length < 9 ? null : [L[L.length / 3 | 0], L[L.length * 2 / 3 | 0]]; }, C = { 0: cut(0), 2: cut(2) };
  return (n, i) => { const p = P[n]; if (!p || p[i] < NEED.seen || !C[i]) return null; const r = p[i + 1] / p[i]; return r < C[i][0] ? '좁음' : r > C[i][1] ? '넓음' : '보통'; };
}
/** 결과를 네 조각으로 — 합은 늘 실제 결과와 같음 */
export function parts(rows) {
  const R = rows.filter(okay), x = { n: R.length, net: 0, luck: 0, blind: 0, took: 0, gave: 0, play: 0, rake: 0, won: 0 };
  for (const h of R) { const v = clean(h), k = h.rake || 0; x.net += h.net; x.won += h.net * (h.bb || 0); x.luck += h.net - v; x.rake -= k; if (h.st === 's') { x.took += v + k; x.blind += v + k; } else if (h.st === 't') { x.gave += v + k; x.blind += v + k; } else x.play += v + k; }
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'n' || k === 'won' ? Math.round(v) : r1(v)]));
}
/** 방·상대별 성적. gap = 같은 채널·인원(상대별은 같은 자리·같은 차례까지)의 평소와 견준 100판당 차이. 블라인드를 내는 자리가 늘 약하게 보이지 않게 함 */
export function cells(rows) {
  const R = rows.filter(okay), T = typer(habits(R)), avg = {}, G = {}, K = { lv: h => h.lv, room: h => `${h.lv}|${h.n}`, seat: h => `${h.lv}|${h.n}|${h.me?.[0]}|${h.dec?.sh?.length ? 1 : 0}` }; for (const h of R) for (const k in K) { const a = avg[`${k}|${K[k](h)}`] ||= [0, 0]; a[0] += clean(h); a[1]++; }
  const add = (k, h, who, v, by = 'room') => { const g = G[k] ||= { n: 0, s: 0, a: 0, w: {} }, B = avg[`${by}|${K[by](h)}`], base = B[0] / B[1]; g.n++; g.a += v; g.s += v - base; const w = g.w[who] ||= [0, 0]; w[0] += v - base; w[1]++; };
  for (const h of R) { const v = clean(h), os = (h.o || []).map(x => x[0]), room = os.slice().sort().join(',') || h.t, tight = os.filter(n => T(n, 2) === '좁음').length, wild = os.filter(n => T(n, 0) === '넓음').length, pos = h.me?.[0];
    add(`방 구성|${h.n}명 방`, h, room, v, 'lv'); if (h.n > 2 && os.length === h.n - 1) { add(`방 구성|콜이 드문 사람이 ${tight}명 있는 방`, h, room, v); add(`방 구성|올인이 잦은 사람이 ${wild}명 있는 방`, h, room, v); } if (h.mix != null) add(`방 구성|종합 ${h.mix < 0 ? '0 아래' : h.mix < 2 ? '0~2' : h.mix < 4 ? '2~4' : '4 이상'}인 방`, h, room, v);
    const sh = h.dec?.sh || [], foe = sh.length ? h.o?.find(x => x[1] === sh[0])?.[0] : pos !== 'BB' ? h.o?.find(x => x[1] === 'BB')?.[0] : null; if (foe) { const t = T(foe, sh.length ? 0 : 2); add(sh.length ? `받을 때|${{ 좁음: '올인이 드문', 보통: '올인이 보통인', 넓음: '올인이 잦은' }[t] || '기록이 적은'} 사람이 올인했을 때` : `먼저 칠 때|${{ 좁음: '콜이 드문', 보통: '콜이 보통인', 넓음: '콜이 잦은' }[t] || '기록이 적은'} 빅을 두고 칠 때`, h, foe, v, 'seat'); } }
  return Object.entries(G).filter(([, g]) => g.n >= NEED.cell).map(([k, g]) => { const [kind, name] = k.split('|'), m = g.s / g.n, W = Object.values(g.w), se = W.length > 2 ? Math.sqrt(W.reduce((p, [s, c]) => p + (s - c * m) ** 2, 0) * W.length / (W.length - 1)) / g.n : Infinity; return { kind, name, n: g.n, per: r1(g.a / g.n * 100), gap: r1(m * 100), ci: Number.isFinite(se) ? r1(196 * se) : null, z: se > 0 && Number.isFinite(se) ? +(m / se).toFixed(1) : 0 }; }).sort((a, b) => a.z - b.z);
}
/** 올인한 판의 예측과 실제 — 자리마다. 실제가 예측보다 뚜렷이 나쁘면 그 자리 전략부터 바꿔 봄 */
export function spots(rows) {
  const FOLD = { SB: -0.5, BB: -1 }, G = {}; for (const h of rows) { const d = h.dec; if (!okay(h) || h.n < 3 || d?.d == null || d.action !== '올인' || h.me?.[2] !== '올인') continue; const s = d.sh?.length === 1 ? d.sh[0] === 'SB' ? 'bb' : 'steal' : !d.sh?.length ? d.pos === 'SB' ? 'sb' : 'open' : null; if (!s) continue;
    const g = G[s] ||= { n: 0, real: 0, say: 0, w: {} }, v = clean(h) - (FOLD[d.pos] || 0); g.n++; g.real += v; g.say += d.d; const w = g.w[rival(h, s) || '?'] ||= [0, 0]; w[0] += v - d.d; w[1]++; }
  return Object.entries(G).map(([spot, g]) => { const m = (g.real - g.say) / g.n, W = Object.values(g.w), se = W.length > 2 ? Math.sqrt(W.reduce((p, [s, c]) => p + (s - c * m) ** 2, 0) * W.length / (W.length - 1)) / g.n : Infinity; return { spot, name: SPOTS[spot], n: g.n, real: +(g.real / g.n).toFixed(2), say: +(g.say / g.n).toFixed(2), z: se > 0 && Number.isFinite(se) ? +(m / se).toFixed(1) : 0 }; }).sort((a, b) => a.z - b.z);
}
const s1 = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('ko-KR')}bb`;
/** 평소(같은 채널·인원, 최근 14일)라면 나왔을 몫 */
export function usual(rows, all) {
  const B = {}, out = { luck: 0, blind: 0, play: 0, rake: 0 }, k = h => `${h.lv}|${h.n}`; for (const h of all) if (okay(h)) (B[k(h)] ||= []).push(h); for (const x in B) B[x] = parts(B[x]);
  for (const h of rows) if (okay(h)) { const b = B[k(h)]; for (const f in out) if (f !== 'luck') out[f] += b[f] / b.n; } return Object.fromEntries(Object.entries(out).map(([f, v]) => [f, r1(v)]));
}
/** 한 줄 설명 — 평소와 견주어 달라진 몫이 큰 것부터 */
export function why(p, u) {
  if (!p.n) return '친 판이 없어요'; const L = [['운', p.luck], ['주고받은 블라인드', r1(p.blind - u.blind)], ['올인 승부 실력', r1(p.play - u.play)], ['레이크', r1(p.rake - u.rake)]].filter(x => Math.abs(x[1]) >= p.n * 0.003).sort((a, b) => a[1] - b[1]), bad = L.filter(x => x[1] < 0), good = L.filter(x => x[1] > 0).reverse(), f = a => a.map(([n, v]) => `${n} ${s1(v)}`).join(', ');
  return `평소와 견주면 ${bad.length ? `나빴던 것은 ${f(bad)}` : '뚜렷이 나빴던 것은 없어요'}${good.length ? `, 좋았던 것은 ${f(good)}` : ''}`;
}
export function review(rows, now) {
  const one = d => { const R = rows.filter(h => now - h.ms < d * 864e5), p = parts(R), u = usual(R, rows); return { ...p, usual: u, why: why(p, u) }; }, C = cells(rows);
  return { at: now, day: one(1), week: one(7), weak: C.filter(c => c.z <= -NEED.z), strong: C.filter(c => c.z >= NEED.z).reverse(), cells: C.length, spots: spots(rows) };
}
/** 새 전략을 찾을 때인지 — 6시간마다, 크게 잃는 중이면(3시간 60bb) 3시간 만에 */
export const due = (last, rows, now) => now - last >= 6 * 36e5 || (now - last >= 3 * 36e5 && rows.filter(h => now - h.ms < 3 * 36e5 && okay(h)).reduce((s, h) => s + clean(h), 0) <= -60);
