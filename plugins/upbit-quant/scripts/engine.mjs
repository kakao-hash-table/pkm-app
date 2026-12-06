// 업비트 퀀트 — 신호 엔진. 네트워크·파일을 쓰지 않는 순수 계산만 둔다(테스트하기 쉽게).
// 백테스터(stock-backtest/server/backtest.js)의 runBacktest·runCombo와 같은 규칙으로 "지금 들고 있어야 하나"를 구한다:
//   신호는 닫힌 봉의 종가로 판단하고, 체결은 다음 봉 시가 — 실거래에서는 '봉이 닫힌 직후 지금'이 그 다음 봉 시가다.
import { INDICATORS, computeIndicator, seriesOf, specKey, specLabel } from './indicators.mjs';

const OPS = {
  '<': (a, b) => a < b,
  '>': (a, b) => a > b,
  crossBelow: (a, b, pa, pb) => pa >= pb && a < b,
  crossAbove: (a, b, pa, pb) => pa <= pb && a > b
};
const OP_LABELS = { '<': '<', '>': '>', crossBelow: '아래로 돌파', crossAbove: '위로 돌파' };
const isSpec = x => x && typeof x === 'object' && x.type;

export const INTERVALS = { '1h': { sec: 3600, label: '1시간봉', bars: 1000 }, '4h': { sec: 14400, label: '4시간봉', bars: 800 }, '1d': { sec: 86400, label: '1일봉', bars: 600 } };

function buildConditions(conds, bars, cache){
  const resolve = spec => {
    if (!INDICATORS[spec.type]) throw new Error(`알 수 없는 지표: ${spec.type}`);
    const key = specKey(spec);
    if (!cache.has(key)) cache.set(key, computeIndicator(spec, bars));
    return seriesOf(spec, cache.get(key));
  };
  return (conds || []).map(c => {
    if (!OPS[c.op]) throw new Error(`알 수 없는 비교 연산: ${c.op}`);
    const left = resolve(c.left), right = isSpec(c.right) ? resolve(c.right) : Number(c.right);
    if (!isSpec(c.right) && !Number.isFinite(right)) throw new Error('비교 값이 숫자가 아닙니다');
    const at = i => typeof right === 'number' ? right : right[i];
    const label = `${specLabel(c.left)} ${OP_LABELS[c.op]} ${isSpec(c.right) ? specLabel(c.right) : right}`;
    const test = i => {
      const a = left[i], b = at(i);
      if (a == null || b == null) return false;
      if (c.op.startsWith('cross')){
        if (i === 0) return false;
        const pa = left[i - 1], pb = at(i - 1);
        if (pa == null || pb == null) return false;
        return OPS[c.op](a, b, pa, pb);
      }
      return OPS[c.op](a, b);
    };
    return { label, test };
  });
}
const combine = (conds, logic) => !conds.length ? () => false : logic === 'or' ? i => conds.some(c => c.test(i)) : i => conds.every(c => c.test(i));

/* 전략 하나를 봉 처음부터 다시 돌려 본다. hold[i] = 봉 i가 닫힌 뒤(=봉 i+1 동안) 들고 있어야 하면 1.
   runBacktest의 루프와 같은 순서다: ① 앞 봉의 주문을 이 봉 시가에 체결 ② 손절·익절(봉 안 저가·고가, 둘 다 닿으면 손절) ③ 종가로 신호.
   why[i]는 그 봉에서 상태를 바꾼 이유(매수 조건 글, 'signal'·'maxBars'·'stopLoss'·'takeProfit'). */
