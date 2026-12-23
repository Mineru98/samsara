#!/usr/bin/env bash
# Answer "종료" on the final issue-end/issue-start "다음 행동" question and clear the agent's tab.
# usage: end-tab.sh [--close] <agent-name>
# Moves the cursor down until the cursor line contains 종료 (its number differs per screen), then clears the tab.
#   --close: answer nothing and only clear the tab (failed start that has to be opened again).
# Clearing: closing a workspace's last tab closes the workspace, so the only tab of a linked-worktree workspace
# is kept — ctrl+c ends the agent and the shell stays for the next start-tab.sh (#613). Any other tab is closed.
# prints: closed <tab_id> (<agent>)  or  kept <tab_id> (<agent>): ...
#   exit 1  answer not found, workspace lookup failed (nothing closed), or the agent did not end
set -uo pipefail
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: end-tab.sh [--close] <agent-name>" "  마지막 '다음 행동' 질문에 종료를 고르고 그 agent 의 tab 을 정리한다(--close 는 질문에 답하지 않는다)." "  워크트리 workspace 의 마지막 tab 은 닫지 않고 agent 만 종료한다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
case $1 in -h|--help) usage;; esac
CLOSE=
if [ "$1" = --close ]; then CLOSE=1; shift; fi
[ $# -eq 1 ] || usage "agent 이름 하나만 받는다. 받은 인자 $#개: $(shown "$*")"
case $1 in -*) usage "알 수 없는 옵션: $(shown "$1")";; esac
[ -n "$1" ] || usage "agent 이름에 값이 필요하다"
A=$1 AS=$(shown "$1")
j() { python3 -c 'import sys,json
try: print(json.load(sys.stdin)["result"]["agent"][sys.argv[1]])
except Exception: sys.exit(1)' "$1"; }
fail() { echo "✗ $*" >&2; exit 1; }
pause() { herdr pane wait-output "$P" --regex zzz_never --timeout "$1" >/dev/null 2>&1; }
G=$(herdr agent get "$A" 2>/dev/null) || fail "herdr 에서 agent 를 찾지 못했다: $AS"
P=$(printf '%s' "$G" | j pane_id) && T=$(printf '%s' "$G" | j tab_id) || fail "herdr agent get 응답에서 pane·tab 을 읽지 못했다: $AS"
if [ -z "$CLOSE" ]; then
  c=""
  ERR=$(mktemp)
  trap 'rm -f "$ERR"' EXIT
  for _ in 1 2 3 4 5 6; do
    R=$(herdr agent read "$A" --source visible 2>"$ERR") || fail "herdr agent read 가 실패했다: $AS ($(shown "$(tr '\n' ' ' <"$ERR" | sed 's/ *$//; s/^$/원인 출력 없음/')"))"
    c=$(printf '%s\n' "$R" | grep "❯" | tail -1)
    case "$c" in *종료*) break;; esac
    herdr agent send-keys "$A" down >/dev/null
    pause 400
  done
  case "$c" in *종료*) ;; *) echo "SKIP: 종료 선택지를 찾지 못함 ($c)"; exit 1;; esac
  herdr agent send-keys "$A" enter >/dev/null
  herdr pane wait-output "$P" --match "User answered" --source visible --timeout 8000 >/dev/null 2>&1
  herdr agent wait "$A" --until working --timeout 10000 >/dev/null 2>&1
  herdr agent wait "$A" --until idle --until done --timeout 180000 >/dev/null 2>&1
fi

W=$(printf '%s' "$G" | j workspace_id) || W=
how=$(herdr workspace get "$W" 2>/dev/null | python3 -c 'import sys,json
try:
  w = json.load(sys.stdin)["result"]["workspace"]
  print("keep" if (w.get("worktree") or {}).get("is_linked_worktree") and w["tab_count"] == 1 else "close")
except Exception: sys.exit(1)') || fail "workspace 를 조회하지 못해 tab 을 닫지 않았다: $AS (tab $T)"
if [ "$how" = close ]; then
  herdr tab close "$T" >/dev/null && echo "closed $T ($AS)"
  exit
fi

# keep the tab: ctrl+c ends cc and cx. A working agent is not interrupted; blocked or unknown is accepted only with --close.
st=$(herdr agent get "$A" 2>/dev/null | j agent_status) || st=unknown
case "$st:$CLOSE" in idle:*|done:*|blocked:1|unknown:1) ;; *) fail "agent 가 $st 상태라 종료하지 않았다: $AS (tab $T). 작업이 끝난 뒤 end-tab.sh --close 로 다시 실행한다";; esac
STATE="$(dirname "$0")/pane-state.py"
ended() {
  herdr pane get "$P" 2>/dev/null | python3 -I "$STATE" free &&
    herdr pane process-info --pane "$P" 2>/dev/null | python3 -I "$STATE" idle >/dev/null
}
# cc takes up to three presses (clear the input, warn, exit); cx exits on the first
for _ in 1 2 3 4; do
  herdr agent send-keys "$A" ctrl+c >/dev/null 2>&1 || break
  pause 500
  ended && break
done
for _ in $(seq 1 10); do
  ended && { echo "kept $T ($AS): agent 를 종료하고 tab 을 남겼다"; exit 0; }
  pause 500
done
fail "agent 종료를 확인하지 못했다: $AS (tab $T). herdr pane read $P --source visible 로 화면을 확인하고 end-tab.sh --close 로 다시 실행한다"
