#!/bin/bash
echo "herdr $*" >> "${H:?}/herdr.log"
[ "$1" = --version ] && { echo "herdr 0.0.0-fake"; exit 0; }
exit 1