export function replay(bars, strat, { noStops = false } = {}){
  const { buy = [], sell = [], buyLogic = 'and', sellLogic = 'and', maxBars = 0 } = strat;
  const stopLossPct = noStops ? 0 : Number(strat.stopLossPct) || 0, takeProfitPct = noStops ? 0 : Number(strat.takeProfitPct) || 0;
  if (!buy.length) throw new Error('매수 조건이 필요합니다');
  if (!sell.length && !(stopLossPct > 0) && !(takeProfitPct > 0) && !(maxBars > 0)) throw new Error('매도 조건, 손절/익절, 최대 보유 중 하나가 필요합니다');
  const cache = new Map(), buyC = buildConditions(buy, bars, cache), sellC = buildConditions(sell, bars, cache);
  const buyTest = combine(buyC, buyLogic), sellTest = combine(sellC, sellLogic);
  const hold = new Uint8Array(bars.length), why = new Array(bars.length).fill('');
  let pos = null, pending = null;
  for (let i = 0; i < bars.length; i++){
    const b = bars[i];
    if (pending){ pos = pending === 'buy' ? { entryIdx: i, entryPrice: b.o } : null; pending = null; }
    if (pos){
      const stop = stopLossPct > 0 ? pos.entryPrice * (1 - stopLossPct / 100) : null, take = takeProfitPct > 0 ? pos.entryPrice * (1 + takeProfitPct / 100) : null;
      if (stop != null && b.l <= stop){ pos = null; why[i] = 'stopLoss'; }
      else if (take != null && b.h >= take){ pos = null; why[i] = 'takeProfit'; }
    }
    const timeUp = pos && maxBars > 0 && i - pos.entryIdx + 1 >= maxBars;
    const buyNow = buyTest(i), sellNow = sellC.length && sellTest(i);
    if (!pos && buyNow){ pending = 'buy'; why[i] = buyC.filter(c => c.test(i)).map(c => c.label).join(' / '); }
    else if (pos && (sellNow || timeUp)){ pending = 'sell'; why[i] = sellNow ? 'signal' : 'maxBars'; }
    hold[i] = pending ? (pending === 'buy' ? 1 : 0) : pos ? 1 : 0;
  }
  return { hold, why, conditions: { buy: buyC.map(c => c.label), sell: sellC.map(c => c.label) } };
}

/* 비트코인 조건(gate) — 구성 전략 하나의 매수에 붙는다: 매수 신호가 난 봉의 종가 시점에 KRW-BTC 수익률(지금 종가 ÷ n봉 전 종가 − 1)이 min 이상일 때만 산다.
   gate: { min, bars, check(t) → { ok, ret } } — check는 부르는 쪽이 넣는다(BTC 봉·한 번 내린 판정을 기억). check가 없으면 사지 않는다(안전한 쪽).
   못 산 신호는 그 보유 구간(매도 조건이 올 때까지)을 통째로 건너뛴다 — 같은 구간에서 나중에 조건이 맞아도 사지 않는다. 판정은 매수 신호 봉에서 한 번만 */
export function btcRet(btc, t, n){
  let lo = 0, hi = (btc || []).length - 1;
  while (lo <= hi){ const mid = (lo + hi) >> 1; if (btc[mid].t === t) return mid >= n && btc[mid - n].c > 0 ? btc[mid].c / btc[mid - n].c - 1 : null; if (btc[mid].t < t) lo = mid + 1; else hi = mid - 1; }
  return null;
}
function gateHold(bars, hold, gate){
  const out = Uint8Array.from(hold), skipped = [];
  let ok = true;
  for (let i = 0; i < bars.length; i++){
    if (hold[i] && (i === 0 || !hold[i - 1])){ const g = typeof gate.check === 'function' ? gate.check(bars[i].t) : { ok: false, ret: null }; ok = !!g.ok; if (!ok) skipped.push({ t: bars[i].t, ret: g.ret }); }
    if (hold[i] && !ok) out[i] = 0;
  }
  return { hold: out, skipped };
}
/* 구성 전략마다 돌린 결과 — 비트코인 조건이 붙은 것은 건너뛴 구간을 뺀 보유(hold)와 원래 보유(raw)·건너뛴 신호(skipped) */
function memberRuns(bars, entry){
  return entry.members.map(m => { const r = replay(bars, m.strategy, { noStops: true }); if (!m.gate) return { ...r, raw: r.hold, skipped: [] };
    const g = gateHold(bars, r.hold, m.gate); return { ...r, raw: r.hold, hold: g.hold, skipped: g.skipped }; });
}
/* 켜 둔 전략 손보기(설정값) — 이격도 매수 기준을 dispBuy로, 켈트너 상단 돌파 매수에 비트코인 조건을. 원래 전략은 그대로 두고 고친 사본을 낸다.
   dispHold(봉 수, 0이면 그대로): 이격도로 산 것은 평균(이격도 100)에 와도 팔지 않고 그만큼 들고 판다.
   stopLoss(%, 0이면 없음): 실제로 산 값에서 이만큼 내리면 판다(전략 전체 — 혼합의 구성 전략에는 손절을 걸지 않으므로 여기서 건다) */
