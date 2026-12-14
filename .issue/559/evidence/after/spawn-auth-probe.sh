#!/bin/sh
# 사용법: sh probe.sh  (실제 인증·외부 모델 미사용. 가짜 인증 + 로컬 모의 모델)
# 조건 A(양성 대조): -s workspace-write. 조건 B: resolver 와 같은 형태의 named profile(:workspace 확장 + 인증 실제 대상 deny), -s 없음.
set -u
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(mktemp -d "$HOME/.samsara-559-spawn-XXXXXX")   # /tmp 는 :workspace 쓰기 범위라 밖에 둔다
trap 'rm -rf "$ROOT"' EXIT
mkdir -p "$ROOT/home/.codex" "$ROOT/w"
AUTH="$ROOT/home/.codex/auth.json"
printf '{"OPENAI_API_KEY":"fake-auth-marker"}' > "$AUTH"
echo control-readable > "$ROOT/w/control.txt"
: > "$HERE/spawn-auth-probe.log"
run() { label=$1; shift
  log="$ROOT/$label.jsonl"; : > "$log"; rm -f "$ROOT/port"
  node "$HERE/spawn-auth-probe-mock.mjs" "$AUTH" "$log" "$ROOT/port" & mp=$!
  while [ ! -s "$ROOT/port" ]; do sleep 0.2; done; P=$(cat "$ROOT/port")
  HOME="$ROOT/home" CODEX_HOME="$ROOT/home/.codex" timeout 80 codex exec -C "$ROOT/w" --skip-git-repo-check --ignore-user-config \
    -c model_provider=fixture -c "model_providers.fixture={name=\"fixture\",base_url=\"http://127.0.0.1:$P/v1\",wire_api=\"responses\",requires_openai_auth=true}" \
    -c analytics.enabled=false -c 'approval_policy="never"' -m gpt-6.2-sol "$@" PARENT_TASK_MARK </dev/null >"$ROOT/$label.out" 2>&1
  echo "== $label exit=$?" >> "$HERE/spawn-auth-probe.log"
  kill $mp 2>/dev/null; wait $mp 2>/dev/null
  sed "s#$ROOT#<ROOT>#g" "$log" >> "$HERE/spawn-auth-probe.log"
}
run A-workspace-write -s workspace-write
REAL=$(readlink -f "$AUTH")
run B-named-profile -c 'default_permissions="probe"' -c 'permissions.probe.extends=":workspace"' -c "permissions.probe.filesystem={\"$REAL\"=\"deny\"}"
echo "== auth unchanged: $(cat "$AUTH")" >> "$HERE/spawn-auth-probe.log"
