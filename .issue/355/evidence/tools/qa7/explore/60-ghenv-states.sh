#!/bin/bash
# Y01 전수: gh-env 3구현(node·python·sh) x 7 HOME 상태 x 명령. 사전: . env.sh
set -u
[ "${HOME:-}" = /home/mineru ] && { echo 'HOME 미격리'; exit 99; }
[ "$(git -C $SAMSARA rev-parse HEAD)" = "$TARGET_SHA" ] || exit 98
D=$SAMSARA/skills/gh-setup/scripts
R=$(mktemp -d -p ${H:?}/work)
run(){ local impl=$1 label=$2; shift 2; case $impl in node) c="node $D/gh-env.mjs";; py) c="python3 $D/gh_env.py";; sh) c="sh $D/gh-env.sh";; esac
  timeout 30 $c "$@" >$R/o 2>$R/e </dev/null; rc=$?
  printf '  %-4s %-26s rc=%s out=%sB err=%sB Traceback=%s 원문=%s | %s\n' $impl "$label" $rc $(wc -c <$R/o) $(wc -c <$R/e) $(cat $R/o $R/e | grep -c 'Traceback') $(cat $R/o $R/e | grep -cE 'PermissionError|OSError|EACCES|ENOTDIR|Errno|ELOOP|FileExistsError|IsADirectoryError') "$(head -1 $R/e | cut -c1-230)"; }
i=0
for scen in "issue-is-file:echo hi > .issue" "issue-500-with-locks:mkdir -p .issue/locks; chmod 500 .issue" "issue-500-no-locks:mkdir -p .issue; chmod 500 .issue" "locks-500:mkdir -p .issue/locks; chmod 500 .issue/locks" "issue-loop:ln -s .issue .issue" "settings-loop:mkdir -p .issue; ln -s settings.json .issue/settings.json" "legacy-only-issue-500:mkdir -p .issue-plugin .issue; echo '{\"terminals\":[\"bash\"]}' > .issue-plugin/settings.json; chmod 500 .issue" "settings-is-dir:mkdir -p .issue/settings.json" "settings-badjson:mkdir -p .issue; echo '{bad' > .issue/settings.json" "settings-000:mkdir -p .issue; echo '{}' > .issue/settings.json; chmod 000 .issue/settings.json" "korean-space-home:mkdir -p .issue; echo hi > .issue/locks"; do
  name=${scen%%:*}; setup=${scen#*:}; export HOME="$R/홈 $name"; mkdir -p "$HOME"; (cd "$HOME" && eval "$setup"); echo "######## $name"
  for impl in node py sh; do
    run $impl detect detect; run $impl status status; run $impl login login; run $impl "config set terminals bash" config set terminals bash; run $impl "config get" config get; run $impl "install --dry-run" install --dry-run; run $impl "plan" plan
  done
  chmod -R u+rwx "$HOME/.issue" 2>/dev/null; chmod -R u+rwx "$HOME/.issue-plugin" 2>/dev/null
done
echo R=$R
