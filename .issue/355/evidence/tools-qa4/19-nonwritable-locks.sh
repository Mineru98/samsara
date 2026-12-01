#!/bin/bash
# lock 폴더 쓰기 불가(EACCES) 와 ~/.issue 가 파일인 경우의 명령별 출력 형태(스택·Node 원문 여부). 사전: . env.sh
set -u
[ "${HOME:-}" = /home/mineru ] && { echo 'HOME 미격리'; exit 99; }
IS=$SAMSARA/skills/issue-start/scripts/issue-start.mjs; IM=$SAMSARA/skills/issue-merge/scripts/issue-merge.mjs; GE=$SAMSARA/skills/gh-setup/scripts/gh-env.mjs; IE=$SAMSARA/skills/issue-end/scripts/issue-end.mjs
R=$(mktemp -d -p ${H:?}/work); git init -q $R/proj; cd $R/proj; git checkout -q -b main 2>/dev/null; echo x>a; git add a; git commit -qm i
show(){ local label=$1; shift; timeout 30 node "$@" >$R/o 2>$R/e </dev/null; rc=$?; printf '[%s] rc=%s out=%sB err=%sB 스택줄=%s Node원문=%s | %s\n' "$label" $rc $(wc -c <$R/o) $(wc -c <$R/e) $(grep -c '^    at ' $R/e) $(cat $R/o $R/e | grep -cE 'EACCES|ENOTDIR|EEXIST|EISDIR|ENOENT'); head -1 $R/e | cut -c1-200; }
for scen in "nonwritable-locks:mkdir -p .issue/locks; chmod 500 .issue/locks" "nonwritable-issue:mkdir -p .issue; chmod 500 .issue" "issue-is-file:echo hi > .issue" "settings-is-dir:mkdir -p .issue/settings.json" "settings-unreadable:mkdir -p .issue; echo '{}' > .issue/settings.json; chmod 000 .issue/settings.json"; do
  name=${scen%%:*}; setup=${scen#*:}; export HOME=$R/home-$name; mkdir -p $HOME; (cd $HOME && eval "$setup"); echo "######## $name"
  show "gh-env detect" $GE detect; show "gh-env status" $GE status; show "gh-env config get" $GE config get terminals; show "gh-env config set" $GE config set terminals bash
  show "issue-start doctor --offline" $IS doctor --offline; show "issue-start operations" $IS operations; show "issue-start locks" $IS locks; show "issue-start queue" $IS queue
  show "issue-start base" $IS base; show "issue-start worktree 5 --dry-run" $IS worktree 5 --dry-run; show "issue-merge ci" $IM ci; show "issue-merge schedule" $IM schedule --base main; show "issue-end context" $IE context
  chmod -R u+rwx $HOME/.issue 2>/dev/null
done
echo R=$R
