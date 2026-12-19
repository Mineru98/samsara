#!/bin/sh
# usage: repro.sh <repo-dir> <runs>
# 같은 PreToolUse 입력(git status)을 세 가지 전달 방식으로 hook 에 넣어 판정을 센다.
repo=$1; runs=${2:-20}
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
in=$(printf '{"tool_name":"Bash","cwd":"%s","tool_input":{"command":"git status"}}' "$repo")
f=$(mktemp); printf '%s' "$in" > "$f"
for hook in start-gate issue-create; do
  for mode in pipe redirect delayed-pipe; do
    ok=0; deny=0; fail=0
    i=0; while [ $i -lt $runs ]; do i=$((i+1))
      case $mode in
        pipe) out=$(printf '%s' "$in" | node "$repo/hooks/$hook.mjs" 2>&1) ;;
        redirect) out=$(node "$repo/hooks/$hook.mjs" < "$f" 2>&1) ;;
        delayed-pipe) out=$( (sleep 0.05; printf '%s' "$in") | node "$repo/hooks/$hook.mjs" 2>&1) ;;
      esac
      case $out in
        *"inspection failed"*) fail=$((fail+1)) ;;
        *'"deny"'*) deny=$((deny+1)) ;;
        *) ok=$((ok+1)) ;;
      esac
    done
    printf '%-13s %-13s allow=%d/%d deny=%d inspection-failed=%d\n' "$hook" "$mode" $ok $runs $deny $fail
  done
done
rm -f "$f"
