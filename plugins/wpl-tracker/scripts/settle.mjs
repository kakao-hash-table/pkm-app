// 빠진 운·레이크 채우기 — 트래커가 실시간으로 놓쳤거나(운 칸 없음) 예전에 셋 이상 승부라 운을 안 잰 판(null)을, 끝난 판에 공개된 패로 다시 계산한다.
//   운 = 실제 손익 − (승률로 받을 몫 − 낸 돈). 건 돈이 10bb 가 아니면 손익으로 되짚고, 그래도 모르면(사이드팟만 받음·패가 안 보임) 건드리지 않는다.
//   레이크는 승부한 사람들이 건 돈에만 붙는다 — 접은 사람의 블라인드에는 안 붙음(이긴 판 1만 8천 번으로 확인, 2026-12-29).
const RK = '23456789TJQKA', SUIT = 'shdc', STACK = 10, N = 20000, BLIND = { SB: 0.5, BB: 1 };
export const RATE = { 미니: 0.009, 피쉬: 0.025, 초보: 0.025, 중수1: 0.025, 중수2: 0.022, 프로: 0.021, 마스터: 0.021 };   // 마스터는 아직 재지 못해 프로 값(2027-01-01) — 판이 쌓이면 실제로 떼인 몫으로 고칠 것
const cardsOf = t => { const a = String(t || '').trim().split(/\s+/).map(c => [RK.indexOf(c[0]), SUIT.indexOf(c[1])]); return a.length === 2 && a.every(([r, s]) => r >= 0 && s >= 0) ? a.map(([r, s]) => r * 4 + s) : null; };
const cnt = new Int8Array(13), sm = new Int32Array(4), sc = new Int8Array(4);
const run = m => { for (let h = 12; h >= 4; h--) if (((m >> (h - 4)) & 31) === 31) return h; return (m & 0x100f) === 0x100f ? 3 : -1; };
const top = (m, n) => { let v = 0; for (let r = 12; r >= 0 && n; r--) if (m >> r & 1) { v = v * 13 + r; n--; } return v; };
/** 카드 번호(랭크×4+무늬) 일곱 장 → 클수록 센 수 */
export function rank7(a) {
  cnt.fill(0); sm.fill(0); sc.fill(0); let m = 0, fl = -1, q = -1, t = -1, t2 = -1, p = -1, p2 = -1;
  for (let i = 0; i < 7; i++) { const r = a[i] >> 2, s = a[i] & 3; cnt[r]++; sm[s] |= 1 << r; sc[s]++; m |= 1 << r; }
  for (let s = 0; s < 4; s++) if (sc[s] >= 5) fl = s;
  if (fl >= 0) { const x = run(sm[fl]); if (x >= 0) return 8e6 + x; }
  for (let r = 12; r >= 0; r--) { const c = cnt[r]; if (c === 4) q = r; else if (c === 3) { if (t < 0) t = r; else if (t2 < 0) t2 = r; } else if (c === 2) { if (p < 0) p = r; else if (p2 < 0) p2 = r; } }
  if (q >= 0) return 7e6 + q * 13 + top(m & ~(1 << q), 1);
  if (t >= 0 && (t2 >= 0 || p >= 0)) return 6e6 + t * 13 + Math.max(t2, p);
  if (fl >= 0) return 5e6 + top(sm[fl], 5);
  const s = run(m); if (s >= 0) return 4e6 + s;
  if (t >= 0) return 3e6 + t * 169 + top(m & ~(1 << t), 2);
  if (p2 >= 0) return 2e6 + (p * 13 + p2) * 13 + top(m & ~(1 << p) & ~(1 << p2), 1);
  return p >= 0 ? 1e6 + p * 2197 + top(m & ~(1 << p), 3) : top(m, 5);
}
/** 내 몫(0~1). hands[0] = 나, 비기면 나눔. 같은 seed 면 같은 값 */
export function share(hands, seed = 1, n = N) {
  const used = new Set(hands.flat()), deck = [], buf = new Array(7); for (let c = 0; c < 52; c++) if (!used.has(c)) deck.push(c);
  let s = seed >>> 0 || 1, sum = 0; const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 5; k++) { const j = k + Math.floor(rnd() * (deck.length - k)), c = deck[k]; deck[k] = deck[j]; deck[j] = c; buf[2 + k] = deck[k]; }
    let me = 0, best = 0, tie = 1; for (let h = 0; h < hands.length; h++) { buf[0] = hands[h][0]; buf[1] = hands[h][1]; const v = rank7(buf); if (!h) { me = best = v; } else if (v > best) best = v; else if (v === me) tie++; }
    if (me === best) sum += 1 / tie;
  }
  return sum / n;
}
/** 운만으로 움직이는 폭(bb, 100번 중 95번). 한 판의 운은 실력 값(1.75bb)보다 2.4배 넓게 출렁임 — 2026-12-12~29 22만 판으로 잼.
    전에는 화면이 실력의 폭(3.5 × √판 수)을 운의 폭이라고 적어서, 18일 가운데 9일이 '폭 밖'으로 보였음(정상이면 하루쯤) */
