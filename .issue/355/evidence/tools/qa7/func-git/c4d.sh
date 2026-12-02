# #356 W06: gh-env 인자 검증 순서·설정 쓰기 범위. node / python / sh 3구현, NEW vs OLD.
. "$(dirname "$0")/env.sh"; mkenv c4d
S0=$(dirname $REPO); OLD=$S0/repo-old
cd $WORK
GH_BIN=$SD/ghmiss; mkdir -p $GH_BIN; printf '#!/bin/sh\nexit 1\n' > $GH_BIN/gh; chmod +x $GH_BIN/gh
GH_INS=$SD/ghins; mkdir -p $GH_INS; printf '#!/bin/sh\ncase "$1" in --version) echo "gh version 2.0.0";; extension) echo "sudosubin/gh-attach";; esac; exit 0\n' > $GH_INS/gh; chmod +x $GH_INS/gh
run1() { # run1 <impl> <root> <ghbin> args...   fresh HOME each time
  impl=$1; root=$2; ghb=$3; shift 3
  H=$(mktemp -d "$SD/h-XXXX"); case "$H" in /home/mineru*) echo guard; exit 99;; esac
  case $impl in
    node) cmd="node $root/skills/gh-setup/scripts/gh-env.mjs";;
    py) cmd="python3 $root/skills/gh-setup/scripts/gh_env.py";;
    sh) cmd="sh $root/skills/gh-setup/scripts/gh-env.sh";;
  esac
  out=$(HOME=$H PATH=$ghb:$PATH timeout 60 $cmd "$@" 2>$SD/err </dev/null); rc=$?
  made=no; [ -e $H/.issue/settings.json ] && made=YES
  printf '%-5s %-4s exit=%-2s stdout=%-5sB stderr=%-4sB settings.json=%-3s %s\n' "$VER" $impl $rc ${#out} $(wc -c <$SD/err) $made "$*"
  [ -s $SD/err ] && head -2 $SD/err | cut -c1-200 | sed 's/^/        err| /'
  rm -rf "${H:?}"
}
echo "######## 사용법 오류: stdout 0, exit 2, 설정 파일 안 만듦"
for impl in node py sh; do for VER in NEW OLD; do
  [ $VER = NEW ] && R=$REPO || R=$OLD
  for a in "config set" "config set terminals ," "config set terminals" "config set bogus x" "config bogus" "bogus" "detect --bogus" "status --bogus" "plan --bogus" "install --bogus" "login --bogus" "config get --bogus" "install --os" "plan --downloader"; do
    run1 $impl $R $GH_BIN $a
  done
done; done
echo "######## 읽기 명령은 설정 파일을 만들지 않는다 / 쓰는 명령은 만든다"
for impl in node py; do for VER in NEW OLD; do
  [ $VER = NEW ] && R=$REPO || R=$OLD
  for a in "plan" "config get" "config get nokey" "config get terminals" "install --dry-run" "install --os windows --dry-run" "detect" "status" "login" "install --os windows" "config set terminals bash" "config set downloaders curl,wget"; do
    run1 $impl $R $GH_BIN $a
  done
  run1 $impl $R $GH_INS install --dry-run
  run1 $impl $R $GH_INS install
  run1 $impl $R $GH_INS login
done; done
echo "######## sh 폴백(감지·안내만)"
for VER in NEW OLD; do [ $VER = NEW ] && R=$REPO || R=$OLD; for a in detect status plan "config get"; do run1 sh $R $GH_BIN $a; done; done
echo "######## SKILL.md 의 서브커맨드 표가 쓰는 명령을 적는지"
sed -n '/^# 서브커맨드/,/^```$/p' $REPO/skills/gh-setup/SKILL.md | head -14
grep -n "설정을 쓰\|settings.json" $REPO/skills/gh-setup/SKILL.md | head -12 | cut -c1-200
echo "######## 3구현 exit 일치 (NEW)"
for a in "config set" "config set terminals ," "config get nokey" "plan" "install --dry-run" "detect --bogus" "bogus"; do
  r=""; for impl in node py sh; do
    H=$(mktemp -d "$SD/h-XXXX"); case $impl in node) c="node $REPO/skills/gh-setup/scripts/gh-env.mjs";; py) c="python3 $REPO/skills/gh-setup/scripts/gh_env.py";; sh) c="sh $REPO/skills/gh-setup/scripts/gh-env.sh";; esac
    HOME=$H PATH=$GH_BIN:$PATH timeout 60 $c $a >/dev/null 2>&1; r="$r $impl=$?"; rm -rf "${H:?}"
  done; echo "$a ->$r"
done
