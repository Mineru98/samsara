#!/usr/bin/env bash
# #257 이름 유일성 실측: 격리 세션 zz257probe 에서만 돈다. default 세션은 건드리지 않는다.
set -u
h() { env -u HERDR_SOCKET_PATH -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_ENV herdr --session zz257probe "$@"; }
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print($1)"; }
echo "# herdr $(herdr --version) · session zz257probe · $(date -u '+%F %T') UTC"
W=$(h workspace create --cwd "$PWD" --label probe257 | j 'd["result"]["workspace"]["workspace_id"]'); echo "workspace=$W"
P1=$(h tab create --workspace "$W" --cwd "$PWD" --label a --no-focus | j 'd["result"]["root_pane"]["pane_id"]')
P2=$(h tab create --workspace "$W" --cwd "$PWD" --label b --no-focus | j 'd["result"]["root_pane"]["pane_id"]')
echo "panes=$P1 $P2"
for p in "$P1" "$P2"; do
  r=$(h agent start "probe-start-${p##*:}" --kind claude --pane "$p" --timeout 60000 2>&1); echo "agent start $p: $(echo "$r" | head -c 200)"
done
echo "--- rename"
for step in "$P1 zzorch" "$P2 zzorch" "$P1 --clear" "$P2 zzorch"; do
  set -- $step; out=$(h agent rename "$1" "$2" 2>&1); echo "rename $1 $2 → exit $? $(echo "$out" | head -c 200)"
done
echo "--- 결과"
h agent list | j '"\n".join(str(a.get("name"))+" @ "+a["pane_id"] for a in d["result"]["agents"])'