export function tune(entry, { dispBuy, btcMin, btcBars, dispHold = 0, stopLoss = 0 }){
  if (!entry.members) return entry;
  const members = entry.members.map(m => {
    const disp = (m.strategy.buy || []).some(c => c.left && c.left.type === 'disparity' && c.op === 'crossBelow');
    const buy = (m.strategy.buy || []).map(c => c.left && c.left.type === 'disparity' && c.op === 'crossBelow' ? { ...c, right: dispBuy } : c);
    const kel = buy.some(c => c.left && c.left.type === 'price' && c.op === 'crossAbove' && isSpec(c.right) && c.right.type === 'keltner' && (c.right.output || 'upper') === 'upper');
    const hold = disp && dispHold > 0;
    let name = String(m.name || '').replace(/이격도 95 매수/, `이격도 ${dispBuy} 매수`);
    if (hold) name = name.replace(/\/ \d+ 매도$/, `/ ${dispHold}시간 뒤 매도`);
    name += kel ? ` · BTC ${btcBars}봉 ${btcMin >= 0 ? '+' : ''}${btcMin}% 이상` : '';
    return { ...m, name, strategy: { ...m.strategy, buy, ...(hold ? { sell: [], maxBars: dispHold } : {}) }, ...(kel ? { gate: { min: btcMin / 100, bars: btcBars } } : {}) };
  });
  const name = members.map(m => m.name).join(entry.mode === 'and' ? ' ∧ ' : ' ∨ ') + (stopLoss > 0 ? ` · 손절 -${stopLoss}%` : '');
  return { ...entry, members, tuned: true, name, ...(stopLoss > 0 ? { stopLossPct: stopLoss } : {}) };
}

/* 등록된 전략(단일 또는 혼합)의 보유 상태. 혼합은 구성 전략을 각각 돌린 뒤(손절·익절 없이 — runCombo와 같다) 봉마다 합친다.
   and: 모두 보유 중일 때만 / or: 하나라도 보유 중이면. skipped: 비트코인 조건으로 건너뛴 매수 신호 */
export function holdOf(bars, entry){
  if (entry.members){
    if (!['and', 'or'].includes(entry.mode)) throw new Error('혼합 방식은 and 또는 or');
    if (entry.members.length < 2) throw new Error('혼합하려면 전략이 2개 이상 필요합니다');
    const rs = memberRuns(bars, entry);
    const hold = new Uint8Array(bars.length);
    for (let i = 0; i < bars.length; i++) hold[i] = (entry.mode === 'and' ? rs.every(r => r.hold[i]) : rs.some(r => r.hold[i])) ? 1 : 0;
    // 보유로 바뀐 이유 — 그 봉에서 보유인 구성 전략의 이름(방금 조건이 맞은 것은 그 조건도)
    const EXIT = ['signal', 'maxBars', 'stopLoss', 'takeProfit'];
    return { hold, why: i => !hold[i] ? '' : rs.map((r, j) => r.hold[i] ? `${entry.members[j].name || `전략 ${j + 1}`}${r.why[i] && !EXIT.includes(r.why[i]) ? `(${r.why[i]})` : ''}` : '').filter(Boolean).join(entry.mode === 'and' ? ' 그리고 ' : ' / '),
      conditions: { buy: rs.map(r => `(${r.conditions.buy.join(' & ')})`), sell: rs.map(r => `(${r.conditions.sell.join(' & ')})`) }, skipped: rs.flatMap(r => r.skipped) };
  }
  const r = replay(bars, entry.strategy);
  return { hold: r.hold, why: i => r.why[i], conditions: r.conditions, skipped: [] };
}

/* 닫힌 봉까지 보고 지금 상태를 정한다.
   hold: 지금 들고 있어야 하나 · fresh: 방금 닫힌 봉에서 바뀌었나(늦은 매수를 막는 데 쓴다) · since: 바뀐 봉의 시각 · price: 그 봉 종가(신호 가격) */
