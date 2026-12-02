# HOME guard: never run against the real home
TARGET_SHA=$(git -C /tmp/claude-1000/-home-mineru-Documents-Github-samsara/b6e2ab1c-3aa7-4844-8a90-38142e1072d5/scratchpad/qa7/repo rev-parse HEAD)
export HOME=$(mktemp -d "${TMPDIR:-/tmp}/qa-home-XXXXXX")
guard_home() { case "$HOME" in /home/mineru|/home/mineru/|"") echo 'HOME 미격리'; exit 99;; esac; }
guard_home
# fake herdr guard: real herdr must never be reachable
FAKEBIN=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/b6e2ab1c-3aa7-4844-8a90-38142e1072d5/scratchpad/qa7/fakebin
mkdir -p $FAKEBIN; printf '#!/bin/sh\necho "FAKE-HERDR $*" >> "${QA_HERDR_LOG:-/dev/null}"\nexit 1\n' > $FAKEBIN/herdr; chmod +x $FAKEBIN/herdr
export PATH=$FAKEBIN:$PATH
case "$(command -v herdr)" in "$FAKEBIN/herdr") ;; *) echo '실제 herdr 접근 가능'; exit 97;; esac
unset HERDR_ENV HERDR_PANE_ID HERDR_WORKSPACE_ID HERDR_SOCKET_PATH
# usage: source env.sh <name>  -> creates isolated sandbox under $SBX/<name>
SBX=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/b6e2ab1c-3aa7-4844-8a90-38142e1072d5/scratchpad/qa7/sbx
REPO=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/b6e2ab1c-3aa7-4844-8a90-38142e1072d5/scratchpad/qa7/repo
WT_BIN=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/9a2202cb-0ee6-43c3-b854-82c2e4e1edbf/scratchpad/wt-bin/v0.83.0/worktrunk-aarch64-unknown-linux-musl/wt
mkenv() {
  N=$1; D=$SBX/$N; rm -rf "${D:?}"; mkdir -p "$D/home" "$D/bin"
  export HOME=$D/home XDG_CONFIG_HOME=$D/home/.config
  export GIT_CONFIG_GLOBAL=$D/home/.gitconfig GIT_CONFIG_NOSYSTEM=1
  git config --global user.name qa; git config --global user.email qa@example.invalid; git config --global init.defaultBranch main
  git init -q --bare "$D/remote.git"
  git clone -q "$D/remote.git" "$D/work" 2>/dev/null
  ( cd "$D/work" && echo hi > README.md && git add . && git commit -qm init && git push -q origin HEAD:main && git remote set-head origin main >/dev/null 2>&1 || true )
  cat > "$D/bin/gh" <<'GH'
#!/bin/sh
echo "FAKE-GH $*" >> "$QA_GH_LOG"
exit 1
GH
  chmod +x "$D/bin/gh"; export QA_GH_LOG=$D/gh.log
  export PATH=$D/bin:$PATH
  export SD=$D WORK=$D/work; guard_home
  [ "$(git -C $REPO rev-parse HEAD)" = "$TARGET_SHA" ] || { echo "SHA 불일치"; exit 98; }
}
issue() { guard_home; node $REPO/skills/issue-start/scripts/issue-start.mjs "$@"; }
snap() { # snap <dir...> : file list + sha, refs, home
  ( for d in "$@"; do [ -d "$d" ] && (cd "$d" && find . -path ./.git -prune -o -path '*/.git/*' -prune -o -type f -print0 2>/dev/null | sort -z | xargs -0 -r sha256sum; find . -path ./.git -prune -o -type d -print | sort); done; git -C "$WORK" for-each-ref; git -C "$WORK" worktree list; ls -la --time-style=+ "$HOME" ) 2>&1
}
usefakegh() { cp $E/scripts/fake-gh.mjs $SD/bin/gh; chmod +x $SD/bin/gh; }
merge() { guard_home; node $REPO/skills/issue-merge/scripts/issue-merge.mjs "$@"; }
E=/home/mineru/Documents/Github/samsara-issue-355-qa7/.issue/355/evidence/tools/qa7/func-git
