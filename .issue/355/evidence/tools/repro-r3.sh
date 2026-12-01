#!/bin/bash
# 재진입 2차: 손상 scheduler 저장 파일 12종을 schedule mark 와 queue·doctor 가 같게 판정하는지. 사용: repro-r3.sh <커밋> <작업 폴더>
set -u
C=$1; W=$2; SRC=$(git rev-parse --show-toplevel)
rm -rf "${W:?}/tree"; mkdir -p "$W/tree"
git -C "$SRC" archive "$C" skills tools | tar -x -C "$W/tree"
IS=$W/tree/skills/issue-start/scripts/issue-start.mjs; IM=$W/tree/skills/issue-merge/scripts/issue-merge.mjs
SCHED=$W/tree/skills/issue-merge/scripts/issue-merge-scheduler.mjs; LOCK=$W/tree/skills/issue-merge/scripts/issue-lock.mjs
echo "commit $(git -C "$SRC" rev-parse --short "$C")"
for c in "history 없음" "history null" "settledOperations 없음" "issueId null" "retryCount 없음" "observedAt 객체" "observedAt 미래" "observedAt ISO 아님" "prNumber 가 키와 다름" "entries 배열" "baseBranch 다름" "repositoryId 다름"; do
  rm -rf "${W:?}/repo" "${W:?}/home"; mkdir -p "$W/repo" "$W/home"; export HOME=$W/home
  cd "$W/repo"; git init -q -b main; git -c user.name=r3 -c user.email=r3@example.invalid commit -q --allow-empty -m init
  F=$(CASE="$c" node --input-type=module -e "
const s = await import('$SCHED'); const l = await import('$LOCK');
const fs = await import('node:fs'); const path = await import('node:path');
const root = process.cwd(); const f = s.storePath(root, 'main'); fs.mkdirSync(path.dirname(f), { recursive: true });
const store = { schemaVersion: 1, repositoryId: l.repositoryId(l.repoIdentity(root)), baseBranch: 'main',
  entries: { 101: { prNumber: 101, issueId: 1, status: 'preflight', retryCount: 0, settledOperations: [], history: [] } } };
const c = process.env.CASE;
if (c === 'history 없음') delete store.entries[101].history;
if (c === 'history null') store.entries[101].history = null;
if (c === 'settledOperations 없음') delete store.entries[101].settledOperations;
if (c === 'issueId null') { store.entries[101].issueId = null; store.entries[101].status = 'merging'; store.entries[101].claimed = true; }
if (c === 'retryCount 없음') delete store.entries[101].retryCount;
if (c === 'observedAt 객체') store.entries[101].observedAt = {};
if (c === 'observedAt 미래') store.entries[101].observedAt = '2999-01-01T00:00:00.000Z';
if (c === 'observedAt ISO 아님') store.entries[101].observedAt = 'December 17, 1995 03:24:00';
if (c === 'prNumber 가 키와 다름') store.entries[101].prNumber = 999;
if (c === 'entries 배열') store.entries = [];
if (c === 'baseBranch 다름') store.baseBranch = 'other';
if (c === 'repositoryId 다름') store.repositoryId = '0000000000000000';
fs.writeFileSync(f, JSON.stringify(store)); console.log(f);")
  before=$(sha256sum < "$F")
  q=$(node "$IS" queue --json 2>/dev/null | node -e 'let d="";process.stdin.on("data",x=>d+=x).on("end",()=>{try{console.log(JSON.stringify(JSON.parse(d).unreadable.map(u=>u.error)))}catch{console.log("파싱 실패")}})')
  doc=$(node "$IS" doctor --offline 2>&1 | grep -E "^\[(ok|error|warn)\] queue" | head -1)
  out=$(node "$IM" schedule mark --base main --pr 101 --status resolving 2>&1); code=$?
  rel=$(node "$IM" schedule release --base main --pr 101 2>&1); rcode=$?
  echo "#### $c"
  echo "  queue unreadable: $q | doctor: $doc"
  echo "  schedule mark exit=$code | $(grep -m1 -E "SCHEDULER_|TypeError|ERROR" <<<"$out" | sed "s#$W#\$W#g")"
  echo "  schedule release exit=$rcode | $(grep -m1 -E "SCHEDULER_|TypeError|ERROR|\"pr\"" <<<"$rel" | sed "s#$W#\$W#g")"
  echo "  저장 파일 $( [ "$(sha256sum < "$F")" = "$before" ] && echo 그대로 || echo 바뀜)"
done
