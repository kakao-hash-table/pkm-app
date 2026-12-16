// 카카오맵 CS 수집기 엔진 — pkm에 묶이지 않는 순수 로직.
// 검색 결과 읽기(디시인사이드·다음·네이버·유튜브), 키워드 거르기, 글 주소 맞추기, 본문 꺼내기, robots.txt,
// AI 분류 결과 다듬기, 의견 묶음에 넣기·합치기, 목록 숫자, 목록 안 원문 링크. 파일과 네트워크는 voc.mjs가 맡는다.
import crypto from 'node:crypto';

export const TYPES = ['불만', '버그', '요청', '칭찬', '질문', '비교'];
export const TYPE_ICON = { 불만: '😠', 버그: '🐞', 요청: '🙏', 칭찬: '👍', 질문: '❓', 비교: '⚖️' };
export const AREAS = ['길찾기·내비', '대중교통', '검색', '장소 정보·리뷰', '지도 화면·로드뷰', '즐겨찾기·내 장소', '위치·GPS', '계정·로그인', '광고·알림', '속도·오류', '기타 기능'];
const DAY = 86400000;

export const str = (v, n = 400) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const list = v => Array.isArray(v) ? v : [];
export const lines = v => String(v || '').split(/\r?\n|,/).map(x => x.trim()).filter(x => x && !x.startsWith('#'));
export const sha = (t, n = 16) => crypto.createHash('sha1').update(String(t)).digest('hex').slice(0, n);

/* ---------- HTML 글자 ---------- */
const dec = t => String(t || '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
// 태그를 지운 글. 문단·줄바꿈 태그는 줄바꿈으로 남긴다
export function text(html, n = 2000){
  const t = dec(String(html || '').replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?(b|i|em|strong|span|a|u|mark|font)\b[^>]*>/gi, '').replace(/<br\s*\/?>|<\/?(p|div|li|h\d)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '));
  return t.split('\n').map(x => x.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, n);
}
// class에 cls가 든 첫 태그의 안쪽 HTML — 같은 태그의 열고 닫음을 세어 짝을 찾는다
export function inner(html, cls){
  const h = String(html || ''), m = h.match(new RegExp(`<(div|article|section|td)\\b[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>`, 'i'));
  if (!m) return '';
  const tag = m[1].toLowerCase(), re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = m.index + m[0].length;
  let depth = 1, x;
  while ((x = re.exec(h))){ depth += x[1] ? -1 : 1; if (!depth) return h.slice(m.index + m[0].length, x.index); }
  return h.slice(m.index + m[0].length);
}

/* ---------- 출처와 글 주소 ---------- */
const SITES = [
  [/(^|\.)dcinside\.com$/, '디시인사이드'], [/(^|\.)clien\.net$/, '클리앙'], [/(^|\.)ppomppu\.co\.kr$/, '뽐뿌'], [/(^|\.)fmkorea\.com$/, '에펨코리아'],
  [/(^|\.)theqoo\.net$/, '더쿠'], [/(^|\.)ruliweb\.com$/, '루리웹'], [/(^|\.)instiz\.net$/, '인스티즈'], [/(^|\.)82cook\.com$/, '82쿡'], [/(^|\.)mlbpark\.donga\.com$/, 'MLB파크'],
  [/(^|\.)bobaedream\.co\.kr$/, '보배드림'], [/(^|\.)todayhumor\.co\.kr$/, '오늘의유머'], [/(^|\.)teamblind\.com$/, '블라인드'],
  [/^(m\.)?cafe\.naver\.com$/, '네이버 카페'], [/^(m\.)?blog\.naver\.com$/, '네이버 블로그'], [/^(m\.)?kin\.naver\.com$/, '지식iN'], [/^cafe\.daum\.net$/, '다음 카페'],
  [/(^|\.)tistory\.com$/, '티스토리'], [/(^|\.)brunch\.co\.kr$/, '브런치'], [/(^|\.)(x|twitter)\.com$/, 'X'], [/(^|\.)instagram\.com$/, '인스타그램'],
  [/(^|\.)threads\.(net|com)$/, '스레드'], [/(^|\.)bsky\.app$/, '블루스카이'], [/(^|\.)(youtube\.com|youtu\.be)$/, '유튜브'],
  [/^(apps\.apple\.com|play\.google\.com)$/, '앱 리뷰'], [/(^|\.)reddit\.com$/, 'Reddit']
];
export function siteOf(url){
  try { const h = new URL(url).hostname.toLowerCase(); for (const [re, name] of SITES) if (re.test(h)) return name; return h.replace(/^www\./, ''); }
  catch { return '붙여 넣기'; }
}
// 같은 글을 같은 키로 — 추적용 쿼리·모바일 주소·# 뒤를 지운다. 디시는 PC·모바일 주소를 하나로
export function canon(url){
  let u; try { u = new URL(String(url).trim()); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol)) return '';
  const h = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (/dcinside\.com$/.test(h)){
    const id = u.searchParams.get('id'), no = u.searchParams.get('no');
    if (id && no) return `dc:${id}/${no}`;
    const m = u.pathname.match(/^\/(?:board|mini)\/([\w-]+)\/(\d+)/); if (m) return `dc:${m[1]}/${m[2]}`;
  }
  if (h === 'blog.naver.com'){
    const id = u.searchParams.get('blogId'), no = u.searchParams.get('logNo'); if (id && no) return `nblog:${id}/${no}`;
    const m = u.pathname.match(/^\/([\w-]+)\/(\d+)/); if (m) return `nblog:${m[1]}/${m[2]}`;
  }
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref|from|s$|t$|igsh|si$)/i.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  return `${h}${u.pathname.replace(/\/+$/, '')}${u.searchParams.size ? '?' + u.searchParams : ''}`.toLowerCase();
}
export const keyOf = url => { const c = canon(url); return c ? 'u:' + sha(c) : ''; };

