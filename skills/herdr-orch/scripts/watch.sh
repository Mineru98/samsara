#!/usr/bin/env bash
# Poll herdr agents every INTERVAL seconds; exit when any becomes blocked/idle/done or disappears.
# usage: watch.sh [--interval 15] <agent-name>...
set -u
INTERVAL=15
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: watch.sh [--interval 15] <agent-name>..." "  agent 가 blocked·idle·done 이 되거나 사라질 때까지 INTERVAL 초마다 확인한다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
case "$1" in -h|--help) usage;; --interval) [ -n "${2:-}" ] || usage "--interval 에 값이 필요하다"; INTERVAL=$2; shift 2;; esac
[[ $INTERVAL =~ ^[0-9]{1,6}$ ]] && [ $((10#$INTERVAL)) -ge 1 ] || usage "--interval 은 1 이상의 정수(초)다: $(shown "$INTERVAL")"
[ $# -ge 1 ] || usage "agent 이름이 하나 이상 필요하다"
for a in "$@"; do case "$a" in -*) usage "알 수 없는 옵션: $(shown "$a")";; '') usage "agent 이름에 값이 필요하다";; esac; done
NAMES=(); for a in "$@"; do NAMES+=("$(shown "$a")"); done
while :; do
  i=0
  for a in "$@"; do
    s=${NAMES[i]}; i=$((i + 1))
    out=$(herdr agent get "$a" 2>&1)
    st=$(printf '%s' "$out" | python3 -c 'import sys,json
try: print(json.load(sys.stdin)["result"]["agent"]["agent_status"])
except Exception: print("gone")')
    printf '%s %s %s\n' "$(date +%H:%M:%S)" "$s" "$st"
    # A Claude session waiting on its own background shells reads as done/idle; not a stop point.
    if [ "$st" = done ] || [ "$st" = idle ]; then
      if herdr agent read "$a" --source visible 2>/dev/null | tail -4 | grep -qE "shells? still running|[0-9]+ shells?( |·|$)"; then
        printf '%s %s %s\n' "$(date +%H:%M:%S)" "$s" "waiting-on-background"; continue
      fi
    fi
    case "$st" in blocked|idle|done|gone) echo "EVENT $s $st"; exit 0;; esac
  done
  sleep "$INTERVAL"
done
