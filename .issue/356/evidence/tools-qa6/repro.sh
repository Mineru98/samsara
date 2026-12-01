#!/bin/bash
# usage: repro.sh <repo> : X03 ①~⑤ + H15 재현. HOME·저장소·gh 는 모두 임시.
set -u
R=$(cd "$1" && pwd)
T=$(mktemp -d); export HOME=$T
case "$HOME" in /home/mineru|/home/mineru/|"") echo 'HOME 미격리'; exit 99;; esac
export XDG_CONFIG_HOME=$T/.config GIT_CONFIG_GLOBAL=$T/.gitconfig GIT_CONFIG_NOSYSTEM=1
git config --global user.name qa; git config --global user.email qa@example.invalid; git config --global init.defaultBranch main
mkdir -p "$T/bin" "$T/.issue"; echo '{"worktree":{"layout":"sibling"}}' > "$T/.issue/settings.json"
printf '#!/bin/sh\necho "GH $*" >> "%s"\nexit 1\n' "$T/gh.log" > "$T/bin/gh"; chmod +x "$T/bin/gh"; export PATH=$T/bin:$PATH
git init -q --bare "$T/remote.git"; git clone -q "$T/remote.git" "$T/work" 2>/dev/null
cd "$T/work"; echo hi > README.md; git add .; git commit -qm init; git push -q origin HEAD:main; git remote set-head origin main >/dev/null 2>&1
echo "REPO_SHA=$(git -C "$R" rev-parse HEAD)"
S=$R/skills/issue-start/scripts/issue-start.mjs; M=$R/skills/issue-merge/scripts/issue-merge.mjs; E=$R/skills/issue-end/scripts/issue-end.mjs
V=$R/skills/issue-version/scripts/issue-version.mjs; RV=$R/skills/issue-review/scripts/issue-review.mjs
st() { echo "branches=$(git branch --list | wc -l) worktrees=$(git worktree list | wc -l) gh=$( [ -f "$T/gh.log" ] && wc -l < "$T/gh.log" || echo 0)"; }
run() { local lab=$1 sc=$2; shift 2; rm -f "$T/gh.log"; b=$(st)
  timeout 60 node "$sc" "$@" >"$T/o" 2>"$T/e" </dev/null; rc=$?; a=$(st)
  printf '### [%s] %s %s -> exit=%s stdout=%sB stderr줄=%s 사용법블록=%s | before %s | after %s\n' "$lab" "$(basename "$sc")" "$*" "$rc" "$(wc -c <"$T/o")" "$(wc -l <"$T/e")" "$(grep -c '^사용법' "$T/e")" "$b" "$a"
  head -2 "$T/e" | cut -c1-200 | sed 's/^/    e| /'; head -2 "$T/o" | cut -c1-200 | sed 's/^/    o| /'
  [ -f "$T/gh.log" ] && sed 's/^/    gh| /' "$T/gh.log" | head -4
  for w in $(git worktree list --porcelain | awk '/^worktree /{print $2}' | grep -v "^$T/work$"); do git worktree remove --force "$w" >/dev/null 2>&1; done
  for br in $(git branch --list 'fix/*' 'feat/*' 'chore/*' 'docs/*' 'refactor/*' | tr -d '* +'); do git branch -D "$br" >/dev/null 2>&1; done; }
A=--allow-pending-predecessors
echo "######## ① H03"
run H03 $S worktree 62 --slug --dry-run $A
run H03 $S worktree 62 --slug $A --dry-run
run H03 $S worktree 62 --dry-run --slug $A
run H03 $S worktree 62 --base --dry-run $A
run H03 $S worktree 62 --path --dry-run $A
run H03 $S worktree 62 --branch --dry-run $A
run H03 $S worktree 62 --prefix --dry-run $A
run H03 $S worktree 62 --slug ok --dismiss --dry-run $A
run H03 $S worktree 62 --layout bogus --dry-run $A
run H03 $S base --set
run H03 $S fetch 62 --repo --dry-run $A
run H03-ctl $S worktree 62 --slug ok --dry-run $A
run H03-merge $M cleanup --worktree "$T/nope" --branch --dry-run
run H03-end $E mirror --issue 62 --base --push
echo "######## ② H04"
for v in 0 99999999999999999999; do
  run H04 $S overview $v
  run H04 $M candidates --base main --live $v
  run H04 $M candidates --base main --owned $v
  run H04 $M schedule --base main --live $v
  run H04 $M schedule --base main --owned $v
done
run H04 $M schedule release --base main --owned 0
echo "######## ③ H05"
run H05 $S agent-launch qa-x --wait-ms abc -- true
run H05 $S agent-launch qa-x --wait-ms -5 -- true
run H05 $S agent-launch qa-x --wait-ms -- true
run H05 $S agent-launch qa-x --observed-at abc -- true
echo "######## ④ H06"
mkdir -p "$T/wt-dummy"; echo '{}' > "$T/empty.json"
run H06 $M resolver ladder --runner bogus
run H06 $M resolver run --runner bogus --worktree "$T/wt-dummy" --step 1 --prompt-file "$T/empty.json" --out "$T/o1"
run H06 $M resolver runner --set bogus
run H06-ctl $M resolver ladder
echo "######## ⑤ H14"
for a in "overview 5 --bogus" "overview abc" "doctor --bogus" "operations --bogus" "locks --bogus" "worktrees --bogus" "queue --bogus" "phase"; do run H14 $S $a; done
for a in "set 01.2.3" "set" "bump bogus" "bump"; do run H14 $V $a; done
run H14 $RV record
echo "######## H15"
for v in abc 0; do
  run H15 $M schedule hold --base main --pr $v --reason x
  run H15 $M schedule mark --base main --pr $v --status preflight
  run H15 $M schedule release --base main --pr $v
done
rm -rf "${T:?}"
