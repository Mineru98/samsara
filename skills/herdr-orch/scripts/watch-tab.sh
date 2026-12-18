#!/usr/bin/env bash
# Open the /issue-watch watchdog tab for a version batch, once per workspace.
# usage: watch-tab.sh <version X.Y.Z> <orch agent name> [issues 850,852]
#        watch-tab.sh --issues-only <orch agent name> <issues 850,852>
#   --issues-only opens one "watchdog issues" tab per workspace for single-issue starts (issue-create, #591):
#   watchdog.sh --issues-only with state dir .issue/watchdog-issues. The calling pane is named <orch> only when
#   the tab is created; on EXISTS the running watchdog keeps its orchestrator and reads the new number from issues.txt.
# prints: EXISTS <tab_id>              a "watchdog <version>" tab is already open; nothing created
#         STARTED <tab_id> <pane_id>   new tab running watchdog.sh
# Names the calling pane <orch> so the watchdog and a replacement orchestrator share one agent name.
# The tab runs "watchdog.sh ...; exit", so the tab disappears when the watchdog ends (DONE or error).
set -euo pipefail
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: watch-tab.sh <version X.Y.Z> <orch agent name> [issues 850,852]" "  버전 배치의 /issue-watch watchdog tab 을 workspace 당 하나 연다." "      watch-tab.sh --issues-only <orch agent name> <issues 850,852>" "  단건 착수용 watchdog tab(추적 이슈만, 릴리즈·교체 없음)을 workspace 당 하나 연다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
ONLY=""
if [ "$1" = --issues-only ]; then
  ONLY=1; shift
  [ $# -eq 2 ] || usage "--issues-only 에는 오케스트레이터 agent 이름과 이슈 목록이 필요하다. 받은 인자 $#개: $(shown "$*")"
  set -- 0.0.0 "$@"
fi
case $1 in -h|--help) usage;; -*) usage "알 수 없는 옵션: $(shown "$1")";; esac
[ $# -ge 2 ] || usage "오케스트레이터 agent 이름이 필요하다. 받은 인자: $(shown "$1")"
[ $# -le 3 ] || usage "인자는 3개까지다. 받은 인자 $#개: $(shown "$*")"
VER=$1 ORCH=$2 ISSUES=${3-}
[[ $VER =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage "버전은 X.Y.Z 형식이다: $(shown "$VER")"
case $ORCH in ''|-*) usage "오케스트레이터 agent 이름은 비었거나 - 로 시작할 수 없다: $(shown "$ORCH")";; esac
# 항목 규칙은 watchdog.sh 의 --issues 검사와 같고, 번호가 하나도 없는 목록(빈 값·",")도 거부한다. 여기서 거르지 않으면 tab 을 연 뒤 watchdog 이 거부해 tab 이 바로 닫힌다.
if [ $# -eq 3 ]; then
  n_ok=0
  for n in ${ISSUES//,/ }; do
    n=${n#\#}
    [[ $n =~ ^[0-9]{1,9}$ ]] && [ "$n" -ge 1 ] || { n_ok=0; break; }
    n_ok=1
  done
  [ "$n_ok" = 1 ] || usage "이슈 목록은 쉼표로 나눈 1 이상의 이슈 번호다(예: 850,852): $([ -n "$ISSUES" ] && shown "$ISSUES" || printf "''")"
fi
WS=${HERDR_WORKSPACE_ID:?herdr 밖에서는 실행할 수 없다}
LABEL="watchdog $VER"
[ -z "$ONLY" ] || LABEL="watchdog issues"
j() { python3 -c "import sys,json
try: d=json.load(sys.stdin);print($1)
except Exception: sys.exit(1)"; }
fail() { echo "✗ $*" >&2; exit 1; }
rename() { [ -z "${HERDR_PANE_ID:-}" ] || herdr agent rename "$HERDR_PANE_ID" "$ORCH" >/dev/null 2>&1 || true; }
[ -n "$ONLY" ] || rename
T=$(herdr tab list --workspace "$WS" | L="$LABEL" j 'next((t["tab_id"] for t in d["result"]["tabs"] if t.get("label")==__import__("os").environ["L"]),"")') || fail "herdr tab 목록을 읽지 못했다: $WS"
if [ -n "$T" ]; then echo "EXISTS $T"; exit 0; fi
[ -z "$ONLY" ] || rename
WD=$(cd "$(dirname "$0")/../../issue-watch/scripts" && pwd)/watchdog.sh
if [ -n "$ONLY" ]; then
  CMD="bash $(printf %q "$WD") --issues-only --repo $(printf %q "$PWD") --orch $(printf %q "$ORCH") --workspace $(printf %q "$WS") --state-dir $(printf %q "$PWD/.issue/watchdog-issues")"
else
  CMD="bash $(printf %q "$WD") --repo $(printf %q "$PWD") --version $(printf %q "$VER") --orch $(printf %q "$ORCH") --workspace $(printf %q "$WS")"
fi
[ -n "$ISSUES" ] && CMD+=" --issues $(printf %q "$ISSUES")"
R=$(herdr tab create --workspace "$WS" --cwd "$PWD" --label "$LABEL" --no-focus) || fail "herdr tab 을 만들지 못했다: $LABEL"
T=$(echo "$R" | j 'd["result"]["tab"]["tab_id"]') || fail "herdr tab create 응답에서 tab 을 읽지 못했다: $LABEL"
# a labelled tab without a running watchdog would make every later call report EXISTS
trap 'herdr tab close "$T" >/dev/null 2>&1' ERR
P=$(echo "$R" | j 'd["result"]["root_pane"]["pane_id"]') || { herdr tab close "$T" >/dev/null 2>&1; fail "herdr tab create 응답에서 pane 을 읽지 못했다: $LABEL"; }
herdr pane rename "$P" "$LABEL" >/dev/null
herdr pane run "$P" "$CMD; exit" >/dev/null
echo "STARTED $T $P"
