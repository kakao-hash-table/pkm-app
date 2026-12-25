// WPL 트래커 AI 자동 조정 규칙 — 범위, 근거 판수, 직접 넣은 사람은 안 빼기
import { test } from 'node:test';
import assert from 'node:assert'; import * as A from '../plugins/wpl-tracker/scripts/auto.mjs';
test("추천·자동 적용·되돌리기 규칙", async () => {
const now=1e12,cfg={perCh:{초보:3,피쉬:0,프로:4},minMix:2,minMix1:-2,blacklist:['x'],blacklist1v1:['손'],};const S=A.fresh();
for(let i=6;i>=0;i--)A.sample(S,{at:now-i*6e5,on:true,ch:{초보:[3,4],프로:[4,9],피쉬:[0,9]}});
let r=A.recRooms(S,cfg,now);assert.equal(r.length,1);assert.deepEqual(r[0].patch.perCh,{초보:4,피쉬:0,프로:4});
S.hist[3].ch.초보=[2,4];assert.equal(A.recRooms(S,cfg,now).length,0);S.hist[3].ch.초보=[3,4];
const mk=(mix,n,net,c)=>Array.from({length:c},(_,i)=>({mix,n,net:net+(i%2?1:-1)}));
let b=A.gateBins([...mk(2.5,3,-.3,2000),...mk(1.5,3,.3,2000)],cfg);assert.equal(A.recGate(S,cfg,b)[0].patch.minMix,3);
b=A.gateBins(mk(1.5,3,.3,2000),cfg);assert.equal(A.recGate(S,cfg,b)[0].patch.minMix,1);
b=A.gateBins(mk(1.5,3,.3,1000),cfg);assert.equal(A.recGate(S,cfg,b).length,0);
b=A.gateBins(mk(2.5,3,-.3,2000),{...cfg,minMix:5});assert.equal(A.recGate(S,{...cfg,minMix:5},b).length,0);
b=A.gateBins(mk(2.5,3,-.3,2000).map(h=>({...h,lv:'프로'})),{...cfg,minMix:9,minMixBy:{프로:2}});{const c={...cfg,minMix:9,minMixBy:{프로:2}},g=A.recGate(S,c,b);assert.deepEqual(g[0].patch,{minMixBy:{프로:3}});assert.deepEqual(A.undoOf({kind:'gate',undo:g[0].undo},{...c,minMixBy:{프로:3}}).minMixBy,{프로:2});}
const F=[{name:'가',ev:-3,hands:200},{name:'나',ev:-3,hands:50},{name:'x',ev:-9,hands:900},{name:'손',ev:5,hands:900}];
let p=A.plan(S,cfg,{facts:F},now);assert.deepEqual(p.recs.map(x=>x.id),['rooms|초보|4','people|add|가']);assert.equal(p.act.length,0);
S.mode.rooms=S.mode.people=true;p=A.plan(S,cfg,{facts:F},now);assert.equal(p.act.length,2);for(const x of p.act)A.noteDone(S,x,'auto',now);
assert.ok(S.own.가);const c2={...cfg,perCh:{...cfg.perCh,초보:4},blacklist1v1:['손','가']};
assert.equal(A.undoOf(S.log[0],c2).perCh.초보,3);assert.equal(A.undoOf(S.log[0],cfg),null);assert.deepEqual(A.undoOf(S.log[1],c2).edit.blacklist1v1,{del:['가']});
p=A.plan(S,c2,{facts:[{name:'가',ev:1,hands:300},F[3]]},now+1);assert.deepEqual(p.recs.map(x=>x.id),['people|del|가']);
S.log[1].undone=now;assert.equal(A.plan(S,cfg,{facts:F},now+1).recs.some(x=>x.kind==='people'),false);
for(let i=0;i<9;i++)F.push({name:'많'+i,ev:-4,hands:300});assert.equal(A.plan(S,cfg,{facts:F},now+2).act.filter(x=>x.kind==='people').length,4);

});