const LUCK_SD = { 피쉬: 5.1, 초보: 4.3, 중수1: 3.9, 중수2: 3.8, 프로: 3.75 };
export const luck95 = (n, lv) => 1.96 * (LUCK_SD[lv] || 4.2) * Math.sqrt(n);
/** 손익 → [내가 건 돈, 레이크 뗀 팟] 또는 null. k 승부한 사람, folded 접은 사람, out 접은 사람의 블라인드. 새로 앉아 접은 사람은 블라인드를 더 냈을 수 있음 */
function stakes(net, k, folded, out, rate) {
  const keep = 1 - rate, ways = Array.from({ length: k }, (_, i) => 1 / (i + 1));
  if (Math.abs(net + STACK) < 0.04) return [STACK, STACK * k * keep + out];
  for (const more of folded > 0 ? [0, 1, 0.5, 1.5, 2] : [0]) { const pot = STACK * k * keep + out + more; if (ways.some(w => Math.abs(w * pot - STACK - net) < 0.04)) return [STACK, pot]; }
  if (net < -3) return [-net, k * -net * keep + out];
  const bet = (net - out) / (k * keep - 1); return net > 5 && bet > 1 && bet < 60 ? [bet, net + bet] : null;
}
const seedOf = x => { let seed = 7; for (const c of `${x.t}|${x.ms}`) seed = (seed * 31 + c.charCodeAt(0)) >>> 0; return seed; };
const inAllin = x => { const foes = x.o.filter(p => p[2] === '올인'), hands = [x.me[1], ...foes.map(p => p[3])].map(cardsOf); return hands.some(h => !h) || new Set(hands.flat()).size !== hands.length * 2 ? null : { foes, hands, out: x.o.filter(p => p[2] !== '올인').reduce((a, p) => a + (BLIND[p[1]] || 0), 0) }; };
/** 장부 한 줄 → { lu, rake, st } 또는 null(알 수 없음) */
export function settle(x, n = N) {
  if (!x.o || x.o.length !== x.n - 1 || !x.me?.[0] || x.net == null) return null;
  const mine = x.me[2] === '올인', foes = x.o.filter(p => p[2] === '올인'), all = [[null, x.me[0], x.me[2]], ...x.o], out = all.filter(p => p[2] !== '올인').reduce((a, p) => a + (BLIND[p[1]] || 0), 0);
  if (!mine || !foes.length) {   // 자리를 모르는 사람(새로 앉음)이 있으면 블라인드만 오간 돈은 못 가름
    if (!x.o.every(p => p[1])) return null;
    const paid = BLIND[x.me[0]] || 0;
    if (x.net <= 0) return -x.net > paid + 0.01 ? null : { lu: null, rake: 0, st: foes.length === 1 && x.net < 0 ? 't' : null };
    const rake = (mine ? out : out - paid) - x.net; return rake < -0.01 || rake > 0.35 ? null : { lu: null, rake: +Math.max(0, rake).toFixed(4), st: mine ? 's' : null };
  }
  const rate = RATE[x.lv], z = inAllin(x); if (rate == null || !z) return null;
  const k = z.hands.length, bet = stakes(x.net, k, x.n - k, z.out, rate); if (!bet) return null;
  const e = share(z.hands, seedOf(x), n), who = z.foes.map(p => p[0]); return { lu: [who.length === 1 ? who[0] : who, +(x.net - (e * bet[1] - bet[0])).toFixed(4), +e.toFixed(3)], rake: +(e * bet[0] * k * rate).toFixed(4), st: null };
}
/** 그 판에서 상대마다 번 값(bb) → { 이름: 값 | null } 또는 null(자리를 모르는 사람이 있음).
    접으면 낸 블라인드, 혼자 올인하면 접은 사람들의 블라인드(버튼·컷오프는 건 돈 10bb 의 레이크를 떼임 — 초보·중수1 +1.25, 스몰은 안 떼여 +1. 내 판 1만 5천 번의 97%·99.5%, 2027-01-02), 승부는 보드와 공개된 패로 가림(건 돈은 10bb, 레이크는 건 돈에만).
    패나 보드가 안 보이거나, 같은 계산으로 낸 내 손익이 실제와 다르면(건 돈이 10bb 가 아님) 승부한 사람들은 null */
