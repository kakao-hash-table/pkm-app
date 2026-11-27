import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const projectCode = source.slice(source.indexOf('const PLP ='), source.indexOf('function plInlineFeed('));
const item = { id:'/code/web', title:'web', meta:[], vars:{ command:'pnpm dev', port:'8084', project:JSON.stringify({commands:[{command:'pnpm dev',script:'next dev'},{command:'pnpm dev:mock',script:'next dev --mock'}]}), busy:JSON.stringify([{port:8084,pid:123,name:'next-server'}]), log:'hello <script>unsafe</script>' } };
function ui(){
  const saved = new Map(), requests = [], events = {};
  const x = {state:{feeds:{'프로젝트':{items:[item],ok:true}},runs:[]},feeds:[{name:'프로젝트',input_values:true}]};
  const ctx = vm.createContext({ S:{profile:'회사'},PL:{st:{plugins:{'dev-tools':x}},sent:{}},PLF:{},
    LS:{ get:(k,f)=>saved.get(k)??f, set:(k,v)=>saved.set(k,v) },
    esc:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
    plIsRunner:()=>true,plRunner:()=>'',plUrl:s=>s,plFindText:it=>it.title,plFindHit:()=>true,plFeedError:()=>'',section:(h,b)=>h+b,
    document:{addEventListener:(n,fn)=>events[n]=fn},render(){},plLoad:async()=>{},
    papi:async(url,body)=>{requests.push({url,body});return {applied:true};} });
  vm.runInContext(projectCode, ctx);
  return {ctx,saved,requests,x};
}
test('명령·포트·점유자·포트 종료·로그가 카드에 함께 있고 로그 HTML은 실행되지 않는다',()=>{
  const {ctx,x}=ui(); const html=ctx.plProjectFeed('dev-tools',x,x.feeds[0]);
  assert.match(html,/name="command"/); assert.match(html,/name="port"/);assert.match(html,/PID 123/);assert.match(html,/포트 종료/);assert.match(html,/실행 로그/);assert.match(html,/&lt;script>unsafe/);assert.doesNotMatch(html,/<script>unsafe/);
});
test('고른 명령과 포트는 다시 렌더링해도 남고 실행 요청의 values로 전달된다',async()=>{
  const {ctx,saved,requests}=ui(); const key=vm.runInContext("plProjectKey('dev-tools', '/code/web')", ctx);
  saved.set(key,{command:'pnpm dev:mock',port:'8093'});
  const choice=ctx.plProjectChoice('dev-tools',item);assert.equal(choice.command,'pnpm dev:mock');assert.equal(choice.port,'8093');
  const html=ctx.plProjectFeed('dev-tools',ctx.PL.st.plugins['dev-tools'],{name:'프로젝트',input_values:true});assert.match(html,/value="8093"/);
  await ctx.plProjectSend('dev-tools','프로젝트',item.id,'띄우기',{command:choice.command,port:choice.port});
  assert.equal(requests[0].body.values.port,'8093');assert.equal(requests[0].body.values.command,'pnpm dev:mock');assert.equal(requests[0].body.workflow,'띄우기');
});
test('실행 API 오류가 카드에 남고 다음 실행으로 복구할 수 있다',async()=>{
  const {ctx,x}=ui();ctx.papi=async()=>{throw Error('EADDRINUSE · 8084번 사용 중');};
  await ctx.plProjectSend('dev-tools','프로젝트',item.id,'띄우기',{port:'8084'});
  assert.match(ctx.plProjectFeed('dev-tools',x,x.feeds[0]),/EADDRINUSE/);
  ctx.papi=async()=>({applied:true});await ctx.plProjectSend('dev-tools','프로젝트',item.id,'띄우기',{port:'8093'});
  assert.doesNotMatch(ctx.plProjectFeed('dev-tools',x,x.feeds[0]),/EADDRINUSE/);
});

test('실행기를 다시 불러오기 전에는 포트 입력 적용을 막고 재시작을 안내한다',()=>{
  const {ctx,x}=ui();const html=ctx.plProjectFeed('dev-tools',x,{name:'프로젝트'});
  assert.match(html,/PKM 앱을 다시 켜 주세요/);assert.match(html,/name="port"[^>]*disabled/);
});

const projectItem = (name, running) => ({ ...item, id:`/code/${name}`, title:name, vars:{ ...item.vars, project:JSON.stringify({ ...JSON.parse(item.vars.project), running }) } });
const cardOrder = html => [...html.matchAll(/data-project="([^"]+)"/g)].map(m => m[1]);

