#!/usr/bin/env bash
# QA cycle 3 W03·W05·W06 재현. 사용법: qa3-repro.sh <저장소 경로> <출력 폴더>
# HOME 은 임시 폴더로만 바꾼다. 실제 herdr·gh 는 부르지 않는다.
set -u
R=${1:?저장소 경로가 필요하다}; OUT=${2:?출력 폴더가 필요하다}
mkdir -p "$OUT"
T=$(mktemp -d); export HOME=$T/home TMPDIR=$T/tmp
case "$HOME" in /home/mineru|/home/mineru/|"") echo 'HOME 미격리'; exit 99;; esac
mkdir -p "$HOME" "$TMPDIR"
export GIT_CONFIG_GLOBAL=$HOME/.gitconfig GIT_CONFIG_NOSYSTEM=1
RAW=$OUT/raw.txt; SUM=$OUT/summary.txt; : > "$RAW"; : > "$SUM"
echo "HEAD $(git -C "$R" rev-parse HEAD)" | tee -a "$RAW" "$SUM" >/dev/null

run() { # <label> <cmd...>
  local label=$1; shift
  "$@" > "$T/o" 2> "$T/e" < /dev/null; local rc=$?
  { echo "### $label"; echo "rc=$rc stdout=$(wc -c < "$T/o")B stderr=$(wc -c < "$T/e")B"
    echo "-- stdout"; head -12 "$T/o"; echo "-- stderr"; head -12 "$T/e"; } | sed "s#$T#\$T#g" >> "$RAW"
  local leak=""; grep -qE 'ENOENT|EISDIR|no such file|illegal operation|undefined|Traceback|Maximum call stack' "$T/o" "$T/e" && leak=" LEAK"
  echo "$label | rc=$rc out=$(wc -c < "$T/o")B err1=$(head -1 "$T/e" | sed "s#$T#\$T#g" | cut -c1-150)$leak" >> "$SUM"
}

echo "== W03 phase" >> "$SUM"
cd "$T"; git init -q -b main repo; cd repo; git -c user.name=q -c user.email=q@q commit -q --allow-empty -m i
printf '%s' '{"apiVersion":"issue-phase/v1","checkpoint":{"attempt":1,"id":"cp1"},"contractId":"issue-merge-phase-api-v1","data":{"action":"cleanup","autoProceed":true,"worktree":"/nope"},"phaseId":"issue-merge.close-cleanup"}' > "$T/req.json"
run "G03 merge close-cleanup issue 없음" node "$R/skills/issue-merge/scripts/issue-merge.mjs" phase --request "$T/req.json"
mkdir -p "$T/dir"
deep=$(printf '%.0s[' $(seq 1 20000)); printf '%s' "$deep" > "$T/deep.json"
printf '%s' '{"contractId":"bogus","phaseId":"x"}' > "$T/bogus.json"
for c in start merge end; do
  S=$R/skills/issue-$c/scripts/issue-$c.mjs
  run "G04 $c 없는 파일" node "$S" phase --request /nonexistent.json
  run "G04 $c 디렉터리" node "$S" phase --request "$T/dir"
  run "G19 $c 깊은 중첩" node "$S" phase --request "$T/deep.json"
  run "contract $c bogus" node "$S" phase --request "$T/bogus.json"
done

echo "== W05 herdr-orch" >> "$SUM"
HO=$R/skills/herdr-orch/scripts; ST=$T/st; mkdir -p "$ST" "$T/bin"; export ST
cat > "$T/bin/herdr" <<'HD'
#!/bin/bash
echo "herdr $*" >> $ST/herdr.calls
case "$1 $2" in
 "agent list") cat $ST/agents.json;;
 "agent get") jq -c --arg n "$3" '(.result.agents[] | select(.name==$n or .pane_id==$n)) as $a | {result:{agent:$a}}' $ST/agents.json 2>/dev/null | grep . || { echo '{"error":{"code":"agent_not_found"}}'; exit 1; };;
 "tab create") echo '{"result":{"tab":{"tab_id":"t1"},"root_pane":{"pane_id":"p1"}}}';;
 "pane get") echo '{"result":{"pane":{"agent":"claude","agent_status":"idle"}}}';;
 "agent prompt"|"agent wait") exit 1;;
 *) exit 0;;
esac
HD
chmod +x "$T/bin/herdr"; export PATH=$T/bin:$PATH HERDR_WORKSPACE_ID=w1
echo '{"result":{"agents":[]}}' > "$ST/agents.json"
: > "$ST/herdr.calls"
run "G08 end-tab 없는 agent" bash "$HO/end-tab.sh" no-such-agent
echo "G08 end-tab herdr 호출: send-keys=$(grep -c 'send-keys' "$ST/herdr.calls") wait-output=$(grep -c 'wait-output' "$ST/herdr.calls")" >> "$SUM"
: > "$ST/herdr.calls"
run "G08 start-finish 없는 agent" bash "$HO/start-finish.sh" no-such-agent "$T/repo"
echo "G08 start-finish herdr 호출: send-keys=$(grep -c 'send-keys' "$ST/herdr.calls")" >> "$SUM"
run "G08 start-tab NOT_STARTED" env START_TIMEOUT_MS=10 bash "$HO/start-tab.sh" issue-9 t p
echo "G08 start-tab stdout: $(cat "$T/o")" >> "$SUM"

echo "== W06 gh-env (빈 HOME 마다 새로)" >> "$SUM"
G=$R/skills/gh-setup/scripts
for impl in "node $G/gh-env.mjs" "python3 $G/gh_env.py" "sh $G/gh-env.sh"; do
  for args in "config set" "config set terminals ," "config get nokey" "config get" "plan" "install --dry-run" "detect" "status"; do
    export HOME=$T/h-$RANDOM; mkdir -p "$HOME"
    # shellcheck disable=SC2086
    run "${impl%% *} $(basename "${impl##* }") [$args]" $impl $args
    echo "  -> settings.json $([ -e "$HOME/.issue/settings.json" ] && echo 생성됨 || echo 없음)" >> "$SUM"
  done
done
rm -rf "${T:?}"