export function othersNet(x) {
  if (!x.o || x.o.length !== x.n - 1 || !x.me?.[0] || !x.o.every(p => p[1])) return null;
  const all = [[null, x.me[0], x.me[2], x.me[1]], ...x.o], inn = all.filter(p => p[2] === '올인'), out = all.filter(p => p[2] !== '올인'), dead = out.reduce((a, p) => a + (BLIND[p[1]] || 0), 0), res = {};
  for (const p of out) if (p[0] != null) res[p[0]] = -(BLIND[p[1]] || 0);
  if (!inn.length) { const bb = out.find(p => p[1] === 'BB'); if (bb?.[0] != null) res[bb[0]] = dead - BLIND.BB; return res; }
  if (inn.length === 1) { if (inn[0][0] != null) res[inn[0][0]] = +(dead - (inn[0][1] === 'SB' ? 0 : STACK * (RATE[x.lv] ?? 0))).toFixed(4); return res; }
  const rate = RATE[x.lv], hands = inn.map(p => cardsOf(p[3])), bd = String(x.bd || '').trim().split(/\s+/).map(c => RK.indexOf(c[0]) * 4 + SUIT.indexOf(c[1]));
  const bad = rate == null || hands.some(h => !h) || bd.length !== 5 || bd.some(c => !(c >= 0)) || new Set([...hands.flat(), ...bd]).size !== hands.length * 2 + 5, net = new Map();
  if (!bad) { const v = hands.map(h => rank7([...h, ...bd])), best = Math.max(...v), w = v.filter(z => z === best).length, pot = STACK * inn.length * (1 - rate) + dead; inn.forEach((p, i) => net.set(p, v[i] === best ? pot / w - STACK : -STACK)); }
  const me = inn.find(p => p[0] == null), off = bad || (me && Math.abs(net.get(me) - x.net) > 0.05);
  for (const p of inn) if (p[0] != null) res[p[0]] = off ? null : +net.get(p).toFixed(4);
  return res;
}
/** 셋 이상 승부의 내 승률 바로잡기. 게임 쪽은 상대끼리 더 건 돈까지 나눠서 낮게 적음(운 값은 맞음) → 운에서 되짚은 값과 다르면 패로 다시 셈 */
export function fixShare(x, n = 6000) {
  if (!Array.isArray(x.lu?.[0]) || x.lu[2] == null || !x.o || x.net == null || !x.me?.[1]) return false; const rate = RATE[x.lv], z = inAllin(x); if (rate == null || !z || z.foes.length !== x.lu[0].length) return false;
  const k = z.hands.length, bet = stakes(x.net, k, x.n - k, z.out, rate); if (bet && Math.abs((x.net - x.lu[1] + bet[0]) / bet[1] - x.lu[2]) < 0.03) return false;
  const e = +share(z.hands, seedOf(x), n).toFixed(3); if (Math.abs(e - x.lu[2]) < 0.03) return false; x.lu = [x.lu[0], x.lu[1], e]; return true;
}
/** 예전 게임 컴퓨터 기록이 '뺏은 블라인드'로 잘못 센 승부 판을 화면 합계에서 뺌. raw = 트래커가 받은 그대로 */
export function unsteal(out, raw) {
  const seen = new Set();
  for (const { tk, at, v } of raw) {
    if (!v[3] || !v[4] || !(v[1] > 0) || seen.has(`${tk}|${at}`)) continue; seen.add(`${tk}|${at}`); out.n++;
    const name = (/^AoF\s+(\S+)/.exec(tk) || [])[1] || '기타', T = out.steal[name] ||= { s: 0, sN: 0, t: 0, tN: 0 }, k = v[4] === 's' ? 'sOk' : 'sBy'; T[v[4]] -= v[0] / v[1]; T[v[4] + 'N']--;
    for (const [n, c] of Object.entries(v[2] || {})) if (c) { const o = out.opp[n] ||= { net: 0, bb: 0, hands: 0 }; o[k] = (o[k] || 0) - c / v[1]; o[k + 'N'] = (o[k + 'N'] || 0) - 1; }
  }
  return out;
}
/** '중수' 하나로 쌓인 하루 몫을 장부로 중수1·중수2에 나눔 (2026-12-30) — 게임 쪽이 등급을 숫자 없이 보내서 두 방이 한 칸에 쌓였음. rows 는 그날 장부, atMs 는 시각 읽기.
    따로 쌓기 시작한 뒤의 판은 이미 제 칸에 있어 그 앞만 셈. 장부와 어긋나는 몫은 판이 많은 쪽에 붙여 합계가 달라지지 않게 함. 장부에 아직 없으면 그대로 둠 */
