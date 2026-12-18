// 보안 공지 대응 플러그인(plugins/security-watch) — 아지트 공지 고르기, 작업 폴더 준비, report.json 정리, 검사기 통과
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-security-watch-')));
const HOME = path.join(tmp, 'home');
fs.mkdirSync(HOME);
const PLUGIN = new URL('../plugins/security-watch/', import.meta.url).pathname;
const SCRIPT = path.join(PLUGIN, 'scripts/notice.mjs');
const N = await import(SCRIPT);

let server, base, route = () => [404, {}];
before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const [status, body] = route({ path: u.pathname, query: Object.fromEntries(u.searchParams), auth: req.headers.authorization || '' });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function run(args, env = {}){
  return new Promise(ok => execFile(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, HOME, ...env }, timeout: 20000 }, (err, stdout) => {
    ok({ code: err ? err.code : 0, out: JSON.parse(String(stdout).trim().split('\n').pop()) });
  }));
}
const repo = name => { const d = path.join(tmp, 'code', name); fs.mkdirSync(d, { recursive: true }); execFileSync('git', ['init', '-q', d]); return d; };
const now = Math.floor(Date.now() / 1000);

test('제목 줄: 멘션·이스케이프·굵게를 걷고 규칙에 맞는 첫 줄', () => {
  const re = /보안\s*공지/;
  assert.equal(N.titleOf('[@group](https://kakao.agit.in/g/433912) \n# \\[보안공지\\] Brotli RCE 취약점(CVE-2026-111497) 대응 안내\n본문', re), '[보안공지] Brotli RCE 취약점(CVE-2026-111497) 대응 안내');
  assert.equal(N.titleOf('*\\[긴급 보안 공지\\]* Next.js RCE 취약점', re), '[긴급 보안 공지] Next.js RCE 취약점');
  assert.equal(N.titleOf('안녕하세요\nTopview 베타 오픈', re), null);
  assert.equal(N.slugOf(1, 'x CVE-2026-111497 y cve-2026-1'), 'cve-2026-111497');
  assert.equal(N.slugOf(475, '공지'), 'agit-475');
});

test('list: 규칙에 맞는 부모 글만, 기간 안, 수정 시각이 version', async () => {
  route = r => {
    assert.equal(r.auth, 'Bearer tok');
    assert.equal(r.query.is_parent, 'true');
    return [200, { wall_messages: [
      { id: 3, text: '# \\[보안공지\\] Brotli CVE-2026-111497', created_time: now - 86400, modified_time: now },
      { id: 2, text: '공지 아님', created_time: now - 100 },
      { id: 1, text: '[보안 공지] 옛 글', created_time: now - 86400 * 40 }
    ] }];
  };
  const { code, out } = await run(['list', `--api=${base}`, '--web=https://kakao.agit.in', '--groups=4', '--days=14'], { AGIT_TOKEN: 'tok' });
  assert.equal(code, 0, JSON.stringify(out));
  assert.deepEqual(out.items.map(i => [i.id, i.title, i.url, i.tags, i.version]), [['3', '[보안공지] Brotli CVE-2026-111497', 'https://kakao.agit.in/g/4/wall/3', ['CVE-2026-111497'], String(now)]]);
  assert.match(out.items[0].meta.join(' '), /수정/);
  const none = await run(['list', `--api=${base}`]);
  assert.match(none.out.error, /토큰이 없어요/);
});

