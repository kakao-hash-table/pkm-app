---
pkm_plugin: 1
id: github-reviews
name: 코드 리뷰
version: 0.11.2
author: pkm
permissions:
  ai: [chat, agent]
  agent_mode: auto
  bundled: [scripts/reviews.mjs]
  secrets:
    - { name: GITHUB_TOKEN, label: GitHub 토큰, hint: "GitHub → Settings → Developer settings → Personal access tokens. 승인·리뷰 올리기·답글까지 하려면 classic은 repo, fine-grained는 Pull requests 쓰기·Contents·Metadata 읽기를 주세요. 커밋 push는 이 컴퓨터의 git 로그인으로 해요", url: "https://github.com/settings/tokens" }
settings:
  - { key: github_api, label: GitHub API 주소, hint: "github.com이면 그대로 두세요. 회사 GitHub(Enterprise)면 https://<주소>/api/v3", default: "https://api.github.com" }
  - { key: repos, label: 볼 저장소, type: lines, hint: "비우면 토큰으로 볼 수 있는 저장소 전체예요. 좁히려면 owner/name을 한 줄에 하나씩", placeholder: "owner/name" }
  - { key: review_rules, label: 팀 리뷰 기준, type: lines, default: "", hint: "AI가 큰 문제를 판단할 때 함께 볼 팀 규칙(선택). 예: API 호출은 services/ 아래에서만", placeholder: "한 줄에 하나" }
  - { key: bot_name, label: 리뷰 서명 이름, default: "", placeholder: "hash bot", hint: "AI가 쓴 리뷰 코멘트 끝에 '이름 - 모델'로 붙는 서명의 이름(예: hash bot - Claude Fable 5.2). 비우면 GitHub 아이디 앞부분 + bot" }
  - { key: photo_pictures, label: 그림을 사진으로 올리기, type: toggle, default: true, hint: "리뷰 코멘트의 깨지는 순서 그림을 PNG로 만들어 GitHub에 붙여요. GitHub는 토큰으로 그림을 받지 않아서, 이 컴퓨터의 Arc(그 GitHub에 로그인된)에 탭을 잠깐 열어 올리고 닫아요. macOS와 Arc가 있어야 하고, 안 되면 mermaid 그림으로 올려요" }
  - { key: digest_at, label: 하루 정리 알림 시각, default: "09:30", placeholder: "09:30", hint: "평일 이 시각이 지나고 노트북이 켜져 있을 때 하루 한 번, 볼 리뷰 개수를 휴대폰 알림으로 보내요" }
  - { key: projects, label: 저장소 폴더, type: lines, placeholder: "~/code/*", hint: "답변을 코드에 반영할 때 쓸, 이 컴퓨터에 받아 둔 저장소 폴더. 한 줄에 폴더 하나, 또는 폴더/*. 비우면 개발 도구 플러그인의 프로젝트 목록을 그대로 써요" }
  - { key: worktrees, label: 작업 폴더를 만들 곳, type: path, default: "~/.pkm-worktrees/reviews", hint: "답변을 반영할 때 PR 브랜치를 여기에 따로 떼어 놓고 고쳐요. 내가 쓰는 저장소 폴더는 건드리지 않아요" }
---

나한테 달린 답변, 나한테 요청된 리뷰, 내가 요청한 리뷰를 GitHub에서 가져와요. 달린 답변은 AI가 말마다 요약하고 의견이 타당한지 본 뒤, 타당하면 코드를 어떻게 고칠지 제안해요. [반영하고 답글 달기]를 누르면 AI가 고쳐서 PR 브랜치에 커밋을 올리고, 답변마다 커밋 번호와 함께 답글을 달아요. 요청된 리뷰는 AI가 머지하면 안 되는 큰 문제가 있는지만 보고, 없으면 여기서 바로 승인해요. 승인할 때는 확인한 것이나 잘한 점 한마디와 AI가 썼다는 서명을 함께 남겨요. 문제가 있으면 [리뷰로 올리기]로 고른 지적을 인라인 코멘트로 올리고(제목 한 줄, 깨지는 순서 그림 사진, 원인과 고치는 법 한 문장씩, AI가 썼다는 서명), PR이 머지되면 작성자 답글을 읽어 그 지적이 반영됐는지 장부에 적어요. 평일 하루 한 번 볼 리뷰 개수를 휴대폰 알림으로 정리해 보내요. GitHub에 쓰는 것은 내가 누른 승인, 내가 누른 리뷰 올리기, 내가 누른 반영(커밋과 답글)뿐이에요.
