#!/bin/bash
# t205.sh <S> <code-root>
# #205 QA cycle 1 결함 D13·D14·D15 와 qa-func-git 4.6 시나리오 재현. 모든 쓰기는 $S/t205 아래 격리 HOME·로컬 bare remote 로만 한다.
S=${1:?}; CODE=${2:?}; IS=$CODE/skills/issue-start/scripts/issue-start.mjs; REAL_GIT=$(command -v git)
B=$S/t205; rm -rf "${B:?}"; mkdir -p "$B/bin"
cat > "$B/bin/git" <<WRAP
#!/bin/sh
# QA_KILL_AFTER 를 담은 git 호출이 끝나면 부른 node 프로세스(PPID)를 한 번만 SIGKILL 한다.
$REAL_GIT "\$@"; rc=\$?
case "\$*" in *"\$QA_KILL_AFTER"*) [ -n "\$QA_KILL_AFTER" ] && [ ! -e "\$QA_KILL_ONCE" ] && { : > "\$QA_KILL_ONCE"; kill -9 \$PPID; };; esac
exit \$rc
WRAP
chmod +x "$B/bin/git"

fx() { # fx <name> : $D/{origin.git,repo,home}, 이슈 129 메타데이터
  D=$B/$1; mkdir -p "$D/home/.issue"
  export HOME=$D/home GIT_CONFIG_GLOBAL=$D/home/.gitconfig GIT_CONFIG_NOSYSTEM=1
  git config --global user.name q; git config --global user.email q@q
  git init -q --bare -b main "$D/origin.git"; git init -q -b main "$D/repo"; cd "$D/repo"
  printf '.issue/**\n' > .gitignore; echo a > a.txt; git add -A; git commit -qm init
  git remote add origin "$D/origin.git"; git push -q origin main; git fetch -q origin; git remote set-head origin main
  mkdir -p .issue/129; echo '{"number":129,"labels":[{"name":"bug"}],"body":"원본 본문"}' > .issue/129/issue.json
  echo '# plan' > .issue/129/plan.md
  echo '{"git":{"baseBranch":"main"}}' > .issue/settings.json
  echo '{"worktree":{"layout":"sibling"}}' > "$D/home/.issue/settings.json"
  WT=$D/repo-issue-129; SRC=$D/repo/.issue/129; DST=$WT/.issue/129
}
st() { node "$IS" worktree 129 --slug herdr-tab --no-status "$@" 2>&1 | sed "s#$S#\$S#g"; echo "exit=${PIPESTATUS[0]}"; }
killed_after_add() { QA_KILL_AFTER="worktree add" QA_KILL_ONCE=$D/killed PATH=$B/bin:$PATH node "$IS" worktree 129 --slug herdr-tab --no-status >/dev/null 2>&1; echo "중단 실행 exit=$? (137=SIGKILL)"; }
jr() { node -e "const fs=require('fs');const d='$D/repo/.git/samsara/journal';console.log('journal', fs.readdirSync(d).filter(f=>f.endsWith('.json')).map(f=>{const r=JSON.parse(fs.readFileSync(d+'/'+f));return r.status+(r.errorCode?'/'+r.errorCode:'')}).join(','))"; }
cmpdir() { echo "diff -r 원본 대 워크트리: $(diff -r "$SRC" "$DST" 2>&1 | wc -l)줄"; }

echo "######## D13-a 결정적: worktree add 뒤 중단 + 대상 issue.json 이 잘린(0바이트) 상태"
fx d13a; killed_after_add; jr
mkdir -p "$DST"; : > "$DST/issue.json"
echo "--- 재실행(--recover 없음)"; st
echo "issue.json 크기 워크트리=$(stat -c %s "$DST/issue.json") 원본=$(stat -c %s "$SRC/issue.json")"; jr
echo "--- --recover"; st --recover
echo "issue.json 크기 워크트리=$(stat -c %s "$DST/issue.json") 원본=$(stat -c %s "$SRC/issue.json")"; cmpdir; jr

echo "######## D13-b 결정적: 크기는 같고 내용만 다른 파일"
fx d13b; killed_after_add
mkdir -p "$DST"; echo '# PLAN' > "$DST/plan.md"
echo "--- 재실행(--recover 없음)"; st
echo "--- --recover"; st --recover; cmpdir; jr

