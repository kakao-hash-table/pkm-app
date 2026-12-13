## 자동 운영
켜고 끄기·운영 시간·최대 방·BI 기준·블랙리스트를 바꾸면 게임 컴퓨터에 바로 적용되고, 보유·테이블·상대·잭팟·피기를 봐요.
- home: yes
- html: panels/live.html
- run: scripts/wpl.mjs live --host={ssh_host} --dir={aof_dir}
- cmd: scripts/wpl.mjs ctl --host={ssh_host} --dir={aof_dir}
