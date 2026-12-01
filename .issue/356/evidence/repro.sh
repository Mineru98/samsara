#!/usr/bin/env bash
# usage: repro.sh <repo-root> <out-dir>
# Re-runs the #356 completion checks (D41-D44, D48-D50) and writes one PASS/FAIL line per check to <out-dir>/summary.txt.
# Isolation: HOME, PATH(gh·herdr fakes that log and fail), work dirs live under $SANDBOX (default ~/.cache/samsara-356).
set -u
export LC_ALL=C.UTF-8
R=$(cd "${1:?repo root}" && pwd); OUT=${2:?out dir}; mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
S=${SANDBOX:-$HOME/.cache/samsara-356}/run.$$
PWSH=${PWSH:-$(command -v pwsh || true)}
NODE=$(command -v node)
mkdir -p "$S/bin" "$S/home" "$S/raw"
cat >"$S/bin/gh" <<'G'
#!/bin/sh
echo "gh $*" >>"$FAKE_LOG"; echo "fake gh: offline" >&2; exit 1
G
cat >"$S/bin/herdr" <<'H'
#!/bin/sh
echo "herdr $*" >>"$FAKE_LOG"; exit 1
H
chmod +x "$S/bin/gh" "$S/bin/herdr"
export FAKE_LOG="$S/fake.log" HOME="$S/home" PATH="$S/bin:$PATH" TMPDIR="$S"
: >"$FAKE_LOG"
SUM="$OUT/summary.txt"; : >"$SUM"
pass=0; fail=0
verdict() { if [ "$2" = ok ]; then pass=$((pass+1)); printf 'PASS  %s\n' "$1"; else fail=$((fail+1)); printf 'FAIL  %s  (%s)\n' "$1" "$3"; fi >>"$SUM"; }
# run <label> <cmd...>: stdout/stderr/exit into $S/raw/<label>.{o,e,x}, all three appended to raw.txt
run() {
  local l=$1; shift
  (cd "$R" && "$@") >"$S/raw/$l.o" 2>"$S/raw/$l.e" </dev/null; echo $? >"$S/raw/$l.x"
  { printf '$ %s\n' "$*"; sed 's/^/  out| /' "$S/raw/$l.o"; sed 's/^/  err| /' "$S/raw/$l.e"; printf '  exit=%s\n\n' "$(cat "$S/raw/$l.x")"; } >>"$OUT/raw.txt"
}
x() { cat "$S/raw/$1.x"; }; o() { cat "$S/raw/$1.o"; }; e() { cat "$S/raw/$1.e"; }; nb() { wc -c <"$S/raw/$1.$2" | tr -d ' '; }
: >"$OUT/raw.txt"

# ① Node CLI --help/-h, no args, unknown command
CLIS="issue-create/scripts/issue-create.mjs issue-start/scripts/issue-start.mjs issue-end/scripts/issue-end.mjs issue-merge/scripts/issue-merge.mjs issue-review/scripts/issue-review.mjs issue-version/scripts/issue-version.mjs gh-setup/scripts/gh-env.mjs github-issue-pr-convention/scripts/convention.mjs issue-create/scripts/attribution-cleanup.mjs"
for c in $CLIS; do
  n=$(basename "$c" .mjs)
  for h in --help -h; do
    run "$n$h" node "skills/$c" "$h"
    [ "$(x "$n$h")" = 0 ] && [ "$(nb "$n$h" o)" -gt 0 ] && [ "$(nb "$n$h" e)" = 0 ] && v=ok || v=no
    verdict "① $n $h → stdout·exit 0" $v "exit=$(x "$n$h") stdout=$(nb "$n$h" o)B stderr=$(nb "$n$h" e)B"
  done
  run "$n-bogus" node "skills/$c" bogus-cmd
  case $n in
    convention|attribution-cleanup) none=skip ;;   # 인자 없음이 정상 실행(scan·dry-run)인 CLI
    *) run "$n-none" node "skills/$c"; none=$(x "$n-none") ;;
  esac
  if [ "$none" != skip ]; then
    [ "$none" != 0 ] && [ "$(nb "$n-none" o)" = 0 ] && grep -q '^✗ ' "$S/raw/$n-none.e" && grep -qE '^(사용법|Usage):' "$S/raw/$n-none.e" && v=ok || v=no
    verdict "① $n (인자 없음) → 원인·usage·exit≠0" $v "exit=$none first=$(head -1 "$S/raw/$n-none.e")"
  fi
  b=$(x "$n-bogus")
  [ "$b" != 0 ] && grep -q '^✗ .*bogus-cmd' "$S/raw/$n-bogus.e" && grep -qE '^(사용법|Usage):' "$S/raw/$n-bogus.e" && { [ "$none" = skip ] || [ "$b" = "$none" ]; } && v=ok || v=no
  verdict "① $n bogus-cmd → 원인·usage·인자 없음과 같은 exit" $v "exit=$b none=$none first=$(head -1 "$S/raw/$n-bogus.e")"
