#!/bin/bash
case "$PWD/" in /home/mineru/Documents/Github/samsara/*) echo "cwd 가드: 메인 체크아웃 안에서는 실행하지 않는다: $PWD"; exit 90;; esac
# 사용: m02-t48-probe.sh <계측 사본 폴더(tools/shared 를 담은)> <횟수> <CPU 루프 수> <로그 파일>
# 계측 사본은 runHookCommand 의 신호 처리 시각과 실패 순간 hook pid 의 /proc 상태를 PROBE_LOG 에 남긴다.
D=$1; N=$2; BURN=$3; OUT=$4
case "$(cd "$D" 2>/dev/null && pwd -P)/" in /home/mineru/Documents/Github/samsara/*|/) echo "대상 가드: $D"; exit 90;; esac
cd "$D" || exit 91
H=$(mktemp -d /tmp/claude-1000/m02-probe.XXXX) || exit 92
export HOME="$H"
export TMPDIR="$H/tmp"; mkdir -p "$TMPDIR" || exit 92
PIDS=()
cleanup() { [ ${#PIDS[@]} -gt 0 ] && kill "${PIDS[@]}" 2>/dev/null; wait "${PIDS[@]}" 2>/dev/null; rm -rf "${H:?}"; }
trap cleanup EXIT
for _ in $(seq 1 "$BURN"); do bash -c 'while :; do :; done' & PIDS+=($!); done
[ "$BURN" -gt 0 ] && sleep 15
: > "$OUT"
f=0
for i in $(seq 1 "$N"); do
  export PROBE_LOG="$H/probe-$i.log"
  if ! node --test --test-name-pattern='T48 setup 프로세스가 신호로' tools/shared/worktree-environment.test.mjs > "$H/run.log" 2>&1; then
    f=$((f+1)); { echo "== run $i FAIL"; cat "$PROBE_LOG"; } >> "$OUT"
  elif [ "$i" -le 3 ]; then { echo "== run $i pass (표본)"; cat "$PROBE_LOG"; } >> "$OUT"; fi
done
echo "TOTAL n=$N fail=$f load=$(cut -d' ' -f1 /proc/loadavg)" | tee -a "$OUT"
