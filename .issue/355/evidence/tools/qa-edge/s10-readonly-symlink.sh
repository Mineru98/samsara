#!/bin/bash
# S10 #217: 조회 명령이 읽기 전용인가(남은 lock·claim·tmp·보존기간 지난 journal 이 있어도) + Journal 디렉터리 symlink 일 때 exit
S=$1; E=$(dirname $0); IS=$S/repo/skills/issue-start/scripts/issue-start.mjs
bash $E/fixture.sh $S s10; D=$S/fx/s10; export HOME=$D/home; cd $D/repo
node $IS worktree 129 --slug herdr-tab --no-status >/dev/null 2>&1
L=.git/samsara/locks; J=.git/samsara/journal
P=$(node -e "console.log(process.pid)")
node -e "
const fs=require('fs');const h=require('os').hostname();
const rec=(id,t)=>JSON.stringify({version:2,scope:'issue',id,pid:$P,host:h,token:t,acquiredAt:new Date().toISOString(),operation:'x'});
fs.writeFileSync('$L/issue-41.lock',rec('41','t41'));
fs.writeFileSync('$L/issue-41.lock.reclaim-t41',rec('41','claimant'));
fs.writeFileSync('$L/issue-41.lock.zz.tmp',rec('41','zz'));
const old=JSON.parse(fs.readFileSync(fs.readdirSync('$J').map(f=>'$J/'+f)[0]));old.operationId='OLD';old.startedAt='2020-01-01T00:00:00.000Z';old.updatedAt='2020-01-01T00:00:00.000Z';fs.writeFileSync('$J/OLD.json',JSON.stringify(old));
const t=new Date('2020-01-01');fs.utimesSync('$J/OLD.json',t,t);
"
snap(){ (cd .git/samsara && find . -type f -printf '%p %s %T@\n' | sort; sha256sum $(find . -type f | sort) ) | sha256sum | cut -c1-16; }
b=$(snap); echo "before=$b  lock files: $(ls $L | tr '\n' ' ')"
for c in operations worktrees locks queue doctor "doctor --offline" agents; do node $IS $c >/dev/null 2>&1; echo "$c exit=$? snap=$(snap)"; done
for c in operations locks doctor; do node $IS $c --json >/dev/null 2>&1; echo "$c --json exit=$? snap=$(snap)"; done
echo "after=$(snap)  lock files: $(ls $L | tr '\n' ' ')  journal: $(ls $J | tr '\n' ' ')"
echo "#### 보존기간 지난 journal 은 worktree 새 작업 시작 시 prune (정상)"
node $IS worktree 130 --slug other --no-status >/dev/null 2>&1; ls $J
echo "#### Journal 디렉터리가 존재하는 다른 곳으로의 symlink / dangling symlink"
mv $J $J.real; ln -s $D/$J.real $J
node $IS operations; echo "(존재하는 디렉터리로 symlink) exit=$?"
node $IS operations --json | head -8; echo "json exit=${PIPESTATUS[0]}"
rm $J; ln -s /nonexistent $J
node $IS operations; echo "(dangling symlink) exit=$?"
node $IS doctor --offline | grep journal; echo "doctor exit=${PIPESTATUS[0]}"
rm $J; mv $J.real $J