export function desired(bars, entry){
  const n = bars.length;
  if (n < 2) return { hold: false, fresh: false, since: null, price: null, reason: '', bar: n ? bars[n - 1].t : null, ready: false };
  const h = holdOf(bars, entry), last = n - 1;
  let k = last;
  while (k > 0 && h.hold[k - 1] === h.hold[last]) k--;
  const flipped = k > 0;   // 창 안에서 한 번도 안 바뀌었으면 창 앞의 상태를 모른다 — 보유로 나와도 '방금'이 아니다
  const w = h.why(k);
  return { hold: !!h.hold[last], fresh: flipped && k === last, since: flipped ? bars[k].t : null, price: bars[k].c, bar: bars[last].t,
    reason: h.hold[last] ? (w && !['signal', 'maxBars', 'stopLoss', 'takeProfit'].includes(w) ? w : h.conditions.buy.join(' & ')) : ({ maxBars: '최대 보유 봉 수를 채움', stopLoss: '손절선에 닿음', takeProfit: '익절선에 닿음' }[w] || h.conditions.sell.join(' & ') || '매도 조건'),
    skip: h.skipped.find(s => s.t === bars[last].t) || null,   // 방금 닫힌 봉의 매수 신호를 비트코인 조건으로 건너뛰었다
    ready: true };
}

/* 직접 산 것(조건과 상관없이 산 것)을 전략이 이어받았나 — 산 때의 상태(그때 마지막으로 닫힌 봉)부터 한 번이라도 '보유'였으면 그때부터 전략대로 판다.
   이어받기 전에는 전략이 '보유 아님'이어도 팔지 않는다(사자마자 팔지 않게) */
export function adoptedSince(bars, entry, buySec){
  const step = INTERVALS[entry.interval].sec, h = holdOf(bars, entry).hold;
  return bars.some((b, i) => h[i] && b.t + step > buySec - step);
}
/* 판매 조건 고르기 — 등록된 전략(혼합이면 구성 전략마다)의 매도 조건을 같은 것끼리 하나로. 직접 산 것에 골라 붙인다.
   rule: { id, interval, sell, sellLogic, label } — 장부에 그대로 복사해 둔다(등록부가 바뀌어도 산 때 고른 조건으로 판다) */
// 버튼에 쓸 쉬운 말 — 모양을 아는 조건만. 모르는 모양은 지표 이름 그대로
const sideOf = x => isSpec(x) ? `${x.type}${x.output ? `.${x.output}` : ''}` : String(x);
const EASY = {
  'price|crossBelow|keltner.middle': () => '켈트너 중심선 아래로 내려가면',
  'disparity|crossAbove|100': c => `${c.left.period || 20}봉 평균 위로 돌아오면`,
  'bb.percentB|crossAbove|1': () => '볼린저 상단을 넘으면',
  'bb.percentB|crossAbove|0.5': () => '볼린저 중심선을 넘으면',
  'bb.percentB|crossBelow|0.5': () => '볼린저 중심선 아래로 내려가면',
  'ibs|>|0.8': () => 'IBS 0.8 넘게 마감하면',
  'rsi|crossAbove|70': c => `RSI(${c.left.period}) 70을 넘으면`,
  'rsi|>|70': c => `RSI(${c.left.period}) 70 위에서 마감하면`,
  'price|>|sma': c => `${c.right.period}봉 평균 위에서 마감하면`,
  'cci|crossBelow|0': () => 'CCI 0 아래로 내려가면',
  'obv.obv|crossBelow|obv.ma': c => `OBV가 ${c.right.period}봉 평균 아래로 내려가면`
};
const easyOf = (c, fallback) => (EASY[`${sideOf(c.left)}|${c.op}|${sideOf(c.right)}`] || (() => fallback))(c);
export function exitRules(strategies){
  const out = [], seen = new Set();
  for (const s of strategies) (s.members ? s.members.map(m => m.strategy) : [s.strategy]).forEach((st, j) => {
    if (!st || !(st.sell || []).length) return;
    const sig = JSON.stringify([s.interval, st.sell, st.sellLogic || 'and']); if (seen.has(sig)) return; seen.add(sig);
    const label = buildConditions(st.sell, [], new Map()).map((c, k) => easyOf(st.sell[k], c.label)).join(st.sellLogic === 'or' ? ' 또는 ' : ' 그리고 ');
    out.push({ id: `${s.id}~${j}`, interval: s.interval, sell: st.sell, sellLogic: st.sellLogic || 'and', label: `${s.interval === '1h' ? '' : `${INTERVALS[s.interval].label} · `}${label}` });
  });
  return out;
}
/* 고른 판매 조건이 산 뒤 닫힌 봉에서 맞았나 — 처음 맞은 봉. 산 때 걸쳐 있던 봉(산 뒤에 닫힌 봉)부터 본다 */
export function ruleExit(bars, rule, buySec){
  const step = INTERVALS[rule.interval].sec, test = combine(buildConditions(rule.sell, bars, new Map()), rule.sellLogic);
  for (let i = 0; i < bars.length; i++) if (bars[i].t + step > buySec && test(i)) return { at: bars[i].t, price: bars[i].c };
  return null;
}
/* 봉이 닫히기 전 — 아직 닫히지 않은 봉(live)이 지금 값으로 닫힌다면 조건이 어떻게 되나. 기준선(켈트너 등)도 그 봉을 넣고 다시 계산한다.
   buy: 닫힌 봉까지는 보유 아님인데 지금 값으로 닫히면 매수 신호 · sell: 보유인데 지금 값으로 닫히면 매도 */