export function midParts(D, rows, atMs) {
  const M = D.lv?.중수, T = D.steal?.중수; if (!M && !T) return null;
  const cut = Math.min(Infinity, ...['중수1', '중수2'].map(k => D.lv?.[k]?.from).filter(Boolean).map(atMs)), all = rows.filter(x => /^중수[12]$/.test(x.lv) && x.net != null && Math.abs(x.net) <= 60 && x.ms < cut), live = all.filter(x => x.rn);
  const use = Math.abs(all.length - (M?.hands || 0)) <= Math.abs(live.length - (M?.hands || 0)) ? all : live, G = {}; if (!use.length) return null;
  for (const x of use) {
    const g = G[x.lv] ||= { bb1: x.bb, lv: { hands: 0, bb: 0, luck: 0, sd: 0, rake: 0, rsd: 0 }, st: { s: 0, sN: 0, t: 0, tN: 0 } }, l = g.lv, lu = x.lu || (x.lu === undefined && x.lk) || null;
    l.hands++; l.bb += x.net; l.rake += x.rake || 0; if (lu) { l.luck += lu[1]; l.sd++; if (x.lu) l.rsd++; } if (x.st) { g.st[x.st] += x.net; g.st[x.st + 'N']++; }
  }
  const ks = Object.keys(G).sort((a, b) => G[b].lv.hands - G[a].lv.hands);
  const rest = (k, src, f) => (src?.[f] || 0) - ks.reduce((a, q) => a + G[q][k][f], 0);
  if (M) for (const f of Object.keys(G[ks[0]].lv)) G[ks[0]].lv[f] += rest('lv', M, f); if (T) for (const f of Object.keys(G[ks[0]].st)) G[ks[0]].st[f] += rest('st', T, f);
  return G;
}
/** midParts 가 나눈 몫을 두 방에 더함. 받은 D 는 바꾸지 않음 */
export function addMid(D, G) {
  const M = D.lv?.중수, T = D.steal?.중수, out = { ...D, lv: { ...D.lv }, steal: { ...D.steal } }; delete out.lv.중수; delete out.steal.중수;
  for (const k in G) {
    if (M) { const o = out.lv[k] = { hands: 0, bb: 0, luck: 0, sd: 0, rake: 0, rsd: 0, amt: 0, un: 0, ...D.lv[k] }; for (const f in G[k].lv) o[f] = (o[f] || 0) + G[k].lv[f]; o.amt = (o.amt || 0) + G[k].lv.hands * G[k].bb1; o.un = (o.un || 0) + G[k].lv.hands; }
    if (T) { const o = out.steal[k] = { s: 0, sN: 0, t: 0, tN: 0, ...D.steal?.[k] }; for (const f in G[k].st) o[f] += G[k].st[f]; }
  }
  return out;
}
/** 트래커가 실시간으로 놓친 판의 합 — 화면의 하루 집계에 더함. until 뒤의 판은 아직 받는 중일 수 있어 뺌 */
export function missedOf(rows, until = Infinity) {
  const from = rows.reduce((m, x) => x.rn && x.ms < m ? x.ms : m, Infinity), out = { n: 0, accts: [...new Set(rows.filter(x => x.rn).map(x => x.a))], lv: {}, steal: {}, opp: {} };
  for (const x of rows) {
    if (x.rn || x.ms < from || x.ms > until || x.net == null || Math.abs(x.net) > 60) continue;
    const name = String(x.lv), L = out.lv[name] ||= { hands: 0, bb: 0, luck: 0, sd: 0, rake: 0, rsd: 0, amt: 0, un: 0 }, lu = x.lu || (x.lu === undefined && x.lk) || null, foes = lu ? [].concat(lu[0]) : []; out.n++;
    L.hands++; L.bb += x.net; L.amt += x.bb; L.un++; L.rake += x.rake || 0; if (lu) { L.luck += lu[1]; L.sd++; if (x.lu) L.rsd++; }
    if (x.st) { const T = out.steal[name] ||= { s: 0, sN: 0, t: 0, tN: 0 }; T[x.st] += x.net; T[x.st + 'N']++; }
    for (const p of x.o || x.o2 || []) { const o = out.opp[p[0]] ||= { net: 0, bb: 0, hands: 0 }; o.hands++; o.bb += p[4]; o.net += p[4] * x.bb; if (foes.includes(p[0])) { o.luck = (o.luck || 0) + lu[1] / foes.length; o.sd = (o.sd || 0) + 1; if (x.lu && foes.length === 1) { o.rake = (o.rake || 0) + (x.rake || 0); o.rsd = (o.rsd || 0) + 1; } } if (p[4] && x.st) { const k = x.st === 's' ? 'sOk' : 'sBy'; o[k] = (o[k] || 0) + p[4]; o[k + 'N'] = (o[k + 'N'] || 0) + 1; } }
  }
  return out;
}
/** 하루치에서 빠진 것만 채움. 트래커가 운을 재기 시작한 뒤의 판만 */
export function fillLuck(rows) {
  const from = rows.reduce((m, x) => x.rn && x.lu !== undefined && !x.lx && x.ms < m ? x.ms : m, Infinity); let n = 0;
  for (const x of rows) {
    if (x.lu && x.st) { x.st = null; n++; }   // 승부가 난 판은 블라인드만 오간 판이 아님
    if (fixShare(x)) n++;
    if (x.ms < from || x.lx || x.lu || (x.lu === null && !(Math.abs(x.net) > 4))) continue;
    const z = settle(x); if (!z || (x.lu === null && !z.lu)) continue;
    x.lu = z.lu; if (x.rake == null || z.lu) x.rake = z.rake; if (x.st == null && z.st) x.st = z.st; x.lx = 1; n++;
  }
  return n;
}