test('fetch: 공지 폴더에 본문·프로젝트, 비면 개발 도구 프로젝트, 뺄 것은 빼기', async () => {
  repo('web'); repo('phocus'); fs.mkdirSync(path.join(tmp, 'code', 'not-git'));
  fs.mkdirSync(path.join(HOME, '.pkm-app'), { recursive: true });
  fs.writeFileSync(path.join(HOME, '.pkm-app', 'runner.json'), JSON.stringify({ profiles: { 회사: { plugins: { 'dev-tools': { settings: { projects: `${path.join(tmp, 'code')}/*` } } } } } }));
  route = r => r.path === '/wall_messages/9' ? [200, { wall_message: { id: 9, text: '# 보안공지 CVE-2026-1234\nNode 22.23.4 미만' } }] : [404, {}];
  const { code, out } = await run(['fetch', `--api=${base}`, '--id=9', '--title=보안공지 테스트', '--projects=', '--exclude=phocus', `--worktrees=${path.join(tmp, 'wt')}`], { AGIT_TOKEN: 'tok' });
  assert.equal(code, 0, JSON.stringify(out));
  assert.equal(out.dir, path.join(tmp, 'wt', 'cve-2026-1234'));
  assert.equal(out.branch, 'security/cve-2026-1234');
  assert.equal(out.names, 'web');
  assert.match(out._text, /22\.23\.4/);
  assert.match(fs.readFileSync(path.join(out.dir, 'notice.md'), 'utf8'), /Node 22\.23\.4 미만/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out.dir, 'projects.json'), 'utf8')).map(p => p.name), ['web']);
  fs.writeFileSync(path.join(out.dir, 'report.json'), '{}'); fs.writeFileSync(path.join(out.dir, 'risk.json'), '{}');   // 다시 시작하면 지난 결과를 지운다
  await run(['fetch', `--api=${base}`, '--id=9', '--title=보안공지 테스트', '--projects=', '--exclude=phocus', `--worktrees=${path.join(tmp, 'wt')}`], { AGIT_TOKEN: 'tok' });
  assert.equal(fs.existsSync(path.join(out.dir, 'report.json')) || fs.existsSync(path.join(out.dir, 'risk.json')), false);
});

test('report: 해당 없음 판정, 결과 파일 없으면 실패, 고친 레포를 먼저', async () => {
  const no = await run(['report', '--dir=/nowhere', '--relevant=false', '--reason=서버 OS 공지']);
  assert.equal(no.out.verdict.tone, 'ok');
  assert.equal(no.out.verdict.title, '대응 안 함 · FE 프로젝트와 관계없어요');
  const dir = path.join(tmp, 'wt', 'r');
  fs.mkdirSync(dir, { recursive: true });
  assert.match((await run(['report', `--dir=${dir}`, '--relevant=true'])).out.error, /결과 파일/);
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ summary: '3개 중 1개 고침', repos: [
    { name: 'map', status: 'ok', risk: 'none', problem: '빌드 단계만 node:24 메이저 태그' },
    { name: 'place-web', path: '/c/place-web', status: 'fixed', risk: 'server', problem: 'Dockerfile:1 node:24.14.1 (취약)', changes: [{ file: 'Dockerfile', line: 1, before: 'node:24.14.1-alpine', after: 'node:24.22.1-alpine' }], base: 'origin/master', branch: 'security/x', commit: 'a483b79', tests: 'jest 1052 통과', todo: '재배포' },
    { name: 'dmaps', status: 'skip', risk: 'none', problem: 'Node 없음' }
  ] }));
  const { out } = await run(['report', `--dir=${dir}`, '--relevant=true']);
  assert.equal(out.verdict.tone, 'bad');
  assert.match(out.verdict.title, /레포 1개에 수정 커밋/);
  assert.deepEqual(out.findings.map(f => [f.where, f.tag]), [['place-web · 서버', '고침'], ['map', '괜찮음'], ['dmaps', '해당 없음']]);
  assert.match(out.findings[0].text, /고친 곳: Dockerfile:1  전 node:24\.14\.1-alpine  후 node:24\.22\.1-alpine/);
  assert.match(out.findings[0].text, /할 일: 재배포/);
  assert.equal(out.findings[0].copy, 'git -C /c/place-web show security/x');
  assert.equal(out.summary, '고침 1 · 괜찮음 1 · 해당 없음 1');
});

