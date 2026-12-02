#!/bin/bash
# 사용: 30-contract-diff.sh <repo 경로> <기대 SHA> <출력 폴더>
# 같은 명령 모음을 두 SHA 에서 돌려 stdout/stderr/exit 를 파일로 남긴다. 격리 HOME·가짜 gh·로컬 bare remote.
R=$1; WANT=$2; OUT=$3
SP=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/780cd5de-0197-4c1b-949f-22168c78d835/scratchpad
[ "$(git -C "$R" rev-parse HEAD)" = "$WANT" ] || { echo "측정 커밋 불일치"; exit 98; }
W=$(mktemp -d "$SP/iso/cd.XXXXXX") || exit 1
export HOME=$W/home TMPDIR=$W/tmp; mkdir -p "$HOME/.issue" "$TMPDIR" "$OUT"
[ "$HOME" = /home/mineru ] && { echo 'HOME 미격리'; exit 99; }
case "$HOME" in /home/mineru) echo 'HOME 미격리'; exit 99;; esac
unset CLAUDE_PLUGIN_ROOT GROK_HOOK_EVENT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
echo '{"worktree":{"layout":"sibling"}}' > "$HOME/.issue/settings.json"
mkdir -p "$W/bin"
cat > "$W/bin/gh" <<'GH'
#!/bin/sh
echo "$*" >> "$GH_LOG"
case "$1 $2" in
  "auth status") echo ok; exit 0;;
  "repo view") echo '{"nameWithOwner":"example/demo","url":"https://github.com/example/demo","defaultBranchRef":{"name":"main"},"visibility":"PUBLIC","isPrivate":false}'; exit 0;;
  "issue view")
    case "$3" in
      7) printf '{"number":7,"title":"demo","state":"OPEN","url":"https://github.com/example/demo/issues/7","labels":[{"name":"bug"},{"name":"status:in-process"}],"body":"## 선행 이슈\\n\\n- #5\\n","comments":[],"assignees":[],"milestone":null}\n'; exit 0;;
      5) printf '{"number":5,"title":"pre","state":"CLOSED","url":"https://github.com/example/demo/issues/5","labels":[],"body":"x","comments":[],"assignees":[],"milestone":null}\n'; exit 0;;
    esac;;
  "pr list") echo '[]'; exit 0;;
  "label list") echo '[{"name":"bug","color":"d73a4a","description":""},{"name":"status:open"},{"name":"status:review"},{"name":"status:in-process"},{"name":"status:plan"}]'; exit 0;;
  "issue list") echo '[]'; exit 0;;
  "issue edit"|"issue close"|"issue comment"|"label create") exit 0;;
