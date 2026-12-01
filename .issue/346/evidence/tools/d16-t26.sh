#!/bin/sh
# usage: d16.sh <repo> <out-file>
F=$(cd "$(dirname "$0")" && pwd); REPO=$1; OUT=$2; W=$F/w; EV=$F/ev; rm -rf "${F:?}"/ev; mkdir -p $EV/t26
{
sh $F/B/215/t26.sh $REPO $W $EV
cd $W/work; export HOME=$W/home GIT_CONFIG_GLOBAL=$W/home/.gitconfig FAKE_GH_DIR=$W/fx PATH=$F/B/fakegh:$PATH
echo "### operations"; node $REPO/skills/issue-start/scripts/issue-start.mjs operations; echo "exit=$?"
echo "### doctor --offline (RECOVERY_REQUIRED 줄)"; node $REPO/skills/issue-start/scripts/issue-start.mjs doctor --offline > $F/doctor.txt 2>&1; echo "exit=$?"; grep -c RECOVERY_REQUIRED $F/doctor.txt | sed 's/^/RECOVERY_REQUIRED count=/'; grep RECOVERY_REQUIRED $F/doctor.txt
echo "### journal"; for f in .git/samsara/journal/*.json; do node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(j.operationType,j.status,j.errorCode??"-")' $f; done
} > "$OUT" 2>&1
