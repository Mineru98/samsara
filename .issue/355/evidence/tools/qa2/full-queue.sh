#!/bin/bash
# full-queue.sh <S> : badstatus scheduler file, untruncated queue + doctor output
S=$1; D=$S/fx/s20; export HOME=$D/home PATH=$S/schedbin:$PATH; cd $D/repo || exit 1
IS=$S/repo/skills/issue-start/scripts/issue-start.mjs; F=$(ls .git/samsara/scheduler/*.json)
node -e "const j=require('$D/good.json');const k=Object.keys(j.entries)[0];j.entries[k].status='bogus';require('fs').writeFileSync('$F',JSON.stringify(j))"
echo '$ issue-start.mjs queue'; node $IS queue 2>&1; echo "→ exit=$?"
echo '$ issue-start.mjs doctor --offline (queue 관련 줄)'; node $IS doctor --offline 2>&1 | grep -i 'queue\|scheduler'; cp $D/good.json $F
