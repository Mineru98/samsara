#!/usr/bin/env bash
# herdr-orch 버전 배치 watchdog — 오케스트레이터와 독립된 herdr tab 에서 돈다.
# 점검 간격마다 herdr 에이전트, 배치 이슈, 선행 이슈 게이트, PR·체크·merge 상태,
# 워크트리·origin/<base>·릴리즈를 GitHub 실제 상태로 확인한다. 조회 실패는 진척·완료로 세지 않는다.
# 할 일이 남았는데 진척이 없으면 오케스트레이터를 깨우거나 교체 세션을 띄운다.
set -uo pipefail

usage() {
  cat >&2 <<'EOF'
사용법: watchdog.sh --repo <저장소 경로> --version <X.Y.Z> --orch <오케스트레이터 에이전트 이름> [옵션]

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
EOF
  exit 2
}

# ── 인자 ─────────────────────────────────────────────────────────────
REPO="" VERSION="" ORCH="" WORKSPACE="${HERDR_WORKSPACE_ID:-}" ISSUES_RAW=""
INTERVAL=30 STALL_SEC=300 WAKE_COOLDOWN=300 SPAWN_AFTER=3 T=25 ROUNDS=0
BASE=main STATE_DIR="" PLAN="" SPAWN_PROMPT="" SPAWN_CMD="cc --mode=dev --model=opus"

while [ $# -gt 0 ]; do
  case "$1" in
    --repo|--version|--orch|--workspace|--issues|--interval|--stall|--wake-cooldown|--spawn-after|--timeout|--base|--state-dir|--plan|--spawn-prompt|--spawn-cmd|--rounds)
      [ $# -ge 2 ] || usage
      case "$1" in
        --repo) REPO=$2;; --version) VERSION=$2;; --orch) ORCH=$2;; --workspace) WORKSPACE=$2;;
        --issues) ISSUES_RAW=$2;; --interval) INTERVAL=$2;; --stall) STALL_SEC=$2;;
        --wake-cooldown) WAKE_COOLDOWN=$2;; --spawn-after) SPAWN_AFTER=$2;; --timeout) T=$2;;
        --base) BASE=$2;; --state-dir) STATE_DIR=$2;; --plan) PLAN=$2;;
        --spawn-prompt) SPAWN_PROMPT=$2;; --spawn-cmd) SPAWN_CMD=$2;; --rounds) ROUNDS=$2;;
      esac
      shift 2;;
    -h|--help) usage;;
    *) echo "알 수 없는 인자: $1" >&2; usage;;
  esac
done

