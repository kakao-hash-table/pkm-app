"""카카오워크 모아보기 — 읽기 전용 검색 + 규칙 파일로 나누기.

    watch.py list --show=보기|빼기 [--data=폴더]   목록 스크립트(피드)
    watch.py brief --item=<id> [--data=폴더]        규칙 만들 때 AI에게 보일 자료
    watch.py learn --do=빼기|보기 --item=<id> --rule=<AI JSON> [--data=폴더]

규칙은 <프로필>/_플러그인/.data/kakaowork-watch/규칙.md(동기화, 손으로 고쳐도 됨).
가져온 메시지·링크는 .cache/(이 컴퓨터만)에 둔다.
카카오워크에는 메시지 검색·대화방 목록·링크 만들기만 부른다.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Timer
from urllib.parse import urlsplit

KEYWORDS = ("hash.table", "FE")
FALLBACK = "그 밖"
CACHE_SECONDS = 120

SEED = """# 카카오워크 모아보기 규칙

위에서부터 처음 맞는 규칙 하나만 씁니다. 조건 줄(대화방·보낸이·글·검색어)이 여럿이면 모두 맞아야 합니다.
[도움 돼요]·[도움 안 돼요]를 누르면 AI가 규칙을 만들어 맨 위에 더합니다(이미 맞는 보기 규칙이면 근거만 더함). 손으로 고치거나 지워도 됩니다.
- 하기: 보기(볼 것 탭) 또는 빼기(걸러진 것 탭으로)
- 알림: 켬 — 이 규칙에 걸린 새 메시지는 휴대폰으로 알려요. [도움 돼요]로 만든 규칙에만 붙어요
- 글: 정규식(대소문자 무시)
- 맞는 규칙이 없으면 '그 밖'으로 봅니다.

## 나를 부름
- 하기: 보기
- 분류: 나를 부름
- 글: \\(USER_ID:8746156\\)
- 왜: 나를 @멘션한 메시지
- 근거: 초기 분류 2026-12-14

## 사내 인증 알림
- 하기: 빼기
- 분류: 보안 알림
- 글: ^\\[사내 인증 알림\\]
- 왜: 내가 한 로그인 기록이라 할 일이 없음
- 근거: 초기 분류 2026-12-14

## 배포 알림
- 하기: 빼기
- 분류: 배포 알림
- 글: ArgoCD 알림|애플리케이션이 (배포|동기화)되었습니다
- 왜: kakaomap-fe-platform 프로젝트 이름에 FE가 들어가 걸림. 배포 기록일 뿐
- 근거: 초기 분류 2026-12-14

## 서버 에러 알림
- 하기: 빼기
- 분류: 서버 알림
- 글: ^Matrix (ERROR|WARNING) Alert
- 왜: 유저 코어(서버) 알림. FE 할 일 아님
- 근거: 초기 분류 2026-12-14

## 데이터·설정 봇
- 하기: 빼기
- 분류: 서버 알림
- 글: 실패 규칙 \\d+건|SYNC\\.BOT
- 왜: 데이터 품질 검사·설정 동기화 봇. FE 할 일 아님
- 근거: 초기 분류 2026-12-14

## 일정·회의
- 하기: 보기
- 분류: 일정·회의
- 글: 초대장|회의실 예약|Meeting Report
- 왜: 내가 들어가는 회의
- 근거: 초기 분류 2026-12-14

