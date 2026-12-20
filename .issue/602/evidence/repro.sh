#!/bin/sh
# usage: repro.sh <repo-dir> <runs> [hook-file-suffix]
# 같은 PreToolUse 입력(git status)을 전달 방식별로 hook 에 넣어 판정을 센다.
# allow = exit 0 이고 출력이 비었다. deny = deny JSON. inspection-failed = 검사 실패 deny. other = 그 밖(크래시·시간 초과 등).
repo=$1; runs=${2:-20}
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
in=$(printf '{"tool_name":"Bash","cwd":"%s","tool_input":{"command":"git status"}}' "$repo")
f=$(mktemp); printf '%s' "$in" > "$f"
for hook in start-gate issue-create; do
  for mode in pipe redirect delayed-pipe never-closed; do
    [ "$mode" = never-closed ] && [ "$hook" != start-gate ] && continue
    n=$runs; [ "$mode" = never-closed ] && n=3
    ok=0; deny=0; fail=0; other=0
    i=0; while [ $i -lt $n ]; do i=$((i+1))
      case $mode in
        pipe) out=$(printf '%s' "$in" | node "$repo/hooks/$hook.mjs" 2>&1); rc=$? ;;
        redirect) out=$(node "$repo/hooks/$hook.mjs" < "$f" 2>&1); rc=$? ;;
        delayed-pipe) out=$( (sleep 0.05; printf '%s' "$in") | node "$repo/hooks/$hook.mjs" 2>&1); rc=$? ;;
        never-closed) out=$( (printf '%s' "$in"; sleep 7) | timeout 5 node "$repo/hooks/$hook.mjs" 2>&1); rc=$? ;;
      esac
      if [ $rc -ne 0 ]; then other=$((other+1))
      else case $out in
        *"inspection failed"*) fail=$((fail+1)) ;;
        *'"deny"'*) deny=$((deny+1)) ;;
        '') ok=$((ok+1)) ;;
        *) other=$((other+1)) ;;
      esac; fi
    done
    printf '%-13s %-13s allow=%d/%d deny=%d inspection-failed=%d other=%d\n' "$hook" "$mode" $ok $n $deny $fail $other
  done
done
rm -f "$f"
