#!/bin/bash
# one-file.sh <S> : chmod 000 on one journal file only, then operations (human) + doctor journal lines
S=$1; D=$S/fx/s09; export HOME=$D/home; cd $D/repo || exit 1
IS=$S/repo/skills/issue-start/scripts/issue-start.mjs; J=$D/repo/.git/samsara/journal
printf '{"schemaVersion":1,"operationId":"x","status":' > $J/20261201T000001Z-trunc.json
chmod 000 $J/20261201T000001Z-trunc.json
echo "\$ ls -l journal (권한 000 은 trunc 하나)"; ls -l $J | awk 'NR>1{print "  "$1" "$NF}'
echo '$ issue-start.mjs operations'; node $IS operations 2>&1 | sed "s#$S#\$S#g"; echo "→ exit=${PIPESTATUS[0]}"
echo '$ issue-start.mjs doctor --offline (journal 관련 줄)'; node $IS doctor --offline 2>&1 | grep -i 'journal\|EACCES' | sed "s#$S#\$S#g"
chmod 600 $J/20261201T000001Z-trunc.json
