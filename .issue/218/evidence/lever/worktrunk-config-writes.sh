#!/bin/sh
# wt 명령 하나가 저장소 설정(.git/config)의 worktrunk.* 에 무엇을 쓰는지 본다(#218, 설계 14.5).
#   sh worktrunk-config-writes.sh <wt 실행 파일>
set -eu
WT=$1
D=$(mktemp -d)
trap 'rm -rf "$D"' EXIT
export HOME="$D/h" XDG_CONFIG_HOME="$D/h/.config" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=b GIT_AUTHOR_EMAIL=b@x GIT_COMMITTER_NAME=b GIT_COMMITTER_EMAIL=b@x
mkdir -p "$HOME"
: > "$D/c.toml"
git init -q -b main "$D/r"
cd "$D/r"
echo a > a && git add -A && git commit -qm i
S=$(git rev-parse HEAD)
git config worktrunk.history mine
git config worktrunk.history-path /somewhere
snap() { echo "--- $1"; git config --local --get-regexp '^worktrunk\.' | sort; }
echo "$("$WT" --version)"
snap '사용자가 둔 값'
"$WT" --config "$D/c.toml" switch --create w1 --base "$S" --path "$D/w1" --no-cd --no-hooks --format=json > /dev/null 2>&1
snap 'wt switch --create 뒤'
"$WT" --config "$D/c.toml" list --format=json > /dev/null 2>&1
snap 'wt list 뒤'
"$WT" --config "$D/c.toml" remove w1 --no-delete-branch --foreground --no-hooks --format=json > /dev/null 2>&1
snap 'wt remove 뒤'
