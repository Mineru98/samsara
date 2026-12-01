#!/bin/bash
# x04-doctor.sh <repo-checkout> : 19 번 세 시나리오에서 doctor·gh-env 본문을 남긴다. HOME 은 임시 폴더.
R=$(cd "${1:?}" && pwd); W=$(mktemp -d); git init -q "$W/proj"; cd "$W/proj" || exit 1
echo "sha=$(git -C "$R" rev-parse --short HEAD)"
for scen in "nonwritable-locks:mkdir -p .issue/locks; chmod 500 .issue/locks" "nonwritable-issue:mkdir -p .issue; chmod 500 .issue" "nonwritable-issue-with-locks:mkdir -p .issue/locks; chmod 500 .issue" "issue-is-file:echo hi > .issue"; do
  name=${scen%%:*}; H="$W/home-$name"; mkdir -p "$H"; (cd "$H" && eval "${scen#*:}")
  echo "######## $name"
  echo '$ doctor --offline'; HOME=$H node "$R/skills/issue-start/scripts/issue-start.mjs" doctor --offline 2>&1 | grep -E '^\[error\]|^✗|조치:|결과' | sed "s#$W#\$W#g"; echo "rc=${PIPESTATUS[0]}"
  echo '$ gh-env status'; HOME=$H node "$R/skills/gh-setup/scripts/gh-env.mjs" status 2>&1 | head -3 | sed "s#$W#\$W#g"; echo "rc=${PIPESTATUS[0]}"
  chmod -R u+rwx "$H/.issue" 2>/dev/null
done
