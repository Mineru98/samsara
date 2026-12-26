#!/bin/bash
# #632 대소문자와 유니코드 정규화를 구분하지 않는 파일 시스템(macOS 의 기본 설정과 같은 성질)을 TMPDIR 로 두고 명령을 돌린다.
#   bash .issue/632/evidence/casefold.sh <명령...>
# casefold tmpfs(Linux 6.13 이상)를 사용자 이름공간 안에만 붙이므로 관리자 권한이 필요 없고, 명령이 끝나면 사라진다.
# 권한 테스트가 뜻을 갖게 명령은 다시 일반 사용자로 돌린다.
set -eu
cf=$(mktemp -d "${TMPDIR:-/tmp}/casefold-632-XXXXXX")
trap 'rmdir "$cf"' EXIT
uid=$(id -u) gid=$(id -g)
export cf uid gid
unshare -Urm bash -c 'mount -t tmpfs -o casefold,size=12g tmpfs "$cf" && mkdir "$cf/d" && chattr +F "$cf/d" && chmod 700 "$cf/d" && export TMPDIR="$cf/d" && exec unshare -U --map-user="$uid" --map-group="$gid" -- "$@"' casefold "$@"
