#!/bin/sh
# 릴리즈 전 검사 (#341). 전체 회귀와 네 검사를 모두 돌리고, 하나라도 실패하면 exit 1.
#   sh scripts/release-check.sh [<tap 디렉터리>]
# tap 디렉터리를 주면 테스트 파일별 TAP 원문을 남긴다. 주지 않으면 임시 폴더에 쓰고 지운다.
# 테스트 파일 하나가 SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS(기본 30분)를 넘기면 끊고 실패로 집계한다.
# 이때 러너가 파일과 마지막으로 시작한 테스트 이름을 남긴다(#596).
usage='사용법: sh scripts/release-check.sh [<tap 디렉터리>]'
case ${1:-} in
  -h|--help) echo "$usage"; exit 0 ;;
  -*) printf '✗ 알 수 없는 옵션: %s\n\n%s\n' "$1" "$usage" >&2; exit 2 ;;
esac
root=$(git rev-parse --show-toplevel) || exit 1
if [ -n "${1:-}" ]; then
  mkdir -p "$1" || exit 1
  out_dir=$(CDPATH= cd -P "$1" && printf '%s/' "$PWD") || exit 1
  out_dir=${out_dir%/}
fi
cd "$root" || exit 1
if [ -z "${1:-}" ]; then
  out_dir=$(mktemp -d) || exit 1
  trap 'rm -rf "$out_dir"' 0
fi
child=
stop() {
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null
    wait "$child" 2>/dev/null
  fi
  exit "$1"
}
trap 'stop 130' INT
trap 'stop 143' TERM
untracked=$(git ls-files --others --exclude-standard -- '*.test.mjs') || exit 1
if [ -n "$untracked" ]; then
  printf '✗ 추적하지 않은 테스트 파일:\n%s\n' "$untracked" >&2
  exit 1
fi
# 플러그인은 저장소 트리를 그대로 설치한다. agy 의 폴더 설치는 루트 밖을 가리키는 symlink 가 하나라도 있으면 거부하므로 추적 트리에 symlink 를 두지 않는다.
links=$(git ls-files -s | awk -F '\t' '$1 ~ /^120000 / { print $2 }') || exit 1
if [ -n "$links" ]; then
  printf '✗ 추적 트리의 symlink:\n%s\n' "$links" >&2
  exit 1
fi
tool_source() {
  if [ -n "$2" ]; then
    printf 'configured'
  elif command -v "$1" >/dev/null 2>&1; then
    printf 'available'
  else
    printf 'missing'
  fi
}
tap_count() {
  sed -nE "s/^# $1 (0|[1-9][0-9]*)$/\\1/p" "$tap" | tail -1
}
echo "# commit $(git rev-parse HEAD) $(date -u +%FT%TZ) $(uname -s) $(uname -m) node $(node --version) git $(git --version | cut -d' ' -f3) wt=$(tool_source wt "${SAMSARA_TEST_WT:-}") pwsh=$(tool_source pwsh "${SAMSARA_TEST_PWSH:-}")"
total=0; pass=0; fail=0; skip=0; todo=0; failed=
for f in $(git ls-files '*.test.mjs' | sort); do
  tap="$out_dir/$(echo "$f" | tr / _).tap"
  node scripts/release-check-runner.mjs "$f" 3 3>&1 >"$tap" 2>&1 &
  child=$!
  wait "$child"; ec=$?
  child=
  t=$(tap_count tests); p=$(tap_count pass); x=$(tap_count fail); s=$(tap_count skipped); d=$(tap_count todo)
  reason=
  if [ -z "$t" ] || [ -z "$p" ] || [ -z "$x" ] || [ -z "$s" ] || [ -z "$d" ]; then
    reason=missing-tap-summary
  fi
  echo "$f tests=$t pass=$p fail=$x skipped=$s todo=$d exit=$ec${reason:+ reason=$reason}"
  if [ "$ec" != 0 ] || [ -n "$reason" ]; then
    failed="$failed $f"
  fi
  if [ -z "$reason" ]; then
    if [ "$ec" != 0 ]; then
      grep -E '^ *not ok' "$tap" | head -5 | sed 's/^/    /'
    fi
    grep -E "# SKIP" "$tap" | sed 's/^ */    skip: /'
  fi
  total=$((total+${t:-0})); pass=$((pass+${p:-0})); fail=$((fail+${x:-0})); skip=$((skip+${s:-0})); todo=$((todo+${d:-0}))
done
echo "TOTAL tests=$total pass=$pass fail=$fail skipped=$skip todo=$todo"
[ -n "$failed" ] && echo "regression failed:$failed"

check() {
  name=$1; shift
  "$@"; ec=$?
  echo "$name exit=$ec"
  [ "$ec" = 0 ] || failed="$failed $name"
}
check check-shared sh scripts/check-shared.sh
check capability-bundle node scripts/build-phase-capability-bundle.mjs --check
check platform-table node scripts/platform-table.mjs --check
check verify-distribution node scripts/verify-distribution.mjs

case $(uname -s) in
  Linux) echo "skip: macOS·Windows 실행(T40) 이 기계는 Linux 다. 해당 OS 에서 이 스크립트를 따로 돌린다" ;;
  Darwin) echo "skip: Linux·Windows 실행(T40) 이 기계는 macOS 다. 해당 OS 에서 이 스크립트를 따로 돌린다" ;;
  *) echo "skip: Linux·macOS 실행(T40) 이 기계는 $(uname -s) 다. 해당 OS 에서 이 스크립트를 따로 돌린다" ;;
esac
command -v pwsh >/dev/null 2>&1 || [ -n "${SAMSARA_TEST_PWSH:-}" ] || echo "skip: pwsh 없음. PowerShell 경로 테스트는 위 skip 으로 집계됐다"

if [ -n "$failed" ]; then echo "RELEASE_CHECK=fail$failed"; exit 1; fi
echo "RELEASE_CHECK=pass"
