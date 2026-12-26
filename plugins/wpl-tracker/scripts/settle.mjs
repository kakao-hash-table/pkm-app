// 빠진 운·레이크 채우기 — 트래커가 실시간으로 놓쳤거나(운 칸 없음) 예전에 셋 이상 승부라 운을 안 잰 판(null)을, 끝난 판에 공개된 패로 다시 계산한다.
//   운 = 실제 손익 − (승률로 받을 몫 − 낸 돈). 모두 10bb 를 건 판만: 실제 손익이 그 가정과 안 맞으면(스택이 다름·패가 안 보임) 건드리지 않는다.
const RK = '23456789TJQKA', SUIT = 'shdc', STACK = 10, N = 20000, BLIND = { SB: 0.5, BB: 1 };
export const RATE = { 피쉬: 0.025, 초보: 0.025, 중수1: 0.025, 중수2: 0.022, 프로: 0.021 };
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
/** 장부 한 줄 → { lu, rake, st } 또는 null(알 수 없음) */
export function settle(x, n = N) {
  if (!x.o || x.o.length !== x.n - 1 || !x.me?.[0] || x.net == null || !x.o.every(p => p[1])) return null;
  const mine = x.me[2] === '올인', foes = x.o.filter(p => p[2] === '올인'), all = [[null, x.me[0], x.me[2]], ...x.o], out = all.filter(p => p[2] !== '올인').reduce((a, p) => a + (BLIND[p[1]] || 0), 0);
  if (!mine || !foes.length) {
    const paid = BLIND[x.me[0]] || 0;
    if (x.net <= 0) return -x.net > paid + 0.01 ? null : { lu: null, rake: 0, st: foes.length === 1 && x.net < 0 ? 't' : null };
    const rake = (mine ? out : out - paid) - x.net; return rake < -0.01 || rake > 0.35 ? null : { lu: null, rake: +Math.max(0, rake).toFixed(4), st: mine ? 's' : null };
  }
  const rate = RATE[x.lv], hands = [x.me[1], ...foes.map(p => p[3])].map(cardsOf); if (rate == null || hands.some(h => !h) || new Set(hands.flat()).size !== hands.length * 2) return null;
  const raw = STACK * hands.length + out, pot = raw * (1 - rate), ways = [0, ...hands.map((_, i) => 1 / (i + 1))]; if (!ways.some(w => Math.abs(w * pot - STACK - x.net) < 0.07)) return null;
  let seed = 7; for (const c of `${x.t}|${x.ms}`) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const e = share(hands, seed, n), who = foes.map(p => p[0]); return { lu: [who.length === 1 ? who[0] : who, +(x.net - (e * pot - STACK)).toFixed(4), +e.toFixed(3)], rake: +(e * raw * rate).toFixed(4), st: null };
}
/** 예전 게임 컴퓨터 기록이 '뺏은 블라인드'로 잘못 센 승부 판을 화면 합계에서 뺌. raw = 트래커가 받은 그대로 */
export function unsteal(out, raw) {
  const seen = new Set();
  for (const { tk, at, v } of raw) {
    if (!v[3] || !v[4] || !(v[1] > 0) || seen.has(`${tk}|${at}`)) continue; seen.add(`${tk}|${at}`); out.n++;
    const name = ((/^AoF\s+(\S+)/.exec(tk) || [])[1] || '기타').replace(/\d+$/, ''), T = out.steal[name] ||= { s: 0, sN: 0, t: 0, tN: 0 }, k = v[4] === 's' ? 'sOk' : 'sBy'; T[v[4]] -= v[0] / v[1]; T[v[4] + 'N']--;
    for (const [n, c] of Object.entries(v[2] || {})) if (c) { const o = out.opp[n] ||= { net: 0, bb: 0, hands: 0 }; o[k] = (o[k] || 0) - c / v[1]; o[k + 'N'] = (o[k + 'N'] || 0) - 1; }
  }
  return out;
}
/** 트래커가 실시간으로 놓친 판의 합 — 화면의 하루 집계에 더함. until 뒤의 판은 아직 받는 중일 수 있어 뺌 */
export function missedOf(rows, until = Infinity) {
  const from = rows.reduce((m, x) => x.rn && x.ms < m ? x.ms : m, Infinity), out = { n: 0, accts: [...new Set(rows.filter(x => x.rn).map(x => x.a))], lv: {}, steal: {}, opp: {} };
  for (const x of rows) {
    if (x.rn || x.ms < from || x.ms > until || x.net == null || Math.abs(x.net) > 60) continue;
    const name = String(x.lv).replace(/\d+$/, ''), L = out.lv[name] ||= { hands: 0, bb: 0, luck: 0, sd: 0, rake: 0, rsd: 0, amt: 0, un: 0 }, lu = x.lu || (x.lu === undefined && x.lk) || null, foes = lu ? [].concat(lu[0]) : []; out.n++;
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
    if (x.ms < from || x.lx || x.lu || (x.lu === null && !(Math.abs(x.net) > 4))) continue;
    const z = settle(x); if (!z || (x.lu === null && !z.lu)) continue;
    x.lu = z.lu; if (x.rake == null || z.lu) x.rake = z.rake; if (x.st == null && z.st) x.st = z.st; x.lx = 1; n++;
  }
  return n;
}
