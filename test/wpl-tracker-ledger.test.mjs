// WPL 트래커 판 장부 — 네 기록을 한 판으로 묶기, 두 번 넣어도 같은 결과, 오늘 집계가 같은 판을 두 번 세지 않기
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as LG from '../plugins/wpl-tracker/scripts/ledger.mjs';

const T = 'AoF 초보 [2]', at = '2026/01/05 10:00:00', ms = LG.atMs(at), BB = 1e6;
const r = [{ tk: `${T} · 나`, at, v: [9.5 * BB, BB, { 갑: 9.5 * BB }, ['갑', 8 * BB, 0.6], null, 0.3 * BB, 1.5] }, { tk: `${T} · 나`, at: '2026/01/05 10:01:00', v: [BB, BB, { 갑: BB }, null, 's', 0, 1.5] }];
const o = [{ id: 11, ms, a: '나', t: T, lv: '초보', bb: BB, n: 3, net: 9.5, me: ['SB', 'As Ks', '올인'], o: [['갑', 'BB', '올인', '7c 2d', 9.5], ['을', 'BTN', '폴드', '', 0]] }];
const d = [{ id: 11, ms: ms + 9000, me: '나', t: T, n: 3, pos: 'SB', cards: ['As', 'Ks'], action: '올인', src: '표', sh: [], ch: false, d: 1.2 }, { id: 12, ms: ms + 65000, me: '나', t: T, n: 3, pos: 'BTN', cards: ['Ah', 'Ad'], action: '올인', src: '표', sh: [], ch: false, d: 2 }];
const l = [{ id: 12, n: 3, pl: ['갑', '을'], sp: [['을', '3:BTN→SB', 0]] }];

test('손익·원본·판단·실시간 기록이 한 판 한 줄로 묶인다', () => {
  const R = LG.merge({ r, o, d, l }); assert.equal(R.length, 2); const [a, b] = R;
  assert.deepEqual([a.id, a.a, a.n, a.net, a.rake, a.dec.d, a.o.length], [11, '나', 3, 9.5, 0.3, 1.2, 2]);
  assert.equal(b.id, 12); assert.deepEqual(b.o.map(p => p.slice(0, 2)), [['갑', 'BB'], ['을', 'SB']]);
});
test('같은 기록을 다시 넣어도 늘지 않고, 늦게 온 원본은 이미 있는 판에 붙는다', () => {
  const once = LG.merge({ r, o, d, l }), twice = LG.merge({ base: JSON.parse(JSON.stringify(once)), r, o, d, l }); assert.deepEqual(JSON.parse(JSON.stringify(twice)), JSON.parse(JSON.stringify(once)));
  const late = LG.merge({ base: LG.merge({ r, d }), o: [{ ...o[0], ms: ms + 11000 }] }); assert.equal(late.length, 2); assert.equal(late[0].id, 11);
});
test('빅블라인드 뺏음을 센다', () => { const s = LG.oppStats(LG.merge({ r, o, d, l }), { min: 1 }).opps.find(x => x.name === '갑'); assert.deepEqual([s.hands, s.bb, s.took, s.tookOf], [2, 10.5, 1, 2]); });
test('자리를 모르는 상대는 같은 사람들이 앉은 다른 판에서 자리를 계산한다', () => {
  const at = i => `2026/01/05 11:0${i}:00`, q = (i, net, vs, st) => ({ tk: `${T} · 나`, at: at(i), v: [net * BB, BB, Object.fromEntries(Object.entries(vs).map(([n, v]) => [n, v * BB])), null, st, 0, 0] }), j = (i, pos) => ({ id: 100 + i, ms: LG.atMs(at(i)) + 3000, me: '나', t: T, n: 3, pos, cards: [], action: '폴드', sh: [] });
  const R = LG.merge({ r: [q(1, 1.5, { 갑: 1, 을: 0.5 }, 's'), q(2, -1, { 갑: 0, 을: -1 }, 't'), q(3, -0.5, { 갑: -0.5, 을: 0 })], d: [j(1, 'BTN'), j(2, 'BB'), j(3, 'SB')] });
  assert.deepEqual(R.map(x => Object.fromEntries(x.o2.map(p => [p[0], p[1]]))), [{ 갑: 'BB', 을: 'SB' }, { 갑: 'SB', 을: 'BTN' }, { 갑: 'BTN', 을: 'BB' }]);
});
test('지난 날은 닫아 한 파일로 두고 받은 조각은 지운다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpl-ledger-')); try { const L = LG.open(dir); L.append('r', r.map(x => ['2026-01-05', x])); LG.build(L);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'ledger')), ['2026-01-05.jsonl.gz']); assert.equal(L.rawDays().length, 0); assert.equal([...L.rows()].length, 2);
    L.append('o', [['2026-01-05', o[0]]]); LG.build(L); assert.equal([...L.rows()].length, 2); assert.equal(L.day('2026-01-05')[0].id, 11); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
