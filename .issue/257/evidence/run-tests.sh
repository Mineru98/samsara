#!/usr/bin/env bash
# 저장소의 모든 *.test.mjs(git ls-files)를 node --test 로 돌리고 파일별 결과와 합계를 남긴다.
# usage: run-tests.sh <출력 파일>
set -uo pipefail
out=$1
cd "$(git rev-parse --show-toplevel)" || exit 2
mapfile -t files < <(git ls-files '*.test.mjs')
{
  echo "# $(git rev-parse --short HEAD)$( [ -n "$(git status --porcelain -- skills tools scripts)" ] && echo ' (작업 트리 변경 포함)') · node $(node --version) · 파일 ${#files[@]}개 · $(date -u '+%F %T') UTC"
  node --test --test-reporter=tap "${files[@]}" 2>&1 | grep -E '^(not ok|# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms))|^# Subtest' | grep -vE '^# Subtest' 
  echo "exit=${PIPESTATUS[0]}"
} > "$out"