test('방문 시 실행 중인 카드가 먼저 나오고, 실행 상태 색을 구분한다',()=>{
  const {ctx,x}=ui();
  const items=[projectItem('a',false),projectItem('b',true),projectItem('c',false),projectItem('d',true)];
  x.state.feeds['프로젝트'].items=items;
  ctx.plProjectVisit('#/plugins/dev-tools');
  const html=ctx.plProjectFeed('dev-tools',x,x.feeds[0]);
  assert.deepEqual(cardOrder(html),['/code/b','/code/d','/code/a','/code/c']);
  assert.match(html,/class="pl-project pl-project-running" data-project="\/code\/b"/);
  assert.match(html,/class="pl-project" data-project="\/code\/a"/);
  assert.deepEqual(items.map(it=>it.title),['a','b','c','d'],'서버 목록 자체의 순서는 바꾸지 않는다');
});

test('켜거나 끄고 다시 그려도 위치 유지, 다른 페이지를 다녀온 뒤에만 다시 정렬한다',()=>{
  const {ctx,x}=ui(), feed=x.feeds[0];
  x.state.feeds['프로젝트'].items=[projectItem('a',false),projectItem('b',true),projectItem('c',false)];
  ctx.plProjectVisit('#/plugins/dev-tools');
  assert.deepEqual(cardOrder(ctx.plProjectFeed('dev-tools',x,feed)),['/code/b','/code/a','/code/c']);
  x.state.feeds['프로젝트'].items=[projectItem('a',false),projectItem('b',false),projectItem('c',true)];
  ctx.plProjectVisit('#/plugins/dev-tools');
  const updated=ctx.plProjectFeed('dev-tools',x,feed);
  assert.deepEqual(cardOrder(updated),['/code/b','/code/a','/code/c']);
  assert.match(updated,/class="pl-project pl-project-running" data-project="\/code\/c"/);
  assert.match(updated,/class="pl-project" data-project="\/code\/b"/);
  ctx.plProjectVisit('#/now');
  ctx.plProjectVisit('#/plugins/dev-tools');
  assert.deepEqual(cardOrder(ctx.plProjectFeed('dev-tools',x,feed)),['/code/c','/code/a','/code/b']);
});

test('목록 갱신과 검색 렌더링에도 기존 카드 순서를 유지하고 새 항목은 뒤에 붙인다',()=>{
  const {ctx,x}=ui(),feed=x.feeds[0];
  x.state.feeds['프로젝트'].items=[projectItem('a',false),projectItem('b',true)];
  ctx.plProjectVisit('#/plugins/dev-tools');ctx.plProjectFeed('dev-tools',x,feed);
  x.state.feeds['프로젝트'].items=[projectItem('new',true),projectItem('a',true),projectItem('b',false)];
  assert.deepEqual(cardOrder(ctx.plProjectFeed('dev-tools',x,feed)),['/code/b','/code/a','/code/new']);
  x.state.feeds['프로젝트'].items=[projectItem('a',true),projectItem('new',true)];
  assert.deepEqual(cardOrder(ctx.plProjectFeed('dev-tools',x,feed)),['/code/a','/code/new']);
});

