#!/usr/bin/env bash
# #618 전후 비교. 임시 저장소에서 실제 CLI 를 돌린다. usage: probe.sh <plugin-root>
set -u
R=$1; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE HERDR_ENV HERDR_PANE_ID HERDR_WORKSPACE_ID HERDR_TAB_ID
git init -q -b main "$T/repo"; cd "$T/repo" || exit 1
git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m init
mkdir -p .issue
S="$R/skills/issue-start/scripts/issue-start.mjs"
run() { echo "\$ $1"; shift; "$@" 2>&1 | sed "s#$T#<tmp>#g" | head -4; echo "exit=${PIPESTATUS[0]}"; echo; }
echo "## 설정·옵션 없음"; run "issue-start flow 59" node "$S" flow 59
echo "## 옵션 merge"; run "issue-start flow 59 --until merge" node "$S" flow 59 --until merge
echo "## 잘못된 값"; run "issue-start flow 59 --until deploy" node "$S" flow 59 --until deploy
echo '{"flow":{"until":"pr"}}' > .issue/settings.json
echo "## 저장소 설정 pr"; run "issue-start flow 60" node "$S" flow 60
echo "## 저장소 설정 pr + 옵션 release"; run "issue-start flow 60 --until release" node "$S" flow 60 --until release
echo '{"flow":{"until":"release"}}' > .issue/settings.json
echo "## 저장소 설정 release"; run "issue-start flow 61" node "$S" flow 61
echo "## 승인 근거 옵션"; run "issue-merge approve --operation pr-merge --flow" node "$R/skills/issue-merge/scripts/issue-merge.mjs" approve --operation pr-merge --batch-file none --flow
