#!/bin/sh
# usage: cases.sh <worktree> <node>. 검사 명령만 git 하나만 있는 PATH 로 돌린다
set -u
W=$1; T=$(mktemp -d); BIN=$T/bin; mkdir -p $BIN; ln -s "$(command -v git)" $BIN/git
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
NODE=$2
R=$T/repo; git init -q -b main --bare $T/origin.git; git init -q -b main $R; cd $R
printf '.issue/**\n!.issue/*/\n!.issue/*/evidence/\n!.issue/*/evidence/**\n' > .gitignore
mkdir -p src/app && echo 'export const a = 1;' > src/app/main.js
git add -A && git commit -qm init && git remote add origin $T/origin.git && git push -q origin main && git remote set-head origin main >/dev/null && git checkout -qb feat/7-x
mkdir -p .issue/7 && printf '{"number":7,"body":"## 영향 범위\\n\\n- `src/app`\\n"}' > .issue/7/issue.json
CHK() { env PATH=$BIN "$NODE" "$W/skills/issue-start/scripts/issue-start.mjs" commit-check 7 "$@"; }
SUM='let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const r=JSON.parse(d);for(const e of r.scope.entries)console.log("  "+e.classification.padEnd(13)+(e.requiresApproval?" 승인필요 ":" -        ")+e.path+"  ("+e.reason+")");console.log("  secrets.status="+r.secrets.status+" scanner="+r.secrets.scanner.name+" ran="+r.secrets.scanner.ran+" findings="+JSON.stringify(r.secrets.findings));console.log("  requiresApproval="+r.requiresApproval)})'
echo "### 시나리오 A — 영향 범위 src/app, 범위 밖 lib/ 와 증거 경로 (완료 기준 1, 4)"
mkdir -p lib .issue/7/evidence/after .issue/8/evidence/after
echo x > lib/unrelated.js; echo y > src/app/feature.js; echo ok > .issue/7/evidence/after/state.txt; echo ok > .issue/8/evidence/after/state.txt
git add -A -- ':!.issue'; git add -f .issue/7/evidence .issue/8/evidence
CHK | "$NODE" -e "$SUM"; git reset -q
echo; echo "### 시나리오 B — staged 에 토큰, 작업 트리에서는 지움 (완료 기준 2)"
TOKEN="ghp_$(printf 'Ab3%.0s' 1 2 3 4 5 6 7 8 9 10 11 12)"
printf "export const auth = '%s';\n" "$TOKEN" > src/app/config.js; git add src/app/config.js; echo '// clean' > src/app/config.js
OUT=$(CHK 2>&1); echo "$OUT" | "$NODE" -e "$SUM"
echo "$OUT" | grep -c "$TOKEN" | sed 's/^/  출력에 토큰 값이 나온 줄 수: /'
echo "$OUT" | grep -c "$(echo $TOKEN | cut -c5-20)" | sed 's/^/  출력에 토큰 일부(5~20자)가 나온 줄 수: /'
git reset -q
echo; echo "### 시나리오 C — 저장소가 .gitleaks.toml 로 scanner 를 선언했지만 gitleaks 없음 (완료 기준 3)"
echo 'title="repo"' > .gitleaks.toml; git add .gitleaks.toml; git commit -qm scanner; git add src/app/feature.js
CHK | "$NODE" -e "$SUM"
echo; echo "### 시나리오 D — 검사 전후 작업 트리·index·HEAD 비교 (완료 기준 5)"
printf "export const auth = '%s';\n" "$TOKEN" > src/app/config.js; git add src/app/config.js; echo z > lib/other.js
snap() { git status --porcelain=v1 --ignored -uall; sha256sum .git/index | cut -c1-16; git rev-parse --short HEAD; }
snap > $T/before; CHK >/dev/null; CHK --scanner builtin >/dev/null; env PATH=$BIN "$NODE" "$W/skills/issue-end/scripts/issue-end.mjs" commit-check --issue 7 >/dev/null; snap > $T/after
echo "  전:"; sed 's/^/    /' $T/before; echo "  후:"; sed 's/^/    /' $T/after
cmp -s $T/before $T/after && echo "  결과: 같음" || echo "  결과: 다름"
rm -rf $T
