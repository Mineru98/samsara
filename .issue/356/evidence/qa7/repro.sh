#!/bin/bash
# usage: repro.sh <repo> : #356 QA cycle 5 Y02(J05 J02)·Y03(J03 J04 J06 J07 J13) 재현. HOME·저장소·gh·herdr 는 모두 임시·가짜.
set -u
R=$(cd "$1" && pwd)
E=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d)
case "$T" in /home/mineru|/home/mineru/|"") echo 'TMP 미격리'; exit 99;; esac
H=$T/home; mkdir -p "$H/.issue"; export HOME="$H"
case "$HOME" in /home/mineru|/home/mineru/|"") echo 'HOME 미격리'; exit 99;; esac
export XDG_CONFIG_HOME=$H/.config GIT_CONFIG_GLOBAL=$H/.gitconfig GIT_CONFIG_NOSYSTEM=1
git config --global user.name qa; git config --global user.email qa@example.invalid; git config --global init.defaultBranch main
echo '{"worktree":{"layout":"sibling"}}' > "$H/.issue/settings.json"
# 가짜 토큰은 조각을 이어 만든다. 증거 파일 자체가 secret 검사(#352)에 걸리지 않게 하고, 출력 표시는 mask 로 가린다.
P_GH=gh; P_GH+=p_; P_PAT=github; P_PAT+=_pat_
TOK=${P_GH}QAsecretTOKEN0123456789abcdefghijklmn
GTOK=${P_GH}QAedgeSECRET0123456789abcdefghijkl
PTOK=${P_PAT}11QAEDGEsecret0123456789_abcdefghijklmnopqrstuvwxyz
mask() { sed -E "s/(${P_GH}|${P_PAT})[A-Za-z0-9_]+/\\1<가짜>/g"; }
LEAK="${P_GH}QAedge|${P_PAT}11QAEDGE|${P_GH}QAsecret|Authorization: token [A-Za-z0-9_]{8}|GITHUB_TOKEN=[A-Za-z0-9_]{8}"

# 가짜 gh: FAKE_GH_MODE=authfail 은 모든 호출이 토큰 실린 401, lookup 은 auth 만 통과하고 나머지는 토큰 실린 조회 실패
mkdir -p "$T/gbin" "$T/hbin"
cat > "$T/gbin/gh" <<EOS
#!/bin/bash
echo "\$*" >> "$T/gh.log"
case "\${FAKE_GH_MODE:-authfail}:\$1 \$2" in
  "lookup:auth status") echo "Logged in to github.com account qa"; exit 0;;
  lookup:issue*) echo "GraphQL: Could not resolve to an issue or pull request with the number of 130. (repository.issue) token ${GTOK}" >&2; exit 1;;
  lookup:*) echo "HTTP 502: upstream (https://api.github.com/graphql) Authorization: token ${GTOK}" >&2; exit 1;;
esac
echo "HTTP 401: Bad credentials (https://api.github.com/graphql) token ${GTOK} Authorization: token ${GTOK} GITHUB_TOKEN=${GTOK} ${PTOK}" >&2
exit 1
EOS
# 가짜 herdr: 호출을 기록한다. AG=notfound 면 agent get 이 실패, AL=emptyobj 면 agent list 가 {} 를 낸다.
cat > "$T/hbin/herdr" <<EOS
#!/bin/bash
echo "herdr \$*" >> "$T/herdr.log"
case "\$1 \$2" in
  "agent get") [ "\${AG:-ok}" = notfound ] && { echo '{"error":{"code":"agent_not_found"}}'; exit 1; }
               echo '{"result":{"agent":{"name":"issue-1","pane_id":"w9:p1","tab_id":"w9:t1","agent_status":"idle"}}}';;
  "agent list") [ "\${AL:-ok}" = emptyobj ] && { echo '{}'; exit 0; }; echo '{"result":{"agents":[]}}';;
  "tab create") echo '{"result":{"tab":{"tab_id":"w9:tNEW"},"root_pane":{"pane_id":"w9:pNEW"}}}';;
  "tab list") echo '{"result":{"tabs":[]}}';;
  "pane get") echo '{"result":{"pane":{"agent":"claude","agent_status":"idle"}}}';;
  "agent read") echo "❯ 종료";;
