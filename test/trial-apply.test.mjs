// 체험단 플러그인 — 순수 계산(core.mjs)과 스크립트(trial.mjs)를 가짜 엔진·가짜 데이터 폴더로 시험한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from '../plugins/trial-apply/scripts/core.mjs';

const SCRIPT = fileURLToPath(new URL('../plugins/trial-apply/scripts/trial.mjs', import.meta.url));
const K = (n) => n.toString(16).padStart(24, '0');

test('이름 정리·오류 말·날짜', () => {
  assert.equal(C.cleanName('백야드 뮤즈 발레 랩 워머 탑 체험단 5명 모집'), '백야드 뮤즈 발레 랩 워머 탑');
  assert.equal(C.humanError('TypeError: Failed to fetch\n    at <anonymous>:2:23', false), '로그인이 풀려서 목록을 받지 못했어요');
  assert.equal(C.humanError('TypeError: Failed to fetch\n    at x', undefined), '사이트에서 목록을 받지 못했어요');
  assert.equal(C.dayOf(Date.parse('2026-12-04T16:00:00Z')), '2026-12-05');
  assert.equal(C.dayOf('2026-12-14T23:59:59+09:00'), '2026-12-14');
  assert.equal(C.dayOf(''), '');
  assert.equal(C.addDays('2026-12-01', -1), '2026-11-30');
});

test('신청한 것 — 취소한 것은 빼고, 큐 상태가 먼저', () => {
  const lines = [{ action: 'apply', campaignId: 'a', ok: true }, { action: 'apply', campaignId: 'b', ok: true }, { action: 'cancel', campaignId: 'b', ok: true }, { action: 'apply', campaignId: 'c', ok: false }];
  const applied = C.appliedIds(lines);
  assert.deepEqual([...applied], ['a']);
  const queue = C.queueById({ items: [{ kind: 'apply', id: 'd', status: 'failed' }, { kind: 'apply', id: 'e', status: 'done' }, { kind: 'unwish', id: 'f', status: 'queued' }] });
  assert.equal(C.statusOf({ id: 'a' }, { applied, queue }), 'applied');
  assert.equal(C.statusOf({ id: 'd' }, { applied, queue }), 'failed');
  assert.equal(C.statusOf({ id: 'e' }, { applied, queue }), 'applied');
  assert.equal(C.statusOf({ id: 'f' }, { applied, queue }), 'none');
});

test('자동 신청 기준 — 분류 규칙·종류·스위치', () => {
  const cfg = { autoApply: { enabled: true, maxPrice: 50000, kinds: ['과일'], categories: { 리빙: 'all', 패션: 'off' } } };
  const it = (category, extra) => ({ category, auto: false, autoWhy: '종류 밖', kind: null, ...extra });
  assert.equal(C.ruleOf('kakao', cfg, '리빙'), 'all');
  assert.equal(C.ruleOf('kakao', cfg, '식품'), 'kinds');
  assert.equal(C.ruleOf('musinsa', {}, '상의'), 'all');
  assert.equal(C.autoNow('kakao', it('리빙 · 수납'), cfg), true);                       // 종류 밖이어도 전부 자동
  assert.equal(C.autoNow('kakao', it('식품 · 과일', { auto: true, autoWhy: null, kind: '과일' }), cfg), true);
  assert.equal(C.autoNow('kakao', it('식품 · 디저트'), cfg), false);
  assert.equal(C.autoWhyNow('kakao', it('식품 · 디저트'), cfg), '종류 밖');
  assert.equal(C.autoNow('kakao', it('패션 · 가방', { auto: true, autoWhy: null, kind: '가방' }), cfg), false);
  assert.equal(C.autoWhyNow('kakao', it('패션 · 가방', { auto: true, autoWhy: null }), cfg), '분류 끔');
  assert.equal(C.autoNow('kakao', it('리빙 · 수납', { autoWhy: '5만원 넘음' }), cfg), false);   // 앞 조건에 걸린 것은 분류로 못 살린다
  assert.equal(C.autoWhyNow('kakao', it('리빙 · 수납', { autoWhy: '5만원 넘음' }), cfg), '5만원 넘음');
  assert.equal(C.autoNow('kakao', { category: '리빙' }, cfg), false);                     // 엔진이 판정을 안 적은 옛 목록
  const off = C.withEnabled('kakao', cfg, false);
  assert.equal(C.autoNow('kakao', it('리빙 · 수납'), off), false);
  assert.equal(C.autoWhyNow('kakao', it('리빙 · 수납'), off), '자동 신청 꺼짐');
  assert.equal(C.autoNow('kakao', it('리빙 · 수납', { autoWhy: '자동 신청 꺼짐' }), C.withEnabled('kakao', off, true)), true);
  const mOn = C.withEnabled('musinsa', { autoApplyMax: 0, autoApplyMaxWas: 50000 }, true);
  assert.equal(C.autoNow('musinsa', { category: '상의', price: 80000, auto: false, autoWhy: '자동 신청 꺼짐' }, mOn), false);   // 꺼졌을 때 적힌 것은 상한을 다시 본다
  assert.equal(C.autoNow('musinsa', { category: '상의', price: 30000, auto: false, autoWhy: '자동 신청 꺼짐' }, mOn), true);
});

