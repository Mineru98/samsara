#!/usr/bin/env bash
# Y01 전수: HOME 상태 7개 × gh-env 명령 7개 × node·python. 가짜 gh 만 PATH 앞에 둔다.
# 사용: bash py-sweep.sh <저장소 경로>
set -u
R=${1:?저장소 경로}
W=$(mktemp -d); trap 'chmod -R u+rwx "${W:?}" 2>/dev/null; rm -rf "${W:?}"' EXIT
mkdir -p "$W/bin"
cat > "$W/bin/gh" <<'GH'
#!/bin/sh
case "$1 $2" in
  "--version "*) echo "gh version 2.0.0-fake" ;;
  "auth status") echo "Logged in to github.com account fake-user" ;;
  "extension list") echo "gh attach sudosubin/gh-attach v0.0.0" ;;
  *) echo "fake gh: $*" >&2; exit 1 ;;
esac
GH
chmod +x "$W/bin/gh"
export PATH="$W/bin:$PATH"
[ "$(command -v gh)" = "$W/bin/gh" ] || { echo "가짜 gh 가 잡히지 않았다" >&2; exit 97; }

legacy() { mkdir -p "$H/.issue-plugin"; echo '{"terminals":["bash"],"worktree":{"layout":"sibling"}}' > "$H/.issue-plugin/settings.json"; }
prepare() {
  H="$W/home"; chmod -R u+rwx "${H:?}" 2>/dev/null; rm -rf "${H:?}"; mkdir -p "$H"
  case $1 in
    issue-file)        : > "$H/.issue" ;;
    issue-500-locks)   mkdir -p "$H/.issue/locks"; chmod 500 "$H/.issue" ;;
    issue-500-nolocks) mkdir -p "$H/.issue"; chmod 500 "$H/.issue" ;;
    locks-500)         mkdir -p "$H/.issue/locks"; chmod 500 "$H/.issue/locks" ;;
    issue-loop)        ln -s "$H/.issue-b" "$H/.issue"; ln -s "$H/.issue" "$H/.issue-b" ;;
    settings-loop)     mkdir -p "$H/.issue"; ln -s "$H/.issue/b.json" "$H/.issue/settings.json"; ln -s "$H/.issue/settings.json" "$H/.issue/b.json" ;;
    legacy-issue-500)  legacy; mkdir -p "$H/.issue"; chmod 500 "$H/.issue" ;;
    issue-000)         mkdir -p "$H/.issue"; chmod 000 "$H/.issue" ;;
    settings-000)      mkdir -p "$H/.issue"; echo '{}' > "$H/.issue/settings.json"; chmod 000 "$H/.issue/settings.json" ;;
    settings-dir)      mkdir -p "$H/.issue/settings.json" ;;
    locks-file)        mkdir -p "$H/.issue"; : > "$H/.issue/locks" ;;
    locks-loop)        mkdir -p "$H/.issue"; ln -s "$H/.issue/l2" "$H/.issue/locks"; ln -s "$H/.issue/locks" "$H/.issue/l2" ;;
    legacy-issue-file) legacy; : > "$H/.issue" ;;
    legacy-home-500)   legacy; chmod 500 "$H" ;;
    legacy-000)        legacy; chmod 000 "$H/.issue-plugin/settings.json" ;;
    lockfile-000)      mkdir -p "$H/.issue/locks"; echo '{}' > "$H/.issue/locks/global-user-settings.lock"; chmod 000 "$H/.issue/locks/global-user-settings.lock" ;;
    lockfile-dir)      mkdir -p "$H/.issue/locks/global-user-settings.lock" ;;
    legacy-issue-dangling) legacy; ln -s "$H/nowhere" "$H/.issue" ;;
    legacy-issue-loop) legacy; ln -s "$H/.issue-b" "$H/.issue"; ln -s "$H/.issue" "$H/.issue-b" ;;
    issue-600)         mkdir -p "$H/.issue"; echo '{}' > "$H/.issue/settings.json"; chmod 600 "$H/.issue" ;;
    legacy-plugin-600) legacy; chmod 600 "$H/.issue-plugin" ;;
    issue-link-600)    mkdir -p "$H/real/p/d"; echo '{}' > "$H/real/p/d/settings.json"; ln -s "$H/real/p/d" "$H/.issue"; chmod 600 "$H/real/p" ;;
    settings-link-600) mkdir -p "$H/.issue" "$H/real/p"; echo '{}' > "$H/real/p/s.json"; ln -s "$H/real/p/s.json" "$H/.issue/settings.json"; chmod 600 "$H/real/p" ;;
    lockfile-symlink)  mkdir -p "$H/.issue/locks"; echo '{}' > "$H/elsewhere"; ln -s "$H/elsewhere" "$H/.issue/locks/global-user-settings.lock" ;;
  esac
}

STATES="${STATES:-issue-file issue-500-locks issue-500-nolocks locks-500 issue-loop settings-loop legacy-issue-500 issue-000 settings-000 settings-dir locks-file locks-loop legacy-issue-file legacy-home-500 legacy-000 lockfile-000 lockfile-symlink lockfile-dir legacy-issue-dangling legacy-issue-loop issue-600 legacy-plugin-600 issue-link-600 settings-link-600}"
CMDS=("detect" "status" "login" "config set terminals bash" "config get terminals" "plan" "install")
printf 'impl\tstate\tcmd\texit\tTraceback\tPermissionError|OSError\tstderr첫줄\n'
for st in $STATES; do
  for c in "${CMDS[@]}"; do
    for impl in py node; do
      prepare "$st"
      if [ $impl = py ]; then set -- python3 "$R/skills/gh-setup/scripts/gh_env.py"; else set -- node "$R/skills/gh-setup/scripts/gh-env.mjs"; fi
      # shellcheck disable=SC2086
      HOME="$H" timeout 40 "$@" $c >"$W/out" 2>"$W/err" </dev/null; rc=$?
      tb=$(cat "$W/out" "$W/err" | grep -c '^Traceback')
      pe=$(cat "$W/out" "$W/err" | grep -cE 'PermissionError|OSError|^    at ')
      first=$(head -1 "$W/err")
      printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$impl" "$st" "$c" "$rc" "$tb" "$pe" "$first"
    done
  done
  # 같은 공통 모듈(copySettingsIfAbsent)을 쓰는 issue-* 쓰기 명령
  prepare "$st"; git init -q "$W/repo" 2>/dev/null
  (cd "$W/repo" && HOME="$H" timeout 40 node "$R/skills/issue-start/scripts/issue-start.mjs" base --default main >"$W/out" 2>"$W/err" </dev/null); rc=$?
  tb=$(cat "$W/out" "$W/err" | grep -c '^Traceback'); pe=$(cat "$W/out" "$W/err" | grep -cE 'PermissionError|OSError|^    at ')
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' node-issue-start "$st" "base --default main" "$rc" "$tb" "$pe" "$(head -1 "$W/err")"
done
