#!/bin/bash
# 사용: qa2-v09-repro.sh <samsara 체크아웃> <작업 폴더>
# 문서(SKILL.md·codex.md)의 5절 schedule 명령 블록과 candidates 문장을 문서 문구대로 실행한다.
# 블록에 `cd <작업 저장소 루트>` 가 있으면 cwd 를 작업 저장소로, 없으면 문서 안내("이 스킬 폴더 기준")대로 스킬 폴더로 둔다.
set -u
SRC=$(cd "$1" && pwd); S="${2:?}"
rm -rf "${S:?}"/run; mkdir -p "$S"/run && cd "$S"/run || exit 1
export HOME="$S/run/h" GIT_CONFIG_NOSYSTEM=1 FAKE_GH_LOG="$S/run/gh.log"
mkdir -p "$HOME" bin
git config --global user.name qa; git config --global user.email qa@example.invalid; git config --global init.defaultBranch main
cat > bin/gh <<'GH'
#!/bin/bash
echo "$@" >> "$FAKE_GH_LOG"
case "$1 $2" in
 "auth status") echo "Logged in"; exit 0;;
 "issue view") printf '{"number":%s,"title":"t","state":"OPEN","body":"","labels":[],"url":"https://github.com/fake/proj/issues/%s","comments":[]}\n' "$3" "$3"; exit 0;;
 "issue list"|"pr list") echo "[]"; exit 0;;
 "repo view") echo '{"nameWithOwner":"fake/proj","defaultBranchRef":{"name":"main"}}'; exit 0;;
esac
echo "fake gh: unhandled: $*" >&2; exit 1
GH
chmod +x bin/gh; export PATH="$S/run/bin:$PATH"

mkdir plugin && (cd "$SRC" && git ls-files -z | xargs -0 tar cf - ) | tar xf - -C plugin
(cd plugin && git init -q && git add -A && git commit -qm plugin)
git init -q --bare origin.git
git init -q proj && (cd proj && echo a > a.txt && git add a.txt && git commit -qm init && git remote add origin "$S/run/origin.git" && git push -q origin main && git worktree add -q -b fix/61-issue-61 ../proj-issue-61)

SUB() { sed -e 's/<작업 기준 브랜치>/main/; s/<아직 tab 이 도는 이슈들>/62/; s/<이 오케스트레이터가 착수한 이슈들>/61/' \
  -e "s#<herdr-orch 스킬 폴더 절대 경로>#$SKILL#g"; }
for doc in skills/herdr-orch/SKILL.md skills/herdr-orch/references/codex.md; do
  SKILL="$S/run/plugin/skills/herdr-orch"
  block=$(awk '/^## 5\. merge 대상 판정/{f=1} f&&/^```bash/{b=1;next} b&&/^```/{exit} b' "plugin/$doc")
  cmd=$(printf '%s\n' "$block" | grep -v '^cd ' | sed 's/#.*$//' | tr -d '\\' | tr '\n' ' ' | SUB)
  if printf '%s\n' "$block" | grep -q '^cd <작업 저장소 루트>'; then cwd="$S/run/proj"; else cwd="$SKILL"; fi
  echo "### $doc 의 schedule 블록"
  printf '%s\n' "$block"
  echo "# cwd=${cwd#$S/run/}"
  echo "# 실행: $cmd"
  out=$(cd "$cwd" && eval "$cmd" 2>&1); code=$?
  printf '%s\n' "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(JSON.stringify({base:j.base,rows:j.rows.map(r=>({issue:r.issue,branch:r.branch,verdict:r.verdict})),action:j.action}))}catch{console.log(s)}})'
  echo "exit=$code"
  line=$(grep -o 'node [^`]*issue-merge\.mjs candidates' "plugin/$doc" | head -1)
  [ -n "$line" ] || { echo "(candidates 안내 없음)"; continue; }
  cmd=$(printf '%s' "$line" | SUB)
  echo "### $doc 의 candidates 안내: $line"
  echo "# cwd=${cwd#$S/run/}"
  out=$(cd "$cwd" && eval "$cmd --base main" 2>&1); code=$?
  printf '%s\n' "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(JSON.stringify({base:j.base,rows:j.rows.map(r=>({issue:r.issue,branch:r.branch,verdict:r.verdict})),action:j.action}))}catch{console.log(s)}})'
  echo "exit=$code"
done
