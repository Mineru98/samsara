#!/bin/bash
# usage: run-g01.sh <code-dir> <out-file>
set -u
CODE=$(cd "$1" && pwd); OUT=$2
SRC=/home/mineru/.issue/orch/samsara-0.4/qa/0.4.0/cycle-3/qa-e2e-evidence
OLD_S=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/854f12fb-a688-497a-b298-d05209795b70/scratchpad
X=$(mktemp -d); T=$(mktemp -d)
mkdir -p "$X/ev/tools"
for f in "$SRC"/tools/*; do sed -e "s#$SRC#$X/ev#g" -e "s#$OLD_S#$X#g" "$f" > "$X/ev/tools/$(basename "$f")"; done
ln -s "$CODE" "$X/repo"
sed -i "s#SB=\${SB:-\$S/sb}#SB=\${SB:-$T}#" "$X/ev/tools/env.sh" "$X/ev/tools/setup.sh"
{
echo "# code=$CODE sha=$(git -C "$CODE" rev-parse HEAD 2>/dev/null || cat "$CODE/.sha")"
bash "$X/ev/tools/run-all.sh" >/dev/null 2>&1
bash "$X/ev/tools/phase6a-merge-plan.sh" >/dev/null 2>&1
bash "$X/ev/tools/phase11-integration.sh" 2>&1
bash "$X/ev/tools/phase13-failed-successor.sh" 2>&1
. "$X/ev/tools/env.sh"
cd "$SB/work"
echo '$ doctor --offline'; node "$SK/issue-start/scripts/issue-start.mjs" doctor --offline; echo "exit=$?"
echo '$ operations'; node "$SK/issue-start/scripts/issue-start.mjs" operations; echo "exit=$?"
echo '$ issue-close journal records'
node -e '
const fs=require("fs"),p=require("path");const d=process.argv[1];
for (const f of fs.readdirSync(d).sort()) { if(!f.endsWith(".json")) continue; const r=JSON.parse(fs.readFileSync(p.join(d,f)));
 if(!String(r.idempotencyKey).startsWith("issue-close:")) continue;
 console.log(JSON.stringify({operationId:r.operationId,key:r.idempotencyKey,status:r.status,errorCode:r.errorCode??null,recoveryAction:r.recoveryAction??null})); }' "$(git rev-parse --git-common-dir)/samsara/journal" 2>&1
mkdir -p "$HOME/.issue"; echo '$ phase15-doctor.sh'; bash "$X/ev/tools/phase15-doctor.sh" 2>&1 | grep -v -e '^HOME' -e '^/' -e sha256 | head -30
} > "$OUT" 2>&1
echo "X=$X T=$T"
