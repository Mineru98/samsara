#!/bin/sh
# usage: grok-sim.sh <worktree>  — Grok 이 SessionStart hook 을 부를 때처럼 GROK_HOOK_EVENT 를 넣고 gh 를 뺀 PATH 로 실행
WT=$1
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/home/.issue" "$T/bin"
printf '{"worktree":{"layout":"sibling"},"platform":{"os":"linux","family":"debian","arch":"x64"},"packageManagers":["apt-get"]}\n' > "$T/home/.issue/settings.json"
for c in git node dirname uname herdr ocr; do p=$(command -v $c) && ln -s "$p" "$T/bin/$c"; done
run() {
  echo "\$ $1"
  env -i HOME="$T/home" PATH="$T/bin" $2 CLAUDE_PLUGIN_ROOT="$WT" /bin/sh "$WT/hooks/check-cli.sh" >"$T/out" 2>"$T/err"; code=$?
  echo "exit=$code"
  echo "--- stdout ($(wc -c <"$T/out") bytes; Grok 은 무시)"; cat "$T/out"
  echo "--- stderr ($(wc -c <"$T/err") bytes; Grok 은 실패 시 첫 줄만 scrollback 에 표시)"; cat "$T/err"
  echo "--- Grok scrollback 예상"
  if [ $code -eq 0 ]; then echo "(표시 없음: 성공한 hook 은 흔적을 남기지 않음)"; else echo "session_start hook (samsara) failed, ignored: exit code $code: $(head -n1 "$T/err")"; fi
  echo
}
run "Grok SessionStart (gh 미설치)" "GROK_HOOK_EVENT=session_start"
run "수동 실행 (같은 환경, GROK_HOOK_EVENT 없음)" ""
