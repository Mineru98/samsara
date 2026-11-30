#!/bin/sh
# usage: repro.sh <worktree-root>
set -eu
ROOT=$(cd "$1" && pwd)
SCRIPT="$ROOT/skills/issue-start/scripts/issue-start.mjs"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
GIT=$(command -v git)
mkdir "$TMP/bin"; ln -s "$GIT" "$TMP/bin/git"
export HOME="$TMP" GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

repo() {
  R="$TMP/$1"; git init -q -b main "$R"; cd "$R"
  printf '.issue/**\n' > .gitignore; echo a > seed; git add -A; git commit -qm init
  mkdir -p .issue/7
  printf '%s' "$2" | node -e 'let b="";process.stdin.on("data",d=>b+=d).on("end",()=>process.stdout.write(JSON.stringify({number:7,body:b})))' > .issue/7/issue.json
}
check() { PATH="$TMP/bin:$(dirname "$(command -v node)")" node "$SCRIPT" commit-check 7 "$@"; }

echo '## (a) 영향 범위의 README.md 분류'
repo a "$(printf '## 영향 범위\n\n- `README.md`\n- `src/app`\n')"
echo '# readme' > README.md; git add README.md
check | node -e 'const r=JSON.parse(require("fs").readFileSync(0));console.log(JSON.stringify({affected:r.scope.basis.affected,entries:r.scope.entries.map(e=>[e.path,e.classification,e.requiresApproval])}))'

echo '## (b) 따옴표로 감싼 경로'
repo b "$(printf '## 영향 범위\n\n- `src`\n')"
mkdir src; printf "export const k = 'ghp_%s';\n" "$(printf 'Ab3%.0s' 1 2 3 4 5 6 7 8 9 10 11 12)" > 'src/a"b.js'
printf '\000\001bin' > 'src/c"d.bin'; git add src
check | node -e 'const r=JSON.parse(require("fs").readFileSync(0));console.log(JSON.stringify({entries:r.scope.entries.map(e=>e.path),findings:r.secrets.findings.map(f=>f.path),notScanned:r.secrets.scanner.notScanned??[]}))'

echo '## (d) 확장자 없는 루트 파일'
repo d "$(printf '## 영향 범위\n\n- `Makefile`\n- `Dockerfile`\n- `LICENSE`\n')"
for f in Makefile Dockerfile LICENSE; do echo x > $f; done; git add -A -- ':!.issue'
check | node -e 'const r=JSON.parse(require("fs").readFileSync(0));console.log(JSON.stringify({affected:r.scope.basis.affected,entries:r.scope.entries.map(e=>[e.path,e.classification,e.requiresApproval])}))'

echo '## (e) 영향 범위의 glob'
repo e "$(printf '## 영향 범위\n\n- `skills/*/scripts/issue-tracker.mjs`\n- `docs/**/*.md`\n')"
for f in skills/issue-end/scripts/issue-tracker.mjs skills/issue-start/scripts/issue-tracker.mjs docs/a/b.md lib/x.js; do mkdir -p "$(dirname $f)"; echo x > $f; done; git add -A -- ':!.issue'
check | node -e 'const r=JSON.parse(require("fs").readFileSync(0));console.log(JSON.stringify({affected:r.scope.basis.affected,entries:r.scope.entries.map(e=>[e.path,e.classification,e.requiresApproval])}))'

echo '## (c) gitleaks 실패 경로'
for c in 'exit2:2:none' 'exit0-noreport:0:none' 'exit1-empty:1:empty'; do
  name=${c%%:*}; rest=${c#*:}; code=${rest%%:*}; rep=${rest#*:}
  cat > "$TMP/bin/gitleaks" <<STUB
#!/bin/sh
[ "\$1" = version ] && exit 0
while [ \$# -gt 0 ]; do [ "\$1" = --report-path ] && out=\$2; shift; done
[ "$rep" = empty ] && printf '[]' > "\$out"
exit $code
STUB
  chmod +x "$TMP/bin/gitleaks"
  repo "c-$name" "$(printf '## 영향 범위\n\n- `src`\n')"
  mkdir src; echo 'x' > src/f.js; git add src
  printf '%s ' "$name"; check --scanner gitleaks | node -e 'const r=JSON.parse(require("fs").readFileSync(0));console.log(JSON.stringify({status:r.secrets.status,ran:r.secrets.scanner.ran,detail:r.secrets.scanner.detail}))'
done