// 한 줄 목록(view: inline) — 항목의 starts로 버튼을 고르고, more: error면 [자세히]는 멈췄을 때만
const inlineCode = source.slice(source.indexOf('function plInlineFeed('), source.indexOf('// 단계 결과의 change 버튼'));
function inline(item, runs, feed = {}){
  const f = { name:'domain-proxy', view:'inline', starts:['실행','중지','현재 IP로 fedev 등록'], more:'error', ...feed };
  const x = { state:{ feeds:{ 'domain-proxy':{ items:[item], ok:true } }, runs } };
  const ctx = vm.createContext({ PL:{ sent:{}, picked:{} }, PLF:{},
    esc:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
    plIsRunner:()=>true, plRunner:()=>'', plUrl:s=>s, plFindText:it=>it.title, plFindHit:()=>true, plFeedError:()=>'', section:(h,b)=>h+b,
    plKept:(id,f,items)=>items.map(it=>({it,gone:false})), plBulk:()=>'', plBadge:t=>`<i>${t}</i>`, plTime:()=>'14:02', plMin:()=>1, plRunLine:()=>'',
    plStepNow:r=>r.steps.find(s=>!['done','skipped'].includes(s.status))||r.steps[r.steps.length-1],
    plVerdictOf:r=>{ const st=[...r.steps].reverse().find(s=>s.output&&s.output.verdict); return st?{v:st.output.verdict,findings:[],step:st}:null; },
    plFindAct:()=>null, plStartsOf:(f,it)=>Array.isArray(it&&it.starts)?f.starts.filter(w=>it.starts.includes(w)):f.starts, plFinds:()=>'', plFoldOf:()=>null, plAskActs:()=>'<button>끄고 실행</button>', plLastChange:()=>null, plChangeBtn:()=>'', plUnfilled:()=>false });
  vm.runInContext(inlineCode, ctx);
  return ctx.plInlineFeed('dev-tools', x, f);
}
const proxyItem = starts => ({ id:'domain-proxy', title:'domain-proxy', meta:['멈춤'], tags:[], starts, vars:{} });
const runOf = (workflow, status, step) => ({ id:'r1', feed:'domain-proxy', workflow, status, item:{ id:'domain-proxy' }, finished:'2026-11-23T05:02:00Z', steps:[{ key:'실행', name:'domain-proxy 실행', status:status==='stopped'?'error':'done', ...step }] });
test('domain-proxy 카드: 상태에 맞는 실행 또는 중지 버튼 하나만 보인다',()=>{
  const off=inline(proxyItem(['실행','현재 IP로 fedev 등록']),[]);
  assert.match(off,/data-wf="실행"/);assert.doesNotMatch(off,/data-wf="중지"/);assert.match(off,/data-wf="현재 IP로 fedev 등록"/);
  assert.match(off,/btn-tonal btn-sm" type="button" data-pl="start"[^>]*data-wf="실행"/,'보이는 것 가운데 첫 번째가 주 버튼');
  const on=inline(proxyItem(['중지','현재 IP로 fedev 등록']),[]);
  assert.match(on,/btn-tonal btn-sm" type="button" data-pl="start"[^>]*data-wf="중지"/);assert.doesNotMatch(on,/data-wf="실행"/);
  const all=inline({...proxyItem(), starts:undefined},[]);
  assert.match(all,/data-wf="실행"/);assert.match(all,/data-wf="중지"/,'starts를 내지 않는 항목은 모두 보인다');
});
test('domain-proxy 카드: [자세히]는 멈췄을 때만 보이고, 끝나면 결과 한 줄만 보인다',()=>{
  const done=inline(proxyItem(['중지','현재 IP로 fedev 등록']),[runOf('실행','done',{output:{verdict:{title:':8080에서 실행 중'}}})]);
  assert.match(done,/:8080에서 실행 중/);assert.doesNotMatch(done,/자세히/);assert.match(done,/data-wf="중지"/);
  const stopped=inline(proxyItem(['실행','현재 IP로 fedev 등록']),[runOf('실행','stopped',{error:'domain-proxy가 바로 멈췄어요 — PROXY_PORT를 바꿔 주세요\nlog'})]);
  assert.match(stopped,/자세히/);assert.match(stopped,/PROXY_PORT를 바꿔 주세요/);assert.match(stopped,/처음부터 다시/);assert.match(stopped,/data-wf="실행"/);
  const other=inline(proxyItem(['실행']),[runOf('실행','done',{})],{more:undefined});
  assert.match(other,/자세히/,'more를 적지 않은 목록은 전처럼 늘 보인다');
});

test('domain-proxy 카드: 답을 기다리는 워크플로우 버튼은 잠그지 않고 답하는 화면으로 보낸다',()=>{
  const feed={starts:['실행','중지','현재 IP로 fedev 등록','경로 넘기기']};
  const asked={id:'r9',feed:'domain-proxy',workflow:'경로 넘기기',status:'input',item:{id:'domain-proxy'},steps:[{key:'넘기기',name:'경로 넘기기',status:'input',ask:{question:'어느 경로를?',free:true}}]};
  // 그 뒤에 다른 워크플로우(실행)를 돌려 카드 상태가 그쪽 결과로 바뀐 경우 — 예전에는 '경로 넘기기 중'으로 잠긴 채 답할 길이 없었다
  const html=inline(proxyItem(['중지','현재 IP로 fedev 등록','경로 넘기기']),[runOf('실행','done',{output:{verdict:{title:':8080에서 실행 중'}}}),asked],feed);
  assert.match(html,/href="#\/plugins\/dev-tools\/run\/r9"[^>]*>경로 넘기기 이어서<\/a>/);
  assert.doesNotMatch(html,/data-wf="경로 넘기기"/);
  const running=inline(proxyItem(['중지','경로 넘기기']),[runOf('실행','done',{output:{verdict:{title:'x'}}}),{...asked,status:'running'}],feed);
  assert.match(running,/data-wf="경로 넘기기"[^>]*disabled[^>]*>경로 넘기기 중</,'도는 중이면 전처럼 잠근다');
});
