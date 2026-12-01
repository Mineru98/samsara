#!/bin/bash
# S06 손상 설정(사용자·저장소) 와 손상 journal 이 각 명령에서 어떻게 보이는가
S=$1; E=$(dirname $0); K=$S/repo/skills; IS=$K/issue-start/scripts/issue-start.mjs
bash $E/fixture.sh $S s06; D=$S/fx/s06; export HOME=$D/home; cd $D/repo
run(){ echo "\$ $*"; "$@" 2>&1 | head -${LINES_MAX:-8} | cut -c1-210; echo "  → exit=${PIPESTATUS[0]}"; }
for BAD in '{"worktree":{"layout":' '' '[]' 'null' '"str"' '{"worktree":"sibling"}' '{"worktree":{"layout":"diagonal"}}' '{"git":{"baseBranch":123}}' '{"__proto__":{"x":1}}' $'\xff\xfe\x00bin'; do
  echo "########## 사용자 설정 내용: $(printf %q "$BAD")"
  printf '%s' "$BAD" > $HOME/.issue/settings.json
  run node $IS worktree 51 --slug e --dry-run
  run node $IS doctor --offline
  run node $K/issue-create/scripts/issue-create.mjs mode
done
echo "########## 저장소 설정 손상"
echo '{"worktree":{"layout":"sibling"}}' > $HOME/.issue/settings.json
for BAD in '{"git":' '[]' '{"git":{"baseBranch":"nonexistent-branch"}}'; do
  printf '%s' "$BAD" > $D/repo/.issue/settings.json
  echo "--- 저장소 설정: $BAD"
  run node $IS base
  run node $IS worktree 51 --slug e --dry-run
done
