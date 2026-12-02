# Y01 전수(#391): gh_env.py·gh-env.mjs·gh-env.sh 를 HOME 상태 N개 x 명령 M개로 돌려 Traceback·PermissionError·node:fs 원문 0건 확인. NEW(6a3ae09) vs OLD(31f317f)
. "$(dirname "$0")/env.sh"; mkenv c6a
OLD=$(dirname $REPO)/repo-old
GHB=$SD/ghbin; mkdir -p $GHB; printf '#!/bin/sh\nexit 1\n' > $GHB/gh; chmod +x $GHB/gh
state() {
  H=$SD/h-$1; chmod -R u+rwx "$H" 2>/dev/null; rm -rf "${H:?}"; mkdir -p $H; export HOME=$H; guard_home
  case $1 in
    issuefile) : > $H/.issue;;
    issue500-locks) mkdir -p $H/.issue/locks; chmod 500 $H/.issue;;
    issue500-nolocks) mkdir -p $H/.issue; chmod 500 $H/.issue;;
    locks500) mkdir -p $H/.issue/locks; chmod 500 $H/.issue/locks;;
    locksfile) mkdir -p $H/.issue; : > $H/.issue/locks;;
    locksloop) mkdir -p $H/.issue; ln -s $H/.issue/locks $H/.issue/locks;;
    issueloop) ln -s $H/.issue $H/.issue;;
    settingsloop) mkdir -p $H/.issue; ln -s $H/.issue/settings.json $H/.issue/settings.json;;
    settingsdir) mkdir -p $H/.issue/settings.json;;
    settings000) mkdir -p $H/.issue; echo '{}' > $H/.issue/settings.json; chmod 000 $H/.issue/settings.json;;
    issue000) mkdir -p $H/.issue; echo '{}' > $H/.issue/settings.json; chmod 000 $H/.issue;;
    legacy-issue500) mkdir -p $H/.issue-plugin $H/.issue; echo '{"gh":{}}' > $H/.issue-plugin/settings.json; chmod 500 $H/.issue;;
    legacy-loop) mkdir -p $H/.issue-plugin; ln -s $H/.issue-plugin/settings.json $H/.issue-plugin/settings.json;;
    legacy-corrupt) mkdir -p $H/.issue-plugin; echo '{bad' > $H/.issue-plugin/settings.json;;
    legacy-unreadable) mkdir -p $H/.issue-plugin; echo '{}' > $H/.issue-plugin/settings.json; chmod 000 $H/.issue-plugin/settings.json;;
    settingsbad) mkdir -p $H/.issue; echo '{bad' > $H/.issue/settings.json;;
    healthy) mkdir -p $H/.issue;;
  esac
}
STATES="issuefile issue500-locks issue500-nolocks locks500 locksfile locksloop issueloop settingsloop settingsdir settings000 issue000 legacy-issue500 legacy-loop legacy-corrupt legacy-unreadable settingsbad healthy"
CMDS=("detect" "status" "login" "config set terminals bash" "config get terminals" "plan" "install --dry-run")
bad_total=0; rows=0
for v in NEW OLD; do [ $v = NEW ] && R=$REPO || R=$OLD
  for st in $STATES; do
    for impl in py node sh; do
      case $impl in py) cmd="python3 $R/skills/gh-setup/scripts/gh_env.py";; node) cmd="node $R/skills/gh-setup/scripts/gh-env.mjs";; sh) cmd="sh $R/skills/gh-setup/scripts/gh-env.sh";; esac
      for a in "${CMDS[@]}"; do
        state $st
        out=$(PATH=$GHB:$PATH timeout 60 $cmd $a 2>$SD/err </dev/null); rc=$?
        all=$(printf '%s\n' "$out"; cat $SD/err)
        tb=$(printf '%s\n' "$all" | grep -cE '^Traceback|PermissionError|OSError|FileNotFoundError|NotADirectoryError|IsADirectoryError|RuntimeError|^    at |node:fs|node:internal|ELOOP|EACCES|ENOTDIR|EISDIR|Errno ')
        first=$(printf '%s\n' "$all" | grep -m1 '^✗' | cut -c1-110 | sed "s#$SD#\$SD#g")
        rows=$((rows+1)); flag=ok; [ "$tb" != 0 ] && flag=LEAK; [ "$flag" = LEAK ] && [ $v = NEW ] && bad_total=$((bad_total+1))
        printf '%-3s %-5s %-17s %-4s exit=%-3s leak=%-2s %-28s %s\n' $v $flag "$st" $impl $rc $tb "$a" "$first"
        chmod -R u+rwx "$SD/h-$st" 2>/dev/null
      done
    done
  done
done
echo "ROWS=$rows NEW_LEAK_ROWS=$bad_total"