esac
echo '[]'; exit 0
GH
chmod +x "$W/bin/gh"; export PATH="$W/bin:$PATH" GH_LOG=$W/gh.log
git init -q --bare "$W/remote.git"; git init -q -b main "$W/repo"; cd "$W/repo"
git remote add origin "$W/remote.git"; echo a > a; git add a; git commit -qm init; git push -q origin main
git remote set-head origin main >/dev/null 2>&1
printf '{"apiVersion":"issue-phase/v1","checkpoint":{"attempt":1,"id":"cp1"},"contractId":"issue-merge-phase-api-v1","data":{"action":"cleanup","autoProceed":true,"worktree":"/nope"},"phaseId":"issue-merge.close-cleanup"}' > "$W/req.json"
S=$R/skills/issue-start/scripts/issue-start.mjs; M=$R/skills/issue-merge/scripts/issue-merge.mjs; E=$R/skills/issue-end/scripts/issue-end.mjs; C=$R/skills/issue-create/scripts/issue-create.mjs; V=$R/skills/issue-version/scripts/issue-version.mjs; G=$R/skills/gh-setup/scripts/gh-env.mjs
n=0
run() { # 이름 명령...
  local name=$1; shift; n=$((n+1)); local id=$(printf '%03d' $n)
  ( cd "$W/repo" && timeout -k 2 60 "$@" > "$OUT/$id-$name.out" 2> "$OUT/$id-$name.err" < /dev/null ); echo $? > "$OUT/$id-$name.rc"
  printf '%s\t%s\tstdout=%sB stderr=%sB\n' "$id-$name" "exit=$(cat "$OUT/$id-$name.rc")" "$(wc -c < "$OUT/$id-$name.out")" "$(wc -c < "$OUT/$id-$name.err")"
}
echo "측정 커밋 $WANT"
# 정상 사용(계약 유지 확인)
run start-status node $S status 7 review
run start-deps node $S deps 7
run start-overview-json node $S overview 7 --offline --json
run start-doctor-json node $S doctor --offline --json
run start-doctor node $S doctor --offline
run start-operations-json node $S operations --json
run start-worktrees-json node $S worktrees --json
run start-locks-json node $S locks --json
run start-queue-json node $S queue --json
run start-agents-json node $S agents --json
run start-base node $S base
run start-fetch node $S fetch 7
run start-worktree-dry node $S worktree 7 --dry-run
run start-worktree node $S worktree 7
run start-guard node $S guard --issue 7
run end-context node $E context --issue 7
run merge-inventory node $M inventory
run merge-candidates node $M candidates --base main
run merge-candidates-live node $M candidates --base main --live 7
run merge-schedule node $M schedule --base main
run merge-ci node $M ci
run merge-resolver-runner node $M resolver runner
run merge-resolver-ladder node $M resolver ladder --runner codex
run merge-deps node $M deps 7
run merge-unblocked node $M unblocked --issue 7
run merge-status node $M status 7 review
run merge-close-integ-failed node $M close --issue 7 --integration failed
run merge-close-bogus node $M close --issue 7 --integration bogus
run create-mode node $C mode
run create-gate node $C gate
run create-labels node $C labels
run create-status node $C status 7 review
run create-version-label node $C version-label
run version-current node $V current
run version-plan node $V plan patch
run ghenv-detect node $G detect
run ghenv-status node $G status
run ghenv-plan node $G plan
run ghenv-config-get node $G config get worktree.layout
run ghenv-config-get-none node $G config get nokey
# 오류 사용(#356 규칙대로 바뀌어야 하는 것, 변화 기록)
run err-start-unknown-opt node $S doctor --bogus
run err-start-worktree-abc node $S worktree abc
run err-start-fetch-abc node $S fetch abc
run err-start-status-unknown-opt node $S status 7 review --bogus
run err-end-context-unknown node $E context --issue 7 --bogus
run err-merge-candidates-noarg node $M candidates
run err-merge-candidates-abc node $M candidates abc
run err-merge-candidates-base-novalue node $M candidates --base
run err-merge-ci-bogus node $M ci --set bogus
run err-merge-status-unknown node $M status 7 review --bogus
run err-merge-resolver-nofile node $M resolver run --worktree /x --step 1 --prompt-file /nope --out /tmp/o
run err-start-phase-nofile node $S phase --request /nonexistent.json
run err-merge-phase-nofile node $M phase --request /nonexistent.json
run err-end-phase-nofile node $E phase --request /nonexistent.json
run err-merge-phase-dir node $M phase --request "$W"
run err-merge-phase-valid node $M phase --request "$W/req.json"
run err-agent-launch-noname node $S agent-launch
run err-ghenv-config-set-novalue node $G config set
run err-ghenv-config-set-terminals node $G config set terminals ,
run err-ghenv-bogus node $G bogus
# gh-env 쓰기 범위: 빈 HOME 에서 설정 파일 생성 여부
for sub in "plan" "config get x" "install --dry-run" "detect" "status" "config set" "config set terminals ,"; do
  H2=$(mktemp -d "$W/h2.XXXX"); ( HOME=$H2 node "$G" $sub >/dev/null 2>&1 ); rc=$?
  printf 'ghenv-write %-24s exit=%s settings.json=%s\n' "$sub" "$rc" "$([ -e $H2/.issue/settings.json ] && echo 생성 || echo 없음)"
done
# 링크 루프 HOME(#355)
L=$(mktemp -d "$W/loop.XXXX"); ln -s "$L/.issue" "$L/.issue"
for c in "operations" "doctor --offline" "locks"; do
  out=$( cd "$W/repo" && HOME=$L timeout 30 node $S $c 2>&1 ); rc=$?
  printf 'loop %-18s exit=%s | %s\n' "$c" "$rc" "$(echo "$out" | head -3 | tr '\n' '|')"
done
# 변조 확인: 실제 gh 호출 기록에 쓰기 호출(edit/close/comment)이 있나는 가짜 gh 안이라 무해하다
cp "$W/gh.log" "$OUT/gh-calls.log"
cd "$SP"; rm -rf "${W:?}"; echo "TMPDIR 잔여: 0 (임시 폴더 제거)"
