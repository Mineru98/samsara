#!/usr/bin/env bash
# Auto-answer routine, verified screens for each agent; print the rest for the orchestrator.
#   - issue-end 10 "PR 생성" with cursor on "1. 만든다"  → enter
#   - issue-end 11 "다음 행동" (PR 까지 끝남)            → end-tab.sh (종료 + tab 정리); NEEDS when it fails
#   - issue-merge 6 일괄 승인, cursor on "1. 전부 승인"   → enter, only when every MERGE-BATCH line passes batch_mismatch
# Anything else blocked/done/idle is printed as NEEDS <agent> with the screen tail.
# usage: handle.sh <agent>...
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: handle.sh <agent-name>..." "  agent 마다 검증된 일상 화면에 자동으로 답하고, 나머지는 NEEDS <agent> 로 출력한다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
for a in "$@"; do case $a in -h|--help) usage;; -*) usage "알 수 없는 옵션: $(shown "$a")";; '') usage "agent 이름에 값이 필요하다";; esac; done
H=$(cd "$(dirname "$0")" && pwd)

# Same checks as SKILL.md "issue-merge 6단계 일괄 승인". Prints the first mismatch, nothing when all pass.
# Reads only the MERGE-BATCH lines (issue-merge verify-and-close.md 1절); free text and the table are ignored.
# The question's "head 로 N개" is the scope 전부 승인 merges, so the pr= lines must number exactly N.
# merge_issues come from the agent name merge-<N>-<M>.
batch_mismatch() {
  local a=$1 scr=$2 issues rows want n seen=" " prs=" " pr sha pf ci cr v iss wt whead dirty
  issues=" $(echo "$a" | grep -oE '[0-9]+' | tr '\n' ' ')"
  # Only the block right above the last question counts. Between them Claude Code may draw blank lines,
  # then a ─ rule with the ☐ header chip under it and the question's own "issue-merge 6단계" first line.
  rows=$(echo "$scr" | awk '
    function blank(i) { return s[i] ~ /^[ \t]*$/ }
    function rule(i) { return s[i] ~ /^[ \t]*(─|━|═|-)+[ \t]*$/ }
    function chip(i) { return s[i] ~ /^[ \t]*(☐|☒|✔) / }
    { s[NR] = $0 }
    /head 로 [0-9]+개/ { qn++; q = NR }
    index($0, "MERGE-BATCH") == 0 { next }
    { n++; l = $0; sub(/^[ \t]*((●|⏺)[ \t]+)?/, "", l); sub(/[ \t]+$/, "", l); mb[NR] = l }
    l ~ /^MERGE-BATCH pr=#[0-9]+ head=[0-9a-f]+ preflight=[a-z]+ ci=[a-z]+ critic=[a-z]+$/ {
      split(l, f, /[ =]/); h = f[5]
      if (length(h) >= 7 && length(h) <= 40) { pr[NR] = substr(f[3], 2) " " h " " f[7] " " f[9] " " f[11] "\n"; next } }
    l ~ /^MERGE-BATCH integration=[0-9]+\/[0-9]+$/ { split(l, f, /[=\/]/); it[NR] = f[2] + 0 == f[3] + 0 && f[3] + 0 > 0; next }
    { bad = l }
    END {
      e = q - 1; st = !(e in mb) && index(s[e], "issue-merge 6단계")
      if (st) e--
      while (e > 0 && blank(e)) e--
      if (chip(e) && rule(e - 1)) for (e -= 2; e > 0 && blank(e); e--) ;
      else if (st) e = q - 1
      for (b = e; b > 0 && (b in mb); b--) ;
      for (i in mb) if (i + 0 <= b || i + 0 > e) { outside = mb[i]; break }
      for (i = b + 1; i <= e; i++) { if (i in it) { itn++; ok = it[i] } out = out pr[i] }
      if (!n) print "!승인 근거 줄(MERGE-BATCH) 없음"
      else if (bad != "") print "!형식이 어긋난 승인 근거 줄: " bad
      else if (qn != 1) print "!issue-merge 6단계 질문(head 로 N개) " qn + 0 "개"
      else if (outside != "") print "!질문 바로 앞 블록 밖의 승인 근거 줄: " outside
      else if (itn != 1) print "!사전 통합 테스트 줄(MERGE-BATCH integration=) " itn + 0 "개"
      else if (!ok) print "!사전 통합 테스트가 N/N 통과가 아님"
      else if (out == "") print "!PR 줄(MERGE-BATCH pr=) 없음"
      else printf "%s", out }')
  case "$rows" in "!"*) echo "${rows#!}"; return;; esac
  want=$(echo "$scr" | grep -oE "head 로 [0-9]+개" | tail -1 | tr -dc 0-9)
  n=$(echo "$rows" | grep -c .)
  [ -n "$want" ] && [ "$n" = "$want" ] || { echo "MERGE-BATCH PR ${n}줄 ≠ 질문 ${want:-?}개"; return; }
  while read -r pr sha pf ci cr <&3; do
    case "$prs" in *" $pr "*) echo "PR #$pr 가 MERGE-BATCH 에 두 번 있음"; return;; esac; prs="$prs$pr "
    for _ in 1 2 3 4 5 6; do v=$(gh pr view "$pr" --json headRefOid,mergeable,mergeStateStatus,headRefName -q '"\(.headRefOid) \(.mergeable) \(.mergeStateStatus) \(.headRefName)"'); case "$v" in *UNKNOWN*) sleep 5;; *) break;; esac; done
    set -- $v; iss=$(echo "$4" | sed -nE 's#^[^/]+/([0-9]+)-.*#\1#p')
    wt=$(git worktree list --porcelain | awk -v b="refs/heads/$4" '$1=="worktree"{w=$2} $1=="branch"&&$2==b{print w}')
    whead=$(git -C "$wt" rev-parse HEAD 2>/dev/null); dirty=$(git -C "$wt" status --porcelain 2>/dev/null | grep -vc '^?? .issue/')
    case "$issues" in *" $iss "*) ;; *) echo "PR #$pr 이슈 ${iss:-?} 가 merge_issues($issues) 밖"; return;; esac
    case "$1" in "$sha"*) ;; *) echo "PR #$pr MERGE-BATCH head $sha ≠ PR head ${1:-?}"; return;; esac
    [ -n "$wt" ] || { echo "PR #$pr 브랜치 ${4:-?} 의 워크트리 없음"; return; }
    [ "$whead" = "$1" ] || { echo "PR #$pr 워크트리 HEAD ${whead:-없음} ≠ PR head $1"; return; }
    [ "$2 $3" = "MERGEABLE CLEAN" ] || { echo "PR #$pr $2 $3"; return; }
    [ "$dirty" = 0 ] || { echo "PR #$pr 워크트리 dirty=$dirty"; return; }
    case "$pf $ci $cr" in clean\ success\ proceed|clean\ none\ proceed|resolved\ success\ proceed|resolved\ none\ proceed) ;;
      *) echo "PR #$pr preflight=$pf CI=$ci critic=$cr"; return;; esac
    seen="$seen$iss "
  done 3<<< "$rows"
  for iss in $issues; do case "$seen" in *" $iss "*) ;; *) echo "merge_issues #$iss 의 PR 이 MERGE-BATCH 에 없음"; return;; esac; done
}

