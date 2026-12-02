#!/bin/bash
# usage: run-qa7.sh <before|after>
WT=/home/mineru/Documents/Github/samsara-issue-355-qa7
T=$WT/.issue/355/evidence/tools/qa7
O=$WT/.issue/355/evidence/qa7-$1
mkdir -p "$O"
export TMPDIR=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/b6e2ab1c-3aa7-4844-8a90-38142e1072d5/scratchpad/qa7/tmp; mkdir -p "$TMPDIR"
git -C "$WT" rev-parse HEAD > "$O/SHA.txt"
( . "$T/explore/env.sh"; bash "$T/explore/61-ghenv-content.sh" ) > "$O/61-ghenv-content.txt" 2>&1
( . "$T/explore/env.sh"; bash "$T/explore/60-ghenv-states.sh" ) > "$O/60-ghenv-states.txt" 2>&1
bash "$T/func-git/c6a.sh" > "$O/c6a.log" 2>&1
bash "$T/func-git/c4d.sh" > "$O/c4d.log" 2>&1
echo done
