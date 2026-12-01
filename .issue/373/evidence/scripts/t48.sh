#!/bin/bash
# t48.sh <shared 디렉터리>: T48 신호 테스트를 그대로, 그리고 입양 프로세스가 좀비를 거두지 않는 조건(subreaper 주입)에서 각 3회 돌린다
SRC=${1:?}; C=$(mktemp -d); trap 'rm -rf "${C:?}"' EXIT; cp -r "$SRC" "$C/shared"; cd "$C/shared"
P='T48 setup 프로세스가 신호로 끝나면'
for mode in plain subreaper; do for i in 1 2 3; do
  if [ $mode = plain ]; then run=(node); else run=(python3 -I /tmp/claude-1000/-home-mineru-Documents-Github-samsara/19003fe4-45c8-4bd4-acb4-2f12474b17f1/scratchpad/qa/subreaper.py node); fi
  echo -n "$mode run$i: "; TMPDIR=$C "${run[@]}" --test --test-name-pattern="$P" worktree-environment.test.mjs 2>&1 | grep -E "^ℹ (pass|fail)|AssertionError" | tr '\n' ' '; echo
done; done
