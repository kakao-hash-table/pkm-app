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

// 줄의 [바꾸기] — 묻는 칸·선택지는 화면의 진짜 코드(plAskActs)로 그린다
const askCode = source.slice(source.indexOf('const plAskSig ='), source.indexOf('/* 피드 검색 칸'));
function rows(items, runs){
  const f = { name:'domain-proxy', view:'inline', starts:['실행','중지','현재 IP로 fedev 등록','도메인 더하기','경로 넘기기','바꾸기'], more:'error' };
  const x = { state:{ feeds:{ 'domain-proxy':{ items, ok:true } }, runs } };
  const ctx = vm.createContext({ PL:{ sent:{}, picked:{}, pickedSig:{} }, PLF:{},
    esc:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
    plIsRunner:()=>true, plRunner:()=>'', plUrl:s=>s, plFindText:it=>it.title, plFindHit:()=>true, plFeedError:()=>'', section:(h,b)=>h+b,
    plKept:(id,f,items)=>items.map(it=>({it,gone:false})), plBulk:()=>'', plBadge:t=>`<i>${t}</i>`, plTime:()=>'14:02', plMin:()=>1, plRunLine:()=>'',
    plStepNow:r=>r.steps.find(s=>!['done','skipped'].includes(s.status))||r.steps[r.steps.length-1],
    plVerdictOf:r=>{ const st=[...r.steps].reverse().find(s=>s.output&&s.output.verdict); return st?{v:st.output.verdict,findings:[],step:st}:null; },
    plFindAct:()=>null, plStartsOf:(f,it)=>Array.isArray(it&&it.starts)?f.starts.filter(w=>it.starts.includes(w)):f.starts, plFinds:()=>'', plFoldOf:()=>null, plLastChange:()=>null, plChangeBtn:()=>'', plUnfilled:()=>false });
  vm.runInContext(askCode + '\n' + inlineCode + '\nglobalThis.out = plInlineFeed("dev-tools", globalThis.x, globalThis.f);', Object.assign(ctx, { x, f }));
  return ctx.out.split('<li ').slice(1);
}
test('domain-proxy 줄: 줄마다 [바꾸기] 하나, 누르면 그 자리에 지금 값을 채운 칸과 [적용]·선택지가 나오고, 끝나면 결과 한 줄과 [바꾸기]가 다시 보인다',()=>{
  const card={ id:'domain-proxy', title:'domain-proxy', meta:['실행 중 · :8080'], tags:['실행 중'], starts:['중지','현재 IP로 fedev 등록','도메인 더하기','경로 넘기기'], vars:{} };
  const dom=(base,port)=>({ id:base, title:base, url:`https://${base}/`, meta:[`→ :${port}`], starts:['바꾸기'], vars:{ base, path:'', port:String(port) } });
  const items=[card, dom('map-hash.fedev.kakao.com',8084), dom('place-hash.fedev.kakao.com',8086), dom('mmap-hash.fedev.kakao.com',8090)];
  const run=(id,item,status,step)=>({ id, feed:'domain-proxy', workflow:'바꾸기', status, item:{ id:item }, finished:'2026-12-03T05:02:00Z', steps:[{ key:'바꾸기', name:'포트·주소 바꾸기', status:status==='input'?'input':'done', ...step }] });
  const ask={ type:'choice', question:'place-hash.fedev.kakao.com을(를) 몇 번 포트로 보낼까요?', hint:'지금 8086번이에요', value:'8086', free:true, free_type:'number', free_label:'적용', placeholder:'8086', inline:true,
    choices:[{ value:'rename', label:'주소 바꾸기' },{ value:'remove', label:'지우기', confirm:'place-hash.fedev.kakao.com을(를) ROUTES에서 지워요' },{ value:'no', label:'그만두기' }] };
  const [cardRow, idle, asking, done]=rows(items,[run('r1','place-hash.fedev.kakao.com','input',{ ask }), run('r2','mmap-hash.fedev.kakao.com','done',{ output:{ verdict:{ title:'mmap-hash.fedev.kakao.com → :8091로 바꿨어요 · 프록시를 다시 띄웠어요' } } })]);
  // 프록시 카드에는 줄의 [바꾸기]가 없고, 줄에는 [바꾸기]만 있다
  assert.match(cardRow,/data-wf="중지"/);assert.match(cardRow,/data-wf="도메인 더하기"/);assert.doesNotMatch(cardRow,/data-wf="바꾸기"/);
  assert.deepEqual([...idle.matchAll(/data-wf="([^"]+)"/g)].map(m=>m[1]),['바꾸기']);
  assert.match(idle,/btn-tonal btn-sm" type="button" data-pl="start"[^>]*data-item="map-hash.fedev.kakao.com"[^>]*data-wf="바꾸기"/,'줄의 하나뿐인 버튼이 주 버튼');
  assert.match(idle,/→ :8084/);
  // 묻는 중: 지금 포트를 채운 숫자 칸과 [적용], 아래에 선택지. 작업 화면으로 보내지 않는다
  assert.match(asking,/몇 번 포트로 보낼까요\?/);assert.match(asking,/지금 8086번이에요/);
  assert.match(asking,/<form class="pl-ianswer" data-pl-form="inline-answer"[^>]*data-run="r1"[^>]*data-step="바꾸기"[^>]*data-label="적용"/);
  assert.match(asking,/<input class="input" name="v" value="8086" placeholder="8086"[^>]*inputmode="numeric">/);
  assert.match(asking,/<button class="btn btn-primary btn-sm" type="submit">적용<\/button>/);
  assert.deepEqual([...asking.matchAll(/data-pl="choose"[^>]*data-value="([^"]+)"/g)].map(m=>m[1]),['rename','remove','no']);
  assert.match(asking,/data-value="remove"[^>]*data-confirm="place-hash.fedev.kakao.com을\(를\) ROUTES에서 지워요"/,'지우기는 누를 때 한 번 더 묻는다');
  assert.doesNotMatch(asking,/답하러 가기/);assert.doesNotMatch(asking,/data-wf="바꾸기"/,'묻는 동안에는 [바꾸기]를 다시 두지 않는다');
  // 끝난 줄: 결과 한 줄과 [바꾸기]. [자세히]는 없다(more: error)
  assert.match(done,/mmap-hash.fedev.kakao.com → :8091로 바꿨어요 · 프록시를 다시 띄웠어요/);assert.match(done,/data-wf="바꾸기"/);assert.doesNotMatch(done,/자세히/);
  // 하지 않은 까닭(판정이 나쁨)은 줄에 남기고 [자세히]를 둔다
  const [, , , refused]=rows(items,[run('r3','mmap-hash.fedev.kakao.com','done',{ output:{ verdict:{ tone:'bad', title:'마지막 도메인은 지울 수 없어요' } } })]);
  assert.match(refused,/pl-bad/);assert.match(refused,/마지막 도메인은 지울 수 없어요/);assert.match(refused,/자세히/);
});

test('history가 있는 한 줄 목록: 열 때 이미 끝낸 항목은 감추고, 보는 동안 끝낸 것은 제자리에 두며, 새 버전이 오면 다시 보인다', () => {
  const feed = { name:'답변', starts:['살펴보기'], start:'살펴보기', history:'히스토리', more:undefined };
  const item = (id, version) => ({ id, title:id, meta:[], tags:[], version, vars:{} });
  const run = (id, item_, version, status) => ({ id, feed:'답변', workflow:'살펴보기', status, item:{ id:item_, version }, finished:'2026-12-01T01:00:00Z', steps:[{ key:'제안', name:'제안', status:'done', output:{ verdict:{ title:'끝' } } }] });
  const PL = { sent:{}, picked:{}, keep:{} };
  const ctx = vm.createContext({ PL, PLF:{}, esc:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
    plIsRunner:()=>true, plRunner:()=>'', plUrl:s=>s, plFindText:it=>it.title, plFindHit:()=>true, plFeedError:()=>'', section:(h,b)=>h+b,
    plKept:(id,f,items)=>items.map(it=>({it,gone:false})), plBulk:()=>'', plBadge:t=>`<i>${t}</i>`, plTime:()=>'14:02', plMin:()=>1, plRunLine:()=>'',
    plStepNow:r=>r.steps[r.steps.length-1], plVerdictOf:r=>({v:r.steps[0].output.verdict,findings:[],step:r.steps[0]}),
    plFindAct:()=>null, plStartsOf:(f)=>f.starts, plFinds:()=>'', plFoldOf:()=>null, plAskActs:()=>'', plLastChange:()=>null, plChangeBtn:()=>'', plUnfilled:()=>false });
  vm.runInContext(inlineCode, ctx);
  const draw = (items, runs) => ctx.plInlineFeed('rv', { state:{ feeds:{ '답변':{ items, ok:true, at:'2026-12-01T00:00:00Z' } }, runs } }, feed);
  const items = [item('a', 'v1'), item('b', 'v1'), item('c', 'v2')];
  // 열 때: a는 끝냄(감춤), b는 내 차례, c는 예전 버전(v1)만 끝냄(새 답이 와서 다시 보임)
  let html = draw(items, [run('r1', 'a', 'v1', 'done'), run('r2', 'b', 'v1', 'input'), run('r3', 'c', 'v1', 'done')]);
  assert.doesNotMatch(html, /class="title">a</); assert.match(html, /class="title">b</); assert.match(html, /class="title">c</);
  assert.match(html, /처리한 1개는 감췄어요[\s\S]*data-pl="feed-tab"[^>]*data-tab="히스토리"/);
  // 보는 동안 b를 끝내도 제자리에 남는다
  html = draw(items, [run('r1', 'a', 'v1', 'done'), run('r2', 'b', 'v1', 'done'), run('r3', 'c', 'v1', 'done')]);
  assert.match(html, /class="title">b</, '보는 동안 끝낸 것은 떠날 때까지 둔다');
  // 화면을 새로 열면(keep이 비면) b도 감춘다
  PL.keep = {};
  html = draw(items, [run('r1', 'a', 'v1', 'done'), run('r2', 'b', 'v1', 'done'), run('r3', 'c', 'v1', 'done')]);
  assert.doesNotMatch(html, /class="title">b</); assert.match(html, /처리한 2개는 감췄어요/);
});
test('기록 탭: 끝낸 실행을 새것부터 결과 한 줄과 함께 보인다', () => {
  const code = source.slice(source.indexOf('function plHistory('), source.indexOf('// 단계 결과의 change 버튼'));
  const ctx = vm.createContext({ esc:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'), plUrl:s=>s, plTime:i=>i.slice(11,16), section:(h,b)=>h+b, plFinds:l=>`[finds ${l.length}]`,
    plVerdictOf:r=>({ v:r.steps[0].output.verdict, findings:r.steps[0].output.findings||[], step:r.steps[0] }) });
  vm.runInContext(code, ctx);
  const run = (id, title, at, status, out) => ({ id, feed:'답변', status, item:{ id:title, title, url:`http://gh/${title}` }, finished:at, steps:[{ key:'올리기', output:out }] });
  const x = { state:{ runs:[run('r1', '옛것', '2026-11-30T01:00:00Z', 'done', { verdict:{ title:'답글만 1개' }, outcome:{ title:'직접 처리함' } }),
    run('r2', '새것', '2026-12-01T02:00:00Z', 'done', { verdict:{ title:'커밋 abc를 올리고 답글 2개' }, outcome:{ title:'반영하고 답글 남김' }, findings:[{}, {}] }),
    run('r3', '진행중', '2026-12-01T03:00:00Z', 'input', { verdict:{ title:'x' } }), { ...run('r4', '다른목록', '2026-12-01T04:00:00Z', 'done', { verdict:{ title:'y' } }), feed:'요청' }] } };
  const html = ctx.plHistory('rv', x, [{ name:'답변' }]);
  assert.ok(html.indexOf('새것') < html.indexOf('옛것'), '새것부터'); assert.doesNotMatch(html, /진행중|다른목록/);
  assert.match(html, /✓ 반영하고 답글 남김<\/b><span>커밋 abc를 올리고 답글 2개/); assert.match(html, /짚은 곳 2개 보기<\/summary>\[finds 2\]/);
  assert.match(html, /href="#\/plugins\/rv\/run\/r2">자세히/);
  assert.match(ctx.plHistory('rv', { state:{ runs:[] } }, [{ name:'답변' }]), /아직 처리한 기록이 없어요/);
});
