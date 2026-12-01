#!/bin/bash
# S43 #355 링크 루프·안전하지 않은 lock 경로. 판정: ELOOP/lstat 원문 0, 스택 0, 코드가 있는 한 줄 오류, 정상 symlink(~/.issue → 실제 폴더)는 계속 동작
S=$1; E=$(dirname $0); K=$S/repo/skills; IS=$K/issue-start/scripts/issue-start.mjs
export GIT_AUTHOR_NAME=q GIT_AUTHOR_EMAIL=q@q GIT_COMMITTER_NAME=q GIT_COMMITTER_EMAIL=q@q PATH=$S/fakebin:$PATH FAKE_GH_MODE=emptyarr
mk(){ bash $E/fixture.sh $S s43 >/dev/null; D=$S/fx/s43; export HOME=$D/home; cd $D/repo; }
chk(){ local label=$1; shift; local out rc; out=$(timeout 30 "$@" 2>&1 </dev/null); rc=$?
  printf '[%s] rc=%s eloop=%s stack=%s undefined=%s | %s\n' "$label" $rc "$(echo "$out" | grep -ciE 'ELOOP|lstat|too many symbolic')" "$(echo "$out" | grep -c '^    at \|node:internal')" "$(echo "$out" | grep -c undefined)" "$(echo "$out" | head -3 | tr '\n' '~' | sed "s#$S#\$S#g" | cut -c1-330)"; }
echo "######## 1. ~/.issue 가 자기 자신을 가리키는 링크 루프"
mk; rm -rf "${HOME:?}/.issue"; ln -s $HOME/.issue $HOME/.issue
for c in operations doctor "doctor --offline" "doctor --offline --json" locks "locks --json" queue worktrees agents overview "overview --offline" "operations --json"; do chk "loop-home $c" node $IS $c; done
chk "loop-home worktree 129 --dry-run" node $IS worktree 129 --slug x --no-status --dry-run
chk "loop-home worktree 129" node $IS worktree 129 --slug x --no-status
echo "  worktree 생성 수: $(git worktree list | wc -l) (1 이어야 함)"
chk "loop-home base" node $IS base
chk "loop-home evidence-init" node $IS evidence-init 129
chk "loop-home merge candidates" node $K/issue-merge/scripts/issue-merge.mjs candidates --base main
chk "loop-home merge inventory" node $K/issue-merge/scripts/issue-merge.mjs inventory
chk "loop-home merge ci" node $K/issue-merge/scripts/issue-merge.mjs ci
chk "loop-home merge locks?" node $K/issue-merge/scripts/issue-merge.mjs queue
chk "loop-home end context" node $K/issue-end/scripts/issue-end.mjs context --issue 129
chk "loop-home create labels" node $K/issue-create/scripts/issue-create.mjs labels
chk "loop-home version current" node $K/issue-version/scripts/issue-version.mjs current
chk "loop-home gh-env detect(node)" node $K/gh-setup/scripts/gh-env.mjs detect
chk "loop-home gh-env detect(py)" python3 $K/gh-setup/scripts/gh_env.py detect
chk "loop-home gh-env config set" node $K/gh-setup/scripts/gh-env.mjs config set terminals iterm
echo "######## 2. ~/.issue → 실제 다른 폴더 (dotfiles 식 정상 symlink): 계속 동작해야 한다"
mk; mv $HOME/.issue $D/real-issue; ln -s $D/real-issue $HOME/.issue
for c in operations "doctor --offline" locks queue; do chk "okln $c" node $IS $c; done
chk "okln base --set" node $IS base --set main
echo "  링크 유지: $(readlink $HOME/.issue | sed "s#$S#\$S#") / settings: $(cat $D/real-issue/settings.json | head -c 120)"
echo "######## 3. ~/.issue/locks 가 루프 / 존재하지 않는 대상(dangling)"
mk; ln -s $HOME/.issue/locks $HOME/.issue/locks
for c in "doctor --offline" locks operations; do chk "locksloop $c" node $IS $c; done
chk "locksloop worktree 129 (사용자 범위 lock 필요?)" node $IS base --set main
mk; ln -s $D/nonexistent $HOME/.issue/locks
for c in "doctor --offline" locks operations; do chk "locks-dangling $c" node $IS $c; done
echo "######## 4. 저장소 .git/samsara 계열 루프"
mk; mkdir -p .git/samsara; ln -s $PWD/.git/samsara/locks .git/samsara/locks
for c in "doctor --offline" locks operations queue; do chk "repo-locks-loop $c" node $IS $c; done
chk "repo-locks-loop worktree 129" node $IS worktree 129 --slug x --no-status
echo "  worktree 수: $(git worktree list | wc -l)"
chk "repo-locks-loop merge close" node $K/issue-merge/scripts/issue-merge.mjs close --issue 129 --no-status --integration passed
mk; mkdir -p .git/samsara; ln -s $PWD/.git/samsara/journal .git/samsara/journal
for c in "doctor --offline" operations; do chk "journal-loop $c" node $IS $c; done
mk; rm -rf .git/samsara; ln -s $PWD/.git/samsara .git/samsara
for c in "doctor --offline" operations locks; do chk "samsara-loop $c" node $IS $c; done
echo "######## 5. 저장소 lock 파일이 symlink (정상 파일 하나와 같이)"
mk; mkdir -p .git/samsara/locks $D/elsewhere; printf '{"version":2,"scope":"issue","id":"8","pid":1,"thread":0,"host":"other-host","startToken":"x","acquiredAt":"2026-12-01T00:00:00.000Z","token":"t8"}' > $D/elsewhere/issue-8.lock
ln -s $D/elsewhere/issue-8.lock .git/samsara/locks/issue-8.lock; ln -s $PWD/.git/samsara/locks/self.lock .git/samsara/locks/self.lock
for c in "doctor --offline" "doctor --offline --json" locks operations; do chk "lockfile-symlink $c" node $IS $c; done
echo "  원본 lock 파일 변동 없음: $(sha256sum $D/elsewhere/issue-8.lock | cut -c1-12)"
echo "######## 6. 사용자 범위 lock 폴더가 파일(디렉터리 아님) / 다른 사용자 소유는 시뮬레이션 불가"
mk; rm -rf "${HOME:?}"/.issue/locks; : > $HOME/.issue/locks
for c in "doctor --offline" locks operations; do chk "locks-isfile $c" node $IS $c; done
echo "######## 7. 사용법 오류 형태 유지(루프 HOME)"
mk; rm -rf "${HOME:?}/.issue"; ln -s $HOME/.issue $HOME/.issue
chk "loop-home locks --bogus" node $IS locks --bogus
chk "loop-home doctor --json (stdout 만)" bash -c "node $IS doctor --offline --json 2>/dev/null | head -c 300"
