// WPL 트래커 우편함 — 자동 운영이 적어 보낸 값을 화면 문구와 버튼 상태로 바꾸는 식만 떼어 내 돌린다 (2026-12-27)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const html = fs.readFileSync(new URL('../plugins/wpl-tracker/panels/live.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i > 0 && j > i, `${from} 이 있어야 함`); return html.slice(i, j + to.length); };
const view = new Function(`${cut('const won = n =>', '`; };')}\nconst ${cut('clockOf = t =>', '})')};\n${cut('const boxDay =', '\n')}${cut('const boxView =', '\n  };')}\nreturn boxView;`)();
const T = (h, m, d = 27) => new Date(2026, 11, d, h, m).getTime(), NOW = T(15, 40);
const X = o => ({ ok: true, why: '', gift: 6, fresh: 0, ticket: 1, coupon: 0, changedAt: NOW - 17000, list: null, took: null, arr: [], job: null, ...o }), L = { at: T(15, 32), of: 6, n: 6, gold: 3417000000, sure: true, other: 0, endAt: null };

test('남은 우편과 목록 금액, 읽은 시각', () => {
  const v = view(X({ list: L }), true, NOW, NOW);
  assert.deepEqual([v.gift, v.fresh, v.gold, v.sub, v.etc, v.read, v.can], ['6통', '새 0통', '34.2억', '목록 6통', '티켓 1', '끝까지 읽음 15:32 · 6/6통', true]); assert.equal(v.since, NOW - 17000);
});
test('읽기 전, 읽은 뒤 더 온 것, 다 못 읽은 것, 금액이 어림일 때', () => {
  assert.deepEqual([view(X(), true, NOW).gold, view(X(), true, NOW).sub], ['—', '아직 안 읽었어요']);
  assert.equal(view(X({ gift: 8, list: L }), true, NOW).sub, '목록 6통 · 읽은 뒤 2통 더 옴');
  assert.equal(view(X({ list: { ...L, n: 4, other: 1 } }), true, NOW).read, '여기까지 읽음 15:32 · 4/6통');
  const v = view(X({ list: { ...L, sure: false, endAt: T(15, 4, 30) } }), true, NOW); assert.deepEqual([v.gold, v.unsure, v.end], ['약 34.2억', true, '가장 빠른 우편 만료 12.30 15:04']);
});
test('우편이 없으면 버튼이 안 눌리고, 하는 중이면 무엇을 기다리는지 보인다', () => {
  assert.deepEqual([view(X({ gift: 0 }), true, NOW).can, view(X({ gift: 0 }), true, NOW).gold], [false, '0']);
  const v = view(X({ job: { id: 2, kind: 'take', state: 'wait', step: '방에 들어가는 중이라 끝나길 기다려요', at: NOW } }), true, NOW); assert.deepEqual([v.can, v.say], [false, ['방에 들어가는 중이라 끝나길 기다려요']]);
});
test('방금 누른 것은 답이 올 때까지 다시 못 누르고, 40초 답이 없으면 알린다', () => {
  const old = { id: 1, kind: 'read', state: 'done', why: '', endAt: NOW - 60000 }, x = X({ job: old });
  assert.deepEqual([view(x, true, NOW, NOW, { prev: 1, at: NOW - 1000, err: '' }).say[0], view(x, true, NOW, NOW, { prev: 1, at: NOW - 1000, err: '' }).can], ['게임 컴퓨터에 시키는 중이에요', false]);
  assert.match(view(x, true, NOW, NOW, { prev: 1, at: NOW - 41000, err: '' }).say[0], /답하지 않았어요/); assert.equal(view(x, true, NOW, NOW, { prev: 1, at: NOW - 41000, err: '' }).can, true);
  assert.deepEqual(view(x, true, NOW, NOW, { prev: 1, at: NOW, err: '이미 하는 중이에요' }).say, ['못 시켰어요 — 이미 하는 중이에요', 1]);
  assert.deepEqual(view(X({ job: { ...old, id: 2, state: 'fail', why: '우편함이 안 열렸어요', endAt: NOW } }), true, NOW, NOW, { prev: 1, at: NOW - 9000, err: '' }).say, ['못 읽었어요 — 우편함이 안 열렸어요', 1]);
});
test('게임이나 자동 운영이 꺼져 있으면 마지막으로 본 값임을 밝힌다', () => {
  const off = view(X({ ok: false, why: '게임이 꺼져 있어요', seenAt: T(14, 5) }), true, NOW); assert.deepEqual([off.gift, off.note, off.can, off.since], ['6통', '14:05에 본 값이에요. 게임이 꺼져 있어요', false, null]);
  const idle = view(X(), false, NOW, T(9, 0, 26)); assert.deepEqual([idle.note, idle.can], ['12.26 09:00에 본 값이에요. 자동 운영이 꺼져 있어요', true]);
  assert.deepEqual([view(null, true, NOW).note, view(null, true, NOW).can, view(null, false, NOW).gift], ['우편함 값을 기다리는 중이에요', false, '—']);
  assert.equal(view({ ok: false, why: '우편함 자리를 찾는 중이에요', arr: [] }, true, NOW).note, '우편함 자리를 찾는 중이에요');
});
test('받은 결과', () => {
  assert.equal(view(X({ gift: 0, took: { at: T(15, 39), n: 6, gold: 3417000000, sure: true } }), true, NOW).took, '15:39에 6통을 받았어요 · 34.2억');
  assert.match(view(X({ gift: 0, took: { at: T(15, 39), n: 6, hand: true } }), true, NOW).took, /6통이 줄었어요/);
});
test('명령: 모르는 컴퓨터나 모르는 일은 보내지 않는다', () => {
  const run = a => JSON.parse(execFileSync(process.execPath, ['--no-warnings', fileURLToPath(new URL('../plugins/wpl-tracker/scripts/wpl.mjs', import.meta.url)), 'ctl', ...a, '--host=본계=no-such-host.invalid', '--dir=C:/x', '--profile=/tmp/없는폴더'], { encoding: 'utf8' }));
  assert.match(run(['inbox', 'other', 'take']).error, /모르는 게임 컴퓨터/); assert.match(run(['inbox', 'no-such-host.invalid', 'delete']).error, /read 나 take/);
});
