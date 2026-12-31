// WPL 끄기 버튼(자동 로그인을 체크하고 끄기) — 화면(panels/live.html)에서 해당 식만 떼어 내 가짜 화면·가짜 게임 컴퓨터로 돌린다
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8'), cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i, `화면에 없음: ${a}`); return html.slice(i, j); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TIME = cut('  const mins = ', '\n') + '\n' + cut('  const boxDay = ', '\n'), NOW = new Date(2026, 11, 31, 12, 4).getTime();
const PHASE = new Function('cfg', `${TIME}\n${cut('  const PHASE = (p, c) => {', '  // 자동 운영 상태 블록')} return PHASE;`)({});
const VIEW = new Function(`${TIME}\n${cut('  const goffView = ', '  // 상태를 묻는 때')} return goffView;`)();
const v0 = { phase: 'run', on: false, wait: false, lost: false, until: null, back: 60000, asked: null }, on = { on: true, from: '02:00' }, off = { on: false }, full = { phase: 'full', seated: 8, rest: { phase: 'run', at: 1 } };
const G = (c, st, v, o = {}) => VIEW(c, st, v, o, NOW);

test('버튼 이름은 누르면 어떻게 되는지를 말함: 자동 운영이 켜져 있으면 껐다 켜기, 꺼져 있으면 끄기', () => {
  assert.equal(G(on, full, v0).btn, 'WPL 껐다 켜기'); assert.equal(G(off, { phase: 'off', seated: 0 }, v0).btn, 'WPL 끄기');
  assert.equal(G(on, full, v0).q, null); assert.deepEqual(G(on, full, v0).say, ['', false]);
});

test('게임 컴퓨터가 끄기 상태를 알려 주기 전이나, 스스로 쉬러 가는 동안에는 버튼을 안 보임', () => {
  assert.equal(G(on, full, null).btn, undefined);
  for (const phase of ['leave', 'quit', 'rest', 'start']) assert.equal(G(on, { ...full, rest: { phase } }, v0).btn, undefined, phase);
  assert.equal(G(off, { phase: 'off', rest: { phase: 'rest' } }, v0).btn, 'WPL 끄기', '자동 운영이 꺼져 있으면 옛 쉬기 단계는 안 봄');
});

test('누르면 먼저 물음: 앉은 방·다시 켜는 때·꺼 두는 법을 말함', () => {
  const q = G(on, full, v0, { q: true }).q; assert.equal(q.t, 'WPL을 껐다 켤까요?'); assert.equal(q.go, '껐다 켜기');
  assert.equal(q.d[0], '앉은 8방은 이번 판이 끝나면 나와요. 방이 다 비면 자동 로그인을 체크하고 끈 뒤, 1분 뒤에 다시 켜요'); assert.match(q.d[1], /자동 운영을 먼저 꺼/);
  assert.match(G(on, { phase: 'outside', seated: 0 }, v0, { q: true }).q.d[0], /^방이 다 비면 .* 02:00에 다시 켜요$/);
  const f = G(off, { phase: 'off', seated: 0 }, v0, { q: true }).q; assert.equal(f.t, 'WPL을 끌까요?'); assert.equal(f.d[0], '자동 로그인을 체크하고 꺼요. 자동 운영을 켜면 WPL도 다시 켜져요'); assert.match(f.d[1], /직접 앉은 테이블이 있으면 끄지 않아요/);
  assert.match(G(off, { phase: 'off', seated: 3 }, v0, { q: true }).q.d[0], /^앉은 3방에서 다 나오면 자동 로그인을 체크하고 꺼요/);
});

test('끄는 동안: 단계마다 할 말과 그만두기', () => {
  assert.deepEqual(G(on, full, { ...v0, wait: true }), { stop: true, say: ['WPL을 끄라고 알리는 중', false] }); assert.deepEqual(G(on, full, v0, { busy: 'ask' }), { stop: true, say: ['WPL을 끄라고 알리는 중', false] });
  const leave = { ...v0, on: true, phase: 'leave', until: new Date(2026, 11, 31, 12, 14).getTime() }; assert.deepEqual(G(on, { ...full, rest: { phase: 'leave', ask: 1 } }, leave), { stop: true, say: ['방이 다 비면 WPL을 꺼요. 12:14까지 안 비면 그만둬요', false] });
  assert.equal(G(on, full, leave, { busy: 'stop' }).say[0], '그만두는 중'); assert.deepEqual(G(on, full, { ...v0, on: true, phase: 'quit' }), { stop: false, say: ['자동 로그인을 체크하고 WPL을 끄는 중', false] });
});

