/* pkm 홀덤 엔진 — 노리밋 홀덤 테이블(블라인드·올인·사이드팟·쇼다운), 핸드 평가기, 몬테카를로 에쿼티, 봇 판단, HUD 집계.
   화면(pkm-holdem-ui.js)과 테스트가 같은 코드를 쓴다. 전략 표는 플러그인의 JSON(tables/*.json)에서 받는다 — 규격: docs/PLUGIN.md › 홀덤 테이블.
   칩은 정수로 센다(1bb = 100칩). 카드는 0~51 = 랭크(0=2 … 12=A) × 4 + 무늬(♠♥♦♣) */
(function(root){
  'use strict';
  const PP = root.PKMPlugin || (typeof require === 'function' ? require('./pkm-plugin.js') : null);
  const RANK_CH = '23456789TJQKA', SUIT_CH = 'shdc', SUIT_SYM = ['♠', '♥', '♦', '♣'];
  const card = s => RANK_CH.indexOf(String(s)[0].toUpperCase()) * 4 + SUIT_CH.indexOf(String(s)[1].toLowerCase());
  const cardStr = c => RANK_CH[c >> 2] + SUIT_CH[c & 3];
  const cards = s => String(s).trim().split(/\s+/).filter(Boolean).map(card);
  const CATS = ['하이카드', '원페어', '투페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시'];

  /* 난수 — 시드를 주면 같은 판이 다시 나온다(테스트·검증) */
  function rngOf(seed){
    if (seed == null) return Math.random;
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  /* ---------------- 핸드 평가기: 5~7장 → 점수(클수록 센 패). 족보 << 20 | 랭크 4비트씩 ---------------- */
  const RC = new Int8Array(13);
  function straightHigh(m){
    for (let h = 12; h >= 4; h--) if (((m >> (h - 4)) & 31) === 31) return h;
    return (m & 0x100F) === 0x100F ? 3 : -1;   // A-2-3-4-5
  }
  function topN(m, n, skip1 = -1, skip2 = -1){
    let out = 0, k = 0;
    for (let r = 12; r >= 0 && k < n; r--) if ((m >> r) & 1 && r !== skip1 && r !== skip2){ out = (out << 4) | r; k++; }
    return out << (4 * (5 - n));
  }
  function evalHand(cs, n = cs.length){
    RC.fill(0);
    let rm = 0, s0 = 0, s1 = 0, s2 = 0, s3 = 0, c0 = 0, c1 = 0, c2 = 0, c3 = 0;
    for (let i = 0; i < n; i++){
      const c = cs[i], r = c >> 2, b = 1 << r; RC[r]++; rm |= b;
      switch (c & 3){ case 0: s0 |= b; c0++; break; case 1: s1 |= b; c1++; break; case 2: s2 |= b; c2++; break; default: s3 |= b; c3++; }
    }
    const fm = c0 >= 5 ? s0 : c1 >= 5 ? s1 : c2 >= 5 ? s2 : c3 >= 5 ? s3 : 0;
    if (fm){ const sh = straightHigh(fm); return sh >= 0 ? (8 << 20) | (sh << 16) : (5 << 20) | topN(fm, 5); }   // 7장에서는 플러시와 포카드·풀하우스가 함께 나올 수 없다
    let q = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1, p3 = -1;
    for (let r = 12; r >= 0; r--){
      const k = RC[r];
      if (k === 4) q = r; else if (k === 3){ if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
      else if (k === 2){ if (p1 < 0) p1 = r; else if (p2 < 0) p2 = r; else if (p3 < 0) p3 = r; }
    }
    if (q >= 0) return (7 << 20) | (q << 16) | (topN(rm, 1, q) >> 4);
    if (t1 >= 0 && (t2 >= 0 || p1 >= 0)) return (6 << 20) | (t1 << 16) | (Math.max(t2, p1) << 12);
    const sh = straightHigh(rm); if (sh >= 0) return (4 << 20) | (sh << 16);
    if (t1 >= 0) return (3 << 20) | (t1 << 16) | (topN(rm, 2, t1) >> 4);
    if (p2 >= 0) return (2 << 20) | (p1 << 16) | (p2 << 12) | (topN(rm, 1, p1, p2) >> 8);
    if (p1 >= 0) return (1 << 20) | (p1 << 16) | (topN(rm, 3, p1) >> 4);
    return topN(rm, 5);
  }
  const catOf = score => score >> 20;
  const handName = score => CATS[catOf(score)];

  /* 핸드 칸(169가지): 'AKs' 'QJo' '77' */
  function classOf(a, b){
    const ra = a >> 2, rb = b >> 2, hi = Math.max(ra, rb), lo = Math.min(ra, rb);
    return hi === lo ? RANK_CH[hi] + RANK_CH[hi] : RANK_CH[hi] + RANK_CH[lo] + ((a & 3) === (b & 3) ? 's' : 'o');
  }
  const CLASS_COMBOS = h => h.length === 2 ? 6 : h[2] === 's' ? 4 : 12;
  /* 169칸의 세기 순서(무작위 한 손 상대 에쿼티) — 상대 레인지를 좁혀 뽑을 때 쓴다. 시드를 고정해 늘 같은 순서 */
  let ORDER = null;
  function classOrder(){
    if (ORDER) return ORDER;
    const rng = rngOf(1326), eq = {}, buf = new Array(7);
    for (let hi = 12; hi >= 0; hi--) for (let lo = hi; lo >= 0; lo--) for (const suited of hi === lo ? [false] : [true, false]){
      const a = hi * 4, b = lo * 4 + (suited ? 0 : 1), h = classOf(a, b), deck = [];
      for (let c = 0; c < 52; c++) if (c !== a && c !== b) deck.push(c);
      let w = 0; const N = 400;
      for (let i = 0; i < N; i++){
        for (let j = 0; j < 7; j++){ const k = j + Math.floor(rng() * (deck.length - j)); const t = deck[j]; deck[j] = deck[k]; deck[k] = t; }
        buf[0] = a; buf[1] = b; for (let j = 0; j < 5; j++) buf[2 + j] = deck[2 + j];
        const me = evalHand(buf, 7); buf[0] = deck[0]; buf[1] = deck[1]; const op = evalHand(buf, 7);
        w += me > op ? 1 : me === op ? 0.5 : 0;
      }
      eq[h] = w / N;
    }
    const list = Object.keys(eq).sort((x, y) => eq[y] - eq[x]), start = {};
    let cum = 0; for (const h of list){ start[h] = cum / 1326; cum += CLASS_COMBOS(h); }
    ORDER = { list, start, eq };
    return ORDER;
  }

  /* ---------------- 몬테카를로 에쿼티 — 상대마다 레인지 폭(상위 몇 %)을 두고 그 안에서 뽑는다 ---------------- */
  const EQ_BUF = new Array(7);
  function equity(hole, board, widths, sims, rng){
    const ord = classOrder(), dead = new Set([...hole, ...board]), deck = [];
    for (let c = 0; c < 52; c++) if (!dead.has(c)) deck.push(c);
    const need = 5 - board.length, n = widths.length, opp = new Array(n * 2);
    let share = 0;
    for (let s = 0; s < sims; s++){
      let top = deck.length;   // 뽑은 카드는 덱 뒤로 보낸다(그 판에서만)
      const draw = () => { const k = Math.floor(rng() * top); top--; const c = deck[k]; deck[k] = deck[top]; deck[top] = c; return c; };
      for (let o = 0; o < n; o++){
        const w = widths[o];
        for (let tries = 0; ; tries++){
          const save = top, a = draw(), b = draw();
          if (w >= 1 || tries > 40 || ord.start[classOf(a, b)] < w){ opp[o * 2] = a; opp[o * 2 + 1] = b; break; }
          top = save;   // 레인지 밖 — 되돌리고 다시
        }
      }
      for (let i = 0; i < board.length; i++) EQ_BUF[2 + i] = board[i];
      for (let i = 0; i < need; i++) EQ_BUF[2 + board.length + i] = draw();
      EQ_BUF[0] = hole[0]; EQ_BUF[1] = hole[1];
      const me = evalHand(EQ_BUF, 7);
      let best = 0, ties = 0;
      for (let o = 0; o < n; o++){ EQ_BUF[0] = opp[o * 2]; EQ_BUF[1] = opp[o * 2 + 1]; const v = evalHand(EQ_BUF, 7); if (v > best){ best = v; ties = 0; } if (v === best) ties++; }
      if (me > best) share += 1; else if (me === best) share += 1 / (ties + 1);
    }
    return share / sims;
  }
  /* 드로우 — 플랍·턴에서 플러시 드로우(4장, 내 카드 포함)와 양쪽 열린 스트레이트 드로우(완성되는 랭크 2개, 보드만으로는 아닌 것) */
  function drawOf(hole, board){
    if (board.length < 3 || board.length > 4) return null;
    const all = [...hole, ...board], made = catOf(evalHand(all));
    const outs = cs => { let m = 0; for (const c of cs) m |= 1 << (c >> 2); if (straightHigh(m) >= 0) return -1; let k = 0; for (let r = 0; r < 13; r++) if (!((m >> r) & 1) && straightHigh(m | (1 << r)) >= 0) k++; return k; };
    let fd = false;
    if (made < 5) for (let s = 0; s < 4; s++){ const n = all.filter(c => (c & 3) === s).length; if (n === 4 && hole.some(c => (c & 3) === s)) fd = true; }
    const so = outs(all), sb = outs(board), oe = made < 4 && so >= 2 && sb < 2;
    return fd || oe ? (fd && oe ? '플러시+스트레이트 드로우' : fd ? '플러시 드로우' : '스트레이트 드로우') : null;
  }

  /* ---------------- 전략 표 읽기 ---------------- */
  const STREETS = ['preflop', 'flop', 'turn', 'river'], STREET_KO = ['프리플랍', '플랍', '턴', '리버'];
  const POS_N = { 2: ['BTN', 'BB'], 3: ['BTN', 'SB', 'BB'], 4: ['BTN', 'SB', 'BB', 'CO'], 5: ['BTN', 'SB', 'BB', 'HJ', 'CO'], 6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'] };
  const rangeSet = txt => new Set(PP.parseHands(txt || '').hands);
  /* 포스트플랍 표 키 "스트리트|IP·OOP|SPR|팟|버킷|상대 액션" — 칸마다 * · 버킷은 "3-5", 끝에 d를 붙이면 드로우일 때만. 가장 구체적인 줄이 이긴다 */
  function matchPart(pat, v){ return pat === '*' || pat.split('/').includes(v); }
  function compilePost(table){
    const rows = Object.entries(table || {}).map(([k, dist]) => {
      const p = k.split('|'); if (p.length !== 6) return null;
      const bm = p[4].match(/^(\*|(\d+)(?:-(\d+))?)(d?)$/); if (!bm) return null;
      const lo = bm[1] === '*' ? 1 : +bm[2], hi = bm[1] === '*' ? 10 : +(bm[3] || bm[2]);
      const spec = [0, 1, 2, 3, 5].reduce((n, i) => n + (p[i] === '*' ? 0 : 1), 0) + (bm[1] === '*' ? 0 : 1 + (10 - (hi - lo)) / 10) + (bm[4] ? 1 : 0);
      return { p, lo, hi, draw: !!bm[4], dist, spec };
    }).filter(Boolean).sort((a, b) => b.spec - a.spec);
    const cache = new Map();
    return key => {
      let hit = cache.get(key); if (hit) return hit;
      const [st, pos, spr, pot, bk, face] = key.split('|'), b = parseInt(bk, 10), d = bk.endsWith('d');
      const row = rows.find(r => matchPart(r.p[0], st) && matchPart(r.p[1], pos) && matchPart(r.p[2], spr) && matchPart(r.p[3], pot) && b >= r.lo && b <= r.hi && (!r.draw || d) && matchPart(r.p[5], face));
      hit = row ? row.dist : null; cache.set(key, hit); return hit;
    };
  }
  /* 전략 JSON을 쓸 수 있는 꼴로 — 레인지 글은 칸 집합으로, 포스트플랍 표는 찾기 함수로. 틀린 곳은 errors에 */
  function compileStrategy(js){
    const errors = PP.checkHoldemStrategy(js);   // 설치할 때 검사기가 쓴 것과 같은 검사
    if (!js || typeof js !== 'object') return { errors };
    const types = js.types || {}, pre = {};
    const walk = o => typeof o === 'string' ? rangeSet(o) : o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? v : walk(v)])) : o;
    for (const [id, t] of Object.entries(types)) if (t && typeof t === 'object') pre[id] = walk(t.preflop || {});
    const ex = js.exploit || {}, exRanges = walk(ex.ranges || {});
    return { errors, raw: js, types, pre, post: compilePost(js.postflop), exploit: ex, exRanges, sizes: js.sizes || {}, buckets: (js.equity && js.equity.buckets) || [0.25, 0.35, 0.45, 0.52, 0.58, 0.64, 0.71, 0.78, 0.86],
      sims: Math.max(50, Math.min(2000, (js.equity && js.equity.sims) || 300)), spr: (js.spr) || [2, 6] };
  }
  // 유형의 프리플랍 값 — 그 유형에 없으면 base(기본 regular)의 것. path 끝은 포지션·그룹 같은 칸이라 * 로 되짚는다
  function preOf(S, typeId, keys){
    const chain = [typeId, (S.types[typeId] || {}).base || 'regular', 'regular'];
    for (const id of chain){
      let o = S.pre[id]; if (!o) continue;
      let ok = true;
      for (const k of keys){ if (o && typeof o === 'object' && !(o instanceof Set)){ o = o[k] !== undefined ? o[k] : o['*']; if (o === undefined){ ok = false; break; } } else { ok = false; break; } }
      if (ok && o !== undefined) return o;
    }
    return null;
  }
  const inSet = (s, h) => s instanceof Set && s.has(h);

  /* ---------------- HUD — 좌석마다 센 것. 익스플로잇 봇이 이것만 보고 상대를 읽는다(숨은 카드는 보지 않는다) ---------------- */
  const blankStat = () => ({ hands: 0, vpip: 0, pfr: 0, agg: 0, calls: 0, flop: 0, sd: 0, sdWon: 0, cbF: 0, cbFold: 0, tbF: 0, tbFold: 0, net: 0 });
  function statsOf(s, bb){
    const r = (a, b) => b ? a / b : null;
    return { hands: s.hands, vpip: r(s.vpip, s.hands), pfr: r(s.pfr, s.hands), af: s.calls ? s.agg / s.calls : s.agg ? s.agg : null, wtsd: r(s.sd, s.flop),
      fcb: r(s.cbFold, s.cbF), f3b: r(s.tbFold, s.tbF), net: s.net, bb100: s.hands ? s.net / bb / s.hands * 100 : null };
  }
  /* 상대 유형 추정 — 핸드가 적으면 확신이 낮다(conf = n / (n + k)). 지표가 비면 사전값 */
  function classify(st, S){
    const ex = S.exploit || {}, pri = ex.priors || {}, c = ex.classify || {}, k = ex.confidence_k || 60;
    const n = st.hands || 0, v = (x, p) => x == null ? p : x;
    const vpip = v(st.vpip, pri.vpip ?? 0.25), pfr = v(st.pfr, pri.pfr ?? 0.18), af = v(st.af, pri.af ?? 2), fcb = v(st.fcb, pri.fcb ?? 0.5), wtsd = v(st.wtsd, pri.wtsd ?? 0.28);
    const M = c.maniac || {}, ST = c.station || {}, PA = c.passive || {};
    let cls = 'regular';
    if (vpip >= (M.vpip ?? 0.4) && pfr >= (M.pfr ?? 0.25) && af >= (M.af ?? 2.5)) cls = 'maniac';
    else if (vpip >= (ST.vpip ?? 0.35) && af <= (ST.af_max ?? 1.6) && (fcb <= (ST.fcb_max ?? 0.4) || wtsd >= (ST.wtsd ?? 0.38))) cls = 'station';
    else if (vpip >= (PA.vpip ?? 0.3) && pfr <= (PA.pfr_max ?? 0.12)) cls = 'passive';
    return { cls, conf: n / (n + k), n };
  }
  const CLS_KO = { regular: '레귤러', station: '콜링스테이션', maniac: '매니악', passive: '패시브 피시' };

  /* ---------------- 테이블 ---------------- */
  function createTable(o){
    const S = o.strategy && o.strategy.post ? o.strategy : compileStrategy(o.strategy);
    const n = o.seats || 6, bb = o.bb || 100, sb = o.sb || bb / 2;
    const t = { S, n, sb, bb, stack: o.stack || bb * 100, rng: o.rng || rngOf(o.seed), seats: [], button: -1, handNo: 0, hand: null,
      hud: Array.from({ length: n }, () => blankStat()), flow: Array.from({ length: n }, () => new Array(n).fill(0)), sims: o.sims || S.sims };
    for (let i = 0; i < n; i++) t.seats.push({ seat: i, type: (o.types || [])[i] || 'regular', human: i === o.human });
    return t;
  }
  function setType(t, seat, type, human){
    t.seats[seat] = { seat, type, human: !!human }; t.hud[seat] = blankStat();
    t.flow.forEach((row, i) => { row[seat] = 0; if (i === seat) row.fill(0); });   // 새 사람이 앉았다 — 그 자리의 기록은 새로 센다
  }
  const posName = (h, seat) => POS_N[h.n][(seat - h.button + h.n) % h.n];
  const potOf = h => h.ps.reduce((n, p) => n + p.total, 0);
  const nextSeat = (h, from, ok) => { for (let k = 1; k <= h.n; k++){ const i = (from + k) % h.n; if (ok(h.ps[i])) return i; } return -1; };

  /* 새 핸드 — fix(테스트용)를 주면 { holes: [[카드,카드]…], board: [카드×5], stacks: [칩…], button } 그대로 */
  function startHand(t, fix){
    t.handNo++; t.button = fix && fix.button != null ? fix.button : (t.button + 1) % t.n;
    const n = t.n;
    let deck = Array.from({ length: 52 }, (_, i) => i);
    for (let i = 51; i > 0; i--){ const k = Math.floor(t.rng() * (i + 1)); const x = deck[i]; deck[i] = deck[k]; deck[k] = x; }
    if (fix && fix.holes){ const used = new Set([...fix.holes.flat(), ...(fix.board || [])]); deck = [...deck.filter(c => !used.has(c)), ...(fix.board || []).slice().reverse()]; }
    const ps = t.seats.map((s, i) => { const st = fix && fix.stacks ? fix.stacks[i] : t.stack;
      return { seat: s.seat, type: s.type, human: s.human, start: st, chips: st, hole: fix && fix.holes ? fix.holes[i].slice() : [deck.pop(), deck.pop()], bet: 0, total: 0, folded: false, allin: false, acted: false, seen: -1 }; });
    const h = { no: t.handNo, n, button: t.button, ps, deck, board: [], street: 0, bet: 0, raiseSize: t.bb, raiseNo: 0, log: [], pre: { raises: 0, raisers: [], limpers: [] }, pfa: null, sawFlop: [], eq: {}, done: false, result: null, bb: t.bb };
    const sbSeat = n === 2 ? t.button : (t.button + 1) % n, bbSeat = n === 2 ? (t.button + 1) % n : (t.button + 2) % n;
    const post = (seat, amt, kind) => { const p = ps[seat], a = Math.min(amt, p.chips); p.chips -= a; p.bet += a; p.total += a; if (!p.chips) p.allin = true; h.log.push(entry(h, seat, kind, a, '')); };
    post(sbSeat, t.sb, 'sb'); post(bbSeat, t.bb, 'bb');
    h.bet = t.bb; h.bbSeat = bbSeat; h.sbSeat = sbSeat;
    h.cur = n === 2 ? sbSeat : (bbSeat + 1) % n;
    t.hand = h;
    return h;
  }
  function entry(h, seat, type, amount, reason, extra){
    return { street: h.street, seat, pos: posName(h, seat), type, amount, to: h.ps[seat].bet, pot: potOf(h), chips: h.ps.map(p => p.chips), reason, ...(extra || {}) };
  }
  // 지금 차례인 사람이 할 수 있는 것
  function legal(h, seat = h.cur){
    const p = h.ps[seat], toCall = Math.max(0, h.bet - p.bet), others = h.ps.filter(q => q.seat !== seat && !q.folded && !q.allin).length;
    const maxTo = p.bet + p.chips, minTo = Math.min(maxTo, h.bet + Math.max(h.raiseSize, h.bb));
    // 레이즈할 수 있나 — 이번 스트리트에 아직 안 했거나, 내가 한 뒤에 다 채운 레이즈가 있었고, 받아 줄 사람이 남았을 때
    const canRaise = p.chips > toCall && (p.seen === -1 || p.seen < h.raiseNo) && others > 0;
    return { toCall: Math.min(toCall, p.chips), canCheck: toCall === 0, canRaise, minTo, maxTo, pot: potOf(h), bet: h.bet };
  }
  /* 행동 하나: { type: fold|check|call|raise, to } — raise의 to는 이번 스트리트에 낼 총액. 틀린 값은 가까운 맞는 값으로 고친다 */
  function act(t, a, reason = '', extra){
    const h = t.hand; if (!h || h.done) return null;
    const seat = h.cur, p = h.ps[seat], L = legal(h, seat);
    let type = a.type;
    if (type === 'check' && !L.canCheck) type = 'call';
    if (type === 'call' && L.toCall === 0) type = 'check';
    if (type === 'raise' && !L.canRaise) type = L.toCall ? 'call' : 'check';
    if (type === 'fold' && L.canCheck) type = 'check';   // 공짜로 볼 수 있으면 접지 않는다
    let kind = type, amount = 0;
    const before = h.bet;
    if (type === 'fold') p.folded = true;
    else if (type === 'call'){ amount = L.toCall; p.chips -= amount; p.bet += amount; p.total += amount; if (!p.chips) { p.allin = true; kind = 'allin'; } }
    else if (type === 'raise'){
      let to = Math.round(Number(a.to) || 0);
      to = Math.max(L.minTo, Math.min(L.maxTo, to));
      amount = to - p.bet; p.chips -= amount; p.bet = to; p.total += amount;
      const inc = to - h.bet;
      kind = h.bet === 0 ? 'bet' : 'raise';
      if (inc >= h.raiseSize){ h.raiseSize = inc; h.raiseNo++; }   // 다 채운 레이즈만 이미 한 사람에게 다시 레이즈할 권리를 준다
      h.bet = Math.max(h.bet, to);
      for (const q of h.ps) if (q !== p && !q.folded && !q.allin) q.acted = false;
      if (!p.chips){ p.allin = true; kind = 'allin'; }
      if (h.street === 0){ h.pre.raises++; h.pre.raisers.push(seat); h.pfa = seat; }
    }
    if (h.street === 0 && (type === 'call') && h.pre.raises === 0 && seat !== h.bbSeat) h.pre.limpers.push(seat);
    p.acted = true; p.seen = h.raiseNo;
    const e = entry(h, seat, kind, amount, reason, extra);
    e.raised = type === 'raise' && p.bet > before;   // 벳·레이즈(올인 레이즈 포함) — 올인 콜과 가른다
    h.log.push(e);
    advance(t);
    return e;
  }
  function advance(t){
    const h = t.hand, live = h.ps.filter(p => !p.folded);
    if (live.length === 1) return finish(t);
    const can = live.filter(p => !p.allin), pending = can.filter(p => !p.acted || p.bet < h.bet);
    const over = !pending.length || (can.length <= 1 && (!can.length || can[0].bet >= h.bet));
    if (!over){ h.cur = nextSeat(h, h.cur, q => !q.folded && !q.allin && (!q.acted || q.bet < h.bet)); return; }
    for (const p of h.ps){ p.bet = 0; p.acted = false; p.seen = -1; }
    h.bet = 0; h.raiseSize = t.bb; h.raiseNo = 0;
    if (h.street === 3) return finish(t);
    const deal = () => { h.street++; const k = h.street === 1 ? 3 : 1; for (let i = 0; i < k; i++) h.board.push(h.deck.pop());
      if (h.street === 1) h.sawFlop = live.map(p => p.seat);
      h.log.push({ street: h.street, seat: -1, type: 'deal', board: h.board.slice(), pot: potOf(h), chips: h.ps.map(p => p.chips) }); };
    if (can.length <= 1){ while (h.street < 3) deal(); return finish(t); }   // 남은 사람이 다 올인 — 보드를 끝까지 깐다
    deal();
    h.cur = nextSeat(h, h.button, q => !q.folded && !q.allin);
  }
  /* 팟 나누기 — 낸 칩(total)으로 층을 쌓아 메인팟·사이드팟을 만든다. 낸 사람이 하나뿐인 층(콜 받지 못한 벳)은 그 사람에게 돌아간다 */
  function pots(ps){
    const rem = ps.map(p => p.total), out = [];
    for (;;){
      const live = ps.filter((p, i) => !p.folded && rem[i] > 0);
      if (!live.length) break;
      const L = Math.min(...live.map(p => rem[p.seat])), from = rem.map(() => 0);
      let amt = 0; for (let i = 0; i < rem.length; i++){ const x = Math.min(rem[i], L); amt += x; rem[i] -= x; from[i] = x; }
      out.push({ amount: amt, eligible: live.map(p => p.seat), from });
    }
    const left = rem.reduce((a, b) => a + b, 0);   // 접은 사람이 더 낸 칩(있을 수 없지만) — 마지막 팟에
    if (left && out.length){ const last = out[out.length - 1]; last.amount += left; rem.forEach((x, i) => { last.from[i] += x; }); }
    return out;
  }
  function finish(t){
    const h = t.hand, live = h.ps.filter(p => !p.folded), show = live.length > 1;
    const score = {}; if (show) for (const p of live) score[p.seat] = evalHand([...p.hole, ...h.board]);
    const order = s => (s - h.button - 1 + 2 * h.n) % h.n;   // 버튼 왼쪽부터 — 나눠 떨어지지 않는 칩을 받는 순서
    const won = h.ps.map(() => 0), list = pots(h.ps).map(pt => {
      const best = pt.eligible.length === 1 ? null : Math.max(...pt.eligible.map(s => score[s]));
      const winners = (best == null ? pt.eligible : pt.eligible.filter(s => score[s] === best)).sort((a, b) => order(a) - order(b));
      const each = Math.floor(pt.amount / winners.length); let odd = pt.amount - each * winners.length;
      for (const s of winners){ won[s] += each + (odd > 0 ? 1 : 0); odd--; }
      // 누가 누구에게서 땄나 — 이 팟에 낸 칩을 이긴 사람 수로 나눠 흐름 행렬에(flow[딴 사람][낸 사람])
      if (t.flow) for (const w of winners) pt.from.forEach((x, c) => { if (c !== w && x) { t.flow[w][c] += x / winners.length; t.flow[c][w] -= x / winners.length; } });
      return { amount: pt.amount, eligible: pt.eligible, winners, back: show && pt.eligible.length === 1 };   // back: 콜 받지 못해 돌려받은 칩
    });
    h.ps.forEach((p, i) => { p.chips += won[i]; });
    h.done = true;
    h.result = { showdown: show, pots: list, won, net: h.ps.map(p => p.chips - p.start), score: show ? score : {}, names: show ? Object.fromEntries(Object.entries(score).map(([s, v]) => [s, handName(v)])) : {} };
    h.log.push({ street: h.street, seat: -1, type: 'end', pot: 0, chips: h.ps.map(p => p.chips) });
    record(t, h);
  }
  // HUD 집계 — 끝난 핸드의 기록을 한 번 훑는다
  function record(t, h){
    const pre = h.log.filter(e => e.street === 0 && e.seat >= 0 && !['sb', 'bb'].includes(e.type));
    h.ps.forEach((p, i) => {
      const s = t.hud[i], mine = pre.filter(e => e.seat === i);
      s.hands++;
      if (mine.some(e => ['call', 'raise', 'bet', 'allin'].includes(e.type))) s.vpip++;
      if (mine.some(e => e.raised)) s.pfr++;
      for (const e of h.log) if (e.seat === i && e.street > 0){ if (e.raised) s.agg++; else if (e.type === 'call' || e.type === 'allin') s.calls++; }
      if (h.sawFlop.includes(i)){ s.flop++; if (h.result.showdown && !p.folded) { s.sd++; if (h.result.won[i] > 0) s.sdWon++; } }
      s.net += h.result.net[i];
    });
    // 3벳에 폴드 — 처음 연 사람이 3벳을 받고 처음 한 행동
    const opens = pre.filter(e => e.raised);
    if (opens.length >= 2){
      const opener = opens[0].seat, after = pre.slice(pre.indexOf(opens[1]) + 1), r = after.find(e => e.seat === opener);
      const between = after.slice(0, r ? after.indexOf(r) : 0).some(e => e.raised);
      if (r && !between){ t.hud[opener].tbF++; if (r.type === 'fold') t.hud[opener].tbFold++; }
    }
    // C벳에 폴드 — 프리플랍 마지막 레이저가 플랍 첫 벳을 했을 때, 그 벳에 바로 한 대답
    if (h.pfa != null){
      const flop = h.log.filter(e => e.street === 1 && e.seat >= 0);
      const fb = flop.findIndex(e => e.type === 'bet' || (e.type === 'allin' && e.raised));
      if (fb >= 0 && flop[fb].seat === h.pfa){
        for (const e of flop.slice(fb + 1)){ if (e.seat === h.pfa || e.raised) break; t.hud[e.seat].cbF++; if (e.type === 'fold') t.hud[e.seat].cbFold++; }
      }
    }
  }

  /* ---------------- 봇 판단 ---------------- */
  const pct = x => `${Math.round(x * 100)}%`;
  const fmtBB = (c, bb) => { const v = c / bb; return `${Math.abs(v) >= 100 || Number.isInteger(v) ? Math.round(v) : v.toFixed(1)}bb`; };
  const posGroup = p => ['UTG', 'HJ'].includes(p) ? 'early' : ['CO', 'BTN'].includes(p) ? 'late' : p === 'SB' ? 'sb' : 'early';
  function pick(dist, rng){
    const ks = Object.keys(dist).filter(k => dist[k] > 0), tot = ks.reduce((n, k) => n + dist[k], 0);
    let x = rng() * tot; for (const k of ks){ x -= dist[k]; if (x <= 0) return k; } return ks[ks.length - 1];
  }
  const roundTo = (v, step) => Math.round(v / step) * step;
  // 상대 레인지 폭 — 프리플랍에 한 행동으로 좁힌다. 익스플로잇 봇은 HUD를, 다른 봇은 사전값을 쓴다
  function widthOf(t, h, seat, me){
    const ex = t.S.exploit || {}, pri = ex.priors || {}, useHud = !!(t.S.types[t.seats[me].type] || {}).exploit;
    const st = statsOf(t.hud[seat], t.bb), w = classify(st, t.S).conf, mix = (x, p) => useHud && x != null ? p + (x - p) * w : p;
    const vpip = mix(st.vpip, pri.vpip ?? 0.25), pfr = mix(st.pfr, pri.pfr ?? 0.18);
    const pre = h.log.filter(e => e.street === 0 && e.seat === seat && !['sb', 'bb'].includes(e.type)), last = pre[pre.length - 1];
    if (!last) return 1;
    const rs = pre.filter(e => e.raised).length, raisesAll = h.pre.raises;
    if (rs) return Math.max(0.03, raisesAll >= 3 ? pfr * 0.2 : raisesAll === 2 ? pfr * 0.4 : pfr);
    if (last.type === 'call' || last.type === 'allin') return Math.max(0.05, raisesAll >= 2 ? vpip * 0.35 : raisesAll === 1 ? vpip * 0.8 : vpip * 1.2);
    return 1;
  }
  function bucketOf(t, h, p){
    const key = `${h.street}|${p.seat}|${h.ps.filter(q => !q.folded).length}`;
    if (h.eq[key]) return h.eq[key];
    const opps = h.ps.filter(q => !q.folded && q.seat !== p.seat), widths = opps.map(q => widthOf(t, h, q.seat, p.seat));
    const e = equity(p.hole, h.board, widths, t.sims, t.rng), e1 = Math.pow(e, 1 / Math.max(1, opps.length));
    let b = 1; for (const th of t.S.buckets) if (e1 >= th) b++;
    const r = { e, e1, bucket: Math.min(10, b), draw: drawOf(p.hole, h.board) };
    h.eq[key] = r; return r;
  }
  // 익스플로잇 봇이 이번 결정에서 볼 상대 — 벳을 받았으면 벳한 사람, 헤즈업이면 그 사람, 여럿이면 모두 같은 유형일 때만
  function targetOf(t, h, me, facing){
    const opps = h.ps.filter(q => !q.folded && q.seat !== me);
    const read = s => ({ seat: s, ...classify(statsOf(t.hud[s], t.bb), t.S) });
    if (facing){ const last = [...h.log].reverse().find(e => e.street === h.street && e.seat >= 0 && e.seat !== me && (e.type === 'bet' || e.type === 'raise' || e.raised)); if (last) return read(last.seat); }
    if (opps.length === 1) return read(opps[0].seat);
    const rs = opps.map(q => read(q.seat));
    return rs.every(r => r.cls === rs[0].cls) ? { ...rs[0], conf: Math.min(...rs.map(r => r.conf)) } : null;
  }

  function decide(t){
    const h = t.hand, p = h.ps[h.cur], L = legal(h, p.seat), type = t.seats[p.seat].type;
    return h.street === 0 ? decidePre(t, h, p, L, type) : decidePost(t, h, p, L, type);
  }

  function decidePre(t, h, p, L, type){
    const S = t.S, pos = posName(h, p.seat), hc = classOf(p.hole[0], p.hole[1]), sz = S.sizes || {}, bb = t.bb, rng = t.rng;
    const T = S.types[type] || {}, isEx = !!T.exploit, exR = S.exRanges || {}, EX = S.exploit || {};
    const R = (...k) => preOf(S, type, k), raiseTo = v => ({ type: 'raise', to: roundTo(v, 10) });
    const raises = h.pre.raises, limpers = h.pre.limpers.length, out = (a, why, label) => ({ ...a, reason: `${why} → ${label}`, label });
    const read = s => classify(statsOf(t.hud[s], t.bb), S), str = s => { const r = read(s); return `${CLS_KO[r.cls]}(확신 ${pct(r.conf)})`; };
    if (raises === 0){
      if (limpers === 0){
        if (pos === 'BB') return out({ type: 'check' }, `${hc} · 모두 폴드`, '체크');
        if (inSet(R('open', pos), hc)) { const v = (pos === 'SB' ? sz.sb_open_bb ?? 3 : sz.open_bb ?? 2.5) * bb; return out(raiseTo(v), `${pos} 오픈 레인지에 ${hc}`, `오픈 ${fmtBB(v, bb)}`); }
        if (inSet(R('limp', pos), hc)) return out({ type: 'call' }, `${pos} 림프 레인지에 ${hc}`, '림프');
        return out({ type: 'fold' }, `${pos} 오픈 레인지 밖 ${hc}`, '폴드');
      }
      // 림퍼가 있다 — 아이솔레이트하거나 같이 들어가거나
      let iso = inSet(R('iso', pos), hc), why = `림퍼 ${limpers}명 · ${pos} 아이솔 레인지에 ${hc}`;
      if (isEx && !iso){
        const fish = h.pre.limpers.map(read).filter(r => r.cls === 'passive' || r.cls === 'station');
        if (fish.length && inSet(exR.iso_wide, hc) && rng() < Math.max(...fish.map(r => r.conf)) * (EX.max_strength ?? 0.9)){ iso = true; why = `림퍼 ${str(h.pre.limpers[0])} → 넓게 아이솔(${hc})`; }
      }
      if (iso){ const v = ((sz.iso_bb ?? 3.5) + (sz.iso_per_limper_bb ?? 1) * (limpers - 1)) * bb + (pos === 'BB' || pos === 'SB' ? bb : 0); return out(raiseTo(v), why, `아이솔 ${fmtBB(v, bb)}`); }
      if (pos === 'BB') return out({ type: 'check' }, `림프 팟 · ${hc}`, '체크');
      if (inSet(R(pos === 'SB' ? 'complete' : 'overlimp', pos), hc)) return out({ type: 'call' }, `림퍼 ${limpers}명 · 같이 림프할 ${hc}`, pos === 'SB' ? '컴플리트' : '오버림프');
      return out({ type: 'fold' }, `림프 팟 · 레인지 밖 ${hc}`, '폴드');
    }
    const opener = h.pre.raisers[0], oPos = posName(h, opener), grp = posGroup(oPos), last = h.pre.raisers[h.pre.raisers.length - 1];
    if (raises === 1){
      let r3 = inSet(R('vs_open', pos, grp, '3bet'), hc), call = inSet(R('vs_open', pos, grp, 'call'), hc), why = `${oPos} 오픈 vs ${pos}`;
      if (isEx){
        const r = read(opener), s = r.conf * (EX.max_strength ?? 0.9);
        if (r.cls === 'regular' && !r3){ const f3 = statsOf(t.hud[opener], bb).f3b, hi = (EX.classify || {}).fold3b_high ?? 0.6;
          if (f3 != null && f3 >= hi && inSet(exR.three_bet_bluff, hc) && rng() < s){ r3 = true; why = `${oPos} 레귤러 3벳에 폴드 ${pct(f3)} → 3벳 블러프`; } }
        if (r.cls === 'maniac' && !r3 && !call && inSet(exR.maniac_call, hc) && rng() < s){ call = true; why = `${oPos} ${str(opener)} → 넓게 콜`; }
        if (r.cls === 'maniac' && inSet(exR.maniac_3bet, hc) && rng() < s){ r3 = true; why = `${oPos} ${str(opener)} → 밸류 3벳`; }
        if ((r.cls === 'station' || r.cls === 'passive') && r3 && !inSet(exR.value_3bet, hc)){ r3 = false; call = call || inSet(exR.value_3bet, hc); why = `${oPos} ${str(opener)} → 3벳 블러프 빼기`; }
      }
      if (r3){ const ip = order(h, p.seat) > order(h, opener), callers = h.log.filter(e => e.street === 0 && e.type === 'call' && e.to === h.bet).length;
        const v = h.bet * (ip ? sz.three_bet_ip_x ?? 3 : sz.three_bet_oop_x ?? 3.8) + callers * h.bet;   // 콜한 사람이 있으면 그만큼 키운다(스퀴즈)
        return out(raiseTo(v), `${why}: 3벳 레인지에 ${hc}`, `3벳 ${fmtBB(v, bb)}`); }
      if (call) return out({ type: 'call' }, `${why}: 콜 레인지에 ${hc}`, '콜');
      return out({ type: 'fold' }, `${why}: 레인지 밖 ${hc}`, '폴드');
    }
    if (raises === 2){
      const ip = order(h, p.seat) > order(h, last), side = p.seat === opener ? (ip ? 'IP' : 'OOP') : 'cold';
      let r4 = inSet(R('vs_3bet', side, '4bet'), hc), call = inSet(R('vs_3bet', side, 'call'), hc), why = `${posName(h, last)} 3벳 vs ${pos}`;
      if (isEx){ const r = read(last), s = r.conf * (EX.max_strength ?? 0.9);
        if (r.cls === 'maniac' && !r4 && !call && inSet(exR.maniac_call, hc) && rng() < s){ call = true; why += ` · ${str(last)} → 넓게 콜`; }
        if ((r.cls === 'passive' || r.cls === 'station') && call && !inSet(exR.value_3bet, hc) && rng() < s){ call = false; why += ` · ${str(last)} 3벳은 강함`; } }
      if (r4){ const v = h.bet * (sz.four_bet_x ?? 2.3); return out(raiseTo(v), `${why}: 4벳 레인지에 ${hc}`, `4벳 ${fmtBB(v, bb)}`); }
      if (call) return out({ type: 'call' }, `${why}: 콜 레인지에 ${hc}`, '콜');
      return out({ type: 'fold' }, `${why}: 레인지 밖 ${hc}`, '폴드');
    }
    let jam = inSet(R('vs_4bet', 'jam'), hc), call = inSet(R('vs_4bet', 'call'), hc), why = `${posName(h, last)} ${raises + 1}벳 vs ${pos}`;
    if (isEx){ const r = read(last); if (r.cls === 'maniac' && inSet(exR.maniac_3bet, hc) && rng() < r.conf){ jam = true; why += ` · ${str(last)}`; } }
    if (jam) return out({ type: 'raise', to: L.maxTo }, `${why}: 올인 레인지에 ${hc}`, '올인');
    if (call) return out({ type: 'call' }, `${why}: 콜 레인지에 ${hc}`, '콜');
    return out({ type: 'fold' }, `${why}: 레인지 밖 ${hc}`, '폴드');
  }
  // 포스트플랍 행동 순서(작을수록 먼저) — 버튼이 마지막
  const order = (h, seat) => (seat - h.button - 1 + 2 * h.n) % h.n;

  function decidePost(t, h, p, L, type){
    const S = t.S, rng = t.rng, bb = t.bb, T = S.types[type] || {}, M = T.post || {};
    const b = bucketOf(t, h, p), live = h.ps.filter(q => !q.folded);
    const ip = live.every(q => q.seat === p.seat || order(h, q.seat) < order(h, p.seat)) ? 'IP' : 'OOP';
    const pot = L.pot, toCall = L.toCall, frac = toCall ? toCall / Math.max(1, pot - toCall) : 0;
    const face = !toCall ? 'none' : frac <= 0.45 ? '33' : frac <= 0.8 ? '66' : frac <= 1.2 ? '100' : 'over';
    const eff = Math.min(p.chips, Math.max(...live.filter(q => q.seat !== p.seat).map(q => q.chips + q.bet - p.bet)));
    const spr = eff / Math.max(1, pot), sprK = spr < S.spr[0] ? 'low' : spr < S.spr[1] ? 'mid' : 'high';
    const potK = h.pre.raises === 0 ? 'limp' : h.pre.raises === 1 ? 'srp' : '3bet';
    const bk = `${b.bucket}${b.draw ? 'd' : ''}`, key = `${STREETS[h.street]}|${ip}|${sprK}|${potK}|${bk}|${face}`;
    const base = S.post(key) || (face === 'none' ? { x: 1 } : { f: 0.6, c: 0.4 });
    let dist = { ...base };
    const isBlf = a => b.bucket <= 3 && !b.draw && (a[0] === 'b' || a[0] === 'r' || a === 'ai');
    // 유형 배수 — 콜링스테이션은 콜을, 매니악은 벳·레이즈를 키운다
    for (const a of Object.keys(dist)){
      let m = 1;
      if (a === 'f') m *= M.fold ?? 1; else if (a === 'c') m *= M.call ?? 1; else if (a === 'x') m *= M.check ?? 1;
      else if (a[0] === 'b') m *= M.bet ?? 1; else if (a[0] === 'r') m *= M.raise ?? 1; else if (a === 'ai') m *= face === 'none' ? (M.bet ?? 1) : (M.raise ?? 1);
      if (isBlf(a)) m *= M.bluff ?? 1;
      dist[a] *= m;
    }
    // 최소 콜 비율(call_floor) — 콜링스테이션처럼 조금이라도 걸린 패(floor_bucket 이상)는 벳 크기별로 이만큼은 콜한다
    const fl = face !== 'none' && M.call_floor ? M.call_floor[face] : null;
    if (fl != null && b.bucket >= (M.floor_bucket ?? 2)){
      const tot = Object.values(dist).reduce((n, v) => n + v, 0) || 1, c = (dist.c || 0) / tot;
      if (c < fl){ for (const a of Object.keys(dist)) dist[a] = a === 'c' ? 0 : dist[a] / tot * (1 - fl) / (1 - c || 1); dist.c = fl; }
    }
    if (M.size > 0){ const up = { b33: 'b66', b66: 'b100', b100: 'b150', r66: 'r100' }, d2 = {}; for (const [a, v] of Object.entries(dist)){ const k = up[a] || a; d2[k] = (d2[k] || 0) + v; } dist = d2; }
    // 프리플랍 레이저의 플랍 첫 벳(C벳)은 조금 더 자주
    if (h.street === 1 && face === 'none' && h.pfa === p.seat && S.raw.cbet_boost){ for (const a of Object.keys(dist)) if (a[0] === 'b') dist[a] *= S.raw.cbet_boost; }
    let note = '';
    if (T.exploit){
      const tg = targetOf(t, h, p.seat, !!toCall);
      if (tg && tg.cls !== 'regular' || tg && tg.cls === 'regular' && h.street === 3 && toCall){
        const s = tg.conf * ((S.exploit || {}).max_strength ?? 0.9), ex = exploitDist(tg.cls, dist, b, face, h, p, L, S);
        if (ex){ const all = new Set([...Object.keys(dist), ...Object.keys(ex)]), tot = d => Object.values(d).reduce((n, v) => n + v, 0) || 1, A = tot(dist), B = tot(ex);
          const d2 = {}; for (const a of all) d2[a] = (1 - s) * (dist[a] || 0) / A + s * (ex[a] || 0) / B; dist = d2; note = `상대 ${CLS_KO[tg.cls]}${tg.conf < 0.5 ? `(확신 ${pct(tg.conf)})` : ''}`; }
      }
    }
    // 레이즈할 수 없으면(이미 올인한 상대뿐이거나 다시 열리지 않은 액션) 공격 행동은 콜·체크로
    if (!L.canRaise){ const to = toCall ? 'c' : 'x'; for (const a of Object.keys(dist)) if (a[0] === 'r' || a[0] === 'b' || a === 'ai'){ dist[to] = (dist[to] || 0) + dist[a]; delete dist[a]; } }
    const a = pick(dist, rng);
    const lead = `에쿼티 버킷 ${b.bucket}${b.draw ? `·${b.draw}` : ''}`;
    const facing = toCall ? `${STREET_KO[h.street]} ${face === 'over' ? '오버벳' : `팟 ${face}%`} 벳에` : '';
    const parts = [lead, note || facing].filter(Boolean).join(', ');
    const action = toAction(a, L, p, b, face, bb);
    return { ...action, reason: `${parts} → ${action.label}`, label: action.label, key, prob: dist[a] / Object.values(dist).reduce((n, v) => n + v, 0) };
  }
  function toAction(a, L, p, b, face, bb){
    const pot = L.pot, size = { b33: 0.33, b66: 0.66, b100: 1, b150: 1.5, r66: 0.66, r100: 1 }[a];
    const kind = b.bucket >= 6 ? '밸류' : b.draw ? '세미블러프' : b.bucket <= 3 ? '블러프' : '';
    if (a === 'x') return { type: 'check', label: '체크' };
    if (a === 'f') return { type: 'fold', label: '폴드' };
    if (a === 'c') return { type: 'call', label: L.toCall >= p.chips ? '콜(올인)' : '콜' };
    if (a === 'ai' || !size) return { type: 'raise', to: L.maxTo, label: '올인' };
    let to = a[0] === 'b' ? pot * size : L.bet + size * (pot + L.toCall);
    to = Math.max(L.minTo, roundTo(to, 10));
    if (to >= L.maxTo * 0.85) return { type: 'raise', to: L.maxTo, label: '올인' };
    if (a[0] === 'b') return { type: 'raise', to, label: size === 1.5 ? `${kind ? kind + ' ' : ''}오버벳 150%` : `${kind === '밸류' ? '밸류벳' : kind || '벳'} ${Math.round(size * 100)}%` };
    return { type: 'raise', to, label: `레이즈 ${fmtBB(to, bb)}${b.bucket <= 3 && !b.draw ? '(블러프)' : ''}` };
  }
  /* 상대 유형별 착취 분포 — 기본 분포와 확신만큼 섞는다(핸드가 적으면 거의 기본 전략) */
  function exploitDist(cls, dist, b, face, h, p, L, S){
    const B = b.bucket, river = h.street === 3, d = b.draw, facedRaise = face !== 'none' && h.log.some(e => e.street === h.street && e.seat === p.seat && ['bet', 'raise'].includes(e.type));
    if (cls === 'station'){   // 블러프는 빼고, 얇고 크게 밸류
      if (face === 'none') return B >= 8 ? { b100: 0.6, b150: 0.3, b66: 0.1 } : B === 7 ? { b100: 0.5, b66: 0.5 } : B === 6 ? { b66: 0.7, b33: 0.2, x: 0.1 } : B === 5 ? { b33: 0.5, x: 0.5 } : d && !river ? { x: 0.7, b66: 0.3 } : { x: 1 };
      // 스테이션은 거의 벳하지 않는다 — 벳·레이즈가 오면 강하다고 보고 좁게 받는다
      return B >= 9 ? { r100: 0.5, c: 0.5 } : B >= 7 ? { c: 1 } : B === 6 && face === '33' ? { c: 0.7, f: 0.3 } : d && !river && face !== 'over' ? { c: 0.5, f: 0.5 } : { f: 1 };
    }
    if (cls === 'maniac'){    // 블러프캐치를 넓히고 강한 패는 덫
      if (face === 'none') return B >= 8 ? (river ? { b100: 0.6, b66: 0.4 } : { x: 0.75, b33: 0.25 }) : B >= 5 ? { x: 0.85, b33: 0.15 } : { x: 1 };
      return B >= 8 ? (river ? { r100: 0.5, ai: 0.4, c: 0.1 } : { c: 0.8, r100: 0.2 }) : B >= 4 ? { c: 1 } : B === 3 || d ? { c: 0.6, f: 0.4 } : { f: 1 };
    }
    if (cls === 'passive'){   // 패시브 피시의 레이즈·큰 벳은 강하다 — 원페어는 접는다
      if (face === 'none') return B >= 6 ? { b66: 0.7, b100: 0.3 } : B >= 4 ? { x: 0.6, b33: 0.4 } : { x: 0.85, b33: 0.15 };
      if (facedRaise || ['100', 'over'].includes(face)) return B >= 9 ? { c: 0.6, r100: 0.4 } : B >= 8 ? { c: 1 } : d && !river && face !== 'over' ? { c: 0.4, f: 0.6 } : { f: 1 };
      return B >= 8 ? { c: 0.7, r66: 0.3 } : B >= 6 ? { c: 0.8, f: 0.2 } : d ? { c: 0.7, f: 0.3 } : { f: 1 };
    }
    if (cls === 'regular' && river && ['100', 'over'].includes(face)) return B >= 8 ? { ...dist } : B >= 7 ? { c: 0.6, f: 0.4 } : { f: 1 };   // 리버 큰 벳은 블러프가 적다
    return null;
  }

  /* 사람 차례인가, 봇 차례인가, 끝났나 */
  const turnOf = t => !t.hand || t.hand.done ? 'done' : t.seats[t.hand.cur].human ? 'human' : 'bot';
  function step(t){ if (turnOf(t) !== 'bot') return null; const d = decide(t); return act(t, d, d.reason, { label: d.label }); }
  /* N핸드 바로 — 봇끼리만. 칩 총량을 핸드마다 견주고, 틀리면 멈춘다 */
  function runHands(t, count, onHand){
    for (let i = 0; i < count; i++){
      const h = startHand(t);
      let guard = 0;
      while (!h.done){ if (turnOf(t) !== 'bot') throw new Error('사람 자리가 있으면 바로 돌릴 수 없어요'); step(t); if (++guard > 400) throw new Error(`핸드 #${h.no}가 끝나지 않아요`); }
      const sum = h.ps.reduce((n, p) => n + p.chips, 0), want = h.ps.reduce((n, p) => n + p.start, 0);
      if (sum !== want) throw new Error(`핸드 #${h.no}: 칩 총량이 ${want}에서 ${sum}로 바뀌었어요`);
      if (onHand) onHand(h);
    }
    return t;
  }

  const api = { RANK_CH, SUIT_CH, SUIT_SYM, CATS, card, cardStr, cards, rngOf, evalHand, handName, catOf, classOf, classOrder, equity, drawOf, compileStrategy, classify, statsOf, blankStat, CLS_KO,
    createTable, setType, startHand, legal, act, step, decide, turnOf, runHands, pots, posName, potOf, fmtBB, STREET_KO, POS_N };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PKMHoldem = api;
})(typeof self !== 'undefined' ? self : this);
