#!/usr/bin/env bash
# Open a herdr tab for one task, start cc (or cx), name the agent, send a prompt.
# usage: [ORCH=codex] [LAUNCH="<cmd>"] [WORKTREE=<path>] start-tab.sh <agent-name> <tab-label> <prompt>
#   WORKTREE: open that worktree's workspace (herdr worktree open --no-focus) and run there with the worktree as cwd (#590);
#     unset, it is the linked worktree $PWD is in, else for an issue-<N> agent that issue's existing worktree (#636);
#     with none, the tab goes to $HERDR_WORKSPACE_ID with $PWD as cwd. A target worktree never falls back to that workspace.
#     The workspace's only tab is reused (renamed to <tab-label>) when it is one pane with no agent, an idle shell
#     in the worktree; otherwise, or when that cannot be checked, a new tab is created (#613).
#   LAUNCH defaults to the session.start setting (session.merge for a merge-* agent), then "cc --mode=dev --model=opus"
#   (ORCH=codex: "cx --mode=dev --model gpt-6.1-terra -c model_reasoning_effort=high"); merge tabs pass merge-launch.sh output.
#   The prompt gets the repo settings session.instructions, git.baseBranch and merge.noCi appended once, LAUNCH or not (session-launch.mjs, #621).
# prints: <agent-name> <tab_id> <pane_id> <status>
#   exit 0  working        working after submission (plain or slash), even after a failed wait; no retry Enter once working
#   exit 2  TRUST_PROMPT   folder trust screen is up; the prompt was not (or may not have been) taken
#   exit 2  HOOKS_REVIEW   codex "hooks need review" screen is up
#   exit 2  UPDATE_PROMPT  codex "Update available" screen is up
#   exit 2  BLOCKED        agent_blocked on a plain prompt, or blocked before slash text, its first Enter, or either path's retry Enter
#   exit 2  (no stdout) ✗ <cause> and usage on stderr  bad arguments; herdr is not called
#   exit 3  NOT_STARTED:<status>  start not confirmed; one retry only if the editor still holds the prompt (unknown on lookup failure)
#   exit 3  PASTED               the slash prompt was folded into [Pasted ...] in the input box; it was not submitted
#   exit 3  SCREEN_UNREADABLE    failed or blank pane read before the first prompt, first slash Enter or retry Enter; no further input
#   exit 3  SEND_FAILED          prompt or Enter delivery failed, or slash text could not be confirmed; do not retry
#   exit 3  ALREADY_WORKING      working before slash text or its first Enter; that input was not sent
#   exit 3  STATUS_UNKNOWN       missing, unrecognized or unreadable status before slash text, its first Enter, or either path's retry Enter
#   exit 4  ALREADY_RUNNING:<agent>@<pane>,...  an agent is already on the same issue in the same role; nothing created
#   exit 4  AGENT_LOOKUP_FAILED  could not list herdr agents (issue-start agents --for); nothing created
#   exit 4  LAUNCH_IN_PROGRESS   another launcher holds this agent name's lock right now; nothing created
#   exit 4  LAUNCH_LOCK_FAILED   could not take the agent lock or write the launch record; nothing created
#   exit 1  ✗ <cause> on stderr   a session.* setting is invalid or its instructions file is missing or outside the repo (nothing was opened),
#                                 the long prompt file could not be written (no tab was created), or herdr tab create failed or its reply had no tab/pane id; a tab it created is closed again
#                                 the issue's worktree could not be looked up or there are several of them (no tab was created),
#                                 with a target worktree: the workspace could not be opened (no tab was created), or after a failed tab creation the workspace is closed
#                                 only if this run opened it; the message says which
#   The check and the tab creation run under issue-start agent-launch <agent-name> (one lock per agent name, #257),
#   so herdr-orch and issue-create launching the same issue at once start it only once.
#   The script never answers these screens itself; see SKILL.md step 1.
#   If the prompt text is left in the input box (Enter was dropped), it sends enter once and checks again.
#   A slash prompt over 700 chars keeps "/<command> [#N ...] <file> ..." and moves the rest to a new 0600 file
#   .issue/herdr/prompts/prompt-<random> (exclusive creation; files at least 8 days old are removed on the next long launch):
#   Claude Code folds input over 800 chars into [Pasted text #N] and runs it as plain text, not as the command (#530).
#   START_TIMEOUT_MS: how long to wait for working after the prompt (default 15000).
set -euo pipefail
usage() { [ $# -eq 0 ] || printf '✗ %s\n\n' "$1" >&2; printf '%s\n' "사용법: [ORCH=codex] [LAUNCH=\"<cmd>\"] [WORKTREE=<path>] start-tab.sh <agent-name> <tab-label> <prompt>" "  작업 하나에 herdr tab 을 열고 cc(또는 cx)를 띄워 첫 프롬프트를 보낸다." >&2; exit 2; }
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
SESSION="$(dirname "$0")/session-launch.mjs"
ROLE=start CONFIGURED=
case $NAME in merge-*) ROLE=merge;; esac
[ -n "${LAUNCH:-}" ] || CONFIGURED=$(node "$SESSION" launch "$ROLE") || exit 1
PROMPT=$(node "$SESSION" prompt "${LAUNCH:-$CONFIGURED}" "$PROMPT") || exit 1
SEND=$PROMPT
if [ "${PROMPT:0:1}" = / ] && [ ${#PROMPT} -gt 700 ]; then
  SEND=$(python3 -I "$(dirname "$0")/long-prompt.py" "$PROMPT" "$NAME")
fi
# the target worktree when WORKTREE= is not given (#636)
if [ -z "${WORKTREE:-}" ] && G=$(git rev-parse --path-format=absolute --git-dir --git-common-dir --show-toplevel 2>/dev/null); then
  { IFS= read -r GIT_OWN; IFS= read -r GIT_COMMON; IFS= read -r TOP; } <<<"$G"
  if [ "$GIT_OWN" != "$GIT_COMMON" ]; then
    WORKTREE=$TOP
  elif [[ $NAME =~ ^issue-([0-9]+)$ ]]; then
    N=$((10#${BASH_REMATCH[1]}))
    WORKTREE=$(node "$OBSERVE" worktrees --json | j '"\n".join(w["path"] for w in d["worktrees"] if w["issueId"]=='"$N"' and not w["main"] and not w["prunable"])') ||
      fail "이슈 #$N 의 워크트리를 조회하지 못해 tab 을 만들지 않았다"
    case $WORKTREE in *$'\n'*) fail "이슈 #$N 의 워크트리가 여러 개라 tab 을 만들지 않았다. WORKTREE=<경로> 로 정한다: ${WORKTREE//$'\n'/, }";; esac
  fi
fi
WS=$HERDR_WORKSPACE_ID CWD=$PWD OPENED=
if [ -n "${WORKTREE:-}" ]; then
  # herdr refuses a linked worktree as --cwd (linked_worktree_source): from one, pass the main checkout, the first list entry.
  # Elsewhere keep $PWD; in a submodule or --separate-git-dir checkout that first entry is the git directory.
  SRC=$PWD
  G=$(git rev-parse --path-format=absolute --git-dir --git-common-dir 2>/dev/null) || G=
  if [ "${G%$'\n'*}" != "${G#*$'\n'}" ]; then SRC=$(git worktree list --porcelain | sed -n '1s/^worktree //p'); fi
  W=$(herdr worktree open --cwd "$SRC" --path "$WORKTREE" --no-focus) || fail "워크트리 workspace 를 열지 못해 tab 을 만들지 않았다: $WORKTREE"
  WS=$(echo "$W" | j 'd["result"]["workspace"]["workspace_id"]') || fail "herdr worktree open 응답에서 workspace 를 읽지 못해 tab 을 만들지 않았다: $WORKTREE"
  CWD=$WORKTREE
  if [ "$(echo "$W" | j 'd["result"].get("already_open")' || true)" = False ]; then OPENED=1; fi
fi
# after a failed tab creation, close the workspace only if this run opened it; one that was already open stays
undo_ws() {
  [ -n "${WORKTREE:-}" ] || return 0
  if [ -z "$OPENED" ]; then printf ' (워크트리 workspace %s 은 이번 실행 전부터 열려 있어 남겨 두었다. 필요하면 직접 닫는다: herdr workspace close %s)' "$WS" "$WS"
  elif herdr workspace close "$WS" >/dev/null 2>&1; then printf ' (새로 연 workspace 를 닫았다)'
  else printf ' (새로 연 workspace %s 을 닫지 못했다)' "$WS"; fi
}
# sets T, P and SHELL_PID when the workspace's only tab is one idle shell in the worktree. A shell that just opened still runs
# its rc files, so only the busy check is retried; anything else, or a failed lookup, means a new tab.
reuse_tab() {
  local found state
  state="$(dirname "$0")/pane-state.py"
  for _ in 1 2 3 4 5 6; do
    found=$(herdr pane list --workspace "$WS" 2>/dev/null | python3 -I "$state" only "$WORKTREE") || return 1
    read -r T P <<<"$found"
    SHELL_PID=$(herdr pane process-info --pane "$P" 2>/dev/null | python3 -I "$state" idle) && return 0
    herdr pane wait-output "$P" --regex 'zzz_never' --timeout 500 >/dev/null 2>&1 || true
  done
  return 1
}
# A shell younger than 30s may still be in rc builtins, where ctrl+c would abort the rc file; nothing was typed into it yet.
settled() {
  local age
  age=$(ps -o etime= -p "$SHELL_PID" 2>/dev/null | tr -d ' ') || return 1
  case $age in ''|00:[0-2]?) return 1;; esac
}
REUSED=
if [ -n "${WORKTREE:-}" ] && reuse_tab; then
  REUSED=1
  herdr tab rename "$T" "$LABEL" >/dev/null || fail "herdr tab 이름을 바꾸지 못했다: $LABEL"
  # ctrl+c drops half-typed and continued lines so the launch command cannot join them
  if settled; then herdr pane send-keys "$P" ctrl+c >/dev/null || fail "herdr pane 의 입력 줄을 비우지 못했다: $LABEL"; fi
else
  R=$(herdr tab create --workspace "$WS" --cwd "$CWD" --label "$LABEL" --no-focus) || fail "herdr tab 을 만들지 못했다$(undo_ws): $LABEL"
  T=$(echo "$R" | j 'd["result"]["tab"]["tab_id"]') || fail "herdr tab create 응답에서 tab 을 읽지 못했다$(undo_ws): $LABEL"
  P=$(echo "$R" | j 'd["result"]["root_pane"]["pane_id"]') || { if herdr tab close "$T" >/dev/null 2>&1; then c="만든 tab 을 닫았다"; else c="만든 tab $T 을 닫지 못했다"; fi; fail "herdr tab create 응답에서 pane 을 읽지 못했다 ($c)$(undo_ws): $LABEL"; }
fi
herdr pane rename "$P" "$LABEL" >/dev/null
if [ "${ORCH:-}" = codex ]; then DEF="cx --mode=dev --model gpt-6.1-terra -c model_reasoning_effort=high"; else DEF="cc --mode=dev --model=opus"; fi
RUN=${LAUNCH:-${CONFIGURED:-$DEF}}
# clear old output of a reused tab, which the startup check below would read as a trust, hooks or update screen
[ -z "$REUSED" ] || RUN="printf '\\033[H\\033[2J'; $RUN"
herdr pane run "$P" "$RUN" >/dev/null
for _ in $(seq 1 30); do
  s=$(herdr pane get "$P" 2>/dev/null | j 'str(d["result"]["pane"].get("agent"))+" "+d["result"]["pane"]["agent_status"]') || s=""
  case "$s" in None*) ;; *" idle"|*" done"|*" blocked") break;; esac
  herdr pane wait-output "$P" --regex 'zzz_never' --timeout 2000 >/dev/null 2>&1 || true
done
herdr agent rename "$P" "$NAME" >/dev/null
gate() {
  local agent=
  if [ "$1" = editor ]; then
    agent=$(herdr pane get "$P" | j 'd["result"]["pane"]["agent"] if d["result"]["pane"]["scroll"]["offset_from_bottom"] == 0 else ""') || agent=
  fi
  screen_state=$(herdr pane read "$P" --source visible --lines 60 --format ansi 2>/dev/null |
    python3 -I "$(dirname "$0")/prompt-input.py" "$SEND" "$agent") || screen_state=SCREEN_UNREADABLE
  case $screen_state in
    TRUST_PROMPT|HOOKS_REVIEW|UPDATE_PROMPT) echo "$NAME $T $P $screen_state"; exit 2;;
    SCREEN_UNREADABLE) [ "$1" = diagnostic ] || { echo "$NAME $T $P $screen_state"; exit 3; };;
  esac
}
# pane send-text and send-keys type into any screen, so right before each input allow only idle or done,
# the states the startup wait above treats as ready for a prompt; "ready resend" reports a late working as started
ready() {
  local st; st=$(herdr agent get "$NAME" 2>/dev/null | j 'd["result"]["agent"]["agent_status"]') || st=
  case "$st" in
    idle|done) ;;
    working) [ "${1:-}" = resend ] || { echo "$NAME $T $P ALREADY_WORKING"; exit 3; }; echo "$NAME $T $P working"; exit 0;;
    blocked) echo "$NAME $T $P BLOCKED"; exit 2;;
    *) echo "$NAME $T $P STATUS_UNKNOWN"; exit 3;;
  esac
}
send_enter() {
  herdr agent send-keys "$NAME" enter >/dev/null || { gate diagnostic; echo "$NAME $T $P SEND_FAILED"; exit 3; }
}
submit() {
  local e
  if [ "${SEND:0:1}" != / ]; then
    if ! e=$(herdr agent prompt "$NAME" "$SEND" 2>&1 >/dev/null); then
      gate diagnostic
      if [ "$(j 'd["error"]["code"]' <<<"$e" || true)" = agent_blocked ]; then echo "$NAME $T $P BLOCKED"; exit 2; fi
      echo "$NAME $T $P SEND_FAILED"; exit 3
    fi
    return 0
  fi
  ready
  herdr pane send-text "$P" "$SEND" >/dev/null || { echo "$NAME $T $P SEND_FAILED"; exit 3; }
  if ! e=$(herdr pane wait-output "$P" --source visible --lines 60 --regex '\[Pasted (text|Content)' --timeout 1500 2>&1 >/dev/null); then
    grep -qF '"code":"timeout"' <<<"$e" || { echo "$NAME $T $P SEND_FAILED"; exit 3; }
  fi
  gate editor
  case $screen_state in
    match) ;;
    pasted) echo "$NAME $T $P PASTED"; exit 3;;
    *) echo "$NAME $T $P SEND_FAILED"; exit 3;;
  esac
  ready
  send_enter
}
wait_working() { herdr agent wait "$NAME" --until working --timeout "$TO" >/dev/null 2>&1; }
gate initial
submit
if wait_working; then echo "$NAME $T $P working"; exit 0; fi
# Enter dropped during startup: the prompt sits in the input box and the agent is not working
gate editor
if [ "$screen_state" = match ]; then
  ready resend
  send_enter
  if wait_working; then echo "$NAME $T $P working"; exit 0; fi
  gate diagnostic
fi
st=$(herdr agent get "$NAME" 2>/dev/null | j 'd["result"]["agent"]["agent_status"] or "unknown"') || st=unknown
if [ "$st" = working ]; then echo "$NAME $T $P working"; exit 0; fi
echo "$NAME $T $P NOT_STARTED:$st"; exit 3
