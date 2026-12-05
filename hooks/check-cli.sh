#!/bin/sh
# 세션 시작 CLI 점검 진입점. node 가 없거나 18 미만이어도 안내가 나와야 하므로 sh 로 둔다.
# 점검 실패가 세션을 막으면 안 되므로 exit 0 으로 끝난다.

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 0

major=$(node -e 'process.stdout.write(process.versions.node.split(".")[0])' 2>/dev/null)
case "$major" in
  '' | *[!0-9]*) major=0 ;;
esac

if [ "$major" -ge 18 ]; then
  node "$DIR/check-cli.mjs"
  exit 0
fi

# check-cli.mjs 의 subagent 판정을 node 없이 옮긴 것이다. hook 입력(stdin JSON) 최상위의 conversationId·rootConversationId 가
# 둘 다 비어 있지 않은 문자열이고 서로 다르면 참이다. 값이 없거나 입력이 끊겼으면 거짓이라 안내를 낸다.
# JSON 문자열의 이스케이프는 풀지 않는다. 지원하는 입력은 두 키와 그 값에 역슬래시가 없는 형식(agy 가 보내는 형식)이다.
# 최상위 키나 두 값에 역슬래시가 있으면 판정할 수 없으므로 거짓(최상위)으로 본다. 안내를 한 번 더 내는 쪽이 놓치는 쪽보다 낫다.
# 따옴표로 나눈 조각은 문자열 밖과 안이 번갈아 나온다. 홀수 개의 역슬래시로 끝난 안쪽 조각 뒤의 따옴표는 문자열에 속한다.
subagent_input() {
  json=''
  while IFS= read -r line || [ -n "$line" ]; do
    json="$json $line"
  done
  set -f
  IFS='"'
  set -- $json
  unset IFS
  set +f
  quoted='' escaped='' text='' key='' depth=0 conversation='' top='' uncertain=''
  for part; do
    if [ -z "$quoted" ]; then
      # 문자열 밖. 콜론만 있으면 바로 앞 문자열이 키다.
      key=''
      case $part in
        *[![:space:]:]*) ;;
        *:*)
          if [ "$depth" -eq 1 ]; then
            key=$text
            case $text in *\\*) uncertain=1 ;; esac
          fi
          ;;
      esac
      while [ -n "$part" ]; do
        case $part in
          [{[]*) depth=$((depth + 1)) ;;
          []}]*) depth=$((depth - 1)) ;;
        esac
        part=${part#?}
      done
      quoted=1 escaped='' text=''
    else
      tail=$part odd=''
      while :; do
        case $tail in
          *\\) tail=${tail%?}; if [ -n "$odd" ]; then odd=''; else odd=1; fi ;;
          *) break ;;
        esac
      done
      if [ -n "$odd" ]; then
        escaped=1
        continue
      fi
      # 따옴표가 섞인 문자열은 찾는 키나 대화 ID 가 아니다.
      [ -n "$escaped" ] || text=$part
      case $key in
        conversationId | rootConversationId)
          case $part in *\\*) uncertain=1 ;; esac
          [ -z "$escaped" ] || uncertain=1
          ;;
      esac
      case $key in
        conversationId) conversation=$text ;;
        rootConversationId) top=$text ;;
      esac
      quoted=''
    fi
  done
  [ -z "$uncertain" ] && [ "$depth" -eq 0 ] && [ -n "$conversation" ] && [ -n "$top" ] && [ "$conversation" != "$top" ]
}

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
# Antigravity 플러그인 hook 은 CLAUDE_PLUGIN_ROOT 없이 PLUGIN_ROOT 와 ANTIGRAVITY_CONVERSATION_ID 를 주고, stdout 은 JSON 만 받는다.
antigravity=''
[ -n "$PLUGIN_ROOT" ] && [ -n "$ANTIGRAVITY_CONVERSATION_ID" ] && [ -z "$CLAUDE_PLUGIN_ROOT" ] && antigravity=1

# 터미널에서 직접 실행하면 stdin 이 끝나지 않으므로 읽지 않는다.
[ -n "$antigravity" ] && [ ! -t 0 ] && subagent_input && exit 0

if [ -n "$CLAUDE_PLUGIN_ROOT" ] || [ -n "$antigravity" ]; then
  text='' sep=''
  while IFS= read -r line; do
    text="$text$sep$line" sep='\n'
  done <<GUIDE
$(guide)
GUIDE
  if [ -n "$antigravity" ]; then
    printf '{"injectSteps":[{"systemMessage":{"systemMessage":"%s"}}]}\n' "$text"
  else
    printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$text" "$text"
  fi
else
  guide
fi
exit 0
