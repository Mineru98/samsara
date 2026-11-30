#!/usr/bin/env bash
# Auto-answer routine, verified screens for each agent; print the rest for the orchestrator.
#   - issue-end 10 "PR 생성" with cursor on "1. 만든다"  → enter
#   - issue-end 11 "다음 행동" (PR 까지 끝남)            → end-tab.sh (종료 + tab close)
#   - issue-merge 6 일괄 승인, cursor on "1. 전부 승인"   → enter, only when every PR in the table passes batch_mismatch
# Anything else blocked/done/idle is printed as NEEDS <agent> with the screen tail.
# usage: handle.sh <agent>...
H=$(cd "$(dirname "$0")" && pwd)

# Same checks as SKILL.md "issue-merge 6단계 일괄 승인". Prints the first mismatch, nothing when all pass.
# merge_issues come from the agent name merge-<N>-<M>.
batch_mismatch() {
  local a=$1 scr=$2 issues want rows n seen=" " prs=" " pr sha pf ci cr v iss wt whead dirty
  issues=" $(echo "$a" | grep -oE '[0-9]+' | tr '\n' ' ')"
  case $(echo "$scr" | awk '(/통합 ?테스트/ || tolower($0) ~ /integration/) && (/실패|미통과|미실행|오류|에러|중단|생략|건너|보류/ || tolower($0) ~ /fail|error|skip/) { bad = 1 }
    /사전 통합 테스트/ { if (match($0, /사전 통합 테스트[ \t:·-]*[0-9]+ *\/ *[0-9]+ *(개)? *통과[ \t]*$/)) {
      r = substr($0, RSTART); gsub(/[^0-9\/]/, "", r); split(r, n, "/"); if (n[1] == n[2] && n[1] + 0 > 0) ok = 1; else bad = 1 } else bad = 1 }
    END { print bad ? "bad" : ok ? "ok" : "none" }') in
    bad) echo "사전 통합 테스트 보고가 N/N 통과가 아님"; return;; none) echo "사전 통합 테스트 보고 없음"; return;; esac
  want=$(echo "$scr" | grep -oE "head 로 [0-9]+개" | tail -1 | tr -dc 0-9)
  rows=$(echo "$scr" | sed 's/│/|/g' | awk -F'|' '
    /head SHA/ { t = 1; out = ""; bad = 0; next }
    !t && out != "" && /^[ \t]*\|/ { bad = 1 }
    !t { next }
    /^[ \t]*\|/ {
      if ($0 ~ /^[ \t|:-]+$/) next
      for (i = 2; i < NF; i++) { c[i] = $i; gsub(/^ +| +$/, "", c[i]) }
      if (NF == 8 && $1 ~ /^[ \t]*$/ && $NF ~ /^[ \t]*$/ && c[2] ~ /^[0-9]+$/ && c[3] ~ /^#[0-9]+$/ && c[4] ~ /^[0-9a-f]+$/ && length(c[4]) >= 7 && c[5] c[6] c[7] ~ /^[a-z]+$/ && c[5] != "" && c[6] != "" && c[7] != "") out = out substr(c[3], 2) " " c[4] " " c[5] " " c[6] " " c[7] "\n"
      else bad = 1
      next }
    out != "" { t = 0 }
    END { if (bad) print "BAD"; else printf "%s", out }')
  [ "$rows" != BAD ] || { echo "표에 해석할 수 없는 행이 있음"; return; }
  n=$(echo "$rows" | grep -c .)
  [ -n "$want" ] && [ "$n" = "$want" ] || { echo "표 ${n}행 ≠ 질문 ${want:-?}개"; return; }
  while read -r pr sha pf ci cr <&3; do
    case "$prs" in *" $pr "*) echo "PR #$pr 가 표에 두 번 있음"; return;; esac; prs="$prs$pr "
    for _ in 1 2 3 4 5 6; do v=$(gh pr view "$pr" --json headRefOid,mergeable,mergeStateStatus,headRefName -q '"\(.headRefOid) \(.mergeable) \(.mergeStateStatus) \(.headRefName)"'); case "$v" in *UNKNOWN*) sleep 5;; *) break;; esac; done
    set -- $v; iss=$(echo "$4" | sed -nE 's#^[^/]+/([0-9]+)-.*#\1#p')
    wt=$(git worktree list --porcelain | awk -v b="refs/heads/$4" '$1=="worktree"{w=$2} $1=="branch"&&$2==b{print w}')
    whead=$(git -C "$wt" rev-parse HEAD 2>/dev/null); dirty=$(git -C "$wt" status --porcelain 2>/dev/null | grep -vc '^?? .issue/')
    case "$issues" in *" $iss "*) ;; *) echo "PR #$pr 이슈 ${iss:-?} 가 merge_issues($issues) 밖"; return;; esac
    case "$1" in "$sha"*) ;; *) echo "PR #$pr 표 head $sha ≠ PR head ${1:-?}"; return;; esac
    [ -n "$wt" ] || { echo "PR #$pr 브랜치 ${4:-?} 의 워크트리 없음"; return; }
    [ "$whead" = "$1" ] || { echo "PR #$pr 워크트리 HEAD ${whead:-없음} ≠ PR head $1"; return; }
    [ "$2 $3" = "MERGEABLE CLEAN" ] || { echo "PR #$pr $2 $3"; return; }
    [ "$dirty" = 0 ] || { echo "PR #$pr 워크트리 dirty=$dirty"; return; }
    case "$pf $ci $cr" in clean\ success\ proceed|clean\ none\ proceed|resolved\ success\ proceed|resolved\ none\ proceed) ;;
      *) echo "PR #$pr preflight=$pf CI=$ci critic=$cr"; return;; esac
    seen="$seen$iss "
  done 3<<< "$rows"
  for iss in $issues; do case "$seen" in *" $iss "*) ;; *) echo "merge_issues #$iss 의 PR 이 표에 없음"; return;; esac; done
}

for a in "$@"; do
  st=$(herdr agent get "$a" 2>/dev/null | python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["agent"]["agent_status"])' 2>/dev/null || echo gone)
  case "$st" in blocked|done|idle) ;; *) echo "OK $a $st"; continue;; esac
  scr=$(herdr agent read "$a" --source visible 2>/dev/null); cur=$(echo "$scr" | grep "❯" | tail -1)
  if echo "$scr" | grep -q "issue-end 10단계" && echo "$cur" | grep -q "1. 만든다"; then
    herdr agent send-keys "$a" enter >/dev/null; echo "AUTO $a PR 생성 → 만든다"
  elif echo "$scr" | grep -q "issue-end 11단계" && echo "$scr" | grep -q "종료"; then
    echo "AUTO $a $("$H/end-tab.sh" "$a")"
  elif echo "$scr" | grep -q "issue-merge 6단계" && echo "$cur" | grep -q "1\. 전부 승인"; then
    bad=$(batch_mismatch "$a" "$scr")
    if [ -z "$bad" ]; then
      herdr agent send-keys "$a" enter >/dev/null; echo "AUTO $a issue-merge 전부 승인 (표의 PR 전부 head·MERGEABLE CLEAN·preflight/CI/critic·통합 테스트 통과)"
    else echo "NEEDS $a 일괄 승인 기준 불일치: $bad"; fi
  else
    echo "NEEDS $a $st"; echo "$scr" | grep -v "^\s*$" | tail -22
  fi
done
