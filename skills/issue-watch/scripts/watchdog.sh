#!/usr/bin/env bash
# herdr-orch 버전 배치 watchdog — 오케스트레이터와 독립된 herdr tab 에서 돈다.
# 점검 간격마다 herdr 에이전트, 배치 이슈, 선행 이슈 게이트, PR·체크·merge 상태,
# 워크트리·origin/<base>·릴리즈를 GitHub 실제 상태로 확인한다. 조회 실패는 진척·완료로 세지 않는다.
# 할 일이 남았는데 진척이 없으면 오케스트레이터를 깨우거나 교체 세션을 띄운다.
# 선행 게이트는 issue-merge deps, merge 대기열은 issue-start queue 가 판정하고(#257), 교체 생성은
# issue-start agent-launch 가 오케스트레이터 이름의 lock 아래에서 한 번만 실행한다.
# --issues-only 는 배치가 아닌 단건 착수(issue-create 바로 착수)용이다. 추적 이슈만 보고, 릴리즈를 기다리지 않고,
# 교체 오케스트레이터를 띄우지 않는다(#591).
set -uo pipefail
SELF=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
ARGV=("$@")
SKILLS=$(cd "$(dirname "$0")/../.." && pwd)
START=$SKILLS/issue-start/scripts/issue-start.mjs
MERGE=$SKILLS/issue-merge/scripts/issue-merge.mjs

usage() {
  cat >&2 <<'EOF'
사용법: watchdog.sh --repo <저장소 경로> --version <X.Y.Z> --orch <오케스트레이터 에이전트 이름> [옵션]
        watchdog.sh --issues-only --repo <저장소 경로> --orch <이름> --issues <850,852> [옵션]

필수
  --repo <경로>            감시할 저장소 (워크트리를 만든 메인 체크아웃)
  --version <X.Y.Z>        배치 버전. 라벨 version:<X.Y.Z> 이슈와 릴리즈 v<X.Y.Z> 를 본다
  --orch <이름>            herdr 오케스트레이터 에이전트 이름
  --workspace <id>         herdr workspace. 없으면 $HERDR_WORKSPACE_ID 를 쓴다

선택
  --issues <850,852,...>   처음 배치에 넣은 이슈. 라벨이 바뀌어도 감시에서 빠지지 않는다
                           실행 중에는 <state-dir>/issues.txt 에 번호를 더하면 다음 회차부터 함께 본다
  --interval <초>          점검 간격 (기본 30)
  --stall <초>             이 시간 동안 진척이 없으면 정체로 본다 (기본 300)
  --wake-cooldown <초>     깨우기 최소 간격 (기본 300)
  --spawn-after <회>       깨우기가 이 횟수만큼 연속 실패하면 교체 오케스트레이터를 띄운다 (기본 3)
  --timeout <초>           명령 하나의 제한 시간 (기본 25)
  --base <브랜치>          기준 브랜치 (기본 main)
  --state-dir <경로>       status.txt·watchdog.log·DONE 위치 (기본 <repo>/.issue/watchdog)
  --plan <파일>            교체 오케스트레이터에게 읽힐 배치 계획 파일
  --spawn-prompt <문구>    교체 오케스트레이터 첫 프롬프트 (기본 문구 대신)
  --spawn-cmd <명령>       교체 tab 에서 띄울 명령 (기본 "cc --mode=dev --model=opus")
  --rounds <회>            이 횟수만큼 점검하고 끝낸다. 0 이면 끝없이 (기본 0)

단건 감시
  --issues-only            버전 배치 대신 --issues 와 issues.txt 의 이슈만 본다. --version 이 필요 없고 --issues 가 필요하다.
                           릴리즈를 기다리지 않고, 추적 이슈가 모두 닫히면 끝나며, 교체 오케스트레이터를 띄우지 않는다
EOF
  exit 2
}

# ── 인자 ─────────────────────────────────────────────────────────────
. "$(dirname "$0")/issue-redact.sh"
REPO="" VERSION="" ORCH="" WORKSPACE="${HERDR_WORKSPACE_ID:-}" ISSUES_RAW=""
INTERVAL=30 STALL_SEC=300 WAKE_COOLDOWN=300 SPAWN_AFTER=3 T=25 ROUNDS=0
BASE=main STATE_DIR="" PLAN="" SPAWN_PROMPT="" SPAWN_CMD="cc --mode=dev --model=opus" ISSUES_ONLY=""

while [ $# -gt 0 ]; do
  case "$1" in
    --repo|--version|--orch|--workspace|--issues|--interval|--stall|--wake-cooldown|--spawn-after|--timeout|--base|--state-dir|--plan|--spawn-prompt|--spawn-cmd|--rounds)
      { [ $# -ge 2 ] && [ -n "$2" ] && [[ "$2" != --* ]]; } || { printf '✗ %s 에 값이 필요하다\n\n' "$1" >&2; usage; }
      case "$1" in
        --repo) REPO=$2;; --version) VERSION=$2;; --orch) ORCH=$2;; --workspace) WORKSPACE=$2;;
        --issues) ISSUES_RAW=$2;; --interval) INTERVAL=$2;; --stall) STALL_SEC=$2;;
        --wake-cooldown) WAKE_COOLDOWN=$2;; --spawn-after) SPAWN_AFTER=$2;; --timeout) T=$2;;
        --base) BASE=$2;; --state-dir) STATE_DIR=$2;; --plan) PLAN=$2;;
        --spawn-prompt) SPAWN_PROMPT=$2;; --spawn-cmd) SPAWN_CMD=$2;; --rounds) ROUNDS=$2;;
      esac
      shift 2;;
    --issues-only) ISSUES_ONLY=1; shift;;
    -h|--help) usage;;
    *) printf '✗ 알 수 없는 인자: %s\n\n' "$(shown "$1")" >&2; usage;;
  esac
done

