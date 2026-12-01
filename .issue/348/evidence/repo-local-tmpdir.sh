#!/bin/bash
# usage: repo-local-tmpdir.sh <repo> <scratch-root>
# TMPDIR 을 다른 git 저장소 안의 폴더로 두고 전체 *.test.mjs 를 돌린다(D62).
R=$(cd "$1" && pwd); S=$2
rm -rf "${S:?}"/d62; mkdir -p "$S"/d62; D=$(cd "$S"/d62 && pwd)
git init -q "$D"/outer && mkdir -p "$D"/outer/.issue/merge/1/test-tmp
T="$D"/outer/.issue/merge/1/test-tmp
echo "TMPDIR 이 속한 저장소: $(cd "$T" && git rev-parse --show-toplevel | sed "s|$D|<scratch>/d62|")"
cd "$R"
TMPDIR="$T" node --test $(git ls-files '*.test.mjs') > "$D"/run.log 2>&1; code=$?
grep -E '^ℹ (tests|pass|fail|skipped)' "$D"/run.log
grep -E '^✖' "$D"/run.log | grep -v 'failing tests' | sort -u
awk '/^test at /{print $3}' "$D"/run.log | sed 's/:[0-9]*:[0-9]*$//' | sort | uniq -c
echo "exit=$code leaked=$(find "$T" -mindepth 1 -maxdepth 1 | wc -l)"
rm -rf "${D:?}"
