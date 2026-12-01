#!/bin/sh
# 한계 요인 측정(#218). 격리된 임시 저장소에서 provider 명령 하나가 띄우는 git 프로세스 수와 기동 시간을 잰다.
#   sh limiter.sh <wt 실행 파일>
set -eu
WT=$1
D=$(mktemp -d)
trap 'rm -rf "$D"' EXIT
export HOME="$D/home" XDG_CONFIG_HOME="$D/home/.config" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=b GIT_AUTHOR_EMAIL=b@x GIT_COMMITTER_NAME=b GIT_COMMITTER_EMAIL=b@x
mkdir -p "$HOME"
: > "$D/wt.toml"
git init -q -b main "$D/repo"
cd "$D/repo"
echo a > a.txt && git add -A && git commit -qm init
SHA=$(git rev-parse HEAD)

ms() { node -e 'const t=process.hrtime.bigint();require("child_process").spawnSync(process.argv[1],process.argv.slice(2));console.log((Number(process.hrtime.bigint()-t)/1e6).toFixed(1))' "$@"; }
med() { sort -n | awk '{a[NR]=$1} END {print (NR%2 ? a[(NR+1)/2] : (a[NR/2]+a[NR/2+1])/2)}'; }

echo "## 기동 시간 median (ms, 20회)"
printf 'node -e 0            '; for i in $(seq 20); do ms node -e 0; done | med
printf 'git --version        '; for i in $(seq 20); do ms git --version; done | med
printf 'wt --version         '; for i in $(seq 20); do ms "$WT" --version; done | med

echo
echo "## 생성 명령 하나가 띄우는 git 프로세스 수 (GIT_TRACE)"
GIT_TRACE="$D/native.trace" git worktree add -q -b n1 "$D/n1" "$SHA"
printf 'git worktree add               git 프로세스 %s개\n' "$(grep -c 'trace: built-in' "$D/native.trace")"
GIT_TRACE="$D/wt.trace" "$WT" --config "$D/wt.toml" switch --create w1 --base "$SHA" --path "$D/w1" --no-cd --no-hooks --format=json > /dev/null
printf 'wt switch --create             git 프로세스 %s개\n' "$(grep -c 'trace: built-in' "$D/wt.trace")"
echo
echo "## 조회 명령 하나가 띄우는 git 프로세스 수"
GIT_TRACE="$D/nl.trace" git worktree list --porcelain -z > /dev/null
printf 'git worktree list              git 프로세스 %s개\n' "$(grep -c 'trace: built-in' "$D/nl.trace")"
GIT_TRACE="$D/wl.trace" "$WT" --config "$D/wt.toml" list --format=json > /dev/null
printf 'wt list --format=json          git 프로세스 %s개\n' "$(grep -c 'trace: built-in' "$D/wl.trace")"
echo
echo "## 제거 명령 하나가 띄우는 git 프로세스 수"
GIT_TRACE="$D/nr.trace" git worktree remove "$D/n1"
printf 'git worktree remove            git 프로세스 %s개\n' "$(grep -c 'trace: built-in' "$D/nr.trace")"
GIT_TRACE="$D/wr.trace" "$WT" --config "$D/wt.toml" remove w1 --no-delete-branch --foreground --no-hooks --format=json > /dev/null
printf 'wt remove                      git 프로세스 %s개\n' "$(grep -c 'trace: built-in' "$D/wr.trace")"
echo
echo "## wt switch --create 가 부른 git 하위 명령(앞 40개)"
grep 'trace: built-in' "$D/wt.trace" | sed 's/.*built-in: //' | head -40
