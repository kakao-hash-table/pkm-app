---
pkm_plugin: 1
id: dev-tools
name: 개발 도구
version: 0.9.1
author: pkm
permissions:
  ai: [agent]
  agent_mode: auto
  bundled: [scripts/projects.mjs, scripts/devserver.mjs, scripts/agents.mjs, scripts/domain-proxy.mjs, scripts/repos.mjs, scripts/deploy.mjs]
  secrets:
    - { name: GITHUB_TOKEN, label: GitHub 토큰, optional: true, hint: "레포 탭이 팀원 PR 활동을 읽을 토큰. classic이면 repo, fine-grained면 Pull requests·Metadata 읽기면 돼요. 코드 리뷰 플러그인과 같은 토큰을 써요. 없으면 레포 탭은 노트만 보여요", url: "https://github.com/settings/tokens" }
settings:
  - { key: projects, label: "실행 · 프로젝트 폴더", type: lines, placeholder: "~/code/*", hint: "한 줄에 폴더 하나, 또는 프로젝트 폴더들이 모인 폴더를 폴더/*로 적어요. 레포 탭도 여기서 받아 둔 레포를 origin 주소로 찾아요" }
  - { key: legacy_ports, label: "실행 · 기존 웹 포트 설정", default: "~/Documents/obsidian-sync/_web/data/cc-run-ports.json", hint: "기존 웹에서 기억한 포트를 초기값으로 가져와요. 읽기만 하며, 이후 선택은 개발 도구가 기억해요. 비우면 가져오지 않아요" }
  - { key: members, label: "레포 · 팀원", type: lines, placeholder: "hash-table", hint: "GitHub 아이디를 한 줄에 하나. 이 사람들이 PR을 올린 레포를 모아요. hash.table처럼 점이 있으면 hash-table로 찾아요" }
  - { key: github_api, label: "레포 · GitHub API 주소", default: "https://api.github.com", hint: "github.com이면 그대로 두세요. 회사 GitHub(Enterprise)면 https://<주소>/api/v3" }
  - { key: days, label: "레포 · 볼 기간(일)", default: "183", hint: "오늘부터 며칠 전까지의 PR을 볼지. 기본은 반년" }
  - { key: exclude, label: "레포 · 빼 둘 레포", type: lines, placeholder: "gitops/*", hint: "새 노트를 만들지 않을 레포. owner/name, *를 쓸 수 있어요. [빼기]가 여기에 더하고 [레포 더하기]가 여기서 지워요" }
  - { key: clone_dir, label: "레포 · clone할 폴더", type: path, default: "~/code", hint: "[clone]으로 처음 받는 레포를 이 아래에 둬요. 노트 폴더 밖이어야 해요(노트는 GitHub로 동기화될 수 있어요)" }
  - { key: fe_group, label: "레포 · 노트 묶음", default: "FE 프로젝트", hint: "레포마다 맥락노트를 이 묶음(지식 › 맥락노트)에 둬요. 실행 탭은 노트의 로컬 폴더를 프로젝트로 더하고 노트의 실행 명령으로 띄워요" }
  - { key: domain_proxy, label: "도메인 · domain-proxy.js 위치", default: "~/Downloads/dkos3-nginx-master/domain-proxy.js", hint: "fedev 도메인을 로컬 포트로 잇는 domain-proxy.js. 프로젝트 포트를 이 파일의 ROUTES에서 권하고, 프록시 포트(PROXY_PORT)는 피해요. 도메인 탭의 [바꾸기]는 이 파일의 ROUTES와 PROXY_PORT를 고쳐요. 비우면 쓰지 않아요" }
  - { key: agent_dirs, label: "에이전트 · 폴더", type: lines, default: "~/.claude/agents", hint: "Claude Code 에이전트(.md)가 있는 폴더. 한 줄에 하나. 노트 폴더의 .claude/agents도 적을 수 있어요" }
---

FE 개발에서 하는 일을 목적별 탭으로 나눠, 탭을 고르면 바로 그 일의 버튼이 보여요. AI는 커밋과 push를 하지 않아요.

- **실행** — 내 컴퓨터의 프로젝트를 버튼 한 번으로 띄우고 멈춰요. 레포 노트의 실행 명령·포트로 띄우고, 고칠 것을 적으면 AI가 고치고, 사용성 점검을 맡기면 화면 코드를 읽고 짚어 줘요.
- **배포** — 받아 둔 레포의 지금 브랜치를 노트의 배포 줄에 있는 테스트 브랜치에 머지해 push하거나, 운영 태그 vYY.MM.DD를 push해요. 줄마다 지금 브랜치와 올릴 곳을 먼저 보이고, 고른 뒤 한 번 더 물어요. force push는 하지 않아요.
- **레포** — 팀원들의 GitHub PR로 팀이 손대는 레포를 모아 레포마다 맥락노트 하나(실행·배포·브랜치·지라를 한두 줄씩)로 관리해요. 받지 않은 레포는 [clone], 받은 레포는 [노트 최신화](AI가 위키·지라·아지트와 최근 PR·커밋을 읽고 노트를 고쳐요. 문서에 없으면 사람들이 실제로 한 방식을 '관례'로)·[pull]. 필요 없는 레포는 [빼기], PR로 잡히지 않는 레포는 [레포 더하기]. 코드는 "clone할 폴더"(노트 밖)에만 받아요.
- **도메인** — domain-proxy(fedev 도메인 → 로컬 포트)를 실행·중지하고 현재 IP로 fedev에 등록해요. 도메인·포트·넘기는 서버는 줄마다 [바꾸기]로 그 자리에서 고치고, 고치면 실행 중인 프록시를 다시 띄워요.
- **에이전트** — Claude Code 에이전트 파일을 고칠 것만 적으면 AI가 그 파일만 고쳐요.

FE 프로젝트 관리 플러그인(fe-projects)은 이 플러그인의 레포·배포 탭으로 들어왔어요. 노트 묶음은 그대로 써요.