test('끝난 뒤: 못 끈 까닭과 때를 버튼 옆에, 그만둔 것은 여기서 눌렀을 때만, 잘 꺼진 것은 위의 상태 글이 말함', () => {
  const at = new Date(2026, 11, 31, 11, 58).getTime(), bad = G(on, full, { ...v0, asked: { id: 1, at, ok: false, why: '종료 창이 안 뜸' } }); assert.deepEqual(bad.say, ['11:58에 WPL을 끄지 못했어요 — 종료 창이 안 뜸', true]); assert.equal(bad.btn, 'WPL 껐다 켜기');
  const stop = { ...v0, asked: { id: 1, at, ok: false, stop: true } }; assert.equal(G(on, full, stop).say[0], ''); assert.equal(G(on, full, stop, { did: true }).say[0], '그만뒀어요. WPL은 켜져 있어요');
  assert.equal(G(off, { phase: 'off' }, { ...v0, asked: { id: 1, at, ok: true } }).say[0], ''); assert.deepEqual(G(on, full, { ...v0, lost: true }).say, ['게임 컴퓨터가 알아듣지 못했어요. 다시 눌러 주세요', true]);
  assert.deepEqual(G(on, full, v0, { err: '감시자가 꺼져 있어요' }).say, ['WPL을 끄지 못했어요 — 감시자가 꺼져 있어요', true]);
});

test('위의 상태 글: 버튼으로 끄는 것은 쉬기라고 하지 않음', () => {
  const P = (rest, seated = 3) => PHASE({ status: { phase: 'outside', seated, rest }, cfg: on }, on);
  assert.equal(P({ phase: 'leave', ask: 5 }), 'WPL을 끄려고 방 비우는 중 · 3방 남음'); assert.equal(P({ phase: 'leave', ask: 5 }, 0), 'WPL을 끄려고 빈 방인지 확인하는 중'); assert.equal(P({ phase: 'leave' }), '쉬기 전에 방 비우는 중 · 3방 남음'); assert.equal(P({ phase: 'leave' }, 0), '쉬기 전에 빈 방인지 확인하는 중');
  assert.match(P({ phase: 'rest', back: true, until: Date.now() + 50000 }), /^WPL을 껐어요 · \d\d:\d\d에 다시 켜요$/); assert.equal(P({ phase: 'rest', back: true, until: Date.now() - 1 }), 'WPL을 껐어요 · 곧 다시 켜요'); assert.match(P({ phase: 'rest', until: Date.now() + 300000 }), /^쉬는 중 · /);
});

/** 가짜 화면: 게임 컴퓨터가 줄 답을 차례로 넣고, 그려진 것을 봄 */
const page = () => {
  const el = { '#goff': { html: '', cls: {}, classList: { toggle: (c, f) => { el['#goff'].cls[c] = f; } }, addEventListener: (_, f) => { el.click = f; } }, '#goff-st': { textContent: '', classList: { toggle: (c, f) => { el['#goff-st'].bad = f; } } } }, sent = [], replies = [];
  let now = NOW; class T extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  const F = new Function('Date', 'esc', 'ic', 'put', '$', 'send', `let D = null; const pilots = () => (D?.hosts || []).map(h => ({ h, p: h.pilot })).filter(x => x.p); ${TIME}\n${cut('  const goffView = ', '  const restLine =')} return { drawGoff, set: d => { D = d; }, GOFF };`)(T, esc, k => `<svg data-i="${k}"></svg>`, (q, h) => { el[q].html = h; }, q => el[q], a => { sent.push(a); return new Promise(r => replies.push(r)); });
  const tick = () => new Promise(r => setImmediate(r)), press = async k => { const m = new RegExp(`<button[^>]*data-goff="${k}"[^>]*>`).exec(el['#goff'].html); assert.ok(m, `버튼 없음: ${k} — ${el['#goff'].html}`); const dis = /aria-disabled="true"/.test(m[0]); el.click({ target: { closest: () => ({ dataset: { goff: k, host: 'pc' }, getAttribute: () => dis ? 'true' : null }) } }); await tick(); };
  return { el, sent, F, press, ago: ms => { now += ms; }, live: async (cfg, status, more = {}) => { F.set({ hosts: [{ host: 'pc', label: '피시', pilot: { cfg, status } }], ...more }); F.drawGoff(); await tick(); }, fail: async error => { F.set({ error, hosts: [{ host: 'pc', label: '피시' }] }); F.drawGoff(); await tick(); },
    reply: async (off, error) => { const r = replies.shift(); assert.ok(r, '물은 적 없음'); r(error ? { ok: false, error: `pc: ${error}` } : { ok: true, out: { ok: true, hosts: { pc: { ok: true, off } } } }); await tick(); }, get html() { return el['#goff'].html; }, get say() { return el['#goff-st'].textContent; } };
};

