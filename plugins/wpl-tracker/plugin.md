---
pkm_plugin: 1
id: wpl-tracker
name: WPL 트래커
version: 0.9.1
author: pkm
permissions:
  bundled: [scripts/wpl.mjs]
settings:
  - { key: ssh_host, label: 게임 컴퓨터 ssh 이름, placeholder: my-windows, hint: "WPL 이 도는 Windows 컴퓨터에 이 Mac 에서 비밀번호 없이 접속하는 ssh 이름(~/.ssh/config 의 Host)이에요. 계정마다 컴퓨터가 따로면 쉼표로 이어 적어요 — 본계=pc1, 부계=pc2 (aof 폴더 위치는 같아야 해요)" }
  - { key: aof_dir, label: 게임 컴퓨터의 aof 폴더, placeholder: "C:/Users/<이름>/Documents/MacroProject/MacroStudio/aof", hint: "Macro Studio 의 aof 폴더예요. 그 안의 scripts/wpl-snapshot.mjs 로 게임 화면의 값을 읽어요" }
---

WPL 에 표시되는 보유 코인과, 지금 앉아 있는 테이블마다 이번 세션 손익을 휴대폰에서 봐요. 이 화면을 보는 동안은 게임 컴퓨터(VM)에 ssh 연결 하나를 열어 두고 2초마다 읽어 바뀐 값만 받아 바로 보여 주고, 화면을 닫으면 연결을 끊고 5분마다 가져와요. 게임 메모리에서 값만 읽어요(게임은 건드리지 않아요).

컴퓨터를 여러 대 적으면 한꺼번에 읽어 위에 '전체'와 계정(게임 닉네임)마다 탭을 두고, 탭마다 그 계정의 보유와 테이블만 보여요. 한 대가 끊기면 마지막 값을 10분까지 쓰고, 그 뒤엔 합에서 빼요.

테이블과 상대는 한 화면에 칸으로만 모아 두고, 칸을 누르면 그 테이블(상대) 자세히로 들어가요. 자세히에서는 이전·다음으로 옆 테이블로 넘어가요.

1:1 이 된 테이블은 맨 위로 올리고 '1:1' 표시를 붙여요 — 1:1 은 어떤 상대든 기대 수익이 마이너스라 일어나는 편이 나아요. 숫자는 게임이 보여 주는 값 그대로이고, 피기뱅크·잭팟·레이크백은 따로 세지 않아요.
