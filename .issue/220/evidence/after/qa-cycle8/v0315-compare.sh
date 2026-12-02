#!/bin/sh
# 0.3.15 와 현재 issue-start.mjs 의 값 옵션 처리 비교. 저장소 루트에서 실행.
set -u
repo=$(pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/old" "$t/home" "$t/bin"
git archive v0.3.15 skills/issue-start | tar -x -C "$t/old"
git -C "$t/old" init -q
printf '#!/bin/sh\nexit 1\n' >"$t/bin/gh"; chmod +x "$t/bin/gh"
for root in "$t/old" "$repo"; do
  label=$([ "$root" = "$repo" ] && echo "HEAD" || echo "v0.3.15")
  for args in "--repo --offline" "--repo ''"; do
    (cd "$root" && eval HOME="$t/home" PATH="$t/bin:\$PATH" node skills/issue-start/scripts/issue-start.mjs fetch 1 $args >"$t/out" 2>&1; echo "$label fetch 1 $args -> exit $? : $(head -1 "$t/out")")
  done
done
