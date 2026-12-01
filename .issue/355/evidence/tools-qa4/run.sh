#!/bin/bash
# run.sh <label> <repo-checkout>  -> $SP/h/out/<label>/*.out
set -u
SP=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/112795e7-b04b-4652-ae09-ee4e97b25e76/scratchpad
L=$1; R=$(cd "$2" && pwd); T=$SP/h/tools; O=$SP/h/out/$L; W=$(mktemp -d -p $SP/h); mkdir -p $O
SHA=$(git -C $R rev-parse --short HEAD); dirty=$(git -C $R status --short -- ':!.issue' | wc -l)
echo "label=$L sha=$SHA dirty=$dirty" > $O/meta.txt
S=$W/S; mkdir -p $S/fakebin; ln -s $R $S/repo; cp $T/fake-gh $S/fakebin/gh; chmod +x $S/fakebin/gh
export TMPDIR=$W/tmp; mkdir -p $TMPDIR
for s in s43-355-loops s43b-doctor-full; do (HOME=$W/h0; export HOME; bash $T/$s.sh $S) > $O/$s.out 2>&1; echo "### exit=$? sha=$SHA" >> $O/$s.out; done
# 19: env.sh 대체
( export H=$W/h19; mkdir -p $H/work $H/home; export HOME=$H/home SAMSARA=$R GIT_CONFIG_GLOBAL=$H/home/.gitconfig GIT_CONFIG_NOSYSTEM=1 PATH=$S/fakebin:$PATH FAKE_GH_MODE=emptyarr
  printf '[user]\n\tname = qa\n\temail = qa@example.invalid\n[init]\n\tdefaultBranch = main\n' > $GIT_CONFIG_GLOBAL
  bash $T/19-nonwritable-locks.sh ) 2>&1 | sed "s#$W#\$W#g" > $O/19-nonwritable-locks.out
( export SBX=$W/sbx REPO=$R OLD=/home/mineru/Documents/Github/samsara; bash $T/c4a.sh ) 2>&1 | sed "s#$W#\$W#g" > $O/c4a.out
chmod -R u+rwx $W 2>/dev/null; echo "W=$W"
