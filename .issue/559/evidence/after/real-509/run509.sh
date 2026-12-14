#!/bin/sh
# #509 실측: 스킬 하나만 프로젝트 .agents/skills 에 단독 설치하고 codex exec 부모가 spawn_agent 로 역할을 부른다.
# 사용법: sh run509.sh <skill>   (실제 Codex 로그인 사용 — 실행 전 사용자 승인 필요)
# 보호: -s 없이 named profile(:workspace 확장) + 실제 인증 대상 deny. 저장소는 /tmp 밖($HOME)에 둔다.
set -u
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
SKILL=$1; HERE=$(cd "$(dirname "$0")" && pwd); REPO_ROOT=$(cd "$HERE/../../../../.." && pwd)
CH=${CODEX_HOME:-$HOME/.codex}
R=$(mktemp -d "$HOME/.samsara-559-r509-XXXXXX"); trap 'rm -rf "$R"' EXIT
mkdir -p "$R/w/.agents/skills"; cp -r "$REPO_ROOT/skills/$SKILL" "$R/w/.agents/skills/"
(cd "$R/w" && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m base)
DENY=""
for f in auth.json .credentials.json config.toml; do [ -e "$CH/$f" ] && DENY="$DENY\"$(readlink -f "$CH/$f")\"=\"deny\","; done
DENY=${DENY%,}
date -u +%FT%TZ > "$HERE/$SKILL.start"
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 timeout 1200 codex exec -C "$R/w" --ignore-user-config --json -m gpt-6.2-sol -c 'model_reasoning_effort="medium"' \
  -c 'default_permissions="probe509"' -c 'permissions.probe509.extends=":workspace"' -c "permissions.probe509.filesystem={$DENY}" \
  -c 'approval_policy="never"' -o "$R/final.txt" - < "$HERE/prompt-$SKILL.md" > "$R/events.jsonl" 2> "$R/stderr.txt"
echo "exit=$?" > "$HERE/$SKILL.exit"
sed "s#$R#<ROOT>#g; s#$HOME#~#g" "$R/events.jsonl" > "$HERE/$SKILL.events.jsonl"
sed "s#$R#<ROOT>#g; s#$HOME#~#g" "$R/final.txt" > "$HERE/$SKILL.final.txt" 2>/dev/null
echo "stderr_bytes=$(wc -c < "$R/stderr.txt")" >> "$HERE/$SKILL.exit"
