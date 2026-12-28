// WPL 트래커 알림 — 자동 운영이 보내는 경고를 제목과 문구로 바꾸는 함수만 떼어 내 돌린다 (2026-12-28)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const js = fs.readFileSync(new URL('../plugins/wpl-tracker/scripts/wpl.mjs', import.meta.url), 'utf8');
const from = js.indexOf('function alertView('), src = js.slice(from, js.indexOf('\n}\n', from) + 2), NOW = Date.UTC(2026, 11, 28, 3, 0);
assert.ok(from > 0 && src.length > 500, 'alertView 가 있어야 함');
const run = (warn, cfg = {}, old = {}) => {
  const state = { at: new Date(NOW - 5000).toISOString(), pilot: { runner: true, cfg: { on: true, from: '00:00', to: '00:00', ...cfg }, status: { warn } } };
  const f = new Function('settingsError', 'ensureKeeper', 'path', 'CACHE', 'readJ', 'HOSTS', 'napped', 'hostFile', 'hm', 'fs', 'writeKeep', `${src}\nreturn alertView;`);
  return f(() => null, () => {}, path, '/tmp', p => p.endsWith('alerts.state.json') ? old : { good: state }, [{ label: '본계', host: 'a' }], p => p, () => '/host.json', () => '12:00', { mkdirSync() {} }, () => {})(NOW).items;
};

test('쉬었다 하기 경고 두 가지는 무슨 일인지 제목만 봐도 갈린다', () => {
  const [a] = run([{ key: 'rest', text: '가' }]), [b] = run([{ key: 'norest', text: '나' }]);
  assert.deepEqual(run([{ key: 'seat', text: '가' }, { key: 'play', text: '나' }, { key: 'lag', text: '다' }]).map(x => [x.title, x.meta[0]]), [['자리관리 매크로가 멈춰 있어요', '가'], ['플레이 매크로가 멈춰 있어요', '나'], ['게임이 자꾸 밀려요', '다']]);
  assert.deepEqual([a.title, a.meta[0]], ['WPL을 다시 켜지 못했어요', '가']); assert.deepEqual([b.title, b.meta[0]], ['WPL을 끄지 못해 이번엔 못 쉬었어요', '나']);
});
test('제목이 정해지지 않은 경고도 빠뜨리지 않고, 자동 운영이 꺼져 있으면 알리지 않는다', () => {
  assert.equal(run([{ key: '처음보는것', text: '다' }])[0].title, '자동 운영을 확인해 주세요'); assert.deepEqual(run([{ key: 'rest', text: '가' }], { on: false }), []);
});
test('같은 경고가 이어지면 처음 난 시각이 그대로다', () => {
  const [x] = run([{ key: 'norest', text: '나' }], {}, { 'a:norest': { first: NOW - 60000, last: NOW - 10000 } }); assert.match(x.id, new RegExp(`-${NOW - 60000}$`));
});
