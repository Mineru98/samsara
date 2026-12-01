#!/bin/sh
# README 의 Grok 절 명령을 빈 HOME 에서 순서대로 실행한다. 실제 ~/.grok 은 건드리지 않는다.
# 사용: grok-readme.sh <grok 바이너리> <빈 HOME 을 만들 폴더> [Mineru98/samsara 대신 쓸 설치 원본]
set -u
grok=${1:?grok binary}; base=${2:?scratch dir}; src=${3:-}
cd "$(git rev-parse --show-toplevel)"
home=$(mktemp -d "$base/grok-home.XXXX")
echo "# HEAD $(git rev-parse HEAD) · $(HOME=$home "$grok" --version) · 빈 HOME=$home"
echo "# 실제 ~/.grok: $(ls -d "$HOME/.grok" 2>&1)"
echo "# 설치 원본: ${src:-README 그대로}"
sed -n '/Grok Build(xAI)에서 설치하기/,/<\/details>/p' README.md | grep '^grok ' | sed 's/ *#.*//' > "$home/.cmds"
fail=0
while read -r line; do
  [ -n "$src" ] && line=$(printf '%s' "$line" | sed "s#Mineru98/samsara#$src#")
  echo "\$ $line"
  (cd "$home" && eval "HOME=\"$home\" \"$grok\" ${line#grok }") 2>&1; ec=$?
  echo "exit=$ec"; [ "$ec" = 0 ] || fail=1
done < "$home/.cmds"
echo "\$ grok plugin list"; HOME="$home" "$grok" plugin list 2>&1
HOME="$home" "$grok" plugin list 2>/dev/null | grep -q ': samsara ' && echo "samsara in plugin list: yes" || { echo "samsara in plugin list: no"; fail=1; }
echo "RESULT: $([ $fail = 0 ] && echo pass || echo fail)"
exit $fail
