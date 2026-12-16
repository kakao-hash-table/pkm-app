## 의견 묶음
영역별로 접혀 있어요. 묶음마다 글 요지와 [원문 ↗] 바로가기가 있고, [원문 보기]로 본문까지 모두 봐요.
- run: scripts/voc.mjs clusters-list --areas={areas} --days-shown={days_shown}
- every: 30
- group: fold
- sort: 이번 주 많은 순=-week, 글 많은 순=-count, 최근 순=-recent
- start: 원문 보기, 숨기기
- empty: 아직 모은 의견이 없어요. '수집'에서 [지금 모으기]를 눌러 보세요

## 수집
디시인사이드·다음·네이버·유튜브에서 새 글을 모아 AI가 의견 묶음으로 나눠요.
- run: scripts/voc.mjs collect-list --rounds={rounds} --keywords={keywords}
- every: 60
- view: inline
- start: 자동 수집
- start_mode: auto
- start_label: 지금 모으기
- auto_note: 하루에 정한 횟수만큼 디시인사이드 검색과(비밀값을 넣은) 다음·네이버·유튜브에서 카카오맵 이야기를 모아 AI가 의견 묶음으로 나눠요(AI 한 번). robots.txt를 지키고, 글을 쓰거나 누르지 않아요.
- refresh: after

## SNS 모으기
내 브라우저로 스레드에 로그인해 검색 화면을 읽어 모아요. X·인스타그램은 보지 않아요.
- run: scripts/voc.mjs sns-list --on={sns} --limit={sns_limit}
- every: 60
- view: inline
- start: SNS 모으기
- start_mode: auto
- start_label: 지금 보기
- auto_note: 하루에 한 번 내 브라우저(pkm 전용 프로필)로 스레드에서 카카오맵을 최신순으로 검색해 읽어요(AI 두 번). 로그인이 풀렸으면 알림으로 부탁해요. 좋아요·댓글·팔로우·글쓰기는 하지 않아요.
- refresh: after
- empty: 설정에서 '스레드 보기'를 켜면 모아요

## 검색 모으기
내 브라우저로 네이버 블로그·카페·지식iN 검색 화면(최근 글)을 로그인 없이 읽어 모아요. 키가 필요 없어요. 구글은 설정에서 더해요.
- run: scripts/voc.mjs web-list --sites={web} --limit={web_limit}
- every: 60
- view: inline
- start: 검색 모으기
- start_mode: auto
- start_label: 지금 보기
- auto_note: 하루에 한 번 내 브라우저(pkm 전용 프로필)로 네이버 블로그·카페·지식iN(설정에 따라 구글) 검색 결과 화면을 로그인 없이 읽어요(AI 두 번). 검색 화면만 보고 글은 열지 않아요. 캡차가 뜨면 풀지 않고 그 검색은 건너뛰어요.
- refresh: after
- empty: 설정에서 '브라우저로 볼 검색'을 적으면 모아요

## 붙여 넣기
앱스토어·플레이 리뷰, 블라인드, 사내 VOC처럼 직접 모은 글을 넣어요.
- run: scripts/voc.mjs paste-list
- every: 1440
- count: no
- start: 붙여 넣기

## 묶음 다시 정리
묶음이 쌓이면 AI가 같은 의견을 합치고 이름을 다듬어요.
- run: scripts/voc.mjs tidy-list
- every: 360
- count: no
- start: 묶음 다시 정리
- refresh: after
- empty: 묶음이 두 개 넘게 쌓이면 정리할 수 있어요

## 숨긴 묶음
- run: scripts/voc.mjs hidden-list
- every: 60
- tab: 숨김
- count: no
- start: 다시 보이기
- empty: 숨긴 묶음이 없어요

## 형식 바뀜 다시 정리
플러그인이 바뀌어 나누는 꼴이 달라지면, 이전에 모은 글을 새 형식으로 다시 나눠요. AI를 몇 번 안 부르면 알아서 하고, 많으면 먼저 물어봐요.
- run: scripts/voc.mjs redo-list --format={data_format} --limit={limit}
- every: 360
- count: no
- start: 다시 정리
- redo: yes
- refresh: after
- empty: 모두 지금 형식이에요