for a in "$@"; do
  s=$(shown "$a")
  st=$(herdr agent get "$a" 2>/dev/null | python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["agent"]["agent_status"])' 2>/dev/null || echo gone)
  case "$st" in blocked|done|idle) ;; *) echo "OK $s $st"; continue;; esac
  scr=$(herdr agent read "$a" --source visible 2>/dev/null); cur=$(echo "$scr" | grep "❯" | tail -1)
  if echo "$scr" | grep -q "issue-end 10단계" && echo "$cur" | grep -q "1. 만든다"; then
    herdr agent send-keys "$a" enter >/dev/null; echo "AUTO $s PR 생성 → 만든다"
  elif echo "$scr" | grep -q "issue-end 11단계" && echo "$scr" | grep -q "종료"; then
    if out=$("$H/end-tab.sh" "$a" 2>&1); then echo "AUTO $s $out"; else echo "NEEDS $s $out"; fi
  elif echo "$scr" | grep -q "issue-merge 6단계" && echo "$cur" | grep -q "1\. 전부 승인"; then
    bad=$(batch_mismatch "$a" "$scr")
    if [ -z "$bad" ]; then
      herdr agent send-keys "$a" enter >/dev/null; echo "AUTO $s issue-merge 전부 승인 (MERGE-BATCH 의 PR 전부 head·MERGEABLE CLEAN·preflight/CI/critic·통합 테스트 통과)"
      echo "참고: 아래는 merge tab 가시 화면이며 리뷰 내용은 재검증되지 않았다. 화면 밖 내용은 포함되지 않는다. 목록이 없거나 잘렸으면 확인 불가다."
      shown "$scr" | tr -d '\000-\010\013\014\016-\037\177'
      printf '\n'
    else
      echo "NEEDS $s 일괄 승인 기준 불일치: $bad"
      echo "참고: 아래는 merge tab 가시 화면이며 리뷰 내용은 재검증되지 않았다. 화면 밖 내용은 포함되지 않는다. 목록이 없거나 잘렸으면 확인 불가다."
      shown "$scr" | tr -d '\000-\010\013\014\016-\037\177'
    fi
  elif echo "$scr" | grep -q "issue-merge 6단계"; then
    echo "NEEDS $s $st"
    echo "참고: 아래는 merge tab 가시 화면이며 리뷰 내용은 재검증되지 않았다. 화면 밖 내용은 포함되지 않는다. 목록이 없거나 잘렸으면 확인 불가다."
    shown "$scr" | tr -d '\000-\010\013\014\016-\037\177'
  else
    echo "NEEDS $s $st"; echo "$scr" | grep -v "^\s*$" | tail -22
  fi
done
