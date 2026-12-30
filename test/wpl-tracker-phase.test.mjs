// 자동 운영 상태 블록(상태 아이콘·채널별 막대)과 시작 단계 옆의 '실제' 비율
//   화면(panels/live.html)에서 해당 식만 떼어 내 돌린다 — 따로 불러 쓸 수 없는 파일이라.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import * as LG from '../plugins/wpl-tracker/scripts/ledger.mjs';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8'), cut = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const P = new Function('esc', 'PHASE', 'restLine', 'watchLine', `${cut('  const IC = {', '  const spark =')} return { IC, ic, phaseKind, meter, planRows, phaseBlock };`)(esc, () => '기다리는 중 · 5/8방', () => '', () => '');
const LV_W = new Function(`${cut('  const LV_DEF =', '  const lvOf5 =')} return LV_W;`)();
const V = new Function('LV_W', `${cut('  const lvGap =', '  const lvSave =')} return { lvGap, lvErr, lvSame, lvReal, lvRealTxt };`)(LV_W), close = (a, b, e = 5e-4) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const count = (s, x) => s.split(x).length - 1;

test('화면 스크립트가 문법 오류 없이 읽힘', () => { assert.doesNotThrow(() => new Function(html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>')))); });

test('스몰·빅만 남은 판: 앞에 올인이 없던 스몰과 스몰 혼자 올인한 빅만 세고, 채널 끝 숫자를 떼어 묶음', () => {
  const h = (lv, n, pos, sh, action) => ({ lv, n, dec: { pos, sh, action } });
  const v = LG.blindSpots([h('중수1', 3, 'SB', [], '올인'), h('중수2', 4, 'SB', [], '폴드'), h('중수1', 3, 'SB', ['BTN'], '올인'), h('프로', 3, 'BB', ['SB'], '올인'), h('프로', 3, 'BB', ['BTN', 'SB'], '올인'), h('프로', 3, 'BB', ['BTN'], '폴드'),
    h('프로', 2, 'BB', ['SB'], '폴드'), h('프로', 2, 'SB', undefined, '올인'), { lv: '초보', n: 3 }, h('', 3, 'SB', [], '올인'), h('초보', 3, 'BTN', [], '올인')]);
  assert.deepEqual(v, { 중수: { m: { sb: [2, 1], bb: [0, 0] } }, 프로: { m: { sb: [0, 0], bb: [1, 1] }, h: { sb: [1, 1], bb: [1, 0] } } });
});

test('실제 비율: 오차가 이웃 단계 폭 차이의 절반보다 작아질 때까지만 요즘 날부터 더하고, 치는 법이 바뀐 날부터는 안 섞음', () => {
  close(V.lvGap('sb'), 0.04); close(V.lvGap('bb'), 0.015); close(V.lvErr(476, 297), 0.0434);
  assert.ok(V.lvErr(1, 1) > 0.3 && V.lvErr(1, 0) > 0.3, '한두 판으로는 오차가 0이 되지 않음');
  const days = [['2026-12-30', { 프로: { m: { sb: [462, 287], bb: [186, 60] }, h: { sb: [235, 136], bb: [110, 31] } } }], ['2026-12-29', { 프로: { m: { sb: [14, 10], bb: [5, 2] } } }], ['2026-12-28', { 초보: { m: { sb: [1292, 633], bb: [718, 237] } } }], ['2026-12-27', { 초보: { m: { sb: [1575, 819] } } }], ['2026-12-25', { 프로: { m: { sb: [964, 511], bb: [399, 149] } } }]];
  assert.ok(V.lvSame(462, 287, 14, 10) && V.lvSame(191, 62, 399, 149) && V.lvSame(10, 10, 5, 5)); assert.ok(!V.lvSame(476, 297, 964, 511));
  assert.deepEqual((({ n, c, from }) => ({ n, c, from }))(V.lvReal(days, '프로', 'sb', ['m'])), { n: 476, c: 297, from: '2026-12-29' });   // 오늘만으로는 ±4.4%p 라 어제까지. 12-25(53%)는 요즘(62%)과 달라 안 섞음
  assert.deepEqual((({ n, c, from }) => ({ n, c, from }))(V.lvReal(days, '프로', 'bb', ['m'])), { n: 590, c: 211, from: '2026-12-25' });   // 빅 콜은 12-25 와 다르지 않아 더함
  assert.deepEqual((({ n, c, from }) => ({ n, c, from }))(V.lvReal(days, '프로', 'sb', ['m', 'h'])), { n: 697, c: 423, from: '2026-12-30' });   // 둘뿐인 방까지 세면 오늘로 충분
  assert.deepEqual((({ n, from }) => ({ n, from }))(V.lvReal(days, '초보', 'sb', ['m'])), { n: 1292, from: '2026-12-28' });   // 충분하면 더 옛 날(12-27)은 안 섞음
  assert.equal(V.lvReal(days, '중수', 'sb', ['m']), null); assert.equal(V.lvReal(null, '프로', 'sb', ['m']), null);
  const r = V.lvReal(days, '프로', 'sb', ['m']); close(r.p, 297 / 476); close(r.e, 0.0434);
  assert.equal(V.lvRealTxt(r, '2026-12-30'), '실제 62% ±4%p · 12/29부터 476판'); assert.equal(V.lvRealTxt(V.lvReal(days, '프로', 'sb', ['m', 'h']), '2026-12-30'), '실제 61% ±4%p · 오늘 697판');
  assert.equal(V.lvRealTxt(V.lvReal(days, '초보', 'sb', ['m']), '2026-12-30'), '실제 49% ±3%p · 12/28부터 1,292판'); assert.equal(V.lvRealTxt(null), '');
});

test('막대: 방 하나가 한 칸, 칸이 너무 좁아지면 이어진 막대, 읽어 주지는 않음', () => {
  const a = P.meter(4, 8); assert.equal(count(a, '<i'), 8); assert.equal(count(a, 'class="on"'), 4); assert.match(a, /aria-hidden="true"/); assert.doesNotMatch(a, /class="m one"/);
  assert.equal(count(P.meter(9, 8), 'class="on"'), 8); assert.equal(count(P.meter(0, 8), 'class="on"'), 0);
  const b = P.meter(3, 40); assert.match(b, /class="m one"/); assert.match(b, /width:8%/); assert.equal(count(b, '<i'), 1);
});

test('채널 줄: 숫자와 까닭을 글로 함께 적고(색만으로 알리지 않음) 이름은 그대로 넣지 않음', () => {
  const s = P.planRows([{ ch: '프로', n: 0, max: 8, ok: true, skip: 42 }, { ch: '중수2', n: 0, max: 8, ok: true, skip: 61 }, { ch: '중수1', n: 1, max: 8, ok: true }, { ch: '초보', n: 4, max: 8, ok: true }, { ch: '<b>x', n: 0, max: 2, ok: false }]);
  assert.equal(count(s, '<li'), 5); assert.equal(count(s, '<li class="off"'), 3); assert.match(s, /aria-label="채널별 앉은 방"/);
  assert.match(s, /<b>프로<\/b>.*?<span class="num">0\/8<\/span><span class="s"><svg[^>]*aria-hidden="true">.*?<\/svg>자리 없어 1분 건너뜀<\/span>/); assert.match(s, /자리 없어 2분 건너뜀/);
  assert.match(s, /<b>초보<\/b>.*?<span class="num">4\/8<\/span><\/li>/); assert.match(s, /보유 부족/); assert.match(s, /&lt;b&gt;x/); assert.doesNotMatch(s, /<b><b>/);
});

test('상태 아이콘: 상태마다 그림이 있고, 쉬는 중·꺼짐은 자동 운영이 켜져 있을 때만 쉬기 상태를 따름', () => {
  const k = (status, on = true) => P.phaseKind({ status }, { on });
  assert.deepEqual(['idle', 'full', 'joining', 'leaving', 'off', 'outside', 'nochannel', undefined].map(p => k({ phase: p })), ['wait', 'play', 'in', 'out', 'off', 'clock', 'warn', 'wait']);
  assert.equal(k({ phase: 'idle', rest: { phase: 'rest' } }), 'rest'); assert.equal(k({ phase: 'idle', rest: { phase: 'rest' } }, false), 'wait'); assert.equal(k({ phase: 'idle', rest: { phase: 'run' } }), 'wait');
  assert.equal(k({ rest: { phase: 'start', why: '직접 켜 주세요' } }), 'warn'); assert.equal(k({ rest: { phase: 'quit' } }), 'off'); assert.equal(k({ rest: { phase: 'leave' } }), 'out');
  for (const x of ['wait', 'play', 'in', 'out', 'off', 'clock', 'warn', 'rest', 'pause', 'coin', 'now']) assert.ok(P.IC[x], `${x} 그림이 없음`);
});

test('상태 블록: 계정 이름은 여럿일 때만, 지금 하는 일은 따로 한 줄, 쉬는 동안엔 채널 줄을 숨김', () => {
  const p = { cfg: { on: true }, status: { phase: 'idle', plan: [{ ch: '초보', n: 4, max: 8, ok: true }], reason: '중수1 노릴 만한 방 1곳의 기대값을 계산하는 중', warn: [{ text: '확인 <필요>' }] } };
  const a = P.phaseBlock({ h: { label: '본계' }, p }, true), b = P.phaseBlock({ h: { label: '본계' }, p }, false);
  assert.match(a, /<small>본계<\/small><b>기다리는 중 · 5\/8방<\/b>/); assert.doesNotMatch(b, /본계/); assert.match(a, /class="ph-i k-wait"/);
  assert.match(a, /<p class="why ph-now"><svg[^>]*>.*?<\/svg><span>중수1 노릴 만한 방 1곳의 기대값을 계산하는 중<\/span><\/p>/); assert.match(a, /role="alert"><span class="tag warn">확인 필요<\/span> 확인 &lt;필요&gt;/); assert.match(a, /class="ph-ch"/);
  assert.doesNotMatch(P.phaseBlock({ h: {}, p: { cfg: { on: true }, status: { ...p.status, rest: { phase: 'rest' } } } }, false), /class="ph-ch"/);
  assert.match(P.phaseBlock({ h: {}, p: { cfg: { on: false }, status: { ...p.status, rest: { phase: 'rest' } } } }, false), /class="ph-ch"/);
  assert.equal(P.phaseBlock({ h: {}, p: {} }, false), '<div class="ph"><div class="ph-h"><span class="ph-i k-wait">' + P.ic('wait') + '</span><div><b>기다리는 중 · 5/8방</b></div></div></div>');
});