/* ---------- 키워드 ---------- */
const squash = t => String(t || '').replace(/\s+/g, '').toLowerCase();
// 장소 공유 문구("[카카오맵] 가게 https://kko.to/…", "좋은 곳을 함께 찾아가는 지도")는 의견이 아니라서 지우고 본다
export const stripShare = t => String(t || '').replace(/\[\s*카카오\s*맵\s*\][^\n]*?https?:\/\/(kko\.to|place\.map\.kakao\.com|map\.kakao\.com)\S*/gi, ' ')
  .replace(/(카카오\s*맵\s*)?좋은 곳을 함께 찾아가는 지도,?\s*(카카오\s*맵)?(\s*kko\.to\b)?/g, ' ').replace(/https?:\/\/(kko\.to|place\.map\.kakao\.com|map\.kakao\.com)\S*/gi, ' ');
export function mentions(t, keywords, exclude = []){
  const s = squash(stripShare(t));
  if (exclude.some(x => x && s.includes(squash(x)))) return false;
  return keywords.some(k => k && s.includes(squash(k)));
}

/* ---------- 검색 결과 읽기 ---------- */
// 디시인사이드 통합검색(search.dcinside.com/post) — 주소·제목·미리보기·갤러리·시각
export const dcQuery = q => encodeURIComponent(q).replace(/%/g, '.');
export function parseDcSearch(html){
  const out = [], box = String(html || '').match(/<ul class="sch_result_list">([\s\S]*?)<\/ul>/);
  for (const m of (box ? box[1] : '').matchAll(/<li>([\s\S]*?)<\/li>/g)){
    const x = m[1], a = x.match(/<a href="([^"]+)"[^>]*class="tit_txt"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const dsc = x.match(/<p class="link_dsc_txt">([\s\S]*?)<\/p>/), gal = x.match(/class="sub_txt">([\s\S]*?)<\/a>/), at = x.match(/class="date_time">([^<]+)</);
    out.push({ url: dec(a[1]), title: text(a[2], 200), text: text(dsc && dsc[1], 600), board: text(gal && gal[1], 40), at: kst(at && at[1]) });
  }
  return out;
}
// "2026.12.13 22:22"·"2026-12-13T22:22:00.000+09:00"·"20261213" → ISO(UTC). 못 읽으면 빈 글
export function kst(v){
  const s = String(v || '').trim(); if (!s) return '';
  let m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m && (m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) m = [s, m[1], m[2], m[3]];
  if (m && !/[zZ]|[+-]\d\d:?\d\d$/.test(s)){
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0) - 9, +(m[5] || 0), +(m[6] || 0)));
    return Number.isNaN(+d) ? '' : d.toISOString();
  }
  const d = new Date(s); return Number.isNaN(+d) ? '' : d.toISOString();
}
// 다음 검색 API(dapi.kakao.com/v2/search/web|blog|cafe)
export function parseDaum(j, kind){
  return list(j && j.documents).map(d => ({ url: String(d.url || ''), title: text(d.title, 200), text: text(d.contents, 600), board: str(d.blogname || d.cafename || '', 40), at: kst(d.datetime), via: `다음 ${({ web: '웹', blog: '블로그', cafe: '카페' })[kind] || kind}` }));
}
// 네이버 검색 API(openapi.naver.com/v1/search/blog|cafearticle|kin|news)
export function parseNaver(j, kind){
  return list(j && j.items).map(d => ({ url: String(d.originallink || d.link || ''), title: text(d.title, 200), text: text(d.description, 600), board: str(d.bloggername || d.cafename || '', 40),
    at: kst(d.postdate || d.pubDate || ''), via: `네이버 ${({ blog: '블로그', cafearticle: '카페', kin: '지식iN', news: '뉴스' })[kind] || kind}` }));
}
// 유튜브 Data API — 영상 검색 결과와 댓글
export function parseYtVideos(j){
  return list(j && j.items).filter(v => v.id && v.id.videoId).map(v => ({ id: v.id.videoId, url: `https://www.youtube.com/watch?v=${v.id.videoId}`, title: text(v.snippet && v.snippet.title, 200), text: text(v.snippet && v.snippet.description, 600), board: str(v.snippet && v.snippet.channelTitle, 40), at: kst(v.snippet && v.snippet.publishedAt) }));
}
export function parseYtComments(j, video){
  return list(j && j.items).map(c => { const t = c.snippet && c.snippet.topLevelComment; const s = (t && t.snippet) || {};
    return { url: `https://www.youtube.com/watch?v=${video.id}&lc=${t && t.id}`, title: `댓글 · ${video.title}`, text: text(s.textDisplay || s.textOriginal, 1000), board: video.board, at: kst(s.publishedAt) }; }).filter(c => c.text);
}
// 본문을 읽어도 되는 사이트(검색 미리보기만으로는 짧을 때). class 이름은 2026-12 화면 기준
export const BODY = [[/(^|\.)dcinside\.com$/, 'write_div'], [/(^|\.)clien\.net$/, 'post_article']];
export function bodySelector(url){ try { const h = new URL(url).hostname; const b = BODY.find(([re]) => re.test(h)); return b ? b[1] : ''; } catch { return ''; } }

