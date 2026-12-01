#!/bin/bash
# 0.3.15 → 0.4.0 마이그레이션 실험. 모든 쓰기는 <work> 아래에서만 한다.
# 사용: run.sh <work-dir> <source-repo> <target-ref>
#   source-repo  samsara 저장소 경로(로컬 마켓플레이스 원본으로 clone 한다)
#   target-ref   0.4.0 코드가 든 커밋. 사본에서만 버전 소스 7곳을 0.4.0 으로 올려 커밋한다
# HOME, CODEX_HOME 을 <work>/home 으로 바꿔 실제 ~/.claude, ~/.codex, ~/.issue 를 건드리지 않는다.
set -u
WORK=$(mkdir -p "$1" && cd "$1" && pwd)
SRC_REPO=$2
TARGET=$(git -C "$SRC_REPO" rev-parse "$3") || exit 2
HERE=$(cd "$(dirname "$0")" && pwd)

export HOME="$WORK/home" CODEX_HOME="$WORK/home/.codex"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export FAKE_GH_LOG="$WORK/gh-calls.log"
unset CLAUDE_PLUGIN_ROOT GROK_HOOK_EVENT
mkdir -p "$HOME/.issue" "$CODEX_HOME" "$WORK/bin"
cp "$HERE/fake-gh.sh" "$WORK/bin/gh" && chmod +x "$WORK/bin/gh"
export PATH="$WORK/bin:$PATH"

FAILS=0
step() {
  local name=$1; shift
  echo
  echo "### $name"
  echo "\$ $*"
  "$@" 2>&1 | sed -e "s#$WORK#<work>#g" | tail -n "${TAILN:-25}"
  local code=${PIPESTATUS[0]}
  echo "exit=$code"
  return "$code"
}
expect() {
  local want=$1 name=$2; shift 2
  step "$name" "$@"
  local code=$?
  if [ "$code" = "$want" ]; then echo "RESULT ok ($name)"; else echo "RESULT FAIL ($name: exit $code, 기대 $want)"; FAILS=$((FAILS + 1)); fi
}
check() {
  local name=$1; shift
  if "$@"; then echo "RESULT ok ($name)"; else echo "RESULT FAIL ($name)"; FAILS=$((FAILS + 1)); fi
}
json() { node -e "const j=require(process.argv[1]); console.log(JSON.stringify($2))" "$1"; }

echo "# 환경"
echo "date: $(date -u +%FT%TZ)"
echo "uname: $(uname -srm)"
echo "node: $(node --version) · git: $(git --version | cut -d' ' -f3)"
echo "claude: $(claude --version 2>/dev/null || echo 없음) · codex: $(codex --version 2>/dev/null || echo 없음) · grok: $(command -v grok || echo 없음)"
echo "target: $(git -C "$SRC_REPO" rev-parse "$TARGET")"

# ── 1. 마켓플레이스 원본: v0.3.15 태그 ────────────────────────────────────
git clone -q "$SRC_REPO" "$WORK/market"
git -C "$WORK/market" checkout -q v0.3.15

echo; echo "## 1. 0.3.15 설치"
expect 0 "claude marketplace add (v0.3.15)" claude plugin marketplace add "$WORK/market"
expect 0 "claude plugin install" claude plugin install samsara@samsara
CC=$HOME/.claude/plugins/cache/samsara/samsara
check "claude 캐시에 0.3.15" test -f "$CC/0.3.15/skills/issue-start/scripts/issue-start.mjs"
check "0.3.15 에는 hooks 가 없다" test ! -e "$CC/0.3.15/hooks"
expect 0 "codex marketplace add (v0.3.15)" codex plugin marketplace add "$WORK/market"
expect 0 "codex plugin add" codex plugin add samsara@samsara
check "codex 캐시에 0.3.15" test -f "$CODEX_HOME/plugins/cache/samsara/samsara/0.3.15/skills/issue-start/scripts/issue-start.mjs"
OLD=$CC/0.3.15

