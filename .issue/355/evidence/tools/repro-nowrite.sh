#!/bin/bash
# doctor·overview 가 사용자 설정을 쓰는지. 사용: repro-nowrite.sh <S>  ($S/repo 대상 clone, $S/schedbin/gh 가짜 gh)
S=$1; E=$(cd "$(dirname "$0")" && pwd); IS=$S/repo/skills/issue-start/scripts/issue-start.mjs
stamp(){ [ -e "$1" ] && echo "있음 mtime=$(stat -c %.9Y "$1") sha=$(sha256sum < "$1" | cut -c1-12)" || echo "없음"; }
bash $E/qa-edge/fixture.sh $S nw; D=$S/fx/nw; export HOME=$D/home PATH=$S/schedbin:$PATH; cd $D/repo
echo "#### A. 홈 설정이 있을 때 doctor·overview 전후"
U=$HOME/.issue/settings.json; b=$(stamp $U)
for c in "doctor" "doctor --offline" "overview 129"; do node $IS $c >/dev/null 2>&1; echo "$c → exit=$? 홈 설정 $( [ "$(stamp $U)" = "$b" ] && echo 그대로 || echo 바뀜)"; done
echo "#### B. legacy 설정(~/.issue-plugin)만 있을 때 doctor"
mkdir -p $HOME/.issue-plugin; mv $U $HOME/.issue-plugin/settings.json
echo "전: ~/.issue/settings.json $(stamp $U)"
node $IS doctor 2>&1 | grep -E "settings|tracker|MIGRATION|기존 설정" | sed "s#$S#\$S#g"
echo "후: ~/.issue/settings.json $(stamp $U)"
echo "#### C. 같은 상태에서 overview"
node $IS overview 129 >/dev/null 2>&1; echo "overview → ~/.issue/settings.json $(stamp $U)"
