/* pkm 홀덤 화면 — 플러그인의 홀덤 테이블(tables/*.md)을 그린다. 엔진은 pkm-holdem.js, 규격은 docs/PLUGIN.md › 홀덤 테이블.
   화면 조각은 테이블마다 한 번 만들고, 앱이 화면을 다시 그릴 때마다 자리(#hd-slot)로 옮겨 붙인다 — 진행 중인 판·타이머·포커스가 남는다.
   기록(좌석 유형·HUD·누적 칩·최근 핸드)은 이 브라우저(localStorage)에 둔다. 레인지 표가 고른 것을 브라우저에 두는 것과 같다 */
(function(root){
  'use strict';
  const H = root.PKMHoldem;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const SPEEDS = [['manual', '한 수씩', 0, 0], ['slow', '느리게', 1400, 2600], ['normal', '보통', 650, 1400], ['fast', '빠르게', 160, 400], ['instant', '즉시', 0, 0]];
  const MODES = [['watch', '관전'], ['play', '플레이']];
  const HIST_MAX = 30, CURVE_MAX = 400, BATCH = 10000, ME = 0;
  const SUIT_KO = ['스페이드', '하트', '다이아', '클로버'];
  const ACT_KO = { fold: '폴드', check: '체크', call: '콜', bet: '벳', raise: '레이즈', allin: '올인', sb: '스몰 블라인드', bb: '빅 블라인드' };
  const apps = new Map();
  const bbOf = c => H.fmtBB(c, 100);
  const sgn = c => `${c > 0 ? '+' : c < 0 ? '−' : ''}${bbOf(Math.abs(c))}`;
  const pctOf = v => v == null ? '–' : `${Math.round(v * 100)}%`;

  function mount(slot, ctx){
    if (!H || !slot) return;
    const sig = JSON.stringify(ctx.table.strategy || null) + '|' + ctx.table.seats + '|' + ctx.table.stack + '|' + ctx.table.blinds;
    let A = apps.get(ctx.key);
    if (!A || A.sig !== sig){ if (A) stop(A); A = create(ctx, sig); apps.set(ctx.key, A); }
    A.ctx = ctx;
    if (A.el.parentNode !== slot) slot.appendChild(A.el);
  }

  /* ---------------- 상태 ---------------- */
  function create(ctx, sig){
    const A = { ctx, sig, el: document.createElement('div'), mode: 'watch', speed: 'normal', running: false, timer: 0, batch: null, replay: null, err: null,
      T: {}, curve: {}, hist: {}, pending: {}, note: '', undo: null, saveT: 0, ran: false };
    A.el.className = 'hd-root';
    A.S = H.compileStrategy(ctx.table.strategy);
    if (A.S.errors.length){ A.el.innerHTML = `<div class="ai-state bad"><b>전략 표를 고쳐 주세요</b><span>${esc(ctx.table.strategy_file)}에서 ${A.S.errors.length}곳을 읽지 못했어요.</span><ul>${A.S.errors.slice(0, 8).map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>`; return A; }
    let saved = null; try { saved = JSON.parse(localStorage.getItem(ctx.key) || 'null'); } catch {}
    if (saved && saved.v === 1){ A.mode = saved.mode === 'play' ? 'play' : 'watch'; if (SPEEDS.some(s => s[0] === saved.speed)) A.speed = saved.speed; }
    for (const [m] of MODES) makeTable(A, m, saved && saved.t && saved.t[m]);
    A.el.addEventListener('click', e => onClick(A, e));
    A.el.addEventListener('change', e => onChange(A, e));
    A.el.addEventListener('submit', e => onSubmit(A, e));
    A.el.addEventListener('pointermove', e => onChartMove(A, e));
    A.el.addEventListener('keydown', e => onChartKey(A, e));
    A.el.innerHTML = shell();
    paint(A);
    return A;
  }
  function makeTable(A, m, sv){
    const tb = A.ctx.table, ids = Object.keys(A.S.types);
    const types = Array.from({ length: tb.seats }, (_, i) => m === 'play' && i === ME ? 'human' : sv && ids.includes(sv.types && sv.types[i]) ? sv.types[i] : tb.bots[i] || 'regular');
    const t = H.createTable({ strategy: A.S, seats: tb.seats, bb: 100, sb: Math.round(tb.blinds[0] / tb.blinds[1] * 100), stack: tb.stack * 100, types, human: m === 'play' ? ME : -1 });
    if (sv && Array.isArray(sv.hud) && sv.hud.length === tb.seats){ t.hud = sv.hud.map(h => ({ ...H.blankStat(), ...h })); t.handNo = sv.handNo || 0; t.button = sv.button ?? -1; if (Array.isArray(sv.flow) && sv.flow.length === tb.seats) t.flow = sv.flow; }
    A.T[m] = t;
    A.curve[m] = sv && sv.curve && Array.isArray(sv.curve.pts) && sv.curve.pts.length ? sv.curve : { stride: 1, pts: [{ h: t.handNo, v: t.hud.map(s => s.net) }] };
    A.hist[m] = sv && Array.isArray(sv.hist) ? sv.hist.slice(0, HIST_MAX) : [];
    A.pending[m] = {};
  }
  const tOf = A => A.T[A.mode];
  const nameOf = (A, seat, type) => type === 'human' ? '나' : (A.S.types[type] || {}).name || type;
  const seatLabel = (A, t, seat) => `${seat + 1} ${nameOf(A, seat, t.seats[seat].type)}`;
  function save(A, now){
    clearTimeout(A.saveT);
    const go = () => { try {
      const t = {}; for (const [m] of MODES){ const x = A.T[m]; t[m] = { types: x.seats.map(s => s.type), handNo: x.handNo, button: x.button, hud: x.hud, flow: x.flow, curve: A.curve[m], hist: A.hist[m] }; }
      localStorage.setItem(A.ctx.key, JSON.stringify({ v: 1, mode: A.mode, speed: A.speed, t }));
    } catch {} };
    if (now) go(); else A.saveT = setTimeout(go, 1500);
  }
  function stop(A){ clearTimeout(A.timer); A.timer = 0; A.running = false; if (A.batch) A.batch.stop = true; }

  /* ---------------- 진행 ---------------- */
  // 핸드가 끝났을 때 — 누적 칩 곡선(최대 400점, 넘으면 하나 걸러 버리고 간격을 두 배로)과 최근 핸드 기록
  function handDone(A, m, h){
    const t = A.T[m], c = A.curve[m];
    if (t.handNo % c.stride === 0){ c.pts.push({ h: t.handNo, v: t.hud.map(s => s.net) }); if (c.pts.length > CURVE_MAX){ c.pts = c.pts.filter((_, i) => i % 2 === 0); c.stride *= 2; } }
    A.hist[m].unshift(snapshot(A, t, h)); if (A.hist[m].length > HIST_MAX) A.hist[m].length = HIST_MAX;
  }
  function snapshot(A, t, h){
    return { no: h.no, button: h.button, n: h.n, seats: h.ps.map(p => ({ type: t.seats[p.seat].type, hole: p.hole, start: p.start, pos: H.posName(h, p.seat) })),
      board: h.board, log: h.log, result: { won: h.result.won, net: h.result.net, names: h.result.names, showdown: h.result.showdown, pots: h.result.pots.map(p => ({ amount: p.amount, winners: p.winners, back: p.back })) } };
  }
  function newHand(A, m){
    const t = A.T[m];
    for (const [s, ty] of Object.entries(A.pending[m])) setSeat(A, m, +s, ty);
    A.pending[m] = {};
    H.startHand(t);
  }
  function setSeat(A, m, seat, type){
    const t = A.T[m]; H.setType(t, seat, type, false);
    for (const p of A.curve[m].pts) p.v[seat] = null;   // 새 봇 — 그 자리 선은 지금부터 0에서 다시
    A.curve[m].pts.push({ h: t.handNo, v: t.hud.map(s => s.net) });
  }
  // 한 수 — 봇 차례면 두고, 핸드가 끝났으면(관전) 새 핸드
  function advance(A){
    const m = A.mode, t = A.T[m];
    try {
      if (!t.hand || t.hand.done){ if (m === 'play') return 'wait'; newHand(A, m); return 'deal'; }
      const turn = H.turnOf(t);
      if (turn === 'human') return 'human';
      H.step(t);
      if (t.hand.done){ checkChips(t.hand); handDone(A, m, t.hand); return 'end'; }
      return 'act';
    } catch (e){ A.err = `핸드 #${t.handNo}에서 멈췄어요 — ${e.message}`; stop(A); return 'error'; }
  }
  function checkChips(h){ const a = h.ps.reduce((n, p) => n + p.chips, 0), b = h.ps.reduce((n, p) => n + p.start, 0); if (a !== b) throw new Error(`칩 총량이 ${bbOf(b)}에서 ${bbOf(a)}로 바뀌었어요`); }
  function loop(A){
    clearTimeout(A.timer); A.timer = 0;
    if (!A.el.isConnected){ A.running = false; return; }   // 다른 화면으로 갔다 — 멈춰 둔다(돌아오면 [계속 보기])
    if (A.speed === 'manual'){ A.running = false; paint(A); save(A); if (H.turnOf(tOf(A)) === 'human') focusAction(A); return; }   // 한 수씩 — [다음 수]를 누를 때만 둔다
    const sp = SPEEDS.find(s => s[0] === A.speed), m = A.mode;
    if (A.speed === 'instant'){   // 즉시 — 60ms씩 몰아서 두고 그때만 그린다
      const t0 = performance.now(); let r = '';
      while (performance.now() - t0 < 60){ r = advance(A); if (r === 'human' || r === 'wait' || r === 'error') break; }
      if (r === 'error' || r === 'human' || r === 'wait') A.running = false;
      paint(A); save(A);
      if (r === 'human') focusAction(A);
      if (A.running) A.timer = setTimeout(() => loop(A), 0);
      return;
    }
    const r = advance(A);
    paint(A); save(A);
    if (r === 'error' || r === 'human' || r === 'wait'){ if (m === 'play') A.running = false; if (r === 'human') focusAction(A); return; }
    if (!A.running) return;
    A.timer = setTimeout(() => loop(A), r === 'end' ? sp[3] : sp[2]);
  }
  function play(A){ if (A.batch) return; A.replay = null; A.running = true; A.ran = true; loop(A); }
  // 1만 핸드 바로 — 관전 테이블에서만. 칩 총량을 핸드마다 견주고, 틀리면 그 자리에서 멈춘다
  function runBatch(A){
    if (A.mode !== 'watch' || A.batch) return;
    stop(A); A.replay = null; A.err = null;
    const t = A.T.watch;
    if (t.hand && !t.hand.done){ try { while (!t.hand.done) H.step(t); checkChips(t.hand); handDone(A, 'watch', t.hand); } catch (e){ A.err = e.message; paint(A); return; } }
    const B = A.batch = { done: 0, total: BATCH, t0: performance.now(), stop: false, from: t.handNo };
    const chunk = () => {
      if (B.stop || !A.el.isConnected){ A.batch = null; A.note = `${B.done.toLocaleString()}핸드에서 멈췄어요`; paint(A); save(A, true); return; }
      const t0 = performance.now();
      try {
        while (B.done < B.total && performance.now() - t0 < 50){
          newHand(A, 'watch'); let g = 0;
          while (!t.hand.done){ H.step(t); if (++g > 400) throw new Error('핸드가 끝나지 않아요'); }
          checkChips(t.hand); handDone(A, 'watch', t.hand); B.done++;
        }
      } catch (e){ A.batch = null; A.err = `핸드 #${t.handNo}에서 멈췄어요 — ${e.message}`; paint(A); save(A, true); return; }
      if (B.done >= B.total){ A.batch = null; A.note = `${B.total.toLocaleString()}핸드를 돌렸어요 · 칩 총량은 핸드마다 그대로였어요 · ${((performance.now() - B.t0) / 1000).toFixed(1)}초`; paint(A); save(A, true); return; }
      paintBatch(A); setTimeout(chunk, 0);
    };
    paint(A); chunk();
  }

  /* ---------------- 그리기 ---------------- */
  const shell = () => `<div class="hd-top" data-p="top"></div>
    <section class="hd-felt" aria-label="테이블" data-p="felt"></section>
    <p class="hd-now" data-p="now"></p>
    <div class="hd-ctl" data-p="ctl"></div>
    <section class="hd-why-box" aria-labelledby="hd-why-h"><h2 id="hd-why-h" class="hd-h2">판단 근거</h2><ol class="hd-why" data-p="why"></ol></section>
    <details class="hd-seats" data-p="seats"></details>
    <div class="hd-cols"><section aria-labelledby="hd-st-h"><h2 id="hd-st-h" class="hd-h2">통계</h2><div data-p="stats"></div></section>
    <section aria-labelledby="hd-hi-h"><h2 id="hd-hi-h" class="hd-h2">핸드 기록</h2><div data-p="hist"></div></section></div>`;
  // 조각 하나를 바꾸되, 그 안에 있던 포커스는 같은 키(data-k)의 요소로 돌려준다
  function put(A, part, html){
    const el = A.el.querySelector(`[data-p="${part}"]`); if (!el || el._h === html) return;
    const f = document.activeElement, k = f && el.contains(f) ? f.dataset.k : null;
    el.innerHTML = html; el._h = html;
    if (k){ const g = el.querySelector(`[data-k="${CSS.escape(k)}"]`); if (g && !g.disabled) g.focus({ preventScroll: true }); else { const n = A.el.querySelector('[data-p="now"]'); n.tabIndex = -1; n.focus({ preventScroll: true }); } }
  }
  function paint(A){
    if (A.S.errors.length) return;
    const v = viewOf(A);
    put(A, 'top', top(A, v));
    put(A, 'felt', felt(A, v));
    put(A, 'now', nowLine(A, v));
    put(A, 'ctl', controls(A, v));
    put(A, 'why', why(A, v));
    const seats = A.el.querySelector('[data-p="seats"]'), open = seats.open; put(A, 'seats', seatsForm(A)); seats.open = open;
    put(A, 'stats', stats(A));
    put(A, 'hist', hist(A));
  }
  function paintBatch(A){ put(A, 'ctl', controls(A, viewOf(A))); put(A, 'top', top(A, viewOf(A))); }

  /* 지금 보일 판 — 진행 중인 핸드이거나 다시 보는 핸드의 i번째 기록까지 */
  function viewOf(A){
    const t = tOf(A);
    if (A.replay){
      const r = A.replay, rec = r.rec, log = rec.log.slice(0, r.i + 1), e = log[log.length - 1], street = e.street;
      const board = [...log].reverse().find(x => x.type === 'deal'), end = e.type === 'end';
      return { replay: true, no: rec.no, n: rec.n, button: rec.button, street, board: board ? board.board : [], pot: end ? rec.log[rec.log.length - 2].pot : e.pot, cur: e.seat, done: end, result: end ? rec.result : null, log,
        seats: rec.seats.map((s, i) => ({ seat: i, type: s.type, pos: s.pos, hole: s.hole, show: true, chips: e.chips[i], folded: log.some(x => x.seat === i && x.type === 'fold'),
          bet: end ? 0 : log.filter(x => x.seat === i && x.street === street && x.amount).reduce((n, x) => n + x.amount, 0) })) };
    }
    const h = t.hand;
    if (!h) return { empty: true, no: t.handNo, n: t.n, seats: t.seats.map((s, i) => ({ seat: i, type: s.type, pos: '', hole: null, chips: t.stack, bet: 0 })), board: [], pot: 0, log: [] };
    const showAll = A.mode === 'watch';
    return { no: h.no, n: h.n, button: h.button, street: h.street, board: h.board, pot: H.potOf(h), cur: h.done ? -1 : h.cur, done: h.done, result: h.result, log: h.log,
      seats: h.ps.map(p => ({ seat: p.seat, type: t.seats[p.seat].type, pos: H.posName(h, p.seat), hole: p.hole, show: showAll || p.seat === ME || (h.done && h.result.showdown && !p.folded), chips: p.chips, folded: p.folded, allin: p.allin, bet: p.bet })) };
  }
  const cardHtml = c => c == null ? '<span class="hd-card hd-empty" aria-hidden="true"></span>'
    : `<span class="hd-card${(c & 3) === 1 || (c & 3) === 2 ? ' hd-red' : ''}" role="img" aria-label="${H.RANK_CH[c >> 2].replace('T', '10')} ${SUIT_KO[c & 3]}"><b>${H.RANK_CH[c >> 2].replace('T', '10')}</b><i aria-hidden="true">${H.SUIT_SYM[c & 3]}</i></span>`;
  const backHtml = () => '<span class="hd-card hd-back" role="img" aria-label="가린 카드"></span>';
  function actText(e){
    if (!e) return '';
    if (e.type === 'fold' || e.type === 'check') return ACT_KO[e.type];
    if (e.type === 'call') return `콜 ${bbOf(e.amount)}`;
    if (e.type === 'sb' || e.type === 'bb') return `${ACT_KO[e.type]} ${bbOf(e.amount)}`;
    return `${ACT_KO[e.type]} ${bbOf(e.to)}`;
  }
  function top(A, v){
    const modes = MODES.map(([k, l]) => `<label><input type="radio" name="hd-mode" value="${k}" data-k="mode-${k}" ${A.mode === k ? 'checked' : ''} ${A.batch ? 'disabled' : ''}><span>${l}</span></label>`).join('');
    const where = A.replay ? `핸드 #${v.no.toLocaleString()} 다시 보기` : v.empty ? (A.mode === 'play' ? '아직 앉지 않았어요' : '아직 시작 전이에요') : `핸드 #${v.no.toLocaleString()} · ${v.done ? '끝' : H.STREET_KO[v.street]}`;
    return `<fieldset class="rg-pick hd-mode"><legend>모드</legend><div class="rg-spots" style="--n:2">${modes}</div></fieldset><p class="hd-where num">${esc(where)}</p>`;
  }
  // 좌석 — 화면에서 시계 방향: 아래 가운데(0, 플레이 때 나) → 아래 왼쪽 → 위 왼쪽 → 위 가운데 → 위 오른쪽 → 아래 오른쪽
  const RING = { 6: [[2, 3, 4], [1, 0, 5]], 5: [[2, 3], [1, 0, 4]], 4: [[1, 2], [0, 3]], 3: [[1, 2], [0]], 2: [[1], [0]] };
  function felt(A, v){
    const t = tOf(A), ring = RING[v.n] || RING[6], last = {};
    for (const e of v.log) if (e.seat >= 0 && e.street === v.street) last[e.seat] = e;
    const sy = says(v.log, v.street);
    // 말풍선 — 자리 카드의 판 가운데 쪽에 높이를 늘 비워 둔 칸. 보드·카드를 덮지 않고, 생기고 사라져도 판이 출렁이지 않는다
    const bubble = i => { const r = sy.by[i], s = v.seats[i];
      return r ? `<div class="hd-say${sy.latest === i ? ' is-new' : ''}${s.folded ? ' is-out' : ''}" title="${esc(r)}"><p>${esc(r)}</p></div>` : '<div class="hd-say is-empty" aria-hidden="true"></div>'; };
    const spot = (i, top) => `<div class="hd-spot${top ? ' is-top' : ''}">${top ? seat(i) + bubble(i) : bubble(i) + seat(i)}</div>`;
    const seat = i => {
      const s = v.seats[i], res = v.result, net = res ? res.net[i] : null, hn = res && res.names && res.names[i];
      const cls = ['hd-seat', v.cur === i && !v.done ? 'is-turn' : '', s.folded ? 'is-out' : '', t.seats[i] && t.seats[i].human && !v.replay ? 'is-me' : '', net > 0 ? 'is-win' : ''].filter(Boolean).join(' ');
      const hole = !s.hole ? `${cardHtml(null)}${cardHtml(null)}` : s.show ? s.hole.map(cardHtml).join('') : `${backHtml()}${backHtml()}`;
      // 좌석에는 행동 낱말만 — 금액은 앞에 놓인 칩(bet)으로 한 번만 보인다
      const e = last[i], word = e ? (e.type === 'call' && !s.bet ? actText(e) : ACT_KO[e.type]) : '';
      const act = res ? `${net ? `<span class="hd-net ${net > 0 ? 'up' : 'down'}">${sgn(net)}</span>` : s.folded ? '폴드' : '±0'}${hn ? ` · ${esc(hn)}` : ''}` : s.folded ? '폴드' : esc(word);
      return `<div class="${cls}" data-seat="${i}"${v.cur === i && !v.done ? ' aria-current="true"' : ''}>
        <p class="hd-seat-h"><b>${esc(seatLabel(A, { seats: v.seats.map(x => ({ type: x.type })) }, i))}</b>${s.pos ? `<span class="hd-pos">${esc(s.pos)}</span>` : ''}</p>
        <div class="hd-hole">${hole}</div>
        <p class="hd-stack num">${bbOf(s.chips)}${s.allin && !res ? ' · 올인' : ''}</p>
        <p class="hd-act">${act || '&nbsp;'}${s.bet && !res ? ` <span class="hd-bet num">${bbOf(s.bet)}</span>` : ''}</p></div>`;
    };
    const board = Array.from({ length: 5 }, (_, i) => cardHtml(v.board[i] ?? null)).join('');
    const pots = v.result ? v.result.pots.filter(p => !p.back) : [];
    const potLine = v.empty ? '블라인드 0.5/1 · 100bb' : v.result ? (pots.length > 1 ? pots.map((p, i) => `${i ? `사이드팟 ${i}` : '메인팟'} ${bbOf(p.amount)}`).join(' · ') : `팟 ${bbOf(pots[0] ? pots[0].amount : 0)}`) : `팟 ${bbOf(v.pot)}`;
    return `<div class="hd-row">${ring[0].map(i => spot(i, true)).join('')}</div>
      <div class="hd-center"><div class="hd-board" role="group" aria-label="보드">${board}</div><p class="hd-pot num">${esc(potLine)}</p></div>
      <div class="hd-row">${ring[1].map(i => spot(i, false)).join('')}</div>`;
  }
  // 이번 스트리트에 자리마다 마지막으로 고른 이유(블라인드·이유 없는 내 선택은 빼고)와 방금 둔 자리(latest, 카드가 깔리면 -1)
  function says(log, street){
    const by = {}; let latest = -1;
    for (const e of log){
      if (e.seat < 0){ latest = -1; continue; }
      if (e.street !== street || e.type === 'sb' || e.type === 'bb') continue;
      if (e.reason){ by[e.seat] = e.reason; latest = e.seat; } else { delete by[e.seat]; latest = -1; }
    }
    return { by, latest };
  }
  function nowLine(A, v){
    if (A.err) return `<span class="hd-bad">${esc(A.err)}</span>`;
    if (A.replay){ const e = v.log[v.log.length - 1]; return e.type === 'deal' ? `${H.STREET_KO[e.street]}를 깔았어요` : e.type === 'end' ? resultLine(A, v) : `${esc(seatLabel(A, { seats: v.seats }, e.seat))} · ${esc(actText(e))}`; }
    if (v.empty) return A.mode === 'watch' ? '봇 여섯이 둬요. 판마다 고른 이유가 아래에 한 줄씩 나와요.' : '1번 자리에 내가 앉아요. 봇 다섯과 둬요.';
    if (v.done) return resultLine(A, v);
    const e = [...v.log].reverse().find(x => x.seat >= 0 && x.type !== 'deal');
    const t = tOf(A), turn = H.turnOf(t);
    if (turn === 'human') return `<b>내 차례예요</b> · ${esc(H.STREET_KO[v.street])}`;
    return e ? `${esc(seatLabel(A, { seats: v.seats }, e.seat))} · ${esc(actText(e))}` : '';
  }
  function resultLine(A, v){
    const r = v.result, win = r.net.map((x, i) => [x, i]).filter(([x]) => x > 0).sort((a, b) => b[0] - a[0]);
    return win.map(([x, i]) => `${esc(seatLabel(A, { seats: v.seats }, i))} ${sgn(x)}${r.names[i] ? ` (${esc(r.names[i])})` : ''}`).join(' · ') + (r.showdown ? ' · 쇼다운' : ' · 모두 폴드');
  }
  function radios(name, items, cur, dis){ return items.map(([k, l]) => `<label><input type="radio" name="${name}" value="${k}" data-k="${name}-${k}" ${cur === k ? 'checked' : ''} ${dis ? 'disabled' : ''}><span>${l}</span></label>`).join(''); }
  function controls(A, v){
    if (A.replay) return replayCtl(A, v);
    const manual = A.speed === 'manual';
    const speed = `<fieldset class="rg-pick hd-speed"><legend>${A.mode === 'play' ? '봇 속도' : '속도'}</legend><div class="rg-spots" style="--n:${SPEEDS.length}">${radios('hd-speed', SPEEDS.map(s => [s[0], s[1]]), A.speed, !!A.batch)}</div></fieldset>`;
    if (A.err) return `<div class="hd-acts"><button class="btn btn-primary" type="button" data-hd="reset-hand" data-k="reset-hand">새 핸드로 다시 하기</button></div>`;
    if (A.mode === 'watch'){
      if (A.batch){ const B = A.batch; return `<div class="hd-batch"><label for="hd-prog">1만 핸드 바로 돌리는 중 · <span class="num">${B.done.toLocaleString()} / ${B.total.toLocaleString()}</span></label><progress id="hd-prog" max="${B.total}" value="${B.done}"></progress>
        <button class="btn btn-ghost btn-sm" type="button" data-hd="batch-stop" data-k="batch-stop">멈추기</button></div>`; }
      const main = manual ? stepBtn(A) : A.running ? `<button class="btn btn-primary" type="button" data-hd="pause" data-k="toggle">멈추기</button>` : `<button class="btn btn-primary" type="button" data-hd="play" data-k="toggle">${A.ran || tOf(A).handNo ? '계속 보기' : '보기 시작'}</button>`;
      const one = manual || A.running ? '' : `<button class="btn btn-text" type="button" data-hd="step" data-k="step">한 수만 보기</button>`;
      return `${speed}<div class="hd-acts">${main}${one}<button class="btn btn-text" type="button" data-hd="batch" data-k="batch">1만 핸드 바로 돌리기</button></div>${A.note ? `<p class="hd-note" role="status">${esc(A.note)}</p>` : ''}${undoLine(A)}`;
    }
    const t = tOf(A), turn = t.hand && !t.hand.done ? H.turnOf(t) : 'done';
    if (!t.hand) return `${speed}<div class="hd-acts"><button class="btn btn-primary" type="button" data-hd="deal" data-k="deal">앉아서 시작하기</button></div>${undoLine(A)}`;
    if (turn === 'done') return `${speed}<div class="hd-acts"><button class="btn btn-primary" type="button" data-hd="deal" data-k="deal">다음 핸드</button></div>${undoLine(A)}`;
    if (turn !== 'human') return `${speed}${manual ? `<div class="hd-acts">${stepBtn(A)}</div>` : A.running ? '<p class="hd-note">봇이 두는 중이에요</p>' : `<div class="hd-acts"><button class="btn btn-primary" type="button" data-hd="play" data-k="toggle">봇 이어서 두기</button></div>`}`;
    return speed + actionBar(A, t);
  }
  // 한 수씩 — 누가 둘 차례인지 버튼에 적는다(핸드가 끝났으면 새 핸드를 돌리고 첫 수)
  function stepBtn(A){
    const t = tOf(A), h = t.hand, who = !h || h.done ? '새 핸드 · 첫 수' : `다음 수 · ${seatLabel(A, t, h.ps[h.cur].seat)}`;
    return `<button class="btn btn-primary" type="button" data-hd="step" data-k="step">${esc(who)} ›</button>`;
  }
  const undoLine = A => A.undo ? `<p class="hd-note" role="status">통계를 새로 셌어요 <button class="btn btn-text btn-sm" type="button" data-hd="undo" data-k="undo">되돌리기</button></p>` : '';
  // 내 차례 — 폴드·체크/콜, 크기별 벳/레이즈(누르면 바로), 직접 적기
  function actionBar(A, t){
    const h = t.hand, L = H.legal(h, ME), word = h.bet === 0 ? '벳' : '레이즈';
    const sizes = [[0.33, '33%'], [0.66, '66%'], [1, '100%']].map(([f, l]) => {
      let to = h.bet === 0 ? L.pot * f : L.bet + f * (L.pot + L.toCall); to = Math.max(L.minTo, Math.round(to / 10) * 10);
      return to >= L.maxTo ? null : `<button class="btn btn-tonal btn-sm" type="button" data-hd="act" data-type="raise" data-to="${to}" data-k="sz-${l}">${l} · ${bbOf(to)}</button>`;
    }).filter(Boolean).join('');
    const first = L.canCheck ? `<button class="btn btn-tonal" type="button" data-hd="act" data-type="check" data-k="check">체크</button>`
      : `<button class="btn btn-ghost" type="button" data-hd="act" data-type="fold" data-k="fold">폴드</button><button class="btn btn-tonal" type="button" data-hd="act" data-type="call" data-k="call">${L.toCall >= h.ps[ME].chips ? '콜(올인)' : '콜'} ${bbOf(L.toCall)}</button>`;
    const raise = L.canRaise ? `<div class="hd-sizes" role="group" aria-label="${word} 크기 — 누르면 바로 해요"><span class="hd-lab">${word}</span>${sizes}<button class="btn btn-tonal btn-sm" type="button" data-hd="act" data-type="raise" data-to="${L.maxTo}" data-k="sz-allin">올인 · ${bbOf(L.maxTo)}</button></div>
      <form class="hd-free" data-hd-form="amount" novalidate><label for="hd-amt">${word} 금액(이번 스트리트 총액)</label>
        <span class="hd-amt-in"><input class="input num" id="hd-amt" name="amt" inputmode="decimal" autocomplete="off" placeholder="${bbOf(L.minTo).replace('bb', '')}" aria-describedby="hd-amt-hint" data-k="amt"><span aria-hidden="true">bb</span></span>
        <button class="btn btn-ghost btn-sm" type="submit" data-k="amt-go">이만큼 ${word}</button>
        <p class="faint" id="hd-amt-hint">${bbOf(L.minTo)}~${bbOf(L.maxTo)} · 넘게 적으면 올인</p><p class="err" id="hd-amt-err" role="alert" hidden></p></form>` : '';
    return `<div class="hd-turn" role="group" aria-label="내 행동 · 팟 ${bbOf(L.pot)}"><div class="hd-acts">${first}</div>${raise}</div>`;
  }
  function replayCtl(A, v){
    const r = A.replay, log = r.rec.log, idx = s => log.findIndex(e => e.type === 'deal' && e.street === s);
    const streets = [['프리플랍', 0], ...[1, 2, 3].map(s => [H.STREET_KO[s], idx(s)]).filter(x => x[1] >= 0), ['결과', log.length - 1]];
    const curS = (s, i) => r.i >= s && (i === streets.length - 1 || r.i < streets[i + 1][1]);
    return `<div class="hd-acts"><button class="btn btn-ghost btn-sm" type="button" data-hd="rp-prev" data-k="rp-prev" ${r.i <= 0 ? 'disabled' : ''}>‹ 이전</button>
      <span class="num hd-rp-pos" aria-live="polite">${r.i + 1} / ${log.length}</span>
      <button class="btn btn-tonal btn-sm" type="button" data-hd="rp-next" data-k="rp-next" ${r.i >= log.length - 1 ? 'disabled' : ''}>다음 ›</button></div>
      <nav class="chip-bar hd-streets" aria-label="스트리트로 가기">${streets.map(([l, s], i) => `<button class="chip-btn" type="button" data-hd="rp-go" data-i="${s}" data-k="rp-${l}" ${curS(s, i) ? 'aria-current="step"' : ''}>${l}</button>`).join('')}</nav>
      <div class="hd-acts"><button class="btn btn-primary btn-sm" type="button" data-hd="rp-exit" data-k="rp-exit">지금 판으로 돌아가기</button></div>`;
  }
  function why(A, v){
    const last = {};
    for (const e of v.log) if (e.seat >= 0 && !['sb', 'bb', 'deal', 'end'].includes(e.type)) last[e.seat] = e;
    const rows = v.seats.map((s, i) => {
      const e = last[i], cur = v.cur === i && !v.done;
      const txt = !e ? (s.folded ? '' : '아직 두지 않았어요') : e.reason ? e.reason : '내 선택';
      return `<li class="${cur ? 'is-turn' : ''}${s.folded && e && e.type !== 'fold' ? ' is-out' : ''}"><b>${esc(seatLabel(A, { seats: v.seats }, i))}</b>${e ? ` <span class="hd-why-act">${esc(H.STREET_KO[e.street])} ${esc(actText(e))}</span>` : ''}<span class="hd-why-txt">${esc(txt)}</span></li>`;
    });
    return rows.join('');
  }
  function seatsForm(A){
    const t = tOf(A), opts = cur => Object.entries(A.S.types).map(([id, ty]) => `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(ty.name)}</option>`).join('');
    const live = t.hand && !t.hand.done;
    const rows = t.seats.map((s, i) => s.type === 'human' ? `<li><span class="hd-seat-lab">${i + 1}번</span><span>나</span></li>`
      : `<li><label class="hd-seat-lab" for="hd-seat-${i}">${i + 1}번</label><select class="input" id="hd-seat-${i}" data-hd-seat="${i}" data-k="seat-${i}">${opts(A.pending[A.mode][i] || s.type)}</select>${A.pending[A.mode][i] ? '<span class="faint">다음 핸드부터</span>' : ''}</li>`).join('');
    const desc = Object.values(A.S.types).filter(x => x.desc).map(x => `<li><b>${esc(x.name)}</b> ${esc(x.desc)}</li>`).join('');
    return `<summary>좌석 설정 · ${esc(t.seats.map((s, i) => nameOf(A, i, s.type)).join(', '))}</summary>
      <p class="muted">유형을 바꾸면 그 자리 통계는 새로 세요${live ? ' · 지금 핸드가 끝난 뒤에 바뀌어요' : ''}.</p><ul class="hd-seat-list">${rows}</ul><ul class="hd-types muted">${desc}</ul>
      <button class="btn btn-ghost btn-sm" type="button" data-hd="reset-stats" data-k="reset-stats" ${A.batch ? 'disabled' : ''}>${A.mode === 'play' ? '플레이' : '관전'} 통계 새로 세기</button>`;
  }

  /* ---------------- 통계: 표 + 누적 칩 그래프 ---------------- */
  function stats(A){
    const t = tOf(A), n = Math.max(...t.hud.map(s => s.hands));
    if (!n) return `<p class="muted">아직 끝난 핸드가 없어요. ${A.mode === 'watch' ? '보기를 시작하거나 1만 핸드를 바로 돌리면' : '한 판 두면'} 여기에 쌓여요.</p>`;
    const ex = Object.entries(A.S.types).some(([id, ty]) => ty.exploit && t.seats.some(s => s.type === id));
    const row = (s, i) => { const st = H.statsOf(t.hud[i], 100), c = H.classify(st, A.S);
      return `<tr><th scope="row"><span class="hd-sw" style="--c:var(--hd-c${i + 1})" aria-hidden="true"></span>${esc(seatLabel(A, t, i))}</th><td>${st.hands.toLocaleString()}</td>
        <td class="${st.bb100 > 0 ? 'up' : st.bb100 < 0 ? 'down' : ''}">${st.bb100 == null ? '–' : `${st.bb100 > 0 ? '+' : st.bb100 < 0 ? '−' : ''}${Math.abs(st.bb100).toFixed(1)}`}</td>
        <td>${pctOf(st.vpip)}</td><td>${pctOf(st.pfr)}</td><td>${st.af == null ? '–' : st.af.toFixed(1)}</td><td>${pctOf(st.wtsd)}</td><td>${pctOf(st.fcb)}</td><td>${pctOf(st.f3b)}</td>
        ${ex ? `<td>${s.type === 'exploit' ? '–' : `${esc(H.CLS_KO[c.cls])} <span class="faint">${Math.round(c.conf * 100)}%</span>`}</td>` : ''}</tr>`; };
    return `<div class="hd-tbl-wrap" tabindex="0" role="region" aria-label="좌석별 통계 표"><table class="hd-tbl num"><thead><tr><th scope="col">좌석</th><th scope="col">핸드</th><th scope="col"><abbr title="100핸드마다 딴 빅블라인드">bb/100</abbr></th><th scope="col">VPIP</th><th scope="col">PFR</th><th scope="col">AF</th><th scope="col">WTSD</th><th scope="col">C벳 폴드</th><th scope="col">3벳 폴드</th>${ex ? '<th scope="col">익스플로잇이 본 유형·확신</th>' : ''}</tr></thead>
      <tbody>${t.seats.map(row).join('')}</tbody></table></div>${chart(A)}`;
  }
  const W = 640, HH = 220, PL = 48, PR = 12, PT = 12, PB = 28;
  function chartGeom(A){
    const t = tOf(A), c = A.curve[A.mode], pts = c.pts.slice();
    const lastH = pts.length ? pts[pts.length - 1].h : 0;
    if (t.handNo > lastH) pts.push({ h: t.handNo, v: t.hud.map(s => s.net) });   // 지금 값을 끝에
    const vals = pts.flatMap(p => p.v.filter(x => x != null)).map(x => x / 100), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), span = hi - lo || 1;
    const h0 = pts[0].h, h1 = Math.max(h0 + 1, pts[pts.length - 1].h);
    const X = h => PL + (h - h0) / (h1 - h0) * (W - PL - PR), Y = v => PT + (hi - v) / span * (HH - PT - PB);
    return { pts, lo, hi, h0, h1, X, Y, n: t.n };
  }
  function chart(A){
    const g = chartGeom(A); if (g.pts.length < 2) return '';
    const t = tOf(A), lines = Array.from({ length: g.n }, (_, i) => {
      let d = '', pen = false;
      for (const p of g.pts){ const v = p.v[i]; if (v == null){ pen = false; continue; } d += `${pen ? 'L' : 'M'}${g.X(p.h).toFixed(1)},${g.Y(v / 100).toFixed(1)}`; pen = true; }
      return `<path d="${d}" fill="none" stroke="var(--hd-c${i + 1})" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }).join('');
    const tick = v => `<text x="${PL - 6}" y="${(g.Y(v) + 4).toFixed(1)}" text-anchor="end">${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v)).toLocaleString()}</text>`;
    const last = g.pts[g.pts.length - 1];
    const legend = t.seats.map((s, i) => `<li><span class="hd-sw" style="--c:var(--hd-c${i + 1})" aria-hidden="true"></span>${esc(seatLabel(A, t, i))} <span class="num">${last.v[i] == null ? '–' : sgn(last.v[i])}</span></li>`).join('');
    return `<figure class="hd-chart"><figcaption>누적 칩(bb) · 핸드 ${g.h0.toLocaleString()}–${g.h1.toLocaleString()}</figcaption>
      <svg viewBox="0 0 ${W} ${HH}" role="img" aria-label="좌석별 누적 칩 그래프. 값은 위 표의 bb/100과 아래 범례에 글로도 있어요" tabindex="0" data-hd-chart>
        <line x1="${PL}" x2="${W - PR}" y1="${g.Y(0).toFixed(1)}" y2="${g.Y(0).toFixed(1)}" class="hd-zero"/>
        <line x1="${PL}" x2="${W - PR}" y1="${g.Y(g.hi).toFixed(1)}" y2="${g.Y(g.hi).toFixed(1)}" class="hd-grid"/><line x1="${PL}" x2="${W - PR}" y1="${g.Y(g.lo).toFixed(1)}" y2="${g.Y(g.lo).toFixed(1)}" class="hd-grid"/>
        <g class="hd-ax">${tick(g.hi)}${g.hi && g.lo ? tick(0) : ''}${tick(g.lo)}<text x="${PL}" y="${HH - 8}">${g.h0.toLocaleString()}</text><text x="${W - PR}" y="${HH - 8}" text-anchor="end">${g.h1.toLocaleString()}핸드</text></g>
        ${lines}<g class="hd-cross" hidden><line y1="${PT}" y2="${HH - PB}"/></g></svg>
      <p class="hd-tip faint" aria-live="polite">그래프 위를 가리키거나 ←/→로 옮기면 그 시점 값을 보여요</p>
      <ul class="hd-legend">${legend}</ul></figure>`;
  }
  function chartAt(A, svg, k){
    const g = chartGeom(A), p = g.pts[Math.max(0, Math.min(g.pts.length - 1, k))], t = tOf(A);
    svg._k = g.pts.indexOf(p);
    const cr = svg.querySelector('.hd-cross'), ln = cr.querySelector('line'), x = g.X(p.h).toFixed(1); cr.hidden = false; ln.setAttribute('x1', x); ln.setAttribute('x2', x);
    const tip = svg.parentNode.querySelector('.hd-tip');
    tip.textContent = `핸드 ${p.h.toLocaleString()} · ` + p.v.map((v, i) => `${seatLabel(A, t, i)} ${v == null ? '–' : sgn(v)}`).join(' · ');
  }
  function onChartMove(A, e){
    const svg = e.target.closest && e.target.closest('[data-hd-chart]'); if (!svg) return;
    const r = svg.getBoundingClientRect(), g = chartGeom(A), hx = g.h0 + ((e.clientX - r.left) / r.width * W - PL) / (W - PL - PR) * (g.h1 - g.h0);
    let best = 0; g.pts.forEach((p, i) => { if (Math.abs(p.h - hx) < Math.abs(g.pts[best].h - hx)) best = i; });
    chartAt(A, svg, best);
  }
  function onChartKey(A, e){
    const svg = e.target.closest && e.target.closest('[data-hd-chart]'); if (!svg || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); const n = chartGeom(A).pts.length, k = svg._k ?? n - 1;
    chartAt(A, svg, e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : k + (e.key === 'ArrowLeft' ? -1 : 1));
  }

  /* ---------------- 핸드 기록 ---------------- */
  function hist(A){
    const list = A.hist[A.mode];
    if (!list.length) return `<p class="muted">끝난 핸드가 최근 ${HIST_MAX}개까지 여기에 쌓여요. 누르면 스트리트별로 다시 봐요.</p>`;
    return `<ol class="hd-hist">${list.map((r, j) => {
      const win = r.result.net.map((x, i) => [x, i]).filter(([x]) => x > 0).sort((a, b) => b[0] - a[0])[0], pot = r.result.pots.filter(p => !p.back).reduce((n, p) => n + p.amount, 0);
      const me = A.mode === 'play' ? r.result.net[ME] : null, who = win ? `${win[1] + 1} ${nameOf(A, win[1], r.seats[win[1]].type)}` : '';
      const cur = A.replay && A.replay.rec === r;
      return `<li${cur ? ' class="is-cur"' : ''}><button class="hd-hist-btn" type="button" data-hd="replay" data-j="${j}" data-k="hist-${r.no}" aria-label="핸드 ${r.no} 다시 보기"${cur ? ' aria-current="true"' : ''}>
        <span class="num">#${r.no.toLocaleString()}</span><span>${esc(who)} <span class="num">${win ? sgn(win[0]) : ''}</span>${r.result.showdown && win && r.result.names[win[1]] ? ` · ${esc(r.result.names[win[1]])}` : ''}</span>
        <span class="faint num">팟 ${bbOf(pot)}${me != null ? ` · 나 ${sgn(me)}` : ''}</span></button></li>`; }).join('')}</ol>`;
  }

  /* ---------------- 누름·고름 ---------------- */
  function onClick(A, e){
    const b = e.target.closest && e.target.closest('[data-hd]'); if (!b || b.disabled) return;
    const k = b.dataset.hd, t = tOf(A);
    A.note = A.note && k !== 'undo' ? '' : A.note;
    if (k === 'play') play(A);
    else if (k === 'pause'){ stop(A); paint(A); save(A, true); }
    else if (k === 'step'){ A.replay = null; A.ran = true; let r; do { r = advance(A); } while (r === 'deal'); paint(A); save(A); if (r === 'human') focusAction(A); }
    else if (k === 'batch') runBatch(A);
    else if (k === 'batch-stop'){ if (A.batch) A.batch.stop = true; }
    else if (k === 'deal'){ A.replay = null; A.err = null; newHand(A, 'play'); A.running = true; A.ran = true; loop(A); }
    else if (k === 'act'){ if (H.turnOf(t) !== 'human') return; humanAct(A, { type: b.dataset.type, to: +b.dataset.to || 0 }); }
    else if (k === 'reset-hand'){ A.err = null; t.hand = null; paint(A); }
    else if (k === 'reset-stats') resetStats(A);
    else if (k === 'undo' && A.undo){ const u = A.undo; A.undo = null; A.T[u.m] = u.t; A.curve[u.m] = u.c; A.hist[u.m] = u.hi; paint(A); save(A, true); }
    else if (k === 'replay'){ const rec = A.hist[A.mode][+b.dataset.j]; if (!rec) return; stop(A); A.replay = { rec, i: 0 }; paint(A); const f = A.el.querySelector('[data-k="rp-next"]'); if (f) f.focus({ preventScroll: true }); A.el.querySelector('[data-p="felt"]').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
    else if (k === 'rp-prev' || k === 'rp-next'){ const r = A.replay; r.i = Math.max(0, Math.min(r.rec.log.length - 1, r.i + (k === 'rp-next' ? 1 : -1))); paint(A); }
    else if (k === 'rp-go'){ A.replay.i = +b.dataset.i; paint(A); }
    else if (k === 'rp-exit'){ A.replay = null; paint(A); const f = A.el.querySelector('[data-k="toggle"], [data-k="deal"], [data-k="check"], [data-k="fold"]'); if (f) f.focus({ preventScroll: true }); }
  }
  function humanAct(A, a){
    const t = tOf(A);
    try { H.act(t, a, '', { label: '' }); if (t.hand.done){ checkChips(t.hand); handDone(A, A.mode, t.hand); } }
    catch (e){ A.err = `핸드 #${t.handNo}에서 멈췄어요 — ${e.message}`; }
    A.running = true; loop(A);
  }
  function resetStats(A){
    const m = A.mode, old = { m, t: A.T[m], c: A.curve[m], hi: A.hist[m] };
    stop(A); A.replay = null;
    const types = old.t.seats.map(s => s.type);
    makeTable(A, m, { types, hud: null }); A.T[m].button = old.t.button;
    A.undo = old; paint(A); save(A, true);
    setTimeout(() => { if (A.undo === old){ A.undo = null; paint(A); } }, 8000);
  }
  function onChange(A, e){
    const el = e.target;
    if (el.name === 'hd-mode'){ stop(A); A.replay = null; A.err = null; A.mode = el.value; paint(A); save(A, true); return; }
    if (el.name === 'hd-speed'){ A.speed = el.value; save(A, true); if (A.running || (A.mode === 'play' && !A.replay && H.turnOf(tOf(A)) === 'bot')){ A.running = true; loop(A); } else paint(A); return; }
    if (el.dataset.hdSeat != null){
      const i = +el.dataset.hdSeat, t = tOf(A);
      if (t.hand && !t.hand.done) A.pending[A.mode][i] = el.value; else setSeat(A, A.mode, i, el.value);
      if (t.seats[i].type === el.value) delete A.pending[A.mode][i];
      paint(A); save(A, true);
    }
  }
  function onSubmit(A, e){
    const f = e.target; if (f.dataset.hdForm !== 'amount') return; e.preventDefault();
    const t = tOf(A); if (H.turnOf(t) !== 'human') return;
    const L = H.legal(t.hand, ME), raw = String(f.amt.value).replace(/[,\s]|bb$/gi, ''), bb = Number(raw), err = f.querySelector('#hd-amt-err');
    if (!raw || !Number.isFinite(bb) || bb <= 0){ err.textContent = '숫자를 bb로 적어 주세요(예: 7.5)'; err.hidden = false; f.amt.focus(); return; }
    let to = Math.round(bb * 100);
    if (to < L.minTo && to < L.maxTo){ err.textContent = `${bbOf(L.minTo)} 이상으로 적어 주세요(가장 작은 ${h0(t)})`; err.hidden = false; f.amt.focus(); return; }
    humanAct(A, { type: 'raise', to: Math.min(to, L.maxTo) });
  }
  const h0 = t => t.hand.bet === 0 ? '벳' : '레이즈';
  function focusAction(A){ const f = A.el.querySelector('[data-k="check"], [data-k="call"]'); if (f && !A.el.contains(document.activeElement)) return; if (f) f.focus({ preventScroll: true }); }

  /* ---------------- 모양 ---------------- */
  const STYLE = `
.page.page-hd{max-width:1120px}.hd-desc{margin:-8px 0 16px}
.hd-root{--hd-c1:#2a78d6;--hd-c2:#eb6834;--hd-c3:#1baf7a;--hd-c4:#eda100;--hd-c5:#e87ba4;--hd-c6:#008300;--hd-felt:#E7F2EC;--hd-felt-line:#B7D4C3}
@media (prefers-color-scheme: dark){:root:where(:not([data-theme="light"])) .hd-root{--hd-c1:#3987e5;--hd-c2:#d95926;--hd-c3:#199e70;--hd-c4:#c98500;--hd-c5:#d55181;--hd-c6:#0ca30c;--hd-felt:#18291F;--hd-felt-line:#2D4A39}}
:root[data-theme="dark"] .hd-root{--hd-c1:#3987e5;--hd-c2:#d95926;--hd-c3:#199e70;--hd-c4:#c98500;--hd-c5:#d55181;--hd-c6:#0ca30c;--hd-felt:#18291F;--hd-felt-line:#2D4A39}
.hd-top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:8px 16px;margin-bottom:12px}.hd-top .rg-pick{margin:0;min-width:220px}
.hd-where{margin:0;color:var(--text-2);font-weight:600}
.hd-felt{background:var(--hd-felt);border:1px solid var(--hd-felt-line);border-radius:var(--r-xl);padding:12px;display:flex;flex-direction:column;gap:10px}
.hd-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.hd-spot{display:flex;flex-direction:column;gap:7px;min-width:0}
.hd-say{position:relative;height:calc(2.7em + 12px);padding:5px 8px;border-radius:var(--r-md);background:var(--surface);border:1px solid var(--line);color:var(--text-2);font-size:.8125rem;line-height:1.35}
.hd-say p{margin:0;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.hd-say::before{content:"";position:absolute;left:16px;width:9px;height:9px;background:inherit;border:1px solid;border-color:inherit;transform:rotate(45deg)}
.hd-spot.is-top .hd-say::before{top:-5.5px;border-right:0;border-bottom:0}
.hd-spot:not(.is-top) .hd-say::before{bottom:-5.5px;border-left:0;border-top:0}
.hd-say.is-empty{visibility:hidden}.hd-say.is-out{opacity:.55}
.hd-say.is-new{border-color:var(--primary);color:var(--text);font-weight:600;animation:hd-pop .18s ease-out}
@keyframes hd-pop{from{opacity:0;transform:translateY(3px)}}
@media (prefers-reduced-motion:reduce){.hd-say.is-new{animation:none}}
.hd-seat{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-md);padding:8px 10px;min-width:0}
.hd-seat p{margin:0}.hd-seat-h{display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:.875rem;line-height:1.3}
.hd-seat-h b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hd-pos{flex:none;font-size:.75rem;font-weight:700;padding:1px 6px;border-radius:999px;background:var(--fill);color:var(--text-2)}
.hd-seat.is-turn{border-color:var(--primary);box-shadow:0 0 0 2px var(--primary)}
.hd-seat.is-turn .hd-seat-h b::before{content:"▶ ";color:var(--primary)}
.hd-seat.is-out{opacity:.55}.hd-seat.is-me{background:var(--primary-weak)}
.hd-seat.is-win{border-color:var(--s-done)}
.hd-hole{display:flex;gap:4px;margin:6px 0 4px}
.hd-stack{font-weight:700;font-size:.9375rem}.hd-act{font-size:.8125rem;color:var(--text-2);min-height:1.3em;line-height:1.3}
.hd-bet{display:inline-block;padding:0 6px;border-radius:999px;background:var(--s-review-bg);color:var(--s-review);font-weight:700}
.hd-net{font-weight:700}.hd-net.up,.hd-tbl .up{color:var(--up)}.hd-net.down,.hd-tbl .down{color:var(--down)}
.hd-card{display:inline-flex;flex-direction:column;align-items:center;justify-content:center;width:2.1em;height:2.9em;border-radius:6px;background:var(--surface);border:1px solid var(--line-strong);color:var(--text);font-size:.9375rem;line-height:1}
.hd-card b{font-weight:800}.hd-card i{font-style:normal;font-size:.95em}.hd-card.hd-red{color:var(--danger)}
.hd-card.hd-back{background:repeating-linear-gradient(45deg,var(--primary-fill) 0 4px,var(--primary-weak) 4px 8px);border-color:var(--primary-fill)}
.hd-card.hd-empty{border-style:dashed;border-color:var(--hd-felt-line);background:transparent}
.hd-center{display:flex;flex-direction:column;align-items:center;gap:6px;padding:6px 0}
.hd-board{display:flex;gap:6px}.hd-board .hd-card{width:2.6em;height:3.5em;font-size:1.0625rem}
.hd-pot{margin:0;font-weight:700;color:var(--text)}
.hd-now{margin:12px 0 8px;min-height:1.6em;font-size:1rem}.hd-now:focus{outline:none}.hd-bad{color:var(--danger);font-weight:600}
.hd-ctl{display:flex;flex-direction:column;gap:10px;margin-bottom:20px}.hd-ctl .rg-pick{margin:0}
.hd-acts{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.hd-turn{display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:var(--r-lg);background:var(--surface);border:1px solid var(--line)}
.hd-sizes{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.hd-lab{font-weight:700;margin-right:4px}
.hd-free{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}.hd-free label{flex:1 0 100%;font-size:.875rem;color:var(--text-2)}
.hd-amt-in{display:inline-flex;align-items:center;gap:4px}.hd-amt-in .input{width:7em}
.hd-free p{margin:0;flex:1 0 100%}.hd-free .err{color:var(--danger)}
.hd-batch{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}.hd-batch label{flex:1 0 100%}.hd-batch progress{flex:1 1 200px;height:12px}
.hd-note{margin:0;color:var(--text-2)}
.hd-h2{font-size:1.0625rem;margin:0 0 8px}
.hd-why-box{margin-bottom:16px}
.hd-why{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.hd-why li{display:flex;flex-wrap:wrap;gap:2px 8px;padding:6px 10px;border-radius:var(--r-sm);background:var(--surface);font-size:.875rem;line-height:1.45}
.hd-why li b{flex:none}.hd-why-act{color:var(--text-2);font-weight:600}.hd-why-txt{flex:1 1 16em;color:var(--text)}
.hd-why li.is-turn{box-shadow:inset 3px 0 0 var(--primary)}.hd-why li.is-out{opacity:.6}
.hd-seats{margin-bottom:24px;padding:10px 12px;border-radius:var(--r-md);background:var(--surface)}
.hd-seats summary{cursor:pointer;font-weight:600;min-height:28px}
.hd-seat-list{list-style:none;padding:0;margin:8px 0;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px}
.hd-seat-list li{display:flex;align-items:center;gap:8px}.hd-seat-lab{flex:none;width:2.5em;font-weight:600}.hd-seat-list select{flex:1;min-width:0}
.hd-types{font-size:.8125rem;padding-left:18px}
.hd-cols{display:grid;gap:24px}.hd-cols>section{min-width:0}
.hd-tbl-wrap{overflow-x:auto;border-radius:var(--r-md);background:var(--surface)}
.hd-tbl{border-collapse:collapse;width:100%;font-size:.8125rem;white-space:nowrap}
.hd-tbl th,.hd-tbl td{padding:6px 8px;text-align:right;border-bottom:1px solid var(--line)}.hd-tbl th[scope=row],.hd-tbl thead th:first-child{text-align:left}
.hd-tbl thead th{color:var(--text-2);font-weight:600}
.hd-sw{display:inline-block;width:10px;height:10px;border-radius:2px;background:var(--c);margin-right:6px;vertical-align:baseline}
.hd-chart{margin:16px 0 0}.hd-chart figcaption{font-size:.875rem;color:var(--text-2);margin-bottom:4px}
.hd-chart svg{width:100%;height:auto;display:block;background:var(--surface);border-radius:var(--r-md);touch-action:pan-y}
.hd-chart .hd-zero{stroke:var(--line-strong);stroke-width:1}.hd-chart .hd-grid{stroke:var(--line);stroke-width:1}
.hd-ax text{font-size:11px;fill:var(--text-3)}.hd-cross line{stroke:var(--text-3);stroke-width:1}
.hd-tip{font-size:.8125rem;margin:6px 0}.hd-legend{list-style:none;padding:0;margin:0;display:flex;flex-wrap:wrap;gap:4px 14px;font-size:.8125rem}
.hd-hist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;max-height:520px;overflow:auto}
.hd-hist-btn{width:100%;display:grid;grid-template-columns:4.5em 1fr;gap:0 8px;text-align:left;padding:8px 10px;min-height:44px;border:0;border-radius:var(--r-sm);background:var(--surface);color:var(--text);font:inherit;font-size:.875rem;cursor:pointer}
.hd-hist-btn>span:last-child{grid-column:2}.hd-hist-btn:hover{background:var(--fill)}.hd-hist .is-cur .hd-hist-btn{box-shadow:inset 3px 0 0 var(--primary)}
.hd-streets{display:flex;flex-wrap:wrap;gap:6px}.hd-streets [aria-current]{background:var(--text);color:var(--surface);border-color:var(--text)}
.hd-rp-pos{color:var(--text-2);min-width:4.5em;text-align:center}
@media (max-width:599px){.hd-say{height:calc(5.4em + 12px);font-size:.75rem;padding:5px 6px}.hd-say p{-webkit-line-clamp:4}.hd-felt{padding:8px}.hd-row{gap:6px}.hd-seat{padding:6px}.hd-card{width:1.75em;height:2.5em;font-size:.8125rem}.hd-board .hd-card{width:2.2em;height:3em;font-size:.9375rem}.hd-seat-h{font-size:.8125rem;flex-wrap:wrap}.hd-seat-h b{white-space:normal;overflow:visible}}`;
  if (typeof document !== 'undefined' && !document.getElementById('hd-css')){ const s = document.createElement('style'); s.id = 'hd-css'; s.textContent = STYLE; document.head.appendChild(s); }

  root.PKMHoldemUI = { mount, apps, says };
})(typeof self !== 'undefined' ? self : this);
