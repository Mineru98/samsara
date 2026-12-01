#!/bin/bash
# run.sh <repo> <outdir>: s216e + 같은 샌드박스의 operations·doctor·schedule, 그리고 t26
H=$(cd $(dirname $0) && pwd); export QA_REPO=$1; OUT=$2; mkdir -p "$OUT"
( bash $H/A/scripts/s216e-closecrash.sh ) > "$OUT/s216e.txt" 2>&1
cp $H/A/logs/s216e/* "$OUT/" 2>/dev/null
SB=$H/sbox/sb/cc
( export HOME=$SB/home TMPDIR=$SB/tmp GH_STATE=$SB/gh-state.json GH_LOG=$SB/gh.log PATH=$SB/bin:$PATH; cd $SB/repo
  echo '$ issue-start operations'; node $QA_REPO/skills/issue-start/scripts/issue-start.mjs operations; echo "exit=$?"
  echo '$ issue-start doctor --offline'; node $QA_REPO/skills/issue-start/scripts/issue-start.mjs doctor --offline; echo "exit=$?"
  echo '$ issue-merge schedule --base main'; node $QA_REPO/skills/issue-merge/scripts/issue-merge.mjs schedule --base main | grep -E '"action"|"entries"'; echo "exit=$?"
  echo '$ journal'; for f in .git/samsara/journal/*.json; do node -e 'const j=require(process.argv[1]);console.log(j.operationType,j.status,j.errorCode??"")' $(realpath $f); done
) > "$OUT/ops-doctor.txt" 2>&1
W=$H/sbox/t26; mkdir -p $H/sbox "$OUT/t26ev/t26"
( sh $H/B/215/t26.sh $QA_REPO $W "$OUT/t26ev" ) > "$OUT/t26.txt" 2>&1; echo "t26 exit=$?" >> "$OUT/t26.txt"
( export HOME=$W/home GIT_CONFIG_GLOBAL=$W/home/.gitconfig FAKE_GH_DIR=$W/fx PATH=$H/B/fakegh:$PATH; cd $W/work
  echo '$ issue-start operations'; node $QA_REPO/skills/issue-start/scripts/issue-start.mjs operations; echo "exit=$?"
  echo '$ issue-start doctor --offline'; node $QA_REPO/skills/issue-start/scripts/issue-start.mjs doctor --offline | grep -E "RECOVERY|journal|결과"; echo "exit=$?"
) > "$OUT/t26-ops-doctor.txt" 2>&1