esac
exit 0
EOS
chmod +x "$T/gbin/gh" "$T/hbin/herdr"
export PATH=$T/hbin:$T/gbin:$PATH
[ "$(command -v herdr)" = "$T/hbin/herdr" ] || { echo "실제 herdr 가 잡힌다: $(command -v herdr)"; exit 97; }
[ "$(command -v gh)" = "$T/gbin/gh" ] || { echo "실제 gh 가 잡힌다: $(command -v gh)"; exit 97; }
unset HERDR_PANE_ID GH_TOKEN GITHUB_TOKEN

git init -q --bare "$T/remote.git"; git clone -q "$T/remote.git" "$T/work" 2>/dev/null
cd "$T/work" || exit 1
printf '.issue/**\n' > .gitignore; echo hi > README.md; git add .; git commit -qm init; git push -q origin HEAD:main; git remote set-head origin main >/dev/null 2>&1
mkdir -p .issue/130; echo '{"number":130,"title":"t","state":"OPEN","labels":[{"name":"bug"}],"body":"본문\n"}' > .issue/130/issue.json
echo "REPO_SHA=$(git -C "$R" rev-parse HEAD)"
S=$R/skills/issue-start/scripts/issue-start.mjs; EN=$R/skills/issue-end/scripts/issue-end.mjs; M=$R/skills/issue-merge/scripts/issue-merge.mjs
C=$R/skills/issue-create/scripts/issue-create.mjs; V=$R/skills/issue-version/scripts/issue-version.mjs
HO=$R/skills/herdr-orch/scripts; WD=$R/skills/issue-watch/scripts/watchdog.sh
st() { echo "branches=$(git branch --list | wc -l) worktrees=$(git worktree list | wc -l) settings=$(cksum < .issue/settings.json 2>/dev/null | cut -d' ' -f1)"; }
shownargs() { local o="" a; for a in "$@"; do [ -z "$a" ] && a="''"; case "$a" in *" "*) a="'$a'";; esac; o+="$a "; done; printf '%s' "${o% }" | sed "s#$R/##g; s#$T#\$T#g"; }

echo
echo "######## A. J05 외부 CLI 오류 가림 (가짜 gh 가 토큰을 실어 실패)"
leakrun() { local mode=$1 lab=$2; shift 2; : > "$T/gh.log"
  FAKE_GH_MODE=$mode timeout 60 "$@" >"$T/o" 2>"$T/e" </dev/null; rc=$?
  printf '[%s] %s -> exit=%s stdout토큰=%s stderr토큰=%s REDACTED=%s gh호출=%s\n' "$lab" "$(shownargs "${@:2}")" $rc \
    "$(grep -cE "$LEAK" "$T/o")" "$(grep -cE "$LEAK" "$T/e")" "$(cat "$T/o" "$T/e" | grep -c REDACTED)" "$(wc -l < "$T/gh.log")"
  grep -hE "인증 실패|trackerAuthDetail|Could not resolve|HTTP 40|HTTP 50|REDACTED|${P_GH}" "$T/o" "$T/e" | head -3 | mask | cut -c1-220 | sed "s#$T#\$T#g; s/^/    | /"; }
leakrun authfail authfail node "$S" fetch 130
leakrun authfail authfail node "$S" worktree 130 --slug x --dry-run --allow-pending-predecessors
leakrun authfail authfail node "$S" status 130 review
leakrun authfail authfail node "$EN" context --issue 130
leakrun authfail authfail node "$EN" status 130 review
leakrun authfail authfail node "$M" candidates --base main
leakrun authfail authfail node "$M" status 130 review
leakrun authfail authfail node "$C" labels
leakrun authfail authfail node "$C" search q
leakrun lookup lookup node "$S" fetch 130
leakrun lookup lookup node "$EN" context --issue 130
leakrun lookup lookup node "$M" inventory --base main
leakrun lookup lookup node "$M" candidates --base main
echo "Journal·.issue 기록 안 토큰: $(grep -rlE "$LEAK" "$T/work/.git/samsara" "$T/work/.issue" 2>/dev/null | wc -l)개 파일"

