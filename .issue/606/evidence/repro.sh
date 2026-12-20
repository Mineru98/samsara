#!/bin/sh
# usage: repro.sh <repo-dir> <runs>
# #602 repro.sh 를 OS 공통으로 돌리도록 고친 판(#606).
#   - 닫히지 않는 입력(never-closed)을 issue-create 에도 넣는다(#605 에서 issue-create 도 기한을 갖게 됐다).
#   - timeout 명령이 없는 macOS 는 gtimeout → perl alarm 순으로 5초 제한을 건다.
# 끝 줄 probe-create 는 gh issue create 입력이 deny 되는지 본다. hook 진입점 판정이 어긋나면 allow 로 나온다(#606).
# allow = exit 0 이고 출력이 비었다. deny = deny JSON. inspection-failed = 검사 실패 안내(deny 또는 통과). other = 그 밖(크래시·시간 초과 등).
repo=$1; runs=${2:-20}
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
limit5() {
  if command -v timeout >/dev/null 2>&1; then timeout 5 "$@"
  elif command -v gtimeout >/dev/null 2>&1; then gtimeout 5 "$@"
  else perl -e 'alarm 5; exec @ARGV or die' "$@"; fi
}
in=$(printf '{"tool_name":"Bash","cwd":"%s","tool_input":{"command":"git status"}}' "$repo")
f=$(mktemp); printf '%s' "$in" > "$f"
echo "# $(uname -s) $(uname -m) node $(node --version) commit $(git -C "$repo" rev-parse HEAD) limit=$(command -v timeout || command -v gtimeout || echo perl-alarm)"
for hook in start-gate issue-create; do
  for mode in pipe redirect delayed-pipe never-closed; do
    n=$runs; [ "$mode" = never-closed ] && n=3
    ok=0; deny=0; fail=0; other=0; last=
    i=0; while [ $i -lt $n ]; do i=$((i+1))
      case $mode in
        pipe) out=$(printf '%s' "$in" | node "$repo/hooks/$hook.mjs" 2>&1); rc=$? ;;
        redirect) out=$(node "$repo/hooks/$hook.mjs" < "$f" 2>&1); rc=$? ;;
        delayed-pipe) out=$( (sleep 0.05; printf '%s' "$in") | node "$repo/hooks/$hook.mjs" 2>&1); rc=$? ;;
        never-closed) out=$( (printf '%s' "$in"; sleep 7) | limit5 node "$repo/hooks/$hook.mjs" 2>&1); rc=$? ;;
      esac
      if [ $rc -ne 0 ]; then other=$((other+1)); last="rc=$rc"
      else case $out in
        *"inspection failed"*) fail=$((fail+1)) ;;
        *'"deny"'*) deny=$((deny+1)) ;;
        '') ok=$((ok+1)) ;;
        *) other=$((other+1)); last="rc=0 out" ;;
      esac; fi
    done
    printf '%-13s %-13s allow=%d/%d deny=%d inspection-failed=%d other=%d%s\n' "$hook" "$mode" $ok $n $deny $fail $other "${last:+ ($last)}"
  done
done
# hook 이 실제로 검사했는지 확인: gh issue create 는 issue-create 가 deny 해야 한다(allow 만으로는 hook 이 돌았는지 알 수 없다).
probe=$(printf '{"tool_name":"Bash","cwd":"%s","tool_input":{"command":"gh issue create --title t"}}' "$repo")
out=$(printf '%s' "$probe" | node "$repo/hooks/issue-create.mjs" 2>&1); rc=$?
case $out in *'"deny"'*) r=deny ;; '') r=allow ;; *) r=other ;; esac
printf '%-13s %-13s %s rc=%d (기대: deny)\n' issue-create probe-create $r $rc
rm -f "$f"
