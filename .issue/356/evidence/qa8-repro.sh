#!/bin/bash
case "$(pwd -P)/ ${1:-}/" in *"/home/mineru/Documents/Github/samsara/"*|*"/home/mineru/Documents/Github/samsara/.git"*|*"/home/mineru/Documents/Github/samsara/.issue"*) echo "cwd 가드: 메인 체크아웃을 가리킨다"; exit 90;; esac
R=${1:?사용법: repro.sh <워크트리 절대 경로>}
[ "$(cd "$R" && pwd -P)" = /home/mineru/Documents/Github/samsara ] && { echo "cwd 가드: 메인 체크아웃"; exit 90; }
H=$(mktemp -d "${TMPDIR:-/tmp}/repro356.XXXXXX") || exit 91
cd "$H" || exit 91
PWSH=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/5d7bf11d-b621-428f-9a2a-9e2c0dff8e9a/scratchpad/pwsh-bin/pwsh
D=$R/skills/gh-setup/scripts
REALPATH=$PATH
mkdir -p "$H/bin"
for t in basename sh uname grep cat mkdir cp mv ln rm date sed tr head dirname timeout chmod stat awk env id wc cut; do
  p=$(PATH=/usr/bin:/bin command -v $t) && ln -sf "$p" "$H/bin/$t"
done
ln -sf "$PWSH" "$H/bin/pwsh"
FB=$H/bin
mask() { sed -e "s#$H#<H>#g" -e "s#$R#<R>#g"; }
newhome() { rm -rf "${H:?}/home"; mkdir -p "$H/home"; export HOME="$H/home"; }

echo "측정 커밋: $(git -C "$R" rev-parse HEAD)  uname -m=$(uname -m)  pwsh=$($PWSH -NoProfile -c '$PSVersionTable.PSVersion.ToString()')"

echo; echo "######## A. node·python 없는 PATH 의 gh-env.sh 폴백 (M01)"
for a in "detect" "status" "plan" "login" "config get terminals" "bogus" "install"; do
  newhome
  out=$(PATH=$FB sh "$D/gh-env.sh" $a 2>"$H/e"); rc=$?
  echo "--- sh폴백 [$a] exit=$rc"; echo "$out" | mask | grep -v '^DOWNLOADER=\|^GH_' ; echo "[stderr]"; mask <"$H/e"
done
newhome
PATH=$FB sh "$D/gh-env.sh" bogus >"$H/o" 2>"$H/e"; rc=$?
echo "sh폴백 bogus rc=$rc stderr첫줄=[$(head -1 "$H/e")]"
PATH=$FB "$PWSH" -NoProfile -File "$D/gh-env.ps1" bogus >"$H/o" 2>"$H/e"; rc=$?
echo "ps1 bogus rc=$rc stderr첫줄=[$(head -1 "$H/e")]"
echo "--- 전수: grep -n 'exit [0-9]' gh-env.sh"
grep -n 'exit [0-9]' "$D/gh-env.sh"

echo; echo "######## B. 설정 권한 umask × 구현 × (새 설정 | 옛 위치 이관) (M03). 기대 700 600"
run_impl() {
  case $1 in
    node) PATH=$REALPATH node "$D/gh-env.mjs" $2 ;;
    python) PATH=$REALPATH python3 -I "$D/gh_env.py" $2 ;;
    sh) PATH=$FB sh "$D/gh-env.sh" $2 ;;
    shroute) PATH=$REALPATH sh "$D/gh-env.sh" $2 ;;
    ps1) PATH=$FB "$PWSH" -NoProfile -File "$D/gh-env.ps1" $2 ;;
  esac
}
fail=0
for um in 0000 0002 0022 0077; do
  for impl in node python sh ps1; do
    for sc in new migrate600 migrate644; do
      newhome
      case $sc in
        new) cmd=detect ;;
        migrate*) mkdir -p "$HOME/.issue-plugin"; printf '{"schemaVersion":1,"worktree":{"layout":"sibling"}}' >"$HOME/.issue-plugin/settings.json"
                  chmod "${sc#migrate}" "$HOME/.issue-plugin/settings.json"; cmd=detect ;;
      esac
      ( umask $um; run_impl $impl $cmd >/dev/null 2>&1 )
      got="$(stat -c '%a' "$HOME/.issue" 2>/dev/null || echo -) $(stat -c '%a' "$HOME/.issue/settings.json" 2>/dev/null || echo -)"
      [ "$got" = "700 600" ] && v=OK || { v=NG; fail=$((fail+1)); }
      printf 'umask=%s %-6s %-10s → %s %s\n' $um $impl $sc "$got" $v
    done
  done
done
echo "권한 불일치=$fail"

echo; echo "######## C. plan arch 4상태 × 3구현 (M04)"
for body in NONE '{"schemaVersion":1}' '{"schemaVersion":1,"terminals":["bash"]}' '{"schemaVersion":1,"platform":{"os":"debian","arch":"arm64"}}'; do
  newhome; mkdir -p "$HOME/.issue"
  [ "$body" = NONE ] || printf '%s' "$body" >"$HOME/.issue/settings.json"
  echo "## settings=$body"
  for impl in node python shroute; do
    echo "  $impl: $(run_impl $impl plan 2>&1 </dev/null | grep -E '^  대상' | head -1)"
  done
done
newhome; mkdir -p "$HOME/.issue"
printf '{"schemaVersion":1,"worktree":{},"cli":{},"merge":{}}' >"$HOME/.issue/settings.json"
for impl in node python shroute; do
  echo "== macos $impl: $(run_impl $impl 'plan --os macos' 2>&1 </dev/null | grep -oE '대상: [^ ]+ / [a-z0-9]+|gh_[$]{GH_VER}_[A-Za-z]+_[a-z0-9]+[.][a-z.]+' | sort -u | tr '\n' ' ')"
done

rm -rf "${H:?}"
