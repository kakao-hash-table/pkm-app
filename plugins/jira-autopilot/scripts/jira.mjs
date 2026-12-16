#!/usr/bin/env node
// 지라 — 내 티켓 가져오기(assigned), 상태 바꾸기(transition), 단기 카드 상태에 지라 상태 맞추기(cards·sync). 결과는 JSON 한 줄.
//   node jira.mjs assigned --url=https://x.atlassian.net [--email=me@x.com] --jql="assignee = currentUser() …"
//   node jira.mjs transition --url=… [--email=…] --key=ABC-1 --to="In Progress"
//   node jira.mjs cards --url=… [--email=…] --jql=… [--map="진행 → In Progress\n…"] [--profile=<프로필 폴더>]      카드와 지라 상태가 어긋난 티켓 목록(읽기만)
//   node jira.mjs sync  --url=… [--email=…] --key=ABC-1 [--card=<카드 id>] [--map=…] [--resolution=해결됨] [--profile=…]   그 카드 상태에 맞게 지라 상태를 바꾼다
//   node jira.mjs add   --url=… [--email=…] --key=ABC-1 --summary=… [--parent=ABC-0] [--answer=card|todo|no] [--profile=…]   카드가 없는 티켓을 단기 카드에 넣을지 묻고 넣는다
// 토큰은 환경 변수 JIRA_TOKEN. 이메일이 있으면 Jira Cloud(이메일+API 토큰), 없으면 Server·Data Center(PAT)로 부른다.
// cards·sync가 잇는 카드: 제목이 티켓 키로 시작하는 단기 카드, 또는 제목이 내 티켓 제목과 같은 카드(화면의 PKMPlugin.cardFor ①②와 같은 규칙). 내가 담당인 티켓만 바꾼다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const [cmd, ...rest] = process.argv.slice(2);
const argval = v => { const t = String(v ?? ''); return t.startsWith('@file:') ? fs.readFileSync(t.slice(6), 'utf8') : t; };   // 긴 값은 실행기가 파일로 넘긴다
const opt = Object.fromEntries(rest.filter(a => a.startsWith('--')).map(a => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), ''] : [a.slice(2, i), argval(a.slice(i + 1))]; }));
const done = (obj, code = 0) => { process.stdout.write(JSON.stringify(obj) + '\n'); process.exit(code); };
const failWith = msg => done({ error: msg }, 1);

const BASE = String(opt.url || '').replace(/\/+$/, '');
if (!/^https?:\/\/[^/\s]+/.test(BASE)) failWith('Jira 주소가 비어 있어요. 플러그인 설정에서 Jira 주소를 적어 주세요');
const TOKEN = process.env.JIRA_TOKEN;
if (!TOKEN) failWith('Jira 토큰이 없어요. 플러그인 설정에서 토큰을 넣어 주세요');
const CLOUD = /\.atlassian\.net$/.test(new URL(BASE).hostname);
if (CLOUD && !opt.email) failWith('Jira Cloud는 로그인 이메일이 필요해요. 플러그인 설정에서 이메일을 적어 주세요');
const auth = opt.email ? `Basic ${Buffer.from(`${opt.email}:${TOKEN}`).toString('base64')}` : `Bearer ${TOKEN}`;

async function jira(p, init = {}){
  const { soft, ...req } = init;   // soft: 없는 티켓(404)은 멈추지 않고 null
  let r;
  try { r = await fetch(`${BASE}/rest/api/2${p}`, { ...req, headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000) }); }
  catch { failWith(`Jira(${new URL(BASE).host})에 닿지 않아요. 회사망·VPN 연결을 확인해 주세요`); }
  if (r.status === 401 || (r.status === 403 && !soft)) failWith('Jira 토큰이 맞지 않거나 만료됐어요(이메일도 확인해 주세요). 플러그인 설정에서 다시 넣어 주세요');
  if (soft && [400, 403, 404].includes(r.status)) return null;
  if (!r.ok){ const t = await r.text(); failWith(`Jira 오류 ${r.status}: ${t.slice(0, 300)}`); }
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

