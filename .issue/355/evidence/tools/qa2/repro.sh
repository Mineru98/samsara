#!/bin/bash
# repro.sh <label> <code-root> : runs QA s20 badstatus + s09 EACCES against <code-root> in an isolated HOME
set -u
L=$(cd "$(dirname "$0")" && pwd); LABEL=$1; CODE=$2
S=$(mktemp -d "$HOME/.cache/qa355-$LABEL.XXXXXX")
export HOME=$S/home; mkdir -p "$HOME"
ln -s "$CODE" "$S/repo"; mkdir -p "$S/schedbin"; cp "$L/fake-gh-sched" "$S/schedbin/gh"
OUT=$L/$LABEL; mkdir -p "$OUT"
bash "$L/s20-scheduler.sh" "$S" > "$OUT/s20.out" 2>&1
bash "$L/s09-journal.sh" "$S" > "$OUT/s09.out" 2>&1
echo "S=$S"
