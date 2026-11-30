#!/bin/sh
# 세션 시작 CLI 점검 진입점. node 가 없거나 18 미만이어도 안내가 나와야 하므로 sh 로 둔다.
# 점검 실패가 세션을 막으면 안 되므로 exit 0 으로 끝난다.
# Grok Build 만 예외다. SessionStart stdout 을 버리고 실패한 hook 의 stderr 첫 줄만 보여 주므로,
# 안내가 필요할 때 한 줄 요약을 stderr 로 내고 exit 1 로 끝낸다. Grok 은 hook 실패를 무시하고 세션을 잇는다.

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 0

major=$(node -e 'process.stdout.write(process.versions.node.split(".")[0])' 2>/dev/null)
case "$major" in
  '' | *[!0-9]*) major=0 ;;
esac

if [ "$major" -ge 18 ]; then
  node "$DIR/check-cli.mjs"
  status=$?
  [ -n "$GROK_HOOK_EVENT" ] || status=0
  exit "$status"
fi

guide() {
  echo "[samsara] 세션 시작 CLI 점검: Node.js 18 이상이 필요합니다. 설치는 자동으로 실행하지 않았습니다."
  echo ""
  if [ "$major" -gt 0 ]; then
    echo "✗ node v$major: 최소 18 이상이 필요합니다 (필수)"
  else
    echo "✗ node: 설치되어 있지 않습니다 (필수)"
  fi
  case "$(uname -s 2>/dev/null)" in
    Darwin) echo "  brew install node" ;;
    MINGW* | MSYS* | CYGWIN*) echo "  winget install --id OpenJS.NodeJS.LTS -e --source winget" ;;
    *) echo "  https://nodejs.org/en/download 에서 LTS 를 설치합니다. 배포판 저장소의 node 는 18 미만일 수 있습니다." ;;
  esac
  echo ""
  echo "node 가 없어 다른 CLI 점검과 ~/.issue/settings.json 기록은 건너뛰었습니다."
}

# check-cli.mjs 와 같이, Claude Code·Codex hook 이면 사용자 화면에 보이도록 systemMessage JSON 으로 낸다.
# node 가 없는 환경이라 외부 명령 없이 sh 만으로 잇는다. guide 문구에는 따옴표·역슬래시가 없어 줄바꿈만 이스케이프한다.
if [ -n "$CLAUDE_PLUGIN_ROOT" ] && [ -z "$GROK_HOOK_EVENT" ]; then
  text='' sep=''
  while IFS= read -r line; do
    text="$text$sep$line" sep='\n'
  done <<GUIDE
$(guide)
GUIDE
  printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$text" "$text"
else
  guide
fi
if [ -n "$GROK_HOOK_EVENT" ]; then
  echo "[samsara] CLI 점검: node 18 이상 필요. 설치 안내는 sh \"$DIR/check-cli.sh\" 를 직접 실행해 확인하세요" >&2
  exit 1
fi
exit 0
