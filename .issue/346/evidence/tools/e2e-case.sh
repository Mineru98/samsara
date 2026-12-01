#!/bin/bash
# usage: QA_REPO=<repo> case.sh <untracked|clean|noapproval|d04> <out-file>
Q=$(cd "$(dirname "$0")" && pwd); T=$Q/ev/tools; CASE=$1; OUT=$2
{
bash $T/run-all.sh >/dev/null 2>&1
bash $T/phase6a-merge-plan.sh >/dev/null 2>&1
bash $T/phase7a-merge-pr3.sh >/dev/null 2>&1
bash $T/phase7b-conflict.sh >/dev/null 2>&1
. $T/env.sh
M=$SK/issue-merge/scripts/issue-merge.mjs; W2=$SB/work/.issue/worktrees/2-add-c; cd $W2
echo "# case=$CASE repo=$(git -C $R rev-parse --short HEAD)"
echo "--- conflicted index.js"; cat index.js
if [ "$CASE" = d04 ]; then sed -i '/^<<<<<<<\|^=======\|^>>>>>>>/d' index.js
else sed -i '/^<<<<<<<\|^|||||||\|^=======\|^>>>>>>>/d' index.js; fi
[ "$CASE" = clean ] && rm -f .issue/2/evidence/pr-body.md
echo "--- resolved index.js"; cat index.js; git add index.js
echo "--- untracked"; git status --porcelain --untracked-files=all | grep '^??' || echo "(none)"
echo '$ resolve --continue'; node $M resolve --worktree $W2 --continue; echo "exit=$?"
if [ "$CASE" != d04 ]; then
  echo '$ resolve --continue --push WITHOUT approval'; node $M resolve --worktree $W2 --continue --push; echo "exit=$?"
  if [ "$CASE" = revise ]; then
    echo '--- critic 요구로 해소 수정'; echo '// critic: keep both exports' >> index.js
  fi
  if [ "$CASE" != noapproval ]; then
    echo '$ approve conflict-push'; node $M approve --operation conflict-push --worktree $W2 --critic proceed >/dev/null; echo "exit=$?"
    echo '$ resolve --continue --push'; node $M resolve --worktree $W2 --continue --push; echo "exit=$?"
  fi
fi
echo "--- log"; git log --format="%h %p %s" -3
echo "--- local vs remote"; git rev-parse HEAD; git ls-remote origin refs/heads/feat/2-add-c | cut -f1
echo "--- HEAD:index.js"; git show HEAD:index.js
} > "$OUT" 2>&1