test('gate: 필수는 바로 점검, 권장·선택은 위험도와 패치 안 하면 생길 일을 보이고 묻기', async () => {
  const dir = path.join(tmp, 'wt', 'g');
  fs.mkdirSync(dir, { recursive: true });
  const risk = (must, severity, extra = []) => ['gate', `--dir=${dir}`, '--relevant=true', '--reason=Next.js', `--severity=${severity}`, `--must=${must}`, '--impact=요청 하나로 SSR 서버가 멈춘다', '--why=공개 PoC 있음', '--deadline=2026-12-31', '--auto=필수', ...extra];
  const no = await run(['gate', `--dir=${dir}`, '--relevant=false', '--reason=서버 OS 공지', '--severity=낮음', '--must=선택', '--impact=', '--why=', '--deadline=', '--auto=필수']);
  assert.equal(no.out.go, false);
  assert.equal(no.out.verdict.title, '대응 안 함 · FE 프로젝트와 관계없어요');
  assert.match(no.out.findings[0].copy, /FE 프로젝트에 해당 사항이 없는 것으로 보여 공유드립니다\.\n- 서버 OS 공지/);
  const must = await run(risk('필수', '높음'));
  assert.equal(must.out.go, true);
  assert.equal(must.out.ask, undefined);
  assert.equal(must.out.verdict.title, '필수 · 위험 높음 · 2026-12-31까지');
  assert.match(must.out.verdict.text, /패치 안 하면: 요청 하나로 SSR 서버가 멈춘다\n근거: 공개 PoC 있음/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'risk.json'), 'utf8')).must, '필수');
  const soft = await run(risk('권장', '보통'));
  assert.equal(soft.out.go, false);
  assert.equal(soft.out.ask.inline, true);
  assert.deepEqual(soft.out.ask.choices.map(c => [c.value, c.recommended]), [['go', true], ['skip', false]]);
  assert.equal((await run(risk('권장', '보통', ['--answer=go']))).out.go, true);
  const skip = await run(risk('선택', '낮음', ['--answer=skip']));
  assert.equal(skip.out.go, false);
  assert.equal(skip.out.verdict.title, '대응 안 함 · 영향이 낮아요');
  assert.match(skip.out.verdict.text, /^선택 · 위험 낮음 · 2026-12-31까지\n패치 안 하면: /);
  assert.match(skip.out.findings[0].copy, /영향이 낮아 이번에는 대응하지 않으려고 합니다\.[^]*내용\n- 패치하지 않으면 요청 하나로 SSR 서버가 멈춘다\./);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'risk.json'), 'utf8')).declined, true);
  assert.equal(soft.out.ask.choices[1].label, '대응 안 함');
  assert.equal((await run([...risk('권장', '보통').slice(0, -1), '--auto=권장'])).out.go, true);
  assert.equal((await run([...risk('선택', '낮음').slice(0, -1), '--auto=모두'])).out.go, true);
  assert.equal((await run(risk('이상한값', '?'))).out.go, true);   // 모르면 필수로 보고 점검

  const skipped = await run(['report', `--dir=${dir}`, '--relevant=true', '--go=false']);
  assert.equal(skipped.out.verdict.title, '대응 안 함 · 직접 넘겼어요');   // 앞 gate가 남긴 위험도(필수·높음)를 그대로
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ summary: '1개 고침', repos: [{ name: 'a', status: 'fixed' }] }));
  const done = await run(['report', `--dir=${dir}`, '--relevant=true', '--go=true']);
  assert.equal(done.out.verdict.title, '필수 · 위험 높음 · 레포 1개에 수정 커밋을 만들었어요');   // 뒤 단계 판정에도 위험도가 남는다
  assert.equal(done.out.verdict.text, '기한 2026-12-31. 패치 안 하면: 요청 하나로 SSR 서버가 멈춘다\n1개 고침');
  const v = { tone: 'ok', title: '티켓과 PR 1개를 올렸어요', text: '' }, rk = { must: '권장', severity: '보통', impact: 'x' };
  assert.equal(N.withRisk(v, rk).title, '권장 · 위험 보통 · 티켓과 PR 1개를 올렸어요');
  assert.deepEqual(N.withRisk(N.withRisk(v, rk), rk), N.withRisk(v, rk));   // 두 번 붙이지 않는다
  assert.equal(N.withRisk(v, { ...rk, declined: true }), v);
  assert.equal(N.withRisk(v, null), v);
});

