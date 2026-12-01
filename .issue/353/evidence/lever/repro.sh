#!/bin/bash
# usage: repro.sh <repo-root> <out-dir>
set -u
R=${1:?repo}; OUT=${2:?out}; H=$(mktemp -d "${TMPDIR:-/tmp}/v04-home.XXXXXX"); trap 'rm -rf "${H:?}"' EXIT
D=$(cd "$(dirname "$0")" && pwd); mkdir -p "$OUT"
SCRIPT="$R/skills/issue-create/scripts/attribution-cleanup.mjs"
echo "commit=$(git -C "$R" rev-parse --short HEAD) dirty=$(git -C "$R" status --porcelain -- skills | wc -l)" > "$OUT/summary.txt"
mkdir -p "$H/bin"
run() { # id gh mode(FAKE_GH_MODE) tty(pipe|tty40|tty20) args...
  local id=$1 gh=$2 fm=$3 tty=$4; shift 4
  cp "$D/fake-gh-$gh.sh" "$H/bin/gh"; chmod +x "$H/bin/gh"; : > "$H/gh.log"
  local envs=(HOME="$H" PATH="$H/bin:$PATH" NO_COLOR=1 TERM=dumb LANG=C.UTF-8 FAKE_GH_MODE="$fm" FAKE_GH_LOG="$H/gh.log")
  local f="$OUT/$id.$tty"
  case $tty in
    pipe) (cd "$H" && timeout 60 env "${envs[@]}" node "$SCRIPT" "$@" > "$f.out" 2> "$f.err" < /dev/null); rc=$?;;
    *) c=${tty#tty}; (cd "$H" && timeout 60 env "${envs[@]}" COLUMNS=$c script -qefc "stty cols $c rows 24; node $SCRIPT $*" /dev/null > "$f.out" 2>/dev/null < /dev/null); rc=$?;;
  esac
  local stack=$(cat "$f".* | grep -cE '^ +at |node:internal|TypeError')
  local writes=$(grep -c -- ' -X ' "$H/gh.log")
  printf '%-26s %-6s rc=%-3s stack=%-2s writes=%s  %s\n' "$id" "$tty" "$rc" "$stack" "$writes" "$(cat "$f".* | tr -d '\r' | grep -v '^$' | tail -1 | awk '{print substr($0,1,110)}')" | tee -a "$OUT/summary.txt"
}
# a11y run-matrix attrib 행 (pipe/tty40/tty20)
for t in pipe tty40 tty20; do run attrib a11y - $t; done
# qa-edge s11 실패 모드 x dry-run/--apply
for m in noauth empty garbage truncated http500 notfound rate nullobj emptyarr emptyobj; do
  run "s11-$m" edge $m pipe --repo o/r
  run "s11-$m-apply" edge $m pipe --repo o/r --apply
done
# reviews 필드가 없거나 null 인 PR 항목
run noreviews noreviews - pipe --repo o/r
run noreviews-apply noreviews - pipe --repo o/r --apply
# id 가 없거나 null 인 리뷰 (잘못된 경로 쓰기 여부)
run badid badid - pipe --repo o/r
run badid-apply badid - pipe --repo o/r --apply
grep -E -- ' -X .*/(undefined|null)( |$)' "$H/gh.log" | sed 's/^/badpath: /' | tee -a "$OUT/summary.txt"
echo "BAD_PATH_WRITES=$(grep -cE -- ' -X .*/(undefined|null)( |$)' "$H/gh.log")" | tee -a "$OUT/summary.txt"
echo "TOTAL_STACK=$(cat "$OUT"/*.out "$OUT"/*.err 2>/dev/null | grep -cE '^ +at |node:internal|TypeError')" | tee -a "$OUT/summary.txt"