/* ---------- robots.txt — 우리 이름의 묶음이 있으면 그것, 없으면 * 묶음. 가장 길게 맞는 규칙이 이기고, 같으면 Allow ---------- */
export function robotsAllowed(txt, ua, pathq){
  const groups = []; let cur = null, lastUa = false;
  for (const raw of String(txt || '').split(/\r?\n/)){
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent'){ if (!lastUa) groups.push(cur = { agents: [], rules: [] }); cur.agents.push(v.toLowerCase()); lastUa = true; continue; }
    lastUa = false;
    if (cur && (k === 'allow' || k === 'disallow')) cur.rules.push({ allow: k === 'allow', path: v });
  }
  const name = String(ua).toLowerCase().split('/')[0];
  const g = groups.filter(g => g.agents.some(a => a !== '*' && name.includes(a))), use = g.length ? g : groups.filter(g => g.agents.includes('*'));
  const re = p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
  let best = null;
  for (const r of use.flatMap(g => g.rules)){
    if (!r.path) continue;
    if (re(r.path).test(pathq) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

/* ---------- AI 분류 결과 다듬기: 믿지 않는 입력으로 보고 모양·범위를 맞춘다 ---------- */
export function normalizeAnalysis(a, areas = AREAS){
  a = a && typeof a === 'object' ? a : {};
  const area = v => { const s = str(v, 20); return areas.includes(s) ? s : (areas.find(x => s && (x.includes(s) || s.includes(x))) || '기타 기능'); };
  const posts = list(a.posts).slice(0, 200).map(p => {
    p = p && typeof p === 'object' ? p : {};
    const s = Math.round(Number(p.sentiment));
    return { post: Number.isInteger(p.post) ? p.post : -1, relevant: p.relevant !== false, area: area(p.area), type: TYPES.includes(p.type) ? p.type : '불만',
      sentiment: Number.isFinite(s) ? Math.max(-2, Math.min(2, s)) : 0, gist: str(p.gist, 160), cluster: str(p.cluster, 40), new_title: str(p.new_title, 60), why: str(p.why, 120) };
  });
  return { posts, note: str(a.note, 300) };
}
export function normalizePlan(p){
  p = p && typeof p === 'object' ? p : {};
  return { merges: list(p.merges).map(m => ({ into: str(m && m.into, 40), from: list(m && m.from).map(x => str(x, 40)).filter(Boolean) })).filter(m => m.into && m.from.length).slice(0, 40),
    renames: list(p.renames).map(r => ({ id: str(r && r.id, 40), title: str(r && r.title, 60), area: str(r && r.area, 20), type: str(r && r.type, 4) })).filter(r => r.id).slice(0, 80), note: str(p.note, 300) };
}

/* ---------- 묶음 ---------- */
const nameKey = t => squash(t).replace(/[^\p{L}\p{N}]/gu, '');
// 분류 하나를 묶음에 넣는다. cluster가 있는 묶음이면 거기, 없으면 같은 새 이름끼리 한 묶음(이번에 만든 것 포함)
export function place(db, post, c, { at, newId, areas = AREAS }){
  let cl = c.cluster && db.clusters[c.cluster] && !db.clusters[c.cluster].merged ? db.clusters[c.cluster] : null;
  if (!cl && c.new_title){ const k = nameKey(c.new_title); cl = Object.values(db.clusters).find(x => !x.merged && nameKey(x.title) === k) || null; }
  if (!cl){
    const id = newId();
    cl = db.clusters[id] = { id, title: c.new_title || c.gist || '이름 없는 의견', area: c.area, type: c.type, posts: [], created: at, updated: at };
  }
  if (!cl.posts.includes(post.key)) cl.posts.push(post.key);
  cl.updated = at;
  Object.assign(post, { cluster: cl.id, area: c.area, type: c.type, sentiment: c.sentiment, gist: c.gist, relevant: true });
  return cl;
}
// 묶음 정리안 — from 묶음의 글을 into로 옮기고 from은 merged로 남긴다(옛 id로 온 분류가 길을 잃지 않게)
export function applyPlan(db, plan, { at, areas = AREAS }){
  let merged = 0, renamed = 0;
  for (const m of plan.merges){
    const into = db.clusters[m.into]; if (!into || into.merged) continue;
    for (const f of m.from){
      const c = db.clusters[f]; if (!c || c === into || c.merged) continue;
      for (const k of c.posts){ if (!into.posts.includes(k)) into.posts.push(k); if (db.posts[k]) db.posts[k].cluster = into.id; }
      c.posts = []; c.merged = into.id; c.updated = at; merged++;
    }
    into.updated = at;
  }
  for (const r of plan.renames){
    const c = db.clusters[r.id]; if (!c || c.merged) continue;
    if (r.title) c.title = r.title;
    if (areas.includes(r.area)) c.area = r.area;
    if (TYPES.includes(r.type)) c.type = r.type;
    renamed++;
  }
  return { merged, renamed };
}
// merged를 따라가 지금 묶음을 찾는다
export function live(db, id){ let c = db.clusters[id], n = 0; while (c && c.merged && n++ < 20) c = db.clusters[c.merged]; return c && !c.merged ? c : null; }

/* ---------- 목록 숫자 ---------- */
export function stats(db, c, now, days = 7){
  const ps = c.posts.map(k => db.posts[k]).filter(Boolean), t = +new Date(now);
  const when = p => +new Date(p.at || p.seen) || 0;
  const recent = ps.reduce((a, p) => Math.max(a, when(p)), 0);
  return { n: ps.length, week: ps.filter(p => t - when(p) <= days * DAY).length, day: ps.filter(p => t - (+new Date(p.seen) || 0) <= DAY).length,
    sites: [...new Set(ps.map(p => p.site))], recent: recent ? new Date(recent).toISOString() : '', posts: ps.sort((a, b) => when(b) - when(a)) };
}
// 보이는 묶음 — 숨기지 않았고 days 안에 글이 있는 것. 영역은 글이 많은 순, 영역 안은 이번 주 증가·글 수 순
export function board(db, now, { days = 30, areas = AREAS } = {}){
  const t = +new Date(now), rows = [];
  for (const c of Object.values(db.clusters)){
    if (c.merged || c.hidden || !c.posts.length) continue;
    const s = stats(db, c, now);
    if (!s.recent || t - +new Date(s.recent) > days * DAY) continue;
    rows.push({ c, s });
  }
  const areaN = {}; for (const r of rows) areaN[r.c.area] = (areaN[r.c.area] || 0) + r.s.n;
  const ord = a => { const i = areas.indexOf(a); return i < 0 ? 99 : i; };
  return rows.sort((a, b) => (areaN[b.c.area] - areaN[a.c.area]) || (ord(a.c.area) - ord(b.c.area)) || (b.s.week - a.s.week) || (b.s.n - a.s.n) || b.s.recent.localeCompare(a.s.recent));
}

/* ---------- 목록 안 원문 링크 ---------- */
const day = iso => iso ? new Date(+new Date(iso) + 9 * 3600000).toISOString().slice(0, 10) : '';
// 앱 목록의 마크다운은 \ 이스케이프를 모른다 — 서식이 되는 글자는 비슷한 글자로 바꾼다
const plain = t => String(t || '').replace(/\s+/g, ' ').replace(/[[\]]/g, m => m === '[' ? '［' : '］').replace(/\*/g, '＊').replace(/`/g, "'").trim();
const mdUrl = u => String(u).replace(/[()\s]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
// 묶음의 글을 줄마다 요지 · 출처 · 날짜 · [원문 ↗] 링크로. 앞 몇 줄만 보이고 나머지는 앱이 [전체 펼치기]로 접는다
export function linksMarkdown(s, max = 15){
  const ps = s.posts.slice(0, max);
  const lines = ps.map(p => {
    const what = plain(p.gist || p.title || stripShare(p.text).slice(0, 80)) || '(본문 없음)';
    const where = plain(`${p.site}${p.board ? ` · ${p.board}` : ''} · ${day(p.at || p.seen).slice(5).replace('-', '.')}`);
    return `- ${what} — ${where}${/^https?:\/\//.test(p.url || '') ? ` [원문 ↗](${mdUrl(p.url)})` : ''}`;
  });
  return lines.join('\n') + (s.n > ps.length ? `\n\n최근 ${ps.length}개만 — 모두 ${s.n}개는 [원문 보기]에서` : '');
}
// 묶음 하나를 붙여 넣기 좋은 글로(아지트·슬랙)
export function clusterMarkdown(db, c, now){
  const s = stats(db, c, now);
  return [`**${TYPE_ICON[c.type] || ''} ${c.title}** · ${c.area} · 글 ${s.n}개(이번 주 +${s.week})`, '',
    ...s.posts.slice(0, 5).map(p => `- ${p.gist || p.title}${p.url ? ` ([${p.site}](${p.url}))` : ''}`)].join('\n');
}

/* ---------- 네이버 검색 화면(블로그·카페·지식iN 탭) ---------- */
// 결과 화면의 클래스 이름은 자주 바뀌고 뒤섞여 있어서, 글 주소로 가는 링크를 모아 같은 글끼리 묶는다.
// 제목 = 그 글의 첫 링크 글, 본문 = 나머지 링크 글(미리보기·답변), 날짜 = 앞 글 끝부터 이 글 끝까지에서 찾은 '3시간 전'·'2026.12.14.'
const NAVER_POST = [
  [/^https?:\/\/(?:m\.)?blog\.naver\.com\/([\w-]+)\/(\d+)/, m => `https://blog.naver.com/${m[1]}/${m[2]}`],
  [/^https?:\/\/(?:m\.)?cafe\.naver\.com\/([\w-]+)\/(\d+)/, m => `https://cafe.naver.com/${m[1]}/${m[2]}`],
  [/^https?:\/\/(?:m\.)?kin\.naver\.com\/qna\/detail\.naver\?(.*)$/, m => { const q = new URLSearchParams(m[1]); return q.get('docId') && q.get('dirId') ? `https://kin.naver.com/qna/detail.naver?d1id=${q.get('dirId').slice(0, 1)}&dirId=${q.get('dirId')}&docId=${q.get('docId')}` : ''; }]];
export function naverPostUrl(href){
  const h = dec(String(href || ''));
  for (const [re, f] of NAVER_POST){ const m = h.match(re); if (m) return f(m); }
  return '';
}
export function naverAgo(t, now){
  const s = String(t || ''), base = +new Date(now);
  let m = s.match(/(\d+)\s*(분|시간|일|주)\s*전/);
  if (m) return new Date(base - +m[1] * { 분: 60e3, 시간: 3600e3, 일: 86400e3, 주: 7 * 86400e3 }[m[2]]).toISOString();
  if (/어제/.test(s)) return new Date(base - 86400e3).toISOString();
  m = s.match(/(20\d\d)\.\s?(\d{1,2})\.\s?(\d{1,2})\./);
  return m ? kst(`${m[1]}-${m[2]}-${m[3]}`) : '';
}
export const NAVER_TAB = { blog: '블로그', cafe: '카페', kin: '지식iN' };
export function parseNaverSearch(html, kind, now){
  const s = String(html || '').replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ');
  const re = /<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, posts = new Map(); let m;
  while ((m = re.exec(s))){
    const url = naverPostUrl(m[1]); if (!url) continue;
    const t = str(text(m[2]).replace(/새 창 열림/g, ''), 1000);
    let p = posts.get(url);
    if (!p){ p = { url, texts: [], first: m.index, last: m.index + m[0].length }; posts.set(url, p); }
    p.last = m.index + m[0].length;
    if (t && !p.texts.includes(t) && !/^\d+$/.test(t)) p.texts.push(t);
  }
  const list = [...posts.values()].sort((a, b) => a.first - b.first), out = [];
  list.forEach((p, i) => {
    if (!p.texts.length) return;
    // 블로그·카페는 글쓴이 줄(날짜)이 제목 앞에, 지식iN은 답변 뒤에 온다
    const next = list[i + 1] ? list[i + 1].first : p.last + 3000, prev = i ? list[i - 1].last : Math.max(0, p.first - 3000);
    const around = kind === 'kin' ? text(s.slice(p.first, next), 4000) : text(s.slice(prev, p.first), 4000);
    const [title, ...rest] = p.texts;
    out.push({ url: p.url, title: str(title, 200), text: rest.join('\n').slice(0, 2000) || title, at: naverAgo(around, now), site: siteOf(p.url), via: `네이버 ${NAVER_TAB[kind] || kind} 검색` });
  });
  return out;
}
// 카카오맵을 길 안내·위치 설명에만 쓴 글(예: "카카오맵 기준 도보 7분", "카카오맵에서 '가게 이름' 검색", 사진 출처 "카카오맵 로드뷰")
// — 찾을 말이 나온 곳마다 이런 꼴이면 카카오맵 의견이 아니다. 하나라도 다른 꼴이면 둔다(AI가 가린다)
const PASSING = /^\s*(?:앱\s*)?(?:도보\s*|대중교통\s*|자동차\s*)?(?:기준|링크|로드뷰|스카이뷰|지도\s*링크|에서\s*['‘"“]|으로\s*['‘"“]|이나\s*(?:티맵|네이버)|,\s*(?:티맵|구글맵|네이버|T맵)|·\s*(?:티맵|네이버|구글맵)|\/\s|https?:\/\/|(?:m\.)?(?:place\.)?map\.kakao)/;
export function passing(t, kws){
  const s = String(t || ''), ks = kws.map(k => k.replace(/\s+/g, '')).filter(Boolean); let hit = 0;
  const flat = s.replace(/\s+/g, ' ');
  for (const k of ks){
    const re = new RegExp(k.split('').join('\\s*'), 'g'); let m;
    while ((m = re.exec(flat))){ hit++; if (!PASSING.test(flat.slice(m.index + m[0].length, m.index + m[0].length + 20))) return false; }
  }
  return hit > 0;
}
