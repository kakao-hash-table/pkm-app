## AI 리뷰
- [변경] 바뀐 코드 가져오기 · script: scripts/reviews.mjs diff --api={github_api} --repo={repo} --number={number}
- [판단] 큰 문제가 있는지 보기 · ai: prompts/리뷰.md
- [결정] 승인하거나 리뷰 올리기 · script: scripts/reviews.mjs decide --api={github_api} --repo={repo} --number={number} --head={변경.head} --verdict={판단.verdict} --summary={판단.summary} --findings={판단.findings} --lines={변경._lines} --truncated={변경.truncated} --scope={변경.summary} --rules={review_rules} --praise={판단.praise} --model={판단._model} --bot={bot_name} --photos={photo_pictures}

## 답변 살펴보기
나한테 달린 말을 AI가 읽고 요약해요. 의견이 타당하면 코드를 어떻게 고칠지 제안하고, [반영하고 답글 달기]를 누르면 AI가 고쳐서 PR 브랜치에 커밋을 올리고 답변마다 커밋 번호와 함께 답글을 달아요. 누르기 전에는 GitHub에 아무것도 쓰지 않아요.
- [대화] 답할 말과 주변 코드 가져오기 · script: scripts/reviews.mjs thread --api={github_api} --repo={repo} --number={number}
- [판단] 요약하고 타당한지 보기 · ai when {대화.open}: prompts/답변.md
- [제안] 반영할지 고르기 · script: scripts/reviews.mjs plan --api={github_api} --repo={repo} --number={number} --comments={대화._comments} --src={대화._src} --items={판단.items} --summary={판단.summary} --mine={대화.mine}
- [폴더] PR 브랜치 작업 폴더 만들기 · script when {제안.apply}: scripts/reviews.mjs worktree --api={github_api} --repo={repo} --number={number} --projects={projects} --worktrees={worktrees}
- [수정] AI가 고치고 커밋 · agent(auto) when {제안.apply} in {폴더.path}: prompts/반영.md
- [올리기] 커밋 올리고 답글 달기 · script when {제안.apply}: scripts/reviews.mjs ship --api={github_api} --repo={repo} --number={number} --dir={폴더.path} --branch={폴더.branch} --base={폴더.base} --replies={제안._replies} --results={수정.items} --checks={수정.checks} --worktrees={worktrees}

## 반영 판정
내가 올린 지적이 받아들여졌는지, 머지된 PR의 작성자 답글을 AI가 읽고 나눠서 장부에 적어요. GitHub에는 아무것도 쓰지 않아요.
- [스레드] 지적에 달린 답글 가져오기 · script: scripts/reviews.mjs track --api={github_api} --repo={repo} --number={number}
- [판정] 답글 읽고 나누기 · ai when {스레드.judge}: prompts/판정.md
- [기록] 장부에 적기 · script: scripts/reviews.mjs judge --api={github_api} --repo={repo} --number={number} --entries={스레드._entries} --items={판정.items} --state={스레드.state}