test('워크 공유 리포트: 공지, 패치 안 하면 생길 일, 패치할 레포를 서식 없는 글로', async () => {
  const risk = { relevant: true, severity: '높음', must: '필수', impact: '요청 하나로 SSR 서버가 멈춘다', why: '공개 PoC 있음', deadline: '2026-12-31' };
  const report = { repos: [
    { name: 'place-web', status: 'fixed', changes: [{ file: 'Dockerfile', before: 'node:24.14.1', after: 'node:24.22.1' }, { file: '.nvmrc', before: '24.14.1', after: '24.22.1' }] },
    { name: 'map', status: 'fixed', core: 'Node 24.22.1 → 24.22.3' },
    { name: 'dmaps', status: 'failed', problem: '빌드가 깨짐. 원인 확인 중' },
    { name: 'a', status: 'ok' }, { name: 'b', status: 'skip' }, { name: 'c', status: 'skip' } ] };
  const t = N.shareText({ title: '[보안공지] Node.js 취약점', url: 'https://agit/x', risk, report });
  // 사용자가 맵도메인_FE챕터 방에 써 온 보안공지 글 모양: 인사, 한 줄 결론, 공지 링크, 내용, 대상 레포
  assert.equal(t, ['안녕하세요. 🙇‍♂️', '', '보안공지에 해당하는 프로젝트가 있어 대응 PR 예정입니다. 운영 서버에 닿는 부분이 있어 우선 대응이 필요해 보입니다.', '',
    '공지', '- [\\[보안공지\\] Node.js 취약점](https://agit/x)', '',
    '내용', '- 패치하지 않으면 요청 하나로 SSR 서버가 멈춘다.', '- 조치 기한: 2026-12-31', '',
    '대상 레포 2개', '- `place-web`: Dockerfile node:24.14.1에서 node:24.22.1로 외 1곳', '- `map`: Node 24.22.1에서 24.22.3로', '',
    '확인이 더 필요한 레포 1개', '- `dmaps`: 빌드가 깨짐.'].join('\n'));
  assert.doesNotMatch(t, /[→—]/);
  const line = core => N.shareText({ title: 'x', risk, report: { repos: [{ name: 'r', status: 'fixed', core }] } }).split('\n').find(l => l.startsWith('- `r`: ')).replace('`r`', 'r');
  assert.equal(line('vitest 4.0.18 → 4.1.12 외 8개, happy-dom 1건 남음'), '- r: vitest 4.0.18에서 4.1.12로 외 8개, happy-dom 1건 남음');
  assert.equal(line('axios 1.16.0→1.22.0, form-data 2.5.7 외 60여 개'), '- r: axios 1.16.0에서 1.22.0로, form-data 2.5.7 외 60여 개');
  assert.equal(line('Node 20 → 22 (22.24.0)'), '- r: Node 20에서 22로 (22.24.0)');
  assert.equal(line('cross-spawn 7.1.1·koa 2.16.4 외 19개 override'), '- r: cross-spawn 7.1.1, koa 2.16.4 외 19개 override');
  assert.match(N.shareText({ title: 'OS 공지', risk: { relevant: false, reason: '서버 OS만 대상' } }), /FE 프로젝트에 해당 사항이 없는 것으로 보여 공유드립니다\.\n- 서버 OS만 대상\n\n공지\n- OS 공지$/);
  assert.match(N.shareText({ title: 'x', risk: { ...risk, must: '선택' } }), /영향을 확인하고 있어 먼저 공유드립니다/);
  assert.match(N.shareText({ title: 'x', risk: { ...risk, must: '권장' }, report: { repos: [{ name: 'a', status: 'fixed' }] } }), /대응 PR 예정입니다\. 긴급한 상황은 아니라서 다음 배포에 포함되어 나가면 될 것 같습니다\./);
  assert.match(N.shareText({ title: 'x', risk: { ...risk, must: '권장' }, report: { repos: [{ name: 'a', status: 'ok' }] } }), /FE 프로젝트 내 이슈가 없는 것으로 보입니다/);
  // 공지가 필수여도 우리 레포가 해당하지 않으면 '이슈 없음'. 점검 결과 한 줄을 붙이고, 취약점은 '패치하지 않으면' 없이 적는다
  const none = N.shareText({ title: 'x', risk, report: { summary: '12개 레포 모두 Node 22/24라 해당 없음', repos: [{ name: 'a', status: 'ok' }] } });
  assert.match(none, /FE 프로젝트 내 이슈가 없는 것으로 보입니다[^]*내용\n- 요청 하나로 SSR 서버가 멈춘다\.[^]*확인 결과\n- 12개 레포 모두 Node 22\/24라 해당 없음$/);
  const act = N.shareText({ title: 'x', risk, report: { summary: 's', action: '로컬 Node가 26.x라면 26.15.1 이상으로 업데이트하면 좋겠습니다.', repos: [{ name: 'a', status: 'ok' }] } });
  assert.match(act, /FE 레포 수정은 필요 없지만, 아래 조치가 필요해 보여 공유드립니다[^]*할 일\n- 로컬 Node가 26\.x라면 26\.15\.1 이상으로 업데이트하면 좋겠습니다\.$/);
  assert.doesNotMatch(act, /확인 결과/);
  const short = N.shareText({ title: 'x', risk, report: { action: '로컬 Node가 26.x라면 26.15.1 이상으로 업데이트를 권장드립니다.', action_short: '로컬 Node 버전 확인하면 좋아보여', repos: [] } });
  assert.match(short, /보안공지에 FE 레포 수정은 필요 없지만, 로컬 Node 버전 확인하면 좋아보여 공유드립니다\./);   // 사용자 최종본(2026-12-18): 결론 줄에 조치 이름
  const au = N.shareText({ title: 'x', risk: { ...risk, impact: '진단을 하지 않으면 공격자가 먼저 찾아 악용할 수 있어요', why: '필수로 매겼어요' }, report: { repos: [] } });
  assert.match(au, /\n- 진단을 하지 않으면 공격자가 먼저 찾아 악용할 수 있어요\./);   // 조건을 겹쳐 붙이지 않는다
  assert.doesNotMatch(au, /매겼어요/);   // 위험도 근거는 팀 글에 넣지 않는다   // 진단 요청 같은 필수 공지
  const s = N.summarize(report, risk, { title: 'T', url: '' });
  assert.deepEqual([s.findings[0].where, s.findings[0].copy.split('\n')[0]], ['워크 공유', '안녕하세요. 🙇‍♂️']);
  assert.equal(N.summarize(report, risk).findings[0].where, 'place-web');
});

