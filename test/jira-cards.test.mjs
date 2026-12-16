// 지라 자동 작업 — 단기 카드 상태에 지라 상태 맞추기(plugins/jira-autopilot/scripts/jira.mjs cards·sync)와, 카드 상태가 바뀌면 맞추기를 시작하는 화면 쪽 on_card.
// 가짜 지라 서버(Server·Data Center 꼴: /search)와 임시 프로필 폴더를 쓴다. 진짜 지라와 진짜 카드는 건드리지 않는다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const SCRIPT = new URL('../plugins/jira-autopilot/scripts/jira.mjs', import.meta.url).pathname;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-jira-cards-')));
const profile = path.join(tmp, '회사'), board = path.join(profile, '보드');
fs.mkdirSync(board, { recursive: true });
fs.writeFileSync(path.join(profile, '_설정.md'), '---\ntype: settings\nfolders:\n  project: "보드"\n---\n');
const card = (file, fm) => fs.writeFileSync(path.join(board, `${file}.md`), `---\ntype: project\n${Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n# 할 일\n`);

// 이 회사 지라와 같은 워크플로: 어느 상태에서든 In Progress·Resolved·Closed·Reopened로 갈 수 있고, Resolved·Closed는 해결 값이 필수. 상태 이름은 번역돼 온다
const ST = { open: { id: '1', name: '미해결', statusCategory: { key: 'new' } }, prog: { id: '3', name: '진행 중', statusCategory: { key: 'indeterminate' } }, reopen: { id: '4', name: '다시 열림', statusCategory: { key: 'new' } },
  resolved: { id: '5', name: '해결됨', statusCategory: { key: 'done' } }, closed: { id: '6', name: '종료', statusCategory: { key: 'done' } }, dev: { id: '10222', name: 'In Dev', statusCategory: { key: 'indeterminate' } } };
const RES = { required: true, allowedValues: [['10113', 'Declined'], ['10104', '해결됨'], ['10000', '완료'], ['10109', "Won't Do"]].map(([id, name]) => ({ id, name })) };
const TR = [{ id: '51', name: 'In Progress', to: ST.prog }, { id: '21', name: 'Resolved', to: ST.resolved, fields: { resolution: RES } }, { id: '41', name: 'Closed', to: ST.closed, fields: { resolution: RES } }, { id: '61', name: 'Reopened', to: ST.reopen }, { id: '91', name: 'In Dev', to: ST.dev }];
const ME = { accountId: 'me-1', displayName: '나' };
const issues = {}, posts = [];
const issue = (key, summary, status, more = {}) => { issues[key] = { key, fields: { summary, status: ST[status], assignee: ME, resolution: null, created: '2026-11-26T10:00:00.000+0900', ...more } }; };
let base, server;
before(async () => {
  server = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d).on('end', () => {
    const u = new URL(req.url, 'http://x'), send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(o == null ? '' : JSON.stringify(o)); };
    const m = u.pathname.match(/^\/rest\/api\/2\/issue\/([A-Z0-9_]+-\d+)(\/transitions)?$/);
    if (u.pathname === '/rest/api/2/myself') return send(200, ME);
    if (u.pathname === '/rest/api/2/search') return send(200, { issues: Object.values(issues).filter(i => i.fields.assignee === ME && i.fields.status.statusCategory.key !== 'done') });
    if (!m) return send(404, {});
    const it = issues[m[1]]; if (!it) return send(404, { errorMessages: ['Issue Does Not Exist'] });
    if (!m[2]) return send(200, it);
    if (req.method === 'GET') return send(200, { transitions: TR });
    const body = JSON.parse(b), t = TR.find(x => x.id === body.transition.id);
    posts.push({ key: m[1], id: body.transition.id, fields: body.fields || null });
    // 실제 Jira Cloud처럼: 해결 값은 id로만 받는다. 이름으로 보내면 400(2026-12-08 MPEN-1543에서 겪은 그 문구)
    const sent = body.fields && body.fields.resolution, value = sent && RES.allowedValues.find(v => v.id === sent.id);
    if (t.fields && sent && !sent.id) return send(400, { errorMessages: [], errors: { resolution: 'Resolution(name)을(를) 문자열 형식으로 지정하세요' } });
    if (t.fields && !value) return send(400, { errors: { resolution: '해결 값을 골라 주세요' } });
    it.fields.status = t.to; it.fields.resolution = t.fields ? { ...value } : t.to.statusCategory.key === 'done' ? it.fields.resolution : null;
    send(204);
  }); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const run = async (...args) => {
  const r = await promisify(execFile)(process.execPath, [SCRIPT, ...args, `--url=${base}`, `--profile=${profile}`], { env: { ...process.env, JIRA_TOKEN: 'pat' }, timeout: 30000 }).catch(e => e);
  const lines = String(r.stdout || '').trim().split('\n');
  assert.equal(lines.length, 1, `JSON 한 줄이어야 해요: ${r.stdout}${r.stderr || ''}`);
  return JSON.parse(lines[0]);
};
const sync = (key, ...more) => run('sync', `--key=${key}`, ...more);