done
exits=$(for c in $CLIS; do n=$(basename "$c" .mjs); cat "$S/raw/$n-bogus.x"; done | sort -u | tr '\n' ' ')
[ "$(echo $exits | wc -w)" = 1 ] && v=ok || v=no
verdict "① 모르는 명령 exit 가 모든 CLI 에서 같다" $v "exits=$exits"

# ② overview·phase in usage, overview abc
for c in issue-start issue-end issue-merge; do
  grep -q 'phase' "$S/raw/$c--help.o" && v=ok || v=no; verdict "② $c usage 에 phase" $v "없음"
done
grep -q 'overview' "$S/raw/issue-start--help.o" && v=ok || v=no; verdict "② issue-start usage 에 overview" $v "없음"
run overview-abc node skills/issue-start/scripts/issue-start.mjs overview abc
[ "$(x overview-abc)" != 0 ] && grep -q '번호' "$S/raw/overview-abc.e" && ! grep -q '알 수 없는 옵션' "$S/raw/overview-abc.e" && v=ok || v=no
verdict "② overview abc → 번호 오류" $v "$(head -1 "$S/raw/overview-abc.e")"
for c in issue-start issue-end issue-merge; do
  run "phase-$c" node "skills/$c/scripts/$c.mjs" phase
  [ "$(x "phase-$c")" = 2 ] && grep -qP '^✗ .*[\x{AC00}-\x{D7A3}]' "$S/raw/phase-$c.e" && v=ok || v=no
  verdict "② $c phase (요청 없음) → 한국어 ✗ 오류·exit 2" $v "exit=$(x "phase-$c") $(head -1 "$S/raw/phase-$c.e")"
done

# ③ herdr-orch 7 scripts
for sh in end-tab handle merge-launch start-finish start-tab watch watch-tab; do
  for a in none --help; do
    : >"$FAKE_LOG"
    if [ $a = none ]; then run "herdr-$sh-$a" bash "skills/herdr-orch/scripts/$sh.sh"; else run "herdr-$sh-$a" bash "skills/herdr-orch/scripts/$sh.sh" --help; fi
    calls=$(grep -c '^herdr' "$FAKE_LOG")
    [ "$(x "herdr-$sh-$a")" = 2 ] && grep -q '^사용법:' "$S/raw/herdr-$sh-$a.e" && [ "$calls" = 0 ] && v=ok || v=no
    verdict "③ herdr-orch $sh.sh ($a) → 한국어 사용법·exit 2·herdr 0회" $v "exit=$(x "herdr-$sh-$a") herdr=$calls $(head -1 "$S/raw/herdr-$sh-$a.e")"
  done
done

