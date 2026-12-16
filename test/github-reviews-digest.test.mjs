// 코드 리뷰 플러그인 — 오늘 정리(digest): 하루 한 번 볼 리뷰 개수를 notify로. 가짜 GitHub 서버로 돌린다
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'github-reviews', 'scripts', 'reviews.mjs');
const old = new Date(Date.now() - 3 * 86400000).toISOString(), recent = new Date(Date.now() - 3600000).toISOString();

function fakeGitHub(){
  const calls = [];
  const issue = (n, title, at = old) => ({ id: n, number: n, title, html_url: `https://gh/o/r/pull/${n}`, repository_url: 'http://x/repos/o/r', created_at: at });
  const pr = (n, extra = {}) => ({ number: n, title: `PR ${n}`, html_url: `https://gh/o/r/pull/${n}`, created_at: old, updated_at: old, additions: 1, deletions: 1, user: { login: 'kim' }, head: { sha: `s${n}`, ref: `b${n}` }, requested_reviewers: [], requested_teams: [], draft: false, ...extra });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); calls.push(u.pathname);
    const json = d => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(d)); };
    if (u.pathname === '/user') return json({ login: 'me' });
    if (u.pathname === '/search/issues'){
      const q = u.searchParams.get('q');
      if (q.startsWith('is:pr is:open review-requested:me')) return json({ items: [issue(1, '오래된 리뷰 요청'), issue(2, '초안 PR', recent)] });
      if (q.startsWith('is:pr is:open author:me')) return json({ items: [issue(10, '내 PR')] });
      if (q.startsWith('is:pr is:open commenter:me')) return json({ items: [issue(20, '내가 코멘트한 PR', recent)] });
      return json({ items: [] });
    }
    const m = u.pathname.match(/^\/repos\/o\/r\/(pulls|issues)\/(\d+)(?:\/(\w+))?$/);
    if (m){
      const n = Number(m[2]);
      if (!m[3]) return json(n === 2 ? pr(2, { draft: true }) : n === 10 ? pr(10, { user: { login: 'me' } }) : pr(n));
      if (m[3] === 'reviews') return json(n === 10 ? [{ user: { login: 'lee' }, state: 'APPROVED', body: '', submitted_at: recent }] : []);
      if (m[3] === 'comments' && n === 20 && m[1] === 'pulls') return json([
        { id: 100, user: { login: 'me' }, body: '여기 널 체크가 빠졌어요', created_at: old, html_url: 'https://gh/c/100', path: 'a.js', line: 3, diff_hunk: '' },
        { id: 101, in_reply_to_id: 100, user: { login: 'kim' }, body: '이건 위에서 막고 있어서 괜찮지 않을까요?', created_at: recent, html_url: 'https://gh/c/101', path: 'a.js', line: 3, diff_hunk: '' }]);
      return json([]);
    }
    res.statusCode = 404; res.end('{}');
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, calls, api: `http://127.0.0.1:${server.address().port}` })));
}

const run = (api, profile, ...args) => new Promise(r => execFile(process.execPath, [SCRIPT, 'digest', `--api=${api}`, `--profile=${profile}`, ...args],
  { env: { ...process.env, GITHUB_TOKEN: 'test' } }, (err, out) => r(JSON.parse(out.trim().split('\n').pop()))));

test('digest — 시각이 지나면 개수를 알리고, 같은 날 다시 가져오면 GitHub를 읽지 않고 알리지 않는다', async () => {
  const { server, calls, api } = await fakeGitHub();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ghr-digest-'));
  try {
    const first = await run(api, profile, '--at=00:00');
    assert.equal(first.notify.title, '오늘 볼 리뷰 2개');   // 리뷰할 PR 1(초안 빼고) + 답할 대화 1
    assert.match(first.notify.text, /리뷰할 PR 1\(초안 1 빼고\)/);
    assert.match(first.notify.text, /답할 대화 1/);
    assert.match(first.notify.text, /내 PR 1\(머지 가능 1\)/);
    assert.match(first.notify.text, /제일 오래 기다린 것: PR 1 · 3일/);
    assert.ok(first.notify.text.length <= 200);
    assert.equal(first.items.length, 1);
    assert.deepEqual(first.items[0].tags, ['알림 보냄']);

    const n = calls.length;
    const again = await run(api, profile, '--at=00:00');
    assert.equal(again.notify, undefined);
    assert.equal(again.items[0].id, first.items[0].id);
    assert.deepEqual(calls.slice(n), ['/user']);
  } finally { server.close(); fs.rmSync(profile, { recursive: true, force: true }); }
});

test('digest — 정한 시각 전에는 보내지 않는다', async () => {
  const { server, api } = await fakeGitHub();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ghr-digest-'));
  try {
    const out = await run(api, profile, '--at=23:59');
    // 23:59 정각에 돌면 보낼 수 있으니 그때만 빼고 본다
    if (new Date().getHours() * 60 + new Date().getMinutes() < 23 * 60 + 59){
      assert.equal(out.notify, undefined);
      assert.deepEqual(out.items, []);
    }
  } finally { server.close(); fs.rmSync(profile, { recursive: true, force: true }); }
});

test('목록 세 개(requested·mine·replies)는 함수로 나눈 뒤에도 그대로 낸다', async () => {
  const { server, api } = await fakeGitHub();
  const go = c => new Promise(r => execFile(process.execPath, [SCRIPT, c, `--api=${api}`], { env: { ...process.env, GITHUB_TOKEN: 'test' } }, (e, out) => r(JSON.parse(out.trim()))));
  try {
    const [req, mine, rep] = await Promise.all(['requested', 'mine', 'replies'].map(go));
    assert.deepEqual(req.items.map(i => i.url), ['https://gh/o/r/pull/1', 'https://gh/o/r/pull/2']);
    assert.match(req.note, /^me · /);
    assert.deepEqual(mine.items[0].tags, ['승인 받음']);
    assert.equal(rep.items.length, 1);
    assert.deepEqual(rep.items[0].tags, ['내 코멘트에 답장']);
  } finally { server.close(); }
});