missing=()
[ -n "$REPO" ] || missing+=(--repo)
if [ -n "$ISSUES_ONLY" ]; then [ -n "$ISSUES_RAW" ] || missing+=("--issues(--issues-only)")
else [ -n "$VERSION" ] || missing+=(--version); fi
[ -n "$ORCH" ] || missing+=(--orch)
[ -n "$WORKSPACE" ] || missing+=("--workspace(또는 HERDR_WORKSPACE_ID)")
if [ ${#missing[@]} -gt 0 ]; then printf '✗ 필수 인자가 빠졌다: %s\n\n' "${missing[*]}" >&2; usage; fi
[ -n "$ISSUES_ONLY" ] && [ -z "$VERSION" ] || [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { printf '✗ --version 은 X.Y.Z 형식이다: %s\n\n' "$(shown "$VERSION")" >&2; usage; }
for spec in "--interval=1=$INTERVAL" "--stall=0=$STALL_SEC" "--wake-cooldown=0=$WAKE_COOLDOWN" "--spawn-after=1=$SPAWN_AFTER" "--timeout=1=$T" "--rounds=0=$ROUNDS"; do
  opt=${spec%%=*} min=${spec#*=} min=${min%%=*} v=${spec#*=*=}
  [[ "$v" =~ ^[0-9]{1,9}$ ]] && [ "$v" -ge "$min" ] || { printf '✗ %s 는 %s 이상의 정수다: %s\n\n' "$opt" "$min" "$(shown "$v")" >&2; usage; }
done
INITIAL=()
for n in ${ISSUES_RAW//,/ }; do
  n=${n#\#}
  [[ "$n" =~ ^[0-9]{1,9}$ ]] && [ "$n" -ge 1 ] || { printf '✗ --issues 에 이슈 번호가 아닌 값이 있다: %s\n\n' "$(shown "$n")" >&2; usage; }
  INITIAL+=("$n")
done
for f in "$START" "$MERGE"; do
  [ -f "$f" ] || { echo "0.4.0 조회 명령이 없다: $f (issue-start·issue-merge 스킬과 함께 설치해야 한다)" >&2; exit 2; }
done
cd "$REPO" 2>/dev/null || { echo "저장소 경로로 이동할 수 없다: $REPO" >&2; exit 2; }
REPO_DIR=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "git 저장소가 아니다: $REPO" >&2; exit 2; }
cd "$REPO_DIR" || exit 2

LABEL="version:$VERSION"
[ -z "$ISSUES_ONLY" ] || LABEL="추적 이슈"
D=${STATE_DIR:-$REPO_DIR/.issue/watchdog}
mkdir -p "$D" || exit 1
D=$(cd "$D" && pwd)
LOG=$D/watchdog.log
FACTS=$D/deps-facts.$$
export ISSUE_DIR=$FACTS.issues
trap 'rm -f "$FACTS.tsv" "$FACTS.json" "$FACTS.gherr" "$FACTS.prs" "$FACTS.prerr" "$FACTS".rel.*; rm -rf "$ISSUE_DIR"' EXIT
STATE=$D/status.txt
TRACK=$D/issues.txt

if ! command -v timeout >/dev/null 2>&1; then
  timeout() { python3 "$(dirname "$SELF")/watchdog-timeout.py" "$@"; }
fi

log() { printf '%s %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG"; }
q() { timeout "$T" "$@" 2>/dev/null; }

# ── GitHub 조회는 REST(gh api)만 쓴다 — GraphQL 한도가 소진돼도 이어지게 한다(#519) ─────────
# -X GET 이 없으면 gh 가 -f/-F 를 본문으로 보내 POST 가 된다. {owner}/{repo} 는 gh 가 현재 저장소로 채운다.
rest() { timeout "$T" gh api -X GET "$@" 2>"$FACTS.gherr"; }
pause_stall() { err+=("$1"); stall_paused=1; }

# REST 응답은 페이지마다 JSON 문서가 이어 붙는다. 전부 읽어 d(문서 목록)로 두고 $1 을 실행한다.
# 읽지 못하거나 식이 실패하면 exit 1. docs(문자열)은 같은 방식으로 다른 파일을 읽을 때 쓴다.
pyjson() {
  python3 -c '
import json, os, sys
def docs(s):
  dec = json.JSONDecoder(); i = 0; out = []
  while True:
    while i < len(s) and s[i].isspace(): i += 1
    if i >= len(s): return out
    o, i = dec.raw_decode(s, i); out.append(o)
try:
  d = docs(sys.stdin.read())
  if not d: raise ValueError("빈 응답")
  exec(sys.argv[1])
except Exception: sys.exit(1)
' "$@"
}

# 이슈 하나를 한 회차에 한 번만 읽어 $ISSUE_DIR/<번호>.json 에 둔다(실패·없음도 기억한다). 0 읽음 · 4 없음(404·410) · 1 조회 실패
issue_json() {
  local f=$ISSUE_DIR/$1.json
  [ -s "$f" ] && return 0
  [ -e "$f.missing" ] && return 4
  [ -e "$f.failed" ] && return 1
  if rest "repos/{owner}/{repo}/issues/$1" >"$f.tmp"; then mv "$f.tmp" "$f"; return 0; fi
  rm -f "$f.tmp"
  if grep -Eq 'HTTP (404|410)' "$FACTS.gherr"; then : >"$f.missing"; return 4; fi
  : >"$f.failed"; return 1
}

# ── 한국어 표기 ──────────────────────────────────────────────────────
duration_ko() { printf '%d분 %d초' $(($1 / 60)) $(($1 % 60)); }

agent_status_ko() {
  case "$1" in
    working) echo "작업 중(working)";; idle) echo "대기(idle)";; done) echo "끝남(done)";;
    blocked) echo "질문 대기(blocked)";; *) echo "$1";;
  esac
}

issue_state_ko() {
  case "$1" in OPEN) echo 열림;; CLOSED) echo 닫힘;; ERR) echo "조회 실패";; MISSING) echo "없음(not found)";; *) echo "$1";; esac
}

# SUCCESS:3,FAILURE:1 → 성공 3 · 실패 1
checks_ko() {
  [ -n "$1" ] || { echo "체크 없음"; return; }
  local out="" item name
  for item in ${1//,/ }; do
    case "${item%%:*}" in
      SUCCESS) name=성공;; FAILURE) name=실패;; ERROR) name=오류;; CANCELLED) name=취소;;
      TIMED_OUT) name="시간 초과";; ACTION_REQUIRED) name="조치 필요";; STARTUP_FAILURE) name="시작 실패";;
      SKIPPED) name=건너뜀;; NEUTRAL) name=중립;; STALE) name=만료;;
      PENDING|EXPECTED|QUEUED|WAITING|REQUESTED) name=대기;; IN_PROGRESS) name="진행 중";; "") name="결과 없음";;
      *) name=${item%%:*};;
    esac
    out+="${out:+ · }$name ${item##*:}"
  done
  echo "$out"
}

