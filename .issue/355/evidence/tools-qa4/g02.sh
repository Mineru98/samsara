#!/bin/bash
[ "$HOME" = /home/mineru ] && { echo 'HOME 미격리'; exit 99; }
S=/tmp/claude-1000/-home-mineru-Documents-Github-samsara/112795e7-b04b-4652-ae09-ee4e97b25e76/scratchpad/g02
R=${R:?}; T=$(mktemp -d -p $S g.XXXX); export HOME=$T/home TMPDIR=$T/tmp GIT_TERMINAL_PROMPT=0; mkdir -p $HOME $TMPDIR $T/bin
printf '#!/bin/sh\ncase "$1 $2" in "auth status") exit 0;; esac\necho "[]"; exit 0\n' > $T/bin/gh; chmod +x $T/bin/gh; export PATH=$T/bin:$PATH
echo "HEAD $(git -C $R rev-parse HEAD)"
git init -q -b main $T/repo; cd $T/repo; git -c user.name=q -c user.email=q@q commit -q --allow-empty -m i
IS=$R/skills/issue-start/scripts/issue-start.mjs; IM=$R/skills/issue-merge/scripts/issue-merge.mjs; IE=$R/skills/issue-end/scripts/issue-end.mjs
r() { echo "--- \$ $*" | sed "s#$R#\$R#g;s#$T#\$T#g"; timeout 30 "$@" > $T/o 2> $T/e < /dev/null; rc=$?; echo "rc=$rc"; echo "[stdout]"; sed "s#$T#\$T#g" $T/o | head -8; echo "[stderr]"; sed "s#$T#\$T#g" $T/e | head -8; }
echo "##### G02 링크 루프"
rm -rf "${HOME:?}"/.issue; ln -s $HOME/.issue $HOME/.issue
r node $IS operations; r node $IS doctor --offline; r node $IS locks
r node $R/skills/gh-setup/scripts/gh-env.mjs status
rm -f "${HOME:?}"/.issue
