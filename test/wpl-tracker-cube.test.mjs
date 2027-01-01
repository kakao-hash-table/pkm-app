// WPL 트래커 — 큐브 보상: 우편 도착 한 줄에 금액을 넣고 고치고 지움, 누적에 더함, 판 결과·피기와 섞지 않음 (2027-01-01)
import { test } from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import * as LG from '../plugins/wpl-tracker/scripts/ledger.mjs';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8'), js = fs.readFileSync(new URL('../plugins/wpl-tracker/scripts/wpl.mjs', import.meta.url), 'utf8');
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); assert.ok(i > 0 && j > i, a); return s.slice(i, j); };
const line = a => cut(html, a, '\n');
const V = new Function(`${line('const esc = s =>')}\n${cut(html, 'const won = n =>', '\n  const ')}\n${line('const boxSplit =')}\n${line('const CUBE = {')}\n${cut(html, 'const cubeCell =', '  const drawSince')}\nreturn { boxSplit, cubeCell };`)();
const t0 = Date.parse('2027-01-01T19:04:17+09:00');
test('누적: 큐브 보상은 봉의 높이에 더하고 판 결과·피기와 따로 셈', () => {
  const b = LG.hourBars([{ ms: t0 - 6e4, net: 2, bb: 1e8, lv: '프로' }], [[t0 - 3e4, 5e7]], [[t0, 4e9]]), g = b.at(-1); assert.deepEqual([g[4], g[5], g[6], g[7], g[8]], [2e8 + 5e7 + 4e9, 1, 2e8, 5e7, 4e9]);
  const j = LG.joinBars([[[0, 0, 1, 0, 1, 1, 1, 0]], b]); assert.deepEqual([j[0].length, j[1][8], j[1][4]], [8, 4e9, 1 + 2e8 + 5e7 + 4e9]);   // 예전에 적어 둔 봉(큐브 칸 없음)과도 이어짐
  assert.equal(LG.hourBars([{ ms: t0, net: 1, bb: 1, lv: '초보' }])[0][8], 0);
});
test('도착 한 줄: 안 적었으면 넣는 버튼, 적었으면 금액과 고치기, 적는 중이면 이름 있는 입력칸', () => {
  const a = { at: t0, host: 'pc1' }, o = { k: '', busy: false, err: '' }; assert.match(V.cubeCell(a, null, o), /맞는 당첨이 없어요.*큐브 보상이면 금액 넣기/); assert.match(V.cubeCell({ ...a, gap: true }, null, o), /게임이 꺼진 동안 왔어요/);
  const c = { id: t0, host: 'pc1', amount: 4e9 }; assert.match(V.cubeCell(a, c, o), /큐브 보상 <b class="num">40억<\/b>.*고치기/); const f = V.cubeCell(a, c, { ...o, k: `pc1|${t0}`, err: '<안 됨>' }); assert.match(f, /<label>큐브 보상 <input[^>]*value="40"/); assert.match(f, /지우기/); assert.match(f, /role="alert">&lt;안 됨/); assert.doesNotMatch(V.cubeCell(a, null, { ...o, k: `pc1|${t0}` }), /지우기/);
});
test('우편함 금액 나눔: 큐브 보상을 따로 말하고, 넣은 금액이 목록보다 많으면 알림', () => {
  const x = { list: { sure: true, n: 3, of: 3, gold: 4.2e9, at: t0 + 9 } }, P = [{ ms: t0 - 5, amount: 1e8 }], C = [{ id: t0, amount: 4e9 }]; assert.equal(V.boxSplit(x, P, C), '오늘 받은 피기·잭팟 1억 · 큐브 보상 40억 · 그 밖에(어제까지 온 것 등) 1억'); assert.equal(V.boxSplit(x, P), '오늘 받은 피기·잭팟 1억 · 그 밖에(어제까지 온 것 등) 41억');
  assert.match(V.boxSplit({ list: { ...x.list, gold: 2e9 } }, P, C), /목록보다 21억 많아요/); assert.equal(V.boxSplit({ ...x, took: { at: t0 + 1 } }, P, C), '');
});
test('저장: 같은 우편은 하나만, 0 이면 지움, 이상한 금액은 안 받음', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cube-')), F = path.join(dir, 'cube.json'), S = new Function('path', 'DATA', 'readJ', 'writeKeep', `${cut(js, 'const CUBEF =', '/* 오늘 받은 내 피기')}\nreturn { setCube, cubes };`)(path, dir, (f, d) => { try { return JSON.parse(fs.readFileSync(f)); } catch { return d; } }, (f, v) => fs.writeFileSync(f, JSON.stringify(v)));
  assert.ok(S.setCube('pc1', String(t0), '4000000000', t0 + 1).ok); S.setCube('pc1', t0, 41e8, t0 + 1); assert.deepEqual(S.cubes().map(x => x.amount), [41e8]); for (const bad of ['x', -1, 5, 2e12]) assert.equal(S.setCube('pc1', t0, bad, t0 + 1).ok, false); assert.equal(S.setCube('pc1', 'x', 4e9).ok, false); S.setCube('pc1', t0, 0, t0 + 1); assert.deepEqual(S.cubes(), []); assert.ok(fs.existsSync(F)); fs.rmSync(dir, { recursive: true });
});
