#!/usr/bin/env bash
# #257 이름 유일성 실측(2): 격리 세션 zz257probe 의 scratch 폴더 신뢰 화면에 답한 뒤 같은 이름 rename 을 시험한다.
set -u
h() { env -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV herdr --session zz257probe "$@"; }
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print($1)"; }
for p in w1:p2 w1:p3; do h pane send-keys "$p" down >/dev/null; h pane send-keys "$p" enter >/dev/null; done
for p in w1:p2 w1:p3; do
  for _ in $(seq 1 30); do
    s=$(h agent get "$p" | j 'd["result"]["agent"]["agent_status"]' 2>/dev/null); [ "$s" = idle ] || [ "$s" = done ] && break
    h pane wait-output "$p" --regex zzz_never --timeout 2000 >/dev/null 2>&1
  done
  echo "$p status=$s"
done
echo "--- rename"
for step in "w1:p2 zzorch" "w1:p3 zzorch" "w1:p2 --clear" "w1:p3 zzorch"; do
  set -- $step; out=$(h agent rename "$1" "$2" 2>&1); echo "rename $1 $2 → exit $? $(echo "$out" | head -c 220)"
  h agent list | j '"   " + ", ".join(str(a.get("name"))+"@"+a["pane_id"] for a in d["result"]["agents"])'
done
echo "--- agent start 로 같은 이름"
p4=$(h tab create --workspace w1 --cwd "$PWD" --label c --no-focus | j 'd["result"]["root_pane"]["pane_id"]')
out=$(h agent start zzorch --kind claude --pane "$p4" --timeout 5000 2>&1); echo "agent start zzorch on $p4 → exit $? $(echo "$out" | head -c 220)"
