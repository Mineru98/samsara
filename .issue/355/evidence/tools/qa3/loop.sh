#!/bin/sh
# 사용법: sh loop.sh <samsara 체크아웃 경로>
# QA cycle 3 D40(G02) 재현. 임시 HOME 의 ~/.issue 를 자기 자신을 가리키는 링크로 만든 뒤
# issue-start 진단 명령 세 개와 gh-env 를 실행한다. 실제 HOME 은 건드리지 않는다.
set -u
SRC=$(cd "${1:?samsara 체크아웃 경로가 필요하다}" && pwd)
T=$(mktemp -d)
trap 'rm -rf "${T:?}"/home "${T:?}"/repo; rmdir "${T:?}"' EXIT
mkdir -p "$T/home" "$T/repo"
ln -s "$T/home/.issue" "$T/home/.issue"
git -C "$T/repo" init -q -b main
git -C "$T/repo" -c user.name=qa -c user.email=qa@example.invalid commit -q --allow-empty -m init

IS="$SRC/skills/issue-start/scripts/issue-start.mjs"
echo "# checkout $(git -C "$SRC" rev-parse --short HEAD)"
run() {
  echo "\$ $*"
  out=$(cd "$T/repo" && HOME="$T/home" "$@" 2>&1)
  rc=$?
  echo "rc=$rc"
  printf '%s\n' "$out" | sed "s#$T#<T>#g"
  case "$out" in *ELOOP*|*lstat*) echo "!! ELOOP/lstat 원문 포함" ;; esac
}
run node "$IS" operations
run node "$IS" doctor --offline
run node "$IS" locks
run node "$IS" queue
echo "## gh-env"
run node "$SRC/skills/gh-setup/scripts/gh-env.mjs" detect
run python3 "$SRC/skills/gh-setup/scripts/gh_env.py" detect
run node "$SRC/skills/gh-setup/scripts/gh-env.mjs" config set terminals iterm
