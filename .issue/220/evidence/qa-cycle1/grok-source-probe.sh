#!/bin/sh
# Grok 마켓플레이스 스캐너가 저장소 루트 플러그인의 source 표기를 받는지 본다. 저장소 사본과 빈 HOME 만 쓴다.
# 사용: grok-source-probe.sh <grok 바이너리> <작업 폴더>
set -u
grok=${1:?grok binary}; base=${2:?scratch dir}
repo=$(git rev-parse --show-toplevel)
probe() {
  label=$1; src=$2
  copy=$(mktemp -d "$base/probe.XXXX"); git clone -q "$repo" "$copy/m"
  if [ "$src" != none ]; then
    (cd "$copy/m" && SRC="$src" node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(".claude-plugin/marketplace.json"));delete j["$schema"];j.plugins[0].source=JSON.parse(process.env.SRC);fs.writeFileSync(".grok-plugin/marketplace.json",JSON.stringify(j,null,2))' \
      && git add -A && git -c user.name=p -c user.email=p@p commit -qm probe)
  fi
  home=$(mktemp -d "$base/probe-home.XXXX")
  HOME="$home" "$grok" plugin marketplace add "$copy/m" --debug-file "$home/d.log" >"$home/out" 2>&1; ec=$?
  echo "== $label exit=$ec  $(tail -1 "$home/out")"
  grep WARN "$home/d.log" | grep -v proc_protection | sed 's/.*WARN /   WARN /'
}
probe '현재 저장소(.claude-plugin "./")' none
probe '.grok-plugin "./"' '"./"'
probe '.grok-plugin "."' '"."'
probe '.grok-plugin {type:local,path:"."}' '{"type":"local","path":"."}'
probe '.grok-plugin url source' '{"source":"url","url":"https://github.com/Mineru98/samsara.git"}'
