#!/usr/bin/env bash
# Open a herdr tab for one task, start cc (or cx), name the agent, send a prompt.
# usage: [ORCH=codex] [LAUNCH="<cmd>"] start-tab.sh <agent-name> <tab-label> <prompt>
#   LAUNCH defaults to "cc --mode=dev --model=opus"
#   (ORCH=codex: "cx --mode=dev --model gpt-6.1-terra -c model_reasoning_effort=high"); merge tabs pass merge-launch.sh output.
# prints: <agent-name> <tab_id> <pane_id> <status>
#   exit 0  working        first prompt was submitted and the agent started
#   exit 2  TRUST_PROMPT   folder trust screen is up; the prompt was not (or may not have been) taken
#   exit 2  HOOKS_REVIEW   codex "hooks need review" screen is up
#   exit 2  UPDATE_PROMPT  codex "Update available" screen is up
#   exit 2  BLOCKED        the agent was blocked right before a slash prompt send or an Enter; that input was not sent
#   exit 2  (no stdout) ✗ <cause> and usage on stderr  bad arguments; herdr is not called
#   exit 3  NOT_STARTED:<status>  prompt sent but the agent never reached working (<status> is unknown when the lookup fails)
#   exit 3  PASTED               the slash prompt was folded into [Pasted ...] in the input box; it was not submitted
#   exit 3  SEND_FAILED          sending the slash prompt or reading the input box failed; Enter was not sent
#   exit 3  STATUS_UNKNOWN       right before a slash prompt send or an Enter the agent status was not idle or done (or the lookup failed); that input was not sent
#   exit 4  ALREADY_RUNNING:<agent>@<pane>,...  an agent is already on the same issue in the same role; nothing created
#   exit 4  AGENT_LOOKUP_FAILED  could not list herdr agents (issue-start agents --for); nothing created
#   exit 4  LAUNCH_IN_PROGRESS   another launcher holds this agent name's lock right now; nothing created
#   exit 4  LAUNCH_LOCK_FAILED   could not take the agent lock or write the launch record; nothing created
#   exit 1  ✗ <cause> on stderr   the long prompt file could not be written (no tab was created), or herdr tab create failed or its reply had no tab/pane id; a tab it created is closed again
#   The check and the tab creation run under issue-start agent-launch <agent-name> (one lock per agent name, #257),
#   so herdr-orch and issue-create launching the same issue at once start it only once.
#   The script never answers these screens itself; see SKILL.md step 1.
#   If the prompt text is left in the input box (Enter was dropped), it sends enter once and checks again.
#   A slash prompt over 700 chars keeps "/<command> [#N ...] <file> ..." and moves the rest to a new 0600 file
#   .issue/herdr/prompts/prompt-XXXXXXXX (mktemp; files older than 7 days there are deleted on the next long launch):
#   Claude Code folds input over 800 chars into [Pasted text #N] and runs it as plain text, not as the command (#530).
#   START_TIMEOUT_MS: how long to wait for working after the prompt (default 15000).
set -euo pipefail
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: [ORCH=codex] [LAUNCH=\"<cmd>\"] start-tab.sh <agent-name> <tab-label> <prompt>" "  작업 하나에 herdr tab 을 열고 cc(또는 cx)를 띄워 첫 프롬프트를 보낸다." >&2; exit 2; }
. "$(dirname "$0")/issue-redact.sh"
[ $# -ge 1 ] || usage
case $1 in -h|--help) usage;; esac
[ $# -eq 3 ] || usage "인자 3개(<agent-name> <tab-label> <prompt>)가 필요한데 $#개를 받았다: $(shown "$*")"
case $1 in -*) usage "agent 이름은 - 로 시작할 수 없다: $(shown "$1")";; esac
[ -n "$1" ] || usage "agent 이름에 값이 필요하다"
[ -n "$2" ] || usage "tab 이름에 값이 필요하다"
[ -n "$3" ] || usage "첫 프롬프트에 값이 필요하다"
NAME=$1 LABEL=$2 PROMPT=$3
j() { python3 -c "import sys,json
try: d=json.load(sys.stdin);print($1)
except Exception: sys.exit(1)"; }
fail() { echo "✗ $*" >&2; exit 1; }
OBSERVE="$(cd "$(dirname "$0")/../../issue-start/scripts" && pwd)/issue-start.mjs"
if [ -z "${SAMSARA_AGENT_LAUNCH:-}" ]; then
  rc=0
  SAMSARA_AGENT_LAUNCH=1 node "$OBSERVE" agent-launch "$NAME" -- bash "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")" "$@" || rc=$?
  case "$rc" in
    75) echo "$NAME - - LAUNCH_IN_PROGRESS"; exit 4;;
    76) echo "$NAME - - LAUNCH_LOCK_FAILED"; exit 4;;
  esac
  exit "$rc"
fi
A=$(node "$OBSERVE" agents --for "$NAME" --json 2>/dev/null) && D=$(echo "$A" | j '"AGENT_LOOKUP_FAILED" if not d["available"] else ",".join((a["name"] or "-")+"@"+str(a["paneId"]) for a in d["agents"])') || D=AGENT_LOOKUP_FAILED
case "$D" in
  "") ;;
  AGENT_LOOKUP_FAILED) echo "$NAME - - AGENT_LOOKUP_FAILED"; exit 4;;
  *) echo "$NAME - - ALREADY_RUNNING:$D"; exit 4;;
