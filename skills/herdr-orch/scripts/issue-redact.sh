#!/usr/bin/env bash
# !!! SHARED MODULE — edit tools/shared/issue-redact.sh only !!!
# issue-redact.sh — 셸 스크립트가 받은 값을 되돌려 보일 때 토큰 모양 값을 가린다 (#356).
# 가리는 범위는 issue-redact.mjs 의 redact() 와 같다. herdr-orch·issue-watch 셸이 source 한다.
# macOS 의 bash 3.2·BSD sed 에서도 돌도록 ${x,,}·\b·\s·sed 의 I 플래그를 쓰지 않는다.

# 민감한 이름 판정. AUTHOR 로 끝나는 이름 조각(GIT_AUTHOR_NAME)은 비밀이 아니고 AUTHORIZATION 은 비밀이다.
redact_sensitive_name() {
  local s=${1//[Aa][Uu][Tt][Hh][Oo][Rr]_/_}
  local re='[Tt][Oo][Kk][Ee][Nn]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Pp][Aa][Ss][Ss][Ww]([Oo][Rr])?[Dd]|[Aa][Pp][Ii][-_]?[Kk][Ee][Yy]|[Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee][-_]?[Kk][Ee][Yy]|[Aa][Uu][Tt][Hh]'
  s=${s%[Aa][Uu][Tt][Hh][Oo][Rr]}
  [[ $s =~ $re ]]
}

shown() (
  out=$1
  # 한 비밀이 다른 비밀을 품으면 짧은 쪽을 먼저 가릴 때 긴 쪽의 나머지가 드러나서 긴 값부터 가린다.
  while read -r _ n; do out=${out//"${!n}"/[REDACTED]}; done < <(
    for n in $(compgen -e); do
      v=${!n-}
      [ "${#v}" -ge 8 ] && redact_sensitive_name "$n" && printf '%s %s\n' "${#v}" "$n"
    done | sort -rn)
  # PEM 개인 키는 여러 줄이라 줄 단위 sed 대신 bash 패턴으로 BEGIN 부터 END(없으면 끝)까지 가린다.
  out=${out//-----BEGIN*PRIVATE KEY-----*-----END*PRIVATE KEY-----/[REDACTED]}
  case $out in *-----BEGIN*PRIVATE\ KEY-----*) out="${out%%-----BEGIN*}[REDACTED]";; esac
  w='[^A-Za-z0-9_]'
  out=$(printf '%s' "$out" | sed -E \
    -e "s/(^|$w)(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|(AKIA|ASIA)[0-9A-Z]{16}|sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/\1[REDACTED]/g" \
    -e "s#(^|$w)([Bb][Ee][Aa][Rr][Ee][Rr]|[Tt][Oo][Kk][Ee][Nn])[[:space:]]+[A-Za-z0-9._~+/-]{16,}=*#\1[REDACTED]#g" \
    -e 's#//[^/[:space:]:@]+:[^/[:space:]@]+@#//[REDACTED]@#g')
  rest=$out out=""
  re='([A-Za-z_][A-Za-z0-9_]*)=([^[:space:]'\''"]{8,})'
  while [[ $rest =~ $re ]]; do
    m=${BASH_REMATCH[0]} n=${BASH_REMATCH[1]}
    out+=${rest%%"$m"*}
    if redact_sensitive_name "$n"; then out+="$n=[REDACTED]"; else out+=$m; fi
    rest=${rest#*"$m"}
  done
  printf '%s' "$out$rest"
)