test('기준 바꾸기는 다른 칸을 건드리지 않는다', () => {
  const cfg = { exclude: ['x'], autoApply: { enabled: true, maxPrice: 30000, kinds: ['과일'] } };
  const a = C.withRule('kakao', cfg, '식품', 'all');
  assert.deepEqual(a.autoApply, { enabled: true, maxPrice: 30000, kinds: ['과일'], categories: { 식품: 'all' } });
  assert.deepEqual(C.withRule('kakao', a, '식품', 'kinds').autoApply.categories, {});
  assert.deepEqual(cfg.autoApply.categories, undefined);
  const m = C.withRule('musinsa', { autoApplyMax: 50000 }, '상의', 'off');
  assert.deepEqual(m.autoApplyCategories, { 상의: 'off' });
  assert.deepEqual(C.withRule('musinsa', m, '상의', 'all').autoApplyCategories, {});
  const mo = C.withEnabled('musinsa', { autoApplyMax: 40000 }, false);
  assert.equal(mo.autoApplyMax, 0);
  assert.equal(C.withEnabled('musinsa', mo, true).autoApplyMax, 40000);
  assert.equal(C.manwon(30000), '3만원');
});

test('아침 브리핑 숫자', () => {
  const results = [{ id: '1', result: 'lost', announceAt: '2026-12-04' }, { id: '2', result: 'lost', announceAt: '2026-12-01' }, { id: '3', result: 'won', wonFirstSeen: '2026-12-05' }, { id: '4', result: 'pending' }];
  const lines = [{ action: 'apply', ok: true, at: '2026-12-04T03:00:00Z' }, { action: 'apply', ok: true, at: '2026-12-03T03:00:00Z' }, { action: 'apply', ok: false, at: '2026-12-04T05:00:00Z' }];
  const b = C.briefOf({ day: '2026-12-05', results, lines, seenLost: new Set(['2']), queue: { items: [{ kind: 'apply', at: '2026-12-05T00:02:00Z' }] } });
  assert.deepEqual({ applied: b.applied, newLost: b.newLost, newWon: b.newWon, pending: b.pending, todayQueued: b.todayQueued }, { applied: 1, newLost: 1, newWon: 1, pending: 1, todayQueued: 1 });
  assert.equal(C.briefOf({ day: '2026-12-05', results, lines }).newLost, 1);   // 처음엔 어제·오늘 발표로
  const t = C.briefText([{ name: '카카오', b, stale: '' }]);
  assert.equal(t.title, '아침 브리핑 · 당첨 1개');
  assert.match(t.text, /^카카오 어제 신청 1 · 미당첨 1 · 당첨 1 · 발표 기다림 1 · 오늘 줄 선 신청 1$/);
});

