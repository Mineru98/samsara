#!/usr/bin/env bash
# Run start-tab.sh against the real herdr server with a throwaway repo. Closes only the workspaces it created.
# usage: e2e.sh <start-tab.sh>
set -uo pipefail
ST=$1
ROOT=$(mktemp -d "$(dirname "$0")/t636.XXXXXX")
REPO=$ROOT/repo
N=990636
WT=$ROOT/repo-issue-$N

before=$(herdr workspace list | python3 -c 'import sys,json;print(" ".join(w["workspace_id"] for w in json.load(sys.stdin)["result"]["workspaces"]))')
echo "workspaces before: $before"

git init -q -b main "$REPO"
git -C "$REPO" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
git -C "$REPO" worktree add -q -b "fix/$N-x" "$WT"

ORCH_WS=$(herdr workspace create --cwd "$REPO" --label t636-orch --no-focus | python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["workspace"]["workspace_id"])')
echo "orchestrator workspace (mine): $ORCH_WS"

# workspaces that did not exist before and point into this run's temp root (or the one created above)
mine() {
  herdr workspace list | python3 -c 'import sys,json
root,orch,before=sys.argv[1],sys.argv[2],sys.argv[3].split()
for w in json.load(sys.stdin)["result"]["workspaces"]:
    i=w["workspace_id"]
    if i not in before and (i==orch or w.get("worktree",{}).get("checkout_path","").startswith(root+"/")): print(i)' "$ROOT" "$ORCH_WS" "$before"
}
show() {
  for id in $(mine); do
    herdr pane list --workspace "$id" | python3 -c 'import sys,json
root,orch,i=sys.argv[1:]
for p in json.load(sys.stdin)["result"]["panes"]:
    print("  %s%s tab=%s agent=%s cwd=%s" % (i, " (orch)" if i==orch else " (worktree)", p["tab_id"], p.get("agent_name") or p.get("agent") or "-", p.get("foreground_cwd","").replace(root,"<tmp>")))' "$ROOT" "$ORCH_WS" "$id"
  done
  herdr agent get "issue-$N" 2>/dev/null | python3 -c 'import sys,json
a=json.load(sys.stdin)["result"]["agent"];print("  agent %s workspace=%s cwd=%s" % (a.get("name"), a.get("workspace_id"), a.get("foreground_cwd","").replace(sys.argv[1],"<tmp>")))' "$ROOT" 2>/dev/null || echo "  agent issue-$N: none"
}
reset_wt() { for id in $(mine); do [ "$id" = "$ORCH_WS" ] || herdr workspace close "$id" >/dev/null; done; for t in $(herdr tab list --workspace "$ORCH_WS" | python3 -c 'import sys,json
for t in json.load(sys.stdin)["result"]["tabs"][1:]: print(t["tab_id"])'); do herdr tab close "$t" >/dev/null; done; sleep 3; }
scenario() { # <title> <cwd> [env assignments...]
  echo; echo "== $1"
  local dir=$2; shift 2
  ( cd "$dir" && env HERDR_WORKSPACE_ID="$ORCH_WS" LAUNCH="cc --model=haiku" START_TIMEOUT_MS=8000 "$@" bash "$ST" "issue-$N" "#$N e2e" "hi" ) > "$ROOT/out" 2>&1
  local rc=$?
  sed "s#$ROOT#<tmp>#g; s#^#  stdout/stderr: #" "$ROOT/out"
  echo "  exit=$rc"
  show
}

scenario "S1 cwd=linked worktree, WORKTREE unset" "$WT"
reset_wt
scenario "S2 cwd=main checkout, WORKTREE unset, issue worktree exists" "$REPO"
reset_wt
scenario "S3 worktree workspace cannot be opened (WORKTREE=missing dir)" "$REPO" WORKTREE="$ROOT/no-such-dir"
reset_wt

echo
for id in $(mine); do herdr workspace close "$id" >/dev/null && echo "closed $id"; done
git -C "$REPO" worktree remove --force "$WT"
echo "workspaces left from this run: [$(mine | tr '\n' ' ')]"
rm -rf "$ROOT"
echo "workspaces after: $(herdr workspace list | python3 -c 'import sys,json;print(" ".join(w["workspace_id"] for w in json.load(sys.stdin)["result"]["workspaces"]))')"