export function earlyOf(bars, live, entry){
  const closed = desired(bars, entry), next = live ? desired([...bars, live], entry) : closed;
  return { buy: !closed.hold && next.hold && next.fresh, sell: closed.hold && !next.hold, reason: next.reason, closed, next };
}

/* ---------- 감시: 지금 무엇을 기다리고, 얼마나 남았나 ---------- */
// 조건 하나를 "값이 어느 선을 위로/아래로 넘으면"으로 푼다. 가격으로 바꿔 말할 수 있으면 level(그 선의 값들 — 그래프에 긋는다), 아니면 value(지표 숫자 그대로).
//   가격 vs 가격 위에 그리는 지표(켈트너 상단 등) → 그 지표가 선 · 이격도(n) vs k → n봉 평균의 k% · 볼린저 %B vs k → 하단 + k × (상단 − 하단)
const LEVEL_NAMES = {
  keltner: { upper: () => '켈트너 상단', middle: () => '켈트너 중심선', lower: () => '켈트너 하단' },
  bb: { upper: () => '볼린저 상단', middle: () => '볼린저 중심선', lower: () => '볼린저 하단' },
  donchian: { upper: p => `${p.period}봉 최고가`, lower: p => `${p.period}봉 최저가`, middle: p => `${p.period}봉 고저 중간` },
  sma: { value: p => `${p.period}봉 평균` }, ema: { value: p => `${p.period}봉 지수평균` }
};
const paramsOf = spec => ({ ...INDICATORS[spec.type].params, ...spec });
const outOf = spec => INDICATORS[spec.type].outputs ? spec.output || INDICATORS[spec.type].outputs[0] : 'value';
const levelName = spec => { const f = (LEVEL_NAMES[spec.type] || {})[outOf(spec)]; return f ? f(paramsOf(spec)) : specLabel(spec); };
const isLevel = spec => isSpec(spec) && spec.type !== 'price' && !!(LEVEL_NAMES[spec.type] || {})[outOf(spec)];
function condView(c, bars, cache){
  const series = spec => { const key = specKey(spec); if (!cache.has(key)) cache.set(key, computeIndicator(spec, bars)); return seriesOf(spec, cache.get(key)); };
  const last = bars.length - 1, close = bars[last].c, up = c.op === '>' || c.op === 'crossAbove', cross = c.op.startsWith('cross');
  const L = isSpec(c.left) ? series(c.left) : null, R = isSpec(c.right) ? series(c.right) : null, rNum = isSpec(c.right) ? null : Number(c.right);
  const a = L[last], b = R ? R[last] : rNum, met = a != null && b != null && (up ? a > b : a < b);
  let level = null;   // { name, values } — 가격이 넘어야 하는 선
  if (c.left.type === 'price' && isLevel(c.right)) level = { name: levelName(c.right), values: R, above: up };
  else if (isLevel(c.left) && isSpec(c.right) && c.right.type === 'price') level = { name: levelName(c.left), values: L, above: !up };
  else if (c.left.type === 'disparity' && rNum != null){ const m = series({ type: 'sma', period: paramsOf(c.left).period }); level = { name: rNum === 100 ? `${paramsOf(c.left).period}봉 평균` : `${paramsOf(c.left).period}봉 평균의 ${rNum}%`, values: m.map(v => v == null ? null : v * rNum / 100), above: up }; }
  else if (c.left.type === 'bb' && outOf(c.left) === 'percentB' && rNum != null){ const u = series({ ...c.left, output: 'upper' }), lo = series({ ...c.left, output: 'lower' });
    level = { name: rNum === 0 ? '볼린저 하단' : rNum === 1 ? '볼린저 상단' : rNum === 0.5 ? '볼린저 중심선' : `볼린저 %B ${rNum}`, values: u.map((v, i) => v == null ? null : lo[i] + rNum * (v - lo[i])), above: up }; }
  if (level && level.values[last] != null) return { kind: 'level', name: level.name, above: level.above, cross, met, now: close, target: level.values[last], gap_pct: (level.values[last] / close - 1) * 100, values: level.values };
  return { kind: 'value', name: specLabel(c.left), above: up, cross, met, now: a, target: b, target_name: R ? specLabel(c.right) : null };
}
/* 비트코인 조건이 붙은 매수의 기준선 값(켈트너 상단 등) — 마지막 닫힌 봉에서. 건너뛴 돌파를 알릴 때 쓴다 */
export function gatedBuyLevel(bars, entry){
  const m = (entry.members || []).find(x => x.gate), c = m && (m.strategy.buy || []).find(x => isSpec(x.right) && x.left.type === 'price');
  if (!c) return null;
  const v = condView(c, bars, new Map());
  return v.kind === 'level' ? { name: v.name, target: v.target } : null;
}
/* 고른 판매 조건(rule)을 감시 중 줄로 — 가격선으로 풀 수 있으면 level(그래프에 긋는다), 아니면 value. need: 'any'(하나만 되면) | 'all' */
export function ruleView(bars, rule){
  const cache = new Map();
  return { conds: rule.sell.map(c => condView(c, bars, cache)), need: rule.sellLogic === 'or' || rule.sell.length <= 1 ? 'any' : 'all' };
}
/* 등록 전략 하나를 이 봉들로 본 지금 상태와, 상태가 바뀌려면 남은 조건.
   hold: 전략상 지금 들고 있는 구간인가 · parts: 구성 전략마다 { name, hold, conds } — 들고 있지 않으면 매수 조건, 들고 있으면 매도 조건
   need: 'any'(하나만 되면) | 'all'(모두 돼야) — 지금 상태가 바뀌려면 parts의 조건 중 얼마나 돼야 하나 · wait: 그 조건을 봐야 하는 parts */
