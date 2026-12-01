#!/bin/bash
# e17.sh <worktree>: 19-gap-repro.diff 와 같은 자리(brief fresh-unknown 테스트의 lock 기록 직후, attempt 직전)에 GAP_MS 지연을 넣고 파일 전체를 GAP 0·10·50ms 로 돌린다
WT=${1:?}; C=$(mktemp -d); trap 'rm -rf "${C:?}"' EXIT
cp "$WT/tools/shared/issue-lock.mjs" "$WT/tools/shared/issue-lock.test.mjs" "$C/"
LINE=$(grep -n "repoWithWorktree('brief-fresh-unknown')" "$C/issue-lock.test.mjs" | cut -d: -f1)
AT=$(awk -v s=$LINE 'NR>s && /fs.writeFileSync\(file/ {print NR; exit}' "$C/issue-lock.test.mjs")
sed -i "${AT}a\\    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Number(process.env.GAP_MS));" "$C/issue-lock.test.mjs"
sed -n "$((LINE-1))p;${AT},$((AT+1))p" "$C/issue-lock.test.mjs"
cd "$C"
for g in 0 10 50; do echo "--- GAP_MS=$g"; TMPDIR=$C GAP_MS=$g node --test issue-lock.test.mjs 2>&1 | grep -E "^ℹ (pass|fail)|brief waiter|AssertionError" | sed 's/ ([0-9.]*ms)//' | sort -u; done
