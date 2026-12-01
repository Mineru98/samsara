#!/bin/sh
# scripts/parallel-worktree-recovery.test.mjs 를 N 번 돌려 회차별 pass/fail 을 남긴다. 실패한 회차는 출력 전체를 남긴다.
# 사용: sh repeat-parallel-tests.sh <N> <out-dir>
n=$1; out=$2; mkdir -p "$out"; : > "$out/summary.txt"
i=1
while [ "$i" -le "$n" ]; do
  node --test scripts/parallel-worktree-recovery.test.mjs > "$out/run.txt" 2>&1
  code=$?
  t05=$(grep -c '^✔ T05 \[native\]' "$out/run.txt")
  echo "run $i exit=$code $(grep -E '^ℹ (pass|fail|skipped)' "$out/run.txt" | tr '\n' ' ') t05_native_pass=$t05" >> "$out/summary.txt"
  [ "$code" -ne 0 ] && cp "$out/run.txt" "$out/fail-run-$i.txt"
  i=$((i+1))
done
rm -f "$out/run.txt"