export function watchOf(bars, entry){
  const d = desired(bars, entry), last = bars.length - 1;
  const members = entry.members ? entry.members.map(m => ({ name: m.name, strategy: m.strategy })) : [{ name: entry.name, strategy: entry.strategy }];
  const cache = new Map();
  const runs = entry.members ? memberRuns(bars, entry) : [replay(bars, entry.strategy)];
  // skipped: 비트코인 조건으로 건너뛴 보유 구간 안 — 매도 조건(중심선 이탈)이 온 뒤 새 신호부터 다시 본다
  const step = INTERVALS[entry.interval] ? INTERVALS[entry.interval].sec : 3600;
  const parts = members.map((m, j) => { const r = runs[j], hold = !!r.hold[last], skipped = !hold && !!(r.raw && r.raw[last]), s = m.strategy, look = hold || skipped;
    // 매도가 시간으로만 정해진 구성 전략(이격도 72시간 등) — 들고 있으면 언제 파는지(산 봉 시가 + maxBars 봉)
    let timeExit = null;
    if (look && s.maxBars > 0 && !(s.sell || []).length){ const h = r.raw || r.hold; let k = last; while (k > 0 && h[k - 1]) k--; timeExit = { at: bars[k].t + (s.maxBars + 1) * step, bars: s.maxBars }; }
    return { name: m.name, hold, skipped, timeExit, gate: (entry.members && entry.members[j].gate) || null, logic: (look ? s.sellLogic : s.buyLogic) === 'or' ? 'any' : 'all', conds: ((look ? s.sell : s.buy) || []).map(c => condView(c, bars, cache)) }; });
  // 혼합: or는 하나라도 보유면 보유, and는 모두 보유여야 보유
  const or = !entry.members || entry.mode === 'or';
  const wait = d.hold ? parts.filter(p => p.hold) : parts.filter(p => !p.hold);
  const need = !entry.members ? 'any' : d.hold ? (or ? 'all' : 'any') : (or ? 'any' : 'all');
  return { ...d, close: bars[last].c, parts, wait, need };
}