test('처음 열면 한 번 묻고, 버튼 → 물음 → 끄기 → 진행 → 꺼짐까지. 쉬는 동안에는 더 묻지 않음', async () => {
  const p = page(); await p.live(on, full); assert.deepEqual(p.sent, [['gameoff', 'pc', 'state']]); assert.equal(p.html, '', '답이 오기 전에는 버튼이 없음'); await p.live(on, full); assert.equal(p.sent.length, 1, '답을 기다리는 동안 또 묻지 않음');
  await p.reply(v0); assert.match(p.html, /data-goff="q".*WPL 껐다 켜기/); p.ago(3600e3); await p.live(on, full); assert.equal(p.sent.length, 1, '가만히 있을 때는 다시 안 물음');
  await p.press('q'); assert.match(p.html, /WPL을 껐다 켤까요\?/); assert.equal(p.el['#goff'].cls.wide, true); assert.ok(p.html.indexOf('닫기') < p.html.indexOf('data-goff="ask"'), '닫기가 먼저'); await p.press('no'); assert.match(p.html, /data-goff="q"/); assert.equal(p.sent.length, 1, '물음을 닫으면 아무것도 안 보냄');
  await p.press('q'); await p.press('ask'); assert.deepEqual(p.sent[1], ['gameoff', 'pc', 'ask']); assert.equal(p.say, 'WPL을 끄라고 알리는 중'); assert.match(p.html, /data-goff="stop"[^>]*aria-disabled="true"/, '보내는 중에는 그만두기를 못 누름'); await p.press('stop'); assert.equal(p.sent.length, 2);
  await p.reply({ ...v0, wait: true }); assert.doesNotMatch(p.html, /aria-disabled/); p.ago(3000); await p.live(on, full); assert.equal(p.sent.length, 2, '4초가 안 됐으면 안 물음'); p.ago(1000); await p.live(on, full); assert.deepEqual(p.sent[2], ['gameoff', 'pc', 'state']);
  await p.reply({ ...v0, on: true, phase: 'leave', until: NOW + 600000 }); assert.match(p.say, /^방이 다 비면 WPL을 꺼요\. \d\d:\d\d까지 안 비면 그만둬요$/);
  await p.live(on, { phase: 'outside', seated: 0, rest: { phase: 'rest', back: true, until: NOW + 7e5 } }); assert.equal(p.html, ''); assert.equal(p.say, ''); const n = p.sent.length; p.ago(60000); await p.live(on, { phase: 'outside', rest: { phase: 'start' } }); assert.equal(p.sent.length, n);
  await p.live(on, full); assert.deepEqual(p.sent[n], ['gameoff', 'pc', 'state'], '다시 돌면 새로 물음'); await p.reply(v0); assert.match(p.html, /WPL 껐다 켜기/);
});

