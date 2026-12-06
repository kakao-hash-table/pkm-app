#!/usr/bin/env node
// 업비트 퀀트 — 등록된 전략으로 업비트 원화 마켓에서 사고판다. 결과는 JSON 한 줄.
// 목록(피드)
//   signals      지금 조건이 맞은 것(매수: 방금 닫힌 봉에서 신호가 난 것만 · 매도: 들고 있는 것 중 매도 조건이 온 것)
//   watch        감시 중 — 켜 둔 전략 × 코인마다 지금 값과 남은 조건(얼마 더 오르거나 내리면 사고파는지), 값과 조건 선을 그린 그래프
//   status       누적 손익(그래프)·계좌·마지막 확인 · positions  들고 있는 것 · trades  거래 내역 · strategies  등록된 전략 · account  연결 확인 줄
// 워크플로우
//   order --side=bid|ask --sid --market --bar [--mode]   조건을 다시 확인하고 지정가 주문(매수는 매도 1호가, 매도는 매수 1호가) → pid
//   settle --pid                                        체결 확인. 정한 시간 안에 다 체결되지 않으면 취소하고 시장가로 마저(매수는 허용 슬리피지 안에서만, 매도는 늘)
//   sell-now --mode --sid --market [--answer=sell]      들고 있는 것을 지금 시장가로 팔기(한 번 묻는다)
//   buy-now(buy-more) --mode --sid --market [--answer=…]   조건과 상관없이 지금 사기·더 사기. 새로 살 때는 판매 조건을 고른다(등록된 전략의 매도 조건)
//   early        조건 충족 중 — 아직 닫히지 않은 봉이 지금 값으로 닫히면 매수 신호가 나는 것(봉마다 한 번 알림)
//   toggle --sid                                        전략 켜고 끄기 · doctor  업비트 연결·권한 확인(실제 주문 없음)
// 공통 설정: --disp-hold=72(이격도로 산 것을 들고 있을 시간, 0 = 평균 오면 팔기) --stop-loss=20(산 값에서 % 내리면 팔기, 0 = 없음) --live=true|false --markets=줄들 --strategies=id,id --budget=2000000(굴릴 금액 — 적으면 복리) --order-krw=10000 --max-positions=5 --slippage=0.5 --wait=20
// 테스트용: --profile=폴더 --now=ISO --cache=폴더 --api=http://127.0.0.1:포트 --poll=ms
// 저장: <프로필>/_플러그인/.data/upbit-quant/ledger.json(장부 — 포지션·거래·손익 곡선. 비밀값은 없다, 프로필과 함께 동기화) · 봉 캐시는 이 컴퓨터의 ~/.pkm-app/cache/upbit-quant/
// 모의(paper)와 실제(live)는 장부에서 따로 센다. '실제 돈으로 사기'는 새로 사는 것만 정한다 — 이미 실제로 산 것은 꺼도 실제로 판다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as E from './engine.mjs';
import { client, API, STEP_SEC } from './upbit.mjs';
import { STRATEGIES, META } from './strategies.mjs';

