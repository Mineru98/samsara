#!/bin/bash
# 가짜 gh: FAKE_GH_MODE 로 실패 형태를 고른다. 호출은 FAKE_GH_LOG 에 남긴다. 쓰기 호출은 항상 실패 처리(운영 저장소 보호).
echo "$(date +%T.%N) $*" >> "${FAKE_GH_LOG:-/dev/null}"
case "$FAKE_GH_MODE" in
noauth) echo "gh: To get started with GitHub CLI, please run:  gh auth login" >&2; echo "HTTP 401: Bad credentials (https://api.github.com/graphql)" >&2; exit 4;;
empty) exit 0;;
garbage) echo "<html>502 Bad Gateway</html>"; exit 0;;
truncated) printf '[{"number":1,"title":"x'; exit 0;;
http500) echo "HTTP 500: Server Error (https://api.github.com/repos/o/r/issues)" >&2; exit 1;;
notfound) echo "GraphQL: Could not resolve to an Issue with the number of 999. (repository.issue)" >&2; exit 1;;
rate) echo "HTTP 403: API rate limit exceeded for user" >&2; exit 1;;
hang) sleep 300;;
nullobj) echo "null"; exit 0;;
emptyarr) echo "[]"; exit 0;;
emptyobj) echo "{}"; exit 0;;
esac
echo "fake gh unhandled mode=$FAKE_GH_MODE args: $*" >&2; exit 99
