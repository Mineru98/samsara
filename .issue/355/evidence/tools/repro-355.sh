#!/bin/bash
# #355 보조 재현. QA 스크립트(qa-edge·qa-sec 사본)가 다루지 않는 경우를 한 번에 돌린다.
# 사용: repro-355.sh <S>   ($S/repo 에 대상 커밋 clone, $S/schedbin/gh 에 가짜 gh 가 있어야 한다)
S=$1; E=$(cd "$(dirname "$0")" && pwd); K=$S/repo/skills
IS=$K/issue-start/scripts/issue-start.mjs; IM=$K/issue-merge/scripts/issue-merge.mjs; IC=$K/issue-create/scripts/issue-create.mjs
run(){ echo "\$ ${*#$S/repo/skills/}"; "$@" 2>&1 | head -${N:-8} | sed "s#$S#\$S#g" | cut -c1-220; echo "  → exit=${PIPESTATUS[0]}"; }

echo "#### D37 저장소 설정의 provider.github 무시 경고 횟수 (명령별 stderr 줄 수)"
bash $E/qa-edge/fixture.sh $S r37; D=$S/fx/r37; export HOME=$D/home; cd $D/repo
echo '{"git":{"baseBranch":"main"},"provider":{"github":{"host":"x"}}}' > .issue/settings.json
for c in "$IS doctor" "$IS overview 129" "$IM inventory" "$IC mode" "$IS fetch 129 --no-status"; do
  n=$(PATH=$S/schedbin:$PATH node $c 2>&1 >/dev/null | grep -c '는 읽지 않습니다')
  echo "${c#$S/repo/skills/} → 경고 ${n}회"
done

echo "#### D38 저장소 설정 상위 키 타입 오류"
echo '{"worktree":"sibling"}' > $HOME/.issue/settings.json
echo '{"git":{"baseBranch":"main"},"worktree":"children"}' > .issue/settings.json
run node $IS worktree 51 --slug e --dry-run
echo '{"git":{"baseBranch":123}}' > .issue/settings.json
echo '{"worktree":{"layout":"sibling"}}' > $HOME/.issue/settings.json
run node $IS base
run node $IS doctor --offline

echo "#### D36 overview 가 손상된 scheduler 파일을 표시하는가"
echo '{"git":{"baseBranch":"main"}}' > .issue/settings.json
mkdir -p .git/samsara/scheduler; printf '{"schemaVersion":' > .git/samsara/scheduler/deadbeefdeadbeef.json
N=30 run node $IS overview 129 --offline
rm -rf .git/samsara/scheduler

echo "#### D40 journal 디렉터리가 dangling symlink 일 때 worktree 생성"
mkdir -p .git/samsara; rm -rf .git/samsara/journal; ln -s /nonexistent-355 .git/samsara/journal
run node $IS worktree 129 --slug x --no-status
rm .git/samsara/journal

echo "#### D40 journal 파일 하나를 읽을 수 없을 때 operations (코드 중복 표기)"
node $IS worktree 129 --slug y --no-status >/dev/null 2>&1
F=$(ls .git/samsara/journal/*.json | head -1); chmod 000 "$F"
run node $IS operations
run node $IS doctor --offline
chmod 600 "$F"

echo "#### D40 없는 --batch-file"
run node $IM approve --operation pr-merge --batch-file /nonexistent-355

echo "#### D40 사용자 설정 lock 폴더가 링크 루프일 때 gh-env config set (f3-loop)"
H=$S/fx/r40-loop; rm -rf "${H:?}"; mkdir -p $H/.issue; ln -s $H/.issue/locks $H/.issue/locks
HOME=$H N=12 run node $K/gh-setup/scripts/gh-env.mjs config set worktree.layout sibling
