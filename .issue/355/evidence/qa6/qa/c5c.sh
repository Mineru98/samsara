#!/usr/bin/env bash
. "$(dirname "$0")/common.sh"
mkdir -p $HOME/.issue/locks; chmod 500 $HOME/.issue
for v in NEW; do R=$REPO
 for a in detect status "config set terminals bash" "config get terminals" plan login; do
  out=$(python3 $R/skills/gh-setup/scripts/gh_env.py $a 2>&1 </dev/null); rc=$?
  echo "[$v py] $a -> exit=$rc Traceback줄=$(printf '%s\n' "$out" | grep -c '^Traceback') 마지막줄=$(printf '%s\n' "$out" | tail -1 | cut -c1-160)"
 done
 for a in detect status "config set terminals bash"; do
  out=$(node $R/skills/gh-setup/scripts/gh-env.mjs $a 2>&1 </dev/null); rc=$?
  echo "[$v node] $a -> exit=$rc 스택줄=$(printf '%s\n' "$out" | grep -c '^    at ') 첫줄=$(printf '%s\n' "$out" | head -1 | cut -c1-120)"
 done
done
chmod 700 $HOME/.issue
