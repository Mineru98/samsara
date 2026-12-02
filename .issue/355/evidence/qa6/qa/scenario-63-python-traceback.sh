#!/usr/bin/env bash
. "$(dirname "$0")/common.sh"
cd $SP/t61; GP=$R/skills/gh-setup/scripts/gh_env.py; G=$R/skills/gh-setup/scripts/gh-env.mjs
F=$EV/63-python-traceback.txt; : > $F
H=$SP/h63; chmod -R u+rwx "${H:?}" 2>/dev/null; rm -rf "${H:?}"; mkdir -p $H/.issue/locks; chmod 500 $H/.issue; export HOME=$H
for a in "detect --os linux" "status" "config set terminals bash"; do echo "--- python3 gh_env.py $a" >> $F; setsid -w timeout 40 python3 $GP $a >>$F 2>&1 </dev/null; echo "exit=$?" >> $F; echo "--- node gh-env.mjs $a" >> $F; setsid -w timeout 40 node $G $a >>$F 2>&1 </dev/null; echo "exit=$?" >> $F; done
chmod -R u+rwx "${H:?}"
cat "$F"
