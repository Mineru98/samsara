#!/bin/sh
echo "$*" >> "${FAKE_GH_LOG:-/dev/null}"
case "$*" in
  *" -X "*) exit 0;;
  *graphql*) echo '{"number":2,"more":false}'; echo '{"number":3,"more":false,"reviews":null}'; exit 0;;
esac
exit 0