# ── 2. 0.3.x 설정을 가진 사용자 저장소 ───────────────────────────────────
cat > "$HOME/.issue/settings.json" <<'JSON'
{
  "worktree": { "layout": "sibling", "decidedAt": "2026-11-01T00:00:00.000Z" },
  "issue": { "createMode": "issue-first" },
  "merge": { "autoProceed": true, "resolverRunner": "claude" },
  "provider": { "type": "github" },
  "platform": { "os": "linux", "distro": "ubuntu", "family": "debian", "arch": "arm64" },
  "gh": { "installed": true, "version": "2.102.0", "authenticated": true, "account": "octo" }
}
JSON
git init -q --bare -b main "$WORK/origin.git"
git init -q -b main "$WORK/app"
cd "$WORK/app"
printf '.issue/**\n!.issue/*/\n!.issue/*/evidence/\n!.issue/*/evidence/**\n' > .gitignore
echo app > README.md
git add -A && git commit -qm init
git remote add origin "$WORK/origin.git"
git push -q origin main && git fetch -q origin && git remote set-head origin main
mkdir -p .issue
echo '{ "git": { "baseBranch": "main", "detectedAt": "2026-11-01T00:00:00.000Z" }, "merge": { "noCi": true } }' > .issue/settings.json
cp "$HOME/.issue/settings.json" "$WORK/user-settings.before.json"
cp .issue/settings.json "$WORK/repo-settings.before.json"

S015="$OLD/skills/issue-start/scripts/issue-start.mjs"
echo; echo "## 2. 0.3.15 로 기존 흐름"
expect 0 "0.3.15 base" node "$S015" base
expect 0 "0.3.15 fetch 7" node "$S015" fetch 7 --no-status
expect 0 "0.3.15 worktree 7" node "$S015" worktree 7 --slug old-flow --no-status
WT7="$WORK/app-issue-7"
check "0.3.15 가 sibling 워크트리를 만들었다" test -d "$WT7"
cd "$WT7"
echo change >> README.md
expect 0 "0.3.15 guard" node "$S015" guard --issue 7 --message "fix(app): old flow"
git add -A -- ':!.issue' && git commit -qm "fix(app): old flow"
expect 0 "0.3.15 evidence-init 7" node "$S015" evidence-init 7
mkdir -p .issue/7/evidence/after && echo ok > .issue/7/evidence/after/result.txt
printf '## 변경\n\n0.3.15 에서 만든 워크트리\n' > .issue/7/evidence/comment.md
expect 0 "0.3.15 evidence-commit 7" node "$S015" evidence-commit 7

