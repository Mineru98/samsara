#!/usr/bin/env python3
"""Judge a herdr reply read from stdin; exit 0 only when the answer is a clear yes.

only <dir>  pane list: the workspace has a single pane, with no agent, in <dir>, a linked worktree. Prints "<tab_id> <pane_id>".
free        pane get: no agent is on the pane.
idle        pane process-info: the shell itself is the only foreground process. Prints the shell pid.
"""
import json
import os
import sys

SHELLS = {"bash", "zsh", "sh", "dash", "fish", "ksh"}


def only(result, path):
    # a main checkout has a .git directory; end-tab.sh would close its workspace with the reused tab
    if os.path.isdir(os.path.join(path, ".git")):
        return False
    [pane] = result["panes"]
    if pane.get("agent") or os.path.realpath(pane["foreground_cwd"]) != os.path.realpath(path):
        return False
    print(pane["tab_id"], pane["pane_id"])
    return True


def free(result):
    return not result["pane"].get("agent")


def idle(result):
    info = result["process_info"]
    [process] = info["foreground_processes"]
    if process["pid"] != info["shell_pid"] or process["name"] not in SHELLS:
        return False
    print(info["shell_pid"])
    return True


if __name__ == "__main__":
    try:
        ok = {"only": only, "free": free, "idle": idle}[sys.argv[1]](json.load(sys.stdin)["result"], *sys.argv[2:])
    except Exception:
        ok = False
    sys.exit(0 if ok else 1)
