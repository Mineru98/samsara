#!/bin/bash
case "$PWD/" in /home/mineru/Documents/Github/samsara/*) echo "cwd 가드: 메인 체크아웃 안에서는 실행하지 않는다: $PWD"; exit 90;; esac
# 사용: m02-t48-rate.sh <repo> <라운드> <라운드당 횟수> <CPU 루프 수>
R=$1; ROUNDS=$2; N=$3; BURN=$4
case "$(cd "$R" 2>/dev/null && pwd -P)/" in /home/mineru/Documents/Github/samsara/*|/) echo "대상 가드: 메인 체크아웃은 대상으로 쓰지 않는다: $R"; exit 90;; esac
cd "$R" || exit 91
H=$(mktemp -d /tmp/claude-1000/m02-home.XXXX) || exit 92
export HOME="$H"
export TMPDIR="$H/tmp"; mkdir -p "$TMPDIR" || exit 92
PIDS=()
cleanup() { [ ${#PIDS[@]} -gt 0 ] && kill "${PIDS[@]}" 2>/dev/null; wait "${PIDS[@]}" 2>/dev/null; rm -rf "${H:?}"; }
trap cleanup EXIT
for _ in $(seq 1 "$BURN"); do bash -c 'while :; do :; done' & PIDS+=($!); done
[ "$BURN" -gt 0 ] && sleep 15
echo "# $(date -Is) repo=$R sha=$(git rev-parse --short HEAD) dirty=$(git status --short -- tools | wc -l) burners=$BURN rounds=$ROUNDS n=$N"
total=0
for r in $(seq 1 "$ROUNDS"); do
  f=0
  for i in $(seq 1 "$N"); do
    node --test --test-name-pattern='T48 setup 프로세스가 신호로' tools/shared/worktree-environment.test.mjs > "$H/run.log" 2>&1 || { f=$((f+1)); grep -m3 -E 'AssertionError|not ok' "$H/run.log" | sed "s/^/  round$r#$i /"; }
  done
  total=$((total+f))
  echo "round=$r n=$N fail=$f load=$(cut -d' ' -f1 /proc/loadavg)"
done
echo "TOTAL n=$((ROUNDS*N)) fail=$total residue=$(ls "$TMPDIR" | wc -l)"