/* ---------- 스크립트 ---------- */
function setup(){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-apply-'));
  const prof = path.join(dir, 'prof'), kh = path.join(dir, 'kakao'), mh = path.join(dir, 'musinsa');
  fs.mkdirSync(prof); fs.writeFileSync(path.join(prof, '_설정.md'), '');
  fs.mkdirSync(path.join(kh, 'track'), { recursive: true }); fs.mkdirSync(path.join(mh, 'track'), { recursive: true });
  const item = (n, category, extra = {}) => ({ id: K(n), title: `상품 ${n}`, brand: 'b', productId: n, category, price: 20000, recruit: 10, applicants: 100, daysLeft: 3,
    announceAt: '2026-12-10T23:59:59+09:00', options: [], firstSeen: '2026-12-05', applied: false, recommend: true, why: null, needsChoice: false, optionId: null, auto: false, autoWhy: '종류 밖', kind: null, ...extra });
  const latest = { date: '2026-12-05', items: [
    item(1, '리빙 · 수납'), item(2, '리빙 · 조명', { recommend: false, why: '장식·팬시 소품', autoWhy: '추천 아님' }), item(3, '식품 · 과일', { auto: true, autoWhy: null, kind: '과일' }),
    item(4, '패션 · 양말', { applied: true, autoWhy: null }), item(5, '패션 · 신발', { needsChoice: true, options: [{ id: 51, value: '250' }, { id: 52, value: '260' }], autoWhy: '옵션 골라야' }),
  ], results: [{ id: K(9), title: '당첨 상품', result: 'won', wonFirstSeen: '2026-12-05', reviewDueAt: '2026-12-20T23:59:59+09:00', reviewed: false }, { id: K(8), title: '떨어진 것', result: 'lost', announceAt: '2026-12-04T23:59:59+09:00' }] };
  fs.writeFileSync(path.join(kh, 'track', 'latest.json'), JSON.stringify(latest));
  fs.writeFileSync(path.join(kh, 'track', 'status.json'), JSON.stringify({ at: '2026-12-05T00:01:00Z', ok: true }));
  fs.writeFileSync(path.join(kh, 'config.json'), JSON.stringify({ exclude: [], autoApply: { enabled: true, maxPrice: 50000, kinds: ['과일'] } }));
  fs.writeFileSync(path.join(kh, 'queue.json'), JSON.stringify({ items: [] }));
  fs.writeFileSync(path.join(kh, 'history.jsonl'), '');
  const calls = [];
  const state = { auth: { state: 'ok' }, collect: { state: 'ok' }, queue: { state: 'idle', items: [] } };
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)).on('end', () => {
      calls.push({ method: req.method, url: req.url, body: b ? JSON.parse(b) : null });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') return res.end(JSON.stringify(state));
      if (req.url.endsWith('/apply')) return res.end(JSON.stringify({ result: { added: JSON.parse(b).items.length, skipped: 0 } }));
      res.end(JSON.stringify({ result: { started: true, queued: 3 } }));
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ dir, prof, kh, mh, calls, state, srv, url: `http://127.0.0.1:${srv.address().port}` })));
}
const run = (env, cmd, extra = [], now = '2026-12-05T01:00:00Z') => new Promise((resolve) => {
  execFile(process.execPath, [SCRIPT, cmd, `--profile=${env.prof}`, `--home-kakao=${env.kh}`, `--home-musinsa=${env.mh}`, `--url=${env.url}`, '--sites=kakao', `--now=${now}`, ...extra],
    { env: { ...process.env, KAKAO_TRIAL_ID: '', KAKAO_TRIAL_PW: '' } }, (e, out) => resolve(JSON.parse(out.trim().split('\n').pop())));
});

test('신청할 것 — 신청한 것은 빼고 분류로 묶고, 버튼은 상태대로', async (t) => {
  const env = await setup(); t.after(() => env.srv.close());
  const r = await run(env, 'pick', ['--site=kakao']);
  assert.deepEqual(r.items.map((x) => x.title), ['상품 1', '상품 2', '상품 3', '상품 5']);   // 추천 수가 같으면 분류 이름순
  assert.deepEqual(r.items.map((x) => x.group), ['리빙', '리빙', '식품', '패션']);
  const by = Object.fromEntries(r.items.map((x) => [x.title, x]));
  assert.ok(by['상품 3'].tags.includes('자동 신청 대상'));
  assert.ok(by['상품 1'].tags.includes('자동 아님 · 종류 밖'));
  assert.ok(by['상품 2'].tags.includes('추천 아님 · 장식·팬시 소품'));
  assert.ok(by['상품 5'].tags.includes('사이즈 골라야'));
  assert.deepEqual(by['상품 1'].starts, ['신청하기']);
  assert.equal(by['상품 1'].url, 'https://gift.kakao.com/product/1');
  // 하루 묵은 목록은 마감을 줄이고 안내 줄을 앞에 둔다
  const old = await run(env, 'pick', ['--site=kakao'], '2026-12-08T01:00:00Z');
  assert.equal(old.items[0].id, 'stale|kakao');
  assert.ok(old.items.every((x) => !x.meta?.includes('D-3')));
});

test('신청하기 — 사이즈를 골라야 하면 묻고, 고르면 그 옵션으로 줄 세운다', async (t) => {
  const env = await setup(); t.after(() => env.srv.close());
  const ask = await run(env, 'apply', ['--site=kakao', `--cid=${K(5)}`]);
  assert.deepEqual(ask.ask.choices.map((c) => c.label), ['250', '260']);
  assert.equal(env.calls.length, 0);
  const ok = await run(env, 'apply', ['--site=kakao', `--cid=${K(5)}`, '--answer=52']);
  assert.equal(ok.verdict.title, '신청 줄에 세웠어요');
  assert.deepEqual(env.calls.at(-1).body, { items: [{ id: K(5), optionId: 52 }] });
  const bad = await run(env, 'apply', ['--site=kakao', '--cid=zz']);
  assert.match(bad.error, /번호가 맞지 않아요/);
});

