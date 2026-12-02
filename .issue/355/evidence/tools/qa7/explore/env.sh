#!/bin/bash
# cycle 6 qa-explore env.sh 를 이 워크트리용으로 옮긴 사본. 대상 SHA 는 실행 시점의 워크트리 HEAD.
export H=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/b6e2ab1c-3aa7-4844-8a90-38142e1072d5/scratchpad/qa7/explore-h
export HOME=$H/home TMPDIR=$H/tmp
case "$HOME" in /home/mineru|/home/mineru/|"") echo 'HOME 미격리'; exit 99;; esac
export XDG_CONFIG_HOME=$HOME/.config XDG_CACHE_HOME=$HOME/.cache XDG_DATA_HOME=$HOME/.local/share
mkdir -p "$H/bin" "$HOME" "$TMPDIR" "$H/work"
export PATH=$H/bin:$PATH
export SAMSARA=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/b6e2ab1c-3aa7-4844-8a90-38142e1072d5/scratchpad/qa7/repo
export TARGET_SHA=$(git -C "$SAMSARA" rev-parse HEAD)
export GIT_CONFIG_GLOBAL=$HOME/.gitconfig GIT_CONFIG_NOSYSTEM=1
export PYTHONDONTWRITEBYTECODE=1
[ -s "$GIT_CONFIG_GLOBAL" ] || printf '[user]\n\tname = qa\n\temail = qa@example.invalid\n[init]\n\tdefaultBranch = main\n' > "$GIT_CONFIG_GLOBAL"
printf '#!/bin/sh\nexit 1\n' > "$H/bin/herdr"; chmod +x "$H/bin/herdr"
[ "$(command -v herdr)" = "$H/bin/herdr" ] || { echo '가짜 herdr 가 PATH 맨 앞이 아니다'; exit 97; }