test('그만두기, 못 끈 까닭, 답이 늦어 못 보낸 줄 알았는데 이미 끄는 중인 때', async () => {
  const p = page(); await p.live(on, full); await p.reply(v0); await p.press('q'); await p.press('ask'); await p.reply({ ...v0, on: true, phase: 'leave', until: NOW + 600000 }); await p.press('stop'); assert.equal(p.say, '그만두는 중'); await p.reply({ ...v0, on: true, phase: 'leave', until: NOW + 600000 });
  p.ago(4000); await p.live(on, full); await p.reply({ ...v0, asked: { id: 1, at: NOW, ok: false, stop: true } }); assert.equal(p.say, '그만뒀어요. WPL은 켜져 있어요'); assert.match(p.html, /WPL 껐다 켜기/);
  await p.press('q'); await p.press('ask'); await p.reply(null, '답이 오지 않았어요'); assert.deepEqual(p.sent.at(-1), ['gameoff', 'pc', 'state'], '못 보냈으면 상태를 한 번 물어봄'); await p.reply({ ...v0, on: true, phase: 'leave', until: NOW + 600000 }); assert.match(p.say, /^방이 다 비면/); assert.equal(p.el['#goff-st'].bad, false);
  p.ago(4000); await p.live(on, full); await p.reply({ ...v0, asked: { id: 2, at: NOW, ok: false, why: "'자동 로그인'을 체크하지 못했어요. WPL 종료 창에서 직접 체크해 주세요" } }); assert.match(p.say, /12:04에 WPL을 끄지 못했어요 — '자동 로그인'을 체크하지 못했어요/); assert.equal(p.el['#goff-st'].bad, true); assert.match(p.html, /data-goff="q"/, '다시 해 볼 수 있음');
  await p.press('q'); await p.press('ask'); await p.reply(null, '게임 컴퓨터의 감시자가 꺼져 있어 끌 수 없어요'); await p.reply(v0); assert.equal(p.say, 'WPL을 끄지 못했어요 — 게임 컴퓨터의 감시자가 꺼져 있어 끌 수 없어요');
});

test('게임 쪽 코드가 옛것이면 버튼을 안 보이고 1분 뒤에 다시 물음. 게임이 꺼지면 버튼을 거두고, 다시 켜지면 새로 물음', async () => {
  const p = page(); await p.live(on, full); await p.reply(null, '모르는 명령: gameoff (set · leave)'); assert.equal(p.html, ''); assert.equal(p.say, ''); p.ago(30000); await p.live(on, full); assert.equal(p.sent.length, 1); p.ago(30000); await p.live(on, full); assert.equal(p.sent.length, 2); await p.reply(v0); assert.match(p.html, /WPL 껐다 켜기/);
  await p.fail('wpl-off'); assert.equal(p.html, ''); assert.equal(p.say, ''); await p.live(off, { phase: 'off', seated: 0 }); assert.equal(p.sent.length, 3); await p.reply(v0); assert.match(p.html, /WPL 끄기/);
});

test('두 대면 어느 컴퓨터인지 말함', async () => {
  const p = page(), two = { hosts: [{ host: 'pc', label: '<본계>', pilot: { cfg: on, status: full } }, { host: 'pc2', label: '부계', pilot: { cfg: off, status: { phase: 'off' } } }] }; await p.live(on, full, two); await p.reply(v0); assert.match(p.html, /&lt;본계&gt; WPL 껐다 켜기/); assert.doesNotMatch(p.html, /부계/);
});

test('꺼진 것은 읽지 못한 것과 다르게 말함', () => { assert.match(html, /D\.error === 'wpl-off' \? `<div class="ph">\$\{phaseHead\('off', 'WPL이 꺼져 있어요'\)\}/); });

test('명령: 모르는 컴퓨터·모르는 말은 보내지 않음', () => {
  const run = a => JSON.parse(execFileSync(process.execPath, ['--no-warnings', fileURLToPath(new URL('../plugins/wpl-tracker/scripts/wpl.mjs', import.meta.url)), 'ctl', ...a, '--host=피시=no-such-host.invalid', '--dir=C:/x', '--profile=/tmp/없는폴더'], { encoding: 'utf8', timeout: 30000 }).trim().split('\n').pop());
  assert.equal(run(['gameoff', 'nope', 'ask']).error, '모르는 게임 컴퓨터예요'); assert.match(run(['gameoff', 'no-such-host.invalid', 'now']).error, /ask · stop · state/);
  assert.match(run(['gameoff', 'no-such-host.invalid', 'state']).error, /실시간 연결이 없어요/, '상태는 ssh 로 묻지 않음');
});