missing=()
[ -n "$REPO" ] || missing+=(--repo)
[ -n "$VERSION" ] || missing+=(--version)
[ -n "$ORCH" ] || missing+=(--orch)
[ -n "$WORKSPACE" ] || missing+=("--workspace(또는 HERDR_WORKSPACE_ID)")
if [ ${#missing[@]} -gt 0 ]; then echo "필수 인자가 빠졌습니다: ${missing[*]}" >&2; usage; fi
for v in "$INTERVAL" "$STALL_SEC" "$WAKE_COOLDOWN" "$SPAWN_AFTER" "$T" "$ROUNDS"; do
  [[ "$v" =~ ^[0-9]+$ ]] || { echo "숫자가 아닌 값: $v" >&2; usage; }
done
for v in "$INTERVAL" "$SPAWN_AFTER" "$T"; do
  [ "$v" -ge 1 ] || { echo "--interval·--spawn-after·--timeout 은 1 이상이어야 합니다: $v" >&2; usage; }
done
INITIAL=()
for n in ${ISSUES_RAW//,/ }; do
  n=${n#\#}
  [[ "$n" =~ ^[0-9]+$ ]] || { echo "이슈 번호가 아닌 값: $n" >&2; usage; }
  INITIAL+=("$n")
done
cd "$REPO" 2>/dev/null || { echo "저장소 경로로 이동할 수 없습니다: $REPO" >&2; exit 2; }
REPO_DIR=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "git 저장소가 아닙니다: $REPO" >&2; exit 2; }
cd "$REPO_DIR" || exit 2

LABEL="version:$VERSION"
D=${STATE_DIR:-$REPO_DIR/.issue/watchdog}
mkdir -p "$D" || exit 1
LOG=$D/watchdog.log
STATE=$D/status.txt
TRACK=$D/issues.txt

log() { printf '%s %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG"; }
q() { timeout "$T" "$@" 2>/dev/null; }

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
check_agents() {
  herdr_ok=1
  agents=$(q herdr agent list | WS="$WORKSPACE" python3 -c '
import os, sys, json
try: d = json.load(sys.stdin)
except Exception: sys.exit(1)
for a in d["result"]["agents"]:
  if a.get("workspace_id") == os.environ["WS"]: print((a.get("name") or a["pane_id"]) + ":" + a["agent_status"])
') || { herdr_ok=0; err+=("herdr 에이전트 목록"); }
  orch_status=$(awk -v o="$ORCH" '{n=$0; sub(/:[^:]*$/, "", n); if (n == o) { sub(/.*:/, ""); print; exit }}' <<<"$agents")
}

# ── 2) 배치 이슈 — 버전 라벨 + 추적 목록(--issues · issues.txt, 라벨이 바뀌어도 빠지지 않게) ─────
check_issues() {
  local lab n s tracked
  lab=$(q gh issue list --label "$LABEL" --state all --limit 200 --json number,state --jq '.[]|"\(.number):\(.state)"') \
    || err+=("$LABEL 이슈 목록")
  tracked=$( { printf '%s\n' "${INITIAL[@]}"; [ -f "$TRACK" ] && tr -s ', #\t' '\n' <"$TRACK"; } | grep -E '^[0-9]+$' | sort -un)
  init_states=()
  for n in $tracked; do
    s=$(timeout "$T" gh issue view "$n" --json state --jq .state 2>"$D/gh.err") \
      || if grep -q 'Could not resolve to an issue' "$D/gh.err"; then s=MISSING; else err+=("이슈 #$n 상태"); s=ERR; fi
    init_states+=("$n:$s")
  done
  open_issues=$( { printf '%s\n' "${init_states[@]}"; echo "$lab"; } | grep -E ':(OPEN|ERR)$' | cut -d: -f1 | sort -un | tr '\n' ' ')
  open_issues=${open_issues% }
}

# ── 3) 선행 이슈 게이트 — 본문 `## 선행 이슈` 의 참조가 아직 열려 있으면 대기 ──
check_dependencies() {
  local n body deps p ps b
  ready="" blocked=""
  for n in $open_issues; do
    body=$(q gh issue view "$n" --json body --jq .body) || { err+=("이슈 #$n 본문"); body=""; }
    deps=$(awk '/^## 선행 이슈/{f=1;next} /^## /{f=0} f' <<<"$body" | grep -o '#[0-9]\+' | tr -d '#')
    b=""
    for p in $deps; do
      ps=$(q gh issue view "$p" --json state --jq .state) || ps=ERR
      [ "$ps" = CLOSED ] || b+="#$p "
    done
    if [ -n "$b" ]; then blocked+="#$n ← ${b% }"$'\n'; else ready+="#$n "; fi
  done
  ready=${ready% }; blocked=${blocked%$'\n'}
}

# ── 4) 열린 PR · 체크 · merge 상태, 최근 merge, 기준 브랜치 CI ─────────
check_prs() {
  prs=$(q gh pr list --state open --limit 100 \
    --json number,headRefName,headRefOid,isDraft,mergeable,mergeStateStatus,statusCheckRollup \
    --jq '.[]|[.number, .headRefName, .headRefOid[0:7], .isDraft, .mergeable, .mergeStateStatus, ([.statusCheckRollup[]?|(.conclusion // .status // .state)]|group_by(.)|map("\(.[0]):\(length)")|join(","))]|@tsv') \
    || err+=("열린 PR")
  merged=$(q gh pr list --state merged --limit 15 --json number,mergedAt \
    --jq '.[]|"#\(.number) (\(.mergedAt[0:16]|sub("T";" ")))"' | tr '\n' ' ') || err+=("최근 merge")
  merged=${merged% }
  ci=$(q gh run list --branch "$BASE" --limit 3 --json status,conclusion,headSha \
    --jq '.[]|"\(.headSha[0:7]) \(.status) \(.conclusion)"') || ci=""
}

# ── 5) 워크트리 · origin/<base> HEAD · 릴리즈 ─────────────────────────
check_repo() {
  wts=$(git worktree list --porcelain | awk '/^worktree /{w=substr($0,10)} /^HEAD /{h=substr($2,1,7)} /^branch /{print w"@"h" "$2}' \
    | grep -vF "$REPO_DIR@")
  timeout "$T" git fetch -q origin "$BASE" 2>/dev/null || err+=("origin/$BASE 가져오기")
  main_head=$(git rev-parse --short "origin/$BASE" 2>/dev/null)
  rel=$(q gh release view "v$VERSION" --json tagName,url --jq '"\(.tagName) \(.url)"') || rel=""
}

# ── status.txt — 사람이 읽는 한국어 블록 ──────────────────────────────
indent() { local l; while IFS= read -r l; do printf '%s%s\n' "$1" "$l"; done <<<"$2"; }

write_status() {
  local line name st num head oid draft mg ms checks init_line="" item sha s c ci_line=""
  for item in "${init_states[@]}"; do init_line+="${init_line:+ · }#${item%%:*} $(issue_state_ko "${item##*:}")"; done
  while read -r sha s c; do [ -n "$sha" ] && ci_line+="${ci_line:+ · }$sha $(ci_ko "$s" "$c")"; done <<<"$ci"
  {
    echo "=== $(date '+%F %T') · $LABEL 배치 감시"
    echo "진척 없음 $(duration_ko "$idle_for") · 상태 서명 $sig"
    if [ ${#err[@]} -eq 0 ]; then echo "조회 오류: 없음"; else
      echo "조회 오류: $(printf '%s, ' "${err[@]}" | sed 's/, $//') — 이번 회차는 진척·완료로 세지 않음"; fi
    echo
    echo "[오케스트레이터]"
    if [ -n "$orch_status" ]; then echo "  $ORCH — $(agent_status_ko "$orch_status")"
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
    echo "[미해결 이슈] $LABEL + 추적 이슈"
    if [ -n "$open_issues" ]; then echo "  #${open_issues// / #}"; else echo "  없음"; fi
    echo
    echo "[착수 가능 / 선행 대기]"
    echo "  착수 가능: ${ready:-없음}"
    if [ -n "$blocked" ]; then echo "  선행 대기:"; indent "    " "$blocked"; else echo "  선행 대기: 없음"; fi
    echo
    echo "[열린 PR]"
    if [ -n "$prs" ]; then
      while IFS=$'\t' read -r num head oid draft mg ms checks; do
        echo "  PR #$num $head ($oid)$([ "$draft" = true ] && echo " · 초안")"
        echo "    merge: $(merge_ko "$mg" "$ms") ($mg/$ms)"
        echo "    체크: $(checks_ko "$checks")"
      done <<<"$prs"
    else echo "  없음"; fi
    echo
    echo "[최근 merge]"
    echo "  ${merged:-없음}"
    echo
    echo "[기준 브랜치]"
    echo "  origin/$BASE ${main_head:-알 수 없음} · CI: ${ci_line:-실행 기록 없음}"
    echo
    echo "[워크트리]"
    if [ -n "$wts" ]; then indent "  " "$wts"; else echo "  없음"; fi
    echo
    echo "[릴리즈]"
    echo "  v$VERSION — ${rel:-아직 없음}"
  } > "$STATE.tmp" && mv "$STATE.tmp" "$STATE"
  cat "$STATE"
}

# ── 6) 완료 — 오류 없는 조회로 2회 연속 확인될 때만 ───────────────────
check_completion() {
  if [ ${#err[@]} -eq 0 ] && [ -z "$open_issues" ] && [ -z "$prs" ] && [ -z "$wts" ] && [ -n "$rel" ]; then
    done_streak=$((done_streak + 1))
    if [ "$done_streak" -ge 2 ]; then
      log "완료 검증: 오류 없는 조회 2회 연속 — $LABEL 이슈 전부 닫힘, 열린 PR 0, 워크트리 0, 릴리즈 $rel"
      echo "DONE $(date '+%F %T') $rel" > "$D/DONE"
      herdr agent prompt "$ORCH" "[watchdog] 완료 검증: $LABEL 이슈 전부 닫힘, 열린 PR 0, 워크트리 0, 릴리즈 $rel. 최종 보고 후 종료해도 됩니다." >/dev/null 2>&1 || true
      exit 0
    fi
  else
    done_streak=0
  fi
}

# ── 7) 정체 처리 — 깨우기 / 교체 오케스트레이터 스폰 ─────────────────
spawn_replacement() {
  local reason=$1 r p prompt
  # 성공·실패와 관계없이 연속 실패 횟수를 비운다. 남겨 두면 다음 회차에 working·blocked 여도 다시 스폰한다
  failed_wakes=0
  log "교체 오케스트레이터 스폰 (사유: $reason)"
  r=$(timeout 20 herdr tab create --workspace "$WORKSPACE" --cwd "$REPO_DIR" --label "오케스트레이터 $VERSION (교체)" --no-focus)
  p=$(python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["root_pane"]["pane_id"])' <<<"$r" 2>/dev/null)
  if [ -z "$p" ]; then log "교체 스폰 실패 — herdr tab 을 만들지 못함"; return; fi
  prompt=${SPAWN_PROMPT:-"/samsara:herdr-orch 이전 오케스트레이터가 사라졌다. ${PLAN:+$PLAN 와 }$STATE 를 읽고 $LABEL 배치를 이어서 끝까지 진행하라(merge 를 마치면 릴리즈까지). 사용자에게 묻지 말고 진행한다."}
  herdr pane run "$p" "$SPAWN_CMD" >/dev/null
  timeout 60 herdr pane wait-output "$p" --match "❯" --source visible --timeout 55000 >/dev/null 2>&1
  herdr agent rename "$p" "$ORCH" >/dev/null 2>&1
  timeout 20 herdr agent prompt "$ORCH" "$prompt" >/dev/null 2>&1
}

handle_stall() {
  local pending="" reason="" msg pr_count
  { [ -n "$open_issues$prs$wts" ] || [ -z "$rel" ]; } && pending=1
  [ -n "$pending" ] && [ $((now - last_wake)) -ge "$WAKE_COOLDOWN" ] || return 0

  if [ -z "$orch_status" ] && [ "$herdr_ok" = 1 ]; then reason="오케스트레이터 없음"
  elif [ "$idle_for" -ge "$STALL_SEC" ]; then reason="진척 없음 $(duration_ko "$idle_for")"
  elif [[ "$orch_status" =~ ^(idle|done)$ ]] && grep -qE ':(blocked|idle|done)$' <<<"$(grep -v "^$ORCH:" <<<"$agents")"; then
    reason="하위 에이전트 확인 필요"
  fi
  [ -n "$reason" ] || return 0
  last_wake=$now

  # herdr 를 못 읽은 회차에는 오케스트레이터 상태를 모르므로 깨우지도 교체하지도 않는다
  if [ "$herdr_ok" != 1 ]; then log "herdr 조회 실패 — 깨우기·교체 보류 (사유: $reason)"; return 0; fi

  pr_count=$(grep -c . <<<"$prs")
  msg="[watchdog] $reason. 미해결: ${open_issues:-없음} / 착수 가능: ${ready:-없음} / 열린 PR: $pr_count / 에이전트: $(tr '\n' ' ' <<<"$agents"). $STATE 를 읽고 GitHub 실제 상태 기준으로 막힌 tab 을 확인해 재시도·교체·재할당하세요. 정상 작업 중인 세션은 종료하지 마세요."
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
  [ "$failed_wakes" -ge "$SPAWN_AFTER" ] && spawn_replacement "$reason"
  return 0
}

# ── 루프 ─────────────────────────────────────────────────────────────
last_sig="" last_change=$(date +%s) last_wake=0 failed_wakes=0 done_streak=0 round=0

while :; do
  now=$(date +%s); err=(); round=$((round + 1))
  check_agents
  check_issues
  check_dependencies
  check_prs
  check_repo

  sig=$(printf '%s|%s|%s|%s|%s|%s|%s' "$agents" "$open_issues" "$prs" "$merged" "$wts" "$main_head" "$rel" | md5sum | cut -c1-12)
  # 조회 오류가 하나라도 있으면 서명이 바뀌어도 진척으로 세지 않는다
  if [ ${#err[@]} -eq 0 ] && [ "$sig" != "$last_sig" ]; then last_sig=$sig; last_change=$now; failed_wakes=0; fi
  idle_for=$((now - last_change))

  write_status
  check_completion
  handle_stall

  [ "$ROUNDS" -gt 0 ] && [ "$round" -ge "$ROUNDS" ] && exit 0
  sleep "$INTERVAL"
done
