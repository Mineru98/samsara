# #355: ~/.issue 링크 루프·안전하지 않은 lock 경로. 새 SHA(REPO)와 이전 SHA(OLD) 비교.
. "$(dirname "$0")/env.sh"; mkenv c4a
OLD=${OLD:-$(dirname $REPO)/repo-old}
cd $WORK
mkdir -p $HOME/.issue; echo '{"worktree":{"layout":"sibling"}}' > $HOME/.issue/settings.json
A=--allow-pending-predecessors
runboth() { # runboth <label> <args...>
  l=$1; shift
  for v in NEW OLD; do
    [ $v = NEW ] && R=$REPO || R=$OLD
    out=$(timeout 60 node $R/skills/issue-start/scripts/issue-start.mjs "$@" 2>$SD/err); rc=$?
    echo "--- [$v] $l :: issue-start $* -> exit=$rc stdout_bytes=${#out} stderr_bytes=$(wc -c <$SD/err)"
    printf '%s\n' "$out" | head -${HL:-6} | sed 's/^/  out| /'
    head -${HL:-6} $SD/err | sed 's/^/  err| /'
    if grep -qE 'ELOOP|lstat|node:internal|    at ' <(printf '%s\n' "$out"; cat $SD/err); then echo "  !! RAW-NODE-ERROR-LEAK"; fi
  done
}
echo "=== A. ~/.issue 가 자기 자신을 가리키는 링크 루프"
rm -rf "${HOME:?}"/.issue; ln -s $HOME/.issue $HOME/.issue
for c in operations "operations --json" locks "locks --json" queue agents worktrees "doctor --offline" "doctor --offline --json" "overview 5 --offline" "worktree 5 --slug x $A" "worktree 5 --slug x $A --dry-run" status; do runboth loop $c; done
echo "--- gh-env (node/py) on loop"
node $REPO/skills/gh-setup/scripts/gh-env.mjs config get downloaders; echo "gh-env.mjs exit=$?"
python3 $REPO/skills/gh-setup/scripts/gh_env.py config get downloaders 2>&1 | head -4; echo "gh_env.py exit=${PIPESTATUS[0]}"
rm "${HOME:?}"/.issue; mkdir -p $HOME/.issue; echo '{"worktree":{"layout":"sibling"}}' > $HOME/.issue/settings.json

echo "=== B. ~/.issue/locks 가 바깥 폴더로의 symlink"
mkdir -p $SD/other-locks; ln -s $SD/other-locks $HOME/.issue/locks
for c in operations "operations --json" locks "doctor --offline" "doctor --offline --json" "overview 5 --offline" "worktree 6 --slug y $A"; do runboth home-locks-symlink $c; done
rm "${HOME:?}"/.issue/locks

echo "=== C. 저장소 범위 .git/samsara/locks 가 symlink"
mkdir -p .git/samsara; mv .git/samsara/locks $SD/rl-bak 2>/dev/null; ln -s $SD/other-locks .git/samsara/locks
for c in operations locks "doctor --offline" "worktree 7 --slug z $A"; do runboth repo-locks-symlink $c; done
rm .git/samsara/locks; [ -e $SD/rl-bak ] && mv $SD/rl-bak .git/samsara/locks

echo "=== D. lock 파일 자체가 symlink (전역 lock 폴더는 정상)"
mkdir -p $HOME/.issue/locks; chmod 700 $HOME/.issue/locks; echo '{"pid":1}' > $SD/target.json
ln -s $SD/target.json $HOME/.issue/locks/user-settings.lock
for c in locks "operations" "doctor --offline" "doctor --offline --json"; do runboth lockfile-symlink $c; done
ls -la $HOME/.issue/locks | tail -2; cat $SD/target.json
rm "${HOME:?}"/.issue/locks/user-settings.lock

echo "=== E. 정상 상태 대조(회귀 없음)"
for c in operations locks "doctor --offline" "operations --json"; do HL=4 runboth clean $c; done
echo "=== F. 링크 루프 중 쓰기 명령(실제 settings 쓰기)이 파일을 만들지 않는지"
rm -rf "${HOME:?}"/.issue; ln -s $HOME/.issue $HOME/.issue
issue base --default main; echo "base --default exit=$?"
ls -la $HOME | head
