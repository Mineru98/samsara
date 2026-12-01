#!/bin/sh
# 08 기준선 러너와 같은 방식: 추적 테스트 파일을 파일 단위로 실행하고 TAP 요약과 exit code 를 남긴다.
cd "$(git rev-parse --show-toplevel)"
echo "# commit $(git rev-parse HEAD) (작업 트리 변경 포함) $(date -u +%FT%TZ) node $(node --version) git $(git --version | cut -d' ' -f3) wt=$(command -v wt || echo missing)"
total=0; pass=0; fail=0; skip=0
for f in $( (git ls-files '*.test.mjs'; git ls-files --others --exclude-standard '*.test.mjs') | sort -u); do
  out=$(node --test --test-reporter=tap "$f" 2>&1); ec=$?
  t=$(echo "$out" | sed -n 's/^# tests //p' | tail -1); p=$(echo "$out" | sed -n 's/^# pass //p' | tail -1)
  x=$(echo "$out" | sed -n 's/^# fail //p' | tail -1); s=$(echo "$out" | sed -n 's/^# skipped //p' | tail -1)
  echo "$f tests=$t pass=$p fail=$x skipped=$s exit=$ec"
  [ "$ec" != 0 ] && echo "$out" | grep -E "^not ok|Error|ajv" | head -5 | sed 's/^/    /'
  echo "$out" | grep -E "# SKIP" | sed 's/^/    skip: /'
  total=$((total+t)); pass=$((pass+p)); fail=$((fail+x)); skip=$((skip+s))
done
echo "TOTAL tests=$total pass=$pass fail=$fail skipped=$skip"
sh scripts/check-shared.sh; echo "check-shared exit=$?"
node scripts/build-phase-capability-bundle.mjs --check; echo "capability-bundle exit=$?"