## PR·리뷰
- 하기: 보기
- 분류: PR·리뷰
- 글: PR 열림|PR run failed|\\(PR #\\d+\\)|/pull/\\d+
- 왜: 내 PR 결과나 리뷰 요청
- 근거: 초기 분류 2026-12-14

## 문서·지라 소식
- 하기: 보기
- 분류: 문서·지라
- 글: \\[Confluence\\]|<confluence@|<jira@
- 왜: 내가 보는 문서·이슈의 변경
- 근거: 초기 분류 2026-12-14

## 나를 언급
- 하기: 보기
- 분류: 나를 언급
- 글: hash\\.table|hash table|해시
- 왜: 멘션은 아니어도 내 이름이 나옴
- 근거: 초기 분류 2026-12-14
"""

KEYS = {"알림": "alert", "하기": "do", "분류": "group", "대화방": "channel", "보낸이": "sender", "글": "pattern",
        "검색어": "keyword", "왜": "why", "근거": "proof"}


def nfc(text):
    return unicodedata.normalize("NFC", str(text))


def args_of(argv):
    out = {}
    for arg in argv:
        if arg.startswith("--") and "=" in arg:
            key, value = arg[2:].split("=", 1)
            if value.startswith("@file:"):
                value = Path(value[6:]).read_text(encoding="utf-8")
            out[key] = value
    return out


def data_dir(opt):
    if opt.get("data"):
        return Path(opt["data"])
    plugins = Path(__file__).resolve().parents[2]
    if nfc(plugins.name) == "_플러그인":
        return plugins / ".data" / "kakaowork-watch"
    return Path.home() / ".pkm-app" / "kakaowork-watch"


# ---------- 규칙 ----------

def read_rules(folder):
    path = folder / "규칙.md"
    if not path.exists():
        folder.mkdir(parents=True, exist_ok=True)
        path.write_text(SEED, encoding="utf-8")
    return parse_rules(path.read_text(encoding="utf-8"))


def parse_rules(text):
    rules, rule = [], None
    for line in text.splitlines():
        if line.startswith("## "):
            rule = {"name": line[3:].strip(), "proof": []}
            rules.append(rule)
            continue
        found = re.match(r"^- (\S+): (.*)$", line)
        if not rule or not found or found.group(1) not in KEYS:
            continue
        key, value = KEYS[found.group(1)], found.group(2).strip()
        if key == "proof":
            rule["proof"].append(value)
        elif key == "channel" or key == "sender":
            rule[key] = value.split(" ", 1)[0]   # "123 (이름)" — 괄호는 사람이 읽을 이름
        else:
            rule[key] = value
    good = []
    for rule in rules:
        if rule.get("do") not in ("보기", "빼기"):
            continue
        if not any(rule.get(k) for k in ("channel", "sender", "pattern", "keyword")):
            continue   # 조건 없는 규칙은 모두를 잡으니 버린다
        if rule.get("pattern"):
            try:
                rule["regex"] = re.compile(rule["pattern"], re.I)
            except re.error:
                continue
        rule.setdefault("group", rule["name"])
        good.append(rule)
    return good


def flat(text):
    return " ".join(str(text).split())


def matches(rule, msg):
    if rule.get("channel") and rule["channel"] != msg["channel"]:
        return False
    if rule.get("sender") and rule["sender"] != msg["sender"]:
        return False
    if rule.get("keyword") and rule["keyword"] not in msg["tags"]:
        return False
    if rule.get("regex") and not rule["regex"].search(flat(msg["text"])):
        return False
    return True


def judge(rules, msg):
    for rule in rules:
        if matches(rule, msg):
            return rule
    return {"name": FALLBACK, "do": "보기", "group": FALLBACK}


def render_rule(rule):
    lines = [f'## {rule["name"]}', f'- 하기: {rule["do"]}', f'- 분류: {rule["group"]}']
    if rule.get("channel"):
        lines.append(f'- 대화방: {rule["channel"]}' + (f' ({rule["channel_name"]})' if rule.get("channel_name") else ""))
    if rule.get("sender"):
        lines.append(f'- 보낸이: {rule["sender"]}')
    if rule.get("pattern"):
        lines.append(f'- 글: {rule["pattern"]}')
    if rule.get("alert") == "켬":
        lines.append("- 알림: 켬")
    lines.append(f'- 왜: {rule["why"]}')
    lines += [f"- 근거: {p}" for p in rule["proof"]]
    return "\n".join(lines) + "\n"


# ---------- 카카오워크 ----------

def connect():
    binary = shutil.which("kw-mcp") or str(Path.home() / ".local/bin/kw-mcp")
    try:
        status = json.loads(subprocess.check_output(
            [binary, "daemon", "status", "--json", "--show-token"],
            stderr=subprocess.DEVNULL, timeout=5,
        ))
    except (OSError, subprocess.SubprocessError, ValueError):
        raise RuntimeError("이 컴퓨터의 kw-mcp 설치와 데몬 실행 상태를 확인해 주세요.")
    endpoint = status.get("endpoint") or ""
    if not status.get("running") or not status.get("token"):
        raise RuntimeError("카카오워크 MCP 데몬이 준비되지 않았어요. kw-mcp daemon status로 확인해 주세요.")
    address = urlsplit(endpoint)
    if address.scheme != "http" or address.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("카카오워크 MCP 데몬의 로컬 주소를 확인해 주세요.")
    env = dict(os.environ, KW_MCP_DAEMON_URL=endpoint, KW_MCP_DAEMON_TOKEN=status["token"])
    return subprocess.Popen([binary, "serve"], env=env, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            text=True, encoding="utf-8")


def with_mcp(work):
    with connect() as client:
        timer = Timer(90, client.kill)
        request_id = 0

        def request(method, params, notify=False):
            nonlocal request_id
            packet = {"jsonrpc": "2.0", "method": method, "params": params}
            if not notify:
                request_id += 1
                packet["id"] = request_id
            client.stdin.write(json.dumps(packet) + "\n")
            client.stdin.flush()
            if notify:
                return
            for line in client.stdout:
                response = json.loads(line)
                if response.get("id") == request_id:
                    if "error" in response:
                        raise RuntimeError("카카오워크 MCP가 요청을 처리하지 못했어요. 로그인 상태를 확인해 주세요.")
                    return response["result"]
            raise RuntimeError("카카오워크 MCP 연결이 끊겼거나 응답 시간이 지났어요.")

        def call(name, args):
            result = request("tools/call", {"name": name, "arguments": args})
            if result.get("isError"):
                raise RuntimeError(f"{name} 호출에 실패했어요. kw-mcp status로 로그인 상태를 확인해 주세요.")
            return json.loads(result["content"][0]["text"])

        timer.start()
        try:
            request("initialize", dict(protocolVersion="2025-03-26", capabilities={},
                                       clientInfo={"name": "pkm-kakaowork-watch", "version": "0.5.0"}))
            request("notifications/initialized", {}, notify=True)
            return work(call)
        finally:
            timer.cancel()
            client.terminate()


def channel_names(call, cache):
    names, cursor = {}, None
    for _ in range(30):
        page = call("kakaowork_list_channels", dict(limit=100, cursor=cursor) if cursor else dict(limit=100))
        for room in page.get("conversations", []):
            names[str(room["id"])] = room.get("name") or room.get("display_name") or ""
        cursor = page.get("next_cursor")
        if not page.get("has_more") or not cursor:
            break
    return names or cache.get("names", {})


def collect(call, now, cache):
    start = (now - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
    messages = {}
    for keyword in KEYWORDS:
        result = call("kakaowork_search_messages", dict(
            query=keyword, start_time=start, limit=50, surround_limit=1,
        ))
        # 슬림 검색 결과에는 답글의 상위 ID가 없다. 검색된 메시지 자체만 대조한다.
        roots = {
            (str(msg["conversation_id"]), str(msg["id"])): str(msg["source_message_id"])
            for row in result.get("surroundings", [])
            for msg in row["messages"]
            if str(msg["id"]) == str(row["message_id"]) and msg.get("source_message_id")
        }
        for hit in result["items"]:
            msg = hit["item"]
            key = f'{msg["conversation_id"]}/{msg["id"]}'
            if key not in messages:
                messages[key] = {
                    "id": key, "channel": str(msg["conversation_id"]), "msg_id": str(msg["id"]),
                    "sender": str(msg.get("user_id") or ""), "type": msg.get("type"),
                    "sent": msg["sent_time"], "text": msg.get("text") or "", "tags": [], "root": None,
                }
            entry = messages[key]
            entry["root"] = msg.get("source_message_id") or roots.get((entry["channel"], entry["msg_id"])) or entry["root"]
            if keyword not in entry["tags"]:
                entry["tags"].append(keyword)

    names = channel_names(call, cache)
    if names:
        # 검색은 참여하지 않은 (공개) 채널도 돌려준다 — 내 대화방 목록에 있는 방만 남긴다
        messages = {k: v for k, v in messages.items() if v["channel"] in names}
    links = cache.get("links", {})
    for entry in messages.values():
        if entry["id"] in links:
            entry["url"], entry["room_only"] = links[entry["id"]]
            continue
        args = {"channel_id": entry["channel"], "message_id": entry["msg_id"]}
        room_only = False
        if entry["root"]:
            args["thread_id"] = str(entry["root"])
        elif entry["type"] == "reply":
            del args["message_id"]
            room_only = True
        entry["url"], entry["room_only"] = call("kakaowork_link", args)["url"], room_only
        links[entry["id"]] = [entry["url"], room_only]
    return {
        "at": time.time(), "messages": list(messages.values()),
        "names": names,
        "links": {k: v for k, v in links.items() if k in messages},
    }


def load_cache(folder):
    try:
        return json.loads((folder / ".cache" / "messages.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_cache(folder, cache):
    path = folder / ".cache" / "messages.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def fresh_messages(folder, fetch):
    cache = load_cache(folder)
    if cache.get("messages") is not None and time.time() - cache.get("at", 0) < CACHE_SECONDS:
        return cache   # 같은 30분 차례에 두 목록이 함께 돌 때 카카오워크를 한 번만 부른다
    cache = fetch(cache)
    save_cache(folder, cache)
    return cache


# ---------- 명령 ----------

def one_line(text, size):
    line = " ".join(text.split()) or "첨부 메시지"
    return line if len(line) <= size else line[:size - 1] + "…"


MENTION = re.compile(r"\[@([^\]\s\\]+)[^\]]*\]\(USER_ID:\d+\)")   # [@hash.table \(이준호\)](USER_ID:…) → 아이디만
LINK = re.compile(r"(?<!\\)\[((?:\\.|[^\[\]\\\n])+)\]\((https?://[^)\s]+)\)")
BARE = re.compile(r"(?<![(\[])(https?://[^\s)\]]+)")
MAIL = re.compile(r"^새 메일이 도착했습니다\.\n(.+?)\n보낸사람\n(.+?)\n내용미리보기\n?(.*)$", re.S)


def readable(text):
    """카카오워크 원문(마크다운 이스케이프·멘션 링크)을 사람이 읽을 마크다운으로."""
    text = str(text).replace("\r", "").strip()
    text = MENTION.sub(lambda m: "**@" + m.group(1) + "**", text)
    links = []

    def keep(label, url):
        label = re.sub(r"\\(.)", r"\1", label).replace("[", "［").replace("]", "］")
        if label == url:
            short = re.sub(r"^https?://", "", url)
            label = short if len(short) <= 60 else short[:59] + "…"
        links.append(f"[{label}]({url})")
        return f"\0{len(links) - 1}\0"

    text = LINK.sub(lambda m: keep(m.group(1), m.group(2)), text)
    text = BARE.sub(lambda m: keep(m.group(1), m.group(1)), text)
    text = re.sub(r"\\([\\`*_{}\[\]()#+\-.!~$<>|])", r"\1", text)
    return re.sub(r"\0(\d+)\0", lambda m: links[int(m.group(1))], text)


def plain(markdown):
    line = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", markdown).replace("**", "")
    return " ".join(line.split())


def present(msg):
    """목록 한 줄: (제목, 펼쳐 볼 본문 마크다운 또는 None, 덧붙일 meta)."""
    mail = MAIL.match(str(msg["text"]).replace("\r", "").strip())
    if mail:
        subject, sender, preview = (x.strip() for x in mail.groups())
        sender = re.sub(r"<[^>]*>$", "", sender).strip() or sender
        body = readable(preview)
        return one_line(plain(readable(subject)), 120), (body or None), [f"메일 · {sender[:24]}"]
    body = readable(msg["text"])
    lines = [plain(l) for l in body.split("\n") if plain(l)]
    head = ""
    for line in lines:   # 멘션만 있거나 짧은 머리말(PR 열림, Matrix ERROR Alert)은 다음 줄과 붙인다
        head = f"{head} · {line}" if head and re.sub(r"(@\S+\s*|cc\.\s*)", "", head).strip() else f"{head} {line}".strip()
        if len(re.sub(r"(@\S+\s*|cc\.\s*)", "", head).strip()) >= 25:
            break
    title = one_line(head or "첨부 메시지", 120)
    rest = plain(body)
    return title, (body if len(rest) > len(head) + 10 else None), []


def read_presses(folder):
    try:
        return json.loads((folder / "누름.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def remember_press(folder, item, do):
    """누른 메시지를 기억한다 — 도움 안 됨은 규칙과 상관없이 볼 것에서 빼고, 도움 됨은 버튼 없이 둔다."""
    presses = read_presses(folder)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    presses = {k: v for k, v in presses.items() if v.get("at", "") >= cutoff}   # 검색 범위(7일)를 한참 지난 것은 잊는다
    presses[item] = {"do": do, "at": datetime.now(timezone.utc).isoformat()}
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "누름.json").write_text(json.dumps(presses, ensure_ascii=False, indent=1), encoding="utf-8")


def place(rules, presses, msg):
    """(어느 목록인지, 규칙, 누른 것) — 내가 누른 것이 규칙보다 앞선다."""
    rule = judge(rules, msg)
    press = (presses.get(msg["id"]) or {}).get("do")
    if press == "확인":
        return None, rule, press   # 확인 완료 — 어느 목록에도 두지 않는다
    return (press or rule["do"]), rule, press


def build_items(cache, rules, show, presses=None):
    presses = presses or {}
    order = {r["group"]: i for i, r in reversed(list(enumerate(rules)))}
    order.setdefault(FALLBACK, len(rules))
    rows = []
    for msg in cache["messages"]:
        where, rule, press = place(rules, presses, msg)
        if where != show:
            continue
        sent = datetime.fromtimestamp(msg["sent"], timezone.utc)
        room = cache.get("names", {}).get(msg["channel"], "")
        meta = [sent.astimezone().strftime("%m/%d %H:%M")]
        if room:
            meta.append(room[:30])
        if msg.get("room_only"):
            meta.append("대화방 열기")
        title, body, extra = present(msg)
        meta[1:1] = extra
        if show == "보기" and loved(rule):
            meta.insert(0, "🔔")
        if press:
            meta.append("✓ 도움 됨" if press == "보기" else "내가 뺌")
        elif show == "빼기":
            meta.append(f'규칙: {rule["name"]}'[:40])
        row = {
            "id": msg["id"], "title": title, "url": msg["url"],
            "detail": [{"kind": "md", "text": body[:2000]}] if body else [],
            "at": sent.isoformat(), "meta": meta, "tags": msg["tags"], "group": rule["group"],
            "vars": {"channel": msg["channel"], "room": room, "sender": msg["sender"],
                     "rule": rule["name"], "group": rule["group"]},
        }
        if press == "보기":
            row["starts"] = ["확인 완료"]   # 이미 도움 됨을 누른 것은 확인 완료만 — 처리한 것이 다시 온 것처럼 보이지 않게
        rows.append((order.get(rule["group"], len(rules)), -msg["sent"], row))
    rows.sort(key=lambda r: (r[0], r[1]))
    items = [r[2] for r in rows]
    if show == "보기":
        hidden = sum(1 for m in cache["messages"] if place(rules, presses, m)[0] == "빼기")
        return {"items": items, "note": f"7일 동안 {len(cache['messages'])}건 중 {hidden}건은 걸렀어요"}
    return {"items": items}


def cmd_list(opt):
    folder = data_dir(opt)
    rules = read_rules(folder)
    cache = fresh_messages(folder, lambda old: with_mcp(
        lambda call: collect(call, datetime.now(timezone.utc), old)))
    presses = read_presses(folder)
    out = build_items(cache, rules, opt.get("show", "보기"), presses)
    if opt.get("show", "보기") == "보기":
        note = alert(folder, cache, rules, presses)
        if note:
            out["notify"] = note
    return out


def loved(rule):
    """[도움 돼요]로 만든(또는 '- 알림: 켬'을 적은) 규칙 — 이 규칙에 걸린 새 메시지만 알린다.
    처음 규칙(나를 부름·일정·회의 같은 큰 분류)은 알리지 않는다. 누른 그 종류만 알린다."""
    return rule.get("alert") == "켬"


def alert(folder, cache, rules, presses):
    """처음 보는 메시지 중 '도움 됨' 규칙에 걸린 것만 한 번에 묶어 알린다. 본 것은 이 컴퓨터(.cache)에만 적는다."""
    path = folder / ".cache" / "알림.json"
    try:
        seen = set(json.loads(path.read_text(encoding="utf-8")))
        first = False
    except (OSError, ValueError):
        seen, first = set(), True   # 처음 돌 때는 지금 있는 것을 본 것으로 둔다
    ids = {m["id"] for m in cache["messages"]}
    new = [m for m in cache["messages"] if m["id"] not in seen]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(sorted(ids)), encoding="utf-8")   # 검색 범위(7일)에 남은 것만 기억
    if first:
        return None
    hits = []
    for msg in sorted(new, key=lambda m: m["sent"]):
        where, rule, _ = place(rules, presses, msg)
        if where == "보기" and loved(rule):
            hits.append((rule, msg))
    if not hits:
        return None
    titles = [present(m)[0] for _, m in hits]
    if len(hits) == 1:
        return {"title": f'{hits[0][0]["group"]} · {titles[0]}'[:80], "text": "볼 것에 새로 왔어요"}
    return {"title": f"도움 되는 메시지 {len(hits)}건", "text": " / ".join(t[:40] for t in titles[:4])[:200]}


def find_message(folder, item):
    for msg in load_cache(folder).get("messages", []):
        if msg["id"] == item:
            return msg
    raise RuntimeError("이 메시지를 이 컴퓨터의 최근 목록에서 찾지 못했어요. 목록을 다시 가져온 뒤 눌러 주세요.")


def cmd_brief(opt):
    folder = data_dir(opt)
    msg = find_message(folder, opt["item"])
    cache = load_cache(folder)
    rules = read_rules(folder)
    same_room = [one_line(m["text"], 80) for m in cache["messages"]
                 if m["channel"] == msg["channel"] and m["id"] != msg["id"]][:6]
    groups = sorted({r["group"] for r in rules} | {FALLBACK})
    now = judge(rules, msg)
    # 이미 '보기' 규칙에 걸린 메시지에 [도움 돼요]면 AI 없이 그 규칙에 근거만 더한다
    need_ai = not (opt.get("do") == "보기" and loved(now))
    return {
        "need_ai": need_ai,
        "summary": f'{cache.get("names", {}).get(msg["channel"], msg["channel"])} 메시지를 읽었어요',
        "_text": msg["text"][:1500],
        "_room": cache.get("names", {}).get(msg["channel"], "(이름 모름)"),
        "_same_room": "\n".join(f"- {t}" for t in same_room) or "(없음)",
        "_groups": ", ".join(groups),
        "_rule": now["name"],
    }


def turn_on_alert(folder, name):
    path = folder / "규칙.md"
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"(^## " + re.escape(name) + r"\n(?:- .*\n)*?- 분류: .*\n)", r"\1- 알림: 켬\n", text, count=1, flags=re.M)
    path.write_text(text, encoding="utf-8")


def add_proof(folder, name, proof):
    path = folder / "규칙.md"
    text = path.read_text(encoding="utf-8")
    block = re.search(r"^## " + re.escape(name) + r"\n(?:- .*\n?)*", text, re.M)
    if not block:
        return False
    end = block.end()
    text = text[:end] + ("" if text[end - 1:end] == "\n" else "\n") + f"- 근거: {proof}\n" + text[end:]
    path.write_text(text, encoding="utf-8")
    return True


def cmd_learn(opt):
    folder = data_dir(opt)
    do = opt.get("do")
    if do not in ("보기", "빼기"):
        raise RuntimeError("--do는 보기나 빼기여야 해요.")
    msg = find_message(folder, opt["item"])
    cache = load_cache(folder)
    today = datetime.now().strftime("%Y-%m-%d")
    press = "도움 안 됨" if do == "빼기" else "도움 됨"
    remember_press(folder, msg["id"], do)
    now = judge(read_rules(folder), msg)
    if do == "보기" and loved(now):
        add_proof(folder, now["name"], f'{today} {press}: {one_line(plain(readable(msg["text"])), 40)}')
        return {"summary": f'규칙 "{now["name"]}"이 맞다고 적었어요',
                "outcome": {"title": f'맞아요: {now["name"]}', "text": "이 규칙에 근거를 하나 더 적었어요. 앞으로도 알려 드려요."}}
    try:
        proposal = json.loads(opt.get("rule") or "{}")
    except ValueError:
        proposal = {}

    rule = {"do": do, "proof": [], "channel_name": cache.get("names", {}).get(msg["channel"], "")}
    if do == "보기":
        rule["alert"] = "켬"   # 도움 됨으로 만든 종류만 알린다
    if proposal.get("same_room"):
        rule["channel"] = msg["channel"]
    if proposal.get("same_sender") and msg["sender"]:
        rule["sender"] = msg["sender"]
    pattern = str(proposal.get("pattern") or "").strip()
    if pattern:
        try:
            if not re.compile(pattern, re.I).search(flat(msg["text"])):
                pattern = ""   # 누른 메시지도 못 잡는 정규식은 버린다
        except re.error:
            pattern = ""
    if pattern:
        rule["pattern"] = pattern
    if not any(rule.get(k) for k in ("channel", "sender", "pattern")):
        # AI 제안을 못 쓰면 이 대화방에서 같은 머리말로 시작하는 글만 잡는다
        rule["channel"] = msg["channel"]
        rule["pattern"] = "^" + re.escape(flat(msg["text"])[:20])
    if rule.get("pattern"):
        rule["regex"] = re.compile(rule["pattern"], re.I)

    rule["name"] = one_line(str(proposal.get("name") or f"{one_line(msg['text'], 20)} {do}"), 40).replace("#", "")
    rule["group"] = one_line(str(proposal.get("group") or ("걸러짐" if do == "빼기" else now["group"])), 20)
    rule["why"] = one_line(str(proposal.get("why") or ("도움 안 된다고 누름" if do == "빼기" else "필요하다고 누름")), 120)
    rule["proof"].append(f'{today} {press}: {one_line(plain(readable(msg["text"])), 40)}')
    hits = [m for m in cache.get("messages", []) if matches(rule, m)]

    path = folder / "규칙.md"
    same = [r for r in read_rules(folder) if r["do"] == do
            and all(r.get(k) == rule.get(k) for k in ("channel", "sender", "pattern", "keyword"))]
    if same and do == "보기" and not loved(same[0]):
        turn_on_alert(folder, same[0]["name"])
    if same and add_proof(folder, same[0]["name"], rule["proof"][0]):
        # 같은 조건의 규칙이 이미 있으면 새로 쌓지 않고 근거만 덧붙인다
        return {"summary": f'규칙 "{same[0]["name"]}"에 근거를 더했어요',
                "outcome": {"title": f'이미 있는 규칙: {same[0]["name"]}',
                            "text": f"근거만 덧붙였어요. 최근 7일 메시지 중 {len(hits)}건이 맞아요."}}
    text = path.read_text(encoding="utf-8")
    first = re.search(r"^## ", text, re.M)
    head, body = (text[:first.start()], text[first.start():]) if first else (text.rstrip() + "\n\n", "")
    path.write_text(head + render_rule(rule) + "\n" + body, encoding="utf-8")

    where = "걸러진 것으로" if do == "빼기" else "볼 것으로"
    return {
        "summary": f'규칙 "{rule["name"]}"을 맨 위에 더했어요',
        "outcome": {"title": f'규칙 추가: {rule["name"]}',
                    "text": f'최근 7일 메시지 중 {len(hits)}건이 {where} 가요. {rule["why"]}'},
    }


def cmd_done(opt):
    folder = data_dir(opt)
    remember_press(folder, opt["item"], "확인")
    return {"summary": "확인 완료로 치웠어요", "outcome": {"title": "확인 완료"}}


def main(argv):
    command, opt = (argv[0] if argv and not argv[0].startswith("--") else "list"), args_of(argv)
    handler = {"list": cmd_list, "brief": cmd_brief, "learn": cmd_learn, "done": cmd_done}.get(command)
    if not handler:
        raise RuntimeError(f"모르는 명령이에요: {command}")
    return handler(opt)


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:]), ensure_ascii=False))
    except RuntimeError as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        sys.exit(1)
    except (OSError, KeyError, TypeError, IndexError, ValueError):
        print(json.dumps({"error": "카카오워크 MCP의 응답을 읽을 수 없어요. 연결과 설치 버전을 확인해 주세요."}, ensure_ascii=False))
        sys.exit(1)
