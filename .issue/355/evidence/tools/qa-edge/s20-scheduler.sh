#!/bin/bash
# S20 #223 scheduler 파일 손상·동시 claim (S 의 fx/s20 에 워크트리 3개가 이미 있다고 가정: 이 스크립트가 만든다)
S=$1; E=$(dirname $0); IM=$S/repo/skills/issue-merge/scripts/issue-merge.mjs; IS=$S/repo/skills/issue-start/scripts/issue-start.mjs
bash $E/fixture.sh $S s20; D=$S/fx/s20; export HOME=$D/home PATH=$S/schedbin:$PATH; cd $D/repo
echo '{"merge":{"noCi":false}}' > .issue/settings.json
for n in 1 2 3; do mkdir -p .issue/$n; echo "{\"number\":$n,\"labels\":[],\"body\":\"b\"}" > .issue/$n/issue.json; node $IS worktree $n --slug $(echo a b c | cut -d' ' -f$n) --prefix fix --no-status >/dev/null 2>&1; done
r(){ echo "\$ ${*#$S/repo/skills/}" | cut -c1-110; "$@" 2>&1 | head -${N:-6} | sed "s#$S#\$S#g" | cut -c1-190 | sed 's/^/   /'; echo "   → exit=${PIPESTATUS[0]}"; }
node $IM schedule --base main --owned 1 2 3 >/dev/null 2>&1; F=$(ls $D/repo/.git/samsara/scheduler/*.json); cp $F $D/good.json
echo "저장 파일 키: $(node -e "console.log(Object.keys(require('$D/good.json')).join(','))")"
echo "#### 동시 claim 4개: 같은 PR 을 둘 이상이 가져가면 결함"
for i in 1 2 3 4; do node $IM schedule --base main --owned 1 2 3 --claim > $D/claim$i.out 2>&1 & done; wait
for i in 1 2 3 4; do node -e "const t=require('fs').readFileSync('$D/claim$i.out','utf8');let j;try{j=JSON.parse(t)}catch(e){console.log('claim$i 비JSON:',t.slice(0,120));process.exit()}console.log('claim$i claimed=',JSON.stringify(j.claimed??j.claim??j.rows?.filter(r=>r.claimed||r.status==='claimed').map(r=>r.pr)))"; done
cp $D/good.json $F
for V in trunc empty array wrongschema badstatus; do
  cp $D/good.json $F
  case $V in trunc) head -c 60 $D/good.json > $F;; empty) : > $F;; array) echo '[]' > $F;; wrongschema) node -e "const j=require('$D/good.json');j.schemaVersion=99;require('fs').writeFileSync('$F',JSON.stringify(j))";; badstatus) node -e "const j=require('$D/good.json');const m=j.entries||j.items||j.prs;const k=Object.keys(m)[0];m[k].status='bogus';require('fs').writeFileSync('$F',JSON.stringify(j))";; esac
  echo "######## 변형=$V"; N=3 r node $IS queue; N=2 r node $IS queue --json; N=12 r node $IS doctor --offline; N=3 r node $IM schedule --base main --owned 1 2 3; N=3 r node $IM schedule mark --base main --pr 11 --status resolving; echo "   저장 파일 상태: $(head -c 50 $F | tr -d '\n')"
done
cp $D/good.json $F; echo "#### 정상 복구 확인"; N=4 r node $IS queue
