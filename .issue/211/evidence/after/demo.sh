#!/bin/sh
# #211 환경 준비 흐름 재현. 임시 저장소·가짜 HOME 에서만 돈다.
# 사용: sh .issue/211/evidence/after/demo.sh <플러그인 루트>
set -u
ROOT=$(cd "${1:-.}" && pwd)
S="$ROOT/skills/issue-start/scripts"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
mkdir -p "$HOME/.issue"
echo '{"worktree":{"layout":"sibling"},"git":{"worktrunk":{"hooksEnabled":true,"autoSetup":true}}}' > "$HOME/.issue/settings.json"

git init -q --bare -b main "$T/origin.git"
git init -q -b main "$T/repo" && cd "$T/repo"
printf '.issue/**\n!.issue/*/\n!.issue/*/evidence/\n!.issue/*/evidence/**\nnode_modules/\n' > .gitignore
mkdir -p .config && printf 'pre-start = "sleep 1 && echo ready > setup-done.txt && git update-index --refresh >/dev/null"\npost-start = "npm run dev"\n' > .config/wt.toml
printf 'setup-done.txt\n' >> .gitignore
echo x > README.md && git add -A && git commit -qm init
git remote add origin "$T/origin.git" && git push -q origin main && git fetch -q origin && git remote set-head origin main
mkdir -p .issue/7 node_modules/pkg && echo '{"number":7,"labels":[{"name":"bug"}],"body":""}' > .issue/7/issue.json
echo 'module.exports=1' > node_modules/pkg/index.js && echo 'TOKEN=secret' > node_modules/pkg/.env

step() { printf '\n$ %s\n' "$*"; "$@"; echo "exit=$?"; }
WT="$T/repo-issue-7"

step node "$S/issue-start.mjs" environment 7 --approve-cache node_modules
step node "$S/issue-start.mjs" environment 7 --approve-cache .issue
step node "$S/issue-start.mjs" worktree 7 --slug demo --no-status
cd "$WT"
step node "$S/capture.mjs" --url http://127.0.0.1:9/ --out .issue/7/evidence/before/a.webp
step node "$S/issue-start.mjs" guard
step node "$S/issue-start.mjs" environment 7 --approve-hook pre-start
node "$S/issue-start.mjs" environment 7 > "$T/setup.out" 2>&1 &
SETUP=$!
sleep 0.5
step node "$S/capture.mjs" --url http://127.0.0.1:9/ --out .issue/7/evidence/before/a.webp
wait "$SETUP"; echo "(setup pid $SETUP) exit=$?"; cat "$T/setup.out"
step node "$S/issue-start.mjs" environment 7 --check
printf '\n$ ls -A node_modules/pkg\n'; ls -A node_modules/pkg
printf '\n$ cat .issue/7/environment.json (발췌)\n'
node -e 'const r=require("./.issue/7/environment.json");console.log(JSON.stringify({status:r.status,errorCode:r.errorCode,hooks:r.hooks,cache:r.cache,port:r.resources.port},null,1))'
step node "$S/issue-start.mjs" environment 7 --teardown
