#!/bin/bash
# 설정 파일 '내용' 손상(JSON 아님·배열·schemaVersion 이상·빈 파일·BOM·잘린 파일)에서 node 와 python 의 첫 줄·exit 대조. 사전: . env.sh
set -u
[ "${HOME:-}" = /home/mineru ] && { echo 'HOME 미격리'; exit 99; }
[ "$(git -C $SAMSARA rev-parse HEAD)" = "$TARGET_SHA" ] || exit 98
D=$SAMSARA/skills/gh-setup/scripts
R=$(mktemp -d -p ${H:?}/work)
one(){ local c=$1; shift; timeout 30 $c "$@" >$R/o 2>$R/e </dev/null; echo "rc=$? out=$(wc -c <$R/o)B err=$(wc -c <$R/e)B Traceback=$(grep -c Traceback $R/e) | $(head -1 $R/e | sed "s#$R#<HOME>#g" | cut -c1-210)"; }
for scen in 'notjson|{bad' 'array|[]' 'string|"x"' 'empty|' 'bom|\xef\xbb\xbf{"schemaVersion":1}' 'schema-neg|{"schemaVersion":-1}' 'schema-str|{"schemaVersion":"1"}' 'schema-newer|{"schemaVersion":99}' 'schema-bool|{"schemaVersion":true}' 'terminals-type|{"schemaVersion":1,"terminals":"bash"}' 'truncated|{"schemaVersion":1,"termin' 'nul|{"a":"\x00"}'; do
  name=${scen%%|*}; body=${scen#*|}; export HOME=$R/h-$name; mkdir -p $HOME/.issue; printf "$body" > $HOME/.issue/settings.json
  echo "######## $name"
  for cmd in "detect" "status" "plan" "config get" "config set terminals bash" "login"; do
    echo "  [$cmd]"; echo "    node: $(one "node $D/gh-env.mjs" $cmd)"; echo "    py  : $(one "python3 $D/gh_env.py" $cmd)"
  done
done
echo R=$R
