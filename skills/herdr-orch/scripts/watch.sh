#!/usr/bin/env bash
# Poll herdr agents every INTERVAL seconds; exit when any becomes blocked/idle/done or disappears.
# usage: watch.sh [--interval 15] <agent-name>...
set -u
INTERVAL=15
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: watch.sh [--interval 15] <agent-name>..." "  agent 가 blocked·idle·done 이 되거나 사라질 때까지 INTERVAL 초마다 확인한다." >&2; exit 2; }
case "${1:-}" in --interval) [ $# -ge 2 ] || usage; INTERVAL=$2; shift 2;; esac
[[ $INTERVAL =~ ^[0-9]{1,6}$ ]] && [ $((10#$INTERVAL)) -ge 1 ] || usage "--interval 은 1 이상의 정수(초)다: $INTERVAL"
[ $# -ge 1 ] || usage
for a in "$@"; do case "$a" in -*) usage;; esac; done
while :; do
  for a in "$@"; do
    out=$(herdr agent get "$a" 2>&1)
    st=$(printf '%s' "$out" | python3 -c 'import sys,json
try: print(json.load(sys.stdin)["result"]["agent"]["agent_status"])
except Exception: print("gone")')
    printf '%s %s %s\n' "$(date +%H:%M:%S)" "$a" "$st"
    # A Claude session waiting on its own background shells reads as done/idle; not a stop point.
    if [ "$st" = done ] || [ "$st" = idle ]; then
      if herdr agent read "$a" --source visible 2>/dev/null | tail -4 | grep -qE "shells? still running|[0-9]+ shells?( |·|$)"; then
        printf '%s %s %s\n' "$(date +%H:%M:%S)" "$a" "waiting-on-background"; continue
      fi
    fi
    case "$st" in blocked|idle|done|gone) echo "EVENT $a $st"; exit 0;; esac
  done
  sleep "$INTERVAL"
done