const args = Object.fromEntries(process.argv.slice(3).map(a => a.match(/^--([^=]+)=([\s\S]*)$/)).filter(Boolean).map(m => [m[1], m[2]]));
const NOW = args.now && !Number.isNaN(Date.parse(args.now)) ? Date.parse(args.now) : Date.now();
const AT = new Date(NOW).toISOString(), NOW_SEC = Math.floor(NOW / 1000);
const fail = msg => { throw Object.assign(new Error(msg), { user: true }); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = (v, d, lo, hi) => { const n = Number(String(v ?? '').replace(/[,\s원%초개]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.min(hi, Math.max(lo, n)) : d; };
const dec = v => Number(v).toFixed(8).replace(/\.?0+$/, '');   // 주문에 넣는 숫자 글(지수 표기 없이)

/* ---------- 설정 ---------- */
const DEFAULT_MARKETS = ['KRW-BTC', 'KRW-ETH', 'KRW-XRP', 'KRW-ADA', 'KRW-XLM'];
const LIVE = args.live === 'true', MODE = LIVE ? 'live' : 'paper', MODE_LABEL = { live: '실제', paper: '모의' };
const listOf = v => String(v || '').split(/[\n,]/).map(x => x.trim()).filter(Boolean);
const MARKETS = (() => { const m = [...new Set(listOf(args.markets).map(x => x.toUpperCase()).map(x => x.startsWith('KRW-') ? x : `KRW-${x}`).filter(x => /^KRW-[A-Z0-9]{1,15}$/.test(x)))].slice(0, 20); return m.length ? m : DEFAULT_MARKETS; })();
// 켜 둔 전략 손보기(설정) — '켈트너 ∨ 이격도'의 이격도 매수 기준, 켈트너 돌파 매수의 비트코인 조건. 이전부터 들고 있던 것(rules 없음)은 원래 규칙으로 판다
const DISP_BUY = num(args['disp-buy'], 93, 50, 100), BTC_MIN = num(args['btc-min'], 0.7, -50, 50), BTC_BARS = Math.round(num(args['btc-bars'], 168, 1, 900));
// 이격도로 산 것을 들고 있을 시간(시간, 0이면 평균 오면 팔기)과 손절(%, 0이면 없음) — 백테스트(stock-backtest research/exit-study)에서 72시간이 평균 오면 팔기보다 나았다
const DISP_HOLD = Math.round(num(args['disp-hold'], 72, 0, 500)), STOP_LOSS = num(args['stop-loss'], 20, 0, 90);
const TUNED = new Set(['or:keltner-breakout_period20_mult2.5+disparity']);
const REG0 = new Map(STRATEGIES.map(s => [s.id, s]));
const REG = new Map(STRATEGIES.map(s => [s.id, TUNED.has(s.id) ? E.tune(s, { dispBuy: DISP_BUY, btcMin: BTC_MIN, btcBars: BTC_BARS, dispHold: DISP_HOLD, stopLoss: STOP_LOSS }) : s]));
const RULES = E.exitRules(STRATEGIES);   // 직접 살 때 고를 수 있는 판매 조건
const ACTIVE = [...new Set(listOf(args.strategies))].filter(id => REG.has(id));
const ORDER_KRW = num(args['order-krw'], 10000, 0, 100000000), MAX_POS = Math.round(num(args['max-positions'], 5, 1, 50)), BUDGET = num(args.budget, 0, 0, 10000000000);
// 이번에 살 금액 — 굴릴 금액을 적었으면 복리((굴릴 금액 + 판 손익) ÷ 칸 수), 아니면 한 번에 살 금액
const sizing = (db, mode) => E.sizeOf({ budget: BUDGET, orderKrw: ORDER_KRW, maxPos: MAX_POS, fee: FEE,
  realized: E.statsOf(db.trades.filter(t => t.mode === mode)).realized, deployed: Object.values(db.positions).filter(p => p.mode === mode).reduce((a, p) => a + p.cost, 0) });
const SLIP = num(args.slippage, 0.5, 0, 5), WAIT = num(args.wait, 20, 1, 120), POLL = num(args.poll, 1500, 10, 5000);
const FEE = 0.0005;   // 원화 마켓 수수료(모의 거래 계산용. 실제 거래는 업비트가 알려 준 수수료를 쓴다)
const LATE = 0.25;    // 봉이 닫히고 봉 길이의 이만큼이 지나면 그 매수 신호는 늦은 것으로 본다(1시간봉 15분)

const here = path.dirname(fileURLToPath(import.meta.url));
const profile = args.profile ? path.resolve(args.profile) : path.resolve(here, '..', '..', '..');   // <프로필>/_플러그인/upbit-quant/scripts
const DATA = path.join(profile, '_플러그인', '.data', 'upbit-quant'), LEDGER = path.join(DATA, 'ledger.json'), LOCK = path.join(DATA, 'ledger.lock');
const CACHE = args.cache ? path.resolve(args.cache) : path.join(os.homedir(), '.pkm-app', 'cache', 'upbit-quant');
let up;   // main에서 만든다 — 주소가 틀리면 여기서 던지고, 그 말을 결과로 돌려준다

/* ---------- 장부 ---------- */
const readJSON = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeAtomic(f, t){
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = path.join(path.dirname(f), `.${path.basename(f)}.${process.pid}.tmp`);
  try { fs.writeFileSync(tmp, t); fs.renameSync(tmp, f); } finally { fs.rmSync(tmp, { force: true }); }
}
const EMPTY = () => ({ v: 1, positions: {}, pending: {}, trades: [], skipped: [], skips: {}, equity: { paper: [], live: [] }, checked: null });
function load(){
  if (!fs.existsSync(LEDGER)) return EMPTY();
  const db = readJSON(LEDGER);
  if (!db || typeof db !== 'object') fail('장부(ledger.json)를 읽지 못했어요. 동기화 충돌이 있는지 봐 주세요');   // 돈이 걸린 기록이라 빈 장부로 덮어쓰지 않는다
  return { ...EMPTY(), ...db, equity: { paper: [], live: [], ...(db.equity || {}) } };
}
/* 목록 스크립트와 주문 단계가 동시에 돌 수 있다 — 읽고 고쳐 쓰는 동안만 잠근다(네트워크를 기다리는 동안은 잡지 않는다) */
function withLedger(fn){
  fs.mkdirSync(DATA, { recursive: true });
  for (let i = 0; ; i++){
    try { fs.mkdirSync(LOCK); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 30000) fs.rmSync(LOCK, { recursive: true, force: true }); } catch {}
      if (i > 300) fail('장부가 잠겨 있어요. 잠시 뒤 다시 해 주세요');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try { const db = load(), r = fn(db); writeAtomic(LEDGER, JSON.stringify(db, null, 1) + '\n'); return r; }
  finally { fs.rmSync(LOCK, { recursive: true, force: true }); }
}
const keyOf = (mode, sid, market) => `${mode}|${sid}|${market}`;
const nameOf = sid => (REG.get(sid) || {}).name || sid;
const short = (s, n = 28) => s.length > n ? `${s.slice(0, n - 1)}…` : s;

/* ---------- 봉(이 컴퓨터에 캐시) ---------- */
async function barsOf(market, interval){
  const want = E.INTERVALS[interval].bars, step = STEP_SEC[interval], f = path.join(CACHE, `${market}-${interval}.json`);
  const cached = (readJSON(f) || {}).bars || [];
  if (cached.length >= 2 && cached[cached.length - 1].t + 2 * step > NOW_SEC) return cached.filter(b => b.t + step <= NOW_SEC);   // 마지막으로 닫힌 봉까지 이미 있다
  const since = cached.length >= want / 2 ? cached[cached.length - 1].t - 3 * step : 0;   // 겹쳐 받아 이어 붙인다
  const got = await up.candles(market, interval, { want, since, now: NOW });
  const byT = new Map(cached.map(b => [b.t, b])); for (const b of got) byT.set(b.t, b);
  const bars = [...byT.values()].sort((a, b) => a.t - b.t).slice(-want);
  if (got.length){ try { writeAtomic(f, JSON.stringify({ bars })); } catch {} }
  return bars;
}
let NAMES = null;
async function coinName(market){
  if (!NAMES){
    const f = path.join(CACHE, 'markets.json'), c = readJSON(f);
    if (c && NOW - Date.parse(c.at) < 86400000 && NOW >= Date.parse(c.at)) NAMES = c.names;
    else { try { NAMES = Object.fromEntries((await up.markets()).filter(m => String(m.market).startsWith('KRW-')).map(m => [m.market, m.korean_name])); writeAtomic(f, JSON.stringify({ at: AT, names: NAMES })); } catch { NAMES = (c && c.names) || {}; } }
  }
  return NAMES[market] || E.coinOf(market);
}
async function bestOf(market){
  const ob = await up.orderbook([market]), u = ob && ob[0] && ob[0].orderbook_units && ob[0].orderbook_units[0];
  if (!u || !(u.ask_price > 0) || !(u.bid_price > 0)) fail(`${E.coinOf(market)} 호가를 받지 못했어요`);
  return { ask: u.ask_price, bid: u.bid_price };
}
/* 호가 단위 — 못 받으면 0(허용 슬리피지만 쓴다) */
async function tickOf(market){
  try { const r = await up.instruments([market]), t = Number(r && r[0] && r[0].tick_size); return t > 0 ? t : 0; } catch { return 0; }
}
const slipText = (signal, tick) => tick > signal * SLIP / 100 ? `허용 ${SLIP}% 또는 호가 한 칸 ${tick >= 1 ? tick.toLocaleString('ko-KR') : String(tick)}원` : `허용 ${SLIP}%`;
const lateSec = (d, interval) => NOW_SEC - (d.bar + STEP_SEC[interval]);   // 신호 봉이 닫힌 뒤 지난 시간

/* 들고 있는 것을 지금 팔아야 하나 — 전략이 '보유 아님'이거나, 실제 매수가 기준 손절·익절·최대 보유에 닿았다 */
function exitOf(pos, entry, d, cur, bars){
  if (!entry) return '전략이 등록부에서 빠져 정리해요';
  if (!d.ready) return '';
  if (pos.manual && bars && !E.adoptedSince(bars, entry, Date.parse(pos.at) / 1000)) return '';   // 직접 산 것 — 전략이 보유 신호를 낸 뒤부터 전략대로
  if (!d.hold) return d.reason || '매도 조건';
  const s = entry.strategy || entry;   // 혼합 전략은 전략 자체에 손절이 붙는다(tune)
  if (s.stopLossPct > 0 && cur != null && cur <= pos.price * (1 - s.stopLossPct / 100)) return `손절선(-${s.stopLossPct}%)에 닿음`;
  if (s.takeProfitPct > 0 && cur != null && cur >= pos.price * (1 + s.takeProfitPct / 100)) return `익절선(+${s.takeProfitPct}%)에 닿음`;
  if (s.maxBars > 0 && (NOW_SEC - Date.parse(pos.at) / 1000) / STEP_SEC[entry.interval] >= s.maxBars) return `최대 보유(${s.maxBars}봉)를 채움`;
  return '';
}
/* 이 코인에 쓸 전략 — 비트코인 조건이 붙었으면 BTC 봉과 한 번 내린 판정(장부 gates)을 넣은 사본. 판정은 닫힌 봉에서만 적어 둔다(다시 계산하지 않는다 —
   나중에 BTC 봉을 못 받아도 판정이 바뀌어 엉뚱하게 팔지 않게). btc: 다른 BTC 봉(지금 봉을 붙인 것 — 조건 충족 중 미리 보기) */
const GATE = { btc: null, memo: null, dirty: false };
async function btcBars(){
  if (GATE.btc == null){ try { GATE.btc = await barsOf('KRW-BTC', '1h'); } catch { GATE.btc = []; } }
  return GATE.btc;
}
async function entryFor(sid, market, pos, btc){
  const e = pos && !pos.rules && TUNED.has(sid) ? REG0.get(sid) : REG.get(sid);
  if (!e || !e.members || !e.members.some(m => m.gate)) return e;
  const series = btc || await btcBars(); GATE.memo ||= { ...(load().gates || {}) };
  const check = gate => t => {
    const k = `${market}|${t}`; if (GATE.memo[k]) return GATE.memo[k];
    const r = E.btcRet(series, t, gate.bars); if (r == null) return { ok: false, ret: null };
    const res = { ok: r >= gate.min, ret: r };
    if (t + STEP_SEC[e.interval] <= NOW_SEC){ GATE.memo[k] = { ...res, at: AT }; GATE.dirty = true; }
    return res;
  };
  return { ...e, members: e.members.map(m => m.gate ? { ...m, gate: { ...m.gate, check: check(m.gate) } } : m) };
}
const btcText = r => r == null ? 'BTC 값을 구하지 못했어요' : `BTC ${BTC_BARS}봉 수익률 ${E.pct(r * 100)}`;
/* 지금 팔아야 하나 — 직접 살 때 고른 판매 조건(pos.exit)이 있으면 그것으로, 없으면 전략으로. d·iv: 신호 항목에 쓸 봉(id·마감 시각) */
async function exitFor(pos, entry, cur){
  if (pos.exit){
    const bars = await barsOf(pos.market, pos.exit.interval), hit = E.ruleExit(bars, pos.exit, Date.parse(pos.at) / 1000), last = bars[bars.length - 1];
    return { why: hit ? `판매 조건: ${pos.exit.label}` : '', d: { ready: true, hold: !hit, bar: last ? last.t : 0, price: last ? last.c : null }, iv: pos.exit.interval };
  }
  const bars = entry ? await barsOf(pos.market, entry.interval) : null;
  const d = entry ? E.desired(bars, entry) : { ready: true, hold: false, bar: Math.floor(NOW_SEC / 3600) * 3600 - 3600, price: null };
  return { why: exitOf(pos, entry, d, cur, bars), d, iv: entry && entry.interval };
}
async function priceMap(markets){
  const out = {}; if (!markets.length) return out;
  try { for (const t of await up.ticker([...new Set(markets)])) out[t.market] = t.trade_price; } catch {}
  return out;
}

/* ---------- 체결 마무리: 주문 하나(pending)를 끝까지 본다 ---------- */
const filled = o => ({ fills: (o && Array.isArray(o.trades) ? o.trades : []).map(t => ({ price: Number(t.price), volume: Number(t.volume), funds: Number(t.funds) })), fee: Number((o && o.paid_fee) || 0) });
async function orderBy(p){
  try { return await up.getOrder(p.uuid ? { uuid: p.uuid } : { identifier: p.pid }); }
  catch (e) { if (e.code === 'order_not_found') return null; throw e; }   // 주문이 들어가지 않았다
}
async function waitOrder(p, ms, done = o => !o || ['done', 'cancel'].includes(o.state)){
  const t0 = Date.now(); let o = await orderBy(p);
  while (!done(o) && Date.now() - t0 < ms){ await sleep(POLL); o = await orderBy(p); }
  return o;
}
/* wait: 지정가를 기다릴 시간(초) · chase: 덜 체결된 매수를 시장가로 마저 살지(늦게 발견한 주문은 사지 않는다). 매도는 늘 시장가로 마저 판다 */
async function finish(p, { wait, chase }){
  const entry = REG.get(p.sid), notes = [], uuids = [];
  let fills = [], fee = 0, how = 'limit', dust = false;
  if (p.mode === 'paper'){
    if (p.side === 'bid' && !chase) notes.push('체결 확인이 끊겨 사지 않은 것으로 봐요');
    else { const b = await bestOf(p.market), price = p.side === 'bid' ? b.ask : b.bid, volume = p.side === 'bid' ? E.floor8(p.krw / price) : p.volume;
      fills = [{ price, volume, funds: price * volume }]; fee = price * volume * FEE; }
    how = 'paper';
  } else if (p.immediate){   // 지금 팔기 — 시장가 주문 하나
    const o = await waitOrder(p, 15000); if (o) uuids.push(o.uuid);
    ({ fills, fee } = filled(o)); how = 'market';
    if (o && o.state === 'wait') fail('시장가 주문이 아직 끝나지 않았어요. 다음 확인 때 다시 봐요');   // 장부에 남겨 두고 다음에 마저 본다
  } else {
    let o = await waitOrder(p, wait * 1000);
    if (o && o.state === 'wait'){   // 다 체결되지 않았다 — 남은 것을 취소한다
      try { await up.cancel(o.uuid); } catch (e) { if (e.code === 'network') throw e; }   // 그 사이 체결됐거나 이미 취소됐으면 거절된다 — 아래에서 주문 상태를 다시 본다
      o = await waitOrder({ ...p, uuid: o.uuid }, 8000);
      if (o && o.state === 'wait') fail('주문 취소를 확인하지 못했어요. 업비트에서 미체결 주문을 확인해 주세요');
    }
    if (o) uuids.push(o.uuid);
    ({ fills, fee } = filled(o));
    const got = E.fillOf(fills), best = await bestOf(p.market), tick = p.side === 'bid' ? await tickOf(p.market) : 0;
    let left = false;   // 덜 체결돼 남은 것이 있나
    const body = p.side === 'bid'
      ? (() => { const rest = Math.floor(p.krw - got.funds);
          if (rest < E.MIN_ORDER) return null;
          left = true;
          if (!chase){ notes.push('늦게 확인한 주문이라 나머지는 사지 않았어요'); return null; }
          const ref = p.signal_price ?? p.ref_price, refName = p.signal_price != null ? '신호가' : '주문할 때 값';
          if (ref > 0 && E.overCap(best.ask, ref, SLIP, tick)){ notes.push(`값이 ${refName}보다 ${E.pct((best.ask / ref - 1) * 100)} 올라(${slipText(ref, tick)}) 나머지는 사지 않았어요`); return null; }
          return { market: p.market, side: 'bid', ord_type: 'price', price: String(rest), identifier: `${p.pid}m` }; })()
      : (() => { const rest = E.floor8(p.volume - got.volume);
          if (rest <= 0) return null;
          left = true;
          if (rest * best.bid < E.MIN_ORDER){ dust = true; notes.push(`남은 ${dec(rest)}개는 최소 주문 금액(5,000원)보다 적어 팔지 못했어요`); return null; }
          return { market: p.market, side: 'ask', ord_type: 'market', volume: dec(rest), identifier: `${p.pid}m` }; })();
    if (left){   // 시장가로 마저. 앞서 넣은 시장가 주문이 있었는지도 본다(넣다가 끊겼을 수 있다 — 같은 identifier로 찾는다)
      let o2 = null;
      if (body){
        try { o2 = await up.order(body); }
        catch (e) { if (!e.unsure && e.code !== 'duplicated_identifier') notes.push(`시장가 주문을 넣지 못했어요: ${e.message}`); }
      }
      o2 = await waitOrder({ pid: `${p.pid}m`, uuid: o2 && o2.uuid }, body ? 15000 : 0);   // 시장가 매수는 잔돈이 남으면 cancel로 끝난다 — 체결은 trades로 본다
      if (o2 && o2.state === 'wait') fail('시장가 주문이 아직 끝나지 않았어요. 다음 확인 때 다시 봐요');
      if (o2){ const f2 = filled(o2); uuids.push(o2.uuid); if (f2.fills.length) how = fills.length ? 'limit+market' : 'market'; fills = [...fills, ...f2.fills]; fee += f2.fee; }
    }
  }
  const got = E.fillOf(fills), coin = E.coinOf(p.market), key = keyOf(p.mode, p.sid, p.market);
  return withLedger(db => {
    delete db.pending[p.pid];
    if (!(got.volume > 0)){
      const reason = notes[0] || (p.side === 'bid' ? '지정가가 체결되지 않아 사지 않았어요' : '체결되지 않았어요. 다음 확인 때 다시 팔아요');
      if (p.side === 'bid') skip(db, p, reason);
      return { none: true, reason, side: p.side };
    }
    const t = { id: p.pid, at: AT, side: p.side, sid: p.sid, name: nameOf(p.sid), market: p.market, mode: p.mode, price: got.price, volume: got.volume, funds: got.funds, fee, how, bar: p.bar,
      ...(p.immediate || p.manual || /^직접/.test(p.why || '') ? { manual: true } : {}), signal_price: p.signal_price ?? null, slip_pct: p.signal_price ? (got.price / p.signal_price - 1) * 100 : null, why: p.why || '', uuids, notes };
    if (p.side === 'bid'){
      const old = p.add ? db.positions[key] : null;
      if (old){   // 더 사기 — 같은 포지션에 합친다(평균 단가·수량·들어간 돈). 산 시각·신호는 처음 것 그대로(최대 보유는 처음 산 때부터 센다)
        const volume = E.floor8(old.volume + got.volume);
        Object.assign(old, { price: (old.price * old.volume + got.funds) / volume, volume, cost: old.cost + got.funds + fee, adds: (old.adds || 0) + 1, added_at: AT });
        t.add = true; t.after = { volume, price: old.price, cost: old.cost };
      } else db.positions[key] = { mode: p.mode, sid: p.sid, market: p.market, interval: entry ? entry.interval : p.interval, volume: got.volume, cost: got.funds + fee, price: got.price, at: AT, bar: p.bar, signal_price: p.signal_price ?? null, rules: 2, ...(p.manual ? { manual: true } : {}), ...(p.exit ? { exit: p.exit } : {}) };
    } else {
      const pos = db.positions[key];
      if (pos){
        const part = Math.min(1, got.volume / pos.volume), cost = pos.cost * part;
        t.pnl = got.funds - fee - cost; t.ret_pct = cost > 0 ? t.pnl / cost * 100 : null; t.held_h = (NOW - Date.parse(pos.at)) / 3600e3; t.entry_price = pos.price;
        if (part > 1 - 1e-6) delete db.positions[key];
        else { pos.volume = E.floor8(pos.volume - got.volume); pos.cost -= cost; if (dust) pos.stuck = 'min'; }   // 남은 자투리가 최소 주문 금액보다 적으면 자동으로는 못 판다
      }
    }
    db.trades.push(t); db.trades = db.trades.slice(-2000);
    return { trade: t, coin };
  });
}
function skip(db, p, reason){
  db.skips[`${keyOf(p.mode, p.sid, p.market)}|${p.bar}`] = AT;
  for (const k of Object.keys(db.skips)) if (NOW - Date.parse(db.skips[k]) > 14 * 86400000) delete db.skips[k];
  db.skipped.push({ at: AT, side: p.side, sid: p.sid, name: nameOf(p.sid), market: p.market, mode: p.mode, bar: p.bar, reason }); db.skipped = db.skipped.slice(-200);
}
const REFRESH = { settings_patch: {} };   // 장부가 바뀌었다 — 설정은 그대로 두고 이 플러그인의 목록(손익·들고 있는 것·거래 내역)을 바로 다시 가져오게 한다
const HOW = { limit: '지정가로 체결', 'limit+market': '지정가 일부 + 나머지 시장가', market: '시장가로 체결', paper: '모의 체결' };
// 휴대폰 알림 한 줄 — 무엇을 얼마에 사고팔았는지(팔 때는 손익)
function noticeOf(r){
  const t = r.trade, buy = t.side === 'bid', tag = t.mode === 'paper' ? '(모의) ' : '';
  return { title: `${tag}${r.coin} ${buy ? (t.add ? '추가 매수' : '매수') : '매도'} 체결`, text: [buy ? `${E.won(t.funds)}어치` : t.pnl != null ? `${E.signed(t.pnl)} (${E.pct(t.ret_pct)})` : E.won(t.funds), `평균 ${E.priceText(t.price)}원`, HOW[t.how]].join(' · ') };
}
function report(r){
  if (r.none && r.side === 'ask') fail(`아직 팔지 못했어요 — ${r.reason}`);   // 멈춘 것으로 보이게(다음 봉이 닫히면 다시 판다)
  if (r.none) return { summary: r.reason, verdict: { tone: 'ok', title: '사지 않았어요', text: r.reason }, ...REFRESH };
  const t = r.trade, buy = t.side === 'bid', tag = t.mode === 'paper' ? '(모의) ' : '';
  const title = buy ? `${tag}${r.coin} ${E.won(t.funds)}어치를 ${t.add ? '더 ' : ''}샀어요` : `${tag}${E.eul(r.coin)} 팔았어요 · ${t.pnl != null ? `${E.signed(t.pnl)} (${E.pct(t.ret_pct)})` : E.won(t.funds)}`;
  const text = [`평균 ${E.priceText(t.price)}원 × ${dec(t.volume)}개`, t.after ? `합쳐서 ${E.qtyText(t.after.volume)}개 · 평단 ${E.avgText(t.after.price)}원 · 들어간 돈 ${E.won(t.after.cost)}` : '', HOW[t.how], `수수료 ${E.won(t.fee)}`, t.slip_pct != null ? `신호가 대비 ${E.pct(t.slip_pct)}` : '', ...t.notes].filter(Boolean).join(' · ');
  return { summary: title, verdict: { tone: 'ok', title, text }, outcome: { title: buy ? '샀어요' : '팔았어요', text: '' }, ...REFRESH, notify: noticeOf(r),
    findings: t.uuids.map(u => ({ where: `주문 ${u}`, title: '업비트 주문 번호', text: '업비트 앱의 거래 내역에서 같은 주문을 볼 수 있어요' })) };
}
/* 끝맺지 못한 주문(스크립트가 중간에 죽었거나 주문이 들어갔는지 몰랐던 것)을 정리한다. 방금 넣은 주문은 체결 단계가 보고 있으니 건드리지 않는다 */
async function reconcile(only){
  const db = load(), out = [];
  for (const p of Object.values(db.pending)){
    const mine = only && keyOf(p.mode, p.sid, p.market) === only;
    if (!mine && NOW - Date.parse(p.at) < (WAIT + 120) * 1000) continue;
    try { out.push(await finish(p, { wait: 0, chase: false })); } catch (e) { out.push({ error: e.message }); }
  }
  return out;
}

/* ---------- 목록 ---------- */
async function signals(){
  const warn = [], late = await reconcile().catch(e => { warn.push(e.message); return []; });
  for (const r of late) if (r.trade) r.coin = await coinName(r.trade.market);
  const found = late.filter(r => r.trade).map(noticeOf);   // 끊겼던 주문을 지금 찾아 정리했다 — 체결된 것이 있으면 알린다
  const alerts = [];   // 비트코인 조건으로 건너뛴 켈트너 돌파
  const db = load(), items = [], busy = new Set(Object.values(db.pending).map(p => keyOf(p.mode, p.sid, p.market)));
  const cur = await priceMap(Object.values(db.positions).map(p => p.market));
  const item = async (side, mode, entry, sid, market, d, why) => ({
    id: `${side}|${mode}|${sid}|${market}|${d.bar}`, title: `${await coinName(market)} ${side === 'bid' ? '매수' : '매도'} 신호`, tags: [MODE_LABEL[mode]],
    meta: [short(nameOf(sid)), entry ? `${E.INTERVALS[entry.interval].label} ${E.kst((d.bar + STEP_SEC[entry.interval]) * 1000)} 마감` : '', side === 'bid' ? `신호가 ${E.priceText(d.price)}원` : ''].filter(Boolean),
    detail: [{ kind: '조건', text: why }], at: AT, vars: { side, mode, sid, market, bar: String(d.bar) } });
  for (const [key, pos] of Object.entries(db.positions)){   // 매도 — 들고 있는 것 전부(꺼 둔 전략·다른 모드 것도)
    if (pos.stuck || busy.has(key)) continue;
    try {
      const entry = await entryFor(pos.sid, pos.market, pos);
      const { why, d, iv } = await exitFor(pos, entry, cur[pos.market]);
      if (why) items.push(await item('ask', pos.mode, iv ? { ...(entry || {}), interval: iv } : entry, pos.sid, pos.market, d, why));
    } catch (e) { warn.push(`${E.coinOf(pos.market)}: ${e.message}`); }
  }
  for (const sid of ACTIVE){   // 매수 — 켜 둔 전략 × 볼 코인, 방금 닫힌 봉에서 신호가 난 것만
    for (const market of MARKETS){
      const key = keyOf(MODE, sid, market);
      if (db.positions[key] || busy.has(key)) continue;
      try {
        const entry = await entryFor(sid, market, null), bars = await barsOf(market, entry.interval), d = E.desired(bars, entry);
        // 비트코인 조건으로 건너뛴 켈트너 돌파 — 봉마다 한 번 기록(코인·시각·그때의 BTC 수익률). 같은 봉에 다른 신호(이격도)로 사면 기록하지 않는다
        if (d.skip && !d.hold && !db.skips[`${key}|${d.bar}`]){ const sk = d.skip, lv = E.gatedBuyLevel(bars, entry), need = `기준 ${BTC_MIN >= 0 ? '+' : ''}${BTC_MIN}% 이상`;
          withLedger(x => skip(x, { side: 'bid', sid, market, mode: MODE, bar: d.bar }, `${E.kst((d.bar + STEP_SEC[entry.interval]) * 1000)} 켈트너 상단 돌파를 건너뛰었어요 — ${btcText(sk.ret)} (${need})`));
          // 사지 않아도 돌파는 알린다(휴대폰) — 봉마다 한 번(위 기록과 같은 자리로 막는다)
          alerts.push({ title: `${await coinName(market)} 켈트너 상단 돌파 — 사지 않았어요`, text: `종가 ${E.priceText(bars[bars.length - 1].c)}원${lv ? ` · ${lv.name} ${E.avgText(lv.target)}원` : ''} · ${btcText(sk.ret)}(${need})` }); }
        if (d.hold && d.fresh && lateSec(d, entry.interval) <= STEP_SEC[entry.interval] * LATE && !db.skips[`${key}|${d.bar}`]) items.push(await item('bid', MODE, entry, sid, market, d, d.reason));
      } catch (e) { warn.push(`${E.coinOf(market)}: ${e.message}`); }
    }
  }
  withLedger(d => { d.checked = { at: AT, strategies: ACTIVE.length, markets: MARKETS.length, mode: MODE, warn: warn.slice(0, 3) }; });
  const note = !ACTIVE.length ? "켜 둔 전략이 없어요. '전략' 탭에서 켜 주세요" : `${E.kst(NOW)} 확인 · 전략 ${ACTIVE.length}개 × 코인 ${MARKETS.length}개 · ${MODE_LABEL[MODE]} 거래${warn.length ? ` · 확인 못 한 것: ${warn[0]}` : ''}`;
  const tell = [...found, ...alerts];
  return { items, note, ...(tell.length ? { notify: { title: tell.length > 1 ? (alerts.length && !found.length ? `켈트너 상단 돌파 ${tell.length}건 — 사지 않았어요` : `알림 ${tell.length}건`) : tell[0].title, text: tell.map(n => tell.length > 1 ? `${n.title} ${n.text}` : n.text).join(' / ') } } : {}) };
}

function modeSummary(db, mode, cur){
  const trades = db.trades.filter(t => t.mode === mode), pos = Object.values(db.positions).filter(p => p.mode === mode), st = E.statsOf(trades);
  const unreal = pos.reduce((a, p) => a + (cur[p.market] != null ? cur[p.market] * p.volume * (1 - FEE) - p.cost : 0), 0);
  return { trades, pos, st, unreal, pnl: st.realized + unreal };
}
async function status(){
  const db0 = load(), cur = await priceMap(Object.values(db0.positions).map(p => p.market)), cap = BUDGET > 0 ? BUDGET : ORDER_KRW * MAX_POS, items = [];
  const db = withLedger(d => {   // 손익 곡선에 점 하나 — 10분에 한 번, 또는 거래가 생겼을 때
    for (const mode of ['live', 'paper']){
      const s = modeSummary(d, mode, cur), eq = d.equity[mode], last = eq[eq.length - 1];
      if (!s.trades.length && !s.pos.length) continue;
      if (!last || NOW - Date.parse(last.t) >= 9 * 60000 || last.n !== s.trades.length) eq.push({ t: AT, pnl: Math.round(s.pnl), n: s.trades.length });
      d.equity[mode] = E.thin(eq, 1500);
    }
    return d;
  });
  for (const mode of ['live', 'paper']){
    const s = modeSummary(db, mode, cur);
    if (mode !== MODE && !s.trades.length && !s.pos.length) continue;
    const eq = E.thin(db.equity[mode], 120), ret = cap > 0 ? s.pnl / cap * 100 : null;
    items.push({ id: `pnl-${mode}`, title: `${MODE_LABEL[mode]} 거래 누적 손익 ${E.signed(s.pnl)} (${E.pct(ret)})`, tags: [mode === MODE ? '지금 모드' : '지난 기록'],
      meta: [`판 것 ${E.signed(s.st.realized)}`, `들고 있는 것 ${E.signed(s.unreal)}`, `${BUDGET > 0 ? '굴릴 금액' : '운용 한도'} ${E.won(cap)} 기준`, s.st.closed ? `끝난 거래 ${s.st.closed}건 · 승률 ${Math.round(s.st.win_rate)}% · 평균 ${E.pct(s.st.avg_ret)}` : '끝난 거래 없음'],
      ...(eq.length >= 2 ? { chart: { label: `${MODE_LABEL[mode]} 거래 누적 손익`, unit: '원', signed: true, points: eq.map(p => ({ t: p.t, v: p.pnl })) } } : {}),
      detail: [...(mode === MODE ? [{ kind: '다음에 살 금액', text: (z => z.compound ? `${E.won(z.krw)} — 지금 굴리는 돈 ${E.won(z.equity)}(굴릴 금액 ${E.won(BUDGET)} ${E.signed(z.equity - BUDGET)})을 ${MAX_POS}칸으로 나눠요. 이익이 나면 다음에 더 많이, 손실이 나면 더 적게 사요${z.free < z.equity / MAX_POS ? ` · 지금 남은 돈 ${E.won(z.free)}` : ''}` : `${E.won(z.krw)} — 한 번에 살 금액 그대로예요. 복리로 굴리려면 설정에서 '굴릴 금액'을 적어요`)(sizing(db, mode)) }] : []),
        { kind: '보는 법', text: eq.length >= 2 ? `수익률은 ${BUDGET > 0 ? '굴릴 금액' : '운용 한도(한 번에 살 금액 × 동시에 가질 수 있는 수)'} 대비예요. 수수료는 뺀 숫자예요${s.st.fallbacks ? ` · 지정가가 덜 체결돼 시장가로 마저 한 거래 ${s.st.fallbacks}건` : ''}` : '거래가 쌓이면 여기에 손익 그래프가 생겨요' }] });
  }
  if (up.hasKeys){
    try {
      const krw = (await up.accounts()).find(a => a.currency === 'KRW') || { balance: 0, locked: 0 };
      items.push({ id: 'account', title: `업비트 원화 잔고 ${E.won(Number(krw.balance) + Number(krw.locked))}`, meta: [`주문 가능 ${E.won(Number(krw.balance))}`, Number(krw.locked) > 0 ? `주문에 묶인 ${E.won(Number(krw.locked))}` : ''].filter(Boolean) });
    } catch (e) { items.push({ id: 'account', title: '업비트 계정을 확인하지 못했어요', tags: ['오류'], meta: [e.message] }); }
  } else items.push({ id: 'account', title: '업비트 계정 정보가 아직 없어요', meta: ['설정에서 Access key와 Secret key를 넣으면 잔고가 보여요', '모의 거래는 키 없이도 돼요'] });
  const c = db.checked;
  items.push({ id: 'checked', title: c ? `마지막 조건 확인 ${E.kst(c.at)}` : '아직 조건을 확인하지 않았어요', meta: c ? [`전략 ${c.strategies}개 × 코인 ${c.markets}개`, `${MODE_LABEL[c.mode]} 거래`, ...(c.warn || [])] : ["'할 일' 탭의 목록을 가져오면 확인해요"], ...(c && (c.warn || []).length ? { tags: ['오류'] } : {}) });
  return { items, note: LIVE ? '실제 돈으로 사고 있어요' : "모의 거래예요. 실제로 사려면 설정에서 '실제 돈으로 사기'를 켜요" };
}
async function positions(){
  const db = load(), list = Object.values(db.positions), cur = await priceMap(list.map(p => p.market)), items = [];
  for (const p of list.sort((a, b) => String(b.at).localeCompare(String(a.at)))){
    const c = cur[p.market], value = c != null ? c * p.volume : null, pnl = value != null ? value * (1 - FEE) - p.cost : null;
    // 나눠 샀으면 산 것마다(이 포지션을 연 뒤의 매수) — 평단이 어떻게 나왔는지 보이게
    const entry = await entryFor(p.sid, p.market, p), waiting = p.manual && !p.exit && entry && !E.adoptedSince(await barsOf(p.market, entry.interval), entry, Date.parse(p.at) / 1000);
    const buys = p.adds ? db.trades.filter(t => t.side === 'bid' && t.mode === p.mode && t.sid === p.sid && t.market === p.market && t.at >= p.at) : [];
    items.push({ id: keyOf(p.mode, p.sid, p.market), tone: pnl > 0 ? 'up' : pnl < 0 ? 'down' : '', title: `${await coinName(p.market)} ${pnl != null ? `${E.signed(pnl)} (${E.pct(pnl / p.cost * 100)})` : ''}`.trim(), tags: [MODE_LABEL[p.mode], ...(waiting || p.exit ? ['직접 삼'] : []), ...(p.stuck ? ['직접 정리 필요'] : [])],
      meta: [`평단 ${E.avgText(p.price)}원${c != null ? ` → 지금 ${E.priceText(c)}원` : ''}`, `${E.qtyText(p.volume)}개${value != null ? ` · 평가 ${E.won(value)}` : ''}`, `${E.kst(p.at)}부터${p.adds ? ` · ${p.adds + 1}번 나눠 삼` : ''}`, short(nameOf(p.sid))],
      detail: [...(p.stuck ? [{ kind: '알림', text: '평가액이 최소 주문 금액(5,000원)보다 적어 자동으로 팔 수 없어요. 업비트에서 직접 정리해 주세요' }] : []),
        ...(p.exit ? [{ kind: '판매 조건', text: `${p.exit.label} — 산 뒤 봉이 닫힐 때 이 조건이 되면 팔아요. 언제든 [지금 팔기]로 직접 팔 수 있어요` }] : []),
        ...(waiting ? [{ kind: '직접 산 것', text: '조건과 상관없이 산 것이에요. 전략이 보유 신호를 낸 뒤부터 매도 조건이 오면 팔아요. 그 전에는 [지금 팔기]로 직접 팔아요' }] : []),
        ...(buys.length > 1 ? [{ kind: '산 것', text: `${buys.map(t => `${E.kst(t.at)} ${E.avgText(t.price)}원 × ${E.qtyText(t.volume)}개 (${E.won(t.funds)})`).join('\n')}\n평단 ${E.avgText(p.price)}원 · 수수료 포함 들어간 돈 ${E.won(p.cost)}` }] : [])],
      at: p.at, vars: { mode: p.mode, sid: p.sid, market: p.market } });
  }
  return { items };
}
/* 거래 내역 — 한 번 사고판 것을 카드 한 장으로(산 것·판 것을 합쳐). 아직 들고 있는 것은 '진행 중'으로 맨 위에.
   tone: up(이익, 빨강)·down(손해, 파랑) — 색만으로 가르지 않게 제목의 부호와 '이익'·'손해' 배지도 붙인다 */
async function trades(){
  const db = load(), trips = E.tripsOf(db.trades.slice(-600)), cur = await priceMap(trips.filter(t => !t.closed).map(t => t.market)), rows = [];
  const sum = (a, f) => a.reduce((n, t) => n + f(t), 0);
  for (const tr of trips){
    const pos = !tr.closed && db.positions[tr.key], coin = await coinName(tr.market), b0 = tr.buys[0], bN = tr.buys[tr.buys.length - 1], sN = tr.sells[tr.sells.length - 1];
    const cost = sum(tr.buys, t => t.funds + (t.fee || 0)), avgBuy = tr.bought > 0 ? sum(tr.buys, t => t.funds) / tr.bought : null, avgSell = tr.sold > 0 ? sum(tr.sells, t => t.funds) / tr.sold : null;
    const c = pos ? cur[tr.market] : null;
    const pnl = pos ? (c != null ? c * pos.volume * (1 - FEE) - pos.cost + sum(tr.sells, t => t.pnl || 0) : null) : tr.sells.some(t => t.pnl != null) ? sum(tr.sells, t => t.pnl || 0) : null;
    const ret = pnl != null && cost > 0 ? pnl / cost * 100 : null, state = pos ? '진행 중' : tr.closed ? '끝' : '장부에서 정리';
    const word = pnl == null ? '' : pnl > 0 ? '이익' : pnl < 0 ? '손해' : '본전';
    const switched = [...tr.buys, ...tr.sells].some(t => t.how === 'limit+market' || (t.how === 'market' && !t.manual));
    const fill = t => `${t.side === 'bid' ? (t.add ? '더 삼' : '삼') : '팖'} ${E.kst(t.at)} ${E.avgText(t.price)}원 × ${E.qtyText(t.volume)}개 (${E.won(t.funds)}) · ${HOW[t.how] || t.how}${t.side === 'ask' && t.pnl != null ? ` · ${E.signed(t.pnl)}` : ''}`;
    const end = pos ? (pos.stuck ? '평가액이 최소 주문 금액보다 적어 업비트에서 직접 정리해야 해요' : '매도 조건이 오면 저절로 팔아요')
      : sN ? `판 이유: ${sN.manual ? '직접 지금 팔기' : sN.why && sN.why !== 'signal' ? sN.why : '매도 조건'}` : '업비트에 코인이 없어 장부에서만 정리했어요';
    rows.push({ at: pos ? '9' : (sN || bN).at, item: { id: `trip-${(b0 || sN).id}`, tone: pnl > 0 ? 'up' : pnl < 0 ? 'down' : '',
      title: `${coin} ${pnl != null ? `${E.signed(pnl)} (${E.pct(ret)})` : ''}`.trim(),
      tags: [MODE_LABEL[tr.mode], state, ...(word ? [word] : []), ...(b0 && /직접 지금 사기/.test(b0.why || '') ? ['직접 삼'] : switched ? ['시장가 전환'] : [])],
      meta: [b0 ? `매수 ${E.kst(b0.at)} · 평단 ${E.avgText(avgBuy)}원${tr.buys.length > 1 ? ` (${tr.buys.length}번)` : ''}` : '매수 기록 없음',
        pos ? (c != null ? `지금 ${E.priceText(c)}원 · 들고 있어요` : '들고 있어요') : sN ? `매도 ${E.kst(sN.at)} · ${E.avgText(avgSell)}원${tr.sells.length > 1 ? ` (${tr.sells.length}번)` : ''}` : '팔지 않고 정리',
        `${E.won(cost)}${b0 && (sN || pos) ? ` · ${E.heldText((pos ? NOW : Date.parse(sN.at)) - Date.parse(b0.at))}` : ''}`, short(tr.name || nameOf(tr.sid), 22)],
      at: (sN || bN).at, detail: [{ kind: '사고판 것', text: [...tr.buys, ...tr.sells].sort((x, y) => String(x.at).localeCompare(String(y.at))).map(fill).join('\n') }, { kind: '요약', text: end }] } });
  }
  for (const s of db.skipped.slice(-50)) rows.push({ at: s.at, item: { id: `s-${s.at}-${s.sid}-${s.market}`, title: `${s.side === 'bid' ? '사지 않음' : '팔지 못함'} ${E.coinOf(s.market)}`, tags: [MODE_LABEL[s.mode], '건너뜀'], meta: [E.kst(s.at), short(s.name || s.sid, 22)], at: s.at, detail: [{ kind: '이유', text: s.reason }] } });
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));   // 진행 중('9')이 맨 위, 나머지는 최근 것부터
  // 위 한 줄 — 끝난 것의 이익·손해 횟수와 합계(지금 모드만, 진행 중은 빼고)
  const done = trips.filter(t => t.closed && t.mode === MODE && t.sells.some(x => x.pnl != null)).map(t => sum(t.sells, x => x.pnl || 0));
  const note = done.length ? `${MODE_LABEL[MODE]} 거래 끝난 것 ${done.length}번 · 이익 ${done.filter(v => v > 0).length} · 손해 ${done.filter(v => v < 0).length} · 합계 ${E.signed(sum(done, v => v))}` : '';
  return { items: rows.slice(0, 150).map(r => r.item), note };
}
const VERDICT = { pass: '검증 통과', partial: '검증 부분 통과', added: '직접 고른 전략' };
function strategies(){
  const db = load(), on = new Set(ACTIVE);
  const items = STRATEGIES.map(s0 => {
    const s = REG.get(s0.id), held = Object.values(db.positions).filter(p => p.sid === s.id).length, st = s.stats || {};
    const conds = s.members ? s.members.map(m => `${m.name}`).join(s.mode === 'and' ? ' 그리고 ' : ' 또는 ') : '';
    return { id: s.id, title: s.name, tags: [on.has(s.id) ? '켜짐' : '꺼짐', ...(s.score != null ? [`${s.grade} · ${Math.round(s.score)}점`] : [])],
      meta: [E.INTERVALS[s.interval].label, VERDICT[s.verdict] || s.verdict, st.expectancyPct != null ? `거래당 ${E.pct(st.expectancyPct)} (${st.n}건)` : '', held ? `보유 ${held}개` : ''].filter(Boolean),
      detail: [{ who: '어떤 전략', text: `${s.idea}${conds && !s.idea.includes(conds) ? ` (${conds})` : ''}` },
        ...(s.tuned ? [{ who: '손본 것', text: `이격도 매수 기준 ${DISP_BUY}(원래 95) · 켈트너 상단 돌파는 BTC ${BTC_BARS}봉(1시간봉) 수익률이 ${BTC_MIN >= 0 ? '+' : ''}${BTC_MIN}% 이상일 때만 사요(그 돌파 봉 종가 시점에 한 번 확인, 못 미치면 중심선 이탈 전까지 건너뜀). 설정에서 바꿔요. 아래 백테스트 숫자에는 이 변경이 들어 있지 않아요. 이전부터 들고 있던 것은 원래 규칙으로 팔아요` }] : []),
        { who: '백테스트', text: st.n == null ? '등록부에 백테스트 숫자가 없어요. 지표 백테스터에서 직접 확인해 주세요' : `${s.verdict === 'added' ? `표본 외 검증의 판정·점수는 없어요(${s.stats_from || '직접 더함'}에서 가져온 숫자). ` : ''}선정에 쓰지 않은 코인 10종목에서 ${st.n}건, 거래당 평균 ${E.pct(st.expectancyPct)}, 평균 보유 ${Number(st.avgDaysHeld).toFixed(1)}일, 평균 최대 낙폭 ${Number(st.avgMddPct).toFixed(1)}% (수수료 ${META.costs.feeBps}bp + 슬리피지 ${META.costs.slippageBps}bp 가정, ${String(META.generatedAt).slice(0, 10)} 기준). 지난 숫자예요 — 앞으로의 수익을 보장하지 않아요` },
        { who: '출처', text: s.source }],
      vars: { sid: s.id } };
  });
  return { items, note: `켜 둔 전략 ${on.size}개 · 등록 ${STRATEGIES.length}개(지표 백테스터 코인 리서치 ${String(META.generatedAt).slice(0, 10)})` };
}
/* 감시 중 — "지금 무엇을 기다리고, 왜 아직 아닌가"에 답한다: 코인마다 지금 값, 조건이 되는 값, 거기까지 남은 폭. 그래프는 최근 종가와 조건 선 */
const MARKS = '①②③④⑤';
async function watch(){
  const db = load(), pairs = [], rows = [];
  for (const sid of ACTIVE) for (const market of MARKETS) pairs.push({ sid, market, pos: db.positions[keyOf(MODE, sid, market)] || null });
  for (const pos of Object.values(db.positions)) if (!pairs.some(x => x.pos === pos)) pairs.push({ sid: pos.sid, market: pos.market, pos });   // 꺼 둔 전략·다른 모드로 들고 있는 것
  let base = null; const warn = [], tick = await priceMap(pairs.map(x => x.market));   // 지금 값은 실시간 시세(못 받으면 닫힌 봉 종가). 조건은 봉이 닫힐 때의 값으로 판단한다
  for (const { sid, market, pos } of pairs){
    try {
      const entry = await entryFor(sid, market, pos); if (!entry) continue;
      const bars = await barsOf(market, entry.interval), w = E.watchOf(bars, entry), name = await coinName(market), step = STEP_SEC[entry.interval], iv = E.INTERVALS[entry.interval].label;
      base ||= { iv, close: (w.bar + step) * 1000, next: (w.bar + 2 * step) * 1000 };
      // own 들고 있다 · fresh 방금 매수 신호가 났다(위 '신호' 목록에 있다) · missed 신호가 났지만 사지 않고 지나갔다 · flat 신호를 기다린다
      const live = w.hold && w.fresh && lateSec(w, entry.interval) <= step * LATE && !db.skips[`${keyOf(MODE, sid, market)}|${w.bar}`];
      const waiting = pos && pos.manual && !pos.exit && !E.adoptedSince(bars, entry, Date.parse(pos.at) / 1000), own = pos && pos.exit;   // own: 직접 고른 판매 조건으로 판다   // 직접 산 것 — 전략이 아직 이어받지 않았다(아래 조건은 전략의 매수 조건)
      const state = pos ? 'own' : live ? 'fresh' : w.hold ? 'missed' : 'flat', verb = waiting ? '전략이 이어받아요' : { own: '팔아요', fresh: '구간이 끝나요', missed: '구간이 끝나요', flat: '사요' }[state];
      // 직접 고른 판매 조건이면 그 조건(그 봉 단위)으로 남은 거리·그래프를 — 아니면 전략의 기다리는 조건으로
      const xb = own ? await barsOf(market, pos.exit.interval) : bars, xv = own ? E.ruleView(xb, pos.exit) : null, xstep = own ? STEP_SEC[pos.exit.interval] : step;
      const now = tick[market] ?? w.close, conds = (own ? xv.conds : w.wait.filter(p => !p.skipped).flatMap(p => p.conds)).map(c => c.kind === 'level' && c.target > 0 ? { ...c, gap_pct: (c.target / now - 1) * 100 } : c), n = conds.length;
      const line = (c, i) => { const m = n > 1 ? `${MARKS[i] || '·'} ` : '';
        if (c.kind === 'level') return c.met ? `${m}${c.name}(${E.priceText(c.target)}원) ${c.above ? '위' : '아래'}에 이미 있어요${c.cross ? ' — 돌아왔다가 다시 넘어야 해요' : ''}`
          : `${m}${E.pct(c.gap_pct, 1)} ${c.above ? '오르면' : '내리면'} ${verb} (${E.priceText(c.target)}원 · ${c.name})`;
        const f = v => Number(v).toFixed(Math.abs(v) < 10 ? 2 : 1);
        return c.met ? `${m}${c.name} 조건은 이미 맞았어요(지금 ${f(c.now)})` : `${m}${c.name} 지금 ${f(c.now)} → ${f(c.target)} ${c.above ? '위로 올라가면' : '아래로 내려가면'} ${verb}`; };
      const timeLines = own ? [] : w.wait.filter(p => p.timeExit).map(p => `${E.kst(p.timeExit.at * 1000)}에 ${verb} (산 신호 봉부터 ${p.timeExit.bars}시간)`);
      const how = n + timeLines.length <= 1 ? '아래가 되면' : own ? (xv.need === 'all' ? '아래가 모두 되면' : '아래 중 하나가 되면') : w.need === 'all' || (w.wait.length === 1 && w.wait[0].logic === 'all') ? '아래가 모두 되면' : w.wait.every(p => p.conds.length <= 1 || p.logic === 'any') ? '아래 중 하나가 되면' : '아래 조건이 맞으면';
      // 비트코인 조건 — 켈트너 돌파를 기다리면 지금 BTC 수익률로 돌파 때 살지, 건너뛴 구간 안이면 언제 다시 보는지
      const btcNow = w.parts.some(p => p.gate) ? E.btcRet(await btcBars(), ((await btcBars()).at(-1) || {}).t, BTC_BARS) : null;
      const gateLines = w.parts.filter(p => p.gate && !p.hold).map(p => p.skipped ? '켈트너: 이번 돌파는 BTC 조건으로 건너뛰었어요 — 중심선 아래로 내려간 뒤 새 돌파부터 다시 봐요'
        : `켈트너 돌파 때 ${btcText(btcNow)} — ${btcNow != null && btcNow >= BTC_MIN / 100 ? '지금이면 사요' : '지금이면 건너뛰어요'}(기준 ${BTC_MIN >= 0 ? '+' : ''}${BTC_MIN}% 이상)`);
      // 시간으로 파는 것(이격도 N시간)과 손절 — 남은 거리 대신 시각·가격으로
      const stopLine = state === 'own' && !own && entry.stopLossPct > 0 ? [`${E.pct(-entry.stopLossPct, 0)} 내리면 손절해요 (${E.priceText(pos.price * (1 - entry.stopLossPct / 100))}원)`] : [];
      const cur = `지금 ${E.priceText(now)}원`;
      const pnl = pos ? (now * pos.volume * (1 - FEE) - pos.cost) / pos.cost * 100 : null;
      const head = own ? `${cur} · 평단 ${E.avgText(pos.price)}원 · 직접 고른 판매 조건 — ${how} 팔아요${pos.exit.interval !== '1h' ? `(${E.INTERVALS[pos.exit.interval].label} 마감 기준)` : ''}`
        : waiting ? `${cur} · 평단 ${E.avgText(pos.price)}원 · 직접 산 것 — ${how} 그때부터 전략대로 팔아요`
        : state === 'own' ? `${cur} · 평단 ${E.avgText(pos.price)}원 · ${how} ${verb}`
        : state === 'missed' ? `${cur} · ${how} ${verb}. 그 뒤 새 신호부터 사요` : state === 'fresh' ? `${cur} · 위 '신호' 목록에 올라왔어요. 자동 시작이 켜져 있으면 곧 주문해요` : `${cur} · ${how} ${verb}`;
      // 지난 신호를 사지 않은 이유 — 건너뛴 기록이 있으면 그 이유, 없으면 그때 주문 단계가 돌지 않은 것
      const why = state === 'missed' ? ((db.skipped.find(s => s.sid === sid && s.market === market && s.bar === w.since && s.mode === MODE) || {}).reason || '그때 자동 시작이 꺼져 있었거나 이 컴퓨터가 확인하지 못했어요') : '';
      const N = 72, off = Math.max(0, xb.length - N), levels = conds.map((c, i) => ({ c, i })).filter(x => x.c.kind === 'level').slice(0, 3);
      const near = Math.min(...conds.filter(c => c.kind === 'level' && !c.met).map(c => Math.abs(c.gap_pct)), Infinity);
      rows.push({ rank: { fresh: 0, own: 1 }[state] ?? 2, near, item: {
        id: `w|${pos ? pos.mode : MODE}|${sid}|${market}`, at: new Date((w.bar + step) * 1000).toISOString(), tone: pnl > 0 ? 'up' : pnl < 0 ? 'down' : '',
        title: state === 'own' ? `${name} · 들고 있어요 ${E.pct(pnl)}` : state === 'fresh' ? `${name} · 방금 매수 신호가 났어요` : state === 'missed' ? `${name} · 지난 매수 신호는 지나갔어요` : `${name} · 매수 신호를 기다려요`,
        tags: [MODE_LABEL[pos ? pos.mode : MODE], ...(waiting || own ? ['직접 삼'] : []), ...(ACTIVE.length > 1 || !ACTIVE.includes(sid) ? [short(nameOf(sid), 24)] : [])],
        vars: { mode: pos ? pos.mode : MODE, sid, market },
        meta: [head, ...(state === 'fresh' ? [`조건: ${w.reason}`] : [...timeLines, ...conds.slice(0, 3).map(line)]), ...stopLine, ...(own || state === 'own' ? [] : gateLines)],
        ...(pos ? { starts: [] } : {}),   // 이미 산 것에는 [지금 사기]를 두지 않는다 — 더 사려면 '들고 있는 것'의 [더 사기]
        detail: why ? [{ kind: '사지 않은 이유', text: `${w.since != null ? `${E.kst((w.since + step) * 1000)} 신호(${E.priceText(w.price)}원): ` : ''}${why}` }] : [],
        chart: { label: `${name} ${own ? E.INTERVALS[pos.exit.interval].label : iv} 종가`, unit: '원', zero: false, points: xb.slice(off).map(b => ({ t: new Date((b.t + xstep) * 1000).toISOString(), v: b.c })),
          lines: levels.map(({ c, i }) => ({ label: `${n > 1 ? `${MARKS[i] || '·'} ` : ''}${c.name}`, values: c.values.slice(off) })) } } });
    } catch (e) { warn.push(`${E.coinOf(market)}: ${e.message}`); }
  }
  rows.sort((a, b) => a.rank - b.rank || a.near - b.near);
  const note = !pairs.length ? "켜 둔 전략이 없어요. '전략' 탭에서 켜 주세요" : base ? `지금 값은 실시간 · 조건은 ${base.iv}이 닫힐 때 값으로 봐요(마지막 ${E.kst(base.close)}) · 다음 봉은 ${E.kst(base.next, false)}에 닫히고, 닫힌 뒤 5분 안에 확인해요${warn.length ? ` · 확인 못 한 것: ${warn[0]}` : ''}` : (warn[0] || '');
  return { items: rows.map(r => r.item), note };
}
/* 조건 충족 중 — 아직 닫히지 않은 봉이 지금 값으로 닫힌다면 매수 신호가 나는 것(봉이 닫히기 전에 미리 알린다). 항목 id에 봉을 넣어 봉마다 한 번만 알린다.
   들고 있거나 이미 보유 구간인 것은 빼고, 실제 주문은 봉이 닫힌 뒤 '신호'가 낸다 */
async function early(){
  const db = load(), items = [], warn = [];
  // 비트코인 조건도 지금 값으로 — BTC 지금 봉을 붙인 봉으로 본다(미리 보기라 판정은 적어 두지 않는다)
  const btc = await btcBars(), bl = btc.length ? await up.liveBar('KRW-BTC', '1h', { now: NOW }).catch(() => null) : null;
  const btcLive = bl && bl.t === btc[btc.length - 1].t + STEP_SEC['1h'] ? [...btc, bl] : btc;
  for (const sid of ACTIVE){
    const step = STEP_SEC[REG.get(sid).interval];
    for (const market of MARKETS){
      if (db.positions[keyOf(MODE, sid, market)]) continue;
      try {
        const entry = await entryFor(sid, market, null, btcLive);
        const bars = await barsOf(market, entry.interval), live = await up.liveBar(market, entry.interval, { now: NOW });
        if (!live || live.t !== bars[bars.length - 1].t + step) continue;   // 지금 봉에 거래가 없거나 봉이 모자라다
        const e = E.earlyOf(bars, live, entry);
        if (!e.buy) continue;
        const name = await coinName(market), close = (live.t + step) * 1000;
        items.push({ id: `e|${MODE}|${sid}|${market}|${live.t}`, at: AT, title: `${name} · 지금 값이면 사요`, tags: [MODE_LABEL[MODE], ...(ACTIVE.length > 1 ? [short(nameOf(sid), 24)] : [])],
          meta: [`지금 ${E.priceText(live.c)}원 · ${E.INTERVALS[entry.interval].label} ${E.kst(close, false)}에 닫힐 때도 이 값이면 사요`, `조건: ${short(e.reason, 60)}`],
          detail: [{ kind: '조건', text: `${e.reason}
봉이 닫히기 전이라 값이 바뀌면 풀릴 수 있어요. 자동 시작이 켜져 있으면 ${E.kst(close, false)} 마감 뒤 5분 안에 '신호'에서 사요. 미리 사려면 [지금 사기]` }],
          vars: { mode: MODE, sid, market } });
      } catch (err) { warn.push(`${E.coinOf(market)}: ${err.message}`); }
    }
  }
  return { items, note: warn.length ? `확인 못 한 것: ${warn[0]}` : '' };
}
const account = () => ({ items: [{ id: 'doctor', title: '업비트 연결 확인', meta: [up.hasKeys ? '키 권한(자산조회·주문조회·주문하기)과 허용 IP를 확인해요' : '설정에서 Access key와 Secret key를 먼저 넣어 주세요', '실제 주문은 넣지 않아요'], vars: {} }] });

/* ---------- 워크플로우 ---------- */
const out = (title, text, extra = {}) => ({ summary: title, verdict: { tone: 'ok', title, text }, pid: '', ...extra });
async function order(){
  const side = args.side, sid = String(args.sid || ''), market = String(args.market || ''), bar = Number(args.bar), mode = side === 'ask' && ['live', 'paper'].includes(args.mode) ? args.mode : MODE;
  if (!['bid', 'ask'].includes(side) || !/^KRW-[A-Z0-9]{1,15}$/.test(market) || !sid) fail('주문할 항목을 읽지 못했어요');
  const key = keyOf(mode, sid, market), coin = await coinName(market);
  await reconcile(key);   // 같은 자리의 끝맺지 못한 주문부터 정리한다(두 번 사지 않게)
  const db = load(), pos = db.positions[key], p0 = { side, sid, market, mode, bar }, entry = await entryFor(sid, market, side === 'ask' ? pos : null);
  const pass = (title, reason, record) => { if (record) withLedger(d => skip(d, p0, reason)); return out(title, reason, record ? REFRESH : {}); };
  let p;
  if (side === 'bid'){
    if (!entry || !ACTIVE.includes(sid)) return pass('사지 않았어요', '전략이 꺼져 있어요');
    if (pos) return pass('사지 않았어요', '이미 들고 있어요');
    const count = Object.values(db.positions).filter(x => x.mode === mode).length;
    if (count >= MAX_POS) return pass('사지 않았어요', `동시에 가질 수 있는 수(${MAX_POS}개)를 채웠어요`, true);
    const size = sizing(db, mode); let krw = size.krw;
    if (!size.compound && krw < E.MIN_ORDER) fail('한 번에 살 금액이 업비트 최소 주문 금액(5,000원)보다 적어요. 설정에서 고쳐 주세요');
    if (size.compound && krw < E.MIN_ORDER) return pass('사지 않았어요', `굴릴 돈이 모자라요 — 지금 굴리는 돈 ${E.won(size.equity)} 중 남은 것이 ${E.won(size.free)}이에요(최소 주문 5,000원)`, true);
    const d = E.desired(await barsOf(market, entry.interval), entry);
    if (!(d.hold && d.fresh && d.bar === bar)) return pass('사지 않았어요', '신호가 지나갔어요 — 다음 봉이 닫혔거나 조건이 풀렸어요');
    if (lateSec(d, entry.interval) > STEP_SEC[entry.interval] * LATE) return pass('사지 않았어요', `신호가 난 지 ${Math.round(lateSec(d, entry.interval) / 60)}분이 지나 사지 않았어요`, true);
    const { ask } = await bestOf(market), tick = await tickOf(market);
    if (E.overCap(ask, d.price, SLIP, tick)) return pass('사지 않았어요', `값이 신호가(${E.priceText(d.price)}원)보다 ${E.pct((ask / d.price - 1) * 100)} 올라 사지 않았어요(${slipText(d.price, tick)})`, true);
    if (mode === 'live'){
      const have = Number(((await up.accounts()).find(a => a.currency === 'KRW') || {}).balance || 0), can = Math.floor(have / (1 + FEE));
      // 복리로 굴릴 때는 계좌 원화가 조금 모자라면 있는 만큼만 산다(절반도 안 되면 사지 않는다). 금액을 정해 둔 때는 그 금액이 안 되면 사지 않는다
      if (can < krw && !(size.compound && can >= krw / 2 && can >= E.MIN_ORDER)) return pass('사지 않았어요', `원화가 모자라요(주문 가능 ${E.won(have)}, 필요 ${E.won(krw * (1 + FEE))})`, true);
      krw = Math.min(krw, can);
    }
    p = { ...p0, price: ask, volume: E.floor8(krw / ask), krw, signal_price: d.price, why: d.reason, interval: entry.interval };
  } else {
    if (!pos) return out('팔 것이 없어요', '이미 정리됐어요');
    const cur = (await priceMap([market]))[market];
    const { why } = await exitFor(pos, entry, cur);
    if (!why) return out('팔지 않았어요', '매도 조건이 풀렸어요');
    p = await sellPlan(pos, p0, why); if (p.done) return p.done;
  }
  return place(p, coin);
}
/* 팔 수량과 값 — 실제 계좌에 그만큼 없으면(직접 팔았다) 있는 만큼만. 최소 주문 금액보다 적으면 자동으로는 못 판다 */
async function sellPlan(pos, p0, why){
  const { bid } = await bestOf(pos.market), key = keyOf(pos.mode, pos.sid, pos.market);
  let volume = pos.volume;
  if (pos.mode === 'live'){
    const have = Number(((await up.accounts()).find(a => a.currency === E.coinOf(pos.market)) || {}).balance || 0);
    if (have < volume * 0.999) volume = E.floor8(have);
    if (volume * bid < 1){ withLedger(d => { delete d.positions[key]; d.skipped.push({ at: AT, side: 'ask', sid: pos.sid, name: nameOf(pos.sid), market: pos.market, mode: pos.mode, bar: p0.bar, reason: '업비트에 이 코인이 없어 장부에서만 정리했어요(직접 파신 것으로 봐요)' }); });
      return { done: out('장부에서 정리했어요', '업비트에 이 코인이 없어요. 직접 파신 것으로 보고 장부에서만 뺐어요') }; }
  }
  if (volume * bid < E.MIN_ORDER){ withLedger(d => { if (d.positions[key]) d.positions[key].stuck = 'min'; });
    return { done: { summary: '팔지 못했어요', pid: '', verdict: { tone: 'bad', title: '팔지 못했어요', text: `평가액(${E.won(volume * bid)})이 최소 주문 금액(5,000원)보다 적어요. 업비트에서 직접 정리해 주세요` } } }; }
  return { ...p0, price: bid, volume, signal_price: null, why, interval: pos.interval };
}
/* 장부에 먼저 적고 주문을 넣는다 — 주문이 들어갔는지 모르게 끊겨도 identifier(pid)로 다시 찾을 수 있게 */
async function place(p, coin){
  p.pid = `q${crypto.randomBytes(8).toString('hex')}`; p.at = AT; p.uuid = null;
  withLedger(d => { d.pending[p.pid] = p; });
  if (p.mode === 'live'){
    const body = p.immediate ? { market: p.market, side: 'ask', ord_type: 'market', volume: dec(p.volume), identifier: p.pid }
      : { market: p.market, side: p.side, ord_type: 'limit', price: dec(p.price), volume: dec(p.volume), identifier: p.pid };
    try { const o = await up.order(body); withLedger(d => { if (d.pending[p.pid]) d.pending[p.pid].uuid = o.uuid; }); p.uuid = o.uuid; }
    catch (e) {
      if (e.unsure) fail('주문이 들어갔는지 확인하지 못했어요. 다음 확인 때 업비트에서 찾아 정리해요');
      withLedger(d => { delete d.pending[p.pid]; if (p.side === 'bid') skip(d, p, e.message); });
      if (p.side === 'bid' && ['insufficient_funds_bid', 'under_min_total_bid', 'market_offline'].includes(e.code)) return out('사지 않았어요', e.message);
      fail(e.message);
    }
  }
  const what = p.immediate ? '시장가 매도' : `지정가 ${p.side === 'bid' ? '매수' : '매도'}`;
  return { summary: `${p.mode === 'paper' ? '(모의) ' : ''}${coin} ${what} 주문 · ${E.priceText(p.price)}원 × ${dec(p.volume)}개`, pid: p.pid };
}
async function settle(){
  const pid = String(args.pid || ''), db = load(), p = db.pending[pid];
  if (!p){   // 이미 끝낸 주문 — 같은 결과를 다시 보인다
    const t = db.trades.find(x => x.id === pid);
    return t ? report({ trade: t, coin: await coinName(t.market) }) : { summary: '확인할 주문이 없어요', verdict: { tone: 'ok', title: '확인할 주문이 없어요', text: '이미 정리됐어요' } };
  }
  const r = await finish(p, { wait: WAIT, chase: true });
  if (r.trade) r.coin = await coinName(r.trade.market);
  return report(r);
}
async function sellNow(){
  const mode = args.mode, sid = String(args.sid || ''), market = String(args.market || ''), key = keyOf(mode, sid, market);
  await reconcile(key);
  const pos = load().positions[key], coin = await coinName(market);
  if (!pos) return { summary: '팔 것이 없어요', verdict: { tone: 'ok', title: '팔 것이 없어요', text: '이미 정리됐어요' } };
  if (args.answer !== 'sell'){
    if (args.answer === 'keep') return { summary: '그대로 뒀어요', verdict: { tone: 'ok', title: '그대로 뒀어요', text: '매도 조건이 오면 팔아요' } };
    const cur = (await priceMap([market]))[market], pnl = cur != null ? cur * pos.volume * (1 - FEE) - pos.cost : null;
    return { summary: '팔지 확인', ask: { question: `${E.eul(coin)} 지금 시장가로 팔까요?${pnl != null ? ` 지금 팔면 약 ${E.signed(pnl)} (${E.pct(pnl / pos.cost * 100)})` : ''}`, inline: true,
      choices: [{ value: 'sell', label: '지금 팔기', confirm: `${coin} ${dec(pos.volume)}개를 ${pos.mode === 'live' ? '실제로 ' : '모의로 '}시장가에 팔아요. 되돌릴 수 없어요` }, { value: 'keep', label: '그대로 두기' }] } };
  }
  const plan = await sellPlan(pos, { side: 'ask', sid, market, mode, bar: Math.floor(NOW_SEC / 60) * 60 }, '직접 지금 팔기'); if (plan.done) return plan.done;
  const placed = await place({ ...plan, immediate: true }, coin);
  const r = await finish(load().pending[placed.pid], { wait: 0, chase: false });
  r.coin = coin;
  return report(r);
}
/* 지금 사기·더 사기 — 조건과 상관없이 내가 정한 금액만큼 산다.
   새로 살 때: ① 금액 ② 판매 조건 고르기 ③ 확인 → 산다. 들고 있으면(더 사기): ① 금액 ② 확인 → 같은 포지션에 합친다(그 포지션의 판매 조건으로 함께 판다).
   판매 조건: '전략이 이어받으면'(auto — 전략이 보유 신호를 한 번 낸 뒤부터 전략대로, exitOf) 또는 등록된 전략의 매도 조건(RULES — 산 뒤 봉이 닫힐 때 맞으면 판다, exitFor).
   들고 있는데 전략이 '보유 아님'이면 곧 팔 것이라 더 사지 않는다. 굴릴 금액을 적었으면 남은 돈(굴리는 돈 − 들어간 돈)을 넘지 않는다.
   답: 금액 · amt:원 → (새로) sell|원|조건 → buy|원|조건 · (더 사기) buy:원 · edit · keep */
async function buyNow(){
  const mode = args.mode, sid = String(args.sid || ''), market = String(args.market || ''), key = keyOf(mode, sid, market);
  if (!['live', 'paper'].includes(mode) || !/^KRW-[A-Z0-9]{1,15}$/.test(market) || !sid) fail('살 항목을 읽지 못했어요');
  const stop = (title, text) => ({ summary: title, verdict: { tone: 'ok', title, text } });
  if (args.answer === 'keep') return stop('그대로 뒀어요', '사지 않았어요');
  await reconcile(key);
  const db = load(), pos = db.positions[key], coin = await coinName(market), more = pos ? '더 ' : '', entry = await entryFor(sid, market, pos);
  if (mode !== MODE) return stop('사지 않았어요', mode === 'live' ? "'실제 돈으로 사기'가 꺼져 있어요. 실제로 사려면 설정에서 켜 주세요" : "'실제 돈으로 사기'가 켜져 있어요. 모의로 산 것은 더 살 수 없어요");
  if (!entry) return stop('사지 않았어요', '이 전략이 등록부에서 빠졌어요');
  if (pos && pos.stuck) return stop('사지 않았어요', '업비트에서 직접 정리해야 하는 것이에요');
  const bars = await barsOf(market, entry.interval), d = E.desired(bars, entry);
  if (!d.ready) return stop('사지 않았어요', '봉을 아직 다 받지 못했어요. 잠시 뒤에 다시 해 주세요');
  if (pos && (await exitFor(pos, entry, null)).why) return stop('더 사지 않았어요', '판매 조건이 이미 맞아 곧 팔아요 — 더 사지 않아요');
  const size = sizing(db, mode), cost = pos ? pos.cost : 0;
  const gap = Math.floor(Math.max(0, (size.compound ? Math.min(size.equity / MAX_POS - cost, size.free) : ORDER_KRW - cost)) / (1 + FEE));
  const most = size.compound ? Math.floor(size.free / (1 + FEE)) : Infinity;   // 굴릴 금액 안에서 넣을 수 있는 돈
  const { ask } = await bestOf(market), real = mode === 'live', ans = String(args.answer || '');
  const slot = size.compound ? `한 칸 ${E.won(Math.floor(size.equity / MAX_POS / (1 + FEE)))}` : `한 번에 살 금액 ${E.won(ORDER_KRW)}`;   // 수수료를 뺀, 코인에 들어가는 돈(버튼 금액과 같게)
  const auto = { id: 'auto', label: d.hold ? '켜 둔 전략대로(지금 보유 구간)' : '전략이 이어받으면(보유 신호 뒤부터 전략대로)' };
  const ruleOf = id => id === 'auto' ? auto : RULES.find(r => r.id === id);
  // ① 금액 — 적는 칸 + 한 칸(들고 있으면 모자란 만큼). 잘못 적으면 같은 질문을 이유와 함께 다시
  const amountAsk = (warn = '', value = '') => ({ summary: `얼마나 ${more}살지`, ask: { question: `${E.eul(coin)} 얼마나 ${more}살까요?`, inline: true, free: true, free_type: 'number', free_label: '금액 확인', placeholder: '금액(원)', value,
    hint: [warn, `${pos ? `들어간 돈 ${E.won(pos.cost)} · ` : `지금 ${E.priceText(ask)}원 · `}${slot}${size.compound ? ` · 넣을 수 있는 돈 ${E.won(most)}` : ''}`, !pos && !d.hold ? '지금은 전략 조건이 아니에요. 다음에 판매 조건을 골라요' : ''].filter(Boolean).join('\n'),
    choices: [...(gap >= E.MIN_ORDER ? [{ value: `amt:${gap}`, label: `${pos ? '모자란 만큼' : '한 칸'} ${E.won(gap)}` }] : []), { value: 'keep', label: '그만두기' }] } });
  const check = krw => krw < E.MIN_ORDER ? '5,000원 이상 적어 주세요(업비트 최소 주문 금액)' : krw > most ? `굴릴 금액 안에서 넣을 수 있는 돈은 ${E.won(most)}이에요. 더 넣으려면 설정에서 굴릴 금액을 늘려 주세요` : '';
  // ② 판매 조건 — 새로 살 때만. 등록된 전략의 매도 조건에서 고른다
  const sellAsk = krw => ({ summary: '판매 조건 고르기', ask: { question: `${coin} ${E.won(krw)}어치 — 언제 팔까요?`, inline: true,
    hint: `산 뒤 봉이 닫힐 때 고른 조건이 되면 팔아요(일봉이라 적힌 것은 일봉이 닫힐 때). 손절은 없어요. 언제든 [지금 팔기]로 직접 팔 수 있어요`,
    choices: [{ value: `sell|${krw}|auto`, label: auto.label }, ...RULES.map(r => ({ value: `sell|${krw}|${r.id}`, label: r.label })), { value: 'edit', label: '금액 바꾸기' }, { value: 'keep', label: '그만두기' }] } });
  // ③ 확인 — 무엇을 얼마에 몇 개(들고 있으면 합친 뒤 평단), 어떻게 팔지 보이고 한 번에 산다
  const confirmAsk = (krw, rule) => {
    const vol = krw / ask, total = (pos ? pos.volume : 0) + vol, avg = ((pos ? pos.price * pos.volume : 0) + krw) / total;
    const sell = pos ? (pos.exit ? `판매 조건: ${pos.exit.label}` : '') : `판매 조건: ${rule.label}${rule.id === 'auto' && !d.hold ? ' — 그 전에는 [지금 팔기]로 직접 팔아요' : ''}`;
    return { summary: `${more}살지 확인`, ask: { question: `${coin} ${E.won(krw)}어치를 ${more}살까요?`, inline: true,
      hint: [`지금 ${E.priceText(ask)}원 · 약 ${E.priceText(vol)}개`, pos ? `합치면 ${E.priceText(total)}개 · 평단 약 ${E.avgText(avg)}원 · 들어간 돈 ${E.won(pos.cost + krw * (1 + FEE))}` : '', sell,
        `${real ? '실제 돈으로' : '모의로'} 사요. 매도 1호가 지정가로 넣고, ${WAIT}초 안에 다 안 되면 나머지는 시장가로 사요`].filter(Boolean).join('\n'),
      choices: [{ value: pos ? `buy:${krw}` : `buy|${krw}|${rule.id}`, label: `${E.won(krw)} ${more}사기`, recommended: true }, ...(pos ? [] : [{ value: `amt:${krw}`, label: '판매 조건 바꾸기' }]), { value: 'edit', label: '금액 바꾸기' }, { value: 'keep', label: '그만두기' }] } };
  };
  if (!ans || ans === 'edit') return amountAsk();
  const [kind, rawKrw, rid] = ans.includes('|') ? ans.split('|') : ans.startsWith('buy:') ? ['buy', ans.slice(4), null] : ['amt', ans.replace(/^amt:/, ''), null];
  const krw = Math.floor(num(rawKrw, 0, 0, 1e10)), bad = check(krw);
  if (bad) return amountAsk(bad, rawKrw);
  const rule = pos ? null : ruleOf(rid || '');
  if (kind === 'amt') return pos ? confirmAsk(krw) : sellAsk(krw);
  if (!pos && !rule) return sellAsk(krw);   // 들고 있던 것이 그 사이 팔렸거나 고른 조건을 모른다 — 다시 고른다
  if (kind === 'sell') return confirmAsk(krw, rule);
  if (real){
    const have = Number(((await up.accounts()).find(a => a.currency === 'KRW') || {}).balance || 0), can = Math.floor(have / (1 + FEE));
    if (can < krw) return stop('사지 않았어요', `원화가 모자라요(주문 가능 ${E.won(have)}, 필요 ${E.won(krw * (1 + FEE))})`);
  }
  const how = pos ? { add: true } : rule.id === 'auto' ? { manual: !d.hold } : { manual: true, exit: { id: rule.id, interval: rule.interval, sell: rule.sell, sellLogic: rule.sellLogic, label: rule.label } };
  const placed = await place({ side: 'bid', sid, market, mode, bar: Math.floor(NOW_SEC / 60) * 60, price: ask, volume: E.floor8(krw / ask), krw, signal_price: null, ref_price: ask,
    why: pos ? '직접 더 사기' : '직접 지금 사기', interval: entry.interval, ...how }, coin);
  if (!placed.pid) return placed;
  const r = await finish(load().pending[placed.pid], { wait: WAIT, chase: true });
  if (r.trade) r.coin = coin;
  return report(r);
}
function toggle(){
  const sid = String(args.sid || ''), s = REG.get(sid);
  if (!s) fail('등록부에 없는 전략이에요');
  const on = ACTIVE.includes(sid), next = on ? ACTIVE.filter(x => x !== sid) : [...ACTIVE, sid];
  const held = Object.values(load().positions).filter(p => p.sid === sid).length;
  const title = on ? '껐어요' : '켰어요', text = on ? (held ? `새로 사지 않아요. 들고 있는 ${held}개는 매도 조건이 오면 팔아요` : '이 전략으로 새로 사지 않아요') : `${E.INTERVALS[s.interval].label}이 닫힐 때마다 코인 ${MARKETS.length}개에서 조건을 봐요`;
  return { summary: `${s.name} ${title}`, settings_patch: { strategies: next.join(', ') }, verdict: { tone: 'ok', title: `${s.name} — ${title}`, text }, outcome: { title, text: '' } };
}
async function doctor(){
  const finds = [], add = (ok, where, title, text) => finds.push({ where, tag: ok ? '' : '안 됨', note: ok ? '됨' : '', title, text });
  let bad = 0;
  try { const t = await up.ticker(['KRW-BTC']); add(true, '시세', '업비트에 닿아요', `비트코인 지금 ${E.priceText(t[0].trade_price)}원`); }
  catch (e) { bad++; add(false, '시세', '업비트에 닿지 않아요', e.message); }
  if (!up.hasKeys){ bad++; add(false, '계정 정보', 'Access key와 Secret key가 없어요', '준비와 설정에서 넣어 주세요. 모의 거래는 키 없이도 돼요'); }
  else {
    const tryIt = async (where, okTitle, f) => { try { add(true, where, okTitle, await f()); } catch (e) { bad++; add(false, where, `${where} 권한을 확인하지 못했어요`, e.message); } };
    await tryIt('자산조회', '잔고를 볼 수 있어요', async () => `원화 주문 가능 ${E.won(Number(((await up.accounts()).find(a => a.currency === 'KRW') || {}).balance || 0))}`);
    await tryIt('주문조회', '주문 정보를 볼 수 있어요', async () => { const c = await up.chance('KRW-BTC'); return `수수료 매수 ${Number(c.bid_fee) * 100}% · 매도 ${Number(c.ask_fee) * 100}% · 최소 주문 ${E.won(Number(c.market.bid.min_total))}`; });
    await tryIt('주문하기', '주문을 넣을 수 있어요', async () => {   // 업비트의 주문 검사(/v1/orders/test) — 실제 주문은 만들어지지 않는다
      try { await up.orderTest({ market: 'KRW-BTC', side: 'bid', ord_type: 'price', price: '5000' }); return '주문 검사만 했어요. 실제 주문은 넣지 않았어요'; }
      catch (e) { if (e.code === 'insufficient_funds_bid') return '주문 권한은 있어요. 원화가 5,000원보다 적어요'; throw e; } });
  }
  const title = bad ? `확인할 것이 ${bad}개 있어요` : LIVE ? '연결됐어요 — 실제 주문을 넣을 수 있어요' : '연결됐어요';
  return { summary: title, verdict: { tone: bad ? 'bad' : 'ok', title, text: LIVE ? "'실제 돈으로 사기'가 켜져 있어요" : "지금은 모의 거래예요. 실제로 사려면 설정에서 '실제 돈으로 사기'를 켜요" }, findings: finds };
}

const CMD = { signals, watch, status, positions, trades, strategies, account, order, settle, 'sell-now': sellNow, 'buy-now': buyNow, 'buy-more': buyNow, early, toggle, doctor };
async function main(){
  if (!fs.existsSync(path.join(profile, '_설정.md'))) return { error: `프로필 폴더를 찾지 못했어요: ${profile}` };
  const f = CMD[process.argv[2]];
  up = client({ access: process.env.UPBIT_ACCESS_KEY || '', secret: process.env.UPBIT_SECRET_KEY || '', base: args.api || API });
  const r = f ? await f() : { error: `모르는 명령이에요: ${process.argv[2]}` };
  if (GATE.dirty) withLedger(d => { d.gates = { ...(d.gates || {}), ...GATE.memo }; for (const k of Object.keys(d.gates)) if (NOW - Date.parse(d.gates[k].at) > 120 * 86400000) delete d.gates[k]; });   // 비트코인 조건 판정(한 번 내린 것)
  return r;
}
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))){
  let r, code = 0;
  try { r = await main(); if (r && r.error) code = 1; } catch (e) { code = 1; r = { error: e.user ? e.message : `처리하다 문제가 생겼어요(${e.message}). 이 단계를 다시 해 주세요` }; }
  // 주문·체결 단계가 멈추면 알린다 — 돈이 걸린 일이 조용히 멈춰 있지 않게
  if (r.error && ['order', 'settle', 'sell-now', 'buy-now', 'buy-more'].includes(process.argv[2])) r.notify = { title: [E.coinOf(args.market || ''), { bid: '매수', ask: '매도' }[args.side] || { 'sell-now': '매도', 'buy-more': '매수', 'buy-now': '매수' }[process.argv[2]] || '', '주문이 멈췄어요'].filter(Boolean).join(' '), text: r.error };
  process.stdout.write(JSON.stringify(r) + '\n');
  process.exitCode = code;
}
