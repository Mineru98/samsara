#!/bin/sh
# 263 러너와 같은 방식. TAP 원문은 $1 디렉터리에 파일별로 남겨 T 번호 대조에 쓴다.
cd "$(git rev-parse --show-toplevel)"
out_dir=${1:?tap dir}; mkdir -p "$out_dir"
echo "# commit $(git rev-parse HEAD) $(date -u +%FT%TZ) node $(node --version) git $(git --version | cut -d' ' -f3) wt=${SAMSARA_TEST_WT:-$(command -v wt || echo missing)} pwsh=$(command -v pwsh || echo missing)"
total=0; pass=0; fail=0; skip=0
for f in $(git ls-files '*.test.mjs' | sort); do
  tap="$out_dir/$(echo "$f" | tr / _).tap"
  node --test --test-reporter=tap "$f" >"$tap" 2>&1; ec=$?
  t=$(sed -n 's/^# tests //p' "$tap" | tail -1); p=$(sed -n 's/^# pass //p' "$tap" | tail -1)
  x=$(sed -n 's/^# fail //p' "$tap" | tail -1); s=$(sed -n 's/^# skipped //p' "$tap" | tail -1)
  echo "$f tests=$t pass=$p fail=$x skipped=$s exit=$ec"
  [ "$ec" != 0 ] && grep -E "^ *not ok" "$tap" | head -5 | sed 's/^/    /'
  grep -E "# SKIP" "$tap" | sed 's/^/    skip: /'
  total=$((total+t)); pass=$((pass+p)); fail=$((fail+x)); skip=$((skip+s))
done
echo "TOTAL tests=$total pass=$pass fail=$fail skipped=$skip"
sh scripts/check-shared.sh; echo "check-shared exit=$?"
node scripts/build-phase-capability-bundle.mjs --check; echo "capability-bundle exit=$?"
node scripts/verify-distribution.mjs; echo "verify-distribution exit=$?"
