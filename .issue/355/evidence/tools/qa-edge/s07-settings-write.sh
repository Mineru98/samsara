#!/bin/bash
# S07 설정 쓰기 경계: 존재하지 않는 기준 브랜치로 실제 생성 / 설정 파일이 디렉터리·권한 없음·symlink / 쓰기 중 kill 흔적 / 동시 base --set
S=$1; E=$(dirname $0); IS=$S/repo/skills/issue-start/scripts/issue-start.mjs
bash $E/fixture.sh $S s07; D=$S/fx/s07; export HOME=$D/home; cd $D/repo
run(){ echo "\$ ${*#$S/}"; "$@" 2>&1 | head -${LINES_MAX:-8} | sed "s#$S#\$S#g" | cut -c1-230; echo "  → exit=${PIPESTATUS[0]}"; }
echo "#### A. 존재하지 않는 기준 브랜치로 실제 생성"
echo '{"git":{"baseBranch":"nonexistent-branch"}}' > .issue/settings.json
run node $IS worktree 51 --slug e --layout sibling
git worktree list | wc -l; node $IS operations 2>&1 | tail -4
echo '{"git":{"baseBranch":"main"}}' > .issue/settings.json
echo "#### B. base --set 입력 경계"
for v in '' ' ' 'a b' '../x' '-x' 'refs/heads/main' $'main\nfoo' 'ma;in' "$(printf 'x%.0s' {1..300})"; do echo "--- set [$(printf %q "${v:0:40}")]"; LINES_MAX=3 run node $IS base --set "$v"; done
echo "$(cat .issue/settings.json)"
echo "#### C. 설정 파일 형태"
cp .issue/settings.json /tmp/_s.bak 2>/dev/null; rm .issue/settings.json; mkdir .issue/settings.json
run node $IS base; rmdir .issue/settings.json
echo '{"git":{"baseBranch":"main"}}' > .issue/settings.json; chmod 000 .issue/settings.json
run node $IS base; run node $IS base --set develop; chmod 644 .issue/settings.json
ln -s /etc/hostname .issue/settings2.json
mv .issue/settings.json .issue/real.json; ln -s real.json .issue/settings.json
run node $IS base --set develop; ls -la .issue | grep settings; cat .issue/real.json; rm .issue/settings.json; mv .issue/real.json .issue/settings.json
echo "#### D. 동시 base --set 20 회 (서로 다른 값) 뒤 파일이 유효한 JSON 인가"
for i in $(seq 1 20); do node $IS base --set b$i >/dev/null 2>&1 & done; wait
node -e "JSON.parse(require('fs').readFileSync('.issue/settings.json','utf8')); console.log('valid JSON:', require('fs').readFileSync('.issue/settings.json','utf8').trim())"
ls -la .issue | grep -i "tmp\|settings"; ls .git/samsara/locks
echo "#### E. 쓰기 중 kill: 임시파일 잔존과 본 파일 무결성(40회 무작위 시점 SIGKILL)"
bad=0; for i in $(seq 1 40); do node $IS base --set k$i >/dev/null 2>&1 & p=$!; sleep 0.0$((RANDOM%9)); kill -9 $p 2>/dev/null; wait $p 2>/dev/null; node -e "JSON.parse(require('fs').readFileSync('.issue/settings.json','utf8'))" 2>/dev/null || bad=$((bad+1)); done; echo "손상 횟수=$bad"
ls -la .issue .git/samsara/locks | grep -v "^total"
echo "남은 lock 으로 다음 실행:"; run node $IS base --set final; run node $IS doctor --offline
