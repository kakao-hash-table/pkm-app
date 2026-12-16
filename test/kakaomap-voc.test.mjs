// 카카오맵 CS 수집기(plugins/kakaomap-voc) — 임시 프로필에서 가짜 디시·네이버 검색 화면 서버로 모으기 → AI 분류(사람이 쓴 결과) → 의견 묶음 → 원문 보기 → 숨기기 → 정리 → 리포트 노트.
// 키워드 거르기(장소 공유 문구 빼기), 같은 글 두 번 안 모으기, 상관없는 글 본문 지우기, 리포트의 접는 칸(원문·링크)을 본다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as plugins from '../server/plugins.js';
import * as E from '../plugins/kakaomap-voc/scripts/engine.mjs';

const exec = promisify(execFile);
const PLUGIN = new URL('../plugins/kakaomap-voc/', import.meta.url).pathname;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-kmvoc-'));
const profile = path.join(tmp, '회사');
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, '_설정.md'), '---\ntype: settings\nformat: 1\nfolders:\n  context: "01_지식/맥락노트"\n---\n');

const DC = `<ul class="sch_result_list">
<li><a href="https://gall.dcinside.com/mgallery/board/view/?id=a&amp;no=1" target="_blank" class="tit_txt"><b>카카오</b><b>맵</b> 버스 도착 시간 왜 이럼</a>
<p class="link_dsc_txt">도착 2분이라더니 10분 기다림 원문표시-디시1</p><p class="link_dsc_txt dsc_sub"><a href="x" class="sub_txt">버스 갤러리</a><span class="date_time">2026.12.13 22:22</span></p></li>
<li><a href="https://gall.dcinside.com/mgallery/board/view/?id=b&amp;no=2" class="tit_txt">천안 해장 추천</a>
<p class="link_dsc_txt">[<b>카카오</b><b>맵</b>] 멸치국수 https://kko.to/abc <b>카카오</b><b>맵</b> 좋은 곳을 함께 찾아가는 지도, <b>카카오</b><b>맵</b></p><p class="link_dsc_txt dsc_sub"><span class="date_time">2026.12.13 20:19</span></p></li>
<li><a href="https://gall.dcinside.com/mgallery/board/view/?id=c&amp;no=3" class="tit_txt">포이 맵 오버레이</a>
<p class="link_dsc_txt">현재 <b>맵</b> 진행 시간</p><p class="link_dsc_txt dsc_sub"><span class="date_time">2026.12.13 19:36</span></p></li>
<li><a href="https://gall.dcinside.com/mgallery/board/view/?id=d&amp;no=4" class="tit_txt">카카오맵 옛날 글</a>
<p class="link_dsc_txt">카카오맵 오래된 글</p><p class="link_dsc_txt dsc_sub"><span class="date_time">2026.11.01 10:00</span></p></li>
</ul>`;
const NS_TEST = {
  kin: `<div><a href="https://kin.naver.com/qna/detail.naver?answerNo=1&amp;dirId=1070402&amp;docId=495074040&amp;kinsrch_src=pc_tab_kin"><span><mark>카카오맵</mark> 정류장 안 뜨는거</span><span>새 창 열림</span></a>
<a href="https://kin.naver.com/qna/detail.naver?answerNo=1&amp;dirId=1070402&amp;docId=495074040&amp;kinsrch_src=pc_tab_kin">쓰다가 갑자기 오류가 나더니 카카오맵에 버스정류장이 안 나타나요</a>
<a href="https://kin.naver.com/search/profileLink?docId=495074040">답변왕</a><span>수호신</span><span>2일 전</span></div>`,
  blog: `<div><a href="https://blog.naver.com/me">내 블로그</a><span>3시간 전</span>
<a href="https://blog.naver.com/me/224500000001"><span>역삼동 원룸 월세</span><span>새 창 열림</span></a><a href="https://blog.naver.com/me/224500000001"><mark>카카오맵</mark> 기준 도보 7분이에요</a>
<a href="https://blog.naver.com/you">너 블로그</a><span>2026.12.13.</span>
<a href="https://m.blog.naver.com/you/224500000002">카카오맵 대중교통 길찾기 환승이 이상해요</a><a href="https://blog.naver.com/you/224500000002">카카오맵 대중교통 길찾기가 갈아타는 곳을 이상하게 알려 줘요</a><a href="https://blog.naver.com/you/224500000002">12</a></div>`,
  cafe: '<div>결과 없음 <a href="https://cafe.naver.com/x">카페</a></div>' };
