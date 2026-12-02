#!/bin/sh
# 사용: repro.sh  (저장소 루트에서)
for cmd in "skills/issue-start/scripts/issue-start.mjs phase" "skills/issue-start/scripts/issue-start.mjs agent-launch" "skills/issue-end/scripts/issue-end.mjs phase" "skills/issue-merge/scripts/issue-merge.mjs phase"; do
  for flag in --help -h; do
    out=$(node $cmd $flag 2>/tmp/repro-err); code=$?
    printf '$ node %s %s\nexit=%s\nstdout: %s\nstderr: %s\n\n' "$cmd" "$flag" "$code" "$(printf '%s' "$out" | head -1)" "$(head -1 /tmp/repro-err)"
  done
done