# ── 3. 0.4.0 으로 업데이트 ───────────────────────────────────────────────
cd "$WORK/market"
git checkout -q "$TARGET"
node -e '
const fs = require("fs");
const bump = (f, edit) => { const j = JSON.parse(fs.readFileSync(f, "utf8")); edit(j); fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n"); };
fs.writeFileSync("VERSION", "0.4.0\n");
for (const f of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", ".grok-plugin/plugin.json", "tools/issue-ontology/package.json"]) bump(f, (j) => { j.version = "0.4.0"; });
bump(".claude-plugin/marketplace.json", (j) => { for (const p of j.plugins) p.version = "0.4.0"; });
bump("tools/issue-ontology/package-lock.json", (j) => { j.version = "0.4.0"; j.packages[""].version = "0.4.0"; });
'
git commit -qam "test: 실험 사본에서만 버전 소스를 0.4.0 으로"

echo; echo "## 3. 0.4.0 으로 업데이트"
expect 0 "claude marketplace update" claude plugin marketplace update samsara
expect 0 "claude plugin update" claude plugin update samsara@samsara
check "claude 캐시에 0.4.0" test -f "$CC/0.4.0/hooks/hooks.json"
step "claude 설치 기록" json "$HOME/.claude/plugins/installed_plugins.json" 'Object.fromEntries(Object.entries(j.plugins).map(([k,v])=>[k,v.map(e=>e.version)]))'
expect 0 "codex plugin add (갱신)" codex plugin add samsara@samsara
check "codex 캐시에 0.4.0" test -f "$CODEX_HOME/plugins/cache/samsara/samsara/0.4.0/hooks/hooks.json"
NEW=$CC/0.4.0
S040="$NEW/skills/issue-start/scripts/issue-start.mjs"
E040="$NEW/skills/issue-end/scripts/issue-end.mjs"
M040="$NEW/skills/issue-merge/scripts/issue-merge.mjs"

echo; echo "## 4. SessionStart hook (설치본 hooks.json 의 명령)"
cd "$WORK/app"
HOOKCMD=$(node -e 'console.log(require(process.argv[1]).hooks.SessionStart[0].hooks[0].command)' "$NEW/hooks/hooks.json")
echo "hooks.json command: $HOOKCMD"
TAILN=5 expect 0 "hook 실행 (Claude Code 처럼 CLAUDE_PLUGIN_ROOT 지정)" env CLAUDE_PLUGIN_ROOT="$NEW" sh -c "$HOOKCMD"
step "hook 뒤 사용자 설정의 최상위 키" json "$HOME/.issue/settings.json" 'Object.keys(j)'
check "hook 이 기존 키 값을 바꾸지 않았다(새 키 cli·schemaVersion·updatedAt 만 더한다)" node -e '
const a = require(process.argv[1]), b = require(process.argv[2]);
delete b.cli; delete b.updatedAt; delete b.schemaVersion;
process.exit(JSON.stringify(a) === JSON.stringify(b) ? 0 : 1);' "$WORK/user-settings.before.json" "$HOME/.issue/settings.json"
check "hook 이 cli 키를 남겼다" node -e 'process.exit(require(process.argv[1]).cli?.git?.status === "ok" ? 0 : 1)' "$HOME/.issue/settings.json"

echo; echo "## 5. 0.4.0 으로 기존 흐름"
expect 0 "0.4.0 base (저장소 설정의 git.baseBranch 를 읽는다)" node "$S040" base
expect 0 "0.4.0 merge ci (merge.noCi 를 그대로 읽는다)" node "$M040" ci
cd "$WT7"
echo more >> README.md
expect 0 "0.4.0 guard (0.3.15 가 만든 워크트리)" node "$S040" guard --issue 7 --message "fix(app): continue after upgrade"
git add -A -- ':!.issue' && git commit -qm "fix(app): continue after upgrade"
expect 0 "0.4.0 commit-check 7" node "$S040" commit-check 7
expect 0 "0.4.0 issue-end context (0.3.15 워크트리)" node "$E040" context --issue 7
printf '\n0.4.0 으로 올린 뒤 이어서 쓴 증거\n' >> .issue/7/evidence/comment.md
expect 0 "0.4.0 evidence-commit 7" node "$S040" evidence-commit 7
check "0.4.0 가 증거 커밋을 더했다" sh -c 'git log -1 --name-only --format= | grep -qx .issue/7/evidence/comment.md'
cd "$WORK/app"
expect 0 "0.4.0 fetch 8" node "$S040" fetch 8 --no-status
expect 0 "0.4.0 worktree 8 (사용자 설정 layout=sibling)" node "$S040" worktree 8 --slug new-flow --no-status
check "0.4.0 가 sibling 워크트리를 만들었다" test -d "$WORK/app-issue-8"
expect 0 "0.4.0 merge deps 7 8" node "$M040" deps 7 8

echo; echo "## 6. 0.4.0 의 새 조회 명령"
expect 0 "operations" node "$S040" operations
expect 0 "worktrees" node "$S040" worktrees
expect 0 "locks" node "$S040" locks
step "doctor --offline" node "$S040" doctor --offline
echo "(doctor 의 exit 는 발견한 문제에 따라 달라진다. 판정은 출력으로 본다)"

echo; echo "## 7. 설정 보존"
expect 0 "ci --set none (저장소 설정 쓰기)" node "$M040" ci --set none
step "쓰기 뒤 저장소 설정" cat "$WORK/app/.issue/settings.json"
check "저장소 설정의 git.baseBranch 가 남았다" node -e 'process.exit(require(process.argv[1]).git?.baseBranch === "main" ? 0 : 1)' "$WORK/app/.issue/settings.json"
expect 0 "base --default main (사용자 설정 쓰기)" node "$S040" base --default main
check "사용자 설정에 git.defaultBaseBranch 가 생겼다" node -e 'process.exit(require(process.argv[1]).git?.defaultBaseBranch === "main" ? 0 : 1)' "$HOME/.issue/settings.json"
check "사용자 설정의 merge·issue·provider·platform·gh 가 그대로다" node -e '
const a = require(process.argv[1]), b = require(process.argv[2]);
const pick = (o) => JSON.stringify(["worktree","issue","merge","provider","platform","gh"].map((k) => o[k]));
process.exit(pick(a) === pick(b) ? 0 : 1);' "$WORK/user-settings.before.json" "$HOME/.issue/settings.json"
check "잘못된 git.provider 는 세션 점검에서 native 로 본다(hook 이 막히지 않는다)" sh -c "cp '$HOME/.issue/settings.json' '$WORK/keep.json' && node -e '
const f=process.argv[1]; const j=require(f); j.git={...(j.git||{}),provider:\"foo\"}; require(\"fs\").writeFileSync(f, JSON.stringify(j));' '$HOME/.issue/settings.json' && CLAUDE_PLUGIN_ROOT='$NEW' sh '$NEW/hooks/check-cli.sh' >/dev/null; r=\$?; cp '$WORK/keep.json' '$HOME/.issue/settings.json'; exit \$r"

echo; echo "## 8. 0.3.15 로 되돌리기 (마이그레이션 가이드의 절차 그대로. GitHub clone 대신 원본 저장소를 clone 한다)"
node -e 'const f=process.argv[1]; const j=require(f); j.git={...(j.git||{}),provider:"auto"}; require("fs").writeFileSync(f, JSON.stringify(j, null, 2));' "$HOME/.issue/settings.json"
check "되돌리기 전 사용자 설정에 git.provider=auto 를 남겼다" node -e 'process.exit(require(process.argv[1]).git?.provider === "auto" ? 0 : 1)' "$HOME/.issue/settings.json"
git clone -q "$SRC_REPO" "$WORK/samsara-0.3.15" && git -C "$WORK/samsara-0.3.15" checkout -q v0.3.15
expect 0 "claude plugin uninstall" claude plugin uninstall samsara@samsara
expect 0 "claude plugin marketplace remove" claude plugin marketplace remove samsara
expect 0 "claude plugin marketplace add (v0.3.15 사본)" claude plugin marketplace add "$WORK/samsara-0.3.15"
expect 0 "claude plugin install (다시 0.3.15)" claude plugin install samsara@samsara
step "되돌린 뒤 claude 설치 기록" json "$HOME/.claude/plugins/installed_plugins.json" 'Object.fromEntries(Object.entries(j.plugins).map(([k,v])=>[k,v.map(e=>e.version)]))'
check "claude 설치 기록이 0.3.15" node -e 'process.exit(JSON.stringify(require(process.argv[1]).plugins["samsara@samsara"].map((e)=>e.version)) === "[\"0.3.15\"]" ? 0 : 1)' "$HOME/.claude/plugins/installed_plugins.json"
expect 0 "codex plugin remove" codex plugin remove samsara@samsara
expect 0 "codex plugin marketplace remove" codex plugin marketplace remove samsara
expect 0 "codex plugin marketplace add (v0.3.15 사본)" codex plugin marketplace add "$WORK/samsara-0.3.15"
expect 0 "codex plugin add (다시 0.3.15)" codex plugin add samsara@samsara
check "codex 캐시에 0.3.15 만 남았다" sh -c "ls '$CODEX_HOME/plugins/cache/samsara/samsara' | tr '\n' ' ' | grep -qx '0.3.15 '"
cd "$WORK/app"
expect 0 "되돌린 0.3.15 base (git.provider·cli 키·samsara 상태가 남아 있어도)" node "$S015" base
expect 0 "되돌린 0.3.15 fetch 9" node "$S015" fetch 9 --no-status
expect 0 "되돌린 0.3.15 worktree 9 (git.provider=auto 를 무시하고 git worktree 로)" node "$S015" worktree 9 --slug after-rollback --no-status
check "되돌린 0.3.15 가 sibling 워크트리를 만들었다" test -d "$WORK/app-issue-9"
cd "$WORK/app-issue-8"
echo back >> README.md
expect 0 "되돌린 0.3.15 guard (0.4.0 이 만든 워크트리)" node "$S015" guard --issue 8 --message "fix(app): after rollback"
step "0.4.0 이 남긴 로컬 상태" sh -c "ls -1 '$WORK/app/.git/samsara' 2>&1"

echo
echo "## gh 호출 (가짜 gh, 실제 GitHub 에 닿지 않음)"
sed -e "s#$WORK#<work>#g" "$FAKE_GH_LOG" | sort | uniq -c | sort -rn | head -20
echo
echo "FAILS=$FAILS"
exit "$FAILS"