// 등록 전략 검사 — 틀린 지표·연산이 있으면 던진다
export function checkEntry(entry){
  // id에는 쉼표·공백을 쓰지 않는다(설정에 쉼표로 나눠 적는다)
  if (!entry || !/^[a-z0-9][a-z0-9:+._-]{1,100}$/.test(String(entry.id || ''))) throw new Error(`전략 id가 맞지 않아요: ${entry && entry.id}`);
  if (!INTERVALS[entry.interval]) throw new Error(`${entry.id}: 봉 단위는 ${Object.keys(INTERVALS).join('·')} 중 하나`);
  const bars = Array.from({ length: 320 }, (_, i) => { const c = 100 + Math.sin(i / 7) * 10 + i * 0.05; return { t: i * 3600, o: c - 0.3, h: c + 1, l: c - 1, c, v: 10 + (i % 5) }; });
  holdOf(bars, entry);
  return true;
}

/* ---------- 돈 계산 ---------- */
// 주문 가격은 호가창의 값을 그대로 쓴다(호가 단위에 이미 맞는다) — 가격을 직접 계산해 넣지 않는다
export const floor8 = v => Math.floor(v * 1e8 + 1e-6) / 1e8;
export const MIN_ORDER = 5000;   // 원화 마켓 최소 주문 금액
/* 살 수 있는 가장 높은 값 — 신호가 + 허용 슬리피지와 신호가 + 호가 한 칸 중 큰 것(값이 싼 코인은 한 칸이 허용치보다 커서 한 칸만 올라도 못 사게 된다) */
export const buyCap = (signal, slipPct, tick = 0) => Math.max(signal * (1 + slipPct / 100), signal + (tick > 0 ? tick : 0));
export const overCap = (ask, signal, slipPct, tick = 0) => { const cap = buyCap(signal, slipPct, tick); return ask - cap > cap * 1e-9; };

/* 이번에 살 금액(수수료 빼고 코인에 들어가는 돈).
   굴릴 금액(budget)이 있으면 복리: 지금 굴리는 돈 = 굴릴 금액 + 지금까지 판 손익. 그 돈을 칸 수(maxPos)로 나눈 만큼씩 사되, 이미 들어가 있는 돈(deployed)을 뺀 남은 돈을 넘지 않는다.
   수수료까지 합쳐 한 칸을 넘지 않게 금액에서 수수료 몫을 뺀다 — 그래서 들어간 돈을 다 더해도 굴릴 금액 + 손익을 넘지 않는다.
   굴릴 금액이 없으면 한 번에 살 금액(orderKrw) 그대로(수수료는 그 위에 붙는다). */
export function sizeOf({ budget = 0, orderKrw = 0, maxPos = 1, realized = 0, deployed = 0, fee = 0.0005 }){
  if (!(budget > 0)) return { compound: false, krw: Math.floor(orderKrw), equity: orderKrw * maxPos, free: null };
  const equity = budget + realized, free = Math.max(0, equity - deployed);
  return { compound: true, krw: Math.max(0, Math.floor(Math.min(equity / maxPos, free) / (1 + fee))), equity, free };
}

/* 거래들을 '한 번 사고판 것'으로 묶는다(장부 순서 = 시간 순서). 같은 자리(모드·전략·코인)에서 매수가 열고, 더 사기는 합치고, 판 수량이 산 수량에 닿으면 닫는다.
   앞부분이 잘려 매수 없이 시작하는 매도는 그것만으로 닫힌 묶음. closed: 다 팔았나 */
