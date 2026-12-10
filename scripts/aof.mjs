#!/usr/bin/env node
// AOF 판단 — 내 자리·핸드·앞에서 올인한 자리로 올인인지 폴드인지 정한다(10bb · 4-max · 레이크 5.5%).
//   node scripts/aof.mjs <내 자리> <핸드> [앞에서 올인한 자리들] [--상대 28|균형|15] [--json]
//   예) node scripts/aof.mjs co A9s          앞에서 모두 폴드
//       node scripts/aof.mjs sb A9s btn      BTN 올인에 콜할지
//       node scripts/aof.mjs bb A9s co,btn   둘 이상 올인 — 표에 없어서 상대 범위로 직접 계산
// 표: 28(기본) = VPIP 28% 안팎 상대용, SB 올인만 54%로 줄임(BB가 SB 올인에 30~45% 콜하는 상대 기준)
//     균형·15 = holdem-ranges 플러그인 올인폴드.md
// 다른 코드에서는 import { decide } from './aof.mjs' 로 쓴다.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const req = createRequire(import.meta.url);
const P = req('../web/js/pkm-plugin.js'), H = req('../web/js/pkm-holdem.js');
const TABLE = fileURLToPath(new URL('../plugins/holdem-ranges/ranges/올인폴드.md', import.meta.url));

export const SEATS = ['CO', 'BTN', 'SB', 'BB'];
const STACK = 10, RAKE = 0.055, BLIND = { SB: 0.5, BB: 1 };
const VS = { 균형: '균형(내시)', 15: '15%만 하는 상대' };
const R = P.RANKS;   // 'AKQJT98765432'

const ranges = Object.fromEntries(P.parseRanges(fs.readFileSync(TABLE, 'utf8')).map(d => [d.name, d]));
const spotText = (table, name) => {
  const sp = ranges[table]?.spots.find(s => s.name.replace(/\s*\/\s*/, ' / ') === name);
  if (!sp) throw new Error(`올인폴드.md에 "${table} › ${name}" 칸이 없어요`);
  return sp.text;
};
const SETS = new Map(), setOf = text => { if (!SETS.has(text)) SETS.set(text, new Set(P.parseHands(text).hands)); return SETS.get(text); };

// 'A9s' 'a9o' '77' '10As' 'Ah9h' → { cls: 'A9s', cards: [..] | null }
export function parseHand(raw){
  const s = String(raw || '').replace(/10/g, 'T').replace(/\s+/g, '');
  const ex = s.match(/^([AKQJT2-9])([shdc♠♥♦♣])([AKQJT2-9])([shdc♠♥♦♣])$/i);
  if (ex){
    const suit = x => 'shdc♠♥♦♣'.indexOf(x.toLowerCase()) % 4, r1 = ex[1].toUpperCase(), r3 = ex[3].toUpperCase();
    const cards = [[r1, suit(ex[2])], [r3, suit(ex[4])]].map(([r, t]) => (12 - R.indexOf(r)) * 4 + t);
    if (cards[0] === cards[1]) throw new Error(`같은 카드가 두 장이에요: ${raw}`);
    const [a, b] = [R.indexOf(r1), R.indexOf(r3)].sort((x, y) => x - y);
    return { cls: a === b ? R[a] + R[a] : R[a] + R[b] + (ex[2].toLowerCase() === ex[4].toLowerCase() ? 's' : 'o'), cards };
  }
  const m = s.match(/^([AKQJT2-9])([AKQJT2-9])([so])?$/i);
  if (!m) throw new Error(`핸드를 읽지 못했어요: "${raw}" (예: A9s, KTo, 77, Ah9h)`);
  const [a, b] = [R.indexOf(m[1].toUpperCase()), R.indexOf(m[2].toUpperCase())].sort((x, y) => x - y), t = (m[3] || '').toLowerCase();
  if (a === b){ if (t) throw new Error(`페어에는 s·o를 붙이지 않아요: ${raw}`); return { cls: R[a] + R[a], cards: null }; }
  if (!t) throw new Error(`${R[a]}${R[b]} — 수딧이면 ${R[a]}${R[b]}s, 오프수트면 ${R[a]}${R[b]}o 로 적어 주세요`);
  return { cls: R[a] + R[b] + t, cards: null };
}

const seatOf = x => { const s = String(x).trim().toUpperCase().replace(/^(BU|BTN|D|DEALER)$/, 'BTN');
  if (!SEATS.includes(s)) throw new Error(`자리를 읽지 못했어요: "${x}" (CO, BTN, SB, BB)`); return s; };
