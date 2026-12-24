#!/usr/bin/env bash
# Pick the launcher for a merge tab by rung and Codex usage.
# usage: [ORCH=codex] merge-launch.sh <rung 1..> <issue numbers...>
# prints: LADDER=cx|cc  RUNG=<n>  LAUNCH=<shell command>  PROMPT=<first prompt>   (or EXHAUSTED=1)
#   ORCH=codex: Codex-only ladder, no cc fallback; LOW_USAGE=1 when usage is under 20% or unknown -> ask the user first
#   With a session.merge setting the ladder is that one command (RUNG=1/1, then EXHAUSTED=1), whatever the usage; only ORCH=codex keeps LOW_USAGE for cx (#621).
set -euo pipefail
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: [ORCH=codex] merge-launch.sh <rung 1..> <issue numbers...>" "  merge tab 의 실행 명령을 rung 과 Codex 사용량으로 고른다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
case $1 in -h|--help) usage;; esac
[ $# -ge 2 ] || usage "rung 과 이슈 번호가 함께 필요하다: $(shown "$1")"
[[ $1 =~ ^[0-9]{1,9}$ ]] && [ "$1" -ge 1 ] || usage "rung 은 1 이상의 정수다: $(shown "$1")"
RUNG=$((10#$1)); shift
for a in "$@"; do [[ $a =~ ^[0-9]{1,9}$ ]] && [ "$a" -ge 1 ] || usage "이슈 번호는 1 이상의 정수다: $(shown "$a")"; done
ISSUES=$(printf '#%s ' "$@"); ISSUES=${ISSUES% }
HERE=$(cd "$(dirname "$0")" && pwd)
REM=$(python3 "$HERE/codex-usage.py" | sed -n 's/^REMAINING=\([0-9a-z]*\).*/\1/p')
REM=${REM:-unknown}
CX=( "cx --model gpt-6.1-terra -c model_reasoning_effort=high"
     "cx --model gpt-6.1-sol -c model_reasoning_effort=medium"
     "cx --model gpt-6.1-sol -c model_reasoning_effort=high"
     "cx --model gpt-6-astra -c model_reasoning_effort=low"
     "cx --model gpt-6-astra -c model_reasoning_effort=medium" )
CC=( "cc --mode=dev --model=opus --effort=high"
     "cc --mode=dev --model=fable" )
CONFIGURED=$(node "$HERE/session-launch.mjs" launch merge) || exit 1
NOCI=$(node "$HERE/session-launch.mjs" no-ci) || exit 1
CI=" 이 저장소는 GitHub CI 가 없다(check 0개는 실패가 아니라 검사 없음). CI 대신 이슈 증거와 base-tree 통합 테스트를 게이트로 쓴다."
[ "$NOCI" != false ] || CI=
CXP="\$issue-merge $ISSUES —$CI 보정 push 와 PR 별 merge 는 승인을 물어라."
if [ -n "$CONFIGURED" ]; then
  L=${CONFIGURED%% *}; LIST=("$CONFIGURED")
  if [ "$L" = cx ]; then PROMPT=$CXP; else PROMPT="/issue-merge $ISSUES"; fi
  if [ "${ORCH:-}" = codex ] && [ "$L" = cx ] && { [ "$REM" = unknown ] || [ "$REM" -lt 20 ]; }; then echo "LOW_USAGE=1 LADDER=$L CODEX_REMAINING=$REM"; exit 0; fi
elif [ "${ORCH:-}" = codex ]; then
  L=cx; LIST=("${CX[@]}"); PROMPT=$CXP
  if [ "$REM" = unknown ] || [ "$REM" -lt 20 ]; then echo "LOW_USAGE=1 LADDER=$L CODEX_REMAINING=$REM"; exit 0; fi
elif [ "$REM" != unknown ] && [ "$REM" -ge 20 ]; then
  L=cx; LIST=("${CX[@]}"); PROMPT=$CXP
else
  L=cc; LIST=("${CC[@]}"); PROMPT="/issue-merge $ISSUES"
fi
if [ "$RUNG" -gt "${#LIST[@]}" ]; then echo "EXHAUSTED=1 LADDER=$L CODEX_REMAINING=$REM"; exit 0; fi
PROMPT="$PROMPT — herdr 배치 참고 리뷰 표는 issue-merge references/verify-and-close.md의 herdr 배치 참고 표시 절차를 따른다."
if [ -n "${REVIEW_CLAIM_FILE:-}" ] && [ -n "${REVIEW_EXPECTED_FILE:-}" ]; then
  for file in "$REVIEW_CLAIM_FILE" "$REVIEW_EXPECTED_FILE"; do
    [[ $file =~ ^/[A-Za-z0-9_./-]+$ ]] && [ -f "$file" ] && [ -r "$file" ] || usage "참고 파일은 읽을 수 있는 절대 경로여야 한다"
  done
  PROMPT="$PROMPT schedule --claim 응답 파일은 $REVIEW_CLAIM_FILE 이고 독립 기대 배치 파일은 $REVIEW_EXPECTED_FILE 이다. 두 파일은 참고 표시 전용이며 merge 대상을 추가하지 않는다."
else
  PROMPT="$PROMPT claim 응답이 전달되지 않아 승인표 밖 배치 PR 범위는 미확인이다."
fi
echo "LADDER=$L"; echo "RUNG=$RUNG/${#LIST[@]}"; echo "CODEX_REMAINING=$REM"
echo "LAUNCH=${LIST[$((RUNG-1))]}"; echo "PROMPT=$PROMPT"
