#!/bin/bash
# usage: measure.sh <repo> <scratch-root>  (scratch 는 /tmp·git 저장소 밖, 조상에 node_modules 가 없는 곳)
R=$(cd "$1" && pwd); S=$2
rm -rf "${S:?}"/m; mkdir -p "$S"/m; S=$(cd "$S"/m && pwd)
cd "$R"
count() { find "$1" -mindepth 1 -maxdepth 1 | wc -l; }
kinds() { find "$1" -mindepth 1 -maxdepth 1 -printf '%f\n' | sed 's/-[^-]*$//' | sort | uniq -c; }

echo "## D57 TMPDIR 조상에 node_modules/ajv (regression 04)"
mkdir -p "$S"/iso/node_modules/ajv "$S"/iso/tmp
echo '{"name":"ajv","version":"8.0.0","main":"index.js"}' > "$S"/iso/node_modules/ajv/package.json
echo 'module.exports = class Ajv {};' > "$S"/iso/node_modules/ajv/index.js
TMPDIR="$S"/iso/tmp node --test --test-name-pattern="without ajv" tools/issue-ontology/ontology.test.mjs 2>&1 | grep -E '^(✔|✖|ℹ (pass|fail))' | sort -u
echo "exit=${PIPESTATUS[0]}"

echo "## D58-a ontology.test.mjs 단독 뒤 TMPDIR 잔여 (perf 07)"
mkdir -p "$S"/t07; TMPDIR="$S"/t07 node --test tools/issue-ontology/ontology.test.mjs >/dev/null 2>&1; echo "exit=$?"
echo "leaked=$(count "$S"/t07)"; kinds "$S"/t07

echo "## D58-b verify-distribution 뒤 TMPDIR 잔여 (perf 06)"
mkdir -p "$S"/t06; TMPDIR="$S"/t06 node scripts/verify-distribution.mjs >"$S"/vd.log 2>&1; echo "exit=$?"
echo "leaked=$(count "$S"/t06)"; kinds "$S"/t06

echo "## D58-c·D59 전체 묶음 (TMPDIR 격리, git identity 없는 빈 HOME) (perf 08)"
mkdir -p "$S"/t08 "$S"/home
HOME="$S"/home GIT_CONFIG_NOSYSTEM=1 TMPDIR="$S"/t08 env -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL -u EMAIL \
  node --test $(git ls-files '*.test.mjs') >"$S"/full.log 2>&1; echo "exit=$?"
grep -E '^ℹ (tests|pass|fail|skipped)' "$S"/full.log
grep -E '^✖' "$S"/full.log | sort -u | head -20
echo "leaked=$(count "$S"/t08) ($(du -sh "$S"/t08 | cut -f1))"; kinds "$S"/t08

echo "## D59 issue-merge-resolve.test.mjs 단독, 빈 HOME"
mkdir -p "$S"/home2 "$S"/t59
HOME="$S"/home2 GIT_CONFIG_NOSYSTEM=1 TMPDIR="$S"/t59 env -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL -u EMAIL \
  node --test skills/issue-merge/scripts/issue-merge-resolve.test.mjs 2>&1 | grep -E '^(✖|ℹ (tests|pass|fail))' | sort -u
echo "exit=${PIPESTATUS[0]}"

echo "## D61 설치본(source ./ = 추적 파일 전체)에 들어가는 개발 산출물"
echo "tracked .issue files=$(git ls-files .issue | wc -l)"
echo "tracked .issue size=$(git ls-files -z .issue | du -ch --files0-from=- | tail -1 | cut -f1)"
echo "tracked assets size=$(git ls-files -z assets | du -ch --files0-from=- | tail -1 | cut -f1)"
echo "tracked total size=$(git ls-files -z | du -ch --files0-from=- | tail -1 | cut -f1)"
grep -n '설치본에 함께 들어가는 개발 산출물' README.md | head -5 || true
rm -rf "${S:?}"/iso