test('분류를 전부 자동으로 — 새로 대상이 되는 개수를 묻고, 답하면 설정을 고치고 줄 세운다', async (t) => {
  const env = await setup(); t.after(() => env.srv.close());
  const ask = await run(env, 'rule', ['--site=kakao', '--cat=리빙', '--to=all']);
  assert.match(ask.ask.question, /리빙에서 지금 기준에 맞는 1개/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.kh, 'config.json'), 'utf8')).autoApply.categories, undefined);
  const ok = await run(env, 'rule', ['--site=kakao', '--cat=리빙', '--to=all', '--answer=yes']);
  assert.equal(ok.verdict.text, '1개를 신청 줄에 세웠어요');
  const cfg = JSON.parse(fs.readFileSync(path.join(env.kh, 'config.json'), 'utf8'));
  assert.deepEqual(cfg.autoApply.categories, { 리빙: 'all' });
  assert.deepEqual(cfg.exclude, []);
  assert.deepEqual(env.calls.at(-1).body, { items: [{ id: K(1) }] });
  // 끄는 쪽은 묻지 않는다
  const off = await run(env, 'rule', ['--site=kakao', '--cat=식품', '--to=off']);
  assert.equal(off.verdict.title, '식품 — 자동 신청을 껐어요');
  const rules = await run(env, 'rules');
  const row = rules.items.find((x) => x.id === 'rule|kakao|식품');
  assert.deepEqual(row.tags, ['자동 안 함']);
  assert.deepEqual(row.starts, ['전부 자동으로', '정한 종류만']);
});

test('할 일 — 문제와 새 당첨은 한 번만 알리고, 브리핑은 정한 시각 뒤 하루 한 번', async (t) => {
  const env = await setup(); t.after(() => env.srv.close());
  env.state.queue = { state: 'paused', pauseReason: 'fails', remaining: 4, lastActivityAt: '2026-12-05T00:30:00Z', items: [{ kind: 'apply', id: K(1), status: 'failed', failReason: '위시 문제' }] };
  const a = await run(env, 'todo', ['--brief-at=09:10'], '2026-12-05T00:00:00Z');   // 처음: 당첨은 기준으로만 기억
  assert.deepEqual(a.items.map((x) => x.id), ['paused|kakao', 'failed|kakao', `won|kakao|${K(9)}`]);
  assert.equal(a.notify.title, '카카오 신청이 멈췄어요');
  const b = await run(env, 'todo', ['--brief-at=09:10'], '2026-12-05T00:05:00Z');
  assert.equal(b.notify, undefined);                                               // 같은 일은 다시 안 알린다(09:05 — 브리핑 전)
  const latest = JSON.parse(fs.readFileSync(path.join(env.kh, 'track', 'latest.json'), 'utf8'));
  latest.results.push({ id: K(7), title: '새 당첨', result: 'won', wonFirstSeen: '2026-12-05' });
  fs.writeFileSync(path.join(env.kh, 'track', 'latest.json'), JSON.stringify(latest));
  const c = await run(env, 'todo', ['--brief-at=09:10'], '2026-12-05T00:20:00Z');
  assert.equal(c.notify.title, '당첨됐어요 · 새 당첨');
  const d = await run(env, 'todo', ['--brief-at=09:10'], '2026-12-05T00:30:00Z');
  assert.match(d.notify.title, /^아침 브리핑/);
  assert.equal(d.notify.urgent, false);
  const e = await run(env, 'todo', ['--brief-at=09:10'], '2026-12-05T00:40:00Z');
  assert.equal(e.notify, undefined);
  const res = await run(env, 'results', [], '2026-12-05T00:41:00Z');
  assert.equal(res.items[0].id, 'brief|2026-12-05');
});

test('엔진이 꺼져 있으면 할 일 맨 위에 알리고, 맡기는 단계는 다시 해도 되는 실패로', async (t) => {
  const env = await setup(); env.srv.close();
  const r = await run(env, 'todo');
  assert.equal(r.items[0].id, 'engine');
  const a = await run(env, 'apply', ['--site=kakao', `--cid=${K(1)}`]);
  assert.match(a.error, /AI 데일리 서버가 꺼져 있어요/);
  assert.equal(a.retry, true);
  t.after(() => {});
});
