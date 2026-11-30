#!/bin/sh
cd "$1" || exit 1
out="$2"
: > "$out"
echo "baseline commit: $(git rev-parse HEAD)" >> "$out"
echo "node: $(node --version) / git: $(git --version) / os: $(uname -srm)" >> "$out"
echo "ontology node_modules present: $( [ -d tools/issue-ontology/node_modules ] && echo yes || echo no )" >> "$out"
echo >> "$out"
run() {
  echo "=== \$ $*" >> "$out"
  start=$(date +%s)
  "$@" > "$out.tmp" 2>&1
  code=$?
  end=$(date +%s)
  grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)' "$out.tmp" >> "$out"
  grep -E '^not ok ' "$out.tmp" >> "$out"
  [ $code -ne 0 ] && tail -30 "$out.tmp" | sed 's/^/    | /' >> "$out"
  echo "exit=$code elapsed=$((end-start))s" >> "$out"
  echo >> "$out"
}
for f in $(git ls-files '*.test.mjs' | sort); do
  run node --test --test-reporter=tap "$f"
done
run sh scripts/check-shared.sh
run node scripts/build-phase-capability-bundle.mjs --check
rm -f "$out.tmp"
echo DONE >> "$out"
