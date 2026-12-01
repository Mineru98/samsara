#!/bin/sh
# usage: sh repro.sh <samsara checkout>
# QA cycle 1 W01 재현 묶음: repro-F1-pure-tree-traversal.sh, s21(issue-create status·issue-merge unblocked), s14b, L-merge-args, s01 #8.
# 임시 HOME·가짜 gh 로 격리한다. 출력의 gh= 는 그 명령이 부른 gh 호출 수다.
set -u
R=$(cd "$1" && pwd)
mkdir -p "$HOME/.cache"
S=$(mktemp -d "$HOME/.cache/w01-repro-XXXXXX")
mkdir -p "$S/bin" "$S/home" "$S/w"
cat > "$S/bin/gh" <<'GH'
#!/bin/sh
echo "$*" >> "$GH_LOG"
case "$1 $2" in
  "issue view") echo '{"number":7,"title":"t","state":"OPEN","body":"","labels":[],"assignees":[],"milestone":null,"comments":[],"url":"u"}' ;;
  "issue list") echo '[]' ;;
  *) echo '{}' ;;
esac
exit 0
GH
chmod +x "$S/bin/gh"
export HOME="$S/home" PATH="$S/bin:$PATH" GH_LOG="$S/gh.log"
git init -q --bare "$S/origin.git"
git clone -q "$S/origin.git" "$S/w/c" 2>/dev/null
cd "$S/w/c" || exit 1
git config user.email a@b.c; git config user.name q; git checkout -q -b main
echo x > a; git add a; git commit -qm i; git push -q origin main 2>/dev/null

END="node $R/skills/issue-end/scripts/issue-end.mjs"
MERGE="node $R/skills/issue-merge/scripts/issue-merge.mjs"
CREATE="node $R/skills/issue-create/scripts/issue-create.mjs"

t() {
  label=$1; shift
  : > "$GH_LOG"
  out=$("$@" 2>&1); rc=$?
  printf '%-48s rc=%-2s gh=%s | %s\n' "$label" "$rc" "$(wc -l < "$GH_LOG" | tr -d ' ')" \
    "$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | head -1 | cut -c1-100)"
}
exists() { if [ -e "$1" ]; then echo "  -> $2: 있음"; else echo "  -> $2: 없음"; fi; }

echo "## D01 issue-end --issue ../../x (저장소 밖 경로)"
mkdir -p "$S/w/victim/pure-tree"; echo keep > "$S/w/victim/pure-tree/f.txt"
t "pure-tree --remove --issue ../../victim" $END pure-tree --remove --issue ../../victim
exists "$S/w/victim/pure-tree/f.txt" "저장소 밖 victim/pure-tree/f.txt"
t "pure-tree --issue ../../outside" $END pure-tree --issue ../../outside
exists "$S/w/outside" "저장소 밖 outside/"
t "init --issue ../../trav-init" $END init --issue ../../trav-init
exists "$S/w/trav-init" "저장소 밖 trav-init/"
for c in commit mirror urls; do t "$c --issue ../../x-$c" $END $c --issue ../../x-$c; exists "$S/w/x-$c" "저장소 밖 x-$c/"; done
t "context --issue abc" $END context --issue abc

echo
echo "## D46 숫자가 아닌 번호 (gh 호출 전 거부 기대)"
for v in abc '7;id' '../7' '' 1.5; do
  t "issue-create status '$v' open" $CREATE status "$v" open
  t "issue-merge status '$v' open" $MERGE status "$v" open
  t "issue-merge unblocked --issue '$v'" $MERGE unblocked --issue "$v"
  t "issue-merge merge --pr '$v' --head x" $MERGE merge --pr "$v" --head x
  t "issue-merge plan-dir 5 '$v'" $MERGE plan-dir 5 "$v"
done
echo "  -> .issue/merge/ 목록: $(ls .issue/merge 2>/dev/null | tr '\n' ' ')"

echo
echo "## D45 값 없는 옵션"
t "issue-merge close --issue 5 --integration" $MERGE close --issue 5 --integration
t "issue-merge ci --set" $MERGE ci --set

echo
echo "## D47 lock id 안전 정수"
cat > "$S/lock.mjs" <<JS
import { withLocks } from '$R/tools/shared/issue-lock.mjs';
try { withLocks([{ scope: 'issue', id: process.argv[2] }], () => console.log('ACQUIRED'), { cwd: process.cwd(), operation: 'qa', timeoutMs: 500 }); }
catch (e) { console.log('ERR', e.message.slice(0, 90)); process.exit(3); }
JS
for v in 99999999999999999999 9007199254740993 1e3 7; do t "lock issue id '$v'" node "$S/lock.mjs" "$v"; done
echo "  -> lock 파일: $(ls "$(git rev-parse --git-common-dir)/samsara/locks" 2>/dev/null | tr '\n' ' ')"

rm -rf "${S:?}"/w "${S:?}"/origin.git "${S:?}"/home "${S:?}"/bin "${S:?}"/gh.log "${S:?}"/lock.mjs
rmdir "${S:?}"
