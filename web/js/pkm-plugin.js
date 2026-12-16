/* pkm 플러그인 규격 검사 — 브라우저와 Node가 함께 쓴다. 규격 문서: docs/PLUGIN.md
   플러그인은 선언형이다. 마크다운(매니페스트·워크플로우·프롬프트)과 선언한 스크립트만 받고, 화면에서 실행되는 코드는 받지 않는다. */
(function (root){
  const MD = typeof module !== 'undefined' && module.exports ? require('./pkm-md.js') : root.PKMMD;
  const SPEC = 1;
  const DIR = '_플러그인';
  const MODES = ['read', 'auto', 'full'];
  const AI = ['chat', 'agent'];
  const PANEL_HTML = /^panels\/[^/]+\.html$/;
  const DOC_EXT = /\.(md|json|ya?ml|txt)$/i, IMG_EXT = /\.(png|jpe?g|gif|webp)$/i, SCRIPT_EXT = /\.(mjs|cjs|js|sh|py)$/i;
  const LIMITS = { files: 200, file: 1024 * 1024, total: 5 * 1024 * 1024 };
  const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/, NAME_RE = /^[\w.-]{1,40}$/, KEY_RE = /^[a-z_][a-z0-9_]{0,40}$/, SECRET_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
  const SETTING_TYPES = ['text', 'lines', 'path', 'toggle', 'pairs'];
  const PAIR_CHECKS = ['regex', 'url'];
  /* pairs 설정의 두 칸: [{ label, placeholder, check(regex|url) }]. 값은 한 줄에 한 쌍, 두 칸을 탭으로 나눈 글 */
  const pairColumns = s => (Array.isArray(s.columns) ? s.columns : []).map(c => typeof c === 'string' ? { label: c } : c && typeof c === 'object' ? c : {})
    .map(c => ({ label: String(c.label || ''), placeholder: c.placeholder ? String(c.placeholder) : '', check: PAIR_CHECKS.includes(String(c.check)) ? String(c.check) : null }));
  const HOURS_RE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
  const ignored = p => p.split('/').some(s => s.startsWith('.')) || /(^|\/)(node_modules|__pycache__)\//.test(p);

  /* 워크플로우 문서: "## 이름" 아래 (설명 줄) "- [키] 단계명 · 종류 [when {단계.필드}] [in 폴더]: 내용" (종류 = manual | ask | script | ai | ai({단계.필드}) | agent(read|auto|full) | browser({단계.필드})). ask는 사람에게 글을 받는다(내용 = 예시 문구).
     ai({단계.필드})는 앞 스크립트 단계가 낸 그림 목록([{ path, mime }])을 AI에게 함께 보인다.
     browser는 브라우저 도구만 가진 에이전트 단계 — 괄호 안은 앞 스크립트 단계가 낸 옵션 객체({ vars, allow, files, tab })의 자리, 비우면 옵션 없음 */
  function parseWorkflows(text){
    const out = []; let cur = null, step = null;
    for (const line of String(text || '').split('\n')){
      const h = line.match(/^##\s+(.+?)\s*$/);
      if (h){ cur = { name: h[1], steps: [] }; out.push(cur); step = null; continue; }
      const ok = line.match(/^-\s+ok:\s*(.+?)\s*$/);   // 시작할 때 묻는 창의 확인 버튼 글자(첫 단계 앞에서만)
      if (ok && cur && !cur.steps.length){ cur.ok = ok[1].slice(0, 20); continue; }
      const m = line.match(/^-\s+\[([^\]]+)\]\s+(.+?)\s+·\s+(?:(manual|ask|script|ai|agent)(?:\((read|auto|full)\))?|(browser)(?:\(\s*(\{[^{}\s]+\})?\s*\))?|(ai)\(\s*(\{[^{}\s]+\})\s*\))(?:\s+when\s+(\{[^{}\s]+\}))?(?:\s+in\s+(\S+?))?\s*(?::\s*(.*))?$/);
      if (m && cur){ step = { key: m[1].trim(), name: m[2].trim(), kind: m[3] || m[5] || m[7], mode: m[4] || null, ...(m[5] ? { browser: m[6] || null } : {}), ...(m[7] ? { images: m[8] } : {}), when: m[9] || null, cwd: m[10] || null, body: (m[11] || '').trim() }; cur.steps.push(step); continue; }
      if (step && /^\s{2,}\S/.test(line)) step.body += (step.body ? '\n' : '') + line.trim();   // 두 칸 들여 쓴 줄은 앞 단계 내용에 이어 붙인다
      else if (cur && !cur.steps.length && line.trim() && !/^-\s/.test(line)) cur.note = (cur.note ? cur.note + ' ' : '') + line.trim();   // 단계 앞 줄은 설명 — 시작할 때 묻는 창에 보인다
    }
    return out;
  }

  /* 피드 문서: "## 이름" 아래 "- 키: 값" 줄. 키 = run(필수) · every(분) · days(weekdays|daily) · hours(09:00-18:00) · start(워크플로우) · start_mode(auto|button)
     · view(sections|inline|cards — inline이면 항목 자리에서 진행 상태를, cards면 항목마다 카드 한 장에 다 보이고 끝나면 사라진다) · reveal(cards에서 [이 kind 보기]를 누른 뒤에 보일 detail kind) · undo·undo_for(cards에서 끝난 뒤 토스트 [되돌리기]로 돌릴 워크플로우와 그 대상) · start_label(시작 버튼 글자) · sort(이름=키, 이름=-키 — 설명 아래 정렬 칩, 항목 sort[키]로 브라우저에서 정렬) · reask(yes — 항목 version이 바뀌면 내 확인을 기다리던 스크립트 단계를 다시 돌려 새로 묻는다) · search(검색 칸 안내 글 — 적으면 목록 위에 찾는 칸) · group(fold|open — 항목 group끼리 접는 묶음, open이면 펼쳐 둔다) · dismiss(yes — 확인하고 닫기) · leave(워크플로우 이름 — 누르면 그 항목을 바로 감춘다) · redo(yes — 저장 형식이 바뀌어 이전 것을 다시 정리할 목록. AI 호출(항목 cost 합)이 적으면 알아서 시작하고 많으면 먼저 묻는다) · count · notify(yes — 사이드바 알림) · empty. 다른 줄은 설명 */
  function parseFeeds(text){
    const out = []; let cur = null;
    for (const line of String(text || '').split('\n')){
      const h = line.match(/^##\s+(.+?)\s*$/);
      if (h){ cur = { name: h[1], description: '' }; out.push(cur); continue; }
      if (!cur) continue;
      const m = line.match(/^-\s+([a-z_]+):\s*(.*?)\s*$/);
      if (m) cur[m[1]] = m[2];
      else if (line.trim()) cur.description += (cur.description ? ' ' : '') + line.trim();
    }
    return out;
  }

  /* 검색·편집기 문서도 피드와 같은 꼴: "## 이름" 아래 "- 키: 값" 줄, 다른 줄은 설명 */
  const parseSearches = parseFeeds, parseEditors = parseFeeds, parseChats = parseFeeds, parseLinks = parseFeeds;
  const CHAT_SCOPES = ['profile', 'card', 'project', 'plugin'];
  /* 레인지 표 문서: "## 이름" 아래 설명·"- 키: 값"(pick · then · title · mark · rest · find · find_vs · note), "### 고를 것" 아래 줄들이 그 칸의 핸드 글(쉼표로 나눈 홀덤 표기).
     then이 있으면 두 번 고른다 — 고를 것 이름은 "첫째 / 둘째"(예: "### UTG / BTN") */
  function parseRanges(text){
    const out = []; let cur = null, spot = null;
    for (const line of String(text || '').split('\n')){
      const h = line.match(/^##\s+(.+?)\s*$/);
      if (h){ cur = { name: h[1], description: '', spots: [] }; out.push(cur); spot = null; continue; }
      if (!cur) continue;
      const sh = line.match(/^###\s+(.+?)\s*$/);
      if (sh){ spot = { name: sh[1], text: '' }; cur.spots.push(spot); continue; }
      if (spot){ if (line.trim()) spot.text += (spot.text ? ' ' : '') + line.trim(); continue; }
      const m = line.match(/^-\s+([a-z_]+):\s*(.*?)\s*$/);
      if (m) cur[m[1]] = m[2];
      else if (line.trim()) cur.description += (cur.description ? ' ' : '') + line.trim();
    }
    return out;
  }
  /* 홀덤 테이블 문서: "## 이름" 아래 설명·"- 키: 값"(blinds · stack · seats · strategy · bots · note) — 피드와 같은 꼴 */
  const parseTables = parseFeeds;
  const HOLDEM_NONE = ['x', 'b33', 'b66', 'b100', 'b150', 'ai'], HOLDEM_FACE = ['f', 'c', 'r66', 'r100', 'ai'], HOLDEM_FACING = ['none', '33', '66', '100', 'over', '*'];
  /* 홀덤 전략 JSON 검사 — 화면의 엔진(pkm-holdem.js)도 같은 검사를 쓴다. 돌려주는 값: 틀린 곳 글 목록 */
  function checkHoldemStrategy(js){
    const errors = [], e = m => { if (errors.length < 20) errors.push(m); };
    if (!js || typeof js !== 'object' || Array.isArray(js)) return ['전략이 JSON 객체가 아니에요'];
    const types = js.types && typeof js.types === 'object' ? js.types : {};
    if (!types.regular) e('types.regular(기본 전략)가 없어요');
    const walk = (o, at) => {
      if (typeof o === 'string'){ const r = parseHands(o); if (r.bad.length) e(`${at}: 읽지 못한 핸드 "${r.bad.slice(0, 4).join(', ')}"`); }
      else if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`);
    };
    for (const [id, t] of Object.entries(types)){
      if (!t || typeof t !== 'object' || !String(t.name || '').trim() || String(t.name).length > 12) { e(`types.${id}: name(12자까지)이 없어요`); continue; }
      if (t.base && !types[t.base]) e(`types.${id}: base "${t.base}" 유형이 없어요`);
      walk(t.preflop || {}, `types.${id}.preflop`);
      for (const [k, v] of Object.entries(t.post || {})) if (k !== 'call_floor' && !(typeof v === 'number' && v >= 0)) e(`types.${id}.post.${k}: 0 이상 숫자예요`);
    }
    walk((js.exploit || {}).ranges || {}, 'exploit.ranges');
    const post = js.postflop && typeof js.postflop === 'object' ? js.postflop : {};
    if (!Object.keys(post).length) e('postflop 표가 없어요');
    for (const [k, d] of Object.entries(post)){
      const p = k.split('|');
      if (p.length !== 6){ e(`postflop "${k}": 키는 스트리트|IP·OOP|SPR|팟|버킷|상대 액션 여섯 칸이에요`); continue; }
      if (!/^(\*|(10|[1-9])(-(10|[1-9]))?)d?$/.test(p[4])) e(`postflop "${k}": 버킷은 1~10, "3-5", "*"(끝에 d는 드로우일 때만)예요`);
      const faces = p[5].split('/');
      if (faces.some(f => !HOLDEM_FACING.includes(f))) e(`postflop "${k}": 상대 액션은 ${HOLDEM_FACING.join(' ')}예요`);
      const acts = faces.includes('none') ? HOLDEM_NONE : faces.includes('*') ? [...HOLDEM_NONE, ...HOLDEM_FACE] : HOLDEM_FACE;
      if (!d || typeof d !== 'object' || !Object.keys(d).length) e(`postflop "${k}": 행동 확률이 없어요`);
      else for (const [a, v] of Object.entries(d)){
        if (!(typeof v === 'number' && v >= 0)) e(`postflop "${k}": ${a} 확률이 0 이상 숫자가 아니에요`);
        else if (!acts.includes(a)) e(`postflop "${k}": ${a}는 ${faces.includes('none') ? '벳이 없을 때' : '벳을 받았을 때'} 행동이 아니에요(${acts.join(' ')})`);
      }
    }
    const b = js.equity && js.equity.buckets;
    if (b != null && !(Array.isArray(b) && b.length === 9 && b.every((x, i) => typeof x === 'number' && x > 0 && x < 1 && (!i || x > b[i - 1])))) e('equity.buckets는 0~1 사이로 커지는 숫자 9개예요(버킷 10단계의 경계)');
    return errors;
  }
  /* 홀덤 핸드 표기 → 169칸 중 든 칸. "66+" "AKs" "A2s+"(높은 패 고정, 낮은 패를 그 아래까지) "KTo+" "A5s-A2s" "99-66" "AK"(s·o 둘 다).
     hands: ['AA', 'AKs', …], combos: 조합 수(페어 6 · 수딧 4 · 오프 12, 전체 1326), bad: 읽지 못한 조각 */
  const RANKS = 'AKQJT98765432', HAND_COMBOS = 1326;
  function parseHands(text){
    const set = new Set(), bad = [], ix = c => RANKS.indexOf(c);
    const add = (a, b, t) => { if (a === b) set.add(RANKS[a] + RANKS[a]); else for (const k of t ? [t] : ['s', 'o']) set.add(RANKS[Math.min(a, b)] + RANKS[Math.max(a, b)] + k); };
    for (const raw of String(text || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean)){
      const tok = raw.replace(/^([akqjt2-9]{2})/i, m => m.toUpperCase()).replace(/-([akqjt2-9]{2})/i, m => m.toUpperCase()).replace(/[SO]/g, m => m.toLowerCase());
      const m = tok.match(/^([AKQJT2-9])([AKQJT2-9])([so])?(?:(\+)|-([AKQJT2-9])([AKQJT2-9])([so])?)?$/);
      if (!m){ bad.push(raw); continue; }
      const a = ix(m[1]), b = ix(m[2]), t = m[3] || '';
      if (a > b || (a === b && t)){ bad.push(raw); continue; }   // 높은 패를 앞에, 페어에는 s·o를 붙이지 않는다
      if (m[5]){
        const c = ix(m[5]), d = ix(m[6]);
        if ((m[7] || '') !== t || (a === b ? c !== d : c !== a || d <= c)){ bad.push(raw); continue; }
        if (a === b) for (let i = Math.min(a, c); i <= Math.max(a, c); i++) add(i, i);
        else for (let i = Math.min(b, d); i <= Math.max(b, d); i++) add(a, i, t);
      } else if (m[4]){
        if (a === b) for (let i = 0; i <= a; i++) add(i, i);
        else for (let i = a + 1; i <= b; i++) add(a, i, t);
      } else add(a, b, t);
    }
    const hands = [...set], combos = hands.reduce((n, h) => n + (h.length === 2 ? 6 : h[2] === 's' ? 4 : 12), 0);
    return { hands, combos, bad };
  }
  /* 목록 항목의 그래프(chart) — 시간에 따라 변한 값 한 줄(선 하나). points는 숫자나 { t(ISO 시각), v(값) } 2~200개. 꼴이 틀리면 null(그리지 않는다).
     lines: 그 값과 견줄 기준선 3개까지 — { label, values: 점마다 하나(없으면 null) }. 값이 그 선을 넘었는지 보려는 것(예: 매수 조건 값).
     zero: false면 세로축에 0을 넣지 않는다(값의 범위만 — 가격처럼 0에서 먼 값) */
  function normChart(c){
    if (!c || typeof c !== 'object' || !Array.isArray(c.points)) return null;
    const raw = c.points.slice(0, 200);
    const points = raw.map(p => typeof p === 'number' ? { t: null, v: p } : p && typeof p === 'object' && p.v != null && p.v !== '' ? { t: p.t && !Number.isNaN(Date.parse(p.t)) ? new Date(p.t).toISOString() : null, v: Number(p.v) } : null).filter(p => p && Number.isFinite(p.v));
    if (points.length < 2) return null;
    // 기준선은 점과 자리가 맞아야 한다 — 버린 점이 있으면 어긋나므로 선도 버린다
    const lines = points.length !== raw.length ? [] : (Array.isArray(c.lines) ? c.lines : []).slice(0, 3)
      .map(l => l && Array.isArray(l.values) && l.values.length === c.points.length ? { label: String(l.label || '').slice(0, 30), values: l.values.slice(0, 200).map(v => v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)) } : null)
      .filter(l => l && l.values.some(v => v != null));
    return { label: String(c.label || '').slice(0, 40), unit: String(c.unit || '').slice(0, 8), signed: c.signed === true, ...(c.zero === false ? { zero: false } : {}), points, ...(lines.length ? { lines } : {}) };
  }
  /* 목록 항목 아래 펼치는 줄(fold) — { label, open, rows:[{ text, parts, sub, tone }] }. parts가 있으면 그 조각으로 그리고 text는 화면 읽기용. 줄은 10개까지, 줄이 없으면 null(그리지 않는다).
     text 200자·sub 200자·label 40자. tone은 up|down(손익 색)만. open: true면 처음에 펼쳐 둔다(사람이 접으면 그 브라우저에 기억) */
  /* 줄 조각(parts) — 글 대신 짧은 조각으로 한 줄을 그릴 때: '글'(30자) | { tag: '짧은 표시'(8자), mark } | { cards: 'Ah 8c'(카드 1~7장), mark }.
     cards는 카드 칩(숫자+무늬), tag는 작은 알약, mark: true면 강조(예: 내 패). 꼴이 틀린 조각은 버림 */
  const CARD_RE = /^([2-9TJQKA][shdc])(\s+[2-9TJQKA][shdc]){0,6}$|^\?\?$/;
  function normParts(a){
    if (!Array.isArray(a)) return null;
    const out = a.slice(0, 16).map(x => typeof x === 'string' ? (x.trim() ? x.trim().slice(0, 30) : null)
      : x && typeof x === 'object' && typeof x.cards === 'string' && CARD_RE.test(x.cards.trim()) ? { cards: x.cards.trim().replace(/\s+/g, ' '), ...(x.mark === true ? { mark: true } : {}) }
      : x && typeof x === 'object' && String(x.tag ?? '').trim() ? { tag: String(x.tag).trim().slice(0, 8), ...(x.mark === true ? { mark: true } : {}) } : null).filter(Boolean);
    return out.length ? out : null;
  }
  function normFold(f){
    if (!f || typeof f !== 'object' || !Array.isArray(f.rows)) return null;
    // 줄의 to·feed·fold 는 숫자 칸(stats)과 같은 뜻 — 줄이 버튼이 되어 누르면 그 항목(의 펼치는 줄)으로
    const go = r => { const to = String(r.to ?? '').trim().slice(0, 200), feed = to ? String(r.feed ?? '').trim().slice(0, 60) : ''; return to ? { to, ...(feed ? { feed } : {}), ...(r.fold === true ? { fold: true } : {}) } : {}; };
    const rows = f.rows.slice(0, 10).map(r => r && typeof r === 'object' && String(r.text ?? '').trim() ? { text: String(r.text).trim().slice(0, 200), ...(normParts(r.parts) ? { parts: normParts(r.parts) } : {}), ...(String(r.sub ?? '').trim() ? { sub: String(r.sub).trim().slice(0, 200) } : {}), ...(['up', 'down'].includes(r.tone) ? { tone: r.tone } : {}), ...go(r) } : null).filter(Boolean);
    if (!rows.length) return null;
    return { label: String(f.label || '').trim().slice(0, 40) || `${rows.length}줄 더 보기`, ...(f.open === true ? { open: true } : {}), rows };
  }
  /* 목록 항목의 숫자 칸(stats) — [{ label, value, sub, bar, to }] 12개까지. 줄글 대신 한눈에 보는 칸(예: 결과·운·운 빼면·스틸).
     label 14자·value 16자·sub 30자. bar는 -1~1(0 기준 좌우 막대, 양수 오른쪽·음수 왼쪽) — 칸끼리 크기를 견주는 그림이라 뜻은 value 글로도 적는다.
     to: 같은 목록의 다른 항목 id(200자) — 있으면 칸이 버튼이 되어 누르면 그 항목으로 스크롤(예: 맨 위 요약 칸 → 그 테이블).
     feed: to 가 같은 플러그인의 다른 목록 항목이면 그 목록 이름(60자). fold: true 면 그 항목의 펼치는 줄(fold)을 열고 거기로 */
  function normStats(a){
    if (!Array.isArray(a)) return null;
    const out = a.slice(0, 12).map(x => {
      if (!x || typeof x !== 'object') return null;
      const label = String(x.label ?? '').trim().slice(0, 14), value = String(x.value ?? '').trim().slice(0, 16);
      if (!label || !value) return null;
      const b = x.bar == null || x.bar === '' ? NaN : Number(x.bar), to = String(x.to ?? '').trim().slice(0, 200);
      const feed = to ? String(x.feed ?? '').trim().slice(0, 60) : '';
      return { label, value, ...(String(x.sub ?? '').trim() ? { sub: String(x.sub).trim().slice(0, 30) } : {}), ...(Number.isFinite(b) ? { bar: Math.max(-1, Math.min(1, b)) } : {}), ...(to ? { to } : {}), ...(feed ? { feed } : {}), ...(to && x.fold === true ? { fold: true } : {}) };
    }).filter(Boolean);
    return out.length ? out : null;
  }
  /* 목록 항목의 사람 줄(people) — [{ name, initial, value, sub, badge, tone, muted, detail }] 20명까지(가로로 밀어 봄). 동그란 프로필(머리글자)에 값·보조 글·작은 배지.
     name 20자·initial 2자(없으면 이름 첫 글자)·value 12자·sub 16자·badge 8자. tone(up|down)은 프로필 테두리 색 — 뜻은 value 부호로도.
     muted: 흐리게(예: 떠난 사람). detail: 누르면 줄 아래에 펼치는 상세 { stats: (stats 와 같은 꼴), lines: [글 140자] 8줄 } */
  function normPeople(a){
    if (!Array.isArray(a)) return null;
    const t = (v, n) => String(v ?? '').trim().slice(0, n);
    const out = a.slice(0, 20).map(x => {
      if (!x || typeof x !== 'object' || !t(x.name, 20)) return null;
      const name = t(x.name, 20), d = x.detail && typeof x.detail === 'object' ? x.detail : null;
      const detail = d ? { ...(normStats(d.stats) ? { stats: normStats(d.stats) } : {}), ...(Array.isArray(d.lines) && d.lines.some(l => t(l, 140)) ? { lines: d.lines.map(l => t(l, 140)).filter(Boolean).slice(0, 8) } : {}) } : null;
      return { name, initial: t(x.initial, 2) || Array.from(name)[0], ...(t(x.value, 12) ? { value: t(x.value, 12) } : {}), ...(t(x.sub, 16) ? { sub: t(x.sub, 16) } : {}), ...(t(x.badge, 8) ? { badge: t(x.badge, 8) } : {}), ...(['up', 'down'].includes(x.tone) ? { tone: x.tone } : {}),
        ...(x.muted === true ? { muted: true } : {}), ...(detail && Object.keys(detail).length ? { detail } : {}) };
    }).filter(Boolean);
    return out.length ? out : null;
  }
  /* 그래프 자리 — 0~1 좌표(y는 위가 0). 가로는 시각(모든 점에 t가 있고 뒤로 가지 않을 때), 아니면 순서.
     세로는 0을 포함한다(손익처럼 0이 기준인 값). zero: false면 값과 기준선의 범위만(위아래 8% 여유) — 이때 zero는 null */
  function chartGeom(chart){
    const p = chart.points, ts = p.map(q => q.t ? Date.parse(q.t) : NaN), timed = ts.every((t, i) => Number.isFinite(t) && (!i || t >= ts[i - 1])) && ts[ts.length - 1] > ts[0];
    const vs = p.map(q => q.v), min = Math.min(...vs), max = Math.max(...vs), all = [...vs, ...(chart.lines || []).flatMap(l => l.values.filter(v => v != null))];
    const free = chart.zero === false, lo0 = Math.min(...all), hi0 = Math.max(...all), pad = free ? (hi0 - lo0 || Math.abs(hi0) || 1) * 0.08 : 0;
    const lo = free ? lo0 - pad : Math.min(0, lo0), hi = free ? hi0 + pad : Math.max(0, hi0), span = hi - lo || 1;
    const pts = p.map((q, i) => ({ x: timed ? (ts[i] - ts[0]) / (ts[ts.length - 1] - ts[0]) : i / (p.length - 1), y: (hi - q.v) / span }));
    return { timed, min, max, zero: free ? null : hi / span, pts, lines: (chart.lines || []).map(l => l.values.map((v, i) => v == null ? null : { x: pts[i].x, y: (hi - v) / span })) };
  }
  const startsOf = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
  /* 정렬: "마감 임박=deadline, 상금 큰=-prize" → [{ label, key, desc }]. 값은 항목 vars[key]에서 읽는다. 틀린 조각은 bad에 */
  const sortsOf = v => startsOf(v).map(x => { const m = x.match(/^(.{1,12}?)\s*=\s*(-?)([a-z_][a-z0-9_]{0,40})$/); return m ? { label: m[1].trim(), key: m[3], desc: !!m[2] } : { bad: x }; });
  const reOk = v => { try { new RegExp(v); return true; } catch { return false; } };
  const LOGINS_MAX = 6;
  const httpsUrl = v => { try { return new URL(String(v)).protocol === 'https:' && String(v).length <= 500; } catch { return false; } };
  /* 편집기 고를 값: "진행상태=진행 예정|진행중|중단됨|진행 완료; 하이라이트=체크|없음" → { 진행상태: [...], 하이라이트: [...] } */
  function parseChoices(v){
    const out = {};
    for (const part of String(v || '').split(';')){ const m = part.match(/^\s*([^=]+?)\s*=\s*(.+?)\s*$/); if (m) out[m[1]] = m[2].split('|').map(x => x.trim()).filter(Boolean); }
    return out;
  }
  /* 체크인 점검 규칙: 한 줄에 "정규식<탭>안내" 또는 "정규식 → 안내". #으로 시작하는 줄·빈 줄은 건너뛴다 */
  function parseLintRules(text){
    return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(line => {
      const m = line.match(/^(.+?)\t+\s*(.+)$/) || line.match(/^(.+?)\s+(?:→|->)\s+(.+)$/);
      if (!m) return { line, bad: '"정규식 → 안내" 꼴이 아니에요' };
      if (!reOk(m[1])) return { line, bad: '정규식이 맞지 않아요' };
      return { line, re: m[1], msg: m[2] };
    });
  }

  /* 퀵링크 규칙: 한 줄에 "정규식<탭>주소"(pairs 설정이 저장하는 꼴) 또는 "정규식 → 주소"(->도 됨). 주소의 $&·$1~$9는 맞은 글자로 바뀐다. 설정 자리({rules})는 검사하지 않는다(값은 설치 뒤 채운다) */
  function parseLinkRules(text){
    return String(text || '').split(/\r?\n|\\n/).map(l => l.trim()).filter(Boolean).map(line => {
      if (/^\{[a-z_][a-z0-9_]*\}$/.test(line)) return { line, setting: line.slice(1, -1) };
      const m = line.match(/^(.+?)\t+\s*(\S+)$/) || line.match(/^(.+?)\s+(?:→|->)\s+(\S+)$/);
      if (!m) return { line, bad: '"정규식 → 주소" 꼴이 아니에요' };
      if (!reOk(m[1])) return { line, bad: '정규식이 맞지 않아요' };
      if (!/^https?:\/\//.test(m[2])) return { line, bad: '주소는 http(s)://로 시작해요' };
      return { line, re: m[1], url: m[2] };
    });
  }

  /* files: [{ path, size, text? }] — text는 문서·스크립트만. 돌려주는 값: { ok, manifest, workflows, scripts, errors, warnings } */
  function validate(files){
    const errors = [], warnings = [], err = m => errors.push(m), warn = m => warnings.push(m);
    const list = files.filter(f => !ignored(f.path));
    const byPath = Object.fromEntries(list.map(f => [f.path, f]));
    if (list.length > LIMITS.files) err(`파일이 너무 많아요(${LIMITS.files}개까지)`);
    if (list.reduce((n, f) => n + (f.size || 0), 0) > LIMITS.total) err('플러그인 전체가 5MB를 넘어요');
    for (const f of list) if ((f.size || 0) > LIMITS.file) err(`${f.path}: 1MB를 넘어요`);

    const mf = byPath['plugin.md'];
    if (!mf){ err('plugin.md가 없어요'); return { ok: false, manifest: null, workflows: [], scripts: [], errors, warnings }; }
    const doc = MD.parseDoc(mf.text || ''), fm = doc.fm || {};
    if (fm.pkm_plugin !== SPEC) err(`pkm_plugin이 ${SPEC}이어야 해요(지금 ${fm.pkm_plugin ?? '없음'})`);
    if (!ID_RE.test(String(fm.id || ''))) err('id는 소문자·숫자·-로 2~41자예요');
    if (!fm.name) err('name이 없어요');
    if (!/^\d+\.\d+\.\d+/.test(String(fm.version || ''))) err('version은 1.2.3 형식이에요');
    // data_format — 플러그인이 저장하는 결과의 형식 번호. 템플릿·프롬프트·저장 꼴이 바뀌면 올린다. 스크립트는 {data_format}으로 받아 옛 형식을 가린다(목록 redo: yes)
    const dataFormat = fm.data_format == null ? null : Number(fm.data_format);
    if (dataFormat != null && !(Number.isInteger(dataFormat) && dataFormat >= 1 && dataFormat <= 9999)) err('data_format은 1~9999 정수예요');

    const perm = fm.permissions || {};
    const ai = Array.isArray(perm.ai) ? perm.ai.map(String) : [];
    for (const a of ai) if (!AI.includes(a)) err(`permissions.ai에 모르는 값: ${a}`);
    const mode = perm.agent_mode == null ? 'read' : String(perm.agent_mode);
    if (!MODES.includes(mode)) err(`permissions.agent_mode는 ${MODES.join(', ')}`);
    const scripts = (Array.isArray(perm.scripts) ? perm.scripts : []).map(String);
    for (const s of scripts) if (!NAME_RE.test(s)) err(`permissions.scripts 이름 형식이 맞지 않아요: ${s}`);
    const bundled = (Array.isArray(perm.bundled) ? perm.bundled : []).map(String);
    if (perm.browser != null && typeof perm.browser !== 'boolean') err('permissions.browser는 true나 false예요');
    const browser = perm.browser === true;   // 에이전트가 이 컴퓨터의 브라우저(로그인이 남는 전용 프로필)를 쓴다
    if (browser && !ai.includes('agent')) err('permissions.browser를 쓰려면 permissions.ai에 agent가 있어야 해요');
    const secretsDecl = (Array.isArray(perm.secrets) ? perm.secrets : []).map(x => typeof x === 'string' ? { name: x } : x && typeof x === 'object' ? x : {});
    for (const x of secretsDecl) if (!SECRET_RE.test(String(x.name || ''))) err(`permissions.secrets 이름은 영문 대문자·숫자·_예요: ${x.name || JSON.stringify(x)}`);
    const secrets = secretsDecl.filter(x => SECRET_RE.test(String(x.name || ''))).map(x => ({ name: String(x.name), label: String(x.label || x.name), hint: x.hint ? String(x.hint) : '', url: /^https:\/\//.test(String(x.url || '')) ? String(x.url) : '', ...(x.optional === true ? { optional: true } : {}), ...(x.plain === true ? { plain: true } : {}) }));   // optional: 그 기능을 쓸 때만 넣는 값 — 비어도 '준비가 남았어요'에 세지 않는다. plain: 계정 이름처럼 비밀이 아닌 값 — 스크립트 출력에서 가리지 않는다
    for (const b of bundled){
      if (!/^scripts\//.test(b) || !SCRIPT_EXT.test(b) || b.split('/').includes('..')) err(`가져오는 스크립트는 scripts/ 아래 .mjs·.js·.sh·.py여야 해요: ${b}`);
      else if (!byPath[b]) err(`선언한 스크립트 파일이 없어요: ${b}`);
    }
    const settings = (Array.isArray(fm.settings) ? fm.settings : []).filter(x => x && typeof x === 'object');
    for (const s of settings){
      if (!KEY_RE.test(String(s.key || '')) || !s.label) err(`settings 항목에는 key(영문 소문자)와 label이 있어야 해요: ${JSON.stringify(s)}`);
      if (s.type != null && !SETTING_TYPES.includes(String(s.type))) err(`settings ${s.key}: type은 ${SETTING_TYPES.join(', ')}`);
      if (s.type === 'pairs' && (pairColumns(s).length !== 2 || pairColumns(s).some(c => !c.label))) err(`settings ${s.key}: pairs는 columns에 label이 있는 칸 두 개를 적어요`);
    }
    const collects = fm.collects && typeof fm.collects === 'object' ? { tag: fm.collects.tag ? String(fm.collects.tag) : null, area: fm.collects.area ? String(fm.collects.area) : null } : null;
    // 브라우저 로그인 — 미리 로그인해 둘 곳. 화면이 [로그인하러 가기]로 그 주소를 pkm 전용 브라우저에 연다(로그인 여부는 보지 않는다)
    if (fm.logins != null && !Array.isArray(fm.logins)) err('logins는 { name, url } 목록이에요');
    const loginsDecl = Array.isArray(fm.logins) ? fm.logins : [];
    if (loginsDecl.length && !browser) err('logins를 쓰려면 permissions.browser: true가 있어야 해요');
    if (loginsDecl.length > LOGINS_MAX) err(`logins는 ${LOGINS_MAX}개까지예요`);
    const loginOk = x => !!x && typeof x === 'object' && !!String(x.name || '').trim() && String(x.name).length <= 20 && httpsUrl(x.url);
    for (const x of loginsDecl) if (!loginOk(x)) err(`logins 항목은 name(20자까지)과 https:// 주소(url)예요: ${JSON.stringify(x)}`);
    const logins = loginsDecl.filter(loginOk).slice(0, LOGINS_MAX).map(x => ({ name: String(x.name).trim(), url: String(x.url) }));

    // 파일 종류 — 문서·이미지·선언한 스크립트만
    for (const f of list){
      if (DOC_EXT.test(f.path) || IMG_EXT.test(f.path) || PANEL_HTML.test(f.path)) continue;
      if (bundled.includes(f.path)) continue;
      err(SCRIPT_EXT.test(f.path) ? `permissions.bundled에 선언하지 않은 스크립트예요: ${f.path}` : `받을 수 없는 파일 종류예요: ${f.path}`);
    }

    // 워크플로우 — 단계가 선언한 권한 안에 있는지
    const workflows = [];
    for (const f of list.filter(f => /^workflows\/[^/]+\.md$/.test(f.path))){
      for (const w of parseWorkflows(f.text)){
        workflows.push({ ...w, file: f.path });
        for (const s of w.steps){
          const where = `${f.path} › ${w.name} › [${s.key}]`;
          if (s.kind === 'script'){
            const ref = s.body.split(/\s+/)[0] || '';
            if (/^scripts\//.test(ref) ? !bundled.includes(ref) : !scripts.includes(ref)) err(`${where}: 선언하지 않은 스크립트 "${ref}"`);
          }
          if ((s.kind === 'ai' || s.kind === 'agent') && !ai.includes(s.kind === 'ai' ? 'chat' : 'agent')) err(`${where}: permissions.ai에 ${s.kind === 'ai' ? 'chat' : 'agent'}가 없어요`);
          if (s.kind === 'agent' && MODES.indexOf(s.mode || 'read') > MODES.indexOf(mode)) err(`${where}: 에이전트 모드 ${s.mode}가 상한 ${mode}보다 높아요`);
          if (s.kind === 'browser'){
            if (!browser) err(`${where}: browser 단계를 쓰려면 permissions.browser: true가 있어야 해요`);
            if (!ai.includes('agent')) err(`${where}: browser 단계를 쓰려면 permissions.ai에 agent가 있어야 해요`);
            if (s.cwd) err(`${where}: browser 단계에는 in 폴더를 쓰지 않아요(브라우저 도구만 써요)`);
            // 옵션(내 정보·갈 수 있는 곳·올릴 파일)은 승인한 스크립트가 낸 값만 — AI가 낸 값으로 정하지 않는다
            const from = s.browser && w.steps.slice(0, w.steps.indexOf(s)).find(z => z.key === s.browser.slice(1, -1).split('.')[0]);
            if (s.browser && (!s.browser.includes('.') || !from || from.kind !== 'script')) err(`${where}: browser(${s.browser})는 앞 스크립트 단계의 결과({단계.필드})여야 해요`);
          }
          if (s.images){   // 그림도 승인한 스크립트가 낸 값만
            const from = w.steps.slice(0, w.steps.indexOf(s)).find(z => z.key === s.images.slice(1, -1).split('.')[0]);
            if (!s.images.includes('.') || !from || from.kind !== 'script') err(`${where}: ai(${s.images})는 앞 스크립트 단계의 결과({단계.필드})여야 해요`);
          }
          if (['ai', 'agent', 'browser'].includes(s.kind) && /^prompts\/\S+\.md$/.test(s.body) && !byPath[s.body]) err(`${where}: 프롬프트 파일이 없어요 ${s.body}`);
          if (!['manual', 'ask'].includes(s.kind) && !s.body) err(`${where}: 내용이 비어 있어요`);
          if (s.when && !w.steps.slice(0, w.steps.indexOf(s)).some(z => z.key === s.when.slice(1, -1).split('.')[0])) err(`${where}: when의 ${s.when}는 앞 단계 결과여야 해요`);
        }
      }
    }
    // 피드 — 주기적으로 가져올 목록. 실행하는 것은 선언한 스크립트뿐이다
    const feeds = [];
    for (const f of list.filter(f => /^feeds\/[^/]+\.md$/.test(f.path))){
      for (const d of parseFeeds(f.text)){
        const where = `${f.path} › ${d.name}`, ref = String(d.run || '').split(/\s+/)[0];
        if (!ref) err(`${where}: run이 없어요`);
        else if (!bundled.includes(ref)) err(`${where}: permissions.bundled에 선언하지 않은 스크립트 "${ref}"`);
        const every = d.every == null ? 60 : Number(String(d.every).replace(/분$/, ''));
        if (!(every >= 1 && every <= 1440)) err(`${where}: every는 1~1440분이에요`);
        const live = d.live == null ? null : Number(String(d.live).replace(/초$/, ''));
        if (live != null && !(Number.isInteger(live) && live >= 10 && live <= 300)) err(`${where}: live는 10~300초예요`);
        if (d.stream != null && (d.stream !== 'yes' || !live)) err(`${where}: stream은 yes만, live와 함께 써요(흘려보내기를 못 쓸 때 live 주기로 가져와요)`);
        if (d.days && !['weekdays', 'daily'].includes(d.days)) err(`${where}: days는 weekdays 또는 daily`);
        if (d.hours && !HOURS_RE.test(d.hours)) err(`${where}: hours는 09:00-18:00 형식이에요`);
        if (d.start_mode && !['auto', 'button'].includes(d.start_mode)) err(`${where}: start_mode는 auto 또는 button`);
        if (d.auto_scope && (d.auto_scope !== 'all' || d.start_mode !== 'auto')) err(`${where}: auto_scope는 all만, start_mode: auto와 함께 써요`);
        if (d.history && d.view !== 'inline') err(`${where}: history는 view: inline과 함께 써요`);
        const starts = startsOf(d.start);   // "실행, 멈추기" — 항목마다 버튼 하나씩, 첫 번째가 주 버튼
        const leave = startsOf(d.leave);   // 누르면 그 항목을 바로 감출 워크플로우(예: 도움 안 돼요)
        if (leave.some(w => !starts.includes(w))) err(`${where}: leave에는 start에 적은 워크플로우만 써요`);
        if (leave.length && (d.view === 'inline' || d.view === 'cards')) err(`${where}: leave는 view: inline·cards와 함께 쓰지 않아요`);
        for (const w of starts) if (!workflows.some(x => x.name === w)) err(`${where}: 워크플로우 "${w}"가 없어요`);
        if (d.view && !['inline', 'sections', 'cards'].includes(d.view)) err(`${where}: view는 inline·sections·cards 중 하나`);
        if (['inline', 'cards'].includes(d.view) && !d.start) err(`${where}: view: ${d.view}은 start와 함께 써요`);
        if (d.reveal && d.view !== 'cards') err(`${where}: reveal은 view: cards에서만 써요`);
        if (d.undo && !workflows.some(x => x.name === d.undo)) err(`${where}: undo 워크플로우 "${d.undo}"가 없어요`);
        if (d.undo && d.view !== 'cards') err(`${where}: undo는 view: cards에서만 써요`);
        for (const w of startsOf(d.undo_for)) if (!starts.includes(w)) err(`${where}: undo_for의 "${w}"는 start에 없어요`);
        if (d.controls && d.controls !== 'project') err(`${where}: controls는 project만 써요`);
        if (d.controls && d.view !== 'inline') err(`${where}: controls는 view: inline과 함께 써요`);
        if (d.inputs && startsOf(d.inputs).some(k => !KEY_RE.test(k))) err(`${where}: inputs는 변수 이름을 쉼표로 나눠요`);
        if (d.cards != null && (!KEY_RE.test(d.cards) || !d.start)) err(`${where}: cards는 id 또는 항목 vars의 키 이름 하나, start가 있는 목록에 써요`);   // 항목의 그 값으로 단기 카드를 찾아 잇는다
        if (d.on_card != null && !starts.includes(String(d.on_card).trim())) err(`${where}: on_card는 start에 적은 워크플로우 이름 하나예요`);   // 카드 상태가 바뀌면 그 카드에 이어진 항목(vars.card)에 시작할 워크플로우
        if (d.more && (d.more !== 'error' || d.view !== 'inline')) err(`${where}: more는 error만, view: inline과 함께 써요`);
        if (d.refresh && (d.refresh !== 'after' || !d.start)) err(`${where}: refresh는 after만, start가 있는 목록에 써요`);
        if (d.dismiss && d.dismiss !== 'yes') err(`${where}: dismiss는 yes만 써요`);
        if (d.dismiss && d.start) err(`${where}: dismiss는 start가 없는 목록에만 써요`);
        if (d.notify && !['yes', 'no', 'push'].includes(d.notify)) err(`${where}: notify는 yes·no·push 중 하나`);
        if (d.reask && (d.reask !== 'yes' || !d.start)) err(`${where}: reask는 yes만, start가 있는 목록에 써요`);
        if (d.redo && (d.redo !== 'yes' || !d.start || d.start_mode === 'auto')) err(`${where}: redo는 yes만, start가 있고 start_mode: auto가 아닌 목록에 써요(시작은 실행기가 AI 호출 수를 보고 정해요)`);
        if (d.redo && !/\{data_format\}/.test(String(d.run || ''))) warn(`${where}: redo 목록은 run에 {data_format}을 넘겨 옛 형식을 가리는 편이 좋아요`);
        const sorts = sortsOf(d.sort);
        for (const x of sorts.filter(x => x.bad)) err(`${where}: sort는 "이름=키" 또는 "이름=-키"(큰 것부터)를 쉼표로 이어 써요: ${x.bad}`);
        if (sorts.length > 4) err(`${where}: sort는 4개까지예요`);
        if (sorts.length && ['inline', 'cards'].includes(d.view)) err(`${where}: sort는 view: ${d.view}에서 쓰지 않아요(항목 자리가 고정이에요)`);
        if (d.tab != null && (!String(d.tab).trim() || String(d.tab).length > 20)) err(`${where}: tab은 탭 이름 20자까지예요`);   // 플러그인 화면에서 이 목록을 따로 볼 탭(없으면 첫 탭 '할 일')
        if (d.group && !['fold', 'open'].includes(d.group)) err(`${where}: group은 fold 또는 open`);
        if (d.group && (d.view === 'cards' || d.controls)) err(`${where}: group은 view: cards·controls와 함께 쓰지 않아요`);
        if (feeds.some(x => x.name === d.name)) err(`${where}: 피드 이름이 겹쳐요`);
        feeds.push({ name: d.name, file: f.path, description: d.description, run: String(d.run || ''), every: every || 60, ...(live ? { live } : {}), ...(d.stream === 'yes' && live ? { stream: true } : {}), days: d.days || 'daily', hours: d.hours || null,
          ...(d.tab ? { tab: String(d.tab).trim().slice(0, 20) } : {}), ...(d.group ? { group: d.group } : {}), start: starts[0] || null, starts, ...(leave.length ? { leave } : {}), start_mode: starts.length ? d.start_mode || 'button' : null, ...(d.auto_scope === 'all' ? { auto_scope: 'all' } : {}), ...(d.history && d.view === 'inline' ? { history: String(d.history).trim().slice(0, 20) } : {}), empty: d.empty || '', count: d.count || null, notify: ['yes', 'push'].includes(d.notify), ...(d.notify === 'push' ? { push: true } : {}), ...(d.redo === 'yes' ? { redo: 'yes' } : {}) });
      }
    }
    // 검색 — 찾기 화면에서 사람이 누를 때만. {q}가 찾는 말
    const searches = [];
    for (const f of list.filter(f => /^searches\/[^/]+\.md$/.test(f.path))){
      for (const d of parseSearches(f.text)){
        const where = `${f.path} › ${d.name}`, ref = String(d.run || '').split(/\s+/)[0];
        if (!ref) err(`${where}: run이 없어요`);
        else if (!bundled.includes(ref)) err(`${where}: permissions.bundled에 선언하지 않은 스크립트 "${ref}"`);
        if (!String(d.run || '').includes('{q}')) err(`${where}: run에 찾는 말 자리 {q}가 없어요`);
        const limit = d.limit == null ? 8 : Number(d.limit);
        if (!(limit >= 1 && limit <= 30)) err(`${where}: limit은 1~30이에요`);
        if (searches.some(x => x.name === d.name)) err(`${where}: 검색 이름이 겹쳐요`);
        searches.push({ name: d.name, file: f.path, description: d.description, run: String(d.run || ''), limit: limit || 8 });
      }
    }
    // 편집기 — 노트를 제목 줄 단위 칸으로 나눠 글자 수를 세며 고친다. 실행되는 것은 없다
    const editors = [];
    for (const f of list.filter(f => /^editors\/[^/]+\.md$/.test(f.path))){
      for (const d of parseEditors(f.text)){
        const where = `${f.path} › ${d.name}`;
        if (!d.note) err(`${where}: note(고칠 노트 제목)가 없어요`);
        if (!/^#{2,6}$/.test(String(d.block || ''))) err(`${where}: block은 ## ~ ###### 중 하나예요`);
        if (d.group && !/^#{1,5}$/.test(d.group)) err(`${where}: group은 # ~ ##### 중 하나예요`);
        for (const k of ['within', 'body_start', 'body_end', 'count', 'only']) if (d[k] && !reOk(d[k])) err(`${where}: ${k} 정규식이 맞지 않아요`);
        for (const k of ['title', 'body']) if (d[k] != null && d[k] !== '' && !(Number(d[k]) > 0)) err(`${where}: ${k}는 글자 수(숫자)예요`);
        if (d.combine != null && d.combine !== '' && !(Number(d.combine) > 0)) err(`${where}: combine은 글자 수(숫자)예요`);
        const choices = parseChoices(d.choices), check = parseChoices(d.check);
        for (const [k, v] of Object.entries({ ...choices, ...check })) if (v.length < 2) err(`${where}: ${k}의 고를 값은 |로 두 개 이상이에요`);
        for (const [k, v] of Object.entries(check)) if (v.length !== 2) err(`${where}: check ${k}는 "켬|끔" 두 값이에요`);
        if (editors.some(x => x.name === d.name)) err(`${where}: 편집기 이름이 겹쳐요`);
        const list_ = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
        editors.push({ name: d.name, file: f.path, description: d.description, note: String(d.note || ''), block: String(d.block || ''), group: d.group || null, within: d.within || null,
          title: d.title ? Number(d.title) : null, body: d.body ? Number(d.body) : null, body_start: d.body_start || null, body_end: d.body_end || null, count: d.count || null,
          fields: list_(d.fields), after: list_(d.after), only: d.only || null, choices, check, period: list_(d.period), combine: d.combine ? Number(d.combine) : null });
      }
    }
    // 체크인 — 편집기 두 개(주요 업무·과제)를 한 화면으로 묶어 제출 미리보기·점검·점수·카드에서 넣기를 더한다. 앱이 화면을 그리고 AI는 도구 없는 AI(chat)만 쓴다
    const checkins = [];
    for (const f of list.filter(f => /^checkins\/[^/]+\.md$/.test(f.path))){
      for (const d of parseFeeds(f.text)){
        const where = `${f.path} › ${d.name}`, ed = n => editors.find(x => x.name === n);
        if (!d.main || !ed(d.main)) err(`${where}: main(주요 업무 편집기 이름)이 이 플러그인 편집기에 없어요`);
        if (!d.tasks || !ed(d.tasks)) err(`${where}: tasks(과제 편집기 이름)가 이 플러그인 편집기에 없어요`);
        if (d.mirror && !reOk(d.mirror)) err(`${where}: mirror 정규식이 맞지 않아요`);
        const prompts = {};
        for (const k of ['style', 'lint', 'score', 'intake', 'polish']){
          if (!d[k]) continue;
          if (!/^prompts\/\S+\.md$/.test(d[k]) || !byPath[d[k]]) { err(`${where}: ${k} 프롬프트 파일이 없어요 ${d[k]}`); continue; }
          prompts[k] = String(byPath[d[k]].text || '');
        }
        if (['score', 'intake', 'polish'].some(k => d[k]) && !ai.includes('chat')) err(`${where}: score·intake·polish를 쓰려면 permissions.ai에 chat이 있어야 해요`);
        if (prompts.lint) for (const r of parseLintRules(prompts.lint)) if (r.bad) err(`${where}: lint 규칙 "${r.line}" — ${r.bad}`);
        const num = (k, dv) => { if (d[k] == null || d[k] === '') return dv; const n = Number(d[k]); if (!(n >= 1 && n <= 50)) err(`${where}: ${k}는 1~50이에요`); return n || dv; };
        if (checkins.some(x => x.name === d.name)) err(`${where}: 체크인 이름이 겹쳐요`);
        checkins.push({ name: d.name, file: f.path, description: d.description, main: String(d.main || ''), tasks: String(d.tasks || ''), mirror: d.mirror || null,
          rubric: d.rubric ? String(d.rubric) : null, form: d.form ? String(d.form) : null, rules: d.rules ? String(d.rules) : null, card: d.card ? String(d.card) : null,
          main_rec: num('main_rec', 3), main_max: num('main_max', 5), highlight_max: num('highlight_max', 3), prompts });
      }
    }
    // 채팅 — 오른쪽 아래 AI 챗봇 창(profile: 프로필 데이터 고치기, card: 단기 카드마다 세션). 앱이 화면을 그리고,
    // 에이전트는 pkm 서버와 같은 컴퓨터에 띄운 pkm-ai-server에서만 돈다(로컬 전용)
    const chats = [];
    for (const f of list.filter(f => /^chats\/[^/]+\.md$/.test(f.path))){
      for (const d of parseChats(f.text)){
        const where = `${f.path} › ${d.name}`, cmode = d.mode || 'auto';
        if (!CHAT_SCOPES.includes(d.scope)) err(`${where}: scope는 ${CHAT_SCOPES.join(' 또는 ')}예요`);
        if (!ai.includes('agent')) err(`${where}: permissions.ai에 agent가 없어요`);
        if (!MODES.includes(cmode)) err(`${where}: mode는 ${MODES.join(', ')}`);
        else if (MODES.indexOf(cmode) > MODES.indexOf(mode)) err(`${where}: 에이전트 모드 ${cmode}가 상한 ${mode}보다 높아요`);
        if (d.prompt && (!/^prompts\/\S+\.md$/.test(d.prompt) || !byPath[d.prompt])) err(`${where}: 프롬프트 파일이 없어요 ${d.prompt}`);
        if (chats.some(x => x.scope === d.scope)) err(`${where}: scope ${d.scope} 채팅이 이미 있어요`);
        chats.push({ name: d.name, file: f.path, description: d.description, scope: d.scope, mode: cmode, prompt: d.prompt || null, cwd: d.cwd || null, label: d.label || null });
      }
    }
    // 퀵링크 — 카드 제목 맨 앞이 규칙의 정규식에 맞으면 그 부분을 링크로 그린다. 실행되는 것은 없다
    const links = [];
    for (const f of list.filter(f => /^links\/[^/]+\.md$/.test(f.path))){
      for (const d of parseLinks(f.text)){
        const where = `${f.path} › ${d.name}`;
        if (!d.rules) err(`${where}: rules(링크 규칙)가 없어요`);
        else for (const r of parseLinkRules(d.rules)) if (r.bad) err(`${where}: 규칙 "${r.line}" — ${r.bad}`);
        if (links.some(x => x.name === d.name)) err(`${where}: 퀵링크 이름이 겹쳐요`);
        links.push({ name: d.name, file: f.path, description: d.description, rules: String(d.rules || '') });
      }
    }
    // 레인지 표 — 고를 것(포지션) 하나를 고르면 그 핸드 레인지를 13×13 표로 그린다. 실행되는 것은 없다
    const ranges = [];
    for (const f of list.filter(f => /^ranges\/[^/]+\.md$/.test(f.path))){
      for (const d of parseRanges(f.text)){
        const where = `${f.path} › ${d.name}`;
        const two = d.then != null, max = two ? 100 : 12;
        if (!d.spots.length) err(`${where}: 고를 것이 없어요("### 이름" 아래에 핸드를 적어 주세요)`);
        if (d.spots.length > max) err(`${where}: 고를 것은 ${max}개까지예요`);
        for (const k of ['pick', 'then', 'mark', 'rest', 'find']) if (d[k] != null && (!String(d[k]).trim() || String(d[k]).length > 12)) err(`${where}: ${k}는 12자까지예요`);
        if (d.find_vs != null && (!two || d.find == null || String(d.find_vs).trim() !== '첫째')) err(`${where}: find_vs는 then과 find가 있을 때 '첫째'로만 써요(첫째가 먼저 한 자리, 둘째가 내 자리)`);
        if (d.title != null && (!two || String(d.title).length > 40 || !String(d.title).includes('{a}') || !String(d.title).includes('{b}'))) err(`${where}: title은 then이 있을 때만, {a}와 {b}를 넣어 40자까지예요`);
        const spots = d.spots.map(sp => {
          const r = parseHands(sp.text), parts = sp.name.split(/\s*\/\s*/).map(x => x.trim());
          if (two && (parts.length !== 2 || !parts[0] || !parts[1])) err(`${where}: "${sp.name}" — then이 있으면 이름은 "첫째 / 둘째" 꼴이에요`);
          else if ((two ? parts : [sp.name]).some(x => x.length > 12)) err(`${where}: "${sp.name}" 이름은 12자까지예요`);
          if (!sp.text) err(`${where} › ${sp.name}: 핸드가 없어요`);
          if (r.bad.length) err(`${where} › ${sp.name}: 읽지 못한 핸드 "${r.bad.slice(0, 5).join(', ')}"`);
          return { name: two ? parts.join(' / ') : sp.name, ...(two ? { a: parts[0] || '', b: parts[1] || '' } : {}), text: sp.text.split(/[,\n]/).map(x => x.trim()).filter(Boolean).join(', ') };
        });
        for (const n of new Set(spots.map(x => x.name))) if (spots.filter(x => x.name === n).length > 1) err(`${where}: "${n}" 이름이 겹쳐요`);
        if (two){ const as = [...new Set(spots.map(x => x.a))]; if (as.length > 12 || as.some(a => spots.filter(x => x.a === a).length > 12)) err(`${where}: 고를 것은 단계마다 12개까지예요`); }
        if (ranges.some(x => x.name === d.name)) err(`${where}: 레인지 표 이름이 겹쳐요`);
        ranges.push({ name: d.name, file: f.path, description: d.description, pick: d.pick ? String(d.pick).trim() : '고르기', ...(two ? { then: String(d.then).trim(), title: d.title ? String(d.title) : '' } : {}),
          mark: d.mark ? String(d.mark).trim() : '포함', ...(d.rest ? { rest: String(d.rest).trim() } : {}), ...(d.find ? { find: String(d.find).trim() } : {}), ...(d.find_vs ? { find_vs: true } : {}), note: d.note ? String(d.note).slice(0, 500) : '', spots });
      }
    }
    // 홀덤 테이블 — 앱이 테이블을 그리고 봇을 돌린다. 플러그인은 블라인드·스택·좌석과 전략 표(JSON)만 준다. 실행되는 것은 없다
    const tables = [];
    for (const f of list.filter(f => /^tables\/[^/]+\.md$/.test(f.path))){
      for (const d of parseTables(f.text)){
        const where = `${f.path} › ${d.name}`, bm = String(d.blinds || '0.5/1').match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
        const stack = Number(d.stack || 100), seats = Number(d.seats || 6);
        if (!bm || !(+bm[1] > 0 && +bm[1] < +bm[2])) err(`${where}: blinds는 "0.5/1"처럼 스몰/빅이에요`);
        if (!(Number.isInteger(stack) && stack >= 20 && stack <= 500)) err(`${where}: stack은 20~500(bb)이에요`);
        if (!(Number.isInteger(seats) && seats >= 2 && seats <= 6)) err(`${where}: seats는 2~6이에요`);
        let strategy = null;
        if (!d.strategy || !/^tables\/[^/]+\.json$/.test(d.strategy) || !byPath[d.strategy]) err(`${where}: strategy(tables/…json 전략 표)가 없어요`);
        else { try { strategy = JSON.parse(byPath[d.strategy].text || ''); } catch (x) { err(`${where}: ${d.strategy}가 JSON이 아니에요 — ${x.message}`); }
          if (strategy) for (const m of checkHoldemStrategy(strategy)) err(`${d.strategy}: ${m}`); }
        const names = strategy && strategy.types ? Object.fromEntries(Object.entries(strategy.types).map(([id, t]) => [String((t || {}).name || ''), id])) : {};
        const bots = startsOf(d.bots).map(n => names[n] || (strategy && strategy.types && strategy.types[n] ? n : null));
        if (strategy && startsOf(d.bots).some((n, i) => !bots[i])) err(`${where}: bots에 없는 유형 "${startsOf(d.bots).filter((n, i) => !bots[i]).join(', ')}" — 쓸 수 있는 것: ${Object.keys(names).join(', ')}`);
        if (bots.length > seats) err(`${where}: bots가 좌석(${seats})보다 많아요`);
        if (tables.some(x => x.name === d.name)) err(`${where}: 홀덤 테이블 이름이 겹쳐요`);
        tables.push({ name: d.name, file: f.path, description: d.description, blinds: bm ? [+bm[1], +bm[2]] : [0.5, 1], stack, seats,
          bots: Array.from({ length: seats }, (_, i) => bots[i] || 'regular'), strategy_file: d.strategy || '', strategy, note: d.note ? String(d.note).slice(0, 500) : '' });
      }
    }
    // 실시간 패널 — 플러그인이 그린 화면(panels/<이름>.html)을 앱이 샌드박스 iframe에 띄운다. run(흘려보내기 스크립트)이 낸 줄을 바로 넘기고, 패널이 보낸 명령은 cmd 스크립트에 인자로 붙여 실행한다
    const panels = [];
    for (const f of list.filter(f => /^panels\/[^/]+\.md$/.test(f.path))){
      for (const d of parseFeeds(f.text)){
        const where = `${f.path} › ${d.name}`, html = String(d.html || '').trim();
        if (!PANEL_HTML.test(html) || !byPath[html]) err(`${where}: html(panels/…html)이 없어요`);
        for (const k of ['run', 'cmd']) if (d[k] != null){ const ref = String(d[k]).trim().split(/\s+/)[0]; if (!ref || !bundled.includes(ref)) err(`${where}: ${k}가 permissions.bundled에 선언하지 않은 스크립트 "${ref}"예요`); }
        if (panels.some(x => x.name === d.name)) err(`${where}: 실시간 패널 이름이 겹쳐요`);
        panels.push({ name: d.name, file: f.path, description: d.description, html, run: d.run ? String(d.run).trim() : '', cmd: d.cmd ? String(d.cmd).trim() : '', home: /^(yes|true|예)$/i.test(String(d.home || '').trim()) });
      }
    }
    if (!workflows.length && !feeds.length && !searches.length && !editors.length && !chats.length && !links.length && !ranges.length && !tables.length && !panels.length) warn('워크플로우·피드·검색·편집기·채팅·퀵링크·레인지 표·홀덤 테이블이 하나도 없어요(workflows/ feeds/ searches/ editors/ chats/ links/ ranges/ tables/)');
    if (mode === 'full') warn('에이전트가 모든 확인을 건너뛰는 full 모드를 요구해요');

    const manifest = { spec: SPEC, id: String(fm.id || ''), name: String(fm.name || ''), version: String(fm.version || ''), description: String(fm.description || doc.pre || '').slice(0, 500),
      author: fm.author ? String(fm.author) : null, homepage: fm.homepage ? String(fm.homepage) : null, requires: fm.requires || {}, data_format: dataFormat,
      collects, permissions: { ai, agent_mode: mode, scripts, bundled, secrets: secrets.map(x => x.name), ...(secrets.some(x => x.plain) ? { plain: secrets.filter(x => x.plain).map(x => x.name) } : {}), browser }, secrets, logins,
      settings: settings.map(s => ({ key: String(s.key), label: String(s.label), hint: s.hint ? String(s.hint) : '', type: SETTING_TYPES.includes(String(s.type)) ? String(s.type) : 'text',
        default: s.default == null ? (s.type === 'toggle' ? false : '') : s.type === 'toggle' ? s.default === true : String(s.default), placeholder: s.placeholder ? String(s.placeholder) : '',
        ...(s.type === 'pairs' ? { columns: pairColumns(s) } : {}) })) };
    return { ok: !errors.length, manifest, workflows, feeds, searches, editors, checkins, chats, links, ranges, tables, panels, scripts: bundled, errors, warnings };
  }

  /* 누른 항목의 실행 — 같은 목록·항목·워크플로우에서 누른 뒤에 만든 것 중 가장 새것(누르기 전에 있던 skip은 빼고). 시계 차이는 1분까지 본다 */
  function runOf(runs, t){
    const since = t.at - 60000;
    return (runs || []).filter(r => r.feed === t.feed && r.item && r.item.id === t.item && (!t.workflow || r.workflow === t.workflow) && !(t.skip || []).includes(r.id) && Date.parse(r.created) >= since)
      .sort((a, b) => String(b.created).localeCompare(String(a.created)))[0] || null;
  }
  /* 누른 항목 자리에 보일 한 줄 — phase: busy(짧은 처리)·ai(AI가 하는 중)·input(내 확인)·failed(멈춤)·done·canceled */
  function runFeedback(r, now = Date.now()){
    if (!r) return null;
    const steps = r.steps || [], cur = steps.find(s => !['done', 'skipped'].includes(s.status)) || steps[steps.length - 1] || {};
    const line = v => String(v || '').trim().split('\n')[0].slice(0, 160);
    if (['queued', 'running', 'waiting'].includes(r.status)){
      if (r.status === 'waiting') return { phase: 'ai', text: cur.reason === 'cap' ? '오늘 AI 상한이라 내일 이어서 해요' : cur.reason === 'retry' ? `잠깐 실패해서 곧 다시 해요 (${cur.retries || 1}/3)` : cur.reason === 'limit' ? 'AI 한도라 기다리는 중 · 풀리면 이어서 해요' : cur.reason === 'login' ? 'AI 로그인을 기다려요' : cur.reason === 'later' && cur.until ? `${new Date(cur.until).toTimeString().slice(0, 5)}에 이어서 해요${cur.later_why ? ` · ${line(cur.later_why)}` : ''}` : '기다리는 중 · 이어서 해요' };
      if (cur.phase === 'review') return { phase: 'ai', text: 'AI가 답을 한 번 더 검토하는 중' };
      if (!['ai', 'agent', 'browser'].includes(cur.kind)) return { phase: 'busy', text: '처리하는 중…' };
      const min = cur.started ? Math.floor((now - Date.parse(cur.started)) / 60000) : 0;
      return { phase: 'ai', text: `AI가 하는 중 · ${min >= 1 ? `${min}분째` : '몇 분 걸려요'}` };
    }
    if (r.status === 'input'){ const q = cur.ask && cur.ask.type !== 'confirm' && line(cur.ask.question); return { phase: 'input', text: `${cur.ask && cur.ask.type === 'value' ? '알려 주세요' : '내 확인이 필요해요'}${q ? ` · ${q}` : ''}`, step: cur.key }; }   // 무엇을 묻는지 목록 줄에서 바로 보이게
    if (r.status === 'stopped'){ const why = line(cur.status === 'failed' ? cur.error : r.note || cur.error); return { phase: 'failed', text: `멈췄어요${why ? ` · ${why}` : ''}`, step: cur.key }; }
    if (r.status === 'canceled') return { phase: 'canceled', text: '그만뒀어요' };
    for (let i = steps.length - 1; i >= 0; i--){
      const o = steps[i].output; if (!o || typeof o !== 'object') continue;
      const v = o.verdict && typeof o.verdict === 'object' ? o.verdict : null, oc = o.outcome && typeof o.outcome === 'object' ? o.outcome : null;
      if (v && line(v.title)) return { phase: 'done', tone: v.tone === 'bad' ? 'bad' : 'ok', text: [line(v.title), line(v.text)].filter(Boolean).join(' · ') };
      if (oc && line(oc.title)) return { phase: 'done', tone: 'ok', text: [line(oc.title), line(oc.text)].filter(Boolean).join(' · ') };
    }
    return { phase: 'done', tone: 'ok', text: '끝났어요' };
  }

  /* 목록 항목에 이어진 단기 카드 찾기(피드의 cards: <키>). tasks는 단기 카드들({ id, title, status, archived, created, todos:[{t,d}] }),
     key는 항목이 낸 값(예: 티켓 키 MPEN-1543), title은 항목 제목, at은 항목이 생긴 때(ISO).
     ① 카드 제목이 key로 시작한다 → 그 카드
     ② 카드 제목이 항목 제목과 같다(괄호·공백·기호는 빼고 견준다) → 그 카드. 제목만 같은 옛 카드(되풀이되는 일)가 붙지 않게, 항목보다 30일 넘게 먼저 만든 카드는 뺀다
     ③ key가 카드의 할 일 줄에 들어 있다 → 그 카드와 그 줄(상위 카드의 체크 목록으로 하위 티켓을 다루는 경우)
     보관하지 않은 카드가 먼저다. 돌려주는 것: { task, todo(③일 때 그 줄, 아니면 null), done(카드가 완료거나 그 줄을 체크함) } 또는 null */
  function cardFor(tasks, { key, title, at } = {}){
    const list = (Array.isArray(tasks) ? tasks : []).filter(t => t && t.id && typeof t.title === 'string');
    const k = String(key == null ? '' : key).trim(), has = k.length >= 3;   // 너무 짧은 값은 아무 글자에나 맞는다
    if (!list.length) return null;
    const ordered = [...list.filter(t => !t.archived), ...list.filter(t => t.archived)];
    const lit = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const head = has ? new RegExp(`^["'\\s\\[(-]*${lit}(?![A-Za-z0-9_-])`) : null;            // ABC-12가 ABC-123에 맞지 않게 뒤를 끊는다
    const word = has ? new RegExp(`(^|[^A-Za-z0-9_-])${lit}(?![A-Za-z0-9_-])`) : null;
    const out = (task, todo = null) => ({ task, todo, done: todo ? !!todo.d : task.status === '완료' });
    let hit = head && ordered.find(t => head.test(t.title));
    if (hit) return out(hit);
    const norm = s => String(s || '').toLowerCase().replace(/[^0-9a-z가-힣]+/g, ''), want = norm(title);
    if (want.length >= 6){
      const born = Date.parse(String(at || '').slice(0, 10)), near = t => { const c = Date.parse(String(t.created || '').slice(0, 10)); return Number.isNaN(born) || Number.isNaN(c) ? !t.archived : c >= born - 30 * 86400000; };
      hit = ordered.find(t => norm(t.title) === want && near(t));
      if (hit) return out(hit);
    }
    if (word) for (const t of ordered){
      const todo = (Array.isArray(t.todos) ? t.todos : []).find(x => x && word.test(String(x.t || '')));
      if (todo) return out(t, todo);
    }
    return null;
  }

  const api = { SPEC, DIR, MODES, LIMITS, validate, runOf, runFeedback, cardFor, parseWorkflows, parseFeeds, parseSearches, parseEditors, parseChats, parseLinks, parseRanges, parseTables, checkHoldemStrategy, parseHands, RANKS, HAND_COMBOS, parseLinkRules, parseChoices, parseLintRules, normChart, normFold, normStats, normPeople, chartGeom, startsOf, sortsOf, ignored, DOC_EXT, SCRIPT_EXT, IMG_EXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PKMPlugin = api;
})(typeof self !== 'undefined' ? self : this);
