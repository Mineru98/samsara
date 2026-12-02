#!/usr/bin/env bash
. "$(dirname "$0")/common.sh"
OUT=$SP/o61.tmp; ERR=$SP/e61.tmp
rm -rf "${SP:?}/t61" && git clone -q --no-local -b main $SP/bare.git $SP/t61 && cd $SP/t61 && git config user.email q@q && git config user.name qa
S=$R/skills/issue-start/scripts/issue-start.mjs; M=$R/skills/issue-merge/scripts/issue-merge.mjs; G=$R/skills/gh-setup/scripts/gh-env.mjs; GP=$R/skills/gh-setup/scripts/gh_env.py
F=$EV/61-path-errors.txt; : > $F
r() { label=$1; shift; setsid -w timeout 40 "$@" >$OUT 2>$ERR </dev/null; c=$?
  stack=$(grep -c -E '^ +at |node:internal|node:fs|Traceback' $OUT $ERR | awk -F: '{s+=$2} END{print s+0}')
  raw=$(grep -c -E 'ELOOP|ENOTDIR|EACCES|EEXIST|ENOENT|lstat|mkdir' $OUT $ERR | awk -F: '{s+=$2} END{print s+0}')
  { echo "## $label exit=$c 스택줄=$stack 원문코드줄=$raw"; echo "--stdout(앞 3줄)--"; head -3 $OUT|cut -c1-250; echo "--stderr(앞 4줄)--"; head -4 $ERR|cut -c1-420; echo; } >> $F
  printf '%-46s exit=%-3s stack=%s raw=%s | %s\n' "$label" "$c" "$stack" "$raw" "$(head -1 $ERR | cut -c1-150)"; }
mkh() { H=$SP/h61-$1; chmod -R u+rwx "${H:?}" 2>/dev/null; rm -rf "${H:?}"; mkdir -p "$H"; echo "$H"; }
cmds() { tag=$1
  r "$tag start operations" node $S operations
  r "$tag start locks" node $S locks
  r "$tag start doctor --offline" node $S doctor --offline
  r "$tag start doctor --offline --json" node $S doctor --offline --json
  r "$tag start overview 1 --offline" node $S overview 1 --offline
  r "$tag merge schedule --base main" node $M schedule --base main
  r "$tag ghenv config get terminals" node $G config get terminals
  r "$tag ghenv plan" node $G plan --os linux
  r "$tag ghenv install --dry-run" node $G install --dry-run --os linux
  r "$tag ghenv detect" node $G detect --os linux
  r "$tag ghenv status" node $G status
  r "$tag ghenv.py config get terminals" python3 $GP config get terminals
  r "$tag ghenv.py plan" python3 $GP plan --os linux
  r "$tag ghenv.py detect" python3 $GP detect --os linux; }
export HOME=$(mkh loop-dir); ln -s .issue $HOME/.issue; echo "### HOME A: ~/.issue 가 자기 자신을 가리키는 링크 루프" >> $F; echo "### A"; cmds A-loopdir
export HOME=$(mkh settings-loop); mkdir -p $HOME/.issue; ln -s settings.json $HOME/.issue/settings.json; echo "### HOME B: settings.json 링크 루프" >> $F; echo "### B"; cmds B-settingsloop
export HOME=$(mkh file); echo x > $HOME/.issue; echo "### HOME C: ~/.issue 가 일반 파일" >> $F; echo "### C"; cmds C-file
export HOME=$(mkh ro); mkdir -p $HOME/.issue/locks; chmod 500 $HOME/.issue; echo "### HOME D: ~/.issue 쓰기 불가(500)" >> $F; echo "### D"; cmds D-ro; chmod 700 $HOME/.issue
export HOME=$(mkh locks-ro); mkdir -p $HOME/.issue/locks; chmod 500 $HOME/.issue/locks; echo "### HOME E: ~/.issue/locks 쓰기 불가(500)" >> $F; echo "### E"; cmds E-locksro; chmod 700 $HOME/.issue/locks
export HOME=$(mkh locks-loop); mkdir -p $HOME/.issue; ln -s locks $HOME/.issue/locks; echo "### HOME F: ~/.issue/locks 링크 루프" >> $F; echo "### F"; cmds F-locksloop
export HOME=$(mkh repo-loop); cd $SP/t61; rm -rf .git/samsara; ln -s samsara .git/samsara; echo "### 저장소 .git/samsara 링크 루프 (HOME 정상)" >> $F; echo "### G"
r "G start doctor --offline" node $S doctor --offline
r "G start doctor --offline --json" node $S doctor --offline --json
r "G start operations" node $S operations
r "G start locks" node $S locks
rm -f .git/samsara
for d in loop-dir settings-loop file ro locks-ro locks-loop repo-loop; do chmod -R u+rwx "${SP:?}/h61-$d" 2>/dev/null; done