test('cards: 카드 상태와 지라 상태가 어긋난 내 티켓만 — 대기는 Open, 진행은 In Progress, 기다림(PR)은 Resolved, 완료는 Closed', async () => {
  card('MPEN-1 대기 카드', { id: 't1', title: 'MPEN-1 [Web] 대기인데 지라는 진행 중', status: 'todo' });                       issue('MPEN-1', '[Web] 대기인데 지라는 진행 중', 'prog');
  card('MPEN-2 진행 카드', { id: 't2', title: '"MPEN-2 [Web] 진행인데 지라는 미해결"', status: 'doing    # 주석' });              issue('MPEN-2', '[Web] 진행인데 지라는 미해결', 'open');
  card('MPEN-3 PR중', { id: 't3', title: 'MPEN-3 PR 올림', status: 'waiting', waiting_on: 'PR중' });                             issue('MPEN-3', 'PR 올림', 'prog');
  card('MPEN-4 배포 대기', { id: 't4', title: 'MPEN-4 배포 기다림', status: 'waiting', waiting_on: '"12/7 배포"' });               issue('MPEN-4', '배포 기다림', 'resolved');
  card('MPEN-5 완료', { id: 't5', title: 'MPEN-5 끝낸 일', status: 'done' });                                                      issue('MPEN-5', '끝낸 일', 'resolved', { resolution: { name: '완료' } });
  card('MPEN-6 맞는 카드', { id: 't6', title: 'MPEN-6 이미 맞음', status: 'doing' });                                              issue('MPEN-6', '이미 맞음', 'prog');
  card('MPEN-7 다시 열림', { id: 't7', title: 'MPEN-7 대기이고 지라는 다시 열림', status: 'todo' });                               issue('MPEN-7', '대기이고 지라는 다시 열림', 'reopen');
  card('MPEN-8 남의 티켓', { id: 't8', title: 'MPEN-8 남이 담당', status: 'done' });                                               issue('MPEN-8', '남이 담당', 'prog', { assignee: { accountId: 'other', displayName: '동료' } });
  card('MPEN-9 보관한 카드', { id: 't9', title: 'MPEN-9 보관함', status: 'done', archived: '"2026-12-01"' });                      issue('MPEN-9', '보관함', 'open');
  card('키 없는 카드', { id: 't10', title: '"[Web][장소상세] 후기 사진 날짜를 생성일 기준으로"', status: 'done', created: '"2026-12-01"' }); issue('MPEN-10', '[Web][장소상세] 후기 사진 날짜를 생성일 기준으로', 'open', { created: '2026-12-01T09:00:00.000+0900' });
  card('MPEN-404 없는 티켓', { id: 't11', title: 'MPEN-404 지라에 없는 키', status: 'doing' });
  card('티켓 없는 카드', { id: 't12', title: '회고 준비', status: 'doing' });
  fs.writeFileSync(path.join(board, '메모.md'), '---\ntype: fleeting\ntitle: MPEN-2 카드가 아닌 노트\nstatus: done\n---\n');
  const r = await run('cards');
  assert.deepEqual(r.items.map(i => [i.id, i.meta[0], i.meta[1], i.vars.card, i.vars.to]).sort(), [
    ['MPEN-1', '카드 대기', '지라 진행 중 → Open', 't1', 'Open'],
    ['MPEN-10', '카드 완료', '지라 미해결 → Closed', 't10', 'Closed'],
    ['MPEN-2', '카드 진행', '지라 미해결 → In Progress', 't2', 'In Progress'],
    ['MPEN-3', '카드 기다림 · PR중', '지라 진행 중 → Resolved', 't3', 'Resolved'],
    ['MPEN-5', '카드 완료', '지라 해결됨 → Closed', 't5', 'Closed'],
  ], '배포를 기다리는 카드(규칙 없음)·이미 맞는 것·남의 티켓·보관한 카드·지라에 없는 키·티켓 없는 카드는 뺀다');
  assert.equal(r.items.find(i => i.id === 'MPEN-3').version, 'waiting|PR중|3', '카드 상태나 지라 상태가 바뀌면 version이 달라져 멈춘 실행을 새로 시작할 수 있다');
  assert.equal(r.items[0].url, `${base}/browse/${r.items[0].id}`);
  assert.match(r.note, /카드 11장과 끝낸 할 일 줄에서 지라 티켓 9개를 봤어요/);
  assert.equal(posts.length, 0, '목록은 읽기만 한다');
  // 규칙을 설정에서 바꿀 수 있다: 줄이 없는 상태는 건드리지 않고, 괄호 없는 기다림은 모든 기다림
  const custom = await run('cards', '--map=기다림 -> Resolved\n완료 => In Dev');
  assert.deepEqual(custom.items.map(i => [i.id, i.vars.to]).sort(), [['MPEN-10', 'In Dev'], ['MPEN-3', 'Resolved'], ['MPEN-5', 'In Dev']], 'MPEN-4(배포 대기)는 이미 해결됨이라 빠진다');
  assert.match((await run('cards', '--map=끝 → Closed')).error, /카드 상태 규칙을 읽지 못했어요: "끝 → Closed"/);
});

