#!/bin/bash
# 사용: bash cli-compare.sh <저장소 경로>. gh-env.mjs(node)·gh_env.py(python) 의 설정·lock 한 줄 오류를 같은 상태에서 대조한다.
case "$(pwd -P)/" in /home/mineru/Documents/Github/samsara/*) echo "메인 체크아웃 안에서 실행하지 않는다: $(pwd -P)"; exit 99 ;; esac
REPO=$(cd "${1:?저장소 경로}" && pwd -P) || exit 98
case "$REPO/" in /home/mineru/Documents/Github/samsara/*) echo "메인 체크아웃을 대상으로 하지 않는다: $REPO"; exit 99 ;; esac
H=$(mktemp -d "${TMPDIR:-/tmp}/m05-cli.XXXXXX") || exit 97
cd "$H" || exit 97
D=$REPO/skills/gh-setup/scripts
CATALOG=$(dirname "$(readlink -f "$0")")/catalog.mjs
ACTION='(실행한다|지운다|업데이트한다|바꾼다|고친다|보고한다)\.?$'
TOKEN="gh$(printf p)_$(printf 'a%.0s' $(seq 24))"
echo "REPO=$REPO HEAD=$(git -C "$REPO" rev-parse --short HEAD)"

fresh() { export HOME="$H/home-$1-$2"; mkdir -p "$HOME/.issue/locks"; }
first() { grep -m1 '^✗' "$1" | sed -e "s#$HOME#<HOME>#g" -e "s/pid [0-9]*/pid <PID>/g" -e "s/@ [^)]*)/@ <HOST>)/g"; }

holder_pid=
start_holder() {
  node --input-type=module -e "
    const { withLocks } = await import('$REPO/tools/shared/issue-lock.mjs');
    withLocks([{ scope: 'global-user-settings' }], () => { process.stdout.write('held\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000); });
  " > "$H/holder.out" 2>&1 &
  holder_pid=$!
  for _ in $(seq 50); do grep -q held "$H/holder.out" 2>/dev/null && return; sleep 0.1; done
}
stop_holder() { kill "$holder_pid" 2>/dev/null; wait "$holder_pid" 2>/dev/null; }

setup() {
  local s=$HOME/.issue/settings.json
  case $1 in
    schema-neg) printf '{"schemaVersion":-1}' > "$s" ;;
    schema-str) printf '{"schemaVersion":"1"}' > "$s" ;;
    notjson) printf '{bad' > "$s" ;;
    array) printf '[]' > "$s" ;;
    schema-newer) printf '{"schemaVersion":99}' > "$s" ;;
    secret) printf '{"schemaVersion":1}' > "$s" ;;
    file-perm) printf '{"schemaVersion":1}' > "$s"; chmod 000 "$s" ;;
    dir-noexec) printf '{"schemaVersion":1}' > "$s"; chmod 600 "$HOME/.issue" ;;
    isdir) mkdir -p "$s" ;;
    enotdir) rm -rf "$HOME/.issue"; printf x > "$HOME/.issue" ;;
    loop) ln -s settings.json "$s" ;;
    lock-symlink) printf '{"schemaVersion":1}' > "$s"; ln -s /nonexistent "$HOME/.issue/locks/global-user-settings.lock" ;;
    lock-dir) printf '{"schemaVersion":1}' > "$s"; mkdir "$HOME/.issue/locks/global-user-settings.lock" ;;
    lock-unknown) printf '{"schemaVersion":1}' > "$s"
      printf '{"version":2,"scope":"global-user-settings","id":null,"operation":"x","pid":4242,"thread":0,"host":"other-host","startToken":null,"acquiredAt":"2026-01-01T00:00:00Z","token":"t","brief":true}' > "$HOME/.issue/locks/global-user-settings.lock"
      touch -d '1 hour ago' "$HOME/.issue/locks/global-user-settings.lock" ;;
    lock-timeout) printf '{"schemaVersion":1}' > "$s"; start_holder ;;
  esac
}
restore() { chmod -R u+rwx "$HOME" 2>/dev/null; [ "$1" = lock-timeout ] && stop_holder; }

rows=0; mismatch=0; noaction=0
for scen in schema-neg schema-str notjson array schema-newer secret file-perm dir-noexec isdir enotdir loop lock-symlink lock-dir lock-unknown lock-timeout; do
  value=bash; [ "$scen" = secret ] && value=$TOKEN
  for impl in node py; do
    fresh "$scen" "$impl"; setup "$scen"
    if [ $impl = node ]; then timeout 40 node "$D/gh-env.mjs" config set terminals "$value" >"$H/o" 2>"$H/e" </dev/null
    else timeout 40 python3 "$D/gh_env.py" config set terminals "$value" >"$H/o" 2>"$H/e" </dev/null; fi
    rc=$?; restore "$scen"
    eval "${impl}_rc=$rc"; eval "${impl}_line=\$(first \"$H/e\")"
  done
  rows=$((rows + 1))
  same=Y; [ "$node_line" = "$py_line" ] && [ "$node_rc" = "$py_rc" ] || { same=N; mismatch=$((mismatch + 1)); }
  act=Y; for l in "$node_line" "$py_line"; do printf '%s' "$l" | grep -Eq "$ACTION" || act=N; done
  [ $act = N ] && noaction=$((noaction + 1))
  echo "######## $scen same=$same action=$act"
  echo "  node rc=$node_rc | $node_line"
  echo "  py   rc=$py_rc | $py_line"
done
echo "CLI_ROWS=$rows CLI_MISMATCH=$mismatch CLI_NO_ACTION=$noaction"

echo "######## gh_env.py 의 ✗ CODE: 문자열 전수"
grep -nE '"✗ [A-Z_]+:' "$D/gh_env.py" | while IFS= read -r l; do
  text=$(printf '%s' "$l" | sed -E 's/^([0-9]+):.*"(✗ [^"]*)".*/\1 \2/')
  printf '%s' "$text" | grep -Eq "$ACTION|%s\$" && tag=ok || tag=NONE
  echo "  $tag $text"
done
echo "######## gh-env.sh 의 ✗ CODE: 문자열"
grep -nE '✗ [A-Z_]+:' "$D/gh-env.sh" || echo "  (없음)"

echo "######## tools/shared 생성 지점 전수"
TMPDIR=$H node "$CATALOG" "$REPO"
cd / && rm -rf "${H:?}"
