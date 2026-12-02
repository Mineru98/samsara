# cycle 5 QA 스크립트를 이 저장소 체크아웃에 다시 돌리기 위한 공통 하네스. 사용: R=<저장소> EV=<출력 폴더> bash <스크립트>
R=${R:?저장소 경로}; EV=${EV:?출력 폴더}; mkdir -p "$EV"
SP=$(mktemp -d); H=$SP; SAMSARA=$R; REPO=$R
trap 'chmod -R u+rwx "${SP:?}" 2>/dev/null; rm -rf "${SP:?}"' EXIT
export HOME=$SP/home TMPDIR=$SP/tmp GIT_CONFIG_GLOBAL=$SP/gitconfig GIT_CONFIG_NOSYSTEM=1
case "$HOME" in /home/mineru|/home/mineru/|"") echo 'HOME 미격리'; exit 99;; esac
mkdir -p "$HOME" "$TMPDIR" "$SP/bin" "$SP/work"
printf '[user]\n\tname = qa\n\temail = qa@example.invalid\n[init]\n\tdefaultBranch = main\n' > "$GIT_CONFIG_GLOBAL"
printf '#!/bin/sh\necho "FAKE-GH $*" >> "%s/gh.log"\nexit 1\n' "$SP" > "$SP/bin/gh"
printf '#!/bin/sh\necho "가짜 herdr 호출: $*" >&2\nexit 97\n' > "$SP/bin/herdr"
chmod +x "$SP/bin/gh" "$SP/bin/herdr"; export PATH=$SP/bin:$PATH
[ "$(command -v herdr)" = "$SP/bin/herdr" ] || { echo '가짜 herdr 가 PATH 맨 앞이 아니다'; exit 97; }
[ "$(command -v gh)" = "$SP/bin/gh" ] || { echo '가짜 gh 가 PATH 맨 앞이 아니다'; exit 97; }
git init -q "$SP/seed" && (cd "$SP/seed" && echo hi > README.md && git add . && git commit -qm init) && git clone -q --bare "$SP/seed" "$SP/bare.git"
git clone -q --no-local -b main "$SP/bare.git" "$SP/t61"
echo "R=$R HEAD=$(git -C "$R" rev-parse --short HEAD)"