const NSEARCH = {
  kin: `<a href="https://kin.naver.com/qna/detail.naver?dirId=1060801&amp;docId=1001">카카오맵 즐겨찾기 폴더 공유</a><a href="https://kin.naver.com/qna/detail.naver?dirId=1060801&amp;docId=1001">친구랑 맛집 폴더 공유하고 싶은데 카카오맵은 안 되나요 원문표시-지식</a><span>1일 전</span>`,
  cafe: `<span>3시간 전</span><a href="https://cafe.naver.com/iphone/9">카카오지도 GPS 튐</a><a href="https://cafe.naver.com/iphone/9">카카오지도 켜면 내 위치가 자꾸 튀어요 원문표시-카페</a>
<span>2시간 전</span><a href="https://cafe.naver.com/room/7">역삼 원룸</a><a href="https://cafe.naver.com/room/7">카카오맵 기준 도보 5분 거리예요</a>`,
  blog: `<span>5시간 전</span><a href="https://blog.naver.com/a/2001">카카오맵 신기능 리뷰</a><a href="https://blog.naver.com/a/2001">카카오맵 새 기능을 소개해요 원문표시-신기능</a>
<span>6시간 전</span><a href="https://blog.naver.com/b/2002">로드뷰 업데이트 좀</a><a href="https://blog.naver.com/b/2002">카카오맵 로드뷰가 너무 오래됐어요 업데이트 좀 해주세요 원문표시-블로그</a>` };
const seen = [];
const web = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), send = (b, t = 'application/json') => { res.writeHead(200, { 'content-type': t }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); };
  seen.push(u.pathname);
  if (u.pathname === '/robots.txt'){ res.writeHead(404); return res.end(); }
  if (u.pathname.startsWith('/post/p/1/sort/latest/q/')) return send(DC, 'text/html');
  if (u.pathname === '/search.naver') return send(NSEARCH[(u.searchParams.get('ssc') || '').split('.')[1]] || '', 'text/html');
  res.writeHead(404); res.end();
});
let base;
const NOW = '2026-12-14T01:00:00.000Z';
const run = async (cmd, a = {}, env = {}) => JSON.parse((await exec(process.execPath, [path.join(PLUGIN, 'scripts/voc.mjs'), cmd, `--profile=${profile}`, `--now=${NOW}`, ...Object.entries(a).map(([k, v]) => `--${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)],
  { encoding: 'utf8', env: { ...process.env, KV_GAP_MS: '0', KV_DC_BASE: base, KV_NSEARCH_BASE: base, KV_CHROME: 'off', ...env } })).stdout);
const db = () => JSON.parse(fs.readFileSync(path.join(profile, '_플러그인/.data/kakaomap-voc/db.json'), 'utf8'));
const SET = { keywords: '카카오맵\n카카오지도', exclude: '채용', days: '3', limit: '60', dc: 'true', body: 'false', web: 'naver_blog, naver_cafe, naver_kin' };
before(() => new Promise(r => web.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${web.address().port}`; r(); })));
after(() => { web.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('규격 검사를 통과하고, 워크플로우의 자리는 모두 앞 단계·항목·설정으로 채워진다', async () => {
  const r = await plugins.inspect({ local: PLUGIN });
  assert.equal(r.ok, true, (r.errors || []).join('\n'));
  assert.deepEqual(r.feeds.map(f => f.name), ['의견 묶음', '수집', '붙여 넣기', '묶음 다시 정리', '숨긴 묶음', '형식 바뀜 다시 정리']);
});

test('엔진 — 디시 검색 읽기, 같은 글 주소, 장소 공유 문구 빼기, 본문 꺼내기, 날짜', () => {
  const hits = E.parseDcSearch(DC);
  assert.equal(hits.length, 4);
  assert.equal(hits[0].title, '카카오맵 버스 도착 시간 왜 이럼');
  assert.equal(hits[0].at, '2026-12-13T13:22:00.000Z');
  assert.equal(E.canon('https://gall.dcinside.com/mgallery/board/view/?id=a&no=1'), E.canon('https://m.dcinside.com/board/a/1'));
  assert.equal(E.canon('https://blog.naver.com/PostView.naver?blogId=me&logNo=12'), E.canon('https://m.blog.naver.com/me/12?utm_source=x'));
  assert.equal(E.mentions(`${hits[0].title}\n${hits[0].text}`, ['카카오맵']), true);
  assert.equal(E.mentions(`${hits[1].title}\n${hits[1].text}`, ['카카오맵']), false, '장소 공유만 있는 글은 뺀다');
  assert.equal(E.mentions(`${hits[2].title}\n${hits[2].text}`, ['카카오맵']), false);
  assert.equal(E.mentions('카카오맵 채용 공고', ['카카오맵'], ['채용']), false);
  assert.equal(E.text(E.inner('<div class="a"><div class="write_div x">첫 줄<br>둘째 <div>안쪽</div> 끝</div><div>밖</div></div>', 'write_div')), '첫 줄\n둘째\n안쪽\n끝');
  assert.equal(E.kst('20261213'), '2026-12-12T15:00:00.000Z');
  assert.equal(E.siteOf('https://www.threads.com/@a/post/1'), '스레드');
  const a = E.normalizeAnalysis({ posts: [{ post: 0, relevant: true, area: '대중교통', type: '이상한', sentiment: 9, gist: 'g' }, { post: 1, area: '버스' }] }, ['대중교통', '기타 기능']);
  assert.deepEqual([a.posts[0].type, a.posts[0].sentiment, a.posts[1].area], ['불만', 2, '기타 기능']);
});

let busId;
test('모으기 → 분류 저장 → 의견 묶음, 같은 글은 다시 모으지 않는다', async () => {
  const c = await run('collect', SET);
  assert.equal(c.has, true, JSON.stringify(c));
  // 디시 1(버스) · 지식iN(즐겨찾기) · 네이버 카페(GPS) · 블로그 2(신기능·로드뷰). 장소 공유·'맵'만 든 글·옛 글·길 안내 언급은 빠진다
  assert.equal(c.count, 5, c._posts);
  assert.match(c._posts, /원문표시-디시1/); assert.doesNotMatch(c._posts, /멸치국수|오버레이|오래된|도보 5분/);
  assert.ok(seen.includes('/search.naver'));
  const order = c._posts.split('\n\n').map(x => x.match(/원문표시-(\S+)/)?.[1] || x.match(/\] \(([^)]+)\) (.+)/)?.[2]);
  const at = name => order.findIndex(x => x && x.includes(name));
  const P = (name, o) => ({ post: at(name), relevant: true, why: '', area: '기타 기능', type: '불만', sentiment: -1, gist: '', cluster: '', new_title: '', ...o });
  const analysis = { posts: [
    P('디시1', { area: '대중교통', type: '버그', gist: '버스 도착 예정 시간이 실제와 다름', new_title: '버스 도착 시간이 실제와 다름' }),
    P('지식', { area: '즐겨찾기·내 장소', type: '요청', gist: '즐겨찾기 폴더를 친구와 공유하고 싶음', new_title: '즐겨찾기 폴더 공유 요청' }),
    P('카페', { area: '위치·GPS', type: '버그', gist: '내 위치가 튐', new_title: '내 위치 튐' }),
    P('블로그', { area: '지도 화면·로드뷰', type: '요청', gist: '로드뷰를 최신으로', new_title: '로드뷰 최신화 요청' }),
    P('신기능', { relevant: false, why: '영상 소개만 있음' })], note: '' };
  assert.ok(analysis.posts.every(p => p.post >= 0), JSON.stringify(order));
  const s = await run('classify-save', { batch: c.batch, analysis, surge: '5' });
  assert.equal(s.verdict.title, '의견 4개를 묶음 4개에 넣었어요', JSON.stringify(s));
  assert.equal(s.notify, undefined, '알림을 켜지 않으면(붙여 넣기 등) 몰림이 아닐 때 알리지 않는다');
  assert.equal(s.findings.filter(f => f.fold).length, 1);
  const again = await run('classify-save', { batch: c.batch, analysis, surge: '5' });
  assert.match(again.summary, /이미 넣었어요/);
  const d = db(), dropped = Object.values(d.posts).find(p => p.relevant === false);
  assert.equal(dropped.text, '', '상관없는 글은 본문을 지운다');
  const c2 = await run('collect', SET);
  assert.equal(c2.has, false); assert.equal(c2.verdict.title, '새 카카오맵 이야기가 없어요');

  const list = await run('clusters-list', { 'days-shown': '30' });
  assert.equal(list.items.length, 4);
  const bus = list.items.find(i => /버스 도착/.test(i.title));
  busId = bus.vars.cid;
  assert.equal(bus.group, '대중교통');
  assert.equal(bus.detail.length, 1); assert.equal(bus.detail[0].kind, 'md');
  assert.match(bus.detail[0].text, /^- .+ — 디시인사이드 · 버스 갤러리 · 12\.13 \[원문 ↗\]\(https:\/\/gall\.dcinside\.com\/mgallery\/board\/view\/\?id=a&no=1\)$/m);
  assert.ok(!fs.existsSync(path.join(profile, '01_지식/맥락노트/카카오맵 CS 의견 모음.md')), '노트는 따로 만들지 않는다');
});

test('원문 보기는 원문을 접어 두고 링크를 붙인다 · 다음 분류는 있는 묶음에 합친다 · 몰리면 알린다', async () => {
  const p = await run('posts', { cid: busId });
  const f = p.findings.find(x => x.long);
  assert.match(f.long, /원문표시-디시1/); assert.equal(f.long_label, '원문 보기'); assert.match(f.url, /dcinside/);
  assert.equal(p.findings[0].rich, true);
  const text = Array.from({ length: 5 }, (_, i) => `https://www.teamblind.com/kr/post/${i} 카카오맵 버스 도착 또 틀림 ${i}`);
  let last;
  for (const t of text){
    const c = await run('paste-prep', { text: t });
    assert.equal(c.has, true);
    last = await run('classify-save', { batch: c.batch, surge: '3', analysis: { posts: [{ post: 0, relevant: true, why: '', area: '대중교통', type: '버그', sentiment: -2, gist: '버스 도착 틀림', cluster: busId, new_title: '' }], note: '' } });
  }
  assert.equal(db().clusters[busId].posts.length, 6);
  assert.equal(last.notify, undefined, '한 번에 하나씩 들어오면 몰림이 아니다');
  await run('paste-prep', { text: '카카오맵 버스 도착 정보가 또 틀려요 https://www.clien.net/service/board/park/77' });
  const c = await run('paste-prep', { text: '카카오맵 버스 도착 오늘도 틀림 https://www.clien.net/service/board/park/78' });
  assert.equal(c.count, 2, '분류를 기다리던 글도 함께 넘긴다');
  const B = { relevant: true, why: '', area: '대중교통', type: '버그', sentiment: -2, gist: 'x', cluster: busId, new_title: '' };
  const many = await run('classify-save', { batch: c.batch, surge: '2', analysis: { posts: [{ ...B, post: 0 }, { ...B, post: 1 }], note: '' } });
  assert.equal(many.notify.title, '의견이 몰려요');
  const c3 = await run('paste-prep', { text: '카카오맵 버스 도착이 또 안 맞아요 https://www.clien.net/service/board/park/79' });
  const one = await run('classify-save', { batch: c3.batch, surge: '5', alert: 'true', analysis: { posts: [{ ...B, post: 0 }], note: '' } });
  assert.equal(one.notify.title, '새 의견 1개', '새 의견 알림을 켜면 하나만 들어와도 알린다');
  assert.match(one.notify.text, /^🐞버스 도착 시간이 실제와 다름 \+1$/);
  const c4 = await run('paste-prep', { text: '카카오맵 버스 도착 또또 틀림 https://www.clien.net/service/board/park/80' });
  const off = await run('classify-save', { batch: c4.batch, surge: '5', alert: 'false', analysis: { posts: [{ relevant: false, why: '광고', post: 0 }], note: '' } });
  assert.equal(off.notify, undefined, '의견이 없으면 알리지 않는다');
});

test('숨기기·정리 · 목록의 원문 링크는 묶음을 합쳐도 따라온다', async () => {
  const list = await run('clusters-list', {});
  const gps = list.items.find(i => /위치/.test(i.title)).vars.cid, road = list.items.find(i => /로드뷰/.test(i.title)).vars.cid;
  assert.equal((await run('hide', { cid: gps })).ask.inline, true);
  await run('hide', { cid: gps, answer: 'yes' });
  assert.equal((await run('clusters-list', {})).items.length, 3);
  assert.equal((await run('hidden-list', {})).items[0].vars.cid, gps);
  await run('hide', { cid: gps, answer: 'show' });
  assert.equal((await run('clusters-list', {})).items.length, 4);

  const t = await run('tidy-prep', {});
  assert.equal(t.has, true);
  const r = await run('tidy-save', { plan: { merges: [{ into: busId, from: [road, 'nope'] }], renames: [{ id: busId, title: '버스 도착 예정 시간 오차', area: '', type: '' }], note: '' } });
  assert.match(r.verdict.title, /묶음 1개를 합치고 1개 이름/);
  assert.equal((await run('clusters-list', {})).items.length, 3);
  // 합쳐진 옛 id로 온 분류도 남긴 묶음으로 간다
  const c = await run('paste-prep', { text: '카카오맵 로드뷰가 2019년 거예요 https://www.clien.net/service/board/park/88' });
  await run('classify-save', { batch: c.batch, analysis: { posts: [{ post: 0, relevant: true, why: '', area: '지도 화면·로드뷰', type: '요청', sentiment: 0, gist: '로드뷰 오래됨', cluster: road, new_title: '' }], note: '' } });
  assert.ok(db().clusters[busId].posts.length >= 9);

  const bus = (await run('clusters-list', {})).items.find(i => i.vars.cid === busId);
  assert.match(bus.detail[0].text, /\[원문 ↗\]\(https:\/\/www\.clien\.net\/service\/board\/park\/88\)/);
  assert.doesNotMatch(bus.detail[0].text, /신기능 리뷰/, '뺀 글은 목록에 없다');
  const feeds = fs.readFileSync(path.join(PLUGIN, 'feeds/카카오맵 CS.md'), 'utf8') + fs.readFileSync(path.join(PLUGIN, 'workflows/카카오맵 CS.md'), 'utf8');
  assert.doesNotMatch(feeds, /report|리포트/);
});


test('목록 원문 링크 — 서식 글자는 바꾸고, 주소의 괄호는 막고, 15개 넘으면 나머지를 알린다', async () => {
  const E = await import(path.join(PLUGIN, 'scripts/engine.mjs'));
  const posts = Array.from({ length: 17 }, (_, i) => ({ site: '클리앙', board: '', at: '2026-12-13T03:00:00Z', seen: '', gist: i ? `요지 ${i}` : '[버그] **길찾기** `오류`', url: i === 1 ? 'https://a.com/x_(1) y' : i === 2 ? 'javascript:alert(1)' : `https://a.com/${i}` }));
  const t = E.linksMarkdown({ posts, n: 17 });
  const L = t.split('\n');
  assert.equal(L[0], "- ［버그］ ＊＊길찾기＊＊ '오류' — 클리앙 · 12.13 [원문 ↗](https://a.com/0)");
  assert.match(L[1], /\[원문 ↗\]\(https:\/\/a\.com\/x_%281%29%20y\)$/);
  assert.doesNotMatch(L[2], /원문 ↗|javascript/);
  assert.equal(L.filter(l => l.startsWith('- ')).length, 15);
  assert.match(t, /최근 15개만 — 모두 17개는 \[원문 보기\]에서$/);
});


test('네이버 검색 화면 — 키 없이 블로그·카페·지식iN 결과를 글 주소로 묶고, 길 안내에만 쓴 글은 뺀다', async () => {
  const kin = E.parseNaverSearch(NS_TEST.kin, 'kin', '2026-12-16T00:00:00Z');
  assert.equal(kin.length, 1, '답변자 링크는 글이 아니다');
  assert.equal(kin[0].url, 'https://kin.naver.com/qna/detail.naver?d1id=1&dirId=1070402&docId=495074040');
  assert.equal(kin[0].title, '카카오맵 정류장 안 뜨는거'); assert.match(kin[0].text, /버스정류장이 안 나타나요/);
  assert.equal(kin[0].at.slice(0, 10), '2026-12-14', '지식iN 날짜는 답변 뒤에 있다');
  assert.equal(kin[0].via, '네이버 지식iN 검색');
  const blog = E.parseNaverSearch(NS_TEST.blog, 'blog', '2026-12-16T00:00:00Z');
  assert.deepEqual(blog.map(b => b.url), ['https://blog.naver.com/me/224500000001', 'https://blog.naver.com/you/224500000002'], 'm. 주소도 같은 글로, 블로그 홈은 빼고');
  assert.equal(blog[0].at, '2026-12-15T21:00:00.000Z'); assert.equal(blog[1].at.slice(0, 10), '2026-12-12');
  assert.equal(blog[1].text, '카카오맵 대중교통 길찾기가 갈아타는 곳을 이상하게 알려 줘요', '숫자만 있는 링크(댓글 수)는 뺀다');
  const kw = ['카카오맵', '카카오 지도'];
  assert.equal(E.passing(`${blog[0].title}\n${blog[0].text}`, kw), true);
  assert.equal(E.passing(`${blog[1].title}\n${blog[1].text}`, kw), false);
  assert.equal(E.passing("티맵이나 카카오맵에서 '상리한우'를 검색하세요", kw), true);
  assert.equal(E.passing('카카오맵 로드뷰, 2025년 촬영 그런데 카카오맵 검색이 너무 느려요', kw), false, '하나라도 의견이면 남긴다');
  assert.equal(E.passing('네이버 지도 얘기만', kw), false);
  assert.equal(E.passing('(카카오맵 로드뷰, 2025년 11월 촬영)', kw), true, '사진 출처');
  assert.equal(E.passing('카카오맵 로드뷰가 너무 오래됐어요', kw), false, '로드뷰 불만은 남긴다');

  assert.ok(!seen.some(x => /google|threads|v1\/search|v2\/search|youtube/.test(x)), '로그인·API가 드는 곳은 보지 않는다');
  assert.match((await run('collect-list', { web: 'naver_kin' })).items[0].meta[0], /네이버 지식iN/);
});
