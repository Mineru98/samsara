#!/bin/bash
# S43b #355 doctor 전체 출력 (s43 은 첫 3줄만 남겼다). 링크 루프·lock 파일 symlink·.git/samsara 루프
S=$1; E=$(dirname $0); IS=$S/repo/skills/issue-start/scripts/issue-start.mjs
export GIT_AUTHOR_NAME=q GIT_AUTHOR_EMAIL=q@q GIT_COMMITTER_NAME=q GIT_COMMITTER_EMAIL=q@q PATH=$S/fakebin:$PATH FAKE_GH_MODE=emptyarr
mk(){ bash $E/fixture.sh $S s43b >/dev/null; D=$S/fx/s43b; export HOME=$D/home; cd $D/repo; }
run(){ echo "\$ $*"; timeout 30 "$@" 2>&1 </dev/null | sed "s#$S#\$S#g"; echo "rc=${PIPESTATUS[0]}"; }
echo "#### ~/.issue 링크 루프"; mk; rm -rf "${HOME:?}/.issue"; ln -s $HOME/.issue $HOME/.issue; run node $IS doctor --offline
echo "#### 저장소 lock 파일 symlink"; mk; mkdir -p .git/samsara/locks; ln -s $D/nowhere .git/samsara/locks/issue-8.lock; run node $IS doctor --offline
echo "#### 사용자 lock 폴더가 파일"; mk; rm -rf "${HOME:?}"/.issue/locks; : > $HOME/.issue/locks; run node $IS doctor --offline
echo "#### .git/samsara 자기 루프"; mk; rm -rf .git/samsara; ln -s $PWD/.git/samsara .git/samsara; run node $IS doctor --offline; run node $IS doctor --offline --json
echo "#### .git/samsara 자기 루프: worktree·merge 계열"; run node $IS worktree 129 --slug x --no-status; run node $S/repo/skills/issue-merge/scripts/issue-merge.mjs close --issue 129 --no-status --integration passed; run node $S/repo/skills/issue-merge/scripts/issue-merge.mjs cleanup --worktree $PWD --dry-run
run node $S/repo/skills/issue-version/scripts/issue-version.mjs bump --dry-run
run node $S/repo/skills/issue-start/scripts/issue-start.mjs agent-launch issue-1 -- true
echo "#### .git/samsara/journal 가 존재하지 않는 대상을 가리키는 dangling"; mk; mkdir -p .git/samsara; ln -s $D/none .git/samsara/journal; run node $IS doctor --offline; run node $IS operations