echo "######## D13-c 실측: 64MB 파일 복사 도중 SIGKILL"
fx d13c; head -c 67108864 /dev/urandom > "$SRC/big.bin"
node "$IS" worktree 129 --slug herdr-tab --no-status > "$D/run1.out" 2>&1 & P=$!
until [ -e "$DST/big.bin" ] || [ -n "$(ls -A "$DST" 2>/dev/null | grep big)" ]; do :; done
kill -9 $P; wait $P 2>/dev/null; echo "중단 실행 exit=$? (137=SIGKILL)"
echo "kill 시점 워크트리 big.bin 크기=$(stat -c %s "$DST/big.bin" 2>/dev/null || echo 없음) 원본=$(stat -c %s "$SRC/big.bin")"; ls -A "$DST"
echo "--- 재실행(--recover 없음)"; st | grep -E "RECOVERY|HOLD|✓|✗|·|exit="
echo "--- --recover"; st --recover | grep -E "RECOVERY|HOLD|✓|✗|·|개 파일|exit="
cmpdir; ls -A "$DST"; jr; rm -f "${SRC:?}/big.bin" "${DST:?}/big.bin"

echo "######## D13-d 중단 뒤 남은 임시 파일(원본에서는 사라진 파일의 .samsara-copy)"
fx d13d; killed_after_add
mkdir -p "$DST"; cp "$SRC/issue.json" "$SRC/plan.md" "$DST/"; echo partial > "$DST/.gone.txt.samsara-copy"
echo "--- 재실행(--recover 없음)"; st | grep -E "RECOVERY|HOLD|✓|✗|·|exit="
echo "--- --recover"; st --recover | grep -E "RECOVERY|HOLD|✓|✗|·|exit="; echo "워크트리 쪽 목록: $(ls -A "$DST" | tr '\n' ' ')"; cmpdir; jr

echo "######## D15-c 워크트리 쪽 .issue/129 에 쓸 수 없음"
fx d15c; killed_after_add; mkdir -p "$DST"; chmod 500 "$DST"
st --recover | grep -E "RECOVERY|HOLD|✓|✗|·|exit=|at "; chmod 700 "$DST"; echo "남은 임시 파일: $(ls -A "$DST" | grep -c samsara-copy)"
echo "--- 권한 복구 뒤 --recover"; st --recover | grep -E "RECOVERY|HOLD|✓|✗|exit="; cmpdir; jr

echo "######## D15-a 읽을 수 없는(EACCES) 메타데이터 파일"
fx d15a; echo secret > "$SRC/unreadable.txt"; chmod 000 "$SRC/unreadable.txt"
st | head -14; jr; git -C "$D/repo" worktree list | wc -l
chmod 644 "$SRC/unreadable.txt"
echo "--- 권한 복구 뒤 재실행"; st | grep -E "RECOVERY|HOLD|✓|✗|·|exit="
echo "--- --recover"; st --recover | grep -E "RECOVERY|HOLD|✓|✗|·|개 파일|exit="; cmpdir; jr

echo "######## D15-b FIFO 메타데이터"
fx d15b; mkfifo "$SRC/pipe"
st | head -14; jr
rm -f "${SRC:?}/pipe"
echo "--- FIFO 제거 뒤 재실행"; st | grep -E "RECOVERY|HOLD|✓|✗|·|exit="
echo "--- --recover"; st --recover | grep -E "RECOVERY|HOLD|✓|✗|·|개 파일|exit="; cmpdir; jr

echo "######## D14 T59: worktree add 뒤 중단, 워크트리 디렉터리 삭제(등록만 남음)"
fx t59; killed_after_add; rm -rf "${WT:?}"
st --recover; jr

echo "######## 4.6 T06: worktree add 뒤 중단 → operations → 재실행 → --recover → 재요청"
fx t06; killed_after_add
node "$IS" operations 2>&1 | grep -E "worktree-create|재조정|·" | sed "s#$S#\$S#g"
echo "--- 재실행"; st | grep -E "RECOVERY|HOLD|exit="
echo "--- --recover"; st --recover | grep -E "RECOVERY|HOLD|✓|개 파일|exit="; cmpdir
echo "--- 재요청"; st | grep -E "RECOVERY|HOLD|✓|개 파일|exit="; jr
echo "worktrees=$(git -C "$D/repo" worktree list | wc -l) branches=$(git -C "$D/repo" for-each-ref refs/heads | wc -l)"

echo "######## 4.6 T33·T57: 중단 뒤 다른 주체가 워크트리를 다른 브랜치로 전환·커밋"
fx t33; killed_after_add
git -C "$WT" switch -q -c other; echo user > "$WT/user.txt"; git -C "$WT" add user.txt; git -C "$WT" commit -qm user
st --recover | grep -E "RECOVERY|HOLD|·|exit="; echo "사용자 파일: $(cat "$WT/user.txt") 브랜치: $(git -C "$WT" branch --show-current)"

echo "######## 4.6 T08: 같은 브랜치에서 사용자 미커밋 변경"
fx t08; killed_after_add
echo precious > "$WT/precious.txt"; echo edit >> "$WT/a.txt"
st --recover | grep -E "RECOVERY|HOLD|·|exit="; git -C "$WT" status --short; cat "$WT/precious.txt"
