#!/bin/sh
# Usage: sh mutation-check.sh   (run from the repository root)
# Copies the pr-review scripts to a temp dir, makes the direct execution path ignore a
# wrapper (bwrap) realpath change, and runs herdr-review.test.mjs against that copy.
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -r skills/pr-review/scripts "$tmp/scripts"
sed -i 's/if (!matches(routingFingerprint(routing.key, env, cwd), fingerprint)) {/if (!matches(routingFingerprint(routing.key, env, cwd, undefined, wrapper), fingerprint)) {/' "$tmp/scripts/herdr-review.mjs"
grep -q 'cwd, undefined, wrapper), fingerprint' "$tmp/scripts/herdr-review.mjs"
echo "mutant applied to direct execution path"
if node --test --test-reporter=tap "$tmp/scripts/herdr-review.test.mjs" > "$tmp/out.txt" 2>&1; then
  echo "MUTANT SURVIVED"
else
  echo "MUTANT KILLED"
fi
grep -E '^not ok|^# (tests|pass|fail|skipped)' "$tmp/out.txt"
grep -E "message: .*wrapper|  wrapper$" "$tmp/out.txt" | head -3 || true
