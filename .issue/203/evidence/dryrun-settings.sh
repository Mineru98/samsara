#!/bin/sh
# Usage: sh dryrun-settings.sh <path/to/issue-start.mjs>
# 07 gap B 의 네 시나리오에서 worktree --dry-run 전후 저장소·HOME 파일 목록을 비교한다.
set -u
SCRIPT=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
COMMON=$(dirname "$SCRIPT")/issue-common.mjs
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
scenario() {
  name=$1 home_file=$2 layout=$3 commit_block=$4 runs=$5
  dir=$(mktemp -d) && export HOME="$dir/home" && mkdir -p "$(dirname "$HOME/$home_file")"
  printf '{"worktree":{"layout":"%s"}}\n' "$layout" > "$HOME/$home_file"
  git init -q --bare -b main "$dir/origin.git" && git clone -q "$dir/origin.git" "$dir/repo" 2>/dev/null && cd "$dir/repo"
  if [ "$commit_block" = yes ]; then
    node -e "import('$COMMON').then(m=>process.stdout.write(m.IGNORE_BLOCK.join('\n')+'\n'))" > .gitignore && git add -A
  fi
  git commit -q --allow-empty -m init && git push -q origin main
  before="$(git status --porcelain --ignored) | $(cd "$HOME" && find . -type f | sort | tr '\n' ' ')"
  i=0; while [ $i -lt "$runs" ]; do node "$SCRIPT" worktree 902 --slug x --dry-run --no-status >/dev/null 2>&1; i=$((i+1)); done
  after="$(git status --porcelain --ignored) | $(cd "$HOME" && find . -type f | sort | tr '\n' ' ')"
  [ "$before" = "$after" ] && result=unchanged || result="CHANGED: $after"
  echo "$name: $result"
  cd / && rm -rf "$dir"
}
scenario "1 sibling, 무시 블록 커밋됨" .issue/settings.json sibling yes 1
scenario "2 children, 무시 블록 없음" .issue/settings.json children no 1
scenario "3 children, 무시 블록 없음, 2회 연속" .issue/settings.json children no 2
scenario "4 ~/.issue-plugin/settings.json 만 있음" .issue-plugin/settings.json sibling yes 1
