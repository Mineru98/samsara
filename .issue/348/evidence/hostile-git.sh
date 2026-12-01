#!/bin/bash
# usage: hostile-git.sh <repo> <scratch-root>
# 전역 git 설정에 commit.gpgsign=true 와 실패하는 hook 경로를 둔 임시 HOME 에서 resolve 테스트를 돌린다.
R=$(cd "$1" && pwd); S=$2
rm -rf "${S:?}"/hostile; mkdir -p "$S"/hostile/home/hooks "$S"/hostile/tmp; H=$(cd "$S"/hostile && pwd)
for h in pre-commit commit-msg pre-merge-commit; do printf '#!/bin/sh\necho "hostile %s hook" >&2\nexit 1\n' "$h" > "$H"/home/hooks/$h; chmod +x "$H"/home/hooks/$h; done
cat > "$H"/home/.gitconfig <<CFG
[user]
	name = hostile
	email = hostile@example.com
[commit]
	gpgsign = true
[gpg]
	program = /bin/false
[core]
	hooksPath = $H/home/hooks
CFG
echo "## 전역 설정"; HOME="$H"/home git config --global --list | sed "s|$H|<scratch>|"
cd "$R"
HOME="$H"/home TMPDIR="$H"/tmp node --test skills/issue-merge/scripts/issue-merge-resolve.test.mjs > "$H"/run.log 2>&1; code=$?
grep -E '^(✔|✖|ℹ (tests|pass|fail))' "$H"/run.log | sort -u
grep -m3 -E 'hostile|gpg' "$H"/run.log | sed "s|$H|<scratch>|"
echo "exit=$code leaked=$(find "$H"/tmp -mindepth 1 -maxdepth 1 | wc -l)"
rm -rf "${H:?}"
