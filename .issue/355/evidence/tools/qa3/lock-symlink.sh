#!/bin/sh
# 사용법: sh lock-symlink.sh <samsara 체크아웃 경로>
# 2차 리뷰 medium·low 재현. 임시 HOME·저장소에서 (1) 저장소 lock 파일 하나가 symlink,
# (2) 저장소 lock 폴더가 symlink 인 상태로 doctor --offline 과 locks 를 실행한다. 실제 HOME 은 건드리지 않는다.
set -u
SRC=$(cd "${1:?samsara 체크아웃 경로가 필요하다}" && pwd)
T=$(mktemp -d)
trap 'rm -rf "${T:?}"/home "${T:?}"/repo "${T:?}"/elsewhere; rmdir "${T:?}"' EXIT
IS="$SRC/skills/issue-start/scripts/issue-start.mjs"
echo "# checkout $(git -C "$SRC" rev-parse --short HEAD)"

reset() {
  rm -rf "${T:?}"/home "${T:?}"/repo "${T:?}"/elsewhere
  mkdir -p "$T/home/.issue" "$T/repo" "$T/elsewhere/locks"
  git -C "$T/repo" init -q -b main
  git -C "$T/repo" -c user.name=qa -c user.email=qa@example.invalid commit -q --allow-empty -m init
  mkdir -p "$T/repo/.git/samsara/locks"
  printf '{"version":2,"scope":"issue","id":"7","pid":1,"thread":0,"host":"other-host","startToken":"x","acquiredAt":"2026-12-01T00:00:00.000Z","token":"t7"}' > "$T/repo/.git/samsara/locks/issue-7.lock"
  printf '{"version":2,"scope":"issue","id":"8","pid":1,"thread":0,"host":"other-host","startToken":"x","acquiredAt":"2026-12-01T00:00:00.000Z","token":"t8"}' > "$T/elsewhere/locks/issue-8.lock"
}
run() {
  echo "\$ $*"
  out=$(cd "$T/repo" && HOME="$T/home" "$@" 2>&1)
  echo "rc=$?"
  printf '%s\n' "$out" | sed "s#$T#<T>#g"
}

echo "## 1. 저장소 lock 파일 issue-8.lock 이 symlink (issue-7.lock 은 정상)"
reset
ln -s "$T/elsewhere/locks/issue-8.lock" "$T/repo/.git/samsara/locks/issue-8.lock"
run node "$IS" doctor --offline
run node "$IS" locks

echo "## 2. 저장소 lock 폴더 samsara/locks 가 symlink"
reset
rm -rf "${T:?}"/repo/.git/samsara/locks
ln -s "$T/elsewhere/locks" "$T/repo/.git/samsara/locks"
run node "$IS" doctor --offline
run node "$IS" locks
