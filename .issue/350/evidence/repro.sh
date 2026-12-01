#!/bin/sh
# #350 D29~D34 재현. 사용: sh repro.sh <samsara 체크아웃>
# 가짜 gh, 로컬 bare origin, 임시 HOME 을 ~/.cache 아래에 만들고 끝나면 지운다.
set -u
SAMSARA=$(cd "${1:?samsara 체크아웃 경로}" && pwd)
IS=$SAMSARA/skills/issue-start/scripts/issue-start.mjs
IE=$SAMSARA/skills/issue-end/scripts/issue-end.mjs
mkdir -p "$HOME/.cache"
S=$(mktemp -d "$HOME/.cache/samsara-350-repro.XXXXXX")
trap 'rm -rf "${S:?}"' EXIT

mkdir -p "$S/bin" "$S/home/.issue"
printf '{"worktree":{"layout":"sibling"}}\n' > "$S/home/.issue/settings.json"
cat > "$S/bin/gh" <<'EOF'
#!/bin/sh
case "$1 $2" in
  "auth status") echo "Logged in"; exit 0;;
  "auth token") echo "fake-token"; exit 0;;
  "issue view")
    n=$3
    case $n in
      404) echo "fake gh: lookup failed" >&2; exit 1;;
      6) body='## 배경\n5에 의존\n\n## 선행 이슈\n\n- #5\n';;
      *) body='## 배경\n테스트\n';;
    esac
    printf '{"number":%s,"title":"테스트 이슈 %s","state":"OPEN","body":"%s","labels":[{"name":"bug"}],"url":"https://github.com/fake/proj/issues/%s","comments":[]}\n' "$n" "$n" "$body" "$n"
    exit 0;;
  "repo view") echo '{"nameWithOwner":"fake/proj","defaultBranchRef":{"name":"main"}}'; exit 0;;
esac
echo "fake gh: unhandled: $*" >&2; exit 1
EOF
chmod +x "$S/bin/gh"
export HOME="$S/home" PATH="$S/bin:$PATH" NO_COLOR=1
export GIT_AUTHOR_NAME=q GIT_AUTHOR_EMAIL=q@q GIT_COMMITTER_NAME=q GIT_COMMITTER_EMAIL=q@q

git init -q --bare -b main "$S/origin.git"
git clone -q "$S/origin.git" "$S/proj" 2>/dev/null
cd "$S/proj" || exit 1
git checkout -q -b main
echo x > a; git add a; git commit -qm init; git push -q origin main
git remote set-head origin main

runx() { echo "\$ issue-start $*"; node "$IS" "$@" > "$S/out" 2>&1; code=$?; sed "s#$S#<S>#g" "$S/out" | head -4; echo "exit=$code"; }

echo "## D29 다른 이슈의 브랜치를 --branch 로 준다"
runx worktree 12 --slug fix-x --no-status
runx worktree 13 --branch fix/12-fix-x --no-status

echo; echo "## D30 dry-run 과 실제 실행의 판정"
for b in "bad branch" "a..b" "a.lock" "-x"; do
  runx worktree 32 --branch "$b" --no-status --dry-run
  runx worktree 32 --branch "$b" --no-status
done
runx worktree 36 --base nope --no-status --dry-run
runx worktree 36 --base nope --no-status
mkdir -p .issue; printf '{"git":{"baseBranch":"nope"}}\n' > .issue/settings.json
runx worktree 37 --no-status --dry-run
runx worktree 37 --no-status
rm -f "${S:?}/proj/.issue/settings.json"
git remote set-url origin "$S/nonexistent.git"
runx worktree 38 --slug offline --no-status --dry-run
runx worktree 38 --slug offline --no-status
git remote set-url origin "$S/origin.git"

runx worktree 50 --branch main --no-status --dry-run
runx worktree 50 --branch main --no-status

echo; echo "## D31 영문 없는 slug"
runx worktree 43 --slug 한글 --no-status --dry-run
runx worktree 43 --slug 한글 --no-status --dry-run --layout children

echo; echo "## D32 원격 브랜치 재사용 표시"
git checkout -q -b tmp-rb; echo rb > rb; git add rb; git commit -qm rb
git push -q origin tmp-rb:fix/907-rb; git checkout -q main; git branch -q -D tmp-rb; git fetch -q origin
runx worktree 907 --slug rb --no-status

echo; echo "## D33·D34 선행 미완료(#6 → #5 열림)"
runx fetch 6 --no-status
rm -rf "${S:?}/proj/.issue/6"
runx worktree 6 --slug dep --no-status
runx worktree 6 --slug dep --no-status --dry-run --allow-pending-predecessors
runx worktree 404 --slug lookup --no-status
runx worktree 404 --slug lookup --no-status --dry-run --allow-pending-predecessors
runx worktree 6 --slug dep --no-status --allow-pending-predecessors
runx worktree 6 --slug dep --no-status
runx worktree 6 --slug dep2 --no-status --recover --branch fix/6-other

echo; echo "## D34 issue-end ontology-guard (증거 없는 워크트리)"
cd "$S/proj-issue-12" && { echo "\$ issue-end ontology-guard"; node "$IE" ontology-guard > "$S/out" 2>&1; code=$?; sed "s#$S#<S>#g" "$S/out" | head -4; echo "exit=$code"; }