export function tripsOf(trades){
  const open = new Map(), out = [];
  for (const t of trades){
    const k = `${t.mode}|${t.sid}|${t.market}`, v = Number(t.volume) || 0;
    let tr = open.get(k);
    if (!tr){ tr = { key: k, mode: t.mode, sid: t.sid, name: t.name, market: t.market, buys: [], sells: [], bought: 0, sold: 0, closed: false }; out.push(tr); if (t.side === 'bid') open.set(k, tr); }
    if (t.side === 'bid'){ tr.buys.push(t); tr.bought += v; }
    else { tr.sells.push(t); tr.sold += v; if (!tr.buys.length || tr.sold >= tr.bought * (1 - 1e-6)){ tr.closed = true; open.delete(k); } }
  }
  return out;
}
export const heldText = ms => { const m = Math.max(0, Math.round(ms / 60000)), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d}일${h % 24 ? ` ${h % 24}시간` : ''}` : h ? `${h}시간${m % 60 && h < 6 ? ` ${m % 60}분` : ''}` : `${m}분`; };
/* 체결 묶음 → 평균가·수량·금액. fills: [{ price, volume, funds? }] */
export function fillOf(fills){
  const volume = fills.reduce((a, f) => a + Number(f.volume), 0), funds = fills.reduce((a, f) => a + (f.funds != null ? Number(f.funds) : Number(f.price) * Number(f.volume)), 0);
  return { volume, funds, price: volume > 0 ? funds / volume : 0 };
}

/* 끝난 거래(매도)들의 성과. trades: 장부의 거래 줄 */
export function statsOf(trades){
  const sells = trades.filter(t => t.side === 'ask' && t.ret_pct != null);
  const wins = sells.filter(t => t.pnl > 0);
  return { closed: sells.length, wins: wins.length, win_rate: sells.length ? wins.length / sells.length * 100 : null,
    avg_ret: sells.length ? sells.reduce((a, t) => a + t.ret_pct, 0) / sells.length : null, realized: sells.reduce((a, t) => a + (t.pnl || 0), 0),
    fees: trades.reduce((a, t) => a + (t.fee || 0), 0), fallbacks: trades.filter(t => /market/.test(t.how || '') && /limit/.test(t.how || '')).length };
}

/* 손익 곡선 줄이기 — 그래프는 120점까지만. 오래된 쪽을 하루 한 점으로 줄이고도 넘으면 고르게 솎는다(마지막 점은 남긴다) */
export function thin(points, max = 120){
  if (points.length <= max) return points;
  const day = t => String(t).slice(0, 10), out = [], cut = points.length - Math.floor(max / 2);
  for (let i = 0; i < points.length; i++){
    if (i >= cut || i === points.length - 1 || day(points[i].t) !== day(points[i + 1].t)) out.push(points[i]);
  }
  if (out.length <= max) return out;
  const step = (out.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => out[Math.round(i * step)]);
}

/* ---------- 글 ---------- */
export const won = n => `${n < 0 ? '-' : ''}${Math.round(Math.abs(n)).toLocaleString('ko-KR')}원`;
export const signed = n => `${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.round(Math.abs(n)).toLocaleString('ko-KR')}원`;
export const pct = (n, d = 2) => n == null || !Number.isFinite(n) ? '-' : `${n > 0 ? '+' : ''}${n.toFixed(d)}%`;
/* 이름 + 을/를 — 받침이 있으면 을. 한글이 아니면(영문 코드) 을 */
export const eul = w => { const c = String(w).charCodeAt(String(w).length - 1); return `${w}${c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 === 0 ? '를' : '을'}`; };
/* 평단·수량 — 반올림하지 않고(업비트 앱과 같게) 1,000원 아래 평단은 소수 둘째 자리까지 */
const trim = (v, d) => Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d });
export const avgText = p => p >= 1000 ? trim(p, 0) : p >= 1 ? trim(p, 2) : Number(p).toPrecision(4);
export const qtyText = v => trim(v, v >= 1 ? 2 : 8);
export const priceText = p => p >= 100 ? Math.round(p).toLocaleString('ko-KR') : p >= 1 ? p.toFixed(2) : p.toPrecision(4);
export const kst = (t, withDate = true) => { const d = new Date(new Date(t).getTime() + 9 * 3600e3), p = n => String(n).padStart(2, '0'); return `${withDate ? `${d.getUTCMonth() + 1}/${d.getUTCDate()} ` : ''}${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
export const coinOf = market => String(market).replace(/^KRW-/, '');
