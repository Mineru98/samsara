#!/bin/bash
# usage: setup-fail.sh <repo> <scratch-root>
# resolve 테스트의 setup 단계 git commit 을 PATH 의 가짜 git 으로 실패시키고 TMPDIR 잔여를 센다.
R=$(cd "$1" && pwd); S=$2
rm -rf "${S:?}"/sfail; mkdir -p "$S"/sfail/bin "$S"/sfail/tmp; F=$(cd "$S"/sfail && pwd)
REAL=$(command -v git)
printf '#!/bin/sh\nfor a in "$@"; do [ "$a" = commit ] && { echo "forced commit failure" >&2; exit 1; }; done\nexec %s "$@"\n' "$REAL" > "$F"/bin/git; chmod +x "$F"/bin/git
cd "$R"
PATH="$F/bin:$PATH" TMPDIR="$F"/tmp node --test skills/issue-merge/scripts/issue-merge-resolve.test.mjs > "$F"/run.log 2>&1; code=$?
grep -E '^ℹ (tests|pass|fail)' "$F"/run.log
grep -m1 -o 'forced commit failure' "$F"/run.log
echo "exit=$code leaked=$(find "$F"/tmp -mindepth 1 -maxdepth 1 | wc -l)"
find "$F"/tmp -mindepth 1 -maxdepth 1 -printf '%f\n'
rm -rf "${F:?}"
