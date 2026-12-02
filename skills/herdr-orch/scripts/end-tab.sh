#!/usr/bin/env bash
# Answer "종료" on the final issue-end/issue-start "다음 행동" question and close the agent's tab.
# usage: end-tab.sh <agent-name>
# Moves the cursor down until the cursor line contains 종료 (its number differs per screen), then closes the tab.
set -uo pipefail
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: end-tab.sh <agent-name>" "  마지막 '다음 행동' 질문에 종료를 고르고 그 agent 의 tab 을 닫는다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
case $1 in -h|--help) usage;; esac
[ $# -eq 1 ] || usage "agent 이름 하나만 받는다. 받은 인자 $#개: $(shown "$*")"
case $1 in -*) usage "알 수 없는 옵션: $(shown "$1")";; esac
[ -n "$1" ] || usage "agent 이름에 값이 필요하다"
A=$1 AS=$(shown "$1")
j() { python3 -c 'import sys,json
try: print(json.load(sys.stdin)["result"]["agent"][sys.argv[1]])
except Exception: sys.exit(1)' "$1"; }
fail() { echo "✗ $*" >&2; exit 1; }
G=$(herdr agent get "$A" 2>/dev/null) || fail "herdr 에서 agent 를 찾지 못했다: $AS"
P=$(printf '%s' "$G" | j pane_id) && T=$(printf '%s' "$G" | j tab_id) || fail "herdr agent get 응답에서 pane·tab 을 읽지 못했다: $AS"
c=""
ERR=$(mktemp)
trap 'rm -f "$ERR"' EXIT
for _ in 1 2 3 4 5 6; do
  R=$(herdr agent read "$A" --source visible 2>"$ERR") || fail "herdr agent read 가 실패했다: $AS ($(shown "$(tr '\n' ' ' <"$ERR" | sed 's/ *$//; s/^$/원인 출력 없음/')"))"
  c=$(printf '%s\n' "$R" | grep "❯" | tail -1)
  case "$c" in *종료*) break;; esac
  herdr agent send-keys "$A" down >/dev/null
  herdr pane wait-output "$P" --regex zzz_never --timeout 400 >/dev/null 2>&1
done
case "$c" in *종료*) ;; *) echo "SKIP: 종료 선택지를 찾지 못함 ($c)"; exit 1;; esac
herdr agent send-keys "$A" enter >/dev/null
herdr pane wait-output "$P" --match "User answered" --source visible --timeout 8000 >/dev/null 2>&1
herdr agent wait "$A" --until working --timeout 10000 >/dev/null 2>&1
herdr agent wait "$A" --until idle --until done --timeout 180000 >/dev/null 2>&1
herdr tab close "$T" >/dev/null && echo "closed $T ($AS)"
