#!/bin/bash
# 재진입(merge 보류 리뷰) 두 건 재현. 사용: repro-r2.sh <커밋> <작업 폴더>
# (1) 타입이 틀린·손상된 설정 속 credential 이 doctor 텍스트·JSON 에 나오는지
# (2) 배열 status 를 schedule mark 와 queue(overview 판정)가 같게 보는지
set -u
C=$1; W=$2; SRC=$(git rev-parse --show-toplevel)
rm -rf "${W:?}/tree" "${W:?}/repo" "${W:?}/home"; mkdir -p "$W/tree" "$W/repo" "$W/home/.issue"
git -C "$SRC" archive "$C" skills tools | tar -x -C "$W/tree"
IS=$W/tree/skills/issue-start/scripts/issue-start.mjs; IM=$W/tree/skills/issue-merge/scripts/issue-merge.mjs
export HOME=$W/home; cd "$W/repo"; git init -q -b main; git -c user.name=r2 -c user.email=r2@example.invalid commit -q --allow-empty -m init
echo "commit $(git -C "$SRC" rev-parse --short "$C")"
SECRET=LEAK-R2-X1  # 증거 secret 검사(12자 이상 따옴표 값)에 걸리지 않는 가짜 값
echo "#### (1) 설정 credential 노출: 출력에 '$SECRET' 가 몇 번 나오는가"
for body in \
  '{"worktree":[{"password":"'$SECRET'"}]}' \
  '{"git":{"baseBranch":{"password":"'$SECRET'"}}}' \
  '{"password":"'$SECRET'",' \
  '{"schemaVersion":[{"password":"'$SECRET'"}]}'; do
  printf '%s' "$body" > "$HOME/.issue/settings.json"
  t=$(node "$IS" doctor --offline 2>&1); j=$(node "$IS" doctor --offline --json 2>&1)
  echo "설정 $body"
  echo "  text 노출 $(grep -o "$SECRET" <<<"$t" | wc -l)회 | json 노출 $(grep -o "$SECRET" <<<"$j" | wc -l)회"
  grep -E "SETTINGS_" <<<"$t" | sed "s#$W#\$W#g; s/^/  | /" | head -3
done
rm -f "$HOME/.issue/settings.json"
echo "#### (2) 배열 status [\"preflight\"] 항목"
F=$(node --input-type=module -e "
const s = await import('$W/tree/skills/issue-merge/scripts/issue-merge-scheduler.mjs');
const l = await import('$W/tree/skills/issue-merge/scripts/issue-lock.mjs');
const root = process.cwd(); const f = s.storePath(root, 'main');
const fs = await import('node:fs'); fs.mkdirSync((await import('node:path')).dirname(f), { recursive: true });
fs.writeFileSync(f, JSON.stringify({ schemaVersion: 1, repositoryId: l.repositoryId(l.repoIdentity(root)), baseBranch: 'main',
  entries: { 101: { prNumber: 101, issueId: 1, status: ['preflight'], history: [] } } }));
console.log(f);")
echo "queue(overview 와 같은 판정): $(node "$IS" queue --json 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.stringify(JSON.parse(d).unreadable)))')"
out=$(node "$IM" schedule mark --base main --pr 101 --status resolving 2>&1); code=$?
echo "schedule mark → exit=$code"; sed "s#$W#\$W#g; s/^/  | /" <<<"$out" | head -3
echo "mark 뒤 저장된 status: $(node -e 'console.log(JSON.stringify(require(process.argv[1]).entries[101].status))' "$F")"
