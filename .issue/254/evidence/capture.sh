#!/bin/sh
# 사용법: sh .issue/254/evidence/capture.sh <before|after>
# HOME·PATH 를 임시 폴더로 격리해 hook 을 시나리오별로 돌리고 결과를 <before|after>/scenarios.txt 에 남긴다.
set -u
phase=${1:?before|after}
root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
hook="$root/hooks/check-cli.sh"
out="$root/.issue/254/evidence/$phase/scenarios.txt"
mkdir -p "$(dirname "$out")"
: >"$out"

LINUX='{"platform":{"os":"linux","family":"debian","arch":"x64"},"packageManagers":["apt-get"]}'

tool() { printf '#!/bin/sh\necho "%s"\n' "$3" >"$1/$2"; chmod 755 "$1/$2"; }

setup() {
  work=$(mktemp -d)
  home="$work/home" bin="$work/bin"
  mkdir -p "$home/.issue" "$bin"
  tool "$bin" git 'git version 2.43.0'
  tool "$bin" gh 'gh version 2.102.0 (2026-10-01)'
  tool "$bin" herdr 'herdr 0.9.3'
  tool "$bin" ocr 'open-code-review v1.14.4'
  ln -s "$(command -v node)" "$bin/node"
  ln -s "$(command -v dirname)" "$bin/dirname"
  ln -s "$(command -v uname)" "$bin/uname"
  ext="$home/.local/share/gh/extensions/gh-attach"
  mkdir -p "$ext" && printf 'tag: v0.4.3\n' >"$ext/manifest.yml"
  printf '%s\n' "${1:-$LINUX}" >"$home/.issue/settings.json"
}

run() {
  title=$1; shift
  {
    echo "=== $title"
    env -i HOME="$home" PATH="$bin" "$@" /bin/sh "$hook" >"$work/stdout" 2>"$work/stderr"
    echo "exit: $?"
    echo "--- stdout"; cat "$work/stdout"
    echo "--- stderr"; cat "$work/stderr"
    echo "--- settings.cli"
    node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).cli;console.log(c?Object.values(c).map(r=>`${r.name} ${r.status} ${r.version} ${r.path?"path":"-"}`).join("\n"):"(없음)")}catch(e){console.log("읽기 실패: "+e.message)}' "$home/.issue/settings.json"
    echo "--- .issue 폴더"; ls -A "$home/.issue"
    echo
  } >>"$out"
}

setup; rm -f "$bin/gh"; chmod 555 "$home/.issue"
run '1. 설정 폴더 읽기 전용 + gh 미설치'
chmod 755 "$home/.issue"; rm -rf "$work"

setup '{"platform":{"os":"windows","family":"windows","arch":"x64"},"packageManagers":["winget"],"git":{"provider":"worktrunk"}}'
tool "$bin" git-wt 'wt 0.9.0'
run '2. windows + provider worktrunk + git-wt 만 설치'
rm -rf "$work"

setup; printf '#!/bin/sh\nexit 1\n' >"$bin/herdr"
run '3. herdr 가 있지만 --version 이 실패'
rm -rf "$work"

setup; mv "$home/.local/share" "$work/xdg"
run '4. XDG_DATA_HOME 으로 gh 데이터 폴더 재지정' XDG_DATA_HOME="$work/xdg"
rm -rf "$work"

setup; rm -f "$bin/gh"
run '5. Claude Code·Codex hook 실행(CLAUDE_PLUGIN_ROOT) + gh 미설치' CLAUDE_PLUGIN_ROOT="$root"
rm -rf "$work"

setup; rm -f "$bin/node"
run '6. hook 실행 + node 없음' CLAUDE_PLUGIN_ROOT="$root"
rm -rf "$work"

echo "$out"
