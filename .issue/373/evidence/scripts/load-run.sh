#!/bin/bash
# run.sh suite|vd: load 40 이상을 만든 상태에서 전체 묶음 3회 또는 verify-distribution 3회. 부하 프로세스는 자기 PID 로만 정리한다
L=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/19003fe4-45c8-4bd4-acb4-2f12474b17f1/scratchpad/load; R=/home/mineru/Documents/Github/samsara-issue-373; pids=()
for i in $(seq 1 36); do node -e 'for(;;);' & pids+=($!); done
cleanup(){ kill "${pids[@]}" 2>/dev/null; wait "${pids[@]}" 2>/dev/null; }; trap cleanup EXIT
until awk '{exit !($1>=40)}' /proc/loadavg; do sleep 5; done
if [ "$1" = suite ]; then for i in 1 2 3; do echo "### suite run$i"; bash $L/12-full-suite.sh $R $L/sb$i; done; fi
if [ "$1" = vd ]; then for i in 1 2 3; do s=$(date +%s); l0=$(cut -d' ' -f1-3 /proc/loadavg)
  (cd $R; mkdir -p $L/vd-home $L/vd-tmp; HOME=$L/vd-home TMPDIR=$L/vd-tmp NO_COLOR=1 TERM=dumb timeout 900 node scripts/verify-distribution.mjs > $L/verify-dist-run$i.out 2> $L/verify-dist-run$i.err < /dev/null)
  echo "verify-dist run$i rc=$? seconds=$(($(date +%s)-s)) load_start=$l0 load_end=$(cut -d' ' -f1-3 /proc/loadavg)"; done; fi
