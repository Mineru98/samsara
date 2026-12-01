#!/usr/bin/env bash
# #356 QA cycle 3 W04 와 #384 리뷰 low 3건 재현. 사용: repro.sh <검사할 저장소 경로> <결과 폴더>
# HOME 은 mktemp 임시 폴더만 쓴다. 가짜 gh·herdr 는 호출을 기록하고 실패한다.
set -u
R=$(cd "${1:?저장소 경로가 필요하다}" && pwd)
OUT=$(mkdir -p "${2:?결과 폴더가 필요하다}" && cd "$2" && pwd)
T=$(mktemp -d)
trap 'chmod -R u+rwx "${T:?}" 2>/dev/null; rm -rf "${T:?}"' EXIT
export HOME=$T/home TMPDIR=$T/tmp GIT_CONFIG_GLOBAL=$T/home/.gitconfig GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME" "$TMPDIR" "$T/bin"
case "$HOME" in "$T"/*) ;; *) echo 'HOME 미격리'; exit 99;; esac
git config --global user.name qa; git config --global user.email qa@example.invalid
git config --global init.defaultBranch main
cat >"$T/bin/gh" <<'EOF'
#!/bin/sh
echo "gh $*" >> "$FAKE_LOG"
case "$*" in "auth status"*) echo "Logged in to github.com account fake" >&2; exit 0;; esac
echo "GraphQL: Could not resolve to an Issue with the number of 999. (repository.issue)" >&2; exit 1
EOF
chmod +x "$T/bin/gh"
export PATH=$T/bin:$PATH FAKE_LOG=$T/calls.log

git init -q --bare "$T/origin.git"; git -C "$T/origin.git" symbolic-ref HEAD refs/heads/main
git clone -q "$T/origin.git" "$T/proj" 2>/dev/null
cd "$T/proj" && echo x >a && git add a && git commit -qm init && git push -q origin main 2>/dev/null
git remote set-head origin main >/dev/null 2>&1

S=$R/skills/issue-start/scripts/issue-start.mjs; E=$R/skills/issue-end/scripts/issue-end.mjs
M=$R/skills/issue-merge/scripts/issue-merge.mjs; V=$R/skills/issue-version/scripts/issue-version.mjs
G=$R/skills/gh-setup/scripts/gh-env.mjs; C=$R/skills/issue-create/scripts/issue-create.mjs
RAW=$OUT/raw.txt SUM=$OUT/summary.txt; : >"$RAW"; : >"$SUM"
pass=0 failn=0
verdict() { if [ "$2" = 1 ]; then pass=$((pass+1)); r=PASS; else failn=$((failn+1)); r=FAIL; fi; printf '%s  %s  %s\n' "$r" "$1" "$3" | tee -a "$SUM"; }
run() { # run <stdin 없이 명령...>  → $rc $o $e
  setsid timeout 60 "$@" >"$T/o" 2>"$T/e" </dev/null; rc=$?
  o=$(cat "$T/o"); e=$(cat "$T/e")
  { echo "### $*"; echo "rc=$rc"; echo "--- stdout"; head -c 1500 "$T/o"; echo; echo "--- stderr"; head -c 1500 "$T/e"; echo; } >>"$RAW"; }
first() { head -1 "$T/e"; }

echo "## ① G05 모르는 옵션 (scenario-06 목록 + G05 의 issue-end exit 1 명령)" | tee -a "$SUM"
uo() { label=$1; shift; run "$@" --bogus-opt
  ok=0; [ "$rc" = 2 ] && first | grep -q '받지 않는 옵션이다: --bogus-opt (받는 옵션: ' && ok=1
  verdict "$label" $ok "exit=$rc | $(first | cut -c1-110)"; }
for c in operations worktrees locks queue agents doctor "overview 1" "status 1 open" base sync-base "migrate --dry-run"; do uo "start $c" node $S $c; done
for c in context sync-base "status 1 open" init "pure-tree --ref HEAD" ontology-guard commit-check branch-push urls mirror report-check pr-body-check; do uo "end $c" node $E $c; done
for c in inventory base-tree "schedule --base main" "candidates --base main" "unblocked --issue 1" "deps 1" "status 1 open" ci "resolver runner" "resolver ladder"; do uo "merge $c" node $M $c; done
for c in current "plan patch" notes "set 1.2.3 --dry-run" "bump patch --dry-run"; do uo "version $c" node $V $c; done
for c in detect "config get terminals" plan status; do uo "gh-env $c" node $G $c; done
echo "## ① typo-option" | tee -a "$SUM"
node $E pure-tree --issue 9 >/dev/null 2>&1
before=$(git worktree list | wc -l)
run node $E pure-tree --issue 9 --remvoe; after=$(git worktree list | wc -l)
ok=0; [ "$rc" = 2 ] && [ "$before" -ge 2 ] && [ "$after" = "$before" ] && ok=1
verdict "end pure-tree --issue 9 --remvoe" $ok "exit=$rc 워크트리 ${before}→${after}줄 | $(first | cut -c1-100)"
node $E pure-tree --issue 9 --remove >/dev/null 2>&1
run node $E init --issue 8 --bogus
ok=0; [ "$rc" = 2 ] && [ ! -e .issue/8 ] && ok=1
verdict "end init --issue 8 --bogus" $ok "exit=$rc .issue/8 $( [ -e .issue/8 ] && echo 생김 || echo 없음) | $(first | cut -c1-100)"
run node $M candidates --base main --bsae x
ok=0; [ "$rc" = 2 ] && first | grep -q -- '--bsae' && ok=1
verdict "merge candidates --base main --bsae x" $ok "exit=$rc | $(first | cut -c1-100)"

echo "## ② G06 ci --set bogus" | tee -a "$SUM"
run node $M ci --set bogus
ok=0; [ "$rc" = 2 ] && printf '%s\n' "$e" | grep -q '^사용법:' && ok=1
verdict "merge ci --set bogus" $ok "exit=$rc | $(first | cut -c1-100)"

echo "## ③ G07 resolver --prompt-file 없는 파일" | tee -a "$SUM"
run node $M resolver run --worktree "$T/proj" --step 1 --prompt-file "$T/none" --out "$T/o2" --runner codex --dry-run
lines=$(grep -c '' "$T/e"); bytes=$(wc -c <"$T/o")
ok=0; [ "$rc" = 2 ] && [ "$bytes" = 0 ] && [ "$lines" = 1 ] && first | grep -q '^✗ ' && ! grep -q 'ENOENT\|no such file' "$T/e" && ok=1
verdict "merge resolver run --prompt-file <없음>" $ok "exit=$rc stdout=${bytes}B stderr=${lines}줄 | $(first | cut -c1-100)$(head -c 90 "$T/o")"

echo "## ④ G12 받은 값" | tee -a "$SUM"
gv() { label=$1 want=$2; shift 2; run "$@"; ok=0; [ "$rc" = 2 ] && first | grep -qF -- "$want" && ok=1; verdict "$label" $ok "exit=$rc | $(first | cut -c1-110)"; }
gv "start worktree abc" abc node $S worktree abc
gv "start fetch abc" abc node $S fetch abc
gv "merge candidates abc" abc node $M candidates abc
gv "merge candidates --base (값 없음)" "--base 에 값이" node $M candidates --base

echo "## ⑤ G13 사용법 형식" | tee -a "$SUM"
fmt() { label=$1; shift; run "$@"
  l1=$(sed -n 1p "$T/e"); l2=$(sed -n 2p "$T/e"); l3=$(sed -n 3p "$T/e")
  ok=0; [ "$rc" = 2 ] && case "$l1" in "✗ "*) true;; *) false;; esac && [ -z "$l2" ] && case "$l3" in "사용법:"*) true;; *) false;; esac && ! grep -q 'USAGE' "$T/e" && ok=1
  verdict "$label" $ok "exit=$rc | $(printf '%s ⏎ %s ⏎ %s' "$l1" "$l2" "$l3" | cut -c1-120)"; }
fmt "merge candidates (인자 없음)" node $M candidates
fmt "merge schedule hold --base main --pr 1" node $M schedule hold --base main --pr 1
fmt "merge schedule mark --base main --pr 1 --status bogus" node $M schedule mark --base main --pr 1 --status bogus
fmt "merge schedule release --base main" node $M schedule release --base main
run node $S agent-launch
ok=0; grep -q '^사용법:' "$T/e" && ! grep -q 'usage:' "$T/e" && [ "$rc" = 2 ] && ok=1
verdict "start agent-launch (이름 없음)" $ok "exit=$rc | $(tr '\n' '|' <"$T/e" | cut -c1-140)"

echo "## ⑥ G09 상태 전환 실패 원인 (gh 가 GraphQL 오류로 실패)" | tee -a "$SUM"
for cli in "start $S" "merge $M" "end $E" "create $C"; do
  set -- $cli; run node "$2" status 999 open
  ok=0; [ "$rc" = 0 ] && [ "$o" = STATUS_FAILED=1 ] && printf '%s\n' "$e" | grep -q 'Could not resolve to an Issue' && [ "$(grep -c '' "$T/e")" -ge 2 ] && ok=1
  verdict "$1 status 999 open" $ok "exit=$rc stdout=[$o] stderr=[$(tr '\n' '|' <"$T/e" | cut -c1-140)]"
done

echo "## L1 #384 리뷰: commentFile 읽기 권한 오류" | tee -a "$SUM"
W=$T/ph; mkdir -p "$W/base" "$W/issue-59"; CF=$W/issue-59/comment.md; echo 본문 >"$CF"; chmod 000 "$CF"
node --input-type=module -e "
import { writeFileSync } from 'node:fs';
import { canonicalJsonBytes } from '$R/tools/shared/issue-phase-contract.mjs';
import { ISSUE_START_PHASES } from '$R/skills/issue-start/scripts/issue-start-phase.mjs';
const P = ISSUE_START_PHASES.slice(0, ISSUE_START_PHASES.indexOf('issue-start.comment'));
const [w, cf] = process.argv.slice(1); const b = w + '/base', iw = w + '/issue-59', branch = 'feat/59-x';
const phaseId = 'issue-start.comment';
writeFileSync(w + '/request.json', canonicalJsonBytes({ apiVersion: 'issue-phase/v1', contractId: 'issue-start-phase-api-v1', phaseId,
  checkpoint: { id: phaseId + ':' + P.length, owner: 'issue-start', attempt: 1 },
  state: { issue: 59, baseCheckout: b, issueWorktree: iw, branch, completedPhases: P, beforeCaptured: true, implementationCommitted: true, evidenceCommitted: true, evidencePushed: true, commentPublished: false, baseSynced: false },
  input: { baseDirty: false, issueBody: 'issue', classification: 'neither', planPath: b + '/plan.md', intendedWorktree: iw, intendedBranch: branch, commitMessage: 'fix: 요약', baseBranch: 'main', beforeArtifact: iw + '/before', afterArtifact: iw + '/after', commentFile: cf },
  effectResult: null }));
" "$W" "$CF"
cd "$W/base"; run node $S phase --request "$W/request.json"; cd "$T/proj"
ok=0; [ "$rc" = 2 ] && [ "$(grep -c '' "$T/e")" = 1 ] && first | grep -q '^✗ [A-Z_]*: ' && ! grep -q 'EACCES\|permission denied' "$T/e" && ok=1
if [ "$(id -u)" = 0 ]; then verdict "start phase comment (commentFile 000)" 0 "root 라 권한 오류를 만들 수 없다"; else
verdict "start phase comment (commentFile 000)" $ok "exit=$rc | $(first | cut -c1-140)"; fi
chmod 600 "$CF"

echo "## L2 #384 리뷰: start-tab.sh pane 조회 실패 시 빈 tab" | tee -a "$SUM"
mkdir -p "$T/hb"; : >"$T/herdr.log"
cat >"$T/hb/herdr" <<'EOF'
#!/bin/sh
echo "herdr $*" >> "$HERDR_LOG"
case "$1 $2" in
  "tab create") echo '{"result":{"tab":{"tab_id":"t-9"}}}';;
  "agent list") echo '{"result":{"agents":[]}}';;
esac
EOF
chmod +x "$T/hb/herdr"
HERDR_LOG=$T/herdr.log HERDR_ENV=1 HERDR_WORKSPACE_ID=w1 PATH=$T/hb:$PATH run bash $R/skills/herdr-orch/scripts/start-tab.sh qa-1 label 'hello'
closed=$(grep -c '^herdr tab close t-9' "$T/herdr.log"); created=$(grep -c '^herdr tab create' "$T/herdr.log")
ok=0; [ "$rc" != 0 ] && [ "$created" = 1 ] && [ "$closed" = 1 ] && ok=1
verdict "start-tab.sh (pane_id 없는 응답)" $ok "exit=$rc tab create ${created}회 close ${closed}회 | $(first | cut -c1-100)"

echo "## L3 #384 리뷰: gh-env login 이 설정을 저장하는지 테스트" | tee -a "$SUM"
ok=0; grep -n "'login'" "$R/skills/gh-setup/scripts/gh-env.test.mjs" | grep -q '설정\|existsSync\|s.file' && ok=1
[ $ok = 0 ] && grep -q "\[\['login'\]" "$R/skills/gh-setup/scripts/gh-env.test.mjs" && ok=1
verdict "gh-env.test.mjs 가 login 의 설정 저장을 검사" $ok "$(grep -c "login" "$R/skills/gh-setup/scripts/gh-env.test.mjs") 줄에 login"

echo "합계 PASS=$pass FAIL=$failn" | tee -a "$SUM"
echo "검사 대상: $(git -C "$R" rev-parse --short HEAD) $(git -C "$R" status --short -- skills tools | wc -l)개 파일 변경 중" | tee -a "$SUM"
