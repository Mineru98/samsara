#!/bin/sh
# 격리 실험용 gh. 실제 GitHub 에 닿지 않는다. 호출을 $FAKE_GH_LOG 에 남기고 고정 응답을 낸다.
printf '%s\n' "gh $*" >> "${FAKE_GH_LOG:-/dev/null}"
case "$1 $2" in
  "auth status") echo "github.com: Logged in (fake)"; exit 0 ;;
  "--version "*|"--version") echo "gh version 2.102.0 (fake)"; exit 0 ;;
  "repo view")
    case "$*" in
      *visibility*) echo '{"visibility":"PUBLIC"}' ;;
      *) echo '{"nameWithOwner":"example/demo","url":"https://github.com/example/demo","defaultBranchRef":{"name":"main"},"visibility":"PUBLIC","isPrivate":false}' ;;
    esac
    exit 0 ;;
  "issue view")
    n=$3
    printf '{"number":%s,"title":"demo %s","state":"OPEN","url":"https://github.com/example/demo/issues/%s","labels":[{"name":"bug"}],"body":"## 선행 이슈\\n\\n없음\\n","comments":[],"assignees":[],"milestone":null,"createdAt":"2026-11-01T00:00:00Z","updatedAt":"2026-11-01T00:00:00Z"}\n' "$n" "$n" "$n"
    exit 0 ;;
  "issue edit"|"label create"|"label list") echo '[]'; exit 0 ;;
  "pr list") echo '[]'; exit 0 ;;
  "pr view") echo 'no pull requests found' >&2; exit 1 ;;
  "api "*) echo '[]'; exit 0 ;;
esac
echo '[]'
exit 0