test('뺄 프로젝트: 이미 점검한 결과에서도 숨기고, 결과 파일은 그대로', async () => {
  const dir = path.join(tmp, 'wt', 'ex');
  fs.mkdirSync(dir, { recursive: true });
  const report = { summary: 's', repos: [{ name: 'keep', status: 'fixed' }, { name: 'gone', status: 'fixed' }, { name: 'old', status: 'ok' }] };
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report));
  const { out } = await run(['report', `--dir=${dir}`, '--relevant=true', '--go=true', '--title=T', `--exclude=gone\n~/code/old`]);
  assert.deepEqual(out.findings.map(f => f.where), ['워크 공유', 'keep']);
  assert.match(out.verdict.title, /레포 1개에 수정 커밋/);
  assert.match(out.findings[0].copy, /대상 레포 1개\n- `keep`/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).repos.length, 3);
  assert.match((await run(['report', `--dir=${dir}`, '--relevant=true', '--go=', '--title=T'])).out.verdict.title, /레포 2개에 수정 커밋/);   // 위험 단계가 없던 옛 실행
  assert.equal(N.withoutExcluded(report, ''), report);
});

test('검사기가 보안 공지 대응 플러그인을 받는다', () => {
  const P = createRequire(import.meta.url)('../web/js/pkm-plugin.js');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const r = P.validate(walk(PLUGIN).map(f => ({ path: path.relative(PLUGIN, f), size: fs.statSync(f).size, text: fs.readFileSync(f, 'utf8') })));
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.equal(r.manifest.id, 'security-watch');
  assert.deepEqual(r.manifest.permissions.secrets, ['AGIT_TOKEN', 'JIRA_TOKEN', 'GITHUB_TOKEN']);
  assert.deepEqual(r.feeds.map(f => [f.name, f.starts, f.start_mode, f.notify]), [['보안 공지', ['보안 공지 대응'], 'auto', true]]);
  assert.deepEqual(r.workflows.map(w => [w.name, w.steps.map(x => x.kind)]), [['보안 공지 대응', ['script', 'ai', 'script', 'agent', 'script', 'script']]]);
  const agent = r.workflows[0].steps[3];
  assert.equal(agent.when, '{위험.go}');
  assert.equal(agent.cwd, '{공지.dir}');
});