# ④ undefined leak, error prefix, documented rule
for c in issue-create issue-start issue-end issue-merge; do
  run "status-$c" node "skills/$c/scripts/$c.mjs" status 7
  ! grep -q 'undefined' "$S/raw/status-$c.o" "$S/raw/status-$c.e" && v=ok || v=no
  verdict "④ $c status 7 (상태 없음) → undefined 누출 없음" $v "$(head -1 "$S/raw/status-$c.e")"
done
run deps-abc node skills/issue-merge/scripts/issue-merge.mjs candidates
! grep -qE 'ERROR:' "$S/raw/deps-abc.e" && v=ok || v=no
verdict "④ issue-merge candidates (--base 없음) → ERROR: 접두어 없음" $v "$(head -1 "$S/raw/deps-abc.e")"
hits=$(cd "$R" && git grep -nE "(console\.(error|warn|log)|stderr\.write|fail)\(\s*\`?'?\"?ERROR:" -- 'skills/*.mjs' 'tools/*.mjs' ':!*.test.mjs' | wc -l)
[ "$hits" = 0 ] && v=ok || v=no; verdict "④ 소스에 ERROR: 접두어 출력 0건" $v "$hits 건"
grep -q '## CLI 출력 규칙' "$R/docs/architecture/0.4.0/19-error-code-map.md" && v=ok || v=no
verdict "④ 오류 접두어·문체 규칙이 한 곳(19-error-code-map.md)에 문서화" $v "절 없음"

# ⑤ gh-env, ps1, issue-review record
for os in darwin plan9; do
  run "ghenv-$os" node skills/gh-setup/scripts/gh-env.mjs plan --os $os
  [ "$(x "ghenv-$os")" != 0 ] && grep -q 'macos' "$S/raw/ghenv-$os.e" && ! grep -q 'debian' "$S/raw/ghenv-$os.o" && v=ok || v=no
  verdict "⑤ gh-env plan --os $os → 거부·허용값 안내" $v "exit=$(x "ghenv-$os") $(head -1 "$S/raw/ghenv-$os.e")"
  if command -v python3 >/dev/null; then
    run "ghenvpy-$os" python3 skills/gh-setup/scripts/gh_env.py plan --os $os
    [ "$(x "ghenvpy-$os")" != 0 ] && grep -q 'macos' "$S/raw/ghenvpy-$os.e" && v=ok || v=no
    verdict "⑤ gh_env.py plan --os $os → 거부·허용값 안내" $v "exit=$(x "ghenvpy-$os") $(head -1 "$S/raw/ghenvpy-$os.e")"
  fi
done
grep -q 'macos|linux|wsl|windows' "$S/raw/gh-env--help.o" && v=ok || v=no; verdict "⑤ gh-env usage 에 --os 허용값" $v "없음"
run ghenv-empty node skills/gh-setup/scripts/gh-env.mjs config set terminals ''
after=$(cd "$R" && node skills/gh-setup/scripts/gh-env.mjs config get terminals 2>/dev/null | head -1)
[ "$(x ghenv-empty)" != 0 ] && [ -n "$after" ] && [ "$after" != '""' ] && v=ok || v=no
verdict "⑤ gh-env config set terminals '' → 거부, 저장 안 됨" $v "exit=$(x ghenv-empty) 저장값=[$after]"
run ghenv-noci node skills/gh-setup/scripts/gh-env.mjs config set merge.noCi maybe
grep -q 'issue-settings\|issue-merge' "$S/raw/ghenv-noci.e" && v=ok || v=no
verdict "⑤ gh-env config set 비배열 키 → 어디서 바꾸는지 안내" $v "$(head -1 "$S/raw/ghenv-noci.e")"
if [ -n "$PWSH" ]; then
  for side in node ps1; do
    H="$S/ps-$side"; mkdir -p "$H"
    if [ $side = node ]; then (cd "$R" && env -i HOME="$H" PATH="$(dirname "$NODE"):/usr/bin:/bin" node skills/gh-setup/scripts/gh-env.mjs detect) >"$S/raw/ps-$side.o" 2>&1
    else (cd "$R" && env -i HOME="$H" PATH="$(dirname "$PWSH")" "$PWSH" -NoProfile -File skills/gh-setup/scripts/gh-env.ps1 detect) >"$S/raw/ps-$side.o" 2>&1; fi
    { echo "\$ [$side] gh-env detect (HOME=빈 폴더)"; sed 's/^/  | /' "$S/raw/ps-$side.o"; echo "  dir=$(stat -c %a "$H/.issue") file=$(stat -c %a "$H/.issue/settings.json")"; echo; } >>"$OUT/raw.txt"
  done
  plat() { "$NODE" -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).platform;console.log(`${p.os}/${p.family}/${p.arch}`)' "$1/.issue/settings.json"; }
  pn=$(plat "$S/ps-node"); pp=$(plat "$S/ps-ps1")
  [ "$pn" = "$pp" ] && v=ok || v=no; verdict "⑤ gh-env.ps1 폴백 os/family/arch 가 node 와 같다" $v "node=$pn ps1=$pp"
  m="$(stat -c %a "$S/ps-ps1/.issue")/$(stat -c %a "$S/ps-ps1/.issue/settings.json")"
  [ "$m" = 700/600 ] && v=ok || v=no; verdict "⑤ gh-env.ps1 폴백 권한 0700/0600" $v "$m (node=$(stat -c %a "$S/ps-node/.issue")/$(stat -c %a "$S/ps-node/.issue/settings.json"))"
