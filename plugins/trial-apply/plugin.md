---
pkm_plugin: 1
id: trial-apply
name: 체험단
version: 0.1.0
author: pkm
permissions:
  bundled: [scripts/trial.mjs, scripts/core.mjs]
  secrets:
    - { name: KAKAO_TRIAL_ID, label: 카카오 아이디, optional: true, plain: true, hint: "선물하기에 로그인하는 카카오 계정이에요. 비밀번호와 함께 넣으면 맥 키체인(kakao-trial)에 맞춰 두고, 로그인이 풀렸을 때 다시 로그인하는 데 써요" }
    - { name: KAKAO_TRIAL_PW, label: 카카오 비밀번호, optional: true, hint: "이 컴퓨터의 pkm-ai-server와 맥 키체인에만 남아요. 다시 로그인할 때 휴대폰 카카오톡으로 승인 요청이 가요" }
    - { name: MUSINSA_TRIAL_ID, label: 무신사 아이디, optional: true, plain: true, hint: "무신사 아이디로 로그인할 때만 넣어요(카카오·애플로 로그인했다면 비워 두고, 풀렸을 때 [맥에 창 띄우기]로 로그인해요)" }
    - { name: MUSINSA_TRIAL_PW, label: 무신사 비밀번호, optional: true, hint: "이 컴퓨터의 pkm-ai-server와 맥 키체인(musinsa-trial)에만 남아요" }
settings:
  - { key: url, label: 체험단 엔진 주소, default: "http://127.0.0.1:5290", hint: "신청 줄과 크롬을 맡은 AI 데일리 서버예요. 허브가 띄워요" }
  - { key: sites, label: 볼 사이트, default: "kakao, musinsa", hint: "kakao(카카오 선물하기)·musinsa(무신사) 중 쉼표로" }
  - { key: brief_at, label: 아침 브리핑 시각, default: "09:10", placeholder: "09:10", hint: "이 시각이 지난 뒤 처음 확인할 때 어제 신청·미당첨·당첨·발표 기다림을 휴대폰으로 한 번 알려요. 9시 수집 뒤로 두면 오늘 자동 신청 수도 들어가요" }
---

카카오 선물하기·무신사 체험단을 분류별로 보고 신청을 맡겨요. 매일 9시에 모집 중인 체험단을 모으고, 자동 신청 기준에 맞는 것은 저절로 신청해요. 기준은 '자동 신청' 탭에서 분류마다 [전부 자동으로]·[자동 안 함]으로 바꿔요.

당첨되면, 그리고 로그인이 풀리거나 신청이 멈추면 휴대폰으로 알려요. 아침에는 어제 신청한 수·새 미당첨·당첨·발표 기다림을 한 번 알려요.

신청·크롬 조작·수집은 이 맥의 체험단 엔진(junhosoft/kakao-trial·musinsa-trial, 신청 줄은 허브의 AI 데일리 서버)이 해요. 이 플러그인은 그 데이터를 읽고 일을 맡기기만 해서, 엔진이 도는 맥에서 돌려야 해요. 사이트마다 전용 크롬에 로그인이 남아요. 풀리면 엔진이 먼저 스스로 되살리고, 안 되면 '할 일'에 [다시 로그인하기]가 생겨요. 무신사는 신청을 취소할 수 없어요. 5만원 넘는 체험단에 당첨되면 제세공과금 22%가 붙을 수 있어요.