esac
TO=${START_TIMEOUT_MS:-15000}
SEND=$PROMPT
if [ "${PROMPT:0:1}" = / ] && [ ${#PROMPT} -gt 700 ]; then
  HEAD=${PROMPT%%[[:space:]]*} BODY=${PROMPT#"${PROMPT%%[[:space:]]*}"}
  while [[ $BODY =~ ^[[:space:]]+(#?[0-9]+)([[:space:]].*)?$ ]]; do HEAD+=" ${BASH_REMATCH[1]}"; BODY=${BASH_REMATCH[2]}; done
  BODY=${BODY#"${BODY%%[![:space:]]*}"}
  DIR=$PWD/.issue/herdr/prompts
  mkdir -p -m 700 "$DIR" && [ "$(cd -P "$DIR" && pwd)" = "$(pwd -P)/.issue/herdr/prompts" ] || fail "첫 프롬프트 파일 디렉터리가 저장소 안의 $DIR 이 아니다"
  find "$DIR" -maxdepth 1 -type f -name 'prompt-*' -mtime +7 -delete
  F=$(mktemp "$DIR/prompt-XXXXXXXX") && printf '%s\n' "$BODY" > "$F" || fail "첫 프롬프트 본문을 파일에 쓰지 못했다: $DIR"
  SEND="$HEAD $F 의 지시를 Read 로 읽고 그대로 따른다"
fi
R=$(herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "$PWD" --label "$LABEL" --no-focus) || fail "herdr tab 을 만들지 못했다: $LABEL"
T=$(echo "$R" | j 'd["result"]["tab"]["tab_id"]') || fail "herdr tab create 응답에서 tab 을 읽지 못했다: $LABEL"
P=$(echo "$R" | j 'd["result"]["root_pane"]["pane_id"]') || { if herdr tab close "$T" >/dev/null 2>&1; then c="만든 tab 을 닫았다"; else c="만든 tab $T 을 닫지 못했다"; fi; fail "herdr tab create 응답에서 pane 을 읽지 못했다 ($c): $LABEL"; }
herdr pane rename "$P" "$LABEL" >/dev/null
if [ "${ORCH:-}" = codex ]; then DEF="cx --mode=dev --model gpt-6.1-terra -c model_reasoning_effort=high"; else DEF="cc --mode=dev --model=opus"; fi
herdr pane run "$P" "${LAUNCH:-$DEF}" >/dev/null
for _ in $(seq 1 30); do
  s=$(herdr pane get "$P" 2>/dev/null | j 'str(d["result"]["pane"].get("agent"))+" "+d["result"]["pane"]["agent_status"]') || s=""
  case "$s" in None*) ;; *" idle"|*" done"|*" blocked") break;; esac
  herdr pane wait-output "$P" --regex 'zzz_never' --timeout 2000 >/dev/null 2>&1 || true
done
herdr agent rename "$P" "$NAME" >/dev/null
gate() {
  local v; v=$(herdr pane read "$P" --source visible --lines 60 2>/dev/null || true)
  if grep -Eqi 'one you trust|I trust this folder|trust the contents of this directory' <<<"$v"; then echo "$NAME $T $P TRUST_PROMPT"; exit 2; fi
  if grep -Eqi 'hooks? needs? review' <<<"$v"; then echo "$NAME $T $P HOOKS_REVIEW"; exit 2; fi
  if grep -Eqi 'update available' <<<"$v" && grep -Eqi 'update now|skip until next version' <<<"$v"; then echo "$NAME $T $P UPDATE_PROMPT"; exit 2; fi
}
# pane send-text and send-keys type into any screen, so right before each input allow only idle or done,
# the states the startup wait above treats as ready for a prompt; "ready resend" reports a late working as started
ready() {
  local st; st=$(herdr agent get "$NAME" 2>/dev/null | j 'd["result"]["agent"]["agent_status"]') || st=
  case "$st" in
    idle|done) ;;
    working) [ "${1:-}" = resend ] || { echo "$NAME $T $P STATUS_UNKNOWN"; exit 3; }; echo "$NAME $T $P working"; exit 0;;
    blocked) echo "$NAME $T $P BLOCKED"; exit 2;;
    *) echo "$NAME $T $P STATUS_UNKNOWN"; exit 3;;
  esac
}
submit() {
  [ "${SEND:0:1}" = / ] || { herdr agent prompt "$NAME" "$SEND" --wait --until working --timeout "$TO" >/dev/null 2>&1; return; }
  local e
  ready
  herdr pane send-text "$P" "$SEND" >/dev/null || { echo "$NAME $T $P SEND_FAILED"; exit 3; }
  if e=$(herdr pane wait-output "$P" --source visible --lines 60 --regex '\[Pasted (text|Content)' --timeout 1500 2>&1 >/dev/null); then echo "$NAME $T $P PASTED"; exit 3; fi
  grep -qF '"code":"timeout"' <<<"$e" || { echo "$NAME $T $P SEND_FAILED"; exit 3; }
  ready
  herdr agent send-keys "$NAME" enter >/dev/null && herdr agent wait "$NAME" --until working --timeout "$TO" >/dev/null 2>&1
}
gate
if submit; then echo "$NAME $T $P working"; exit 0; fi
gate
# Enter dropped during startup: the prompt sits in the input box and the agent is not working
if herdr pane read "$P" --source visible --lines 60 2>/dev/null | grep -qF -- "${SEND%%$'\n'*}"; then
  ready resend
  herdr agent send-keys "$NAME" enter >/dev/null
  if herdr agent wait "$NAME" --until working --timeout "$TO" >/dev/null 2>&1; then echo "$NAME $T $P working"; exit 0; fi
  gate
fi
st=$(herdr agent get "$NAME" 2>/dev/null | j 'd["result"]["agent"]["agent_status"]') || st=unknown
echo "$NAME $T $P NOT_STARTED:$st"; exit 3
