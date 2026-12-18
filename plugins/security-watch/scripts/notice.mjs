#!/usr/bin/env node
// 보안 공지 대응 — 아지트 보안 공지를 가져오고, 공지마다 작업 폴더를 준비하고, 에이전트가 남긴 report.json을 사람이 볼 모양으로 정리한다. 결과는 JSON 한 줄.
//   node notice.mjs list   --api=https://api.agit.in/v2 --web=https://kakao.agit.in --groups=4 --match='보안\s*공지' --days=14
//   node notice.mjs fetch  --api=… --id=<글 번호> --title=<제목> --projects=$'~/code/*' --exclude=$'phocus' --worktrees=~/.pkm-worktrees/security
//   node notice.mjs gate   --dir=<공지 작업 폴더> --relevant=true|false --reason=… --severity=높음 --must=필수 --impact=… --why=… --deadline=… --auto=필수 --title=… --url=… [--answer=go|skip]
//   node notice.mjs report --dir=<공지 작업 폴더> --relevant=true|false --reason=<판단 이유> --go=true|false
// 아지트 토큰은 환경 변수 AGIT_TOKEN. 읽기만 하고 아지트에 아무것도 쓰지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const opt = argv => Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), ''] : [a.slice(2, i), a.slice(i + 1)]; }));
const argval = v => { const s = String(v ?? ''); return s.startsWith('@file:') ? fs.readFileSync(s.slice(6), 'utf8') : s; };   // 큰 인자는 실행기가 파일로 넘긴다
const home = p => String(p || '').trim().replace(/^~(?=\/|$)/, os.homedir());
const lines = v => argval(v).split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isDir = d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const epoch = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : null; };
const ymd = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// 글 본문 → 제목 줄. 첫 몇 줄에서 멘션 링크·마크다운 기호를 걷어 내고, 규칙에 맞는 첫 줄을 제목으로 본다
export const plain = s => String(s || '')
  .replace(/\[(@@?[^\]]*)\]\([^)]*\)/g, ' ')        // [@group](…) 같은 멘션
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')          // 나머지 링크는 글자만
  .replace(/\\([[\]()*_#>`~\\-])/g, '$1')           // \[ \] 같은 이스케이프
  .replace(/\*+/g, '')
  .replace(/^[#>\s*_]+|[*_\s]+$/g, '')
  .replace(/\s+/g, ' ').trim();
export function titleOf(text, re){
  const rows = String(text || '').split('\n').map(plain).filter(Boolean).slice(0, 5);
  return rows.find(r => re.test(r)) || null;
}
export const cves = text => [...new Set((String(text || '').match(/CVE-\d{4}-\d{4,}/gi) || []).map(s => s.toUpperCase()))];
// 공지마다 같은 이름: CVE가 있으면 그것, 없으면 아지트 글 번호
export const slugOf = (id, text) => { const c = cves(text)[0]; return c ? c.toLowerCase() : `agit-${String(id).replace(/[^\w-]/g, '')}`; };

// 프로젝트 목록: 설정(한 줄에 폴더 하나, "폴더/*"는 그 아래 git 저장소 모두) → 비면 개발 도구 플러그인의 프로젝트 칸
export function devToolsProjects(conf){
  for (const prof of Object.values((conf && conf.profiles) || {})){
    const v = prof && prof.plugins && prof.plugins['dev-tools'] && prof.plugins['dev-tools'].settings && prof.plugins['dev-tools'].settings.projects;
    if (v && String(v).trim()) return String(v);
  }
  return '';
}
export function resolveProjects(spec, exclude){
  const skip = new Set(exclude.map(s => path.basename(home(s))));
  const out = [], seen = new Set();
  const add = d => { const r = path.resolve(d); if (seen.has(r) || !fs.existsSync(path.join(r, '.git'))) return; if (skip.has(path.basename(r))) return; seen.add(r); out.push({ name: path.basename(r), path: r }); };
  for (const l of spec){
    const p = home(l);
    if (/\/\*$/.test(p)){ const root = p.slice(0, -2); let subs = []; try { subs = fs.readdirSync(root).filter(n => !n.startsWith('.')).sort(); } catch {} for (const n of subs) if (isDir(path.join(root, n))) add(path.join(root, n)); }
    else if (isDir(p)) add(p);
  }
  return out;
}

// 위험도: 판단 AI가 매긴 값. 공지가 잦아서 사람이 이 한 줄만 보고 지금 손댈지 고른다
const SEVERITY = ['긴급', '높음', '보통', '낮음'], MUST = ['필수', '권장', '선택'];
export function riskOf(o){
  const pick = (v, list, d) => list.includes(String(v ?? '').trim()) ? String(v).trim() : d;
  const one = (v, n) => argval(v).replace(/\s+/g, ' ').trim().slice(0, n);
  return { severity: pick(o.severity, SEVERITY, '높음'), must: pick(o.must, MUST, '필수'), impact: one(o.impact, 200), why: one(o.why, 300), deadline: one(o.deadline, 40) };   // 모르면 높게 — 놓치는 쪽보다 한 번 더 보는 쪽
}
export const riskTitle = r => [r.must, `위험 ${r.severity}`, r.deadline && `${r.deadline}까지`].filter(Boolean).join(' · ');
export const riskText = r => [r.impact && `패치 안 하면: ${r.impact}`, r.why && `근거: ${r.why}`].filter(Boolean).join('\n');
// 뒤 단계(결과·PR 올리기)의 판정에도 위험도를 붙인다 — 목록 줄에는 마지막 판정만 보여서, 붙이지 않으면 한 번 본 위험도가 사라진다
export function withRisk(verdict, risk){
  if (!verdict || !risk || !risk.must || risk.relevant === false || risk.declined) return verdict;
  const tag = `${risk.must} · 위험 ${risk.severity} · `;
  if (String(verdict.title || '').startsWith(tag)) return verdict;
  const line = [risk.deadline && `기한 ${risk.deadline}`, risk.impact && `패치 안 하면: ${risk.impact}`].filter(Boolean).join('. ');
  return { ...verdict, title: `${tag}${verdict.title || ''}`, text: [line, verdict.text].filter(Boolean).join('\n') };
}
// 하지 않기로 한 공지: 왜 안 하는지 한마디. 관계없음, 영향이 낮음, 크지 않음, 직접 넘김
export const whyNot = r => !r || r.relevant === false ? 'FE 프로젝트와 관계없어요' : r.severity === '낮음' ? '영향이 낮아요' : r.severity === '보통' ? '영향이 크지 않아요' : '직접 넘겼어요';
export const declinedVerdict = r => ({ tone: 'ok', title: `대응 안 함 · ${whyNot(r)}`,
  text: !r || r.relevant === false ? String((r && r.reason) || '') : [riskTitle(r), riskText(r)].filter(Boolean).join('\n') });
// 설정 '바로 고칠 공지': 필수(기본)·권장·모두 — 이 안에 들면 묻지 않고 점검한다
export const autoGo = (must, level) => { const lv = String(level || '').trim(); return MUST.indexOf(must) < (lv === '모두' ? 3 : lv === '권장' ? 2 : 1); };

// 설정 '뺄 프로젝트'에 든 레포는 이미 점검한 결과에서도 숨긴다(결과 파일·작업 폴더·커밋은 그대로 둔다)
export function withoutExcluded(report, exclude){
  const skip = new Set(lines(exclude).map(s => path.basename(home(s))));
  if (!report || !Array.isArray(report.repos) || !skip.size) return report;
  return { ...report, repos: report.repos.filter(r => !(r && skip.has(r.name))) };
}

// report.json → 판정과 레포별 짚은 곳. 고친 것·실패를 먼저, 괜찮은 것은 뒤로
const STATUS = { fixed: '고침', failed: '실패', ok: '괜찮음', skip: '해당 없음' };
const RISK = { server: '서버', ci: 'CI 빌드', none: '' };
// 레포 한 줄 요약: 에이전트가 적은 core, 없으면 고친 값에서 바뀐 버전만 뽑아 "24.22.1 → 24.22.3 · 3곳"
export function coreOf(r){
  if (r.core && String(r.core).trim()) return String(r.core).trim().slice(0, 80);
  const ch = (Array.isArray(r.changes) ? r.changes : []).filter(c => c && c.file);
  if (r.status !== 'fixed' || !ch.length) return String(r.problem || '').split(/(?<=[.。])\s|\n/)[0].slice(0, 80);
  const ver = v => { const m = String(v ?? '').match(/\d+(?:\.\d+)*/g); return m ? m[m.length - 1] : String(v ?? '').trim().slice(0, 20); };
  const pairs = [...new Set(ch.map(c => `${ver(c.before)} → ${ver(c.after)}`))];
  return `${pairs.slice(0, 2).join(', ')}${pairs.length > 2 ? ` 외 ${pairs.length - 2}` : ''} · ${ch.length}곳`;
}
// 워크(메신저)에 붙여 넣을 공유 글. 사용자가 맵도메인_FE챕터 방에 직접 써 온 보안공지 글의 모양을 따른다:
//   인사 → 한 줄 결론(대응 PR 예정 / 해당 사항 없음) → 공지 링크 → 내용(패치 안 하면 생길 일, 급한지) → 대상 레포(백틱)
// 워크는 마크다운을 그린다. 공지 제목의 대괄호는 링크 글자 안에서 \[ \]로 적는다
const URGENCY = { 필수: '운영 서버에 닿는 부분이 있어 우선 대응이 필요해 보입니다.', 권장: '긴급한 상황은 아니라서 다음 배포에 포함되어 나가면 될 것 같습니다.', 선택: '긴급 대응이 필요한 상황은 아닌 듯하지만, 확인 차원에서 공유드립니다.' };
// "vitest 4.0.18 → 4.1.12 외 8개" → "vitest 4.0.18에서 4.1.12로 외 8개". 화살표 바로 뒤 버전에만 '로'를 붙인다
const arrowless = s => String(s || '').replace(/\s*→\s*([\w.@:/+-]*\d[\w.@:/+-]*)/g, '에서 $1로').replace(/\s*[·→]\s*/g, ', ');
function repoLine(r){
  const ch = (Array.isArray(r.changes) ? r.changes : []).filter(c => c && c.file);
  if (r.core && String(r.core).trim()) return `\`${r.name}\`: ${arrowless(String(r.core).trim()).slice(0, 80)}`;   // 에이전트가 적은 한 줄 핵심(무엇을 어떤 버전으로)이 가장 읽기 쉽다
  if (r.status === 'fixed' && ch.length) return `\`${r.name}\`: ${ch[0].file} ${String(ch[0].before ?? '').trim()}에서 ${String(ch[0].after ?? '').trim()}로${ch.length > 1 ? ` 외 ${ch.length - 1}곳` : ''}`;
  return `\`${r.name}\`: ${arrowless(String(r.problem || '').split(/(?<=[.。])\s|\n/)[0]).slice(0, 80)}`;
}
const linkOf = (title, url) => { const t = String(title || '보안공지').trim().replace(/([[\]])/g, '\\$1'); return url ? `[${t}](${url})` : t; };
export function shareText({ title, url, risk, report }){
  if (!risk && report) risk = { relevant: true };   // 위험도를 남기기 전에 점검한 공지 — 고친 내용만
  const hi = ['안녕하세요. 🙇‍♂️', ''], notice = ['공지', `- ${linkOf(title, url)}`];
  if (!risk || risk.relevant === false)
    return [...hi, '올라온 보안공지는 FE 프로젝트에 해당 사항이 없는 것으로 보여 공유드립니다.', ...(risk && risk.reason ? [`- ${risk.reason}`] : []), '', ...notice].join('\n');
  // 위험도를 매긴 근거(why)는 화면에만 두고 팀 글에는 넣지 않는다. 생길 일이 이미 '~않으면'으로 시작하면 조건을 겹쳐 붙이지 않는다
  const impact = String(risk.impact || '').trim().replace(/[.。]$/, '');
  const repos = (report && Array.isArray(report.repos) ? report.repos : []).filter(r => r && r.name);
  const fixed = repos.filter(r => r.status === 'fixed'), failed = repos.filter(r => r.status === 'failed'), touched = fixed.length || failed.length;
  // 고칠 레포가 없으면 '패치하지 않으면'은 우리 얘기가 아니다 — 취약점이 무엇인지로만 적는다
  const body = [impact && `- ${(touched || risk.declined) && !/않으면|하면\s/.test(impact.slice(0, 30)) ? `패치하지 않으면 ${impact}` : impact}.`, risk.deadline && `- 조치 기한: ${risk.deadline}`].filter(Boolean);
  const action = String((report && report.action) || '').trim();
  if (risk.declined)
    return [...hi, '올라온 보안공지는 FE 프로젝트에 영향이 낮아 이번에는 대응하지 않으려고 합니다.', '', ...notice, ...(body.length ? ['', '내용', ...body] : [])].join('\n');
  // 결론은 점검 결과로 정한다. 공지의 등급(필수)이 높아도 우리 레포가 해당하지 않으면 '이슈 없음'이다
  const lead = !report ? '보안공지가 올라와 FE 프로젝트 영향을 확인하고 있어 먼저 공유드립니다.'
    : touched ? `보안공지에 해당하는 프로젝트가 있어 대응 PR 예정입니다.${risk.must ? ` ${URGENCY[risk.must] || ''}` : ''}`.trim()
    : action ? `보안공지에 FE 레포 수정은 필요 없지만, ${String(report.action_short || '').trim() || '아래 조치가 필요해 보여'} 공유드립니다.`   // 진단·시트 작성·로컬 업데이트처럼 코드 밖의 일. 결론 줄에 조치 이름을 바로(사용자 최종본 2026-12-18)
    : '올라온 보안공지는 FE 프로젝트 내 이슈가 없는 것으로 보입니다.';
  const out = [...hi, lead, '', ...notice];
  if (body.length) out.push('', '내용', ...body);
  if (report && !touched && report.summary && !action) out.push('', '확인 결과', `- ${String(report.summary).trim()}`);
  if (action) out.push('', '할 일', `- ${action}`);
  if (fixed.length) out.push('', `대상 레포 ${fixed.length}개`, ...fixed.map(r => `- ${repoLine(r)}`));
  if (failed.length) out.push('', `확인이 더 필요한 레포 ${failed.length}개`, ...failed.map(r => `- ${repoLine(r)}`));
  return out.join('\n').slice(0, 4000);
}
export const shareFinding = text => ({ where: '워크 공유', tag: '공유', title: '팀에 붙여 넣을 리포트 · [문구 복사]로 워크에 붙여 넣어요', text, copy: text });   // 접지 않는다 — 열자마자 보이고 바로 복사

export function summarize(report, risk, meta){
  const repos = (report && Array.isArray(report.repos) ? report.repos : []).filter(r => r && typeof r === 'object' && r.name);
  const order = { fixed: 0, failed: 1, ok: 2, skip: 3 };
  repos.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
  const n = s => repos.filter(r => r.status === s).length;
  const fixed = n('fixed'), failed = n('failed');
  const findings = repos.map(r => {
    const rows = [];
    for (const c of (Array.isArray(r.changes) ? r.changes : []).slice(0, 12)) if (c && c.file) rows.push(`고친 곳: ${c.file}${c.line ? `:${c.line}` : ''}  전 ${c.before ?? ''}  후 ${c.after ?? ''}`);
    if (r.tests) rows.push(`검증: ${r.tests}`);
    if (r.base || r.commit) rows.push(`브랜치: ${[r.branch, r.base && `(기준 ${r.base})`, r.commit].filter(Boolean).join(' ')}`);
    if (r.todo) rows.push(`할 일: ${r.todo}`);
    const where = [r.name, RISK[r.risk]].filter(Boolean).join(' · ');
    // 줄에는 한 줄 요약만, 문제 설명·고친 곳·검증은 접어 둔다(more)
    const f = { where, tag: STATUS[r.status] || String(r.status || ''), title: coreOf(r), text: [r.problem && `문제: ${r.problem}`, ...rows].filter(Boolean).join('\n').slice(0, 1800), more: true, ...(['ok', 'skip'].includes(r.status) ? { fold: true } : {}) };
    if (r.status === 'fixed' && r.path && r.branch) f.copy = `git -C ${r.path} show ${r.branch}`;
    return f;
  });
  const counts = [fixed && `고침 ${fixed}`, failed && `실패 ${failed}`, n('ok') && `괜찮음 ${n('ok')}`, n('skip') && `해당 없음 ${n('skip')}`].filter(Boolean).join(' · ');
  const verdict = fixed || failed
    ? { tone: 'bad', title: `레포 ${fixed}개에 수정 커밋을 만들었어요${failed ? `, ${failed}개는 고치지 못했어요` : ''}`, text: String(report.summary || counts) }
    : { tone: 'ok', title: '고칠 곳이 없어요', text: String(report.summary || counts || '점검한 레포가 없어요') };
  if (meta) findings.unshift(shareFinding(shareText({ ...meta, risk, report })));
  return { verdict: withRisk(verdict, risk), findings, fixed, failed, summary: counts || '점검 결과 없음' };
}

async function agit(api, p){
  const token = process.env.AGIT_TOKEN;
  if (!token) throw new Error('아지트 토큰이 없어요. 플러그인 설정에서 넣어 주세요');
  let r;
  try { r = await fetch(`${api}${p}`, { headers: { accept: 'application/json', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw new Error(e && e.name === 'TimeoutError' ? '아지트가 20초 안에 답하지 않았어요' : '아지트에 닿지 않아요. 회사망·VPN 연결을 확인해 주세요'); }
  if (r.status === 401 || r.status === 403) throw new Error('아지트 토큰이 맞지 않거나 만료됐어요. 플러그인 설정에서 다시 넣어 주세요');
  if (!r.ok) throw new Error(`아지트가 ${r.status}로 답했어요`);
  return r.json();
}

async function main(){
  const [cmd, ...rest] = process.argv.slice(2);
  const o = opt(rest);
  const done = obj => { process.stdout.write(JSON.stringify(obj) + '\n'); process.exit(0); };
  const failWith = msg => { process.stdout.write(JSON.stringify({ error: msg }) + '\n'); process.exit(1); };
  const api = String(o.api || 'https://api.agit.in/v2').trim().replace(/\/+$/, '');
  try {
    if (cmd === 'list'){
      let re; try { re = new RegExp(o.match || '보안\\s*공지'); } catch { failWith(`공지 제목 규칙이 정규식이 아니에요: ${o.match}`); }
      const since = Date.now() - Math.max(1, parseInt(o.days, 10) || 14) * 86400000;
      const web = /^https?:\/\/[^/\s]+/.test(String(o.web || '').trim()) ? String(o.web).trim().replace(/\/+$/, '') : '';
      const groups = String(o.groups || '4').split(/[,\s]+/).filter(g => /^\d+$/.test(g));
      if (!groups.length) failWith('볼 그룹 번호를 적어 주세요');
      const items = [];
      for (const g of groups){
        let latest = null;
        for (let page = 0; page < 10; page++){   // 20개씩, 기간을 넘거나 10쪽까지
          const d = await agit(api, `/wall_messages?group_id=${g}&limit=20&is_parent=true${latest ? `&latest=${latest}` : ''}`);
          const list = (d && d.wall_messages) || [];
          for (const m of list){
            const at = epoch(m.created_time);
            if (at && at < since) continue;
            const title = titleOf(m.text, re);
            if (!title) continue;
            const edited = epoch(m.modified_time);
            items.push({ id: String(m.id), title: title.slice(0, 200), url: web ? `${web}/g/${g}/wall/${m.id}` : '', at: at ? new Date(at).toISOString() : null,
              meta: [at && ymd(at), edited && at && edited - at > 60000 && `${ymd(edited)} 수정`].filter(Boolean), tags: cves(m.text).slice(0, 2),
              version: String(m.modified_time || m.created_time || ''), vars: { group: g } });
          }
          const last = list[list.length - 1];
          if (list.length < 20 || !last || (epoch(last.created_time) || 0) < since) break;
          latest = last.id;
        }
      }
      items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      done({ items });
    }

    if (cmd === 'fetch'){
      if (!/^\d+$/.test(String(o.id || ''))) failWith('공지 글 번호가 없어요');
      const d = await agit(api, `/wall_messages/${o.id}`);
      const m = (d && d.wall_message) || {};
      const text = String(m.text || '');
      if (!text.trim()) failWith('공지 본문이 비어 있어요');
      const root = home(o.worktrees || '~/.pkm-worktrees/security');
      if (!path.isAbsolute(root)) failWith(`작업 폴더를 만들 곳이 절대 경로가 아니에요: ${o.worktrees}`);
      const slug = slugOf(o.id, `${o.title || ''}\n${text}`);
      const dir = path.join(root, slug);
      fs.mkdirSync(dir, { recursive: true });
      const spec = lines(o.projects);
      const projects = resolveProjects(spec.length ? spec : lines(devToolsProjects(readJSON(path.join(os.homedir(), '.pkm-app', 'runner.json')))), lines(o.exclude));
      if (!projects.length) failWith('점검할 프로젝트가 없어요. 플러그인 설정의 "점검할 프로젝트"나 개발 도구의 프로젝트 칸을 채워 주세요');
      const title = String(o.title || plain(text.split('\n').find(l => plain(l)) || '') || `아지트 글 ${o.id}`);
      fs.writeFileSync(path.join(dir, 'notice.md'), `# ${title}\n\n- 글 번호: ${o.id}\n- 가져온 때: ${new Date().toISOString()}\n\n${text}\n`);
      fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify(projects, null, 2));
      for (const f of ['report.json', 'risk.json']) try { fs.rmSync(path.join(dir, f)); } catch {}   // 지난 실행의 결과를 새 결과로 착각하지 않게
      done({ dir, branch: `security/${slug}`, title, names: projects.map(p => p.name).join(', '), count: projects.length, _text: text.slice(0, 20000),
        summary: `프로젝트 ${projects.length}개 · 브랜치 security/${slug}` });
    }

    if (cmd === 'gate'){
      const r = riskOf(o);
      const dir = home(o.dir);
      const relevant = String(o.relevant) === 'true';
      const answer = String(o.answer || '').trim();
      const risk = { ...r, relevant, reason: String(o.reason || ''), ...(relevant && answer === 'skip' ? { declined: true } : {}) };
      if (dir && isDir(dir)) try { fs.writeFileSync(path.join(dir, 'risk.json'), JSON.stringify(risk, null, 2)); } catch {}   // 결과·올리기 단계가 판정과 공유 리포트에 함께 보인다
      const share = [shareFinding(shareText({ title: o.title, url: o.url, risk }))];
      const verdict = relevant ? { tone: r.must === '선택' ? 'ok' : 'bad', title: riskTitle(r), text: riskText(r) } : declinedVerdict(risk);
      if (!relevant) done({ go: false, verdict, findings: share, summary: '대응 안 함' });
      if (answer === 'skip') done({ go: false, verdict: declinedVerdict(risk), findings: share, summary: `대응 안 함 · ${r.must}` });
      if (answer === 'go' || autoGo(r.must, o.auto)) done({ go: true, verdict, summary: `${riskTitle(r)} · 점검` });
      done({ go: false, verdict, findings: share, summary: `${r.must} · 점검할지 묻는 중`,
        ask: { question: `${r.must} 공지예요. 내 프로젝트를 점검하고 고칠까요?`, hint: r.must === '권장' ? '다음 배포 때 함께 올리면 되는 정도예요' : '다른 일로 버전을 올릴 때 같이 해도 되는 정도예요', inline: true,
          choices: [{ value: 'go', label: '점검하고 고치기', recommended: r.must === '권장' }, { value: 'skip', label: '대응 안 함', recommended: r.must === '선택' }] } });
    }

    if (cmd === 'report'){
      const risk = readJSON(path.join(home(o.dir), 'risk.json')), meta = { title: o.title, url: o.url };
      if (String(o.relevant) !== 'true' || String(o.go) === 'false'){   // go가 비었으면(위험 단계가 없던 옛 실행을 다시 돌림) 점검한 결과를 그대로 보인다   // 하지 않기로 한 공지 — 왜 안 하는지 남긴다
        const no = String(o.relevant) !== 'true' ? { relevant: false, reason: String(o.reason || '') } : { ...(risk || {}), declined: true };
        done({ verdict: declinedVerdict(no), findings: o.title ? [shareFinding(shareText({ ...meta, risk: no }))] : [], summary: '대응 안 함' });
      }
      const file = path.join(home(o.dir), 'report.json');
      const report = withoutExcluded(readJSON(file), o.exclude);
      if (!report) failWith(`에이전트가 결과 파일을 남기지 않았어요: ${file}`);
      const s = summarize(report, risk, o.title ? meta : null);
      done({ verdict: s.verdict, findings: s.findings, fold_label: '고칠 곳이 없는 레포', fixed: s.fixed, failed: s.failed, summary: s.summary });
    }

    failWith('명령은 list, fetch, gate, report 중 하나예요');
  } catch (e) { failWith(e.message || String(e)); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