export const parseSeats = v => (Array.isArray(v) ? v : String(v || '').replace(/[[\]'"]/g, '').split(/[,\s]+/)).filter(Boolean).map(seatOf);

// 클래스 → 실제 카드 조합들. 카드 번호 = 랭크(2=0…A=12)*4 + 무늬
const combosOf = cls => {
  const a = 12 - R.indexOf(cls[0]), b = 12 - R.indexOf(cls[1]), out = [];
  for (let s = 0; s < 4; s++) for (let t = 0; t < 4; t++){
    if (a === b ? t <= s : (cls[2] === 's') !== (s === t)) continue;
    out.push([a * 4 + s, b * 4 + t]);
  }
  return out;
};
const combosIn = set => [...set].flatMap(combosOf);

export const topPct = (() => { let o; return x => { o ||= H.classOrder(); return new Set(Object.keys(o.start).filter(h => o.start[h] < x / 100)); }; })();

// 판단 표 한 벌 — push(자리), call(첫 올인, 나)는 핸드 글, oppPush(자리)·oppCall(첫 올인, 자리)는 다인 계산 때 쓰는 상대 범위(Set)
const mdBook = vs => {
  if (!VS[vs]) throw new Error(`상대는 "28", "균형", "15" 가운데 하나예요`);
  const nit = vs === '15';
  return { label: nit ? '15% 상대' : '', name: VS[vs],
    push: s => ({ text: spotText('AOF 올인', `${VS[vs]} / ${s}`), source: `AOF 올인 › ${VS[vs]} / ${s}` }),
    call: (a, s) => ({ text: spotText('AOF 콜', `${VS[vs]} / ${a}→${s}`), source: `AOF 콜 › ${VS[vs]} / ${a}→${s}` }),
    oppPush: s => nit ? topPct(15) : setOf(spotText('AOF 올인', `${VS.균형} / ${s}`)),
    oppCall: (a, s) => nit ? topPct(15) : setOf(spotText('AOF 콜', `${VS.균형} / ${a}→${s}`)) };
};

// 둘 이상 올인 — 첫 올인은 그 자리 올인 범위, 뒤 사람들은 첫 올인에 대한 콜 범위로 보고 몬테카를로로 계산
function multiway(book, me, pos, shovers, n){
  const opp = shovers.map((s, i) => i === 0 ? book.oppPush(s) : book.oppCall(shovers[0], s));
  const oppCombos = opp.map(combosIn), mine = me.cards ? [me.cards] : combosOf(me.cls);
  const dead = SEATS.filter(s => s !== pos && !shovers.includes(s)).reduce((t, s) => t + (BLIND[s] || 0), 0);
  const pot = (STACK * (shovers.length + 1) + dead) * (1 - RAKE);
  const rng = H.rngOf(20261129), buf = new Array(7), used = new Uint8Array(52);
  let got = 0, sq = 0, done = 0;
  for (let t = 0; t < n; t++){
    used.fill(0);
    const hands = [mine[Math.floor(rng() * mine.length)]]; hands[0].forEach(c => used[c] = 1);
    let ok = true;
    for (const cs of oppCombos){
      let h, tries = 0;
      do h = cs[Math.floor(rng() * cs.length)]; while ((used[h[0]] || used[h[1]]) && ++tries < 50);
      if (used[h[0]] || used[h[1]]){ ok = false; break; }
      used[h[0]] = used[h[1]] = 1; hands.push(h);
    }
    if (!ok) continue;
    const board = []; while (board.length < 5){ const c = Math.floor(rng() * 52); if (!used[c]){ used[c] = 1; board.push(c); } }
    for (let k = 0; k < 5; k++) buf[2 + k] = board[k];
    const sc = hands.map(h => { buf[0] = h[0]; buf[1] = h[1]; return H.evalHand(buf, 7); }), best = Math.max(...sc);
    const share = sc[0] === best ? 1 / sc.filter(v => v === best).length : 0;
    got += share; sq += share * share; done++;
  }
  const eq = got / done, sd = Math.sqrt(Math.max(sq / done - eq * eq, 0) / done) * pot;
  const evCall = eq * pot - STACK, evFold = -(BLIND[pos] || 0);
  return { eq, evCall, evFold, margin: evCall - evFold, close: Math.abs(evCall - evFold) < 2 * sd, pot, samples: done,
    oppPct: opp.map(s => P.parseHands([...s].join(',')).combos / P.HAND_COMBOS * 100) };
}

/** book: 판단 표 한 벌 / pos: 'BB' / hand: 'A9s' / shovers: ['CO','BTN'] 또는 'co,btn' */
export function decideWith(book, { pos, hand, shovers = [], samples = 40000 }){
  pos = seatOf(pos); const me = parseHand(hand), list = [...new Set(parseSeats(shovers))].sort((a, b) => SEATS.indexOf(a) - SEATS.indexOf(b));
  const late = list.filter(s => SEATS.indexOf(s) >= SEATS.indexOf(pos));
  if (late.length) throw new Error(`${late.join(', ')}은(는) ${pos}보다 뒤라서 먼저 올인할 수 없어요 (순서: ${SEATS.join(' → ')})`);
  const base = { pos, hand: me.cls, shovers: list, vs: book.name };
  if (!list.length){
    if (pos === 'BB') return { ...base, action: '없음', reason: '앞에서 모두 폴드해서 BB가 팟을 가져가요' };
    const { text, source } = book.push(pos), inR = setOf(text).has(me.cls);
    return { ...base, action: inR ? '올인' : '폴드', source, reason: inR ? '모두 폴드했고 올인 표에 있어요' : '올인 표에 없어요' };
  }
  if (list.length === 1){
    const { text, source } = book.call(list[0], pos), inR = setOf(text).has(me.cls);
    return { ...base, action: inR ? '올인' : '폴드', call: inR, source, reason: inR ? `${list[0]} 올인에 콜하는 표에 있어요` : `${list[0]} 올인에 콜하는 표에 없어요` };
  }
  const r = multiway(book, me, pos, list, samples), call = r.margin > 0, need = (STACK - (BLIND[pos] || 0)) / r.pot * 100;
  return { ...base, action: call ? '올인' : '폴드', call, close: r.close, source: '직접 계산(표에 없는 다인 올인)',
    equity: +(r.eq * 100).toFixed(1), evCall: +r.evCall.toFixed(2), evFold: r.evFold, need: +need.toFixed(1),
    reason: `승률 ${(r.eq * 100).toFixed(1)}% (필요 ${need.toFixed(1)}%) · 상대 범위 ${list.map((s, i) => `${s} ${r.oppPct[i].toFixed(0)}%`).join(', ')}${r.close ? ' · 거의 같아서 어느 쪽도 큰 차이 없음' : ''}` };
}

/** vs: '균형' | '15' — 플러그인 올인폴드.md 표 */
// VPIP 28% 상대용 — 상대 3명이 자리와 상관없이 상위 30%로 올인·콜한다고 보고 구한 최선 대응(칩 기준, 오버콜 무시).
// SB 올인은 BB 콜 30%를 가정한 76% 대신, BB가 30~45% 콜해도 크게 잃지 않는 54%를 쓴다.
const OPP28 = 30;
export const PUSH28 = {
  CO: '33+, A3s+, KTs+, A7o+, KJo+',                                                                    // 18%
  BTN: '22+, A2s+, K9s+, QTs+, A3o+, KTo+',                                                             // 24%
  SB: '22+, A2s+, K2s+, Q2s+, J5s+, T5s+, 96s+, 85s+, 75s+, 64s+, 54s, A2o+, K2o+, Q7o+, J8o+, T8o+, 98o',   // 54%
};
export const CALL28 = {
  'CO→BTN': '44+, A7s+, KQs, A8o+',        // 13%
  'CO→SB': '44+, A5s+, KJs+, A8o+, KQo',   // 15%
  'CO→BB': '33+, A3s+, KTs+, A7o+, KQo',   // 17%
  'BTN→SB': '44+, A5s+, KJs+, A8o+, KQo',  // 15%
  'BTN→BB': '33+, A3s+, KTs+, A7o+, KQo',  // 17%
  'SB→BB': '44+, A5s+, KJs+, A8o+, KQo',   // 15%
};
const N28 = 'VPIP 28% 상대';
const BOOK28 = { label: N28, name: N28,
  push: s => ({ text: PUSH28[s], source: `${N28} 올인 › ${s}` }),
  call: (a, s) => ({ text: CALL28[`${a}→${s}`], source: `${N28} 콜 › ${a}→${s}` }),
  oppPush: () => topPct(OPP28), oppCall: () => topPct(OPP28) };

export const bookOf = vs => String(vs) === '28' ? BOOK28 : mdBook(vs);
/** vs: '28'(기본) | '균형' | '15' */
export const decide = ({ vs = '28', ...o }) => decideWith(bookOf(vs), o);

// 명령줄. bookOf(flags) → 판단 표 한 벌
export function cli(file, bookOf, usage){
  if (!process.argv[1] || fileURLToPath(file) !== fs.realpathSync(process.argv[1])) return;
  const args = process.argv.slice(2), flag = k => { const i = args.indexOf(k); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
  const json = args.includes('--json'); if (json) args.splice(args.indexOf('--json'), 1);
  try {
    const book = bookOf(flag);
    if (args.length < 2){ console.error(usage); process.exit(1); }
    const r = decideWith(book, { pos: args[0], hand: args[1], shovers: args.slice(2).join(',') });
    if (json) console.log(JSON.stringify(r));
    else console.log(`${r.pos} · ${r.hand} · 앞에서 올인: ${r.shovers.join(', ') || '없음'}${book.label ? ` · ${book.label}` : ''}\n→ ${r.action}${r.close ? ' (경계)' : ''}\n  ${r.reason}${r.source ? `\n  근거: ${r.source}` : ''}`);
  } catch (e){ console.error(e.message); process.exit(1); }
}
cli(import.meta.url, flag => bookOf(flag('--상대') || flag('--vs') || '28'),
  '사용법: node scripts/aof.mjs <내 자리> <핸드> [앞에서 올인한 자리들] [--상대 28|균형|15] [--json]\n예: node scripts/aof.mjs bb A9s co,btn');
