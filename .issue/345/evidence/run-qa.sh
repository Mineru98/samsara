#!/usr/bin/env bash
# QA cycle-1 의 sec-01·sec-02·sec-16 과 explore I3 를 한 저장소 사본에 대해 돌린다. usage: run-qa.sh <repo> <workdir>
set -u; REPO=$1; W=$2; HERE=$(cd "$(dirname "$0")" && pwd); QA=/home/mineru/.issue/orch/samsara-0.4/qa/0.4.0/cycle-1/qa-sec-evidence
echo "### REPO=$REPO HEAD=$(git -C "$REPO" rev-parse --short HEAD) dirty=$(git -C "$REPO" status --porcelain -- ':!.issue' | wc -l)"
echo "##### sec-01"; bash "$QA/sec-01-secret-scan.sh" "$REPO" "$W/s1" 2>&1
echo "##### sec-02"; bash "$QA/sec-02-inscope-secret-bypass.sh" "$REPO" "$W/s2" 2>&1
echo "##### sec-16"; bash "$QA/sec-16-gitleaks-path.sh" "$REPO" "$W/s16" 2>&1
echo "##### explore-I3"; bash "$HERE/repro-i3-empty-staged.sh" "$REPO" "$W/i3" 2>&1
echo "##### D06"; bash "$HERE/repro-d06-sensitive-names.sh" "$REPO" "$W/d06" 2>&1
