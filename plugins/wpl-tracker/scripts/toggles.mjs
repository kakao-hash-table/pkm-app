// 켜고 끄는 값의 변경 기록 — 무엇이 언제 어디서 바뀌었나. 여기는 계산만 하고, 읽기·쓰기는 wpl.mjs 가 함
//   pkm 화면에서 누르면 그 기기 이름과 함께 바로 적고(ctl set · auto-set), AI 가 바꾸면 'AI'로 적음. 명령줄처럼 화면 밖에서 바뀐 것은
//   이음이가 받은 설정이 앞과 달라졌을 때 적음(watch). 누른 기록이 뒤늦게 올 수 있어 15초 기다린 뒤에 적음
export const SW = { on: ['자동 운영', false], restOn: ['쉬었다 하기', false], jackpot: ['잭팟 노리기', false], nash2: ['내시로 치기', true], huJoin: ['한 명 있는 방에 들어가기', true], botAvoid: ['등록한 봇이 둘 이상인 방 피하기', false], alonePro: ['프로에서도 혼자 기다리기', false], aloneMas: ['마스터에서도 혼자 기다리기', false], scoreSwap: ['더 나은 방으로 옮기기', false], snipeOnly: ['노릴 방이 있을 때만 들어가기', false] };
export const AI = { rooms: '채널별 최대 방', gate: '입장 기준', people: '1:1 피하기', avoid: '무조건 피하기', hu: '방에 둘뿐일 때', alone: '혼자 기다리는 방', bank: '입장·퇴장 BI', lab: '전략 시험' };
const WHERE = { phone: '휴대폰', pad: '태블릿', mac: 'Mac', win: 'Windows', web: '다른 기기' }, KEEP = 200, WAIT = 15000, NEAR = 90000;
export const nameOf = k => k.startsWith('ai:') ? `${AI[k.slice(3)] || k.slice(3)} AI 자동 조정` : SW[k]?.[0] || k;
/** 화면이 보낸 기기 이름 → 보여 줄 말. 모르는 값은 비움 */
export const whereOf = v => WHERE[v] ? `${WHERE[v]} pkm` : '';
/** 설정에서 이 값이 켜져 있나(적힌 적 없으면 기본값) */
const IN = { alonePro: c => c?.aloneBy?.프로, aloneMas: c => c?.aloneBy?.마스터, botAvoid: c => c && 'botMin' in c ? c.botMin > 0 : undefined }, raw = (c, k) => IN[k] ? IN[k](c) : c?.[k];   // 묶음 설정 안에 든 스위치
export const isOn = (cfg, k) => typeof raw(cfg, k) === 'boolean' ? raw(cfg, k) : SW[k][1];
export const fresh = () => ({ v: 1, seen: null, log: [] });
export const load = o => o?.v === 1 && Array.isArray(o.log) ? o : fresh();
/** 하나 적음. 바로 앞에 같은 변경이 있으면 겹쳐 적지 않고, 어디서인지만 채움 */
export function note(S, { at, k, to, where = '' }) {
  const p = S.log.findLast(x => x.k === k); if (p && p.to === to && Math.abs(at - p.at) < NEAR) { if (!p.where && where) { p.where = where; return true; } return false; }
  S.log = [...S.log, { at, k, to, where }].sort((a, b) => a.at - b.at).slice(-KEEP); return true;
}
/** pkm 에서 보낸 설정(patch)으로 실제로 달라진 것만 적음 */
const before = (S, was, k, now) => { const p = S.log.findLast(x => x.k === k); return p && now - p.at < 20000 ? p.to : isOn(was, k); };   // 방금 누른 것은 게임 컴퓨터에서 받은 값에 아직 없을 수 있음
export const noteSet = (S, was, patch, where, now) => Object.keys(SW).filter(k => typeof raw(patch, k) === 'boolean' && was && before(S, was, k, now) !== raw(patch, k)).map(k => note(S, { at: now, k, to: raw(patch, k), where })).some(Boolean);
export const noteAI = (S, was, now_, where, now) => Object.keys(AI).filter(k => (was[k] === true) !== (now_[k] === true)).map(k => note(S, { at: now, k: `ai:${k}`, to: now_[k] === true, where })).some(Boolean);
/** 받은 설정을 앞과 견줌 → 적을 것이 있었으면 true. 처음 보는 설정은 기억만 함 */
export function watch(S, cfg, now) {
  if (!cfg) return false; const cur = Object.fromEntries(Object.keys(SW).map(k => [k, isOn(cfg, k)])); if (!S.seen) { S.seen = cur; return true; }
  const at = cfg.at > 0 && cfg.at <= now ? cfg.at : now; let hit = false;
  for (const k of Object.keys(SW)) { if ((S.seen[k] ?? SW[k][1]) === cur[k]) continue; const p = S.log.findLast(x => x.k === k); if (!(p && p.to === cur[k] && p.at >= at - NEAR)) { if (now - at < WAIT) continue; note(S, { at, k, to: cur[k], where: cfg.by && cfg.by !== 'pkm' ? `명령(${String(cfg.by).slice(0, 20)})` : '' }); } S.seen[k] = cur[k]; hit = true; }
  return hit;
}
/** 화면에 보낼 것: 새것부터 */
export const view = (S, n = 30) => S.log.slice(-n).reverse().map(x => ({ at: x.at, k: x.k, name: nameOf(x.k), to: x.to, where: x.where || '' }));
