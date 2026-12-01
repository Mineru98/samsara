#!/bin/bash
# s01~s03 을 격리 sandbox(HOME 임시)에서 돌린다
E=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/19003fe4-45c8-4bd4-acb4-2f12474b17f1/scratchpad/edge; S=$E/S; rm -rf "${S:?}"; mkdir -p "$S/home"; export HOME=$S/home GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=q GIT_AUTHOR_EMAIL=q@q GIT_COMMITTER_NAME=q GIT_COMMITTER_EMAIL=q@q
ln -s /home/mineru/Documents/Github/samsara-issue-373 "$S/repo"; cp "$E/lockhold.mjs" "$S/"
git init -q -b main "$S/work"; (cd "$S/work" && echo a > a && git add a && git commit -qm init)
for f in s01-lock.sh s02-lock-289.mjs s03-lock-child.mjs; do
  case $f in *.sh) (cd $E; bash $f $S);; *.mjs) (cd $E; node $f $S);; esac > $E/${f%.*}.out 2>&1; echo "$f rc=$?"
done
