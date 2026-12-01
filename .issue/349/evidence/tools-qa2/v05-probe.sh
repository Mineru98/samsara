#!/bin/bash
S=$1; E=$(dirname $0); K=$S/repo/skills; bash $E/fixture.sh $S v05 >/dev/null; D=$S/fx/v05; export HOME=$D/home PATH=$S/fakebin:$PATH FAKE_GH_MODE=emptyarr FAKE_GH_LOG=$D/gh.log; cd $D/repo
probe() { : > $D/gh.log; out=$(timeout 20 node "$@" 2>$D/err); rc=$?; printf '[%s] rc=%s stdoutB=%s gh=%s\n  stderr: %s\n' "${*#$K/}" "$rc" "${#out}" "$(wc -l < $D/gh.log)" "$(head -1 $D/err)"; }
for v in 0 00 '#0' abc; do probe $K/issue-merge/scripts/issue-merge.mjs deps $v; done
probe $K/issue-merge/scripts/issue-merge.mjs deps 7 0
for v in abc 7 '../7'; do probe $K/issue-end/scripts/issue-end.mjs context $v; done
probe $K/issue-end/scripts/issue-end.mjs context
probe $K/issue-end/scripts/issue-end.mjs context --issue 7
