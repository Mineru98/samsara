#!/bin/sh
# D19 (qa-func-git QF-01) 재현: 추적 파일·없는 경로 cache 승인, 저장소 전체 CACHE_DENIED, 철회 명령
# usage: QA_REPO=<samsara checkout> QA_TMP_BASE=<dir> sh repro-d19.sh
set -u
: "${QA_REPO:?}" "${QA_TMP_BASE:?}"
D=$(mktemp -d "$QA_TMP_BASE/d19-XXXXXX")
mkdir -p "$D/home/.issue" "$D/bin"
export HOME="$D/home" XDG_CONFIG_HOME="$D/home/.config" GIT_CONFIG_GLOBAL="$D/home/.gitconfig" GIT_CONFIG_NOSYSTEM=1 TMPDIR="$D"
git config --global user.name qa; git config --global user.email qa@example.invalid; git config --global init.defaultBranch main
printf '#!/bin/sh\nexit 1\n' > "$D/bin/gh"; chmod +x "$D/bin/gh"; export PATH="$D/bin:$PATH"
printf '{"worktree":{"layout":"sibling"},"git":{"worktrunk":{"autoSetup":true}}}\n' > "$HOME/.issue/settings.json"
git init -q --bare "$D/remote.git"; git clone -q "$D/remote.git" "$D/work" 2>/dev/null
cd "$D/work" && printf 'hi\n' > README.md && printf 'node_modules/\n.issue/**\n' > .gitignore && git add . && git commit -qm init && git push -q origin HEAD:main && git remote set-head origin main >/dev/null 2>&1
mkdir -p node_modules && printf 'x\n' > node_modules/a.js
issue() { node "$QA_REPO/skills/issue-start/scripts/issue-start.mjs" "$@"; }
step() { printf '\n## %s\n' "$*"; }

step "worktree 972 (autoSetup=true)"
issue worktree 972 --slug env --no-status > "$D/o" 2>&1; echo "EXIT=$?"; grep -E '^(CACHE|ENVIRONMENT)' "$D/o"
WT=$(git -C "$D/work" worktree list --porcelain | awk '/^worktree /{p=$2} /branch refs\/heads\/.*972/{print p}')
cd "$WT"
step "approve tracked file README.md"
issue environment 972 --approve-cache README.md 2>&1; echo "EXIT=$?"
step "approve nonexistent path does-not-exist"
issue environment 972 --approve-cache does-not-exist 2>&1; echo "EXIT=$?"
step "approve ignored cache node_modules (control)"
issue environment 972 --approve-cache node_modules 2>&1; echo "EXIT=$?"
step "approvals file"
cat "$D/work/.git/samsara/environment-approvals.json" | grep '"path"'
step "teardown + rerun environment 972"
issue environment 972 --teardown >/dev/null 2>&1
issue environment 972 2>&1; echo "EXIT=$?"
step "second issue worktree 973 in same repo"
cd "$D/work"
issue worktree 973 --slug second --no-status > "$D/o" 2>&1; echo "EXIT=$?"; grep -E '^(CACHE|ENVIRONMENT)|✗' "$D/o"
step "simulate a stale bad approval (hand-written) and revoke it"
node -e '
const f=process.argv[1]; const j=JSON.parse(require("fs").readFileSync(f,"utf8"));
j.cache.push({path:"README.md",approvedAt:new Date().toISOString()}); require("fs").writeFileSync(f, JSON.stringify(j,null,2));
' "$D/work/.git/samsara/environment-approvals.json"
issue environment 973 --revoke-cache README.md > "$D/o" 2>&1; echo "EXIT=$?"; head -3 "$D/o"
step "revoke hook pre-start (none approved)"
issue environment 973 --revoke-hook pre-start > "$D/o" 2>&1; echo "EXIT=$?"; head -3 "$D/o"
step "approvals file after revoke"
grep '"path"' "$D/work/.git/samsara/environment-approvals.json"
step "rerun environment 972 after revoke"
cd "$WT"; issue environment 972 --teardown >/dev/null 2>&1; issue environment 972 2>&1; echo "EXIT=$?"
step "worktree.md mentions revoke"
grep -c -- '--revoke-cache\|--revoke-hook' "$QA_REPO/skills/issue-start/references/worktree.md"
step "D20 follow-up: repo-only hooksEnabled/autoSetup warning"
D2=$(mktemp -d "$QA_TMP_BASE/d20-XXXXXX"); git init -q "$D2/r" && cd "$D2/r" && printf 'x\n' > a && git add a && git commit -qm i
mkdir -p .issue && printf '{"git":{"worktrunk":{"hooksEnabled":true,"autoSetup":true}}}\n' > .issue/settings.json
printf '{"worktree":{"layout":"sibling"}}\n' > "$HOME/.issue/settings.json"
issue environment 1 --check 2>&1; echo "EXIT=$?"
cd /; rm -rf "${D2:?}"
cd /; rm -rf "${D:?}"