else
  verdict "⑤ gh-env.ps1 폴백 (pwsh 없음)" no "PWSH 를 지정해 다시 실행"
fi
G="$S/rev"; git init -q "$G" && echo a >"$G/a.txt" && git -C "$G" add a.txt && git -C "$G" -c user.email=q@q -c user.name=q commit -q -m init
printf '.issue/\nbad.json\n' >"$G/.git/info/exclude"; echo 'not json' >"$G/bad.json"
rev() { local l=$1; shift; (cd "$G" && node "$R/skills/issue-review/scripts/issue-review.mjs" "$@") >"$S/raw/$l.o" 2>"$S/raw/$l.e" </dev/null; echo $? >"$S/raw/$l.x"
  { printf '$ issue-review %s\n' "$*"; sed 's/^/  out| /' "$S/raw/$l.o"; sed 's/^/  err| /' "$S/raw/$l.e"; printf '  exit=%s\n\n' "$(x "$l")"; } >>"$OUT/raw.txt"; }
head=$(git -C "$G" rev-parse HEAD)
rev rev-sha record --issue 7 --target deadbeef --input "$G/bad.json"
grep -q '찾' "$S/raw/rev-sha.e" && ! grep -q '바뀌었다' "$S/raw/rev-sha.e" && v=ok || v=no
verdict "⑤ issue-review record 없는 sha → 커밋을 찾지 못함으로 안내" $v "$(head -1 "$S/raw/rev-sha.e")"
rev rev-missing record --issue 7 --target "$head" --input "$G/nope.json"
! grep -q 'ENOENT' "$S/raw/rev-missing.e" && grep -q 'nope.json' "$S/raw/rev-missing.e" && v=ok || v=no
verdict "⑤ issue-review record 없는 입력 파일 → 원인대로 안내" $v "$(head -1 "$S/raw/rev-missing.e")"
rev rev-badjson record --issue 7 --target "$head" --input "$G/bad.json"
! grep -q 'Unexpected token' "$S/raw/rev-badjson.e" && grep -q 'JSON' "$S/raw/rev-badjson.e" && v=ok || v=no
verdict "⑤ issue-review record 깨진 JSON → 원인대로 안내" $v "$(head -1 "$S/raw/rev-badjson.e")"

{ echo; echo "PASS=$pass FAIL=$fail"; echo "HEAD=$(git -C "$R" rev-parse HEAD)"; } >>"$SUM"
cat "$SUM"
rm -rf "${S:?}"
