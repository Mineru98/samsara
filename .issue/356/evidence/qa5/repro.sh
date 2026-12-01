#!/usr/bin/env bash
# #356 QA cycle 4 1차분(X01 X02 X05, H36) 재현. 사용: repro.sh <검사할 저장소 경로> <결과 폴더>
# HOME 은 mktemp 임시 폴더만 쓴다. 가짜 gh·herdr 는 호출을 기록한다.
set -u
R=$(cd "${1:?저장소 경로가 필요하다}" && pwd)
OUT=$(mkdir -p "${2:?결과 폴더가 필요하다}" && cd "$2" && pwd)
T=$(mktemp -d)
trap 'chmod -R u+rwx "${T:?}" 2>/dev/null; rm -rf "${T:?}"' EXIT
export HOME=$T/home TMPDIR=$T/tmp GIT_CONFIG_GLOBAL=$T/home/.gitconfig GIT_CONFIG_NOSYSTEM=1 NO_COLOR=1 LANG=C.UTF-8
mkdir -p "$HOME" "$TMPDIR" "$T/bin"
case "$HOME" in "$T"/*) ;; *) echo 'HOME 미격리'; exit 99;; esac
git config --global user.name qa; git config --global user.email qa@example.invalid
git config --global init.defaultBranch main
K=ghp_QAsecret""TOKEN0123456789abcdefghijklmn  # 소스에 토큰 모양 문자열을 남기지 않는다

cat >"$T/bin/gh" <<'EOF'
#!/bin/sh
echo "gh $*" >> "$FAKE_LOG"
case "$*" in "auth status"*) echo "Logged in to github.com account fake" >&2; exit 0;; esac
case "$*" in "repo view"*) echo '{"nameWithOwner":"qa/proj","visibility":"PUBLIC","isPrivate":false}'; exit 0;; esac
case "$*" in "label"*) exit 0;; esac
if [ "$FAKE_GH" = edit ]; then
  case "$*" in "issue view"*|"api"*issues*) echo '{"number":7,"state":"OPEN","labels":[{"name":"status:plan"}],"comments":[],"title":"t","body":""}'; exit 0;; esac
fi
echo "HTTP 401: Bad credentials (Authorization: token $GH_TOKEN) GITHUB_TOKEN=$GH_TOKEN" >&2; exit 1
EOF
cat >"$T/bin/herdr" <<'EOF'
#!/bin/sh
echo "herdr $*" >> "$FAKE_LOG"
case "$*" in
  "agent get"*) echo '{"result":{"agent":{"agent_status":"working","pane_id":"p1","tab_id":"t1"}}}'; exit 0;;
  "agent read"*) [ "${FAKE_HERDR:-}" = readfail ] && { echo "error: pane p1 read failed: connection refused" >&2; exit 1; }; echo "❯ 1. 종료"; exit 0;;
  "tab list"*) echo '{"result":{"tabs":[]}}'; exit 0;;
  "tab create"*) echo '{"result":{"tab":{"tab_id":"t9"},"root_pane":{"pane_id":"p9"}}}'; exit 0;;
esac
exit 0
EOF
chmod +x "$T/bin/gh" "$T/bin/herdr"
export PATH=$T/bin:$PATH FAKE_LOG=$T/calls.log

git init -q --bare "$T/origin.git"; git -C "$T/origin.git" symbolic-ref HEAD refs/heads/main
git clone -q "$T/origin.git" "$T/proj" 2>/dev/null
cd "$T/proj" && echo x >a && git add a && git commit -qm init && git push -q origin main 2>/dev/null
git remote set-url origin https://github.com/qa/proj.git

S=$R/skills/issue-start/scripts/issue-start.mjs; E=$R/skills/issue-end/scripts/issue-end.mjs
M=$R/skills/issue-merge/scripts/issue-merge.mjs; C=$R/skills/issue-create/scripts/issue-create.mjs
V=$R/skills/issue-version/scripts/issue-version.mjs; RV=$R/skills/issue-review/scripts/issue-review.mjs
G=$R/skills/gh-setup/scripts/gh-env.mjs; PY=$R/skills/gh-setup/scripts/gh_env.py
HO=$R/skills/herdr-orch/scripts; WD=$R/skills/issue-watch/scripts/watchdog.sh
RAW=$OUT/raw.txt SUM=$OUT/summary.txt; : >"$RAW"; : >"$SUM"
pass=0 failn=0
verdict() { if [ "$2" = 1 ]; then pass=$((pass+1)); r=PASS; else failn=$((failn+1)); r=FAIL; fi; printf '%s  %s  %s\n' "$r" "$1" "$3" | sed "s/$K/<TOKEN>/g" | tee -a "$SUM"; }
run() {
  : >"$FAKE_LOG"
  setsid timeout "${TMO:-60}" "$@" >"$T/o" 2>"$T/e" </dev/null; rc=$?
  o=$(cat "$T/o"); e=$(cat "$T/e")
  { echo "### $*"; echo "rc=$rc"; echo "--- stdout"; head -c 1500 "$T/o"; echo; echo "--- stderr"; head -c 1500 "$T/e"; echo; } | sed "s/$K/<TOKEN>/g" >>"$RAW"; }
first() { head -1 "$T/e" | sed "s/$K/<TOKEN>/g"; }
leaked() { cat "$T/o" "$T/e" | grep -c "$K"; }
calls() { grep -c "${1:-}" "$FAKE_LOG"; }

echo "## X01 ① 상태 전환 실패 원인(gh issue edit 실패)" | tee -a "$SUM"
for cli in "start:$S" "merge:$M" "end:$E" "create:$C"; do n=${cli%%:*}; f=${cli#*:}
  FAKE_GH=edit GH_TOKEN=$K run node "$f" status 7 review
  ok=0; [ "$rc" = 0 ] && grep -qx 'STATUS_FAILED=1' "$T/o" && [ "$(leaked)" = 0 ] && first | grep -q 'HTTP 401: Bad credentials' && first | grep -q 'REDACTED' && ok=1
  verdict "$n status 7 review (edit 실패)" $ok "exit=$rc 토큰=$(leaked) | $(first | cut -c1-120)"
done
echo "## X01 ③ lookupFailure(라벨 읽기 실패)" | tee -a "$SUM"
for cli in "start:$S" "merge:$M" "end:$E" "create:$C"; do n=${cli%%:*}; f=${cli#*:}
  FAKE_GH=view GH_TOKEN=$K run node "$f" status 7 review
  ok=0; [ "$rc" = 0 ] && grep -qx 'STATUS_FAILED=1' "$T/o" && [ "$(leaked)" = 0 ] && first | grep -q '이슈 라벨을 읽지 못했다: HTTP 401' && first | grep -q 'REDACTED' && ok=1
  verdict "$n status 7 review (view 실패)" $ok "exit=$rc 토큰=$(leaked) | $(first | cut -c1-120)"
done

echo "## H36 받은 값 에코의 토큰 가림 (exit 2 유지, 토큰 0건, [REDACTED])" | tee -a "$SUM"
echo36() { label=$1; shift; run "$@"; ok=0; [ "$rc" = 2 ] && [ "$(leaked)" = 0 ] && grep -q 'REDACTED' "$T/o" "$T/e" && ok=1
  verdict "$label" $ok "exit=$rc 토큰=$(leaked) | $( (cat "$T/e"; cat "$T/o") | sed "s/$K/<TOKEN>/g" | grep -m1 -E 'REDACTED|TOKEN|✗|error' | cut -c1-110)"; }
echo36 "start worktree <TOKEN>" node $S worktree $K
echo36 "start <TOKEN>" node $S $K
echo36 "start fetch 1 --<TOKEN>" node $S fetch 1 --$K
echo36 "end <TOKEN>" node $E $K
echo36 "end status <TOKEN> open" node $E status $K open
echo36 "end context --<TOKEN>" node $E context --$K
echo36 "merge <TOKEN>" node $M $K
echo36 "merge ci --set <TOKEN>" node $M ci --set $K
echo36 "merge deps <TOKEN>" node $M deps $K
echo36 "merge resolver runner --set <TOKEN>" node $M resolver runner --set $K
echo36 "merge approve --operation <TOKEN>" node $M approve --operation $K
echo36 "create <TOKEN>" node $C $K
echo36 "create status <TOKEN> open" node $C status $K open
echo36 "attribution-cleanup <TOKEN>" node $R/skills/issue-create/scripts/attribution-cleanup.mjs $K
echo36 "version <TOKEN>" node $V $K
echo36 "review <TOKEN>" node $RV $K
echo36 "gh-env <TOKEN>" node $G $K
echo36 "gh-env plan --os <TOKEN>" node $G plan --os $K
echo36 "gh_env.py plan --os <TOKEN>" python3 $PY plan --os $K
echo36 "convention <TOKEN>" node $R/skills/github-issue-pr-convention/scripts/convention.mjs $K
echo36 "capture --<TOKEN>" node $R/skills/issue-start/scripts/capture.mjs --$K

echo "## X02 ① 링크 루프 HOME 의 gh-env 읽기 명령 (node·python 같은 결과, exit 1 한 줄)" | tee -a "$SUM"
for kind in dirloop fileloop; do
  rm -rf "${HOME:?}/.issue"
  if [ $kind = dirloop ]; then ln -s "$HOME/.issue" "$HOME/.issue"; else mkdir -p "$HOME/.issue"; ln -s "$HOME/.issue/settings.json" "$HOME/.issue/settings.json"; fi
  for a in "config get terminals" plan "install --dry-run"; do
    run node $G $a; nrc=$rc; ne=$e; no=$o
    run python3 $PY $a; prc=$rc; pe=$e
    ok=0; [ "$nrc" = 1 ] && [ "$prc" = 1 ] && [ -z "$no" ] && [ "$(printf '%s\n' "$ne" | grep -c '')" = 1 ] && printf '%s' "$ne" | grep -q '^✗ SETTINGS_SYMLINK_LOOP: ' && [ "$ne" = "$pe" ] && ok=1
    verdict "$kind gh-env $a" $ok "node=$nrc python=$prc 같음=$([ "$ne" = "$pe" ] && echo 예 || echo 아니오) | $(printf '%s' "$ne" | head -1 | sed "s|$HOME|<HOME>|g" | cut -c1-90)"
  done
done
rm -rf "${HOME:?}/.issue"
echo "## X02 ② 빈 HOME 에서 읽기 명령은 설정 파일을 만들지 않는다" | tee -a "$SUM"
for im in "node:node $G" "python:python3 $PY"; do n=${im%%:*}; c=${im#*:}
  for a in "config get terminals" plan "install --dry-run"; do rm -rf "${HOME:?}/.issue"; run $c $a
    ok=0; [ "$rc" = 0 ] && [ ! -e "$HOME/.issue/settings.json" ] && ok=1
    verdict "[$n] $a" $ok "exit=$rc 설정파일=$([ -e "$HOME/.issue/settings.json" ] && echo 생김 || echo 없음)"
  done
done
rm -rf "${HOME:?}/.issue"
echo "## X02 ③ plan --downloader·--distro 허용값 (node·python exit 2, 받은 값, 빈 줄, 사용법)" | tee -a "$SUM"
for im in "node:node $G" "python:python3 $PY"; do n=${im%%:*}; c=${im#*:}
  for a in "plan --downloader bogus" "plan --distro bogus" "install --dry-run --downloader bogus" "detect --distro bogus"; do run $c $a
    ok=0; [ "$rc" = 2 ] && first | grep -q ': bogus (가능: ' && [ "$(sed -n 2p "$T/e")" = '' ] && sed -n 3p "$T/e" | grep -q '^사용법:' && [ -z "$o" ] && [ ! -e "$HOME/.issue/settings.json" ] && ok=1
    verdict "[$n] $a" $ok "exit=$rc | $(first | cut -c1-100)"
  done
  for a in "plan --downloader wget" "plan --distro fedora"; do run $c $a
    ok=0; [ "$rc" = 0 ] && ok=1; verdict "[$n] $a (대조: 허용값)" $ok "exit=$rc | $(printf '%s\n' "$o" | grep -m1 '대상' | cut -c1-80)"
  done
done
run sh $R/skills/gh-setup/scripts/gh-env.sh plan --downloader bogus
printf 'INFO  [sh] plan --downloader bogus  exit=%s (규칙 160행 범위 밖, 기록만)\n' "$rc" | tee -a "$SUM"

echo "## X05 ① watch.sh --interval 값 검증 (exit 2, 받은 값, 빈 줄, 사용법, herdr 0회, sleep: 0줄)" | tee -a "$SUM"
for v in abc 15x -1 0; do TMO=3 run bash $HO/watch.sh --interval "$v" x
  ok=0; [ "$rc" = 2 ] && [ "$(first)" = "✗ --interval 은 1 이상의 정수(초)다: $v" ] && [ "$(sed -n 2p "$T/e")" = '' ] && sed -n 3p "$T/e" | grep -q '^사용법:' && [ "$(calls herdr)" = 0 ] && ! grep -q 'sleep:' "$T/e" && ok=1
  verdict "watch.sh --interval $v" $ok "exit=$rc herdr=$(calls herdr) sleep줄=$(grep -c 'sleep:' "$T/e") | $(first | cut -c1-80)"
done
TMO=3 run bash $HO/watch.sh --interval 1 x
ok=0; [ "$rc" = 124 ] && [ "$(calls 'agent get')" -le 4 ] && [ "$(calls 'agent get')" -ge 2 ] && ok=1
verdict "watch.sh --interval 1 (대조: 3초에 2~4회)" $ok "exit=$rc agent get=$(calls 'agent get')"
echo "## X05 ② watch-tab.sh·watchdog.sh 버전 검증 (exit 2, 받은 값, pane run 0회)" | tee -a "$SUM"
HERDR_WORKSPACE_ID=w1 run bash $HO/watch-tab.sh vX orch
ok=0; [ "$rc" = 2 ] && first | grep -q 'vX' && [ "$(calls 'pane run')" = 0 ] && [ "$(calls 'tab create')" = 0 ] && ok=1
verdict "watch-tab.sh vX orch" $ok "exit=$rc pane run=$(calls 'pane run') | $(first | cut -c1-90)"
HERDR_WORKSPACE_ID=w1 run bash $HO/watch-tab.sh 0.4.0 orch
ok=0; [ "$rc" = 0 ] && grep -q '^STARTED t9 p9' "$T/o" && ok=1
verdict "watch-tab.sh 0.4.0 orch (대조)" $ok "exit=$rc | $(head -1 "$T/o")"
TMO=5 run bash $WD --repo "$T/proj" --version abc --orch o --workspace w1 --rounds 1
ok=0; [ "$rc" = 2 ] && first | grep -q 'abc' && [ "$(calls herdr)" = 0 ] && ! grep -q '배치 감시' "$T/o" && ok=1
verdict "watchdog.sh --version abc" $ok "exit=$rc herdr=$(calls herdr) | $(first | cut -c1-90)"
echo "## X05 ③ end-tab.sh agent read 실패 (send-keys·wait-output 0회, ✗ 한 줄, exit 1)" | tee -a "$SUM"
FAKE_HERDR=readfail run bash $HO/end-tab.sh a1
ok=0; [ "$rc" = 1 ] && [ "$(calls send-keys)" = 0 ] && [ "$(calls wait-output)" = 0 ] && [ "$(grep -c '' "$T/e")" = 1 ] && first | grep -q '^✗ ' && ! grep -q '^SKIP' "$T/o" && ok=1
verdict "end-tab.sh a1 (read 실패)" $ok "exit=$rc send-keys=$(calls send-keys) wait-output=$(calls wait-output) stderr줄=$(grep -c '' "$T/e") | $(first | cut -c1-100) $(head -1 "$T/o")"
run bash $HO/end-tab.sh a1
ok=0; [ "$rc" = 0 ] && grep -q '^closed t1' "$T/o" && ok=1
verdict "end-tab.sh a1 (대조: 정상 종료)" $ok "exit=$rc | $(head -1 "$T/o")"

printf '\n합계 PASS=%s FAIL=%s (검사 대상 %s)\n' "$pass" "$failn" "$(git -C "$R" rev-parse --short HEAD)" | tee -a "$SUM"