echo
echo "######## B. J02 빈 문자열 값·잘못된 브랜치 이름 (exit 2, ✗ 원인, 빈 줄, 사용법, 부작용 0)"
FAKE_GH_MODE=authfail; export FAKE_GH_MODE
erun() { local lab=$1; shift; : > "$T/gh.log"; b=$(st)
  timeout 60 "$@" >"$T/o" 2>"$T/e" </dev/null; rc=$?; a=$(st)
  printf '[%s] %s -> exit=%s 첫줄✗=%s 둘째줄빈=%s 사용법=%s gh호출=%s 부작용=%s\n' "$lab" "$(shownargs "${@:2}")" $rc \
    "$(head -1 "$T/e" | grep -c '^✗')" "$(sed -n 2p "$T/e" | grep -c '^$')" "$(grep -c '^사용법' "$T/e")" "$(wc -l < "$T/gh.log")" "$([ "$b" = "$a" ] && echo 0 || echo "$b -> $a")"
  head -1 "$T/e" | cut -c1-200 | sed "s#$T#\$T#g; s/^/    e| /"; head -1 "$T/o" | cut -c1-160 | sed "s#$T#\$T#g; s/^/    o| /"
  for w in $(git worktree list --porcelain | awk '/^worktree /{print $2}' | grep -v "^$T/work$"); do git worktree remove --force "$w" >/dev/null 2>&1; done
  for br in $(git branch --list 'fix/*' 'feat/*' | tr -d '* +'); do git branch -D "$br" >/dev/null 2>&1; done; }
erun J02 node "$EN" context --base ''
erun J02 node "$EN" commit-check --base ''
erun J02 node "$EN" pure-tree --issue 9 --ref ''
erun J02 node "$M" inventory --base ''
erun J02-대조 node "$M" candidates --base ''
erun J02 node "$S" worktree 20 --slug '' --dry-run --allow-pending-predecessors
erun J02 node "$V" notes --from ''
erun J02 node "$S" base --set ''
erun J02 node "$S" base --set 'a b'
erun J02 node "$S" base --set 'x..y'
erun J02 node "$S" base --default ''
erun J02-대조 node "$S" base --set main

echo
echo "######## C. J03·J04 herdr-orch 인자 오류 (가짜 herdr, exit 2, ✗ 원인과 받은 값, 빈 줄, 사용법, herdr 0회)"
export HERDR_WORKSPACE_ID=w9
hrun() { local lab=$1; shift; : > "$T/herdr.log"
  timeout 20 "$@" >"$T/o" 2>"$T/e" </dev/null; rc=$?
  printf '[%s] %s -> exit=%s herdr=%s 첫줄✗=%s 둘째줄빈=%s 셋째줄사용법=%s 사용법줄=%s\n' "$lab" "$(shownargs "${@:2}")" $rc "$(wc -l < "$T/herdr.log")" \
    "$(head -1 "$T/e" | grep -c '^✗')" "$(sed -n 2p "$T/e" | grep -c '^$')" "$(sed -n 3p "$T/e" | grep -c '^사용법')" "$(grep -c '^사용법' "$T/e")"
  head -1 "$T/e" | cut -c1-200 | sed "s#$T#\$T#g; s/^/    e| /"; [ -s "$T/o" ] && head -1 "$T/o" | cut -c1-160 | sed 's/^/    o| /'; true; }
hrun J03 bash "$HO/watch-tab.sh" 0.4.0 orch abc
hrun J03 bash "$HO/watch-tab.sh" 0.4.0 orch 0
hrun J03 bash "$HO/watch-tab.sh" 0.4.0 orch 850,abc
hrun J03 bash "$HO/watch-tab.sh" 0.4.0 orch -1
hrun J03 bash "$HO/watch-tab.sh" 0.4.0 orch ''
hrun J03-대조 bash "$HO/watch-tab.sh" 0.4.0 orch 850,852
hrun J04 bash "$HO/merge-launch.sh" abc 1
hrun J04 bash "$HO/merge-launch.sh" 0 1
hrun J04 bash "$HO/merge-launch.sh" 1 abc
hrun J04 bash "$HO/start-tab.sh" abc
hrun J04 bash "$HO/start-tab.sh" 0
hrun J04 bash "$HO/start-finish.sh" abc
hrun J04 bash "$HO/start-finish.sh" a /없는경로
hrun J04 bash "$HO/watch.sh" --interval
hrun J04 bash "$HO/watch.sh" --bogus a1
hrun J04 bash "$HO/end-tab.sh" -x
hrun J04 bash "$HO/end-tab.sh" --bogus
hrun J04 bash "$HO/handle.sh" -x
hrun J04 bash "$HO/watch-tab.sh" 0.4.0
echo "---- 인자 없음·--help·-h 는 사용법만 (첫 줄 사용법:, exit 2, herdr 0)"
for s in merge-launch start-tab start-finish end-tab handle watch watch-tab; do
  for a in "" --help -h; do
    if [ -z "$a" ]; then hrun 기준3 bash "$HO/$s.sh"; else hrun 기준3 bash "$HO/$s.sh" "$a"; fi
  done
