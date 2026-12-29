// WPL 트래커 AI 자동 조정 규칙 — 범위, 근거 판수, 직접 넣은 사람은 안 빼기
import { test } from 'node:test';
import assert from 'node:assert'; import * as A from '../plugins/wpl-tracker/scripts/auto.mjs';
test("추천·자동 적용·되돌리기 규칙", async () => {
const now=1e12,cfg={perCh:{초보:3,피쉬:0,프로:8},minMix:2,minMix1:-2,blacklist:['x'],blacklist1v1:['손'],};const S=A.fresh();
for(let i=6;i>=0;i--)A.sample(S,{at:now-i*6e5,on:true,ch:{초보:[3,4],프로:[8,9],피쉬:[0,9]}});
let r=A.recRooms(S,cfg,now,{bi:40,ch:{}},500e8);assert.equal(r.length,1);assert.deepEqual(r[0].patch.perCh,{초보:4,피쉬:0,프로:8});
S.hist[3].ch.초보=[2,4];assert.equal(A.recRooms(S,cfg,now,{bi:40,ch:{}},500e8).length,0);S.hist[3].ch.초보=[3,4];
const mk=(mix,n,net,c)=>Array.from({length:c},(_,i)=>({mix,n,net:net+(i%2?1:-1)}));
let b=A.gateBins([...mk(2.5,3,-.3,2000),...mk(1.5,3,.3,2000)],cfg);assert.equal(A.recGate(S,cfg,b)[0].patch.minMix,3);
b=A.gateBins(mk(1.5,3,.3,2000),cfg);assert.equal(A.recGate(S,cfg,b)[0].patch.minMix,1);
b=A.gateBins(mk(1.5,3,.3,1000),cfg);assert.equal(A.recGate(S,cfg,b).length,0);
b=A.gateBins(mk(2.5,3,-.3,2000),{...cfg,minMix:5});assert.equal(A.recGate(S,{...cfg,minMix:5},b).length,0);
b=A.gateBins(mk(2.5,3,-.3,2000).map(h=>({...h,lv:'프로'})),{...cfg,minMix:9,minMixBy:{프로:2}});{const c={...cfg,minMix:9,minMixBy:{프로:2}},g=A.recGate(S,c,b);assert.deepEqual(g[0].patch,{minMixBy:{프로:3}});assert.deepEqual(A.undoOf({kind:'gate',undo:g[0].undo},{...c,minMixBy:{프로:3}}).minMixBy,{프로:2});}
// 종합의 뜻이 바뀐 방(2026-12-30): 그 전 초보 3·4명은 적힌 기대로, 중수2·프로는 섞지 않음
{const T=A.ROOM_SINCE,row=(o)=>({mix:2.5,tev:9,n:3,net:1,...o});assert.ok(Number.isFinite(T));
assert.equal(A.mixNow(row({ms:T-1,lv:'초보'})),9);assert.equal(A.mixNow(row({ms:T-1,lv:'초보',tev:40})),14);assert.equal(A.mixNow(row({ms:T-1,lv:'초보',tev:null})),2.5);assert.equal(A.mixNow(row({ms:T-1,lv:'초보',n:2})),2.5);
for(const lv of ['중수2','프로'])assert.equal(A.mixNow(row({ms:T-1,lv})),null);for(const lv of ['중수1','피쉬'])assert.equal(A.mixNow(row({ms:T-1,lv})),2.5);for(const lv of ['초보','중수2','프로'])assert.equal(A.mixNow(row({ms:T,lv})),2.5);
const g=A.gateBins([row({ms:T-1,lv:'초보',tev:2.4}),row({ms:T-1,lv:'초보',tev:1.2}),row({ms:T-1,lv:'프로'}),row({ms:T+1,lv:'프로'})],cfg);assert.deepEqual([g.g4.above.n,g.g4.below.n,g.by.초보.above.n,g.by.프로.above.n],[2,1,1,1]);}
const F=[{name:'가',ev:-3,hands:200},{name:'나',ev:-3,hands:50},{name:'x',ev:-9,hands:900},{name:'손',ev:5,hands:900}];
let p=A.plan(S,cfg,{facts:F,stats:{bi:40,ch:{}},gold:500e8},now);assert.deepEqual(p.recs.map(x=>x.id),['rooms|초보|4','people|add|가']);assert.equal(p.act.length,0);
S.mode.rooms=S.mode.people=true;p=A.plan(S,cfg,{facts:F,stats:{bi:40,ch:{}},gold:500e8},now);assert.equal(p.act.length,2);for(const x of p.act)A.noteDone(S,x,'auto',now);
assert.ok(S.own.가);const c2={...cfg,perCh:{...cfg.perCh,초보:4},blacklist1v1:['손','가']};
assert.equal(A.undoOf(S.log[0],c2).perCh.초보,3);assert.equal(A.undoOf(S.log[0],cfg),null);assert.deepEqual(A.undoOf(S.log[1],c2).edit.blacklist1v1,{del:['가']});
p=A.plan(S,c2,{facts:[{name:'가',ev:1,hands:300},F[3]]},now+1);assert.deepEqual(p.recs.map(x=>x.id),['people|del|가']);
S.log[1].undone=now;assert.equal(A.plan(S,cfg,{facts:F,stats:{bi:40,ch:{}},gold:500e8},now+1).recs.some(x=>x.kind==='people'),false);
for(let i=0;i<9;i++)F.push({name:'많'+i,ev:-4,hands:300});assert.equal(A.plan(S,cfg,{facts:F,stats:{bi:40,ch:{}},gold:500e8},now+2).act.filter(x=>x.kind==='people').length,4);

});
test('채널 열고 닫기·무조건 피하기·BI', () => {
const now=1e12,cfg={perCh:{초보:8,피쉬:0,프로:2},blacklist:[],bi:20,exitBi:10,huMin:15,aloneMax:1},S=A.fresh();S.mode=Object.fromEntries(Object.keys(A.KINDS).map(k=>[k,true]));
const mk=(lv,net,c,o={})=>Array.from({length:c},(_,i)=>({a:'나',t:lv,lv,bb:1,n:3,net:net+(i%2?1:-1),lu:null,ms:i,vs:{적:net+(i%2?1:-1)},...o}));
let st=A.stats([...mk('프로',-.2,4000),...mk('초보',.2,4000,{vs:{벗:.2}}),...mk('피쉬',.2,4000,{vs:{}})],cfg);
assert.equal(st.who.적.n,4000);let r=A.recRooms(S,cfg,now,st);assert.deepEqual(r[0].patch.perCh,{초보:8,피쉬:0,프로:1});
r=A.recRooms(S,{...cfg,perCh:{프로:1}},now,st);assert.equal(r.length,0);
const c2={...cfg,perCh:{초보:8,피쉬:0,프로:0}};assert.equal(A.recRooms(S,c2,now,st).length,0);
for(let i=6;i>=0;i--)A.sample(S,{at:now-i*6e5,on:true,ch:{초보:[5,0]}});st={...st,bi:20};assert.equal(A.recRooms(S,c2,now,st,5e8)[0].patch.perCh.피쉬,1);
r=A.plan(S,c2,{stats:st,gold:5e8},now);assert.deepEqual(r.act.map(x=>x.kind).sort(),['alone','avoid','rooms']);const v=r.act.find(x=>x.kind==='avoid');
assert.deepEqual(A.patchOf(v).edit,{blacklist:{add:['적']}});A.noteDone(S,v,'auto',now);assert.ok(S.ownA.적);assert.equal(S.own.적,undefined);
assert.deepEqual(A.undoOf(S.log.at(-1),{blacklist:['적']}).edit,{blacklist:{del:['적']}});
assert.equal(A.recMore(S,{...c2,blacklist:['적','손']},st,now+31*864e5).filter(x=>!x.add&&x.name).map(x=>x.name).join(),'적');
const b=A.recMore(S,c2,{bi:77},now)[0];assert.ok(b.kind==='alone'||b.kind==='bank');const k=A.recMore(S,c2,{bi:77},now).find(x=>x.kind==='bank');assert.deepEqual(k.patch,{bi:25,exitBi:12});
assert.deepEqual(A.undoOf({kind:'bank',undo:k.undo},{bi:25,exitBi:12}),{bi:20,exitBi:10,by:'pkm'});assert.equal(A.undoOf({kind:'bank',undo:k.undo},{bi:30,exitBi:12}),null);
assert.equal(A.recMore(S,{...c2,bi:75},{bi:77},now).some(x=>x.kind==='bank'),false);
});
test('채널 사다리: 보유가 기준을 넘으면 바로 위 채널만 열고, 모자라거나 뚜렷이 잃은 채널이면 안 엶', async () => {
  const A = await import('../plugins/wpl-tracker/scripts/auto.mjs'), S = A.fresh(), cfg = { perCh: { 초보: 8, 중수1: 0, 중수2: 0, 프로: 0 }, bi: 25, exitBi: 12 }, st = { bi: 40, ch: {} };
  assert.equal(A.recRooms(S, cfg, 1e12, st, 19e8).length, 0); assert.equal(A.recRooms(S, cfg, 1e12, st, null).length, 0);
  const r = A.recRooms(S, cfg, 1e12, st, 500e8)[0]; assert.equal(r.undo.ch, '중수1'); assert.deepEqual(r.patch.perCh, { ...cfg.perCh, 중수1: 2 });
  assert.equal(A.recRooms(S, cfg, 1e12, { ...st, ch: { 중수1: { n: 5000, per: -9, wide: 3 } } }, 500e8).length, 0);
  assert.equal(A.recRooms(S, { ...cfg, perCh: r.patch.perCh }, 1e12, st, 45e8)[0].undo.ch, '중수2'); assert.equal(A.undoOf({ kind: 'rooms', undo: r.undo }, { perCh: r.patch.perCh }).perCh.중수1, 0);
});
test('결과 나누기: 네 조각의 합이 실제 결과와 같음', async () => {
  const V = await import('../plugins/wpl-tracker/scripts/review.mjs'), E = await import('../plugins/wpl-tracker/scripts/eras.mjs'), b = { lv: '초보', n: 2, bb: 1e6, ms: Date.parse('2026-12-20T00:00:00+09:00') };
  const R = [{ ...b, net: 9.5, lu: ['가', 4, 0.6], rake: 0.3 }, { ...b, net: 1, lu: null, st: 's' }, { ...b, net: -0.5, lu: null, st: 't' }, { ...b, net: -10, lu: ['가', -6, 0.6] }], p = V.parts(R);
  assert.ok(Math.abs(p.luck + p.blind + p.play + p.rake - p.net) < 0.31); assert.equal(p.net, 0); assert.equal(p.luck, -2); assert.equal(E.byEra(R).find(e => e.all).id, 'snipe'); assert.equal(V.due(0, [], 6 * 36e5), true); assert.equal(V.due(0, [], 4 * 36e5), false);
});
test('AI 가 방을 늘리는 것은 보유가 자동 기준 이상일 때만, 줄이는 것은 언제나', () => {
  const now = 1e12, S = A.fresh(), cfg = { perCh: { 초보: 3, 중수1: 4, 프로: 0 }, bi: 15 }; for (let i = 6; i >= 0; i--) A.sample(S, { at: now - i * 6e5, on: true, ch: { 초보: [3, 4], 중수1: [4, 5] } });
  const st = { bi: 77, ch: {} }, up = g => A.recRooms(S, cfg, now, st, g).map(x => x.undo.ch);
  assert.deepEqual(up(7.6e8), []);                       // 초보 7.7억, 중수1 38.5억 — 15BI(중수1 7.5억)를 넘어도 안 늘림
  assert.deepEqual(up(15e8), ['초보']); const one = g => A.recRooms(S, { ...cfg, perCh: { 중수1: 4 } }, now, st, g).length; assert.equal(one(38e8), 0); assert.equal(one(39e8), 1);
  assert.deepEqual(A.recRooms(S, cfg, now, st, null), []); assert.deepEqual(A.recRooms(S, cfg, now, { ch: {} }, 500e8), []);   // 모르면 안 늘림
  assert.ok(A.recRooms(S, cfg, now, { bi: 77, ch: { 중수1: { n: 5000, per: -9, wide: 3 } } }, 1e8).some(x => x.patch.perCh.중수1 < 4));
  const b = A.bankOf({ bi: 86, ch: { 중수1: { n: 9, per: 1, ci: 2, sd2: 3, worth: 4 } } }, now); assert.deepEqual(b, { at: now, need: 86, ch: { 중수1: { n: 9, per: 1, ci: 2, sd2: 3 } } });
});
