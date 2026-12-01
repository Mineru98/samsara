#!/bin/bash
# D27(s29b)·D28(cli-ux 11) 재현. 인자: 검사할 저장소 경로
REPO=${1:?}; W=$(mktemp -d "${TMPDIR:-/tmp}/w02-bp-XXXX")
export HOME=$W/home GIT_CONFIG_GLOBAL=$W/home/.gitconfig GIT_CONFIG_SYSTEM=/dev/null GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
mkdir -p $HOME; g(){ git -C "$@"; }
git init -q --bare -b main $W/origin.git; git clone -q $W/origin.git $W/repo 2>/dev/null
echo base > $W/repo/a.txt; g $W/repo add a.txt; g $W/repo commit -q -m base; g $W/repo push -q origin main
for s in issue-end/scripts/issue-end.mjs issue-start/scripts/issue-start.mjs; do
  echo "== [$s] D27 main 에 push 안 된 로컬 커밋을 만든 뒤 branch-push (기본 브랜치에서)"
  echo "x$RANDOM" >> $W/repo/a.txt; g $W/repo commit -q -am local
  echo "원격 main: $(g $W/origin.git rev-parse --short main) 로컬 main: $(g $W/repo rev-parse --short HEAD)"
  (cd $W/repo && node $REPO/skills/$s branch-push); echo "rc=$?"
  echo "push 뒤 원격 main: $(g $W/origin.git rev-parse --short main)"
  g $W/repo reset -q --hard origin/main
done
echo "== D28 새 작업 브랜치 branch-push 출력"
g $W/repo checkout -q -b fix/7-demo; echo w > $W/repo/b.txt; g $W/repo add b.txt; g $W/repo commit -q -m work
(cd $W/repo && node $REPO/skills/issue-end/scripts/issue-end.mjs branch-push); echo "rc=$?"
echo "원격 fix/7-demo: $(g $W/origin.git rev-parse fix/7-demo)"
rm -rf "${W:?}"