test('sync: 카드를 다시 읽어 지라를 맞춘다 — 전환 이름이 없으면 상태 id로(Open은 Reopened), Resolved·Closed에는 해결 값', async () => {
  posts.length = 0;
  const open = await sync('MPEN-1', '--card=t1');
  assert.deepEqual([open.changed, open.from, open.status, open.summary], [true, '진행 중', '다시 열림', 'MPEN-1: 진행 중 → 다시 열림 (카드 대기)']);
  assert.deepEqual(open.verdict, { title: open.summary });
  assert.deepEqual(posts.pop(), { key: 'MPEN-1', id: '61', fields: null }, 'Open으로 가는 전환이 따로 없어 Reopened를 쓴다');
  assert.equal((await sync('MPEN-2')).status, '진행 중');
  assert.deepEqual(posts.pop(), { key: 'MPEN-2', id: '51', fields: null });
  // 기다림(PR중) → Resolved: 해결 값은 설정한 값(기본 해결됨)
  const pr = await sync('MPEN-3', '--card=t3');
  assert.deepEqual([pr.status, pr.resolution, pr.summary], ['해결됨', '해결됨', 'MPEN-3: 진행 중 → 해결됨 (카드 기다림 · PR중)']);
  assert.deepEqual(posts.pop(), { key: 'MPEN-3', id: '21', fields: { resolution: { id: '10104' } } });
  // 완료 → Closed: 티켓에 이미 있는 해결 값(완료)을 그대로 쓴다
  const done = await sync('MPEN-5', '--resolution=Declined');
  assert.deepEqual([done.status, done.resolution], ['종료', '완료']);
  assert.deepEqual(posts.pop(), { key: 'MPEN-5', id: '41', fields: { resolution: { id: '10000' } } });
  // 키 없는 카드는 티켓 제목이 같아서 이어진다. 해결 값이 없던 티켓은 설정 값
  const loose = await sync('MPEN-10', '--card=t10', '--resolution=완료');
  assert.deepEqual([loose.status, loose.resolution], ['종료', '완료']);
  // 설정한 해결 값을 고를 수 없으면 바꾸지 않고 고를 수 있는 값을 알린다
  issues['MPEN-3'].fields.status = ST.prog; issues['MPEN-3'].fields.resolution = null; posts.length = 0;
  assert.match((await sync('MPEN-3', '--resolution=Fixed')).error, /해결 값이 필요한데 "Fixed"은\(는\) 고를 수 없어요\. 고를 수 있는 값: Declined, 해결됨, 완료, Won't Do/);
  assert.equal(posts.length, 0);
  assert.equal(issues['MPEN-3'].fields.status, ST.prog);
});

test('sync: 바꾸지 않는 경우 — 이미 맞음, 규칙 없는 상태, 남의 티켓, 이어진 카드 없음, 못 가는 상태', async () => {
  posts.length = 0;
  const same = await sync('MPEN-6');
  assert.deepEqual([same.changed, same.summary], [false, 'MPEN-6: 이미 진행 중 상태예요(카드 진행)']);
  assert.equal((await sync('MPEN-7')).changed, false, '대기 카드는 다시 열림도 Open으로 본다');
  const none = await sync('MPEN-4');
  assert.deepEqual([none.changed, none.summary], [false, 'MPEN-4: 카드가 기다림 · 12/7 배포라서 맞출 지라 상태가 없어요']);
  const other = await sync('MPEN-8');
  assert.deepEqual([other.changed, other.verdict.tone], [false, 'bad']);
  assert.match(other.summary, /MPEN-8는 내 담당이 아니라서\(지금 담당: 동료\) 지라 상태를 바꾸지 않았어요/);
  issue('MPEN-20', '카드 없는 티켓', 'open');
  assert.match((await sync('MPEN-20')).summary, /MPEN-20와 이어진 단기 카드를 찾지 못했어요/);
  // 넘겨받은 카드 id가 그 티켓의 카드가 아니면 쓰지 않는다(다른 카드의 상태로 바꾸지 않게)
  assert.match((await sync('MPEN-20', '--card=t5')).summary, /이어진 단기 카드를 찾지 못했어요/);
  assert.match((await sync('MPEN-2', '--map=진행 → QA 중')).error, /MPEN-2를 "QA 중"\(으\)로 바꿀 수 없어요\. 지금 상태\(진행 중\)에서 갈 수 있는 것: 진행 중, 해결됨, 종료, 다시 열림, In Dev/);
  assert.match((await sync('mpen-2')).error, /티켓 키 형식이 맞지 않아요/);
  assert.equal(posts.length, 0, '위 경우에는 지라에 아무것도 쓰지 않는다');
  // 보관한 카드도 직접 맞추면 따라간다(카드를 끝내고 바로 보관한 경우)
  assert.equal((await sync('MPEN-9', '--card=t9')).status, '종료');
});

// 화면: 카드 상태가 바뀌면 on_card가 있는 목록을 새로 가져오고, 그 카드에 이어진 항목에 워크플로우를 시작한다
const source = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const hookCode = source.slice(source.indexOf('const PLC = {'), source.indexOf('function plItemRow('));
function board_(){
  const calls = [], toasts = [], timers = [];
  const tasks = [{ id: 't3', title: 'MPEN-3 PR 올림', status: '진행', waitOn: '' }, { id: 't6', title: 'MPEN-6', status: '진행', waitOn: '' }];
  const items = { fresh: [] };   // refresh가 돌려줄 목록
  const st = { here: { runner: '집맥', host: '집맥' }, plugins: { 'jira-autopilot': { feeds: [{ name: '나한테 할당된 티켓', starts: ['지라 자동 작업'] }, { name: '카드와 지라 상태', starts: ['상태 맞추기'], on_card: '상태 맞추기' }], state: { feeds: { '카드와 지라 상태': { items: [] } }, runs: [] } } } };
  const ctx = vm.createContext({ PROFILES: { 회사: { tasks } }, S: { profile: '회사' }, PL: { st, p: '회사', loading: false },
    plOK: () => true, plIsRunner: () => st.here.runner === st.here.host, plLoad: async () => {}, plStepNow: r => r.steps[r.steps.length - 1],
    plVerdictOf: r => { const s = [...r.steps].reverse().find(z => z.output && z.output.verdict); return s ? { v: s.output.verdict } : null; },
    toast: m => toasts.push(m), clearTimeout: id => { const t = timers.find(t => t.id === id); if (t) t.dead = true; },
    setTimeout: (fn, ms) => { const t = { id: timers.length + 1, fn, ms }; timers.push(t); if (ms < 5000) Promise.resolve().then(fn); return t.id; },   // 짧은 기다림은 바로, 10초 기다림은 테스트가 직접 넘긴다
    papi: async (url, body) => { calls.push([url, body.type, body.feed, body.item || '', body.workflow || '']);
      const s = st.plugins['jira-autopilot'].state;
      if (body.type === 'refresh') s.feeds[body.feed].items = items.fresh;
      if (body.type === 'start') s.runs.unshift({ feed: body.feed, workflow: body.workflow, status: 'done', item: { id: body.item }, steps: [{ status: 'done', output: { verdict: { title: `${body.item}: 진행 중 → 해결됨 (카드 기다림 · PR중)` } } }] });
      return { applied: true }; } });
  vm.runInContext(hookCode, ctx);
  const fire = async () => { for (const t of timers.filter(t => t.ms >= 5000 && !t.dead && !t.done)){ t.done = true; t.fn(); } for (let i = 0; i < 80; i++) await new Promise(r => setImmediate(r)); };
  return { ctx, tasks, calls, toasts, timers, items, st, fire, watch: () => ctx.plCardsWatch('회사') };
}

test('on_card: 화면을 처음 열 때는 기준만 잡고, 카드 상태가 바뀌어 저장되면 10초 뒤 목록을 새로 가져와 그 카드의 항목에 워크플로우를 시작한다', async () => {
  const b = board_();
  b.watch();
  assert.equal(b.timers.length, 0, '처음 읽은 상태는 바뀐 것이 아니다');
  Object.assign(b.tasks[0], { status: '기다림', waitOn: 'PR중' });
  b.tasks.push({ id: 'new', title: 'MPEN-99 새 카드', status: '대기', waitOn: '' });
  b.watch();
  assert.deepEqual(b.timers.map(t => t.ms), [10000], '바뀐 카드 하나만(새 카드는 바뀐 것이 아니다) 10초 뒤에');
  assert.equal(b.calls.length, 0, '기다리는 동안에는 아무것도 부르지 않는다');
  b.items.fresh = [{ id: 'MPEN-3', vars: { key: 'MPEN-3', card: 't3', to: 'Resolved' } }, { id: 'MPEN-6', vars: { key: 'MPEN-6', card: 't6' } }];
  await b.fire();
  assert.deepEqual(b.calls, [['/plugins/jira-autopilot/act', 'refresh', '카드와 지라 상태', '', ''], ['/plugins/jira-autopilot/act', 'start', '카드와 지라 상태', 'MPEN-3', '상태 맞추기']], 'on_card가 없는 목록은 건드리지 않고, 바뀐 카드(t3)의 항목만 시작한다');
  assert.deepEqual(b.toasts, ['MPEN-3: 진행 중 → 해결됨 (카드 기다림 · PR중)'], '끝나면 결과 한 줄을 알림으로');
});

test('on_card: 10초 안에 되돌리면 하지 않고, 기다리는 이유만 바뀌어도 하고, 맞출 항목이 없거나 다른 컴퓨터가 돌리면 시작하지 않는다', async () => {
  const b = board_();
  b.watch();
  b.tasks[0].status = '완료'; b.watch();
  b.tasks[0].status = '진행'; b.watch();   // 토스트의 [되돌리기]
  assert.equal(b.timers.filter(t => !t.dead).length, 1, '같은 카드는 마지막으로 바뀐 때부터 다시 센다');
  await b.fire();
  assert.equal(b.calls.length, 0, '처음 상태로 돌아왔으면 하지 않는다');
  // 기다림 그대로, 기다리는 이유만 PR중으로
  Object.assign(b.tasks[1], { status: '기다림', waitOn: '리뷰' }); b.watch(); await b.fire(); b.calls.length = 0;
  b.tasks[1].waitOn = 'PR중'; b.watch();
  b.items.fresh = [];   // 이미 맞아서 어긋난 목록에 없다
  await b.fire();
  assert.deepEqual(b.calls.map(c => c[1]), ['refresh'], '목록을 새로 가져왔는데 그 카드의 항목이 없으면 시작하지 않는다');
  // 진행·대기·완료에서는 기다리는 이유 글자가 남아 있어도 상태만 본다
  const sig = t => vm.runInContext(`plCardSig(${JSON.stringify(t)})`, b.ctx);   // const라 문맥의 속성이 아니다
  assert.equal(sig({ status: '진행', waitOn: 'PR중' }), sig({ status: '진행', waitOn: '' }));
  // 다른 컴퓨터가 플러그인을 돌리면 이 화면은 하지 않는다
  b.calls.length = 0; b.st.here.host = '휴대폰';
  b.tasks[0].status = '완료'; b.watch(); await b.fire();
  assert.equal(b.calls.length, 0);
});

test('on_card: 상위 카드의 할 일 줄을 체크해도 맞추고, 그 카드에 이어진 항목(줄마다 티켓)을 모두 시작한다', async () => {
  const b = board_();
  b.tasks[0].todos = [{ t: 'MPEN-31 하위 하나', d: false }, { t: 'MPEN-32 하위 둘', d: false }];
  b.watch();
  b.tasks[0].todos = [{ t: 'MPEN-31 하위 하나', d: true }, { t: 'MPEN-32 하위 둘', d: true }]; b.watch();
  assert.deepEqual(b.timers.map(t => t.ms), [10000], '줄 체크도 바뀐 것');
  b.items.fresh = [{ id: 'MPEN-31', vars: { key: 'MPEN-31', card: 't3', to: 'Closed' } }, { id: 'MPEN-32', vars: { key: 'MPEN-32', card: 't3', to: 'Closed' } }, { id: 'MPEN-6', vars: { key: 'MPEN-6', card: 't6' } }];
  await b.fire();
  assert.deepEqual(b.calls.filter(c => c[1] === 'start').map(c => c[3]), ['MPEN-31', 'MPEN-32']);
});

test('검사기: on_card는 start에 적은 워크플로우 이름이어야 한다 — 지라 자동 작업의 목록·워크플로·설정', async () => {
  const { createRequire } = await import('node:module');
  const P = createRequire(import.meta.url)('../web/js/pkm-plugin.js');
  const dir = new URL('../plugins/jira-autopilot/', import.meta.url).pathname;
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const files = walk(dir).map(f => ({ path: path.relative(dir, f), size: fs.statSync(f).size, text: fs.readFileSync(f, 'utf8') }));
  const r = P.validate(files);
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.deepEqual(r.workflows.map(w => w.name), ['지라 자동 작업', '카드에 추가', '상태 맞추기']);
  const feeds = P.parseFeeds(files.find(f => f.path.startsWith('feeds/')).text);
  assert.deepEqual(feeds.map(f => [f.name, f.start, f.start_mode || 'button', f.on_card || '']), [['나한테 할당된 티켓', '카드에 추가', 'auto', ''], ['카드와 지라 상태', '상태 맞추기', 'button', '상태 맞추기']],
    "상태 맞추기 목록은 자동 시작 목록이 아니다 — '새로 들어오면 자동 시작'과 따로 돌고, 지라가 먼저 바뀐 것을 카드 쪽으로 되돌리지 않는다");
  assert.deepEqual(r.manifest.settings.filter(s => ['card_status', 'resolution'].includes(s.key)).map(s => s.default), ['대기 → Open\n진행 → In Progress\n기다림(PR) → Resolved\n완료 → Closed', '해결됨']);
  assert.deepEqual(r.manifest.permissions.bundled, ['scripts/jira.mjs', 'scripts/project.mjs', 'scripts/brief.mjs', 'scripts/branch.mjs', 'scripts/check.mjs'], '스크립트 권한은 늘지 않는다');
  const feedFile = files.find(f => f.path.startsWith('feeds/'));
  const bad = P.validate(files.map(f => f === feedFile ? { ...f, text: f.text.replace('- on_card: 상태 맞추기', '- on_card: 없는 워크플로우') } : f));
  assert.match(bad.errors.join('\n'), /on_card는 start에 적은 워크플로우 이름 하나예요/);
});

test('assigned: 단기 카드가 있는 티켓(제목 키·할 일 줄)에는 starts: [] — [카드에 추가]도 자동 시작도 없다', async () => {
  card('ADD-1 있는 카드', { id: 'ta1', title: 'ADD-1 있는 카드', status: 'doing', created: '2026-11-20' });
  fs.writeFileSync(path.join(board, 'ADD-0 상위.md'), '---\ntype: project\nid: ta0\ntitle: ADD-0 상위\nstatus: doing\ncreated: "2026-11-20"\n---\n\n# 할 일\n- [x] ADD-2 하위 하나\n\n# 메모\n');
  issue('ADD-1', '있는 카드', 'prog'); issue('ADD-2', '하위 하나', 'prog'); issue('ADD-3', '카드 없는 새 티켓', 'open');
  const r = await run('assigned', '--jql=x');
  const of = k => r.items.find(i => i.id === k);
  assert.deepEqual(of('ADD-1').starts, []);
  assert.deepEqual(of('ADD-2').starts, []);
  assert.equal(of('ADD-3').starts, undefined);
  for (const k of ['ADD-1', 'ADD-2', 'ADD-3']) delete issues[k];
});

test('add: 카드에 넣을지 묻고 — 상위 카드가 있으면 할 일 줄로 먼저 권하고, 새 카드·안 넣기도 된다. 지라는 건드리지 않는다', async () => {
  const before = posts.length;
  fs.writeFileSync(path.join(board, 'ADD-10 상위 작업.md'), '---\ntype: project\nid: tp10\ntitle: ADD-10 상위 작업\nstatus: doing\ncreated: "2026-11-20"\n---\n\n# 할 일\n- [x] ADD-9 먼저 한 것\n- [ ] 다른 일\n\n# 메모\n- 메모\n');
  let r = await run('add', '--key=ADD-11', '--summary=하위 작업 하나', '--parent=ADD-10');
  assert.equal(r.ask.inline, true);
  assert.deepEqual(r.ask.choices.map(c => [c.value, !!c.recommended]), [['todo:tp10', true], ['card', false], ['no', false]]);
  r = await run('add', '--key=ADD-11', '--summary=하위 작업 하나', '--parent=ADD-10', '--answer=todo:tp10');
  assert.equal(r.card, 'tp10');
  assert.match(fs.readFileSync(path.join(board, 'ADD-10 상위 작업.md'), 'utf8'), /# 할 일\n- \[x\] ADD-9 먼저 한 것\n- \[ \] 다른 일\n- \[ \] ADD-11 하위 작업 하나\n\n# 메모/);
  r = await run('add', '--key=ADD-11', '--summary=하위 작업 하나', '--parent=ADD-10');
  assert.match(r.verdict.title, /이미 카드가 있어요: ADD-10 상위 작업/, '할 일 줄로 들어간 뒤에는 다시 묻지 않는다');

  r = await run('add', '--key=ADD-12', '--summary=혼자 하는 일');
  assert.deepEqual(r.ask.choices.map(c => [c.value, !!c.recommended]), [['card', true], ['no', false]]);
  issue('ADD-12', '혼자 하는 일', 'prog');
  r = await run('add', '--key=ADD-12', '--summary=혼자 하는 일', '--answer=card');
  const made = fs.readFileSync(path.join(board, 'ADD-12 혼자 하는 일.md'), 'utf8');
  assert.match(made, /^---\ntype: project\nid: t\w+\ntitle: ADD-12 혼자 하는 일\nstatus: doing\n/, '지라가 진행 중이면 카드도 진행 — 대기로 만들면 상태 맞추기가 지라를 Open으로 되돌리자고 한다');
  delete issues['ADD-12'];
  assert.match(made, new RegExp(`- 지라: \\[ADD-12\\]\\(${base}/browse/ADD-12\\)`));
  assert.match(made, new RegExp(`id: ${r.card}\\n`));

  r = await run('add', '--key=ADD-13', '--summary=안 넣을 일', '--answer=no');
  assert.equal(r.outcome.title, '안 넣음');
  assert.equal(fs.existsSync(path.join(board, 'ADD-13 안 넣을 일.md')), false);
  assert.equal(posts.length, before, '지라 상태는 바꾸지 않는다');
});

test('add: 되풀이되는 일 — 제목 [태그]가 든 최근 카드의 할 일 줄로 먼저 권하고(오래된 카드·보관한 카드는 빼고), 이미 끝난 티켓은 체크해서 넣는다', async () => {
  const today = new Date(), d = n => { const x = new Date(today - n * 86400000); return `"${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}"`; };
  card('이번 주 리포트정리 하기', { id: 'tw1', title: '이번 주 리포트정리 하기', status: 'done', created: d(1) });
  card('옛 리포트정리', { id: 'tw0', title: '옛 리포트정리', status: 'done', created: d(40) });
  card('보관한 리포트정리', { id: 'tw9', title: '보관한 리포트정리', status: 'done', created: d(1), archived: d(1) });
  issue('ADD-20', '[리포트정리] 3주차 PC 리포트', 'open', { created: new Date().toISOString() });
  let r = await run('add', '--key=ADD-20', '--summary=[리포트정리] 3주차 PC 리포트');
  assert.deepEqual(r.ask.choices.map(c => [c.value, !!c.recommended]), [['todo:tw1', true], ['card', false], ['no', false]]);
  issues['ADD-20'].fields.status = ST.closed;
  r = await run('add', '--key=ADD-20', '--summary=[리포트정리] 3주차 PC 리포트', '--answer=todo:tw1');
  assert.match(fs.readFileSync(path.join(board, '이번 주 리포트정리 하기.md'), 'utf8'), /# 할 일\n- \[x\] ADD-20 \[리포트정리\] 3주차 PC 리포트\n/);
  delete issues['ADD-20'];
});

test('cards·sync: 상위 카드의 할 일 줄을 체크하면 그 티켓을 완료 규칙(Closed)으로 — 체크 안 한 줄은 건드리지 않는다', async () => {
  fs.writeFileSync(path.join(board, 'LINE-1 상위.md'), '---\ntype: project\nid: tl1\ntitle: LINE-1 상위\nstatus: waiting\nwaiting_on: 배포\ncreated: "2026-11-20"\n---\n\n# 할 일\n- [x] LINE-2 끝낸 하위 (PR #1)\n- [ ] LINE-3 남은 하위\n- [x] 키 없는 줄\n\n# 메모\n');
  issue('LINE-1', '상위', 'prog'); issue('LINE-2', '끝낸 하위', 'prog'); issue('LINE-3', '남은 하위', 'prog');
  const list = await run('cards', '--jql=x');
  const mine = list.items.filter(i => i.id.startsWith('LINE-'));
  assert.deepEqual(mine.map(i => [i.id, i.vars.card, i.vars.to, i.meta[0]]), [['LINE-2', 'tl1', 'Closed', "카드 'LINE-1 상위' 할 일 ✓"]], '상위 카드는 기다림(배포)이라 맞출 것이 없고, 남은 줄은 그대로');
  let r = await sync('LINE-2', '--card=tl1');
  assert.equal(r.changed, true); assert.equal(issues['LINE-2'].fields.status, ST.closed);
  r = await sync('LINE-3', '--card=tl1');
  assert.equal(r.changed, false); assert.match(r.summary, /할 일 남음/);
  assert.equal(issues['LINE-3'].fields.status, ST.prog);
  for (const k of ['LINE-1', 'LINE-2', 'LINE-3']) delete issues[k];
});

test('on_card: 저장이 끝났을 때와 밖에서 바뀐 내용을 다시 읽었을 때 카드 변화를 본다', () => {
  assert.match(source, /setSave\('ok'\);\n\s+plCardsWatch\(n\);/, '저장이 끝난 뒤(파일이 디스크에 쓰인 뒤)');
  assert.match(source, /setTimeout\(scheduleSave, 0\);\n\s+plCardsWatch\(n\);/, '프로필을 읽어 들인 뒤(처음은 기준만, 다시 읽을 때는 밖에서 바뀐 것)');
});
