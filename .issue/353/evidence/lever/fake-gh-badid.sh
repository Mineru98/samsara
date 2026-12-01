#!/bin/sh
echo "$*" >> "${FAKE_GH_LOG:-/dev/null}"
case "$*" in
  *" -X "*) exit 0;;
  *graphql*) printf '%s\n' '{"number":2,"more":false,"reviews":[{"url":"https://github.com/o/r/pull/2#pullrequestreview-a","body":"x\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n"},{"id":null,"url":"https://github.com/o/r/pull/2#pullrequestreview-b","body":"y\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n"}]}'; exit 0;;
esac
exit 0
