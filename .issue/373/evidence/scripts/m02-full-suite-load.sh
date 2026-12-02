#!/bin/bash
case "$PWD/" in /home/mineru/Documents/Github/samsara/*) echo "cwd 가드: 메인 체크아웃 안에서는 실행하지 않는다: $PWD"; exit 90;; esac
# 사용: m02-full-suite-load.sh <repo> <연속 횟수> <CPU 루프 수>
# qa-perf-evidence/12-full-suite.sh·25-load-runs.sh 와 같은 조건: 빈 HOME, 저장소 밖 TMPDIR, --test-concurrency=4, 각 회차 시작 load 40 이상.
R=$1; N=$2; BURN=$3
case "$(cd "$R" 2>/dev/null && pwd -P)/" in /home/mineru/Documents/Github/samsara/*|/) echo "대상 가드: $R"; exit 90;; esac
cd "$R" || exit 91
H=$(mktemp -d /tmp/claude-1000/m02-suite.XXXX) || exit 92
export HOME="$H/home" GIT_CONFIG_NOSYSTEM=1; mkdir -p "$HOME" || exit 92
PIDS=()
cleanup() { [ ${#PIDS[@]} -gt 0 ] && kill "${PIDS[@]}" 2>/dev/null; wait "${PIDS[@]}" 2>/dev/null; rm -rf "${H:?}"; }
trap cleanup EXIT
for _ in $(seq 1 "$BURN"); do bash -c 'while :; do :; done' & PIDS+=($!); done
load() { cut -d' ' -f1 /proc/loadavg; }
for _ in $(seq 1 60); do awk -v l="$(load)" 'BEGIN{exit !(l>=40)}' && break; sleep 5; done
echo "# $(date -Is) repo=$R sha=$(git rev-parse --short HEAD) dirty_tracked=$(git status --short --untracked-files=no | wc -l) burners=$BURN files=$(git ls-files '*.test.mjs' | wc -l)"
fails=0
for r in $(seq 1 "$N"); do
  export TMPDIR="$H/tmp-$r"; mkdir -p "$TMPDIR"
  ls1=$(load)
  s=$(date +%s)
  node --test --test-concurrency=4 $(git ls-files '*.test.mjs') > "$H/suite-$r.log" 2>&1; c=$?
  echo "run=$r load-start=$ls1 exit=$c elapsed=$(( $(date +%s)-s ))s load-end=$(load) residue=$(ls "$TMPDIR" | wc -l)"
  grep -E '^ℹ (tests|pass|fail|cancelled|skipped)' "$H/suite-$r.log" | tr '\n' ' '; echo
  grep -E '^\s*not ok' "$H/suite-$r.log" | head -10
  awk -v l="$ls1" 'BEGIN{exit !(l>=40)}' || echo "경고: run=$r 시작 load 가 40 미만"
  [ "$c" -eq 0 ] || fails=$((fails+1))
done
echo "TOTAL runs=$N failed_runs=$fails"
