#!/bin/sh
# usage: repro-qa5.sh <worktree>
WT="${1:?worktree}"
CLI="$WT/skills/issue-start/scripts/issue-start.mjs"
BASE="$(mktemp -d "${TMPDIR:-/tmp}/qa5-repro.XXXXXX")"
trap 'chmod -R u+rwx "${BASE:?}" 2>/dev/null; rm -rf "${BASE:?}"' EXIT
export HOME="$BASE/home" GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME"
newrepo() { git init -q "$BASE/$1" && git -C "$BASE/$1" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init; echo "$BASE/$1"; }

echo "## 1. ~/.issue/locks 0600 (목록은 읽히고 검색 x 없음) + 정상 lock 파일 → issue-start locks"
R=$(newrepo r1)
mkdir -p "$HOME/.issue/locks" && echo '{}' > "$HOME/.issue/locks/global-user-settings.lock" && chmod 600 "$HOME/.issue/locks"
(cd "$R" && node "$CLI" locks; echo "exit=$?") 2>&1 | sed "s#$BASE#<tmp>#g"
(cd "$R" && node "$CLI" doctor --offline; echo "exit=$?") 2>&1 | grep -E 'lock|exit=' | sed "s#$BASE#<tmp>#g"
chmod 700 "$HOME/.issue/locks"; rm -rf "${HOME:?}/.issue"

for case in git0555 samsara-file; do
  echo "## 2. journal/ 없음 + $case → doctor --offline 와 실제 기록(beginOperation)"
  R=$(newrepo "$case")
  if [ "$case" = git0555 ]; then chmod 555 "$R/.git"; else : > "$R/.git/samsara"; chmod 755 "$R/.git/samsara"; fi
  (cd "$R" && node "$CLI" doctor --offline; echo "exit=$?") 2>&1 | grep -Ei 'journal|exit=' | sed "s#$BASE#<tmp>#g"
  (cd "$R" && node --input-type=module -e "
    import { beginOperation } from '$WT/tools/shared/issue-journal.mjs';
    try { beginOperation({ cwd: process.cwd(), operationType: 'probe', idempotencyKey: 'k' }); console.log('beginOperation ok'); }
    catch (e) { console.log('beginOperation ' + (e.code ?? e.name) + ': ' + e.message.split('\n')[0]); }
  ") 2>&1 | sed "s#$BASE#<tmp>#g"
  chmod 755 "$R/.git"
done
