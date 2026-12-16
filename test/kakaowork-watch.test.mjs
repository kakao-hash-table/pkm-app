import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../plugins/kakaowork-watch/scripts/watch.py', import.meta.url));
const fakeMcp = `#!/usr/bin/env python3
import json, sys
if sys.argv[1:] == ["daemon", "status", "--json", "--show-token"]:
    print(json.dumps(dict(running=True, endpoint="http://127.0.0.1:1234", token="test")))
    sys.exit()
assert sys.argv[1:] == ["serve"]
for line in sys.stdin:
    packet = json.loads(line)
    method = packet["method"]
    if method == "notifications/initialized":
        continue
    if method == "initialize":
        result = {"protocolVersion": "2025-03-26"}
    else:
        assert method == "tools/call"
        tool, args = packet["params"]["name"], packet["params"]["arguments"]
        if tool == "kakaowork_search_messages":
            assert args["query"] in ["FE", "hash.table"] and args["surround_limit"] == 1
            reply = dict(id="1000000000000000011", conversation_id="17", type="reply", text="답글", sent_time=20)
            normal = dict(id="1000000000000000012", conversation_id="17", type="normal", text="공지", sent_time=30)
            mention = dict(id="1000000000000000014", conversation_id="17", type="normal", text="[@hash.table \\\\(이준호\\\\)](USER_ID:8746156) \\\\[2027\\\\] 확인 부탁드려요\\\\~\\n[https://a.example/x](https://a.example/x) 그리고 **배경**은 여기\\n- 첫째 할 일은 화면 정리입니다", sent_time=35)
            alert = dict(id="1000000000000000013", conversation_id="5020990", type="normal", text="[사내 인증 알림]\\n▶ 계정 : hash.table", sent_time=40)
            stranger = dict(id="1000000000000000015", conversation_id="99", type="normal", text="참여 안 한 방의 FE 이야기", sent_time=50)
            hits = [reply, normal, stranger] if args["query"] == "FE" else [reply, alert, mention]
            payload = dict(items=[dict(item=m) for m in hits], surroundings=[
                dict(conversation_id=17, message_id=reply["id"], messages=[dict(reply, source_message_id="9")])
            ])
        elif tool == "kakaowork_list_channels":
            payload = dict(conversations=[dict(id="17", name="FE방"), dict(id="5020990", display_name="WatchCenter")], has_more=False)
        else:
            assert tool == "kakaowork_link"
            segments = [args[k] for k in ["channel_id", "thread_id", "message_id"] if k in args]
            payload = {"url": "https://kakaowork.com/archives/" + "/".join(segments)}
        result = {"content": [{"type": "text", "text": json.dumps(payload)}]}
    print(json.dumps({"jsonrpc": "2.0", "id": packet["id"], "result": result}), flush=True)
`;

