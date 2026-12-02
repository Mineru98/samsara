#!/bin/bash
# usage: value-empty-sweep.sh <repo> : QA cycle 5 edge s53(CLI × 하위 명령 × 값 옵션 41개)에 값 '' 변형을 더한 전수 스윕.
# 기대: 빈 값으로 exit 0 인 경우 0건, 스택·undefined·무한 대기 0, 임시 저장소의 브랜치·워크트리 변화 0. HOME·gh·herdr 는 임시·가짜.
set -u
R=$(cd "$1" && pwd)
T=$(mktemp -d)
H=$T/home; mkdir -p "$H/.issue" "$T/bin"; export HOME="$H"
case "$HOME" in /home/mineru|/home/mineru/|"") echo 'HOME 미격리'; exit 99;; esac
export XDG_CONFIG_HOME=$H/.config GIT_CONFIG_GLOBAL=$H/.gitconfig GIT_CONFIG_NOSYSTEM=1
git config --global user.name qa; git config --global user.email qa@example.invalid; git config --global init.defaultBranch main
echo '{"worktree":{"layout":"sibling"}}' > "$H/.issue/settings.json"
for b in gh herdr; do printf '#!/bin/sh\necho "%s $*" >> "%s/calls.log"\nexit 1\n' "$b" "$T" > "$T/bin/$b"; chmod +x "$T/bin/$b"; done
export PATH=$T/bin:$PATH
[ "$(command -v herdr)" = "$T/bin/herdr" ] || { echo "실제 herdr 가 잡힌다"; exit 97; }
git init -q --bare "$T/remote.git"; git clone -q "$T/remote.git" "$T/work" 2>/dev/null; cd "$T/work" || exit 1
printf '.issue/**\n' > .gitignore; echo hi > README.md; git add .; git commit -qm init; git push -q origin HEAD:main; git remote set-head origin main >/dev/null 2>&1
mkdir -p .issue/129; echo '{"number":129,"labels":[{"name":"bug"}],"body":"본문\n"}' > .issue/129/issue.json
echo '{"git":{"baseBranch":"main"}}' > .issue/settings.json
echo "REPO_SHA=$(git -C "$R" rev-parse HEAD)"
VALOPTS="repo base issue head branch worktree method integration comment-file facts onto ref scanner mirrorRef slug prefix layout path timeout set for out request batch-file operation critic version from to notes-file observed-at wait-ms pr live owned step prompt-file runner downloader distro os"
CREATE_OPTS="title body-file label request-file duplicate-review-file duplicate-decision-id assignee bump remove-label limit state color desc"
declare -A SUBS=(
  [issue-start]="fetch worktree environment guard commit-check evidence-init evidence-commit evidence-mirror evidence-urls report-check branch-push migrate sync-base base status operations worktrees locks queue agents doctor overview agent-launch"
  [issue-end]="context init commit mirror urls report-check pr-body-check ontology-guard commit-check branch-push pure-tree sync-base status"
  [issue-merge]="inventory base-tree plan-dir preflight resolve resolver ci approve merge close unblocked deps candidates schedule status cleanup"
  [issue-version]="current plan set bump notes pr release"
  [issue-review]="record skip"
  [issue-create]="mode gate search labels create unlabeled label ensure-label status version-label" )
tot=0; rc0=0; flag=0; base_state="$(git branch --list | wc -l)/$(git worktree list | wc -l)"
for cli in issue-start issue-end issue-merge issue-version issue-review issue-create; do
  opts=$VALOPTS; [ $cli = issue-create ] && opts="$VALOPTS $CREATE_OPTS"
  for sub in ${SUBS[$cli]}; do for o in $opts; do
    tot=$((tot+1)); timeout 10 node "$R/skills/$cli/scripts/$cli.mjs" $sub --$o '' >"$T/o" 2>"$T/e" </dev/null; rc=$?
    sig=""
    cat "$T/o" "$T/e" | grep -qE '^    at |node:internal' && sig="$sig STACK"
    cat "$T/o" "$T/e" | grep -q 'undefined' && sig="$sig UNDEF"
    [ $rc = 124 ] && sig="$sig HANG"
    [ -n "$sig" ] && { flag=$((flag+1)); echo "FLAG$sig rc=$rc $cli $sub --$o '' | $(head -c 120 "$T/e" | tr '\n' '~')"; }
    [ $rc = 0 ] && { rc0=$((rc0+1)); echo "RC0 $cli $sub --$o '' | $(head -c 100 "$T/o" | tr '\n' '~')"; }
  done; git worktree prune 2>/dev/null; done
done
after_state="$(git branch --list | wc -l)/$(git worktree list | wc -l)"
echo "총 ${tot} 호출, 빈 값 exit 0 = ${rc0} 건, 위험 신호 ${flag} 건, 브랜치/워크트리 ${base_state} -> ${after_state}"
cd / && rm -rf "${T:?}"