done

echo
echo "######## D. J06 셸 받은 값 가림 (토큰 모양 8종 × 셸 경로)"
export AG=notfound
P_AK=AK; P_AK+=IA; P_SK=sk; P_SK+=-; P_XO=xo; P_XO+=xb-; P_BE=Bea; P_BE+=rer
LABELS=(ghp 'NAME=값(GITHUB_TOKEN)' github_pat sk- 'token=값' AKIA xoxb- Bearer URL자격증명)
VALUES=("$TOK" "GITHUB_TOKEN=supersecretvalue123" "${P_PAT}11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUV" "${P_SK}QAexploreSECRET0123456789abcdef" "token=abcd1234efgh5678" "${P_AK}ABCDEFGHIJKLMNOP" "${P_XO}1234567890-abcdefghijkl" "$P_BE abcdefghijklmnop1234567890" "https://qa:hunter2secret@example.invalid/x")
for i in "${!VALUES[@]}"; do v=${VALUES[$i]}
  needle=${v##*[ =]}; case "$v" in https://*) needle=hunter2secret;; esac
  row=""
  for c in "watchdog:--version" "watch.sh:--interval" "watch-tab.sh:ver" "watch-tab.sh:orch-ok-issues" "end-tab.sh:name" "handle.sh:name" "start-tab.sh:one" "merge-launch.sh:rung" "start-finish.sh:one"; do
    s=${c%%:*}; k=${c#*:}; : > "$T/herdr.log"
    case "$s:$k" in
      watchdog:*) timeout 20 bash "$WD" --repo "$T/work" --version "$v" --orch o --workspace w9 >"$T/o" 2>"$T/e" </dev/null;;
      watch.sh:*) timeout 20 bash "$HO/watch.sh" --interval "$v" a >"$T/o" 2>"$T/e" </dev/null;;
      watch-tab.sh:ver) timeout 20 bash "$HO/watch-tab.sh" "$v" orch >"$T/o" 2>"$T/e" </dev/null;;
      watch-tab.sh:orch-ok-issues) timeout 20 bash "$HO/watch-tab.sh" 0.4.0 orch "$v" >"$T/o" 2>"$T/e" </dev/null;;
      end-tab.sh:*|handle.sh:*|start-tab.sh:*|start-finish.sh:*|merge-launch.sh:*) timeout 20 bash "$HO/$s" "$v" >"$T/o" 2>"$T/e" </dev/null;;
    esac
    row+=" [$s/$k 노출=$(cat "$T/o" "$T/e" | grep -cF -- "$needle") herdr=$(wc -l < "$T/herdr.log")]"
  done
  printf '%-28s%s\n' "값=${LABELS[$i]}" "$row"
done
unset AG

echo
echo "######## E. J07 watchdog 예상 밖 herdr JSON · J13 --interval 하한 문구"
: > "$T/herdr.log"
AL=emptyobj timeout 90 bash "$WD" --repo "$T/work" --version 0.4.0 --orch o --workspace w9 --rounds 1 --interval 1 --state-dir "$T/wdstate" >"$T/o" 2>"$T/e" </dev/null; rc=$?
echo "[J07] agent list={} -> exit=$rc Traceback=$(grep -c Traceback "$T/e") KeyError=$(grep -c KeyError "$T/e") stderr줄=$(wc -l < "$T/e")"
grep -E "Traceback|KeyError|herdr" "$T/e" | head -3 | sed 's/^/    e| /'
grep -E "herdr" "$T/wdstate/status.txt" 2>/dev/null | head -2 | sed 's/^/    status| /'
for v in abc 0 -1; do hrun J13 bash "$WD" --repo "$T/work" --version 0.4.0 --orch o --workspace w9 --interval "$v"; done
hrun J13-대조 bash "$WD" --repo "$T/work" --version 0.4.0 --orch o --workspace w9 --stall abc
hrun J02-watchdog bash "$WD" --repo "$T/work" --version 0.4.0 --orch o --workspace w9 --issues ''

cd / && rm -rf "${T:?}"
