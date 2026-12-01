#!/bin/bash
# 마지막 재진입: #356 문구 규칙 3건. 사용: repro-r4.sh <커밋> <작업 폴더>
set -u
C=$1; W=$2; SRC=$(git rev-parse --show-toplevel)
rm -rf "${W:?}/tree" "${W:?}/repo" "${W:?}/home"; mkdir -p "$W/tree" "$W/repo" "$W/home/.issue"
git -C "$SRC" archive "$C" skills tools | tar -x -C "$W/tree"
IS=$W/tree/skills/issue-start/scripts/issue-start.mjs; IM=$W/tree/skills/issue-merge/scripts/issue-merge.mjs
export HOME=$W/home; cd "$W/repo"; git init -q -b main; git -c user.name=r4 -c user.email=r4@example.invalid commit -q --allow-empty -m init
echo "commit $(git -C "$SRC" rev-parse --short "$C")"
echo "#### (1) scheduler 항목의 status·prNumber, 파일의 schemaVersion 이 없을 때 schedule mark 사유"
for field in status prNumber schemaVersion; do
  FIELD=$field node --input-type=module -e "
const s = await import('$W/tree/skills/issue-merge/scripts/issue-merge-scheduler.mjs');
const l = await import('$W/tree/skills/issue-merge/scripts/issue-lock.mjs');
const fs = await import('node:fs'); const path = await import('node:path');
const root = process.cwd(); const f = s.storePath(root, 'main'); fs.mkdirSync(path.dirname(f), { recursive: true });
const e = { prNumber: 101, issueId: 1, status: 'preflight', retryCount: 0, settledOperations: [], history: [] };
delete e[process.env.FIELD];
const store = { schemaVersion: 1, repositoryId: l.repositoryId(l.repoIdentity(root)), baseBranch: 'main', entries: { 101: e } };
delete store[process.env.FIELD];
fs.writeFileSync(f, JSON.stringify(store));"
  out=$(node "$IM" schedule mark --base main --pr 101 --status resolving 2>&1)
  echo "$field 없음 → $(grep -m1 -E 'SCHEDULER_|✗|ERROR' <<<"$out" | sed "s#$W#\$W#g")"
  echo "  undefined·null 표기 $(grep -cE "undefined|null" <<<"$out")회"
done
echo "#### (2) 손상 사용자 설정 → doctor --offline 의 settings 줄"
printf '{ broken' > "$HOME/.issue/settings.json"
node "$IS" doctor --offline 2>&1 | grep -E "✗ SETTINGS_" | sed "s#$W#\$W#g"
rm -f "$HOME/.issue/settings.json"
echo "#### (3) 저장소 설정의 provider.github 무시 경고"
mkdir -p .issue; printf '{"provider":{"github":{"host":"x"}}}' > .issue/settings.json
node --input-type=module -e "const c = await import('$W/tree/skills/issue-start/scripts/issue-common.mjs'); c.warnRepoOnlyKeys(process.cwd(), 'provider', ['github', 'jira']);" 2>&1 | sed "s#$W#\$W#g"
