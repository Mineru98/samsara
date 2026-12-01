#!/bin/bash
# e13.sh <S> <worktree>: s07 를 돌린 뒤 tmp 잔여를 보고, 정한 나이(60s)보다 오래되게 시각을 당긴 뒤 같은 lock 을 한 번 잡고 풀어 남는지 본다
S=${1:?}; WT=${2:?}; E=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$S"; rm -rf "${S:?}/repo"; ln -s "$WT" "$S/repo"
bash "$E/s07-settings-write.sh" "$S" | sed -n '/#### E/,/^\.issue:/p'
D=$S/fx/s07; export HOME=$D/home; cd "$D/repo"; L=.git/samsara/locks
echo "== s07 직후 .tmp (크기 바이트)"; find $L -name '*.tmp' -printf '%s %f\n' | sort
echo "== 0바이트 .tmp 개수: $(find $L -name '*.tmp' -size 0 | wc -l)"
find $L -name '*.tmp' -exec touch -d '-2 minutes' {} +
echo "== tmp 를 2분 전으로 당긴 뒤 git-admin 을 한 번 잡고 푼다"
node -e "import('$WT/tools/shared/issue-lock.mjs').then(m=>{m.withLocks([{scope:'git-admin'}],()=>{}, {operation:'e13-probe'}); console.log('acquired+released')})"
echo "== 남은 .tmp"; find $L -name '*.tmp' -printf '%s %f\n' | sort; echo "(개수 $(find $L -name '*.tmp' | wc -l))"
echo "== locks --json 의 pending/unknown"; node "$WT/skills/issue-start/scripts/issue-start.mjs" locks --json | node -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8'));const x=j.locks.filter(l=>l.kind==='pending'&&l.ownerState==='unknown');console.log(JSON.stringify(x.map(l=>[l.kind,l.ownerState,require('path').basename(l.path)])));console.log('pending/unknown='+x.length)"
