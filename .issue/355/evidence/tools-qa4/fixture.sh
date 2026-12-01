#!/bin/bash
# fixture.sh <S> <name>  -> $S/fx/<name>/{origin.git,repo,home}
S=$1; N=$2; D=$S/fx/$N; rm -rf "${D:?}"; mkdir -p $D/home/.issue; cd $D
export HOME=$D/home GIT_AUTHOR_NAME=q GIT_AUTHOR_EMAIL=q@q GIT_COMMITTER_NAME=q GIT_COMMITTER_EMAIL=q@q
git init -q --bare -b main origin.git; git init -q -b main repo; cd repo
printf '.issue/**\n' > .gitignore; echo a > a.txt; git add -A; git commit -qm init
git remote add origin $D/origin.git; git push -q origin main; git fetch -q origin; git remote set-head origin main
mkdir -p .issue/129; echo '{"number":129,"labels":[{"name":"bug"}],"body":"본문\n"}' > .issue/129/issue.json
echo '{"git":{"baseBranch":"main"}}' > .issue/settings.json
echo '{"worktree":{"layout":"sibling"}}' > $D/home/.issue/settings.json
