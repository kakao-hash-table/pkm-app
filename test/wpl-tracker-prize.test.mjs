// 오늘의 피기·잭팟: 게임 쪽 기록에 두 종류가 함께 오므로 종류대로 세고 한 번씩만 더함. 우편함 금액과의 차이는 어제까지 온 것
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const D = new URL('../plugins/wpl-tracker/', import.meta.url), S = fs.readFileSync(new URL('scripts/wpl.mjs', D), 'utf8'), H = fs.readFileSync(new URL('panels/live.html', D), 'utf8');
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return s.slice(i, j); };
const won = v => String(Math.round(v)), Z = [...Array(12)].map((_, i) => ({ at: new Date(1e12 + i * 1000).toISOString(), ms: 1e12 + i * 1000, table: 'AoF 초보 [1]', amount: i % 4 ? 5e6 : 4e8, kind: i % 4 ? '피기' : '잭팟' }));
test('종류대로 세고 한 번씩만 더함', () => {
  const p = new Function('won', 'hm', cut(S, 'function prizeInfo', '\n}\n') + '\n}; return prizeInfo')(won, () => '')({ prizes: Z });
  assert.equal(p.sum, 3 * 4e8 + 9 * 5e6); assert.equal(p.sub, '피기 9번 · 잭팟 3번'); assert.equal(p.rows.filter(r => r.includes('잭팟')).length, 3); assert.equal(p.list.length, 12);
});
test('화면 줄도 같은 합', () => {
  const el = {}, body = cut(H, "{ const Z = (D.prizes", "\n      { const C ="); new Function('D', 'inCh', '$', 'won', 'statOf', 'fetchStats', 'setTimeout', body)({ prizes: Z }, () => true, () => el, won, () => ({ data: 1 }), () => {}, () => {});
  assert.match(el.innerHTML, /\+1245000000</); assert.match(el.innerHTML, /피기 9번 · 잭팟 3번/);
});
test('우편함에 남은 어제 것을 나눠 보임', () => {
  const f = new Function('won', cut(H, 'const boxSplit', '\n  const BOX') + '; return boxSplit')(won), l = { at: 2e12, n: 13, of: 13, sure: true, gold: 1245e6 + 394e6 };
  assert.match(f({ list: l, took: { at: 9e11 } }, Z), /1245000000 .*394000000/); assert.equal(f({ list: { ...l, gold: 1245e6 } }, Z), ''); assert.equal(f({ list: { ...l, sure: false } }, Z), ''); assert.equal(f({ list: l }, []), '');
});
