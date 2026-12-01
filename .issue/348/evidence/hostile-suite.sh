#!/bin/bash
# usage: hostile-suite.sh <repo> <scratch-root>
# 전역 git 설정에 commit.gpgsign·tag.gpgSign=true 와 실패하는 hook 경로를 둔 임시 HOME 에서 전체 *.test.mjs 를 돌린다.
R=$(cd "$1" && pwd); S=$2
rm -rf "${S:?}"/hsuite; mkdir -p "$S"/hsuite/home/hooks "$S"/hsuite/tmp; H=$(cd "$S"/hsuite && pwd)
for h in pre-commit commit-msg pre-merge-commit post-checkout; do printf '#!/bin/sh\necho "hostile %s hook" >&2\nexit 1\n' "$h" > "$H"/home/hooks/$h; chmod +x "$H"/home/hooks/$h; done
cat > "$H"/home/.gitconfig <<CFG
[user]
	name = hostile
	email = hostile@example.com
[commit]
	gpgsign = true
[tag]
	gpgSign = true
[gpg]
	program = /bin/false
[core]
	hooksPath = $H/home/hooks
CFG
echo "## 전역 설정"; HOME="$H"/home git config --global --list | sed "s|$H|<scratch>|"
cd "$R"
HOME="$H"/home TMPDIR="$H"/tmp node --test $(git ls-files '*.test.mjs') > "$H"/run.log 2>&1; code=$?
grep -E '^ℹ (tests|pass|fail|skipped)' "$H"/run.log
grep -E '^✖' "$H"/run.log | grep -v 'failing tests' | sort -u
awk '/^test at /{print $3}' "$H"/run.log | sed 's/:[0-9]*:[0-9]*$//' | sort | uniq -c
echo "exit=$code leaked=$(find "$H"/tmp -mindepth 1 -maxdepth 1 | wc -l)"
find "$H"/tmp -mindepth 1 -maxdepth 1 -printf '%f\n' | sed 's/-[^-]*$//' | sort | uniq -c
rm -rf "${H:?}"
