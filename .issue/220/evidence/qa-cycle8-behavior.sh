#!/bin/sh
# 문서에 적을 0.4.0 동작을 실제로 실행해 확인한다. 저장소 루트에서 실행: sh .issue/220/evidence/qa-cycle8-behavior.sh
set -u
repo=$(pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1 ($2)"; else echo "FAIL $1 (기대 $3, 실제 $2)"; fail=1; fi; }

mkdir -p "$work/fakebin"
printf '#!/bin/sh\nexit 1\n' >"$work/fakebin/gh"
chmod 755 "$work/fakebin/gh"
run() { HOME="$work/home" PATH="$work/fakebin:$PATH" "$@"; }
mkdir -p "$work/home"

echo "== Node CLI 사용법 규칙"
out=$(run node skills/issue-start/scripts/issue-start.mjs worktree --help 2>"$work/err"); rc=$?
check "worktree --help exit" "$rc" 0
check "worktree --help stdout 사용법" "$(printf '%s' "$out" | grep -c '^사용법:')" 1
check "worktree --help 워크트리 없음" "$(ls "$work/home" | wc -l | tr -d ' ')" 0
run node skills/issue-start/scripts/issue-start.mjs worktree 1 --bogus >/dev/null 2>"$work/err"; rc=$?
check "모르는 옵션 exit" "$rc" 2
echo "  $(head -1 "$work/err")"
run node skills/issue-start/scripts/issue-start.mjs fetch 1 --repo --offline >/dev/null 2>"$work/err"; rc=$?
check "값 옵션이 다음 옵션을 값으로 받지 않음 exit" "$rc" 2
echo "  $(head -1 "$work/err")"
run node skills/issue-start/scripts/issue-start.mjs fetch 1 --repo '' >/dev/null 2>"$work/err"; rc=$?
check "빈 값 exit" "$rc" 2
echo "  $(head -1 "$work/err")"
tok="ghp_$(printf 'a%.0s' $(seq 36))"
run node skills/issue-start/scripts/issue-start.mjs status 1 "$tok" >/dev/null 2>"$work/err"; rc=$?
check "받은 값 토큰 exit" "$rc" 2
check "받은 값 토큰 가림" "$(grep -c '\[REDACTED\]' "$work/err")" 1
check "토큰 원문 없음" "$(grep -c "$tok" "$work/err")" 0
echo "  $(head -1 "$work/err")"

echo "== gh-setup 새 설정 권한"
rm -rf "$work/home"; mkdir -p "$work/home"
run node skills/gh-setup/scripts/gh-env.mjs detect >/dev/null 2>&1
check "node 폴더" "$(stat -c %a "$work/home/.issue")" 700
check "node 파일" "$(stat -c %a "$work/home/.issue/settings.json")" 600
rm -rf "$work/home"; mkdir -p "$work/home"
run python3 skills/gh-setup/scripts/gh_env.py detect >/dev/null 2>&1
check "python 폴더" "$(stat -c %a "$work/home/.issue")" 700
check "python 파일" "$(stat -c %a "$work/home/.issue/settings.json")" 600

mkdir -p "$work/shbin"
for c in uname grep cat mkdir cp chmod rm ln dirname basename ps sed head tr cut ls mv date id awk; do
  p=$(command -v "$c" 2>/dev/null) && case "$p" in /*) ln -sf "$p" "$work/shbin/$c";; esac
done
shrun() { HOME="$work/home" PATH="$work/shbin" /usr/bin/sh skills/gh-setup/scripts/gh-env.sh "$@"; }
rm -rf "$work/home"; mkdir -p "$work/home"
shrun detect >"$work/out" 2>&1
check "sh 폴백 RUNTIME" "$(grep -c '^RUNTIME=sh' "$work/out")" 1
check "sh 폴백 폴더" "$(stat -c %a "$work/home/.issue")" 700
check "sh 폴백 파일" "$(stat -c %a "$work/home/.issue/settings.json")" 600
shrun bogus-cmd >/dev/null 2>"$work/err"; rc=$?
check "sh 폴백 모르는 명령 exit" "$rc" 2
echo "  $(head -1 "$work/err")"
shrun config set downloaders wget >"$work/out" 2>&1; rc=$?
check "sh 폴백 config exit" "$rc" 0
echo "  $(head -1 "$work/out")"

echo "== 깨진 설정"
printf '{ broken' >"$work/home/.issue/settings.json"
run node skills/gh-setup/scripts/gh-env.mjs status >/dev/null 2>"$work/err"; rc=$?
check "node 깨진 JSON exit≠0" "$([ "$rc" -ne 0 ] && echo y)" y
check "node SETTINGS_CORRUPT" "$(grep -c 'SETTINGS_CORRUPT' "$work/err")" 1
run python3 skills/gh-setup/scripts/gh_env.py status >/dev/null 2>"$work/err"; rc=$?
check "python 깨진 JSON exit≠0" "$([ "$rc" -ne 0 ] && echo y)" y
check "python SETTINGS_CORRUPT" "$(grep -c 'SETTINGS_CORRUPT' "$work/err")" 1
check "깨진 원본 유지" "$(cat "$work/home/.issue/settings.json")" '{ broken'
echo "  $(head -1 "$work/err")"
printf '{"schemaVersion":1,"platform":"x"}' >"$work/home/.issue/settings.json"
run python3 skills/gh-setup/scripts/gh_env.py plan >/dev/null 2>&1; rc=$?
check "python 객체 아닌 platform plan exit" "$rc" 0

echo "== BLOCKED"
for c in pwsh wt grok; do command -v "$c" >/dev/null 2>&1 && echo "있음 $c" || echo "BLOCKED $c 없음"; done
echo "uname: $(uname -sm)"
exit $fail
