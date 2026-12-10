// 체험단 플러그인의 순수 계산 — 파일·네트워크를 만지지 않는다(시험하기 쉽게).

export const SITES = {
  kakao: { key: 'kakao', name: '카카오', home: 'kakao-trial', api: '/api/trial', service: 'kakao-trial', idEnv: 'KAKAO_TRIAL_ID', pwEnv: 'KAKAO_TRIAL_PW', kinds: true, unwish: true,
    idRe: /^[0-9a-f]{24}$/, catOf: (i) => String(i?.category || '').split(' · ')[0].trim() || '분류 없음',
    linkOf: (i) => (i?.productId ? `https://gift.kakao.com/product/${i.productId}` : i?.url || '') },
  musinsa: { key: 'musinsa', name: '무신사', home: 'musinsa-trial', api: '/api/trial-musinsa', service: 'musinsa-trial', idEnv: 'MUSINSA_TRIAL_ID', pwEnv: 'MUSINSA_TRIAL_PW', kinds: false, unwish: false,
    idRe: /^\d{1,12}$/, catOf: (i) => String(i?.category || '').trim() || '분류 없음',
    linkOf: (i) => i?.url || '' },
};
export const siteOf = (k) => SITES[k] || null;

const TZ = 'Asia/Seoul';
export const dayOf = (t) => { const d = typeof t === 'number' ? new Date(t) : new Date(Date.parse(t)); return t == null || t === '' || Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('sv-SE', { timeZone: TZ }); };
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const md = (t) => { const d = dayOf(t); return d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : ''; };
export const hm = (t) => (t ? new Date(t).toLocaleTimeString('ko-KR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }) : '');
export const won = (n) => (Number.isFinite(n) ? `${Math.round(n).toLocaleString('ko-KR')}원` : '가격 모름');
export const manwon = (n) => `${Math.round((Number(n) || 50000) / 10000)}만원`;

// 체험단 이름 — 끝의 "체험단 5명 모집" 같은 꼬리와 겹친 공백을 뗀다
export function cleanName(title){
  const t = String(title || '').replace(/\s*(?:체험단|체험)\s*\d+\s*명\s*모집\s*$/u, '').replace(/\s+/g, ' ').trim();
  return t.length > 70 ? `${t.slice(0, 68)}…` : t;
}

// 날것의 오류(브라우저 예외·스택)를 사람 말로
export function humanError(raw, login){
  const first = String(raw || '').split('\n')[0].trim();
  if (login === false || /로그인/.test(first)) return '로그인이 풀려서 목록을 받지 못했어요';
  if (/Failed to fetch|NetworkError|ECONN|ETIMEDOUT|timeout/i.test(first)) return '사이트에서 목록을 받지 못했어요';
  if (!first) return '모으다가 멈췄어요';
  return /^[A-Za-z]+Error:/.test(first) ? '모으다가 문제가 생겼어요' : first.slice(0, 80);
}

/* ---------- 신청한 것 ---------- */
// history.jsonl 줄들 → 지금 신청돼 있는 id(성공한 신청 뒤 성공한 취소가 없는 것)
export function appliedIds(lines){
  const st = new Map();
  for (const h of lines) {
    const id = String(h?.campaignId ?? h?.eventId ?? '');
    if (!id || !h.ok) continue;
    if (h.action === 'apply') st.set(id, true);
    else if (h.action === 'cancel') st.set(id, false);
  }
  return new Set([...st].filter(([, v]) => v).map(([k]) => k));
}
export const cancelledIds = (lines) => new Set(lines.filter((h) => h?.ok && h.action === 'cancel').map((h) => String(h.campaignId ?? h.eventId ?? '')));

// 큐 파일 → id별 마지막 신청 줄
export function queueById(queue){
  const m = new Map();
  for (const q of queue?.items || []) if (q.kind === 'apply') m.set(String(q.id), q);
  return m;
}
// 항목 하나의 지금 상태: applied | queued | running | failed | closed | none
export function statusOf(item, { applied, queue }){
  const q = queue.get(String(item.id));
  if (q && ['queued', 'running', 'failed'].includes(q.status)) return q.status;
  if (q?.status === 'closed') return 'closed';
  if (item.applied || applied.has(String(item.id)) || q?.status === 'done') return 'applied';
  return 'none';
}

/* ---------- 자동 신청 기준 ---------- */
// 분류 규칙: 카카오 all | kinds(기본) | off, 무신사 all(기본) | off
export function ruleOf(site, config, cat){
  const map = site === 'kakao' ? config?.autoApply?.categories : config?.autoApplyCategories;
  const v = map && typeof map === 'object' ? map[cat] : undefined;
  if (v === 'off') return 'off';
  if (v === 'all') return 'all';
  return site === 'kakao' ? 'kinds' : 'all';
}
export const enabledOf = (site, config) => (site === 'kakao' ? config?.autoApply?.enabled !== false && !!config?.autoApply : Number(config?.autoApplyMax) > 0);
export const kindsOf = (config) => (Array.isArray(config?.autoApply?.kinds) ? config.autoApply.kinds : []);
// 엔진이 적은 이유가 이 셋이면 그 앞의 조건(추천·옵션·가격·취소)은 다 통과했다는 뜻이다
const GATE_WHY = new Set(['분류 끔', '종류 밖', '자동 신청 꺼짐']);
export const judged = (item) => typeof item?.auto === 'boolean' && 'autoWhy' in (item || {});
// 지금 기준으로 자동 신청 대상인가(엔진의 판정 + 그 뒤 바꾼 분류 규칙·스위치)
export function autoNow(site, item, config){
  if (!judged(item)) return false;
  if (!(item.auto === true || GATE_WHY.has(item.autoWhy))) return false;
  if (!enabledOf(site, config)) return false;
  // 무신사는 꺼져 있을 때 엔진이 가격 상한을 보지 않고 '꺼짐'으로 적는다 — 켤 때 상한을 다시 본다
  if (site === 'musinsa' && item.autoWhy === '자동 신청 꺼짐' && !(Number(item.price) <= maxPriceOf(site, config))) return false;
  const r = ruleOf(site, config, SITES[site].catOf(item));
  if (r === 'off') return false;
  if (site === 'kakao' && r === 'kinds') { const ks = kindsOf(config); return !ks.length || ks.includes(item.kind); }
  return true;
}
// 자동이 아닌 이유(지금 기준) — 화면 배지용. 대상이면 null
export function autoWhyNow(site, item, config){
  if (!judged(item)) return null;
  if (autoNow(site, item, config)) return null;
  if (item.auto !== true && !GATE_WHY.has(item.autoWhy)) return item.autoWhy || null;
  const r = ruleOf(site, config, SITES[site].catOf(item));
  if (r === 'off') return '분류 끔';
  if (site === 'kakao' && r === 'kinds') { const ks = kindsOf(config); if (ks.length && !ks.includes(item.kind)) return '종류 밖'; }
  return enabledOf(site, config) ? null : '자동 신청 꺼짐';
}
export function ruleLabel(site, rule, kindsHere){
  if (rule === 'off') return '자동 안 함';
  if (rule === 'all') return '전부 자동';
  if (kindsHere == null) return '정한 종류만 자동';
  return kindsHere.length ? `${kindsHere.join('·')}만 자동` : '자동 안 함(정한 종류 없음)';
}
// 규칙을 바꾼 새 설정(원래 설정은 건드리지 않는다)
export function withRule(site, config, cat, to){
  const c = structuredClone(config || {});
  if (site === 'kakao') {
    c.autoApply = { enabled: true, maxPrice: 50000, kinds: [], ...(c.autoApply || {}) };
    const cats = { ...(c.autoApply.categories || {}) };
    if (to === 'kinds') delete cats[cat]; else cats[cat] = to;
    c.autoApply.categories = cats;
  } else {
    const cats = { ...(c.autoApplyCategories || {}) };
    if (to === 'off') cats[cat] = 'off'; else delete cats[cat];
    c.autoApplyCategories = cats;
  }
  return c;
}
export function withEnabled(site, config, on){
  const c = structuredClone(config || {});
  if (site === 'kakao') c.autoApply = { maxPrice: 50000, kinds: [], ...(c.autoApply || {}), enabled: !!on };
  else if (on) { c.autoApplyMax = Number(c.autoApplyMaxWas) > 0 ? Number(c.autoApplyMaxWas) : 50000; delete c.autoApplyMaxWas; }
  else { if (Number(c.autoApplyMax) > 0) c.autoApplyMaxWas = Number(c.autoApplyMax); c.autoApplyMax = 0; }
  return c;
}
export const maxPriceOf = (site, config) => (site === 'kakao' ? Number(config?.autoApply?.maxPrice) || 50000 : Number(config?.autoApplyMax) || Number(config?.autoApplyMaxWas) || 50000);

/* ---------- 브리핑 ---------- */
// 사이트 하나의 아침 숫자. results 는 latest.json 의 results, lines 는 history.jsonl
export function briefOf({ day, results = [], lines = [], seenLost = null, queue = null }){
  const yest = addDays(day, -1);
  const applied = lines.filter((h) => h?.ok && h.action === 'apply' && dayOf(h.at) === yest).length;
  const lostIds = results.filter((r) => r.result === 'lost').map((r) => String(r.id));
  const newLost = seenLost
    ? lostIds.filter((id) => !seenLost.has(id)).length
    : results.filter((r) => r.result === 'lost' && [yest, day].includes(dayOf(r.announceAt))).length;
  const won = results.filter((r) => r.result === 'won');
  const newWon = won.filter((r) => r.wonFirstSeen && r.wonFirstSeen >= yest).length;
  const pending = results.filter((r) => r.result === 'pending').length;
  const todayQueued = (queue?.items || []).filter((q) => q.kind === 'apply' && dayOf(q.at) === day).length;
  return { applied, newLost, newWon, won: won.length, pending, todayQueued, lostIds };
}
export function briefText(parts){
  const lines = parts.map(({ name, b, stale }) => {
    const bits = [`어제 신청 ${b.applied}`, `미당첨 ${b.newLost}`];
    if (b.newWon) bits.push(`당첨 ${b.newWon}`);
    bits.push(`발표 기다림 ${b.pending}`);
    if (b.todayQueued) bits.push(`오늘 줄 선 신청 ${b.todayQueued}`);
    return `${name} ${bits.join(' · ')}${stale ? ` (${stale})` : ''}`;
  });
  const won = parts.reduce((a, p) => a + p.b.newWon, 0), applied = parts.reduce((a, p) => a + p.b.applied, 0);
  return { title: won ? `아침 브리핑 · 당첨 ${won}개` : `아침 브리핑 · 어제 신청 ${applied}개`, text: lines.join(' / ').slice(0, 200), lines };
}