# MERGEABLE CLEAN → 충돌 없음 · 바로 merge 가능
merge_ko() {
  local a b
  case "$1" in MERGEABLE) a="충돌 없음";; CONFLICTING) a="충돌 있음";; *) a="충돌 판정 중";; esac
  case "$2" in
    CLEAN) b="바로 merge 가능";; BLOCKED) b="막힘(리뷰·필수 체크 대기)";; BEHIND) b="기준 브랜치보다 뒤처짐";;
    DIRTY) b="충돌로 merge 불가";; UNSTABLE) b="실패한 체크 있음";; HAS_HOOKS) b="훅 대기";;
    DRAFT) b="초안이라 merge 불가";; *) b="merge 판정 중";;
  esac
  echo "$a · $b"
}

ci_ko() {
  local s c
  case "$1" in completed) s=완료;; in_progress) s="진행 중";; queued|waiting|requested|pending) s=대기;; *) s=$1;; esac
  case "$2" in
    success) c=성공;; failure) c=실패;; cancelled) c=취소;; skipped) c=건너뜀;; timed_out) c="시간 초과";;
    action_required) c="조치 필요";; neutral) c=중립;; startup_failure) c="시작 실패";; "") c="";; *) c=$2;;
  esac
  echo "$s${c:+/$c}"
}

