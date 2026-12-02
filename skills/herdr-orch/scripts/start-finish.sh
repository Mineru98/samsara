#!/usr/bin/env bash
# Answer issue-start's final multi-question screen: 메인 최신화 → "잠시 치워두고 받아오기", 다음 행동 → "검토 승인하고 PR 만들기",
# or "바로 issue-end" when the tab words it "검토 후 issue-end / 바로 issue-end" ("검토 후" is never picked), then Submit. Each answer is sent only when the cursor line shows the expected option; otherwise stops.
# Refuses when another session's issue-sync stash is in the main checkout (old skills pop the top stash).
# usage: start-finish.sh <agent-name> <main-checkout>
set -uo pipefail
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: start-finish.sh <agent-name> <main-checkout>" "  issue-start 의 마지막 질문 화면에 답하고 Submit 한다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
case $1 in -h|--help) usage;; esac
[ $# -eq 2 ] || usage "인자 2개(<agent-name> <main-checkout>)가 필요한데 $#개를 받았다: $(shown "$*")"
case $1 in -*) usage "agent 이름은 - 로 시작할 수 없다: $(shown "$1")";; esac
[ -n "$1" ] || usage "agent 이름에 값이 필요하다"
[ -d "$2" ] || usage "메인 체크아웃 폴더가 없다: $(shown "$2")"
A=$1; M=$2
P=$(herdr agent get "$A" 2>/dev/null | python3 -c 'import sys,json
try: print(json.load(sys.stdin)["result"]["agent"]["pane_id"])
except Exception: sys.exit(1)') || { echo "✗ herdr 에서 agent 를 찾지 못했다: $(shown "$A")" >&2; exit 1; }
[ "$(git -C "$M" stash list | grep -c issue-sync)" = 0 ] || { echo "WAIT: 메인 폴더에 다른 세션의 issue-sync stash 가 있음"; exit 2; }
for _ in 1 2 3 4 5 6 7 8; do
  scr=$(herdr agent read "$A" --source visible); c=$(echo "$scr" | grep "❯" | tail -1)
  case "$c" in
    *"잠시 치워두고"*|*"stash 후 받아오고"*|*"검토 승인하고 PR"*|*"바로 issue-end"*) herdr agent send-keys "$A" enter >/dev/null ;;
    *"1. Submit answers"*) echo "$scr" | grep "→"; herdr agent send-keys "$A" enter >/dev/null
        herdr pane wait-output "$P" --match "User answered" --source visible --timeout 8000 >/dev/null 2>&1 && echo "submitted"; exit 0 ;;
    *) # 원하는 선택지가 커서 아래에 있으면 내려가서 찾는다(번호는 화면마다 다르다)
       if echo "$scr" | grep -qE "잠시 치워두고|stash 후 받아오고|검토 승인하고 PR|바로 issue-end"; then herdr agent send-keys "$A" down >/dev/null
       else echo "STOP: 예상 밖 선택지 ($c)"; exit 1; fi ;;
  esac
  herdr pane wait-output "$P" --regex zzz_never --timeout 1200 >/dev/null 2>&1
done
echo "STOP: Submit 화면에 도달하지 못함"; exit 1
