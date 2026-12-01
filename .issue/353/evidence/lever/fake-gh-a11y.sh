#!/bin/sh
echo "fake-gh $*" >> "${FAKE_GH_LOG:-/dev/null}"
case "$1 $2" in
  "auth status") echo "Logged in to github.com account fake (fake)"; exit 0;;
  "--version "*) echo "gh version 2.99.0 (fake)"; exit 0;;
esac
case "$1" in
  --version) echo "gh version 2.99.0 (fake)"; exit 0;;
  issue|pr) echo "[]"; exit 0;;
  api) echo "{}"; exit 0;;
esac
echo "[]"; exit 0