async function setup(t){
  const dir = await mkdtemp(path.join(tmpdir(), 'pkm-watch-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'kw-mcp'), fakeMcp, { mode: 0o700 });
  const run = async (...args) => JSON.parse((await exec('python3', [script, ...args, `--data=${path.join(dir, 'data')}`], {
    env: { ...process.env, PATH: dir + path.delimiter + process.env.PATH },
    timeout: 10000,
  })).stdout);
  return { dir, run };
}

test('두 검색에 걸린 답글은 태그와 스레드 원문 링크를 보존하고, 인증 알림은 걸러진 것으로 간다', async t => {
  const { run } = await setup(t);
  const { items, note } = await run('list', '--show=보기');
  assert.deepEqual(items.map(it => [it.title, it.tags, it.url, it.group]), [
    ['@hash.table [2027] 확인 부탁드려요~ · a.example/x 그리고 배경은 여기', ['hash.table'], 'https://kakaowork.com/archives/17/1000000000000000014', '나를 부름'],
    ['공지', ['FE'], 'https://kakaowork.com/archives/17/1000000000000000012', '그 밖'],
    ['답글', ['hash.table', 'FE'], 'https://kakaowork.com/archives/17/9/1000000000000000011', '그 밖'],
  ]);
  assert.match(note, /4건 중 1건/);
  assert.deepEqual(items[0].detail, [{ kind: 'md', text: '**@hash.table** [2027] 확인 부탁드려요~\n[a.example/x](https://a.example/x) 그리고 **배경**은 여기\n- 첫째 할 일은 화면 정리입니다' }]);
  const hidden = await run('list', '--show=빼기');
  assert.deepEqual(hidden.items.map(it => [it.id, it.group]), [['5020990/1000000000000000013', '보안 알림']]);
});

test('도움 안 돼요는 규칙을 맨 위에 더해 비슷한 메시지를 거르고, 못 쓰는 정규식은 버린다', async t => {
  const { dir, run } = await setup(t);
  await run('list', '--show=보기');
  const bad = await run('learn', '--do=빼기', '--item=17/1000000000000000012', '--rule={"pattern":"(broken","name":"공지 빼기"}');
  assert.match(bad.outcome.text, /1건이 걸러진 것으로/);
  const rules = await readFile(path.join(dir, 'data', '규칙.md'), 'utf8');
  assert.ok(rules.indexOf('## 공지 빼기') < rules.indexOf('## 나를 부름'));
  assert.match(rules, /- 대화방: 17 \(FE방\)\n- 글: \^공지/);
  const { items } = await run('list', '--show=보기');
  assert.deepEqual(items.map(it => it.title), ['@hash.table [2027] 확인 부탁드려요~ · a.example/x 그리고 배경은 여기', '답글']);
  const again = await run('learn', '--do=빼기', '--item=17/1000000000000000012', '--rule={}');
  assert.match(again.outcome.title, /이미 있는 규칙/);
});

test('도움 돼요는 큰 분류가 아니라 그 종류만 알림 규칙으로 만들고, 다시 누르면 AI 없이 근거만 더한다', async t => {
  const { dir, run } = await setup(t);
  await run('list', '--show=보기');
  // 처음 규칙(나를 부름)은 알림이 아니라서 AI가 좁은 규칙을 만든다
  assert.equal((await run('brief', '--do=보기', '--item=17/1000000000000000014')).need_ai, true);
  const made = await run('learn', '--do=보기', '--item=17/1000000000000000014', '--rule={"name":"FE방 나를 부름","same_room":true,"pattern":"USER_ID:8746156","why":"내 차례"}');
  assert.equal(made.outcome.title, '규칙 추가: FE방 나를 부름');
  const rules = await readFile(path.join(dir, 'data', '규칙.md'), 'utf8');
  assert.match(rules, /## FE방 나를 부름\n- 하기: 보기\n- 분류: 나를 부름\n- 대화방: 17 \(FE방\)\n- 글: USER_ID:8746156\n- 알림: 켬\n/);
  assert.doesNotMatch(rules.slice(rules.indexOf('## 나를 부름')), /^- 알림: 켬/m);   // 큰 분류는 그대로 조용히
  assert.equal((await run('brief', '--do=보기', '--item=17/1000000000000000014')).need_ai, false);
  assert.equal((await run('learn', '--do=보기', '--item=17/1000000000000000014', '--rule=')).outcome.title, '맞아요: FE방 나를 부름');
  // 걸러진 메시지도 되살리며 그 종류만 알림
  const back = await run('learn', '--do=보기', '--item=5020990/1000000000000000013', '--rule={"name":"내 로그인","group":"보안","same_room":true,"pattern":"","why":"확인용"}');
  assert.match(back.outcome.text, /1건이 볼 것으로/);
  const { items } = await run('list', '--show=보기');
  assert.ok(items.some(it => it.id === '5020990/1000000000000000013' && it.group === '보안' && it.meta[0] === '🔔'));
  assert.ok(!items.find(it => it.id === '17/1000000000000000012').meta.includes('🔔'));
});

test('누른 것이 규칙보다 앞선다 — 도움 안 됨은 볼 것에서 빠지고, 도움 됨은 버튼 없이 남는다', async t => {
  const { dir, run } = await setup(t);
  await run('list', '--show=보기');
  // AI 제안과 상관없이(규칙이 이 메시지를 못 잡아도) 누른 메시지는 치운다
  await run('learn', '--do=빼기', '--item=17/1000000000000000011', '--rule={"same_sender":true}');
  await run('learn', '--do=보기', '--item=17/1000000000000000014', '--rule=');
  const shown = await run('list', '--show=보기');
  assert.ok(!shown.items.some(it => it.id === '17/1000000000000000011'));
  const liked = shown.items.find(it => it.id === '17/1000000000000000014');
  assert.deepEqual(liked.starts, ['확인 완료']);
  assert.ok(liked.meta.includes('✓ 도움 됨'));
  const hidden = await run('list', '--show=빼기');
  assert.ok(hidden.items.find(it => it.id === '17/1000000000000000011').meta.includes('내가 뺌'));
  // 걸러진 것에서 다시 도움 됨을 누르면 볼 것으로 돌아온다
  await run('learn', '--do=보기', '--item=17/1000000000000000011', '--rule={"pattern":"답글"}');
  assert.ok((await run('list', '--show=보기')).items.some(it => it.id === '17/1000000000000000011'));
  const presses = JSON.parse(await readFile(path.join(dir, 'data', '누름.json'), 'utf8'));
  assert.equal(presses['17/1000000000000000011'].do, '보기');
});

test('목록의 leave는 start에 있는 워크플로우만 받는다', async () => {
  const P = (await import('../web/js/pkm-plugin.js')).default;
  const files = text => [
    { path: 'plugin.md', size: 10, text: '---\npkm_plugin: 1\nid: t-leave\nname: t\nversion: 0.1.0\npermissions:\n  bundled: [scripts/a.py]\n---\n' },
    { path: 'scripts/a.py', size: 1, text: '' },
    { path: 'workflows/w.md', size: 10, text: '## 빼기\n- [a] a · script: scripts/a.py\n## 두기\n- [a] a · script: scripts/a.py\n' },
    { path: 'feeds/f.md', size: 10, text },
  ];
  const ok = P.validate(files('## 목록\n- run: scripts/a.py\n- start: 두기, 빼기\n- leave: 빼기\n'));
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.feeds[0].leave, ['빼기']);
  const bad = P.validate(files('## 목록\n- run: scripts/a.py\n- start: 두기\n- leave: 빼기\n'));
  assert.ok(bad.errors.some(e => /leave/.test(e)));
});

test('휴대폰 알림은 도움 됨으로 만든 규칙에 걸린 새 메시지만, 첫 실행은 조용히', async t => {
  const { dir, run } = await setup(t);
  assert.equal((await run('list', '--show=보기')).notify, undefined);   // 첫 실행: 지금 있는 것은 본 것으로
  await run('learn', '--do=보기', '--item=17/1000000000000000014', '--rule={"same_room":true,"pattern":"USER_ID:8746156"}');   // 도움 됨 → 그 종류만 알림
  // 본 기록을 지운 것처럼 꾸며 같은 메시지들을 '새것'으로 만든다(캐시는 그대로 써서 다시 부르지 않는다)
  await writeFile(path.join(dir, 'data', '.cache', '알림.json'), '[]');
  const out = await run('list', '--show=보기');
  assert.deepEqual(out.notify, { title: '나를 부름 · @hash.table [2027] 확인 부탁드려요~ · a.example/x 그리고 배경은 여기', text: '볼 것에 새로 왔어요' });
  assert.equal(out.items.find(it => it.id === '17/1000000000000000014').meta[0], '🔔');
  assert.ok(!out.items.find(it => it.id === '17/1000000000000000012').meta.includes('🔔'));   // '그 밖'은 알리지 않는다
  assert.equal((await run('list', '--show=보기')).notify, undefined);   // 한 번 알린 것은 다시 알리지 않는다
});

test('내가 들어가 있지 않은 방은 빼고, 확인 완료는 규칙 없이 그 메시지만 치운다', async t => {
  const { dir, run } = await setup(t);
  const first = await run('list', '--show=보기');
  assert.ok(!first.items.some(it => it.id.startsWith('99/')));
  assert.ok(!(await run('list', '--show=빼기')).items.some(it => it.id.startsWith('99/')));
  const before = await readFile(path.join(dir, 'data', '규칙.md'), 'utf8');
  assert.equal((await run('done', '--item=17/1000000000000000012')).outcome.title, '확인 완료');
  assert.equal(await readFile(path.join(dir, 'data', '규칙.md'), 'utf8'), before);
  assert.ok(!(await run('list', '--show=보기')).items.some(it => it.id === '17/1000000000000000012'));
  assert.ok(!(await run('list', '--show=빼기')).items.some(it => it.id === '17/1000000000000000012'));
});