# ── 1) herdr 에이전트 상태 ───────────────────────────────────────────
# 오케스트레이터는 herdr 전체에서 이름으로 찾는다. 이름은 살아 있는 agent 사이에서 하나라 다른 workspace 에 있어도 같은 세션이다.
check_agents() {
  local raw out trees
  herdr_ok=1 orch_status="" orch_pane="" orch_ws=""
  # 첫 줄은 오케스트레이터(없으면 빈 줄), 나머지는 이 workspace 의 에이전트와, 다른 workspace 에서 이 저장소의 워크트리를 cwd 로 도는
  # 에이전트다(이슈 tab 은 워크트리 workspace 에 생긴다, #590). 모양이 다른 응답은 조회 오류다.
  trees=$(git worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p' | grep -vxF "$REPO_DIR")
  if ! raw=$(q herdr agent list) || ! out=$(WS="$WORKSPACE" O="$ORCH" TREES="$trees" python3 -c '
import os, sys, json
try:
  agents = json.load(sys.stdin)["result"]["agents"]
  if not isinstance(agents, list): sys.exit(1)
  trees = [t for t in os.environ["TREES"].split("\n") if t]
  def ours(a):
    cwd = a.get("cwd") or ""
    return a.get("workspace_id") == os.environ["WS"] or any(cwd == t or cwd.startswith(t + "/") for t in trees)
  orch = next((a for a in agents if a.get("name") == os.environ["O"]), None)
  lines = [" ".join(str(x) for x in (orch["agent_status"], orch["pane_id"], orch.get("workspace_id") or "-")) if orch else ""]
  lines += [str(a.get("name") or a["pane_id"]) + ":" + str(a["agent_status"]) for a in agents if ours(a)]
except Exception: sys.exit(1)
print("\n".join(lines))
' <<<"$raw"); then
    herdr_ok=0; err+=("herdr 에이전트 목록"); agents=""
    return
  fi
  { read -r orch_status orch_pane orch_ws; agents=$(cat); } <<<"$out"
}

# ── 2) 배치 이슈 — 버전 라벨 + 추적 목록(--issues · issues.txt, 라벨이 바뀌어도 빠지지 않게) ─────
# status:close 라벨은 같은 응답에서 함께 받아 `<번호>:closing` 줄로 남긴다. 끝났는지는 선행 게이트에서 deps 가 정한다.
check_issues() {
  local lab n s tracked rc
  # REST 목록에는 PR 이 섞이고 state 가 소문자다. PR 은 거르고 state 는 대문자로 맞춘다.
  # 응답의 이슈(본문·라벨·관계 요약 포함)는 이번 회차 캐시에 두어 선행 이슈 게이트가 다시 읽지 않게 한다.
  rm -rf "$ISSUE_DIR"; mkdir -p "$ISSUE_DIR"
  issue_list_failed="" lab=""
  [ -n "$ISSUES_ONLY" ] || lab=$(rest 'repos/{owner}/{repo}/issues' -f labels="$LABEL" -f state=all -F per_page=100 --paginate \
    | pyjson '
for page in d:
  for it in page:
    if it.get("pull_request"): continue
    open("%s/%d.json" % (os.environ["ISSUE_DIR"], it["number"]), "w").write(json.dumps(it))
    print("%d:%s" % (it["number"], it["state"].upper()))
    if any(l["name"] == "status:close" for l in it.get("labels") or []): print("%d:closing" % it["number"])
') || { pause_stall "$LABEL 이슈 목록"; issue_list_failed=1; }
  tracked=$( { printf '%s\n' ${INITIAL[@]+"${INITIAL[@]}"}; [ -f "$TRACK" ] && tr -s ', #\t' '\n' <"$TRACK"; } | grep -E '^[0-9]+$' | sort -un)
  init_states=()
  for n in $tracked; do
    issue_json "$n"; rc=$?
    case $rc in
      0) s=$(pyjson 'it = d[0]
print("MISSING" if it.get("pull_request") else it["state"].upper() + (":closing" if any(l["name"] == "status:close" for l in it.get("labels") or []) else ""))' <"$ISSUE_DIR/$n.json") \
           || { pause_stall "이슈 #$n 상태"; s=ERR; };;
      4) s=MISSING;;
      *) pause_stall "이슈 #$n 상태"; s=ERR;;
    esac
    [ "${s%:closing}" = "$s" ] || { lab+=$'\n'"$n:closing"; s=${s%:closing}; }
    init_states+=("$n:$s")
  done
  closing=$(grep -E '^[0-9]+:closing$' <<<"$lab" | cut -d: -f1 | sort -un | tr '\n' ' ')
  # 상태를 읽지 못한 이슈(ERR)는 닫혔을 수 있어 미해결로 세지 않는다. 조회 오류라 완료도 막는다(#504)
  open_issues=$( { printf '%s\n' ${init_states[@]+"${init_states[@]}"}; echo "$lab"; } | grep -E ':OPEN$' | cut -d: -f1 | sort -un | tr '\n' ' ')
  open_issues=${open_issues% }
  unknown_issues=$(printf '%s\n' ${init_states[@]+"${init_states[@]}"} | grep -E ':ERR$' | cut -d: -f1 | sort -un | tr '\n' ' ')
  unknown_issues=${unknown_issues% }
}

# ── 3) 선행 이슈 게이트 — issue-merge deps 가 판정한다(ADR-012·ADR-020, #221·#471) ─────────────
# 미해결 이슈 본문과 GitHub Relationships(Blocked by·Parent·sub-issue), 그 선행·조상 이슈의 상태·라벨을 REST 로 읽어
# deps --facts 에 넘긴다. 본문 형식·끝난 이슈 규칙·관계 사유는 deps(= issue-start gate 와 같은 판정)의 것이다.
# 관계는 이슈 응답의 요약(parent_issue_url·sub_issues_summary·issue_dependencies_summary)이 가리킬 때만 하위 조회로 읽는다.
# 관계 조회 실패는 판정 못 함이다.
# deps 가 facts 에 없어 판정하지 못한 번호(unknown·unverified)는 상태·본문·관계를 읽어 넣고 다시 판정한다(최대 8회).
# 본문·관계·선행 상태를 읽지 못하면 조회 오류다. 그 이슈는 착수 가능으로 세지 않는다.
facts_row() { printf '%s\t%s\t%s\n' "$@" >> "$FACTS.tsv"; }

fetch_relations() {
  read_relations "$1" || { pause_stall "이슈 #$1 관계"; facts_row relerr "$1" "관계 조회 실패"; }
}

read_relations() {
  local n=$1 want name rel args
  rm -f "$FACTS".rel.*
  want=$(issue_json "$n" && pyjson '
it = d[0]
if {"parent_issue_url", "sub_issues_summary", "issue_dependencies_summary"}.isdisjoint(it): print("no-fields")
else:
  dep = it["issue_dependencies_summary"]
  counts = {"sub_issues": it["sub_issues_summary"]["total"], "dependencies/blocked_by": dep["total_blocked_by"], "dependencies/blocking": dep["total_blocking"]}
  if any(type(v) is not int or v < 0 for v in counts.values()): raise ValueError("관계 건수 오류")
  print(" ".join((["parent"] if it.get("parent_issue_url") else []) + [k for k, v in counts.items() if v]))' <"$ISSUE_DIR/$n.json") || return 1
  if [ "$want" = no-fields ]; then
    # 필드 누락만으로는 미지원이 아니다. sub-issue 도 없는 GHES(<3.17)인지 한 회차에 한 번 확인한다.
    if [ -z "$legacy_relations" ]; then
      legacy_relations=no
      if rest "repos/{owner}/{repo}/issues/$n" --include --silent | grep -Ei '^x-github-enterprise-version: (2\.[0-9]+|3\.([0-9]|1[0-6]))\.[0-9]+[[:space:]]*$' >/dev/null; then legacy_relations=yes; fi
    fi
    [ "$legacy_relations" = yes ] || return 1
    facts_row relnone "$n" ""; return
  fi
  for name in $want; do
    case $name in parent) args=();; *) args=(-F per_page=100 --paginate);; esac
    rest "repos/{owner}/{repo}/issues/$n/$name" ${args[@]+"${args[@]}"} >"$FACTS.rel.${name//\//_}" || return 1
  done
  # deps --facts 가 받는 모양({url, parent, subIssues·blockedBy·blocking: {nodes, totalCount}})으로 조립한다.
  rel=$(REL="$FACTS.rel" pyjson '
def node(x): return {"number": x["number"], "state": x["state"].upper(), "url": x.get("html_url")}
def rows(name, expected):
  p = os.environ["REL"] + "." + name.replace("/", "_")
  pages = docs(open(p).read()) if expected else []
  if any(not isinstance(page, list) for page in pages): raise ValueError("관계 목록 오류")
  nodes = [node(x) for page in pages for x in page]
  if len(nodes) < expected: raise ValueError("관계 목록 일부 누락")
  return {"nodes": nodes, "totalCount": len(nodes)}
it = d[0]; dep = it["issue_dependencies_summary"]
p = os.environ["REL"] + ".parent"
print(json.dumps({"url": it.get("html_url"), "parent": node(docs(open(p).read())[0]) if os.path.exists(p) else None,
  "subIssues": rows("sub_issues", it["sub_issues_summary"]["total"]), "blockedBy": rows("dependencies/blocked_by", dep["total_blocked_by"]),
  "blocking": rows("dependencies/blocking", dep["total_blocking"])}))' <"$ISSUE_DIR/$n.json") || return 1
  facts_row rel "$n" "$(printf '%s' "$rel" | base64 | tr -d '\n')"
}

run_deps() {
  python3 -c '
import base64, json, sys
facts = {}
rels = {}
def load(b64):
  try: return json.loads(base64.b64decode(b64).decode("utf-8", "replace"))
  except ValueError: return None
for line in open(sys.argv[1], encoding="utf-8"):
  kind, n, rest = line.rstrip("\n").split("\t", 2)
  if kind == "root": facts[n] = {"issue": {"number": int(n), "state": "OPEN", "labels": [], "body": base64.b64decode(rest).decode("utf-8", "replace")}}
  elif kind == "issue":
    it = load(rest)
    if not isinstance(it, dict) or not isinstance(it.get("state"), str): facts[n] = {"error": "상태 응답이 JSON 이 아님"}
    elif it.get("pull_request") or "/pull/" in (it.get("html_url") or ""): facts[n] = {"notIssue": True}
    else: facts[n] = {"issue": {"number": int(n), "state": it["state"].upper(), "url": it.get("html_url"), "labels": it.get("labels") or [], "body": it.get("body") or ""}}
  elif kind == "closing" and "issue" in facts.get(n, {}): facts[n]["issue"]["labels"].append({"name": "status:close"})
  elif kind == "missing": facts[n] = {"missing": True}
  elif kind == "rel":
    r = load(rest)
    rels[n] = {"relations": r} if isinstance(r, dict) else {"error": "관계 응답이 JSON 이 아님"}
  elif kind == "relerr": rels[n] = {"error": rest}
  elif kind == "relnone": rels[n] = {"unsupported": True}
  else: facts[n] = {"error": rest}
for n, r in rels.items():
  if "issue" in facts.get(n, {}):
    facts[n]["relations"] = r
    url = (r.get("relations") or {}).get("url")
    if url and not facts[n]["issue"].get("url"): facts[n]["issue"]["url"] = url
json.dump(facts, open(sys.argv[2], "w", encoding="utf-8"))
' "$FACTS.tsv" "$FACTS.json" || return 1
  local rc
  timeout "$T" node "$MERGE" deps --facts "$FACTS.json" $open_issues 2>/dev/null
  rc=$?
  [ "$rc" = 0 ] || [ "$rc" = 2 ]
}

check_dependencies() {
  local n p body rc out lines pass fetched_all=" " need legacy_relations=""
  ready="" blocked="" unreadable="" finished=""
  # 이슈 목록을 읽지 못한 회차는 미해결이 빠졌을 수 있어 착수 가능을 계산하지 않는다
  [ -n "$open_issues" ] && [ -z "$issue_list_failed" ] || return 0
  : > "$FACTS.tsv"
  for n in $open_issues; do
    if issue_json "$n" && body=$(pyjson 'sys.stdout.write(d[0].get("body") or "")' <"$ISSUE_DIR/$n.json"); then facts_row root "$n" "$(printf '%s' "$body" | base64 | tr -d '\n')"
    else pause_stall "이슈 #$n 본문"; facts_row error "$n" "본문 조회 실패"; fi
    [[ " $closing " == *" $n "* ]] && facts_row closing "$n" ""
    fetch_relations "$n"
    fetched_all+="$n "
  done
  out=$(run_deps) || { err+=("선행 이슈 판정"); return; }
  # facts 에 없어 판정하지 못한 번호(선행·조상)를 읽어 넣는다. 미해결 이슈는 이미 받았다.
  for pass in 1 2 3 4 5 6 7 8; do
    need=$(FETCHED="$fetched_all" python3 -c '
import json, os, sys
d = json.load(sys.stdin); done = set(map(int, os.environ["FETCHED"].split()))
want = set(d["unknown"]) | {k for u in d.get("unverified", []) for k in u["issues"]}
print(" ".join(map(str, sorted(want - done))))' <<<"$out") || { err+=("선행 이슈 판정"); return; }
    [ -n "$need" ] || break
    for p in $need; do
      fetched_all+="$p "
      issue_json "$p"; rc=$?
      if [ "$rc" = 0 ]; then
        facts_row issue "$p" "$(base64 <"$ISSUE_DIR/$p.json" | tr -d '\n')"
        fetch_relations "$p"
      elif [ "$rc" = 4 ]; then facts_row missing "$p" ""
      else pause_stall "선행 이슈 #$p 상태"; facts_row error "$p" "상태 조회 실패"; fi
    done
    out=$(run_deps) || { err+=("선행 이슈 판정"); return; }
  done
  lines=$(ROOTS="$open_issues" python3 -c '
import json, os, sys
d = json.load(sys.stdin); roots = set(map(int, os.environ["ROOTS"].split()))
print(" ".join("#%d" % n for n in d["ready"] if n in roots))
unreadable = set(d["unknown"]) | {u["number"] for u in d["unverified"]}
print(" ".join("#%d" % n for n in sorted(roots & unreadable)))
judged = set(d["ready"]) | unreadable | set(d["missing"]) | set(d["notIssue"]) | {b["number"] for b in d["blocked"]}
print(" ".join("#%d" % n for n in sorted(roots - judged)))
for b in d["blocked"]:
  if b["number"] in roots and b["number"] not in unreadable: print("#%d ← %s" % (b["number"], " ".join(["#%d" % p for p in b["waitingOn"]] + b.get("external", []) + b.get("reasons", []))))
' <<<"$out") || { err+=("선행 이슈 판정"); return; }
  { read -r ready; read -r unreadable; read -r finished; blocked=$(cat); } <<<"$lines"
}

# ── 4) 열린 PR · 체크 · merge 상태, 최근 merge, 기준 브랜치 CI ─────────
check_prs() {
  local rc=0
  pr_error="" ci_empty="실행 기록 없음"
  prs=$(python3 "${SELF%/*}/watchdog-prs.py" "$T" "$FACTS.prs" 2>"$FACTS.prerr") || rc=$?
  if [ "$rc" != 0 ]; then
    pr_error=$(<"$FACTS.prerr"); pause_stall "열린 PR ${pr_error:-조회 실패}"
    if [ "$rc" = 2 ]; then merged="조회 유예"; ci_empty="조회 유예"; ci=""; return; fi
  fi
  # 닫힌 PR 을 최근 갱신순으로 받아 merge 된 것(merged_at)만 번호 내림차순 15개
  merged=$(rest 'repos/{owner}/{repo}/pulls' -f state=closed -f sort=updated -f direction=desc -F per_page=100 \
    | pyjson 'print(" ".join("#%d (%s)" % (p["number"], p["merged_at"][:16].replace("T", " ")) for p in sorted((p for p in d[0] if p.get("merged_at")), key=lambda p: -p["number"])[:15]))') \
    || pause_stall "최근 merge"
  merged=${merged% }
  ci=$(rest 'repos/{owner}/{repo}/actions/runs' -f branch="$BASE" -F per_page=3 \
    | pyjson 'for r in d[0]["workflow_runs"]: print(r["head_sha"][:7], r["status"], r.get("conclusion") or "")') || ci=""
}

# ── 5) 워크트리 · origin/<base> HEAD · 릴리즈 ─────────────────────────
check_repo() {
  wts=$(git worktree list --porcelain | awk '/^worktree /{w=substr($0,10)} /^HEAD /{h=substr($2,1,7)} /^branch /{print w"@"h" "$2}' \
    | grep -vF "$REPO_DIR@")
  timeout "$T" git fetch -q origin "$BASE" 2>/dev/null || err+=("origin/$BASE 가져오기")
  main_head=$(git rev-parse --short "origin/$BASE" 2>/dev/null)
  rel_empty="아직 없음" rel=""
  [ -n "$ISSUES_ONLY" ] && return
  rel=$(rest "repos/{owner}/{repo}/releases/tags/v$VERSION" | pyjson 'print(d[0]["tag_name"], d[0]["html_url"])') || {
    rel=""
    if ! grep -q 'HTTP 404' "$FACTS.gherr"; then rel_empty="조회 실패"; pause_stall "릴리즈 v$VERSION"; fi
  }
}

# ── 6) merge 대기열 — issue-merge schedule 이 저장한 상태를 issue-start queue 로 읽는다(#215, #217) ──
# 판정·진행 상태의 정본은 scheduler 다. watchdog 은 저장하지 않고 보여 주며, 바뀌면 진척으로 센다.
check_queue() {
  local out
  queue=""
  out=$(q node "$START" queue --json) || { err+=("merge 대기열"); return; }
  queue=$(python3 -c '
import json, sys
d = json.load(sys.stdin)
for q in d["queues"]:
  for e in q["entries"]:
    print("base %s · PR #%s #%s %s%s %s%s" % (q["baseBranch"], e["prNumber"], e["issueId"] if e["issueId"] is not None else "-", e["status"],
      " (claimed)" if e["claimed"] else "", e["verdict"] or "-", ("  보류: " + e["holdReason"]) if e["holdReason"] else ""))
for u in d["unreadable"]: print("읽지 못함 %s (%s)" % (u["file"], u["error"]))
' <<<"$out") || { err+=("merge 대기열"); queue=""; return; }
  grep -q '^읽지 못함 ' <<<"$queue" && err+=("merge 대기열 파일")
  return 0
}

# ── status.txt — 사람이 읽는 한국어 블록 ──────────────────────────────
indent() { local l; while IFS= read -r l; do printf '%s%s\n' "$1" "$l"; done <<<"$2"; }

write_status() {
  local line name st num head oid draft mg ms checks init_line="" item sha s c ci_line=""
  for item in ${init_states[@]+"${init_states[@]}"}; do init_line+="${init_line:+ · }#${item%%:*} $(issue_state_ko "${item##*:}")"; done
  while read -r sha s c; do [ -n "$sha" ] && ci_line+="${ci_line:+ · }$sha $(ci_ko "$s" "$c")"; done <<<"$ci"
  {
    if [ -n "$ISSUES_ONLY" ]; then echo "=== $(date '+%F %T') · 단건 감시 (추적 이슈만, 릴리즈·교체 없음)"
    else echo "=== $(date '+%F %T') · $LABEL 배치 감시"; fi
    if [ "$stall_paused" = 1 ]; then echo "정체 판정 보류 · 상태 서명 $sig"
    else echo "진척 없음 $(duration_ko "$idle_for") · 상태 서명 $sig"; fi
    if [ ${#err[@]} -eq 0 ]; then echo "조회 오류: 없음"; else
      echo "조회 오류: $(printf '%s, ' "${err[@]}" | sed 's/, $//') — 이번 회차는 진척·완료로 세지 않음"; fi
    echo
    echo "[오케스트레이터]"
    if [ -n "$orch_status" ]; then echo "  $ORCH — $(agent_status_ko "$orch_status")$([ "$orch_ws" != "$WORKSPACE" ] && echo " · 다른 workspace $orch_ws")"
    elif [ "$herdr_ok" = 1 ]; then echo "  $ORCH — 없음 (herdr 목록에 없음)"
    else echo "  $ORCH — 알 수 없음 (herdr 조회 실패)"; fi
    echo
    echo "[에이전트] workspace $WORKSPACE"
    if [ -n "$agents" ]; then
      while IFS= read -r line; do
        name=${line%:*}; st=${line##*:}
        echo "  $name — $(agent_status_ko "$st")"
      done <<<"$agents"
    else echo "  없음"; fi
    echo
    echo "[추적 이슈] --issues + issues.txt"
    echo "  ${init_line:-지정 안 함}"
    echo
    if [ -n "$ISSUES_ONLY" ]; then echo "[미해결 이슈] 추적 이슈"; else echo "[미해결 이슈] $LABEL + 추적 이슈"; fi
    if [ -n "$issue_list_failed" ]; then echo "  알 수 없음 ($LABEL 이슈 목록 조회 실패)"
    elif [ -n "$open_issues" ]; then echo "  #${open_issues// / #}"; else echo "  없음"; fi
    [ -z "$unknown_issues" ] || echo "  확인 못 함: #${unknown_issues// / #} (조회 실패 — 미해결로 세지 않음)"
    echo
    echo "[착수 가능 / 선행 대기]"
    if [ -n "$issue_list_failed" ]; then echo "  착수 가능: 알 수 없음 (이슈 목록 조회 실패)"; else
      echo "  착수 가능: ${ready:-없음}"
      if [ -n "$blocked" ]; then echo "  선행 대기:"; indent "    " "$blocked"; else echo "  선행 대기: 없음"; fi
      [ -z "$unreadable" ] || echo "  판정 못 함: $unreadable (본문·관계·선행 조회 실패)"
      [ -z "$finished" ] || echo "  끝남(닫는 중): $finished (status:close, deps 판정)"
    fi
    echo
    echo "[열린 PR]"
    if [ -n "$prs" ]; then
      while IFS=$'\t' read -r num head oid draft mg ms checks; do
        echo "  PR #$num $head ($oid)$([ "$draft" = true ] && echo " · 초안")"
        if [ "$mg" = '?' ]; then echo "    merge·체크: 확인 못 함"; continue; fi
        echo "    merge: $(merge_ko "$mg" "$ms") ($mg/$ms)"
        echo "    체크: $(checks_ko "$checks")"
      done <<<"$prs"
      echo "  상세·체크는 여러 회차에 걸쳐 조회할 수 있으며, 전체 순회 시작 시 120초 지난 결과를 갱신"
    elif [ -n "$pr_error" ]; then echo "  확인 못 함"
    else echo "  없음"; fi
    echo
    echo "[merge 대기열] issue-merge schedule 저장 상태"
    if [ -n "$queue" ]; then indent "  " "$queue"; else echo "  없음"; fi
    echo
    echo "[최근 merge]"
    echo "  ${merged:-없음}"
    echo
    echo "[기준 브랜치]"
    echo "  origin/$BASE ${main_head:-알 수 없음} · CI: ${ci_line:-$ci_empty}"
    echo
    echo "[워크트리]"
    if [ -n "$wts" ]; then indent "  " "$wts"; else echo "  없음"; fi
    if [ -z "$ISSUES_ONLY" ]; then
      echo
      echo "[릴리즈]"
      echo "  v$VERSION — ${rel:-$rel_empty}"
    fi
  } > "$STATE.tmp" && mv "$STATE.tmp" "$STATE"
  cat "$STATE"
}

# ── 7) 완료 — 오류 없는 조회로 2회 연속 확인될 때만 ───────────────────
check_completion() {
  if [ -n "$ISSUES_ONLY" ]; then
    # 단건 감시는 추적 이슈가 모두 닫혔는지만 본다. 저장소 전체의 PR·워크트리는 다른 작업의 것일 수 있다
    if [ ${#err[@]} -eq 0 ] && [ ${#init_states[@]} -gt 0 ] && [ -z "$open_issues" ]; then
      done_streak=$((done_streak + 1))
      if [ "$done_streak" -ge 2 ]; then
        log "완료 검증: 오류 없는 조회 2회 연속 — 추적 이슈 전부 닫힘"
        echo "DONE $(date '+%F %T') 추적 이슈 전부 닫힘" > "$D/DONE"
        herdr agent prompt "$ORCH" "[watchdog] 완료 검증: 추적 이슈 전부 닫힘. 단건 감시를 끝낸다." >/dev/null 2>&1 || true
        exit 0
      fi
    else
      done_streak=0
    fi
    return
  fi
  if [ ${#err[@]} -eq 0 ] && [ -z "$open_issues" ] && [ -z "$prs" ] && [ -z "$wts" ] && [ -n "$rel" ]; then
    done_streak=$((done_streak + 1))
    if [ "$done_streak" -ge 2 ]; then
      log "완료 검증: 오류 없는 조회 2회 연속 — $LABEL 이슈 전부 닫힘, 열린 PR 0, 워크트리 0, 릴리즈 $rel"
      echo "DONE $(date '+%F %T') $rel" > "$D/DONE"
      herdr agent prompt "$ORCH" "[watchdog] 완료 검증: $LABEL 이슈 전부 닫힘, 열린 PR 0, 워크트리 0, 릴리즈 $rel. 최종 보고 후 종료해도 된다." >/dev/null 2>&1 || true
      exit 0
    fi
  else
    done_streak=0
  fi
}

# ── 8) 정체 처리 — 깨우기 / 교체 오케스트레이터 스폰 ─────────────────
# 교체는 issue-start agent-launch 가 오케스트레이터 이름의 agent lock 을 쥔 채 이 스크립트를 교체 모드로 다시 부른다.
# 다른 watchdog 이 띄우는 중이거나, 이번 회차 관측(now) 뒤에 같은 이름으로 띄운 기록이 있으면 실행하지 않는다(exit 75).
spawn_replacement() {
  local reason=$1 stale="" rc
  # 성공·실패와 관계없이 연속 실패 횟수를 비운다. 남겨 두면 다음 회차에 working·blocked 여도 다시 스폰한다
  failed_wakes=0
  [[ "$orch_status" =~ ^(idle|done)$ ]] && stale=$orch_pane
  log "교체 오케스트레이터 스폰 (사유: $reason)"
  WATCHDOG_SPAWN_REASON=$reason WATCHDOG_STALE_PANE=$stale node "$START" agent-launch "$ORCH" --observed-at "$((now * 1000))" \
    -- bash "$SELF" "${ARGV[@]}" --repo "$REPO_DIR" --state-dir "$D" 2>>"$LOG"
  rc=$?
  case "$rc" in
    0|3|4) ;;
    75) log "교체 보류 — 다른 watchdog 이 교체 중이거나, 이번 회차 관측 뒤에 $ORCH 교체 기록이 있다";;
    *) log "교체 보류 — agent-launch 실패(exit $rc). 위 AGENT_LAUNCH 줄을 본다";;
  esac
}

# 교체 모드 본체. agent lock 안에서 돈다. exit 0 띄움 · 3 tab 을 만들지 못함 · 4 이번 회차는 만들지 않음
# lock 은 agent-launch 를 거친 실행끼리만 막는다. 사람이 띄웠거나 이전 세션이 돌아온 경우를 잡으려고 lock 안에서 이름을 다시 본다.
# herdr 는 없는 이름에 agent_not_found 로 실패한다(실측). 그 밖의 실패와 읽을 수 없는 응답은 조회 실패라 없음으로 보지 않는다.
spawn_now() {
  local r t p prompt out rc live st named=""
  out=$(timeout 20 herdr agent get "$ORCH" 2>&1); rc=$?
  live=$(python3 -c 'import sys,json;a=json.load(sys.stdin)["result"]["agent"];print(a["pane_id"], a["agent_status"])' <<<"$out" 2>/dev/null)
  if { [ "$rc" != 0 ] && ! grep -q '"agent_not_found"' <<<"$out"; } || { [ "$rc" = 0 ] && [ -z "$live" ]; }; then
    log "교체 보류 — $ORCH 를 다시 조회하지 못했다(exit $rc). 이번 회차는 만들지 않는다"; return 4
  fi
  if [ -n "$live" ] && ! { [ "${live%% *}" = "${WATCHDOG_STALE_PANE:-}" ] && [[ "${live#* }" =~ ^(idle|done)$ ]]; }; then
    log "교체 취소 — $ORCH 가 이미 살아 있다($live)"; return 4
  fi
  r=$(timeout 20 herdr tab create --workspace "$WORKSPACE" --cwd "$REPO_DIR" --label "오케스트레이터 $VERSION (교체)" --no-focus)
  p=$(python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["root_pane"]["pane_id"])' <<<"$r" 2>/dev/null)
  if [ -z "$p" ]; then log "교체 스폰 실패 — herdr tab 을 만들지 못함"; return 3; fi
  t=$(python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["tab"]["tab_id"])' <<<"$r" 2>/dev/null)
  prompt=${SPAWN_PROMPT:-"/samsara:herdr-orch 이전 오케스트레이터가 사라졌다. ${PLAN:+$PLAN 와 }$STATE 를 읽고 $LABEL 배치를 이어서 끝까지 진행하라(merge 를 마치면 릴리즈까지). 사용자에게 묻지 말고 진행한다."}
  timeout 20 herdr pane run "$p" "$SPAWN_CMD" >/dev/null
  timeout 60 herdr pane wait-output "$p" --match "❯" --source visible --timeout 55000 >/dev/null 2>&1
  # herdr 이름은 살아 있는 agent 사이에서 하나다. 깨우기에 답하지 않는 이전 세션이 이름을 쥐고 있으면 새 세션이 받지 못한다.
  # 지금도 idle·done 일 때만 이름을 비운다. 세션은 닫지 않는다.
  if [ -n "${WATCHDOG_STALE_PANE:-}" ]; then
    st=$(timeout 20 herdr agent get "$WATCHDOG_STALE_PANE" 2>/dev/null | python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["agent"]["agent_status"])' 2>/dev/null)
    if [[ "$st" =~ ^(idle|done)$ ]] && timeout 20 herdr agent rename "$WATCHDOG_STALE_PANE" --clear >/dev/null 2>&1; then
      log "응답 없는 이전 $ORCH($WATCHDOG_STALE_PANE)의 이름을 비웠다 — 세션은 그대로 둔다"
    else
      log "이전 $ORCH($WATCHDOG_STALE_PANE) 상태 ${st:-확인 불가} — 이름을 그대로 둔다"
    fi
  fi
  # 기동 중인 세션은 agent_launch_pending 으로 이름을 거부한다(실측). 그동안은 기다린다.
  for _ in $(seq 1 15); do
    out=$(timeout 20 herdr agent rename "$p" "$ORCH" 2>&1) && { named=1; break; }
    grep -q '"agent_launch_pending"' <<<"$out" || break
    sleep 2
  done
  # 이름을 못 붙였으면 배치를 둘이 진행하지 않게 프롬프트를 보내지 않고 만든 tab 을 닫는다.
  if [ -z "$named" ]; then
    if grep -q '"agent_name_taken"' <<<"$out"; then log "교체 취소 — 새 세션($p)에 이름을 붙이지 못했다($ORCH 를 다른 세션이 쓰는 중). 만든 tab 을 닫는다"
    else st=$(grep -o '"code":"[a-z_]*"' <<<"$out" | head -1); log "교체 실패 — 새 세션($p)에 이름을 붙이지 못했다(${st:-응답 없음}). 만든 tab 을 닫는다"; fi
    [ -z "$t" ] || timeout 20 herdr tab close "$t" >/dev/null 2>&1
    return 4
  fi
  timeout 20 herdr agent prompt "$ORCH" "$prompt" >/dev/null 2>&1
  return 0
}

handle_stall() {
  local pending="" reason="" msg pr_count
  if [ -n "$ISSUES_ONLY" ]; then [ -n "$open_issues" ] && pending=1
  else { [ -n "$open_issues$prs$wts" ] || [ -z "$rel" ]; } && pending=1; fi
  [ -n "$pending" ] && [ $((now - last_wake)) -ge "$WAKE_COOLDOWN" ] || return 0

  if [ -z "$orch_status" ] && [ "$herdr_ok" = 1 ]; then reason="오케스트레이터 없음"
  elif [ "$idle_for" -ge "$STALL_SEC" ] &&
       { [ "$was_paused" = 0 ] || [ "$previous_idle" -gt 0 ] || [ "$STALL_SEC" -eq 0 ]; }; then
    reason="진척 없음 $(duration_ko "$idle_for")"
  elif [[ "$orch_status" =~ ^(idle|done)$ ]] && grep -qE ':(blocked|idle|done)$' <<<"$(grep -v "^$ORCH:" <<<"$agents")"; then
    reason="하위 에이전트 확인 필요"
  fi
  [ -n "$reason" ] || return 0
  last_wake=$now

  # herdr 를 못 읽은 회차에는 오케스트레이터 상태를 모르므로 깨우지도 교체하지도 않는다
  if [ "$herdr_ok" != 1 ]; then log "herdr 조회 실패 — 깨우기·교체 보류 (사유: $reason)"; return 0; fi

  pr_count=$(grep -c . <<<"$prs")
  msg="[watchdog] $reason. 미해결: ${open_issues:-없음} / 착수 가능: ${ready:-없음} / 열린 PR: $pr_count / 에이전트: $(tr '\n' ' ' <<<"$agents"). $STATE 를 읽고 GitHub 실제 상태 기준으로 막힌 tab 을 확인해 재시도·교체·재할당하라. 정상 작업 중인 세션은 종료하지 마라."
  if [ "$reason" != "오케스트레이터 없음" ] && [[ "$orch_status" =~ ^(idle|done)$ ]]; then
    if timeout 20 herdr agent prompt "$ORCH" "$msg" >/dev/null 2>&1; then
      log "깨움 $ORCH (사유: $reason)"; failed_wakes=0
    else
      failed_wakes=$((failed_wakes + 1)); log "깨우기 실패 #$failed_wakes $ORCH (사유: $reason)"
    fi
  elif [ "$orch_status" = blocked ]; then
    log "질문 대기 중 — 건드리지 않음 $ORCH (사유: $reason)"
  elif [ "$orch_status" = working ]; then
    log "작업 중 — 방해하지 않음 $ORCH (사유: $reason)"
  else
    failed_wakes=$SPAWN_AFTER
  fi
  if [ "$failed_wakes" -ge "$SPAWN_AFTER" ]; then
    if [ -n "$ISSUES_ONLY" ]; then failed_wakes=0; log "단건 감시 — 교체 오케스트레이터를 띄우지 않음 (사유: $reason)"
    else spawn_replacement "$reason"; fi
  fi
  return 0
}

if [ -n "${WATCHDOG_SPAWN_REASON:-}" ]; then spawn_now; exit $?; fi

# ── 루프 ─────────────────────────────────────────────────────────────
printf '{}\n' > "$FACTS.prs" || exit 1
last_sig="" now=$(date +%s) idle_for=0 stall_paused=0 last_wake=0 failed_wakes=0 done_streak=0 round=0

while :; do
  previous_poll=$now was_paused=$stall_paused previous_idle=$idle_for
  now=$(date +%s); err=(); stall_paused=0; round=$((round + 1))
  check_agents
  check_issues
  check_dependencies
  check_prs
  check_repo
  check_queue

  sig=$(printf '%s|%s|%s|%s|%s|%s|%s|%s' "$agents" "$open_issues" "$prs" "$merged" "$wts" "$main_head" "$rel" "$queue" | md5sum | cut -c1-12)
  # 조회 오류가 하나라도 있으면 서명이 바뀌어도 진척으로 세지 않는다
  if [ ${#err[@]} -eq 0 ] && [ "$sig" != "$last_sig" ]; then
    last_sig=$sig; idle_for=0; failed_wakes=0
  elif [ "$was_paused" = 0 ] && [ "$stall_paused" = 0 ]; then
    idle_for=$((idle_for + now - previous_poll))
  elif [ ${#err[@]} -eq 0 ]; then
    idle_for=$((idle_for + 10#$INTERVAL))
  fi

  write_status
  check_completion
  [ "$stall_paused" = 1 ] || handle_stall

  [ "$ROUNDS" -gt 0 ] && [ "$round" -ge "$ROUNDS" ] && exit 0
  sleep "$INTERVAL"
done
