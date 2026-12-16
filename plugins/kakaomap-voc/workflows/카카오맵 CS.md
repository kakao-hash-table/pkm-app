## 자동 수집
- [수집] 새 글 모으기 · script: scripts/voc.mjs collect --keywords={keywords} --exclude={exclude} --days={days} --limit={limit} --dc={dc} --daum={daum} --naver={naver} --youtube={youtube} --body={body} --areas={areas}
- [분류] 의견 나누기 · ai when {수집.has}: prompts/분류.md
- [저장] 묶음에 넣기 · script when {수집.has}: scripts/voc.mjs classify-save --batch={수집.batch} --analysis={분류._analysis} --surge={surge} --alert={alert_new} --areas={areas} --format={data_format}

## SNS 모으기
- [준비] 볼 곳 정하기 · script: scripts/voc.mjs sns-prep --sites={sns} --keywords={keywords} --limit={sns_limit} --days={days}
- [브라우저] 검색 화면 읽기 · browser({준비._browser}): prompts/SNS.md
- [수집] 새 글 저장 · script: scripts/voc.mjs sns-save --result={브라우저._result} --keywords={keywords} --exclude={exclude} --days={days} --limit={limit} --areas={areas}
- [분류] 의견 나누기 · ai when {수집.has}: prompts/분류.md
- [저장] 묶음에 넣기 · script when {수집.has}: scripts/voc.mjs classify-save --batch={수집.batch} --analysis={분류._analysis} --surge={surge} --alert={alert_new} --areas={areas} --format={data_format}

## 검색 모으기
- [준비] 볼 검색 정하기 · script: scripts/voc.mjs web-prep --sites={web} --keywords={keywords} --limit={web_limit} --days={days}
- [브라우저] 검색 화면 읽기 · browser({준비._browser}): prompts/웹검색.md
- [수집] 새 글 저장 · script: scripts/voc.mjs sns-save --via=web --result={브라우저._result} --keywords={keywords} --exclude={exclude} --days={days} --limit={limit} --areas={areas}
- [분류] 의견 나누기 · ai when {수집.has}: prompts/분류.md
- [저장] 묶음에 넣기 · script when {수집.has}: scripts/voc.mjs classify-save --batch={수집.batch} --analysis={분류._analysis} --surge={surge} --alert={alert_new} --areas={areas} --format={data_format}

## 붙여 넣기
글은 본문 그대로 저장해서 [원문 보기]에 남아요. 주소가 있으면 함께 붙여 넣어 목록에서 바로 열어요.
- [글] 글 · ask: 원글 주소 한 줄 + 본문을 붙여 넣어요
- [수집] 글 읽기 · script: scripts/voc.mjs paste-prep --text={글.answer} --areas={areas} --keywords={keywords}
- [분류] 의견 나누기 · ai when {수집.has}: prompts/분류.md
- [저장] 묶음에 넣기 · script when {수집.has}: scripts/voc.mjs classify-save --batch={수집.batch} --analysis={분류._analysis} --surge={surge} --areas={areas} --format={data_format}

## 원문 보기
- [원문] 원문과 링크 · script: scripts/voc.mjs posts --cid={cid}

## 숨기기
- [숨김] 묶음 숨기기 · script: scripts/voc.mjs hide --cid={cid} --areas={areas}

## 다시 보이기
- [보임] 묶음 다시 보이기 · script: scripts/voc.mjs hide --cid={cid} --answer=show --areas={areas}

## 묶음 다시 정리
- [준비] 묶음 읽기 · script: scripts/voc.mjs tidy-prep --areas={areas}
- [정리] 합칠 것 고르기 · ai when {준비.has}: prompts/정리.md
- [저장] 정리 반영 · script when {준비.has}: scripts/voc.mjs tidy-save --plan={정리._plan} --areas={areas}

## 다시 정리
플러그인이 바뀌어 나누는 꼴이 달라졌을 때, 이전에 나눈 글을 한 번 분량씩 새 형식으로 다시 나눠요.
- [수집] 옛 형식 글 꺼내기 · script: scripts/voc.mjs redo-prep --format={data_format} --limit={limit} --areas={areas} --keywords={keywords}
- [분류] 의견 나누기 · ai when {수집.has}: prompts/분류.md
- [저장] 묶음에 넣기 · script when {수집.has}: scripts/voc.mjs classify-save --batch={수집.batch} --analysis={분류._analysis} --surge={surge} --areas={areas} --format={data_format}
