---
pkm_plugin: 1
id: kakaomap-voc
name: 카카오맵 CS 수집기
version: 0.4.0
data_format: 1
author: pkm
permissions:
  ai: [chat, agent]
  agent_mode: read
  browser: true
  bundled: [scripts/voc.mjs, scripts/engine.mjs]
  secrets:
    - { name: KAKAO_REST_API_KEY, label: 카카오 REST API 키, optional: true, hint: "다음 검색 API(웹문서·블로그·카페)에 써요. 다음 웹문서 검색에는 클리앙·뽐뿌·더쿠·에펨코리아 같은 커뮤니티 글도 걸려요. 비우면 다음은 건너뛰어요", url: "https://developers.kakao.com/console/app" }
    - { name: NAVER_CLIENT_ID, label: 네이버 검색 API Client ID, optional: true, hint: "네이버 블로그·카페·지식iN 검색에 써요. 비우면 네이버는 건너뛰어요", url: "https://developers.naver.com/apps/#/register" }
    - { name: NAVER_CLIENT_SECRET, label: 네이버 검색 API Client Secret, optional: true, url: "https://developers.naver.com/apps/#/list" }
    - { name: YOUTUBE_API_KEY, label: YouTube Data API 키, optional: true, hint: "카카오맵 영상과 그 댓글을 모아요. Google Cloud에서 YouTube Data API v3를 켜고 키를 만들어요", url: "https://console.cloud.google.com/apis/library/youtube.googleapis.com" }
logins:
  - { name: 스레드, url: "https://www.threads.com/login" }
settings:
  - { key: keywords, label: 찾을 말, type: lines, default: "카카오맵\n카카오 지도\n카카오지도", hint: "한 줄에 하나. 띄어쓰기는 상관없어요. 글에 이 말이 있어야 모아요" }
  - { key: exclude, label: 뺄 말, type: lines, default: "채용\n주가\n목표주가", hint: "이 말이 든 글은 모으지 않아요. 장소 공유 문구([카카오맵] 가게 이름 kko.to 링크)는 따로 적지 않아도 빼고 봐요" }
  - { key: areas, label: 의견 영역, type: lines, default: "길찾기·내비\n대중교통\n검색\n장소 정보·리뷰\n지도 화면·로드뷰\n즐겨찾기·내 장소\n위치·GPS\n계정·로그인\n광고·알림\n속도·오류\n기타 기능", hint: "AI가 의견을 이 영역 중 하나로 나눠요. 목록과 리포트가 이 영역으로 묶여요" }
  - { key: dc, label: 디시인사이드 검색, type: toggle, default: true, hint: "비밀값 없이 돌아요. 디시 통합검색 결과를 보고, robots.txt가 허락한 글만 본문을 읽어요" }
  - { key: daum, label: 다음에서 볼 것, default: "web, cafe, blog", hint: "web(웹문서 — 커뮤니티 글 포함)·cafe·blog 중에서 쉼표로. 카카오 REST API 키가 있어야 돌아요" }
  - { key: naver, label: 네이버에서 볼 것, default: "cafearticle, blog, kin", hint: "cafearticle(카페)·blog·kin(지식iN)·news 중에서 쉼표로. 네이버 검색 API 키가 있어야 돌아요" }
  - { key: youtube, label: 유튜브 영상·댓글, type: toggle, default: true, hint: "YouTube Data API 키가 있어야 돌아요" }
  - { key: body, label: 커뮤니티 본문 읽기, type: toggle, default: true, hint: "검색 미리보기가 짧을 때 디시인사이드·클리앙 글은 본문을 읽어요(robots.txt를 지키고, 한 번에 20개까지)" }
  - { key: sns, label: 스레드 보기, type: toggle, default: true, hint: "내 브라우저(pkm 전용 프로필)로 스레드에 로그인해 두면 최신 글을 검색해 읽어요. 로그인은 아래 '브라우저 로그인'에서 한 번만 해요. X·인스타그램·블루스카이는 보지 않아요" }
  - { key: sns_limit, label: 스레드 키워드마다 모을 글 수, default: "20" }
  - { key: web, label: 브라우저로 볼 검색, default: "naver_blog, naver_cafe, naver_kin", hint: "naver_blog·naver_cafe·naver_kin(지식iN)·google(최근 1주) 중에서 쉼표로. 구글은 이 컴퓨터에서 캡차가 자주 떠서 처음엔 꺼 뒀어요(뜨면 그 검색만 건너뛰어요). 키 없이 내 브라우저로 검색 화면만 읽어요(로그인 안 함). 이 검색 화면들은 robots.txt가 자동 수집을 막아 두어서 하루 한 번 몇 화면만 봐요. 비우면 안 봐요" }
  - { key: web_limit, label: 검색 화면마다 모을 글 수, default: "15" }
  - { key: days, label: 며칠 전 글까지, default: "3", hint: "처음 모을 때와 검색 결과에서 이보다 오래된 글은 빼요" }
  - { key: rounds, label: 하루에 모으는 횟수, default: "2", hint: "자동 시작을 켜면 하루를 이만큼 나눠 한 번씩 모아요(1~6)" }
  - { key: limit, label: 한 번에 AI가 나눌 글 수, default: "60", hint: "넘친 글은 다음 수집 때 먼저 나눠요(120까지)" }
  - { key: alert_new, label: 새 의견 알림, type: toggle, default: true, hint: "자동 수집·SNS 모으기에서 카카오맵 의견이 새로 들어오면 휴대폰으로 알려요(몇 개인지와 많이 들어온 묶음 3개). 붙여 넣은 글은 알리지 않아요" }
  - { key: surge, label: 몰림 알림 기준, default: "5", hint: "한 번 모을 때 같은 의견이 이만큼 넘게 들어오면 휴대폰으로 알려요(장애·업데이트 반응을 빨리 보려고)" }
  - { key: days_shown, label: 목록에 보일 기간(일), default: "30", hint: "이 기간 안에 글이 있는 의견 묶음만 목록에 보여요" }
---

디시인사이드·다음(웹문서·카페·블로그)·네이버(카페·블로그·지식iN)·유튜브에서, 내 브라우저로 네이버 블로그·카페·지식iN 검색 화면에서(로그인 없이), 그리고 내 로그인으로 스레드에서 카카오맵 이야기를 모아요. AI가 글마다 카카오맵 의견인지 가려서 영역(길찾기·대중교통·검색…)과 종류(불만·버그·요청·칭찬·질문·비교)를 붙이고, 같은 의견끼리 묶어요. 목록은 영역별로 접혀 있고, 묶음마다 글 요지와 [원문 ↗] 바로가기가 보여요(앞 몇 개만, 나머지는 [전체 펼치기]). [원문 보기]를 누르면 본문이 접힌 채로 모두 나와요. 노트는 따로 만들지 않고 플러그인 안에서만 봐요.

글을 쓰거나 좋아요·댓글을 누르지 않아요. 글쓴이 아이디는 저장하지 않아요. 자동 수집은 robots.txt가 막은 곳을 읽지 않아요. 다만 네이버·구글 검색 화면은 robots.txt가 막아 두어서, 하루 한 번 내 브라우저로 로그인 없이 결과 화면만 봐요(글은 열지 않음). 스레드만 내 로그인으로 검색 화면을 읽고, 다른 곳에는 로그인하지 않아요. 카카오맵 의견이 아니라 뺀 글은 본문을 지우고 주소만 남겨요(다시 모으지 않으려고).
