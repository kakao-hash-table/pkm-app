---
pkm_plugin: 1
id: kakaowork-watch
name: 카카오워크 모아보기
version: 0.5.0
author: pkm
permissions:
  ai: [chat]
  bundled: [scripts/watch.py]
---

카카오워크에서 hash.table 또는 FE로 검색된 메시지를 규칙대로 나눠, 볼 것만 알려 줘요. 줄마다 [도움 안 돼요]를 누르면 AI가 비슷한 메시지까지 거르는 규칙을 만들어 규칙 파일(`_플러그인/.data/kakaowork-watch/규칙.md`) 맨 위에 더해요. 잘못 걸러진 것은 '걸러진 것' 탭에서 [필요해요]로 되살려요. 카카오워크에서는 메시지 검색·대화방 목록·원문 링크 만들기만 써요.