async function search(jql, fields){
  const issues = [];
  if (CLOUD){   // Cloud는 /search가 없어졌다 — /search/jql과 nextPageToken
    let token = '';
    do {
      const d = await jira(`/search/jql?jql=${encodeURIComponent(jql)}&maxResults=50&fields=${fields}${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`);
      issues.push(...(d.issues || [])); token = d.isLast ? '' : d.nextPageToken || '';
    } while (token && issues.length < 100);
  } else {
    const d = await jira(`/search?jql=${encodeURIComponent(jql)}&maxResults=100&fields=${fields}`);
    issues.push(...(d.issues || []));
  }
  return issues;
}
const JQL = () => opt.jql || 'assignee = currentUser() AND statusCategory != Done ORDER BY created DESC';

if (cmd === 'transition'){
  const key = String(opt.key || ''), to = String(opt.to || '').trim();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) failWith(`티켓 키 형식이 맞지 않아요: ${key}`);
  if (!to) failWith('바꿀 상태 이름이 비어 있어요');
  const [issue, me] = await Promise.all([jira(`/issue/${key}?fields=status,assignee`), jira('/myself')]);
  const now = issue.fields.status && issue.fields.status.name, who = issue.fields.assignee;
  // 기다리는 동안 할당이 풀렸거나 끝난 티켓은 바꾸지 않는다 — 동료 눈에 보이는 변경이다
  const mine = who && ((me.accountId && who.accountId === me.accountId) || (me.name && who.name === me.name) || (me.key && who.key === me.key));
  if (!mine) failWith(`${key} 할당이 풀렸어요(지금 담당: ${(who && who.displayName) || '없음'}). 지라 상태는 바꾸지 않았어요`);
  if (issue.fields.status && issue.fields.status.statusCategory && issue.fields.status.statusCategory.key === 'done') failWith(`${key}이 지라에서 이미 끝났어요(${now}). 지라 상태는 바꾸지 않았어요`);
  if (now && now.toLowerCase() === to.toLowerCase()) done({ key, status: now, changed: false, summary: `이미 ${now}예요` });
  const { transitions } = await jira(`/issue/${key}/transitions`);
  const hit = transitions.find(t => t.name.toLowerCase() === to.toLowerCase() || (t.to && t.to.name.toLowerCase() === to.toLowerCase()));
  if (!hit) failWith(`${key}를 "${to}"로 바꿀 수 없어요. 지금 상태(${now})에서 갈 수 있는 것: ${transitions.map(t => (t.to && t.to.name) || t.name).join(', ') || '없음'}`);
  await jira(`/issue/${key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: hit.id } }) });
  done({ key, status: (hit.to && hit.to.name) || to, from: now, changed: true, summary: `${now} → ${(hit.to && hit.to.name) || to}` });
}

/* ---------- 단기 카드 상태 → 지라 상태 ---------- */
// 규칙: 한 줄에 "카드 상태[(기다리는 이유에 든 글자)] → 지라 상태". 위에서부터 처음 맞는 줄. 맞는 줄이 없는 카드(예: 배포를 기다리는 중)는 건드리지 않는다
const DEFAULT_MAP = '대기 → Open\n진행 → In Progress\n기다림(PR) → Resolved\n완료 → Closed';
const KO = { todo: '대기', doing: '진행', waiting: '기다림', done: '완료' };
const low = v => String(v ?? '').trim().toLowerCase();
function parseMap(text){
  const lines = String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
  return (lines.length ? lines : DEFAULT_MAP.split('\n')).map(line => {
    const m = line.match(/^(대기|진행|기다림|완료)\s*(?:\(([^)]*)\))?\s*(?:→|->|=>)\s*(\S.*)$/);
    if (!m) failWith(`카드 상태 규칙을 읽지 못했어요: "${line.slice(0, 60)}". 예: 기다림(PR) → Resolved`);
    return { status: m[1], has: low(m[2]), to: m[3].trim() };
  });
}
const cardState = c => c.line ? `'${c.title}' 할 일 ${c.status === 'done' ? '✓' : '남음'}` : `${KO[c.status] || c.status}${c.status === 'waiting' && c.wait ? ` · ${c.wait}` : ''}`;
const targetOf = (rules, c) => { const r = rules.find(r => r.status === (KO[c.status] || c.status) && (!r.has || (c.status === 'waiting' && low(c.wait).includes(r.has)))); return r ? r.to : null; };

// 지라 상태 이름은 계정 언어로 번역돼 온다(미해결·진행 중·해결됨·종료). 이름이 안 맞으면 기본 워크플로의 상태 id(1 Open, 4 Reopened, 3 In Progress, 5 Resolved, 6 Closed)로 견준다
const KNOWN = [
  { name: 'open', ids: ['1', '4'], names: ['open', 'reopened', 'to do', '미해결', '다시 열림', '할 일'], via: ['reopened', 'reopen', 'reopen issue', 'open', 'to do'] },
  { name: 'in progress', ids: ['3'], names: ['in progress', '진행 중'], via: ['in progress', 'start progress'] },
  { name: 'resolved', ids: ['5'], names: ['resolved', '해결됨'], via: ['resolved', 'resolve', 'resolve issue'] },
  { name: 'closed', ids: ['6'], names: ['closed', '종료', '닫힘'], via: ['closed', 'close', 'close issue'] },
];
const known = to => KNOWN.find(k => k.name === low(to) || k.names.includes(low(to)));
function atTarget(status, to){
  if (!status) return false;
  if (low(status.name) === low(to)) return true;
  const k = known(to); if (!k) return false;
  // Open은 '아직 시작 전'이면 맞는 것으로 본다(미해결·다시 열림·그 밖의 시작 전 상태)
  return k.ids.includes(String(status.id)) || k.names.includes(low(status.name)) || (k.name === 'open' && status.statusCategory && status.statusCategory.key === 'new');
}
function pickTransition(transitions, to){
  const k = known(to), toOf = t => t.to || {};
  return transitions.find(t => low(t.name) === low(to) || low(toOf(t).name) === low(to))
    || (k && (transitions.find(t => k.ids.includes(String(toOf(t).id))) || transitions.find(t => k.via.includes(low(t.name)) || k.names.includes(low(toOf(t).name))))) || null;
}

// 단기 카드 읽기 — <프로필>/_설정.md의 folders.project(없으면 03_행동/단기보드) 아래 type: project
const home = p => String(p || '').trim().replace(/^~(?=\/|$)/, os.homedir());
const profileDir = () => opt.profile ? path.resolve(home(opt.profile)) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');   // <프로필>/_플러그인/jira-autopilot/scripts
const fmOf = t => (String(t || '').match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/) || [, ''])[1];
const scalar = v => { v = String(v ?? '').trim(); if (/^".*"$/.test(v)) { try { return String(JSON.parse(v)); } catch { return v.slice(1, -1); } } return /^'.*'$/.test(v) ? v.slice(1, -1) : v.replace(/\s+#.*$/, '').trim(); };
const KEY_HEAD = /^["'\s\[(-]*([A-Z][A-Z0-9_]+-\d+)(?![A-Za-z0-9_-])/;
const norm = v => low(v).replace(/[^0-9a-z가-힣]+/g, '');
const boardDir = soft => {
  const profile = profileDir(), conf = path.join(profile, '_설정.md');
  if (!fs.existsSync(conf)){ if (soft) return null; failWith(`프로필 폴더를 찾지 못했어요: ${profile}`); }
  const m = fmOf(fs.readFileSync(conf, 'utf8')).match(/^ {2}project:\s*(.+)$/m);
  return path.join(profile, m ? scalar(m[1]) : '03_행동/단기보드');
};
// 카드 본문 '# 할 일' 아래의 체크 줄 — 상위 카드의 체크 목록으로 하위 티켓을 다루는 경우(화면의 cardFor ③)
const todosOf = text => { const out = []; let on = false;
  for (const line of String(text).replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').split(/\r?\n/)){
    if (/^#\s/.test(line)){ on = /^#\s+할 일\s*$/.test(line); continue; }
    const m = on && line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/); if (m) out.push({ t: m[2], d: m[1] !== ' ' });
  }
  return out; };
function readCards(soft = false){
  const dir = boardDir(soft); if (!dir) return [];
  let names = []; try { names = fs.readdirSync(dir).filter(n => n.endsWith('.md')); } catch {}
  return names.map(n => {
    let text = ''; try { text = fs.readFileSync(path.join(dir, n), 'utf8'); } catch {}
    const fm = fmOf(text), get = k => scalar((fm.match(new RegExp(`^${k}:(.*)$`, 'm')) || [, ''])[1]);
    if (get('type') !== 'project') return null;
    const title = get('title') || n.replace(/\.md$/, '');
    return { id: get('id'), file: path.join(dir, n), title, key: (title.match(KEY_HEAD) || [])[1] || '', status: get('status'), wait: get('waiting_on'), archived: !!get('archived'), created: get('created'), todos: todosOf(text) };
  }).filter(Boolean);
}
// 화면의 PKMPlugin.cardFor와 같은 규칙: ① 제목이 키로 시작 ② 제목이 티켓 제목과 같음(30일 넘게 먼저 만든 카드는 뺀다) ③ 할 일 줄에 키. 보관하지 않은 카드가 먼저
function cardOf(cards, { key, title, at }){
  const ordered = [...cards.filter(c => !c.archived), ...cards.filter(c => c.archived)];
  let hit = ordered.find(c => c.key === key); if (hit) return { card: hit, todo: null };
  const want = norm(title);
  if (want.length >= 6){
    const born = Date.parse(String(at || '').slice(0, 10)), near = c => { const t = Date.parse(String(c.created || '').slice(0, 10)); return Number.isNaN(born) || Number.isNaN(t) ? !c.archived : t >= born - 30 * 86400000; };
    hit = ordered.find(c => norm(c.title) === want && near(c)); if (hit) return { card: hit, todo: null };
  }
  const word = new RegExp(`(^|[^A-Za-z0-9_-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);
  for (const c of ordered){ const todo = c.todos.find(x => word.test(x.t)); if (todo) return { card: c, todo }; }
  return null;
}
// 카드 제목이 티켓 제목과 같은가(기호·공백은 빼고). 티켓보다 30일 넘게 먼저 만든 카드는 되풀이되는 옛 일로 보고 뺀다
function sameTitle(card, issue){
  const want = norm(issue.fields.summary); if (want.length < 6 || norm(card.title) !== want) return false;
  const born = Date.parse(String(issue.fields.created || '').slice(0, 10)), made = Date.parse(String(card.created || '').slice(0, 10));
  return Number.isNaN(born) || Number.isNaN(made) ? !card.archived : made >= born - 30 * 86400000;
}
const FIELDS = 'summary,status,assignee,resolution,created';
// 상위 카드의 할 일 줄로 다루는 티켓(줄이 티켓 키로 시작한다) — 그 줄을 카드 하나처럼 본다: 체크했으면 '완료', 아니면 맞출 것 없음(줄을 안 끝냈다고 지라를 되돌리지 않는다)
const lineCards = cards => cards.flatMap(c => c.todos.map(t => { const k = (t.t.match(KEY_HEAD) || [])[1]; return k ? { id: c.id, title: c.title, key: k, status: t.d ? 'done' : '', line: true, archived: c.archived } : null; }).filter(Boolean));
const isMine = (issue, me) => { const who = issue.fields.assignee; return !!(who && ((me.accountId && who.accountId === me.accountId) || (me.name && who.name === me.name) || (me.key && who.key === me.key))); };

if (cmd === 'assigned'){
  const issues = await search(JQL(), 'summary,status,issuetype,priority,created,updated,description,project,parent');
  // 단기 카드가 이미 있는 티켓은 [카드에 추가]를 두지 않는다(starts: []) — 자동 시작도 하지 않고, 화면은 '카드로 하는 중'에 카드 상태와 함께 보인다
  const cards = readCards(true);
  done({ items: issues.map(({ key, fields: f }) => ({
    id: key, title: f.summary || key, url: `${BASE}/browse/${key}`, at: f.created, version: f.updated,
    meta: [key, f.status && f.status.name, f.issuetype && f.issuetype.name, f.priority && f.priority.name].filter(Boolean),
    tags: f.status && f.status.statusCategory && f.status.statusCategory.key === 'indeterminate' ? ['진행 중'] : [],
    vars: { key, summary: f.summary || '', project: key.split('-')[0], status: (f.status && f.status.name) || '', parent: (f.parent && f.parent.key) || '', description: String(f.description || '').slice(0, 6000) },
    ...(cardOf(cards, { key, title: f.summary, at: f.created }) ? { starts: [] } : {})
  })) });
}

if (cmd === 'cards'){
  const rules = parseMap(opt.map), cards = readCards().filter(c => !c.archived);
  const me = await jira('/myself');
  // 제목이 키로 시작하는 카드는 그 티켓을 하나씩 읽고(이미 끝난 티켓도 봐야 한다), 키가 없는 카드는 내 티켓 목록에서 제목이 같은 것을 찾는다
  const keyed = cards.filter(c => c.key), loose = cards.filter(c => !c.key);
  const byKey = new Map(await Promise.all([...new Set(keyed.map(c => c.key))].map(async k => [k, await jira(`/issue/${k}?fields=${FIELDS}`, { soft: true })])));
  const pairs = keyed.map(c => [c, byKey.get(c.key)]).filter(([, issue]) => issue);
  if (loose.length){
    const taken = new Set(pairs.map(([, i]) => i.key));
    for (const issue of await search(JQL(), FIELDS)){
      if (taken.has(issue.key)) continue;
      const c = loose.find(c => sameTitle(c, issue)); if (c){ pairs.push([c, issue]); taken.add(issue.key); }
    }
  }
  // 할 일 줄로 이어진 티켓 — 체크한 줄만 본다(제목으로 이어진 카드가 먼저)
  const taken = new Set(pairs.map(([, i]) => i.key)), lines = lineCards(cards).filter(l => l.status === 'done' && !taken.has(l.key) && !keyed.some(c => c.key === l.key));
  const byLine = await Promise.all([...new Set(lines.map(l => l.key))].map(async k => [k, await jira(`/issue/${k}?fields=${FIELDS}`, { soft: true })]));
  for (const [k, issue] of byLine) if (issue) pairs.push([lines.find(l => l.key === k), issue]);
  const items = [];
  for (const [c, issue] of pairs){
    const to = targetOf(rules, c), st = issue.fields.status;
    if (!to || !isMine(issue, me) || atTarget(st, to)) continue;
    items.push({ id: issue.key, title: `${issue.key} ${issue.fields.summary || ''}`.trim(), url: `${BASE}/browse/${issue.key}`,
      meta: [`카드 ${cardState(c)}`, `지라 ${st.name} → ${to}`], version: `${c.line ? 'line|' : ''}${c.status}|${c.status === 'waiting' ? c.wait : ''}|${st.id}`,
      vars: { key: issue.key, card: c.id, to } });
  }
  done({ items, note: `카드 ${cards.length}장과 끝낸 할 일 줄에서 지라 티켓 ${pairs.length}개를 봤어요` });
}

if (cmd === 'sync'){
  const key = String(opt.key || '').trim();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) failWith(`티켓 키 형식이 맞지 않아요: ${key}`);
  const rules = parseMap(opt.map), cards = readCards();
  const [issue, me] = await Promise.all([jira(`/issue/${key}?fields=${FIELDS}`), jira('/myself')]);
  // 카드는 지금 파일에서 다시 읽는다(목록을 가져온 뒤 또 바뀌었을 수 있다). 넘겨받은 카드 id가 먼저, 없으면 보관하지 않은 카드부터
  const linked = c => c.key === key || (!c.key && sameTitle(c, issue));
  const byLine = () => { const ls = lineCards(cards).filter(l => l.key === key); return ls.find(l => opt.card && l.id === opt.card) || ls.find(l => !l.archived) || ls[0]; };
  const card = cards.find(c => opt.card && c.id === opt.card && linked(c)) || cards.filter(c => !c.archived).find(linked) || cards.find(linked) || byLine();
  const told = (summary, more = {}) => done({ key, ...more, summary, verdict: { title: summary } });
  const refused = summary => done({ key, changed: false, summary, verdict: { tone: 'bad', title: summary } });
  if (!card) refused(`${key}와 이어진 단기 카드를 찾지 못했어요. 카드 제목을 티켓 키로 시작하게 해 주세요`);
  const to = targetOf(rules, card), st = issue.fields.status, now = st && st.name;
  if (!to) told(card.line ? `${key}: ${cardState(card)}이라 지라는 그대로 둬요` : `${key}: 카드가 ${cardState(card)}라서 맞출 지라 상태가 없어요`, { changed: false, status: now });
  if (atTarget(st, to)) told(`${key}: 이미 ${now} 상태예요(카드 ${cardState(card)})`, { changed: false, status: now });
  // 남의 티켓은 바꾸지 않는다 — 동료 눈에 보이는 변경이다
  if (!isMine(issue, me)) refused(`${key}는 내 담당이 아니라서(지금 담당: ${(issue.fields.assignee && issue.fields.assignee.displayName) || '없음'}) 지라 상태를 바꾸지 않았어요`);
  const { transitions } = await jira(`/issue/${key}/transitions?expand=transitions.fields`);
  const hit = pickTransition(transitions || [], to);
  if (!hit) failWith(`${key}를 "${to}"(으)로 바꿀 수 없어요. 지금 상태(${now})에서 갈 수 있는 것: ${(transitions || []).map(t => (t.to && t.to.name) || t.name).join(', ') || '없음'}`);
  // Resolved·Closed처럼 해결 값을 받는 전환: 티켓에 이미 있는 값을 그대로, 없으면 설정한 값
  const need = hit.fields && hit.fields.resolution;
  let fields, resolved;
  if (need){
    const values = need.allowedValues || [], allowed = values.map(v => v.name), cur = issue.fields.resolution && issue.fields.resolution.name;
    const pick = [cur, String(opt.resolution || '').trim() || '해결됨'].filter(Boolean).map(w => values.find(v => low(v.name) === low(w))).find(Boolean);
    // 이름으로 보내면 Jira Cloud가 400("Resolution(name)을(를) 문자열 형식으로 지정하세요")으로 거절한다 — id로 보낸다. id를 안 주는 서버에만 이름으로
    if (pick){ fields = { resolution: pick.id ? { id: String(pick.id) } : { name: pick.name } }; resolved = pick.name; }
    else if (need.required) failWith(`${key}를 ${(hit.to && hit.to.name) || to}(으)로 바꾸려면 해결 값이 필요한데 "${String(opt.resolution || '').trim() || '해결됨'}"은(는) 고를 수 없어요. 고를 수 있는 값: ${allowed.join(', ')}. 플러그인 설정의 "끝낼 때 넣을 해결 값"을 고쳐 주세요`);
  }
  await jira(`/issue/${key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: hit.id }, ...(fields ? { fields } : {}) }) });
  const after = (hit.to && hit.to.name) || to;
  told(`${key}: ${now} → ${after} (카드 ${cardState(card)})`, { changed: true, from: now, status: after, ...(resolved ? { resolution: resolved } : {}) });
}

/* ---------- 카드가 없는 티켓을 단기 카드에 넣기 ---------- */
// 묻고(ask) 답을 받아 넣는다: card는 새 카드(제목 "키 티켓 제목", 대기), todo는 상위 티켓 카드의 '# 할 일'에 한 줄, no는 넣지 않는다. 지라는 건드리지 않는다
const ymd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fileName = s => String(s || '').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '제목 없음';
const yq = v => /^[\s]|[\s]$|^[-?:,\[\]{}#&*!|>'"%@`]|: | #|^(true|false|null|yes|no|on|off|~)$|^[+-]?\d/i.test(v) ? JSON.stringify(v) : v;
const writeAtomic = (f, text) => { const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, f); };
const short = t => t.length > 24 ? `${t.slice(0, 23)}…` : t;
const CAT = { new: 'todo', indeterminate: 'doing', done: 'done' };   // 새 카드 상태는 지라 상태를 따른다 — 아니면 '카드와 지라 상태'가 지라를 Open으로 되돌리자고 한다
const tagOf = t => ((String(t || '').match(/^\s*\[([^\]]+)\]/) || [])[1] || '').trim();
if (cmd === 'add'){
  const key = String(opt.key || '').trim(), parent = String(opt.parent || '').trim(), answer = String(opt.answer || '').trim();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) failWith(`티켓 키 형식이 맞지 않아요: ${key}`);
  const issue = await jira(`/issue/${key}?fields=summary,status,created`, { soft: true });
  const summary = String(opt.summary || (issue && issue.fields.summary) || '').trim(), st = issue && issue.fields.status, cat = (st && st.statusCategory && st.statusCategory.key) || 'new';
  const cards = readCards(), line = `${key} ${summary}`.trim();
  const has = cardOf(cards, { key, title: summary, at: null });
  if (has) done({ key, summary: '이미 카드가 있어요', outcome: { title: '이미 있음', text: has.card.title }, verdict: { tone: 'ok', title: `이미 카드가 있어요: ${has.card.title}` } });
  // 넣을 만한 카드: ① 상위 티켓의 카드 ② 제목 [태그]가 들어간 최근 카드(되풀이되는 일 — 예: [매트릭스] 주간 리포트 여러 장을 '12월 14일 매트릭스 정리' 한 장에)
  const open = cards.filter(c => !c.archived), up = parent ? open.find(c => c.key === parent) : null;
  const tag = norm(tagOf(summary)), born = Date.parse(String((issue && issue.fields.created) || '').slice(0, 10)) || Date.now();
  const near = tag.length >= 2 ? open.filter(c => c !== up && norm(c.title).includes(tag) && Date.parse(String(c.created || '').slice(0, 10)) >= born - 7 * 86400000)
    .sort((a, b) => String(b.created).localeCompare(String(a.created))).slice(0, 2) : [];
  const targets = [...(up ? [up] : []), ...near];
  if (!answer){
    const choices = [...targets.map((c, i) => ({ value: `todo:${c.id}`, label: `'${short(c.title)}' 할 일로`, hint: c === up ? '상위 티켓 카드의 할 일 줄로 넣어요' : `제목에 '${tagOf(summary)}'가 든 최근 카드예요`, ...(i ? {} : { recommended: true }) })),
      { value: 'card', label: '새 카드로 넣기', ...(targets.length ? {} : { recommended: true }) }, { value: 'no', label: '넣지 않기' }];
    done({ key, summary: '카드에 넣을지 묻기', ask: { question: `${line}을(를) 단기 카드에 넣을까요?`, hint: `넣기만 하고 지라 상태는 바꾸지 않아요${cat === 'indeterminate' ? '. 지라가 진행 중이라 새 카드는 진행으로 만들어요' : ''}`, inline: true, choices } });
  }
  if (answer === 'no') done({ key, summary: '넣지 않았어요', outcome: { title: '안 넣음', text: '' }, verdict: { title: '카드에 넣지 않았어요' } });
  if (answer === 'todo' || answer.startsWith('todo:')){
    const to = answer === 'todo' ? up : open.find(c => c.id === answer.slice(5));
    if (!to) failWith('넣을 카드를 찾지 못했어요(지웠거나 보관했을 수 있어요). 새 카드로 넣어 주세요');
    const lines = fs.readFileSync(to.file, 'utf8').split('\n');
    const h = lines.findIndex(l => /^#\s+할 일\s*$/.test(l));
    if (h < 0) failWith(`'${to.title}' 카드에 '# 할 일'이 없어요. 새 카드로 넣어 주세요`);
    let at = h + 1; for (let i = h + 1; i < lines.length && !/^#\s/.test(lines[i]); i++) if (/^\s*[-*]\s+\[[ xX]\]/.test(lines[i])) at = i + 1;
    lines.splice(at, 0, `- [${cat === 'done' ? 'x' : ' '}] ${line}`);
    writeAtomic(to.file, lines.join('\n'));
    done({ key, card: to.id, summary: `할 일로 넣음 · ${to.title}`, outcome: { title: '할 일로 넣음', text: to.title }, verdict: { tone: 'ok', title: `'${short(to.title)}' 할 일로 넣었어요`, text: '줄을 체크하면 지라도 끝내요' } });
  }
  if (answer !== 'card') failWith(`모르는 답이에요: ${answer}`);
  const dir = boardDir(); fs.mkdirSync(dir, { recursive: true });
  const name = fileName(line); let f = path.join(dir, `${name}.md`), n = 2;
  while (fs.existsSync(f)) f = path.join(dir, `${name} (${n++}).md`);
  const id = `t${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 6)}`, status = CAT[cat] || 'todo';
  writeAtomic(f, `---\ntype: project\nid: ${id}\ntitle: ${yq(line)}\nstatus: ${status}\narea:\ndue:\nestimate:\ncreated: "${ymd()}"\n${status === 'done' ? `done_at: "${ymd()}"\n` : ''}---\n\n# 할 일\n\n# 완료 조건\n\n# 메모\n- 지라: [${key}](${BASE}/browse/${key})\n`);
  done({ key, card: id, summary: `새 카드 · ${line}`, outcome: { title: '카드 만듦', text: line }, verdict: { tone: 'ok', title: `단기 카드를 만들었어요(${KO[status]})` } });
}

failWith('명령은 assigned, transition, cards, sync, add예요');