const js = fs.readFileSync(new URL('../plugins/wpl-tracker/scripts/wpl.mjs', import.meta.url), 'utf8');
export const keepOf = (src, files) => { const cut = src.slice(src.indexOf(src.includes('const MARKS') ? 'const MARKS' : 'function keep(s)'), src.indexOf('\n}\n', src.indexOf('function keep(s)')) + 2), one = h => src.split('\n').find(x => x.startsWith(h));
  return new Function('LG', 'readKeep', 'writeKeep', 'SESS', 'OPP', 'SEEN', 'DATA', 'unsure', 'fbClose', 'FB_GONE_MS', `${one('const gameDay =')}\n${one('const levelOf =')}\n${cut}\nreturn keep;`)({ ...LG, open: () => ({ append: (k, a) => files.book.push(...a) }) }, (f, d) => files[f] ? JSON.parse(files[f]) : d, (f, v) => { files[f] = JSON.stringify(v); }, 'S', 'O', 'M', '', () => false, () => {}, 120000); };
const snap = list => ({ at: new Date(ms + 120000).toISOString(), tables: [{ name: T, acct: '나', recent: { list } }] });
test('오늘 집계는 같은 판을 한 번만 세고, 표시 파일이 없어져도 다시 세지 않으며, 장부에는 새 판만 간다', () => {
  const files = { book: [] }, keep = keepOf(js, files), list = r.map(x => [x.at, ...x.v]);
  keep(snap(list)); keep(snap(list)); const one = files.O, L = () => JSON.parse(files.O)['2026-01-05'].acct.나.lv; const lv = Object.values(L())[0];
  assert.equal(lv.hands, 2); assert.equal(files.book.length, 2); assert.ok(!/seen/.test(one)); assert.equal(files.book[0][1].tk, `${T} · 나`);
  delete files.M; keep(snap(list)); assert.equal(Object.values(L())[0].hands, 2);
});
test('누적 봉: 헤즈업 채널은 빼고, 피기를 더하고, 날을 이어 붙인다', () => {
  const t0 = Date.parse('2026-01-05T10:00:00+09:00'), h = (min, net, lv = '초보') => ({ ms: t0 + min * 6e4, net, bb: 100, lv });
  const a = LG.hourBars([h(1, 5), h(2, -9), h(3, 500, '헤즈업'), h(61, 2)], [[t0 + 2 * 6e4, 300]]);
  assert.deepEqual(a, [[t0, 0, 500, -400, -100, 2, -400, 300], [t0 + 36e5, -100, 100, -100, 100, 1, 200, 0]]);
  const J = LG.joinBars([a, [], LG.hourBars([h(1441, -1)])]); assert.equal(J.length, 3); assert.deepEqual(J[2].slice(1), [100, 100, 0, 0, 1, -100, 0]);
});

test('컷오프·버튼 혼자 올인에 내가 받은 횟수', async () => {
  const { faced } = await import('../plugins/wpl-tracker/scripts/ledger.mjs');
  const h = (sh, pos, action, o) => ({ dec: { sh, pos, action }, o });
  const o = [['가', 'CO'], ['나', 'BTN'], ['다', 'SB']];
  assert.deepEqual(faced([h(['CO'], 'BB', '올인', o), h(['CO'], 'BB', '폴드', o), h(['BTN'], 'BB', '폴드', o), h(['CO', 'BTN'], 'BB', '올인', o), h(['SB'], 'BB', '올인', o), h(['CO'], 'BB', '올인', [['라', '']]), { o }]),
    { 가: { 'CO→BB': [1, 2] }, 나: { 'BTN→BB': [0, 1] } });
});
