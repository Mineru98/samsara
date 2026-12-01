#!/usr/bin/env bash
# sec-15 확장: Jira·Confluence·미디어 curl 이 도는 동안 다른 프로세스가 ps 로 비밀을 볼 수 있는가
set -u; REPO=$1; W=$2; Q=$(cd "$(dirname "$0")" && pwd)
case "$W" in /home/*/.cache/*) ;; *) echo bad workdir; exit 9;; esac
rm -rf "${W:?}"; mkdir -p "$W/bin" "$W/home"; export HOME="$W/home" SHIM_LOG="$W/curl-argv.log"
cp "$Q/curl-shim.mjs" "$W/bin/curl"; chmod +x "$W/bin/curl"
export PATH="$W/bin:$PATH" JIRA_API_TOKEN=JiraSecretApiToken-Zx9kQ2mP7vL4nR8t CONFLUENCE_API_TOKEN=ConfSecretToken-Q7wE3rT9 MEDIA_TOKEN=ghp_MediaSecretTokenAbc123
node "$Q/sec-15b-drive.mjs" "$REPO" "$W" > "$W/drive.out" 2>&1 &
PID=$!
: > "$W/ps.log"
while kill -0 $PID 2>/dev/null; do ps -eo args | grep -F "$W/bin/curl" | grep -v grep >> "$W/ps.log"; sleep 0.2; done
wait $PID; echo "driver exit=$?"; cat "$W/drive.out"
B64=$(printf 'me@example.com:%s' "$JIRA_API_TOKEN" | base64 -w0)
echo "--- ps 로 관측한 curl 프로세스 줄 수: $(sort -u "$W/ps.log" | wc -l)"
for k in Jira:$B64 Confluence:$CONFLUENCE_API_TOKEN Media:$MEDIA_TOKEN Authorization:Authorization; do
  echo "ps 에 ${k%%:*} 비밀/헤더 노출: $(grep -cF "${k#*:}" "$W/ps.log")줄"
done
echo "--- curl 호출별 argv(비밀 마스킹)와 stdin 설정에 인증이 들어 있는지"
sed -E "s/$B64/<jira-basic>/g; s/$CONFLUENCE_API_TOKEN/<conf-token>/g; s/$MEDIA_TOKEN/<media-token>/g; s#$W#\$W#g" "$W/curl-argv.log"
